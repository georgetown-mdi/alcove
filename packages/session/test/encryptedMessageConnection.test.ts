import {
  ConnectionError,
  DeliveryUnconfirmedError,
} from "@alcove/errors/errors";
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  EncryptedMessageConnection,
  IV_SEQ_OFFSET,
  JSON_MESSAGE_OVER_LIMIT_MESSAGE,
  TYPE_JSON,
} from "../src/encryptedMessageConnection.ts";
import {
  AEAD_ENVELOPE_OVERHEAD_BYTES,
  SINGLE_CALL_ENVELOPE_VERSION,
  MAX_AEAD_FRAME_BYTES,
  MAX_AEAD_PLAINTEXT_BYTES,
} from "@alcove/connection/envelopeSize";
import {
  MAX_JSON_OBJECT_KEYS,
  MAX_JSON_NESTING_DEPTH,
} from "@alcove/untrusted-text/boundedJson";
import {
  createMessagePipe,
  type MessageConnection,
  fromEventConnection,
} from "@alcove/connection/messageConnection";
import {
  connectionLayer,
  decisionOnlyAbortFrame,
  LOCAL_FAULT_ABORT_REASON,
} from "@alcove/connection/partnerAbortFrame";
import { isRunEndFrame } from "@alcove/connection/runEndFrame";

import { deriveAeadKey, AEAD_CONTEXTS, type AeadContext } from "../src/auth.ts";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import { makeRendezvousPair } from "@alcove/file-sync/testing/fileSyncConnectionFixture";

// The inbound frame-size bound, lowered for one describe block so a frame of
// a few dozen bytes reaches it; every other test runs at the real bound.
const frameBound = vi.hoisted(() => ({
  lowered: undefined as number | undefined,
}));
vi.mock("@alcove/connection/frameSize", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@alcove/connection/frameSize")>();
  return {
    ...actual,
    get MAX_FRAME_SIZE_BYTES() {
      return frameBound.lowered ?? actual.MAX_FRAME_SIZE_BYTES;
    },
  };
});

// Views that state a length they do not hold. `binaryBytes` builds a fresh
// view of every value, which reads the real length, so these few are handed
// through as they are; every other value takes the real `binaryBytes`.
const statedLengthViews = vi.hoisted(() => new WeakSet<object>());
vi.mock("@alcove/connection/binaryValue", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@alcove/connection/binaryValue")>();
  return {
    ...actual,
    binaryBytes: (value: unknown) =>
      typeof value === "object" &&
      value !== null &&
      statedLengthViews.has(value)
        ? (value as Uint8Array<ArrayBuffer>)
        : actual.binaryBytes(value),
  };
});

// Fixed 32-byte session key for deterministic tests.
const SESSION_KEY = new Uint8Array(32).fill(0x42) as Uint8Array<ArrayBuffer>;

// This file drives envelope version 1, the single-call envelope; version 2,
// the chunked one, is driven in chunkedEnvelope.test.ts.
const V1_KEYING = {
  sessionKey: SESSION_KEY,
  negotiated: { kex: 3, protocol: 1, envelope: SINGLE_CALL_ENVELOPE_VERSION },
};

// A connected pair of decorators over one in-memory pipe, one per end.
async function makeEncryptedPair(): Promise<
  [EncryptedMessageConnection, EncryptedMessageConnection]
> {
  const [rawA, rawB] = createMessagePipe();
  return Promise.all([
    EncryptedMessageConnection.create(rawA, V1_KEYING, "initiator"),
    EncryptedMessageConnection.create(rawB, V1_KEYING, "responder"),
  ]);
}

// A single decorator on one end of a pipe plus the peer's RAW connection, so a
// test can inject a crafted or garbage frame that bypasses the encrypting send
// path. A decorator with `role` accepts frames sealed by the opposite role.
async function makeInjectable(
  role: HandshakeRole,
): Promise<[EncryptedMessageConnection, MessageConnection]> {
  const [rawPeer, rawLocal] = createMessagePipe();
  const recv = await EncryptedMessageConnection.create(
    rawLocal,
    V1_KEYING,
    role,
  );
  return [recv, rawPeer];
}

async function sealRawBytes(
  senderRole: HandshakeRole,
  seq: number,
  plaintext: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const context =
    senderRole === "initiator"
      ? "initiator-to-responder"
      : "responder-to-initiator";
  const keyBytes = await deriveAeadKey(SESSION_KEY, context);
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );
  const iv = new Uint8Array(12) as Uint8Array<ArrayBuffer>;
  new DataView(iv.buffer).setBigUint64(IV_SEQ_OFFSET, BigInt(seq), false);
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext),
  );
  const envelope = new Uint8Array(
    1 + 12 + cipher.length,
  ) as Uint8Array<ArrayBuffer>;
  envelope[0] = SINGLE_CALL_ENVELOPE_VERSION;
  envelope.set(iv, 1);
  envelope.set(cipher, 13);
  return envelope;
}

// The decorator's TYPE_JSON-tagged framing for an object payload.
function jsonPlaintext(data: unknown): Uint8Array<ArrayBuffer> {
  const json = new TextEncoder().encode(JSON.stringify(data));
  const plaintext = new Uint8Array(1 + json.length) as Uint8Array<ArrayBuffer>;
  plaintext[0] = TYPE_JSON;
  plaintext.set(json, 1);
  return plaintext;
}

// Assert that `p` rejects with a ConnectionError of `kind` whose message
// matches `messagePattern`, and return the error so a caller can compare its
// identity across later sticky-state assertions.
async function expectRejection(
  p: Promise<unknown>,
  kind: ConnectionError["kind"],
  messagePattern: RegExp,
): Promise<ConnectionError> {
  const err = await p.then(
    () => {
      throw new Error("expected a rejection but the promise resolved");
    },
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ConnectionError);
  expect((err as ConnectionError).kind).toBe(kind);
  expect((err as ConnectionError).message).toMatch(messagePattern);
  return err as ConnectionError;
}

async function expectSecurity(
  p: Promise<unknown>,
  messagePattern: RegExp,
): Promise<ConnectionError> {
  return expectRejection(p, "security", messagePattern);
}

// --- Round-trip ---------------------------------------------------------------

test("JSON object round-trips initiator -> responder", async () => {
  const [encA, encB] = await makeEncryptedPair();
  const message = { hello: "world", n: 42 };
  await encA.send(message);
  expect(await encB.receive()).toEqual(message);
});

test("JSON object round-trips responder -> initiator", async () => {
  const [encA, encB] = await makeEncryptedPair();
  const message = { foo: [1, 2, 3] };
  await encB.send(message);
  expect(await encA.receive()).toEqual(message);
});

test("multiple messages all decrypt in order", async () => {
  const [encA, encB] = await makeEncryptedPair();
  for (const msg of [{ n: 0 }, { n: 1 }, { n: 2 }]) {
    await encA.send(msg);
    expect(await encB.receive()).toEqual(msg);
  }
});

// --- Binary payloads ----------------------------------------------------------
// The PSI protocol sends raw Uint8Array protobuf frames; these must round-trip
// as Uint8Array, not as a JSON-stringified object.

test("Uint8Array payload round-trips as binary", async () => {
  const [encA, encB] = await makeEncryptedPair();
  const payload = new Uint8Array([0x03, 0xdf, 0x00, 0xff, 0x10, 0x7f]);
  await encA.send(payload);
  const got = await encB.receive();
  expect(got).toBeInstanceOf(Uint8Array);
  expect(Array.from(got as Uint8Array)).toEqual(Array.from(payload));
});

test("empty Uint8Array round-trips as a zero-length Uint8Array", async () => {
  const [encA, encB] = await makeEncryptedPair();
  await encA.send(new Uint8Array(0));
  const got = await encB.receive();
  expect(got).toBeInstanceOf(Uint8Array);
  expect((got as Uint8Array).length).toBe(0);
});

test("binary and JSON payloads interleave over one connection", async () => {
  const [encA, encB] = await makeEncryptedPair();
  await encA.send(new Uint8Array([1, 2, 3]));
  const got1 = await encB.receive();
  expect(got1).toBeInstanceOf(Uint8Array);
  expect(Array.from(got1 as Uint8Array)).toEqual([1, 2, 3]);

  await encA.send({ status: "completed" });
  expect(await encB.receive()).toEqual({ status: "completed" });
});

test("a large binary payload round-trips", async () => {
  const [encA, encB] = await makeEncryptedPair();
  const payload = new Uint8Array(100_000) as Uint8Array<ArrayBuffer>;
  for (let i = 0; i < payload.length; i++) payload[i] = i & 0xff;
  await encA.send(payload);
  const got = await encB.receive();
  expect(got).toBeInstanceOf(Uint8Array);
  expect(Array.from(got as Uint8Array)).toEqual(Array.from(payload));
});

// --- Sequence: replay / reorder / gap -----------------------------------------

test("a replayed frame is rejected as a security failure", async () => {
  const [recv, peer] = await makeInjectable("responder");
  const envelope = await sealRawBytes("initiator", 0, jsonPlaintext({ n: 1 }));
  await peer.send(envelope);
  await peer.send(envelope);
  expect(await recv.receive()).toEqual({ n: 1 });
  const refused = await expectSecurity(recv.receive(), /replay|out-of-order/i);
  expect(refused.message).toBe(
    "EncryptedMessageConnection: replay or out-of-order message rejected " +
      "(seq=0, last accepted=0)",
  );
});

