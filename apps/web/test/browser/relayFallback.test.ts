/// <reference types="@vitest/browser-playwright/context" />

import { beforeEach, expect, inject, test } from "vitest";

import Peer from "peerjs";

import {
  deriveRelayExchangeId,
  deriveRelayKey,
} from "@alcove/core/relayCredential";
import {
  failureCauseOf,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
import { AEAD_ENVELOPE_VERSION } from "@alcove/core/connection/encryptedMessageConnection";
import { BoundedInboundFrames } from "@alcove/core/connection/webrtcInboundBounds";
// @ts-ignore this is really there
import PSI from "@openmined/psi.js/psi_wasm_web";
import { deriveRendezvousPeerId } from "@alcove/core/rendezvous";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { prepareForExchange } from "@alcove/core/exchange";

import {
  MAX_SIGNALING_FRAME_BYTES,
  boundPeerSignaling,
} from "@psi/transport/signalingBounds";
import { dialAsAcceptor, listenAsInviter } from "@psi/transport/rendezvous";
import {
  openOneShotPeerConnection,
  runExchangeLifecycle,
} from "@psi/exchangeLifecycle";
import { guardInboundConnections } from "@psi/transport/inboundConnections";
import { openRunConnectionWithRelayFallback } from "@psi/transport/relayFallback";
import { parkWebSocketRelayConnection } from "@psi/transport/websocketRelayConnection";
import { relayPlanForRun } from "@psi/transport/runRelayPlan";
import { waitForIncomingConnection } from "@psi/transport/waitForConnection";

import {
  canReachServer,
  clientRows,
  firstNameOnlyTerms,
  serverRows,
} from "../utils/pspiFixtures.js";

import type {
  WebRtcPathFailure,
  WebRtcPathHooks,
} from "@psi/transport/relayFallback";
import type { ExchangeErrorCategory } from "@psi/exchangeLifecycle";
import type { FailureCause } from "@alcove/failure-causes/failureCause";
import type { ForwardedMessage } from "../devServer/websocketRelay.js";
import type { PackedEngine } from "@openmined/psi.js/packed";
import type { PeerCloseOutcome } from "@psi/transport/waitForPeerClose";
import type { PeerOptions } from "peerjs";
import type { PreparedExchange } from "@alcove/core/exchange";
import type { RendezvousRole } from "@alcove/relay-protocol/rendezvousRoles";
import type { RunConnection } from "@psi/transport/runConnection";
import type { WebSocketRelayConnectionOptions } from "@psi/transport/websocketRelayConnection";
import type { WebSocketRelayForRun } from "@psi/transport/runRelayPlan";

// The fallback from WebRTC to the WebSocket relay, both browser parties in real
// Chromium over the standalone broker and the relay the browser project's
// globalSetup runs: with WebRTC blocked the exchange completes over the relay,
// every message after the key exchange an AEAD envelope as read at the relay;
// with WebRTC open the relay sockets close unused; and a party the relay paired
// with a connection that does not answer completes with the partner that
// arrives after it. Each party lists the relay
// as a run does, from the exchange's own relays (`relayPlanForRun`), and
// dials it over `wss`; the relay client's socket factory only records each
// socket it opens.

const brokerPort = inject("signalingBrokerPort") ?? 0;
const relayAddress = inject("websocketRelay");
const brokerHost = "127.0.0.1";
const hostString = `http://${brokerHost}:${String(brokerPort)}`;

/** A TLS relay under a reserved name that never resolves (RFC 6761). Held to
 * relay candidates alone, a party with only this relay has no WebRTC path,
 * as on a network that stops TURN. */
const UNREACHABLE_TURN_URL = "turns:relay.invalid:443";

/** The acceptor's channel-open bound, short of the default 30 s. */
const OPEN_TIMEOUT_MS = 8_000;

beforeEach(async (ctx) => {
  if (relayAddress === undefined)
    return ctx.skip("no WebSocket relay was provided");
  if (!(await canReachServer(hostString)))
    ctx.skip(`PeerJS coordination server at ${hostString} unreachable`);
});

/** The WebSocket relays a run lists from an exchange's own relays naming the
 * test's relay, with no default relay in the build. */
async function listedRelays(secret: string) {
  const plan = await relayPlanForRun(secret, undefined, undefined, {
    readOwn: () => ({
      kind: "set",
      relay: {
        turn: [],
        stun: [],
        ...(relayAddress !== undefined && { websocket: relayAddress.url }),
      },
    }),
    build: () => ({ kind: "none" }),
  });
  expect(plan.websocketRelays.map((relay) => relay.url)).toEqual([
    relayAddress?.url,
  ]);
  return plan.websocketRelays;
}

function relayOnly(options: PeerOptions): PeerOptions {
  return {
    ...options,
    config: { ...options.config, iceTransportPolicy: "relay" },
  };
}

/** What one party's relay sockets were sent and closed with. */
interface SocketRecord {
  opened: Array<WebSocket>;
  sent: Array<string>;
  /** The codes this side closed its sockets with. */
  closedWith: Array<number>;
}

/** One party, its WebRTC path open or blocked, listing the test relay. */
interface Party {
  role: RendezvousRole;
  sockets: SocketRecord;
  pathFailures: Array<WebRtcPathFailure>;
  notices: Array<string>;
  open: (context: {
    signal: AbortSignal;
    onCloseOutcome: (outcome: PeerCloseOutcome) => void;
    onExchangePath: (notice: string) => void;
  }) => Promise<RunConnection>;
}

async function enroll(secret: string): Promise<{
  exchangeId: string;
  relayKey: string;
}> {
  const exchangeId = await deriveRelayExchangeId(secret);
  const relayKey = await deriveRelayKey(secret);
  const response = await fetch(
    `${relayAddress?.testOrigin}/enroll?exchange_id=${exchangeId}&key=${relayKey}`,
  );
  expect(response.status).toBe(204);
  return { exchangeId, relayKey };
}

function party(
  role: RendezvousRole,
  secret: string,
  relays: ReadonlyArray<WebSocketRelayForRun>,
  blocked: boolean,
  relayTiming: Pick<
    WebSocketRelayConnectionOptions,
    "startTimeoutMs" | "redialIntervalMs"
  > = {},
): Party {
  const sockets: SocketRecord = { opened: [], sent: [], closedWith: [] };
  const pathFailures: Array<WebRtcPathFailure> = [];
  const createSocket = (url: string): WebSocket => {
    const socket = new WebSocket(url);
    sockets.opened.push(socket);
    const send = socket.send.bind(socket);
    socket.send = (data) => {
      if (typeof data === "string") sockets.sent.push(data);
      send(data);
    };
    const close = socket.close.bind(socket);
    socket.close = (code, reason) => {
      if (code !== undefined) sockets.closedWith.push(code);
      close(code, reason);
    };
    return socket;
  };
  const turn = blocked ? [UNREACHABLE_TURN_URL] : [];
  const policy = (options: PeerOptions) =>
    blocked ? relayOnly(options) : options;

  const openWebRtc = async (
    { signal, onPathFailed }: WebRtcPathHooks,
    onCloseOutcome: (outcome: PeerCloseOutcome) => void,
  ): Promise<RunConnection> => {
    const reported = (failure: WebRtcPathFailure) => {
      pathFailures.push(failure);
      onPathFailed?.(failure);
    };
    if (role === "acceptor") {
      const [peer, conn] = await dialAsAcceptor(
        secret,
        {
          channel: "webrtc",
          host: brokerHost,
          port: brokerPort,
          path: "/api/",
        },
        {
          signal,
          relay: { turn, stun: [] },
          openTimeoutMs: OPEN_TIMEOUT_MS,
          peerFactory: (id, options) => new Peer(id, policy(options)),
          onPathFailed: reported,
        },
      );
      return openOneShotPeerConnection(peer, conn, {
        signal,
        onCloseOutcome,
        onPathFailed: reported,
      });
    }
    const peer = new Peer(
      await deriveRendezvousPeerId(secret, "inviter"),
      policy({
        host: brokerHost,
        port: brokerPort,
        path: "/api/",
        config: {
          iceServers: blocked
            ? [{ urls: turn, username: "u", credential: "c" }]
            : [],
        },
      }),
    );
    guardInboundConnections(
      peer,
      await deriveRendezvousPeerId(secret, "acceptor"),
    );
    try {
      await new Promise<void>((resolve, reject) => {
        peer.once("open", () => resolve());
        peer.once("error", reject);
      });
      const conn = await waitForIncomingConnection(peer, {
        signal,
        onPathFailed: reported,
      });
      return await openOneShotPeerConnection(peer, conn, {
        signal,
        onCloseOutcome,
        onPathFailed: reported,
      });
    } catch (error) {
      peer.destroy();
      throw error;
    }
  };

  const notices: Array<string> = [];
  return {
    role,
    sockets,
    pathFailures,
    notices,
    open: ({ signal, onCloseOutcome, onExchangePath }) =>
      openRunConnectionWithRelayFallback(
        {
          role,
          sharedSecret: secret,
          relays,
          signal,
          onCloseOutcome,
          onExchangePath: (notice) => {
            notices.push(notice);
            onExchangePath(notice);
          },
          openWebRtc: (hooks) => openWebRtc(hooks, onCloseOutcome),
        },
        { createSocket, ...relayTiming },
      ),
  };
}

function prepared(role: RendezvousRole): PreparedExchange {
  const identity = role === "inviter" ? "server" : "client";
  return prepareForExchange(
    { linkageTerms: { ...firstNameOnlyTerms, identity } },
    identity,
    role === "inviter" ? serverRows : clientRows,
    ["first_name"],
  );
}

/** Run one party's whole exchange through the app's lifecycle. */
async function runParty(
  runner: Party,
  secret: string,
  psiLibrary: PackedEngine,
): Promise<{
  results: number;
  errors: Array<{ category: ExchangeErrorCategory; error: unknown }>;
}> {
  let results = 0;
  const errors: Array<{ category: ExchangeErrorCategory; error: unknown }> = [];
  await runExchangeLifecycle({
    acquire: async (context) => ({
      ...(await runner.open(context)),
      psi: Promise.resolve(psiLibrary),
      prepared: prepared(runner.role),
    }),
    exchangeRole: runner.role === "inviter" ? "responder" : "initiator",
    sharedSecret: secret,
    signal: new AbortController().signal,
    generateOutput: () => ({ kind: "matched" as const, resultsUrl: "blob:x" }),
    onStages: () => {},
    onStage: () => {},
    onResult: () => {
      results += 1;
    },
    onError: (failure) => errors.push(failure),
  });
  return { results, errors };
}

/** The frames one party sent through the relay, reassembled from the binary
 * messages the relay forwarded. */
function framesFrom(
  messages: Array<ForwardedMessage>,
  from: RendezvousRole,
): Array<unknown> {
  const frames = new BoundedInboundFrames();
  const values: Array<unknown> = [];
  for (const message of messages) {
    if (message.from !== from) continue;
    const bytes = Uint8Array.from(atob(message.base64), (c) => c.charCodeAt(0));
    const outcome = frames.accept(bytes);
    if (outcome.kind === "frame") values.push(outcome.value);
  }
  return values;
}

function bytesOf(value: unknown): Uint8Array | undefined {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return undefined;
}

test(
  "with WebRTC blocked the exchange completes over the relay, every frame after the key exchange an AEAD envelope at the relay",
  { timeout: 120_000 },
  async () => {
    const secret = generateSharedSecret();
    const { relayKey } = await enroll(secret);
    const relays = await listedRelays(secret);
    const psiLibrary = await (PSI() as Promise<PackedEngine>);
    const inviter = party("inviter", secret, relays, true);
    const acceptor = party("acceptor", secret, relays, true);

    const [inviterRun, acceptorRun] = await Promise.all([
      runParty(inviter, secret, psiLibrary),
      runParty(acceptor, secret, psiLibrary),
    ]);

    expect(inviterRun).toEqual({ results: 1, errors: [] });
    expect(acceptorRun).toEqual({ results: 1, errors: [] });
    const relayNotice =
      "This exchange runs over the WebSocket relay at " +
      `${new URL(relayAddress?.url ?? "").origin}.`;
    expect(inviter.notices).toEqual([relayNotice]);
    expect(acceptor.notices).toEqual([relayNotice]);
    // Chromium reports no ICE failure for a party with no candidate, so the
    // acceptor's start waits for its channel-open bound; it then abandons the
    // inviter's WebRTC open.
    expect(acceptor.pathFailures).toEqual(["channel-not-opened"]);

    const forwarded = (await (
      await fetch(`${relayAddress?.testOrigin}/forwarded?key=${relayKey}`)
    ).json()) as Array<ForwardedMessage>;
    for (const from of ["inviter", "acceptor"] as const) {
      const frames = framesFrom(forwarded, from);
      const firstEnvelope = frames.findIndex((frame) => bytesOf(frame));
      const handshake = frames.slice(0, firstEnvelope);
      const wrapped = frames.slice(firstEnvelope);
      expect(handshake.length).toBeGreaterThan(0);
      for (const frame of handshake) expect(bytesOf(frame)).toBeUndefined();
      expect(wrapped.length).toBeGreaterThan(0);
      for (const frame of wrapped)
        expect(bytesOf(frame)?.[0]).toBe(AEAD_ENVELOPE_VERSION);
    }
  },
);

test(
  "an acceptor the relay paired with a connection that does not answer dials again and completes with the inviter that arrives after it",
  { timeout: 120_000 },
  async () => {
    const secret = generateSharedSecret();
    const { exchangeId, relayKey } = await enroll(secret);
    const relays = await listedRelays(secret);
    const psiLibrary = await (PSI() as Promise<PackedEngine>);
    // Holds the inviter's role at the relay, never starts, and never dials
    // again, as a browser whose device lost its network.
    const silent = parkWebSocketRelayConnection({
      url: relayAddress?.url ?? "",
      exchangeId,
      relayKey,
      role: "inviter",
      redialIntervalMs: 600_000,
    });
    const timing = { startTimeoutMs: 500, redialIntervalMs: 300 };
    const acceptor = party("acceptor", secret, relays, true, timing);
    const inviter = party("inviter", secret, relays, true, timing);

    const acceptorRun = runParty(acceptor, secret, psiLibrary);
    await expect.poll(() => silent.paired, { timeout: 10_000 }).toBe(true);
    const inviterRun = runParty(inviter, secret, psiLibrary);

    expect(await inviterRun).toEqual({ results: 1, errors: [] });
    expect(await acceptorRun).toEqual({ results: 1, errors: [] });
    expect(acceptor.sockets.opened).toHaveLength(2);
    expect(acceptor.sockets.closedWith[0]).toBe(4000);
    silent.close();
  },
);

/** The inviter registered on the test broker as a run registers it. */
function listenOnTestBroker(secret: string): Promise<Peer> {
  const endpoint = {
    channel: "webrtc" as const,
    host: brokerHost,
    port: brokerPort,
    path: "/api/",
  };
  return listenAsInviter(secret, endpoint, {
    peerFactory: (id, options) =>
      boundPeerSignaling(
        new Peer(id, {
          ...options,
          host: brokerHost,
          port: brokerPort,
          path: "/api/",
          secure: false,
        }),
      ),
  });
}

/** The registered peer's socket to the coordination server. */
function signalingSocketOf(peer: Peer): WebSocket {
  const socket = (peer as unknown as { socket: { _socket?: unknown } }).socket
    ._socket;
  expect(socket).toBeInstanceOf(WebSocket);
  return socket as WebSocket;
}

/** Every own property value of `error`, as text. */
function ownText(error: unknown): string {
  const record = error as Record<string, unknown>;
  return Object.getOwnPropertyNames(record)
    .map((key) => String(record[key]))
    .join("\n");
}

/** How many listeners the wait attaches to its peer, by event. */
function waitListenerCounts(peer: Peer): Array<number> {
  return (["connection", "error", "disconnected"] as const).map((event) =>
    peer.listenerCount(event),
  );
}

test(
  "the coordination server's socket dropping ends the inviter's wait with a fixed failure, as a path failure",
  { timeout: 30_000 },
  async () => {
    const peer = await listenOnTestBroker(generateSharedSecret());
    try {
      const pathFailures: Array<WebRtcPathFailure> = [];
      const waiting = waitForIncomingConnection(peer, {
        timeoutMs: 20_000,
        onPathFailed: (failure) => pathFailures.push(failure),
      });
      signalingSocketOf(peer).close();

      const rejection = await waiting.catch((error: unknown) => error);
      expect(rejection).toMatchObject({
        name: "ConnectionError",
        kind: "transport",
        message:
          "The connection to the coordination server failed while this side " +
          "waited for your partner.",
      });
      expect(ownText(rejection)).not.toContain("Lost connection");
      expect(pathFailures).toEqual(["signaling-unreachable"]);
    } finally {
      peer.destroy();
    }
  },
);

// The last two are malformed: PeerJS copies the frame's `msg` object onto its
// error, so its message is not a string.
test.each([
  {
    refusal: "an ERROR message",
    frame: '{"type":"ERROR","payload":{"msg":"the server refused"}}',
    serverText: "the server refused",
  },
  {
    refusal: "ID-TAKEN",
    frame: '{"type":"ID-TAKEN"}',
    serverText: "is taken",
  },
  {
    refusal: "INVALID-KEY",
    frame: '{"type":"INVALID-KEY"}',
    serverText: "is invalid",
  },
  {
    refusal: "a frame over the signaling bound",
    frame: "x".repeat(MAX_SIGNALING_FRAME_BYTES + 1),
    serverText: "larger than the",
  },
  {
    refusal: "an ERROR message whose message is an object",
    frame:
      '{"type":"ERROR","payload":{"msg":{"message":{"said":"the server refused"}}}}',
    serverText: "the server refused",
  },
  {
    refusal: "an ERROR message whose message is a number",
    frame: '{"type":"ERROR","payload":{"msg":{"message":4040404}}}',
    serverText: "4040404",
  },
])(
  "a refusal from the coordination server ($refusal) ends the inviter's wait with a fixed failure holding none of its text, as no path failure",
  { timeout: 30_000 },
  async ({ frame, serverText }) => {
    const secret = generateSharedSecret();
    const inviterId = await deriveRendezvousPeerId(secret, "inviter");
    const peer = await listenOnTestBroker(secret);
    try {
      const listenersBefore = waitListenerCounts(peer);
      const pathFailures: Array<WebRtcPathFailure> = [];
      const waiting = waitForIncomingConnection(peer, {
        timeoutMs: 20_000,
        onPathFailed: (failure) => pathFailures.push(failure),
      });
      signalingSocketOf(peer).dispatchEvent(
        new MessageEvent("message", { data: frame }),
      );

      const rejection = await waiting.catch((error: unknown) => error);
      expect(rejection).toMatchObject({
        name: "ConnectionError",
        kind: "transport",
        message:
          "The coordination server closed the connection while this side " +
          "waited for your partner.",
      });
      expect(ownText(rejection)).not.toContain(inviterId);
      expect(ownText(rejection)).not.toContain(serverText);
      expect(pathFailures).toEqual([]);
      expect(waitListenerCounts(peer)).toEqual(listenersBefore);
    } finally {
      peer.destroy();
    }
  },
);

/** `listenAsInviter` on the test broker, where `act` runs on the peer's socket
 * once the registration waits, before the broker's own answer. An id refused
 * as taken is tried again for 2 seconds, not the default wait. */
function listenWithSocketAct(
  secret: string,
  act: (socket: WebSocket) => void,
): Promise<Peer> {
  const endpoint = {
    channel: "webrtc" as const,
    host: brokerHost,
    port: brokerPort,
    path: "/api/",
  };
  return listenAsInviter(secret, endpoint, {
    totalTimeoutMs: 2_000,
    peerFactory: (id, options) => {
      const peer = boundPeerSignaling(
        new Peer(id, {
          ...options,
          host: brokerHost,
          port: brokerPort,
          path: "/api/",
          secure: false,
        }),
      );
      queueMicrotask(() => act(signalingSocketOf(peer)));
      return peer;
    },
  });
}

test.each([
  {
    refusal: "an ERROR message",
    act: (socket: WebSocket) =>
      socket.dispatchEvent(
        new MessageEvent("message", {
          data: '{"type":"ERROR","payload":{"msg":"the server refused"}}',
        }),
      ),
    serverText: "the server refused",
    cause: {
      kind: "coordination-server-connection-failed",
      failure: "server-error",
    },
    errorKind: "transport",
  },
  {
    refusal: "an ERROR message naming an invalid key",
    act: (socket: WebSocket) =>
      socket.dispatchEvent(
        new MessageEvent("message", {
          data: '{"type":"ERROR","payload":{"msg":"Invalid key provided"}}',
        }),
      ),
    serverText: "Invalid key provided",
    cause: { kind: "coordination-key-refused" },
    errorKind: "usage",
  },
  {
    refusal: "INVALID-KEY",
    act: (socket: WebSocket) =>
      socket.dispatchEvent(
        new MessageEvent("message", { data: '{"type":"INVALID-KEY"}' }),
      ),
    serverText: "is invalid",
    cause: { kind: "coordination-key-refused" },
    errorKind: "usage",
  },
  {
    refusal: "ID-TAKEN",
    act: (socket: WebSocket) =>
      socket.dispatchEvent(
        new MessageEvent("message", { data: '{"type":"ID-TAKEN"}' }),
      ),
    serverText: "is taken",
    cause: { kind: "role-taken", at: "coordination-server" },
    errorKind: "usage",
  },
  {
    refusal: "the socket closing",
    act: (socket: WebSocket) => socket.close(),
    serverText: "Lost connection",
    cause: {
      kind: "coordination-server-connection-failed",
      failure: "no-connection",
    },
    errorKind: "transport",
  },
])(
  "a registration the coordination server ends with $refusal fails with the catalog's sentence for its cause and none of the server's text",
  { timeout: 30_000 },
  async ({ act, serverText, cause, errorKind }) => {
    const secret = generateSharedSecret();
    const inviterId = await deriveRendezvousPeerId(secret, "inviter");
    const rejection = await listenWithSocketAct(secret, act).catch(
      (error: unknown) => error,
    );

    expect(rejection).toMatchObject({
      name: "ConnectionError",
      kind: errorKind,
      message: failureCauseSentence(cause as FailureCause),
    });
    expect(failureCauseOf(rejection)).toEqual(cause);
    expect(ownText(rejection)).not.toContain(serverText);
    expect(ownText(rejection)).not.toContain(inviterId);
  },
);

test(
  "with WebRTC open the relay sockets close unused",
  { timeout: 60_000 },
  async () => {
    const secret = generateSharedSecret();
    const { relayKey } = await enroll(secret);
    const relays = await listedRelays(secret);
    const inviter = party("inviter", secret, relays, false);
    const acceptor = party("acceptor", secret, relays, false);
    const context = {
      signal: new AbortController().signal,
      onCloseOutcome: () => {},
      onExchangePath: () => {},
    };

    const opened = await Promise.all([
      inviter.open(context),
      acceptor.open(context),
    ]);

    const webRtcNotice = "This exchange runs over the WebRTC connection.";
    expect(inviter.notices).toEqual([webRtcNotice]);
    expect(acceptor.notices).toEqual([webRtcNotice]);
    for (const { sockets } of [inviter, acceptor]) {
      expect(sockets.opened.length).toBeGreaterThan(0);
      await expect
        .poll(() =>
          sockets.opened.every(
            (socket) => socket.readyState === WebSocket.CLOSED,
          ),
        )
        .toBe(true);
      expect(
        sockets.sent.map(
          (frame) => (JSON.parse(frame) as { type: string }).type,
        ),
      ).not.toContain("start");
    }
    // A socket the relay closed first, as its partner closed, takes no close
    // from this side, so one side's list may be empty.
    const closedWith = [
      ...inviter.sockets.closedWith,
      ...acceptor.sockets.closedWith,
    ];
    expect(closedWith.length).toBeGreaterThan(0);
    expect(closedWith.every((code) => code === 1000)).toBe(true);
    const forwarded = (await (
      await fetch(`${relayAddress?.testOrigin}/forwarded?key=${relayKey}`)
    ).json()) as Array<ForwardedMessage>;
    expect(forwarded).toEqual([]);
    for (const { connection, release } of opened) {
      await connection.close();
      release();
    }
  },
);
