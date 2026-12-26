import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";

import { runCapturedCliChild } from "./capturedCliChild";

import type { CapturedChildStop } from "./capturedCliChild";
import type { PartnerOriginText } from "@alcove/untrusted-text/partnerOriginText";

const SIGKILL_GRACE_MS = 5_000;

/** Where a child that prints one JSON line runs, and what stops it early. */
export interface JsonLineChildSetting {
  /** The working folder. */
  cwd: string;
  childEnv?: NodeJS.ProcessEnv;
  stop?: CapturedChildStop;
}

/**
 * How the child ended: `printed` when it exited with one of the codes that
 * print a line, `line` passed on as printed; `refused` when it exited any
 * other way, with what it wrote on stderr; `failed` when it could not be
 * spawned, was killed, or printed no line this reader takes.
 */
export type JsonLineChildResult<TLine> =
  | { kind: "printed"; line: TLine }
  | { kind: "refused"; stderrTail: PartnerOriginText | null }
  | { kind: "failed" };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The object `stdout` holds, or undefined unless it is one line holding an
 * object of `version` with a list at `list`. */
function lineOf(
  stdout: string,
  version: number,
  list: string,
): Record<string, unknown> | undefined {
  const line = stdout.endsWith("\n") ? stdout.slice(0, -1) : stdout;
  if (line.length === 0 || line.includes("\n")) return undefined;
  let parsed: unknown;
  try {
    parsed = parseBoundedJson(line);
  } catch {
    return undefined;
  }
  return isObject(parsed) &&
    parsed.version === version &&
    Array.isArray(parsed[list])
    ? parsed
    : undefined;
}

/**
 * Run a CLI command that prints one versioned JSON line through the shared
 * captured-child boundary. The line is checked only for being one JSON object
 * of `version` with a list at `list`.
 */
export async function runJsonLineChild<TLine extends { version: number }>({
  version,
  list,
  exitCodes,
  ...child
}: JsonLineChildSetting & {
  argv: Array<string>;
  version: TLine["version"];
  /** The line's member that holds a list. */
  list: keyof TLine & string;
  /** The exit codes the command prints its line with. */
  exitCodes: ReadonlyArray<number>;
  sigtermMs: number;
  /** The cap on the line, in UTF-16 code units. */
  stdoutCap: number;
}): Promise<JsonLineChildResult<TLine>> {
  const outcome = await runCapturedCliChild({
    ...child,
    sigkillGraceMs: SIGKILL_GRACE_MS,
    keepStderr: true,
  });
  if (outcome.kind !== "exited" || outcome.code === null)
    return { kind: "failed" };
  if (!exitCodes.includes(outcome.code))
    return { kind: "refused", stderrTail: outcome.stderrTail ?? null };
  const line =
    outcome.stdout === undefined
      ? undefined
      : lineOf(outcome.stdout, version, list);
  return line === undefined
    ? { kind: "failed" }
    : { kind: "printed", line: line as unknown as TLine };
}
