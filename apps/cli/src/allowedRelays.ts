// The words a CLI run, the acceptance review and `alcove relay check` use for
// the TURN and WebSocket relay urls `connection.allowed_relays` keeps and
// leaves out (`selectRunRelay` in core). Operator page:
// docs/EXCHANGE_REFERENCE.md, connection.allowed_relays.

import { LEFT_OUT_BY_CONNECTION_ALLOWED_RELAYS } from "@alcove/core/relayCheck";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type {
  RunRelaySelection,
  RunTurnServer,
  RunWebSocketRelay,
} from "@alcove/core/relayCredential";

/** The mark of a TURN url the setting keeps. */
export const KEPT_BY_ALLOWED_RELAYS = "kept by connection.allowed_relays";

/** The mark of a TURN url the setting leaves out. */
export const LEFT_OUT_BY_ALLOWED_RELAYS = LEFT_OUT_BY_CONNECTION_ALLOWED_RELAYS;

/** What the setting decides, and what it does not. */
export const ALLOWED_RELAYS_SCOPE =
  "connection.allowed_relays decides which relays your side connects " +
  "through, enrolls at, and names in the invitations it creates; your own " +
  "connection.relay_registrar, where set, still receives each rotated " +
  "relay key. Your partner's side can still connect through a relay it " +
  "leaves out. The setting covers relay servers only: the STUN servers " +
  "a run lists are still contacted.";

/** What to do when a run that left relays out did not connect. */
export const ALLOWED_RELAYS_REMEDY =
  "to let a run try a relay left out, add its host to " +
  "connection.allowed_relays, or remove the setting";

/** A relay url as a run's own line names it: an invitation's escaped. */
export function runTurnUrlForDisplay(
  server: RunTurnServer | RunWebSocketRelay,
): string {
  return server.source === "own"
    ? server.url
    : redactAndSanitizeForDisplay(server.url);
}

function urlList(
  servers: ReadonlyArray<RunTurnServer | RunWebSocketRelay>,
): string {
  return servers.map(runTurnUrlForDisplay).join(", ");
}

/**
 * The line a run prints when the connection sets `allowed_relays`: the TURN
 * and WebSocket relay urls it keeps and the ones it leaves out, then
 * {@link ALLOWED_RELAYS_SCOPE}.
 */
export function allowedRelaysRunNotice(selection: RunRelaySelection): string {
  const kept = [...(selection.turn ?? []), ...(selection.websocket ?? [])];
  const leftOut = [
    ...(selection.turnLeftOut ?? []),
    ...(selection.websocketLeftOut ?? []),
  ];
  const keeps =
    kept.length === 0 ? "keeps no relay url" : `keeps ${urlList(kept)}`;
  const leaves =
    leftOut.length === 0 ? "leaves out none" : `leaves out ${urlList(leftOut)}`;
  return `connection.allowed_relays ${keeps} and ${leaves} for this run. ${ALLOWED_RELAYS_SCOPE}`;
}
