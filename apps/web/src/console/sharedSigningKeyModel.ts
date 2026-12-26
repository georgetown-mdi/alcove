import {
  NEW_SIGNING_KEY_TRUST,
  REPLACE_SHARED_SIGNING_KEY,
  REPLACE_SHARED_SIGNING_KEY_COPIES,
  SHARED_SIGNING_KEYS_CONSEQUENCE,
  SHARED_SIGNING_KEY_CONSEQUENCE,
  UNUSED_SHARED_SIGNING_KEYS_REMEDY,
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

const NAME_NEW_KEY =
  "Make a new key in a folder your partner does not sync, and name that file " +
  "in alcove.yaml.";

/** What to do where the console cannot tell whether the exchange signs with any
 * of `count` shared keys: right whether it does or not. */
function untoldSteps(count: number): string {
  const [files, one] =
    count === 1 ? ["its file", "it"] : ["their files", "one of them"];
  return (
    "You can still start. The console could not tell which signing key your " +
    `alcove.yaml names. Move ${files} out of the shared folder. If this ` +
    `exchange signs with ${one}, make a new key in a folder your partner does ` +
    `not sync, and name that file in alcove.yaml. ${NEW_SIGNING_KEY_TRUST}`
  );
}

/** How to replace the key in use, as sentences, `inUse` being the shared files
 * that hold it; each path ends with a new key in a folder the exchange does not
 * share. Where only a copy of the signing folder's key is shared, that folder's
 * file goes too, or the console would go on using it. */
function replacementSteps(
  inUse: ReadonlyArray<SharedSigningKey>,
  { location, account, onWindows }: SigningKeyInUse,
): string {
  const replace =
    inUse.length > 1
      ? REPLACE_SHARED_SIGNING_KEY_COPIES
      : REPLACE_SHARED_SIGNING_KEY;
  const moveOut = `${replace}.`;
  if (inUse.some(({ namedInFile }) => namedInFile))
    return `${moveOut} ${NAME_NEW_KEY}`;
  if (location?.mount === "secrets")
    return `${moveOut} Make a new key in a folder your partner does not sync, and choose that file.`;
  if (location !== undefined) return `${moveOut} ${NAME_NEW_KEY}`;
  if (
    account !== undefined &&
    !inUse.some(({ place }) => place === "signingFolder")
  )
    return (
      `${replace}, and move its copy, ` +
      `${signingFolderKeyPlace(account)}, somewhere else. Then create a new key.`
    );
  return onWindows && account === undefined
    ? `${moveOut} Then create a new key: the console keeps it in your Windows account's own folder.`
    : `${moveOut} ${signingFolderRemedy(onWindows)}. Then create a new key.`;
}

/** The warning's paragraphs for the keys the console found in the shared
 * folder: what was found, then what to do about any key the exchange does not
 * sign with, then about the one it does. That order is the one to act in: with
 * the key in use gone and another left behind, the console would sign with the
 * other where a new key was to be made. Where the console could not tell which
 * key signs, one paragraph covers both. */
export function sharedSigningKeyParagraphs(
  sharedKeys: ReadonlyArray<SharedSigningKey>,
  key: SigningKeyInUse,
): Array<string> {
  const untold = sharedKeys.some(({ signs }) => signs === undefined);
  const inUse = sharedKeys.filter(({ signs }) => signs === true);
  const unused = sharedKeys.filter(({ signs }) => signs === false);
  const named = (keys: ReadonlyArray<SharedSigningKey>) =>
    keys.map((shared) => keyPlace(shared, key));
  const places = named(sharedKeys).join("; ");
  const severalKeys = sharedKeys.length > 1 && (untold || unused.length > 0);
  const holds =
    sharedKeys.length === 1
      ? "your signing key"
      : severalKeys
        ? "your signing keys"
        : "your signing key in more than one place";
  const paragraphs = [
    `A folder this exchange shares holds ${holds}: ${places}. ` +
      (severalKeys
        ? SHARED_SIGNING_KEYS_CONSEQUENCE
        : SHARED_SIGNING_KEY_CONSEQUENCE),
  ];
  if (untold) return [...paragraphs, untoldSteps(sharedKeys.length)];
  if (unused.length > 0) {
    const which =
      sharedKeys.length === 1
        ? "that key"
        : inUse.length === 0
          ? "those keys"
          : named(unused).join(" or ");
    paragraphs.push(
      `You can still start. This exchange does not sign with ${which}. ` +
        (unused.length === 1
          ? UNUSED_SHARED_SIGNING_KEY_REMEDY
          : UNUSED_SHARED_SIGNING_KEYS_REMEDY),
    );
  }
  if (inUse.length > 0) {
    const signsWith =
      unused.length === 0
        ? ""
        : inUse.length === 1
          ? `This exchange signs with ${named(inUse)[0]}. `
          : `This exchange signs with the key kept as ${named(inUse).join(" and as ")}. `;
    paragraphs.push(
      `${unused.length === 0 ? "You can still start. " : ""}${signsWith}${replacementSteps(inUse, key)} ${NEW_SIGNING_KEY_TRUST}`,
    );
  }
  return paragraphs;
}
