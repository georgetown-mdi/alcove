// The labelled WebRTC inbound frames both transports are held to, and the pre-scan
// verdict each one must draw.
//
// The structural pre-scan (packages/connection/src/binaryPackBounds.ts)
// decides what a frame costs and which rule refuses it, and the reassembler
// (webrtcInboundBounds.ts) calls that scan on each datagram and on each frame its
// chunks assemble into. Each transport reads its data channel through that
// reassembler in a receive path of its own, so this set is driven through each
// transport's path, and each verdict is compared against {@link preScanVerdict} --
// and so, transitively, against the other transport's. What fails: a frame the scan
// refuses that a transport delivers, a frame the scan admits that a transport
// refuses, a refusal the two attribute to different rules or word differently, and a
// rule that fires on a whole frame but not on the same frame arriving in chunks.
//
// In `@alcove/webrtc` because both apps' test trees
// need it and neither may import the other. What each transport contributes is
// the half that cannot move: the assertion that drives its own receive path.
//
// Every frame is the real packer's output. The three shapes that packer never emits
// -- a container declaring more elements than the bytes behind it, nested containers
// whose declared element counts add up to at least the frame's byte length, and a
// map key that is not a string -- are assembled around real-packed parts, the same
// concession `@alcove/connection`'s differential suite makes for the markers
// the packer cannot reach.

import { pack, unpack } from "peerjs-js-binarypack";

import { KEX_MESSAGE_MAX_BYTES } from "@alcove/connection/frameSize";
import {
  MAX_CHUNKS_PER_REASSEMBLY,
  MAX_WEBRTC_REASSEMBLY_DEPTH,
  MAX_WEBRTC_STRING_BYTES,
  describeFrameStructureRefusal,
  scanFrameStructure,
} from "@alcove/connection/binaryPackBounds";

import type { FrameStructureRefusal } from "@alcove/connection/binaryPackBounds";
import type { Unpackable } from "peerjs-js-binarypack";

/** The two limits `scanFrameStructure` measures a frame against. A fixture has
 * its own, and every side is driven with those same two numbers, so a divergence
 * can only be the enforcement and never the setup. */
export interface FrameScanLimits {
  readonly maxDepth: number;
  readonly maxStringBytes: number;
}

/** The pre-scan rules that measure a frame against a number, and so have a frame
 * exactly at that number and one just past it. */
export type CappedRule = Exclude<FrameStructureRefusal["rule"], "map-key">;

/** One labelled frame: the wire bytes, the limits they are measured under, and the
 * pre-scan rule they must draw -- `undefined` where the frame is admitted and must
 * reach the application whole. `cap` marks a frame placed on one side of a rule's
 * cap: `at` is the most the rule admits, `past` is one unit more. */
export interface WebrtcFrameFixture {
  readonly label: string;
  readonly frame: Uint8Array;
  readonly limits: FrameScanLimits;
  readonly refusedBy: FrameStructureRefusal["rule"] | undefined;
  readonly cap?: { readonly rule: CappedRule; readonly side: "at" | "past" };
}

/** What one side made of a fixture: the refusal it raised, the value it delivered,
 * or an inbound path still waiting for more datagrams. */
export type FrameVerdict =
  | { kind: "refused"; errorKind: string; message: string }
  | { kind: "delivered"; value: unknown }
  | { kind: "pending" };

/** The production limits, so a fixture reduces only the limit its own rule tests and
 * stays inside the real envelope on the other one. */
const PRODUCTION_LIMITS: FrameScanLimits = {
  maxDepth: MAX_WEBRTC_REASSEMBLY_DEPTH,
  maxStringBytes: MAX_WEBRTC_STRING_BYTES,
};

/** The reduced nesting cap the depth pair is measured against. */
const REDUCED_DEPTH = 4;

/** The reduced per-string cap the string pair is measured against. */
const REDUCED_STRING_BYTES = 1024;

/** The element count of the declared-elements pair: an array of this many one-byte
 * values declares exactly as many elements as the bytes behind its header. */
