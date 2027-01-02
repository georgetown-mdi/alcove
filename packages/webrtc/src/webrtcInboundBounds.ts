import { ConnectionError } from "@alcove/errors/errors";
import { KEX_MESSAGE_MAX_BYTES } from "@alcove/connection/frameSize";
import {
  MAX_CHUNKS_PER_REASSEMBLY,
  MAX_CONCURRENT_REASSEMBLIES,
  MAX_WEBRTC_FRAME_BYTES,
  MAX_WEBRTC_REASSEMBLY_DEPTH,
  MAX_WEBRTC_STRING_BYTES,
  MIN_CHUNK_RESIDENT_BYTES,
  describeFrameStructureRefusal,
  scanFrameStructure,
} from "@alcove/connection/binaryPackBounds";

import { binaryByteLength } from "@alcove/connection/binaryValue";
import {
  admitsBinaryOnlyFrame,
  classifyInboundValue,
  concatChunks,
  nonBinaryFrameError,
  unpackFrame,
} from "./peerjsWire.ts";

/**
 * The WebRTC data-channel inbound bound: the reassembler both applications feed
 * every datagram of the PeerJS wire through, on a data channel and on a
 * WebSocket relay path alike, so a hostile or buggy peer cannot drive the
 * receiving process toward memory exhaustion by choosing what it sends. What it
 * bounds, in what order, and why each bound sits where it does:
 * docs/spec/TRANSPORT_BOUNDS.md, WebRTC data-channel inbound bound. The
 * constants and the BinaryPack structural pre-scan it applies are in
 * binaryPackBounds.ts.
 */

/** What one accepted datagram produced. */
export type InboundOutcome =
  /** Nothing to deliver yet: a chunk was retained or evicted. */
  | { kind: "pending" }
  /** The peer's in-band clean close. */
  | { kind: "close" }
  /**
   * A complete application frame, ready for the message queue, and the bytes
   * it was received at: the datagram's, or the reassembled frame's.
   */
  | { kind: "frame"; value: unknown; receivedBytes: number };

/** The limits one {@link BoundedInboundFrames} enforces. */
export interface InboundFrameLimits {
  readonly maxFrameBytes: number;
  readonly maxConcurrentReassemblies: number;
  readonly maxReassemblyDepth: number;
  readonly maxChunks: number;
  readonly minChunkResidentBytes: number;
  readonly maxStringBytes: number;
  /** The most bytes a frame that is not binary may hold before
   * `requireBinaryFrames`: the largest key-exchange message. */
  readonly maxNonBinaryFrameBytes: number;
}

/**
 * Per-bound overrides, for tests alone: the spec fixes these limits, so no
 * production caller sets them.
 * @internal
 */
export type InboundBoundOverrides = Partial<InboundFrameLimits>;

const SPEC_INBOUND_FRAME_LIMITS: InboundFrameLimits = Object.freeze({
  maxFrameBytes: MAX_WEBRTC_FRAME_BYTES,
  maxConcurrentReassemblies: MAX_CONCURRENT_REASSEMBLIES,
  maxReassemblyDepth: MAX_WEBRTC_REASSEMBLY_DEPTH,
  maxChunks: MAX_CHUNKS_PER_REASSEMBLY,
  minChunkResidentBytes: MIN_CHUNK_RESIDENT_BYTES,
  maxStringBytes: MAX_WEBRTC_STRING_BYTES,
  maxNonBinaryFrameBytes: KEX_MESSAGE_MAX_BYTES,
});

/**
 * A terminal refusal of one frame: `predicate` says what the frame did, so the
 * message names the rule that fired rather than one standing in for the rest.
 * For the five pre-scan rules the predicate comes from `@alcove/connection`'s
 * one renderer, so both transports word those identically; the wire-byte,
 * chunk-cap and non-binary-size predicates are composed here, from this side's
 * own fixed limits.
 *
 * Kind `protocol`: every bound sits above any legitimate frame, so meeting
 * one is the peer violating the message contract, never benign. It holds only
 * the fixed limits, no peer-controlled bytes, so it needs no redaction.
 */
function frameRefusalError(predicate: string): ConnectionError {
  return new ConnectionError(`inbound WebRTC frame ${predicate}`, "protocol");
}

/** The refusal of a frame that is not binary and is over the size one may have
 * before `requireBinaryFrames`. */
function nonBinarySizeError(maxBytes: number): ConnectionError {
  return frameRefusalError(
    `that is not binary exceeds the ${maxBytes}-byte limit before the ` +
      "channel is encrypted",
  );
}

/**
 * A reassembly the peer framed in a way no PeerJS sender produces. Distinct from
 * {@link frameRefusalError}: the fault is in the chunk stream around the frames
 * rather than in a frame the scan read. Also `protocol`, and likewise holds no
 * peer-controlled bytes.
 */
function reassemblyProtocolError(detail: string): ConnectionError {
  return new ConnectionError(
    `the peer sent an invalid WebRTC chunk stream: ${detail}`,
    "protocol",
  );
}

