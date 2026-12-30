import { createHash } from "node:crypto";
import { createSocket } from "node:dgram";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";

import { RTCPeerConnection } from "werift";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import logLibrary from "loglevel";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { MAX_WEBRTC_FRAME_BYTES } from "@alcove/connection/binaryPackBounds";
import { EncryptedMessageConnection } from "@alcove/session/encryptedMessageConnection";
import { packCloseSentinel, packValue } from "@alcove/webrtc/peerjsWire";
import { PEERJS_CHUNK_MTU } from "@alcove/connection/webrtcOutboundBound";
import { ConnectionError } from "@alcove/errors/errors";
import { setDiagnosticSink, setLogLevel } from "@alcove/untrusted-text/logger";
import { boundedInboundFramesWithBounds } from "@alcove/webrtc/webrtcInboundBounds";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";

import {
  FINAL_FRAME_UNCONFIRMED_WAIT_EXPIRED_MESSAGE,
  FinalFrameUnconfirmedError,
  openWebRtcMessageConnection,
  webRtcMessageConnection,
} from "../../../src/connection/webrtc/webrtcMessageConnection";
import {
  describeSelectedCandidatePair,
  readIceStats,
} from "../../../src/connection/webrtc/iceDiagnostics";
import {
  WERIFT_BUILT_IN_STUN_URI,
  buildPeerConfiguration,
  openWebRtcPeerSession,
} from "../../../src/connection/webrtc/weriftPeer";
import { snapshotDiagnosticSinkAndLevel } from "../../loggingTestSupport";
import { startBrokerProcess } from "../../signaling/brokerProcess";
import { startRefusingStunServer } from "./refusingStunServer";

import type { BrokerLocation } from "../../../src/connection/webrtc/brokerClient";
import type { RTCIceServer } from "werift";
import type { WebRtcPeerSession } from "../../../src/connection/webrtc/weriftPeer";
import type { BrokerProcess } from "../../signaling/brokerProcess";
import type { RefusingStunServer } from "./refusingStunServer";
import type { MessageConnection } from "@alcove/connection/messageConnection";

/**
 * The CLI WebRTC transport end to end: two real werift peers, real ICE, real
 * DTLS/SCTP, meeting through the repository's real vendored PeerJS broker --
 * measuring behavior no type signature states, like when candidates fire and
 * what a close with bytes still buffered delivers.
 *
 * ICE stays host-candidates-only, the only workable choice in a firewalled
 * container; an empty `iceServers` list would select werift's built-in
 * Google default instead. The two tests that must drive that default
 * intercept the DNS resolver, so it runs without a packet leaving the
 * machine.
 */

/**
 * The refusing loopback STUN server's entry: every binding query is answered
 * with an error, so werift gathers host candidates only and finishes at once
 * rather than on its 5 s timer. It is a real configured list, which is what
 * makes it the list actually used rather than the built-in default.
 */
let hostOnlyIce: Array<RTCIceServer>;

/**
 * The two halves of the endpoint the transport names as werift's built-in
 * default, split out of the one constant that holds it so the measurements below
 * cannot drift from what an operator is told.
 */
const BUILT_IN_STUN = ((uri: string) => {
  const parsed = /^stun:(?<host>[^:]+):(?<port>\d+)$/.exec(uri)?.groups;
  if (parsed === undefined)
    throw new Error(`built-in STUN URI is not a stun:host:port URI: ${uri}`);
  return { host: parsed.host, port: Number(parsed.port) };
})(WERIFT_BUILT_IN_STUN_URI);

let broker: BrokerProcess;
let stunServer: RefusingStunServer;
const openConnections: Array<MessageConnection> = [];

snapshotDiagnosticSinkAndLevel();

function location(): BrokerLocation {
  return {
    host: "127.0.0.1",
    port: broker.port,
    path: broker.path,
    key: broker.key,
    secure: false,
  };
}

/**
 * Shared per-party options. `closeFlushTimeoutMs` is cut well below the
 * shipped default so a test whose partner is already gone -- werift takes about
 * thirty seconds to notice -- tears down on the ceiling instead of on the
 * suite's patience.
 */
function partyOptions(sharedSecret: string) {
  return {
    location: location(),
    sharedSecret,
    iceServers: hostOnlyIce,
    rendezvousTimeoutMs: 60_000,
    channelOpenTimeoutMs: 30_000,
    closeFlushTimeoutMs: 5_000,
  };
}

