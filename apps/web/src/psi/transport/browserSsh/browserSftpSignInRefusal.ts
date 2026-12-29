/**
 * The refusals that stop a browser SFTP run before it signs in, by the
 * recovery a run's alert offers for each, kept apart from the SSH client so a
 * page can name them without loading it.
 */

import { UsageError, markStatesItsOwnNextStep } from "@alcove/errors/errors";

import {
  BrowserSshPasswordNotOfferedError,
  BrowserSshPasswordRefusedError,
  BrowserSshSignInUnfinishedError,
} from "./browserSshErrors";
import { BrowserHostKeyFirstUseRefusedError } from "./browserHostKeyTrust";

/**
 * A password run was started with an empty password, refused before the
 * relay is dialed. The message states the next step
 * (`markStatesItsOwnNextStep`).
 */
export class BrowserSftpPasswordMissingError extends UsageError {
  constructor() {
    super(
      "No password was entered for the SFTP server. Enter it, then run the exchange again.",
    );
    markStatesItsOwnNextStep(this);
  }
}

/**
 * What an alert offers for a refused sign-in: `retry` where running again
 * unchanged asks the operator again, `change-connection` where the fix is in
 * this party's SFTP connection, and `none` where the message's step is
 * outside this application.
 */
export type BrowserSftpSignInRecovery = "retry" | "change-connection" | "none";

/**
 * The recovery for `error` when it is a browser SFTP sign-in refusal: a
 * declined first-use question, an empty or refused password, a password sign-in
 * that did not finish, or a server that takes no password. Undefined for any
 * other error.
 */
export function browserSftpSignInRecovery(
  error: unknown,
): BrowserSftpSignInRecovery | undefined {
  if (error instanceof BrowserHostKeyFirstUseRefusedError) return "retry";
  if (
    error instanceof BrowserSftpPasswordMissingError ||
    error instanceof BrowserSshPasswordRefusedError ||
    (error instanceof BrowserSshSignInUnfinishedError &&
      error.credential === "password")
  )
    return "change-connection";
  if (error instanceof BrowserSshPasswordNotOfferedError) return "none";
  return undefined;
}
