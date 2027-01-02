// Every index list a party receives from its exchange partner addresses
// state the RECEIVING party owns: its own rows or per-round positions, or
// the partner's rows as counted on the authenticated terms exchange. The
// chokepoint below checks such a list against that state before it indexes
// anything or reaches the self-attested record. Every bound passed in is
// derived locally or from authenticated session state, never from the frame
// under check; a two-half table range-checks the anchoring half first, so
// the paired half's count is pinned to a locally held quantity rather than
// chosen by the partner, and a table with no distinct half at all is pinned
// to a pair-count bound the caller derived. The wire schemas accept any FINITE
// number, so integrality is checked here too: a fractional index addresses
// nothing and is `undefined`.
import {
  InternalConsistencyError,
  ConnectionError,
  UsageError,
  markStatesItsOwnNextStep,
} from "@alcove/errors/errors";
import { formatCount } from "@alcove/failure-causes/formatCount";
import {
  PACED_STRETCH_RECORDS,
  type PaceableSteps,
} from "@alcove/large-collections/eventLoop";
import {
  groupDistinctByKey,
  groupOf,
  indexInSorted,
  sortedDistinct,
  type Int32Groups,
} from "./int32Groups.ts";

/**
 * A partner-frame violation, tagged `"protocol"` so it is classified exactly like
 * a schema rejection from `receiveParsed` / `parseOrProtocolError` rather than
 * escaping as a bare runtime error.
 *
 * @param participantId - This party's participant id, prefixed on the message.
 * @param detail - What was wrong, naming the list rather than its contents: an
 *   index value is partner-supplied data and does not belong in a log line.
 */
export function partnerProtocolError(
  participantId: string,
  detail: string,
): ConnectionError {
  return new ConnectionError(
    `${participantId} protocol error: ${detail}`,
    "protocol",
  );
}

function entryCount(count: number): string {
  return `${count} ${count === 1 ? "entry" : "entries"}`;
}

/**
 * Requires a partner-supplied list to have exactly the number of entries
 * this party's own state implies.
 *
 * @param participantId - This party's participant id.
 * @param what - Names the list, for the error message.
 * @param count - The received entry count.
 * @param expected - The count this party derived locally. The length of a list
 *   read out of the frame under check is not one of those, since the partner
 *   chooses it; the two-half form is {@link assertPartnerIndexTable}, which
 *   pins the anchoring half to a local bound before its length is used here.
 * @throws A `"protocol"` {@link ConnectionError} on any other count.
 */
export function assertPartnerIndexCount(
  participantId: string,
  what: string,
  count: number,
  expected: number,
): void {
  if (count !== expected)
    throw partnerProtocolError(
      participantId,
      `${what} has ${entryCount(count)}, expected ${expected}`,
    );
}

// The most bytes of bitmap the repeat detector allocates for each entry of the
// list it reads, an arbitrary working value. The sorted form takes 9 bytes an
// entry and a binary search at each one, where the bitmap takes one access.
const BITMAP_BYTES_PER_ENTRY = 32;

// Duplicate detection over `[0, exclusiveBound)`: a bitmap where the bound is
// within a fixed ratio of the list's own length, and otherwise a mark on each
// of the list's distinct values, sorted. Neither may be sized by the bound
// alone: it may be the partner's row count, as large as MAX_RECORD_COUNT, and
// V8 answers an allocation that size by aborting the process. The entries of
// `indices` need not have been checked before.
function createRepeatDetector(
  indices: ReadonlyArray<number>,
  exclusiveBound: number,
): (index: number) => boolean {
  if (exclusiveBound <= indices.length * BITMAP_BYTES_PER_ENTRY) {
    const seen = new Uint8Array(exclusiveBound);
    return (index) => {
      const repeated = seen[index] === 1;
      seen[index] = 1;
      return repeated;
    };
  }
  const distinct = sortedDistinct(indices);
  const seen = new Uint8Array(distinct.length);
  return (index) => {
    const place = indexInSorted(distinct, index);
    const repeated = seen[place] === 1;
    seen[place] = 1;
    return repeated;
  };
}

/**
 * The grouping a list is required to be injective MODULO, entry for entry: what
 * this party's own outbound entry at that place was accepted against -- a key
 * round, and one of the partner's records within it.
 *
 * Both arrays run parallel to the list under check and hold state this party
 * computed and sent, never anything read from the frame under check. A caller
 * whose transport may hand the partner the sent objects themselves rather than a
 * serialization of them copies the two out before sending.
 */
