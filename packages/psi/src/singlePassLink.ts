import type { PSIParticipant } from "./participant.ts";
import type { PsiFrameHandOff } from "./psiEngine.ts";
import type { AssociationTable } from "@alcove/linkage-terms/associationTable";
import {
  connectionEndReader,
  type MessageConnection,
} from "@alcove/connection/messageConnection";
import {
  MAX_PSI_DECODE_ELEMENTS,
  MAX_SINGLE_PASS_SET_ELEMENTS,
} from "@alcove/connection/frameSize";
import {
  localPartyFansOut,
  partyFansOut,
  singlePassReplyByteCap,
  singlePassRequestByteCap,
} from "./singlePassSizing.ts";
import {
  singlePassCeilingBreach,
  valueSlots,
  type SinglePassPartySize,
} from "@alcove/failure-causes/singlePassSize";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import {
  roundDiagonalClosureSteps,
  type EntityClusterSummary,
} from "./entityClosure.ts";
import {
  FAN_OUT_CANDIDATES_PER_ELEMENT,
  type KeyCandidates,
} from "@alcove/linkage-terms/fanOutFunctions";
import type { LinkageCardinality } from "@alcove/linkage-terms/linkageTermsPolicy";
import {
  assertPartnerIndexTable,
  assertPartnerPairTable,
  partnerProtocolError,
} from "./internal/partnerIndices.ts";
import {
  InternalConsistencyError,
  RoundSetLimitError,
  UsageError,
  markStatesItsOwnNextStep,
} from "@alcove/errors/errors";
import { receivePsiBinaryFrame } from "./internal/psiBinaryFrame.ts";
import { abortOnResponseLengthRefusal } from "./internal/responseLengthRefusal.ts";
import {
  MAX_ABORT_FRAME_AFTER_TERMS_BYTES,
  PSI_SET_TOO_LARGE_ABORT_REASON,
  abortOnFailure,
  sendAbort,
} from "@alcove/connection/partnerAbortFrame";
import {
  WORD_LIST_BODY_PREFIX_BYTES,
  sendMatchedListWithin,
  type BinaryListSource,
} from "./matchedListParts.ts";
import {
  PSI_SET_PART_HEADER_BYTES,
  psiSetByteBound,
  psiSetPartPayloadBytes,
  receivePsiSet,
  sendPsiSet,
  statedFrameBound,
} from "./psiSetParts.ts";
import {
  RESOLVED_TABLE_LAYOUT,
  receiveWordList,
  wordListEntryBytes,
  wordListSource,
} from "./uint32ListParts.ts";
import { fileSyncMessageFileBytes } from "@alcove/connection/fileSyncOutboundBound";
import { EventLoopPacer, runPaced } from "@alcove/large-collections/eventLoop";
import { getLoggerForVerbosity } from "@alcove/untrusted-text/logger";
import { ISSUES_URL } from "@alcove/errors/projectLinks";
import {
  multiplicitySides,
  singlePassResolves,
} from "./internal/linkageCardinality.ts";
import type { IndexableIterable } from "./roundSet.ts";
import type { SessionBounds } from "./cascadeLink.ts";
import {
  localKeyCells,
  getDistinctValuesAndIndices,
  getSortedDistinctValueIndices,
  decodeFixedWidthIndexTable,
  decodeRaggedIndexTable,
} from "./singlePassIndexTable.ts";
import {
  MatchedValues,
  singlePassCascadeReplaySteps,
} from "./internal/singlePassReplay.ts";
import {
  encodeSinglePassReply,
  decodeSinglePassReply,
  SINGLE_PASS_REPLY_LENGTH_FIELDS_BYTES,
  singlePassReplyTailBytes,
  encodeSinglePassReplyTail,
  decodeSinglePassReplyTail,
  singlePassReplyParts,
} from "./singlePassReplyCodec.ts";

/**
 * Refuses a single-pass run whose declared sizes pass `valueSlotCeiling`, set
 * where a browser is a party, as a {@link UsageError}
 * tagged with the `single-pass-over-limit` cause
 * (docs/spec/SINGLE_PASS_CEILING.md, The single-pass dataset ceiling). Both
 * parties call it on the same authenticated counts before either sends a
 * single-pass frame, so both stop and neither waits. The exchange calls it at
 * the terms exchange, ahead of the memory checks. The partner's cleaning is
 * invisible here, so its fan-out fact rests on the agreed width alone.
 */
export function refuseSinglePassOverCeiling(
  numLinkageKeys: number,
  local: SinglePassPartySize,
  localFansOut: boolean,
  partner: SinglePassPartySize,
  {
    valueSlotCeiling: ceiling,
    cascadeFits,
  }: Pick<SinglePassSessionBounds, "valueSlotCeiling" | "cascadeFits">,
): void {
  if (ceiling === undefined) return;
  if (singlePassCeilingBreach(local, partner, ceiling) === undefined) return;
  const cause = {
    kind: "single-pass-over-limit",
    limit: "value-slots",
    local,
    partner,
    limitSlots: ceiling,
    ...(localFansOut ? { localFansOut: true as const } : {}),
    ...(partyFansOut(numLinkageKeys, partner)
      ? { partnerFansOut: true as const }
      : {}),
    ...(cascadeFits === true ? { cascadeFits: true as const } : {}),
  } as const;
  throw markFailureCause(new UsageError(failureCauseSentence(cause)), cause);
}