/** Bring both parties up on one fresh secret and wait for both channels. */
async function connectedPair(): Promise<{
  inviter: MessageConnection;
  acceptor: MessageConnection;
}> {
  const common = partyOptions(generateSharedSecret());
  const [inviter, acceptor] = await Promise.all([
    openWebRtcMessageConnection({ ...common, role: "inviter" }),
    openWebRtcMessageConnection({ ...common, role: "acceptor" }),
  ]);
  openConnections.push(inviter, acceptor);
  return { inviter, acceptor };
}

/**
 * Drop every datagram this peer sends from now on. werift's peer-connection
 * close tells the remote side, which closes its data channel at once, so a
 * test that must tell another close apart from that one cuts it off first.
 */
function cutOutboundTraffic(session: WebRtcPeerSession): void {
  const protocols = (
    session.channel as unknown as {
      sctp: {
        transport: {
          iceTransport: {
            connection: {
              protocols: Array<{ transport: { send: () => Promise<void> } }>;
            };
          };
        };
      };
    }
  ).sctp.transport.iceTransport.connection.protocols;
  expect(protocols.length).toBeGreaterThan(0);
  for (const protocol of protocols)
    protocol.transport.send = () => Promise.resolve();
}

/** `session`, cut off from the network as its peer connection is torn down. */
function silentOnTeardown(session: WebRtcPeerSession): WebRtcPeerSession {
  return {
    ...session,
    close: async () => {
      cutOutboundTraffic(session);
      await session.close();
    },
  };
}

const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

beforeAll(async () => {
  stunServer = await startRefusingStunServer();
  hostOnlyIce = stunServer.iceServers;
  broker = await startBrokerProcess();
}, 60_000);

afterEach(async () => {
  for (const connection of openConnections.splice(0)) {
    await connection.close().catch(() => {
      // Already terminal: the test that owned it closed or failed it.
    });
  }
}, 60_000);

afterAll(async () => {
  await broker?.stop();
  await stunServer?.stop();
});

test("two CLI peers exchange frames in both directions over a real channel", async () => {
  const { inviter, acceptor } = await connectedPair();

  await acceptor.send({ step: "hello", from: "acceptor" });
  expect(await inviter.receive()).toEqual({ step: "hello", from: "acceptor" });

  await inviter.send({ step: "hello-back", from: "inviter" });
  expect(await acceptor.receive()).toEqual({
    step: "hello-back",
    from: "inviter",
  });
}, 120_000);

test.each(["inviter", "acceptor"] as const)(
  "a partner arriving after the %s's first connection attempt ended is met by a later one",
  async (first) => {
    // Short attempts, so the first party tears its first registration and
    // peer connection down and registers the same id again before the
    // second party starts: the real broker has to take that re-registration.
    const attemptMs = 12_000;
    const common = {
      ...partyOptions(generateSharedSecret()),
      attemptMs,
      attemptOfferQuietMs: 4_000,
    };
    const second = first === "inviter" ? "acceptor" : "inviter";
    const lines: Array<string> = [];
    setDiagnosticSink((_method, _prefix, args) => {
      lines.push(args.map((arg) => String(arg)).join(" "));
    });
    setLogLevel(logLibrary.levels.DEBUG);
    // The attempt-2 line is logged before that attempt registers, so the
    // broker's OPEN on a second socket marks the re-registration done.
    let registrations = 0;
    const countRegistrations = (url: string): WebSocket => {
      const socket = new WebSocket(url);
      socket.addEventListener("message", (event: MessageEvent) => {
        try {
          if (JSON.parse(String(event.data))?.type === "OPEN")
            registrations += 1;
        } catch {
          // Not a frame the count needs.
        }
      });
      return socket;
    };
    const early = openWebRtcMessageConnection({
      ...common,
      role: first,
      socketFactory: countRegistrations,
    });
    early.catch(() => {
      // Awaited below; this only keeps an early failure from going unhandled.
    });
    await vi.waitFor(
      () => {
        expect(
          lines.some((line) => line.includes("starting connection attempt 2")),
        ).toBe(true);
        expect(registrations).toBeGreaterThanOrEqual(2);
      },
      { timeout: attemptMs + 10_000, interval: 50 },
    );
    const [waited, arrived] = await Promise.all([
      early,
      openWebRtcMessageConnection({ ...common, role: second }),
    ]);
    openConnections.push(waited, arrived);

    await arrived.send({ step: "hello", from: second });
    expect(await waited.receive()).toEqual({ step: "hello", from: second });
  },
  120_000,
);

