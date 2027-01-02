import { unpack } from "peerjs-js-binarypack";
import { expect, test } from "vitest";

import { ConnectionError } from "@alcove/errors/errors";
import { KEX_MESSAGE_MAX_BYTES } from "@alcove/connection/frameSize";
import {
  MAX_CHUNKS_PER_REASSEMBLY,
  MAX_CONCURRENT_REASSEMBLIES,
  MAX_WEBRTC_FRAME_BYTES,
  MAX_WEBRTC_REASSEMBLY_DEPTH,
  MAX_WEBRTC_STRING_BYTES,
  MIN_CHUNK_RESIDENT_BYTES,
} from "@alcove/connection/binaryPackBounds";
import {
  PEERJS_CHUNK_MTU,
  PeerJsFrameEncoder,
  chunkPacked,
  packCloseSentinel,
  packValue,
  toFrameBytes,
} from "../src/peerjsWire.ts";
import {
  BoundedInboundFrames,
  boundedInboundFramesWithBounds,
} from "../src/webrtcInboundBounds.ts";

/** One chunk envelope, built directly so a test can choose every field. */
function chunk(
  messageId: number,
  index: number,
  total: number,
  payload: Uint8Array,
): Uint8Array {
  return packValue({ __peerData: messageId, n: index, data: payload, total });
}

/** Re-tag an encoded chunk envelope under a different message id. */
function retag(datagram: Uint8Array, messageId: number): Uint8Array {
  const envelope = unpack(datagram as unknown as ArrayBuffer) as {
    n: number;
    total: number;
    data: unknown;
  };
  return chunk(
    messageId,
    envelope.n,
    envelope.total,
    toFrameBytes(envelope.data),
  );
}

/** The kind and message of the ConnectionError `run` is expected to throw. */
function refusal(run: () => unknown): { kind: string; message: string } {
  try {
    run();
  } catch (err) {
    expect(err).toBeInstanceOf(ConnectionError);
    const error = err as ConnectionError;
    return { kind: error.kind, message: error.message };
  }
  throw new Error("expected a refusal");
}

// --- the happy path ---------------------------------------------------------

test("an unchunked frame is delivered whole, with the datagram's length", () => {
  const bounds = new BoundedInboundFrames();
  const [only] = new PeerJsFrameEncoder().encode({ step: 1, ok: true });
  expect(bounds.accept(only)).toEqual({
    kind: "frame",
    value: { step: 1, ok: true },
    receivedBytes: only.byteLength,
  });
});

test("a chunked frame is pending until its last slice, then delivered", () => {
  const bounds = new BoundedInboundFrames();
  const datagrams = new PeerJsFrameEncoder().encode(
    new Uint8Array(PEERJS_CHUNK_MTU * 3),
  );
  expect(datagrams.length).toBeGreaterThan(2);
  for (const datagram of datagrams.slice(0, -1)) {
    expect(bounds.accept(datagram)).toEqual({ kind: "pending" });
  }
  expect(bounds.accept(datagrams[datagrams.length - 1]).kind).toBe("frame");
  expect(bounds.retainedBytes()).toBe(0);
});

test("a reassembled frame has the bytes the sender packed, and their length", () => {
  const bounds = new BoundedInboundFrames();
  const body = new Uint8Array(PEERJS_CHUNK_MTU * 2 + 7);
  for (let i = 0; i < body.length; i += 1) body[i] = i % 251;
  let outcome = { kind: "pending" } as ReturnType<
    BoundedInboundFrames["accept"]
  >;
  for (const datagram of new PeerJsFrameEncoder().encode(body)) {
    outcome = bounds.accept(datagram);
  }
  expect(outcome.kind).toBe("frame");
  const { value, receivedBytes } = outcome as {
    kind: "frame";
    value: unknown;
    receivedBytes: number;
  };
  expect(receivedBytes).toBe(packValue(body).byteLength);
  expect(Buffer.from(toFrameBytes(value)).equals(Buffer.from(body))).toBe(true);
});