export interface PartnerIndexGrouping {
  /** The key round each entry's outbound counterpart named. */
  readonly rounds: ArrayLike<number>;
  /**
   * The partner record it was accepted against within that round, as that
   * record's rank there. Where several of the partner's records were accepted
   * with one of this party's, the lowest of their ranks stands for the group.
   */
  readonly groups: ArrayLike<number>;
}

/** Optional per-list rules beyond whole, in-range, and non-repeating. */
export interface PartnerIndexRules {
  /**
   * Require the entries to arrive in ascending order. Set only where the
   * order is a property of the list rather than an incidental one: an
   * association table's local half is read in that order downstream (the
   * result rows, and the exchange record's reconstruction of them), so a
   * partner-resolved table that does not have it is refused here rather
   * than silently reordering what those readers reproduce.
   */
  ascending?: boolean;
  /**
   * Admit a repeated entry BETWEEN entries this party itself grouped together,
   * and require entries of different groups to differ. Set only where a repeat
   * is the protocol's own widening rather than a fault: the cascade's returned
   * mapped-element list on the "many" side of a deduplicating exchange, where
   * several of this party's records legitimately name one partner row
   * (docs/spec/DEDUPLICATING_MATCHES.md, Deriving one table from the exchanged association
   * maps).
   *
   * The grouping keeps that relaxation from handing the partner the pairing:
   * flat distinctness is replaced by injectivity modulo the grouping, so
   * the partner can neither merge two of this party's groups onto one row
   * nor split one across two. Distinctness is also what otherwise caps a
   * list's LENGTH at `exclusiveBound`, so a caller setting this must pin
   * the length against a locally computed count first
   * ({@link assertPartnerIndexCount}); this function then bounds the
   * entries alone.
   */
  repeatsGroupedBy?: PartnerIndexGrouping;
  /**
   * Admit a repeated entry with NO grouping to hold it to: the half of a
   * resolved association table naming the "one" side's rows under a
   * deduplicating cardinality, where several of the MANY side's records
   * link to one of them and the resolver -- not this party -- computed the
   * pairing (docs/spec/DEDUPLICATING_MATCHES.md, Deriving one table from the exchanged
   * association maps). There is no counterpart grouping to check against at
   * that call site, which is what separates this from
   * {@link repeatsGroupedBy}; the two relaxations here are alternatives
   * and setting both is a caller fault.
   *
   * Alongside `ascending` it leaves the half NON-DECREASING, the strictness
   * being exactly what distinctness held. Distinctness is also what
   * otherwise caps a list's LENGTH at `exclusiveBound`, so a caller setting
   * this must pin the length against a count it computed or holds from
   * authenticated session state first; {@link assertPartnerIndexTable} does
   * that by taking the half that keeps its distinctness as the anchor.
   */
  repeats?: boolean;
}

/**
 * Requires every entry of a partner-supplied index list to be a whole number in
 * `[0, exclusiveBound)`, with no entry repeated.
 *
 * Distinctness is the protocol invariant on all three matching paths --
 * one-to-one matching pairs each row at most once -- and it is what caps
 * the list's LENGTH at `exclusiveBound`, since a longer list cannot hold
 * distinct in-range entries. The length is therefore not a separate
 * argument, except under the two rules that relax distinctness --
 * `rules.repeatsGroupedBy`, which replaces it with injectivity modulo the
 * grouping it holds, and `rules.repeats`, which drops it for a half whose
 * multiplicity the partner's own side holds -- each leaving the length to the
 * caller's own count check. A list whose entries answer that grouping in RUNS
 * is read by {@link resolveRunGroupedReturn} instead, which holds it to the
 * pairing this party resolved rather than to a distinctness rule.
 *
 * @param participantId - This party's participant id.
 * @param what - Names the list, for the error message.
 * @param indices - The partner-supplied entries, in received order.
 * @param exclusiveBound - The count of addressable slots on this side. Derived
 *   locally or from authenticated session state, never from the received frame.
 * @param rules - Optional additional properties the list must have; see
 *   {@link PartnerIndexRules}.
 * @throws A `"protocol"` {@link ConnectionError} on a non-integer, out-of-range,
 *   or repeated entry, on a descending pair under `rules.ascending`, or on a pair
 *   breaking the grouping under `rules.repeatsGroupedBy`.
 */
