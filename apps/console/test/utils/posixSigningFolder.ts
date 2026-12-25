import { stubPlatform } from "./stubPlatform";

import type * as LocationModule from "@alcove/cli-contract/signing-identity-location";

/**
 * `@alcove/cli-contract/signing-identity-location` with the account's signing
 * folder the POSIX one, `$XDG_CONFIG_HOME/alcove`, whatever platform
 * {@link stubPlatform} set: a Windows path names no folder on the machine a
 * test runs on. Where Windows puts the folder is that module's own test.
 */
export function posixSigningFolder(
  actual: typeof LocationModule,
): typeof LocationModule {
  return {
    ...actual,
    locateSigningIdentity: (input) => {
      const { platform } = process;
      stubPlatform("linux");
      try {
        return actual.locateSigningIdentity(input);
      } finally {
        stubPlatform(platform);
      }
    },
  };
}
