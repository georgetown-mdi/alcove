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
 * missing folder is tagged with the catalog's `sftp-folder-missing` cause. Its
 * message adds a saved exchange's step to `happened`; an alert on a run that
 * can change the folder, or whose folder is the partner's, states its own.
 */
export class BrowserSftpFolderError extends Error {
  override readonly name = "BrowserSftpFolderError";
  /** What happened at the folder, with no step. */
  readonly happened: string;
  constructor(
    readonly problem: SftpFolderProblem,
    readonly folder: string,
  ) {
    const cause = {
      kind: "sftp-folder-missing",
      path: folder === "" ? "." : folder,
    } as const;
    const place = folder === "" ? "its home directory" : `the folder ${folder}`;
    const happened =
      problem === "missing"
        ? failureCauseSentence(cause)
        : "The SFTP account is not allowed to " +
          `${problem === "not-readable" ? "read" : "write to"} ${place}.`;
    super(
      `${happened} ` +
        (problem === "missing"
          ? "Ask your partner or the server's administrator which folder to " +
            "use, then try again."
          : "Ask the server's administrator to allow it, then try again."),
    );
    this.happened = happened;
    if (problem === "missing") markFailureCause(this, cause);
  }
}
