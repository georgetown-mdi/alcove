import type { PSIParticipant, RoundGroupingExchange } from "./participant.ts";
import {
  candidatePositionCount,
  describeLocalRoundGrouping,
  positionRowRange,
  positionsByOrdinal,
  readPartnerRoundGrouping,
  slotOfPosition,
  type LocalRoundGrouping,
  type OrdinalPositions,
  type RoundCandidates,
  type RoundGroupingBounds,
  type RoundGroupingField,
  type RoundOwnership,
} from "./internal/roundGrouping.ts";
import {
  groupDistinctByKey,
  groupOf,
  indexInSorted,
  Int32Builder,
  sortedDistinctInt32,
  type Int32Groups,
} from "./internal/int32Groups.ts";
import { roundCandidatePairSweep } from "./internal/roundResolution.ts";
import {
  connectionEndReader,
  type MessageConnection,
} from "@alcove/connection/messageConnection";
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
  assertPartnerIndexCount,
  assertPartnerIndices,
  partnerProtocolError,
  resolveRunGroupedReturn,
  type PartnerIndexGrouping,
  type PartnerIndexOwnerRuns,
  type PartnerIndexRules,
} from "./internal/partnerIndices.ts";
import { candidateSetIsImplementedForStrategy } from "@alcove/linkage-terms/linkageTermsPolicy";
import {
  InternalConsistencyError,
  ConnectionError,
} from "@alcove/errors/errors";
import { sendMatchedList, type BinaryListSource } from "./matchedListParts.ts";
import {
  MAPPED_ELEMENT_LAYOUT,
  RETURNED_ELEMENT_LAYOUT,
  receiveWordList,
  wordListEntryBytes,
  wordListSource,
} from "./uint32ListParts.ts";
import {
  EventLoopPacer,
  PACED_STRETCH_RECORDS,
  runPaced,
  type PaceableSteps,
} from "@alcove/large-collections/eventLoop";
import { getLoggerForVerbosity } from "@alcove/untrusted-text/logger";
import {
  type RoundBlock,
  closureBlocks,
  type MultiplicitySides,
  multiplicitySides,
  roundAcceptance,
} from "./internal/linkageCardinality.ts";
import {
  type IndexableIterable,
  requireSingleCandidate,
  buildRoundSet,
} from "./roundSet.ts";

interface IndexIterationPair {
  theirIndex: number;
}

// The first mapped-element pass's entry: the round a record was accepted in,
// and the positions of the partner's candidate set that record's accepted
// pairs rest on. A bare number is the one-position case, which is what a round
// no candidate set widened states (docs/spec/FAN_OUT_CASCADE.md, The final
// mapped-element entry names the positions its record's pairs rest on).
interface MappedElementEntry {
  theirIndex: number | Array<number>;
  iteration: number;
}

// The first pass's list on the wire: per entry its round, then its positions
// (MAPPED_ELEMENT_LAYOUT).
/** @internal exported for the mapped-element wire-message tests. */
export function mappedElementSource(
  list: ReadonlyArray<MappedElementEntry>,
): BinaryListSource {
  return wordListSource(MAPPED_ELEMENT_LAYOUT, {
    entries: list.length,
    column: (_column, index) => list[index].iteration,
    ragged: (index) => {
      const { theirIndex } = list[index];
      return typeof theirIndex === "number" ? [theirIndex] : theirIndex;
    },
  });
}

// The second pass's entry, one per accepted pair: one row of the answering
// party. The positions of the first pass are resolved to rows there, and the
// receiver takes each pair's round from its own list, so the entry is the row
// alone (docs/spec/DEDUPLICATING_MATCHES.md, Deriving one table from the exchanged
// association maps).
/** @internal exported for the mapped-element wire-message tests. */
export function returnedElementSource(
  list: ReadonlyArray<IndexIterationPair>,
): BinaryListSource {
  return wordListSource(RETURNED_ELEMENT_LAYOUT, {
    entries: list.length,
    column: (_column, index) => list[index].theirIndex,
  });
}

type IndexIterationMap = Array<MappedElementEntry | undefined>;

type MappedElementList = Array<MappedElementEntry>;

type IterationMap = Array<IndexIterationPair>;

// The (round, partner record) each entry of this party's own outbound
// mapped-element list was accepted against, held in this party's own arrays
// rather than read back off the list: a transport that hands the partner the
// array itself rather than a serialization of it leaves the partner's own
// in-place translation (`e.theirIndex = row`, below) writing over the entries.
// The partner record is its rank within the round, which the sweep resolved
// from the two groupings; where several of the partner's records were accepted
// with one of this party's, the lowest of their ranks stands for the group.
function sentGrouping(
  sent: MappedElementList,
  matchedRows: ReadonlyArray<number>,
  acceptedPartnerRank: Int32Array,
): PartnerIndexGrouping {
  return {
    rounds: Float64Array.from(sent, (e) => e.iteration),
    groups: Float64Array.from(matchedRows, (row) => acceptedPartnerRank[row]),
  };
}

// What this party's own returned list has to come back holding where the
// partner keeps its duplicates too: for each outbound entry, in the order sent,
// the round it named and every partner record its own record was accepted with.
// Read off this party's own resolution rather than off the list, so a transport
// that hands the partner the sent objects themselves cannot move it.
function sentOwnerRuns(
  sent: MappedElementList,
  matchedRows: ReadonlyArray<number>,
  acceptedPartnerRanks: ReadonlyArray<ReadonlyArray<number>>,
  returnedEntriesPerRecord: Int32Array,
): PartnerIndexOwnerRuns {
  const ownerStarts = new Int32Array(matchedRows.length + 1);
  const owners: Array<number> = [];
  for (let i = 0; i < matchedRows.length; ++i) {
    for (const rank of acceptedPartnerRanks[matchedRows[i]]) owners.push(rank);
    ownerStarts[i + 1] = owners.length;
  }
  return {
    rounds: Float64Array.from(sent, (e) => e.iteration),
    runLengths: Int32Array.from(
      matchedRows,
      (row) => returnedEntriesPerRecord[row],
    ),
    ownerStarts,
    owners: Int32Array.from(owners),
  };
}

// The rule this party's own returned mapped-element list is held to where the
// partner takes one row per entry: injectivity modulo the pairing this party
// resolved. A party whose own side keeps no duplicates holds flat distinctness
// instead. Where the partner keeps its duplicates too the list comes back as
// runs and is read by `resolveRunGroupedReturn` instead.
function returnedListRules(
  sentGroups: PartnerIndexGrouping | undefined,
): PartnerIndexRules {
  return sentGroups === undefined ? {} : { repeatsGroupedBy: sentGroups };
}

