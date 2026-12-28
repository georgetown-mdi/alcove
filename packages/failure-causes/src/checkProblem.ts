// What `alcove check` says of a file, folder, or setting a run would refuse,
// for its own report and for the console's page, which reads the check as JSON
// (docs/spec/CLI_STDOUT_LINES.md, The configuration check line). Each `shown`
// value is escaped by the caller. A sentence starts with a capital; a step
// follows "To fix, " and does not.

/** What a webrtc connection with no `role` is missing, and why it matters. */
export const WEBRTC_ROLE_MISSING =
  "this webrtc connection has no `role`: without it, a run cannot tell which " +
  "side of the exchange this is.";

/** What to do about {@link WEBRTC_ROLE_MISSING}. */
export const WEBRTC_ROLE_REMEDY =
  "Set `role: inviter` or `role: acceptor` on the connection block.";

/** What a run says a key file that is a mount point of its own cannot do. */
export const KEY_FILE_MOUNT_POINT_FACT =
  "is a mount point of its own, and saving the rotated key renames a new " +
  "file over it, which a mount point refuses";

/** What a key file, or a key kept elsewhere, is where its contents cannot be
 * read as one. */
export const KEY_MALFORMED_FACT =
  "is not a key file this version of Alcove can read";

/** The same where a newer version of Alcove wrote the contents. */
export const KEY_FORMAT_NEWER_FACT =
  "was written by a newer version of Alcove, in a format this version cannot " +
  "read";

/** What each cause of a file, a folder, or the configuration itself tells the
 * operator happened, at the path or for the reason shown. */
export const LOCAL_CHECK_CAUSE_SENTENCES = {
  fileMissing: (shown: string) => `There is no file at ${shown}.`,
  notAFile: (shown: string) => `${shown} is not a file.`,
  fileUnreadable: (shown: string) => `This process cannot read ${shown}.`,
  folderMissing: (shown: string) => `There is no folder at ${shown}.`,
  notAFolder: (shown: string) => `${shown} is not a folder.`,
  folderUnreachable: (shown: string) =>
    `This process could not read and write in the folder ${shown}.`,
  identityMalformed: (shown: string) =>
    `${shown} is not a signing key file this version of Alcove can read.`,
  identityFormatNewer: (shown: string) =>
    `The signing key file at ${shown} was written by a newer version of ` +
    "Alcove, in a format this version cannot read.",
  identityFormatOlder: (shown: string) =>
    `The signing key file at ${shown} is in an older format this version ` +
    "of Alcove cannot use.",
  identityKeyUnsupported: (shown: string) =>
    `The signing key file at ${shown} holds an ML-DSA-87 key, and this ` +
    "system cannot sign with ML-DSA-87.",
  identityNameDiffers: (shown: string) =>
    `The signing key at ${shown} is bound to a name other than ` +
    "linkage_terms.identity, so your partner would refuse it.",
  keyMalformed: (shown: string) => `${shown} ${KEY_MALFORMED_FACT}.`,
  keyFormatNewer: (shown: string) =>
    `The key file at ${shown} ${KEY_FORMAT_NEWER_FACT}.`,
  keyExpired: (shown: string) => `The shared secret in ${shown} has expired.`,
  keyFileMounted: (shown: string) =>
    `The key file ${shown} ${KEY_FILE_MOUNT_POINT_FACT}.`,
  connectionRoleMissing: () =>
    `${WEBRTC_ROLE_MISSING.charAt(0).toUpperCase()}${WEBRTC_ROLE_MISSING.slice(1)}`,
  settingUnusable: (shown: string) => `A run refuses this setting: ${shown}`,
  termsRefused: (shown: string) =>
    `Every exchange under these terms would be refused: ${shown}.`,
} as const;

/** One of the causes {@link LOCAL_CHECK_CAUSE_SENTENCES} words. */
export type LocalCheckCauseKind = keyof typeof LOCAL_CHECK_CAUSE_SENTENCES;

function lowerFirst(sentence: string): string {
  return `${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}`;
}

/**
 * What to do about terms every run refuses, corrected in `settings`.
 * `fromInvitation`: the exchange is set up from an invitation, so there may be
 * no stored key to make a terms update under.
 */
export function refusedTermsRemedy(
  settings: ReadonlyArray<string>,
  fromInvitation: boolean,
): string {
  const named = [...new Set(settings)].join(" and ");
  return fromInvitation
    ? `Agree with your partner on a correction to ${named}, then set the exchange up from a new invitation.`
    : `Agree with your partner on a correction to ${named}: one of you changes it and runs 'alcove terms update', and the other applies that with 'alcove terms apply'.`;
}