export function assertPartnerIndices(
  participantId: string,
  what: string,
  indices: ReadonlyArray<number>,
  exclusiveBound: number,
  rules: PartnerIndexRules = {},
): void {
  const grouping = rules.repeatsGroupedBy;
  if (
    grouping !== undefined &&
    (grouping.rounds.length !== indices.length ||
      grouping.groups.length !== indices.length)
  )
    throw new InternalConsistencyError(
      `${what}: a grouped index check needs one group per entry, given ` +
        `${grouping.rounds.length} round(s) and ${grouping.groups.length} ` +
        `group(s) for ${entryCount(indices.length)}`,
    );
  if (grouping !== undefined && rules.repeats === true)
    throw new InternalConsistencyError(
      `${what}: each rule that relaxes distinctness holds every repeat to a ` +
        "different thing, so at most one of them applies to a list",
    );
  // Distinctness is what caps the length; the two rules that relax it leave the
  // cap to the caller's own count check (see PartnerIndexRules).
  const distinct = grouping === undefined && rules.repeats !== true;
  if (distinct && indices.length > exclusiveBound)
    throw partnerProtocolError(
      participantId,
      `${what} has ${entryCount(indices.length)}, more than the ` +
        `${exclusiveBound} this side can address`,
    );
  // A half admitting ungrouped repeats reports none, and allocates no detector for
  // the entries it would have tracked; a grouped or run-grouped one still needs the
  // detector, for the across-group half of its rule.
  const repeats =
    rules.repeats === true
      ? () => false
      : createRepeatDetector(indices, exclusiveBound);
  // Which index each group has taken so far, by round and then by partner
  // record. Only the first entry of a group consults the repeat
  // detector, so a legitimate repeat within one group is never treated as
  // one across groups.
  const indexByGroup = new Map<number, Map<number, number>>();
  let previous = -1;
  // Each entry is checked in one pass, the repeat before the order, so a
  // list that both repeats and descends is reported as the repeat -- the
  // narrower of the two faults, and the one every call site checks.
  for (let entry = 0; entry < indices.length; ++entry) {
    const index = indices[entry];
    if (!Number.isInteger(index))
      throw partnerProtocolError(
        participantId,
        `${what} has an entry that is not a whole number`,
      );
    if (index < 0 || index >= exclusiveBound)
      throw partnerProtocolError(
        participantId,
        `${what} has an index outside [0, ${exclusiveBound})`,
      );
    if (grouping) {
      const round = grouping.rounds[entry];
      let indexByRecord = indexByGroup.get(round);
      if (indexByRecord === undefined) {
        indexByRecord = new Map<number, number>();
        indexByGroup.set(round, indexByRecord);
      }
      const group = grouping.groups[entry];
      const taken = indexByRecord.get(group);
      if (taken === undefined) {
        if (repeats(index))
          throw partnerProtocolError(
            participantId,
            `${what} names one partner row for two of the partner's records ` +
              "this side matched",
          );
        indexByRecord.set(group, index);
      } else if (taken !== index)
        throw partnerProtocolError(
          participantId,
          `${what} names two partner rows for one of the partner's records ` +
            "this side matched",
        );
    } else if (repeats(index))
      throw partnerProtocolError(participantId, `${what} repeats an index`);
    if (rules.ascending === true && index < previous)
      throw partnerProtocolError(
        participantId,
        `${what} is not in ascending order`,
      );
    previous = index;
  }
}

/**
 * The pairing a RUN-grouped returned list has to reproduce: for each of this
 * party's own outbound entries, in the order it sent them, the key round it
 * named, how many entries of the list answer it, and the partner GROUPS its own
 * record was accepted with, as their ranks within that round.
 *
 * A rank stands for whichever of the two the round's frames left this party
 * holding: one of the partner's records where its grouping named the owners of
 * each matched position, and the whole group behind one matched position where
 * that grouping was absent (docs/spec/FAN_OUT_CASCADE.md, An absent grouping is all
 * ones). Either way it is a set of the partner's records this party's own
 * resolution accepted with one of its own, which is what the check reads.
 *
 * Every array holds state this party resolved for itself, never anything read
 * from the frame under check. `ownerStarts` runs one longer than `rounds`:
 * outbound entry `i` was accepted with the ranks at
 * `owners[ownerStarts[i] .. ownerStarts[i + 1])`.
 */
export interface PartnerIndexOwnerRuns {
  readonly rounds: ArrayLike<number>;
  readonly runLengths: ArrayLike<number>;
  readonly ownerStarts: ArrayLike<number>;
  readonly owners: ArrayLike<number>;
}

