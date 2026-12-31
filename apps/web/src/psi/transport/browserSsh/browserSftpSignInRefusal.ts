/**
 * The refusals that stop a browser SFTP run before it signs in, by the
 * recovery a run's alert offers for each and by what is known of how the
 * sign-in ended, kept apart from the SSH client so a page can name them
 * without loading it.
 */

import {
  UsageError,
  causeChainSome,
  markStatesItsOwnNextStep,
} from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { findInCauseChain } from "@alcove/errors/failureAnnotation";

import {
  BrowserSshAuthenticationRefusedError,
  BrowserSshPasswordNotOfferedError,
  BrowserSshPasswordRefusedError,
  BrowserSshSignInKeyUnusableError,
  BrowserSshSignInUnfinishedError,
} from "./browserSshErrors";
import { BrowserHostKeyFirstUseRefusedError } from "./browserHostKeyTrust";
import { isBrowserHostKeyMismatch } from "./browserHostKeyMismatch";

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

/** A key-file run was started with no key file opened, refused before the
 * relay is dialed. */
export class BrowserSftpKeyFileMissingError extends UsageError {
  constructor() {
    super(
      "No private key file was chosen for the SFTP server. Choose it, then run the exchange again.",
    );
    markStatesItsOwnNextStep(this);
  }
}

/** A run of a saved exchange was given nothing to sign in with, and this
 * browser remembers nothing for it, refused before the relay is dialed. */
export class ManagedSftpSignInMissingError extends UsageError {
  constructor() {
    super(
      "This browser has no private key or password saved for this exchange's SFTP server, so the run did not connect. Give one on the exchange's page, under SFTP sign-in.",
    );
    markStatesItsOwnNextStep(this);
  }
}

const SFTP_ACCOUNT_CHANGED = "The SFTP server, username, or relay was changed";

const NOT_YOUR_CHANGE_STEP =
  "If you did not make the change, remove the exchange and import your own " +
  "backup.";

/** Why a sign-in given for a saved exchange was not used for a run, or not
 * saved: what it signs in to was changed since, by an import or an edit on the
 * page. */
export function givenSignInOutdatedText(refused: "used" | "saved"): string {
  return (
    `${SFTP_ACCOUNT_CHANGED} after you gave the sign-in, so it was not ` +
    `${refused}. Give it again. ${NOT_YOUR_CHANGE_STEP}`
  );
}

/** A run of a saved exchange was given a sign-in for another host, port, user
 * name or relay than its stored record names, or started from a record that
 * names another, refused before the relay is dialed. An import or the page's
 * Connection settings changed them on the stored record. It is recorded as a
 * run with nothing to sign in with; what this browser remembers since the
 * change is not used. `signIn` is what the run had to sign in with. */
export class ManagedSftpAccountChangedError extends UsageError {
  constructor(signIn: "given" | "remembered") {
    super(
      signIn === "given"
        ? givenSignInOutdatedText("used")
        : `${SFTP_ACCOUNT_CHANGED} as the run started, so the run did not ` +
            "sign in. Run the exchange again, and give the sign-in if the " +
            `page asks for it. ${NOT_YOUR_CHANGE_STEP}`,
    );
    markStatesItsOwnNextStep(this);
  }
}

/**
 * What an alert offers for a refused sign-in: `retry` where running again
 * unchanged asks the operator again, and `change-connection` where the fix is
 * in what this party signs in with.
 */
export type BrowserSftpSignInRecovery = "retry" | "change-connection";

/**
 * The recovery for `error` when it is a browser SFTP sign-in refusal: a
 * declined first-use question, or a password or a person's own key file that
 * was missing, refused, not taken by the server or not signed in with. A saved
 * exchange's own key is not among them. Undefined for any other error.
 */
export function browserSftpSignInRecovery(
  error: unknown,
): BrowserSftpSignInRecovery | undefined {
  if (error instanceof BrowserHostKeyFirstUseRefusedError) return "retry";
  if (
    error instanceof BrowserSftpPasswordMissingError ||
    error instanceof BrowserSftpKeyFileMissingError ||
    error instanceof BrowserSshPasswordRefusedError ||
    error instanceof BrowserSshPasswordNotOfferedError ||
    ((error instanceof BrowserSshAuthenticationRefusedError ||
      error instanceof BrowserSshSignInUnfinishedError ||
      error instanceof BrowserSshSignInKeyUnusableError) &&
      error.credential !== "key")
  )
    return "change-connection";
  return undefined;
}

/** The link of `error`'s cause chain that {@link browserSftpSignInRecovery}
 * has a recovery for: a refusal met while the run was under way is wrapped. */
export function browserSftpSignInRefusalIn(error: unknown): unknown {
  return findInCauseChain(error, (link) =>
    browserSftpSignInRecovery(link) === undefined ? undefined : link,
  );
}

/**
 * Mark a changed host key's refusal or a sign-in refusal, so that the alert
 * shows it with its own browser step (`hasRecoveryHint`) in place of the fixed
 * partner-verification or temporary-connection copy. Any other error is left
 * as it is.
 */
export function markBrowserSftpRefusal(error: Error): void {
  if (
    isBrowserHostKeyMismatch(error) ||
    browserSftpSignInRecovery(error) !== undefined
  )
    markStatesItsOwnNextStep(error);
}

/**
 * How a sign-in to the SFTP server failed: the server refused it or takes no
 * password, the server ended the connection during it, the connection ended or
 * the connect deadline passed during it and the server is not known to have
 * ended it, this browser could not sign with its key and so offered none, or a
 * saved exchange had nothing to sign in with to the server it names.
 */
export type BrowserSftpSignInFailure =
  "refused" | "server-ended" | "ended" | "key-unusable" | "missing";

/** The failures that have no failure cause, by the class that states each. */
const SIGN_IN_FAILURES_BY_CLASS = [
  [BrowserSshSignInKeyUnusableError, "key-unusable"],
  [BrowserSshPasswordNotOfferedError, "refused"],
  [ManagedSftpSignInMissingError, "missing"],
  [ManagedSftpAccountChangedError, "missing"],
] as const;

/**
 * The {@link BrowserSftpSignInFailure} of `error`, read from its failure cause
 * and its classes through the `cause` chain and never from a message, or
 * undefined for any other error.
 */
export function browserSftpSignInFailure(
  error: unknown,
): BrowserSftpSignInFailure | undefined {
  switch (failureCauseOf(error)?.kind) {
    case "sftp-sign-in-refused":
      return "refused";
    case "sftp-sign-in-unfinished":
      return causeChainSome(
        error,
        (link) =>
          link instanceof BrowserSshSignInUnfinishedError && link.serverEnded,
      )
        ? "server-ended"
        : "ended";
    default:
      return SIGN_IN_FAILURES_BY_CLASS.find(([raised]) =>
        causeChainSome(error, (link) => link instanceof raised),
      )?.[1];
  }
}
