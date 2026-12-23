/**
 * The `purpose` query value of a secrets-mount listing asked for while the
 * signing identity location is picked. A listing without it is a credential
 * browse, which leaves the console's own top-level names out; this one keeps
 * them, since an identity file is what that browse is for. Browser-safe: the
 * picker and the route both read it.
 */
export const SIGNING_IDENTITY_BROWSE_PURPOSE = "signing-identity";

/**
 * The `purpose` query value of a working-folder listing asked for while a
 * file to verify is picked. It keeps the console's own top-level names, the
 * run folders holding each exchange record among them.
 */
export const VERIFY_BROWSE_PURPOSE = "verify";

/**
 * The `purpose` query value of a working-folder listing asked for while a
 * partner's terms update is chosen. It lists the folder's own top level
 * only, and only the files there a terms update can be chosen from: no
 * folder, no dot-prefixed name, and none of the console's own files.
 */
export const TERMS_UPDATE_BROWSE_PURPOSE = "terms-update";

/**
 * The `purpose` query value of a working-folder listing asked for while a
 * partner's invitation file is chosen. It lists what
 * {@link TERMS_UPDATE_BROWSE_PURPOSE} lists.
 */
export const INVITATION_BROWSE_PURPOSE = "invitation";

/** What reading a file chosen in the working folder found other than its
 * text: the name holds no file the console offers there, one the console may
 * not read, or one past the read's bound. */
export type WorkingFolderFileStatus =
  "file-unavailable" | "file-unreadable" | "file-too-large";
