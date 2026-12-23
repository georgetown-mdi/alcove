/** Opt-out for a run where a prerequisite is knowingly absent. */
export const ALLOW_MISSING_PREREQUISITES_ENV =
  "ALCOVE_ALLOW_MISSING_TEST_PREREQUISITES";

/**
 * Whether this environment is supposed to supply every test prerequisite. CI
 * runners are provisioned to a spec, so a missing prerequisite there is a
 * failure; anywhere else it is a fact about the machine.
 *
 * Every gate that decides this the same way calls it, so the one opt-out covers
 * them all: a missing `openssl`, and the hosted web build the web unit tests
 * read.
 */
export function prerequisitesAreRequired(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env[ALLOW_MISSING_PREREQUISITES_ENV] === "1") return false;
  return env.CI !== undefined && env.CI !== "" && env.CI !== "false";
}
