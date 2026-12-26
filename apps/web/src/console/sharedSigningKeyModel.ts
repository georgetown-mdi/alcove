import {
  NEW_SIGNING_KEY_TRUST,
  REPLACE_SHARED_SIGNING_KEY,
  SHARED_SIGNING_KEY_CONSEQUENCE,
  UNUSED_SHARED_SIGNING_KEY_REMEDY,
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

function keyPlace({ place }: SharedSigningKey, key: SigningKeyInUse): string {
  if (place === "workingFolder") return WORKING_FOLDER_KEY_PLACE;
  if (place === "signingFolder" && key.account !== undefined)
    return signingFolderKeyPlace(key.account);
  return identityLocationLabel(key.location, key.account);
}

/** How to replace the key in use, as sentences; each path ends with a new key
 * in a folder the exchange does not share. Where only a copy of the signing
 * folder's key is shared, that folder's file goes too, or the console would go
 * on using it. */
function replacementSteps(
  sharedKeys: ReadonlyArray<SharedSigningKey>,
  { location, account, onWindows }: SigningKeyInUse,
): string {
  const moveOut = `${REPLACE_SHARED_SIGNING_KEY}.`;
  if (location?.mount === "secrets")
    return `${moveOut} Make a new key in a folder your partner does not sync, and choose that file.`;
  if (location !== undefined)
    return `${moveOut} Make a new key in a folder your partner does not sync, and name that file in alcove.yaml.`;
  if (
    account !== undefined &&
    !sharedKeys.some(({ place }) => place === "signingFolder")
  )
    return (
      `${REPLACE_SHARED_SIGNING_KEY}, and move its copy, ` +
      `${signingFolderKeyPlace(account)}, somewhere else. Then create a new key.`
    );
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
  const inUse = sharedKeys.some(({ signs }) => signs);
  return [
    `${found} ${SHARED_SIGNING_KEY_CONSEQUENCE}`,
    inUse
      ? `You can still start. ${replacementSteps(sharedKeys, key)} ${NEW_SIGNING_KEY_TRUST}`
      : "You can still start. This exchange does not sign with that key. " +
        UNUSED_SHARED_SIGNING_KEY_REMEDY,
  ];
}