test("a frame past the chunk threshold arrives byte-identical in both directions", async () => {
  const { inviter, acceptor } = await connectedPair();
  const body = new Uint8Array(PEERJS_CHUNK_MTU * 5 + 137);
  for (let i = 0; i < body.length; i += 1) body[i] = (i * 31) % 251;
  const digest = sha256(body);

  await acceptor.send(body);
  expect(sha256((await inviter.receive()) as Uint8Array)).toBe(digest);

  await inviter.send(body);
  expect(sha256((await acceptor.receive()) as Uint8Array)).toBe(digest);
}, 120_000);

test("the final frame is delivered before the clean close", async () => {
  // The delivery contract's critical half: `send` resolves on local
  // hand-off, so a close that tore the channel down without draining would lose
  // a frame this size outright. The receiver reads AFTER the sender has closed,
  // so nothing but the drain can have delivered it.
  const { inviter, acceptor } = await connectedPair();
  const body = new Uint8Array(PEERJS_CHUNK_MTU * 60);
  body.fill(0xa5);
  const digest = sha256(body);

  await acceptor.send(body);
  await acceptor.close();

  expect(sha256((await inviter.receive()) as Uint8Array)).toBe(digest);

  // And the close itself lands behind that frame, as a terminal transport error
  // rather than a hang.
  const after = await inviter.receive().then(
    () => undefined,
    (err: unknown) => err as ConnectionError,
  );
  expect(after).toBeInstanceOf(ConnectionError);
  expect(after?.kind).toBe("transport");
}, 180_000);

test("a 200,000-record frame crosses the channel whole", async () => {
  // The record-scaling frame at a size no exchange could send while the
  // outbound path packed recursively: the largest of the four, one entry per
  // matched record. It is also the size at which the send path pushes its
  // datagrams into the channel in one uninterrupted loop, so this measures that
  // push as much as the encoding. An exchange sends it inside the channel
  // encryption, so the receiver here lifts the size it holds a frame that is
  // not binary to before the key exchange.
  const common = partyOptions(generateSharedSecret());
  const [inviter, acceptor] = await Promise.all([
    openWebRtcMessageConnection({
      ...common,
      role: "inviter",
      inboundFrames: () =>
        boundedInboundFramesWithBounds({
          maxNonBinaryFrameBytes: MAX_WEBRTC_FRAME_BYTES,
        }),
    }),
    openWebRtcMessageConnection({ ...common, role: "acceptor" }),
  ]);
  openConnections.push(inviter, acceptor);
  const frame = Array.from({ length: 200_000 }, (_, index) => ({
    theirIndex: index,
    iteration: index % 3,
  }));
  const packed = packValue(frame);
  const datagrams = Math.ceil(packed.byteLength / PEERJS_CHUNK_MTU);
  expect(datagrams).toBeGreaterThan(300);

  await acceptor.send(frame);
  const received = await inviter.receive();

  // Compared by digest of the re-encoded frame rather than element by element:
  // the bytes are the contract, and 200,000 objects compared structurally cost
  // more than the exchange itself.
  expect(sha256(packValue(received))).toBe(sha256(packed));
}, 180_000);

