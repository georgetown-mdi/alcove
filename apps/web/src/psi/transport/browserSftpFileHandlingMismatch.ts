/**
 * The browser's account of core's `BilateralModeMismatchError` on an SFTP
 * run, kept apart from the run connection so a page can name it without
 * loading the SSH client.
 */

import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { UsageError } from "@alcove/errors/errors";

import type { FailureCauseOfKind } from "@alcove/failure-causes/failureCause";

/** The alert's title when the partner handles the SFTP files differently. */
export const SFTP_FILE_HANDLING_MISMATCH_TITLE =
  "Your partner handles the exchange files differently";

/**
 * A browser SFTP run stopped at the partner's hello over a file handling this
 * browser does not run: delete mode with the lock rendezvous is the only one
 * it runs. Its message is the catalog's sentence for the
 * `file-handling-mismatch` cause it is tagged with, and it has no `cause`
 * link, so no rendering of its chain names core's configuration key.
 */
export class BrowserSftpFileHandlingMismatchError extends UsageError {
  constructor(cause: FailureCauseOfKind<"file-handling-mismatch">) {
    super(failureCauseSentence(cause));
    this.name = "BrowserSftpFileHandlingMismatchError";
    markFailureCause(this, cause);
  }
}