/**
 * The round matches a "many" party attributes to its rows: its own matched
 * position mapped to the partner position it paired with.
 *
 * A position the intersection names MORE THAN ONCE is a value two or more of
 * the PARTNER's records hold. Where the "one" side's own within-round
 * uniqueness rule did not already drop that value, the "many" party applies
 * it on the partner's behalf and drops the value from the round, so the
 * exchange cannot silently deliver `many-to-many` multiplicity neither
 * party's terms declared (docs/spec/DEDUPLICATING_MATCHES.md, Deriving one table from the
 * exchanged association maps). The dropped group's rows stay eligible for
 * later keys, exactly as a value this party dropped itself
 * (docs/spec/DEDUPLICATING_MATCHES.md, Multiplicity is within-round).
 *
 * This party's own set holds each value once, so a repeat can only come from
 * the partner's: refused upstream on the starter role
 * (`identifyIntersection`), reached here on the joiner role where the local
 * half is this party's own computation.
 *
 * Every position is below `setSize`, the size of this party's own round set:
 * the starter role refuses a partner-sent local half outside it as a protocol
 * error before the permutation remap, and the joiner role's local half
 * indexes its own request.
 *
 * @internal exported for the single-resolver-obligation test.
 */
export function attributableRoundMatches(
  myIndices: ReadonlyArray<number>,
  theirIndices: ReadonlyArray<number>,
  setSize: number,
): { localPositions: Array<number>; partnerPositions: Array<number> } {
  for (const position of myIndices)
    if (!Number.isInteger(position) || position < 0 || position >= setSize)
      throw new InternalConsistencyError(
        `a linkage round matched position ${position}, outside this ` +
          `party's set of ${setSize}`,
      );
  // 1 for a position named once, 2 for one named more than once.
  const named = new Uint8Array(setSize);
  for (const position of myIndices)
    named[position] = named[position] === 0 ? 1 : 2;
  const localPositions: Array<number> = [];
  const partnerPositions: Array<number> = [];
  for (let ii = 0; ii < myIndices.length; ++ii)
    if (named[myIndices[ii]] === 1) {
      localPositions.push(myIndices[ii]);
      partnerPositions.push(theirIndices[ii]);
    }
  return { localPositions, partnerPositions };
}

/**
 * The authenticated session state a linkage run derives its per-round bounds
 * from: the per-key widths the AGREED terms declare, which both parties
 * derive identically with no advertisement, and the partner's declared
 * record count, exchanged over the encrypted channel. Nothing here is read
 * from an inbound linkage frame.
 */
export interface SessionBounds {
  /**
   * The partner's declared record count, exchanged over the encrypted channel
   * during role resolution. It is the partner's row count times its own local
   * fan-out factor.
   */
  readonly partnerRecordCount: number;
  /**
   * The candidate values one record may contribute to each agreed linkage
   * key, positionally aligned with `data` and derived from the agreed terms
   * alone ({@link declaredKeyWidth}), so both parties hold the identical
   * vector.
   */
  readonly keyWidths: ReadonlyArray<number>;
}

// The most of a round's matched positions one record may own: the width the
// agreed terms declare for the key, times the factor a party's own
// standardization may declare. That factor is admitted unconditionally, the
// cascade holding no quotient to recover it with as single-pass does from its
// reply's row count (docs/spec/FAN_OUT_CASCADE.md, The checks stay local).
function keyWidthBound(bounds: SessionBounds, key: number): number {
  const width = bounds.keyWidths[key];
  if (!Number.isInteger(width) || width < 1)
    throw new InternalConsistencyError(
      `a linkage round needs a declared width for key ${key + 1}`,
    );
  return width * FAN_OUT_CANDIDATES_PER_ELEMENT;
}

/**
 * The most bytes one entry of a mapped-element list adds to a part's body: its
 * round, its position count, and at most `positions` positions, at least one.
 *
 * @internal
 */
export function mappedElementEntryBytes(positions: number): number {
  return wordListEntryBytes(MAPPED_ELEMENT_LAYOUT, Math.max(1, positions));
}

// The positions of the OTHER party's candidate set that each of this side's
// accepted records' pairs rest on: for one accepted record, every position a
// partner record accepted with it owns that this record itself matched, in
// ascending position order (docs/spec/FAN_OUT_CASCADE.md, The final mapped-element
// entry names the positions its record's pairs rest on). Both parties derive
// the mirror image of this from the round's two groupings, so a naming party
// and the party reading its entries compute the same sets.
//
// `matchedPositions` is the round's value-level incidence read from this
// side's records: the positions of the other party's set each of them matched.
// It is what keeps a partner record's other positions out of an entry.
function* acceptedPositionSets(
  acceptedRanks: ArrayLike<number>,
  partnerRanks: ArrayLike<number>,
  rankCount: number,
  partnerPositions: OrdinalPositions,
  matchedPositions: Int32Groups,
): PaceableSteps<Int32Groups> {
  const partnersOf = yield* groupDistinctByKey(
    acceptedRanks,
    partnerRanks,
    rankCount,
  );
  const starts = new Int32Array(rankCount + 1);
  const positions = new Int32Builder();
  for (let rank = 0; rank < rankCount; ++rank) {
    if ((rank + 1) % PACED_STRETCH_RECORDS === 0) yield;
    const from = positions.length;
    const partners = groupOf(partnersOf, rank);
    if (partners.length > 0) {
      const matched = groupOf(matchedPositions, rank);
      if (matched.length === 0)
        throw new InternalConsistencyError(
          "a linkage round accepted a pair resting on no matched value",
        );
      for (const partner of partners)
        for (
          let k = partnerPositions.starts[partner];
          k < partnerPositions.starts[partner + 1];
          ++k
        ) {
          const position = partnerPositions.positions[k];
          if (indexInSorted(matched, position) >= 0) positions.push(position);
        }
      if (partners.length > 1) {
        const entry = sortedDistinctInt32(positions.finish().subarray(from));
        positions.truncate(from);
        for (const position of entry) positions.push(position);
      }
    }
    starts[rank + 1] = positions.length;
  }
  return { starts, values: positions.finish() };
}

// What each of a round's entries of the partner's mapped-element list must be,
// in the order the partner states them: the `i`-th names the positions
// `positions` holds for partner rank `ranks[i]`, and expands to the rows
// `rows` holds for that rank.
interface ExpectedRoundEntries {
  readonly ranks: Int32Array;
  readonly positions: Int32Groups;
  readonly rows: Int32Groups;
}

