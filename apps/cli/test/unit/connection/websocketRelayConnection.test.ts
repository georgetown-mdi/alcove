import { expect, test, vi } from "vitest";

import {
  PeerJsFrameEncoder,
  packCloseSentinel,
  packValue,
} from "@alcove/core/connection/peerjsWire";
import {
  BoundedInboundFrames,
  boundedInboundFramesWithBounds,
} from "@alcove/core/connection/webrtcInboundBounds";
import { PEERJS_CHUNK_MTU } from "@alcove/connection/webrtcOutboundBound";
import {
  ConnectionError,
  UsageError,
  statesItsOwnNextStep,
} from "@alcove/errors/errors";
import {
  failureCauseOf,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
import {
  deriveRelayExchangeId,
  deriveRelayKey,
} from "@alcove/core/relayCredential";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  checkWebSocketRelayProof,
  deriveWebSocketRelayProofKey,
  parseWebSocketRelayProof,
} from "@alcove/relay-protocol/websocketRelayProof";
import { WebSocketRelayCloseCode } from "@alcove/relay-protocol/websocketRelayCloseCodes";

import {
  FINAL_FRAME_UNCONFIRMED_LINK_LOST_MESSAGE,
  FINAL_FRAME_UNCONFIRMED_WAIT_EXPIRED_MESSAGE,
  FinalFrameUnconfirmedError,
} from "../../../src/connection/webrtc/webrtcMessageConnection";
import {
  RELAY_ABANDON_CLOSE_CODE,
  UnexpectedRelayMessageError,
  openWebSocketRelayMessageConnection,
  parkWebSocketRelay,
  relayRefusalError,
} from "../../../src/connection/webrtc/websocketRelayConnection";
import {
  webSocketRelayDialFor,
  webSocketRelayDialsFor,
  websocketRelayNeedsSecretMessage,
} from "../../../src/connection/webrtc/websocketRelayDial";
import { failureRemedy } from "../../../src/failureRemedy";
import {
  exitCodeForError,
  renderFailureForOperator,
} from "../../../src/util/exit";

import type {
  WebSocketRelayConnectionOptions,
  WebSocketRelayDial,
} from "../../../src/connection/webrtc/websocketRelayConnection";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { FailureCause } from "@alcove/failure-causes/failureCause";
import type { InboundBoundOverrides } from "@alcove/core/connection/webrtcInboundBounds";

/**
 * A WebSocket stand-in with the surface the relay transport uses, standing in
 * for the relay's side of one socket. The real relay is driven end to end in
 * test/integration/webrtc/websocketRelay.test.ts; this exercises the orderings
 * that are hard to provoke there.
 */
class FakeRelaySocket {
  readyState = 0;
  binaryType = "blob";
  bufferedAmount = 0;
  readonly sent: Array<string | Uint8Array> = [];
  /** The code each `close` call passed, in order. */
  readonly closeCalls: Array<number | undefined> = [];
  private readonly listeners = new Map<string, Set<(event: never) => void>>();

  constructor(readonly url: string) {}

  addEventListener(type: string, handler: (event: never) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(handler);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, handler: (event: never) => void): void {
    this.listeners.get(type)?.delete(handler);
  }

  /** Set to make each binary send add to `bufferedAmount`. */
  buffers = false;

  send(data: string | Uint8Array): void {
    this.sent.push(typeof data === "string" ? data : new Uint8Array(data));
    if (this.buffers && typeof data !== "string")
      this.bufferedAmount += data.byteLength;
  }

  close(code?: number): void {
    this.closeCalls.push(code);
    if (this.readyState === 1) this.readyState = 2;
  }

  open(): void {
    this.readyState = 1;
    this.emit("open", {});
  }

  /** A control frame from the relay. */
  control(type: string): void {
    this.emit("message", { data: JSON.stringify({ type }) });
  }

  /** A message the relay forwards, as Node's client delivers it. */
  binary(bytes: Uint8Array): void {
    const copy = new Uint8Array(bytes);
    this.emit("message", { data: copy.buffer });
  }

  text(data: string): void {
    this.emit("message", { data });
  }

  /** The relay closes the socket. */
  closedByRelay(code: number, reason = ""): void {
    this.readyState = 3;
    this.emit("close", { code, reason });
  }

  textSent(): Array<string> {
    return this.sent.filter((data): data is string => typeof data === "string");
  }

  binarySent(): Array<Uint8Array> {
    return this.sent.filter(
      (data): data is Uint8Array => typeof data !== "string",
    );
  }

  private emit(type: string, event: unknown): void {
    for (const handler of [...(this.listeners.get(type) ?? [])])
      (handler as (event: unknown) => void)(event);
  }
}

const SECRET = Buffer.from(
  Array.from({ length: 32 }, (_, index) => index),
).toString("base64url");

const NOW = new Date("2026-01-01T00:00:00Z");
const NOW_SECONDS = NOW.getTime() / 1000;

async function relayDial(
  role: WebSocketRelayDial["role"] = "acceptor",
): Promise<WebSocketRelayDial> {
  const dial = await webSocketRelayDialFor(
    { websocketRelay: "wss://relay.example.org/relay" },
    SECRET,
    role,
  );
  if (dial === undefined) throw new Error("no relay dial");
  return dial;
}

function harness(options: WebSocketRelayConnectionOptions = {}) {
  const sockets: Array<FakeRelaySocket> = [];
  const socketFactory = (url: string): WebSocket => {
    const socket = new FakeRelaySocket(url);
    sockets.push(socket);
    return socket as unknown as WebSocket;
  };
  return {
    sockets,
    options: { socketFactory, now: () => NOW, ...options },
  };
}

const tick = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

async function socketDialed(sockets: Array<FakeRelaySocket>, count = 1) {
  for (let i = 0; i < 100 && sockets.length < count; i++) await tick();
  const socket = sockets[count - 1];
  if (socket === undefined) throw new Error("no socket was dialed");
  return socket;
}

const RELAY_URL = "wss://relay.example.org/relay";
const OWN_RELAY = { url: RELAY_URL, source: "own" } as const;

/**
 * Assert `error` states the catalog's sentence for `cause`, holds it with the
 * own relay as its source, links the relay's address, and has the CLI's remedy
 * containing `remedy`.
 */
function expectRelayCause(
  error: unknown,
  cause: FailureCause,
  remedy: string,
): void {
  expect(error).toBeInstanceOf(ConnectionError);
  expect(failureCauseOf(error)).toEqual(
    cause.kind === "relay-connection-failed" ||
      cause.kind === "relay-key-refused"
      ? { ...cause, relaySource: "own" }
      : cause,
  );
  expect((error as Error).message).toBe(failureCauseSentence(cause));
  expect(sanitizeErrorForDisplay(error)).toContain(
    `WebSocket relay address: ${RELAY_URL}`,
  );
  expect(failureRemedy(error)).toContain(remedy);
}

/** Dial, open, pair and start: a connection in its forwarding phase. */
async function startedConnection(
  options: WebSocketRelayConnectionOptions = {},
): Promise<{ connection: MessageConnection; socket: FakeRelaySocket }> {
  const { sockets, options: dialOptions } = harness(options);
  const opening = openWebSocketRelayMessageConnection(
    await relayDial(),
    dialOptions,
  );
  const socket = await socketDialed(sockets);
  socket.open();
  socket.control("paired");
  socket.control("start");
  return { connection: await opening, socket };
}