const BACKED_ELEMENTS = 1000;

/** The trailing bytes of the total-elements pair, which its inner level declares one
 * element per byte of. */
const TOTAL_ELEMENTS_TRAILER = 1024;

/** BinaryPack-encode one value with the real packer, not this package's encoder
 * (`packValue`). `pack` returns a promise only for a `Blob` input, which no fixture
 * is, so the synchronous branch is the only reachable one -- asserted rather than
 * assumed, since an awaited-by-accident promise would put `[object Promise]` in a
 * fixture's bytes. Exported for the chunk envelopes a transport's leg wraps a
 * fixture in, which are frames too. */
export function packWithLibrary(value: unknown): Uint8Array {
  // `pack` accepts far more than its `Packable` type admits (these frames are plain
  // objects of strings, numbers and byte arrays); the cast is the boundary between
  // the fixtures' `unknown` values and its declared input type.
  const packed = pack(value as Parameters<typeof pack>[0]);
  if (packed instanceof Promise) {
    throw new Error("BinaryPack packed a fixture asynchronously");
  }
  return new Uint8Array(packed);
}

/** BinaryPack-decode a frame with the real unpacker, without the refusal wrapping
 * @alcove/webrtc's `unpackFrame` adds, so the reference verdict does not run through the code
 * under test. Its published type declares an `ArrayBuffer`, which is what PeerJS's
 * data channel delivers, while what the CLI transport holds on the wire is a view
 * over the datagram's bytes; the real call reads that view (measured, along with the
 * decode shape a view argument produces -- see {@link comparableVerdict}), so this
 * cast is the one place bridging the declared type to the real call. */
export function unpackWithLibrary(bytes: Uint8Array | ArrayBuffer): unknown {
  return unpack<Unpackable>(bytes as unknown as ArrayBuffer);
}

/** `n` mapped-element records -- `Array<{theirIndex, iteration}>`, the entries
 * a mapped-element list part holds, as a structured frame. */
function mappedElementRecords(
  n: number,
): Array<{ theirIndex: number; iteration: number }> {
  return Array.from({ length: n }, (_, i) => ({
    theirIndex: i,
    iteration: i % 3,
  }));
}

/** A single value wrapped in `levels` arrays. */
function nestedArrays(levels: number): unknown {
  let value: unknown = 1;
  for (let d = 0; d < levels; d += 1) value = [value];
  return value;
}

/** A BinaryPack `array32` header declaring `count` elements and nothing else: the
 * lying container header the real packer never emits, since it packs the elements it
 * declares. */
function array32Header(count: number): Uint8Array {
  return new Uint8Array([
    0xdd,
    (count >>> 24) & 0xff,
    (count >>> 16) & 0xff,
    (count >>> 8) & 0xff,
    count & 0xff,
  ]);
}

/** `n` copies of the value `1`, which the real packer encodes in one byte each. */
function oneByteValues(n: number): Array<number> {
  return Array.from({ length: n }, () => 1);
}

/** Two `array32` levels over {@link TOTAL_ELEMENTS_TRAILER} trailing bytes: the inner
 * level declares one element per trailing byte, the outer `outerCount`. */
function totalElementsFrame(outerCount: number): Uint8Array {
  return concatBytes([
    array32Header(outerCount),
    array32Header(TOTAL_ELEMENTS_TRAILER),
    new Uint8Array(TOTAL_ELEMENTS_TRAILER).fill(0x01),
  ]);
}

/** A BinaryPack `fixmap` header declaring one key/value pair, the wrapper the
 * non-string key is assembled under. */
const FIXMAP_ONE_PAIR = new Uint8Array([0x81]);