test("an out-of-order frame (seq <= last accepted) is rejected as a security failure", async () => {
  const [recv, peer] = await makeInjectable("responder");
  await peer.send(await sealRawBytes("initiator", 0, jsonPlaintext({})));
  await peer.send(await sealRawBytes("initiator", 1, jsonPlaintext({})));
  await peer.send(await sealRawBytes("initiator", 1, jsonPlaintext({})));
  await recv.receive();
  await recv.receive();
  await expectSecurity(recv.receive(), /replay|out-of-order/i);
});

test("a forward-gap frame (seq skips ahead) is rejected as a security failure", async () => {
  const [recv, peer] = await makeInjectable("responder");
  // The acceptance-criteria example: 0 then 5. Frame 0 is accepted, then a frame
  // whose seq jumps past the expected next value (1) is proof that frames 1..4
  // were dropped or withheld in transit.
  await peer.send(await sealRawBytes("initiator", 0, jsonPlaintext({ n: 0 })));
  await peer.send(await sealRawBytes("initiator", 5, jsonPlaintext({ n: 5 })));
  expect(await recv.receive()).toEqual({ n: 0 });
  const refused = await expectSecurity(
    recv.receive(),
    /skipped ahead|dropped or withheld/i,
  );
  expect(refused.message).toBe(
    "EncryptedMessageConnection: dropped or withheld frame detected; " +
      "inbound sequence number skipped ahead (seq=5, expected=1)",
  );
});

test("a withheld first frame (stream starts past seq 0) is rejected as a gap", async () => {
  const [recv, peer] = await makeInjectable("responder");
  // recvSeq starts at -1, so the expected first seq is 0. A stream that opens at
  // seq 1 means the very first frame was withheld; this is the gap case at the
  // head of the stream, not a replay (seq 1 is not <= -1).
  await peer.send(await sealRawBytes("initiator", 1, jsonPlaintext({ n: 1 })));
  await expectSecurity(recv.receive(), /skipped ahead|dropped or withheld/i);
});

test("a strictly incrementing stream is accepted", async () => {
  const [encA, encB] = await makeEncryptedPair();
  // The real send path advances the counter by one per send; a contiguous
  // 0,1,2,3 sequence must pass the strict gap check unchanged and deliver in
  // order.
  for (let i = 0; i < 4; ++i) await encA.send({ i });
  for (let i = 0; i < 4; ++i) expect(await encB.receive()).toEqual({ i });
});

test("a detected gap latches the wrapper", async () => {
  const [recv, peer] = await makeInjectable("responder");
  await peer.send(await sealRawBytes("initiator", 0, jsonPlaintext({ n: 0 })));
  await peer.send(await sealRawBytes("initiator", 2, jsonPlaintext({ n: 2 })));
  expect(await recv.receive()).toEqual({ n: 0 });
  const first = await expectSecurity(
    recv.receive(),
    /skipped ahead|dropped or withheld/i,
  );

  // The gap is terminal like every other security failure: a later receive
  // rejects with the very same latched error object, never a fresh one.
  const onReceive = await recv.receive().then(
    () => {
      throw new Error("expected rejection but receive resolved");
    },
    (e: unknown) => e,
  );
  expect(onReceive).toBe(first);
});

test("terminated reports the inner connection's end", async () => {
  const [recv, peer] = await makeInjectable("responder");
  const ended = recv.terminated();
  await peer.close();
  const error = await ended;
  expect(error).toBeInstanceOf(ConnectionError);
  expect(error.kind).toBe("transport");
});

test("terminated reports this side's own close as a closed connection", async () => {
  const [enc] = await makeEncryptedPair();
  const ended = enc.terminated();
  await enc.close();
  const error = await ended;
  expect(error).toBeInstanceOf(ConnectionError);
  expect(error.kind).toBe("closed");
});

test("terminated reports a failure the wrapper latched, not the inner close it caused", async () => {
  const [recv, peer] = await makeInjectable("responder");
  await peer.send(await sealRawBytes("initiator", 1, jsonPlaintext({ n: 1 })));
  const latched = await expectSecurity(
    recv.receive(),
    /skipped ahead|dropped or withheld/i,
  );
  expect(await recv.terminated()).toBe(latched);
});

test("terminated stays pending over an inner connection that reports no end", async () => {
  const [rawA] = createMessagePipe();
  const inner: MessageConnection = {
    send: (data) => rawA.send(data),
    receive: (timeoutMs) => rawA.receive(timeoutMs),
    close: () => rawA.close(),
  };
  const enc = await EncryptedMessageConnection.create(
    inner,
    V1_KEYING,
    "initiator",
  );
  await enc.close();
  const outcome = await Promise.race([
    enc.terminated().then(() => "ended"),
    new Promise((resolve) => setTimeout(() => resolve("pending"), 10)),
  ]);
  expect(outcome).toBe("pending");
});

// --- Integrity / format failures (all rejected as "security") -----------------

test("an envelope shorter than version + IV + tag is rejected as a security failure", async () => {
  const [recv, peer] = await makeInjectable("responder");
  // < 29 bytes (1 version + 12 IV + 16 tag): the minimum-length floor still
  // fires, ahead of the version-byte check, as a security failure.
  await peer.send(new Uint8Array(20) as Uint8Array<ArrayBuffer>);
  await expectSecurity(recv.receive(), /too short/i);
});

describe("under a lowered inbound frame-size bound", () => {
  const LOWERED_BOUND = 64;
  const payloadAtBound = LOWERED_BOUND - AEAD_ENVELOPE_OVERHEAD_BYTES;

  beforeEach(() => {
    frameBound.lowered = LOWERED_BOUND;
  });
  afterEach(() => {
    frameBound.lowered = undefined;
  });

  test("an envelope of exactly the bound is opened", async () => {
    const [encA, encB] = await makeEncryptedPair();
    await encA.send(new Uint8Array(payloadAtBound).fill(7));
    expect(Array.from((await encB.receive()) as Uint8Array)).toEqual(
      Array.from(new Uint8Array(payloadAtBound).fill(7)),
    );
  });

  test("an envelope one byte over the bound is rejected and latches the wrapper", async () => {
    const [encA, encB] = await makeEncryptedPair();
    await encA.send(new Uint8Array(payloadAtBound + 1));
    const latched = await expectSecurity(
      encB.receive(),
      /exceeds the maximum frame size/,
    );
    expect(
      await expectSecurity(encB.receive(), /exceeds the maximum frame size/),
    ).toBe(latched);
  });

  test("a cap set above the bound opens an envelope up to the cap", async () => {
    const [encA, encB] = await makeEncryptedPair();
    encB.setInboundFrameCap(LOWERED_BOUND + 10);
    await encA.send(new Uint8Array(payloadAtBound + 10).fill(3));
    expect(((await encB.receive()) as Uint8Array).byteLength).toBe(
      payloadAtBound + 10,
    );
    await encA.send(new Uint8Array(payloadAtBound + 11));
    await expectSecurity(encB.receive(), /exceeds the maximum frame size/);
  });

  test("a cap set below the bound holds the envelope to it", async () => {
    const [encA, encB] = await makeEncryptedPair();
    encB.setInboundFrameCap(LOWERED_BOUND - 1);
    await encA.send(new Uint8Array(payloadAtBound));
    await expectSecurity(encB.receive(), /exceeds the maximum frame size/);
  });
});

test("the frame ceiling is the largest plaintext the AEAD seals, less the type tag", async () => {
  const [, rawLocal] = createMessagePipe();
  const conn = await EncryptedMessageConnection.create(
    rawLocal,
    V1_KEYING,
    "initiator",
  );
  expect(conn.frameCeilingBytes()).toBe(MAX_AEAD_PLAINTEXT_BYTES - 1);
  expect(MAX_AEAD_FRAME_BYTES).toBe(MAX_AEAD_PLAINTEXT_BYTES - 1);
  await conn.close();
});

test("an envelope with an unsupported version byte is rejected as a security failure", async () => {
  const [recv, peer] = await makeInjectable("responder");
  // A full-length, otherwise-valid envelope whose leading format marker is wrong
  // (a different layout, or a frame from an incompatible build) fails cleanly
  // rather than being misparsed as the start of the IV.
  const bytes = await sealRawBytes("initiator", 0, jsonPlaintext({ ok: true }));
  bytes[0] = (SINGLE_CALL_ENVELOPE_VERSION + 1) & 0xff;
  await peer.send(bytes);
  await expectSecurity(recv.receive(), /unsupported envelope version/i);
});

test("an envelope delivered as an ArrayBuffer is opened as the same bytes", async () => {
  // The browser WebRTC transport hands a sent Uint8Array over as an
  // ArrayBuffer.
  const [recv, peer] = await makeInjectable("responder");
  const first = await sealRawBytes("initiator", 0, jsonPlaintext({ n: 0 }));
  // The binary payload type tag (1), then the payload bytes.
  const second = await sealRawBytes(
    "initiator",
    1,
    new Uint8Array([1, 7, 8, 9]) as Uint8Array<ArrayBuffer>,
  );
  await peer.send(first.buffer);
  await peer.send(second.buffer);
  expect(await recv.receive()).toEqual({ n: 0 });
  expect(await recv.receive()).toEqual(new Uint8Array([7, 8, 9]));
});