/**
 * A run-grouped returned list, resolved: which of the partner's rows each
 * accepted rank stands for. Every list is a typed array sized by the entries
 * and the accepted ranks in hand, so they hold as many as memory admits.
 *
 * A SET here is a distinct set of this party's outbound entries that the
 * return claims a row for, or that a rank was accepted with; sets are numbered
 * from 1, and two rows, or a row and a rank, share a number exactly where they
 * share the set.
 */
export interface ReturnedRows {
  /**
   * The distinct rows the list names, ascending. Held as doubles, since a
   * partner's row index can pass 2^32.
   */
  readonly rows: Float64Array;
  /** The places in `rows` of the rows claimed for each set, ascending. */
  readonly placesOfSet: Int32Groups;
  /** The set of round `j`'s rank `r`, at `rankStarts[j] + r`; 0 for none. */
  readonly setOfRank: Int32Array;
  /** Where each round's ranks start in `setOfRank`, and the total after. */
  readonly rankStarts: ReadonlyArray<number>;
}

/**
 * The set of this party's entries rank `rank` of round `round` was accepted
 * with, or 0 where the round accepted no such rank.
 */
export function setOfAcceptedRank(
  returned: ReturnedRows,
  round: number,
  rank: number,
): number {
  const at = returned.rankStarts[round] + rank;
  return at < returned.rankStarts[round + 1] ? returned.setOfRank[at] : 0;
}

/** @internal */
export function rowsOfAcceptedRank(
  returned: ReturnedRows,
  round: number,
  rank: number,
): Array<number> {
  const set = setOfAcceptedRank(returned, round, rank);
  return Array.from(
    groupOf(returned.placesOfSet, set),
    (place) => returned.rows[place],
  );
}

// Where each round's ranks start once every round's are laid end to end: a
// rank is dense within its round, so a round takes its highest rank plus one.
function* rankStartsByRound(
  runs: PartnerIndexOwnerRuns,
): PaceableSteps<Array<number>> {
  const ranksOfRound: Array<number> = [];
  for (let run = 0; run < runs.rounds.length; ++run) {
    if ((run + 1) % PACED_STRETCH_RECORDS === 0) yield;
    const round = runs.rounds[run];
    while (ranksOfRound.length <= round) ranksOfRound.push(0);
    for (let k = runs.ownerStarts[run]; k < runs.ownerStarts[run + 1]; ++k) {
      if ((k + 1) % PACED_STRETCH_RECORDS === 0) yield;
      if (runs.owners[k] >= ranksOfRound[round])
        ranksOfRound[round] = runs.owners[k] + 1;
    }
  }
  const starts = [0];
  for (const ranks of ranksOfRound) starts.push(starts.at(-1)! + ranks);
  return starts;
}

// The distinct sets of runs that a list's rows and the accepted ranks are
// claimed by, numbered as the runs are read in order. A set is the one it was
// before this run with this run added, so one number per set says which runs
// it holds: set 0 is the empty one, and everything a run claims out of one set
// moves to one and the same set.
class ClaimedSets {
  // How many sets there are, set 0 included.
  count = 1;
  // The round each set's runs are in.
  readonly rounds: Int32Array;
  // The set the latest run to claim something out of each set moved it to.
  private readonly extended: Int32Array;
  private round = 0;
  private firstOfRun = 1;

  // `claims` is how many claims all the runs make: each adds at most one set.
  constructor(claims: number) {
    this.rounds = new Int32Array(claims + 1);
    this.extended = new Int32Array(claims + 1);
  }

  startRun(round: number): void {
    this.round = round;
    this.firstOfRun = this.count;
  }

  // Whether the current run is in `set` already.
  holdsRun(set: number): boolean {
    return set >= this.firstOfRun;
  }

  // `set` with the current run added.
  withRun(set: number): number {
    if (this.extended[set] < this.firstOfRun) {
      this.extended[set] = this.count;
      this.rounds[this.count++] = this.round;
    }
    return this.extended[set];
  }
}