test("the close sentinel is reported, not delivered as a frame", () => {
  const bounds = new BoundedInboundFrames();
  expect(bounds.accept(packCloseSentinel())).toEqual({ kind: "close" });
});

test("two frames interleaved on the wire each reassemble to their own value", () => {
  const bounds = new BoundedInboundFrames();
  const a = new PeerJsFrameEncoder().encode(
    new Uint8Array(PEERJS_CHUNK_MTU + 1).fill(1),
  );
  // Distinct encoders both start at message id 1, so re-tag the second frame.
  const b = new PeerJsFrameEncoder()
    .encode(new Uint8Array(PEERJS_CHUNK_MTU + 1).fill(2))
    .map((datagram) => retag(datagram, 2));
  const firstByte = (outcome: ReturnType<BoundedInboundFrames["accept"]>) =>
    outcome.kind === "frame" ? toFrameBytes(outcome.value)[0] : outcome.kind;
  expect(bounds.accept(a[0])).toEqual({ kind: "pending" });
  expect(bounds.accept(b[0])).toEqual({ kind: "pending" });
  expect(firstByte(bounds.accept(a[1]))).toBe(1);
  expect(firstByte(bounds.accept(b[1]))).toBe(2);
  expect(bounds.retainedBytes()).toBe(0);
});

// --- the bounds -------------------------------------------------------------

test("a datagram over the wire-byte cap is refused before it is unpacked", () => {
  const bounds = boundedInboundFramesWithBounds({ maxFrameBytes: 512 });
  const { kind, message } = refusal(() => bounds.accept(new Uint8Array(513)));
  expect(kind).toBe("protocol");
  expect(message).toContain("512-byte size limit");
});

test("a structure-amplifying frame is refused before unpack allocates", () => {
  // An array32 header declaring 2^32-1 elements from five wire bytes: no byte
  // follows it to back one, so the pre-scan refuses it before `unpack` reserves
  // the store.
  const bomb = new Uint8Array([0xdd, 0xff, 0xff, 0xff, 0xff]);
  const bounds = new BoundedInboundFrames();
  const { kind, message } = refusal(() => bounds.accept(bomb));
  expect(kind).toBe("protocol");
  expect(message).toContain(
    "declares a container with more elements than the bytes behind it can encode",
  );
});

test("a nested frame that re-reserves its own bytes is refused the same way", () => {
  // Two array32 levels declaring 1,024 children each over the 1,024 one-byte
  // values behind them: each level satisfies the byte-backed rule and `unpack`
  // reserves the width twice, so the cumulative element rule is what refuses it.
  const width = 1024;
  const chain = new Uint8Array(10 + width).fill(0x01);
  for (const offset of [0, 5]) {
    chain.set([0xdd, 0x00, 0x00, width >>> 8, width & 0xff], offset);
  }
  const bounds = new BoundedInboundFrames();
  const { kind, message } = refusal(() => bounds.accept(chain));
  expect(kind).toBe("protocol");
  expect(message).toBe(
    "inbound WebRTC frame declares more elements across the whole frame than its bytes can encode",
  );
});

test("a reassembly declaring more chunks than the cap is refused up front", () => {
  const bounds = boundedInboundFramesWithBounds({ maxChunks: 4 });
  expect(
    refusal(() => bounds.accept(chunk(1, 0, 5, new Uint8Array(8)))).message,
  ).toContain("4-chunk reassembly limit");
});

test("a repeated chunk ordinal is refused before it is charged", () => {
  const bounds = boundedInboundFramesWithBounds({
    maxFrameBytes: MIN_CHUNK_RESIDENT_BYTES,
  });
  const repeated = chunk(1, 0, 3, new Uint8Array(8));
  expect(bounds.accept(repeated)).toEqual({ kind: "pending" });
  // The byte cap is spent by the first chunk, so a refusal naming the chunk
  // stream rather than the size limit shows the repeat is refused ahead of the
  // byte charge.
  const { kind, message } = refusal(() => bounds.accept(repeated));
  expect(kind).toBe("protocol");
  expect(message).toBe(
    "the peer sent an invalid WebRTC chunk stream: a chunk index repeats one already sent",
  );
});