test("a tampered envelope delivered as an ArrayBuffer is rejected as a security failure", async () => {
  const [recv, peer] = await makeInjectable("responder");
  const bytes = await sealRawBytes("initiator", 0, jsonPlaintext({ n: 0 }));
  bytes[bytes.length - 1] ^= 0x01;
  await peer.send(bytes.buffer);
  await expectSecurity(recv.receive(), /authentication tag/i);
});

test("a non-binary envelope (the old base64url-in-JSON object) is rejected as a security failure", async () => {
  const [recv, peer] = await makeInjectable("responder");
  await peer.send({ enc: "AAAAAAAAAAAAAAAA" });
  await expectSecurity(recv.receive(), /invalid envelope/i);
});

test.each([
  ["a byte slice", new Uint8Array(64)],
  ["a buffer", new ArrayBuffer(64)],
])(
  "an object inheriting from %s is refused as an invalid envelope, latched on every later receive",
  async (_label, prototype) => {
    const [recv, peer] = await makeInjectable("responder");
    // The shape BinaryPack's unpack gives a map whose `__proto__` key holds a
    // binary value.
    await peer.send(Object.create(prototype) as object);
    const first = await expectSecurity(recv.receive(), /invalid envelope/i);
    const second = await expectSecurity(recv.receive(), /invalid envelope/i);
    expect(second).toBe(first);
  },
);

test("a genuine typed-array view other than a Uint8Array is read as its bytes", async () => {
  const [recv, peer] = await makeInjectable("responder");
  const bytes = await sealRawBytes("initiator", 0, jsonPlaintext({ n: 7 }));
  await peer.send(new DataView(bytes.buffer));
  expect(await recv.receive()).toEqual({ n: 7 });
});

test("a malformed envelope shape is rejected as a security failure", async () => {
  const [recv, peer] = await makeInjectable("responder");
  await peer.send({ notEnc: "x" });
  await expectSecurity(recv.receive(), /invalid envelope/i);
});

test("an empty decrypted payload is rejected as a security failure", async () => {
  const [recv, peer] = await makeInjectable("responder");
  await peer.send(
    await sealRawBytes(
      "initiator",
      0,
      new Uint8Array(0) as Uint8Array<ArrayBuffer>,
    ),
  );
  await expectSecurity(recv.receive(), /payload is empty/i);
});

test("an unknown type tag is rejected as a security failure", async () => {
  const [recv, peer] = await makeInjectable("responder");
  await peer.send(
    await sealRawBytes(
      "initiator",
      0,
      new Uint8Array([99]) as Uint8Array<ArrayBuffer>,
    ),
  );
  await expectSecurity(recv.receive(), /unknown payload type tag 99/i);
});

test("invalid UTF-8 under a JSON tag is rejected as a security failure", async () => {
  const [recv, peer] = await makeInjectable("responder");
  // TYPE_JSON tag, then bytes for a JSON string literal whose content is an
  // invalid UTF-8 byte. A non-fatal decoder would silently replace it with
  // U+FFFD and resolve with a mangled string; the fatal decoder rejects.
  await peer.send(
    await sealRawBytes(
      "initiator",
      0,
      new Uint8Array([TYPE_JSON, 0x22, 0xff, 0x22]) as Uint8Array<ArrayBuffer>,
    ),
  );
  await expectSecurity(recv.receive(), /not valid JSON/i);
});

test("a non-JSON JSON-tagged payload is rejected as a security failure", async () => {
  const [recv, peer] = await makeInjectable("responder");
  // TYPE_JSON tag followed by '{', which is not valid JSON.
  await peer.send(
    await sealRawBytes(
      "initiator",
      0,
      new Uint8Array([TYPE_JSON, 0x7b]) as Uint8Array<ArrayBuffer>,
    ),
  );
  await expectSecurity(recv.receive(), /not valid JSON/i);
});

test("a JSON object exceeding the per-object key bound is rejected without crashing", async () => {
  const [recv, peer] = await makeInjectable("responder");
  // A single object one key past the bound. JSON.parse would meet an
  // uncatchable, process-terminating engine limit at a far larger width; the
  // decode-layer bound rejects it as a clean security failure first. The bound
  // is exercised at its configured value, not the raw engine limit -- the
  // assertion is that the bound fires, and that this test process survives the
  // frame at all (a true over-limit object would kill the worker outright).
  const wide: Record<string, number> = {};
  for (let i = 0; i <= MAX_JSON_OBJECT_KEYS; i++) wide[i] = 0;
  await peer.send(await sealRawBytes("initiator", 0, jsonPlaintext(wide)));
  await expectSecurity(
    recv.receive(),
    /structure exceeds the permitted bound/i,
  );
});

test("a large array of small objects (more total keys than the bound) decodes unchanged", async () => {
  const [encA, encB] = await makeEncryptedPair();
  // The IterationMap shape: one small object per element. The total key count
  // far exceeds the per-object bound, but no single object is wide, so a
  // per-object bound (unlike a byte or total-key budget) must accept it intact.
  const message = Array.from(
    { length: MAX_JSON_OBJECT_KEYS },
    (_, i): { theirIndex: number; iteration: number } => ({
      theirIndex: i,
      iteration: i % 7,
    }),
  );
  await encA.send(message);
  expect(await encB.receive()).toEqual(message);
});

test("a JSON object at exactly the per-object key bound decodes unchanged", async () => {
  const [encA, encB] = await makeEncryptedPair();
  const atBound: Record<string, number> = {};
  for (let i = 0; i < MAX_JSON_OBJECT_KEYS; i++) atBound[i] = i;
  await encA.send(atBound);
  expect(await encB.receive()).toEqual(atBound);
});

test("a JSON body nested past the depth bound is rejected without crashing", async () => {
  const [recv, peer] = await makeInjectable("responder");
  // A run of open brackets one past the nesting-depth ceiling. The structural
  // scan rejects it before JSON.parse -- and before its own per-container stack
  // could grow without bound -- so the brackets need not even balance.
  const json = new TextEncoder().encode("[".repeat(MAX_JSON_NESTING_DEPTH + 1));
  const plaintext = new Uint8Array(1 + json.length) as Uint8Array<ArrayBuffer>;
  plaintext[0] = TYPE_JSON;
  plaintext.set(json, 1);
  await peer.send(await sealRawBytes("initiator", 0, plaintext));
  await expectSecurity(
    recv.receive(),
    /structure exceeds the permitted bound/i,
  );
});

describe("the limit setInboundJsonMessageCap sets", () => {
  // Each character takes two bytes, so a count of characters would pass it.
  const message = { text: "\u00e9".repeat(20) };
  const messageBytes = jsonPlaintext(message).length - 1;

  test("a JSON message of exactly the limit is read", async () => {
    const [encA, encB] = await makeEncryptedPair();
    encB.setInboundJsonMessageCap(messageBytes);
    await encA.send(message);
    expect(await encB.receive()).toEqual(message);
  });

  test("a JSON message one byte over it ends the connection as a protocol refusal", async () => {
    const [encA, encB] = await makeEncryptedPair();
    encB.setInboundJsonMessageCap(messageBytes - 1);
    await encA.send(message);
    const refusal = await expectRejection(
      encB.receive(),
      "protocol",
      new RegExp(JSON_MESSAGE_OVER_LIMIT_MESSAGE),
    );
    await expect(encB.receive()).rejects.toBe(refusal);
    await expect(encB.send({ a: 1 })).rejects.toBe(refusal);
  });

  test("a message over it is refused before it is parsed", async () => {
    const [recv, peer] = await makeInjectable("responder");
    recv.setInboundJsonMessageCap(1);
    // Neither byte is JSON, which the parse would report.
    await peer.send(
      await sealRawBytes(
        "initiator",
        0,
        new Uint8Array([TYPE_JSON, 0x7b, 0x7b]) as Uint8Array<ArrayBuffer>,
      ),
    );
    await expectRejection(
      recv.receive(),
      "protocol",
      new RegExp(JSON_MESSAGE_OVER_LIMIT_MESSAGE),
    );
  });

  test("a binary message over it is read", async () => {
    const [encA, encB] = await makeEncryptedPair();
    encB.setInboundJsonMessageCap(1);
    await encA.send(new Uint8Array([1, 2, 3]));
    expect(await encB.receive()).toEqual(new Uint8Array([1, 2, 3]));
  });
});

test("an inbound seq above MAX_SAFE_INTEGER is rejected before decryption", async () => {
  const [recv, peer] = await makeInjectable("responder");
  const iv = new Uint8Array(12) as Uint8Array<ArrayBuffer>;
  new DataView(iv.buffer).setBigUint64(IV_SEQ_OFFSET, 2n ** 53n, false);
  const garbage = new Uint8Array(32).fill(0xff);
  // version || IV || garbage (ciphertext+tag): passes the version and
  // minimum-length checks so the inbound-seq range guard is the rejecting one.
  const bytes = new Uint8Array(1 + 12 + 32) as Uint8Array<ArrayBuffer>;
  bytes[0] = SINGLE_CALL_ENVELOPE_VERSION;
  bytes.set(iv, 1);
  bytes.set(garbage, 13);
  await peer.send(bytes);
  await expectSecurity(recv.receive(), /safe integer range/i);
});

// --- Counter overflow ---------------------------------------------------------

