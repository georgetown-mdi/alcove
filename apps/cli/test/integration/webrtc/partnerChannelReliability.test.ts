import { RTCPeerConnection } from "werift";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";

import { openWebRtcPeerSession } from "../../../src/connection/webrtc/weriftPeer";
import { exitCodeForError } from "../../../src/util/exit";
import { snapshotDiagnosticSinkAndLevel } from "../../loggingTestSupport";
import { startBrokerProcess } from "../../signaling/brokerProcess";
import { startRefusingStunServer } from "./refusingStunServer";

import type { RTCDataChannelParameters, RTCIceServer } from "werift";
import type {
  WebRtcPeerSession,
  WeriftPeerConfiguration,
} from "../../../src/connection/webrtc/weriftPeer";
import type { BrokerProcess } from "../../signaling/brokerProcess";
import type { RefusingStunServer } from "./refusingStunServer";

/**
 * The inviter takes the data channel its partner opens. Two real werift peers
 * meet through the real broker, the acceptor opening its channel with the
 * settings each case names in place of the reliable, ordered ones the CLI
 * uses: the inviter refuses any channel that can lose or reorder a message
 * before it reads or sends a frame, and takes a reliable, ordered one.
 */

/** How long the acceptor's channel is watched for a frame after the refusal. */
const SETTLE_AFTER_REFUSAL_MS = 1_000;

let broker: BrokerProcess;
let stunServer: RefusingStunServer;
let hostOnlyIce: Array<RTCIceServer>;

snapshotDiagnosticSinkAndLevel();

beforeAll(async () => {
  stunServer = await startRefusingStunServer();
  hostOnlyIce = stunServer.iceServers;
  broker = await startBrokerProcess();
}, 60_000);

afterAll(async () => {
  await broker?.stop();
  await stunServer?.stop();
});

type ChannelSettings = Partial<RTCDataChannelParameters>;

/** Open an inviter and an acceptor whose channel takes `settings`. */
function openPair(settings: ChannelSettings): {
  inviter: Promise<WebRtcPeerSession>;
  acceptor: Promise<WebRtcPeerSession>;
  acceptorCancel: AbortController;
} {
  const sharedSecret = generateSharedSecret();
  const common = {
    location: {
      host: "127.0.0.1",
      port: broker.port,
      path: broker.path,
      key: broker.key,
      secure: false,
    },
    sharedSecret,
    iceServers: hostOnlyIce,
    rendezvousTimeoutMs: 60_000,
    channelOpenTimeoutMs: 30_000,
  };
  const acceptorCancel = new AbortController();
  const acceptor = openWebRtcPeerSession({
    ...common,
    role: "acceptor",
    signal: acceptorCancel.signal,
    peerConnectionFactory: (configuration: WeriftPeerConfiguration) => {
      const peer = new RTCPeerConnection(configuration);
      const createDataChannel = peer.createDataChannel.bind(peer);
      vi.spyOn(peer, "createDataChannel").mockImplementation((label, options) =>
        createDataChannel(label, { ...options, ...settings }),
      );
      return peer;
    },
  });
  const inviter = openWebRtcPeerSession({ ...common, role: "inviter" });
  return { inviter, acceptor, acceptorCancel };
}

test.each([
  { name: "unordered", settings: { ordered: false } },
  { name: "with no retransmission", settings: { maxRetransmits: 0 } },
  { name: "with a packet lifetime", settings: { maxPacketLifeTime: 500 } },
])(
  "the inviter refuses a partner channel $name before any frame, with a cause that exits 76",
  async ({ settings }) => {
    const { inviter, acceptor, acceptorCancel } = openPair(settings);
    const outcome = await inviter.then(
      (session) => ({ session }),
      (error: unknown) => ({ error }),
    );
    let acceptorSession: WebRtcPeerSession | undefined;
    try {
      expect(outcome).toHaveProperty("error");
      const error = "error" in outcome ? outcome.error : undefined;
      expect(failureCauseOf(error)).toEqual({
        kind: "partner-channel-not-reliable",
      });
      expect(exitCodeForError(error)).toBe(76);
      acceptorCancel.abort();
      acceptorSession = await acceptor.catch(() => undefined);
      const framesReceived: Array<unknown> = [];
      acceptorSession?.channel.onMessage.subscribe((data) =>
        framesReceived.push(data),
      );
      await new Promise((resolve) =>
        setTimeout(resolve, SETTLE_AFTER_REFUSAL_MS),
      );
      expect(framesReceived).toEqual([]);
    } finally {
      acceptorCancel.abort();
      if ("session" in outcome) await outcome.session.close();
      await acceptorSession?.close();
    }
  },
  90_000,
);

test("the inviter takes a reliable, ordered partner channel, and a frame crosses it", async () => {
  const { inviter, acceptor } = openPair({ ordered: true });
  const [inviterSession, acceptorSession] = await Promise.all([
    inviter,
    acceptor,
  ]);
  try {
    expect(inviterSession.channel.ordered).toBe(true);
    expect(inviterSession.channel.maxRetransmits).toBeNull();
    expect(inviterSession.channel.maxPacketLifeTime).toBeNull();
    const received = new Promise<string>((resolve) => {
      inviterSession.channel.onMessage.subscribe((data) =>
        resolve(String(data)),
      );
    });
    acceptorSession.channel.send("first frame");
    await expect(received).resolves.toBe("first frame");
  } finally {
    await inviterSession.close();
    await acceptorSession.close();
  }
}, 90_000);
