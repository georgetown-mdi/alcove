import {
  ConnectionError,
  asConnectionError,
  errorMessage,
} from "@alcove/errors/errors";
import { expect, test, vi } from "vitest";
import { z } from "zod";

import { MAX_WEBRTC_FRAME_BYTES } from "../src/binaryPackBounds.ts";

import { MAX_FRAME_SIZE_BYTES } from "../src/frameSize.ts";

import {
  BROWSER_PSI_SET_WEBRTC_FRAMES,
  BROWSER_QUEUE_BYTE_CAPACITY,
  DEFAULT_QUEUE_BYTE_CAPACITY,
  MAX_PSI_SET_WEBRTC_FRAMES,
  QueuedMessageConnection,
  connectionEndReader,
  countOnlyRunAheadBytes,
  createMessagePipe,
  parseOrProtocolError,
  receiveParsed,
  DEFAULT_INACTIVITY_TIMEOUT_MS,
  fromEventConnection,
  isReceiveDeadlineFailure,
} from "../src/messageConnection.ts";

import type { TransportControls } from "../src/messageConnection.ts";
import {
  EVENT_LOOP_HOLD_MS,
  EventLoopPacer,
} from "@alcove/large-collections/eventLoop";

// --- fromEventConnection bridge ----------------------------------------------

function makeEventConnections(): [
  PassthroughConnection,
  PassthroughConnection,
] {
  const a = new PassthroughConnection();
  const b = new PassthroughConnection(a);
  a.setOther(b);
  return [a, b];
}
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { expectRejectionKind } from "@alcove/testkit/expectRejection";
import { PassthroughConnection } from "../src/testing/passthroughConnection.ts";

// --- QueuedMessageConnection / pipe ------------------------------------------

test("receive parks until a message arrives", async () => {
  const [a, b] = createMessagePipe();
  const received = b.receive();
  await a.send("later");
  expect(await received).toBe("later");
});

test("messages are delivered in FIFO order", async () => {
  const [a, b] = createMessagePipe();
  await a.send("one");
  await a.send("two");
  await Promise.resolve();
  expect(await b.receive()).toBe("one");
  expect(await b.receive()).toBe("two");
});

test("buffered messages drain before a clean close rejects receive", async () => {
  const [a, b] = createMessagePipe();
  await a.send("buffered");
  await Promise.resolve();
  await b.close();
  // The already-arrived message is still delivered...
  expect(await b.receive()).toBe("buffered");
  // ...then further receives reject as closed.
  await expect(b.receive()).rejects.toBeInstanceOf(ConnectionError);
});

test("frames within both bounds pass, and a received frame's bytes are released", async () => {
  const [a, b] = createMessagePipe({ capacity: 4, byteCapacity: 10 });
  await a.send(new Uint8Array(6));
  await a.send(new ArrayBuffer(4)); // exactly 10 bytes queued
  await Promise.resolve();
  expect(await b.receive()).toHaveLength(6);
  await a.send(new Uint8Array(6)); // 4 + 6 bytes queued
  await Promise.resolve();
  expect((await b.receive()) as ArrayBuffer).toHaveProperty("byteLength", 4);
  expect(await b.receive()).toHaveLength(6);
});

test("a frame handed to a parked receive is not counted against the byte bound", async () => {
  const { conn, controls } = makeQueued({ byteCapacity: 10 });
  const parked = conn.receive();
  controls.deliver(new Uint8Array(100), 100);
  expect(await parked).toHaveLength(100);
  controls.deliver(new Uint8Array(5), 5);
  controls.deliver(new Uint8Array(5), 5);
  expect(await conn.receive()).toHaveLength(5);
  expect(await conn.receive()).toHaveLength(5);
});

test("clearing a held byte bound under frames the built bound would not have admitted fails the connection and drops them", async () => {
  const { conn, controls } = makeQueued({ byteCapacity: 10 });
  conn.holdInboundQueueBytes(20);
  for (let frame = 0; frame < 3; frame++)
    controls.deliver(new Uint8Array(5), 5); // 15 bytes queued
  let refusal: unknown;
  try {
    conn.holdInboundQueueBytes(undefined);
  } catch (error) {
    refusal = error;
  }
  expect(refusal).toBeInstanceOf(ConnectionError);
  expect((refusal as ConnectionError).kind).toBe("transport");
  expect(String(refusal)).toContain("went over the limit of 10 bytes");
  await expect(conn.receive()).rejects.toBe(refusal);
});

test("clearing a held byte bound on a connection that overflowed it raises that overflow, not one at the built bound", async () => {
  const { conn, controls } = makeQueued({ byteCapacity: 10 });
  conn.holdInboundQueueBytes(20);
  for (let frame = 0; frame < 4; frame++)
    controls.deliver(new Uint8Array(5), 5); // 20 bytes queued
  controls.deliver(new Uint8Array(5), 5); // past the held 20: fails
  expect(await conn.receive()).toHaveLength(5); // 15 bytes still queued
  let refusal: unknown;
  try {
    conn.holdInboundQueueBytes(undefined);
  } catch (error) {
    refusal = error;
  }
  expect(refusal).toBeInstanceOf(ConnectionError);
  expect(String(refusal)).toContain("went over the limit of 20 bytes");
  await expect(conn.terminated()).resolves.toBe(refusal);
  await expect(conn.receive()).rejects.toBe(refusal);
});

test("clearing a held byte bound on a connection that failed from a transport error keeps the queued frames to be read before it", async () => {
  const { conn, controls } = makeQueued({ byteCapacity: 10 });
  conn.holdInboundQueueBytes(20);
  const abort = new Uint8Array(5);
  controls.deliver(abort, 5);
  const lost = new ConnectionError("partner lost", "transport");
  controls.fail(lost);
  expect(() => conn.holdInboundQueueBytes(undefined)).not.toThrow();
  expect(await conn.receive()).toBe(abort);
  await expect(conn.receive()).rejects.toBe(lost);
});

