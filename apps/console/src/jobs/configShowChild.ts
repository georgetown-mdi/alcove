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

import { runJsonLineChild } from "./jsonLineChild";

import type {
  JsonLineChildResult,
  JsonLineChildSetting,
} from "./jsonLineChild";
import type { ConfigShowOutput } from "@alcove/cli-contract";

/** The child's budget: a local read and check of one file. */
const CONFIG_SHOW_SIGTERM_MS = 15_000;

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

/** Run `alcove config show --json` on `configPath` in the working folder. */
export function runConfigShowChild({
  binaryPath,
  configPath,
  ...setting
}: JsonLineChildSetting & {
  binaryPath: string;
  configPath: string;
}): Promise<JsonLineChildResult<ConfigShowOutput>> {
  return runJsonLineChild<ConfigShowOutput>({
    ...setting,
    argv: configShowArgv({ binaryPath, configPath }),
    version: CONFIG_SHOW_OUTPUT_VERSION,
    list: "settings",
    exitCodes: [0],
    sigtermMs: CONFIG_SHOW_SIGTERM_MS,
    stdoutCap: CONFIG_SHOW_STDOUT_CAP,
  });
}