test("send succeeds at exactly sendSeq === MAX_SAFE_INTEGER", async () => {
  const [encA, encB] = await makeEncryptedPair();
  // The last sequence number usable without ambiguity; sending here must
  // succeed, guarding against a `>` -> `>=` off-by-one regression.
  (encA as unknown as { sendSeq: number }).sendSeq = Number.MAX_SAFE_INTEGER;
  // Align the receiver's expected-next counter so the boundary frame stays
  // contiguous: strict gap detection rejects any seq that is not exactly
  // recvSeq + 1, so a fresh receiver (expecting 0) would otherwise reject a lone
  // frame sealed at MAX_SAFE_INTEGER as a forward gap rather than round-trip it.
  (encB as unknown as { recvSeq: number }).recvSeq =
    Number.MAX_SAFE_INTEGER - 1;
  await expect(encA.send({ boundary: true })).resolves.toBeUndefined();
  expect(await encB.receive()).toEqual({ boundary: true });
});

test("send refuses to advance past MAX_SAFE_INTEGER and latches the wrapper", async () => {
  const [encA] = await makeEncryptedPair();
  (encA as unknown as { sendSeq: number }).sendSeq =
    Number.MAX_SAFE_INTEGER + 1;
  const first = await expectSecurity(
    encA.send({ overflow: true }),
    /overflow/i,
  );

  // Overflow latches the wrapper dead like any other terminal failure: every
  // later send and receive rejects with the very same error object.
  const onSend = await encA.send({ again: true }).then(
    () => {
      throw new Error("expected rejection but send resolved");
    },
    (e: unknown) => e,
  );
  expect(onSend).toBe(first);

  const onReceive = await encA.receive().then(
    () => {
      throw new Error("expected rejection but receive resolved");
    },
    (e: unknown) => e,
  );
  expect(onReceive).toBe(first);
});

test("an inbound frame after recvSeq reaches MAX_SAFE_INTEGER is rejected", async () => {
  const [recv, peer] = await makeInjectable("responder");
  // At a saturated counter the gap guard is degenerate: recvSeq + 1 loses
  // IEEE 754 precision and equals recvSeq, so `seq > recvSeq + 1` never fires
  // and no representable seq is a forward gap. The neighboring guards hold
  // the line instead: the replay guard for any seq <= MAX_SAFE_INTEGER
  // (asserted here), and the BigInt range guard above it (see the test
  // above). Saturation opens no hole; the stream is terminal at the top.
  (recv as unknown as { recvSeq: number }).recvSeq = Number.MAX_SAFE_INTEGER;
  await peer.send(
    await sealRawBytes(
      "initiator",
      Number.MAX_SAFE_INTEGER,
      jsonPlaintext({ n: 1 }),
    ),
  );
  await expectSecurity(recv.receive(), /replay|out-of-order/i);
});

// --- Send-side input validation -----------------------------------------------

test("send(undefined) is rejected at the sender as usage, without latching", async () => {
  const [encA, encB] = await makeEncryptedPair();
  // A value with no JSON representation is caller misuse; it must be caught at
  // the sender with kind "usage", not silently encoded and exposed at the
  // receiver as a misleading "not valid JSON" security failure.
  const refused = await expectRejection(
    encA.send(undefined),
    "usage",
    /no JSON representation/i,
  );
  expect(refused.message).toBe(
    "EncryptedMessageConnection: cannot send a value with no JSON " +
      "representation (undefined, a function, or a symbol)",
  );

  // Not latched: the connection stays usable for a subsequent valid send.
  await encA.send({ ok: true });
  expect(await encB.receive()).toEqual({ ok: true });
});

test("send rejects an un-serializable value (BigInt, circular) as usage", async () => {
  const [encA, encB] = await makeEncryptedPair();
  // JSON.stringify throws (not returns undefined) for these, so this also pins
  // that the thrown TypeError is wrapped as a ConnectionError, not leaked raw.
  const bigInt = await expectRejection(
    encA.send(10n),
    "usage",
    /not JSON-serializable/i,
  );
  expect(bigInt.cause).toBeInstanceOf(TypeError);

  const circular: Record<string, unknown> = {};
  circular.self = circular;
  const cyclic = await expectRejection(
    encA.send(circular),
    "usage",
    /not JSON-serializable/i,
  );
  expect(cyclic.cause).toBeInstanceOf(TypeError);

  // Not latched: a valid send still works afterward, on sequence number 0
  // (the rejected sends consumed none).
  await encA.send({ ok: true });
  expect(await encB.receive()).toEqual({ ok: true });
});

test("create rejects a session key that is not 32 bytes", async () => {
  const [raw] = createMessagePipe();
  await expectRejection(
    EncryptedMessageConnection.create(
      raw,
      new Uint8Array(16) as Uint8Array<ArrayBuffer>,
      "initiator",
    ),
    "usage",
    /32 bytes/i,
  );
});

test("create requires binary frames of the inner connection before its first await", async () => {
  const [raw] = createMessagePipe();
  let required = 0;
  const inner: MessageConnection = {
    send: (data) => raw.send(data),
    receive: (timeoutMs) => raw.receive(timeoutMs),
    close: () => raw.close(),
    requireBinaryFrames: () => {
      required += 1;
    },
  };
  const created = EncryptedMessageConnection.create(
    inner,
    V1_KEYING,
    "initiator",
  );
  expect(required).toBe(1);
  await created;
  expect(required).toBe(1);
});

// --- Sticky terminal state ----------------------------------------------------

test("after any failure, subsequent send and receive reject with the same sticky error", async () => {
  const [recv, peer] = await makeInjectable("responder");
  const bytes = await sealRawBytes("initiator", 0, jsonPlaintext({ ok: true }));
  bytes[bytes.length - 1] ^= 0xff; // corrupt the GCM tag
  await peer.send(bytes);

  const first = await expectSecurity(recv.receive(), /authentication tag/i);

  // Every later receive and send rejects with the very same latched error.
  const onReceive = await recv.receive().then(
    () => {
      throw new Error("expected rejection but receive resolved");
    },
    (e: unknown) => e,
  );
  expect(onReceive).toBe(first);

  const onSend = await recv.send({ x: 1 }).then(
    () => {
      throw new Error("expected rejection but send resolved");
    },
    (e: unknown) => e,
  );
  expect(onSend).toBe(first);
});

test("a receive-path transport failure latches the wrapper", async () => {
  const [recv, peer] = await makeInjectable("responder");
  // Close the peer's raw end: the pipe fails recv's inner connection with a
  // transport error. receive() must latch it (symmetric with how send() latches
  // an inner failure), so later calls fast-fail with the same error object.
  await peer.close();

  const first = await expectRejection(
    recv.receive(),
    "transport",
    /peer closed/i,
  );

  const onReceive = await recv.receive().then(
    () => {
      throw new Error("expected rejection but receive resolved");
    },
    (e: unknown) => e,
  );
  expect(onReceive).toBe(first);

  const onSend = await recv.send({ x: 1 }).then(
    () => {
      throw new Error("expected rejection but send resolved");
    },
    (e: unknown) => e,
  );
  expect(onSend).toBe(first);
});

test("a failure to encrypt an outbound frame latches the wrapper as transport, sending nothing", async () => {
  const [rawPeer, rawLocal] = createMessagePipe();
  const enc = await EncryptedMessageConnection.create(
    rawLocal,
    V1_KEYING,
    "initiator",
  );
  const fault = new Error("crypto subsystem fault");
  const encrypt = vi
    .spyOn(crypto.subtle, "encrypt")
    .mockRejectedValueOnce(fault);
  try {
    const first = await expectRejection(
      enc.send({ x: 1 }),
      "transport",
      /failed to encrypt/,
    );
    expect(first.message).toBe(
      "EncryptedMessageConnection: failed to encrypt outbound message " +
        "(local crypto/runtime fault)",
    );
    expect(first.cause).toBe(fault);
    expect(
      await expectRejection(enc.send({ x: 2 }), "transport", /encrypt/),
    ).toBe(first);
    expect(await expectRejection(enc.receive(), "transport", /encrypt/)).toBe(
      first,
    );
    // No frame reached the transport, which the latch then closed.
    await expect(rawPeer.receive()).rejects.toThrow(/peer closed/i);
  } finally {
    encrypt.mockRestore();
  }
});

test("an inner send failure that is not a ConnectionError latches the wrapper as transport", async () => {
  const { inner, sends, sendReached } = parkingInner();
  const enc = await EncryptedMessageConnection.create(
    inner,
    V1_KEYING,
    "initiator",
  );
  const parked = sendReached();
  const send = enc.send({ x: 1 });
  await parked;
  const failure = new Error("inner send failure");
  sends[0](failure);
  const first = await expectRejection(send, "transport", /inner send failure/);
  expect(first.cause).toBe(failure);
  expect(
    await expectRejection(enc.receive(), "transport", /inner send failure/),
  ).toBe(first);
  await enc.close();
});

test("a frame queued before a failed send is still read, and the latched error after it", async () => {
  const [enc, peer] = await makeInjectable("responder");
  await peer.send(await sealRawBytes("initiator", 0, jsonPlaintext({ n: 0 })));
  await Promise.resolve();
  await peer.close();
  const first = await expectRejection(
    enc.send({ x: 1 }),
    "transport",
    /peer closed/i,
  );
  expect(await enc.receive()).toEqual({ n: 0 });
  expect(await expectRejection(enc.receive(), "transport", /peer/)).toBe(first);
});

test("after a failed send, this side's close ends the reading of queued frames", async () => {
  const [enc, peer] = await makeInjectable("responder");
  const tampered = await sealRawBytes("initiator", 0, jsonPlaintext({ n: 0 }));
  tampered[tampered.length - 1] ^= 0xff;
  await peer.send(tampered);
  await Promise.resolve();
  await peer.close();
  const first = await expectRejection(
    enc.send({ x: 1 }),
    "transport",
    /peer closed/i,
  );
  await enc.close();
  for (let read = 0; read < 2; read++)
    expect(
      await expectRejection(enc.receive(), "transport", /peer closed/i),
    ).toBe(first);
});