test("a configured iceServers list reaches the peer connection cut to its first STUN url and first TURN url", async () => {
  // `getConfiguration()` echoes its input, so this asserts PASS-THROUGH -- that
  // the configured list reaches werift as the run cut it -- not suppression of
  // the built-in default, which no readable API can show.
  const sharedSecret = generateSharedSecret();
  const refusingUrl = (stunServer.iceServers[0] as { urls: string }).urls;
  const firstTurn = {
    urls: "turn:127.0.0.1:3480?transport=tcp",
    username: "alcove",
    credential: "not-a-real-credential",
  };
  const configured = [
    { urls: [refusingUrl, "stun:127.0.0.1:3481"] },
    firstTurn,
    { ...firstTurn, urls: "turn:127.0.0.1:3482?transport=tcp" },
  ];
  const handed = [{ urls: [refusingUrl] }, firstTurn];
  const seen: Array<unknown> = [];
  const attempt = openWebRtcMessageConnection({
    location: location(),
    sharedSecret,
    role: "acceptor",
    iceServers: configured,
    rendezvousTimeoutMs: 1_500,
    peerConnectionFactory: (configuration) => {
      seen.push(configuration.iceServers);
      // Build the real peer connection with what it was handed, then read the
      // configuration back off it: the assertion is about what werift received,
      // not about what this factory was called with.
      const peer = new RTCPeerConnection(configuration);
      seen.push(peer.getConfiguration().iceServers);
      return peer;
    },
  });
  // No partner is listening, so the rendezvous times out; the configuration was
  // already captured on the way in.
  await expect(attempt).rejects.toThrow(ConnectionError);
  expect(seen[0]).toEqual(handed);
  expect(seen[1]).toEqual(handed);
}, 60_000);

/**
 * Gather ICE on a real werift peer built with `config`, recording every hostname
 * werift resolves through DNS while it does so. The lookups are short-circuited
 * to fail fast, so nothing reaches the network and the built-in default's own
 * STUN resolution never completes; only the fact that it was attempted matters.
 * werift resolves through `dns.promises.lookup` (measured), from 0.28.0 also
 * through a namespace import of `node:dns/promises`, which sees the hook only
 * once `syncBuiltinESMExports` copies it in; the callback form is hooked too so
 * a future switch does not silently blind this check.
 */
async function stunHostsLookedUp(
  config: ConstructorParameters<typeof RTCPeerConnection>[0],
): Promise<Set<string>> {
  const lookedUp = new Set<string>();
  const realPromiseLookup = dns.promises.lookup;
  const realCallbackLookup = dns.lookup;
  (dns.promises as { lookup: unknown }).lookup = async (
    hostname: string,
  ): Promise<never> => {
    lookedUp.add(hostname);
    throw new Error("suppressed by the STUN-suppression check");
  };
  (dns as { lookup: unknown }).lookup = (
    hostname: string,
    options: unknown,
    callback: unknown,
  ): void => {
    lookedUp.add(hostname);
    const cb = (typeof options === "function" ? options : callback) as (
      err: Error,
    ) => void;
    cb(new Error("suppressed by the STUN-suppression check"));
  };
  syncBuiltinESMExports();
  const peer = new RTCPeerConnection(config);
  try {
    peer.createDataChannel("dc_suppression", { ordered: true });
    await peer.setLocalDescription(await peer.createOffer());
    // The default's lookup fires within milliseconds of gathering starting; this
    // window is orders of magnitude above that, so its absence is suppression,
    // not a race.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
  } finally {
    (dns.promises as { lookup: unknown }).lookup = realPromiseLookup;
    (dns as { lookup: unknown }).lookup = realCallbackLookup;
    syncBuiltinESMExports();
    await peer.close();
  }
  return lookedUp;
}

test("a configured iceServers list suppresses werift's built-in Google STUN default", async () => {
  // The privacy-relevant half of the replace-not-add assumption, which
  // `getConfiguration()` cannot show: an operator who configures their own STUN
  // is not also silently disclosing their public IP to Google's default. Held by
  // werift's own DNS resolution -- the default resolves stun.l.google.com, a
  // configured list does not.
  const withDefault = await stunHostsLookedUp({});
  expect([...withDefault]).toContain(BUILT_IN_STUN.host);

  const withConfigured = await stunHostsLookedUp({ iceServers: hostOnlyIce });
  expect([...withConfigured]).not.toContain(BUILT_IN_STUN.host);
}, 60_000);

test("a list holding only a turn url still resolves werift's built-in Google STUN default", async () => {
  // Only a `stun` url replaces the default, so an operator who sets `turn` alone
  // still discloses their public IP to it.
  const turnOnly = await stunHostsLookedUp({
    iceServers: [
      {
        urls: "turn:127.0.0.1:3478",
        username: "user",
        credential: "credential",
      },
    ],
  });
  expect([...turnOnly]).toContain(BUILT_IN_STUN.host);
}, 60_000);

