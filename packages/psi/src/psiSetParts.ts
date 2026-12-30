// A cascade or count-only round sends each PSI set -- the setup, the request,
// the response -- as one or more parts, each a binary frame within the
// partner's per-frame receive bound. The receiver joins a request's or a
// response's parts before the element scan and decode, and scans a setup's
// part by part as it hands each to the engine's match. Every part begins with
// the same fixed header, so a missing, repeated, or inconsistent part is
// refused from the header alone, and the set's declared length is held to a
// bound derived from the authenticated record counts before any buffer for it
// is allocated or any of it reaches the engine (docs/spec/LINKAGE_MESSAGES.md, "A PSI
// set is sent in parts").
import {
  MAX_FRAME_SIZE_BYTES,
  MAX_PSI_DECODE_ELEMENTS,
} from "@alcove/connection/frameSize";
import { fileSyncMessageFileBytes } from "@alcove/connection/fileSyncOutboundBound";
import {
  binaryPackByteStringLength,
  PSI_ENCODED_ELEMENT_BYTES,
  PSI_SET_MAX_FRAMING_BYTES,
  webrtcFrameExceedsBound,
} from "@alcove/connection/webrtcOutboundBound";
import {
  PartnerProtocolRefusalError,
  RoundCapacityError,
} from "@alcove/errors/errors";
import {
  PARTNER_SET_OVER_CAPACITY_ABORT_REASON,
  partnerAbortOrConnectionEnd,
  sendAbort,
} from "@alcove/connection/partnerAbortFrame";
import { connectionEndReader } from "@alcove/connection/messageConnection";
import { receivePsiBinaryFrame } from "./internal/psiBinaryFrame.ts";
import { asResponseLengthRefusal } from "./internal/responseLengthRefusal.ts";

import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { PsiFrameHandOff } from "./psiEngine.ts";

/**
 * Bytes of the header every part of a PSI set begins with: the part's index
 * and the set's part count, each an unsigned 32-bit integer, then the set's
 * byte length, an unsigned 64-bit integer, all big-endian.
 * @internal
 */
export const PSI_SET_PART_HEADER_BYTES = 16;

const MAX_PART_COUNT = 0xffff_ffff;

/**
 * The most bytes a received PSI set may declare when its message kind may hold
 * at most `elementBound` elements: {@link PSI_ENCODED_ELEMENT_BYTES} per element
 * plus {@link PSI_SET_MAX_FRAMING_BYTES}. The element count is the smaller of
 * `elementBound` and {@link MAX_PSI_DECODE_ELEMENTS}, the two ceilings the
 * element scan applies once the parts are joined.
 * @internal
 */
export function psiSetByteBound(elementBound: number): number {
  return (
    Math.min(elementBound, MAX_PSI_DECODE_ELEMENTS) *
      PSI_ENCODED_ELEMENT_BYTES +
    PSI_SET_MAX_FRAMING_BYTES
  );
}

/**
 * The refusal a party raises at the first part of a partner's set whose
 * declared length is within what the agreed record counts admit but over the
 * `ceilingElements` values of its receive ceiling.
 */
export function partnerSetOverCeilingMessage(ceilingElements: number): string {
  return (
    "Too large for this browser: your partner's set for this linkage key " +
    `holds more than the ${ceilingElements} values a browser exchange can ` +
    "match, so the exchange stopped before receiving it and told your " +
    "partner. Ask your partner to split their input into smaller files and " +
    "run one exchange for each, or run this exchange with the command-line " +
    "application on a host with enough memory."
  );
}

/**
 * The largest length a frame, envelope included, can have and still pack to a
 * frame a WebRTC receiver bounded at `maxFrameBytes` admits; 0 when none fits.
 */
function largestWebRtcFrameBytes(maxFrameBytes: number): number {
  let admitted = 0;
  let refused = maxFrameBytes + 1;
  while (refused - admitted > 1) {
    const mid = Math.floor((admitted + refused) / 2);
    if (webrtcFrameExceedsBound(binaryPackByteStringLength(mid), maxFrameBytes))
      refused = mid;
    else admitted = mid;
  }
  return admitted;
}

