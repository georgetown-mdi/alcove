/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, expect, inject, test, vi } from "vitest";

import Peer from "peerjs";

import { PEERJS_SERIALIZATION } from "@alcove/webrtc/peerjsWire";
import { binaryBytes } from "@alcove/connection/binaryValue";
import { deriveRendezvousPeerId } from "@alcove/webrtc/rendezvous";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import {
  clearManagedExchanges,
  createManagedExchange,
} from "@psi/managed/managedExchangeStore";
import { dialAsAcceptor, listenAsInviter } from "@psi/transport/rendezvous";
import { MANAGED_INPUT_FILE_NAME } from "@psi/managed/managedInputHandle";
import { boundPeerSignaling } from "@psi/transport/signalingBounds";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { openPeerMessageConnection } from "@psi/transport/peerMessageConnection";
import { runManagedExchangeInBrowser } from "@psi/managed/managedRunDriver";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";
import { waitForIncomingConnection } from "@psi/transport/waitForConnection";

import { canReachServer } from "../utils/pspiFixtures.js";

import type * as Rendezvous from "@psi/transport/rendezvous";
import type { DataConnection, MediaConnection, PeerOptions } from "peerjs";
import type { WebRTCEndpoint } from "@alcove/exchange-file/invitation";

/**
 * The connections a registered peer is offered past the one a run takes, in
 * real Chromium over the standalone broker: the inviter closes a second offer
 * from its partner's peer and an offer from any other peer id, the acceptor
 * closes every inbound offer, one arriving while it dials included, without
 * its peer raising an error, and a frame on the run's own connection still
 * arrives afterwards. Both close every media connection they are offered. A
 * managed run's two parties, each started through the driver's entry point,
 * meet the same offers and both complete, and each leaves the broker at its
 * first inbound frame.
 *
 * Every peer runs on one machine, so each is built with no ICE server: a
 * loopback host candidate connects them, and no STUN server is contacted.
 */

/** What the rendezvous wrappers below report to the managed-run case. */
const managedRendezvous = vi.hoisted(() => ({
  /** Called with the inviter's peer once it is registered. */
  onInviter: undefined as undefined | ((peer: Peer) => void),
  /** Called with the acceptor's peer once its dial has opened, and the
   * acceptor's run waits for it before it goes on. */
  afterDial: undefined as
    undefined | ((peer: Peer, conn: DataConnection) => Promise<void>),
}));

// The real rendezvous, which installs the inbound guard, with each peer built
// hermetically (no ICE server) unless the caller names its own factory.
vi.mock("@psi/transport/rendezvous", async (importOriginal) => {
  const real = await importOriginal<typeof Rendezvous>();
  return {
    ...real,
    listenAsInviter: async (
      ...[secret, endpoint, options]: Parameters<typeof real.listenAsInviter>
    ) => {
      const peer = await real.listenAsInviter(secret, endpoint, {
        ...options,
        peerFactory: options?.peerFactory ?? hermeticPeer,
      });
      managedRendezvous.onInviter?.(peer);
      return peer;
    },
    dialAsAcceptor: async (
      ...[secret, endpoint, options]: Parameters<typeof real.dialAsAcceptor>
    ) => {
      const pair = await real.dialAsAcceptor(secret, endpoint, {
        ...options,
        peerFactory: options?.peerFactory ?? hermeticPeer,
      });
      await managedRendezvous.afterDial?.(pair[0], pair[1]);
      return pair;
    },
  };
});

// Published by the browser project's globalSetup; absent, the probe below
// skips the suite.
const brokerPort = inject("signalingBrokerPort") ?? 0;
const brokerHost = "127.0.0.1";
const hostString = `http://${brokerHost}:${String(brokerPort)}`;

const endpoint: WebRTCEndpoint = {
  channel: "webrtc",
  host: brokerHost,
  port: brokerPort,
  path: "/api/",
};

/** Long enough for a loopback channel that was answered to open. */
const OPEN_WINDOW_MS = 3_000;

const peers: Array<Peer> = [];

beforeEach(async () => {
  await clearManagedExchanges();
});

afterEach(async () => {
  managedRendezvous.onInviter = undefined;
  managedRendezvous.afterDial = undefined;
  for (const peer of peers.splice(0)) peer.destroy();
  await clearManagedExchanges();
  const root = await navigator.storage.getDirectory();
  for (const name of managedFolderNames.splice(0))
    await root.removeEntry(name, { recursive: true }).catch(() => undefined);
});