test("clearing a held byte bound on a connection that failed from a transport error over the built bound drops the frames and raises that error", async () => {
  const { conn, controls } = makeQueued({ byteCapacity: 10 });
  conn.holdInboundQueueBytes(20);
  for (let frame = 0; frame < 3; frame++)
    controls.deliver(new Uint8Array(5), 5); // 15 bytes queued
  const lost = new ConnectionError("partner lost", "transport");
  controls.fail(lost);
  let raised: unknown;
  try {
    conn.holdInboundQueueBytes(undefined);
  } catch (error) {
    raised = error;
  }
  expect(raised).toBe(lost);
  await expect(conn.terminated()).resolves.toBe(lost);
  await expect(conn.receive()).rejects.toBe(lost);
});

test("clearing a held byte bound on a half-closed connection over the built bound drops the frames and raises the half-close error", async () => {
  const { conn, controls } = makeQueued({ byteCapacity: 10 });
  conn.holdInboundQueueBytes(20);
  for (let frame = 0; frame < 3; frame++)
    controls.deliver(new Uint8Array(5), 5); // 15 bytes queued
  const closed = new ConnectionError("peer closed", "transport");
  controls.finish(closed);
  let raised: unknown;
  try {
    conn.holdInboundQueueBytes(undefined);
  } catch (error) {
    raised = error;
  }
  expect(raised).toBe(closed);
  await expect(conn.terminated()).resolves.toBe(closed);
  await expect(conn.receive()).rejects.toBe(closed);
});

test("clearing a held byte bound keeps the frames the built bound would have admitted", async () => {
  const { conn, controls } = makeQueued({ byteCapacity: 10 });
  conn.holdInboundQueueBytes(40);
  controls.deliver(new Uint8Array(30), 30); // one frame, admitted at an empty queue
  conn.holdInboundQueueBytes(undefined);
  expect(await conn.receive()).toHaveLength(30);
  conn.holdInboundQueueBytes(40);
  controls.deliver(new Uint8Array(5), 5);
  controls.deliver(new Uint8Array(5), 5); // 10 bytes queued
  conn.holdInboundQueueBytes(undefined);
  expect(await conn.receive()).toHaveLength(5);
  expect(await conn.receive()).toHaveLength(5);
});

test("a message delivered without its received length fails the connection", async () => {
  for (const receivedBytes of [Number.NaN, -1, 1.5, undefined]) {
    const { conn, controls } = makeQueued();
    controls.deliver({ type: "hello" }, receivedBytes as number);
    await expect(conn.receive()).rejects.toThrow(
      "the transport delivered a message without the length it was received at",
    );
  }
});

test("the byte capacities are the count-only crossing's frames at the per-frame bound", () => {
  // Round r's response, at most this party's own request, so up to the
  // largest set; round r+1's setup, held to the receive ceiling; and the index
  // table, one frame (countOnlyIndexTableBound.test.ts).
  expect(DEFAULT_QUEUE_BYTE_CAPACITY).toBe(
    (MAX_PSI_SET_WEBRTC_FRAMES + MAX_PSI_SET_WEBRTC_FRAMES + 1) *
      MAX_WEBRTC_FRAME_BYTES,
  );
  expect(BROWSER_QUEUE_BYTE_CAPACITY).toBe(
    (MAX_PSI_SET_WEBRTC_FRAMES + BROWSER_PSI_SET_WEBRTC_FRAMES + 1) *
      MAX_WEBRTC_FRAME_BYTES,
  );
  expect(DEFAULT_QUEUE_BYTE_CAPACITY).toBe(2_415_919_104);
  expect(BROWSER_QUEUE_BYTE_CAPACITY).toBe(1_879_048_192);
  // The same frames at a lowered receive bound, as the WebRTC suite runs the
  // crossing (inboundQueueCapacity.test.ts).
  expect(countOnlyRunAheadBytes(MAX_PSI_SET_WEBRTC_FRAMES, 16_384)).toBe(
    9 * 16_384,
  );
});

test("file-sync read-ahead stays within the default byte bound", () => {
  // The poll loop holds what it reads ahead to the static frame cap.
  expect(MAX_FRAME_SIZE_BYTES).toBeLessThanOrEqual(DEFAULT_QUEUE_BYTE_CAPACITY);
});

// --- finish (drain-then-fail half-close) -------------------------------------

function makeQueued(options?: {
  capacity?: number;
  byteCapacity?: number;
  inactivityTimeoutMs?: number;
  inactivityTimeoutSetting?: string;
}): {
  conn: QueuedMessageConnection;
  controls: TransportControls;
  send: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  failedSendMayHaveArrived: ReturnType<typeof vi.fn<() => boolean>>;
} {
  let controls!: TransportControls;
  const send = vi.fn();
  const close = vi.fn();
  const failedSendMayHaveArrived = vi.fn<() => boolean>(() => true);
  const conn = new QueuedMessageConnection((c) => {
    controls = c;
    return { send, close, failedSendMayHaveArrived };
  }, options);
  return { conn, controls, send, close, failedSendMayHaveArrived };
}

// Whether `promise` has settled once pending callbacks have run.
async function hasSettled(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  void promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  return settled;
}

test("terminated stays pending while the connection is open", async () => {
  const { conn, controls } = makeQueued();
  controls.deliver("frame", 5);
  await conn.receive();
  await conn.send("reply");
  expect(await hasSettled(conn.terminated())).toBe(false);
});

test("terminated resolves with the error an abnormal drop latched", async () => {
  const { conn, controls } = makeQueued();
  const ended = conn.terminated();
  const dropped = new ConnectionError("dropped", "transport");
  controls.fail(dropped);
  expect(await ended).toBe(dropped);
  await expect(conn.send("x")).rejects.toBe(dropped);
});