test("a chunk flood is bounded by retained bytes, each chunk charged a floor", () => {
  // A one-byte slice still costs a retained view, so the byte cap charges the
  // resident floor rather than the payload; otherwise a tiny-chunk flood would
  // stay far under the cap while exhausting memory.
  const bounds = boundedInboundFramesWithBounds({
    maxFrameBytes: MIN_CHUNK_RESIDENT_BYTES * 4,
    maxChunks: 1_000,
  });
  for (let n = 0; n < 4; n += 1) {
    expect(bounds.accept(chunk(1, n, 1_000, new Uint8Array(1))).kind).toBe(
      "pending",
    );
  }
  expect(
    refusal(() => bounds.accept(chunk(1, 4, 1_000, new Uint8Array(1)))).message,
  ).toContain("size limit");
});

test("past the concurrency cap the oldest partial is evicted, silently", () => {
  const bounds = boundedInboundFramesWithBounds({
    maxConcurrentReassemblies: 2,
  });
  const slice = new Uint8Array(16);
  expect(bounds.accept(chunk(1, 0, 2, slice))).toEqual({ kind: "pending" });
  expect(bounds.accept(chunk(2, 0, 2, slice))).toEqual({ kind: "pending" });
  // A third id evicts id 1 rather than failing the connection: the lockstep
  // protocol never has a legitimate second partial, so eviction only ever drops
  // adversarial data.
  expect(bounds.accept(chunk(3, 0, 2, slice))).toEqual({ kind: "pending" });
  // id 1's first slice is gone, so its second slice starts a fresh reassembly
  // instead of completing one.
  expect(bounds.accept(chunk(1, 1, 2, slice))).toEqual({ kind: "pending" });
});

test("chunks that declare two different totals are refused", () => {
  const bounds = new BoundedInboundFrames();
  expect(bounds.accept(chunk(1, 0, 3, new Uint8Array(4)))).toEqual({
    kind: "pending",
  });
  expect(
    refusal(() => bounds.accept(chunk(1, 1, 4, new Uint8Array(4)))).message,
  ).toContain("two different chunk counts");
});

test("chunks that reassemble into another envelope are refused", () => {
  // PeerJS re-enters its own dispatch on the assembled bytes; a legitimate
  // sender never produces a nested envelope, so nesting is a protocol error
  // rather than a recursion this side follows.
  const inner = packCloseSentinel();
  const half = Math.ceil(inner.byteLength / 2);
  const bounds = new BoundedInboundFrames();
  expect(bounds.accept(chunk(1, 0, 2, inner.subarray(0, half)))).toEqual({
    kind: "pending",
  });
  expect(
    refusal(() => bounds.accept(chunk(1, 1, 2, inner.subarray(half)))).message,
  ).toContain("another envelope");
});

/** The slot list of each frame `bounds` has in flight, by message id. */
function slotLists(
  bounds: BoundedInboundFrames,
): Map<number, { parts: Array<Uint8Array | undefined> }> {
  return (
    bounds as unknown as {
      inFlight: Map<number, { parts: Array<Uint8Array | undefined> }>;
    }
  ).inFlight;
}

test("a new message's slot list grows with the chunks received, whatever count is declared", () => {
  const bounds = new BoundedInboundFrames();
  // The slice starts a binary value, so the declared count is admitted.
  const first = new Uint8Array([0xdb]);
  for (const [messageId, total] of [
    [1, 2],
    [2, MAX_CHUNKS_PER_REASSEMBLY],
  ]) {
    expect(bounds.accept(chunk(messageId, 0, total, first))).toEqual({
      kind: "pending",
    });
    expect(slotLists(bounds).get(messageId)?.parts).toHaveLength(1);
  }
});