// Over file-sync a frame's real size is known only after masking, and the
// counts bound it from above without deciding it: a run can fit where its counts
// would not. So a frame larger than one message can be on this connection (the
// AEAD's limit) is refused here, ahead of the write, and the partner parked on it
// is told.
async function refuseSinglePassFrameOverCeiling(
  conn: MessageConnection,
  frame: "reply" | "request",
  frameBytes: number,
): Promise<void> {
  if (conn.outboundFileSyncFrameBound?.() === undefined) return;
  const ceiling = conn.frameCeilingBytes?.();
  if (ceiling === undefined || frameBytes <= ceiling) return;
  await sendAbort(conn, [PSI_SET_TOO_LARGE_ABORT_REASON]);
  const cause = {
    kind: "single-pass-over-limit",
    limit: "frame",
    frame,
    frameBytes,
    limitBytes: ceiling,
  } as const;
  throw markFailureCause(new UsageError(failureCauseSentence(cause)), cause);
}

/**
 * Whether a single-pass message whose cap the counts derive is `capBytes`
 * travels in parts on `conn`: where the connection states no file-sync bound
 * and the cap passes the largest frame its per-frame bound admits after the
 * envelope. Both parties derive it from the same cap and the same stated
 * bound, so a message within that bound stays one frame
 * (docs/spec/LINKAGE_MESSAGES.md, Single-pass messages in parts).
 */
export function singlePassMessageInParts(
  conn: MessageConnection,
  capBytes: number,
): boolean {
  if (conn.outboundFileSyncFrameBound?.() !== undefined) return false;
  return capBytes > psiSetPartPayloadBytes(conn) + PSI_SET_PART_HEADER_BYTES;
}

/**
 * The inbound queue bytes a single-pass reply whose cap is `capBytes` can
 * take on `conn` when it travels in parts, sent back to back with no receive
 * between: its setup, response and tail each in parts, together at most three
 * parts more than their bytes fill whole, and the frame in hand, each frame at
 * the stated per-frame bound (docs/spec/TRANSPORT_BOUNDS.md, "WebRTC
 * data-channel inbound bound").
 */
export function singlePassReplyQueueBytes(
  conn: MessageConnection,
  capBytes: number,
): number {
  const setBytes = Math.max(
    0,
    capBytes - SINGLE_PASS_REPLY_LENGTH_FIELDS_BYTES,
  );
  const frames = Math.floor(setBytes / psiSetPartPayloadBytes(conn)) + 3 + 1;
  return frames * statedFrameBound(conn);
}

// Sets the read gate to the message file a frame of `frameBytes` is written as,
// with its header and envelope, and never below the one an abort frame is
// written as: the partner may send an abort in the frame's place.
function setSinglePassReadGate(
  conn: MessageConnection,
  frameBytes: number,
): void {
  const gateBytes = Math.max(frameBytes, MAX_ABORT_FRAME_AFTER_TERMS_BYTES);
  conn.setInboundFrameCap?.(
    fileSyncMessageFileBytes(
      gateBytes,
      conn.outboundFrameOverheadBytes?.(gateBytes) ?? 0,
    ),
  );
}

// Clears the read gate and restores the queue bound the reply was read under.
// Frames the partner queued past the restored bound are refused once the
// reply is read; on a run already failing, its own error is the one raised.
function releaseSinglePassReplyBounds(
  conn: MessageConnection,
  replyRead: boolean,
): void {
  conn.setInboundFrameCap?.(undefined);
  try {
    conn.holdInboundQueueBytes?.(undefined);
  } catch (error) {
    if (replyRead) throw error;
  }
}

// The diagnosis for the send-time reply-cap check, which is not an
// over-ceiling condition: the ceiling gate has already cleared both parties'
// declared sizes, so no dataset either operator controls moves it. It is an
// InternalConsistencyError whose message states its own next step (report it),
// so its instance is marked (docs/spec/CLI_EVENTS.md, The internal-fault code).
function singlePassReplyOverCapMessage(
  id: string,
  replyBytes: number,
  replyCap: number,
): string {
  return (
    `${id}: single-pass built a reply of ${replyBytes} byte(s), above the ` +
    `${replyCap} byte(s) both parties derive from their declared sizes, ` +
    "though both datasets are within the single-pass limit. Report it " +
    `at ${ISSUES_URL} with this message.`
  );
}

// Forces a major collection where the runtime exposes a global gc, lowering
// the single-pass peak RSS
// (docs/spec/SINGLE_PASS_CEILING.md, The single-pass dataset ceiling). Called
// only at coarse phase boundaries, never per element or per key, so its pause
// is negligible beside the curve operations it follows.
function relieveTransientMemory(): void {
  (globalThis as typeof globalThis & { gc?: () => void }).gc?.();
}

// A file-sync message is read into a buffer of its own, which the connection
// keeps no hold on once it delivers it, so the partner's request or reply is
// moved to the engine rather than copied (docs/spec/FILE_SYNC_MEMORY.md, The hand-off
// over file-sync). Elsewhere a frame may share its buffer.
function handOffOverFileSync(fileSync: boolean): PsiFrameHandOff | undefined {
  return fileSync ? { transfer: true } : undefined;
}