/**
 * How many set bytes one part sent on `conn` holds: the most that fits the
 * per-frame bound the partner's receive path applies, after the part header
 * and the connection's envelope. A WebRTC channel's bound is its partner's
 * frame bound, a file-sync channel's the message-file bound; a connection
 * stating neither is held to {@link MAX_FRAME_SIZE_BYTES}. The one place the
 * part size is chosen.
 */
export function psiSetPartPayloadBytes(conn: MessageConnection): number {
  // The envelope a frame of at most `bound` bytes takes is at most the one a
  // frame of `bound` takes.
  const envelopeBytes = (bound: number): number =>
    conn.outboundFrameOverheadBytes?.(bound) ?? 0;
  const candidates: Array<number> = [];
  const webRtcBound = conn.outboundWebRtcFrameBound?.();
  if (webRtcBound !== undefined) {
    const frameBytes = largestWebRtcFrameBytes(webRtcBound);
    candidates.push(
      frameBytes - envelopeBytes(frameBytes) - PSI_SET_PART_HEADER_BYTES,
    );
  }
  const fileBound = conn.outboundFileSyncFrameBound?.();
  if (fileBound !== undefined)
    candidates.push(
      fileBound -
        fileSyncMessageFileBytes(
          PSI_SET_PART_HEADER_BYTES,
          envelopeBytes(fileBound),
        ),
    );
  if (candidates.length === 0)
    candidates.push(
      MAX_FRAME_SIZE_BYTES -
        envelopeBytes(MAX_FRAME_SIZE_BYTES) -
        PSI_SET_PART_HEADER_BYTES,
    );
  const payloadBytes = Math.min(...candidates);
  if (payloadBytes < 1)
    throw new Error(
      "the connection's frame bound leaves no room for a PSI set part: " +
        `${payloadBytes} bytes after its header and envelope`,
    );
  return payloadBytes;
}

/**
 * The per-frame bound the connection states: the data-channel bound on WebRTC,
 * the message-file bound on file sync, the lesser where it states both, and
 * {@link MAX_FRAME_SIZE_BYTES} where it states neither.
 */
export function statedFrameBound(conn: MessageConnection): number {
  return Math.min(
    conn.outboundWebRtcFrameBound?.() ?? MAX_FRAME_SIZE_BYTES,
    conn.outboundFileSyncFrameBound?.() ?? MAX_FRAME_SIZE_BYTES,
  );
}

/**
 * The frames that send `set` in parts of at most `payloadBytes` set bytes
 * each, in order, built one at a time. An empty set is one part with no set
 * bytes.
 */
export function* psiSetParts(
  set: Uint8Array,
  payloadBytes: number,
): Generator<Uint8Array> {
  const count = Math.max(1, Math.ceil(set.byteLength / payloadBytes));
  if (count > MAX_PART_COUNT)
    throw new Error(
      `a PSI set of ${set.byteLength} bytes needs ${count} parts`,
    );
  for (let index = 0; index < count; index++) {
    const payload = set.subarray(
      index * payloadBytes,
      (index + 1) * payloadBytes,
    );
    const part = new Uint8Array(PSI_SET_PART_HEADER_BYTES + payload.byteLength);
    const header = new DataView(part.buffer);
    header.setUint32(0, index);
    header.setUint32(4, count);
    header.setBigUint64(8, BigInt(set.byteLength));
    part.set(payload, PSI_SET_PART_HEADER_BYTES);
    yield part;
  }
}

/** Sends `set` on `conn` in parts sized by {@link psiSetPartPayloadBytes}. */
export async function sendPsiSet(
  conn: MessageConnection,
  set: Uint8Array,
): Promise<void> {
  for (const part of psiSetParts(set, psiSetPartPayloadBytes(conn)))
    await conn.send(part);
}

/**
 * A limit on a received set's declared length, with what it derives from,
 * which the refusal names after the byte count ("over the N <source>").
 */