test.each([
  ["tag", /authentication tag/, { seq: 0, flip: "last" }],
  ["sequence", /skipped ahead/, { seq: 5, flip: "none" }],
  ["version", /unsupported envelope version/, { seq: 0, flip: "first" }],
] as const)(
  "after a failed send, a queued frame that fails its %s check is the error from then on",
  async (_check, message, { seq, flip }) => {
    const [peer, local] = createMessagePipe();
    const enc = await EncryptedMessageConnection.create(
      local,
      V1_KEYING,
      "responder",
    );
    const bad = await sealRawBytes("initiator", seq, jsonPlaintext({ n: 0 }));
    if (flip === "last") bad[bad.length - 1] ^= 0xff;
    if (flip === "first") bad[0] ^= 0xff;
    await peer.send(bad);
    await peer.send(
      await sealRawBytes("initiator", 1, jsonPlaintext({ n: 1 })),
    );
    await Promise.resolve();
    await peer.close();
    const teardown = vi.spyOn(local, "close");
    await expectRejection(enc.send({ x: 1 }), "transport", /peer closed/i);
    const refusal = await expectRejection(enc.receive(), "security", message);
    expect(await expectRejection(enc.send({ x: 2 }), "security", message)).toBe(
      refusal,
    );
    expect(await expectRejection(enc.receive(), "security", message)).toBe(
      refusal,
    );
    await enc.close();
    expect(await expectRejection(enc.receive(), "security", message)).toBe(
      refusal,
    );
    expect(teardown).toHaveBeenCalledTimes(1);
  },
);

test.each([
  ["security", "replaces"],
  ["protocol", "replaces"],
  ["transport", "leaves"],
] as const)(
  "a %s failure of the inner connection's queued read %s the send's error",
  async (kind, effect) => {
    const [, local] = createMessagePipe();
    const lost = new ConnectionError("the partner is lost", "transport");
    const second = new ConnectionError("the queued read failed", kind);
    const enc = await EncryptedMessageConnection.create(
      connectionLayer(local, {
        send: () => Promise.reject(lost),
        receive: () => Promise.reject(second),
        nextQueuedMessageBytes: () => 46,
      }),
      V1_KEYING,
      "responder",
    );
    await expect(enc.send({ x: 1 })).rejects.toBe(lost);
    await expect(enc.receive()).rejects.toBe(second);
    await expect(enc.send({ x: 2 })).rejects.toBe(
      effect === "replaces" ? second : lost,
    );
  },
);

test("a send that fails after a queued frame failed its check leaves the reading ended", async () => {
  const [peer, local] = createMessagePipe();
  const lost = new ConnectionError("the partner is lost", "transport");
  const failSend: Array<() => void> = [];
  const enc = await EncryptedMessageConnection.create(
    connectionLayer(local, {
      send: () =>
        new Promise<void>((_resolve, reject) => {
          failSend.push(() => reject(lost));
        }),
    }),
    V1_KEYING,
    "responder",
  );
  const tampered = await sealRawBytes("initiator", 0, jsonPlaintext({ n: 0 }));
  tampered[tampered.length - 1] ^= 0xff;
  await peer.send(tampered);
  await peer.send(await sealRawBytes("initiator", 1, jsonPlaintext({ n: 1 })));
  await Promise.resolve();
  await peer.close();
  const sends: Array<Promise<unknown>> = [];
  for (const x of [1, 2]) {
    sends.push(enc.send({ x }).catch((error: unknown) => error));
    await vi.waitFor(() => expect(failSend).toHaveLength(x));
  }
  failSend[0]!();
  expect(await sends[0]).toBe(lost);
  const refusal = await expectRejection(
    enc.receive(),
    "security",
    /authentication tag/,
  );
  failSend[1]!();
  expect(await sends[1]).toBe(refusal);
  await expect(enc.receive()).rejects.toBe(refusal);
});

// --- Key material boundary ----------------------------------------------------

test("the derived AES-GCM keys are imported non-extractable", async () => {
  const [enc] = await makeEncryptedPair();
  const keys = enc as unknown as { sendKey: CryptoKey; recvKey: CryptoKey };
  for (const key of [keys.sendKey, keys.recvKey]) {
    // Non-extractable is what keeps the raw AEAD key bytes inside the crypto
    // subsystem: WebCrypto refuses to hand them back at all, so a caller (or a
    // later bug) cannot read the key material out of a live connection.
    expect(key.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("raw", key)).rejects.toThrow();
  }
});

// --- Re-entry after the failure latch -----------------------------------------

// An inner connection whose send() and receive() park until the test settles
// them, each with an error object of the test's choosing. The in-memory pipe
// cannot stand in here: its own terminal state caches one error and hands that
// same object to every later call, so a wrapper that dropped the latch and
// re-drove the transport would be indistinguishable from one that held it.
function parkingInner(): {
  inner: MessageConnection;
  sends: Array<(reason: unknown) => void>;
  receives: Array<(reason: unknown) => void>;
  sendReached: () => Promise<void>;
} {
  const sends: Array<(reason: unknown) => void> = [];
  const receives: Array<(reason: unknown) => void> = [];
  let announceSend: (() => void) | undefined;
  const inner: MessageConnection = {
    send: () =>
      new Promise<void>((_resolve, reject) => {
        sends.push(reject);
        announceSend?.();
      }),
    receive: () =>
      new Promise<unknown>((_resolve, reject) => {
        receives.push(reject);
      }),
    close: () => Promise.resolve(),
  };
  const sendReached = () =>
    new Promise<void>((resolve) => {
      announceSend = resolve;
    });
  return { inner, sends, receives, sendReached };
}

test("a second failure keeps the first latched error rather than replacing it", async () => {
  const { inner, sends, receives, sendReached } = parkingInner();
  const enc = await EncryptedMessageConnection.create(
    inner,
    V1_KEYING,
    "initiator",
  );

  // Both calls pass the already-failed entry guard while the wrapper is still
  // healthy, so both reach the latch - the only way a second fail() runs.
  const parked = sendReached();
  const send = enc.send({ x: 1 });
  const receive = enc.receive();
  await parked;

  receives[0](new Error("first failure: inner receive"));
  const first = await expectRejection(
    receive,
    "transport",
    /first failure: inner receive/,
  );

  sends[0](new Error("second failure: inner send"));
  expect(
    await expectRejection(send, "transport", /first failure: inner receive/),
  ).toBe(first);

  await enc.close();
});

test("send after a failure rejects with the latched error without reaching the transport", async () => {
  const { inner, sends, receives } = parkingInner();
  const enc = await EncryptedMessageConnection.create(
    inner,
    V1_KEYING,
    "initiator",
  );

  const receive = enc.receive();
  receives[0](new Error("inner receive failure"));
  const first = await expectRejection(
    receive,
    "transport",
    /inner receive failure/,
  );

  const again = enc.send({ x: 1 });
  // The dead wrapper answers from the latch alone. The sequence counter advances
  // synchronously once a send starts encrypting, so an unconsumed counter is the
  // observable proof this rejected before any of that ran; the transport then
  // never sees the frame either.
  expect((enc as unknown as { sendSeq: number }).sendSeq).toBe(0);
  expect(
    await expectRejection(again, "transport", /inner receive failure/),
  ).toBe(first);
  expect(sends).toHaveLength(0);

  await enc.close();
});

test("receive after a failure rejects with the latched error without reaching the transport", async () => {
  const { inner, receives } = parkingInner();
  const enc = await EncryptedMessageConnection.create(
    inner,
    V1_KEYING,
    "initiator",
  );

  const receive = enc.receive();
  receives[0](new Error("inner receive failure"));
  const first = await expectRejection(
    receive,
    "transport",
    /inner receive failure/,
  );

  const again = enc.receive();
  expect(receives).toHaveLength(1);
  expect(
    await expectRejection(again, "transport", /inner receive failure/),
  ).toBe(first);

  await enc.close();
});

test("a receive parked when the wrapper latches reports the inner failure as transport", async () => {
  const { inner, receives } = parkingInner();
  const enc = await EncryptedMessageConnection.create(
    inner,
    V1_KEYING,
    "initiator",
  );

  const parkedReceive = enc.receive();
  // close() latches the wrapper "usage" while the receive is still parked at the
  // transport. The rejection that follows is that teardown's own cancellation,
  // so it is classified by the transport it came from rather than re-latched.
  const closing = enc.close();
  receives[0](new Error("inner receive cancelled by teardown"));

  await expectRejection(
    parkedReceive,
    "transport",
    /inner receive cancelled by teardown/,
  );
  await closing;
});

// --- close --------------------------------------------------------------------

test("close latches the wrapper dead and delegates to the inner connection", async () => {
  const [encA, encB] = await makeEncryptedPair();
  await encA.close();

  // The wrapper is dead: a fresh send/receive after a deliberate close is
  // caller misuse ("usage"), never "security" (which is reserved for tampering
  // and must stay distinguishable from a clean shutdown).
  await expectRejection(encA.send({ x: 1 }), "usage", /closed/i);
  await expectRejection(encA.receive(), "usage", /closed/i);

  // Delegation reached the inner transport: the pipe propagated the close, so
  // the peer observes a transport drop rather than hanging.
  await expect(encB.receive()).rejects.toThrow(/peer closed/i);
});

