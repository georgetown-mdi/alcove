import { resolve } from "node:path";

/** Names the directory whose built service files a suite runs in place of the
 * sources: `services/` of a tree `scripts/pack-relay-host.mjs` wrote. */
export const SERVICES_DIRECTORY_VARIABLE = "ALCOVE_TEST_SERVICES_DIR";

/**
 * What to hand `node` to start a relay host service: its built file in the
 * directory {@link SERVICES_DIRECTORY_VARIABLE} names, or `fromSource`, the
 * arguments that run its TypeScript, where the variable is unset.
 */
export function serviceArguments(
  file: "broker.mjs" | "websocket-relay.mjs",
  fromSource: ReadonlyArray<string>,
): Array<string> {
  const directory = process.env[SERVICES_DIRECTORY_VARIABLE];
  return directory === undefined || directory === ""
    ? [...fromSource]
    : [resolve(directory, file)];
}
