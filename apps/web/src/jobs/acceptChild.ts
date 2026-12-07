/**
 * The `alcove accept` child that accepts a console WebRTC invitation:
 * offline, with advance consent and no run, as an operator runs it in the
 * working folder by hand. The CLI decodes and checks the invitation, writes
 * `alcove.yaml` and `.alcove.key` there, and stops; the console's exchange
 * child then runs that pair. Contract: docs/spec/SERVER_JOB_SUBPROCESS.md, "Accept
 * invocation".
 */

import { runCapturedCliChild } from "./capturedCliChild";

import type { CapturedChildStop } from "./capturedCliChild";
import type { PartnerOriginText } from "@alcove/core";

/** The child's budget: it reads the whole input file to check it against the
 * terms, so a large mounted file takes a while. */
const ACCEPT_SIGTERM_MS = 300_000;

const ACCEPT_SIGKILL_GRACE_MS = 5_000;

/** The stderr kept for a refusal: the CLI writes its reason last. */
const ACCEPT_STDERR_TAIL_CAP = 8192;

/**
 * How the child ended: `accepted` when it exited 0; `refused` when it exited
 * non-zero, with what it last wrote on stderr; `failed` when it could not be
 * spawned or was killed.
 */
export type AcceptChildResult =
  | { kind: "accepted" }
  | { kind: "refused"; stderrTail: PartnerOriginText | null }
  | { kind: "failed" };

/** The paths and choices one accept child is given. */
export interface AcceptChildArgs {
  binaryPath: string;
  configPath: string;
  keyPath: string;
  /** The server-written file holding the encoded invitation. */
  invitationPath: string;
  /** The mounted input, joined under the server's input mount. */
  inputPath: string;
  /** This party's label in the agreed terms. */
  identity: string;
  /** The delimiter this party's input is read and result written with,
   * resolved by the intent schema; absent means commas. */
  csvDelimiter?: string;
}

/**
 * The child's argv: a fixed template, every path server-anchored. The two
 * client-derived values, the label and the delimiter, are each a single
 * `--flag=value` token, so neither is read as a flag or a positional
 * whatever it holds; the invitation is read from its file (`@path`), never
 * from the command line.
 *
 * @internal exported for testing
 */
export function acceptArgv(args: AcceptChildArgs): Array<string> {
  return [
    args.binaryPath,
    "accept",
    "--consent-to-terms",
    "--no-run",
    `--config-file=${args.configPath}`,
    `--key-file=${args.keyPath}`,
    `--identity=${args.identity}`,
    ...(args.csvDelimiter !== undefined
      ? [`--csv-delimiter=${args.csvDelimiter}`]
      : []),
    `@${args.invitationPath}`,
    args.inputPath,
  ];
}

/**
 * Run `alcove accept` in the working folder (`cwd`) through the shared
 * captured-child boundary and reconcile how it ended. Its stdout is not read:
 * the accept writes files and reports on stderr.
 */
export async function runAcceptChild(
  args: AcceptChildArgs & {
    cwd: string;
    childEnv?: NodeJS.ProcessEnv;
    stop?: CapturedChildStop;
  },
): Promise<AcceptChildResult> {
  const outcome = await runCapturedCliChild({
    argv: acceptArgv(args),
    cwd: args.cwd,
    ...(args.childEnv !== undefined ? { childEnv: args.childEnv } : {}),
    sigtermMs: ACCEPT_SIGTERM_MS,
    sigkillGraceMs: ACCEPT_SIGKILL_GRACE_MS,
    stderrTailCap: ACCEPT_STDERR_TAIL_CAP,
    ...(args.stop !== undefined ? { stop: args.stop } : {}),
  });
  if (outcome.kind !== "exited" || outcome.code === null)
    return { kind: "failed" };
  if (outcome.code !== 0)
    return { kind: "refused", stderrTail: outcome.stderrTail ?? null };
  return { kind: "accepted" };
}