test("close refuses a later send and receive itself, over an inner connection that would accept them", async () => {
  let innerSends = 0;
  let innerReceives = 0;
  const inner: MessageConnection = {
    send: () => {
      innerSends++;
      return Promise.resolve();
    },
    receive: () => {
      innerReceives++;
      return Promise.resolve(new Uint8Array(0));
    },
    close: () => Promise.resolve(),
  };
  const enc = await EncryptedMessageConnection.create(
    inner,
    V1_KEYING,
    "initiator",
  );
  await enc.close();

  const afterSend = await expectRejection(
    enc.send({ x: 1 }),
    "usage",
    /cannot use a closed connection/,
  );
  expect(
    await expectRejection(
      enc.receive(),
      "usage",
      /cannot use a closed connection/,
    ),
  ).toBe(afterSend);
  expect(innerSends).toBe(0);
  expect(innerReceives).toBe(0);
});

test("close() is idempotent", async () => {
  const [encA] = await makeEncryptedPair();
  await encA.close();
  // A second close() must resolve, not throw or double-tear-down the inner.
  await expect(encA.close()).resolves.toBeUndefined();
});

test("a receive parked when close() runs is cancelled with kind closed", async () => {
  const [encA] = await makeEncryptedPair();
  const parked = encA.receive(); // nothing sent -> parks on inner.receive()
  await encA.close();
  // The inner connection cancels the parked receive with "closed"; the
  // decorator exposes it unchanged rather than overwriting it with the
  // "usage" close latch.
  await expectRejection(parked, "closed", /closed/i);
});

test("a security failure tears down the inner transport", async () => {
  const [recv, peer] = await makeInjectable("responder");
  const bytes = await sealRawBytes("initiator", 0, jsonPlaintext({ ok: true }));
  bytes[bytes.length - 1] ^= 0xff; // corrupt the GCM tag
  await peer.send(bytes);
  await expectSecurity(recv.receive(), /authentication tag/i);

  // The decorator latched terminal AND closed its inner connection, so the
  // peer's raw end observes the close rather than a still-open channel.
  await expect(peer.receive()).rejects.toThrow(/peer closed/i);
});

test("close() passes through an unconfirmed-delivery rejection, tearing down once", async () => {
  let closeCalls = 0;
  const innerFailure = new DeliveryUnconfirmedError("last frame not confirmed");
  const inner: MessageConnection = {
    send: () => Promise.resolve(),
    receive: () => new Promise<unknown>(() => {}),
    close: () => {
      closeCalls++;
      return Promise.reject(innerFailure);
    },
  };
  const enc = await EncryptedMessageConnection.create(
    inner,
    V1_KEYING,
    "initiator",
  );
  // A transport that could not confirm delivery says so through close(); a
  // second close() reports the same outcome without a second inner teardown.
  await expect(enc.close()).rejects.toBe(innerFailure);
  await expect(enc.close()).rejects.toBe(innerFailure);
  expect(closeCalls).toBe(1);
});

test("close() resolves when the inner close rejects with anything else", async () => {
  let closeCalls = 0;
  const inner: MessageConnection = {
    send: () => Promise.resolve(),
    receive: () => new Promise<unknown>(() => {}),
    close: () => {
      closeCalls++;
      return Promise.reject(
        new ConnectionError("inner close boom", "transport"),
      );
    },
  };
  const enc = await EncryptedMessageConnection.create(
    inner,
    V1_KEYING,
    "initiator",
  );
  await expect(enc.close()).resolves.toBeUndefined();
  await expect(enc.close()).resolves.toBeUndefined();
  expect(closeCalls).toBe(1);
});

test("an unconfirmed-delivery rejection during a failure teardown is reported by the later close()", async () => {
  const innerFailure = new DeliveryUnconfirmedError("last frame not confirmed");
  let rejectInnerClose: (reason: unknown) => void = () => {};
  const inner: MessageConnection = {
    send: () => Promise.resolve(),
    receive: () => Promise.resolve(new Uint8Array([0xff])),
    close: () =>
      new Promise<void>((_, reject) => {
        rejectInnerClose = reject;
      }),
  };
  const enc = await EncryptedMessageConnection.create(
    inner,
    V1_KEYING,
    "initiator",
  );
  // A malformed frame latches a failure, which starts the inner teardown with
  // no caller awaiting it.
  await expect(enc.receive()).rejects.toBeInstanceOf(ConnectionError);
  rejectInnerClose(innerFailure);
  await expect(enc.close()).rejects.toBe(innerFailure);
});

// --- deriveAeadKey known-answer vector ----------------------------------------

test("deriveAeadKey known-answer vector pins the HKDF info string", async () => {
  // Expected bytes were computed independently with Node's
  // crypto.hkdfSync("sha256", ikm, salt, info, 32) where ikm is the session
  // key, salt is 32 zero bytes, and info is "alcove-aead-v2:<context>". Any
  // accidental change to the prefix, the ":" delimiter, or a context label
  // changes these bytes and trips this test.
  const i2r = await deriveAeadKey(SESSION_KEY, "initiator-to-responder");
  expect(Array.from(i2r)).toEqual([
    68, 67, 58, 27, 11, 188, 25, 110, 139, 219, 151, 164, 166, 153, 188, 78, 70,
    133, 162, 214, 57, 52, 112, 98, 86, 224, 14, 104, 126, 251, 81, 109,
  ]);

  const r2i = await deriveAeadKey(SESSION_KEY, "responder-to-initiator");
  expect(Array.from(r2i)).toEqual([
    203, 173, 80, 156, 206, 211, 11, 141, 218, 68, 192, 214, 189, 150, 121, 71,
    13, 125, 171, 172, 166, 163, 102, 123, 252, 169, 202, 230, 138, 62, 143, 6,
  ]);

  // The two directions must derive distinct keys: identical keys would reuse a
  // nonce across directions (both counters start at 0), which is catastrophic
  // for AES-GCM.
  expect(Array.from(i2r)).not.toEqual(Array.from(r2i));
});

// --- deriveAeadKey / AEAD_CONTEXTS guards -------------------------------------

test("deriveAeadKey derives a stable 32-byte key for each allowed label", async () => {
  const sessionKey = new Uint8Array(32).fill(0x42);
  for (const context of AEAD_CONTEXTS) {
    const k1 = await deriveAeadKey(sessionKey, context);
    const k2 = await deriveAeadKey(sessionKey, context);
    expect(k1).toHaveLength(32);
    expect(k1).toEqual(k2);
  }
});

test("deriveAeadKey differs for different session keys", async () => {
  const k1 = await deriveAeadKey(
    new Uint8Array(32).fill(0x01),
    "initiator-to-responder",
  );
  const k2 = await deriveAeadKey(
    new Uint8Array(32).fill(0x02),
    "initiator-to-responder",
  );
  expect(k1).not.toEqual(k2);
});

test("every AEAD_CONTEXTS label is printable ASCII", () => {
  // The runtime guard's soundness against a non-NFC context rests on every
  // allowed label being ASCII (ASCII has a single NFC form). Enforce it
  // mechanically so a future non-ASCII label fails here at the point of
  // addition. The class is printable, non-space ASCII (U+0021..U+007E) --
  // stricter than "ASCII": it also rejects a stray leading/trailing space or
  // control char that would survive NFC unchanged.
  for (const context of AEAD_CONTEXTS) {
    expect(context).toMatch(/^[\x21-\x7e]+$/);
  }
});

test("AEAD_CONTEXTS is frozen against runtime mutation", () => {
  expect(Object.isFrozen(AEAD_CONTEXTS)).toBe(true);
  // The readonly tuple type has no `push`; cast past it to model an untyped
  // plain-JS caller trying to widen the guard's allowlist at runtime. A frozen
  // array throws on mutation under the strict mode ES modules always run in.
  expect(() =>
    (AEAD_CONTEXTS as unknown as string[]).push("evil-aead"),
  ).toThrow(TypeError);
});

test("deriveAeadKey rejects a context outside the fixed set", async () => {
  const sessionKey = new Uint8Array(32).fill(0x01);
  // An untyped (plain-JS or `as`-cast) caller can bypass the compile-time
  // AeadContext constraint with a free-form, empty, or non-ASCII label; the
  // runtime guard must fail fast rather than silently derive a key the two
  // parties may not agree on.
  for (const bad of [
    "initiator",
    "",
    "responder-to-initiatoŕ",
    "é-to-responder",
  ]) {
    await expect(
      deriveAeadKey(sessionKey, bad as unknown as AeadContext),
    ).rejects.toThrow(/unknown AEAD context/);
  }
});

// --- AEAD encrypt-path wire vector (end-to-end known-answer) -------------------
// Distinct from the deriveAeadKey KAT above (HKDF only): this pins the full
// binary envelope -- version marker, IV, ciphertext, and tag -- for a JSON
// and a binary payload. Expected bytes came from an independent oracle
// (Node's crypto.hkdfSync/createCipheriv, not the decorator's WebCrypto),
// checked in at packages/testkit/vectors/aead-envelope-vectors.json (wire format:
// docs/spec/CHANNEL_SECURITY.md), compared as a literal, never a round-trip.

interface AeadEnvelopeVector {
  name: string;
  role: HandshakeRole;
  sequence: number;
  payloadType: "json" | "binary";
  payloadJson?: unknown;
  payloadHex?: string;
  ivHex: string;
  ciphertextHex: string;
  tagHex: string;
  envelopeHex: string;
}

