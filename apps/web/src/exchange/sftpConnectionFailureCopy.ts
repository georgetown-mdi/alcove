/**
 * What a one-off browser SFTP run's alert says of a folder or an SFTP relay it
 * could not use, by whose each is: the inviter sets both, and an acceptor takes
 * the folder from the invitation and the relay from there or from its own entry.
 */

import { sanitizeErrorForDisplayWithStep } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import type { BrowserSftpFolderError } from "@psi/transport/browserSftpFolderError";
import type { ExchangeSeat } from "./exchangeRun";
import type { SftpRelayFailure } from "@psi/transport/browserSsh/browserSftpRelayFailure";

/** The alert's title when the connection to the SFTP relay never opened. */
export const SFTP_RELAY_NOT_REACHED_TITLE = "Could not reach the SFTP relay";

/** The alert's title when the SFTP relay could not reach the server. */
export const SFTP_SERVER_NOT_REACHED_TITLE =
  "The SFTP relay could not reach the SFTP server";

function folderStep(
  { problem, folder }: BrowserSftpFolderError,
  seat: ExchangeSeat,
): string {
  const ask =
    "ask the server's administrator to " +
    `${problem === "missing" ? "create" : "allow"} it, then choose Try again.`;
  if (seat === "inviter")
    return (
      "To use another folder, choose Change SFTP connection. If this one is " +
      `right, ${ask}`
    );
  return folder === ""
    ? "Your partner's invitation names no folder" +
        (problem === "missing"
          ? ", so this is the account's home directory. "
          : ". ") +
        `Ask your partner for a new invitation that names a folder, or ${ask}`
    : "The folder comes from your partner's invitation. Ask your partner " +
        `whether it is the right one. If it is, ${ask} If not, ask them for ` +
        "a new invitation.";
}

/** What the alert on `seat` says of `error`: what happened at the folder, which
 * can be the partner's text, and how this party gets past it. */
export function sftpFolderMessage(
  error: BrowserSftpFolderError,
  seat: ExchangeSeat,
): string {
  return sanitizeErrorForDisplayWithStep(
    new Error(error.happened),
    folderStep(error, seat),
  );
}

/** Whose the relay a run dialed is: this party's own, the one it entered for an
 * invitation, or the one the partner's invitation names. */
type RelaySource = "own" | "entered" | "invitation";

const RELAY_NAMED: Readonly<Record<RelaySource, string>> = {
  own: "your SFTP relay",
  entered: "the SFTP relay you entered",
  invitation: "the SFTP relay your partner's invitation names",
};

const USE_OWN_RELAY =
  "Or choose Back to your columns and enter an SFTP relay of your own.";

/** The alert for the relay at `relayUrl`. A page cannot tell a relay that is
 * not running from an unknown host, a wrong path, or one that refuses this
 * site, so the alert says only that this browser could not connect to it. */
export function sftpRelayNotUsableCopy(
  kind: Exclude<SftpRelayFailure["kind"], "relay-ended">,
  relayUrl: string,
  source: RelaySource,
): { title: string; message: string } {
  const relay = `${sanitizeForDisplay(relayUrl)}, ${RELAY_NAMED[source]}`;
  const partnerNames = source === "invitation";
  if (kind === "relay-not-reached")
    return {
      title: SFTP_RELAY_NOT_REACHED_TITLE,
      message:
        `This browser could not connect to ${relay}. ` +
        (partnerNames
          ? "Ask your partner whether the address is right, and whether the " +
            "relay is running and accepts connections from this site, then " +
            `choose Try again. ${USE_OWN_RELAY}`
          : "Check the address. If it is right, ask whoever runs the relay " +
            "whether it is running and accepts connections from this site, " +
            "then choose Try again."),
    };
  return {
    title: SFTP_SERVER_NOT_REACHED_TITLE,
    message:
      `This browser connected to ${relay}, but the relay could not connect ` +
      "to the SFTP server. " +
      (partnerNames
        ? "Ask your partner to check that the server is running and that the " +
          "relay has the server's address and port, then choose Try again. " +
          USE_OWN_RELAY
        : "Check the relay's address. If it is right, ask whoever runs the " +
          "relay to check that the server is running and that the relay has " +
          "the server's address and port, then choose Try again."),
  };
}