test("a run's list from a UDP turn url alone does not resolve the Google default, and from a TCP one does", async () => {
  const silent = { warn: () => {}, info: () => {} };
  const runList = (urls: string) =>
    buildPeerConfiguration(
      [{ urls, username: "user", credential: "credential" }],
      silent,
    );
  const overUdp = await stunHostsLookedUp(runList("turn:127.0.0.1:3478"));
  expect([...overUdp]).not.toContain(BUILT_IN_STUN.host);
  const overTcp = await stunHostsLookedUp(
    runList("turn:127.0.0.1:3478?transport=tcp"),
  );
  expect([...overTcp]).toContain(BUILT_IN_STUN.host);
}, 60_000);

/**
 * Every STUN binding request a peer built with no `iceServers` sends to the
 * endpoint {@link WERIFT_BUILT_IN_STUN_URI} names, observed on a loopback socket
 * bound to that port. The default's hostname resolves to loopback for the
 * duration, so both halves of the endpoint are measured -- the host through the
 * resolver werift asks, the port through the datagram it addresses -- and no
 * packet leaves the machine.
 */
async function builtInStunRequests(): Promise<Array<Buffer>> {
  const received: Array<Buffer> = [];
  const realPromiseLookup = dns.promises.lookup;
  const realCallbackLookup = dns.lookup;
  (dns.promises as { lookup: unknown }).lookup = async (
    hostname: string,
  ): Promise<{ address: string; family: number }> => {
    if (hostname !== BUILT_IN_STUN.host)
      throw new Error(`unexpected lookup of ${hostname}`);
    return { address: "127.0.0.1", family: 4 };
  };
  (dns as { lookup: unknown }).lookup = (
    hostname: string,
    options: unknown,
    callback: unknown,
  ): void => {
    const cb = (typeof options === "function" ? options : callback) as (
      err: Error | null,
      address?: string,
      family?: number,
    ) => void;
    if (hostname !== BUILT_IN_STUN.host)
      cb(new Error(`unexpected lookup of ${hostname}`));
    else cb(null, "127.0.0.1", 4);
  };
  const socket = createSocket("udp4");
  socket.on("message", (message) => received.push(message));
  await new Promise<void>((resolve) =>
    socket.bind(BUILT_IN_STUN.port, "127.0.0.1", resolve),
  );
  const peer = new RTCPeerConnection({});
  try {
    peer.createDataChannel("dc_default_endpoint", { ordered: true });
    await peer.setLocalDescription(await peer.createOffer());
    // The first request goes out within milliseconds of gathering starting, and
    // werift retransmits; this window is orders of magnitude above that, so an
    // empty result means the endpoint moved, not that the test was impatient.
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  } finally {
    (dns.promises as { lookup: unknown }).lookup = realPromiseLookup;
    (dns as { lookup: unknown }).lookup = realCallbackLookup;
    await peer.close();
    socket.close();
  }
  return received;
}

test("the built-in default is the endpoint the warning and the export panel name", async () => {
  // WERIFT_BUILT_IN_STUN_URI is a first-party copy of a library fact, and the
  // operator reads it as a confidentiality statement before handing a secret to a
  // scheduler. Driving the library is the only correct way to hold it: a peer with
  // no configured list must address its binding requests to exactly this host and
  // this port.
  const requests = await builtInStunRequests();
  expect(requests.length).toBeGreaterThan(0);
  // Message type 0x0001 (binding request) and the RFC 5389 magic cookie, so an
  // unrelated datagram arriving on the port cannot stand in for the measurement.
  for (const request of requests) {
    expect(request.readUInt16BE(0)).toBe(0x0001);
    expect(request.readUInt32BE(4)).toBe(0x2112a442);
  }
}, 60_000);

/**
 * The candidate types ICE defines. The diagnostics read werift's own entries by
 * field name, so a selected type outside this set is a field that moved rather
 * than an unusual network path.
 */
const ICE_CANDIDATE_TYPES = ["host", "srflx", "prflx", "relay"];

