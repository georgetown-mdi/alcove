/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, inject, test, vi } from "vitest";

import Peer from "peerjs";

import {
  failureCauseOf,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
import { binaryBytes } from "@alcove/connection/binaryValue";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import { dialAsAcceptor, listenAsInviter } from "@psi/transport/rendezvous";
import { boundPeerSignaling } from "@psi/transport/signalingBounds";
import { openOneShotPeerConnection } from "@psi/exchangeLifecycle";
import { openPeerMessageConnection } from "@psi/transport/peerMessageConnection";
import { waitForIncomingConnection } from "@psi/transport/waitForConnection";

import { canReachServer } from "../utils/pspiFixtures.js";

import type { PeerOptions } from "peerjs";
import type { WebRTCEndpoint } from "@alcove/exchange-file/invitation";

/**
 * The inviter waits for its partner's data channel in real Chromium over the
 * standalone broker, and reads the channel's `ordered`, `maxRetransmits` and
 * `maxPacketLifeTime` once it opens: it refuses a channel that is unordered or
 * sets either limit with the `partner-channel-not-reliable` cause, and takes an
 * ordered one that sets neither. The acceptor's channel is opened with the
 * settings each case names, by wrapping the browser's `createDataChannel`,
 * since PeerJS opens only an ordered or an unordered channel.
 *
 * Every peer runs on one machine, so each is built with no ICE server: a
 * loopback host candidate connects them, and no STUN server is contacted.
 */

const brokerPort = inject("signalingBrokerPort") ?? 0;
const brokerHost = "127.0.0.1";
const hostString = `http://${brokerHost}:${String(brokerPort)}`;

const endpoint: WebRTCEndpoint = {
  channel: "webrtc",
  host: brokerHost,
  port: brokerPort,
  path: "/api/",
};

const peers: Array<Peer> = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const peer of peers.splice(0)) peer.destroy();
});

function hermeticPeer(id: string, options: PeerOptions): Peer {
  const peer = boundPeerSignaling(
    new Peer(id, { ...options, config: { ...options.config, iceServers: [] } }),
  );
  peers.push(peer);
  return peer;
}

/** Open every data channel this page creates with `settings` added to what
 * the caller asked for. */
function openChannelsWith(settings: RTCDataChannelInit): void {
  const create = RTCPeerConnection.prototype.createDataChannel;
  vi.spyOn(RTCPeerConnection.prototype, "createDataChannel").mockImplementation(
    function (this: RTCPeerConnection, label, init) {
      return create.call(this, label, { ...init, ...settings });
    },
  );
}

/** The inviter's and the acceptor's open connections over a channel the
 * acceptor opened with `settings`, taken from the rendezvous and not yet
 * wrapped. */
async function meet(settings: RTCDataChannelInit) {
  openChannelsWith(settings);
  const secret = generateSharedSecret();
  const inviterPeer = await listenAsInviter(secret, endpoint, {
    peerFactory: hermeticPeer,
  });
  const inbound = waitForIncomingConnection(inviterPeer);
  const [acceptorPeer, acceptorConn] = await dialAsAcceptor(secret, endpoint, {
    peerFactory: hermeticPeer,
  });
  const inviterConn = await inbound;
  await vi.waitFor(() => expect(inviterConn.dataChannel).toBeDefined());
  return { inviterPeer, inviterConn, acceptorPeer, acceptorConn };
}

const LOSSY: ReadonlyArray<[string, RTCDataChannelInit]> = [
  ["unordered", { ordered: false }],
  ["with maxRetransmits 0", { ordered: true, maxRetransmits: 0 }],
  ["with maxRetransmits 3", { ordered: true, maxRetransmits: 3 }],
  ["with maxPacketLifeTime 500", { ordered: true, maxPacketLifeTime: 500 }],
];

test.for(LOSSY)(
  "the inviter refuses a partner's channel %s once it opens, with the unreliable-channel cause",
  { timeout: 60_000 },
  async ([, settings], ctx) => {
    if (!(await canReachServer(hostString)))
      return ctx.skip(
        `PeerJS coordination server at ${hostString} unreachable`,
      );
    const { inviterConn, acceptorConn } = await meet(settings);
    expect(inviterConn.dataChannel.ordered).toBe(settings.ordered);
    expect(inviterConn.dataChannel.maxRetransmits).toBe(
      settings.maxRetransmits ?? null,
    );
    expect(inviterConn.dataChannel.maxPacketLifeTime).toBe(
      settings.maxPacketLifeTime ?? null,
    );
    const partnerClosed = new Promise<void>((resolve) =>
      acceptorConn.once("close", () => resolve()),
    );

    const error = await openPeerMessageConnection(inviterConn, {
      partnerOpenedChannel: true,
    }).catch((e: unknown) => e);

    expect(failureCauseOf(error)).toEqual({
      kind: "partner-channel-not-reliable",
    });
    expect((error as Error).message).toBe(
      failureCauseSentence({ kind: "partner-channel-not-reliable" }),
    );
    expect(inviterConn.open).toBe(false);
    await partnerClosed;
  },
);

test(
  "the inviter takes a partner's ordered channel that sets neither limit, and frames cross it both ways",
  { timeout: 60_000 },
  async (ctx) => {
    if (!(await canReachServer(hostString)))
      return ctx.skip(
        `PeerJS coordination server at ${hostString} unreachable`,
      );
    const { inviterConn, acceptorConn } = await meet({ ordered: true });
    expect(inviterConn.dataChannel.ordered).toBe(true);
    expect(inviterConn.dataChannel.maxRetransmits).toBeNull();
    expect(inviterConn.dataChannel.maxPacketLifeTime).toBeNull();

    const [inviterSide, acceptorSide] = await Promise.all([
      openPeerMessageConnection(inviterConn, { partnerOpenedChannel: true }),
      openPeerMessageConnection(acceptorConn),
    ]);
    try {
      await acceptorSide.send(new Uint8Array([1, 2, 3]));
      expect(
        Array.from(binaryBytes(await inviterSide.receive()) ?? []),
      ).toEqual([1, 2, 3]);
      await inviterSide.send(new Uint8Array([4, 5]));
      expect(
        Array.from(binaryBytes(await acceptorSide.receive()) ?? []),
      ).toEqual([4, 5]);
    } finally {
      await Promise.allSettled([inviterSide.close(), acceptorSide.close()]);
    }
  },
);

test(
  "a run's open over a lossy partner channel rejects with the cause and frees the inviter's broker registration",
  { timeout: 60_000 },
  async (ctx) => {
    if (!(await canReachServer(hostString)))
      return ctx.skip(
        `PeerJS coordination server at ${hostString} unreachable`,
      );
    const { inviterPeer, inviterConn } = await meet({ ordered: false });
    const failures: Array<string> = [];

    const error = await openOneShotPeerConnection(inviterPeer, inviterConn, {
      signal: new AbortController().signal,
      onCloseOutcome: () => undefined,
      onPathFailed: (failure) => failures.push(failure),
      partnerOpenedChannel: true,
    }).catch((e: unknown) => e);

    expect(failureCauseOf(error)).toEqual({
      kind: "partner-channel-not-reliable",
    });
    expect(failures).toEqual([]);
    expect(inviterPeer.disconnected).toBe(true);
  },
);