// The positions one entry of a partner's mapped-element list names, checked
// against this party's own round before any of them indexes anything: whole
// numbers inside that round's candidate set, distinct and ascending
// (docs/spec/FAN_OUT_CASCADE.md, The reading pass's preconditions, at the widened
// entry).
function entryPositions(
  participantId: string,
  positions: Uint32Array,
  positionCount: number,
): Uint32Array {
  if (positions.length === 0)
    throw partnerProtocolError(
      participantId,
      "the partner's mapped-element list holds an entry naming no position",
    );
  let previous = -1;
  for (const position of positions) {
    if (
      !Number.isInteger(position) ||
      position < 0 ||
      position >= positionCount
    )
      throw partnerProtocolError(
        participantId,
        "the partner's mapped-element list names a position outside that " +
          "round's candidate set",
      );
    if (position <= previous)
      throw partnerProtocolError(
        participantId,
        "the partner's mapped-element list holds an entry whose positions " +
          "are not in strictly ascending order",
      );
    previous = position;
  }
  return positions;
}

function positionsEqual(
  named: ArrayLike<number>,
  expected: ArrayLike<number>,
): boolean {
  if (named.length !== expected.length) return false;
  for (let i = 0; i < named.length; ++i)
    if (named[i] !== expected[i]) return false;
  return true;
}

function stillInCandidacy(outOfCandidacy: Uint8Array): Array<number> {
  const rows: Array<number> = [];
  for (let i = 0; i < outOfCandidacy.length; ++i)
    if (!outOfCandidacy[i]) rows.push(i);
  return rows;
}

function* candidatesOfRows(
  data: IndexableIterable<KeyCandidates>,
  rows: ReadonlyArray<number>,
): Generator<KeyCandidates> {
  for (const row of rows) yield data[row];
}

// One round's two groupings: this party's own, built from the candidate list
// it holds and put on the frame it sends, and the partner's, checked as it
// arrives and read into the partition the sweep runs over
// (docs/spec/FAN_OUT_CASCADE.md, The per-round grouping the two frames hold). Where
// the strategy allowlist admits no candidate set neither frame holds one, and
// the round drives both sides from its own output instead: the partner's is
// then the one-owner-per-position partition an absent grouping states.
class RoundGrouping implements RoundGroupingExchange {
  private readonly candidates: RoundCandidates;
  private readonly sides: MultiplicitySides;

  private localGrouping: LocalRoundGrouping | undefined;
  private partnerOwnership: RoundOwnership | undefined;
  private partnerField: RoundGroupingField | undefined;
  readonly partnerSizeBounds: RoundGroupingBounds;

  constructor(
    participantId: string,
    candidates: RoundCandidates,
    sides: MultiplicitySides,
    maxPositionsPerRecord: number,
    partnerRecordCount: number,
  ) {
    this.candidates = candidates;
    this.sides = sides;

    this.partnerSizeBounds = {
      participantId,
      maxPositionsPerRecord,
      partnerRecordCount,
      ownerLists: sides.partnerKeepsDuplicates,
    };
  }

  describe(
    matchedPositions: ReadonlyArray<number>,
  ): RoundGroupingField | undefined {
    this.localGrouping = describeLocalRoundGrouping(
      this.candidates,
      matchedPositions,
      this.sides.localKeepsDuplicates,
    );
    return this.localGrouping.field;
  }

  accept(
    field: RoundGroupingField | undefined,
    matchedPositions: ReadonlyArray<number>,
  ): void {
    this.partnerField = field;
    this.partnerOwnership = readPartnerRoundGrouping(
      field,
      matchedPositions,
      this.partnerSizeBounds,
    );
  }

  // Whether this party holds the partner's exact partition of the round's
  // matched positions into records. It does unless the partner deduplicates
  // and omitted its grouping, where the absent field states one owner per
  // position and a position in fact stands for a group of the partner's rows
  // (docs/spec/FAN_OUT_CASCADE.md, An absent grouping is all ones).
  partnerPartitionIsExact(): boolean {
    return (
      !this.sides.partnerKeepsDuplicates || this.partnerField !== undefined
    );
  }

  local(): LocalRoundGrouping {
    if (this.localGrouping === undefined)
      throw new InternalConsistencyError(
        "a linkage round resolved before it stated its own grouping",
      );
    return this.localGrouping;
  }

  partner(): RoundOwnership {
    if (this.partnerOwnership === undefined)
      throw new InternalConsistencyError(
        "a linkage round resolved before it read the partner's grouping",
      );
    return this.partnerOwnership;
  }
}

/**
 * Runs the PSI linkage protocol over one or more linkage keys and returns the
 * matched row indices.
 *
 * Keys are tried in order; a record matched on key `j` is excluded from all
 * later rounds, so each record appears in the result at most once. Within a
 * round, a record whose key value is duplicated in the local dataset is
 * excluded from that round (an ambiguous match cannot be attributed to one
 * record), though it may still match a later key.
 *
 * Under `"one-to-one"` both parties exclude their own duplicated values from
 * every round. Under a deduplicating cardinality the "many" side instead
 * KEEPS such a value, contributing it once and attributing a match to every
 * record holding it, while the "one" side is unchanged; the label is this
 * party's own, so a `"many-to-one"` party's partner runs `"one-to-many"` and
 * the two mirror one procedure (docs/spec/DEDUPLICATING_MATCHES.md, Deduplicating
 * cardinalities). Under `"many-to-many"` both sides apply the "many" rule,
 * so a matched value stands for a group on each side and the pair set is the
 * two groups' product; the returned table is held to the round-diagonal shape
 * the entity closure step rests on ({@link ./entityClosure.entityClusters},
 * {@link ./entityClosure.roundDiagonalClosureSteps}). exchange.ts resolves
 * the cardinality from the two agreed `deduplicate` settings.
 *
 * @param protocol - Only `cardinality` is used, this party's own resolved
 *   label (see {@link LinkageCardinality}).
 * @param participant - Must have a resolved role (`"starter"` or
 *   `"joiner"`); throws if `role` is still `"either"`.
 * @param conn - Open connection to the exchange partner.
 * @param data - One entry per linkage key: an iterable over all local
 *   records yielding each record's value for that key, or `undefined` if it
 *   has none. A record yielding a candidate SET is resolved by the round's
 *   grouping where the strategy allowlist admits one and refused where it
 *   does not (docs/spec/FAN_OUT_CASCADE.md, Per-round candidacy under cascade).
 * @param bounds - The authenticated session state the round's checks read;
 *   see {@link SessionBounds}.
 * @param verbosity - Log verbosity level (default 0).
 * @param setStage - Optional callback invoked with a progress label at each
 *   key round.
 * @param reportEntityClusters - Optional callback handed the operator
 *   diagnostic over the run's entity clusters, once the closure check has
 *   passed. Invoked under `"many-to-many"` alone, the one cardinality that
 *   forms blocks; every other cardinality leaves it uncalled, having no
 *   grouping beyond the table's own shape.
 * @param reportRoundOfPair - Optional callback handed, once the table is
 *   built, the 0-based linkage-key round each pair of the returned table was
 *   matched in, entry for entry. Each party counts its own rounds, so the
 *   value is this party's local knowledge and nothing extra is exchanged.
 * @returns An {@link AssociationTable}: `[0]` holds the local matched row
 *   indices ascending, `[1]` the corresponding partner row indices in the
 *   same pairing order. The local half is STRICTLY ascending except where
 *   the PARTNER keeps its within-dataset duplicates (`"one-to-many"` and
 *   `"many-to-many"`), several of its rows then linking to one of this
 *   party's, which makes the half non-decreasing instead
 *   (docs/spec/DEDUPLICATING_MATCHES.md, Deriving one table from the exchanged
 *   association maps).
 */
