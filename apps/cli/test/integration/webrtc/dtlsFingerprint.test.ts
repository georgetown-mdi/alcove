import { RTCPeerConnection } from "werift";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";

import { openWebRtcMessageConnection } from "../../../src/connection/webrtc/webrtcMessageConnection";
import {
  DEFAULT_CHANNEL_OPEN_TIMEOUT_MS,
  buildPeerConfiguration,
} from "../../../src/connection/webrtc/weriftPeer";
import { snapshotDiagnosticSinkAndLevel } from "../../loggingTestSupport";
import { startBrokerProcess } from "../../signaling/brokerProcess";
import { startRefusingStunServer } from "./refusingStunServer";

import type { RTCDataChannel, RTCIceServer } from "werift";
import type {
  WebRtcPathFailure,
  WeriftPeerConfiguration,
} from "../../../src/connection/webrtc/weriftPeer";
import type { BrokerProcess } from "../../signaling/brokerProcess";
import type { RefusingStunServer } from "./refusingStunServer";

/**
 * werift's check of the remote DTLS certificate against the `a=fingerprint`
 * line of the SDP the peer was handed. The CLI requests the application-layer
 * encryption on every channel, `webrtc` included, and DTLS below it still
 * protects the data channel against the network path, so a session to a
 * certificate the description did not name must not complete. The assumption
 * and its re-verification on a bump are in docs/spec/WEBRTC_STACK.md.
 *
 * Two real werift peers meet over loopback with host candidates only, as in
 * transport.test.ts, handing each other their descriptions directly; the last
 * test runs two CLI parties through the real broker instead.
 */

/** How long a handshake that must fail is given before the test reports a hang. */
const FAILURE_WINDOW_MS = 30_000;

/**
 * How long past the first failure the pair is watched, so a channel that opened
 * late or a message that arrived late is counted rather than missed.
 */
const SETTLE_AFTER_FAILURE_MS = 2_000;

const PAYLOAD = "fingerprint-check";

let stunServer: RefusingStunServer;
let broker: BrokerProcess;
let hostOnlyIce: Array<RTCIceServer>;
const openPeers: Array<RTCPeerConnection> = [];

snapshotDiagnosticSinkAndLevel();

beforeAll(async () => {
  stunServer = await startRefusingStunServer();
  broker = await startBrokerProcess();
  hostOnlyIce = stunServer.iceServers;
}, 60_000);

afterEach(async () => {
  await Promise.all(openPeers.splice(0).map((peer) => peer.close()));
}, 60_000);

afterAll(async () => {
  await broker?.stop();
  await stunServer?.stop();
});

type Side = "offer" | "answer";

/**
 * How a peer connection is built: from the configuration the CLI hands its
 * factory, which offers DTLS 1.2 and 1.3, or on werift's default options,
 * which offer DTLS 1.2 alone, as a partner CLI on werift 0.28.0 does.
 */
type PeerBuild = "cli" | "werift-default";
type Pairing = Record<Side, PeerBuild>;

/** The pairings a run can meet: a partner CLI on either release, as offerer or answerer. */
const PAIRINGS: ReadonlyArray<{ label: string; builds: Pairing }> = [
  { label: "two CLI peers", builds: { offer: "cli", answer: "cli" } },
  {
    label: "a CLI offerer and a default-options answerer",
    builds: { offer: "cli", answer: "werift-default" },
  },
  {
    label: "a default-options offerer and a CLI answerer",
    builds: { offer: "werift-default", answer: "cli" },
  },
];

/** What a pair of peers did with one negotiation. */
interface Outcome {
  /** Data channels that reached `open` on either peer. */
  readonly channelsOpened: number;
  /** Payloads delivered to either peer's channel. */
  readonly messagesDelivered: Array<string>;
  /** Each peer's `connectionState` when the observation ended. */
  readonly finalStates: ReadonlyArray<string>;
}

const FINGERPRINT_LINE = /^(a=fingerprint:\S+ )([0-9A-F:]+)$/im;