/**
 * Read a returned mapped-element list that comes back as RUNS -- one run per
 * outbound entry, holding the partner rows of every one of its records accepted
 * with that entry's -- and resolve which of the partner's rows each of its ranks
 * stands for (docs/spec/DEDUPLICATING_MATCHES.md, Deriving one table from the exchanged
 * association maps).
 *
 * What the list is held to is the pairing this party resolved for itself, read
 * through the only thing a row's identity can be checked by: WHICH of this
 * party's records the return claims it for. A rank was accepted with a definite
 * set of this party's records, so every row the return attributes to that same
 * set is one of that rank's, and a round's rows must fall into exactly the sets
 * its accepted ranks were pairs of -- no set the round did not accept together,
 * and none of them left without a row. So the check fixes which of this party's
 * records share a partner row, however its entries' rank sets overlap, and the
 * run lengths fix each record's row total. Where a record is in more than one
 * such set, how its rows divide among them can be the partner's own word.
 *
 * Each row belongs to one round as well: a record accepted in a round leaves
 * candidacy for every later one (docs/spec/FAN_OUT_MATCHING.md, Removal on a potential
 * match), so a row two rounds' runs name between them is refused. That is a
 * whole-list rule, the partition above reading each round on its own.
 *
 * That overlap is what a candidate set produces and what a rule keyed to one
 * rank per entry cannot state: two entries' rank sets then meet without
 * coinciding, so neither "identical runs" nor "disjoint runs" is the rule, and a
 * fabricated row would join clusters this party's own resolution kept apart. The
 * order of the rows WITHIN a run is the partner's own and is not read here.
 *
 * The list's length is not checked: the run lengths are the count the caller
 * pinned it to first ({@link assertPartnerIndexCount}), and a list they do not
 * cover is a caller fault rather than the partner's.
 *
 * @param participantId - This party's participant id.
 * @param what - Names the list, for the error message.
 * @param indices - The partner-supplied entries, in received order.
 * @param exclusiveBound - The partner's row count, declared on the terms
 *   exchange.
 * @param runs - What this party sent and what it resolved each entry against.
 * @returns As steps the caller paces, the partner rows each accepted rank
 *   stands for.
 * @throws A `"protocol"` {@link ConnectionError} on a non-integer or
 *   out-of-range entry, on a run naming one row twice, on a row named in two
 *   key rounds, or on a round whose rows fall into other sets of this party's
 *   records than the ones it accepted.
 */