test.each([
  ["last index first", [5, 4, 3, 2, 1, 0]],
  ["with the last index ahead of the rest", [5, 0, 1, 2, 3, 4]],
  ["at scattered indexes", [3, 5, 0, 4, 1, 2]],
])(
  "chunks arriving %s stay pending until every one is in, then join in index order",
  (_label, order) => {
    const body = Uint8Array.from({ length: 60 }, (_, i) => i);
    const packed = packValue(body);
    const datagrams = chunkPacked(packed, 1, Math.ceil(packed.byteLength / 6));
    expect(datagrams).toHaveLength(6);

    const bounds = new BoundedInboundFrames();
    for (const index of order.slice(0, -1))
      expect(bounds.accept(datagrams[index])).toEqual({ kind: "pending" });
    expect(bounds.retainedBytes()).toBe(5 * MIN_CHUNK_RESIDENT_BYTES);

    const outcome = bounds.accept(datagrams[order[5]]);
    expect(outcome).toMatchObject({
      kind: "frame",
      receivedBytes: packed.byteLength,
    });
    expect(
      Array.from(toFrameBytes((outcome as { value: unknown }).value)),
    ).toEqual(Array.from(body));
    expect(bounds.retainedBytes()).toBe(0);
  },
);

test("evicting a partial that received only its last index releases its charge", () => {
  const bounds = boundedInboundFramesWithBounds({
    maxConcurrentReassemblies: 1,
  });
  for (const messageId of [1, 2]) {
    expect(
      bounds.accept(
        chunk(
          messageId,
          MAX_CHUNKS_PER_REASSEMBLY - 1,
          MAX_CHUNKS_PER_REASSEMBLY,
          new Uint8Array(1),
        ),
      ),
    ).toEqual({ kind: "pending" });
    expect(bounds.retainedBytes()).toBe(MIN_CHUNK_RESIDENT_BYTES);
  }
});

test("a retained chunk from a Buffer datagram holds only its own bytes", () => {
  // werift delivers a datagram as a Node Buffer cut from a larger allocation,
  // and a Buffer's slice is a view over that allocation, not a copy.
  const datagram = chunk(7, 0, 2, new Uint8Array(1).fill(9));
  const slab = Buffer.alloc(65_536 + datagram.byteLength);
  const delivered = slab.subarray(4096, 4096 + datagram.byteLength);
  delivered.set(datagram);

  const bounds = new BoundedInboundFrames();
  expect(bounds.accept(toFrameBytes(delivered))).toEqual({ kind: "pending" });
  const retained = slotLists(bounds).get(7)?.parts[0];
  expect(Array.from(retained ?? [])).toEqual([9]);
  expect(retained?.buffer.byteLength).toBe(retained?.byteLength);
});

test("a datagram decoding to an object that inherits from a byte slice is refused", () => {
  const impostor = Object.defineProperty({}, "__proto__", {
    value: new Uint8Array(4),
    enumerable: true,
    writable: true,
    configurable: true,
  });
  const { kind, message } = refusal(() =>
    new BoundedInboundFrames().accept(packValue(impostor)),
  );
  expect(kind).toBe("protocol");
  expect(message).toContain("inherits from binary data");
});

// --- binary frames only, once the encryption layer requires them ------------

/** A reassembler that requires binary frames. */
function binaryOnly(): BoundedInboundFrames {
  const bounds = new BoundedInboundFrames();
  bounds.requireBinaryFrames();
  return bounds;
}

test("once binary frames are required, a binary frame is delivered whole and in chunks", () => {
  const small = new Uint8Array(64).fill(3);
  const [only] = new PeerJsFrameEncoder().encode(small);
  const whole = binaryOnly().accept(only);
  expect(whole.kind).toBe("frame");

  const bounds = binaryOnly();
  const datagrams = new PeerJsFrameEncoder().encode(
    new Uint8Array(PEERJS_CHUNK_MTU * 3).fill(5),
  );
  expect(datagrams.length).toBeGreaterThan(2);
  for (const datagram of datagrams.slice(0, -1))
    expect(bounds.accept(datagram)).toEqual({ kind: "pending" });
  const last = bounds.accept(datagrams[datagrams.length - 1]);
  expect(last.kind).toBe("frame");
  expect(toFrameBytes((last as { value: unknown }).value).byteLength).toBe(
    PEERJS_CHUNK_MTU * 3,
  );
});

test("once binary frames are required, the close sentinel is still read", () => {
  expect(binaryOnly().accept(packCloseSentinel())).toEqual({ kind: "close" });
});

