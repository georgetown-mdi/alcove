/**
 * The `alcove update` child that makes a terms update from the working
 * folder's `alcove.yaml` and `.alcove.key`, as an operator runs it there by
 * hand. The CLI reads both files and prints the update on stdout. It writes
 * `linkage_terms.payload.send` in the configuration where the file leaves it
 * unset, and replaces it, warning on stderr, where it names other columns
 * than the metadata sends; this driver writes nothing. Contract:
 * docs/spec/SERVER_JOB_SUBPROCESS.md, "Terms update invocation".
 */

import { MAX_ENCODED_TERMS_UPDATE_LENGTH } from "@alcove/core";

import { isEncodedTermsUpdate } from "@jobContract/termsUpdate";

import { runCapturedCliChild } from "./capturedCliChild";

import type { CapturedChildStop } from "./capturedCliChild";
import type { PartnerOriginText } from "@alcove/core";

/** The child's budget: a local read of two files and an optional write of
 * one, as the terms apply's. */
const TERMS_UPDATE_SIGTERM_MS = 15_000;

const TERMS_UPDATE_SIGKILL_GRACE_MS = 5_000;

/** The update and the line break `alcove update` prints after it. */
const TERMS_UPDATE_STDOUT_CAP = MAX_ENCODED_TERMS_UPDATE_LENGTH + 2;

/** The stderr kept for a refusal, whose reason the CLI writes last, or for
 * the warnings of a made update. */
const TERMS_UPDATE_STDERR_TAIL_CAP = 8192;

/**
 * How the child ended: `made` with the update it printed and what it wrote
 * on stderr, its warnings; `refused` when it exited non-zero, with what it
 * last wrote on stderr; `timeout` when the watchdog killed it; `failed` when
 * it could not be spawned, a signal ended it, or it printed something other
 * than one update.
 */
export type TermsUpdateChildResult =
  | { kind: "made"; update: string; stderrTail: PartnerOriginText | null }
  | { kind: "refused"; stderrTail: PartnerOriginText | null }
  | { kind: "timeout" }
  | { kind: "failed" };

/** The server-chosen paths one update child is given. */
export interface TermsUpdateChildArgs {
  binaryPath: string;
  configPath: string;
  keyPath: string;
}

/**
 * The child's argv: a fixed template whose every element is a server
 * constant or a server-anchored path in a single `--flag=value` token. No
 * request value reaches it. The log level keeps stderr to warnings and the
 * refusal.
 *
 * @internal exported for testing
 */
export function termsUpdateArgv(args: TermsUpdateChildArgs): Array<string> {
  return [
    args.binaryPath,
    "update",
    "--log-level=warn",
    `--config-file=${args.configPath}`,
    `--key-file=${args.keyPath}`,
  ];
}

/**
 * The update a successful child printed, or undefined unless stdout is one
 * encoded update and at most one line break.
 *
 * @internal exported for testing
 */
export function termsUpdateOf(stdout: string): string | undefined {
  const update = stdout.endsWith("\n") ? stdout.slice(0, -1) : stdout;
  return isEncodedTermsUpdate(update) ? update : undefined;
}

/**
 * Run `alcove update` in the working folder (`cwd`) through the shared
 * captured-child boundary and reconcile how it ended.
 */
export async function runTermsUpdateChild(
  args: TermsUpdateChildArgs & {
    cwd: string;
    childEnv?: NodeJS.ProcessEnv;
    stop?: CapturedChildStop;
  },
): Promise<TermsUpdateChildResult> {
  const outcome = await runCapturedCliChild({
    argv: termsUpdateArgv(args),
    cwd: args.cwd,
    ...(args.childEnv !== undefined ? { childEnv: args.childEnv } : {}),
    sigtermMs: TERMS_UPDATE_SIGTERM_MS,
    sigkillGraceMs: TERMS_UPDATE_SIGKILL_GRACE_MS,
    stdoutCap: TERMS_UPDATE_STDOUT_CAP,
    stderrTailCap: TERMS_UPDATE_STDERR_TAIL_CAP,
    ...(args.stop !== undefined ? { stop: args.stop } : {}),
  });
  if (outcome.kind === "timedOut") return { kind: "timeout" };
  if (outcome.kind !== "exited" || outcome.code === null)
    return { kind: "failed" };
  const stderrTail = outcome.stderrTail ?? null;
  if (outcome.code !== 0) return { kind: "refused", stderrTail };
  const update =
    outcome.stdout === undefined ? undefined : termsUpdateOf(outcome.stdout);
  return update === undefined
    ? { kind: "failed" }
    : { kind: "made", update, stderrTail };
}
