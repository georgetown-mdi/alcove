import { MAX_UINT32 } from "@alcove/connection/frameSize";
import {
  InternalConsistencyError,
  PartnerProtocolRefusalError,
} from "@alcove/errors/errors";
import { psiSetParts } from "./psiSetParts.ts";
import { MAX_INT32 } from "./singlePassIndexTable.ts";

// Pack a flat array of value indices as a little-endian Int32 frame (the
// distinct-value index table). Endianness is fixed explicitly so the frame is
// byte-for-byte identical across machines; Int32 covers the -1 marker and every
// value index.
/** @internal exported for the wire-message test. */
export function encodeInt32LE(values: ArrayLike<number>): Uint8Array {
  const bytes = new Uint8Array(values.length * 4);
  writeInt32LE(new DataView(bytes.buffer), 0, values);
  return bytes;
}

// DataView.setInt32 wraps a value past the word, so one is refused instead.
// No value this party builds is past it: a value index is under
// MAX_SINGLE_PASS_SET_ELEMENTS, which the set is held to before masking, and a
// count is under the declared width.
function writeInt32LE(
  view: DataView,
  offset: number,
  values: ArrayLike<number>,
): void {
  for (let i = 0; i < values.length; ++i) {
    const value = values[i];
    if (!Number.isInteger(value) || value < -1 - MAX_INT32 || value > MAX_INT32)
      throw new InternalConsistencyError(
        `single-pass: an index-table word of ${value} is not a signed 32-bit ` +
          "whole number",
      );
    view.setInt32(offset + i * 4, value, true);
  }
}

// DataView.setUint32 wraps a value past the field, so one is refused instead.
// The set's own bound before masking keeps both lengths within it, and the
// rows a party holds in arrays are fewer than 2^32.
function uint32Field(what: string, value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > MAX_UINT32)
    throw new InternalConsistencyError(
      `single-pass: the reply's ${what} of ${value} does not fit its uint32 ` +
        "field",
    );
  return value;
}

// Decode a little-endian Int32 frame (see encodeInt32LE). A length that is not a
// whole number of int32s is a protocol error, not a silent truncation; reads
// through a DataView so a non-aligned buffer cannot fault.
/** @internal exported for the wire-message test. */
export function decodeInt32LE(bytes: Uint8Array): Int32Array {
  if (bytes.byteLength % 4 !== 0)
    throw new PartnerProtocolRefusalError(
      "protocol error: single-pass distinct-value index table is not a whole " +
        "number of int32s",
    );
  const count = bytes.byteLength / 4;
  const values = new Int32Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < count; ++i) values[i] = view.getInt32(i * 4, true);
  return values;
}

// Pack the sender's whole single-pass reply -- setup, response, the record
// count, and the distinct-value index table -- as one binary frame, so a
// high-latency channel pays a single round-trip rather than one per piece.
// Layout (all little-endian):
//   uint32 setupLen | setup bytes
//   uint32 responseLen | response bytes
//   uint32 numRecords
//   the rest: the distinct-value index table, as Int32 (encodeInt32LE)
// setup and response hold explicit lengths; the index table is the
// remainder, so its length is implied by the frame size. The table's words
// are the fixed-width or the ragged layout, chosen by the sender's
// declared width and read the same way on both sides with no wire flag
// (getSortedDistinctValueIndices, and decodeFixedWidthIndexTable /
// decodeRaggedIndexTable). See docs/spec/PROTOCOL.md.
/** @internal exported for the wire-message test. */
export function encodeSinglePassReply(
  setup: Uint8Array,
  response: Uint8Array,
  numRecords: number,
  distinctValueIndices: ArrayLike<number>,
): Uint8Array {
  const setupLength = uint32Field("setup length", setup.byteLength);
  const responseLength = uint32Field("response length", response.byteLength);
  const rows = uint32Field("record count", numRecords);
  const out = new Uint8Array(
    4 + setupLength + 4 + responseLength + 4 + 4 * distinctValueIndices.length,
  );
  const view = new DataView(out.buffer);
  let offset = 0;
  view.setUint32(offset, setupLength, true);
  offset += 4;
  out.set(setup, offset);
  offset += setupLength;
  view.setUint32(offset, responseLength, true);
  offset += 4;
  out.set(response, offset);
  offset += responseLength;
  view.setUint32(offset, rows, true);
  offset += 4;
  writeInt32LE(view, offset, distinctValueIndices);
  return out;
}