/**
 * The most elements a single-pass party's own set may hold on this connection:
 * over file-sync the single-pass set maximum, which the reply's uint32 lengths
 * state; elsewhere the protocol's per-set maximum.
 */
export function singlePassOwnSetMaximum(conn: MessageConnection): number {
  return conn.outboundFileSyncFrameBound?.() !== undefined
    ? MAX_SINGLE_PASS_SET_ELEMENTS
    : MAX_PSI_DECODE_ELEMENTS;
}

/**
 * The session state {@link linkViaSinglePassPSI} derives every one of its bounds
 * from: the per-key widths the AGREED terms declare, which both parties derive
 * identically with no advertisement, and the two parties' declared record counts,
 * exchanged over the encrypted channel. Nothing here is read from an inbound
 * linkage frame, so both parties compute the same numbers and reach the same
 * verdicts.
 */
export interface SinglePassSessionBounds extends SessionBounds {
  /**
   * The factor this party's own standardization multiplies its record count
   * by (`localFanOutFactor`, fanOutFunctions.ts). This party's DECLARED
   * record count -- what it declared on the terms exchange, and what the
   * partner holds it to -- is its row count times this factor, so the two
   * are derived here from the data rather than passed in and left to
   * diverge from it. It widens the per-cell bound this party's own table
   * build is held to by exactly that declared multiple, and it is what
   * makes this party ship the ragged layout when its local cleaning fans
   * out but the agreed terms declare no width.
   */
  readonly localFanOutFactor: number;
  /**
   * The most value slots either party may declare
   * ({@link singlePassValueSlotCeiling}), or absent where none applies.
   */
  readonly valueSlotCeiling?: number;
  /**
   * Whether both parties' sets would fit in a cascade over the same terms, for
   * the advice of a refusal over {@link valueSlotCeiling}.
   */
  readonly cascadeFits?: boolean;
}

/**
 * The stage ids {@link linkViaSinglePassPSI} passes to its `setStage` callback,
 * one per phase of its single round trip. `describeExchangeStages` does not
 * enumerate them -- which of them a party emits follows the role the handshake
 * resolves -- so a front end that labels its stage events reads the ids from
 * here.
 */
export const SINGLE_PASS_STAGE_IDS = {
  encryptingOwnData: "encrypting my data",
  encryptingPartnerData: "doubly-encrypting partner's data",
  identifyingSharedValues: "identifying shared elements",
} as const;

/**
 * What {@link linkViaSinglePassPSI} passes to `setStage` last: the end of its
 * round rather than a stage, so a front end skips it.
 */
export const SINGLE_PASS_END_MARKER = "done";

/** One of the stage ids in {@link SINGLE_PASS_STAGE_IDS}. */
export type SinglePassStageId =
  (typeof SINGLE_PASS_STAGE_IDS)[keyof typeof SINGLE_PASS_STAGE_IDS];

/**
 * The single-pass linkage strategy: an alternative to {@link linkViaPSI} that
 * produces the same matched row pairs but uses one network round-trip instead of
 * one per linkage key. exchange.ts chooses between the two on `linkageStrategy`.
 *
 * Keys are applied in order, most precise first; a record matched on an
 * earlier key is set aside before later keys are tried (this is the
 * "cascade"). Here the sender sends, in one shot, which of its records
 * share a value under each key -- all records and all keys -- and the
 * receiver replays that whole cascade itself, needing the full picture
 * because whether a value is unique depends on which records earlier keys
 * already set aside. Along the way the receiver sees some matches a less
 * precise key would make that the step-by-step cascade would have
 * discarded, but only the cascade-equivalent result is returned. Wire
 * format and the extra disclosure this costs: docs/spec/PROTOCOL.md; the
 * PSI building blocks it calls are on {@link PSIParticipant}.
 *
 * This is the one strategy fan-out matching is specified for, so `data` may
 * yield a record a candidate SET for a key: every candidate enters the
 * round as its own PSI entry, the within-round uniqueness rule applies per
 * VALUE, and the record-level pairing is resolved by the deterministic
 * sweep in {@link singlePassCascadeReplaySteps}.
 *
 * It matches every deduplicating cardinality as well as `one-to-one`, over
 * the same frames: the index table already holds each party's per-(key,
 * record) candidates, so which side keeps a value several of its records
 * hold is a rule of the receiver's replay rather than anything on the wire
 * (docs/spec/DEDUPLICATING_MATCHES.md, The per-side rules). Under `many-to-many` both
 * sides keep them, the receiver holds its own pairs to the round-diagonal
 * closure over the round's blocks, and the sender -- which reads no round
 * and no block -- holds the table it receives to a pair-count bound of its
 * own rows times the partner's declared record count
 * ({@link ./utils/partnerIndices.assertPartnerPairTable}), neither half
 * keeping the distinctness that pins a length under every other
 * cardinality. {@link singlePassResolves} stays the strategy's fail-closed
 * half for a cardinality it does not resolve, holding for a direct caller
 * below the agreed-terms boundary.
 *
 * @param bounds - The authenticated session state every derived bound
 *   reads; see {@link SinglePassSessionBounds}. Together they fix the
 *   per-exchange frame cap, the abort-if-over-ceiling gate, and which of
 *   the two message-2 index-table layouts the sender ships -- identically
 *   on both parties.
 * @param withholdSenderTable - When `true`, the receiver suppresses message
 *   3 (the sender's association-table half) ENTIRELY and the sender skips
 *   awaiting it, so a non-receiving, no-payload helper never learns its own
 *   membership. Both parties pass the same value, derived from symmetric
 *   authenticated session state (see {@link withholdsSenderAssociationTable}
 *   and its caller in exchange.ts), keeping the suppress and the skip in
 *   lockstep. Defaults to `false`. When it withholds, the sender returns an
 *   empty table `[[], []]` -- it does not learn its matches, which is the
 *   blindness this realizes.
 * @param reportEntityClusters - Optional callback handed the operator
 *   diagnostic over the run's entity clusters, once the closure check has
 *   passed. Invoked on the RECEIVER under `"many-to-many"` alone: every
 *   other cardinality forms no blocks, and the sender holds neither the
 *   rounds nor the blocks a cluster's value count is read from.
 * @param checkOwnValues - Optional check handed the count of this party's
 *   own distinct values once they are gathered, before any is masked. A
 *   throw refuses the run.
 */
