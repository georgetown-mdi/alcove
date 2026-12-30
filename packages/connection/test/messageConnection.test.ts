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
} from "../src/messageConnection.ts";

import type { TransportControls } from "../src/messageConnection.ts";
import {
  EVENT_LOOP_HOLD_MS,
  EventLoopPacer,
} from "@alcove/large-collections/eventLoop";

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
} {
  let controls!: TransportControls;
  const send = vi.fn();
  const close = vi.fn();
  const conn = new QueuedMessageConnection((c) => {
    controls = c;
    return { send, close };
  }, options);
  return { conn, controls, send, close };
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
