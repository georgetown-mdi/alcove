/**
 * The `alcove apply` children run on a terms update the operator pasted or
 * chose as a file in the working folder: the preview (`--dry-run`), which
 * prints what the update would change and writes nothing, and the apply,
 * which writes it to the working folder's `alcove.yaml`, each against the
 * `.alcove.key` beside it, as an operator runs them there by hand. Either
 * update reaches the CLI as an `@path` file, so the CLI reads and checks it.
 * For pasted text this driver writes that file and removes it once the child
 * exits; a chosen file it neither reads nor writes.
 * Contract: docs/spec/SERVER_JOB_SUBPROCESS.md, "Pasted terms update
 * invocation".
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { APPLY_DRY_RUN_OUTPUT_VERSION } from "@alcove/cli-contract";
import { parseBoundedJson } from "@alcove/core";

import {
  MAX_TERMS_PREVIEW_STDOUT_LENGTH,
  termsUpdatePreviewOf,
} from "@jobContract/termsUpdate";

import { runCapturedCliChild } from "./capturedCliChild";

import type { CapturedChildStop } from "./capturedCliChild";
import type { PartnerOriginText } from "@alcove/core";
import type { TermsUpdatePreview } from "@jobContract/termsUpdate";

/** The child's budget: a local decode and one file write, as the run's
 * proposal apply's. */
const PASTED_APPLY_SIGTERM_MS = 15_000;

const PASTED_APPLY_SIGKILL_GRACE_MS = 5_000;

/** The stderr kept for a refusal, whose reason the CLI writes last. */
const PASTED_APPLY_STDERR_TAIL_CAP = 8192;

/** The name of the file the pasted update is written to, in a directory of
 * its own. */
const PASTED_UPDATE_FILE_NAME = "update";

/**
 * How the child ended: `applied` when it exited 0, having written the
 * configuration; `refused` when it exited non-zero, with what it last wrote
 * on stderr; `timeout` when the watchdog killed it; `failed` when the update
 * could not be written for it, it could not be spawned, or a signal ended it.
 */
export type PastedTermsApplyChildResult =
  | { kind: "applied" }
  | { kind: "refused"; stderrTail: PartnerOriginText | null }
  | { kind: "timeout" }
  | { kind: "failed" };

/**
 * How the preview child ended: `preview` when it exited 0 and printed a
 * change list this reader takes; `failed` also where it printed none, or one
 * past its cap or outside its shape; otherwise as for
 * {@link PastedTermsApplyChildResult}.
 */
export type PastedTermsPreviewChildResult =
  | { kind: "preview"; preview: TermsUpdatePreview }
  | { kind: "refused"; stderrTail: PartnerOriginText | null }
  | { kind: "timeout" }
  | { kind: "failed" };

/** The server-chosen paths one apply child is given. */
export interface PastedTermsApplyArgs {
  binaryPath: string;
  configPath: string;
  keyPath: string;
}

/**
 * The update either child is run on: text the operator `pasted`, which this
 * driver writes to a file of its own, or a `file` the operator chose, by
 * the path the server resolved inside the working folder.
 */
export type TermsUpdateChildSource =
  { kind: "pasted"; update: string } | { kind: "file"; path: string };

/** What running either child takes beyond its paths. */
type PastedTermsChildArgs = PastedTermsApplyArgs & {
  source: TermsUpdateChildSource;
  cwd: string;
  tempRoot?: string;
  childEnv?: NodeJS.ProcessEnv;
  stop?: CapturedChildStop;
};

/**
 * The child's argv: a fixed template whose every element is a server
 * constant or a server-chosen path in a single token, the update the `@path`
 * of the file it was written to or the chosen file's path the server
 * resolved inside the working folder. No other request value reaches it.
 * The operator's Apply is the consent `--consent-to-terms` records, and the
 * log level keeps stderr to warnings and the refusal.
 *
 * @internal exported for testing
 */
