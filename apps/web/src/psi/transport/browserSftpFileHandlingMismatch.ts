/**
 * The browser's account of core's `BilateralModeMismatchError` on an SFTP
 * run, kept apart from the run connection so a page can name it without
 * loading the SSH client.
 */

import { UsageError, markStatesItsOwnNextStep } from "@alcove/core";

/** The alert's title when the partner handles the SFTP files differently. */
export const SFTP_FILE_HANDLING_MISMATCH_TITLE =
  "Your partner handles the exchange files differently";

/**
 * What happened and what to do when the partner's hello states a file
 * handling this browser does not run. Core's message names the configuration
 * keys, which the web app has no control for.
 */
export const SFTP_FILE_HANDLING_MISMATCH_MESSAGE =
  "Your partner's Alcove handles the exchange files on the SFTP server in a " +
  "way this browser does not run, such as keeping them after the exchange. " +
  "None of your data was sent. Ask your partner to run the exchange with " +
  "Alcove's default file handling, then try again, or run it with the " +
  "Alcove command-line tool instead.";

/**
 * A browser SFTP run stopped at the partner's hello over a file handling this
 * browser does not run: delete mode with the lock rendezvous is the only one
 * it runs. It has no cause, so no rendering of its chain names a
 * configuration key.
 */
export class BrowserSftpFileHandlingMismatchError extends UsageError {
  constructor() {
    super(SFTP_FILE_HANDLING_MISMATCH_MESSAGE);
    this.name = "BrowserSftpFileHandlingMismatchError";
    markStatesItsOwnNextStep(this);
  }
}
