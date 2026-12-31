import { getLogger } from "@alcove/untrusted-text/logger";

import { openPeerMessageConnection } from "./peerMessageConnection";

import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import type { DataConnection } from "peerjs";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { HostKeyRefusedError } from "@alcove/errors/errors";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type Peer from "peerjs";
import type { PeerCloseOutcome } from "./waitForPeerClose";
import type { PresentedHostKey } from "@alcove/file-sync/sshHostKey";
import type { WebRtcPathFailure } from "./relayFallback";

const log = getLogger("runConnection");

/**
 * The open connection a run exchanges over, whichever transport opened it,
 * and the release of what that transport holds beside it. The owner wraps
 * `connection` in the key exchange, closes it (or the wrapper over it), and
 * calls `release`, in the order its own teardown needs.
 */
export interface RunConnection {
  /** The open connection to the partner, before the key exchange wraps it. */
  readonly connection: MessageConnection;
  /**
   * Free what the transport holds beside `connection`, leaving `connection`
   * open. On the PeerJS path that is the broker registration, freed with
   * `disconnect`. A WebSocket relay connection holds nothing beside its
   * socket, and an SFTP connection nothing beside its session, both of which
   * `connection` owns. A throw is logged by the caller.
   */
  readonly release: () => void;
  /**
   * The handshake role the transport's rendezvous assigned this party, where
   * the transport assigns one (file sync). The owner runs the key exchange and
   * the exchange in it, in place of a role fixed before the connection opened.
   */
  readonly handshakeRole?: HandshakeRole;
  /**
   * The channel the connection runs over, which decides how an equal-count
   * PSI role tie breaks (`breaksRoleTieOnIdentity`); absent, `webrtc`. The
   * partner sets the same from its own channel, so the two agree.
   */
  readonly channel?: ConnectionConfig["channel"];
  /** Called once the exchange has completed, before `connection` closes. */
  readonly onExchangeCompleted?: () => void;
  /**
   * The SFTP server's host key as this party observed and checked it, which
   * the owner advertises in the authenticated terms exchange
   * (docs/spec/SFTP_CONNECTION.md, Cross-party fingerprint reconciliation).
   */
  readonly observedHostKey?: PresentedHostKey;
  /**
   * The refusal of the SFTP server's host key that this connection met at any
   * moment, its close included, or undefined where it met none. It resolves
   * once `connection` has closed, and never rejects.
   */
  readonly refusedHostKey?: () => Promise<HostKeyRefusedError | undefined>;
  /**
   * The authenticated abort marker of a file-sync connection, which tells a
   * waiting partner this party's run failed or was cancelled
   * (docs/spec/CHANNEL_SECURITY.md, Authenticated abort marker). A live
   * channel has none: its close already tells the partner.
   */
  readonly abortMarker?: RunAbortMarker;
}

/** What {@link RunConnection.abortMarker} offers the owner. */
export interface RunAbortMarker {
  /** Arm the marker from the key exchange's session key, in this party's
   * handshake role. */
  arm: (
    sessionKey: Uint8Array<ArrayBuffer>,
    role: HandshakeRole,
  ) => Promise<void>;
  /** Write this party's marker; best-effort, and it never rejects. */
  write: () => Promise<void>;
  /** Declare that no marker is coming, so the close does not wait for one. */
  seal: () => void;
}

/** What {@link openPeerRunConnection} takes beside the peer and its channel. */
export interface PeerRunConnectionOptions {
  /** Cuts the clean close's wait for the peer short, and, with
   * `closeChannelOnAbort`, the open itself. */
  signal: AbortSignal;
  /** Reports how a flushing close's wait for the peer ended, once. */
  onCloseOutcome: (outcome: PeerCloseOutcome) => void;
  /** Disconnect from the broker on the first inbound frame, keeping the data
   * channel open for the exchange. */
  dropBrokerOnFirstFrame?: boolean;
  /** Close the channel at once when `signal` aborts while it opens, and
   * refuse to open on a signal already aborted. Without it an abort waits for
   * the open to settle. */
  closeChannelOnAbort?: boolean;
  /** Takes a channel that did not open as a path failure
   * ({@link openPeerMessageConnection}). */
  onPathFailed?: (failure: WebRtcPathFailure) => void;
  /** The partner opened the channel, so its settings are read once it is open
   * ({@link openPeerMessageConnection}). */
  partnerOpenedChannel?: boolean;
}

/**
 * Open the {@link MessageConnection} over a PeerJS data channel the
 * rendezvous produced, as a {@link RunConnection}. Its `release` disconnects
 * the peer and never destroys it: `destroy()` goes through the abrupt
 * `RTCPeerConnection.close()`, which discards buffered outbound data and
 * would drop the final frame a flushing close may still have in flight.
 *
 * Atomic: when the open fails or is aborted, the channel is closed and the
 * peer disconnected before the promise rejects.
 */
export async function openPeerRunConnection(
  peer: Peer,
  conn: DataConnection,
  options: PeerRunConnectionOptions,
): Promise<RunConnection> {
  const { signal, onCloseOutcome } = options;
  const dropBrokerOnFirstFrame = options.dropBrokerOnFirstFrame === true;
  const closeChannelOnAbort = options.closeChannelOnAbort === true;

  // Fires from a PeerJS listener no caller can catch, and a failed early
  // disconnect must not fail the exchange: `release` disconnects again.
  const dropBroker = () => {
    try {
      peer.disconnect();
    } catch (err) {
      log.error("early broker disconnect failed:", err);
    }
  };
  const release = () => {
    if (dropBrokerOnFirstFrame) conn.off("data", dropBroker);
    peer.disconnect();
  };

  let abandoned = false;
  const abandon = () => {
    if (abandoned) return;
    abandoned = true;
    if (dropBrokerOnFirstFrame) conn.off("data", dropBroker);
    try {
      conn.close();
    } catch (err) {
      log.error("closing a channel that did not open failed:", err);
    }
    try {
      peer.disconnect();
    } catch (err) {
      log.error(
        "disconnecting the peer of a channel that did not open failed:",
        err,
      );
    }
  };

  if (closeChannelOnAbort && signal.aborted) {
    abandon();
    throw new Error("opening the connection to the other party was aborted");
  }
  if (closeChannelOnAbort) signal.addEventListener("abort", abandon);
  try {
    if (dropBrokerOnFirstFrame) conn.once("data", dropBroker);
    const connection = await openPeerMessageConnection(conn, {
      onCloseOutcome,
      signal,
      ...(options.onPathFailed !== undefined && {
        onPathFailed: options.onPathFailed,
      }),
      ...(options.partnerOpenedChannel === true && {
        partnerOpenedChannel: true,
      }),
    });
    return { connection, release };
  } catch (error) {
    abandon();
    throw error;
  } finally {
    if (closeChannelOnAbort) signal.removeEventListener("abort", abandon);
  }
}