// Split a combined single-pass reply frame (see encodeSinglePassReply) back into
// its parts. A frame too short for a length it declares is a protocol error, not a
// silent under-read; reads through a DataView so a non-aligned buffer cannot fault.
/** @internal exported for the wire-message test. */
export function decodeSinglePassReply(bytes: Uint8Array): {
  setup: Uint8Array;
  response: Uint8Array;
  numRecords: number;
  distinctValueIndices: Int32Array;
} {
  if (!(bytes instanceof Uint8Array))
    throw new PartnerProtocolRefusalError(
      "protocol error: single-pass reply is not a binary frame",
    );
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  const readSlice = (what: string): Uint8Array => {
    if (offset + 4 > bytes.byteLength)
      throw new PartnerProtocolRefusalError(
        `protocol error: single-pass reply truncated reading ${what} length`,
      );
    const len = view.getUint32(offset, true);
    offset += 4;
    if (offset + len > bytes.byteLength)
      throw new PartnerProtocolRefusalError(
        `protocol error: single-pass reply truncated reading ${what}`,
      );
    const slice = bytes.subarray(offset, offset + len);
    offset += len;
    return slice;
  };
  const setup = readSlice("setup");
  const response = readSlice("response");
  return {
    setup,
    response,
    ...decodeSinglePassReplyTail(bytes.subarray(offset)),
  };
}

/**
 * Bytes of the two uint32 length fields a one-frame single-pass reply states
 * before its setup and its response. A reply in parts states neither, but its
 * size is counted as the one frame's, so one cap holds both.
 */
export const SINGLE_PASS_REPLY_LENGTH_FIELDS_BYTES = 8;

/**
 * Bytes of the reply's tail, the uint32 record count and an index table of
 * `indexWords` Int32 words.
 */
export function singlePassReplyTailBytes(indexWords: number): number {
  return 4 + 4 * indexWords;
}

// The reply's last two fields, the record count and the index table, as a
// reply in parts sends them: the tail of encodeSinglePassReply's frame.
/** @internal exported for the wire-message test. */
export function encodeSinglePassReplyTail(
  numRecords: number,
  distinctValueIndices: ArrayLike<number>,
): Uint8Array {
  const out = new Uint8Array(
    singlePassReplyTailBytes(distinctValueIndices.length),
  );
  const view = new DataView(out.buffer);
  view.setUint32(0, uint32Field("record count", numRecords), true);
  writeInt32LE(view, 4, distinctValueIndices);
  return out;
}

// Read a reply's tail (see encodeSinglePassReplyTail): the record count, then
// the index table as the remainder, which decodeInt32LE refuses unless it is
// a whole number of int32s.
/** @internal exported for the wire-message test. */
export function decodeSinglePassReplyTail(bytes: Uint8Array): {
  numRecords: number;
  distinctValueIndices: Int32Array;
} {
  if (bytes.byteLength < 4)
    throw new PartnerProtocolRefusalError(
      "protocol error: single-pass reply truncated reading record count",
    );
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    numRecords: view.getUint32(0, true),
    distinctValueIndices: decodeInt32LE(bytes.subarray(4)),
  };
}

/**
 * The frames of single-pass message 2 in parts, in order: the setup, the
 * response, and the tail, each sent as a PSI set is, in parts of at most
 * `payloadBytes` set bytes under the part header (docs/spec/LINKAGE_MESSAGES.md,
 * Single-pass messages in parts).
 * @internal
 */
export function* singlePassReplyParts(
  setup: Uint8Array,
  response: Uint8Array,
  tail: Uint8Array,
  payloadBytes: number,
): Generator<Uint8Array> {
  yield* psiSetParts(setup, payloadBytes);
  yield* psiSetParts(response, payloadBytes);
  yield* psiSetParts(tail, payloadBytes);
}