test.each([
  ["a map", { kexMsg: "1", hello: "x" }],
  ["an array of one-byte values", Array.from({ length: 64 }, () => 1)],
  ["a string", "hello"],
  ["a number", 7],
  [
    "a map of the chunk envelope's keys with no message id",
    { n: 0, data: new Uint8Array(4), total: 2, __peerData: 0 },
  ],
])(
  "once binary frames are required, %s is refused as a security failure",
  (_label, value) => {
    const { kind, message } = refusal(() =>
      binaryOnly().accept(packValue(value)),
    );
    expect(kind).toBe("security");
    expect(message).toContain("not binary");
  },
);

test("once binary frames are required, a chunk envelope with a key beyond the envelope's is refused before it is decoded", () => {
  const datagram = packValue({
    __peerData: 1,
    n: 0,
    data: new Uint8Array(4),
    total: 2,
    extra: Array.from({ length: 64 }, () => 1),
  });
  expect(refusal(() => binaryOnly().accept(datagram)).kind).toBe("security");
});

test("once binary frames are required, chunks that reassemble into a structure are refused before it is decoded", () => {
  const bounds = binaryOnly();
  const datagrams = new PeerJsFrameEncoder().encode(
    Array.from({ length: PEERJS_CHUNK_MTU * 2 }, () => 1),
  );
  expect(datagrams.length).toBeGreaterThan(1);
  for (const datagram of datagrams.slice(0, -1))
    expect(bounds.accept(datagram)).toEqual({ kind: "pending" });
  const { kind } = refusal(() =>
    bounds.accept(datagrams[datagrams.length - 1]),
  );
  expect(kind).toBe("security");
});

test("before binary frames are required, a structure is delivered", () => {
  expect(
    new BoundedInboundFrames().accept(packValue({ kexMsg: "1" })).kind,
  ).toBe("frame");
});

// --- the key-exchange message size, before binary frames are required -------

/** A packed array of one-byte values `bytes` long: a three-byte header and
 * its values. */
function structureOf(bytes: number): Uint8Array {
  const packed = packValue(Array.from({ length: bytes - 3 }, () => 1));
  expect(packed.byteLength).toBe(bytes);
  return packed;
}

const OVER_KEY_EXCHANGE_SIZE = {
  kind: "protocol",
  message: `inbound WebRTC frame that is not binary exceeds the ${KEX_MESSAGE_MAX_BYTES}-byte limit before the channel is encrypted`,
};

test("before binary frames are required, a structure of the key-exchange message size is delivered and one a byte larger is refused", () => {
  const atSize = structureOf(KEX_MESSAGE_MAX_BYTES);
  expect(new BoundedInboundFrames().accept(atSize).kind).toBe("frame");
  expect(
    refusal(() =>
      new BoundedInboundFrames().accept(structureOf(KEX_MESSAGE_MAX_BYTES + 1)),
    ),
  ).toEqual(OVER_KEY_EXCHANGE_SIZE);
});

test("before binary frames are required, a chunk envelope with id 0 is delivered at the key-exchange message size and refused a byte over it", () => {
  const withIdZero = (bytes: number): Uint8Array => {
    const envelopeBytes =
      chunk(0, 0, 1, new Uint8Array(1024)).byteLength - 1024;
    const datagram = chunk(0, 0, 1, new Uint8Array(bytes - envelopeBytes));
    expect(datagram.byteLength).toBe(bytes);
    return datagram;
  };
  expect(
    new BoundedInboundFrames().accept(withIdZero(KEX_MESSAGE_MAX_BYTES)).kind,
  ).toBe("frame");
  expect(
    refusal(() =>
      new BoundedInboundFrames().accept(withIdZero(KEX_MESSAGE_MAX_BYTES + 1)),
    ),
  ).toEqual(OVER_KEY_EXCHANGE_SIZE);
});

