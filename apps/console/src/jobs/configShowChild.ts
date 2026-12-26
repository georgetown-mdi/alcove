/**
 * The `alcove config show --json` child that reads the `alcove.yaml` in the
 * working folder as an operator runs it there by hand. The console passes
 * the line it prints to the browser as it is, and a mint over a kept file
 * reads facts from it (keptConfigurationFacts.ts). This reader checks only
 * that it is one JSON object of the version it takes, and writes nothing.
 * Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "Showing the working folder's
 * configuration".
 */

import { CONFIG_SHOW_OUTPUT_VERSION } from "@alcove/cli-contract";
import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";

import { runCapturedCliChild } from "./capturedCliChild";

import type { CapturedChildStop } from "./capturedCliChild";
import type { ConfigShowOutput } from "@alcove/cli-contract";
import type { PartnerOriginText } from "@alcove/untrusted-text/partnerOriginText";

/** The child's budget: a local read and check of one file. */
const CONFIG_SHOW_SIGTERM_MS = 15_000;

const CONFIG_SHOW_SIGKILL_GRACE_MS = 5_000;

/**
 * The cap on the line the child prints, in UTF-16 code units. The line is
 * ASCII, and holds every setting of a file the console reads at up to 1 MB,
 * each with its key, so it is given room past the file's own size.
 */
const CONFIG_SHOW_STDOUT_CAP = 4 * 1024 * 1024;

/**
 * The child's argv: a fixed template and the server-anchored configuration
 * path, as one `--config-file=` token.
 *
 * @internal exported for testing
 */
export function configShowArgv(args: {
  binaryPath: string;
  configPath: string;
}): Array<string> {
  return [
    args.binaryPath,
    "config",
    "show",
    `--config-file=${args.configPath}`,
    "--json",
  ];
}

/**
 * How the child ended: `shown` when it exited 0 having printed a settings
 * line, passed on as printed; `refused` when it exited non-zero, with what
 * it wrote on stderr; `failed` when it could not be spawned, was
 * killed, or printed no line this reader takes.
 */
export type ConfigShowChildResult =
  | { kind: "shown"; output: ConfigShowOutput }
  | { kind: "refused"; stderrTail: PartnerOriginText | null }
  | { kind: "failed" };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The settings line `stdout` holds, or undefined unless it is one line
 * holding an object of this reader's version with a list of settings. */
function settingsLineOf(stdout: string): ConfigShowOutput | undefined {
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
    parsed.version !== CONFIG_SHOW_OUTPUT_VERSION ||
    !Array.isArray(parsed.settings)
  )
    return undefined;
  return parsed as unknown as ConfigShowOutput;
}

/** Run `alcove config show --json` on `configPath` in the working folder
 * (`cwd`) through the shared captured-child boundary. */
export async function runConfigShowChild(args: {
  binaryPath: string;
  configPath: string;
  cwd: string;
  childEnv?: NodeJS.ProcessEnv;
  stop?: CapturedChildStop;
}): Promise<ConfigShowChildResult> {
  const outcome = await runCapturedCliChild({
    argv: configShowArgv(args),
    cwd: args.cwd,
    ...(args.childEnv !== undefined ? { childEnv: args.childEnv } : {}),
    ...(args.stop !== undefined ? { stop: args.stop } : {}),
    stdoutCap: CONFIG_SHOW_STDOUT_CAP,
    sigtermMs: CONFIG_SHOW_SIGTERM_MS,
    sigkillGraceMs: CONFIG_SHOW_SIGKILL_GRACE_MS,
    keepStderr: true,
  });
  if (outcome.kind !== "exited" || outcome.code === null)
    return { kind: "failed" };
  if (outcome.code !== 0)
    return { kind: "refused", stderrTail: outcome.stderrTail ?? null };
  if (outcome.stdout === undefined) return { kind: "failed" };
  const output = settingsLineOf(outcome.stdout);
  return output === undefined ? { kind: "failed" } : { kind: "shown", output };
}