const aeadVectors = JSON.parse(
  readFileSync(
    new URL(
      "../../testkit/vectors/aead-envelope-vectors.json",
      import.meta.url,
    ),
    {
      encoding: "utf8",
    },
  ),
) as {
  sessionKeyHex: string;
  envelopeVersion: number;
  vectors: AeadEnvelopeVector[];
};

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  // Guard an odd-length string: new Uint8Array(hex.length / 2) truncates a
  // fractional length rather than throwing, so without this a malformed
  // payloadHex would silently drop its last nibble instead of failing loudly.
  if (hex.length % 2 !== 0)
    throw new Error(`fromHex: odd-length hex string (length ${hex.length})`);
  const out = new Uint8Array(hex.length / 2) as Uint8Array<ArrayBuffer>;
  for (let i = 0; i < out.length; i++)
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

// Capture the raw binary envelope the decorator hands to its inner connection.
// The inner connection only records the outbound envelope - nothing decrypts it
// back - so the test asserts against the checked-in literal rather than a
// round-trip.
async function captureEnvelope(
  role: HandshakeRole,
  sequence: number,
  payload: unknown,
): Promise<Uint8Array> {
  let captured: unknown;
  const inner: MessageConnection = {
    send: (d) => {
      captured = d;
      return Promise.resolve();
    },
    receive: () => new Promise<unknown>(() => {}),
    close: () => Promise.resolve(),
  };
  const conn = await EncryptedMessageConnection.create(inner, V1_KEYING, role);
  // Drive the encrypt path at the vector's fixed sequence (the same private-
  // field cast the overflow tests use) so the IV - and therefore the ciphertext
  // and tag - is deterministic.
  (conn as unknown as { sendSeq: number }).sendSeq = sequence;
  await conn.send(payload);
  // A successful send always calls inner.send, so `captured` is set here; guard
  // it anyway so a future regression fails with a clear message rather than an
  // opaque "not a Uint8Array" assertion.
  if (!(captured instanceof Uint8Array))
    throw new Error(
      "captureEnvelope: conn.send resolved without sending a binary envelope",
    );
  return captured;
}

test("the AEAD envelope vector file is present and keyed by SESSION_KEY", () => {
  expect(aeadVectors.vectors.length).toBeGreaterThan(0);
  // The checked-in vectors are derived from this session key; if the two drift
  // apart the recorded bytes no longer describe what the test drives.
  expect(toHex(SESSION_KEY)).toBe(aeadVectors.sessionKeyHex);
  // The recorded version must match the decorator's, or the pinned envelopeHex
  // describes a different format than the one under test.
  expect(aeadVectors.envelopeVersion).toBe(SINGLE_CALL_ENVELOPE_VERSION);
});

test.each(aeadVectors.vectors)(
  "$name: the encrypt path emits the pinned binary envelope",
  async (vector) => {
    let payload: unknown;
    if (vector.payloadType === "binary") {
      if (vector.payloadHex === undefined)
        throw new Error(
          `vector ${vector.name}: binary vector lacks payloadHex`,
        );
      payload = fromHex(vector.payloadHex);
    } else {
      // Symmetric with the binary guard above: a json vector missing payloadJson
      // would otherwise pass undefined to conn.send and fail as an opaque
      // "usage" error rather than naming the malformed vector. `=== undefined`
      // (not a truthiness check) so a legitimate falsy payload still passes.
      if (vector.payloadJson === undefined)
        throw new Error(`vector ${vector.name}: json vector lacks payloadJson`);
      payload = vector.payloadJson;
    }

    const bytes = await captureEnvelope(vector.role, vector.sequence, payload);

    // Primary assertion: the exact serialized envelope, as a fixed literal.
    expect(toHex(bytes)).toBe(vector.envelopeHex);

    // Structural breakdown, so a failure names the field that diverged (version,
    // IV, ciphertext, or tag) rather than only reporting that the blob differs.
    // Layout: version (1) || IV (12) || ciphertext || tag (16).
    expect(bytes[0]).toBe(SINGLE_CALL_ENVELOPE_VERSION);
    const iv = bytes.slice(1, 13);
    const tag = bytes.slice(bytes.length - 16);
    const ciphertext = bytes.slice(13, bytes.length - 16);
    expect(toHex(iv)).toBe(vector.ivHex);
    expect(toHex(ciphertext)).toBe(vector.ciphertextHex);
    expect(toHex(tag)).toBe(vector.tagHex);

    // envelopeHex records the full version || IV || ciphertext || tag for an
    // external reader; pin it to the actual decorator output AND to the
    // concatenation of the component fields, so it cannot silently drift when a
    // vector is edited.
    expect(vector.envelopeHex).toBe(
      toHex(Uint8Array.from([SINGLE_CALL_ENVELOPE_VERSION])) +
        vector.ivHex +
        vector.ciphertextHex +
        vector.tagHex,
    );

    // IV layout: 4 reserved zero bytes, then the 8-byte big-endian sequence.
    expect(toHex(iv.slice(0, IV_SEQ_OFFSET))).toBe("00000000");
    expect(
      new DataView(iv.buffer, iv.byteOffset).getBigUint64(IV_SEQ_OFFSET, false),
    ).toBe(BigInt(vector.sequence));
  },
);

test("setInboundFrameCap reaches the inner transport's read gate", async () => {
  // The inner read gate refuses an over-cap frame before it is read into
  // memory, so the per-exchange cap must arrive there rather than stopping at
  // this layer's own check.
  const [, rawLocal] = createMessagePipe();
  const caps: Array<number | undefined> = [];
  const inner: MessageConnection = {
    send: (data) => rawLocal.send(data),
    receive: (timeoutMs) => rawLocal.receive(timeoutMs),
    close: () => rawLocal.close(),
    setInboundFrameCap: (maxBytes) => caps.push(maxBytes),
  };
  const conn = await EncryptedMessageConnection.create(
    inner,
    V1_KEYING,
    "responder",
  );

  conn.setInboundFrameCap(4096);
  conn.setInboundFrameCap(undefined);

  expect(caps).toEqual([4096, undefined]);
  await conn.close();
});

test("holdInboundQueueBytes reaches the inner connection's queue", async () => {
  const [, rawLocal] = createMessagePipe();
  const held: Array<number | undefined> = [];
  const inner: MessageConnection = {
    send: (data) => rawLocal.send(data),
    receive: (timeoutMs) => rawLocal.receive(timeoutMs),
    close: () => rawLocal.close(),
    holdInboundQueueBytes: (minBytes) => held.push(minBytes),
  };
  const conn = await EncryptedMessageConnection.create(
    inner,
    V1_KEYING,
    "responder",
  );

  conn.holdInboundQueueBytes(4096);
  conn.holdInboundQueueBytes(undefined);

  expect(held).toEqual([4096, undefined]);
  await conn.close();
});

test("setPartnerStepWait reaches the inner connection", async () => {
  const [, rawLocal] = createMessagePipe();
  const waits: Array<number | undefined> = [];
  const inner: MessageConnection = {
    send: (data) => rawLocal.send(data),
    receive: (timeoutMs) => rawLocal.receive(timeoutMs),
    close: () => rawLocal.close(),
    setPartnerStepWait: (waitMs) => waits.push(waitMs),
  };
  const conn = await EncryptedMessageConnection.create(
    inner,
    V1_KEYING,
    "responder",
  );

  conn.setPartnerStepWait(120_000);
  conn.setPartnerStepWait(undefined);

  expect(waits).toEqual([120_000, undefined]);
  await conn.close();
});

test("the still-working members reach the inner connection, and answer nothing over one without them", async () => {
  const [, rawLocal] = createMessagePipe();
  const armed: Array<number | undefined> = [];
  const inner: MessageConnection = {
    send: (data) => rawLocal.send(data),
    receive: (timeoutMs) => rawLocal.receive(timeoutMs),
    close: () => rawLocal.close(),
    exchangesStillWorkingFrames: () => true,
    armPartnerSilenceBound: (ms) => armed.push(ms),
    nextQueuedMessageBytes: () => 46,
  };
  const conn = await EncryptedMessageConnection.create(
    inner,
    V1_KEYING,
    "responder",
  );
  conn.armPartnerSilenceBound(120_000);
  conn.armPartnerSilenceBound(undefined);
  expect(armed).toEqual([120_000, undefined]);
  expect(conn.exchangesStillWorkingFrames()).toBe(true);
  expect(conn.nextQueuedMessageBytes()).toBe(46);
  await conn.close();

  const [, plainLocal] = createMessagePipe();
  const plain = await EncryptedMessageConnection.create(
    {
      send: (data) => plainLocal.send(data),
      receive: (timeoutMs) => plainLocal.receive(timeoutMs),
      close: () => plainLocal.close(),
    },
    V1_KEYING,
    "responder",
  );
  expect(() => plain.armPartnerSilenceBound(120_000)).not.toThrow();
  expect(plain.exchangesStillWorkingFrames()).toBe(false);
  expect(plain.nextQueuedMessageBytes()).toBeUndefined();
  await plain.close();
});