test("the ICE report reads the statistics real werift produces", async () => {
  // The reader itself is exercised against hand-written reports in
  // test/unit/connection/webrtcIceDiagnostics.test.ts. What only a live pair
  // holds is that the entries werift emits still have the field names it keys
  // on -- `candidateType`, `localCandidateId`, `remoteCandidateId`, `state`,
  // `nominated` -- so a bump that renames one reddens here rather than reaching
  // an operator as a report that quietly names nothing.
  const common = partyOptions(generateSharedSecret());
  const peers: Array<RTCPeerConnection> = [];
  const capturePeer = (configuration: {
    iceServers?: Array<RTCIceServer>;
  }): RTCPeerConnection => {
    const peer = new RTCPeerConnection(configuration);
    peers.push(peer);
    return peer;
  };
  const [inviter, acceptor] = await Promise.all([
    openWebRtcMessageConnection({
      ...common,
      role: "inviter",
      peerConnectionFactory: capturePeer,
    }),
    openWebRtcMessageConnection({
      ...common,
      role: "acceptor",
      peerConnectionFactory: capturePeer,
    }),
  ]);
  openConnections.push(inviter, acceptor);
  // One frame each way first, so the pair the report names is one that carried
  // the exchange rather than one that had only been probed.
  await acceptor.send({ step: "hello" });
  expect(await inviter.receive()).toEqual({ step: "hello" });

  expect(peers).toHaveLength(2);
  for (const peer of peers) {
    const report = await readIceStats(peer);
    if (report === undefined)
      throw new Error("the open channel reported no ICE statistics");
    expect(report.local.count).toBeGreaterThan(0);
    expect(report.remote.count).toBeGreaterThan(0);
    expect(report.succeededPairCount).toBeGreaterThan(0);
    expect(ICE_CANDIDATE_TYPES).toContain(report.selected?.localType);
    expect(ICE_CANDIDATE_TYPES).toContain(report.selected?.remoteType);
    expect(describeSelectedCandidatePair(report)).toMatch(
      /^local [a-z]+, remote [a-z]+$/,
    );
  }
}, 120_000);

/** A peer's own description, or a failure naming the peer that had none. */
function sdpOf(peer: RTCPeerConnection): string {
  const sdp = peer.localDescription?.sdp;
  if (sdp === undefined || sdp === "")
    throw new Error("the peer connection produced no local description");
  return sdp;
}

/**
 * A candidate type outside ICE's vocabulary, in the shape a hostile partner
 * would send one. The token is the partner's own text, so what werift does with
 * it is what decides whether a report can hold partner-chosen bytes at all.
 */
const UNRECOGNIZED_CANDIDATE_TYPE = "FAKE\u001b[31m";

test("a candidate type werift does not recognize reaches no report", async () => {
  // iceDiagnostics.ts states this as the reason its bounding and escaping are
  // defense against a version bump rather than the control keeping a partner's
  // text off the terminal, and only the library can hold it: the line is
  // accepted without throwing and then appears in no getStats entry.
  const dialer = new RTCPeerConnection({ iceServers: hostOnlyIce });
  const answerer = new RTCPeerConnection({ iceServers: hostOnlyIce });
  try {
    dialer.createDataChannel("probe");
    await dialer.setLocalDescription(await dialer.createOffer());
    const offer = sdpOf(dialer);
    await answerer.setRemoteDescription({ type: "offer", sdp: offer });
    await answerer.setLocalDescription(await answerer.createAnswer());
    // werift inlines its gathered candidates in the SDP, so stripping them
    // leaves the two handed over below as the only remote candidates this side
    // ever sees.
    const trickled = sdpOf(answerer)
      .split("\r\n")
      .filter(
        (line) =>
          !line.startsWith("a=candidate:") &&
          !line.startsWith("a=end-of-candidates"),
      )
      .join("\r\n");
    await dialer.setRemoteDescription({ type: "answer", sdp: trickled });
    const mid = /a=mid:(\S+)/.exec(trickled)?.[1];
    // Neither call is guarded: a throw here is the measurement failing rather
    // than a candidate to absorb.
    await dialer.addIceCandidate({
      candidate:
        "candidate:1 1 udp 2130706430 127.0.0.8 5001 typ host generation 0",
      sdpMid: mid,
      sdpMLineIndex: 0,
    });
    await dialer.addIceCandidate({
      candidate:
        `candidate:2 1 udp 2130706431 127.0.0.9 5000 typ ` +
        `${UNRECOGNIZED_CANDIDATE_TYPE} generation 0`,
      sdpMid: mid,
      sdpMLineIndex: 0,
    });
    // The well-formed one landing is what makes the other's absence a
    // measurement rather than a race: both were handed over together.
    const report = await vi.waitFor(
      async () => {
        const stats = await readIceStats(dialer);
        expect(stats?.remote.types).toContain("host");
        return stats;
      },
      { timeout: 10_000 },
    );
    expect(report?.remote.types.join(" ")).not.toContain("FAKE");
  } finally {
    await Promise.all([dialer.close(), answerer.close()]);
  }
}, 60_000);