export async function linkViaPSI(
  protocol: {
    cardinality: LinkageCardinality;
  },
  participant: PSIParticipant,
  conn: MessageConnection,
  data: Array<IndexableIterable<KeyCandidates>>,
  bounds: SessionBounds,
  verbosity: number = 0,
  setStage?: (id: string) => void,
  reportEntityClusters?: (summary: EntityClusterSummary) => void,
  reportRoundOfPair?: (roundOfPair: Array<number>) => void,
) {
  if (participant.config.role === "either")
    throw new InternalConsistencyError("the participant's role is unresolved");
  const sendFirst = participant.config.role === "starter";
  const { partnerRecordCount } = bounds;

  const log = getLoggerForVerbosity("link", verbosity);
  setStage = setStage ?? (() => {});

  log.debug(`${participant.id}: linking using ${data.length} key(s) via PSI`);

  const sides = multiplicitySides(protocol.cardinality);
  // Under the cascade the starter is the PSI sender and the joiner the
  // receiver, so the canonical (sender row, receiver row) order the resolution
  // fixes is the starter/joiner one and both parties read it the same way.
  const localIsSender = sendFirst;
  const acceptance = roundAcceptance(sides, localIsSender);
  // A candidate set reaches a round only under a strategy whose resolution for
  // one is built. The gate is an ALLOWLIST, so a linkage_strategy added later
  // refuses one until its own resolution is written (docs/spec/PROTOCOL.md,
  // Where a candidate set is refused). The same reading gates the grouping's
  // place on the round's two position-naming frames, so a closed one leaves
  // both frames as the single-valued cascade sends and reads them.
  const resolvesCandidateSets = candidateSetIsImplementedForStrategy("cascade");
  // Both sides keeping their within-dataset duplicates is what stands a matched
  // value for a GROUP on each side, so the round's pairs fall into blocks and
  // the table is held to the closure over them (docs/spec/DEDUPLICATING_MATCHES.md, The
  // `many-to-many` entity closure).
  const bothSided = sides.localKeepsDuplicates && sides.partnerKeepsDuplicates;
  const readCandidates: (value: KeyCandidates) => KeyCandidates =
    resolvesCandidateSets ? (value) => value : requireSingleCandidate;

  let indexIterationMap: IndexIterationMap = [];
  // Matched and out-of-candidacy diverge once a candidate set widens a round: a
  // record whose candidates matched but which the sweep left unpaired ends the
  // exchange unmatched and still must not enter a later round
  // (docs/spec/FAN_OUT_MATCHING.md, Removal on a potential match). Without a widening
  // the two coincide.
  let outOfCandidacy = new Uint8Array(0);
  const candidatesByIter: Array<RoundCandidates> = [];
  // The lowest of the round's matched positions each of this party's accepted
  // records owns, which is the one position a partner holding no exact
  // partition of them names that record by.
  let canonicalPositionOf = new Int32Array(0);
  // The partner record each of this party's accepted records was accepted
  // against, as its rank within the round -- the lowest where several were.
  // It is the group the returned mapped-element list is held injective modulo
  // (docs/spec/FAN_OUT_CASCADE.md, The reading pass's preconditions, at the widened
  // entry).
  let acceptedPartnerRank = new Int32Array(0);
  // Every partner record each of this party's accepted records was accepted
  // with, as their ranks within the round. Where a candidate set widened a
  // both-sided round that is a SET rather than the one rank above, and it is
  // the set the returned list's runs are held to (docs/spec/FAN_OUT_CASCADE.md, What
  // the cascade realization owes). Sparse: only a matched record has an entry.
  const acceptedPartnerRanks: Array<Array<number>> = [];
  // Each round's blocks, held only where the cardinality forms them.
  const blocksByIter: Array<Array<RoundBlock>> = [];
  // What each round's entries of the partner's mapped-element list must be, in
  // the order it states them: the positions the `i`-th of the partner's
  // accepted records' pairs rest on, and the rows of this party's records
  // accepted with it. Held per round where this party holds the partner's exact
  // partition, and `undefined` where it does not -- a deduplicating partner
  // that omitted its grouping, whose entries name one position standing for a
  // group (docs/spec/DEDUPLICATING_MATCHES.md, Deriving one table from the exchanged
  // association maps).
  const partnerEntriesByIter: Array<ExpectedRoundEntries | undefined> = [];
  // This party's positions standing in each round's pairs, ascending, held
  // where the partner's partition is not: an entry for such a round may name
  // only these (docs/spec/DEDUPLICATING_MATCHES.md, Deriving one table from the
  // exchanged association maps).
  const matchedPositionsByIter: Array<Int32Array | undefined> = [];
  // A round is built and resolved on an open connection, over as many entries
  // as it holds, so each pass below yields to the event loop as it goes, and
  // stops at a yield once the connection has ended.
  const pacer = new EventLoopPacer(connectionEndReader(conn));

  // An entry names positions of this party's round, at most as many as one of
  // the partner's records may own. The partner states one entry per record it
  // accepted, so a list declaring more entries than its declared record count
  // is refused at its first part.
  let mappedEntryBytes = 0;
  for (let j = 0; j < data.length; ++j)
    mappedEntryBytes = Math.max(
      mappedEntryBytes,
      mappedElementEntryBytes(keyWidthBound(bounds, j)),
    );
  const receiveMappedElements = () =>
    receiveWordList(
      conn,
      participant.id,
      "mapped-element list",
      { entries: partnerRecordCount, entryBytes: mappedEntryBytes },
      [MAPPED_ELEMENT_LAYOUT],
    );
  // The starter sends its list once it has resolved the last round, without
  // waiting, so the joiner starts reading it as that round's frames end,
  // before resolving the round itself, and reads its parts as they arrive.
  let partnerMappedElements:
    ReturnType<typeof receiveMappedElements> | undefined;

  for (let j = 0; j < data.length; ++j) {
    setStage(`stage ${j + 1} / ${data.length}`);
    const unidentifiedIndices =
      j === 0 ? undefined : stillInCandidacy(outOfCandidacy);
    // The within-round rule this party applies to its own values, which is the
    // whole of the per-side difference a deduplicating cardinality makes to the
    // round: the "many" side keeps a value several of its records hold and
    // stands the round position for that group, every other party drops it.
    const {
      set: [data_j, candidates],
      rowCount,
    } = await buildRoundSet(
      unidentifiedIndices === undefined
        ? data[j]
        : candidatesOfRows(data[j], unidentifiedIndices),
      readCandidates,
      sides.localKeepsDuplicates,
      unidentifiedIndices,
      pacer,
    );
    if (j === 0) {
      indexIterationMap = Array(rowCount).fill(undefined);
      outOfCandidacy = new Uint8Array(rowCount);
      canonicalPositionOf = new Int32Array(rowCount).fill(-1);
      acceptedPartnerRank = new Int32Array(rowCount).fill(-1);
      log.debug(`${participant.id}: ${rowCount} total records`);
    }
    candidatesByIter.push(candidates);

    log.debug(
      `${participant.id}: key ${j + 1}/${data.length}: ${data_j.length} ` +
        "unique value(s) " +
        `${j > 0 ? ` (${unidentifiedIndices!.length} unmatched)` : ""}`,
    );

    // Run a PSI round for every agreed key, even when data_j is empty. The
    // key set is fixed by the linkage terms so both parties loop the same
    // keys, but data_j is derived from local data and can be empty on only
    // one side; skipping that round drops a send/receive the partner still
    // performs and desyncs the lockstep exchange. The PSI library returns an
    // empty intersection for empty input, so the round is a correct no-op.
    log.debug(
      `${participant.id}: running psi on key ${j + 1} / ${data.length}:`,
    );
    const round = new RoundGrouping(
      participant.id,
      candidates,
      sides,
      keyWidthBound(bounds, j),
      partnerRecordCount,
    );
    const [myIndices, theirIndices] = await participant.identifyIntersection(
      conn,
      data_j,
      resolvesCandidateSets ? round : undefined,
    );
    if (!sendFirst && j === data.length - 1) {
      partnerMappedElements = receiveMappedElements();
      void partnerMappedElements.catch(() => {});
    }
    if (!resolvesCandidateSets) {
      // With the grouping off the wire each party derives the partition an
      // absent grouping states -- one owner per matched position -- from its
      // own round output, which is what the round holds where no candidate
      // set widened it (docs/spec/FAN_OUT_CASCADE.md, An absent grouping is all
      // ones).
      round.describe(myIndices);
      round.accept(undefined, theirIndices);
    }

    log.debug(
      `${participant.id}: key ${j + 1}/${data.length}: ${myIndices.length} ` +
        "match(es) found",
    );

    // A position of ours the partner named MORE THAN ONCE is a value two or
    // more of its records hold: where the "one" side did not drop it, the
    // "many" party applies that rule on its behalf and the group behind the
    // value stays eligible for later keys.
    const attributable = sides.localKeepsDuplicates
      ? attributableRoundMatches(myIndices, theirIndices, data_j.length)
      : undefined;
    const localPositions: ArrayLike<number> = attributable
      ? attributable.localPositions
      : myIndices;
    const partnerPositions: ArrayLike<number> = attributable
      ? attributable.partnerPositions
      : theirIndices;

    const local = round.local();
    const partner = round.partner();
    const localRecords = local.ownership.recordCount;
    const partnerRecords = partner.recordCount;
    const senderRanks = new Int32Builder();
    const receiverRanks = new Int32Builder();
    // The round's value-level incidence, read from each side's records: the
    // positions of the OTHER party's set each record of this side matched, and
    // the mirror. The entry derivation intersects them with what an accepted
    // partner record owns.
    const localRecordOfMatch = new Int32Builder();
    const partnerPositionOfMatch = new Int32Builder();
    const partnerRecordOfMatch = new Int32Builder();
    const localPositionOfMatch = new Int32Builder();
    const blocks: Array<RoundBlock> = [];
    blocksByIter.push(blocks);
    for (let m = 0; m < localPositions.length; ++m) {
      if ((m + 1) % PACED_STRETCH_RECORDS === 0) await pacer.yieldWhenDue();
      // Both groupings partition the very index lists the round's frames
      // named, so every matched position of either party has a slot.
      const mine = slotOfPosition(local.ownership, localPositions[m]);
      const theirs = slotOfPosition(partner, partnerPositions[m]);
      if (mine < 0 || theirs < 0)
        throw new InternalConsistencyError(
          "a linkage round matched a position no grouping of the round names",
        );
      if (bothSided) {
        const localRows: Array<number> = [];
        for (
          let a = local.ownership.starts[mine];
          a < local.ownership.starts[mine + 1];
          ++a
        )
          localRows.push(local.rowOfOrdinal[local.ownership.ordinals[a]]);
        blocks.push({
          localRows,
          partnerRanks: [
            ...partner.ordinals.subarray(
              partner.starts[theirs],
              partner.starts[theirs + 1],
            ),
          ],
        });
      }
      for (
        let b = partner.starts[theirs];
        b < partner.starts[theirs + 1];
        ++b
      ) {
        partnerRecordOfMatch.push(partner.ordinals[b]);
        localPositionOfMatch.push(localPositions[m]);
      }
      for (
        let a = local.ownership.starts[mine];
        a < local.ownership.starts[mine + 1];
        ++a
      ) {
        localRecordOfMatch.push(local.ownership.ordinals[a]);
        partnerPositionOfMatch.push(partnerPositions[m]);
        for (
          let b = partner.starts[theirs];
          b < partner.starts[theirs + 1];
          ++b
        ) {
          senderRanks.push(
            localIsSender ? local.ownership.ordinals[a] : partner.ordinals[b],
          );
          receiverRanks.push(
            localIsSender ? partner.ordinals[b] : local.ownership.ordinals[a],
          );
        }
      }
    }
    const partnerPositionsMatched = await runPaced(
      groupDistinctByKey(
        localRecordOfMatch.finish(),
        partnerPositionOfMatch.finish(),
        localRecords,
      ),
      pacer,
    );
    const localPositionsMatched = await runPaced(
      groupDistinctByKey(
        partnerRecordOfMatch.finish(),
        localPositionOfMatch.finish(),
        partnerRecords,
      ),
      pacer,
    );
    const resolved = await runPaced(
      roundCandidatePairSweep(
        senderRanks.finish(),
        receiverRanks.finish(),
        acceptance,
      ),
      pacer,
    );
    const localAccepted = localIsSender
      ? resolved.acceptedSenderRanks
      : resolved.acceptedReceiverRanks;
    const partnerAccepted = localIsSender
      ? resolved.acceptedReceiverRanks
      : resolved.acceptedSenderRanks;

    // This party states the positions its accepted records' pairs rest on
    // wherever the partner can read them: where it holds this party's exact
    // partition, and under a both-sided multiplicity, where a named position
    // stands for the whole group of the partner's records behind it and the
    // entry expands to those groups together. It is only where the partner
    // reads positions for groups AND its own side keeps its distinctness that
    // an entry names the one canonical position, since a record of this party
    // is then accepted against one record of the partner's. Both parties derive
    // the same reading for each direction, one from its own side of the
    // resolved cardinality and its own grouping, the other from what arrived.
    const statesPositionSets =
      !sides.localKeepsDuplicates || local.field !== undefined || bothSided;
    const entryPositionSets = statesPositionSets
      ? await runPaced(
          acceptedPositionSets(
            localAccepted,
            partnerAccepted,
            localRecords,
            positionsByOrdinal(partner),
            partnerPositionsMatched,
          ),
          pacer,
        )
      : undefined;
    if (round.partnerPartitionIsExact()) {
      const partnerEntries = await runPaced(
        acceptedPositionSets(
          partnerAccepted,
          localAccepted,
          partnerRecords,
          positionsByOrdinal(local.ownership),
          localPositionsMatched,
        ),
        pacer,
      );
      const rowsAcceptedWith = await runPaced(
        groupDistinctByKey(
          partnerAccepted,
          Int32Array.from(localAccepted, (rank) => local.rowOfOrdinal[rank]),
          partnerRecords,
        ),
        pacer,
      );
      // The partner states a round's entries in its own ascending row order,
      // which is ascending rank order, so the reading party takes the `i`-th
      // entry for the `i`-th of these (docs/spec/FAN_OUT_CASCADE.md, An entry is
      // attributed by its place in the round).
      const ranks = new Int32Builder();
      for (let rank = 0; rank < partnerRecords; ++rank)
        if (rowsAcceptedWith.starts[rank + 1] > rowsAcceptedWith.starts[rank])
          ranks.push(rank);
      partnerEntriesByIter[j] = {
        ranks: ranks.finish(),
        positions: partnerEntries,
        rows: rowsAcceptedWith,
      };
    } else {
      partnerEntriesByIter[j] = undefined;
      matchedPositionsByIter[j] = sortedDistinctInt32(localPositions);
    }

    const lowestPartnerRank = new Int32Array(localRecords).fill(-1);
    for (let p = 0; p < localAccepted.length; ++p) {
      if ((p + 1) % PACED_STRETCH_RECORDS === 0) await pacer.yieldWhenDue();
      const held = lowestPartnerRank[localAccepted[p]];
      if (held < 0 || partnerAccepted[p] < held)
        lowestPartnerRank[localAccepted[p]] = partnerAccepted[p];
    }
    const ranksAcceptedWith = bothSided
      ? await runPaced(
          groupDistinctByKey(localAccepted, partnerAccepted, localRecords),
          pacer,
        )
      : undefined;
    for (let rank = 0; rank < localRecords; ++rank) {
      if ((rank + 1) % PACED_STRETCH_RECORDS === 0) await pacer.yieldWhenDue();
      const partnerRank = lowestPartnerRank[rank];
      if (partnerRank < 0) continue;
      const row = local.rowOfOrdinal[rank];
      let theirIndex: number | Array<number>;
      if (entryPositionSets === undefined)
        theirIndex = partner.canonicalPosition[partnerRank];
      else {
        const positions = groupOf(entryPositionSets, rank);
        if (positions.length === 0)
          throw new InternalConsistencyError(
            "a linkage round accepted a record whose pairs rest on no position",
          );
        theirIndex = positions.length === 1 ? positions[0] : [...positions];
      }
      indexIterationMap[row] = { theirIndex, iteration: j };
      canonicalPositionOf[row] = local.ownership.canonicalPosition[rank];
      acceptedPartnerRank[row] = partnerRank;
      if (ranksAcceptedWith)
        acceptedPartnerRanks[row] = [...groupOf(ranksAcceptedWith, rank)];
    }

    // Every record standing in ANY of the round's candidate pairs leaves
    // candidacy, accepted or discarded.
    const touched = localIsSender
      ? resolved.touchedSenderRanks
      : resolved.touchedReceiverRanks;
    for (const ordinal of touched)
      outOfCandidacy[local.rowOfOrdinal[ordinal]] = 1;
  }

  const [identifiedIndexIterationMap, originalIndices] =
    indexIterationMap.reduce(
      (acc, x, i) => {
        if (x) {
          acc[0].push(x);
          acc[1].push(i);
        }
        return acc;
      },
      [[], []] as [MappedElementList, Array<number>],
    );

  const numMappedElements = identifiedIndexIterationMap.length;
  log.debug(
    `${participant.id}: ${numMappedElements}/${indexIterationMap.length} ` +
      "record(s) matched",
  );

  // Held for the returned list's check below, where this party is the "many"
  // side and its partner the "one": the pairing its own list named is what that
  // list has to come back holding, entry for entry. Where the partner keeps its
  // duplicates too the list comes back as runs and is held to the whole set of
  // partner records each entry was accepted with instead.
  const sentGroups =
    sides.localKeepsDuplicates && !sides.partnerKeepsDuplicates
      ? sentGrouping(
          identifiedIndexIterationMap,
          originalIndices,
          acceptedPartnerRank,
        )
      : undefined;

  log.debug(
    `${participant.id}: sending match map indexed by round, receiving ` +
      "partner's",
  );
  const theirMappedElements = await exchangeMappedElements(
    participant.id,
    conn,
    log,
    sendFirst,
    mappedElementSource(identifiedIndexIterationMap),
    () => partnerMappedElements ?? receiveMappedElements(),
  );

  // Translate the partner's list of our records into our own rows, checking
  // each entry against what THIS side resolved before it indexes anything.
  // Where this party holds the partner's exact partition, a round's entries
  // must be exactly the ones the pairing states, entry for entry in the order
  // sent, and each expands to the rows of our records accepted with that
  // partner record. Where it does not -- a deduplicating partner that omitted
  // its grouping -- an entry names one position and expands to the whole group
  // of ours behind it, the reading the single-valued deduplicating cascade uses
  // (docs/spec/DEDUPLICATING_MATCHES.md, Deriving one table from the exchanged association
  // maps). Either way the rows come out in ascending row order, and the groups
  // in the order of the list being translated, which is the ordering the
  // originating party reconstructs its own table from.
  const expanded: IterationMap = [];
  // How many entries of our own returned list belong to each of our matched
  // records: the count of the partner's entries that expanded to it, which is
  // the number of the partner's records accepted with it. Only a "many"
  // partner returns more than one, and only then is the tally read.
  const returnedEntriesPerRecord = sides.partnerKeepsDuplicates
    ? new Int32Array(indexIterationMap.length)
    : undefined;
  // The total, which is the length our own returned list is held to below: a
  // quantity we accumulate from the list already checked above and our own
  // pairing, never one read off the frame under check.
  let returnedEntries = 0;
  // Where the partner's partition is not held, a position of round `j` names
  // our records only where it is one of that round's matched positions and
  // every row behind it was accepted in that round. A side keeping no
  // duplicates is named by each record's canonical position alone, since a
  // partner reading positions for groups cannot tell a widened record's
  // positions apart. Returns the refusal's detail, or undefined.
  const refusalOfNamedPosition = (
    j: number,
    position: number,
  ): string | undefined => {
    if (indexInSorted(matchedPositionsByIter[j]!, position) < 0)
      return "names a record this side did not match on that round";
    const candidates = candidatesByIter[j];
    const [from, to] = positionRowRange(candidates, position);
    for (let r = from; r < to; ++r)
      if (indexIterationMap[candidates.rows[r]]?.iteration !== j)
        return "names a record this side did not match on that round";
    if (
      !sides.localKeepsDuplicates &&
      canonicalPositionOf[candidates.rows[from]] !== position
    )
      return "names a position other than the canonical one of the record it matched";
    return undefined;
  };
  // Which of each such round's matched positions the partner's list named,
  // slot for slot with `matchedPositionsByIter`.
  const namedPositionsByIter: Array<Uint8Array | undefined> =
    matchedPositionsByIter.map((positions) =>
      positions === undefined ? undefined : new Uint8Array(positions.length),
    );
  const entriesReadPerIter = new Int32Array(candidatesByIter.length);
  const {
    columns: [theirRounds],
    counts: theirPositionCounts,
    values: theirPositions,
  } = theirMappedElements;
  let positionsFrom = 0;
  for (let entry = 0; entry < theirMappedElements.entries; ++entry) {
    const e = { iteration: theirRounds[entry] };
    const positionsTo = positionsFrom + theirPositionCounts[entry];
    const entryPositionList = theirPositions.subarray(
      positionsFrom,
      positionsTo,
    );
    positionsFrom = positionsTo;
    if (e.iteration >= candidatesByIter.length)
      throw partnerProtocolError(
        participant.id,
        "the partner's mapped-element list names a key round this exchange " +
          "did not run",
      );
    const candidates = candidatesByIter[e.iteration];
    const positions = entryPositions(
      participant.id,
      entryPositionList,
      candidatePositionCount(candidates),
    );
    const expectedEntries = partnerEntriesByIter[e.iteration];
    let rows: ArrayLike<number> & Iterable<number>;
    if (expectedEntries !== undefined) {
      const place = entriesReadPerIter[e.iteration]++;
      if (place >= expectedEntries.ranks.length)
        throw partnerProtocolError(
          participant.id,
          "the partner's mapped-element list states more entries for a key " +
            "round than the records it accepted there",
        );
      const rank = expectedEntries.ranks[place];
      if (!positionsEqual(positions, groupOf(expectedEntries.positions, rank)))
        throw partnerProtocolError(
          participant.id,
          "the partner's mapped-element list names positions other than the " +
            "ones that round's accepted pairs rest on",
        );
      rows = groupOf(expectedEntries.rows, rank);
    } else {
      // Each position the entry names stands for the whole GROUP of this
      // party's records behind it, and the entry expands to those groups taken
      // together. Only a both-sided round reaches more than one position here:
      // elsewhere the naming party's record was accepted against one record of
      // this side, whose positions its canonical one stands for. The count is
      // held to the candidate width the agreed terms declare for the key,
      // which is the most values one of the partner's records can hold.
      const positionCeiling = bothSided
        ? keyWidthBound(bounds, e.iteration)
        : 1;
      if (positions.length > positionCeiling)
        throw partnerProtocolError(
          participant.id,
          "the partner's mapped-element list names more positions for one " +
            `record than the ${positionCeiling} that round admits`,
        );
      const groupRows: Array<number> = [];
      const namedPositions = namedPositionsByIter[e.iteration]!;
      for (const position of positions) {
        const refusal = refusalOfNamedPosition(e.iteration, position);
        if (refusal !== undefined)
          throw partnerProtocolError(
            participant.id,
            `the partner's mapped-element list ${refusal}`,
          );
        namedPositions[
          indexInSorted(matchedPositionsByIter[e.iteration]!, position)
        ] = 1;
        const [from, to] = positionRowRange(candidates, position);
        for (let r = from; r < to; ++r) groupRows.push(candidates.rows[r]);
      }
      rows = groupRows
        .sort((a, b) => a - b)
        .filter((row, at, sorted) => at === 0 || row !== sorted[at - 1]);
    }
    if (returnedEntriesPerRecord) {
      for (const row of rows) ++returnedEntriesPerRecord[row];
      returnedEntries += rows.length;
    }
    if (!sides.localKeepsDuplicates && rows.length !== 1)
      throw new InternalConsistencyError(
        "a mapped-element entry expanded to several rows on a side that " +
          "keeps none of its within-dataset duplicates",
      );
    for (const row of rows) expanded.push({ theirIndex: row });
  }
  // Coverage, read over (round, position): a round whose entries are held
  // entry for entry must state every one, and in any other round every
  // matched position that names our records must be named.
  for (let j = 0; j < candidatesByIter.length; ++j) {
    const expectedEntries = partnerEntriesByIter[j];
    if (expectedEntries !== undefined) {
      if (entriesReadPerIter[j] !== expectedEntries.ranks.length)
        throw partnerProtocolError(
          participant.id,
          "the partner's mapped-element list states fewer entries for a key " +
            "round than the records it accepted there",
        );
      continue;
    }
    const matchedPositions = matchedPositionsByIter[j]!;
    const namedPositions = namedPositionsByIter[j]!;
    for (let t = 0; t < matchedPositions.length; ++t)
      if (
        namedPositions[t] === 0 &&
        refusalOfNamedPosition(j, matchedPositions[t]) === undefined
      )
        throw partnerProtocolError(
          participant.id,
          "the partner's mapped-element list does not name every record " +
            "this side matched",
        );
  }

  log.debug(
    `${participant.id}: returning partner's map with original indices, ` +
      "receiving ours",
  );
  const returnedList = await exchangeMappedElements(
    participant.id,
    conn,
    log,
    sendFirst,
    returnedElementSource(expanded),
    () =>
      receiveWordList(
        conn,
        participant.id,
        "returned mapped-element list",
        {
          entries: sides.partnerKeepsDuplicates
            ? returnedEntries
            : numMappedElements,
          entryBytes: wordListEntryBytes(RETURNED_ELEMENT_LAYOUT),
        },
        [RETURNED_ELEMENT_LAYOUT],
      ),
  );
  const returnedRows = Array.from(returnedList.columns[0]);

  // Our own list, back with its positions resolved into the partner's rows. A
  // repeated row is admitted only where this party is the "many" side, and the
  // count check below then caps the length. The rule is injectivity modulo the
  // pairing this party resolved, so the "one" partner cannot decide which of
  // our records group together (docs/spec/DEDUPLICATING_MATCHES.md, Deriving
  // one table from the exchanged association maps). Where the partner keeps its
  // duplicates too it is read over runs (`resolveRunGroupedReturn`).
  assertPartnerIndexCount(
    participant.id,
    "the returned mapped-element list",
    returnedRows.length,
    sides.partnerKeepsDuplicates ? returnedEntries : numMappedElements,
  );
  // Under a both-sided multiplicity the run answering each of our entries is
  // held to the whole set of the partner's records that entry was accepted
  // with, which resolves each of those ranks to one of the partner's rows; the
  // table and its blocks are then read through that resolution. Every other
  // shape returns one row per entry and takes the rule above.
  const resolvedReturn = bothSided
    ? await runPaced(
        resolveRunGroupedReturn(
          participant.id,
          "the returned mapped-element list",
          returnedRows,
          partnerRecordCount,
          sentOwnerRuns(
            identifiedIndexIterationMap,
            originalIndices,
            acceptedPartnerRanks,
            returnedEntriesPerRecord!,
          ),
        ),
        // The whole list is in hand, so a fault in it is reported as the
        // partner's even where the connection has since ended.
        new EventLoopPacer(),
      )
    : undefined;
  if (resolvedReturn === undefined)
    assertPartnerIndices(
      participant.id,
      "the returned mapped-element list",
      returnedRows,
      partnerRecordCount,
      returnedListRules(sentGroups),
    );

  if (!sides.partnerKeepsDuplicates) {
    const table: [Array<number>, Array<number>] = [
      originalIndices.slice(0, returnedRows.length),
      returnedRows,
    ];
    reportRoundOfPair?.(
      identifiedIndexIterationMap.map((entry) => entry.iteration),
    );
    return table;
  }

  // Our own list came back EXPANDED: our matched records in the order we
  // sent them, each followed by the partner rows of the group it matched.
  // Walking our records in that order with the per-record tally reconstructs
  // the pairing, which is why the expansion order is normative.
  //
  // Under a BOTH-sided multiplicity each pair is labelled with the round it was
  // matched in as it is built, so the entity closure step can hold the table to
  // the round's own blocks below. Only that cardinality forms them: where one
  // side keeps its distinctness a cluster is one record of that side with the
  // group facing it, which the table's own shape already gives.
  const roundOfPair: Array<number> | undefined =
    bothSided || reportRoundOfPair !== undefined ? [] : undefined;
  const table: [Array<number>, Array<number>] = [[], []];
  let cursor = 0;
  for (let i = 0; i < originalIndices.length; ++i) {
    const row = originalIndices[i];
    for (let t = returnedEntriesPerRecord![row]; t > 0; --t) {
      table[0].push(row);
      table[1].push(returnedRows[cursor++]);
      roundOfPair?.push(identifiedIndexIterationMap[i].iteration);
    }
  }
  if (roundOfPair && resolvedReturn) {
    const clusters = await runPaced(
      roundDiagonalClosureSteps(
        participant.id,
        table,
        roundOfPair,
        closureBlocks(blocksByIter, resolvedReturn),
      ),
      pacer,
    );
    reportEntityClusters?.(clusters);
  }
  if (roundOfPair) reportRoundOfPair?.(roundOfPair);
  return table;
}