test("before binary frames are required, a chunked structure of the key-exchange message size is delivered", () => {
  const bounds = new BoundedInboundFrames();
  const datagrams = chunkPacked(structureOf(KEX_MESSAGE_MAX_BYTES), 1, 1024);
  expect(datagrams.length).toBeGreaterThan(2);
  for (const datagram of datagrams.slice(0, -1))
    expect(bounds.accept(datagram)).toEqual({ kind: "pending" });
  expect(bounds.accept(datagrams[datagrams.length - 1]).kind).toBe("frame");
});

test("before binary frames are required, a chunked structure a byte over the key-exchange message size is refused before its last chunk", () => {
  const bounds = new BoundedInboundFrames();
  const datagrams = chunkPacked(
    structureOf(KEX_MESSAGE_MAX_BYTES + 1),
    1,
    1024,
  );
  expect(datagrams.length).toBe(5);
  for (const datagram of datagrams.slice(0, 3))
    expect(bounds.accept(datagram)).toEqual({ kind: "pending" });
  expect(refusal(() => bounds.accept(datagrams[3]))).toEqual(
    OVER_KEY_EXCHANGE_SIZE,
  );
});

test("before binary frames are required, a structure chunked at the PeerJS MTU is refused on its first chunk", () => {
  const datagrams = chunkPacked(structureOf(PEERJS_CHUNK_MTU * 3), 1);
  expect(
    refusal(() => new BoundedInboundFrames().accept(datagrams[0])),
  ).toEqual(OVER_KEY_EXCHANGE_SIZE);
});

test("before binary frames are required, a chunk count no frame of the key-exchange message size could fill is refused on the first chunk", () => {
  const slice = new Uint8Array([0x81]);
  const atSize = chunk(1, 0, KEX_MESSAGE_MAX_BYTES, slice);
  expect(new BoundedInboundFrames().accept(atSize)).toEqual({
    kind: "pending",
  });
  expect(
    refusal(() =>
      new BoundedInboundFrames().accept(
        chunk(1, 0, KEX_MESSAGE_MAX_BYTES + 1, slice),
      ),
    ),
  ).toEqual(OVER_KEY_EXCHANGE_SIZE);
});

test("before binary frames are required, an oversized structure whose first slice arrives last is refused when it arrives", () => {
  const bounds = new BoundedInboundFrames();
  const [first, ...rest] = chunkPacked(structureOf(PEERJS_CHUNK_MTU * 3), 1);
  for (const datagram of rest.slice(0, -1))
    expect(bounds.accept(datagram)).toEqual({ kind: "pending" });
  expect(refusal(() => bounds.accept(first))).toEqual(OVER_KEY_EXCHANGE_SIZE);
});

test("before binary frames are required, a binary frame whose first slice arrives last is delivered", () => {
  const bounds = new BoundedInboundFrames();
  const [first, ...rest] = chunkPacked(
    packValue(new Uint8Array(PEERJS_CHUNK_MTU * 3).fill(4)),
    1,
  );
  for (const datagram of rest)
    expect(bounds.accept(datagram)).toEqual({ kind: "pending" });
  expect(bounds.accept(first).kind).toBe("frame");
});

test("an empty chunk slice is refused as an empty chunk payload", () => {
  expect(
    refusal(() =>
      new BoundedInboundFrames().accept(chunk(1, 0, 2, new Uint8Array(0))),
    ),
  ).toEqual({
    kind: "protocol",
    message:
      "the peer sent a malformed WebRTC frame: its chunk payload is empty",
  });
});

test("before binary frames are required, the key-exchange message size refuses a frame before the structural scan", () => {
  // An array32 declaring more elements than the bytes behind it: the scan
  // would refuse it for that, so this refusal shows the size came first.
  const frame = new Uint8Array(KEX_MESSAGE_MAX_BYTES + 1).fill(0x01);
  frame.set([0xdd, 0xff, 0xff, 0xff, 0xff]);
  expect(refusal(() => new BoundedInboundFrames().accept(frame))).toEqual(
    OVER_KEY_EXCHANGE_SIZE,
  );
});

