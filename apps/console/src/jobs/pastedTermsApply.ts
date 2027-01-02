/**
 * The `alcove terms apply` children run on a terms update the operator pasted:
 * the preview (`--dry-run`), which prints what the update would change and
 * writes nothing, and the apply, which writes it to the working folder's
 * `alcove.yaml`, each against the `.alcove.key` beside it, as an operator
 * runs them there by hand. The pasted text reaches the CLI as an `@path`
 * file, so the CLI reads and checks it; this driver writes nothing but that
 * file and removes it once the child exits.
 * Contract: docs/spec/SERVER_JOB_SUBPROCESS.md, "Pasted terms update
 * invocation".
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { APPLY_DRY_RUN_OUTPUT_VERSION } from "@alcove/cli-contract";
import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";

import {
  MAX_TERMS_PREVIEW_STDOUT_LENGTH,
  termsUpdatePreviewOf,
} from "@alcove/console-job-api/termsUpdate";

import { createOwnerOnlyFile } from "./workdir";
import { runCapturedCliChild } from "./capturedCliChild";

import type { CapturedChildStop } from "./capturedCliChild";
import type { PartnerOriginText } from "@alcove/untrusted-text/partnerOriginText";
import type { TermsUpdatePreview } from "@alcove/console-job-api/termsUpdate";

/** The child's budget: a local decode and one file write, as the run's
 * proposal apply's. */
const PASTED_APPLY_SIGTERM_MS = 15_000;

const PASTED_APPLY_SIGKILL_GRACE_MS = 5_000;

/** The name of the file the pasted update is written to, in a directory of
 * its own. */
const PASTED_UPDATE_FILE_NAME = "update";

/**
 * How the child ended: `applied` when it exited 0, having written the
 * configuration, with what it warned of on stderr; `refused` when it exited
 * non-zero, with what it wrote on stderr; `timeout` when the watchdog killed it; `failed` when the update
 * could not be written for it, it could not be spawned, or a signal ended it.
 */
export type PastedTermsApplyChildResult =
  | { kind: "applied"; stderrTail: PartnerOriginText | null }
  | { kind: "refused"; stderrTail: PartnerOriginText | null }
  | { kind: "timeout" }
  | { kind: "failed" };

/**
 * How the preview child ended: `preview` when it exited 0 and printed a
 * change list this reader takes, with the {@link termsPreviewDigest} of the
 * line; `failed` also where it printed none, or one past its cap or outside
 * its shape; otherwise as for {@link PastedTermsApplyChildResult}.
 */
export type PastedTermsPreviewChildResult =
  | {
      kind: "preview";
      preview: TermsUpdatePreview;
      previewDigest: string;
      stderrTail: PartnerOriginText | null;
    }
  | { kind: "refused"; stderrTail: PartnerOriginText | null }
  | { kind: "timeout" }
  | { kind: "failed" };

/** The server-chosen paths one apply child is given. */
export interface PastedTermsApplyArgs {
  binaryPath: string;
  configPath: string;
  keyPath: string;
}

/** What running either child takes beyond its paths. */
type PastedTermsChildArgs = PastedTermsApplyArgs & {
  update: string;
  cwd: string;
  tempRoot?: string;
  childEnv?: NodeJS.ProcessEnv;
  stop?: CapturedChildStop;
};

/**
 * The child's argv: a fixed template whose every element is a server
 * constant or a server-chosen path in a single token, the update the `@path`
 * of the file it was written to. No request value reaches it. The operator's
 * Apply is the consent `--consent-to-terms` records, and the log level keeps
 * stderr to warnings and the refusal.
 *
 * @internal exported for testing
 */
export function pastedTermsApplyArgv(
  args: PastedTermsApplyArgs & { updatePath: string },
): Array<string> {
  return [
    args.binaryPath,
    "terms",
    "apply",
    "--log-level=warn",
    "--consent-to-terms",
    `--config-file=${args.configPath}`,
    `--key-file=${args.keyPath}`,
    `@${args.updatePath}`,
  ];
}

/**
 * The preview child's argv: {@link pastedTermsApplyArgv}'s template with
 * `--dry-run` in place of `--consent-to-terms`, so it checks the update as
 * the apply does and writes nothing.
 *
 * @internal exported for testing
 */
export function pastedTermsPreviewArgv(
  args: PastedTermsApplyArgs & { updatePath: string },
): Array<string> {
  return [
    args.binaryPath,
    "terms",
    "apply",
    "--log-level=warn",
    "--dry-run",
    `--config-file=${args.configPath}`,
    `--key-file=${args.keyPath}`,
    `@${args.updatePath}`,
  ];
}

/** A preview child's stdout without the line break that ends its line. */
function previewLineOf(stdout: string): string {
  return stdout.endsWith("\n") ? stdout.slice(0, -1) : stdout;
}