export interface PsiSetByteLimit {
  readonly bytes: number;
  readonly source: string;
  /**
   * Set where `bytes` is the request a response answers, so a set declaring
   * more is refused for its length ({@link asResponseLengthRefusal}).
   */
  readonly answersRequest?: boolean;
}

/** This party's own ceiling on a received set: its bytes and the element count they are derived from. */
export interface PsiSetCapacity {
  readonly setBytes: number;
  readonly elements: number;
}

/**
 * Takes each part's set bytes, in order, as {@link receivePsiSetInPieces}
 * admits them, with the set's declared byte length.
 */
export type PsiSetPieceSink = (
  piece: Uint8Array,
  setBytes: number,
) => void | Promise<void>;

/**
 * Weighs the stated byte length of a set about to be joined from several parts
 * against the memory this process has. A throw or a rejection refuses the set.
 * `connectionEnd` reads the error that ended the connection, or undefined
 * while it is open: a check that waits reads it after each wait and throws what
 * it returns.
 */
export type JoinedSetCheck = (
  setBytes: number,
  connectionEnd: () => Error | undefined,
) => void | Promise<void>;

/**
 * Receives one PSI set sent by {@link sendPsiSet} and returns its bytes,
 * joined. The checks are {@link receivePsiSetInPieces}'s; the buffer the parts
 * are joined into is allocated once the first part has passed them.
 *
 * @param checkJoinedSet - Called at the first part of a set in several parts,
 *   before that buffer is allocated, and awaited. Where it throws or rejects,
 *   the error propagates, and the partner is sent
 *   {@link PARTNER_SET_OVER_CAPACITY_ABORT_REASON} if the connection is open.
 *   Where the error is the one that ended the connection, a partner's abort
 *   that arrived before the end is raised in its place.
 */
export async function receivePsiSet(
  conn: MessageConnection,
  participantId: string,
  what: string,
  maxSetBytes: number | PsiSetByteLimit,
  capacity?: PsiSetCapacity,
  checkJoinedSet?: JoinedSetCheck,
): Promise<Uint8Array> {
  let set: Uint8Array | undefined;
  let filled = 0;
  await receivePsiSetInPieces(
    conn,
    participantId,
    what,
    maxSetBytes,
    capacity,
    async (piece, setBytes) => {
      if (set === undefined) {
        if (piece.byteLength === setBytes) set = piece;
        else {
          const connectionEnd = connectionEndReader(conn);
          try {
            await checkJoinedSet?.(setBytes, connectionEnd);
          } catch (error) {
            const ended = connectionEnd();
            if (ended === undefined)
              await sendAbort(conn, [PARTNER_SET_OVER_CAPACITY_ABORT_REASON]);
            // Read here, before a single-pass receiver restores the queue's
            // own bound, which can drop the frames queued behind the set.
            throw await partnerAbortOrConnectionEnd(conn, ended, error);
          }
          set = new Uint8Array(setBytes);
        }
      }
      if (set !== piece) set.set(piece, filled);
      filled += piece.byteLength;
    },
  );
  return set ?? new Uint8Array(0);
}

/**
 * How the engine may take `set`, which {@link receivePsiSet} returned from
 * `conn`. A set joined from several parts fills a buffer of its own, so it
 * moves. A set of one part is a view of its frame, past the part's header: it
 * moves over file-sync, where each message is read into a buffer nothing else
 * holds (docs/spec/FILE_SYNC_MEMORY.md, The hand-off over file-sync), and is
 * copied elsewhere, where a frame may share its buffer.
 */
export function receivedSetHandOff(
  conn: MessageConnection,
  set: Uint8Array,
): PsiFrameHandOff {
  return {
    transfer:
      set.byteLength === set.buffer.byteLength ||
      conn.outboundFileSyncFrameBound?.() !== undefined,
  };
}

