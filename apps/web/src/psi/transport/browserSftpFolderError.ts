/**
 * The browser's account of an exchange folder the SFTP server does not have,
 * or does not let the account use, kept apart from the run connection so a
 * page can name it without loading the SSH client.
 */

import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";

/** What stopped a run at one of its folders. */
export type SftpFolderProblem = "missing" | "not-readable" | "not-writable";

/** The alert's title when an exchange folder cannot be used. */
export const SFTP_FOLDER_UNUSABLE_TITLE =
  "A folder on the SFTP server could not be used";

/**
 * A browser SFTP run stopped at entry over `folder`, a path on the server, or
 * `""` for the account's home directory. The path can be the partner's, from
 * the invitation, so it is composed raw for the display sink to escape. A
 * missing folder is tagged with the catalog's `folder-missing` cause.
 */
export class BrowserSftpFolderError extends Error {
  override readonly name = "BrowserSftpFolderError";
  constructor(
    readonly problem: SftpFolderProblem,
    readonly folder: string,
  ) {
    const cause = {
      kind: "folder-missing",
      path: folder === "" ? "." : folder,
      code: "ENOENT",
    } as const;
    const place = folder === "" ? "its home directory" : `the folder ${folder}`;
    super(
      problem === "missing"
        ? `${failureCauseSentence(cause)} Ask your partner or the server's ` +
            "administrator which folder to use, then try again."
        : "The SFTP account is not allowed to " +
            `${problem === "not-readable" ? "read" : "write to"} ${place}. ` +
            "Ask the server's administrator to allow it, then try again.",
    );
    if (problem === "missing") markFailureCause(this, cause);
  }
}