export function* resolveRunGroupedReturn(
  participantId: string,
  what: string,
  indices: ReadonlyArray<number>,
  exclusiveBound: number,
  runs: PartnerIndexOwnerRuns,
): PaceableSteps<ReturnedRows> {
  const runCount = runs.rounds.length;
  if (
    runs.runLengths.length !== runCount ||
    runs.ownerStarts.length !== runCount + 1
  )
    throw new InternalConsistencyError(
      `${what}: a run-grouped return needs one length and one owner list per ` +
        `run, given ${runs.runLengths.length} and ` +
        `${runs.ownerStarts.length - 1} for ${runCount} run(s)`,
    );

  for (let entry = 0; entry < indices.length; ++entry) {
    if ((entry + 1) % PACED_STRETCH_RECORDS === 0) yield;
    const index = indices[entry];
    if (!Number.isInteger(index))
      throw partnerProtocolError(
        participantId,
        `${what} has an entry that is not a whole number`,
      );
    if (index < 0 || index >= exclusiveBound)
      throw partnerProtocolError(
        participantId,
        `${what} has an index outside [0, ${exclusiveBound})`,
      );
  }

  const rankStarts = yield* rankStartsByRound(runs);
  const roundCount = rankStarts.length - 1;
  // The sort runs in one stretch.
  const rows = sortedDistinct(indices);
  yield;

  // The two partitions of this party's own matched records that have to agree:
  // the one its resolution states, a set per accepted rank, and the one the
  // return states, a set per partner row it names.
  const sets = new ClaimedSets(indices.length + runs.ownerStarts[runCount]);
  const setOfRank = new Int32Array(rankStarts[roundCount]);
  const setOfRow = new Int32Array(rows.length);
  // The rounds holding an accepted rank, in the order the runs name them.
  const roundsHeld: Array<number> = [];
  const roundIsHeld = new Uint8Array(roundCount);

  let entry = 0;
  for (let run = 0; run < runCount; ++run) {
    const round = runs.rounds[run];
    sets.startRun(round);
    const ownersTo = runs.ownerStarts[run + 1];
    for (let k = runs.ownerStarts[run]; k < ownersTo; ++k) {
      if ((k + 1) % PACED_STRETCH_RECORDS === 0) yield;
      if (roundIsHeld[round] === 0) {
        roundIsHeld[round] = 1;
        roundsHeld.push(round);
      }
      const at = rankStarts[round] + runs.owners[k];
      setOfRank[at] = sets.withRun(setOfRank[at]);
    }
    for (let k = 0; k < runs.runLengths[run]; ++k, ++entry) {
      if ((entry + 1) % PACED_STRETCH_RECORDS === 0) yield;
      if (entry >= indices.length)
        throw new InternalConsistencyError(
          `${what}: a run-grouped return needs its runs to cover the list, ` +
            `given runs running past ${entryCount(indices.length)}`,
        );
      const place = indexInSorted(rows, indices[entry]);
      const claimedBy = setOfRow[place];
      if (sets.holdsRun(claimedBy))
        throw partnerProtocolError(
          participantId,
          `${what} names one partner row twice for one record this side ` +
            "matched",
        );
      // Read over the whole list, since a partition read round by round cannot
      // see a row in two rounds: a record accepted in one leaves candidacy for
      // every later one (docs/spec/FAN_OUT_MATCHING.md, Removal on a potential
      // match), so such a row joins clusters this party's resolution kept apart.
      if (claimedBy !== 0 && sets.rounds[claimedBy] !== round)
        throw partnerProtocolError(
          participantId,
          `${what} names one partner row in two key rounds`,
        );
      setOfRow[place] = sets.withRun(claimedBy);
    }
  }
  if (entry !== indices.length)
    throw new InternalConsistencyError(
      `${what}: a run-grouped return needs its runs to cover the list, given ` +
        `runs totalling ${entry} for ${entryCount(indices.length)}`,
    );

  const accepted = new Uint8Array(sets.count);
  for (let at = 0; at < setOfRank.length; ++at) {
    if ((at + 1) % PACED_STRETCH_RECORDS === 0) yield;
    accepted[setOfRank[at]] = 1;
  }
  const places = new Int32Array(rows.length);
  for (let place = 0; place < places.length; ++place) places[place] = place;
  const placesOfSet = yield* groupDistinctByKey(setOfRow, places, sets.count);

  // Whether each round's rows are claimed for a set it did not accept, and
  // whether a set it accepted has no row.
  const holdsUnaccepted = new Uint8Array(roundCount);
  const leavesRowless = new Uint8Array(roundCount);
  for (let set = 1; set < sets.count; ++set) {
    if (set % PACED_STRETCH_RECORDS === 0) yield;
    const hasRows = placesOfSet.starts[set + 1] > placesOfSet.starts[set];
    if (hasRows && accepted[set] === 0) holdsUnaccepted[sets.rounds[set]] = 1;
    if (!hasRows && accepted[set] === 1) leavesRowless[sets.rounds[set]] = 1;
  }
  for (const round of roundsHeld) {
    if (holdsUnaccepted[round] === 1)
      throw partnerProtocolError(
        participantId,
        `${what} names one partner row for a set of this side's records ` +
          "the round did not accept together",
      );
    if (leavesRowless[round] === 1)
      throw partnerProtocolError(
        participantId,
        `${what} leaves a group of the partner's records this side matched ` +
          "without a row",
      );
  }

  return { rows, placesOfSet, setOfRank, rankStarts };
}

// Neither grouped rule is offered here: each replaces distinctness with a
// rule read against a grouping, which says nothing about a list's length,
// where this form needs one half's length pinned before it holds the other
// to it. A call site whose table admits a GROUPED repeat therefore checks
// its halves itself, against a count it computed, rather than through this
// form.
/** One half of a partner-supplied association table, with what bounds it. */
interface PartnerIndexTableHalf extends Omit<
  PartnerIndexRules,
  "repeatsGroupedBy"
> {
  /** Names the half, for the error message. */
  what: string;
  /** The partner-supplied entries, in received order. */
  indices: ReadonlyArray<number>;
  /** The count of slots this half addresses. See {@link assertPartnerIndices}. */
  exclusiveBound: number;
}

/**
 * The half a two-half check anchors on: the one that keeps its distinctness, and
 * so cannot admit repeats. See {@link assertPartnerIndexTable}.
 */
type PartnerIndexTableAnchorHalf = Omit<PartnerIndexTableHalf, "repeats">;