/**
 * Receives one PSI set sent by {@link sendPsiSet}, handing each part's set
 * bytes to `takePiece` once that part's header has passed every check below,
 * so no part a check refuses, and none after it, reaches `takePiece`. Each
 * part is read as {@link receivePsiBinaryFrame} reads a frame, so a partner's
 * abort in place of any part ends the round as a peer abort. The set's
 * declared length is checked against `maxSetBytes` at the first part, and
 * each part's header against the part expected next and against the first
 * part's. A part with no set bytes is refused unless it is the only part of an
 * empty set, so a partner cannot hold the receive reading empty parts. Any
 * deviation is a {@link PartnerProtocolRefusalError}, and so is a set whose
 * parts end short of its declared length, refused after its last part is
 * taken.
 *
 * A set whose declared length is within `maxSetBytes` but over
 * `capacity.setBytes` is this party's own limit rather than a deviation: the
 * partner is sent {@link PARTNER_SET_OVER_CAPACITY_ABORT_REASON} and a
 * {@link RoundCapacityError} is raised at the first part.
 *
 * @param what - The set the round awaits, named in every refusal.
 * @param maxSetBytes - The most bytes the set may hold under the protocol:
 *   {@link psiSetByteBound} of the agreed record counts, or a
 *   {@link PsiSetByteLimit} naming another source.
 * @param capacity - This party's own ceiling on the set, when it is under
 *   `maxSetBytes`.
 */
export async function receivePsiSetInPieces(
  conn: MessageConnection,
  participantId: string,
  what: string,
  maxSetBytes: number | PsiSetByteLimit,
  capacity: PsiSetCapacity | undefined,
  takePiece: PsiSetPieceSink,
): Promise<void> {
  const limit =
    typeof maxSetBytes === "number"
      ? { bytes: maxSetBytes, source: "the agreed record counts admit" }
      : maxSetBytes;
  const refuse = (detail: string): PartnerProtocolRefusalError =>
    new PartnerProtocolRefusalError(
      `${participantId} protocol error: inbound PSI ${what} ${detail}`,
    );
  let count = 1;
  let setBytes = 0;
  let filled = 0;
  for (let expected = 0; expected < count; expected++) {
    const part = await receivePsiBinaryFrame(conn, participantId, what);
    if (part.byteLength < PSI_SET_PART_HEADER_BYTES)
      throw refuse(`part ${expected} is shorter than its header`);
    const header = new DataView(
      part.buffer,
      part.byteOffset,
      PSI_SET_PART_HEADER_BYTES,
    );
    const index = header.getUint32(0);
    const declaredCount = header.getUint32(4);
    const declaredBytes = header.getBigUint64(8);
    if (index < expected) throw refuse(`repeats part ${index}`);
    if (index > expected) throw refuse(`is missing part ${expected}`);
    if (expected === 0) {
      if (declaredBytes > BigInt(limit.bytes)) {
        const refusal = refuse(
          `declares ${declaredBytes} bytes, over the ${limit.bytes} ` +
            limit.source,
        );
        throw limit.answersRequest === true
          ? asResponseLengthRefusal(refusal)
          : refusal;
      }
      if (capacity !== undefined && declaredBytes > BigInt(capacity.setBytes)) {
        await sendAbort(conn, [PARTNER_SET_OVER_CAPACITY_ABORT_REASON]);
        throw new RoundCapacityError(
          partnerSetOverCeilingMessage(capacity.elements),
        );
      }
      setBytes = Number(declaredBytes);
      count = declaredCount;
      if (count < 1 || count > Math.max(1, setBytes))
        throw refuse(`declares ${count} parts for a set of ${setBytes} bytes`);
    } else if (declaredCount !== count || declaredBytes !== BigInt(setBytes)) {
      throw refuse(`part ${index} declares a different set than part 0`);
    }
    const payload = part.subarray(PSI_SET_PART_HEADER_BYTES);
    if (payload.byteLength === 0 && setBytes > 0)
      throw refuse(`part ${index} holds no set bytes`);
    if (payload.byteLength > setBytes - filled)
      throw refuse(`part ${index} runs past the set's declared length`);
    await takePiece(payload, setBytes);
    filled += payload.byteLength;
  }
  if (filled !== setBytes)
    throw refuse("ends short of the set's declared length");
}