/**
 * `sdp` with the first hex digit of its `a=fingerprint` value changed, so the
 * line stays well formed and names a different certificate.
 */
function withAlteredFingerprint(sdp: string): string {
  const altered = sdp.replace(
    FINGERPRINT_LINE,
    (_line, prefix: string, value: string) =>
      `${prefix}${value[0] === "0" ? "1" : "0"}${value.slice(1)}`,
  );
  expect(altered).not.toBe(sdp);
  return altered;
}

function sdpOf(peer: RTCPeerConnection): string {
  const sdp = peer.localDescription?.sdp;
  if (sdp === undefined || sdp === "")
    throw new Error("the peer connection produced no local description");
  return sdp;
}

/**
 * Negotiate one data channel between two peers, handing the `alteredSide`'s
 * description over with its fingerprint changed (or unchanged when
 * `undefined`), send a payload from each end as soon as its channel opens, and
 * report what happened.
 */
async function negotiate(
  alteredSide: Side | undefined,
  builds: Pairing,
): Promise<Outcome> {
  const build = (kind: PeerBuild): RTCPeerConnection =>
    new RTCPeerConnection(
      kind === "cli"
        ? buildPeerConfiguration(hostOnlyIce)
        : { iceServers: hostOnlyIce },
    );
  const offerer = build(builds.offer);
  const answerer = build(builds.answer);
  openPeers.push(offerer, answerer);

  let channelsOpened = 0;
  const messagesDelivered: Array<string> = [];
  const watch = (channel: ReturnType<typeof offerer.createDataChannel>) => {
    const onOpen = (): void => {
      channelsOpened += 1;
      channel.send(PAYLOAD);
    };
    if (channel.readyState === "open") onOpen();
    else channel.onopen = onOpen;
    channel.onmessage = ({ data }) => {
      messagesDelivered.push(String(data));
    };
  };

  watch(offerer.createDataChannel("fingerprint-probe"));
  answerer.ondatachannel = ({ channel }) => watch(channel);

  await offerer.setLocalDescription(await offerer.createOffer());
  const offer = sdpOf(offerer);
  await answerer.setRemoteDescription({
    type: "offer",
    sdp: alteredSide === "offer" ? withAlteredFingerprint(offer) : offer,
  });
  await answerer.setLocalDescription(await answerer.createAnswer());
  const answer = sdpOf(answerer);
  await offerer.setRemoteDescription({
    type: "answer",
    sdp: alteredSide === "answer" ? withAlteredFingerprint(answer) : answer,
  });

  const settled = (): boolean =>
    alteredSide === undefined
      ? messagesDelivered.length >= 2
      : messagesDelivered.length > 0 ||
        [offerer, answerer].some((peer) =>
          ["failed", "closed"].includes(peer.connectionState),
        );
  await vi
    .waitFor(() => expect(settled()).toBe(true), {
      timeout: FAILURE_WINDOW_MS,
      interval: 50,
    })
    .catch(() => {
      // The outcome below reports what the pair did instead.
    });
  await new Promise((resolve) => setTimeout(resolve, SETTLE_AFTER_FAILURE_MS));

  return {
    channelsOpened,
    messagesDelivered,
    finalStates: [offerer.connectionState, answerer.connectionState],
  };
}

describe.each(PAIRINGS)("$label", ({ builds }) => {
  test("a pair whose descriptions name the certificates presented delivers a message each way", async () => {
    const outcome = await negotiate(undefined, builds);

    expect(outcome.channelsOpened).toBe(2);
    expect(outcome.messagesDelivered).toEqual([PAYLOAD, PAYLOAD]);
    expect(outcome.finalStates).toEqual(["connected", "connected"]);
  }, 60_000);

  test.each(["offer", "answer"] as const)(
    "a peer handed a description whose %s fingerprint names a different certificate refuses the connection",
    async (alteredSide) => {
      const outcome = await negotiate(alteredSide, builds);

      expect(outcome.channelsOpened).toBe(0);
      expect(outcome.messagesDelivered).toEqual([]);
      // The peer handed the altered description is the one that must refuse.
      // Its partner may still read `connected`: between two CLI peers on
      // werift 0.29.3, a DTLS server whose client refused it keeps that state
      // with its DTLS transport closed, and no channel opens.
      const [offererState, answererState] = outcome.finalStates;
      expect(alteredSide === "offer" ? answererState : offererState).toBe(
        "failed",
      );
    },
    60_000,
  );
});

