import Peer from "peerjs";

import { deriveRendezvousPeerId } from "@alcove/webrtc/rendezvous";

import type { DataConnection } from "peerjs";

/** The two connected peers and their open data channels from a backend-free
 * rendezvous: the inviter is the PSI responder (it listens), the acceptor the
 * PSI initiator (it dials). Each side holds its own `Peer` and its own view of
 * the `DataConnection`. */
export interface RendezvousPair {
  inviterPeer: Peer;
  acceptorPeer: Peer;
  /** The responder's (inviter's) view of the open connection. */
  inviterConn: DataConnection;
  /** The initiator's (acceptor's) view of the open connection. */
  acceptorConn: DataConnection;
}

/** Where the PeerJS coordination server lives. */
export interface BrokerAddress {
  address: string;
  port: number;
}

/** Resolve once `peer` has registered with the broker (its `open` event).
 * Settles exactly once and detaches both listeners, so an `open` and an `error`
 * firing in the same tick cannot both resolve and reject the promise. */
function peerOpened(peer: Peer): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (action: () => void) => {
      if (settled) return;
      settled = true;
      peer.off("open", onOpen);
      peer.off("error", onError);
      action();
    };
    const onOpen = () => settle(resolve);
    const onError = (err: unknown) =>
      settle(() => reject(err instanceof Error ? err : new Error(String(err))));
    peer.once("open", onOpen);
    peer.once("error", onError);
  });
}

/**
 * Stand up the backend-free rendezvous both `invitedPSI` and production use: a
 * fresh shared secret stands in for the invitation, and both peer ids are
 * derived from it -- no `/api/psi/*` session. The inviter (PSI responder) listens
 * on its derived id; the acceptor (PSI initiator) dials it. Resolves once both
 * `DataConnection`s are open.
 *
 * Hermetic ICE: both peers run in one browser on one machine, so a loopback
 * host candidate is all they need. No STUN/TURN configured, so the exchange
 * reaches no external server (PeerJS's default would otherwise reach public
 * Google STUN) -- which is why the browser project also disables Chromium's
 * mDNS host-candidate obfuscation (vite.config.ts), since a `.local` name
 * cannot otherwise resolve. Production configures real STUN for cross-network
 * peers (src/psi/transport/rendezvous.ts).
 */
export async function connectRendezvousPair(
  sharedSecret: string,
  broker: BrokerAddress,
): Promise<RendezvousPair> {
  const inviterId = await deriveRendezvousPeerId(sharedSecret, "inviter");
  const acceptorId = await deriveRendezvousPeerId(sharedSecret, "acceptor");

  // The error a PeerJS peer emits for a failed WebRTC step keeps none of the
  // browser's exception, which only its error log shows; the log is kept here
  // so a failure can name it. PeerJS holds one logger per page, so a later pair
  // replaces this one.
  const peerErrorLog: Array<string> = [];
  const peerOptions = {
    host: broker.address,
    path: "/api/",
    port: broker.port,
    config: { iceServers: [] },
    debug: 1 as const,
    logFunction: (_level: unknown, ...logged: Array<unknown>) => {
      peerErrorLog.push(logged.map(String).join(" "));
    },
  };
  const peerFailed = (side: string, err: unknown): Error =>
    new Error(
      `the ${side}'s peer failed before the pair connected: ` +
        `${String(err)}; PeerJS logged: ${peerErrorLog.join(" | ") || "nothing"}`,
      { cause: err },
    );

  const inviterPeer = new Peer(inviterId, peerOptions);
  await peerOpened(inviterPeer);

  // Listen for the acceptor's inbound connection before it dials. Settles once
  // and detaches both listeners, so a late post-open peer error cannot reject
  // after the promise has resolved (which would leak into the runner).
  const inviterConnPromise: Promise<DataConnection> = new Promise(
    (resolve, reject) => {
      let settled = false;
      const settle = (action: () => void) => {
        if (settled) return;
        settled = true;
        inviterPeer.off("connection", onConnection);
        inviterPeer.off("error", onError);
        action();
      };
      const onConnection = (conn: DataConnection) =>
        conn.once("open", () => settle(() => resolve(conn)));
      const onError = (err: unknown) =>
        settle(() => reject(peerFailed("inviter", err)));
      inviterPeer.on("connection", onConnection);
      inviterPeer.on("error", onError);
    },
  );

  // Acceptor dials the inviter's derived id directly (the inviter is already
  // listening, so there is no peer-unavailable retry to exercise here).
  const acceptorPeer = new Peer(acceptorId, peerOptions);
  const acceptorConnPromise = new Promise<DataConnection>((resolve, reject) => {
    let settled = false;
    const settle = (action: () => void) => {
      if (settled) return;
      settled = true;
      acceptorPeer.off("open", onOpen);
      acceptorPeer.off("error", onError);
      action();
    };
    const onOpen = () => {
      const conn = acceptorPeer.connect(inviterId, { reliable: true });
      conn.once("open", () => settle(() => resolve(conn)));
    };
    const onError = (err: unknown) =>
      settle(() => reject(peerFailed("acceptor", err)));
    acceptorPeer.on("open", onOpen);
    acceptorPeer.on("error", onError);
  });

  // Both sides are awaited together: a failure on the inviter's side leaves
  // the acceptor's connection never opening, so awaiting the acceptor first
  // would wait out the test's own timeout instead of reporting the failure.
  try {
    const [acceptorConn, inviterConn] = await Promise.all([
      acceptorConnPromise,
      inviterConnPromise,
    ]);
    return { inviterPeer, acceptorPeer, inviterConn, acceptorConn };
  } catch (err) {
    inviterPeer.destroy();
    acceptorPeer.destroy();
    throw err;
  }
}