test("the hello proves the relay key for this side's role, and the start follows it", async () => {
  const { sockets, options } = harness();
  const dial = await relayDial("inviter");
  void openWebSocketRelayMessageConnection(dial, options).catch(() => {});
  const socket = await socketDialed(sockets);
  expect(socket.url).toBe("wss://relay.example.org/relay");
  expect(socket.sent).toEqual([]);
  socket.open();

  const [helloText, startText, ...rest] = socket.textSent();
  expect(rest).toEqual([]);
  expect(socket.binarySent()).toEqual([]);
  expect(JSON.parse(startText)).toEqual({ type: "start" });
  const hello = JSON.parse(helloText) as Record<string, string>;
  expect(Object.keys(hello).sort()).toEqual(
    ["exchangeId", "proof", "role", "tag", "type"].sort(),
  );
  expect(hello.type).toBe("hello");
  expect(hello.role).toBe("inviter");
  expect(hello.exchangeId).toBe(await deriveRelayExchangeId(SECRET));
  expect(hello.tag).toMatch(/^[0-9a-f]{64}$/);

  const proof = parseWebSocketRelayProof(
    new TextEncoder().encode(hello.proof),
    Buffer.from(hello.tag, "hex"),
  );
  expect(proof.expiresAtSeconds).toBe(NOW_SECONDS + 300);
  await checkWebSocketRelayProof({
    proofKey: await deriveWebSocketRelayProofKey(await deriveRelayKey(SECRET)),
    proof,
    role: "inviter",
    now: NOW,
  });
  socket.closedByRelay(1001);
});

test("a frame the relay forwards directly behind the partner's start is delivered", async () => {
  const { sockets, options } = harness();
  const opening = openWebSocketRelayMessageConnection(
    await relayDial(),
    options,
  );
  const socket = await socketDialed(sockets);
  socket.open();
  socket.control("paired");
  socket.control("start");
  socket.binary(packValue({ first: 1 }));
  const connection = await opening;
  expect(await connection.receive()).toEqual({ first: 1 });
  expect(socket.binaryType).toBe("arraybuffer");
});

test("the parties on a relay exchange still-working frames", async () => {
  const { connection } = await startedConnection();
  expect(connection.exchangesStillWorkingFrames?.()).toBe(true);
});

test("each chunk of a frame that arrives restarts the partner-silence bound", async () => {
  const { connection, socket } = await startedConnection();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    connection.armPartnerSilenceBound?.(120_000);
    const received = connection.receive().catch((e: unknown) => e);
    const body = new Uint8Array(3 * PEERJS_CHUNK_MTU).fill(4);
    const datagrams = new PeerJsFrameEncoder().encode(body);
    expect(datagrams.length).toBeGreaterThan(2);
    for (const datagram of datagrams) {
      await vi.advanceTimersByTimeAsync(100_000);
      socket.binary(datagram);
    }
    expect(await received).toEqual(body);
  } finally {
    vi.useRealTimers();
  }
});

test("a set inactivity_timeout_ms bounds a parked receive", async () => {
  const { connection } = await startedConnection({ inactivityTimeoutMs: 30 });
  const failure = await connection.receive().catch((e: unknown) => e);
  expect(renderFailureForOperator(failure)).toBe(
    "No message arrived from your partner within 0.03 seconds, so they " +
      "appear to have gone silent.\n" +
      "If the partner or server is only slow, run again with a longer " +
      "--inactivity-timeout, or raise inactivity_timeout_ms under " +
      "connection.options in the configuration.",
  );
});

test("a frame larger than one chunk crosses as chunk envelopes the reassembler takes", async () => {
  const { connection, socket } = await startedConnection();
  const frame = new Uint8Array(3 * PEERJS_CHUNK_MTU).map((_, i) => i % 251);
  await connection.send(frame);
  const datagrams = socket.binarySent();
  expect(datagrams.length).toBeGreaterThan(1);
  const reassembler = new BoundedInboundFrames();
  const outcomes = datagrams.map((datagram) => reassembler.accept(datagram));
  const last = outcomes.at(-1);
  expect(outcomes.slice(0, -1).every((o) => o.kind === "pending")).toBe(true);
  expect(last?.kind === "frame" && last.value).toEqual(frame);
});