test("terminated resolves at a half-close, before the buffered frame drains", async () => {
  const { conn, controls } = makeQueued();
  controls.deliver("tail", 4);
  const closed = new ConnectionError("peer closed", "transport");
  controls.finish(closed);
  expect(await conn.terminated()).toBe(closed);
  expect(await conn.receive()).toBe("tail");
});

// A half-close tears the transport down at once and rejects every later send,
// so a paced step has nowhere to send its result and stops there.
test("a paced step stops at a half-close although a frame remains buffered", async () => {
  let clock = 0;
  const now = vi
    .spyOn(performance, "now")
    .mockImplementation(() => (clock += EVENT_LOOP_HOLD_MS));
  try {
    const { conn, controls, close } = makeQueued();
    const pacer = new EventLoopPacer(connectionEndReader(conn));
    await pacer.yieldWhenDue();
    controls.deliver("tail", 4);
    const closed = new ConnectionError("peer closed", "transport");
    controls.finish(closed);
    await expect(pacer.yieldWhenDue()).rejects.toBe(closed);
    expect(close).toHaveBeenCalledTimes(1);
    await expect(conn.send("result")).rejects.toBe(closed);
  } finally {
    now.mockRestore();
  }
});

test("terminated resolves with a closed error on a local close, and the first transition wins", async () => {
  const { conn, controls } = makeQueued();
  await conn.close();
  controls.fail(new ConnectionError("late drop", "transport"));
  const ended = await conn.terminated();
  expect(ended.kind).toBe("closed");
});

test("a deferred half-close tears down the transport even if abandoned (F2)", () => {
  const { controls, close } = makeQueued();
  controls.deliver("buffered", 8); // queued, no waiter
  controls.finish(new ConnectionError("peer closed", "transport"));
  // The half-close is never drained and never close()d, yet teardown has
  // already run: an abandoned half-close cannot leak the transport's
  // listeners/channel. A no-flush teardown, since the peer has gone.
  expect(close).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledWith();
});

test("a clean close requests a flush; an error teardown does not", async () => {
  const clean = makeQueued();
  await clean.conn.close();
  expect(clean.close).toHaveBeenCalledWith({ flush: true });

  const failed = makeQueued();
  failed.controls.fail(new ConnectionError("boom", "transport"));
  await failed.conn.receive().catch(() => undefined);
  expect(failed.close).toHaveBeenCalledWith();
});

// --- the close of a connection that already ended ----------------------------

function makeReporting() {
  let controls!: TransportControls;
  const closeAfterEnd = vi.fn();
  const conn = new QueuedMessageConnection((c) => {
    controls = c;
    return { send: vi.fn(), close: vi.fn(), closeAfterEnd };
  });
  return { conn, controls, closeAfterEnd };
}

test.each(["fail", "finish"] as const)(
  "the first close after %s runs closeAfterEnd, and a later one does not",
  async (ending) => {
    const { conn, controls, closeAfterEnd } = makeReporting();
    controls[ending](new ConnectionError("ended", "transport"));
    expect(closeAfterEnd).not.toHaveBeenCalled();
    await conn.close();
    await conn.close();
    expect(closeAfterEnd).toHaveBeenCalledOnce();
  },
);

test("a close during a pending drain runs closeAfterEnd and keeps the buffered frame", async () => {
  const { conn, controls, closeAfterEnd } = makeReporting();
  controls.deliver("tail", 4);
  controls.finish(new ConnectionError("peer closed", "transport"));
  await conn.close();
  expect(closeAfterEnd).toHaveBeenCalledOnce();
  expect(await conn.receive()).toBe("tail");
  await conn.close();
  expect(closeAfterEnd).toHaveBeenCalledOnce();
});

test("a close of an open connection does not run closeAfterEnd, nor does a second one", async () => {
  const { conn, controls, closeAfterEnd } = makeReporting();
  await conn.close();
  controls.fail(new ConnectionError("late drop", "transport"));
  await conn.close();
  expect(closeAfterEnd).not.toHaveBeenCalled();
});

test("what closeAfterEnd throws rejects that close alone", async () => {
  const { conn, controls, closeAfterEnd } = makeReporting();
  const unconfirmed = new ConnectionError("unconfirmed", "transport");
  closeAfterEnd.mockImplementation(() => {
    throw unconfirmed;
  });
  controls.fail(new ConnectionError("ended", "transport"));
  await expect(conn.close()).rejects.toBe(unconfirmed);
  await expect(conn.close()).resolves.toBeUndefined();
});

test("a sent message may be unread until markAllSentRead, and the next one may be again", async () => {
  const { conn, controls } = makeReporting();
  expect(controls.sentMayBeUnread()).toBe(false);
  await conn.send("first");
  expect(controls.sentMayBeUnread()).toBe(true);
  conn.markAllSentRead();
  expect(controls.sentMayBeUnread()).toBe(false);
  await conn.send("second");
  expect(controls.sentMayBeUnread()).toBe(true);
});

test("createMessagePipe: receive has no inactivity deadline", async () => {
  const [, b] = createMessagePipe();
  let settled = false;
  const parked = b.receive().then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await new Promise((r) => setTimeout(r, 30));
  expect(settled).toBe(false);

  // Release the parked receive so it does not dangle past the test.
  await b.close();
  await parked;
});

