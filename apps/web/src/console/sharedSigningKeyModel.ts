import {
  NEW_SIGNING_KEY_TRUST,
  REPLACE_SHARED_SIGNING_KEY,
  SHARED_SIGNING_KEY_CONSEQUENCE,
} from "@alcove/failure-causes/sharedSigningKey";
import {
  WORKING_FOLDER_KEY_PLACE,
  identityLocationLabel,
  signingFolderKeyPlace,
  signingFolderRemedy,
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

function keyPlace(shared: SharedSigningKey, key: SigningKeyInUse): string {
  if (shared === "workingFolder") return WORKING_FOLDER_KEY_PLACE;
  if (shared === "signingFolder" && key.account !== undefined)
    return signingFolderKeyPlace(key.account);
  return identityLocationLabel(key.location, key.account);
}

/** Whether `shared` is the key this exchange signs with where it signs. */
function isKeyInUse(shared: SharedSigningKey, key: SigningKeyInUse): boolean {
  if (key.location === undefined)
    return (
      shared === (key.account === undefined ? "workingFolder" : "signingFolder")
    );
  return shared === "picked" || shared === key.location.mount;
}

/** How to replace the key in use, as sentences; each path ends with a new key
 * in a folder the exchange does not share. */
function replacementSteps({
  location,
  account,
  onWindows,
}: SigningKeyInUse): string {
  const moveOut = `${REPLACE_SHARED_SIGNING_KEY}.`;
  if (location?.mount === "secrets")
    return `${moveOut} Make a new key in a folder your partner does not sync, and choose that file.`;
  if (location !== undefined)
    return `${moveOut} Make a new key in a folder your partner does not sync, and name that file in alcove.yaml.`;
  return onWindows && account === undefined
    ? `${moveOut} Then create a new key: the console keeps it in your Windows account's own folder.`
    : `${moveOut} ${signingFolderRemedy(onWindows)}. Then create a new key.`;
}

/** The warning's paragraphs for the keys the console found in the shared
 * folder. */
export function sharedSigningKeyParagraphs(
  sharedKeys: ReadonlyArray<SharedSigningKey>,
  key: SigningKeyInUse,
): Array<string> {
  const places = sharedKeys.map((shared) => keyPlace(shared, key));
  const found =
    places.length === 1
      ? `A folder this exchange shares holds your signing key: ${places[0]}.`
      : `A folder this exchange shares holds your signing keys: ${places.join("; ")}.`;
  const inUse = sharedKeys.some((shared) => isKeyInUse(shared, key));
  return [
    `${found} ${SHARED_SIGNING_KEY_CONSEQUENCE}`,
    inUse
      ? `You can still start. ${replacementSteps(key)} ${NEW_SIGNING_KEY_TRUST}`
      : "You can still start. This exchange does not sign with that key. " +
        "Move its file out of the shared folder, and have any partner who " +
        "trusts its fingerprint trust your other key's instead.",
  ];
}
