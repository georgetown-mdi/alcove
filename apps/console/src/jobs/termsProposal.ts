import crypto from "node:crypto";

import { MAX_ENCODED_TERMS_UPDATE_LENGTH } from "@alcove/exchange-file/termsUpdate";

import {
  JOB_FILE_NAMES,
  TERMS_PROPOSAL_FILE_NAME,
} from "@alcove/console-job-api/intentSchemas";

import { readBoundedMountedBytes } from "./boundedMountedFile";
import { resolveWorkdirFile } from "./workdir";
import { runCapturedCliChild } from "./capturedCliChild";

import type { CapturedChildStop } from "./capturedCliChild";
import type { PartnerOriginText } from "@alcove/untrusted-text/partnerOriginText";

/**
 * How applying a run's terms proposal to the mounted configuration ended:
 * - `applied`: `alcove terms apply` exited 0, having rewritten the mounted
 *   `alcove.yaml`; `stderrTail` is what it warned of.
 * - `refused`: it exited 64 and changed nothing -- the proposal failed the
 *   partnership check against the key file beside the configuration, or the
 *   configuration would not load with it.
 * - `timeout`: the watchdog killed it.
 * - `error`: anything else.
 */
export type TermsProposalApplyResult =
  | { kind: "applied"; stderrTail: PartnerOriginText | null }
  | { kind: "refused" }
  | { kind: "timeout" }
  | { kind: "error" };

/**
 * The watchdog for an apply child: a local decode and one file write, with no
 * network leg, so the budget only keeps a wedged child from holding the
 * endpoint open.
 */
const APPLY_SIGTERM_MS = 15_000;
/** The grace before the watchdog escalates SIGTERM to SIGKILL. */
const APPLY_SIGKILL_GRACE_MS = 5_000;

/**
 * The argv an apply drives: a fixed template plus three server-composed
 * absolute paths. The log level keeps stderr to warnings and the refusal. Each flag is a single `--flag=value` token so a path cannot
 * be misparsed as a flag of its own, and the update is the `@path` form the
 * CLI reads the file through. `--consent-to-terms` is the operator's Apply on
 * the console, which showed the change against the run's configuration.
 *
 * @internal exported for testing
 */
export function termsApplyArgv(args: {
  binaryPath: string;
  configPath: string;
  keyPath: string;
  proposalPath: string;
}): Array<string> {
  return [
    args.binaryPath,
    "terms",
    "apply",
    "--log-level=warn",
    "--consent-to-terms",
    `--config-file=${args.configPath}`,
    `--key-file=${args.keyPath}`,
    `@${args.proposalPath}`,
  ];
}

/**
 * The most bytes a proposal file is read under. The CLI writes one encoded
 * update, capped at the terms update's encoded length, and a newline; a
 * larger file is no proposal it wrote.
 */
const MAX_TERMS_PROPOSAL_FILE_BYTES = MAX_ENCODED_TERMS_UPDATE_LENGTH + 1;

/**
 * The hex SHA-256 of the terms proposal file in `workdir`, or null where the
 * name holds no regular file under {@link MAX_TERMS_PROPOSAL_FILE_BYTES} -- a
 * link at the name included.
 */
export function termsProposalDigest(workdir: string): string | null {
  const proposalPath = resolveWorkdirFile(workdir, TERMS_PROPOSAL_FILE_NAME);
  if (proposalPath === null) return null;
  const read = readBoundedMountedBytes(
    proposalPath,
    MAX_TERMS_PROPOSAL_FILE_BYTES,
    { followLink: false },
  );
  if (read.outcome !== "read") return null;
  return crypto.createHash("sha256").update(read.bytes).digest("hex");
}

/**
 * Run `alcove terms apply` on the proposal a refused run in place left in the
 * mounted data root, against the configuration and key file there, through
 * the shared spawn boundary ({@link runCapturedCliChild}). The operator
 * consented on the console, so the CLI runs with `--consent-to-terms`, asks
 * nothing, and its exit code alone states the outcome; its stderr is kept for
 * the warnings of an apply that exited 0. The CLI writes the
 * configuration; this driver writes nothing. The child's cwd is the data
 * root, the directory a command-line apply of the same files runs in.
 */
export async function runTermsProposalApply(args: {
  binaryPath: string;
  dataRoot: string;
  keyPath: string;
  childEnv?: NodeJS.ProcessEnv;
  sigtermMs?: number;
  sigkillGraceMs?: number;
  stop?: CapturedChildStop;
}): Promise<TermsProposalApplyResult> {
  const configPath = resolveWorkdirFile(args.dataRoot, JOB_FILE_NAMES.config);
  const proposalPath = resolveWorkdirFile(
    args.dataRoot,
    TERMS_PROPOSAL_FILE_NAME,
  );
  if (configPath === null || proposalPath === null) return { kind: "error" };
  const outcome = await runCapturedCliChild({
    argv: termsApplyArgv({
      binaryPath: args.binaryPath,
      configPath,
      keyPath: args.keyPath,
      proposalPath,
    }),
    cwd: args.dataRoot,
    ...(args.childEnv !== undefined ? { childEnv: args.childEnv } : {}),
    sigtermMs: args.sigtermMs ?? APPLY_SIGTERM_MS,
    sigkillGraceMs: args.sigkillGraceMs ?? APPLY_SIGKILL_GRACE_MS,
    keepStderr: true,
    ...(args.stop !== undefined ? { stop: args.stop } : {}),
  });
  if (outcome.kind === "timedOut") return { kind: "timeout" };
  if (outcome.kind === "spawnFailed") return { kind: "error" };
  if (outcome.code === 0)
    return { kind: "applied", stderrTail: outcome.stderrTail ?? null };
  if (outcome.code === 64) return { kind: "refused" };
  return { kind: "error" };
}