/** The step that changes the setting `shown` for a problem of `cause`.
 * `newInvitation` says another problem is remedied by a new invitation. */
export function changeSettingStep(
  cause: string,
  shown: string,
  newInvitation: boolean,
): string {
  if (cause === "connectionRoleMissing") return lowerFirst(WEBRTC_ROLE_REMEDY);
  if (cause === "termsRefused")
    return lowerFirst(refusedTermsRemedy([shown], newInvitation));
  if (cause === "settingUnusable")
    return `correct ${shown} in the config file.`;
  return `set ${shown} in the config file.`;
}

/** What follows the folder to mount in place of a key file mounted alone. */
export const INSTEAD_OF_THE_KEY_FILE = " instead of the key file alone";

/** The step that mounts the folder `shown` for a problem of `cause`, with
 * `atKeyFile` where the folder holds the key file. */
export function mountFolderStep(
  cause: string,
  shown: string,
  atKeyFile: boolean,
): string {
  if (cause === "keyFileMounted")
    return `mount the folder ${shown}${INSTEAD_OF_THE_KEY_FILE}.`;
  if (atKeyFile && cause === "folderUnreachable")
    return (
      `mount the folder ${shown} that holds the key ` +
      "file at that path, writable (for example without :ro): the run " +
      "saves the rotated key there, and this process could not write in it."
    );
  return (
    `mount ${shown} so this process can reach it; ` +
    "in a container, mount it at that path."
  );
}

/** The step for a missing shared folder `shown`, named by `setting`, that can
 * also be mounted at the fixed mount point `mountPoint`. */
export function mountPointStep(
  shown: string,
  mountPoint: string,
  setting: string,
): string {
  return (
    `mount the folder at ${shown}, or mount it at ${mountPoint} and set ` +
    `${setting} to ${mountPoint} in the config file.`
  );
}

/** The step that gives this process access to the path `shown`. */
export function grantAccessStep(cause: string, shown: string): string {
  return (
    "give the user this process runs as permission to " +
    `${cause === "folderUnreachable" ? "read and write in" : "read"} ` +
    `${shown}; in a container, that is the user the container runs as.`
  );
}

/** What may be wrong with a network folder Windows gave an unnamed error for. */
export const SHARE_SIGN_IN_POSSIBLE_CAUSE =
  "The account running Alcove may have no sign-in to the share. Windows gave " +
  "an error that Alcove has no name for, so the cause may be something else.";

/** What to do about {@link SHARE_SIGN_IN_POSSIBLE_CAUSE}. "That account" is
 * the one that runs the exchange, so the text before this names it. */
export const SHARE_SIGN_IN_STEP =
  "That account needs its own sign-in to the share, even if the folder opens " +
  "for you in File Explorer. If it has none, ask whoever runs the file server " +
  "to give it one. If it has one, check the path, and that this computer can " +
  "reach the file server.";

/** The step for a network folder `shown` that may refuse the sign-in of the
 * account that runs the exchange. */
export function signInToShareStep(shown: string): string {
  return (
    `run 'alcove doctor mount' on ${shown} as the account that will run the ` +
    `exchange. ${SHARE_SIGN_IN_STEP}`
  );
}

/** The step for a file a newer version of Alcove wrote. */
export const UPDATE_ALCOVE_STEP =
  "run the newer version of Alcove that wrote it.";

/**
 * What the next run (`run`), or `alcove check` and the console's page
 * (`check`), says of the note at `shown` that an earlier run left: that run
 * may have sent its data at `startedAt`, and saved no exchange record.
 */
export function unfinishedRunSentences(
  shown: string,
  startedAt: string | undefined,
  reader: "run" | "check",
): string {
  const at = startedAt === undefined ? "" : ` at ${startedAt}`;
  return (
    `An earlier run may have sent your data to your partner${at}, and no ` +
    "exchange record of it was saved. If that run is still going, it saves " +
    "its record when it ends. If not, and you keep an account of what you " +
    `disclose, add that run to it. Its note is at ${shown}, ` +
    (reader === "run"
      ? "and this run's own note replaces it when this run starts sending."
      : "and the next run reports it and then replaces it.")
  );
}

/** The step that makes a new shared secret with the partner. */
export const NEW_SHARED_SECRET_STEP =
  "make a new shared secret with your partner: one of you runs alcove " +
  "invite, and the other runs alcove accept with that invitation.";

/** The step for a key file whose shared secret has expired. */
export const EXPIRED_KEY_STEP = `remove the expired key file and ${NEW_SHARED_SECRET_STEP}`;