/**
 * The application value of a completed reassembly's decoded frame, classified
 * as a datagram is, so a malformed envelope draws the same malformed-frame
 * refusal either way.
 *
 * @throws {ConnectionError} of kind `protocol` if `decoded` is a malformed
 *         value ({@link classifyInboundValue}) or is itself a close sentinel
 *         or chunk envelope rather than a frame.
 */
export function reassembledFrameValue(decoded: unknown): unknown {
  const classified = classifyInboundValue(decoded);
  if (classified.kind !== "data") {
    throw reassemblyProtocolError(
      "its chunks reassemble into another envelope rather than a frame",
    );
  }
  return classified.value;
}

/** One frame mid-reassembly: its slices by ordinal, plus what it has cost. */
interface Reassembly {
  readonly total: number;
  /** Sparse, and starts empty: its length is one past the highest ordinal
   * received, so completion is read from `count`, never from the length. */
  readonly parts: Array<Uint8Array | undefined>;
  /** Chunks received so far, each at its own ordinal; the frame completes at `total`. */
  count: number;
  /** The slice bytes received so far, which the frame will hold. */
  sliceBytes: number;
  /** Bytes charged to the in-flight total, released when it completes. */
  bytes: number;
}

/**
 * The bounded inbound path for one data channel. Feed it every datagram the
 * channel delivers, in arrival order; it returns what that datagram produced and
 * throws a terminal {@link ConnectionError} the moment a bound is breached.
 *
 * Not reusable across channels: it holds one channel's in-flight reassembly
 * state, and the byte budget is per-channel.
 *
 * Takes no options: every limit is the constant docs/spec/TRANSPORT_BOUNDS.md
 * fixes. A test that needs a smaller limit builds one through
 * `boundedInboundFramesWithBounds` on the testing entry.
 */
export class BoundedInboundFrames {
  /** The limits this reassembler enforces. */
  readonly limits: InboundFrameLimits = SPEC_INBOUND_FRAME_LIMITS;

  // In arrival order, so the first key is the oldest partial to evict (a Map
  // preserves insertion order and re-setting an existing key does not move it).
  private readonly inFlight = new Map<number, Reassembly>();
  private bytesInFlight = 0;
  private binaryFramesRequired = false;

  /** Bytes currently retained across every incomplete reassembly. */
  retainedBytes(): number {
    return this.bytesInFlight;
  }

  /**
   * From this call on, refuse any frame that is not binary before decoding it
   * (see `MessageConnection.requireBinaryFrames`), as a `security` failure.
   * Admitted after it: a binary value, a chunk envelope over a binary slice
   * whose chunks assemble into a binary value, and the close sentinel. Before
   * it, a frame of another shape is held to `maxNonBinaryFrameBytes`, the
   * largest key-exchange message, the only such frames a sender sends then; a
   * chunk stream is held to it while it arrives, once its first slice is in.
   */
  requireBinaryFrames(): void {
    this.binaryFramesRequired = true;
  }

  /**
   * Bound, decode and dispatch one inbound datagram.
   *
   * @throws {ConnectionError} of kind `protocol` on a bound breach or a
   *         malformed frame, or of kind `security` on a frame that is not
   *         binary once binary frames are required. The connection is
   *         terminal after one: the caller latches the failure and stops
   *         feeding.
   */
  accept(bytes: Uint8Array): InboundOutcome {
    const value = this.decodeBounded(bytes, "datagram");
    const classified = classifyInboundValue(value);
    if (classified.kind === "close") return { kind: "close" };
    if (classified.kind === "data") {
      if (binaryByteLength(classified.value) === undefined) {
        if (this.binaryFramesRequired) throw nonBinaryFrameError();
        // A chunk envelope whose id decodes to 0 is a frame that is not binary,
        // and its bytes do not show it: several encodings decode to 0.
        const maxNonBinary = this.limits.maxNonBinaryFrameBytes;
        if (bytes.byteLength > maxNonBinary)
          throw nonBinarySizeError(maxNonBinary);
      }
      return {
        kind: "frame",
        value: classified.value,
        receivedBytes: bytes.byteLength,
      };
    }

    const assembled = this.acceptChunk(
      classified.messageId,
      classified.index,
      classified.total,
      classified.data,
      bytes.byteLength,
    );
    if (assembled === undefined) return { kind: "pending" };

    // The assembled bytes get the same pre-scan the datagram got: they are a
    // frame the peer composed out of parts, and nothing has scanned them whole.
    const inner = this.decodeBounded(assembled, "reassembled");
    return {
      kind: "frame",
      value: reassembledFrameValue(inner),
      receivedBytes: assembled.byteLength,
    };
  }

