/**
 * The `alcove terms update` child that makes a terms update from the working
 * folder's `alcove.yaml` and `.alcove.key`, as an operator runs it there by
 * hand. The CLI reads both files, saves the update to a new file beside the
 * configuration, and prints the update and that file's name on stdout. It
 * writes `linkage_terms.payload.send` in the configuration where the file
 * leaves it unset, and replaces it where it names other columns than the
 * metadata sends, warning on stderr either way; this driver writes nothing.
 * Contract: docs/spec/SERVER_JOB_SUBPROCESS.md, "Terms update invocation".
 */

import {
  TERMS_UPDATE_FILE_NAME_PATTERN,
  TERMS_UPDATE_OUTPUT_VERSION,
} from "@alcove/cli-contract";
import { MAX_ENCODED_TERMS_UPDATE_LENGTH } from "@alcove/core/config/termsUpdate";
import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";

import { isEncodedTermsUpdate } from "@alcove/console-job-api/termsUpdate";

import { runCapturedCliChild } from "./capturedCliChild";

import type { CapturedChildStop } from "./capturedCliChild";
import type { PartnerOriginText } from "@alcove/untrusted-text/partnerOriginText";
import type { TermsUpdateFileAnswer } from "@alcove/console-job-api/termsUpdate";

/** The child's budget: a local read of two files and an optional write of
 * one, as the terms apply's, and the write of the update's file. */
const TERMS_UPDATE_SIGTERM_MS = 15_000;

const TERMS_UPDATE_SIGKILL_GRACE_MS = 5_000;

/** The JSON line `alcove terms update --json` prints: the update, the file's
 * name, the field names and the line break, with room to spare. */
const TERMS_UPDATE_STDOUT_CAP = MAX_ENCODED_TERMS_UPDATE_LENGTH + 1024;

/** The stderr kept for a refusal, whose reason the CLI writes last, or for
 * the warnings of a made update. */
const TERMS_UPDATE_STDERR_TAIL_CAP = 8192;

/**
 * How the child ended: `made` with the update it printed, the file it saved
 * the update to or that it saved none, and what it wrote on stderr, its
 * warnings; `refused` when it exited non-zero, with what it last wrote on
 * stderr; `timeout` when the watchdog killed it; `failed` when it could not
 * be spawned, a signal ended it, or it printed something other than one
 * update line.
 */
export type TermsUpdateChildResult =
  | {
      kind: "made";
      update: string;
      file: TermsUpdateFileAnswer;
      stderrTail: PartnerOriginText | null;
    }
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
    "terms",
    "update",
    "--log-level=warn",
    "--json",
    `--config-file=${args.configPath}`,
    `--key-file=${args.keyPath}`,
  ];
}

/**
 * The update a successful child printed and the file it saved it to, or
 * undefined unless stdout is one line holding the version this reader takes,
 * one encoded update, and either no file or a file name of the form the CLI
 * gives, followed by at most one line break.
 *
 * @internal exported for testing
 */
export function termsUpdateOf(
  stdout: string,
): { update: string; file: TermsUpdateFileAnswer } | undefined {
  const line = stdout.endsWith("\n") ? stdout.slice(0, -1) : stdout;
  if (line.length === 0 || line.includes("\n")) return undefined;
  let parsed: unknown;
  try {
    parsed = parseBoundedJson(line);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return undefined;
  const { version, update, updateFile } = parsed as Record<string, unknown>;
  if (version !== TERMS_UPDATE_OUTPUT_VERSION || !isEncodedTermsUpdate(update))
    return undefined;
  if (updateFile === undefined) return { update, file: { written: false } };
  return typeof updateFile === "string" &&
    TERMS_UPDATE_FILE_NAME_PATTERN.test(updateFile)
    ? { update, file: { name: updateFile, written: true } }
    : undefined;
}

/**
 * Run `alcove terms update` in the working folder (`cwd`) through the shared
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
  const made =
    outcome.stdout === undefined ? undefined : termsUpdateOf(outcome.stdout);
  return made === undefined
    ? { kind: "failed" }
    : { kind: "made", ...made, stderrTail };
}
