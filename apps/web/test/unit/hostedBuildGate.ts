import {
  ALLOW_MISSING_PREREQUISITES_ENV,
  prerequisitesAreRequired,
} from "@alcove/testkit/prerequisiteGate";

import {
  HOSTED_BUILD_COMMAND,
  hasHostedBuild,
  hostedOutput,
} from "../integration/prodServer";

/**
 * Whether the unit tests that read the hosted build have one to read. With no
 * build, throws in CI, whose web unit leg builds the app first, and returns
 * false elsewhere so those tests skip. A build that exists but lacks a file a
 * test reads fails that test.
 */
export function hostedBuildAvailable(
  built: boolean = hasHostedBuild,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!built && prerequisitesAreRequired(env))
    throw new Error(
      `No hosted web build at ${hostedOutput}, so the tests that read it would ` +
        `skip and this run would report a pass. Build it first with ` +
        `\`${HOSTED_BUILD_COMMAND}\`, or set ` +
        `${ALLOW_MISSING_PREREQUISITES_ENV}=1 to skip those tests.`,
    );
  return built;
}
