/**
 * What the SFTP relay did to a browser run's first connection, attached to the
 * error that ended it, so that an alert can name the relay it dialed. A relay
 * lost later in a run attaches nothing.
 */

import {
  annotate,
  annotationKey,
  annotationOf,
  findInCauseChain,
} from "@alcove/errors/failureAnnotation";
import { TimeoutError } from "@alcove/connection-settings/promise";

import {
  BrowserSshRelayClosedError,
  BrowserSshRelayTextMessageError,
  RELAY_CLOSE_SERVER_UNREACHABLE,
  relayCloseText,
} from "./browserSshErrors";

/** How a browser run's first connection ended at its SFTP relay. */
export interface SftpRelayFailure {
  /** `relay-not-reached` where the connection to the relay never opened,
   * `server-not-reached` where the relay closed it to say that it could not
   * reach the server (close code 4001 before the server had sent anything), and
   * `relay-ended` where the relay ended it in any other way. */
  kind: "relay-not-reached" | "server-not-reached" | "relay-ended";
  /** The relay's address as dialed, which can be the partner's text. */
  relayUrl: string;
  /** What was raised, unescaped and with no step. */
  report: string;
}

const RELAY_NOT_OPENED = annotationKey<true>("SFTP relay not opened");

const RELAY_FAILURE = annotationKey<SftpRelayFailure>("SFTP relay failure");

/** Mark `reason`, which ended the wait for the connection to the relay to
 * open. */
export function markRelayNotOpened(reason: unknown): void {
  if (reason instanceof Error) annotate(reason, RELAY_NOT_OPENED, true);
}

function relayFailureKind(link: object): SftpRelayFailure["kind"] | undefined {
  if (link instanceof BrowserSshRelayClosedError) {
    if (!link.opened) return "relay-not-reached";
    return link.code === RELAY_CLOSE_SERVER_UNREACHABLE && !link.serverAnswered
      ? "server-not-reached"
      : "relay-ended";
  }
  if (link instanceof BrowserSshRelayTextMessageError) return "relay-ended";
  return link instanceof TimeoutError &&
    annotationOf(link, RELAY_NOT_OPENED, { ownOnly: true }) === true
    ? "relay-not-reached"
    : undefined;
}

/** Attach to `error`, which ended a connection through the relay at
 * `relayUrl`, what the relay did, where its chain says. */
export function markSftpRelayFailure(error: unknown, relayUrl: string): void {
  if (!(error instanceof Error)) return;
  const failure = findInCauseChain(error, (link) => {
    const kind = relayFailureKind(link);
    if (kind === undefined) return undefined;
    const report =
      link instanceof BrowserSshRelayClosedError
        ? relayCloseText(link.code, link.reason, link.opened)
        : (link as Error).message;
    return { kind, relayUrl, report };
  });
  if (failure !== undefined) annotate(error, RELAY_FAILURE, failure);
}

/** What {@link markSftpRelayFailure} attached to `error` or a link of its
 * cause chain. */
export function sftpRelayFailureOf(
  error: unknown,
): SftpRelayFailure | undefined {
  return annotationOf(error, RELAY_FAILURE);
}