test("an over-cap inbound frame fails the connection closed", async () => {
  // The bound is driven over the real channel rather than at the reassembler,
  // so what is exercised is the whole receive path: datagram, bound, unpack.
  const common = partyOptions(generateSharedSecret());
  const [inviter, acceptor] = await Promise.all([
    openWebRtcMessageConnection({
      ...common,
      role: "inviter",
      // A cap far below any real frame, so a modest send trips it.
      inboundFrames: () =>
        boundedInboundFramesWithBounds({ maxFrameBytes: 4_096 }),
    }),
    openWebRtcMessageConnection({ ...common, role: "acceptor" }),
  ]);
  openConnections.push(inviter, acceptor);

  await acceptor.send({ tag: "over-cap", body: new Uint8Array(64 * 1024) });
  const refusal = await inviter.receive().then(
    () => undefined,
    (err: unknown) => err as ConnectionError,
  );
  expect(refusal).toBeInstanceOf(ConnectionError);
  expect(refusal?.kind).toBe("protocol");
  expect(refusal?.message).toContain("4096");
}, 120_000);

test.each([1, 2])(
  "an over-cap inbound frame under envelope version %i reaches the caller of the encrypted connection as a protocol failure",
  async (envelope) => {
    const common = partyOptions(generateSharedSecret());
    const [inviter, acceptor] = await Promise.all([
      openWebRtcMessageConnection({
        ...common,
        role: "inviter",
        inboundFrames: () =>
          boundedInboundFramesWithBounds({ maxFrameBytes: 4_096 }),
      }),
      openWebRtcMessageConnection({ ...common, role: "acceptor" }),
    ]);
    openConnections.push(inviter, acceptor);
    const keying = {
      sessionKey: new Uint8Array(32).fill(0x3c) as Uint8Array<ArrayBuffer>,
      negotiated: { kex: 3, protocol: 1, envelope },
    };
    const [receiving, sending] = await Promise.all([
      EncryptedMessageConnection.create(inviter, keying, "initiator"),
      EncryptedMessageConnection.create(acceptor, keying, "responder"),
    ]);

    await sending.send(new Uint8Array(64 * 1024));
    const refusal = await receiving.receive().then(
      () => undefined,
      (err: unknown) => err as ConnectionError,
    );
    expect(refusal).toBeInstanceOf(ConnectionError);
    expect(refusal?.kind).toBe("protocol");
    expect(refusal?.message).toContain("exceeds its 4096-byte size limit");
  },
  120_000,
);

test("a peer that reads the in-band close closes the channel behind it", async () => {
  // What a browser partner is waiting on: PeerJS reads delivery off its own
  // channel closing. Driven from a raw session, and the reader is cut off from
  // the network as its peer connection is torn down, so the close observed
  // here can only be the reader's channel close.
  const common = partyOptions(generateSharedSecret());
  const [watcher, readerSession] = await Promise.all([
    openWebRtcPeerSession({ ...common, role: "inviter" }),
    openWebRtcPeerSession({ ...common, role: "acceptor" }),
  ]);
  const reader = webRtcMessageConnection(
    silentOnTeardown(readerSession),
    common,
  );
  openConnections.push(reader);
  try {
    watcher.channel.send(Buffer.from(packCloseSentinel()));
    const half = await reader.receive().then(
      () => undefined,
      (err: unknown) => err as ConnectionError,
    );
    expect(half?.kind).toBe("transport");

    await vi.waitFor(() => expect(watcher.channel.readyState).toBe("closed"), {
      timeout: 10_000,
    });
  } finally {
    await watcher.close();
  }
}, 120_000);

