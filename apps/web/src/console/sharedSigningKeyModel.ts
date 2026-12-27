import {
  NEW_SIGNING_KEY_TRUST,
  SHARED_SIGNING_KEY_CONSEQUENCE,
} from "@alcove/failure-causes/sharedSigningKey";
import {
  WORKING_FOLDER_KEY_PLACE,
  identityLocationLabel,
  signingFolderKeyPlace,
} from "@psi/receiptsModel";

import type { SharedSigningKey } from "@psi/jobClient/signingIdentityClient";
import type { SigningKeyInUse } from "@psi/receiptsModel";

/**
 * The words of the warning beside the control that starts a shared-folder
 * exchange whose folder holds one of this party's signing keys.
 */

export const SHARED_SIGNING_KEY_TITLE =
  "Your partner can read your signing key";

/** Shown in place of the warning where the console did not say whether it
 * applies. */
export const SHARED_SIGNING_KEY_UNANSWERED =
  "The console could not check whether your signing key is in a folder this " +
  "exchange shares with your partner.";

function keyPlace({ place }: SharedSigningKey, key: SigningKeyInUse): string {
  if (place === "workingFolder") return WORKING_FOLDER_KEY_PLACE;
  if (place === "signingFolder" && key.account !== undefined)
    return signingFolderKeyPlace(key.account);
  if (place === "configuration" && key.location?.mount !== "configuration")
    return "the signing key file your alcove.yaml names";
  return identityLocationLabel(key.location, key.account);
}

/** The warning's paragraphs for the keys the console found in the shared
 * folder: what was found, then what to do. The advice leaves it to the reader
 * whether they sign with the key, so it is the same for every exchange. Two
 * files can hold one key, so the plural names files. */
export function sharedSigningKeyParagraphs(
  sharedKeys: ReadonlyArray<SharedSigningKey>,
  key: SigningKeyInUse,
): Array<string> {
  const places = sharedKeys.map((shared) => keyPlace(shared, key)).join("; ");
  const several = sharedKeys.length > 1;
  return [
    several
      ? `A folder this exchange shares holds signing key files of yours: ${places}. ` +
        "Your partner can read their private keys and sign as you, and may " +
        "already have copies."
      : `A folder this exchange shares holds your signing key: ${places}. ` +
        SHARED_SIGNING_KEY_CONSEQUENCE,
    `You can still start. Move ${several ? "these files" : "its file"}, and any ` +
      "other signing key of yours, out of the shared folder. " +
      `If you sign with ${several ? "one of these keys" : "this key"} ` +
      `or a copy of ${several ? "one" : "it"}, replace it: move every copy of ` +
      "it away, make a new key in a folder your partner does not sync, and " +
      "name the new file in alcove.yaml if alcove.yaml names the old one. " +
      `${NEW_SIGNING_KEY_TRUST} If you sign with another key, ask any partner ` +
      `who trusts ${several ? "one of these" : "this one"} to trust that key instead.`,
  ];
}
