import { expect, test, vi } from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import {
  PeerJsFrameEncoder,
  packCloseSentinel,
  toFrameBytes,
  packValue,
} from "@alcove/webrtc/peerjsWire";
import {
  BoundedInboundFrames,
  boundedInboundFramesWithBounds,
} from "@alcove/webrtc/webrtcInboundBounds";
import { PEERJS_CHUNK_MTU } from "@alcove/connection/webrtcOutboundBound";
import { ConnectionError } from "@alcove/errors/errors";
import {
  failureCauseOf,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
import {
  FINAL_FRAME_UNCONFIRMED_LINK_LOST_MESSAGE,
  FINAL_FRAME_UNCONFIRMED_WAIT_EXPIRED_MESSAGE,
  FinalFrameUnconfirmedError,
  sendWindowWake,
  webRtcMessageConnection,
} from "../../../src/connection/webrtc/webrtcMessageConnection";
import { webRtcDialFrom } from "../../../src/run/prepare";

import { failureRemedy } from "../../../src/failureRemedy";
import { renderFailureForOperator } from "../../../src/util/exit";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { WebRtcPeerSession } from "../../../src/connection/webrtc/weriftPeer";
import type { RTCDataChannel } from "werift";

const PARTNER_CLOSED_MESSAGE = failureCauseSentence({
  kind: "partner-connection-closed",
});

/**
 * A data channel stand-in with the surface the binding uses. The real channel is
 * driven end to end in test/integration/webrtc/transport.test.ts; this exists to
 * exercise the orderings that are hard to provoke on a live channel -- a close
 * sentinel arriving with a frame still queued, a peer that vanishes, a drain
 * that never settles.
 */
class FakeChannel {
  readyState: "open" | "closed" | "connecting" | "closing" = "open";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  /** Set to make each send add to `bufferedAmount` until {@link drain}. */
  buffers = false;
  readonly sent: Array<Uint8Array> = [];
  private readonly lowListeners = new Set<() => void>();
  onmessage: ((event: { data: unknown }) => void) | undefined;
  onclose: (() => void) | undefined;
  onerror: ((event: { error: unknown }) => void) | undefined;
  /** Set to make `send` throw, standing in for a channel that went mid-write. */
  sendThrows = false;
  /** Whether the peer answers this side's close, which is what completes it.
   * Cleared to stand in for a peer that reads the close and never answers. */
  closeAnswered = true;
  /** What the teardown did, in order, so the channel's close can be told to
   * have happened before the session's. */
  readonly teardown: Array<string> = [];

  send(data: Buffer): void {
    if (this.sendThrows) throw new Error("channel is gone");
    this.sent.push(new Uint8Array(data));
    if (this.buffers) this.bufferedAmount += data.byteLength;
  }

  addEventListener(type: string, listener: () => void): void {
    if (type === "bufferedamountlow") this.lowListeners.add(listener);
  }

  removeEventListener(type: string, listener: () => void): void {
    if (type === "bufferedamountlow") this.lowListeners.delete(listener);
  }

  /** Empty the buffer at once, as werift does when its queue has gone out. */
  drain(): void {
    const crosses = this.bufferedAmount > this.bufferedAmountLowThreshold;
    this.bufferedAmount = 0;
    if (crosses) for (const listener of this.lowListeners) listener();
  }

  close(): void {
    this.teardown.push("channel");
    this.readyState = this.closeAnswered ? "closed" : "closing";
  }

  /** Push one datagram at the binding, as the real channel's onmessage would. */
  deliver(bytes: Uint8Array): void {
    this.onmessage?.({ data: Buffer.from(bytes) });
  }
}

interface Harness {
  channel: FakeChannel;
  session: WebRtcPeerSession;
  closed: () => number;
  /** Fire the peer-connection-lost hook the session installed. */
  disconnect: () => void;
  /** `undefined` stands for queues that cannot be read. */
  setAcknowledged: (value: boolean | undefined) => void;
  setTransmitted: (value: boolean) => void;
  setConnected: (value: boolean) => void;
}

function harness(): Harness {
  const channel = new FakeChannel();
  let closeCount = 0;
  let acknowledged: boolean | undefined = true;
  let transmitted = true;
  let connected = true;
  let onLost: (() => void) | undefined;
  const session: WebRtcPeerSession = {
    channel: channel as unknown as RTCDataChannel,
    isConnected: () => connected,
    outboundAcknowledged: () => acknowledged,
    outboundTransmitted: () => transmitted,
    onDisconnected: (handler) => {
      onLost = handler;
    },
    close: () => {
      closeCount += 1;
      channel.teardown.push("session");
      return Promise.resolve();
    },
  };
  return {
    channel,
    session,
    closed: () => closeCount,
    disconnect: () => onLost?.(),
    setAcknowledged: (value) => {
      acknowledged = value;
    },
    setTransmitted: (value) => {
      transmitted = value;
    },
    setConnected: (value) => {
      connected = value;
    },
  };
}

/** Let the teardown a terminal inbound frame starts run to completion: it is
 * begun from the inbound handler and not awaited by the caller who reads the
 * error. */
async function settleTeardown(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

/** Read the frames a fake channel was sent back through the inbound path. */
function decodeSent(channel: FakeChannel): Array<unknown> {
  const bounds = new BoundedInboundFrames();
  const values: Array<unknown> = [];
  for (const datagram of channel.sent) {
    const outcome = bounds.accept(datagram);
    if (outcome.kind === "frame") values.push(outcome.value);
    if (outcome.kind === "close") values.push({ __closeSentinel: true });
  }
  return values;
}

// --- send -------------------------------------------------------------------

test("a small frame goes out as one datagram, a large one as chunks", async () => {
  const { channel, session } = harness();
  const connection = webRtcMessageConnection(session);

  await connection.send({ step: 1 });
  expect(channel.sent).toHaveLength(1);

  channel.sent.length = 0;
  await connection.send({ body: new Uint8Array(PEERJS_CHUNK_MTU * 3) });
  expect(channel.sent.length).toBeGreaterThan(1);
});

test("what goes on the wire decodes back to what was sent", async () => {
  const { channel, session } = harness();
  const connection = webRtcMessageConnection(session);
  await connection.send({ step: 1, note: "one" });
  await connection.send(new Uint8Array(PEERJS_CHUNK_MTU * 2).fill(9));
  const decoded = decodeSent(channel);
  expect(decoded[0]).toEqual({ step: 1, note: "one" });
  expect(decoded).toHaveLength(2);
});

test("a send on a channel that left open without an event hands nothing over", async () => {
  // werift queues a send on a closing channel rather than refusing it, so a
  // send that reached it would resolve for bytes that never arrive.
  const { channel, session } = harness();
  const connection = webRtcMessageConnection(session);
  channel.readyState = "closing";
  await expect(connection.send({ step: 1 })).rejects.toThrow(
    PARTNER_CLOSED_MESSAGE,
  );
  expect(channel.sent).toHaveLength(0);
});

test("a send after the partner has gone hands nothing over", async () => {
  const { channel, session, setConnected } = harness();
  const connection = webRtcMessageConnection(session);
  await connection.send({ step: 1 });
  setConnected(false);
  await expect(connection.send({ step: 2 })).rejects.toThrow(
    PARTNER_CLOSED_MESSAGE,
  );
  expect(decodeSent(channel)).toEqual([{ step: 1 }]);
});

test("a send on a gone channel raises a terminal transport error", async () => {
  const { channel, session } = harness();
  const connection = webRtcMessageConnection(session);
  channel.sendThrows = true;
  await expect(connection.send({ step: 1 })).rejects.toThrow(ConnectionError);
  await expect(connection.receive()).rejects.toThrow(ConnectionError);
});

// --- send window -------------------------------------------------------------

const WINDOW = 3 * PEERJS_CHUNK_MTU;

function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

test("a large frame is handed over a window at a time, the event loop turning between windows", async () => {
  const { channel, session } = harness();
  channel.buffers = true;
  const connection = webRtcMessageConnection(session, {
    sendWindowBytes: WINDOW,
    sendWindowLowBytes: PEERJS_CHUNK_MTU,
  });
  const body = new Uint8Array(PEERJS_CHUNK_MTU * 20).map((_, i) => i % 251);
  let sendDone = false;
  const sending = connection.send(body).then(() => {
    sendDone = true;
  });

  const batches: Array<number> = [];
  let seen = 0;
  while (!sendDone) {
    await nextTurn();
    batches.push(channel.sent.length - seen);
    seen = channel.sent.length;
    channel.drain();
  }
  await sending;

  // Each datagram is a little over one chunk MTU, so three fill the window.
  expect(Math.max(...batches)).toBeLessThanOrEqual(3);
  expect(batches[0]).toBe(3);
  expect(batches.filter((n) => n > 0).length).toBeGreaterThanOrEqual(7);
  expect(decodeSent(channel)).toEqual([body]);
});

test("frames sent together go out whole and in the order they were sent", async () => {
  const { channel, session } = harness();
  channel.buffers = true;
  const connection = webRtcMessageConnection(session, {
    sendWindowBytes: WINDOW,
    sendWindowLowBytes: PEERJS_CHUNK_MTU,
  });
  const first = new Uint8Array(PEERJS_CHUNK_MTU * 5).fill(1);
  const second = new Uint8Array(PEERJS_CHUNK_MTU * 5).fill(2);
  let done = 0;
  const sends = [
    connection.send(first),
    connection.send(second),
    connection.send({ step: 3 }),
  ].map((sending) => sending.then(() => (done += 1)));
  while (done < sends.length) {
    await nextTurn();
    channel.drain();
  }
  expect(decodeSent(channel)).toEqual([first, second, { step: 3 }]);
});

test("a send held by a full window is cancelled by a close, and sends no more of its frame", async () => {
  const { channel, session } = harness();
  channel.buffers = true;
  const connection = webRtcMessageConnection(session, {
    sendWindowBytes: WINDOW,
  });
  const sending = connection.send(new Uint8Array(PEERJS_CHUNK_MTU * 10));
  await nextTurn();
  expect(channel.sent).toHaveLength(3);
  await connection.close();
  const cancelled = await sending.then(
    () => undefined,
    (err: unknown) => err as ConnectionError,
  );
  expect(cancelled?.kind).toBe("closed");
  await nextTurn();
  // The three datagrams of the window, then the close sentinel.
  expect(channel.sent).toHaveLength(4);
  expect(decodeSent(channel)).toEqual([{ __closeSentinel: true }]);
});

test("a send held by a full window fails when the partner goes", async () => {
  const { channel, session, disconnect, setConnected } = harness();
  channel.buffers = true;
  const connection = webRtcMessageConnection(session, {
    sendWindowBytes: WINDOW,
  });
  const sending = connection.send({
    body: new Uint8Array(PEERJS_CHUNK_MTU * 10),
  });
  await nextTurn();
  setConnected(false);
  disconnect();
  const lost = await sending.then(
    () => undefined,
    (err: unknown) => err as ConnectionError,
  );
  expect(lost?.kind).toBe("transport");
  await nextTurn();
  expect(channel.sent).toHaveLength(3);
});

test("a send held by a full window fails when the channel closes without an event", async () => {
  const { channel, session } = harness();
  channel.buffers = true;
  const connection = webRtcMessageConnection(session, {
    sendWindowBytes: WINDOW,
  });
  const sending = connection.send({
    body: new Uint8Array(PEERJS_CHUNK_MTU * 10),
  });
  await nextTurn();
  channel.readyState = "closed";
  const failed = await sending.then(
    () => undefined,
    (err: unknown) => err as ConnectionError,
  );
  expect(failed?.kind).toBe("transport");
  expect(failed?.message).toBe(PARTNER_CLOSED_MESSAGE);
  expect(channel.sent).toHaveLength(3);
});

test("a send held by a window that never drains fails at inactivity_timeout_ms", async () => {
  vi.useFakeTimers();
  try {
    const { channel, session, closed } = harness();
    channel.buffers = true;
    const connection = webRtcMessageConnection(session, {
      sendWindowBytes: WINDOW,
      inactivityTimeoutMs: 10_000,
    });
    let failure: ConnectionError | undefined;
    const sending = connection
      .send({ body: new Uint8Array(PEERJS_CHUNK_MTU * 10) })
      .catch((err: unknown) => {
        failure = err as ConnectionError;
      });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(failure).toBeUndefined();
    expect(channel.sent).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    await sending;
    expect(failure?.kind).toBe("transport");
    expect(failure?.message).toContain(
      "was not accepted for sending within 10000 ms (the limit inactivity_timeout_ms sets)",
    );
    await expect(connection.receive()).rejects.toBe(failure);
    await vi.advanceTimersByTimeAsync(1_000);
    // The error teardown stops the frame and sends no close sentinel.
    expect(channel.sent).toHaveLength(3);
    expect(closed()).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

test("a second wait on the send window while one is pending throws", async () => {
  const sendWake = sendWindowWake(250);
  const first = sendWake.wait();
  expect(() => sendWake.wait()).toThrow(
    "a second send waited on the send window while one was waiting",
  );
  sendWake.wake();
  await first;
  const next = sendWake.wait();
  sendWake.wake();
  await next;
});

// --- receive ----------------------------------------------------------------

test("the parties on a data channel exchange still-working frames", () => {
  const { session } = harness();
  expect(webRtcMessageConnection(session).exchangesStillWorkingFrames?.()).toBe(
    true,
  );
});

test("each chunk of a frame that arrives restarts the partner-silence bound", async () => {
  vi.useFakeTimers();
  try {
    const { channel, session } = harness();
    const connection = webRtcMessageConnection(session);
    connection.armPartnerSilenceBound?.(120_000);
    const received = connection.receive().catch((e: unknown) => e);
    const datagrams = new PeerJsFrameEncoder().encode(
      new Uint8Array(PEERJS_CHUNK_MTU * 3).fill(4),
    );
    expect(datagrams.length).toBeGreaterThan(2);
    for (const datagram of datagrams) {
      await vi.advanceTimersByTimeAsync(100_000);
      channel.deliver(datagram);
    }
    expect(await received).toEqual(
      new Uint8Array(PEERJS_CHUNK_MTU * 3).fill(4),
    );
  } finally {
    vi.useRealTimers();
  }
});

test("a set inactivity_timeout_ms bounds a parked receive", async () => {
  vi.useFakeTimers();
  try {
    const { session } = harness();
    const connection = webRtcMessageConnection(session, {
      inactivityTimeoutMs: 10_000,
    });
    const received = connection.receive().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(renderFailureForOperator(await received)).toBe(
      "No message arrived from your partner within 10 seconds, so they " +
        "appear to have gone silent.\n" +
        "If the partner or server is only slow, run again with a longer " +
        "--inactivity-timeout, or raise inactivity_timeout_ms under " +
        "connection.options in the configuration.",
    );
  } finally {
    vi.useRealTimers();
  }
});

test("inbound datagrams are delivered as whole frames", async () => {
  const { channel, session } = harness();
  const connection = webRtcMessageConnection(session);
  const encoder = new PeerJsFrameEncoder();
  for (const datagram of encoder.encode({ step: 2, ok: true })) {
    channel.deliver(datagram);
  }
  expect(await connection.receive()).toEqual({ step: 2, ok: true });
});

test("once binary frames are required, a frame that is not binary fails the connection as a security failure after the frames before it", async () => {
  const { channel, session } = harness();
  const connection = webRtcMessageConnection(session);
  connection.requireBinaryFrames?.();
  const encoder = new PeerJsFrameEncoder();
  for (const datagram of encoder.encode(new Uint8Array([1, 2, 3])))
    channel.deliver(datagram);
  for (const datagram of encoder.encode({ kexMsg: "1" }))
    channel.deliver(datagram);

  expect(Array.from(toFrameBytes(await connection.receive()))).toEqual([
    1, 2, 3,
  ]);
  await expect(connection.receive()).rejects.toMatchObject({
    kind: "security",
    message: expect.stringContaining("not binary") as unknown,
  });
});

test("the close sentinel half-closes: a queued frame is drained before it", async () => {
  const { channel, session } = harness();
  const connection = webRtcMessageConnection(session);
  const encoder = new PeerJsFrameEncoder();
  for (const datagram of encoder.encode({ step: "final" })) {
    channel.deliver(datagram);
  }
  channel.deliver(packCloseSentinel());

  // The frame first -- a peer's clean close cannot swallow the frame it sent
  // immediately before it.
  expect(await connection.receive()).toEqual({ step: "final" });
  const after = await connection.receive().then(
    () => undefined,
    (err: unknown) => err as ConnectionError,
  );
  expect(after?.kind).toBe("transport");
  expect(after?.message).toContain(
    "The connection to your partner closed before the exchange finished.",
  );
});

test("a partial frame followed by the close sentinel is discarded and the close is clean", async () => {
  // A sender's close stops a frame mid-datagrams and sends the sentinel behind
  // what it had handed over.
  const { channel, session, closed } = harness();
  const connection = webRtcMessageConnection(session);
  const encoder = new PeerJsFrameEncoder();
  const datagrams = [...encoder.encode(new Uint8Array(PEERJS_CHUNK_MTU * 5))];
  expect(datagrams.length).toBeGreaterThan(3);
  for (const datagram of datagrams.slice(0, 3)) channel.deliver(datagram);
  channel.deliver(packCloseSentinel());

  const after = await connection.receive().then(
    () => undefined,
    (err: unknown) => err as ConnectionError,
  );
  expect(after?.kind).toBe("transport");
  expect(after?.message).toBe(
    "The connection to your partner closed before the exchange finished.",
  );
  expect(failureCauseOf(after)).toEqual({ kind: "partner-connection-closed" });
  await settleTeardown();
  expect(channel.teardown).toEqual(["channel", "session"]);
  expect(closed()).toBe(1);
});

test("an over-bound datagram fails the connection closed", async () => {
  const { channel, session } = harness();
  const connection = webRtcMessageConnection(session, {
    inboundFrames: () => boundedInboundFramesWithBounds({ maxFrameBytes: 64 }),
  });
  channel.deliver(packValue({ body: new Uint8Array(256) }));
  const refusal = await connection.receive().then(
    () => undefined,
    (err: unknown) => err as ConnectionError,
  );
  expect(refusal?.kind).toBe("protocol");
  expect(refusal?.message).toContain("64-byte size limit");
});

test.each([
  ["a structured frame", () => ({ part: new Uint8Array(400) })],
  ["a structured frame holding a string", () => ({ text: "a".repeat(400) })],
  ["a chunked structured frame", () => ({ part: new Uint8Array(3_000) })],
  ["a binary frame", () => new Uint8Array(400)],
])(
  "%s is charged the length it arrived at against the queue's byte bound",
  async (_kind, frame) => {
    const { channel, session } = harness();
    const encoder = new PeerJsFrameEncoder(1024);
    const frameBytes = packValue(frame()).byteLength;
    const connection = webRtcMessageConnection(session, {
      inboundQueueByteCapacity: 2 * frameBytes,
    });
    for (let sent = 0; sent < 3; sent++)
      for (const datagram of encoder.encode(frame())) channel.deliver(datagram);

    await connection.receive();
    await connection.receive();
    const refusal = await connection.receive().then(
      () => undefined,
      (err: unknown) => err as ConnectionError,
    );
    expect(failureCauseOf(refusal)).toEqual({
      kind: "unread-messages-over-limit",
      limit: "bytes",
      limitBytes: 2 * frameBytes,
    });
  },
);

test.each([
  ["a structured frame", () => ({ part: new Uint8Array(400) })],
  ["a structured frame holding a string", () => ({ text: "a".repeat(400) })],
  ["a chunked structured frame", () => ({ part: new Uint8Array(3_000) })],
  ["a binary frame", () => new Uint8Array(400)],
])(
  "%s is charged no less than the length it arrived at",
  async (_kind, frame) => {
    const { channel, session } = harness();
    const encoder = new PeerJsFrameEncoder(1024);
    const frameBytes = packValue(frame()).byteLength;
    const connection = webRtcMessageConnection(session, {
      inboundQueueByteCapacity: 2 * frameBytes - 1,
    });
    for (let sent = 0; sent < 2; sent++)
      for (const datagram of encoder.encode(frame())) channel.deliver(datagram);

    await connection.receive();
    const refusal = await connection.receive().then(
      () => undefined,
      (err: unknown) => err as ConnectionError,
    );
    expect(failureCauseOf(refusal)).toEqual({
      kind: "unread-messages-over-limit",
      limit: "bytes",
      limitBytes: 2 * frameBytes - 1,
    });
  },
);

test("a partner that vanishes fails the connection rather than stranding it", async () => {
  // werift raises no channel `close` when the remote peer connection is torn
  // down, so without this hook the exchange would sit on its hour-scale
  // inactivity budget.
  const { session, disconnect } = harness();
  const connection = webRtcMessageConnection(session);
  const parked = connection.receive();
  disconnect();
  const lost = await parked.then(
    () => undefined,
    (err: unknown) => err as ConnectionError,
  );
  expect(lost?.kind).toBe("transport");
  expect(lost?.message).toBe(
    "The connection to your partner closed before the exchange finished.",
  );
  expect(failureCauseOf(lost)).toEqual({ kind: "partner-connection-closed" });
});

test("a present partner going silent fails at inactivity_timeout_ms while the arrival wait is long", async () => {
  // The connection is built from the options a run's dial passes, so what is
  // pinned is the configured setting reaching the parked receive.
  const silenceMs = 90_000;
  const { options } = webRtcDialFrom(
    {
      channel: "webrtc",
      server: { host: "peers.example.org" },
      role: "inviter",
      options: {
        peerTimeoutMs: 7 * 24 * 60 * 60 * 1000,
        inactivityTimeoutMs: silenceMs,
      },
    },
    generateSharedSecret(),
  );
  vi.useFakeTimers();
  try {
    const { session } = harness();
    const connection = webRtcMessageConnection(session, options);
    let failure: ConnectionError | undefined;
    const parked = connection.receive().catch((err: unknown) => {
      failure = err as ConnectionError;
    });
    await vi.advanceTimersByTimeAsync(silenceMs - 1);
    expect(failure).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await parked;
    expect(failure?.kind).toBe("transport");
    expect(failureCauseOf(failure)).toMatchObject({ waitedMs: silenceMs });
  } finally {
    vi.useRealTimers();
  }
});

test("a set limit that ends a wait during matching is raised, not removed", async () => {
  vi.useFakeTimers();
  try {
    const { session } = harness();
    const connection = webRtcMessageConnection(session, {
      inactivityTimeoutMs: 1_000,
    });
    connection.setPartnerStepWait?.(60_000);
    const parked = connection.receive().catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(1_000);
    const message = failureRemedy(await parked);
    expect(message).toContain("raise inactivity_timeout_ms under");
    expect(message).not.toContain("remove");
  } finally {
    vi.useRealTimers();
  }
});

// --- close ------------------------------------------------------------------

test("a clean close waits for the peer to acknowledge before tearing down", async () => {
  // The delivery guarantee: `send` resolves on hand-off, so the acknowledgement
  // wait is the only thing standing between a final frame and a lost one.
  const { channel, session, closed, setAcknowledged } = harness();
  const connection = webRtcMessageConnection(session, {
    closeFlushTimeoutMs: 5_000,
  });
  await connection.send({ step: "last" });
  setAcknowledged(false);

  let settled = false;
  const closing = connection.close().then(() => {
    settled = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(settled).toBe(false);
  expect(closed()).toBe(0);
  // The sentinel is written only once the frames before it are acknowledged.
  expect(decodeSent(channel)).toEqual([{ step: "last" }]);

  setAcknowledged(true);
  await closing;
  expect(closed()).toBe(1);
  expect(decodeSent(channel)).toEqual([
    { step: "last" },
    { __closeSentinel: true },
  ]);
});

test("a clean close the acknowledgement never comes to tears down at the ceiling and rejects", async () => {
  // A partner that stops acknowledging must not hang an unattended run: the
  // ceiling is what guarantees the close terminates, and the close says the
  // final frame was not confirmed rather than reporting a clean close.
  const { session, closed, setAcknowledged } = harness();
  const connection = webRtcMessageConnection(session, {
    closeFlushTimeoutMs: 80,
  });
  await connection.send({ step: "last" });
  setAcknowledged(false);
  const started = Date.now();
  const failure = await connection.close().then(
    () => expect.unreachable("the close should have rejected"),
    (err: unknown) => err,
  );
  expect(Date.now() - started).toBeGreaterThanOrEqual(80);
  expect(closed()).toBe(1);
  expect(failure).toBeInstanceOf(FinalFrameUnconfirmedError);
  expect((failure as ConnectionError).kind).toBe("transport");
  expect((failure as ConnectionError).message).toBe(
    FINAL_FRAME_UNCONFIRMED_WAIT_EXPIRED_MESSAGE,
  );
  expect(failureCauseOf(failure)).toEqual({
    kind: "final-message-unconfirmed",
    ending: "wait-expired",
  });
});

test("a clean close whose partner goes before acknowledging tears down and rejects", async () => {
  const { session, closed, setAcknowledged, setConnected } = harness();
  const connection = webRtcMessageConnection(session, {
    closeFlushTimeoutMs: 10_000,
  });
  await connection.send({ step: "last" });
  setAcknowledged(false);
  const closing = connection.close().then(
    () => expect.unreachable("the close should have rejected"),
    (err: unknown) => err,
  );
  await new Promise((resolve) => setTimeout(resolve, 40));
  const started = Date.now();
  setConnected(false);
  const failure = await closing;
  expect(Date.now() - started).toBeLessThan(1_000);
  expect(closed()).toBe(1);
  expect(failure).toBeInstanceOf(FinalFrameUnconfirmedError);
  expect((failure as ConnectionError).message).toBe(
    FINAL_FRAME_UNCONFIRMED_LINK_LOST_MESSAGE,
  );
  expect(failureCauseOf(failure)).toEqual({
    kind: "final-message-unconfirmed",
    ending: "link-lost",
  });
});

test("a channel that leaves open during the close's drain is sent no sentinel", async () => {
  // werift queues a send on a channel that has left `open`, so a sentinel
  // handed over then would never arrive.
  const { channel, session, closed, setAcknowledged } = harness();
  const connection = webRtcMessageConnection(session, {
    closeFlushTimeoutMs: 10_000,
  });
  await connection.send({ step: "last" });
  setAcknowledged(false);
  const closing = connection.close().then(
    () => expect.unreachable("the close should have rejected"),
    (err: unknown) => err,
  );
  await new Promise((resolve) => setTimeout(resolve, 40));
  channel.readyState = "closing";
  const failure = await closing;
  expect(channel.sent).toHaveLength(1);
  expect(decodeSent(channel)).toEqual([{ step: "last" }]);
  expect(closed()).toBe(1);
  expect(failure).toBeInstanceOf(FinalFrameUnconfirmedError);
  expect((failure as ConnectionError).message).toBe(
    FINAL_FRAME_UNCONFIRMED_LINK_LOST_MESSAGE,
  );
});

test("a partner that acknowledged everything before going leaves a clean close", async () => {
  const { session, closed, setConnected } = harness();
  const connection = webRtcMessageConnection(session, {
    closeFlushTimeoutMs: 10_000,
  });
  await connection.send({ step: "last" });
  setConnected(false);
  await expect(connection.close()).resolves.toBeUndefined();
  expect(closed()).toBe(1);
});

test("the sentinel is waited on for transmission only, never acknowledgement", async () => {
  // A peer closes the moment it reads the sentinel, so it never acknowledges
  // one; waiting for that would spend the whole budget on every clean close.
  const { session, setAcknowledged, setTransmitted } = harness();
  const connection = webRtcMessageConnection(session, {
    closeFlushTimeoutMs: 10_000,
  });
  await connection.send({ step: "last" });
  // Acknowledged (so phase one passes) but the sentinel is still queued.
  setAcknowledged(true);
  setTransmitted(false);
  let settled = false;
  const closing = connection.close().then(() => {
    settled = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(settled).toBe(false);
  setTransmitted(true);
  await closing;
  expect(settled).toBe(true);
});

test("an error teardown neither flushes nor waits", async () => {
  const { channel, session, closed, setAcknowledged } = harness();
  const connection = webRtcMessageConnection(session, {
    closeFlushTimeoutMs: 10_000,
  });
  setAcknowledged(false);
  channel.onerror?.({ error: new Error("channel failed") });
  await expect(connection.receive()).rejects.toThrow(ConnectionError);
  // No sentinel on an error path: the link is already unusable.
  expect(channel.sent).toHaveLength(0);
  expect(closed()).toBe(1);
});

test("a close on an already-closed channel skips the flush entirely", async () => {
  const { channel, session, closed, setAcknowledged } = harness();
  const connection = webRtcMessageConnection(session, {
    closeFlushTimeoutMs: 10_000,
  });
  channel.readyState = "closed";
  setAcknowledged(false);
  const started = Date.now();
  await connection.close();
  expect(Date.now() - started).toBeLessThan(1_000);
  expect(channel.sent).toHaveLength(0);
  expect(closed()).toBe(1);
});

test.each<[string, (h: Harness) => void]>([
  ["the partner vanished", (h) => h.disconnect()],
  ["the channel closed with no sentinel", (h) => h.channel.onclose?.()],
  [
    "the channel failed",
    (h) => h.channel.onerror?.({ error: new Error("reset") }),
  ],
  [
    "the channel left open with no event yet",
    (h) => (h.channel.readyState = "closed"),
  ],
])(
  "a connection that ended before its close, the last message unacknowledged, rejects once: %s",
  async (_label, end) => {
    const h = harness();
    const connection = webRtcMessageConnection(h.session);
    await connection.send({ last: true });
    h.setAcknowledged(false);
    end(h);
    // What the teardown does to the queues is no acknowledgement.
    if (h.closed() > 0) h.setAcknowledged(true);
    const failure = await connection.close().then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(FinalFrameUnconfirmedError);
    expect(failureCauseOf(failure)).toEqual({
      kind: "final-message-unconfirmed",
      ending: "link-lost",
    });
    await expect(connection.close()).resolves.toBeUndefined();
  },
);

test("an acknowledgement that cannot be read confirms nothing for a connection that ended before its close", async () => {
  const h = harness();
  const connection = webRtcMessageConnection(h.session);
  await connection.send({ last: true });
  h.setAcknowledged(undefined);
  h.disconnect();
  await expect(connection.close()).rejects.toThrow(
    FINAL_FRAME_UNCONFIRMED_LINK_LOST_MESSAGE,
  );
});

test("a flushing close ends its wait at once where the acknowledgement cannot be read", async () => {
  const { channel, session, setAcknowledged } = harness();
  const connection = webRtcMessageConnection(session);
  await connection.send({ last: true });
  setAcknowledged(undefined);
  await expect(connection.close()).resolves.toBeUndefined();
  expect(decodeSent(channel).at(-1)).toEqual({ __closeSentinel: true });
});

test.each<[string, (h: Harness, connection: MessageConnection) => void]>([
  [
    "the partner acknowledged every message",
    (h) => {
      h.setAcknowledged(true);
      h.disconnect();
    },
  ],
  [
    "the partner closed cleanly",
    (h) => {
      h.channel.deliver(packCloseSentinel());
      h.disconnect();
    },
  ],
  [
    "the partner's answer showed it had read every message",
    (h, connection) => {
      connection.markAllSentRead?.();
      h.disconnect();
    },
  ],
])(
  "a connection that ended before its close resolves where %s",
  async (_label, end) => {
    const h = harness();
    const connection = webRtcMessageConnection(h.session);
    await connection.send({ last: true });
    h.setAcknowledged(false);
    end(h, connection);
    await expect(connection.close()).resolves.toBeUndefined();
  },
);

test("the peer's in-band close is answered by closing the channel", async () => {
  // A browser peer reads delivery off its channel closing, so a CLI peer that
  // read the sentinel and went straight to the peer connection would leave that
  // partner waiting for ICE to give up on it.
  const { channel, session, closed } = harness();
  const connection = webRtcMessageConnection(session);
  channel.deliver(packCloseSentinel());
  await expect(connection.receive()).rejects.toThrow(ConnectionError);
  await settleTeardown();

  expect(channel.teardown).toEqual(["channel", "session"]);
  expect(channel.readyState).toBe("closed");
  expect(closed()).toBe(1);
});

test("answering the peer's close still returns when it never completes", async () => {
  const { channel, session, closed } = harness();
  const connection = webRtcMessageConnection(session, {
    channelCloseTimeoutMs: 80,
  });
  channel.closeAnswered = false;
  const started = Date.now();
  channel.deliver(packCloseSentinel());
  await expect(connection.receive()).rejects.toThrow(ConnectionError);
  await new Promise((resolve) => setTimeout(resolve, 200));

  expect(Date.now() - started).toBeGreaterThanOrEqual(80);
  expect(channel.teardown).toEqual(["channel", "session"]);
  expect(closed()).toBe(1);
});

test("a peer that has gone is not waited on to answer the close", async () => {
  const { channel, session, closed, setConnected } = harness();
  const connection = webRtcMessageConnection(session, {
    channelCloseTimeoutMs: 10_000,
  });
  channel.closeAnswered = false;
  setConnected(false);
  const started = Date.now();
  channel.deliver(packCloseSentinel());
  await expect(connection.receive()).rejects.toThrow(ConnectionError);
  await settleTeardown();

  expect(channel.teardown).toEqual(["channel", "session"]);
  expect(Date.now() - started).toBeLessThan(1_000);
  expect(closed()).toBe(1);
});

test("a close of this side's own closes the channel behind the sentinel", async () => {
  // Handing the sentinel to the wire is not the peer having it: the channel's
  // own close is, and it is what the partner's wait ends on.
  const { channel, session, closed } = harness();
  const connection = webRtcMessageConnection(session);
  await connection.send({ step: "last" });
  await connection.close();

  expect(decodeSent(channel)).toEqual([
    { step: "last" },
    { __closeSentinel: true },
  ]);
  expect(channel.teardown).toEqual(["channel", "session"]);
  expect(closed()).toBe(1);
});

test("an error teardown closes no channel ahead of the session", async () => {
  const { channel, session, closed } = harness();
  const connection = webRtcMessageConnection(session);
  channel.onerror?.({ error: new Error("channel failed") });
  await expect(connection.receive()).rejects.toThrow(ConnectionError);
  await settleTeardown();

  expect(channel.teardown).toEqual(["session"]);
  expect(closed()).toBe(1);
});

test("the connection exposes no per-exchange inbound frame cap", async () => {
  // This transport bounds its inbound path with a fixed reassembly envelope
  // instead, so the call must degrade to a no-op rather than silently appearing
  // to narrow anything.
  const { session } = harness();
  const connection = webRtcMessageConnection(session);
  expect(() => connection.setInboundFrameCap?.(1024)).not.toThrow();
  await connection.close();
});
