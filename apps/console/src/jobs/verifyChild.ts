/**
 * The `alcove receipt verify` child behind the console's verify page: the
 * CLI checks an exchange record or signed receipt over files in the working
 * folder, and an input in the input folder, as an operator runs it there by
 * hand. Contract:
 * docs/spec/SERVER_JOB_API.md, "Verifying an exchange record".
 */

import fs from "node:fs";
import path from "node:path";

import {
  RECEIPT_VERIFICATION_FAILED_EXIT_CODE,
  RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE,
} from "@alcove/cli-contract";

import {
  VERIFY_FILE_FIELDS,
  VERIFY_FILE_FLAGS,
} from "@alcove/console-job-api/verifyReceipt";

import { resolveMountFile } from "./mountBrowse";
import { runCapturedCliChild } from "./capturedCliChild";

import type {
  JobVerifyRequest,
  VerifyFileField,
  VerifyFlagFileField,
  VerifyVerdict,
} from "@alcove/console-job-api/verifyReceipt";
import type { CapturedChildStop } from "./capturedCliChild";
import type { PartnerOriginText } from "@alcove/untrusted-text/partnerOriginText";

/** The child's budget: it reads a re-supplied input and result whole. */
const VERIFY_SIGTERM_MS = 300_000;

const VERIFY_SIGKILL_GRACE_MS = 5_000;

/** The printed report is a few dozen lines; an arbitrary working value well
 * above that. */
const VERIFY_STDOUT_CAP = 65_536;

const VERIFY_STDERR_TAIL_CAP = 8192;

const VERDICT_BY_EXIT_CODE: ReadonlyMap<number, VerifyVerdict> = new Map([
  [0, "verified"],
  [RECEIPT_VERIFICATION_FAILED_EXIT_CODE, "failed"],
  [RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE, "incomplete"],
]);

/**
 * How the child ended: `verdict` when it exited with a verdict's code and
 * printed a report; `refused` on any other exit, with what it last wrote on
 * stderr; `failed` when it could not be spawned or was killed.
 */
export type VerifyChildResult =
  | {
      kind: "verdict";
      verdict: VerifyVerdict;
      report: string;
      stderrTail: PartnerOriginText | null;
    }
  | { kind: "refused"; stderrTail: PartnerOriginText | null }
  | { kind: "failed" };

/** The files one verify child reads, each a `./`-prefixed path relative to
 * the working folder, or for an input in the input folder its absolute path,
 * and the request's other values. */
export interface VerifyChildArgs {
  binaryPath: string;
  files: Partial<Record<VerifyFileField, string>> & { record: string };
  partnerFingerprints: Array<string>;
  csvDelimiter?: string;
}

/** The request's files resolved for the child, the first field naming no
 * regular file in the working folder, or a working folder that does not
 * resolve. */
export type ResolvedVerifyFiles =
  | { kind: "resolved"; files: VerifyChildArgs["files"] }
  | { kind: "file-not-in-folder"; field: VerifyFileField }
  | { kind: "folder-unreadable" };

/**
 * Resolve each file a request names to a `./`-prefixed path relative to the
 * working folder, or name the first field that names no regular file inside
 * it ({@link resolveMountFile}). The `./` keeps a name that starts with "-" a
 * path, and the relative form keeps container paths out of what the CLI
 * prints.
 */
export function resolveVerifyFiles(
  dataRoot: string,
  files: JobVerifyRequest["files"],
): ResolvedVerifyFiles {
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(dataRoot);
  } catch {
    return { kind: "folder-unreadable" };
  }
  const relativeOf = (segments: Array<string>): string | null => {
    const file = resolveMountFile(dataRoot, segments);
    return file === null
      ? null
      : `./${path.relative(realRoot, file.absolutePath)}`;
  };
  const record = relativeOf(files.record);
  if (record === null) return { kind: "file-not-in-folder", field: "record" };
  const resolved: VerifyChildArgs["files"] = { record };
  for (const field of VERIFY_FILE_FIELDS) {
    const segments = files[field];
    if (field === "record" || segments === undefined) continue;
    const relative = relativeOf(segments);
    if (relative === null) return { kind: "file-not-in-folder", field };
    resolved[field] = relative;
  }
  return { kind: "resolved", files: resolved };
}

/**
 * The child's argv: a fixed template. Each client-derived value is a single
 * `--flag=value` token, a fingerprint starting with "-" included, or a
 * positional: `./`-prefixed for a working-folder file, and the absolute path
 * for an input chosen from the input folder; the log level keeps stderr to
 * warnings and the refusal.
 *
 * @internal exported for testing
 */
export function verifyReceiptArgv(args: VerifyChildArgs): Array<string> {
  const { files } = args;
  return [
    args.binaryPath,
    "receipt",
    "verify",
    "--log-level=warn",
    ...Object.entries(VERIFY_FILE_FLAGS).flatMap(([field, flag]) => {
      const value = files[field as VerifyFlagFileField];
      return value === undefined ? [] : [`${flag}=${value}`];
    }),
    ...args.partnerFingerprints.map(
      (fingerprint) => `--partner-fingerprint=${fingerprint}`,
    ),
    ...(args.csvDelimiter !== undefined
      ? [`--csv-delimiter=${args.csvDelimiter}`]
      : []),
    files.record,
    ...(files.input !== undefined ? [files.input] : []),
    ...(files.result !== undefined ? [files.result] : []),
  ];
}

/**
 * Run `alcove receipt verify` in the working folder (`cwd`) through the
 * shared captured-child boundary and reconcile how it ended.
 */
export async function runVerifyChild(
  args: VerifyChildArgs & {
    cwd: string;
    childEnv?: NodeJS.ProcessEnv;
    stop?: CapturedChildStop;
  },
): Promise<VerifyChildResult> {
  const outcome = await runCapturedCliChild({
    argv: verifyReceiptArgv(args),
    cwd: args.cwd,
    ...(args.childEnv !== undefined ? { childEnv: args.childEnv } : {}),
    sigtermMs: VERIFY_SIGTERM_MS,
    sigkillGraceMs: VERIFY_SIGKILL_GRACE_MS,
    stdoutCap: VERIFY_STDOUT_CAP,
    stderrTailCap: VERIFY_STDERR_TAIL_CAP,
    ...(args.stop !== undefined ? { stop: args.stop } : {}),
  });
  if (outcome.kind !== "exited" || outcome.code === null)
    return { kind: "failed" };
  const stderrTail = outcome.stderrTail ?? null;
  const verdict = VERDICT_BY_EXIT_CODE.get(outcome.code);
  const report = outcome.stdout?.trimEnd() ?? "";
  if (verdict === undefined || report.length === 0)
    return { kind: "refused", stderrTail };
  return { kind: "verdict", verdict, report, stderrTail };
}
