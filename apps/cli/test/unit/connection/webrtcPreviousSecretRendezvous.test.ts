import { afterEach, describe, expect, test, vi } from "vitest";
import logLibrary from "loglevel";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { ConnectionError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { deriveRendezvousPeerId } from "@alcove/webrtc/rendezvous";
import { setDiagnosticSink, setLogLevel } from "@alcove/untrusted-text/logger";

import {
  BROKER_MESSAGE,
  ID_TAKEN_MESSAGE,
} from "../../../src/connection/webrtc/brokerClient";
import {
  ID_HELD_NOTICE,
  ID_TAKEN_RETRY_WINDOW_MS,
  NO_STUN_URL_WARNING,
  openWebRtcPeerSession,
  relaysLeftOutWarning,
  StoredSecretsReplacedError,
} from "../../../src/connection/webrtc/weriftPeer";
import { exitCodeForError } from "../../../src/util/exit";
import { snapshotDiagnosticSinkAndLevel } from "../../loggingTestSupport";
import { waitFor } from "../../support";

import type { WebRtcPeerSession } from "../../../src/connection/webrtc/weriftPeer";
import type { RTCPeerConnection } from "werift";

/**
 * The acceptor's wait while its key file holds a previous secret
 * (docs/spec/KEY_EXCHANGE.md, "WebRTC rendezvous peer-id derivation"): which ids
 * it registers under and offers to, which rendezvous carries the session, and
 * what ends the other; and any run's wait on an id the coordination server
 * still holds (docs/spec/WEBRTC_TRANSPORT.md, Re-registering the same id). A scripted broker answers every registration, and a
 * scripted peer connection opens its channel on command.
 */

/** A broker socket that records what the client sent. */
class ScriptedSocket {
  static readonly OPEN = 1;
  readyState = 0;
  readonly sent: Array<Record<string, unknown>> = [];
  closeCalls = 0;
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(readonly id: string) {}

  addEventListener(type: string, handler: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(handler);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, handler: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(handler);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(): void {
    this.closeCalls += 1;
    this.readyState = 3;
  }

  register(): void {
    this.readyState = ScriptedSocket.OPEN;
    this.emit("open", {});
    this.deliver({ type: BROKER_MESSAGE.open });
  }

  refuseIdTaken(): void {
    this.readyState = ScriptedSocket.OPEN;
    this.deliver({ type: BROKER_MESSAGE.idTaken });
  }

  drop(): void {
    this.readyState = 3;
    this.emit("close", {});
  }

  refuseKey(): void {
    this.readyState = ScriptedSocket.OPEN;
    this.deliver({ type: BROKER_MESSAGE.invalidKey });
  }

  deliver(message: Record<string, unknown>): void {
    this.emit("message", { data: JSON.stringify(message) });
  }

  offeredTo(): Array<unknown> {
    return this.sent
      .filter((frame) => frame.type === BROKER_MESSAGE.offer)
      .map((frame) => frame.dst);
  }

  private emit(type: string, event: unknown): void {
    for (const handler of [...(this.listeners.get(type) ?? [])]) handler(event);
  }
}

class FakeChannel {
  readyState = "connecting";
  bufferedAmount = 0;
  readonly ordered = true;
  readonly maxRetransmits = null;
  readonly maxPacketLifeTime = null;
  onopen: (() => void) | undefined;
  onclose: (() => void) | undefined;
  onmessage: ((event: { data: unknown }) => void) | undefined;
  onerror: ((event: { error: unknown }) => void) | undefined;

  constructor(readonly label: string) {}

  open(): void {
    this.readyState = "open";
    this.onopen?.();
  }

  send(): void {}
  close(): void {}
}

/** A peer connection stand-in: no ICE, no DTLS. */
class ScriptedPeer {
  onicecandidate: ((event: { candidate?: unknown }) => void) | undefined;
  onconnectionstatechange: (() => void) | undefined;
  ondatachannel: ((event: { channel: unknown }) => void) | undefined;
  connectionState = "connected";
  readonly channels: Array<FakeChannel> = [];
  closeCalls = 0;
  readonly sctp = { sctp: { outboundQueue: [], sentQueue: [] } };

  createDataChannel(label: string): FakeChannel {
    const channel = new FakeChannel(label);
    this.channels.push(channel);
    return channel;
  }

  createOffer(): Promise<{ type: string; sdp: string }> {
    return Promise.resolve({ type: "offer", sdp: "v=0\r\noffer\r\n" });
  }

  createAnswer(): Promise<{ type: string; sdp: string }> {
    return Promise.resolve({ type: "answer", sdp: "v=0\r\nanswer\r\n" });
  }

  localDescription: { type: string; sdp: string } | undefined;

  setLocalDescription(description: {
    type: string;
    sdp: string;
  }): Promise<void> {
    this.localDescription = description;
    return Promise.resolve();
  }

  setRemoteDescription(): Promise<void> {
    return Promise.resolve();
  }

  addIceCandidate(): Promise<void> {
    return Promise.resolve();
  }

  getStats(): Promise<Map<string, unknown>> {
    return Promise.resolve(new Map());
  }

  close(): Promise<void> {
    this.closeCalls += 1;
    this.connectionState = "closed";
    return Promise.resolve();
  }
}

const sessions: Array<WebRtcPeerSession> = [];
const teardowns: Array<AbortController> = [];

snapshotDiagnosticSinkAndLevel();

afterEach(async () => {
  vi.useRealTimers();
  for (const session of sessions.splice(0)) await session.close();
  for (const teardown of teardowns.splice(0)) teardown.abort();
});

interface Leg {
  socket: ScriptedSocket;
  peer: ScriptedPeer;
}

/**
 * Start a rendezvous with scripted transports. Each registration is answered
 * with `OPEN`, except under an id `held` names, refused as `ID-TAKEN` until
 * that long after the start, the refusal arriving `refusalDelayMs` after its
 * registration where that is given, and under the id `refuseKeyUnder` names,
 * whose API key is refused; the second under the id `dropSecondUnder` names is
 * dropped unanswered. Resolves once `expectedRegistrations` sockets are wired.
 */
async function startRendezvous(options: {
  role: "inviter" | "acceptor";
  sharedSecret: string;
  previousSharedSecret?: string;
  rendezvousTimeoutMs?: number;
  channelOpenTimeoutMs?: number;
  attemptMs?: number;
  held?: Record<string, number>;
  refusalDelayMs?: number;
  refuseKeyUnder?: string;
  dropSecondUnder?: string;
  expectedRegistrations: number;
  onRegistered?: () => void;
  loadedSecretsStored?: () => Promise<boolean>;
  onIdHeld?: (notice: string) => void;
  signal?: AbortSignal;
  /** The ICE servers the run lists; absent is one STUN entry. */
  iceServers?: Array<{ urls: string }>;
  relaysLeftOut?: string[];
}): Promise<{
  session: Promise<WebRtcPeerSession>;
  sockets: Array<ScriptedSocket>;
  /** The latest socket, and the peer connection, of the rendezvous under `id`. */
  legUnder: (id: string) => Leg;
}> {
  const sockets: Array<ScriptedSocket> = [];
  const peers: Array<ScriptedPeer> = [];
  const teardown = new AbortController();
  teardowns.push(teardown);
  const startedAt = Date.now();
  const answer = (socket: ScriptedSocket): void => {
    const tries = sockets.filter(({ id }) => id === socket.id).length;
    if (socket.id === options.refuseKeyUnder) socket.refuseKey();
    else if (socket.id === options.dropSecondUnder && tries === 2)
      socket.drop();
    else if (Date.now() - startedAt >= (options.held?.[socket.id] ?? 0))
      socket.register();
    else if (options.refusalDelayMs === undefined) socket.refuseIdTaken();
    else setTimeout(() => socket.refuseIdTaken(), options.refusalDelayMs);
  };
  const session = openWebRtcPeerSession({
    location: {
      host: "127.0.0.1",
      port: 9000,
      path: "/api",
      key: "peerjs",
      secure: false,
    },
    role: options.role,
    sharedSecret: options.sharedSecret,
    ...(options.previousSharedSecret !== undefined && {
      previousSharedSecret: options.previousSharedSecret,
    }),
    iceServers: options.iceServers ?? [{ urls: "stun:127.0.0.1:3478" }],
    relaysLeftOut: options.relaysLeftOut,
    rendezvousTimeoutMs: options.rendezvousTimeoutMs ?? 10_000,
    channelOpenTimeoutMs: options.channelOpenTimeoutMs ?? 10_000,
    attemptMs: options.attemptMs,
    signal:
      options.signal === undefined
        ? teardown.signal
        : AbortSignal.any([options.signal, teardown.signal]),
    onRegistered: options.onRegistered,
    loadedSecretsStored: options.loadedSecretsStored,
    onIdHeld: options.onIdHeld,
    peerConnectionFactory: () => {
      const peer = new ScriptedPeer();
      peers.push(peer);
      return peer as unknown as RTCPeerConnection;
    },
    socketFactory: (url) => {
      const id = new URL(url).searchParams.get("id") ?? "";
      const socket = new ScriptedSocket(id);
      sockets.push(socket);
      queueMicrotask(() => answer(socket));
      return socket as unknown as WebSocket;
    },
  });
  session.then(
    (value) => sessions.push(value),
    () => {},
  );
  await waitFor(() => sockets.length === options.expectedRegistrations, {
    timeoutMs: 5_000,
    intervalMs: 5,
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  // Each rendezvous builds its one peer connection before it registers, so
  // the ids line up with the peer connections in creation order.
  const legUnder = (id: string): Leg => {
    const index = [...new Set(sockets.map((socket) => socket.id))].indexOf(id);
    if (index < 0) throw new Error(`no registration under ${id}`);
    return {
      socket: sockets.filter((socket) => socket.id === id).at(-1)!,
      peer: peers[index]!,
    };
  };
  return { session, sockets, legUnder };
}

async function idsOf(secret: string): Promise<{
  inviter: string;
  acceptor: string;
}> {
  const [inviter, acceptor] = await Promise.all([
    deriveRendezvousPeerId(secret, "inviter"),
    deriveRendezvousPeerId(secret, "acceptor"),
  ]);
  return { inviter, acceptor };
}

const CURRENT = generateSharedSecret();
const PREVIOUS = generateSharedSecret();

test("an acceptor holding a previous secret registers under the acceptor id of each secret and offers to the inviter id beside it", async () => {
  const current = await idsOf(CURRENT);
  const previous = await idsOf(PREVIOUS);
  const { sockets, legUnder } = await startRendezvous({
    role: "acceptor",
    sharedSecret: CURRENT,
    previousSharedSecret: PREVIOUS,
    expectedRegistrations: 2,
  });

  expect(sockets.map((socket) => socket.id).sort()).toEqual(
    [current.acceptor, previous.acceptor].sort(),
  );
  expect(legUnder(current.acceptor).socket.offeredTo()).toEqual([
    current.inviter,
  ]);
  expect(legUnder(previous.acceptor).socket.offeredTo()).toEqual([
    previous.inviter,
  ]);
});

test.each([
  ["an acceptor holding none", "acceptor", undefined],
  ["an inviter given one", "inviter", PREVIOUS],
  ["an acceptor whose previous secret is its current one", "acceptor", CURRENT],
] as const)(
  "%s registers under the current secret's id alone",
  async (_case, role, previousSharedSecret) => {
    const current = await idsOf(CURRENT);
    const { sockets } = await startRendezvous({
      role,
      sharedSecret: CURRENT,
      ...(previousSharedSecret !== undefined && { previousSharedSecret }),
      expectedRegistrations: 1,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sockets.map((socket) => socket.id)).toEqual([current[role]]);
  },
);

test.each([
  ["previous", PREVIOUS],
  ["current", CURRENT],
] as const)(
  "the rendezvous under the %s secret that opens first is the session, and the other's registration and peer connection are closed",
  async (_case, secret) => {
    const opening = (await idsOf(secret)).acceptor;
    const other = (await idsOf(secret === CURRENT ? PREVIOUS : CURRENT))
      .acceptor;
    let registrations = 0;
    const { session, legUnder } = await startRendezvous({
      role: "acceptor",
      sharedSecret: CURRENT,
      previousSharedSecret: PREVIOUS,
      expectedRegistrations: 2,
      onRegistered: () => {
        registrations += 1;
      },
    });

    legUnder(opening).peer.channels[0]!.open();
    const opened = await session;

    expect(opened.channel).toBe(legUnder(opening).peer.channels[0]);
    expect(legUnder(other).socket.closeCalls).toBeGreaterThan(0);
    expect(legUnder(other).peer.closeCalls).toBeGreaterThan(0);
    expect(legUnder(opening).peer.closeCalls).toBe(0);
    expect(registrations).toBe(1);
  },
);

test("a failure other than a partner who never arrived, on either rendezvous, ends both", async () => {
  const previous = await idsOf(PREVIOUS);
  const current = await idsOf(CURRENT);
  const { session, legUnder } = await startRendezvous({
    role: "acceptor",
    sharedSecret: CURRENT,
    previousSharedSecret: PREVIOUS,
    refuseKeyUnder: previous.acceptor,
    expectedRegistrations: 2,
  });

  const failure = await session.catch((err: unknown) => err);
  expect(failureCauseOf(failure)?.kind).toBe("coordination-key-refused");
  expect(legUnder(current.acceptor).socket.closeCalls).toBeGreaterThan(0);
  expect(legUnder(current.acceptor).peer.closeCalls).toBeGreaterThan(0);
});

test.each([
  {
    name: "the no-stun-url warning",
    iceServers: [],
    relaysLeftOut: undefined,
    line: NO_STUN_URL_WARNING,
  },
  {
    name: "the allowed_relays left-out line",
    iceServers: [{ urls: "stun:127.0.0.1:3478" }],
    relaysLeftOut: ["turn:relay.example:3478"],
    line: relaysLeftOutWarning(["turn:relay.example:3478"]),
  },
])(
  "an acceptor holding a previous secret logs $name once for the run",
  async ({ iceServers, relaysLeftOut, line }) => {
    const lines: Array<string> = [];
    setDiagnosticSink((_method, _prefix, args) => {
      lines.push(args.map((arg) => String(arg)).join(" "));
    });
    setLogLevel(logLibrary.levels.DEBUG);
    await startRendezvous({
      role: "acceptor",
      sharedSecret: CURRENT,
      previousSharedSecret: PREVIOUS,
      iceServers,
      relaysLeftOut,
      expectedRegistrations: 2,
    });
    expect(lines.filter((logged) => logged.includes(line))).toHaveLength(1);
  },
);

test("a wait no partner arrives at under either secret ends as a partner who never arrived", async () => {
  const { session } = await startRendezvous({
    role: "acceptor",
    sharedSecret: CURRENT,
    previousSharedSecret: PREVIOUS,
    rendezvousTimeoutMs: 300,
    expectedRegistrations: 2,
  });

  const failure = await session.catch((err: unknown) => err);
  expect(failure).toBeInstanceOf(ConnectionError);
  expect(failureCauseOf(failure)?.kind).toBe("partner-never-arrived");
});

test.each([
  ["current", CURRENT],
  ["previous", PREVIOUS],
])(
  "a wait that runs out after the partner was reached under the %s secret alone reports no direct connection",
  async (_which, secret) => {
    const { inviter, acceptor } = await idsOf(secret);
    const { session, legUnder } = await startRendezvous({
      role: "acceptor",
      sharedSecret: CURRENT,
      previousSharedSecret: PREVIOUS,
      rendezvousTimeoutMs: 600,
      channelOpenTimeoutMs: 100,
      attemptMs: 200,
      expectedRegistrations: 2,
    });
    legUnder(acceptor).socket.deliver({
      type: BROKER_MESSAGE.answer,
      src: inviter,
      payload: { sdp: { type: "answer", sdp: "v=0\r\nanswer\r\n" } },
    });

    const failure = await session.catch((err: unknown) => err);
    expect(failureCauseOf(failure)).toEqual({
      kind: "no-direct-connection",
      relay: "none",
    });
    expect(((failure as Error).cause as Error).message).toContain(
      "this run's wait of",
    );
  },
);

describe("an id the coordination server still holds from a dropped run", () => {
  const BROKER_HOLD_MS = 90_000;
  const RETRY_WINDOW_MS = ID_TAKEN_RETRY_WINDOW_MS;
  const WAIT_MS = 10 * 60_000;

  function holdClock(): void {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "Date"],
      shouldAdvanceTime: true,
    });
  }

  async function heldIds(
    secrets: ReadonlyArray<string>,
    heldMs: number,
    role: "inviter" | "acceptor" = "acceptor",
  ): Promise<Record<string, number>> {
    const ids = await Promise.all(secrets.map(idsOf));
    return Object.fromEntries(ids.map((pair) => [pair[role], heldMs]));
  }

  async function settled(session: Promise<unknown>): Promise<boolean> {
    let done = false;
    const mark = (): void => {
      done = true;
    };
    session.then(mark, mark);
    await vi.advanceTimersByTimeAsync(0);
    return done;
  }

  test.each(
    [
      { held: "the previous secret's id", heldSecrets: [PREVIOUS] },
      { held: "each secret's id", heldSecrets: [CURRENT, PREVIOUS] },
    ].flatMap((held) => [
      { ...held, partner: "current", partnerSecret: CURRENT },
      { ...held, partner: "previous", partnerSecret: PREVIOUS },
    ]),
  )(
    "with $held held, the wait goes on and meets a partner on the $partner secret",
    async ({ heldSecrets, partnerSecret }) => {
      holdClock();
      const partner = await idsOf(partnerSecret);
      const onIdHeld = vi.fn();
      let registrations = 0;
      const { session, legUnder } = await startRendezvous({
        role: "acceptor",
        sharedSecret: CURRENT,
        previousSharedSecret: PREVIOUS,
        rendezvousTimeoutMs: WAIT_MS,
        held: await heldIds(heldSecrets, BROKER_HOLD_MS),
        expectedRegistrations: 2,
        onRegistered: () => {
          registrations += 1;
        },
        loadedSecretsStored: () => Promise.resolve(true),
        onIdHeld,
      });
      expect(await settled(session)).toBe(false);
      expect(onIdHeld.mock.calls).toEqual([[ID_HELD_NOTICE]]);

      await vi.advanceTimersByTimeAsync(RETRY_WINDOW_MS + 1_000);
      expect(await settled(session)).toBe(false);
      const { socket, peer } = legUnder(partner.acceptor);
      expect(socket.offeredTo()).toContain(partner.inviter);

      peer.channels[0]!.open();
      expect((await session).channel).toBe(peer.channels[0]);
      expect(registrations).toBe(1);
      expect(onIdHeld).toHaveBeenCalledOnce();
    },
  );

  test("a partner on the current secret is met while the previous secret's id is still held", async () => {
    holdClock();
    const current = await idsOf(CURRENT);
    const { session, sockets, legUnder } = await startRendezvous({
      role: "acceptor",
      sharedSecret: CURRENT,
      previousSharedSecret: PREVIOUS,
      rendezvousTimeoutMs: WAIT_MS,
      held: await heldIds([PREVIOUS], BROKER_HOLD_MS),
      expectedRegistrations: 2,
    });
    const { peer } = legUnder(current.acceptor);
    peer.channels[0]!.open();
    expect((await session).channel).toBe(peer.channels[0]);

    const registered = sockets.length;
    await vi.advanceTimersByTimeAsync(BROKER_HOLD_MS);
    expect(sockets).toHaveLength(registered);
  });

  test.each([
    {
      held: "the previous secret's id",
      heldSecrets: [PREVIOUS],
      ends: "the retry window",
      rendezvousTimeoutMs: WAIT_MS,
      endsAtMs: RETRY_WINDOW_MS,
    },
    {
      held: "each secret's id",
      heldSecrets: [CURRENT, PREVIOUS],
      ends: "the retry window",
      rendezvousTimeoutMs: WAIT_MS,
      endsAtMs: RETRY_WINDOW_MS,
    },
    {
      held: "each secret's id",
      heldSecrets: [CURRENT, PREVIOUS],
      ends: "a shorter rendezvous budget",
      rendezvousTimeoutMs: 60_000,
      endsAtMs: 60_000,
    },
  ])(
    "$held still refused at the end of $ends ends the wait with a first registration's refusal",
    async ({ heldSecrets, rendezvousTimeoutMs, endsAtMs }) => {
      holdClock();
      const { session, sockets } = await startRendezvous({
        role: "acceptor",
        sharedSecret: CURRENT,
        previousSharedSecret: PREVIOUS,
        rendezvousTimeoutMs,
        held: await heldIds(heldSecrets, Infinity),
        expectedRegistrations: 2,
      });
      await vi.advanceTimersByTimeAsync(endsAtMs - 2_000);
      expect(await settled(session)).toBe(false);
      await vi.advanceTimersByTimeAsync(3_000);

      const failure = await session.catch((err: unknown) => err);
      expect(failure).toBeInstanceOf(ConnectionError);
      expect((failure as ConnectionError).kind).toBe("usage");
      expect((failure as ConnectionError).message).toBe(ID_TAKEN_MESSAGE);
      expect(failureCauseOf(failure)).toEqual({
        kind: "role-taken",
        at: "coordination-server",
      });
      expect(sockets.every((socket) => socket.closeCalls > 0)).toBe(true);
    },
  );

  test("a first refusal arriving at the deadline fails with the refusal, not as a partner who never arrived", async () => {
    holdClock();
    const { session, sockets } = await startRendezvous({
      role: "acceptor",
      sharedSecret: CURRENT,
      previousSharedSecret: PREVIOUS,
      rendezvousTimeoutMs: 5_000,
      held: await heldIds([CURRENT, PREVIOUS], Infinity),
      refusalDelayMs: 5_000,
      expectedRegistrations: 2,
    });
    await vi.advanceTimersByTimeAsync(6_000);

    await expect(session).rejects.toThrow(ID_TAKEN_MESSAGE);
    expect(sockets).toHaveLength(2);
  });

  test("a retry the coordination server drops unanswered does not end the wait", async () => {
    holdClock();
    const previous = await idsOf(PREVIOUS);
    const { session, sockets, legUnder } = await startRendezvous({
      role: "acceptor",
      sharedSecret: CURRENT,
      previousSharedSecret: PREVIOUS,
      rendezvousTimeoutMs: WAIT_MS,
      held: await heldIds([PREVIOUS], 400),
      dropSecondUnder: previous.acceptor,
      expectedRegistrations: 2,
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await settled(session)).toBe(false);
    expect(
      sockets.filter((socket) => socket.id === previous.acceptor),
    ).toHaveLength(3);
    expect(legUnder(previous.acceptor).socket.offeredTo()).toEqual([
      previous.inviter,
    ]);
  });

  test("an id freed once the key store holds other secrets ends the wait with the refusal, and nothing is offered", async () => {
    holdClock();
    const { session, sockets } = await startRendezvous({
      role: "acceptor",
      sharedSecret: CURRENT,
      previousSharedSecret: PREVIOUS,
      rendezvousTimeoutMs: WAIT_MS,
      held: await heldIds([CURRENT, PREVIOUS], 2_000),
      expectedRegistrations: 2,
      loadedSecretsStored: () => Promise.resolve(false),
    });
    expect(await settled(session)).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);

    const failure = await session.catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(StoredSecretsReplacedError);
    expect((failure as ConnectionError).kind).toBe("usage");
    expect((failure as ConnectionError).message).toBe(ID_TAKEN_MESSAGE);
    expect(sockets.flatMap((socket) => socket.offeredTo())).toEqual([]);
    expect(sockets.every((socket) => socket.closeCalls > 0)).toBe(true);
  });

  test.each([
    { refused: "its own id", heldSecret: PREVIOUS },
    { refused: "the other secret's id alone", heldSecret: CURRENT },
  ])(
    "a partner whose channel opens after the key store took other secrets is not taken, where the wait was refused $refused",
    async ({ heldSecret }) => {
      holdClock();
      const previous = await idsOf(PREVIOUS);
      let stored = true;
      const { session, legUnder } = await startRendezvous({
        role: "acceptor",
        sharedSecret: CURRENT,
        previousSharedSecret: PREVIOUS,
        rendezvousTimeoutMs: WAIT_MS,
        held: await heldIds([heldSecret], 2_000),
        expectedRegistrations: 2,
        loadedSecretsStored: () => Promise.resolve(stored),
      });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await settled(session)).toBe(false);
      const { socket, peer } = legUnder(previous.acceptor);
      expect(socket.offeredTo()).toContain(previous.inviter);

      stored = false;
      peer.channels[0]!.open();
      await expect(session).rejects.toThrow(ID_TAKEN_MESSAGE);
      expect(peer.closeCalls).toBeGreaterThan(0);
    },
  );

  test("a key store that cannot be read ends the wait with its own failure", async () => {
    holdClock();
    const unreadable = new Error("the key store could not be read");
    const { session, sockets } = await startRendezvous({
      role: "acceptor",
      sharedSecret: CURRENT,
      previousSharedSecret: PREVIOUS,
      rendezvousTimeoutMs: WAIT_MS,
      held: await heldIds([CURRENT, PREVIOUS], 400),
      expectedRegistrations: 2,
      loadedSecretsStored: () => Promise.reject(unreadable),
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(session).rejects.toBe(unreadable);
    expect(sockets.flatMap((socket) => socket.offeredTo())).toEqual([]);
  });

  test("a wait never refused does not read the key store, and gives no notice", async () => {
    const current = await idsOf(CURRENT);
    const onIdHeld = vi.fn();
    const loadedSecretsStored = vi.fn(() => Promise.resolve(false));
    const { session, legUnder } = await startRendezvous({
      role: "acceptor",
      sharedSecret: CURRENT,
      previousSharedSecret: PREVIOUS,
      expectedRegistrations: 2,
      loadedSecretsStored,
      onIdHeld,
    });
    const { peer } = legUnder(current.acceptor);
    peer.channels[0]!.open();
    expect((await session).channel).toBe(peer.channels[0]);
    expect(loadedSecretsStored).not.toHaveBeenCalled();
    expect(onIdHeld).not.toHaveBeenCalled();
  });

  describe.each(["inviter", "acceptor"] as const)(
    "an %s holding one secret",
    (role) => {
      const other = role === "inviter" ? "acceptor" : "inviter";

      /** Start the wait of `role` with its id held for `heldMs`. */
      async function startHeld(
        heldMs: number,
        options: Partial<Parameters<typeof startRendezvous>[0]> = {},
      ) {
        holdClock();
        return startRendezvous({
          role,
          sharedSecret: CURRENT,
          rendezvousTimeoutMs: WAIT_MS,
          held: await heldIds([CURRENT], heldMs, role),
          expectedRegistrations: 1,
          ...options,
        });
      }

      test("registers once its id is freed, meets its partner, and gives the notice once", async () => {
        const ids = await idsOf(CURRENT);
        const onIdHeld = vi.fn();
        const onRegistered = vi.fn();
        const { session, sockets, legUnder } = await startHeld(BROKER_HOLD_MS, {
          loadedSecretsStored: () => Promise.resolve(true),
          onIdHeld,
          onRegistered,
        });
        expect(await settled(session)).toBe(false);
        expect(onIdHeld.mock.calls).toEqual([[ID_HELD_NOTICE]]);
        expect(onRegistered).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(RETRY_WINDOW_MS + 1_000);
        expect(await settled(session)).toBe(false);
        expect(sockets.length).toBeGreaterThan(2);
        expect(onRegistered).toHaveBeenCalledOnce();
        const { socket, peer } = legUnder(ids[role]);
        if (role === "acceptor") {
          expect(socket.offeredTo()).toContain(ids[other]);
          peer.channels[0]!.open();
        } else {
          socket.deliver({
            type: BROKER_MESSAGE.offer,
            src: ids[other],
            payload: {
              connectionId: "dc_partner",
              sdp: { type: "offer", sdp: "v=0\r\noffer\r\n" },
            },
          });
          await vi.waitFor(() =>
            expect(socket.sent.map((frame) => frame.type)).toContain(
              BROKER_MESSAGE.answer,
            ),
          );
          const channel = new FakeChannel("dc_partner");
          peer.ondatachannel?.({ channel });
          channel.open();
        }
        expect(await session).toBeDefined();
        expect(onIdHeld).toHaveBeenCalledOnce();
      });

      test.each([
        {
          ends: "the retry window",
          rendezvousTimeoutMs: WAIT_MS,
          endsAtMs: RETRY_WINDOW_MS,
        },
        {
          ends: "a shorter rendezvous budget",
          rendezvousTimeoutMs: 60_000,
          endsAtMs: 60_000,
        },
      ])(
        "whose id stays refused to the end of $ends fails with the first registration's refusal",
        async ({ rendezvousTimeoutMs, endsAtMs }) => {
          const onIdHeld = vi.fn();
          const { session, sockets } = await startHeld(Infinity, {
            rendezvousTimeoutMs,
            onIdHeld,
          });
          await vi.advanceTimersByTimeAsync(endsAtMs - 2_000);
          expect(await settled(session)).toBe(false);
          await vi.advanceTimersByTimeAsync(3_000);

          const failure = await session.catch((err: unknown) => err);
          expect(failure).toBeInstanceOf(ConnectionError);
          expect((failure as ConnectionError).message).toBe(ID_TAKEN_MESSAGE);
          expect(exitCodeForError(failure)).toBe(64);
          expect(failureCauseOf(failure)).toEqual({
            kind: "role-taken",
            at: "coordination-server",
          });
          expect(onIdHeld).toHaveBeenCalledOnce();
          expect(sockets.every((socket) => socket.closeCalls > 0)).toBe(true);
        },
      );

      test("whose key store took another secret while it was refused ends with the refusal, sending nothing", async () => {
        const { session, sockets } = await startHeld(2_000, {
          loadedSecretsStored: () => Promise.resolve(false),
        });
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(session).rejects.toBeInstanceOf(
          StoredSecretsReplacedError,
        );
        const negotiation: Array<unknown> = [
          BROKER_MESSAGE.offer,
          BROKER_MESSAGE.answer,
        ];
        expect(
          sockets
            .flatMap((socket) => socket.sent)
            .filter((frame) => negotiation.includes(frame.type)),
        ).toEqual([]);
        expect(sockets.every((socket) => socket.closeCalls > 0)).toBe(true);
      });

      test("ends at once on an interrupt while its id is held", async () => {
        const interrupt = new AbortController();
        const { session, sockets } = await startHeld(Infinity, {
          signal: interrupt.signal,
        });
        await vi.advanceTimersByTimeAsync(20_000);
        const registered = sockets.length;
        expect(await settled(session)).toBe(false);
        interrupt.abort();
        await expect(session).rejects.toThrow(/rendezvous was cancelled/);
        await vi.advanceTimersByTimeAsync(20_000);
        expect(sockets).toHaveLength(registered);
      });
    },
  );
});