function concatBytes(parts: Array<Uint8Array>): Uint8Array {
  let length = 0;
  for (const part of parts) length += part.length;
  const joined = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

/** One refused frame per pre-scan rule, keyed by the rule it must draw rather than
 * listed, so a fifth rule added to `FrameStructureRefusal` fails this
 * package's typecheck until it has a fixture. */
const refusedFrames: Record<
  FrameStructureRefusal["rule"],
  Omit<WebrtcFrameFixture, "refusedBy">
> = {
  "nesting-depth": {
    label: "arrays nested one level past the depth cap",
    frame: packWithLibrary(nestedArrays(REDUCED_DEPTH)),
    limits: { ...PRODUCTION_LIMITS, maxDepth: REDUCED_DEPTH },
    cap: { rule: "nesting-depth", side: "past" },
  },
  "string-bytes": {
    label: "a string one byte over the per-string cap",
    frame: packWithLibrary("x".repeat(REDUCED_STRING_BYTES + 1)),
    limits: { ...PRODUCTION_LIMITS, maxStringBytes: REDUCED_STRING_BYTES },
    cap: { rule: "string-bytes", side: "past" },
  },
  "unbacked-elements": {
    label:
      "an array32 declaring one element more than the one-byte values behind it",
    frame: concatBytes([
      array32Header(BACKED_ELEMENTS + 1),
      ...oneByteValues(BACKED_ELEMENTS).map(packWithLibrary),
    ]),
    limits: PRODUCTION_LIMITS,
    cap: { rule: "unbacked-elements", side: "past" },
  },
  "total-elements": {
    label:
      "two array32 levels declaring one element more between them than the frame's bytes",
    frame: totalElementsFrame(11),
    limits: PRODUCTION_LIMITS,
    cap: { rule: "total-elements", side: "past" },
  },
  "map-key": {
    label: "a fixmap keyed by a packed integer",
    frame: concatBytes([
      FIXMAP_ONE_PAIR,
      packWithLibrary(7),
      packWithLibrary("iteration"),
    ]),
    limits: PRODUCTION_LIMITS,
  },
};

/** A representative binary frame of `n` bytes, the shape the PSI engine and the AEAD
 * envelope both put on the wire. */
function binaryFrame(n: number): ArrayBuffer {
  return new Uint8Array(n).fill(7).buffer;
}

/** The admitted half. Each refused fixture's near neighbour comes first, under the
 * SAME reduced limits, so a side that refuses too much fails as loudly as one that
 * refuses too little; then in-protocol frames at the production limits, the shapes a
 * reassembler has to deliver for an exchange to complete.
 * (`@alcove/connection`'s differential suite holds the exhaustive enumeration
 * of what Alcove sends; these are the representative shapes, driven here
 * through the transports rather than the scan alone.) */
const admittedValues: Array<{
  label: string;
  value: unknown;
  limits: FrameScanLimits;
  cap?: WebrtcFrameFixture["cap"];
}> = [
  {
    label: "arrays nested to the deepest level the same depth cap admits",
    value: nestedArrays(REDUCED_DEPTH - 1),
    limits: { ...PRODUCTION_LIMITS, maxDepth: REDUCED_DEPTH },
    cap: { rule: "nesting-depth", side: "at" },
  },
  {
    label: "a string exactly at the same per-string cap",
    value: "x".repeat(REDUCED_STRING_BYTES),
    limits: { ...PRODUCTION_LIMITS, maxStringBytes: REDUCED_STRING_BYTES },
    cap: { rule: "string-bytes", side: "at" },
  },
  {
    label:
      "an array declaring exactly as many elements as the one-byte values behind it",
    value: oneByteValues(BACKED_ELEMENTS),
    limits: PRODUCTION_LIMITS,
    cap: { rule: "unbacked-elements", side: "at" },
  },
  {
    label: "an array whose declared elements are all on the wire",
    value: Array.from({ length: 1000 }, (_, i) => i),
    limits: PRODUCTION_LIMITS,
  },
  {
    label: "a map the packer keyed with strings",
    value: { theirIndex: 3, iteration: 1 },
    limits: PRODUCTION_LIMITS,
  },
  {
    label: "a kex handshake message",
    value: {
      kexMsg: "1",
      hello: "BASE64",
      e: { "3": "BASE64" },
      reqEnc: false,
    },
    limits: PRODUCTION_LIMITS,
  },
  {
    label: "a protocol-setup decision",
    value: { decision: "abort", abortReasons: ["count mismatch"] },
    limits: PRODUCTION_LIMITS,
  },
  {
    label: "a PSI engine frame",
    value: binaryFrame(4096),
    limits: PRODUCTION_LIMITS,
  },
  {
    label: "an association table",
    value: [
      [0, 4, 9],
      [1, 2, 3],
    ],
    limits: PRODUCTION_LIMITS,
  },
  {
    label: "a mapped-element frame",
    value: mappedElementRecords(64),
    limits: PRODUCTION_LIMITS,
  },
  {
    label: "a payload message",
    value: {
      hasData: true,
      columns: ["zip", "sex"],
      rowIndices: [0, 1],
      rows: [
        ["20001", "M"],
        ["20002", null],
      ],
    },
    limits: PRODUCTION_LIMITS,
  },
  {
    label: "an AEAD envelope",
    value: binaryFrame(1 + 12 + 4096 + 16),
    limits: PRODUCTION_LIMITS,
  },
];

/** The admitted frame exactly at the total-elements cap: the two headers are ten
 * bytes, so an outer count of ten declares the frame's length between the levels.
 * The real packer cannot emit it (every declared element is a value of at least one
 * byte, and the root's header is a byte more), so it is assembled, and the outer
 * level's later elements run off the end. */
const totalElementsAtCap: WebrtcFrameFixture = {
  label: "two array32 levels declaring exactly the frame's bytes between them",
  frame: totalElementsFrame(10),
  limits: PRODUCTION_LIMITS,
  refusedBy: undefined,
  cap: { rule: "total-elements", side: "at" },
};

/** A refused frame far past the declared-elements cap, kept beside its boundary
 * pair: its decode is a million-element array, past the pinned packer's own
 * recursion ceiling, which the CLI's outbound suite holds the send path to. */
const unbackedFarPastCap: WebrtcFrameFixture = {
  label: "an array32 declaring a million elements over one packed value",
  frame: concatBytes([array32Header(1_000_000), packWithLibrary("alcove")]),
  limits: PRODUCTION_LIMITS,
  refusedBy: "unbacked-elements",
};

/** The labelled set every side is driven against: the refused frames, one per
 * pre-scan rule plus the far-past one, then the admitted ones. */
export const WEBRTC_INBOUND_FRAME_FIXTURES: Array<WebrtcFrameFixture> = [
  ...Object.entries(refusedFrames).map(([rule, fixture]) => ({
    ...fixture,
    refusedBy: rule as FrameStructureRefusal["rule"],
  })),
  unbackedFarPastCap,
  ...admittedValues.map(({ label, value, limits, cap }) => ({
    label,
    frame: packWithLibrary(value),
    limits,
    refusedBy: undefined,
    ...(cap === undefined ? {} : { cap }),
  })),
  totalElementsAtCap,
];

/** The pre-scan's verdict on a fixture's bytes, unmediated by any transport. */
export function frameScanRefusal(
  fixture: WebrtcFrameFixture,
): FrameStructureRefusal | undefined {
  return scanFrameStructure(
    fixture.frame,
    fixture.limits.maxDepth,
    fixture.limits.maxStringBytes,
  );
}

/** The reference verdict every transport is compared against: the pre-scan's refusal
 * rendered as a transport must render it, or the value the real unpacker yields for a
 * frame the scan admits. */
export function preScanVerdict(fixture: WebrtcFrameFixture): FrameVerdict {
  const refusal = frameScanRefusal(fixture);
  if (refusal !== undefined) {
    return {
      kind: "refused",
      errorKind: "protocol",
      message: `inbound WebRTC frame ${describeFrameStructureRefusal(refusal)}`,
    };
  }
  return { kind: "delivered", value: unpackWithLibrary(fixture.frame) };
}

/** Rewrite every `ArrayBuffer`/typed array in a decoded value to a plain number
 * array, so a binary payload -- the PSI engine frame and the AEAD envelope are exactly
 * that shape -- is compared by its bytes however it was decoded. Two measurements make
 * this critical rather than decoration: a deep-equality assertion compares a typed
 * array's contents but treats two distinct `ArrayBuffer`s as equal whatever their
 * bytes, and the real unpacker's decode of a `bin` mirrors the type it was handed --
 * an `ArrayBuffer` argument decodes to an `ArrayBuffer`, a view to a view. A transport
 * that hands the unpacker the buffer rather than a view over it therefore delivers a
 * value a bare comparison cannot see into. */
export function normalizeBinary(value: unknown): unknown {
  if (value instanceof ArrayBuffer) return Array.from(new Uint8Array(value));
  if (ArrayBuffer.isView(value)) {
    return Array.from(
      new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
    );
  }
  if (Array.isArray(value)) return value.map(normalizeBinary);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = normalizeBinary(inner);
    }
    return out;
  }
  return value;
}