export async function linkViaSinglePassPSI(
  protocol: {
    cardinality: LinkageCardinality;
  },
  participant: PSIParticipant,
  conn: MessageConnection,
  data: Array<IndexableIterable<KeyCandidates>>,
  bounds: SinglePassSessionBounds,
  withholdSenderTable: boolean = false,
  verbosity: number = 0,
  setStage?: (id: string) => void,
  reportEntityClusters?: (summary: EntityClusterSummary) => void,
  checkOwnValues?: (distinctValues: number) => void | Promise<void>,
): Promise<AssociationTable> {
  if (participant.config.role === "either")
    throw new InternalConsistencyError("the participant's role is unresolved");
  if (!singlePassResolves(protocol.cardinality)) {
    throw new InternalConsistencyError(
      `psi for cardinality '${protocol.cardinality}' not yet implemented`,
    );
  }
  // Which side of a round's incidence keeps its within-dataset duplicate values,
  // read off this party's own resolved label exactly as the cascade reads it. The
  // sender's copy is what its returned table is checked against, and the
  // receiver's is what its replay resolves under.
  const sides = multiplicitySides(protocol.cardinality);

  const log = getLoggerForVerbosity("link", verbosity);
  const stage = setStage ?? (() => {});
  const numLinkageKeys = data.length;
  // Guaranteed by the schema (linkageKeys is .min(1)); checked so a direct caller
  // with empty data cannot make the receiver's frame-length guard below vacuous.
  if (numLinkageKeys < 1)
    throw new InternalConsistencyError(
      `${participant.id}: single-pass requires at least one linkage key`,
    );

  log.debug(
    `${participant.id}: linking using ${numLinkageKeys} key(s) via ` +
      `single-pass PSI`,
  );

  const { partnerRecordCount, keyWidths, localFanOutFactor } = bounds;

  if (keyWidths.length !== numLinkageKeys)
    throw new InternalConsistencyError(
      `${participant.id}: single-pass was given ${keyWidths.length} declared ` +
        `key width(s) for ${numLinkageKeys} linkage key(s)`,
    );

  // The effective key count both parties derive from the agreed terms: the sum of
  // the per-key widths, with no advertisement to reconcile, so one value serves
  // both sides of every derived bound.
  const effectiveKeyCount = keyWidths.reduce((sum, width) => sum + width, 0);

  // The per-cell bound this party's own table build is held to. The local factor
  // rides this party's DECLARED RECORD COUNT rather than the agreed width, so the
  // two multiply back to exactly the slot bound the partner derives.
  const localCellWidths = keyWidths.map((width) => width * localFanOutFactor);

  // The layout this party's own index table takes: ragged when a record may hold
  // several candidates for a key -- because the agreed terms declare width, or
  // because this party's own cleaning fans out -- fixed-width otherwise. The
  // discriminant is the declaration rather than the data, so the build refuses a
  // cell wider than what was declared instead of silently outgrowing the slot
  // bound derived from it.
  const localFansOut = localPartyFansOut(
    numLinkageKeys,
    effectiveKeyCount,
    localFanOutFactor,
  );

  // Over file-sync a set is held to what the reply's uint32 lengths state;
  // elsewhere, to the protocol's per-set maximum.
  const fileSync = conn.outboundFileSyncFrameBound?.() !== undefined;
  const { distinctValues, columns, numRecords, slotCount } =
    await abortOnFailure(
      conn,
      (err) =>
        err instanceof RoundSetLimitError
          ? PSI_SET_TOO_LARGE_ABORT_REASON
          : undefined,
      () =>
        getDistinctValuesAndIndices(
          data,
          localFansOut,
          localCellWidths,
          singlePassOwnSetMaximum(conn),
        ),
    );
  await checkOwnValues?.(distinctValues.length);

  // Map (own count, partner count, role) -> (sender size, receiver size). Both
  // parties derive the SAME pair: the starter is the PSI sender, the joiner the
  // receiver. This is the authenticated session state the frame cap and the
  // over-ceiling gate read -- never the inbound frame.
  const isSender = participant.config.role === "starter";
  // What this party declared on the terms exchange: its rows times its own
  // fan-out factor, the same product the partner was handed.
  const localRecordCount = numRecords * localFanOutFactor;
  const localSize: SinglePassPartySize = {
    effectiveKeyCount,
    recordCount: localRecordCount,
  };
  const partnerSize: SinglePassPartySize = {
    effectiveKeyCount,
    recordCount: partnerRecordCount,
  };
  const senderSize = isSender ? localSize : partnerSize;
  const receiverSize = isSender ? partnerSize : localSize;

  // The value slots this party's own data actually occupies must fit the
  // bound its declaration claims: the partner's decode, its element bounds,
  // and its read gate are all derived from that claim, so exceeding it
  // would have the partner reject a frame this party built. A candidate
  // producer whose width the declared factors do not account for lands
  // here rather than on the wire -- a producer outside
  // FAN_OUT_FUNCTION_NAMES, which `declaredKeyWidth` (fanOutFunctions.ts)
  // has no factor for. That producer is a configuration its operator can
  // change, so the refusal is usage-typed rather than internal.
  const localSlotBound = effectiveKeyCount * localRecordCount;
  if (slotCount > localSlotBound) {
    throw new UsageError(
      `${participant.id}: single-pass built ${slotCount} candidate value slot(s) across ` +
        `${numLinkageKeys} linkage key(s) and ${numRecords} record(s), more ` +
        `than the ${localSlotBound} your agreed linkage terms and declared ` +
        "record count allow. Drop the transform that expands one value " +
        "without being a declared fan-out function.",
    );
  }

  // The over-ceiling gate where a browser is a party, which the exchange
  // already applied at the terms exchange ahead of the memory checks. The
  // verdict is on the per-party budget, so the two parties' breach labels
  // mirror each other while the abort decision is the same on both. Between
  // two command-line parties there is no ceiling to apply: the memory check at
  // the terms exchange warns instead, and over file-sync the limits are the set
  // maximum, met before masking, and the AEAD's limit on one frame, which a
  // frame's real size meets after it (refuseSinglePassFrameOverCeiling).
  refuseSinglePassOverCeiling(
    numLinkageKeys,
    localSize,
    localFansOut,
    partnerSize,
    bounds,
  );

  if (participant.config.role === "starter") {
    // Need to send:
    // - this party's values, encrypted with own key ("setup" message)
    // - partner's data re-encrypted ("response")
    // - distinctValueIndexTable so partner knows how to reconstruct data

    // The read gate is set to the request cap the counts derive before the
    // setup is masked, and cleared once the request is read: a request over
    // the static cap waits unread until the receive below asks for it, and a
    // request read ahead under the static cap is held to the cap after.
    const requestCap = singlePassRequestByteCap(receiverSize);
    setSinglePassReadGate(conn, requestCap);
    let setup: Uint8Array;
    let permutation: Array<number>;
    let request: Uint8Array;
    try {
      stage(SINGLE_PASS_STAGE_IDS.encryptingOwnData);
      ({ setup, permutation } =
        await participant.createServerSetup(distinctValues));
      request = singlePassMessageInParts(conn, requestCap)
        ? await receivePsiSet(
            conn,
            participant.id,
            "request",
            Math.min(requestCap, psiSetByteBound(valueSlots(receiverSize))),
            undefined,
            participant.checkJoinedSet,
          )
        : await receivePsiBinaryFrame(conn, participant.id, "request");
    } finally {
      conn.setInboundFrameCap?.(undefined);
    }
    if (request.byteLength > requestCap) {
      throw partnerProtocolError(
        participant.id,
        `the single-pass request is ${request.byteLength} byte(s), above the ` +
          `${requestCap} byte(s) both parties derive from their declared sizes`,
      );
    }
    // Collect the setup-masking transients before the re-encryption masking.
    relieveTransientMemory();
    stage(SINGLE_PASS_STAGE_IDS.encryptingPartnerData);
    const requestBytes = request.byteLength;
    const response = await participant.processClientRequest(
      request,
      handOffOverFileSync(fileSync),
    );
    // createServerSetup sorted distinctValues; remap the index table into that
    // sorted order so its indices match the sorted setup message.
    const sortedDistinctValueIndices = getSortedDistinctValueIndices(
      columns,
      permutation,
      numRecords,
    );

    const replyBytes =
      SINGLE_PASS_REPLY_LENGTH_FIELDS_BYTES +
      setup.byteLength +
      response.byteLength +
      singlePassReplyTailBytes(sortedDistinctValueIndices.length);
    // Send-time check against the SAME derived cap the receiver's read gate
    // enforces (singlePassReplyByteCap), so the two are one computation.
    // The over-ceiling gate above already aborted the common case from the
    // counts alone; this is the safety check for a pathological build (an
    // unexpectedly large serialized element), since the derived cap
    // upper-bounds any legitimate reply. Its diagnosis is the
    // builder-versus-derivation one rather than the over-ceiling guidance,
    // which the gate above has already ruled out. The response term is the
    // request received, the bytes the receiver sent.
    const replyCap = singlePassReplyByteCap(
      numLinkageKeys,
      senderSize,
      receiverSize,
      requestBytes,
    );
    if (replyBytes > replyCap) {
      throw markStatesItsOwnNextStep(
        new InternalConsistencyError(
          singlePassReplyOverCapMessage(participant.id, replyBytes, replyCap),
        ),
      );
    }

    await refuseSinglePassFrameOverCeiling(conn, "reply", replyBytes);

    log.debug(`${participant.id}: sending combined single-pass reply`);
    if (singlePassMessageInParts(conn, replyCap)) {
      for (const part of singlePassReplyParts(
        setup,
        response,
        encodeSinglePassReplyTail(numRecords, sortedDistinctValueIndices),
        psiSetPartPayloadBytes(conn),
      ))
        await conn.send(part);
    } else {
      await conn.send(
        encodeSinglePassReply(
          setup,
          response,
          numRecords,
          sortedDistinctValueIndices,
        ),
      );
    }
    // Collect the response-masking and reply-build transients before idling on
    // the partner's table.
    relieveTransientMemory();

    if (withholdSenderTable) {
      // We are a non-receiving helper disclosing no payload: the receiver
      // suppresses message 3, so do NOT await a frame it will not send
      // (that would hang to the inactivity timeout). Return an empty table
      // -- we do not learn which of our records matched, which is the
      // blindness this path realizes. Both sides derived this from the
      // same authenticated state, so the skip and the receiver's
      // suppression agree.
      log.debug(
        `${participant.id}: association table withheld; staying blind to my ` +
          `own matches`,
      );
      stage(SINGLE_PASS_END_MARKER);
      return [[], []];
    }

    // The receiver computes the resolved table, so each half is checked
    // against the two authenticated row counts before it becomes this party's
    // match set. The local half ascends (AssociationTable,
    // @alcove/linkage-terms/associationTable), and is non-decreasing where it is the "one"
    // side's; this party's own resolved label says which half repeats, and the
    // other anchors the length (docs/spec/DEDUPLICATING_MATCHES.md, Deriving
    // one table from the exchanged association maps).
    // BigInt keeps the pair-count bound exact past 2^53.
    const maxPairs = BigInt(numRecords) * BigInt(partnerRecordCount);
    const table = await receiveResolvedTable(
      conn,
      participant.id,
      sides.localKeepsDuplicates && sides.partnerKeepsDuplicates
        ? maxPairs
        : sides.partnerKeepsDuplicates
          ? partnerRecordCount
          : numRecords,
    );
    const localHalf = {
      what: "the resolved association table's local half",
      indices: table[0],
      exclusiveBound: numRecords,
      ascending: true,
    };
    const partnerHalf = {
      what: "the resolved association table's partner half",
      indices: table[1],
      exclusiveBound: partnerRecordCount,
    };
    if (sides.localKeepsDuplicates && sides.partnerKeepsDuplicates)
      // Neither half keeps its distinctness, so neither can pin the other's
      // length and the table is held to its own pair-count bound instead: this
      // party's rows times the record count the partner declared on the terms
      // exchange, the most pairs an honest run of these two datasets can hold
      // (docs/spec/DEDUPLICATING_MATCHES.md, The both-sided table's bound under
      // single-pass). Both factors are authenticated session state.
      assertPartnerPairTable(participant.id, localHalf, partnerHalf, maxPairs);
    else if (sides.partnerKeepsDuplicates)
      assertPartnerIndexTable(participant.id, partnerHalf, {
        ...localHalf,
        repeats: true,
      });
    else
      assertPartnerIndexTable(participant.id, localHalf, {
        ...partnerHalf,
        repeats: sides.localKeepsDuplicates,
      });
    stage(SINGLE_PASS_END_MARKER);
    return [table[0], table[1]];
  }

  // Set the read gate to the reply cap the counts derive before the request is
  // built, tighten it to the request built, then clear it so the later payload
  // read uses the default. Masking the request can take minutes and a peer can
  // write its next frame at any point in that window, so the gate is set before
  // it opens. A transport that bounds its inbound path another way (the WebRTC
  // data channel, fixed at MAX_WEBRTC_FRAME_BYTES) no-ops setInboundFrameCap:
  // the length check after the read holds the cap there.
  setSinglePassReadGate(
    conn,
    singlePassReplyByteCap(
      numLinkageKeys,
      senderSize,
      receiverSize,
      singlePassRequestByteCap(receiverSize),
    ),
  );
  let reply:
    | { inParts: false; frame: Uint8Array; cap: number }
    | { inParts: true; response: Uint8Array; tail: Uint8Array };
  try {
    stage(SINGLE_PASS_STAGE_IDS.encryptingOwnData);
    const request = await participant.createClientRequest(distinctValues);
    const replyCap = singlePassReplyByteCap(
      numLinkageKeys,
      senderSize,
      receiverSize,
      request.byteLength,
    );
    setSinglePassReadGate(conn, replyCap);
    await refuseSinglePassFrameOverCeiling(conn, "request", request.byteLength);
    if (singlePassMessageInParts(conn, singlePassRequestByteCap(receiverSize)))
      await sendPsiSet(conn, request);
    else await conn.send(request);
    // The reply's parts queue while its setup streams into the engine. The
    // sender reads the whole request before it sends any part.
    const replyInParts = singlePassMessageInParts(conn, replyCap);
    if (replyInParts)
      conn.holdInboundQueueBytes?.(singlePassReplyQueueBytes(conn, replyCap));
    reply = replyInParts
      ? {
          inParts: true,
          ...(await participant.receiveSinglePassReplyInParts(
            conn,
            replyCap,
            SINGLE_PASS_REPLY_LENGTH_FIELDS_BYTES,
          )),
        }
      : {
          inParts: false,
          frame: await receivePsiBinaryFrame(
            conn,
            participant.id,
            "single-pass reply",
          ),
          cap: replyCap,
        };
  } catch (error) {
    releaseSinglePassReplyBounds(conn, false);
    throw error;
  }
  releaseSinglePassReplyBounds(conn, true);
  if (!reply.inParts && reply.frame.byteLength > reply.cap) {
    throw partnerProtocolError(
      participant.id,
      `the single-pass reply is ${reply.frame.byteLength} byte(s), above the ` +
        `${reply.cap} byte(s) both parties derive from their declared sizes`,
    );
  }

  // In parts, the setup is already in the engine and only the response and the
  // tail are joined.
  const {
    setup: setupBytes,
    response: responseBytes,
    numRecords: numSenderRecords,
    distinctValueIndices: stackedDistinctValueIndices,
  } = reply.inParts
    ? {
        setup: undefined,
        response: reply.response,
        ...decodeSinglePassReplyTail(reply.tail),
      }
    : decodeSinglePassReply(reply.frame);

  // Validate every count the reply declares against authenticated state,
  // before it drives any allocation. The sender packs the number of rows
  // its table holds into the reply (part (c) of the wire format); it may
  // declare no MORE than the record count the sender exchanged during role
  // resolution (partnerRecordCount), which the over-ceiling gate above
  // already bounded. The two are equal for a sender whose own cleaning
  // does not fan out; a fanning sender declares the multiple of its rows
  // its factor stands for, so the tie is an upper bound rather than an
  // equality. This ties the decoded count to authenticated state rather
  // than trusting the frame, and the index-table check then confirms the
  // frame's own shape against the agreed key count, that record count, and
  // the sender's slot bound -- all before the allocations below.
  if (numSenderRecords > partnerRecordCount) {
    throw partnerProtocolError(
      participant.id,
      `the single-pass reply declares ${numSenderRecords} sender record(s), ` +
        `more than the ${partnerRecordCount} the sender exchanged`,
    );
  }
  // The sender's own fan-out factor, recovered from the two counts rather
  // than advertised: its declared record count is its row count times the
  // factor, so the quotient is that factor exactly. A local fan-out
  // declares either no factor or one whole declared step's
  // (localFanOutFactor, fanOutFunctions.ts), so those two quotients are
  // the only ones an honest sender can produce and every other is refused
  // -- a non-integer, a factor between them, one above the declared
  // step's, and a frame declaring no rows against a positive exchanged
  // count. A sender holding no rows exchanged no records either, and that
  // legitimate zero case takes the unfanned factor. The sender's slot
  // bound below stays derived from authenticated state whatever the frame
  // says.
  const senderFanOutFactor =
    partnerRecordCount === 0 ? 1 : partnerRecordCount / numSenderRecords;
  if (
    senderFanOutFactor !== 1 &&
    senderFanOutFactor !== FAN_OUT_CANDIDATES_PER_ELEMENT
  ) {
    throw partnerProtocolError(
      participant.id,
      `the single-pass reply declares ${numSenderRecords} sender record(s) ` +
        `against the ${partnerRecordCount} the sender exchanged, which is not ` +
        "a fan-out factor a declared step can produce",
    );
  }
  // Bounded by the authenticated pair alone: the sender's row count times the
  // factor is exactly its declared record count, so this is the same product the
  // element bounds and the read gate were derived from.
  const senderSlotBound = senderSize.effectiveKeyCount * partnerRecordCount;
  // The sender ships the ragged layout for the same two reasons this party would:
  // the agreed terms declare width, or the sender's own cleaning fans out -- which
  // is what the recovered factor names.
  const senderCells =
    partyFansOut(numLinkageKeys, senderSize) || senderFanOutFactor > 1
      ? decodeRaggedIndexTable(
          participant.id,
          stackedDistinctValueIndices,
          keyWidths.map((width) => width * senderFanOutFactor),
          numSenderRecords,
          senderSlotBound,
        )
      : decodeFixedWidthIndexTable(
          participant.id,
          stackedDistinctValueIndices,
          numLinkageKeys,
          numSenderRecords,
          senderSlotBound,
        );

  // Collect the request-masking transients before the match masking.
  relieveTransientMemory();
  stage(SINGLE_PASS_STAGE_IDS.identifyingSharedValues);
  const [receiverDistinctValueIds, senderDistinctValueIds] =
    await abortOnResponseLengthRefusal(conn, () =>
      setupBytes === undefined
        ? participant.matchHeldServerSetup(responseBytes)
        : participant.computeValueMatches(
            setupBytes,
            responseBytes,
            handOffOverFileSync(fileSync),
          ),
    );
  // Keyed by the SENDER's value id, because the resolution sweep walks the
  // sender's rows in ascending order (see singlePassCascadeReplaySteps). The
  // pairing is one to one when the sender follows the protocol -- each party's
  // values are distinct, and two of them pair only when their plaintexts are
  // equal -- so either direction gives the same information. Nothing here
  // checks that.
  const senderToReceiverDistinctValue = MatchedValues.of(
    senderDistinctValueIds,
    receiverDistinctValueIds,
  );

  // Collect the match-masking transients (the library's boundary marshalling and
  // the consumed id arrays) before replaying the cascade.
  relieveTransientMemory();

  // Replay the cascade: local work with no round trip per key, so it emits no
  // per-key stage. describeExchangeStages omits them for single-pass to match;
  // the cascade keeps them, each key being a round trip. The connection is open
  // throughout, so the replay yields to the event loop as it goes, and stops
  // at a yield once the connection has ended.
  const pacer = new EventLoopPacer(connectionEndReader(conn));
  const replay = await runPaced(
    singlePassCascadeReplaySteps(
      columns.map(localKeyCells),
      senderCells,
      senderToReceiverDistinctValue,
      numRecords,
      numSenderRecords,
      sides,
    ),
    pacer,
  );
  const result = replay.table;

  // Under a both-sided multiplicity the replay's own pairs are held to the
  // round-diagonal shape the entity closure rests on, over the blocks it built
  // per matched value, exactly as the cascade holds the table it derives from
  // the exchanged association maps. The sender reads no round and no block, so
  // this is the one party that can take the check (docs/spec/DEDUPLICATING_MATCHES.md, The
  // `many-to-many` entity closure).
  if (replay.closure !== undefined) {
    const clusters = await runPaced(
      roundDiagonalClosureSteps(
        participant.id,
        result,
        replay.closure.roundOfPair,
        replay.closure.blocks,
      ),
      pacer,
    );
    reportEntityClusters?.(clusters);
  }

  // Collect the cascade's per-key reconstruction maps before returning.
  relieveTransientMemory();

  if (withholdSenderTable) {
    // The sender is a non-receiving helper disclosing no payload: suppress its
    // association-table half ENTIRELY -- not sent empty. An empty-versus-populated
    // table would leak the match count by the frame's presence and size, so only
    // omitting the frame closes the channel and keeps the helper blind. The sender
    // derived the same decision and skips awaiting this frame, so the two stay in
    // lockstep. We still return our own resolved table below.
    log.debug(
      `${participant.id}: ${result[0].length} match(es); withholding the ` +
        `sender's association-table half`,
    );
    stage(SINGLE_PASS_END_MARKER);
    return result;
  }

  // The same pairs read from the sender's side, in that side's own row order. The
  // tiebreak is explicit because a deduplicating cardinality can put several pairs
  // on one sender row, and the order within such a run is part of what the
  // sender's half holds.
  const pairs = result[0].map((i, k): [number, number] => [result[1][k], i]);
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const theirResult: AssociationTable = [
    pairs.map((p) => p[0]),
    pairs.map((p) => p[1]),
  ];

  log.debug(
    `${participant.id}: ${result[0].length} match(es); returning sender's ` +
      `view`,
  );
  await sendResolvedTable(conn, theirResult);
  stage(SINGLE_PASS_END_MARKER);
  return result;
}