export function pastedTermsApplyArgv(
  args: PastedTermsApplyArgs & { updatePath: string },
): Array<string> {
  return [
    args.binaryPath,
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
    "apply",
    "--log-level=warn",
    "--dry-run",
    `--config-file=${args.configPath}`,
    `--key-file=${args.keyPath}`,
    `@${args.updatePath}`,
  ];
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
  const line = stdout.endsWith("\n") ? stdout.slice(0, -1) : stdout;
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

/** How either child ended where it printed nothing this driver reads. */
type TermsUpdateChildEnd =
  | { kind: "refused"; stderrTail: PartnerOriginText | null }
  | { kind: "timeout" }
  | { kind: "failed" };

/**
 * Run `alcove apply` on the update at `updatePath` in `cwd` through the
 * shared captured-child boundary with the argv `argvOf` builds.
 */
async function runOnUpdateFile<TResult>(
  args: PastedTermsChildArgs,
  updatePath: string,
  argvOf: (
    paths: PastedTermsApplyArgs & { updatePath: string },
  ) => Array<string>,
  stdoutCap: number | undefined,
  exitedZero: (stdout: string | undefined) => TResult,
): Promise<TResult | TermsUpdateChildEnd> {
  const outcome = await runCapturedCliChild({
    argv: argvOf({ ...args, updatePath }),
    cwd: args.cwd,
    ...(args.childEnv !== undefined ? { childEnv: args.childEnv } : {}),
    ...(stdoutCap !== undefined ? { stdoutCap } : {}),
    sigtermMs: PASTED_APPLY_SIGTERM_MS,
    sigkillGraceMs: PASTED_APPLY_SIGKILL_GRACE_MS,
    stderrTailCap: PASTED_APPLY_STDERR_TAIL_CAP,
    ...(args.stop !== undefined ? { stop: args.stop } : {}),
  });
  if (outcome.kind === "timedOut") return { kind: "timeout" };
  if (outcome.kind !== "exited" || outcome.code === null)
    return { kind: "failed" };
  if (outcome.code === 0) return exitedZero(outcome.stdout);
  return { kind: "refused", stderrTail: outcome.stderrTail ?? null };
}

/**
 * Run `alcove apply` on `args.source` ({@link runOnUpdateFile}). A chosen
 * file is passed by its path. Pasted text is first written to an owner-only
 * file in a new directory under `tempRoot` (the system temporary directory
 * by default), and the directory is removed once the child has exited,
 * however it ended.
 */
async function runOnUpdate<TResult>(
  args: PastedTermsChildArgs,
  argvOf: (
    paths: PastedTermsApplyArgs & { updatePath: string },
  ) => Array<string>,
  stdoutCap: number | undefined,
  exitedZero: (stdout: string | undefined) => TResult,
): Promise<TResult | TermsUpdateChildEnd> {
  const { source } = args;
  if (source.kind === "file") {
    try {
      return await runOnUpdateFile(
        args,
        source.path,
        argvOf,
        stdoutCap,
        exitedZero,
      );
    } catch {
      return { kind: "failed" };
    }
  }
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
    fs.writeFileSync(updatePath, source.update, { flag: "wx", mode: 0o600 });
    return await runOnUpdateFile(
      args,
      updatePath,
      argvOf,
      stdoutCap,
      exitedZero,
    );
  } catch {
    return { kind: "failed" };
  } finally {
    fs.rmSync(updateDir, { recursive: true, force: true });
  }
}

/** Run `alcove apply` on the update `args.source` names
 * ({@link runOnUpdate}). */
export async function runPastedTermsApply(
  args: PastedTermsChildArgs,
): Promise<PastedTermsApplyChildResult> {
  return runOnUpdate(args, pastedTermsApplyArgv, undefined, () => ({
    kind: "applied" as const,
  }));
}

/**
 * Run `alcove apply --dry-run` on the update `args.source` names
 * ({@link runOnUpdate}), its stdout read under
 * {@link MAX_TERMS_PREVIEW_STDOUT_LENGTH}.
 */
export async function runPastedTermsPreview(
  args: PastedTermsChildArgs,
): Promise<PastedTermsPreviewChildResult> {
  return runOnUpdate(
    args,
    pastedTermsPreviewArgv,
    MAX_TERMS_PREVIEW_STDOUT_LENGTH,
    (stdout) => {
      const preview =
        stdout === undefined ? undefined : termsPreviewOfStdout(stdout);
      return preview === undefined
        ? { kind: "failed" as const }
        : { kind: "preview" as const, preview };
    },
  );
}
