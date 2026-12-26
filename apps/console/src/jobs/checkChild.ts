/**
 * The `alcove check --json` child that checks the `alcove.yaml` in the
 * working folder as an operator checks it there by hand. The console passes
 * the line it prints through as it is, checking only that it is one JSON
 * object of the version this reader takes. The command writes no file, and
 * without `--relay`, which the console does not pass, it contacts no host.
 * Contract: docs/spec/SERVER_JOB_CONFIGURATION.md, "Checking the working
 * folder's configuration".
 */

import {
  CHECK_OUTPUT_VERSION,
  CHECK_PROBLEMS_EXIT_CODE,
} from "@alcove/cli-contract";
import { DEFAULT_SERVER_CONNECT_TIMEOUT_MS } from "@alcove/connection-settings/connection";
import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";

import { runCapturedCliChild } from "./capturedCliChild";

import type { CapturedChildStop } from "./capturedCliChild";
import type { CheckOutput } from "@alcove/cli-contract";
import type { PartnerOriginText } from "@alcove/untrusted-text/partnerOriginText";

/** The child's budget: the bound the command gives a file or folder that does
 * not answer, where the file sets no `server_connect_timeout_ms`, and room
 * for the rest of its work, so it reports a folder that hangs itself. */
const CHECK_SIGTERM_MS = DEFAULT_SERVER_CONNECT_TIMEOUT_MS + 15_000;

const CHECK_SIGKILL_GRACE_MS = 5_000;

/** The cap on the line the child prints, in UTF-16 code units: a problem per
 * file and folder the configuration names, each with a path or two. */
const CHECK_STDOUT_CAP = 1024 * 1024;

/**
 * The child's argv: a fixed template and the server-anchored paths, each as
 * one `--flag=value` token.
 *
 * @internal exported for testing
 */
export function checkArgv(args: {
  binaryPath: string;
  configPath: string;
  keyPath: string;
}): Array<string> {
  return [
    args.binaryPath,
    "check",
    `--config-file=${args.configPath}`,
    `--key-file=${args.keyPath}`,
    "--json",
  ];
}

/**
 * How the child ended: `checked` when it printed a check line, with or
 * without problems, passed on as printed; `refused` when it exited any other
 * way than the two that print one, with what it wrote on stderr; `failed`
 * when it could not be spawned, was killed, or printed no line this reader
 * takes.
 */
export type CheckChildResult =
  | { kind: "checked"; output: CheckOutput }
  | { kind: "refused"; stderrTail: PartnerOriginText | null }
  | { kind: "failed" };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The check line `stdout` holds, or undefined unless it is one line holding
 * an object of this reader's version with a list of problems. */
function checkLineOf(stdout: string): CheckOutput | undefined {
  const line = stdout.endsWith("\n") ? stdout.slice(0, -1) : stdout;
  if (line.length === 0 || line.includes("\n")) return undefined;
  let parsed: unknown;
  try {
    parsed = parseBoundedJson(line);
  } catch {
    return undefined;
  }
  if (
    !isObject(parsed) ||
    parsed.version !== CHECK_OUTPUT_VERSION ||
    !Array.isArray(parsed.problems)
  )
    return undefined;
  return parsed as unknown as CheckOutput;
}

/** Run `alcove check --json` on `configPath` and `keyPath` in the working
 * folder (`cwd`) through the shared captured-child boundary. */
export async function runCheckChild(args: {
  binaryPath: string;
  configPath: string;
  keyPath: string;
  cwd: string;
  childEnv?: NodeJS.ProcessEnv;
  stop?: CapturedChildStop;
}): Promise<CheckChildResult> {
  const outcome = await runCapturedCliChild({
    argv: checkArgv(args),
    cwd: args.cwd,
    ...(args.childEnv !== undefined ? { childEnv: args.childEnv } : {}),
    ...(args.stop !== undefined ? { stop: args.stop } : {}),
    stdoutCap: CHECK_STDOUT_CAP,
    sigtermMs: CHECK_SIGTERM_MS,
    sigkillGraceMs: CHECK_SIGKILL_GRACE_MS,
    keepStderr: true,
  });
  if (outcome.kind !== "exited" || outcome.code === null)
    return { kind: "failed" };
  if (outcome.code !== 0 && outcome.code !== CHECK_PROBLEMS_EXIT_CODE)
    return { kind: "refused", stderrTail: outcome.stderrTail ?? null };
  if (outcome.stdout === undefined) return { kind: "failed" };
  const output = checkLineOf(outcome.stdout);
  return output === undefined
    ? { kind: "failed" }
    : { kind: "checked", output };
}