// Sends message 3 only if the receiver's check of its parts, headers
// included, against one frame's bound in all (receiveResolvedTable) would pass.
// Otherwise it sends none and tells the partner, as a single-pass frame over the
// file-sync frame ceiling does (refuseSinglePassFrameOverCeiling).
/** @internal exported for the single-pass wire-message tests. */
export async function sendResolvedTable(
  conn: MessageConnection,
  table: AssociationTable,
): Promise<void> {
  const most = Math.floor(
    (psiSetPartPayloadBytes(conn) - WORD_LIST_BODY_PREFIX_BYTES) /
      wordListEntryBytes(RESOLVED_TABLE_LAYOUT),
  );
  await sendMatchedListWithin(
    conn,
    resolvedTableSource(table),
    statedFrameBound(conn),
    {
      kind: "matches-over-limit",
      list: "resolved",
      matchCount: table[0].length,
      limitMatches: most,
    },
  );
}

// Single-pass message 3, the resolved table for the sender's side: per entry
// the sender's row, then the receiver's (RESOLVED_TABLE_LAYOUT).
/** @internal exported for the single-pass wire-message tests. */
export function resolvedTableSource(table: AssociationTable): BinaryListSource {
  return wordListSource(RESOLVED_TABLE_LAYOUT, {
    entries: table[0].length,
    column: (column, index) => table[column][index],
  });
}

/** @internal exported for the single-pass wire-message tests. */
export async function receiveResolvedTable(
  conn: MessageConnection,
  participantId: string,
  maxEntries: number | bigint,
): Promise<AssociationTable> {
  const list = await receiveWordList(
    conn,
    participantId,
    "resolved association table",
    {
      entries: maxEntries,
      entryBytes: wordListEntryBytes(RESOLVED_TABLE_LAYOUT),
      // Every part, header included, within one frame's bound in all: the
      // most a message of one frame could hold.
      listBytes: () => statedFrameBound(conn),
    },
    [RESOLVED_TABLE_LAYOUT],
  );
  return [Array.from(list.columns[0]), Array.from(list.columns[1])];
}