  /** Wire-byte cap, then the binary-only shape where it is required, or
   * `maxNonBinaryFrameBytes` for a frame of another shape before then, then
   * structural pre-scan, then `unpack`. In that order. */
  private decodeBounded(
    bytes: Uint8Array,
    position: "datagram" | "reassembled",
  ): unknown {
    if (bytes.byteLength > this.limits.maxFrameBytes) {
      throw frameRefusalError(
        `exceeds its ${this.limits.maxFrameBytes}-byte size limit`,
      );
    }
    const maxNonBinary = this.limits.maxNonBinaryFrameBytes;
    if (
      (this.binaryFramesRequired || bytes.byteLength > maxNonBinary) &&
      !admitsBinaryOnlyFrame(bytes, position)
    ) {
      throw this.binaryFramesRequired
        ? nonBinaryFrameError()
        : nonBinarySizeError(maxNonBinary);
    }
    const refusal = scanFrameStructure(
      bytes,
      this.limits.maxReassemblyDepth,
      this.limits.maxStringBytes,
    );
    if (refusal !== undefined) {
      throw frameRefusalError(describeFrameStructureRefusal(refusal));
    }
    return unpackFrame(bytes);
  }

  /**
   * Retain one chunk against every cap, returning the joined frame once the last
   * ordinal lands and `undefined` while the frame is still incomplete.
   * `wireBytes` is the whole datagram's length, not the slice's: the envelope
   * around the slice is retained too while the reassembly is in flight.
   */
  private acceptChunk(
    messageId: number,
    index: number,
    total: number,
    data: Uint8Array,
    wireBytes: number,
  ): Uint8Array | undefined {
    if (total > this.limits.maxChunks) {
      throw frameRefusalError(
        `exceeds its ${this.limits.maxChunks}-chunk reassembly limit`,
      );
    }
    let entry = this.inFlight.get(messageId);
    if (entry !== undefined && entry.total !== total) {
      throw reassemblyProtocolError(
        "one frame's chunks declare two different chunk counts",
      );
    }
    if (entry?.parts[index] !== undefined) {
      throw reassemblyProtocolError("a chunk index repeats one already sent");
    }
    const sliceBytes = (entry?.sliceBytes ?? 0) + data.byteLength;
    if (!this.binaryFramesRequired) {
      const firstSlice = index === 0 ? data : entry?.parts[0];
      // Each chunk still to come holds at least one byte.
      const chunksToCome = total - (entry?.count ?? 0) - 1;
      const smallestFrameBytes = sliceBytes + chunksToCome;
      if (
        firstSlice !== undefined &&
        smallestFrameBytes > this.limits.maxNonBinaryFrameBytes &&
        !admitsBinaryOnlyFrame(firstSlice, "reassembled")
      ) {
        throw nonBinarySizeError(this.limits.maxNonBinaryFrameBytes);
      }
    }
    if (entry === undefined) {
      while (this.inFlight.size >= this.limits.maxConcurrentReassemblies) {
        this.evictOldest();
      }
    }

    const charge = Math.max(wireBytes, this.limits.minChunkResidentBytes);
    if (this.bytesInFlight + charge > this.limits.maxFrameBytes) {
      throw frameRefusalError(
        `exceeds its ${this.limits.maxFrameBytes}-byte size limit`,
      );
    }

    if (entry === undefined) {
      entry = {
        total,
        parts: [],
        count: 0,
        sliceBytes: 0,
        bytes: 0,
      };
      this.inFlight.set(messageId, entry);
    }
    entry.sliceBytes = sliceBytes;
    entry.bytes += charge;
    this.bytesInFlight += charge;
    entry.parts[index] = data;
    entry.count += 1;
    if (entry.count < total) return undefined;

    this.release(messageId, entry);
    return concatChunks(entry.parts as Array<Uint8Array>);
  }

  private release(messageId: number, entry: Reassembly): void {
    this.bytesInFlight -= entry.bytes;
    this.inFlight.delete(messageId);
  }

  private evictOldest(): void {
    const oldest = this.inFlight.entries().next().value;
    if (oldest === undefined) return;
    this.release(oldest[0], oldest[1]);
  }
}

class BoundedInboundFramesWithBounds extends BoundedInboundFrames {
  override readonly limits: InboundFrameLimits;

  constructor(overrides: InboundBoundOverrides) {
    super();
    const spec = SPEC_INBOUND_FRAME_LIMITS;
    this.limits = Object.freeze({
      maxFrameBytes: overrides.maxFrameBytes ?? spec.maxFrameBytes,
      maxConcurrentReassemblies:
        overrides.maxConcurrentReassemblies ?? spec.maxConcurrentReassemblies,
      maxReassemblyDepth:
        overrides.maxReassemblyDepth ?? spec.maxReassemblyDepth,
      maxChunks: overrides.maxChunks ?? spec.maxChunks,
      minChunkResidentBytes:
        overrides.minChunkResidentBytes ?? spec.minChunkResidentBytes,
      maxStringBytes: overrides.maxStringBytes ?? spec.maxStringBytes,
      maxNonBinaryFrameBytes:
        overrides.maxNonBinaryFrameBytes ?? spec.maxNonBinaryFrameBytes,
    });
  }
}

/**
 * A {@link BoundedInboundFrames} with some limits lowered, so a suite can reach
 * a bound without sending hundreds of MiB.
 * @internal
 */
export function boundedInboundFramesWithBounds(
  overrides: InboundBoundOverrides,
): BoundedInboundFrames {
  return new BoundedInboundFramesWithBounds(overrides);
}
