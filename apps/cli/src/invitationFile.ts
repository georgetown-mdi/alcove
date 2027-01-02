/**
 * The file `alcove invite` saves an invitation to at a terminal, in place of
 * printing it. It holds the shared secret.
 */

import { besideFile } from "@alcove/cli-contract/config-paths";
import {
  FileExistsError,
  writeFileOwnerOnly,
} from "@alcove/party-files/fileUtils";

/**
 * The name of the file an invitation made at `at` is saved to: `invitation-`
 * and the UTC time, to the second, then for a `copy` over 1 a hyphen and its
 * number.
 *
 * @internal exported for testing
 */
export function invitationFileName(at: Date, copy = 1): string {
  const compactUtc = at.toISOString().slice(0, 19).replace(/[-:]/g, "");
  return `invitation-${compactUtc}Z${copy > 1 ? `-${copy}` : ""}.txt`;
}

/**
 * Save `invitation` to a new owner-only file named for `at`
 * ({@link invitationFileName}) in the folder holding the configuration at
 * `configPath`, and return its path. A name something is already at, a link
 * included, is left alone and the next copy number tried.
 *
 * @throws the write's own error where it fails.
 */
export function saveInvitationFile(
  configPath: string,
  invitation: string,
  at: Date,
): string {
  for (let copy = 1; ; copy += 1) {
    const filePath = besideFile(configPath, invitationFileName(at, copy));
    try {
      writeFileOwnerOnly(filePath, `${invitation}\n`, { exclusive: true });
      return filePath;
    } catch (err) {
      if (!(err instanceof FileExistsError)) throw err;
    }
  }
}