/**
 * Requires both halves of a partner-supplied association table to hold whole,
 * in-range indices and to pair up, one entry of each half per matched pair.
 *
 * The halves are checked in this order for a reason the callers cannot
 * enforce themselves: the pairing is expressed as the second half having as
 * many entries as the first, and that expected count is only a quantity
 * this party holds once the first half has been range-checked -- which
 * caps its length at `anchorHalf.exclusiveBound`, distinctness being what
 * makes a longer list impossible. Running the halves through this one
 * entry point keeps the order out of the callers' hands.
 *
 * Which half anchors is therefore whichever one keeps its distinctness.
 * That is the half addressing this party's own rows for a table with one
 * entry per matched record; under a deduplicating cardinality it is the
 * half naming the MANY side's rows, whichever party those belong to, since
 * the "one" side's rows are what a group of them repeats
 * (docs/spec/DEDUPLICATING_MATCHES.md, Deriving one table from the exchanged
 * association maps). Either bound is a quantity this party holds
 * independently of the frame -- one of its own counts, or a record count
 * held on the authenticated terms exchange.
 *
 * Either half may additionally have the {@link PartnerIndexRules} a call
 * site's own table has to satisfy, applied to that half alone.
 *
 * @param participantId - This party's participant id.
 * @param anchorHalf - The distinct half, whose range-checked length pins the
 *   other's.
 * @param pairedHalf - The half held to that length, which may admit repeats.
 * @throws A `"protocol"` {@link ConnectionError} on a bad entry in either half,
 *   on halves of unequal length, or on a half breaking a rule it declared.
 */
export function assertPartnerIndexTable(
  participantId: string,
  anchorHalf: PartnerIndexTableAnchorHalf,
  pairedHalf: PartnerIndexTableHalf,
): void {
  assertPartnerIndices(
    participantId,
    anchorHalf.what,
    anchorHalf.indices,
    anchorHalf.exclusiveBound,
    { ascending: anchorHalf.ascending },
  );
  assertPartnerIndexCount(
    participantId,
    pairedHalf.what,
    pairedHalf.indices.length,
    anchorHalf.indices.length,
  );
  assertPartnerIndices(
    participantId,
    pairedHalf.what,
    pairedHalf.indices,
    pairedHalf.exclusiveBound,
    { ascending: pairedHalf.ascending, repeats: pairedHalf.repeats },
  );
}

/**
 * The most partner rows a both-sided table can pair with one of this party's
 * rows: the entries one V8 `Set` holds, 2^24, past which `add` throws a
 * `RangeError` (docs/spec/SINGLE_PASS_CEILING.md, The limits over file-sync).
 */
export const MAX_PARTNER_ROWS_OF_ONE_ROW = 2 ** 24;

/**
 * The refusal for a both-sided table pairing more than
 * {@link MAX_PARTNER_ROWS_OF_ONE_ROW} partner rows with one of this party's
 * rows. Composed from fixed text alone, and states its own next step: a retry
 * on the same data and terms refuses identically.
 */
export function partnerRowsOfOneRowError(): UsageError {
  return markStatesItsOwnNextStep(
    new UsageError(
      `one of your records matched more than ` +
        `${formatCount(MAX_PARTNER_ROWS_OF_ONE_ROW)} of your partner's ` +
        `records, more than an exchange can pair with one record, so the ` +
        `exchange stopped. A linkage key that matches almost every record, ` +
        `such as one on a field with the same value in most rows, causes ` +
        `this: agree on new terms with your partner that leave that key ` +
        `out, and run the exchange again.`,
    ),
  );
}

/** One half of a table neither half of which keeps its distinctness. */
interface PartnerPairTableHalf {
  /** Names the half, for the error message. */
  readonly what: string;
  /** The partner-supplied entries, in received order. */
  readonly indices: ReadonlyArray<number>;
  /** The count of slots this half addresses. See {@link assertPartnerIndices}. */
  readonly exclusiveBound: number;
}

