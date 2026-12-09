/**
 * The `alcove apply` child that applies a terms update the operator pasted
 * to the working folder's `alcove.yaml`, against the `.alcove.key` beside
 * it, as an operator runs it there by hand. The pasted text reaches the CLI
 * as an `@path` file, so the CLI reads, checks and applies it; this driver
 * writes nothing but that file and removes it once the child exits.
 * Contract: docs/spec/SERVER_JOB_SUBPROCESS.md, "Pasted terms update
 * invocation".
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { runCapturedCliChild } from "./capturedCliChild";

import type { CapturedChildStop } from "./capturedCliChild";
import type { PartnerOriginText } from "@alcove/core";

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

/** The server-chosen paths one apply child is given. */
export interface PastedTermsApplyArgs {
  binaryPath: string;
  configPath: string;
  keyPath: string;
}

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
    "apply",
    "--log-level=warn",
    "--consent-to-terms",
    `--config-file=${args.configPath}`,
    `--key-file=${args.keyPath}`,
    `@${args.updatePath}`,
  ];
}

/**
 * Write `update` to an owner-only file in a new directory under `tempRoot`
 * (the system temporary directory by default), run `alcove apply` on it in
 * `cwd` through the shared captured-child boundary, and remove the directory
 * once the child has exited, however it ended.
 */
export async function runPastedTermsApply(
  args: PastedTermsApplyArgs & {
    update: string;
    cwd: string;
    tempRoot?: string;
    childEnv?: NodeJS.ProcessEnv;
    stop?: CapturedChildStop;
  },
): Promise<PastedTermsApplyChildResult> {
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
    fs.writeFileSync(updatePath, args.update, { flag: "wx", mode: 0o600 });
    const outcome = await runCapturedCliChild({
      argv: pastedTermsApplyArgv({ ...args, updatePath }),
      cwd: args.cwd,
      ...(args.childEnv !== undefined ? { childEnv: args.childEnv } : {}),
      sigtermMs: PASTED_APPLY_SIGTERM_MS,
      sigkillGraceMs: PASTED_APPLY_SIGKILL_GRACE_MS,
      stderrTailCap: PASTED_APPLY_STDERR_TAIL_CAP,
      ...(args.stop !== undefined ? { stop: args.stop } : {}),
    });
    if (outcome.kind === "timedOut") return { kind: "timeout" };
    if (outcome.kind !== "exited" || outcome.code === null)
      return { kind: "failed" };
    if (outcome.code === 0) return { kind: "applied" };
    return { kind: "refused", stderrTail: outcome.stderrTail ?? null };
  } catch {
    return { kind: "failed" };
  } finally {
    fs.rmSync(updateDir, { recursive: true, force: true });
  }
}