test("before binary frames are required, a binary frame is delivered up to the wire-byte cap, whole and in chunks", () => {
  const maxFrameBytes = 1 << 20;
  const atCap = packValue(new Uint8Array(maxFrameBytes - 5).fill(4));
  expect(atCap.byteLength).toBe(maxFrameBytes);
  const whole = boundedInboundFramesWithBounds({ maxFrameBytes }).accept(atCap);
  expect(whole).toMatchObject({ kind: "frame", receivedBytes: maxFrameBytes });

  const bounds = boundedInboundFramesWithBounds({ maxFrameBytes });
  const datagrams = chunkPacked(
    packValue(new Uint8Array(PEERJS_CHUNK_MTU * 3).fill(4)),
    1,
  );
  expect(datagrams.length).toBeGreaterThan(2);
  for (const datagram of datagrams.slice(0, -1))
    expect(bounds.accept(datagram)).toEqual({ kind: "pending" });
  expect(bounds.accept(datagrams[datagrams.length - 1]).kind).toBe("frame");
});

test("a refusal has the limit and no peer-supplied bytes", () => {
  const marker = "PEER-CHOSEN-MARKER";
  const bounds = boundedInboundFramesWithBounds({ maxFrameBytes: 8 });
  expect(
    refusal(() => bounds.accept(packValue({ marker }))).message,
  ).not.toContain(marker);
});

// --- the defaults are the shared constants, not a per-transport re-derivation -

test("the main entry's reassembler takes no limit and enforces the spec's", () => {
  expect(BoundedInboundFrames.length).toBe(0);
  expect(new BoundedInboundFrames().limits).toEqual({
    maxFrameBytes: MAX_WEBRTC_FRAME_BYTES,
    maxConcurrentReassemblies: MAX_CONCURRENT_REASSEMBLIES,
    maxReassemblyDepth: MAX_WEBRTC_REASSEMBLY_DEPTH,
    maxChunks: MAX_CHUNKS_PER_REASSEMBLY,
    minChunkResidentBytes: MIN_CHUNK_RESIDENT_BYTES,
    maxStringBytes: MAX_WEBRTC_STRING_BYTES,
    maxNonBinaryFrameBytes: KEX_MESSAGE_MAX_BYTES,
  });
});

test("a lowered limit leaves the others at the spec's", () => {
  const bounds = boundedInboundFramesWithBounds({ maxChunks: 4 });
  expect(bounds).toBeInstanceOf(BoundedInboundFrames);
  expect(bounds.limits).toEqual({
    ...new BoundedInboundFrames().limits,
    maxChunks: 4,
  });
});

test("an undefined override keeps the spec's limit and still refuses", () => {
  const bounds = boundedInboundFramesWithBounds({
    maxFrameBytes: undefined,
    maxChunks: undefined,
  });
  expect(bounds.limits).toEqual(new BoundedInboundFrames().limits);
  expect(
    refusal(() => bounds.accept(new Uint8Array(MAX_WEBRTC_FRAME_BYTES + 1)))
      .message,
  ).toContain(`${MAX_WEBRTC_FRAME_BYTES}-byte size limit`);
});

test("the default chunk-count cap is the shared constant", () => {
  const bounds = new BoundedInboundFrames();
  expect(
    refusal(() =>
      bounds.accept(
        chunk(1, 0, MAX_CHUNKS_PER_REASSEMBLY + 1, new Uint8Array(4)),
      ),
    ).message,
  ).toContain(`${MAX_CHUNKS_PER_REASSEMBLY}-chunk reassembly limit`);
});

test("the default concurrency cap is the shared constant", () => {
  const bounds = new BoundedInboundFrames();
  const slice = new Uint8Array(4);
  for (let id = 1; id <= MAX_CONCURRENT_REASSEMBLIES; id += 1) {
    expect(bounds.accept(chunk(id, 0, 2, slice)).kind).toBe("pending");
  }
  const beforeEviction = bounds.retainedBytes();
  // One id past the cap evicts the oldest, so the retained total does not grow.
  expect(
    bounds.accept(chunk(MAX_CONCURRENT_REASSEMBLIES + 1, 0, 2, slice)).kind,
  ).toBe("pending");
  expect(bounds.retainedBytes()).toBe(beforeEviction);
});
