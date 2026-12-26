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
import { SIGNING_FOLDER_VARIABLE } from "@alcove/cli-contract/signing-identity-location";

import { runJsonLineChild } from "./jsonLineChild";

import type {
  JsonLineChildResult,
  JsonLineChildSetting,
} from "./jsonLineChild";
import type { CheckOutput } from "@alcove/cli-contract";

/** The child's budget: the bound the command gives a file or folder that does
 * not answer, where the file sets no `server_connect_timeout_ms`, and room
 * for the rest of its work, so it reports a folder that hangs itself. */
const CHECK_SIGTERM_MS = DEFAULT_SERVER_CONNECT_TIMEOUT_MS + 15_000;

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

/** The image's variable for its signing folder, which tells the command it runs
 * in the image, or nothing where the server has none. */
function imageEnv(): NodeJS.ProcessEnv {
  const folder = process.env[SIGNING_FOLDER_VARIABLE];
  return folder === undefined ? {} : { [SIGNING_FOLDER_VARIABLE]: folder };
}

/** Run `alcove check --json` on `configPath` and `keyPath` in the working
 * folder. It prints its line with or without problems. */
export function runCheckChild({
  binaryPath,
  configPath,
  keyPath,
  ...setting
}: JsonLineChildSetting & {
  binaryPath: string;
  configPath: string;
  keyPath: string;
}): Promise<JsonLineChildResult<CheckOutput>> {
  return runJsonLineChild<CheckOutput>({
    ...setting,
    childEnv: { ...imageEnv(), ...setting.childEnv },
    argv: checkArgv({ binaryPath, configPath, keyPath }),
    version: CHECK_OUTPUT_VERSION,
    list: "problems",
    exitCodes: [0, CHECK_PROBLEMS_EXIT_CODE],
    sigtermMs: CHECK_SIGTERM_MS,
    stdoutCap: CHECK_STDOUT_CAP,
  });
}