test("send: a completed hand-off leaves no liveness guard armed", async () => {
  vi.useFakeTimers();
  try {
    const { conn, send } = makeQueued({ inactivityTimeoutMs: 20 });
    send.mockResolvedValue(undefined);
    await conn.send("x");
    // Cleared the instant the hand-off settles: a healthy send leaves no ref'd
    // timer to hold the event loop open at teardown.
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("send: a close during an in-flight hand-off rejects the send and clears the guard", async () => {
  vi.useFakeTimers();
  try {
    const { conn, send } = makeQueued({ inactivityTimeoutMs: 20 });
    send.mockReturnValue(new Promise(() => {})); // hand-off never settles
    // Attach the handler synchronously so the pending rejection is never briefly
    // unhandled once close() settles it.
    const sending = conn.send("x").catch((e: unknown) => e);
    // Armed while the hand-off is outstanding...
    expect(vi.getTimerCount()).toBe(1);
    await conn.close();
    // ...and the explicit (cancelled-exchange) close SETTLES the awaited send --
    // rejecting it as a cancelled "closed" operation rather than leaving it to
    // hang on the orphaned hand-off -- and leaves no ref'd handle to hold the
    // loop open. Clearing the guard timer without rejecting here would reinstate
    // the very silent-hang this guard exists to prevent.
    const err = await sending;
    expect(err).toBeInstanceOf(ConnectionError);
    expect((err as ConnectionError).kind).toBe("closed");
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("send: a concurrent transport fail rejects an in-flight hand-off", async () => {
  const { conn, controls, send } = makeQueued({ inactivityTimeoutMs: 10_000 });
  send.mockReturnValue(new Promise(() => {})); // hand-off orphans, never settles
  const sending = conn.send("x").catch((e: unknown) => e);
  // A terminal transition (an inbound-overflow fail(), a transport error, or a
  // peer half-close) fires while the hand-off is still outstanding. The send
  // must be rejected here with the terminal cause, not left hanging with its
  // guard swept -- the racing-teardown gap the guard would otherwise reopen.
  controls.fail(new ConnectionError("dropped mid-send", "transport"));
  const err = await sending;
  expect(err).toBeInstanceOf(ConnectionError);
  expect((err as ConnectionError).kind).toBe("transport");
  expect((err as ConnectionError).message).toContain("dropped mid-send");
});

test("send: a half-close (finish) draining a buffered frame rejects an in-flight hand-off", async () => {
  const { conn, controls, send } = makeQueued({ inactivityTimeoutMs: 10_000 });
  send.mockReturnValue(new Promise(() => {})); // hand-off orphans, never settles
  // A buffered inbound frame makes finish() take its draining branch (not the
  // empty-queue delegation to fail()), so this exercises the failSends() call on
  // that distinct path specifically.
  controls.deliver("buffered", 8);
  const sending = conn.send("x").catch((e: unknown) => e);
  controls.finish(new ConnectionError("peer closed mid-send", "transport"));
  // The in-flight send rejects with the deferred error rather than hanging: the
  // peer has gone, so the write can never complete.
  const err = await sending;
  expect(err).toBeInstanceOf(ConnectionError);
  expect((err as ConnectionError).kind).toBe("transport");
  expect((err as ConnectionError).message).toContain("peer closed mid-send");
  // Half-close semantics are preserved: the buffered frame still drains before
  // the deferred error reaches receive().
  expect(await conn.receive()).toBe("buffered");
});

test("send: with no inactivity budget arms no liveness guard", async () => {
  vi.useFakeTimers();
  try {
    // No inactivityTimeoutMs (the low-level QueuedMessageConnection, as
    // createMessagePipe builds): the hand-off is returned directly with no guard
    // timer, the send-side parity of a parked receive() getting no bound there.
    const { conn, send } = makeQueued();
    send.mockResolvedValue(undefined);
    await conn.send("x");
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("failedSendMayHaveArrived: asks the transport once the send was ended by something else", async () => {
  const { conn, controls, send, failedSendMayHaveArrived } = makeQueued({
    inactivityTimeoutMs: 10_000,
  });
  send.mockReturnValue(new Promise(() => {}));
  const sending = conn.send("x").catch((e: unknown) => e);
  controls.fail(new ConnectionError("dropped mid-send", "transport"));
  await sending;
  failedSendMayHaveArrived.mockReturnValue(false);
  expect(conn.failedSendMayHaveArrived?.()).toBe(false);
  failedSendMayHaveArrived.mockReturnValue(true);
  expect(conn.failedSendMayHaveArrived?.()).toBe(true);
  // A send on the ended connection never reaches the transport.
  await conn.send("y").catch(() => {});
  expect(conn.failedSendMayHaveArrived?.()).toBe(false);
});

test("failedSendMayHaveArrived: false after a send that resolved, whatever the transport says", async () => {
  const { conn, send, failedSendMayHaveArrived } = makeQueued();
  failedSendMayHaveArrived.mockReturnValue(true);
  send.mockResolvedValue(undefined);
  await conn.send("x");
  expect(conn.failedSendMayHaveArrived?.()).toBe(false);
});

test("failedSendMayHaveArrived: true after a failed send on a transport that cannot tell", async () => {
  const conn = new QueuedMessageConnection(() => ({
    send: () => Promise.reject(new Error("refused")),
    close: () => {},
  }));
  await conn.send("x").catch(() => {});
  expect(conn.failedSendMayHaveArrived()).toBe(true);
});

// --- receiveParsed -----------------------------------------------------------

test("receiveParsed: resolves with the validated message", async () => {
  const [a, b] = createMessagePipe();
  const schema = z.object({ n: z.number() });
  const parked = receiveParsed(b, schema);
  await a.send({ n: 42 });
  expect(await parked).toEqual({ n: 42 });
});

// --- parseOrProtocolError ----------------------------------------------------
// The parse half of receiveParsed, for a caller that already holds the message.
// It raises a parse failure as the same clean ConnectionError("protocol") --
// never the validator's raw throw escaping bare.

test("parseOrProtocolError: returns the validated value on success", () => {
  const schema = z.object({ n: z.number() });
  expect(parseOrProtocolError(schema, { n: 42 })).toEqual({ n: 42 });
});

test("parseOrProtocolError: a malformed value throws a protocol ConnectionError", () => {
  const schema = z.object({ n: z.number() });
  let err: unknown;
  try {
    parseOrProtocolError(schema, { n: "not a number" });
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(ConnectionError);
  expect((err as ConnectionError).kind).toBe("protocol");
  // The validator's failure is preserved as the cause.
  expect((err as ConnectionError).cause).toBeInstanceOf(z.ZodError);
});

// --- errorMessage / asConnectionError ----------------------------------------

test("errorMessage returns an Error's message", () => {
  expect(errorMessage(new Error("boom"))).toBe("boom");
});

test("errorMessage falls back to String(err) for an empty-message Error", () => {
  // Non-blank guarantee: an empty message never yields a blank alert.
  expect(errorMessage(new Error(""))).toBe("Error");
});

test("errorMessage stringifies non-Error values without throwing", () => {
  expect(errorMessage(null)).toBe("null");
  expect(errorMessage(undefined)).toBe("undefined");
  expect(errorMessage("plain string")).toBe("plain string");
  expect(errorMessage(42)).toBe("42");
});

test("asConnectionError routes its message through errorMessage", () => {
  const err = asConnectionError(new Error(""), "transport");
  expect(err).toBeInstanceOf(ConnectionError);
  expect(err.kind).toBe("transport");
  expect(err.message).toBe("Error");
});

test("asConnectionError passes an existing ConnectionError through unchanged", () => {
  const original = new ConnectionError("nope", "security");
  expect(asConnectionError(original, "transport")).toBe(original);
});

test("a terminal error rejects a parked receive and is sticky", async () => {
  const [a, b] = createMessagePipe();
  const parked = b.receive();
  await a.close(); // raises a transport error on the peer

  await expectRejectionKind(parked, "transport");

  // Subsequent calls observe the same latched error.
  await expect(b.receive()).rejects.toBeInstanceOf(ConnectionError);
  await expect(b.send("x")).rejects.toBeInstanceOf(ConnectionError);
});

test("close is idempotent and rejects sends afterwards", async () => {
  const [a] = createMessagePipe();
  await a.close();
  await a.close(); // no-op, resolves
  await expectRejectionKind(a.send("x"), "usage");
});

test("close rejects a parked receive as cancelled, not usage", async () => {
  const [a] = createMessagePipe();
  const parked = a.receive();
  await a.close();
  await expectRejectionKind(parked, "closed");
});

test("exceeding capacity fails the connection with the unread-messages cause at the count bound", async () => {
  const [a, b] = createMessagePipe({ capacity: 2 });
  await a.send("1");
  await a.send("2");
  await a.send("3"); // one past capacity
  await Promise.resolve();
  // The frames buffered before the overflow drain first (the abnormal-tail
  // rule: receive() returns an already-arrived frame ahead of a terminal
  // error); the overflow then raises once they are drained.
  expect(await b.receive()).toBe("1");
  expect(await b.receive()).toBe("2");
  const refusal = await expectRejectionKind(b.receive(), "transport");
  expect(failureCauseOf(refusal)).toEqual({
    kind: "unread-messages-over-limit",
    limit: "messages",
    limitMessages: 2,
  });
  expect(refusal.message).toBe(
    "Messages from your partner arrived faster than this device read " +
      "them, and the unread messages went over the limit of 2 messages.",
  );
});

// --- the byte bound on the inbound queue -------------------------------------

test("frames under the count bound but over the byte bound fail the connection with the unread-messages cause", async () => {
  const [a, b] = createMessagePipe({ byteCapacity: 10 });
  await a.send(new Uint8Array(4));
  await a.send(new Uint8Array(4));
  await a.send(new Uint8Array(4)); // 12 bytes queued, over the 10
  await Promise.resolve();
  expect(await b.receive()).toHaveLength(4);
  expect(await b.receive()).toHaveLength(4);
  const refusal = await expectRejectionKind(b.receive(), "transport");
  expect(failureCauseOf(refusal)).toEqual({
    kind: "unread-messages-over-limit",
    limit: "bytes",
    limitBytes: 10,
  });
  expect(refusal.message).toBe(
    "Messages from your partner arrived faster than this device read " +
      "them, and the unread messages went over the limit of 10 bytes.",
  );
});

test("a frame over the byte bound is queued when it arrives at an empty queue", async () => {
  const { conn, controls } = makeQueued({ byteCapacity: 10 });
  controls.deliver(new Uint8Array(100), 100);
  expect(await conn.receive()).toHaveLength(100);
  controls.deliver(new Uint8Array(100), 100);
  controls.deliver(new Uint8Array(1), 1); // behind a queued frame: refused
  expect(await conn.receive()).toHaveLength(100);
  await expectRejectionKind(conn.receive(), "transport");
});

test("a held byte bound admits frames up to it, never lowers the bound, and clears to the built one", async () => {
  const { conn, controls } = makeQueued({ byteCapacity: 10 });
  conn.holdInboundQueueBytes(20);
  for (let frame = 0; frame < 4; frame++)
    controls.deliver(new Uint8Array(5), 5); // 20 bytes queued
  for (let frame = 0; frame < 4; frame++)
    expect(await conn.receive()).toHaveLength(5);
  conn.holdInboundQueueBytes(4);
  controls.deliver(new Uint8Array(5), 5);
  controls.deliver(new Uint8Array(5), 5); // 10 bytes queued, within the built bound
  expect(await conn.receive()).toHaveLength(5);
  expect(await conn.receive()).toHaveLength(5);
  conn.holdInboundQueueBytes(20);
  conn.holdInboundQueueBytes(undefined);
  controls.deliver(new Uint8Array(6), 6);
  controls.deliver(new Uint8Array(6), 6); // 12 bytes queued, over the built 10
  expect(await conn.receive()).toHaveLength(6);
  await expectRejectionKind(conn.receive(), "transport");
});

test("a structured message is charged the length it was received at, as a binary one is", async () => {
  const { conn, controls } = makeQueued({ byteCapacity: 10 });
  controls.deliver({ type: "hello" }, 4);
  controls.deliver("text", 4);
  controls.deliver({ data: new Uint8Array(0) }, 3); // 11 bytes queued
  expect(await conn.receive()).toEqual({ type: "hello" });
  expect(await conn.receive()).toBe("text");
  await expectRejectionKind(conn.receive(), "transport");
});

test("the default byte bound holds the count-only crossing at the per-frame bound", async () => {
  const { conn, controls } = makeQueued();
  // The response's parts, the next setup's, and its index table. Views share
  // one buffer, so the test holds one frame's memory.
  const crossing = 2 * MAX_PSI_SET_WEBRTC_FRAMES + 1;
  const frameBuffer = new ArrayBuffer(MAX_WEBRTC_FRAME_BYTES);
  for (let frame = 0; frame < crossing; frame++)
    controls.deliver(
      { part: new Uint8Array(frameBuffer) },
      MAX_WEBRTC_FRAME_BYTES,
    );
  controls.deliver({ late: true }, 1);
  for (let frame = 0; frame < crossing; frame++)
    expect(await conn.receive()).toHaveProperty("part");
  await expectRejectionKind(conn.receive(), "transport");
});

test("finish drains a buffered frame before reporting the transport error", async () => {
  const { conn, controls, close } = makeQueued();
  controls.deliver("final", 5); // buffered, no parked waiter
  controls.finish(new ConnectionError("peer closed", "transport"));
  // Teardown runs eagerly, at finish() time - not on the later drain promotion.
  expect(close).toHaveBeenCalledTimes(1);

  // The buffered frame is still delivered...
  expect(await conn.receive()).toBe("final");
  // ...and only the next receive raises the deferred transport error.
  await expectRejectionKind(conn.receive(), "transport");
  // Promotion does not re-run teardown.
  expect(close).toHaveBeenCalledTimes(1);
});

test("an abnormal drop drains a buffered frame before the error (deliver->fail)", async () => {
  const { conn, controls } = makeQueued();
  controls.deliver("tail", 4); // buffered, no parked waiter
  controls.fail(new ConnectionError("dropped", "transport"));
  // The abnormal-tail rule applies to fail() too: an already-arrived frame is
  // returned before the abnormal error raises.
  expect(await conn.receive()).toBe("tail");
  await expectRejectionKind(conn.receive(), "transport");
});

test("a fail after a pending half-close still drains the frame (deliver->finish->fail)", async () => {
  const { conn, controls } = makeQueued();
  controls.deliver("tail", 4);
  controls.finish(new ConnectionError("peer closed", "transport"));
  controls.fail(new ConnectionError("late drop", "transport")); // no-ops: terminal
  // The buffered frame drains, then the first error to latch (the finish) wins;
  // the later fail() is a no-op rather than a frame-dropping override.
  expect(await conn.receive()).toBe("tail");
  const err = await expectRejectionKind(conn.receive(), "transport");
  expect(err.message).toBe("peer closed");
});

test("finish with an empty queue fails immediately, like fail", async () => {
  const { conn, controls, close } = makeQueued();
  controls.finish(new ConnectionError("peer closed", "transport"));
  await expectRejectionKind(conn.receive(), "transport");
  expect(close).toHaveBeenCalledTimes(1);
});

test("finish rejects a parked receive immediately", async () => {
  const { conn, controls } = makeQueued();
  const parked = conn.receive();
  controls.finish(new ConnectionError("peer closed", "transport"));
  await expectRejectionKind(parked, "transport");
});

test("inbound after finish is ignored; the drained frame is the last one", async () => {
  const { conn, controls } = makeQueued();
  controls.deliver("keep", 4);
  controls.finish(new ConnectionError("peer closed", "transport"));
  controls.deliver("dropped", 7); // a half-close is pending: ignored
  expect(await conn.receive()).toBe("keep");
  await expectRejectionKind(conn.receive(), "transport");
});

test("a second finish is ignored; the first deferred error wins", async () => {
  const { conn, controls } = makeQueued();
  controls.deliver("final", 5);
  controls.finish(new ConnectionError("first", "transport"));
  controls.finish(new ConnectionError("second", "security")); // ignored

  expect(await conn.receive()).toBe("final");
  const err = await expectRejectionKind(conn.receive(), "transport");
  expect(err.message).toBe("first");
});

test("send is rejected while a half-close is pending, without writing", async () => {
  const { conn, controls, send } = makeQueued();
  controls.deliver("final", 5); // buffered, half-close pending behind it
  controls.finish(new ConnectionError("peer closed", "transport"));

  await expectRejectionKind(conn.send("x"), "transport");
  expect(send).not.toHaveBeenCalled();
  // The buffered frame is still drainable after the rejected send.
  expect(await conn.receive()).toBe("final");
});

test("a close racing the final drain still shows the transport error", async () => {
  const { conn, controls } = makeQueued();
  controls.deliver("final", 5);
  controls.finish(new ConnectionError("peer closed", "transport"));
  await conn.close(); // races ahead of draining the final frame

  // The buffered frame still drains...
  expect(await conn.receive()).toBe("final");
  // ...and the deferred error raises as transport, not a generic close/usage.
  await expectRejectionKind(conn.receive(), "transport");
});

test("fromEventConnection: relays messages over an event-based Connection", async () => {
  const [eventA, eventB] = makeEventConnections();
  const connA = fromEventConnection(eventA);
  const connB = fromEventConnection(eventB);

  await connA.send({ from: "A" });
  await connB.send({ from: "B" });

  expect(await connB.receive()).toEqual({ from: "A" });
  expect(await connA.receive()).toEqual({ from: "B" });
});

test("fromEventConnection: reports an error buffered before the bridge attached", async () => {
  const [, eventB] = makeEventConnections();
  // Error emitted with no listener registered is buffered by the transport.
  eventB.emit("error", new Error("early failure"));

  const connB = fromEventConnection(eventB);
  const err = await connB.receive().catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ConnectionError);
  expect((err as ConnectionError).message).toContain("early failure");
});

test("fromEventConnection: a silent peer trips the inactivity deadline", async () => {
  const [, eventB] = makeEventConnections();
  // Peer never sends; the parked receive must fail rather than hang forever.
  const connB = fromEventConnection(eventB, { inactivityTimeoutMs: 20 });
  await expectRejectionKind(connB.receive(), "transport");

  // The deadline latches a terminal state observed by later calls.
  await expect(connB.receive()).rejects.toBeInstanceOf(ConnectionError);
  await expect(connB.send("x")).rejects.toBeInstanceOf(ConnectionError);
});

test("fromEventConnection: only the receive deadline is a receive-deadline failure", async () => {
  const [, silent] = makeEventConnections();
  const deadline = await fromEventConnection(silent, {
    inactivityTimeoutMs: 20,
  })
    .receive()
    .catch((e: unknown) => e);
  expect(isReceiveDeadlineFailure(deadline)).toBe(true);

  // A transport-kind failure the transport raised is not one, nor is a plain
  // ConnectionError built with the same kind and text.
  const [, refusing] = makeEventConnections();
  const bridged = fromEventConnection(refusing, {
    inactivityTimeoutMs: 60_000,
  });
  const parked = bridged.receive().catch((e: unknown) => e);
  refusing.emit("error", new Error("the listing was refused"));
  const refusal = await parked;
  expect((refusal as ConnectionError).kind).toBe("transport");
  expect(isReceiveDeadlineFailure(refusal)).toBe(false);
  expect(
    isReceiveDeadlineFailure(
      new ConnectionError((deadline as Error).message, "transport"),
    ),
  ).toBe(false);
});

test("fromEventConnection: a transport that names no timeout still gets the default deadline", async () => {
  vi.useFakeTimers();
  try {
    const [, eventB] = makeEventConnections();
    // No inactivityTimeoutMs: the bridge is what arms the default, so a
    // transport built through it is bounded without the caller opting in.
    const connB = fromEventConnection(eventB);
    const received = connB.receive();
    let settled = false;
    const watched = received.then(
      () => (settled = true),
      () => (settled = true),
    );
    await vi.advanceTimersByTimeAsync(DEFAULT_INACTIVITY_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await watched;
    await expectRejectionKind(received, "transport");
  } finally {
    vi.useRealTimers();
  }
});

test("fromEventConnection: the silence error is the catalog's sentence, naming no setting", async () => {
  const [, eventB] = makeEventConnections();
  const connB = fromEventConnection(eventB, { inactivityTimeoutMs: 20 });
  const err = await expectRejectionKind(connB.receive(), "transport");
  expect(err.message).toBe(
    "No message arrived from your partner within 0.02 seconds, so they " +
      "appear to have gone silent.",
  );
  expect(err.cause).toBeUndefined();
  expect(failureCauseOf(err)).toEqual({
    kind: "inactivity-limit-reached",
    wait: "message",
    waitedMs: 20,
  });
});

test("fromEventConnection: a hello still unconfirmed when the deadline fires is named in a cause link", async () => {
  const [, eventB] = makeEventConnections();
  // Read when the wait runs out, not when the bridge is built: only the
  // rendezvous settles it.
  const transport: PassthroughConnection & {
    unconfirmedEntryPeerHello?: string;
  } = eventB;
  const connB = fromEventConnection(eventB, { inactivityTimeoutMs: 20 });
  transport.unconfirmedEntryPeerHello = "party-b-hello-48.json";
  const err = await expectRejectionKind(connB.receive(), "transport");
  expect(err.message).toBe(
    "No message arrived from your partner within 0.02 seconds, and no " +
      "partner was confirmed: the hello file found at start may be left over.",
  );
  expect((err.cause as Error).message).toBe(
    "hello file found at start: party-b-hello-48.json",
  );
  expect(failureCauseOf(err)).toMatchObject({ unconfirmedHello: true });
});

test("fromEventConnection: a message before the deadline clears the timer", async () => {
  const [eventA, eventB] = makeEventConnections();
  const connB = fromEventConnection(eventB, { inactivityTimeoutMs: 30 });
  const first = connB.receive();
  eventA.send("ping");
  expect(await first).toBe("ping");

  // Delivery reset the idle clock, so the connection is still healthy well
  // past the original deadline rather than having latched a failure.
  await new Promise((r) => setTimeout(r, 50));
  await expect(connB.send("pong")).resolves.toBeUndefined();
});

// --- I8 contract: the production `data` consumer never throws synchronously ---
//
// docs/spec/FILE_SYNC.md invariant I8 requires the `data` consumer never throw
// synchronously; the sole production consumer is deliver() (wired here as
// fromEventConnection's onData closure, which hands `controls.deliver` the
// message and its received length).
// These tests pin that it absorbs every failure mode through a non-throwing
// fail() rather than throwing back into emit. The eventB.emit("data", ...)
// calls below match the call FileSyncConnection.poll() makes at its emit site.

test("data consumer (deliver): inbound overflow latches without throwing into emit", async () => {
  const [, eventB] = makeEventConnections();
  const connB = fromEventConnection(eventB, { capacity: 2 });

  // Fill the inbound buffer to capacity with no parked receive: each delivery
  // enqueues and must not throw.
  expect(() => eventB.emit("data", "1", 1)).not.toThrow();
  expect(() => eventB.emit("data", "2", 1)).not.toThrow();

  // The capacity+1 frame is I8's named overflow mode. The consumer must absorb
  // it as a non-throwing fail(), so emit("data", ...) returns normally rather
  // than throwing back into the retain-mode poll loop.
  expect(() => eventB.emit("data", "3", 1)).not.toThrow();

  // The frames buffered before the overflow ("1"/"2") drain first under the
  // abnormal-tail rule: receive() returns each already-arrived frame before the
  // latched overflow raises.
  expect(await connB.receive()).toBe("1");
  expect(await connB.receive()).toBe("2");

  // Once the buffer is drained, the absorbed overflow raises as a sticky
  // terminal error -- confirming the consumer latched rather than threw, and
  // that the latch is sticky across further calls.
  const err = await expectRejectionKind(connB.receive(), "transport");
  expect(failureCauseOf(err)?.kind).toBe("unread-messages-over-limit");
  await expect(connB.receive()).rejects.toBe(err);
});

test("data consumer (deliver): a frame after a terminal latch is a non-throwing no-op", async () => {
  const [, eventB] = makeEventConnections();
  const connB = fromEventConnection(eventB);

  // A terminal failure has already latched the connection. In production this
  // would be a transport drop from an earlier poll cycle; here it is emitted
  // inline -- the test models the latched-then-late-frame ordering, not the
  // timing.
  eventB.emit("error", new Error("earlier transport drop"));

  // A late data frame from a subsequent emit("data", ...) must be silently
  // absorbed by the consumer, never thrown back into the poll loop.
  expect(() => eventB.emit("data", "late", 4)).not.toThrow();

  // The connection is unchanged: still the original terminal transport error,
  // with the late frame dropped rather than raised.
  await expectRejectionKind(connB.receive(), "transport");
});

// --- send-liveness (the encrypt-then-send window) ----------------------------

test("send: an orphaned hand-off with no parked receive fails terminally, not silently", async () => {
  const { conn, send } = makeQueued({ inactivityTimeoutMs: 20 });
  send.mockReturnValue(new Promise(() => {}));
  const err = await expectRejectionKind(conn.send("x"), "transport");
  expect(err.message).toContain("appears to have been lost");
  // The failure latches terminal: later calls fail fast on the same state.
  await expect(conn.receive()).rejects.toBeInstanceOf(ConnectionError);
  await expect(conn.send("y")).rejects.toBeInstanceOf(ConnectionError);
});

test("send: a transport rejection shows its own cause, not the liveness fallback", async () => {
  const { conn, send } = makeQueued({ inactivityTimeoutMs: 10_000 });
  // The guard holds the loop open so a lower, faster per-operation deadline (or a
  // socket error) rejects the hand-off first with its transport-specific cause,
  // well before the coarse library fallback would; that specific cause must
  // win.
  send.mockRejectedValue(new Error("SFTP file write of /x stalled"));
  const err = await expectRejectionKind(conn.send("x"), "transport");
  expect(err.message).toContain("SFTP file write of /x stalled");
});

// --- per-receive timeout -----------------------------------------------------

test("receive(timeoutMs) shorter than the connection default fires and latches", async () => {
  const [, eventB] = makeEventConnections();
  const connB = fromEventConnection(eventB, { inactivityTimeoutMs: 10_000 });
  const err = await expectRejectionKind(connB.receive(20), "transport");
  // min(10000, 20) = 20: the override won.
  expect(err.message).toContain("0.02 seconds");
  // Latched terminal: later calls fail fast on the same error.
  await expect(connB.receive()).rejects.toBeInstanceOf(ConnectionError);
  await expect(connB.send("x")).rejects.toBeInstanceOf(ConnectionError);
});

test("receive(timeoutMs) longer than the connection default is capped by the default", async () => {
  const [, eventB] = makeEventConnections();
  const connB = fromEventConnection(eventB, { inactivityTimeoutMs: 20 });
  // Override is 10 s, but the 20 ms connection default is the ceiling.
  const err = await expectRejectionKind(connB.receive(10_000), "transport");
  expect(err.message).toContain("0.02 seconds");
});

test("the setting's limit is stated when the operator can set one", async () => {
  const [, eventB] = makeEventConnections();
  const connB = fromEventConnection(eventB, {
    inactivityTimeoutMs: 20,
    inactivityTimeoutSetting: "inactivity_timeout_ms",
  });
  const err = await expectRejectionKind(connB.receive(), "transport");
  expect(failureCauseOf(err)).toMatchObject({ limit: "setting" });

  const { conn, send } = makeQueued({
    inactivityTimeoutMs: 20,
    inactivityTimeoutSetting: "inactivity_timeout_ms",
  });
  send.mockReturnValue(new Promise(() => {}));
  const sendErr = await expectRejectionKind(conn.send("x"), "transport");
  expect(sendErr.message).toContain(
    "within 20 ms (the limit inactivity_timeout_ms sets)",
  );
});

test("a shorter per-receive override does not attribute its wait to the setting", async () => {
  const [, eventB] = makeEventConnections();
  const connB = fromEventConnection(eventB, {
    inactivityTimeoutMs: 10_000,
    inactivityTimeoutSetting: "inactivity_timeout_ms",
  });
  const err = await expectRejectionKind(connB.receive(20), "transport");
  expect(failureCauseOf(err)).toEqual({
    kind: "inactivity-limit-reached",
    wait: "message",
    waitedMs: 20,
  });
});

test("receive(timeoutMs) bounds a connection that has no inactivity default", async () => {
  // createMessagePipe is unbounded; the override is the only deadline source,
  // exercising armIdle's undefined-connection-default branch.
  const [, b] = createMessagePipe();
  const err = await expectRejectionKind(b.receive(20), "transport");
  expect(err.message).toContain("0.02 seconds");
});

test("receiveParsed: a malformed message throws a protocol ConnectionError", async () => {
  const [a, b] = createMessagePipe();
  const schema = z.object({ n: z.number() });
  const parked = receiveParsed(b, schema);
  await a.send({ n: "not a number" });
  const err = await expectRejectionKind(parked, "protocol");
  // The validator's failure is preserved as the cause.
  expect(err.cause).toBeInstanceOf(z.ZodError);
});

test("receiveParsed: a transport drop shows as transport, not protocol", async () => {
  const [a, b] = createMessagePipe();
  const schema = z.object({ n: z.number() });
  const parked = receiveParsed(b, schema);
  await a.close();
  await expectRejectionKind(parked, "transport");
});