test("a send waits while the socket's buffer is at the window, and resumes at the low mark", async () => {
  const { connection, socket } = await startedConnection({
    sendWindowBytes: 1_000,
    sendWindowLowBytes: 200,
    sendWindowPollMs: 1,
  });
  await connection.send("under the window");
  expect(socket.binarySent()).toHaveLength(1);

  socket.bufferedAmount = 1_000;
  let sent = false;
  const sending = connection.send("over the window").then(() => {
    sent = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(socket.binarySent()).toHaveLength(1);

  socket.bufferedAmount = 500;
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sent).toBe(false);
  expect(socket.binarySent()).toHaveLength(1);

  socket.bufferedAmount = 200;
  await sending;
  expect(socket.binarySent()).toHaveLength(2);
});

test("each chunk of a large frame waits on the window on its own", async () => {
  const { connection, socket } = await startedConnection({
    sendWindowBytes: 1_000,
    sendWindowLowBytes: 0,
    sendWindowPollMs: 1,
  });
  socket.buffers = true;
  let sent = false;
  const sending = connection
    .send(new Uint8Array(3 * PEERJS_CHUNK_MTU))
    .then(() => {
      sent = true;
    });
  const total = new PeerJsFrameEncoder().encode(
    new Uint8Array(3 * PEERJS_CHUNK_MTU),
  ).length;
  for (let chunk = 1; chunk <= total; chunk++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(socket.binarySent()).toHaveLength(chunk);
    socket.bufferedAmount = 0;
  }
  await sending;
  expect(sent).toBe(true);
});

test("a send waiting on the window fails when the socket closes", async () => {
  const { connection, socket } = await startedConnection({
    sendWindowBytes: 1_000,
    sendWindowLowBytes: 200,
    sendWindowPollMs: 1,
  });
  socket.bufferedAmount = 5_000;
  const sending = connection.send("never sent");
  socket.closedByRelay(4000);
  await expect(sending).rejects.toBeInstanceOf(ConnectionError);
  expect(socket.binarySent()).toEqual([]);
});

test("a send on a socket that left open without an event hands nothing over", async () => {
  const { connection, socket } = await startedConnection();
  socket.readyState = 2;
  const failed = await connection.send("never sent").then(
    () => undefined,
    (err: unknown) => err as ConnectionError,
  );
  expect(failed).toBeInstanceOf(ConnectionError);
  expect({ message: failed?.message, kind: failed?.kind }).toEqual({
    message:
      "the connection to the exchange partner closed before a message " +
      "could be sent",
    kind: "transport",
  });
  expect(socket.binarySent()).toEqual([]);
});

test("a clean close sends the sentinel and resolves on the partner's relayed close", async () => {
  const { connection, socket } = await startedConnection();
  await connection.send("last");
  let resolved = false;
  const closing = connection.close().then(() => {
    resolved = true;
  });
  await tick();
  const datagrams = socket.binarySent();
  expect(datagrams.at(-1)).toEqual(new Uint8Array(packCloseSentinel()));
  expect(resolved).toBe(false);
  socket.closedByRelay(1000);
  await closing;
  expect(socket.closeCalls).toEqual([]);
});

test("a clean close the partner's abnormal end answers rejects as unconfirmed", async () => {
  const { connection, socket } = await startedConnection();
  const closing = connection.close();
  await tick();
  socket.closedByRelay(4000);
  const error = await closing.catch((err: unknown) => err);
  expect(error).toBeInstanceOf(FinalFrameUnconfirmedError);
  expect((error as Error).message).toBe(
    FINAL_FRAME_UNCONFIRMED_LINK_LOST_MESSAGE,
  );
  expect(failureCauseOf(error)).toEqual({
    kind: "final-message-unconfirmed",
    ending: "link-lost",
  });
});

test("a clean close no answer reaches within its budget ends the socket abnormally", async () => {
  const { connection, socket } = await startedConnection({
    closeFlushTimeoutMs: 20,
  });
  const error = await connection.close().catch((err: unknown) => err);
  expect(error).toBeInstanceOf(FinalFrameUnconfirmedError);
  expect((error as Error).message).toBe(
    FINAL_FRAME_UNCONFIRMED_WAIT_EXPIRED_MESSAGE,
  );
  expect(failureCauseOf(error)).toEqual({
    kind: "final-message-unconfirmed",
    ending: "wait-expired",
  });
  expect(socket.closeCalls).toEqual([RELAY_ABANDON_CLOSE_CODE]);
});

test("the partner's sentinel drains queued frames and is answered with a normal close", async () => {
  const { connection, socket } = await startedConnection();
  socket.binary(packValue("final"));
  socket.binary(packCloseSentinel());
  expect(await connection.receive()).toBe("final");
  await expect(connection.receive()).rejects.toThrow("peer connection closed");
  expect(socket.closeCalls).toEqual([1000]);
  await connection.close();
  expect(socket.binarySent()).toEqual([]);
});

test("the partner's sentinel read while a clean close drains is answered with this side's sentinel and a wait", async () => {
  const { connection, socket } = await startedConnection({
    sendWindowBytes: 1_000,
    sendWindowLowBytes: 200,
    sendWindowPollMs: 1,
  });
  socket.bufferedAmount = 5_000;
  void connection.send("held").catch(() => {});
  let resolved = false;
  const closing = connection.close().then(() => {
    resolved = true;
  });
  await tick();
  socket.binary(packCloseSentinel());
  socket.bufferedAmount = 0;
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(socket.binarySent().at(-1)).toEqual(
    new Uint8Array(packCloseSentinel()),
  );
  expect(socket.closeCalls).toEqual([]);
  expect(resolved).toBe(false);
  socket.closedByRelay(1000);
  await closing;
});

/**
 * Joins two started sockets as the relay does: a binary message is forwarded
 * to the partner, and a close is answered with its own code and closes the
 * partner behind every message already forwarded to it, with 1000 for a 1000
 * and 4000 for any other code. A socket that is not open drops a message, as
 * a WebSocket does.
 */
function relayBetween(a: FakeRelaySocket, b: FakeRelaySocket): void {
  const join = (from: FakeRelaySocket, to: FakeRelaySocket): void => {
    const send = from.send.bind(from);
    from.send = (data) => {
      send(data);
      if (typeof data === "string") return;
      const copy = new Uint8Array(data);
      setTimeout(() => {
        if (to.readyState === 1) to.binary(copy);
      }, 0);
    };
    const close = from.close.bind(from);
    from.close = (code) => {
      close(code);
      setTimeout(() => {
        if (from.readyState !== 3) from.closedByRelay(code ?? 1005);
        if (to.readyState !== 3) to.closedByRelay(code === 1000 ? 1000 : 4000);
      }, 0);
    };
  };
  join(a, b);
  join(b, a);
}

test("both parties closing at once each confirm delivery without waiting out the budget", async () => {
  const options = { closeFlushTimeoutMs: 60_000 };
  const [inviter, acceptor] = await Promise.all([
    startedConnection(options),
    startedConnection(options),
  ]);
  relayBetween(inviter.socket, acceptor.socket);
  await inviter.connection.send("inviter's last");
  await acceptor.connection.send("acceptor's last");
  expect(await inviter.connection.receive()).toBe("acceptor's last");
  expect(await acceptor.connection.receive()).toBe("inviter's last");

  const started = Date.now();
  await Promise.all([inviter.connection.close(), acceptor.connection.close()]);
  expect(Date.now() - started).toBeLessThan(1_000);
  for (const { socket } of [inviter, acceptor]) {
    expect(socket.binarySent().at(-1)).toEqual(
      new Uint8Array(packCloseSentinel()),
    );
    expect(socket.closeCalls).toEqual([1000]);
  }
});

test("a clean close one partner answers on reading the sentinel confirms both sides", async () => {
  const [closer, answerer] = await Promise.all([
    startedConnection({ closeFlushTimeoutMs: 60_000 }),
    startedConnection(),
  ]);
  relayBetween(closer.socket, answerer.socket);
  await closer.connection.send("final");
  const closing = closer.connection.close();
  expect(await answerer.connection.receive()).toBe("final");
  await expect(answerer.connection.receive()).rejects.toThrow(
    "peer connection closed",
  );
  await closing;
  expect(closer.socket.closeCalls).toEqual([]);
  expect(answerer.socket.closeCalls).toEqual([1000]);
  expect(answerer.socket.binarySent()).toEqual([]);
});

test("a malformed frame from the partner fails the connection and ends the socket abnormally", async () => {
  const { connection, socket } = await startedConnection();
  socket.binary(
    packValue({ __peerData: 7, n: 5, total: 2, data: new Uint8Array(1) }),
  );
  await expect(connection.receive()).rejects.toBeInstanceOf(ConnectionError);
  expect(socket.closeCalls).toEqual([RELAY_ABANDON_CLOSE_CODE]);
});

/**
 * A started connection whose reassembler has `overrides` lowered, with the
 * kind of every outcome that reassembler returned.
 */
async function connectionWithBounds(overrides: InboundBoundOverrides) {
  const outcomes: Array<string> = [];
  const inboundFrames = (): BoundedInboundFrames => {
    const bounds = boundedInboundFramesWithBounds(overrides);
    const accept = bounds.accept.bind(bounds);
    bounds.accept = (bytes) => {
      const outcome = accept(bytes);
      outcomes.push(outcome.kind);
      return outcome;
    };
    return bounds;
  };
  return { ...(await startedConnection({ inboundFrames })), outcomes };
}

/** Forward `datagrams` in order, stopping at the first one the side refuses. */
async function forwardUntilRefused(
  socket: FakeRelaySocket,
  datagrams: Array<Uint8Array>,
): Promise<number | undefined> {
  for (const [index, datagram] of datagrams.entries()) {
    socket.binary(datagram);
    await tick();
    if (socket.closeCalls.length > 0) return index;
  }
  return undefined;
}

test("a frame larger than the receive bound is refused before its chunks are joined", async () => {
  const { connection, socket, outcomes } = await connectionWithBounds({
    maxFrameBytes: 40_000,
  });
  const datagrams = new PeerJsFrameEncoder().encode(new Uint8Array(100_000));
  expect(datagrams.every((d) => d.byteLength < 40_000)).toBe(true);

  const refusedAt = await forwardUntilRefused(socket, datagrams);
  expect(refusedAt).toBeDefined();
  expect(refusedAt).toBeLessThan(datagrams.length - 1);
  expect(outcomes.every((kind) => kind === "pending")).toBe(true);
  await expect(connection.receive()).rejects.toThrow(
    "exceeds its 40000-byte size limit",
  );
  expect(socket.closeCalls).toEqual([RELAY_ABANDON_CLOSE_CODE]);
});

test("a chunk sequence declaring more chunks than the cap is refused at its first chunk", async () => {
  const { connection, socket, outcomes } = await connectionWithBounds({
    maxChunks: 4,
  });
  const datagrams = new PeerJsFrameEncoder().encode(
    new Uint8Array(6 * PEERJS_CHUNK_MTU),
  );
  expect(datagrams.length).toBeGreaterThan(4);

  expect(await forwardUntilRefused(socket, datagrams)).toBe(0);
  expect(outcomes).toEqual([]);
  await expect(connection.receive()).rejects.toThrow(
    "exceeds its 4-chunk reassembly limit",
  );
  expect(socket.closeCalls).toEqual([RELAY_ABANDON_CLOSE_CODE]);
});

test("once binary frames are required, a frame that is not binary fails the connection as a security failure", async () => {
  const { connection, socket } = await startedConnection();
  connection.requireBinaryFrames?.();
  const encoder = new PeerJsFrameEncoder();
  for (const datagram of encoder.encode(new Uint8Array([4, 5])))
    socket.binary(datagram);
  for (const datagram of encoder.encode({ kexMsg: "1" }))
    socket.binary(datagram);

  expect(new Uint8Array((await connection.receive()) as Uint8Array)).toEqual(
    new Uint8Array([4, 5]),
  );
  await expect(connection.receive()).rejects.toMatchObject({
    kind: "security",
    message: expect.stringContaining("not binary") as unknown,
  });
  expect(socket.closeCalls).toEqual([RELAY_ABANDON_CLOSE_CODE]);
});

test("a text message once the exchange has started fails the connection", async () => {
  const { connection, socket } = await startedConnection();
  socket.text(JSON.stringify({ type: "start" }));
  await expect(connection.receive()).rejects.toMatchObject({
    kind: "protocol",
  });
});

test.each<[number, FailureCause, string]>([
  [
    4000,
    { kind: "relay-connection-failed", failure: "partner-dropped" },
    "Ask your partner to check their run",
  ],
  [
    4009,
    { kind: "relay-connection-failed", failure: "idle" },
    "Agree on a time",
  ],
  [
    4010,
    { kind: "relay-connection-failed", failure: "partner-stopped-receiving" },
    "Ask your partner to check their run",
  ],
  [
    1001,
    { kind: "relay-connection-failed", failure: "shut-down" },
    "once the relay is back",
  ],
  [
    1006,
    { kind: "relay-connection-failed", failure: "lost", closeCode: 1006 },
    "can reach the WebSocket relay",
  ],
])(
  "a relay close %i once started fails the connection with its cause",
  async (code, cause, remedy) => {
    const { connection, socket } = await startedConnection();
    socket.closedByRelay(code);
    const error = await connection.receive().catch((err: unknown) => err);
    expectRelayCause(error, cause, remedy);
  },
);

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

test.each<[number, FailureCause, string]>([
  [
    4004,
    { kind: "relay-key-refused", state: "other-key" },
    "--replace-relay-key",
  ],
  [
    4008,
    { kind: "relay-connection-failed", failure: "full" },
    "Wait a few minutes",
  ],
  [
    1011,
    { kind: "relay-connection-failed", failure: "proof-not-checked" },
    "ask whoever runs the relay to check it",
  ],
  [
    1001,
    { kind: "relay-connection-failed", failure: "shut-down" },
    "once the relay is back",
  ],
  [
    4007,
    { kind: "relay-connection-failed", failure: "hello-timed-out" },
    "network connection",
  ],
  [
    4010,
    { kind: "relay-connection-failed", failure: "partner-stopped-receiving" },
    "Ask your partner to check their run",
  ],
])(
  "a relay close %i before the start is refused at once with its cause and remedy",
  async (code, cause, remedy) => {
    const { sockets, options } = harness({ redialIntervalMs: 1 });
    const opening = openWebSocketRelayMessageConnection(
      await relayDial(),
      options,
    );
    const socket = await socketDialed(sockets);
    socket.open();
    socket.closedByRelay(code);
    const error = await opening.catch((err: unknown) => err);
    expectRelayCause(error, cause, remedy);
    expect(error).toMatchObject({ kind: "transport" });
    expect(statesItsOwnNextStep(error)).toBe(false);
    await sleep(20);
    expect(sockets).toHaveLength(1);
  },
);

test.each([1009, 4001, 4002])(
  "a relay close %i refusing a message this side sent is a protocol fault stating its own remedy",
  async (code) => {
    const { sockets, options } = harness({ redialIntervalMs: 1 });
    const opening = openWebSocketRelayMessageConnection(
      await relayDial(),
      options,
    );
    const socket = await socketDialed(sockets);
    socket.open();
    socket.closedByRelay(code);
    const error = await opening.catch((err: unknown) => err);
    expectRelayCause(
      error,
      { kind: "relay-connection-failed", failure: "refused-message" },
      "connection.websocket_relay names an Alcove WebSocket relay",
    );
    expect(error).toMatchObject({ kind: "protocol" });
    expect(statesItsOwnNextStep(error)).toBe(true);
    await sleep(20);
    expect(sockets).toHaveLength(1);
  },
);

test.each([1008, 4011])(
  "a relay close %i, past a relay limit on what this side sends, ends the attempt as a refused message without dialing again",
  async (code) => {
    const { sockets, options } = harness({
      redialIntervalMs: 1,
      rendezvousTimeoutMs: 200,
    });
    const opening = openWebSocketRelayMessageConnection(
      await relayDial(),
      options,
    );
    const socket = await socketDialed(sockets);
    socket.open();
    socket.closedByRelay(code);
    const error = await opening.catch((err: unknown) => err);
    expectRelayCause(
      error,
      { kind: "relay-connection-failed", failure: "refused-message" },
      "connection.websocket_relay names an Alcove WebSocket relay",
    );
    expect(error).toMatchObject({ kind: "protocol" });
    await sleep(20);
    expect(sockets).toHaveLength(1);
  },
);

/**
 * Open each socket the side dials and close it with `code` and `reason`, after
 * `paired` where `pairFirst`, until `settled` has settled; resolves with how
 * many.
 */
async function refuseEachDial(
  sockets: Array<FakeRelaySocket>,
  code: number,
  pairFirst: boolean,
  settled: Promise<unknown>,
  reason = "",
): Promise<number> {
  let done = false;
  void settled.finally(() => {
    done = true;
  });
  let refused = 0;
  while (!done) {
    const socket = sockets[refused];
    if (socket !== undefined) {
      refused++;
      socket.open();
      if (pairFirst) socket.control("paired");
      socket.closedByRelay(code, reason);
    }
    await tick();
  }
  return refused;
}

test.each<[number, boolean, FailureCause, string]>([
  [
    4003,
    false,
    { kind: "relay-key-refused", state: "not-enrolled" },
    "alcove relay enroll",
  ],
  [4006, false, { kind: "role-taken", at: "relay" }, "connection.role"],
  [
    4000,
    true,
    { kind: "partner-left-before-start", at: "relay" },
    "Agree on a time",
  ],
  [
    1000,
    true,
    { kind: "partner-left-before-start", at: "relay" },
    "Agree on a time",
  ],
  [
    4009,
    true,
    { kind: "relay-connection-failed", failure: "idle" },
    "Agree on a time",
  ],
  [
    1006,
    false,
    { kind: "relay-connection-failed", failure: "lost", closeCode: 1006 },
    "can reach the WebSocket relay",
  ],
  [
    4999,
    false,
    { kind: "relay-connection-failed", failure: "lost", closeCode: 4999 },
    "can reach the WebSocket relay",
  ],
])(
  "a relay close %i before the start is dialed again, and refused with its cause once the rendezvous budget ends",
  async (code, pairFirst, cause, remedy) => {
    const { sockets, options } = harness({
      redialIntervalMs: 5,
      rendezvousTimeoutMs: 150,
    });
    const settled = openWebSocketRelayMessageConnection(
      await relayDial(),
      options,
    ).catch((err: unknown) => err);
    const refused = await refuseEachDial(sockets, code, pairFirst, settled);
    const error = await settled;
    expect(refused).toBeGreaterThan(1);
    expectRelayCause(error, cause, remedy);
    expect(statesItsOwnNextStep(error)).toBe(false);
    for (const socket of sockets.slice(0, refused)) {
      const [hello, start, ...rest] = socket.textSent();
      expect(JSON.parse(hello)).toMatchObject({ type: "hello" });
      expect(JSON.parse(start)).toEqual({ type: "start" });
      expect(rest).toEqual([]);
    }
  },
);

test("a proof refused as expired is made again once on the relay's clock", async () => {
  const { sockets, options } = harness();
  const opening = openWebSocketRelayMessageConnection(
    await relayDial(),
    options,
  );
  const first = await socketDialed(sockets);
  first.open();
  const relaySeconds = NOW_SECONDS + 3_600;
  first.closedByRelay(4005, String(relaySeconds));

  const second = await socketDialed(sockets, 2);
  second.open();
  const hello = JSON.parse(second.textSent()[0]) as Record<string, string>;
  expect(hello.proof.split("\n")[2]).toBe(String(relaySeconds + 300));
  second.control("paired");
  second.control("start");
  await expect(opening).resolves.toBeDefined();
});

test("a proof refused as expired twice is refused naming the relay's clock, not this device's", async () => {
  const { sockets, options } = harness();
  const opening = openWebSocketRelayMessageConnection(
    await relayDial(),
    options,
  );
  const first = await socketDialed(sockets);
  first.open();
  first.closedByRelay(4005, String(NOW_SECONDS + 3_600));
  const second = await socketDialed(sockets, 2);
  second.open();
  second.closedByRelay(4005, String(NOW_SECONDS + 7_200));
  const error = await opening.catch((err: unknown) => err);
  expectRelayCause(
    error,
    { kind: "relay-proof-expired", relayClock: "used" },
    "ask whoever runs the relay to check it",
  );
  expect(failureRemedy(error)).not.toContain("clock");
  expect(sockets).toHaveLength(2);
});

test("a proof refused as expired with a relay clock past any date is not made again", async () => {
  const { sockets, options } = harness();
  const opening = openWebSocketRelayMessageConnection(
    await relayDial(),
    options,
  );
  const first = await socketDialed(sockets);
  first.open();
  first.closedByRelay(4005, "9999999999999999");
  const error = await opening.catch((err: unknown) => err);
  expectRelayCause(
    error,
    { kind: "relay-proof-expired" },
    "Correct this device's clock",
  );
  expect(sockets).toHaveLength(1);
});

test("a proof refused as expired with no relay clock is not made again", async () => {
  const { sockets, options } = harness();
  const opening = openWebSocketRelayMessageConnection(
    await relayDial(),
    options,
  );
  const first = await socketDialed(sockets);
  first.open();
  first.closedByRelay(4005, "soon");
  const error = await opening.catch((err: unknown) => err);
  expectRelayCause(
    error,
    { kind: "relay-proof-expired" },
    "Correct this device's clock",
  );
  expect(sockets).toHaveLength(1);
});

test("an expired-proof close after the rendezvous budget ends the attempt without dialing again", async () => {
  const { relay, sockets } = await parkedRelay({
    rendezvousTimeoutMs: 20,
    redialIntervalMs: 1,
  });
  const socket = await socketDialed(sockets);
  socket.open();
  socket.control("paired");
  await sleep(40);
  expect(relay.failure).toBeUndefined();

  socket.closedByRelay(4005, String(NOW_SECONDS + 3_600));
  expect(relay.failure).toBeInstanceOf(ConnectionError);
  expect(relay.failure?.message).toContain(
    "refused this side's proof as expired, so this device's clock",
  );
  await sleep(20);
  expect(sockets).toHaveLength(1);
});

test("a proof time on the relay's clock past the last date is refused as a clock no proof can be made at", async () => {
  let reads = 0;
  const { sockets, options } = harness({
    now: () => new Date(NOW.getTime() + reads++ * 2_000),
  });
  const opening = openWebSocketRelayMessageConnection(
    await relayDial(),
    options,
  );
  const first = await socketDialed(sockets);
  first.open();
  first.closedByRelay(4005, "8639999999999");
  const error = await opening.catch((err: unknown) => err);
  expectRelayCause(
    error,
    { kind: "relay-proof-expired", relayClock: "unusable" },
    "ask whoever runs the relay to check it",
  );
  expect(sanitizeErrorForDisplay(error)).not.toContain(
    "buildWebSocketRelayProof",
  );
  expect(sockets).toHaveLength(1);
});

test("a partner that never arrives ends the wait at the rendezvous budget", async () => {
  const { sockets, options } = harness({ rendezvousTimeoutMs: 20 });
  const opening = openWebSocketRelayMessageConnection(
    await relayDial(),
    options,
  );
  const socket = await socketDialed(sockets);
  socket.open();
  const error = await opening.catch((err: unknown) => err);
  expectRelayCause(
    error,
    { kind: "partner-never-arrived", channel: "webrtc", waitedMs: 20 },
    "Check that your partner has started their side",
  );
  expect(socket.closeCalls).toEqual([RELAY_ABANDON_CLOSE_CODE]);
});

test("an arrival deadline ends the wait ahead of the rendezvous budget", async () => {
  const { sockets, options } = harness({ rendezvousTimeoutMs: 3_600_000 });
  const opening = openWebSocketRelayMessageConnection(await relayDial(), {
    ...options,
    arrivalDeadline: new Date(Date.now() + 200),
  });
  const socket = await socketDialed(sockets);
  socket.open();
  const error = await opening.catch((err: unknown) => err);
  expect(failureCauseOf(error)).toEqual({
    kind: "partner-never-arrived",
    channel: "webrtc",
    waitedMs: 3_600_000,
  });
});

/** Longest a test waits for a dial that follows a real timer. */
const DIAL_WAIT_MS = 10_000;

/** The `count`th socket dialed, waited for past the real timers before it. */
async function socketRedialed(sockets: Array<FakeRelaySocket>, count: number) {
  await vi.waitFor(
    () => expect(sockets.length).toBeGreaterThanOrEqual(count),
    DIAL_WAIT_MS,
  );
  return sockets[count - 1];
}

test("a paired partner that never starts is dialed past each time it is met", async () => {
  const interrupt = new AbortController();
  const { sockets, options } = harness({
    channelOpenTimeoutMs: 20,
    redialIntervalMs: 5,
    signal: interrupt.signal,
  });
  const opening = openWebSocketRelayMessageConnection(
    await relayDial(),
    options,
  );
  opening.catch(() => {});
  for (const count of [1, 2, 3]) {
    const socket = await socketRedialed(sockets, count);
    expect(sockets).toHaveLength(count);
    socket.open();
    expect(frameTypes(socket)).toEqual(["hello", "start"]);
    socket.control("paired");
    await vi.waitFor(
      () => expect(socket.closeCalls).toEqual([RELAY_ABANDON_CLOSE_CODE]),
      DIAL_WAIT_MS,
    );
  }
  interrupt.abort();
  await expect(opening).rejects.toMatchObject({ kind: "closed" });
}, 30_000);

test("a paired partner that never starts gets its whole start wait past the end of the rendezvous budget, and no dial follows", async () => {
  const { sockets, options } = harness({
    channelOpenTimeoutMs: 2_500,
    redialIntervalMs: 5,
    rendezvousTimeoutMs: 2_000,
  });
  const opening = openWebSocketRelayMessageConnection(
    await relayDial(),
    options,
  );
  opening.catch(() => {});
  const socket = await socketDialed(sockets);
  socket.open();
  socket.control("paired");
  expectRelayCause(
    await opening.catch((err: unknown) => err),
    { kind: "relay-connection-failed", failure: "partner-not-started" },
    "Ask your partner to check their run",
  );
  expect(socket.closeCalls).toEqual([RELAY_ABANDON_CLOSE_CODE]);
  await sleep(20);
  expect(sockets).toHaveLength(1);
}, 30_000);

test("a partner that does not answer and nobody after it end the wait stating that it did not answer", async () => {
  const { sockets, options } = harness({
    channelOpenTimeoutMs: 20,
    redialIntervalMs: 5,
    rendezvousTimeoutMs: 2_000,
  });
  const opening = openWebSocketRelayMessageConnection(
    await relayDial(),
    options,
  );
  opening.catch(() => {});
  const first = await socketDialed(sockets);
  first.open();
  first.control("paired");
  (await socketRedialed(sockets, 2)).open();
  expectRelayCause(
    await opening.catch((err: unknown) => err),
    { kind: "relay-connection-failed", failure: "partner-not-started" },
    "Ask your partner to check their run",
  );
}, 30_000);

/** A run whose first pairing goes unanswered, `beforeRedial` then deciding
 * each dial. */
async function unansweredOnce(
  beforeRedial: () => Promise<ConnectionError | undefined>,
  rendezvousTimeoutMs?: number,
) {
  const { sockets, options } = harness({
    channelOpenTimeoutMs: 20,
    redialIntervalMs: 5,
    beforeRedial,
    ...(rendezvousTimeoutMs !== undefined && { rendezvousTimeoutMs }),
  });
  const opening = openWebSocketRelayMessageConnection(
    await relayDial(),
    options,
  );
  opening.catch(() => {});
  const socket = await socketDialed(sockets);
  expect(beforeRedial).not.toHaveBeenCalled();
  socket.open();
  socket.control("paired");
  return { opening, sockets };
}

test("a check refusing the dial after an unanswered pairing fails the relay with no further socket", async () => {
  const refusal = new ConnectionError("secrets replaced", "usage");
  const { opening, sockets } = await unansweredOnce(
    vi.fn(() => Promise.resolve(refusal)),
  );
  await expect(opening).rejects.toBe(refusal);
  expect(sockets).toHaveLength(1);
});

test("a check that could not be made is made again before the dial", async () => {
  const beforeRedial = vi
    .fn(() => Promise.resolve<ConnectionError | undefined>(undefined))
    .mockRejectedValueOnce(new Error("store away"))
    .mockRejectedValueOnce(new Error("store away"));
  const { opening, sockets } = await unansweredOnce(beforeRedial);
  const second = await socketRedialed(sockets, 2);
  expect(sockets).toHaveLength(2);
  expect(beforeRedial).toHaveBeenCalledTimes(3);
  second.open();
  second.control("paired");
  second.control("start");
  await expect(opening).resolves.toBeDefined();
}, 30_000);

test("a check never made by the end of the rendezvous budget is the relay's failure, with no further socket", async () => {
  const unread = new ConnectionError("store away", "transport");
  const beforeRedial = vi.fn(() => Promise.reject(unread));
  const { opening, sockets } = await unansweredOnce(beforeRedial, 2_000);
  await expect(opening).rejects.toBe(unread);
  expect(beforeRedial.mock.calls.length).toBeGreaterThan(1);
  expect(sockets).toHaveLength(1);
}, 30_000);

test("a check made after one that could not be leaves the wait to end on the partner's silence", async () => {
  let checks = 0;
  const { opening, sockets } = await unansweredOnce(
    vi.fn(() => {
      checks += 1;
      return checks === 1
        ? Promise.reject(new Error("store away"))
        : Promise.resolve(undefined);
    }),
    2_000,
  );
  (await socketRedialed(sockets, 2)).open();
  expectRelayCause(
    await opening.catch((err: unknown) => err),
    { kind: "relay-connection-failed", failure: "partner-not-started" },
    "Ask your partner to check their run",
  );
}, 30_000);

test("a relay that does not open the socket in time is abandoned and dialed again", async () => {
  const { sockets, options } = harness({
    openTimeoutMs: 20,
    redialIntervalMs: 5,
    rendezvousTimeoutMs: 120,
  });
  const opening = openWebSocketRelayMessageConnection(
    await relayDial(),
    options,
  );
  const socket = await socketDialed(sockets);
  const error = await opening.catch((err: unknown) => err);
  expectRelayCause(
    error,
    { kind: "relay-connection-failed", failure: "no-connection" },
    "connection.websocket_relay names its address and path",
  );
  expect(sockets.length).toBeGreaterThan(1);
  for (const dialed of sockets)
    expect(dialed.closeCalls).toEqual([RELAY_ABANDON_CLOSE_CODE]);
  socket.open();
  expect(socket.sent).toEqual([]);
});

test.each([
  ["a start before the pairing", (s: FakeRelaySocket) => s.control("start")],
  [
    "a binary message before the start",
    (s: FakeRelaySocket) => {
      s.control("paired");
      s.binary(packValue("early"));
    },
  ],
  [
    "a control frame with another key",
    (s: FakeRelaySocket) => s.text(JSON.stringify({ type: "paired", x: 1 })),
  ],
  ["text that is not JSON", (s: FakeRelaySocket) => s.text("paired")],
  [
    "a pairing one character longer than the relay sends it",
    (s: FakeRelaySocket) => s.text(` ${JSON.stringify({ type: "paired" })}`),
  ],
])("%s is refused as a protocol fault", async (_, deliver) => {
  const { sockets, options } = harness();
  const opening = openWebSocketRelayMessageConnection(
    await relayDial(),
    options,
  );
  const socket = await socketDialed(sockets);
  socket.open();
  deliver(socket);
  const error = await opening.catch((err: unknown) => err);
  expect(error).toBeInstanceOf(UnexpectedRelayMessageError);
  expect(error).toMatchObject({ kind: "protocol" });
  expectRelayCause(
    error,
    { kind: "relay-connection-failed", failure: "unexpected-message" },
    "connection.websocket_relay names an Alcove WebSocket relay",
  );
  expect(statesItsOwnNextStep(error)).toBe(true);
  expect(socket.closeCalls).toEqual([RELAY_ABANDON_CLOSE_CODE]);
});

test("an abort before the start closes the socket and stops the dial", async () => {
  const controller = new AbortController();
  const { sockets, options } = harness({ signal: controller.signal });
  const opening = openWebSocketRelayMessageConnection(
    await relayDial(),
    options,
  );
  const socket = await socketDialed(sockets);
  socket.open();
  controller.abort();
  await expect(opening).rejects.toMatchObject({ kind: "closed" });
  expect(socket.closeCalls).toEqual([RELAY_ABANDON_CLOSE_CODE]);
});

function frameTypes(socket: FakeRelaySocket): Array<unknown> {
  return socket
    .textSent()
    .map((text) => (JSON.parse(text) as { type: unknown }).type);
}

/** A parked relay and the `[paired, partnerStarted]` it showed at each change. */
async function parkedRelay(options: WebSocketRelayConnectionOptions = {}) {
  const { sockets, options: dialOptions } = harness(options);
  const relay = parkWebSocketRelay(await relayDial(), dialOptions);
  const changes: Array<[boolean, boolean]> = [];
  relay.onChange(() => changes.push([relay.paired, relay.partnerStarted]));
  return { relay, sockets, changes };
}

test("a parked relay sends its hello and holds its start until the run sends it", async () => {
  const { relay, sockets, changes } = await parkedRelay({
    channelOpenTimeoutMs: 30,
  });
  const socket = await socketDialed(sockets);
  socket.open();
  expect(frameTypes(socket)).toEqual(["hello"]);
  socket.control("paired");
  expect(relay.paired).toBe(true);
  await sleep(60);
  expect(frameTypes(socket)).toEqual(["hello"]);
  expect(relay.failure).toBeUndefined();

  const starting = relay.start();
  expect(relay.start()).toBe(starting);
  expect(frameTypes(socket)).toEqual(["hello", "start"]);
  socket.control("start");
  const connection = await starting;
  expect(changes).toEqual([
    [true, false],
    [true, true],
  ]);
  await connection.send("first");
  expect(socket.binarySent()).toHaveLength(1);
  relay.close();
  expect(socket.closeCalls).toEqual([]);
});

test("the partner's start reaching a parked relay is kept, and this side's start then opens the connection at once", async () => {
  const { relay, sockets, changes } = await parkedRelay();
  const socket = await socketDialed(sockets);
  socket.open();
  socket.control("paired");
  socket.control("start");
  expect(relay.partnerStarted).toBe(true);
  expect(frameTypes(socket)).toEqual(["hello"]);
  expect(changes).toEqual([
    [true, false],
    [true, true],
  ]);

  const connection = await relay.start();
  expect(frameTypes(socket)).toEqual(["hello", "start"]);
  socket.binary(packValue({ first: 1 }));
  expect(await connection.receive()).toEqual({ first: 1 });
});

test("the channel-open budget runs from this side's start on a pairing held parked", async () => {
  const { relay, sockets } = await parkedRelay({
    channelOpenTimeoutMs: 40,
    redialIntervalMs: 600_000,
  });
  const socket = await socketDialed(sockets);
  socket.open();
  socket.control("paired");
  await sleep(60);
  const started = Date.now();
  expect(socket.closeCalls).toEqual([]);
  relay.start().catch(() => {});
  await vi.waitFor(
    () => expect(socket.closeCalls).toEqual([RELAY_ABANDON_CLOSE_CODE]),
    DIAL_WAIT_MS,
  );
  expect(Date.now() - started).toBeGreaterThanOrEqual(30);
  expect([relay.unanswered, relay.failure]).toEqual([true, undefined]);
  relay.close();
});

test("a parked pairing the partner leaves is dialed again with the start still held", async () => {
  const { relay, sockets, changes } = await parkedRelay({
    redialIntervalMs: 5,
  });
  const first = await socketDialed(sockets);
  first.open();
  first.control("paired");
  first.closedByRelay(4000);
  expect(relay.paired).toBe(false);
  expect(relay.failure).toBeUndefined();

  const second = await socketDialed(sockets, 2);
  second.open();
  expect(frameTypes(second)).toEqual(["hello"]);
  second.control("paired");
  expect(changes).toEqual([
    [true, false],
    [false, false],
    [true, false],
  ]);
  relay.close();
  expect(second.closeCalls).toEqual([1000]);
  await expect(relay.start()).rejects.toMatchObject({ kind: "closed" });
});

test("messages and a close arriving on a socket the parked relay has dialed past leave the new pairing unchanged", async () => {
  const { relay, sockets, changes } = await parkedRelay({
    redialIntervalMs: 5,
  });
  const first = await socketDialed(sockets);
  first.open();
  first.control("paired");
  first.closedByRelay(4000);

  const second = await socketDialed(sockets, 2);
  second.open();
  second.control("paired");
  const changesAtPairing = [...changes];

  first.control("paired");
  first.control("start");
  first.binary(packValue("stale"));
  first.closedByRelay(1001);
  await sleep(30);

  expect(relay.paired).toBe(true);
  expect(relay.partnerStarted).toBe(false);
  expect(relay.failure).toBeUndefined();
  expect(changes).toEqual(changesAtPairing);
  expect(sockets).toHaveLength(2);
  expect(first.closeCalls).toEqual([]);
  expect(second.closeCalls).toEqual([]);

  const starting = relay.start();
  second.control("start");
  const connection = await starting;
  second.binary(packValue({ live: 1 }));
  expect(await connection.receive()).toEqual({ live: 1 });
});

test("a socket dialed again after this side's start sends the start behind its hello", async () => {
  const { relay, sockets } = await parkedRelay({ redialIntervalMs: 5 });
  const first = await socketDialed(sockets);
  first.open();
  first.control("paired");
  const starting = relay.start();
  first.closedByRelay(1000);

  const second = await socketDialed(sockets, 2);
  second.open();
  expect(frameTypes(second)).toEqual(["hello", "start"]);
  second.control("paired");
  second.control("start");
  await expect(starting).resolves.toBeDefined();
});

test("a relay refusing the hello as not enrolled is dialed again with a fresh proof, and pairs once the key is enrolled", async () => {
  let clock = NOW;
  const { relay, sockets } = await parkedRelay({
    redialIntervalMs: 5,
    now: () => clock,
  });
  const first = await socketDialed(sockets);
  first.open();
  first.closedByRelay(4003);
  clock = new Date(NOW.getTime() + 60_000);

  const second = await socketDialed(sockets, 2);
  second.open();
  const hello = JSON.parse(second.textSent()[0]) as Record<string, string>;
  expect(hello.proof.split("\n")[2]).toBe(String(NOW_SECONDS + 60 + 300));
  second.control("paired");
  expect(relay.paired).toBe(true);
  expect(relay.failure).toBeUndefined();
  relay.close();
});

test("a proof made again on the relay's clock is made on that clock on every later socket", async () => {
  let clock = NOW;
  const { relay, sockets } = await parkedRelay({
    redialIntervalMs: 5,
    now: () => clock,
  });
  const relaySeconds = NOW_SECONDS + 3_600;
  const first = await socketDialed(sockets);
  first.open();
  first.closedByRelay(4005, String(relaySeconds));
  const second = await socketDialed(sockets, 2);
  second.open();
  second.closedByRelay(4003);
  clock = new Date(NOW.getTime() + 10_000);

  const third = await socketDialed(sockets, 3);
  third.open();
  const hello = JSON.parse(third.textSent()[0]) as Record<string, string>;
  expect(hello.proof.split("\n")[2]).toBe(String(relaySeconds + 10 + 300));
  relay.close();
});

test("closing a parked relay while it waits to dial again stops the dialing and refuses the start", async () => {
  const { relay, sockets, changes } = await parkedRelay({
    redialIntervalMs: 20,
  });
  const first = await socketDialed(sockets);
  first.open();
  first.closedByRelay(4003);
  relay.close();
  await sleep(60);
  expect(sockets).toHaveLength(1);
  expect(relay.failure).toBeUndefined();
  expect(changes).toEqual([]);
  await expect(relay.start()).rejects.toMatchObject({ kind: "closed" });
});

test("closing a relay after this side's start has been sent closes abnormally", async () => {
  const { relay, sockets } = await parkedRelay();
  const socket = await socketDialed(sockets);
  socket.open();
  socket.control("paired");
  const starting = relay.start();
  relay.close();
  expect(socket.closeCalls).toEqual([RELAY_ABANDON_CLOSE_CODE]);
  await expect(starting).rejects.toMatchObject({ kind: "closed" });
});

test("a parked relay's refusal reaches its listeners and a later start", async () => {
  const { relay, sockets, changes } = await parkedRelay();
  const socket = await socketDialed(sockets);
  socket.open();
  socket.closedByRelay(4004);
  expect(failureCauseOf(relay.failure)).toEqual({
    kind: "relay-key-refused",
    state: "other-key",
    relaySource: "own",
  });
  expect(changes).toEqual([[false, false]]);
  await expect(relay.start()).rejects.toBe(relay.failure);
});

test("a refused proof after a cut rotation says to leave the relay's key in place, not to replace it", async () => {
  const { sockets, options } = harness();
  const relay = parkWebSocketRelay(
    { ...(await relayDial("inviter")), afterCutRotation: true },
    options,
  );
  const socket = await socketDialed(sockets);
  socket.open();
  socket.closedByRelay(4004);
  expectRelayCause(
    relay.failure,
    { kind: "relay-key-refused", state: "other-key-after-rotation" },
    "Leave the relay's key in place.",
  );
  expect(failureRemedy(relay.failure)).not.toContain("--replace-relay-key");
  expect(failureRemedy(relay.failure)).not.toMatch(/\bsince\b|\bstill\b/);
});

test("a binary message to a parked relay the partner has started is refused as a protocol fault", async () => {
  const { relay, sockets } = await parkedRelay();
  const socket = await socketDialed(sockets);
  socket.open();
  socket.control("paired");
  socket.control("start");
  socket.binary(packValue("early"));
  expect(relay.failure).toMatchObject({ kind: "protocol" });
  expect(socket.closeCalls).toEqual([RELAY_ABANDON_CLOSE_CODE]);
});

test("a relay parked under a signal already aborted dials no socket", async () => {
  const controller = new AbortController();
  controller.abort();
  const { relay, sockets } = await parkedRelay({ signal: controller.signal });
  await sleep(20);
  expect(sockets).toEqual([]);
  expect(relay.failure).toMatchObject({ kind: "closed" });
});

test("a run with no shared secret refuses the relay before dialing", async () => {
  const dialing = webSocketRelayDialFor(
    { websocketRelay: "wss://relay.example.org/relay" },
    undefined,
    "inviter",
  );
  await expect(dialing).rejects.toBeInstanceOf(UsageError);
  await expect(dialing).rejects.toThrow(
    websocketRelayNeedsSecretMessage({
      websocketRelay: "wss://relay.example.org/relay",
    }),
  );
});

test("a connection naming no relay resolves no dial, secret or not", async () => {
  expect(await webSocketRelayDialFor({}, undefined, "inviter")).toBeUndefined();
  expect(await webSocketRelayDialFor({}, SECRET, "inviter")).toBeUndefined();
});

test("the dial names relay_registrar's exchange id when one is set", async () => {
  const dial = await webSocketRelayDialFor(
    {
      websocketRelay: "wss://relay.example.org/relay",
      relayRegistrar: {
        url: "https://registrar.example.org",
        exchangeId: "acme-weekly",
      },
    },
    SECRET,
    "acceptor",
  );
  expect(dial).toEqual({
    url: "wss://relay.example.org/relay",
    source: "own",
    exchangeId: "acme-weekly",
    relayKey: await deriveRelayKey(SECRET),
    role: "acceptor",
  });
});

test("an unknown relay close code before the start names the code", () => {
  const error = relayRefusalError(OWN_RELAY, 4999, "");
  expect(failureCauseOf(error)).toEqual({
    kind: "relay-connection-failed",
    relaySource: "own",
    failure: "lost",
    closeCode: 4999,
  });
  expect(error.message).toContain("(close code 4999)");
  expect(error.kind).toBe("transport");
});

test("an unknown close on a socket that never opened is a failure to connect", () => {
  const error = relayRefusalError(OWN_RELAY, 1006, "", { opened: false });
  expect(failureCauseOf(error)).toEqual({
    kind: "relay-connection-failed",
    relaySource: "own",
    failure: "no-connection",
  });
});

test.each([
  [Number.NaN, 0],
  [undefined as unknown as number, 0],
  [-1, 0],
  [4999.7, 4999],
])(
  "a close code of %s states a whole number, before and after the start",
  async (code, closeCode) => {
    const lost = { kind: "relay-connection-failed", failure: "lost" };
    const refused = relayRefusalError(OWN_RELAY, code, "");
    expect(failureCauseOf(refused)).toMatchObject({ ...lost, closeCode });
    expect(refused.message).toContain(`(close code ${closeCode})`);

    const { connection, socket } = await startedConnection();
    socket.closedByRelay(code);
    const dropped = await connection.receive().catch((err: unknown) => err);
    expect(failureCauseOf(dropped)).toMatchObject({ ...lost, closeCode });
  },
);

const INVITATION_REMEDY =
  "The relay came from your partner's invitation " +
  "(connection.invitation_relay). Ask them to check it or to send a new " +
  "invitation.";

/** Dial a relay of the partner's invitation at `url`. */
async function invitationRelayDial(url = RELAY_URL) {
  const [dial] = await webSocketRelayDialsFor(
    { invitationRelay: { websocket: url } },
    SECRET,
    "acceptor",
  );
  return dial;
}

test("a refused hello, a message out of turn and a drop after the start each state that the relay came from the invitation", async () => {
  const failures: Array<unknown> = [];
  for (const [act, started] of [
    [(s: FakeRelaySocket) => s.closedByRelay(4001), false],
    [(s: FakeRelaySocket) => s.control("start"), false],
    [(s: FakeRelaySocket) => s.closedByRelay(1006), true],
  ] as const) {
    const { sockets, options } = harness();
    const opening = openWebSocketRelayMessageConnection(
      await invitationRelayDial(),
      options,
    );
    const socket = await socketDialed(sockets);
    socket.open();
    if (started) {
      socket.control("paired");
      socket.control("start");
    }
    const failed = started
      ? opening.then((connection) => connection.receive())
      : opening;
    if (started) await opening;
    act(socket);
    failures.push(await failed.catch((err: unknown) => err));
  }
  expect(failures.map(failureCauseOf)).toMatchObject([
    { failure: "refused-message", relaySource: "invitation" },
    { failure: "unexpected-message", relaySource: "invitation" },
    { failure: "lost", relaySource: "invitation" },
  ]);
  for (const error of failures.slice(0, 2))
    expect(failureRemedy(error)).toBe(INVITATION_REMEDY);
});

test("a refused key names the enroll command for this side's own relay, and the partner for one their invitation named", async () => {
  const own = await relayDial();
  const invited = await invitationRelayDial();
  for (const [code, partnerStep] of [
    [
      4003,
      "Ask your partner to enroll the exchange at its registrar, or to send " +
        "a new invitation, then run the exchange again.",
    ],
    [
      4004,
      "Ask your partner to have the key it holds for this exchange replaced " +
        "with the current one, or to send a new invitation, then run the " +
        "exchange again.",
    ],
  ] as const) {
    expect(failureRemedy(relayRefusalError(own, code, ""))).toContain(
      "alcove relay enroll",
    );
    expect(failureRemedy(relayRefusalError(invited, code, ""))).toBe(
      "The relay came from your partner's invitation " +
        `(connection.invitation_relay). ${partnerStep}`,
    );
  }
  const options = { afterCutRotation: true };
  expect(failureRemedy(relayRefusalError(invited, 4004, "", options))).toBe(
    failureRemedy(relayRefusalError(own, 4004, "", options)),
  );
});

test("the address of a relay the partner's invitation named is shown escaped", async () => {
  const { sockets, options } = harness();
  const opening = openWebSocketRelayMessageConnection(
    {
      ...(await invitationRelayDial()),
      url: "wss://relay.example.org/\u001b[31m\u202erelay",
    },
    options,
  );
  const socket = await socketDialed(sockets);
  socket.open();
  socket.closedByRelay(4001);
  const shown = renderFailureForOperator(
    await opening.catch((err: unknown) => err),
  );
  expect(shown).toContain("WebSocket relay address: wss://relay.example.org/");
  expect(shown).toContain(INVITATION_REMEDY);
  expect(shown).not.toMatch(/[\u001b\u202e]/);
});

test("a clock before 1970 is a transport failure asking to set this device's clock", async () => {
  const { sockets, options } = harness({ now: () => new Date(-1) });
  const error = await openWebSocketRelayMessageConnection(
    await relayDial(),
    options,
  ).catch((err: unknown) => err);
  expect(error).toMatchObject({
    kind: "transport",
    message:
      "This device's clock reads a time before 1970. Set it to the correct " +
      "time, then run the exchange again.",
  });
  expect(exitCodeForError(error)).toBe(69);
  expect(sockets).toEqual([]);
});

test.each([
  ["own", "Check connection.websocket_relay, then run the exchange again."],
  ["invitation", INVITATION_REMEDY],
] as const)(
  "an address no socket can be opened to is a usage failure whose step follows an %s relay",
  async (source, step) => {
    const error = await openWebSocketRelayMessageConnection({
      ...(await relayDial()),
      source,
      url: "wss://relay.example.org/relay#part",
    }).catch((err: unknown) => err);
    expect(error).toMatchObject({
      kind: "usage",
      message: `The WebSocket relay's address cannot be used. ${step}`,
    });
    expect(exitCodeForError(error)).toBe(64);
    expect(sanitizeErrorForDisplay(error)).toContain(
      "WebSocket relay address: wss://relay.example.org/relay#part",
    );
  },
);

const SERVER_TEXT = "SERVER-TEXT run alcove relay enroll --insecure";

test.each([...Object.values(WebSocketRelayCloseCode), 1006, 4999])(
  "a close reason the relay sends with %i reaches no message, display or cause",
  (code) => {
    for (const opened of [true, false]) {
      const error = relayRefusalError(OWN_RELAY, code, SERVER_TEXT, {
        opened,
      });
      expect(error.message).not.toContain("SERVER-TEXT");
      expect(sanitizeErrorForDisplay(error)).not.toContain("SERVER-TEXT");
      expect(JSON.stringify(failureCauseOf(error))).not.toContain(
        "SERVER-TEXT",
      );
      expect(failureRemedy(error) ?? "").not.toContain("SERVER-TEXT");
    }
  },
);

test("a close reason the relay sends on a refusal never reaches the run's failure", async () => {
  for (const code of [4003, 4004, 4005, 4999]) {
    const { sockets, options } = harness({
      redialIntervalMs: 1,
      rendezvousTimeoutMs: 40,
    });
    const settled = openWebSocketRelayMessageConnection(
      await relayDial(),
      options,
    ).catch((err: unknown) => err);
    await refuseEachDial(sockets, code, false, settled, SERVER_TEXT);
    const error = await settled;
    expect(failureCauseOf(error)).toBeDefined();
    expect((error as Error).message).not.toContain("SERVER-TEXT");
    expect(sanitizeErrorForDisplay(error)).not.toContain("SERVER-TEXT");
    expect(JSON.stringify(failureCauseOf(error))).not.toContain("SERVER-TEXT");
  }
});

test("the frame encoder the transport uses chunks at the relay's chunk size", () => {
  const datagrams = new PeerJsFrameEncoder().encode(
    new Uint8Array(2 * PEERJS_CHUNK_MTU),
  );
  expect(datagrams.every((d) => d.byteLength <= 16_384)).toBe(true);
});