type Role = "inviter" | "acceptor";

/** How a party's wait for its channel ended, and when. */
type Ending =
  { opened: true; at: number } | { opened: false; error: unknown; at: number };

function endingOf(wait: Promise<unknown>): Promise<Ending> {
  return wait.then(
    () => ({ opened: true, at: Date.now() }),
    (error: unknown) => ({ opened: false, error, at: Date.now() }),
  );
}

// The peer test above leaves the offering peer reading `connected` when its
// offer is changed; this is what the CLI's connection code does with that.
test("between two CLI parties with the offer's fingerprint changed, both report a path failure and the offering party fails before its channel-open budget, its data channel closed unopened and nothing delivered", async () => {
  const sharedSecret = generateSharedSecret();
  const channelsOpened: Array<Role> = [];
  const messagesDelivered: Array<Role> = [];
  const pathFailures: Record<Role, Array<WebRtcPathFailure>> = {
    inviter: [],
    acceptor: [],
  };
  const watch = (role: Role, channel: RTCDataChannel): void => {
    channel.stateChanged.subscribe((state) => {
      if (state === "open") channelsOpened.push(role);
    });
    channel.onMessage.subscribe(() => messagesDelivered.push(role));
  };

  // The acceptor offers and the inviter answers; the inviter is handed the
  // acceptor's offer with its fingerprint changed.
  const open = (role: Role) =>
    openWebRtcMessageConnection({
      location: {
        host: "127.0.0.1",
        port: broker.port,
        path: broker.path,
        key: broker.key,
        secure: false,
      },
      sharedSecret,
      role,
      iceServers: hostOnlyIce,
      rendezvousTimeoutMs: 60_000,
      closeFlushTimeoutMs: 5_000,
      onPathFailed: (failure) => {
        pathFailures[role].push(failure);
      },
      peerConnectionFactory: (configuration: WeriftPeerConfiguration) => {
        const peer = new RTCPeerConnection(configuration);
        openPeers.push(peer);
        peer.onDataChannel.subscribe((channel) => watch(role, channel));
        const createDataChannel = peer.createDataChannel.bind(peer);
        vi.spyOn(peer, "createDataChannel").mockImplementation((...args) => {
          const channel = createDataChannel(...args);
          watch(role, channel);
          return channel;
        });
        if (role === "inviter") {
          const setRemoteDescription = peer.setRemoteDescription.bind(peer);
          vi.spyOn(peer, "setRemoteDescription").mockImplementation(
            (description) =>
              setRemoteDescription(
                description.type === "offer" && description.sdp !== undefined
                  ? {
                      ...description,
                      sdp: withAlteredFingerprint(description.sdp),
                    }
                  : description,
              ),
          );
        }
        return peer;
      },
    });

  const startedAt = Date.now();
  const [inviter, acceptor] = await Promise.all([
    endingOf(open("inviter")),
    endingOf(open("acceptor")),
  ]);
  await new Promise((resolve) => setTimeout(resolve, SETTLE_AFTER_FAILURE_MS));

  expect(inviter.opened).toBe(false);
  expect(pathFailures.inviter).toEqual(["connection-failed"]);
  expect(pathFailures.acceptor).toEqual(["connection-failed"]);
  expect(acceptor.opened).toBe(false);
  expect(!acceptor.opened && String(acceptor.error)).toMatch(
    "the data channel closed before it opened",
  );
  // The budget runs from the partner's answer, which arrives after the start.
  expect(acceptor.at - startedAt).toBeLessThan(DEFAULT_CHANNEL_OPEN_TIMEOUT_MS);
  expect(channelsOpened).toEqual([]);
  expect(messagesDelivered).toEqual([]);
}, 90_000);