test("a clean close of this side's own closes the channel too", async () => {
  // The other half of the same signal. Handing the sentinel to the wire is not
  // the peer having it, so the channel's own close is what the partner ends
  // its wait on. The closer is cut off as its peer connection is torn down, as
  // above, so the watcher's channel closes only on the closer's channel close.
  const common = partyOptions(generateSharedSecret());
  const [watcher, closerSession] = await Promise.all([
    openWebRtcPeerSession({ ...common, role: "inviter" }),
    openWebRtcPeerSession({ ...common, role: "acceptor" }),
  ]);
  const closer = webRtcMessageConnection(
    silentOnTeardown(closerSession),
    common,
  );
  openConnections.push(closer);
  try {
    await closer.send({ tag: "final" });
    await closer.close();

    await vi.waitFor(() => expect(watcher.channel.readyState).toBe("closed"), {
      timeout: 10_000,
    });
  } finally {
    await watcher.close();
  }
}, 120_000);

test("closing after the partner has vanished ends on the flush ceiling and reports the frame unconfirmed", async () => {
  // The drain waits for the peer to acknowledge, and a peer that is simply
  // gone never does: werift keeps reporting the connection up for about
  // thirty seconds, with `bufferedAmount` pinned at its peak. The ceiling is
  // what ends the close instead of the peer-loss signal, and the close says
  // the frame was not confirmed rather than reporting a clean close.
  //
  // The partner is cut off from the network before it is torn down, and torn
  // down at the session rather than through its message connection: werift's
  // close tells the remote side, as a close sentinel would, and a peer that
  // says it is going has not vanished.
  const common = partyOptions(generateSharedSecret());
  const [vanishing, acceptor] = await Promise.all([
    openWebRtcPeerSession({ ...common, role: "inviter" }),
    openWebRtcMessageConnection({
      ...common,
      role: "acceptor",
      closeFlushTimeoutMs: 2_000,
    }),
  ]);

  // Buffer far more than can drain in the window, then take the partner away.
  await acceptor.send({
    tag: "stranded",
    body: new Uint8Array(4 * 1024 * 1024),
  });
  cutOutboundTraffic(vanishing);
  await vanishing.close();

  const started = Date.now();
  const failure = await acceptor.close().then(
    () => undefined,
    (err: unknown) => err,
  );
  const elapsed = Date.now() - started;
  expect(failure).toBeInstanceOf(FinalFrameUnconfirmedError);
  expect((failure as Error).message).toBe(
    FINAL_FRAME_UNCONFIRMED_WAIT_EXPIRED_MESSAGE,
  );
  expect(elapsed).toBeGreaterThanOrEqual(2_000);
  // Comfortably inside werift's ~30s consent-freshness detection, so it is the
  // ceiling that ended the wait and not the peer-loss signal.
  expect(elapsed).toBeLessThan(20_000);
}, 120_000);

test.each([
  {
    name: "rejects where the partner had not acknowledged the last message",
    bodyBytes: 4 * 1024 * 1024,
    acknowledged: false,
  },
  {
    name: "resolves where the partner had acknowledged it",
    bodyBytes: 16,
    acknowledged: true,
  },
])(
  "a close after the partner's teardown ended the connection $name",
  async ({ bodyBytes, acknowledged }) => {
    // The acknowledgement is read as the connection ends, so this holds only
    // while werift's queues outlast the partner's teardown.
    const common = partyOptions(generateSharedSecret());
    const [leaving, acceptorSession] = await Promise.all([
      openWebRtcPeerSession({ ...common, role: "inviter" }),
      openWebRtcPeerSession({ ...common, role: "acceptor" }),
    ]);
    const acceptor = webRtcMessageConnection(acceptorSession, common);
    openConnections.push(acceptor);

    await acceptor.send({ tag: "last", body: new Uint8Array(bodyBytes) });
    if (acknowledged)
      await vi.waitFor(
        () => expect(acceptorSession.outboundAcknowledged()).toBe(true),
        { timeout: 10_000 },
      );
    await leaving.close();
    await acceptor.terminated?.();

    const failure = await acceptor.close().then(
      () => undefined,
      (err: unknown) => err,
    );
    if (acknowledged) expect(failure).toBeUndefined();
    else {
      expect(failure).toBeInstanceOf(FinalFrameUnconfirmedError);
      expect(failureCauseOf(failure)).toMatchObject({
        kind: "final-message-unconfirmed",
        ending: "link-lost",
      });
    }
  },
  120_000,
);