/**
 * The SHA-256, in lowercase hex, of the line a preview child printed, which
 * {@link termsPreviewOfStdout} took: the CLI prints the same line for the
 * same update against the same files, so an equal digest is an equal list.
 *
 * @internal exported for testing
 */
export function termsPreviewDigest(stdout: string): string {
  return createHash("sha256")
    .update(previewLineOf(stdout), "utf8")
    .digest("hex");
}

/**
 * The change list a preview child printed, or undefined unless stdout is
 * one line holding a {@link TermsUpdatePreview} of the version this reader
 * takes.
 *
 * @internal exported for testing
 */
export function termsPreviewOfStdout(
  stdout: string,
): TermsUpdatePreview | undefined {
  const line = previewLineOf(stdout);
  if (line.length === 0 || line.includes("\n")) return undefined;
  let parsed: unknown;
  try {
    parsed = parseBoundedJson(line);
  } catch {
    return undefined;
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as Record<string, unknown>).version !== APPLY_DRY_RUN_OUTPUT_VERSION
  )
    return undefined;
  return termsUpdatePreviewOf(parsed);
}

/**
 * Write `update` to a file created for this user only
 * ({@link createOwnerOnlyFile}) in a new directory under `tempRoot` (the
 * system temporary directory by default), run `alcove terms apply` on it in
 * `cwd` through the shared captured-child boundary with the argv `argvOf`
 * builds, and remove the directory once the child has exited, however it
 * ended, or the file could not be written.
 */
async function runOnPastedUpdate<TResult>(
  args: PastedTermsChildArgs,
  argvOf: (
    paths: PastedTermsApplyArgs & { updatePath: string },
  ) => Array<string>,
  stdoutCap: number | undefined,
  exitedZero: (
    stdout: string | undefined,
    stderrTail: PartnerOriginText | null,
  ) => TResult,
): Promise<
  | TResult
  | { kind: "refused"; stderrTail: PartnerOriginText | null }
  | { kind: "timeout" }
  | { kind: "failed" }
> {
  let updateDir: string;
  try {
    updateDir = fs.mkdtempSync(
      path.join(args.tempRoot ?? os.tmpdir(), "alcove-apply-"),
    );
  } catch {
    return { kind: "failed" };
  }
  try {
    const updatePath = path.join(updateDir, PASTED_UPDATE_FILE_NAME);
    createOwnerOnlyFile(updatePath, args.update);
    const outcome = await runCapturedCliChild({
      argv: argvOf({ ...args, updatePath }),
      cwd: args.cwd,
      ...(args.childEnv !== undefined ? { childEnv: args.childEnv } : {}),
      ...(stdoutCap !== undefined ? { stdoutCap } : {}),
      sigtermMs: PASTED_APPLY_SIGTERM_MS,
      sigkillGraceMs: PASTED_APPLY_SIGKILL_GRACE_MS,
      keepStderr: true,
      ...(args.stop !== undefined ? { stop: args.stop } : {}),
    });
    if (outcome.kind === "timedOut") return { kind: "timeout" };
    if (outcome.kind !== "exited" || outcome.code === null)
      return { kind: "failed" };
    if (outcome.code === 0)
      return exitedZero(outcome.stdout, outcome.stderrTail ?? null);
    return { kind: "refused", stderrTail: outcome.stderrTail ?? null };
  } catch {
    return { kind: "failed" };
  } finally {
    fs.rmSync(updateDir, { recursive: true, force: true });
  }
}

/**
 * Run `alcove terms apply` on the pasted `update`
 * ({@link runOnPastedUpdate}).
 */
export async function runPastedTermsApply(
  args: PastedTermsChildArgs,
): Promise<PastedTermsApplyChildResult> {
  return runOnPastedUpdate(
    args,
    pastedTermsApplyArgv,
    undefined,
    (_stdout, stderrTail) => ({ kind: "applied" as const, stderrTail }),
  );
}

/**
 * Run `alcove terms apply --dry-run` on the pasted `update`
 * ({@link runOnPastedUpdate}), its stdout read under
 * {@link MAX_TERMS_PREVIEW_STDOUT_LENGTH}.
 */
export async function runPastedTermsPreview(
  args: PastedTermsChildArgs,
): Promise<PastedTermsPreviewChildResult> {
  return runOnPastedUpdate(
    args,
    pastedTermsPreviewArgv,
    MAX_TERMS_PREVIEW_STDOUT_LENGTH,
    (stdout, stderrTail) => {
      const preview =
        stdout === undefined ? undefined : termsPreviewOfStdout(stdout);
      return stdout === undefined || preview === undefined
        ? { kind: "failed" as const }
        : {
            kind: "preview" as const,
            preview,
            previewDigest: termsPreviewDigest(stdout),
            stderrTail,
          };
    },
  );
}