/** A verdict with its delivered value made byte-comparable ({@link normalizeBinary}).
 * Both sides of a parity assertion pass through this, never one. */
export function comparableVerdict(verdict: FrameVerdict): FrameVerdict {
  return verdict.kind === "delivered"
    ? { kind: "delivered", value: normalizeBinary(verdict.value) }
    : verdict;
}

/** One labelled chunk envelope, packed as the datagram a peer puts on the wire, and
 * the refusal both transports must raise for it, or `undefined` where both must
 * hold it as a partial. Every field of an envelope is peer-chosen, and a
 * reassembler that turned `data` into `new Uint8Array(data)`, as PeerJS does,
 * would allocate a buffer of the peer's declared size for a number or a numeric
 * string. */
export interface WebrtcChunkEnvelopeFixture {
  readonly label: string;
  readonly datagram: Uint8Array;
  readonly message: string | undefined;
}

/** A map whose one key is `__proto__`, holding a byte slice. BinaryPack's `unpack`
 * assigns that key as the decoded object's prototype, so the object inherits from
 * the slice without being one. */
function sliceAsPrototype(): Record<string, unknown> {
  return Object.defineProperty({}, "__proto__", {
    value: new Uint8Array(4),
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function chunkEnvelope(fields: Record<string, unknown>): Uint8Array {
  return packWithLibrary({
    __peerData: 1,
    n: 0,
    data: new Uint8Array(4),
    total: 2,
    ...fields,
  });
}

const MALFORMED_DATAGRAM_PREFIX = "the peer sent a malformed WebRTC frame: ";

const NOT_BINARY_SLICE = `${MALFORMED_DATAGRAM_PREFIX}its chunk payload is not binary`;
const INDEX_OUTSIDE_COUNT = `${MALFORMED_DATAGRAM_PREFIX}its chunk index is outside the declared count`;
const COUNT_NOT_POSITIVE = `${MALFORMED_DATAGRAM_PREFIX}its chunk count is not a positive integer`;

const chunkEnvelopes: Array<{
  label: string;
  fields: Record<string, unknown>;
  message: string | undefined;
}> = [
  { label: "a well-formed first chunk", fields: {}, message: undefined },
  {
    label: "a number as chunk data",
    fields: { data: 2_000_000 },
    message: NOT_BINARY_SLICE,
  },
  {
    label: "a numeric string as chunk data",
    fields: { data: "2000000" },
    message: NOT_BINARY_SLICE,
  },
  {
    label: "an array-like object as chunk data",
    fields: { data: { length: 2_000_000 } },
    message: NOT_BINARY_SLICE,
  },
  {
    label: "an object claiming a byte length as chunk data",
    fields: { data: { byteLength: 1 } },
    message: NOT_BINARY_SLICE,
  },
  {
    label: "an array as chunk data",
    fields: { data: [1, 2, 3] },
    message: NOT_BINARY_SLICE,
  },
  {
    label: "an object inheriting from a byte slice as chunk data",
    fields: { data: sliceAsPrototype() },
    message: NOT_BINARY_SLICE,
  },
  {
    label: "no chunk data",
    fields: { data: undefined },
    message: NOT_BINARY_SLICE,
  },
  {
    label: "an empty chunk slice",
    fields: { data: new Uint8Array(0) },
    message: `${MALFORMED_DATAGRAM_PREFIX}its chunk payload is empty`,
  },
  {
    label: "a string message id",
    fields: { __peerData: "1" },
    message: `${MALFORMED_DATAGRAM_PREFIX}its chunk message id is not an integer`,
  },
  {
    label: "an object message id that is not the close sentinel",
    fields: { __peerData: { type: "other" } },
    message: `${MALFORMED_DATAGRAM_PREFIX}its __peerData is an object that is not the close sentinel`,
  },
  {
    label: "a zero chunk count",
    fields: { total: 0 },
    message: COUNT_NOT_POSITIVE,
  },
  {
    label: "a fractional chunk count",
    fields: { total: 1.5 },
    message: COUNT_NOT_POSITIVE,
  },
  {
    label: "an index one below the declared count",
    fields: { n: 1 },
    message: undefined,
  },
  {
    label: "an index at the declared count",
    fields: { n: 2 },
    message: INDEX_OUTSIDE_COUNT,
  },
  {
    label: "a negative index",
    fields: { n: -1 },
    message: INDEX_OUTSIDE_COUNT,
  },
  {
    label: 'the index "length"',
    fields: { n: "length" },
    message: INDEX_OUTSIDE_COUNT,
  },
  {
    label: 'the index "__proto__"',
    fields: { n: "__proto__" },
    message: INDEX_OUTSIDE_COUNT,
  },
  {
    label: "a declared count exactly at the reassembly limit",
    // The slice starts a binary value: any other first slice holds a stream of
    // this many chunks to the key-exchange message size.
    fields: {
      total: MAX_CHUNKS_PER_REASSEMBLY,
      data: new Uint8Array([0xdb, 0, 0, 0]),
    },
    message: undefined,
  },
  {
    label: "a declared count one past the reassembly limit",
    fields: { total: MAX_CHUNKS_PER_REASSEMBLY + 1 },
    message: `inbound WebRTC frame exceeds its ${MAX_CHUNKS_PER_REASSEMBLY}-chunk reassembly limit`,
  },
];

/** The chunk envelopes both transports are held to: each malformed shape the
 * receive dispatch refuses, an index and a declared count on each side of their
 * limits, and a well-formed first chunk both must hold pending. */
export const WEBRTC_CHUNK_ENVELOPE_FIXTURES: Array<WebrtcChunkEnvelopeFixture> =
  chunkEnvelopes.map(({ label, fields, message }) => ({
    label,
    datagram: chunkEnvelope(fields),
    message,
  }));

/** One labelled run of chunk envelopes for one frame, in arrival order, and whether
 * both transports must refuse the run at its last datagram (`true`) or hold the
 * frame as a partial (`false`). Each datagram before the last is one both
 * transports hold. */
export interface WebrtcChunkSequenceFixture {
  readonly label: string;
  readonly datagrams: ReadonlyArray<Uint8Array>;
  readonly refused: boolean;
}

function sequenceOf(
  total: number,
  indexes: ReadonlyArray<number>,
  lastTotal: number = total,
): ReadonlyArray<Uint8Array> {
  return indexes.map((n, position) =>
    chunkEnvelope({
      n,
      total: position === indexes.length - 1 ? lastTotal : total,
    }),
  );
}

/** `lastTotal`, where set, is the chunk count the last datagram declares in place
 * of `total`. */
const chunkSequences: Array<{
  label: string;
  total: number;
  indexes: ReadonlyArray<number>;
  lastTotal?: number;
  refused: boolean;
}> = [
  {
    label: "a second chunk count for one frame",
    total: 3,
    indexes: [0, 1],
    lastTotal: 2,
    refused: true,
  },
  {
    label: "two distinct indexes of three",
    total: 3,
    indexes: [0, 1],
    refused: false,
  },
  {
    label: "the same index twice in a row",
    total: 3,
    indexes: [0, 0],
    refused: true,
  },
  {
    label: "an index repeated after another arrived between",
    total: 3,
    indexes: [0, 1, 0],
    refused: true,
  },
  {
    label: "a repeat of the last index of the frame",
    total: 2,
    indexes: [1, 1],
    refused: true,
  },
];

/** The chunk sequences both transports are held to: distinct indexes held
 * pending, and an index repeated, adjacent or not, or a second chunk count for
 * one frame, refused. */
export const WEBRTC_CHUNK_SEQUENCE_FIXTURES: Array<WebrtcChunkSequenceFixture> =
  chunkSequences.map(({ label, total, indexes, lastTotal, refused }) => ({
    label,
    datagrams: sequenceOf(total, indexes, lastTotal),
    refused,
  }));

/** One labelled datagram no PeerJS binary sender emits, as the data channel hands
 * it to a transport, and the refusal both transports must raise for it. A data
 * channel types each message on its own, so a text or zero-length message can
 * arrive on a binary channel; the real unpacker decodes a text message and an
 * empty one to the number `0` (measured in Chromium) rather than refusing. */
export interface WebrtcMalformedDatagramFixture {
  readonly label: string;
  readonly datagram: string | Uint8Array;
  readonly message: string;
  /** The frame-size cap each side is driven with, where the fixture is
   * measured against a cap lower than the production one. */
  readonly maxFrameBytes?: number;
}

/** A datagram of one-byte values one byte over the cap it is measured against:
 * not binary, so only a cap applied to the datagram before it is decoded refuses
 * it, and the delivered-frame check never could. */
const overCapDatagram = packWithLibrary(oneByteValues(1024));

/** A flat array of one-byte values one byte over the key-exchange message size,
 * the most a frame that is not binary may hold before the channel is
 * encrypted. The array's three-byte header and its values make up the frame. */
const overKeyExchangeSizeFrame = packWithLibrary(
  oneByteValues(KEX_MESSAGE_MAX_BYTES + 1 - 3),
);

/** {@link overKeyExchangeSizeFrame} as the one chunk of a chunk envelope
 * declaring one chunk: the envelope holds a binary slice, so the datagram is
 * admitted and the chunk stream is refused on the size of its slice. */
const overKeyExchangeSizeReassembled = packWithLibrary({
  __peerData: 1,
  n: 0,
  data: overKeyExchangeSizeFrame,
  total: 1,
});

const OVER_KEY_EXCHANGE_SIZE =
  `inbound WebRTC frame that is not binary exceeds the ` +
  `${KEX_MESSAGE_MAX_BYTES}-byte limit before the channel is encrypted`;

/** A chunk envelope declaring one chunk, whose slice is itself a packed chunk
 * envelope: its reassembly completes on this one datagram, into another
 * envelope rather than a frame. */
const envelopeInsideEnvelope = packWithLibrary({
  __peerData: 1,
  n: 0,
  data: packWithLibrary({
    __peerData: 2,
    n: 0,
    data: new Uint8Array(4),
    total: 2,
  }),
  total: 1,
});

/** A chunk envelope declaring one chunk, whose slice is a packed chunk envelope
 * with a string message id: its reassembly completes into a malformed envelope,
 * which is refused as malformed rather than as an envelope. */
const malformedEnvelopeInsideEnvelope = packWithLibrary({
  __peerData: 1,
  n: 0,
  data: packWithLibrary({
    __peerData: "2",
    n: 0,
    data: new Uint8Array(4),
    total: 2,
  }),
  total: 1,
});

/** A datagram over the key-exchange message size whose map has a chunk
 * envelope's four fields and the message id `packedId` packs. Assembled around
 * real-packed parts, since the real packer picks an id's encoding itself. */
function overKeyExchangeSizeWithId(packedId: Uint8Array): Uint8Array {
  return concatBytes([
    new Uint8Array([0x84]),
    packWithLibrary("__peerData"),
    packedId,
    packWithLibrary("n"),
    packWithLibrary(0),
    packWithLibrary("data"),
    packWithLibrary(new Uint8Array(KEX_MESSAGE_MAX_BYTES)),
    packWithLibrary("total"),
    packWithLibrary(1),
  ]);
}

/** An int64 of all one bits, which the real unpacker rounds to the number 0. */
const INT64_DECODED_AS_ZERO = new Uint8Array([
  0xd3, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
]);

/** The malformed datagrams both transports are held to: a text message, an empty
 * text message, an empty binary message, a binary message whose string declares
 * more bytes than the message holds, which the real unpacker throws on, a
 * datagram over the frame-size cap, a datagram and a chunk stream that are not
 * binary and a byte over the key-exchange message size, two datagrams over that
 * size with a chunk envelope's fields and an id of 0, a chunk stream that
 * reassembles into another envelope, one that reassembles into a malformed
 * envelope, and a map whose `__proto__` key holds a byte slice. */
export const WEBRTC_MALFORMED_DATAGRAM_FIXTURES: Array<WebrtcMalformedDatagramFixture> =
  [
    {
      label: "a text datagram",
      datagram: "hello",
      message: `${MALFORMED_DATAGRAM_PREFIX}it is not a binary datagram`,
    },
    {
      label: "an empty text datagram",
      datagram: "",
      message: `${MALFORMED_DATAGRAM_PREFIX}it is not a binary datagram`,
    },
    {
      label: "an empty binary datagram",
      datagram: new Uint8Array(0),
      message: `${MALFORMED_DATAGRAM_PREFIX}it is an empty datagram`,
    },
    {
      label: "a string declaring more bytes than the datagram holds",
      datagram: new Uint8Array([0xd9, 0, 0, 0, 100, 0x61]),
      message: `${MALFORMED_DATAGRAM_PREFIX}its BinaryPack body could not be decoded`,
    },
    {
      label: "a datagram one byte over the frame-size cap",
      datagram: overCapDatagram,
      message: `inbound WebRTC frame exceeds its ${overCapDatagram.byteLength - 1}-byte size limit`,
      maxFrameBytes: overCapDatagram.byteLength - 1,
    },
    {
      label:
        "a datagram that is not binary one byte over the key-exchange message size",
      datagram: overKeyExchangeSizeFrame,
      message: OVER_KEY_EXCHANGE_SIZE,
    },
    {
      label:
        "a chunk stream of a frame that is not binary one byte over the key-exchange message size",
      datagram: overKeyExchangeSizeReassembled,
      message: OVER_KEY_EXCHANGE_SIZE,
    },
    {
      label: "a chunk envelope with id 0 over the key-exchange message size",
      datagram: overKeyExchangeSizeWithId(packWithLibrary(0)),
      message: OVER_KEY_EXCHANGE_SIZE,
    },
    {
      label:
        "a chunk envelope whose int64 id decodes to 0 over the key-exchange message size",
      datagram: overKeyExchangeSizeWithId(INT64_DECODED_AS_ZERO),
      message: OVER_KEY_EXCHANGE_SIZE,
    },
    {
      label: "a chunk stream that reassembles into another chunk envelope",
      datagram: envelopeInsideEnvelope,
      message:
        "the peer sent an invalid WebRTC chunk stream: its chunks reassemble " +
        "into another envelope rather than a frame",
    },
    {
      label:
        "a chunk stream that reassembles into an envelope with a string message id",
      datagram: malformedEnvelopeInsideEnvelope,
      message: `${MALFORMED_DATAGRAM_PREFIX}its chunk message id is not an integer`,
    },
    {
      label: "a map whose __proto__ key holds a byte slice",
      datagram: packWithLibrary(sliceAsPrototype()),
      message: `${MALFORMED_DATAGRAM_PREFIX}it decodes to an object that inherits from binary data but is not binary`,
    },
  ];