/** @internal */
export async function exchangeMappedElements<T>(
  id: string,
  conn: MessageConnection,
  log: {
    info: (...msg: Array<unknown>) => void;
    debug: (...msg: Array<unknown>) => void;
  },
  sendFirst: boolean,
  values: BinaryListSource,
  // Receives the partner's list, refusing it as a `protocol` failure.
  receive: () => Promise<T>,
): Promise<T> {
  if (sendFirst) {
    log.debug(`${id}: sending own mapped elements`);
    await sendMatchedList(conn, values);
    log.debug(`${id}: waiting for response`);
    const result = await receive();
    log.debug(`${id}: received other mapped elements`);
    return result;
  } else {
    // Send-before-refusal: a partner list refused at any part, on its header
    // or its body, is refused only after ours is sent, so the refusal does
    // not strand the partner waiting for our response.
    let received: { readonly list: T } | undefined;
    let partRefusal: ConnectionError | undefined;
    try {
      received = { list: await receive() };
    } catch (error) {
      if (!(error instanceof ConnectionError) || error.kind !== "protocol")
        throw error;
      partRefusal = error;
    }
    log.debug(`${id}: received other mapped elements`);
    log.debug(`${id}: sending own mapped elements`);
    await sendMatchedList(conn, values);
    if (received === undefined) throw partRefusal;
    return received.list;
  }
}