test("under a cap above the AEAD's limit, the length check admits the largest version-1 envelope and refuses one byte more", async () => {
  // An envelope of about 2 GiB cannot be allocated here, so a 64-byte one
  // reports the length under test. Its version byte is wrong, so an envelope
  // the length check admits is refused by the version check instead.
  const largestEnvelope = MAX_AEAD_FRAME_BYTES + AEAD_ENVELOPE_OVERHEAD_BYTES;
  const statingLength = (length: number) => {
    const bytes = new Uint8Array(64).fill(0x63) as Uint8Array<ArrayBuffer>;
    Object.defineProperty(bytes, "length", { value: length });
    statedLengthViews.add(bytes);
    return bytes;
  };
  for (const [length, refusal] of [
    [largestEnvelope, /unsupported envelope version 99/],
    [largestEnvelope + 1, /exceeds the maximum frame size/],
  ] as const) {
    const [recv, peer] = await makeInjectable("responder");
    recv.setInboundFrameCap(5 * 2 ** 30);
    await peer.send(statingLength(length));
    await expectSecurity(recv.receive(), refusal);
  }
});

test("the inner transport's overhead is charged on the frame with this layer's envelope added", async () => {
  const [, rawLocal] = createMessagePipe();
  const charged: number[] = [];
  const inner: MessageConnection = {
    send: (data) => rawLocal.send(data),
    receive: (timeoutMs) => rawLocal.receive(timeoutMs),
    close: () => rawLocal.close(),
    outboundFrameOverheadBytes: (frameBytes) => {
      charged.push(frameBytes);
      return 7;
    },
  };
  const conn = await EncryptedMessageConnection.create(
    inner,
    V1_KEYING,
    "initiator",
  );
  expect(conn.outboundFrameOverheadBytes(1000)).toBe(
    AEAD_ENVELOPE_OVERHEAD_BYTES + 7,
  );
  expect(charged).toEqual([1000 + AEAD_ENVELOPE_OVERHEAD_BYTES]);
  await conn.close();
});

test("the envelope a binary payload is sent in is the payload plus the stated overhead", async () => {
  const [rawPeer, rawLocal] = createMessagePipe();
  const conn = await EncryptedMessageConnection.create(
    rawLocal,
    V1_KEYING,
    "initiator",
  );
  for (const length of [0, 1, 1000]) {
    await conn.send(new Uint8Array(length));
    const envelope = (await rawPeer.receive()) as Uint8Array;
    expect(envelope.byteLength - length).toBe(AEAD_ENVELOPE_OVERHEAD_BYTES);
  }
  expect(conn.outboundFrameOverheadBytes(1000)).toBe(
    AEAD_ENVELOPE_OVERHEAD_BYTES,
  );
  await conn.close();
  await rawPeer.close();
});

test("the outbound frame bound and the ceiling on a partner's set are forwarded, and a nested wrapper's overhead adds up", async () => {
  const [, rawLocal] = createMessagePipe();
  const inner: MessageConnection = {
    send: (data) => rawLocal.send(data),
    receive: (timeoutMs) => rawLocal.receive(timeoutMs),
    close: () => rawLocal.close(),
    outboundWebRtcFrameBound: () => 4096,
    inboundPsiSetElementCeiling: () => 77,
  };
  const once = await EncryptedMessageConnection.create(
    inner,
    V1_KEYING,
    "initiator",
  );
  const twice = await EncryptedMessageConnection.create(
    once,
    V1_KEYING,
    "initiator",
  );
  expect(once.outboundWebRtcFrameBound()).toBe(4096);
  expect(twice.outboundWebRtcFrameBound()).toBe(4096);
  expect(twice.inboundPsiSetElementCeiling()).toBe(77);
  expect(twice.outboundFrameOverheadBytes(1000)).toBe(
    2 * AEAD_ENVELOPE_OVERHEAD_BYTES,
  );
  await twice.close();
});

test("markAllSentRead is forwarded to the inner transport", async () => {
  const [, rawLocal] = createMessagePipe();
  const markAllSentRead = vi.fn();
  const conn = await EncryptedMessageConnection.create(
    {
      send: (data) => rawLocal.send(data),
      receive: (timeoutMs) => rawLocal.receive(timeoutMs),
      close: () => rawLocal.close(),
      markAllSentRead,
    },
    V1_KEYING,
    "initiator",
  );
  conn.markAllSentRead();
  expect(markAllSentRead).toHaveBeenCalledOnce();
  await conn.close();
});

describe("failedSendMayHaveArrived", () => {
  async function overFailingSend(mayHaveArrived: boolean | undefined) {
    const inner: MessageConnection = {
      send: () => Promise.reject(new ConnectionError("dropped", "transport")),
      receive: () => new Promise(() => {}),
      close: () => Promise.resolve(),
      ...(mayHaveArrived !== undefined && {
        failedSendMayHaveArrived: () => mayHaveArrived,
      }),
    };
    return EncryptedMessageConnection.create(inner, V1_KEYING, "initiator");
  }

  test.each([
    [true, true],
    [false, false],
    [undefined, true],
  ])(
    "is %s on the inner connection and %s here once the inner send failed",
    async (inner, here) => {
      const conn = await overFailingSend(inner);
      expect(conn.failedSendMayHaveArrived()).toBe(false);
      await conn.send({ n: 1 }).catch(() => {});
      expect(conn.failedSendMayHaveArrived()).toBe(here);
    },
  );

  test("is false for a send refused with the failure of an earlier one", async () => {
    const conn = await overFailingSend(true);
    const first = await conn.send({ n: 1 }).catch((e: unknown) => e);
    await expect(conn.send({ n: 2 })).rejects.toBe(first);
    expect(conn.failedSendMayHaveArrived()).toBe(false);
  });
});

describe("over an inner transport that implements none of the optional members", () => {
  async function wrapPlain() {
    const [, rawLocal] = createMessagePipe();
    const plain: MessageConnection = {
      send: (data) => rawLocal.send(data),
      receive: (timeoutMs) => rawLocal.receive(timeoutMs),
      close: () => rawLocal.close(),
    };
    return EncryptedMessageConnection.create(plain, V1_KEYING, "initiator");
  }

  test("setInboundFrameCap does not throw", async () => {
    const conn = await wrapPlain();
    expect(() => conn.setInboundFrameCap(4096)).not.toThrow();
    expect(() => conn.setInboundFrameCap(undefined)).not.toThrow();
    await conn.close();
  });

  test("holdInboundQueueBytes, markLastSentUnread and markAllSentRead do not throw", async () => {
    const conn = await wrapPlain();
    expect(() => conn.holdInboundQueueBytes(4096)).not.toThrow();
    expect(() => conn.markLastSentUnread()).not.toThrow();
    expect(() => conn.markAllSentRead()).not.toThrow();
    await conn.close();
  });

  test("setPartnerStepWait does not throw", async () => {
    const conn = await wrapPlain();
    expect(() => conn.setPartnerStepWait(120_000)).not.toThrow();
    expect(() => conn.setPartnerStepWait(undefined)).not.toThrow();
    await conn.close();
  });

  test("inboundPollIntervalMs and partnerReadWaitMs report no time", async () => {
    const conn = await wrapPlain();
    expect(conn.inboundPollIntervalMs()).toBeUndefined();
    expect(conn.partnerReadWaitMs()).toBeUndefined();
    await conn.close();
  });

  test.each([
    "outboundWebRtcFrameBound",
    "outboundFileSyncFrameBound",
    "inboundPsiSetElementCeiling",
  ] as const)("%s reports no bound", async (method) => {
    const conn = await wrapPlain();
    expect(conn[method]()).toBeUndefined();
    await conn.close();
  });
});

// The transport cannot read the frame inside an envelope, so the envelope itself
// is what it asks about.
test.each([
  {
    name: "a partner abort",
    frame: decisionOnlyAbortFrame([LOCAL_FAULT_ABORT_REASON]),
  },
  { name: "a key exchange abort", frame: { kexMsg: "abort" } },
])(
  "the envelope of $name is recognized as ending the run",
  async ({ frame }) => {
    const envelope = await captureEnvelope("initiator", 0, frame);
    expect(isRunEndFrame(envelope)).toBe(true);
  },
);

test.each([
  { name: "a JSON frame", frame: { status: "completed" } },
  { name: "a binary frame", frame: new Uint8Array([1, 2, 3]) },
])(
  "the envelope of $name is not recognized as ending the run",
  async ({ frame }) => {
    const envelope = await captureEnvelope("initiator", 0, frame);
    expect(isRunEndFrame(envelope)).toBe(false);
  },
);

describe("over a file-sync connection", () => {
  async function wrapFileSync() {
    const { connA } = makeRendezvousPair(
      "00000000-0000-4000-8000-000000000001",
      {},
      "ffffffff-ffff-4fff-bfff-ffffffffffff",
      {},
      { pollingFrequency: 37 },
    );
    const markLastSentUnread = vi.spyOn(connA, "markLastSentUnread");
    const conn: MessageConnection = await EncryptedMessageConnection.create(
      fromEventConnection(connA),
      V1_KEYING,
      "initiator",
    );
    return { conn, markLastSentUnread };
  }

  test("the transport's inbound poll interval and the partner's read wait are read through the wrapper", async () => {
    const { conn } = await wrapFileSync();
    expect(conn.inboundPollIntervalMs?.()).toBe(37);
    expect(conn.partnerReadWaitMs?.()).toBe(60_000);
    await conn.close();
  });

  test("marking the last frame sent as unread reaches the transport", async () => {
    const { conn, markLastSentUnread } = await wrapFileSync();
    conn.markLastSentUnread?.();
    expect(markLastSentUnread).toHaveBeenCalledOnce();
    await conn.close();
  });
});