/**
 * Requires both halves of a partner-supplied association table whose BOTH
 * halves repeat to hold whole, in-range indices, to pair up entry for entry,
 * and to name each pair once, within a bound on the table's pair count that
 * this party derived for itself.
 *
 * The two-half form for a both-sided deduplicating cardinality, where each
 * party's records may group the other's and neither half is distinct
 * (docs/spec/DEDUPLICATING_MATCHES.md, Deriving one table from the exchanged association
 * maps). {@link assertPartnerIndexTable} takes the distinct half's range check
 * as the length bound; with no such half the bound is passed in, and it must be
 * a product of counts this party holds -- its own row count and the record
 * count the partner declared on the terms exchange -- rather than anything read
 * off the frame under check.
 *
 * `ascendingHalf` is the half the table is ordered by, non-decreasing rather
 * than strictly ascending since a row of that half stands in as many pairs as
 * it has partners. Its equal runs are contiguous, which is what the
 * pair-uniqueness rule reads: a pair named twice is one link counted twice by
 * every consumer of the table.
 *
 * @param participantId - This party's participant id.
 * @param ascendingHalf - The half whose order the table follows.
 * @param pairedHalf - The half whose order within one run is the resolving
 *   party's own and is not read here.
 * @param maxPairs - The most pairs the two parties' record counts admit, as a
 *   `bigint` so a product past 2^53 is exact.
 * @throws A `"protocol"` {@link ConnectionError} on a table longer than
 *   `maxPairs`, on a bad entry in either half, on halves of unequal length, on
 *   a descending pair in `ascendingHalf`, or on a repeated pair; the
 *   {@link partnerRowsOfOneRowError} {@link UsageError} on a row of
 *   `ascendingHalf` paired with more than {@link MAX_PARTNER_ROWS_OF_ONE_ROW}
 *   distinct rows of a partner that has more.
 */
export function assertPartnerPairTable(
  participantId: string,
  ascendingHalf: PartnerPairTableHalf,
  pairedHalf: PartnerPairTableHalf,
  maxPairs: bigint,
): void {
  if (maxPairs < 0n)
    throw new InternalConsistencyError(
      `${ascendingHalf.what}: a pair-count bound is a whole number of pairs ` +
        `this party's own counts give exactly, given ${maxPairs}`,
    );
  if (BigInt(ascendingHalf.indices.length) > maxPairs)
    throw partnerProtocolError(
      participantId,
      `${ascendingHalf.what} has ${entryCount(ascendingHalf.indices.length)}, ` +
        `more than the ${maxPairs} pair(s) the two parties' record counts ` +
        "admit",
    );
  assertPartnerIndices(
    participantId,
    ascendingHalf.what,
    ascendingHalf.indices,
    ascendingHalf.exclusiveBound,
    { ascending: true, repeats: true },
  );
  assertPartnerIndexCount(
    participantId,
    pairedHalf.what,
    pairedHalf.indices.length,
    ascendingHalf.indices.length,
  );
  assertPartnerIndices(
    participantId,
    pairedHalf.what,
    pairedHalf.indices,
    pairedHalf.exclusiveBound,
    { repeats: true },
  );
  const repeatedPartnerRow = () =>
    partnerProtocolError(
      participantId,
      `${pairedHalf.what} names one row twice for one record of the other side`,
    );
  const partnersOfRun = new Set<number>();
  const entries = ascendingHalf.indices.length;
  for (let runStart = 0, runEnd = 0; runStart < entries; runStart = runEnd) {
    const row = ascendingHalf.indices[runStart];
    while (runEnd < entries && ascendingHalf.indices[runEnd] === row) ++runEnd;
    // A run longer than one Set holds is checked for a repeat in a sorted copy
    // instead, and refused as a repeat if it has one, else as more distinct
    // partner rows than the Set holds. Against a partner with no more rows
    // than that, a longer run repeats one, which the Set finds early.
    if (
      runEnd - runStart > MAX_PARTNER_ROWS_OF_ONE_ROW &&
      pairedHalf.exclusiveBound > MAX_PARTNER_ROWS_OF_ONE_ROW
    ) {
      if (runRepeatsARow(pairedHalf, runStart, runEnd))
        throw repeatedPartnerRow();
      throw partnerRowsOfOneRowError();
    }
    partnersOfRun.clear();
    for (let entry = runStart; entry < runEnd; ++entry) {
      if (partnersOfRun.has(pairedHalf.indices[entry]))
        throw repeatedPartnerRow();
      partnersOfRun.add(pairedHalf.indices[entry]);
    }
  }
}

// The element type holds every index below the half's bound, already checked.
function runRepeatsARow(
  half: PartnerPairTableHalf,
  runStart: number,
  runEnd: number,
): boolean {
  const run =
    half.exclusiveBound <= 2 ** 32
      ? new Uint32Array(runEnd - runStart)
      : new Float64Array(runEnd - runStart);
  for (let entry = runStart; entry < runEnd; ++entry)
    run[entry - runStart] = half.indices[entry];
  run.sort();
  for (let entry = 1; entry < run.length; ++entry)
    if (run[entry] === run[entry - 1]) return true;
  return false;
}