function hermeticPeer(id: string, options: PeerOptions): Peer {
  const peer = boundPeerSignaling(
    new Peer(id, { ...options, config: { ...options.config, iceServers: [] } }),
  );
  peers.push(peer);
  return peer;
}

/** A peer registered as no party of the run. Its id is chosen here: the
 * broker serves signaling over WebSocket only, so PeerJS cannot fetch one. */
async function strangerPeer(): Promise<Peer> {
  const peer = hermeticPeer(`stranger-${crypto.randomUUID()}`, {
    host: brokerHost,
    port: brokerPort,
    path: "/api/",
    debug: 0,
  });
  await new Promise<void>((resolve, reject) => {
    peer.once("open", () => resolve());
    peer.once("error", reject);
  });
  return peer;
}

/** The connections `peer` is handed after its guard has seen them. */
function offeredTo(peer: Peer): Array<DataConnection> {
  const offered: Array<DataConnection> = [];
  peer.on("connection", (conn) => offered.push(conn));
  return offered;
}

/** Resolves after the open window with whether `conn` opened. */
function openedWithin(conn: DataConnection): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(conn.open), OPEN_WINDOW_MS);
    conn.once("open", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

function expectRefused(peer: Peer, conn: DataConnection): void {
  expect(conn.open).toBe(false);
  expect(peer.getConnection(conn.peer, conn.connectionId)).toBeNull();
}

test(
  "a registered peer closes every connection it is offered past the run's own",
  { timeout: 60_000 },
  async (ctx) => {
    if (!(await canReachServer(hostString)))
      return ctx.skip(
        `PeerJS coordination server at ${hostString} unreachable`,
      );
    const secret = generateSharedSecret();
    const stranger = await strangerPeer();
    const inviterPeer = await listenAsInviter(secret, endpoint, {
      peerFactory: hermeticPeer,
    });
    const inbound = waitForIncomingConnection(inviterPeer);

    // The stranger offers to the acceptor as soon as it registers, so the
    // guard closes that offer while the acceptor's own dial is in flight, and
    // every error the acceptor's peer emits from its construction on is kept.
    const acceptorErrors: Array<unknown> = [];
    const toAcceptor: Array<DataConnection> = [];
    let strangerIntoAcceptor: DataConnection | undefined;
    const [acceptorPeer, acceptorConn] = await dialAsAcceptor(
      secret,
      endpoint,
      {
        peerFactory: (id, options) => {
          const peer = hermeticPeer(id, options);
          peer.on("error", (error) => acceptorErrors.push(error));
          peer.on("connection", (conn) => toAcceptor.push(conn));
          peer.once("open", () => {
            strangerIntoAcceptor = stranger.connect(id, {
              serialization: PEERJS_SERIALIZATION,
              reliable: true,
            });
          });
          return peer;
        },
      },
    );
    const inviterConn = await inbound;
    expect(strangerIntoAcceptor).toBeDefined();
    const toInviter = offeredTo(inviterPeer);

    const second = acceptorPeer.connect(inviterPeer.id, {
      serialization: PEERJS_SERIALIZATION,
      reliable: true,
    });
    const fromStranger = stranger.connect(inviterPeer.id, {
      serialization: PEERJS_SERIALIZATION,
      reliable: true,
    });
    const intoAcceptor = inviterPeer.connect(acceptorPeer.id, {
      serialization: PEERJS_SERIALIZATION,
      reliable: true,
    });
    const opened = await Promise.all(
      [
        second,
        fromStranger,
        intoAcceptor,
        strangerIntoAcceptor as DataConnection,
      ].map(openedWithin),
    );
    expect(opened).toEqual([false, false, false, false]);

    expect(toInviter.map((conn) => conn.peer).sort()).toEqual(
      [acceptorPeer.id, stranger.id].sort(),
    );
    for (const conn of toInviter) expectRefused(inviterPeer, conn);
    expect(toAcceptor.map((conn) => conn.peer).sort()).toEqual(
      [inviterPeer.id, stranger.id].sort(),
    );
    for (const conn of toAcceptor) expectRefused(acceptorPeer, conn);
    // From the acceptor's construction to the end of the open window after
    // the last offer: closing the offers it was handed raised no peer error.
    expect(acceptorErrors).toEqual([]);

    const [inviterSide, acceptorSide] = await Promise.all([
      openPeerMessageConnection(inviterConn),
      openPeerMessageConnection(acceptorConn),
    ]);
    try {
      await acceptorSide.send(new Uint8Array([1, 2, 3]));
      const received = binaryBytes(await inviterSide.receive());
      expect(received && Array.from(received)).toEqual([1, 2, 3]);
    } finally {
      await Promise.allSettled([inviterSide.close(), acceptorSide.close()]);
    }
  },
);

/** How many media offers each sender makes at each point of the test below. */
const MEDIA_OFFERS = 5;

test(
  "a registered peer closes every media connection it is offered, and stays registered",
  { timeout: 60_000 },
  async (ctx) => {
    if (!(await canReachServer(hostString)))
      return ctx.skip(
        `PeerJS coordination server at ${hostString} unreachable`,
      );
    const secret = generateSharedSecret();
    const stranger = await strangerPeer();
    const offerMedia = (from: Peer, to: string): void => {
      for (let offer = 0; offer < MEDIA_OFFERS; offer += 1)
        from.call(to, new MediaStream());
    };
    const callsTo = (peer: Peer): Array<MediaConnection> => {
      const calls: Array<MediaConnection> = [];
      peer.on("call", (conn) => calls.push(conn));
      return calls;
    };
    const heldBy = (peer: Peer, calls: Array<MediaConnection>): number =>
      calls.filter(
        (conn) => peer.getConnection(conn.peer, conn.connectionId) !== null,
      ).length;

    // The inviter is registered with no run waiting, so it has no data
    // connection of its own.
    const inviterPeer = await listenAsInviter(secret, endpoint, {
      peerFactory: hermeticPeer,
    });
    const toInviter = callsTo(inviterPeer);
    offerMedia(stranger, inviterPeer.id);
    await vi.waitFor(() => expect(toInviter).toHaveLength(MEDIA_OFFERS));
    const heldBeforeTheRun = heldBy(inviterPeer, toInviter);

    // The acceptor is offered media as it registers, before its dial opens.
    const inbound = waitForIncomingConnection(inviterPeer);
    let toAcceptor: Array<MediaConnection> = [];
    const [acceptorPeer, acceptorConn] = await dialAsAcceptor(
      secret,
      endpoint,
      {
        peerFactory: (id, options) => {
          const peer = hermeticPeer(id, options);
          toAcceptor = callsTo(peer);
          peer.once("open", () => offerMedia(stranger, id));
          return peer;
        },
      },
    );
    const inviterConn = await inbound;

    // Each side has its run's connection, and the partner offers media too.
    offerMedia(acceptorPeer, inviterPeer.id);
    offerMedia(stranger, inviterPeer.id);
    offerMedia(inviterPeer, acceptorPeer.id);
    offerMedia(stranger, acceptorPeer.id);
    await vi.waitFor(() => {
      expect(toInviter).toHaveLength(3 * MEDIA_OFFERS);
      expect(toAcceptor).toHaveLength(3 * MEDIA_OFFERS);
    });
    expect({
      inviterBeforeTheRun: heldBeforeTheRun,
      inviter: heldBy(inviterPeer, toInviter),
      acceptor: heldBy(acceptorPeer, toAcceptor),
    }).toEqual({ inviterBeforeTheRun: 0, inviter: 0, acceptor: 0 });
    for (const peer of [inviterPeer, acceptorPeer])
      expect([peer.open, peer.disconnected]).toEqual([true, false]);

    const [inviterSide, acceptorSide] = await Promise.all([
      openPeerMessageConnection(inviterConn),
      openPeerMessageConnection(acceptorConn),
    ]);
    try {
      await acceptorSide.send(new Uint8Array([1, 2, 3]));
      const received = binaryBytes(await inviterSide.receive());
      expect(received && Array.from(received)).toEqual([1, 2, 3]);
    } finally {
      await Promise.allSettled([inviterSide.close(), acceptorSide.close()]);
    }
  },
);

const managedTerms = getDefaultLinkageTerms(
  "County Health Dept",
  inferMetadata(["ssn", "first_name", "last_name", "date_of_birth"], []),
);

const MANAGED_INPUT_CSV =
  "ssn,first_name,last_name,date_of_birth\n536221234,ADA,LOVELACE,01/01/1990\n";

const managedFolderNames: Array<string> = [];

/** A working folder holding the run's input file. */
async function managedInputFolder(
  name: string,
): Promise<FileSystemDirectoryHandle> {
  managedFolderNames.push(name);
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle(name, { create: true });
  const file = await folder.getFileHandle(MANAGED_INPUT_FILE_NAME, {
    create: true,
  });
  const writable = await file.createWritable();
  await writable.write(MANAGED_INPUT_CSV);
  await writable.close();
  return folder;
}

/** One party's saved exchange on the broker under test, run through the
 * managed driver's entry point. */
async function runManagedParty(
  side: "inviter" | "acceptor",
  sharedSecret: string,
) {
  const directory = await managedInputFolder(`inbound-${side}`);
  const created = await createManagedExchange({
    label: `Riverbend quarterly (${side})`,
    exchangeFile: composeManagedExchangeFile({
      connection: endpoint,
      linkageTerms: managedTerms,
    }),
    side,
    sharedSecret,
    workingDirectoryHandle: directory,
  });
  return runManagedExchangeInBrowser({
    record: runnableManagedExchangeOrRefuse(created),
    source: { kind: "folder", directory, attendance: "attended" },
    signal: new AbortController().signal,
    urls: { create: () => "blob:results", revoke: () => undefined },
  });
}

/** What one connection offered to a registered peer looked like once the
 * offers had had time to open. */
interface OfferedConnection {
  peer: string;
  open: boolean;
  registered: boolean;
}

interface ManagedOffers {
  /** Whether each offer past the run's own opened, in the order made. */
  opened: Array<boolean>;
  /** Whether the run's connection was open on the inviter's and then the
   * acceptor's side. */
  ownOpen: Array<boolean>;
  inviterExtras: Array<OfferedConnection>;
  acceptorExtras: Array<OfferedConnection>;
  inviterId: string;
  acceptorId: string;
}

test(
  "a managed run's registered peers close every connection offered past the run's own, and both parties complete",
  { timeout: 120_000 },
  async (ctx) => {
    if (!(await canReachServer(hostString)))
      return ctx.skip(
        `PeerJS coordination server at ${hostString} unreachable`,
      );
    const secret = generateSharedSecret();
    const stranger = await strangerPeer();

    let inviterPeer: Peer | undefined;
    let toInviter: Array<DataConnection> = [];
    managedRendezvous.onInviter = (peer) => {
      inviterPeer = peer;
      toInviter = offeredTo(peer);
    };

    // The acceptor's run holds at the end of its dial, where the inviter has
    // taken the run's connection and the handshake has not begun, so every
    // offer below arrives past the run's own.
    const acceptorErrors: Array<unknown> = [];
    let observed: ManagedOffers | undefined;
    managedRendezvous.afterDial = async (acceptorPeer, ownConn) => {
      const inviter = inviterPeer;
      if (inviter === undefined) throw new Error("no inviter registered");
      acceptorPeer.on("error", (error) => acceptorErrors.push(error));
      const toAcceptor = offeredTo(acceptorPeer);
      const options = { serialization: PEERJS_SERIALIZATION, reliable: true };
      const opened = await Promise.all(
        [
          acceptorPeer.connect(inviter.id, options),
          stranger.connect(inviter.id, options),
          inviter.connect(acceptorPeer.id, options),
          stranger.connect(acceptorPeer.id, options),
        ].map(openedWithin),
      );
      const describe = (
        peer: Peer,
        conns: Array<DataConnection>,
      ): Array<OfferedConnection> =>
        conns.map((conn) => ({
          peer: conn.peer,
          open: conn.open,
          registered: peer.getConnection(conn.peer, conn.connectionId) !== null,
        }));
      observed = {
        opened,
        ownOpen: [toInviter[0]?.open ?? false, ownConn.open],
        inviterExtras: describe(inviter, toInviter.slice(1)),
        acceptorExtras: describe(acceptorPeer, toAcceptor),
        inviterId: inviter.id,
        acceptorId: acceptorPeer.id,
      };
    };

    const [inviterRun, acceptorRun] = await Promise.all([
      runManagedParty("inviter", secret),
      runManagedParty("acceptor", secret),
    ]);

    expect(observed).toBeDefined();
    const seen = observed as ManagedOffers;
    expect(seen.opened).toEqual([false, false, false, false]);
    expect(seen.inviterExtras.map((extra) => extra.peer).sort()).toEqual(
      [seen.acceptorId, stranger.id].sort(),
    );
    expect(seen.acceptorExtras.map((extra) => extra.peer).sort()).toEqual(
      [seen.inviterId, stranger.id].sort(),
    );
    for (const extra of [...seen.inviterExtras, ...seen.acceptorExtras])
      expect(extra).toMatchObject({ open: false, registered: false });
    expect(acceptorErrors).toEqual([]);
    expect(seen.ownOpen).toEqual([true, true]);
    expect(inviterRun.exchange.kind).toBe("matched");
    expect(acceptorRun.exchange.kind).toBe("matched");
  },
);

/** One party of a managed run as the two tests below watch it. */
interface WatchedParty {
  peer: Peer;
  conn: DataConnection;
}

/**
 * Call `onFrame` with both parties of the next managed run at each frame that
 * reaches `side`, with the count of frames so far. The first call comes as the
 * frame is handed out, ahead of the run's own listeners.
 */
function watchManagedFrames(
  side: "inviter" | "acceptor",
  onFrame: (
    frames: number,
    parties: { inviter: WatchedParty; acceptor: WatchedParty },
  ) => void,
): void {
  let inviter: WatchedParty | undefined;
  let acceptor: WatchedParty | undefined;
  let frames = 0;
  const watch = (conn: DataConnection): void => {
    conn.on("data", () => {
      if (inviter === undefined || acceptor === undefined)
        throw new Error("a frame arrived before both parties had connected");
      frames += 1;
      onFrame(frames, { inviter, acceptor });
    });
  };
  managedRendezvous.onInviter = (peer) => {
    peer.once("connection", (conn) => {
      inviter = { peer, conn };
      if (side === "inviter") watch(conn);
    });
  };
  managedRendezvous.afterDial = (peer, conn) => {
    acceptor = { peer, conn };
    if (side === "acceptor") watch(conn);
    return Promise.resolve();
  };
}

/** Send a `LEAVE` to `to` from the id `partner` registered under, over its own
 * registration, or, where it has left the broker, over a new one. */
async function sendLeaveAs(
  partner: Peer,
  partnerId: string,
  to: string,
): Promise<void> {
  let sender = partner;
  if (partner.disconnected) {
    sender = hermeticPeer(partnerId, {
      host: brokerHost,
      port: brokerPort,
      path: "/api/",
      debug: 0,
    });
    const registering = sender;
    await new Promise<void>((resolve, reject) => {
      registering.once("open", () => resolve());
      registering.once("error", reject);
    });
  }
  sender.socket.send({ type: "LEAVE", dst: to });
}

test.for(["inviter", "acceptor"] as const)(
  "a managed run completes when the %s is sent a LEAVE from its partner's id after its first frame",
  { timeout: 120_000 },
  async (side, ctx) => {
    if (!(await canReachServer(hostString)))
      return ctx.skip(
        `PeerJS coordination server at ${hostString} unreachable`,
      );
    const secret = generateSharedSecret();
    const ids = {
      inviter: await deriveRendezvousPeerId(secret, "inviter"),
      acceptor: await deriveRendezvousPeerId(secret, "acceptor"),
    };
    const partnerSide = side === "inviter" ? "acceptor" : "inviter";
    let sent: Promise<void> | undefined;
    let framesAfterFirst = 0;
    watchManagedFrames(side, (frames, parties) => {
      if (frames === 1)
        sent = sendLeaveAs(
          parties[partnerSide].peer,
          ids[partnerSide],
          ids[side],
        );
      else framesAfterFirst += 1;
    });

    const [inviterRun, acceptorRun] = await Promise.all([
      runManagedParty("inviter", secret),
      runManagedParty("acceptor", secret),
    ]);

    expect(sent).toBeDefined();
    await sent;
    expect(framesAfterFirst).toBeGreaterThan(0);
    expect(inviterRun.exchange.kind).toBe("matched");
    expect(acceptorRun.exchange.kind).toBe("matched");
  },
);

test(
  "a managed run whose channel drops after both parties left the broker fails as a closed connection",
  { timeout: 120_000 },
  async (ctx) => {
    if (!(await canReachServer(hostString)))
      return ctx.skip(
        `PeerJS coordination server at ${hostString} unreachable`,
      );
    const secret = generateSharedSecret();
    let leftBroker: Array<boolean> | undefined;
    watchManagedFrames("inviter", (frames, { inviter, acceptor }) => {
      if (frames !== 2) return;
      leftBroker = [inviter.peer.disconnected, acceptor.peer.disconnected];
      acceptor.conn.peerConnection.close();
    });

    const closed = {
      name: "ConnectionError",
      message:
        "The connection to your partner closed before the exchange finished.",
    };
    const [inviterRun, acceptorRun] = await Promise.allSettled([
      runManagedParty("inviter", secret),
      runManagedParty("acceptor", secret),
    ]);
    expect(inviterRun).toMatchObject({ status: "rejected", reason: closed });
    expect(acceptorRun).toMatchObject({ status: "rejected", reason: closed });
    expect(leftBroker).toEqual([true, true]);
  },
);
