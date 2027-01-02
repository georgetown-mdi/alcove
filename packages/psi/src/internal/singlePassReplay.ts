import { roundCandidatePairSweep } from "./roundResolution.ts";
import type { AssociationTable } from "@alcove/linkage-terms/associationTable";
import type { ClosureBlock } from "../entityClosure.ts";
import {
  MAX_MAP_SHARD_ENTRIES,
  ShardedMap,
} from "@alcove/large-collections/shardedMap";
import {
  type MultiplicitySides,
  roundAcceptance,
} from "./linkageCardinality.ts";
import {
  PACED_STRETCH_RECORDS,
  type PaceableSteps,
  runUnpaced,
} from "@alcove/large-collections/eventLoop";
import type { KeyCells } from "../singlePassIndexTable.ts";

// --- the record-level resolution ---------------------------------------------

// The candidate records each of one round's values stands for, on one party.
// Uniqueness is per VALUE, not per record: a value two candidate records share is
// ambiguous and leaves the round on a party that does not deduplicate, while those
// records' other candidates stay in it (docs/spec/FAN_OUT_MATCHING.md, Value-level round
// participation). A "many" party keeps such a value instead and stands it for the
// whole GROUP of its records holding it (docs/spec/DEDUPLICATING_MATCHES.md,
// The per-side rules), which is the whole of
// the per-side difference a deduplicating cardinality makes here. A record out of
// candidacy contributes nothing either way, which is how a value ambiguous in one
// round becomes usable in a later one.
//
// The sweep asks the two sides different questions, so each is built into the form
// that answers its own. The sender's side is asked whether the row the loop has
// reached takes part with a value (RoundValueParticipation); the receiver's is
// asked which rows a value stands for (RoundValueOwners). A "many" sender's group
// is the rows its own ascending loop reaches, so only the receiver's form ever
// needs the groups materialized. A "many" sender needs no form at all: dropping
// nothing leaves it asking a question fixed at yes for every value the sweep reads
// off its own candidate rows, which singlePassRoundValueParticipation.test.ts pins.

// The first pass both forms share: the first candidate row holding each of the
// round's values, and the values more than one candidate row holds. Sharded: a
// round holds one entry per distinct value, which can be more than one V8 Map
// holds.
/** @internal exported for the round-value participation differential test. */
export function* roundValueFirstRows(
  cells: KeyCells,
  numRecords: number,
  outOfCandidacy: Uint8Array,
  shardEntries: number = MAX_MAP_SHARD_ENTRIES,
): PaceableSteps<{
  firstRow: ShardedMap<number, number>;
  recurring: ShardedMap<number, true>;
}> {
  const firstRow = new ShardedMap<number, number>(shardEntries);
  const recurring = new ShardedMap<number, true>(shardEntries);
  for (let row = 0; row < numRecords; ++row) {
    if ((row + 1) % PACED_STRETCH_RECORDS === 0) yield;
    if (outOfCandidacy[row]) continue;
    const width = cells.count(row);
    for (let k = 0; k < width; ++k) {
      const value = cells.valueAt(row, k);
      if (firstRow.setIfAbsent(value, row) !== undefined)
        recurring.setIfAbsent(value, true);
    }
  }
  return { firstRow, recurring };
}

// What a dropping party's first-row map holds for a value more than one of its
// candidate rows holds, which the round drops: no row, as no entry is deleted.
const DROPPED_FROM_ROUND = -1;

function* dropRecurring(
  firstRow: ShardedMap<number, number>,
  recurring: ShardedMap<number, true>,
): PaceableSteps<void> {
  let dropped = 0;
  for (const value of recurring.keys()) {
    if (++dropped % PACED_STRETCH_RECORDS === 0) yield;
    firstRow.set(value, DROPPED_FROM_ROUND);
  }
}

// The sender's form on a party that DROPS its duplicates: the values the round
// keeps, each against the one candidate row holding it.
/** @internal exported for the round-value participation differential test. */
export class RoundValueParticipation {
  private readonly firstRow: ShardedMap<number, number>;

  private constructor(firstRow: ShardedMap<number, number>) {
    this.firstRow = firstRow;
  }

  static *forRound(
    cells: KeyCells,
    numRecords: number,
    outOfCandidacy: Uint8Array,
    shardEntries: number = MAX_MAP_SHARD_ENTRIES,
  ): PaceableSteps<RoundValueParticipation> {
    const { firstRow, recurring } = yield* roundValueFirstRows(
      cells,
      numRecords,
      outOfCandidacy,
      shardEntries,
    );
    yield* dropRecurring(firstRow, recurring);
    return new RoundValueParticipation(firstRow);
  }

  /** Whether `row` takes part in this round with `value`. */
  holds(value: number, row: number): boolean {
    return this.firstRow.get(value) === row;
  }
}

class RoundValueOwners {
  // `groups` is absent on a party that drops its duplicates, where a value the
  // round keeps has exactly one owner and `firstRow` is the whole answer. On a
  // "many" party it holds the ascending group behind every value more than one of
  // its candidate rows contributed, which is the only case that allocates past the
  // single-owner map.
  private readonly firstRow: ShardedMap<number, number>;
  private readonly groups: ShardedMap<number, Array<number>> | undefined;

  private constructor(
    firstRow: ShardedMap<number, number>,
    groups: ShardedMap<number, Array<number>> | undefined,
  ) {
    this.firstRow = firstRow;
    this.groups = groups;
  }

  static *forRound(
    cells: KeyCells,
    numRecords: number,
    outOfCandidacy: Uint8Array,
    keepsDuplicates: boolean,
    shardEntries: number = MAX_MAP_SHARD_ENTRIES,
  ): PaceableSteps<RoundValueOwners> {
    const { firstRow, recurring } = yield* roundValueFirstRows(
      cells,
      numRecords,
      outOfCandidacy,
      shardEntries,
    );
    if (!keepsDuplicates) {
      yield* dropRecurring(firstRow, recurring);
      return new RoundValueOwners(firstRow, undefined);
    }
    const groups = new ShardedMap<number, Array<number>>(shardEntries);
    let opened = 0;
    for (const value of recurring.keys()) {
      if (++opened % PACED_STRETCH_RECORDS === 0) yield;
      groups.setIfAbsent(value, []);
    }
    // A second pass over the recurring values alone, in row order, so each group
    // ascends -- which is what makes the sweep's candidate order reproducible. A
    // row holding one value twice (a candidate producer whose set did not collapse
    // its repeats) stands in the group once.
    for (let row = 0; row < numRecords; ++row) {
      if ((row + 1) % PACED_STRETCH_RECORDS === 0) yield;
      if (outOfCandidacy[row]) continue;
      const width = cells.count(row);
      for (let k = 0; k < width; ++k) {
        const group = groups.get(cells.valueAt(row, k));
        if (group !== undefined && group[group.length - 1] !== row)
          group.push(row);
      }
    }
    return new RoundValueOwners(firstRow, groups);
  }

  /** Appends every candidate row `value` stands for, ascending, to `into`. */
  appendOwners(value: number, into: Array<number>): void {
    const first = this.firstRow.get(value);
    if (first === undefined || first === DROPPED_FROM_ROUND) return;
    const group = this.groups?.get(value);
    if (group === undefined) into.push(first);
    else for (const row of group) into.push(row);
  }
}

/**
 * The receiver's value each matched sender value pairs with, looked up by the
 * sender's value id; `undefined` where it matched none.
 *
 * @internal the lookup {@link singlePassCascadeReplaySteps} reads.
 */
export interface MatchedValueLookup {
  get(senderValue: number): number | undefined;
}

// One Int32 slot per sender value id up to the highest matched, -1 where none
// matched: an id indexes the sender's setup and a slot holds a receiver value
// id, each under MAX_SINGLE_PASS_SET_ELEMENTS. An id past the slots, as a
// partner's index table can name, reads as no match.
/** @internal exported for the past-the-Map-limit tests. */
export class MatchedValues implements MatchedValueLookup {
  private readonly receiverValueOf: Int32Array;

  private constructor(receiverValueOf: Int32Array) {
    this.receiverValueOf = receiverValueOf;
  }

  static of(
    senderValueIds: ArrayLike<number>,
    receiverValueIds: ArrayLike<number>,
  ): MatchedValues {
    let highest = -1;
    for (let k = 0; k < senderValueIds.length; ++k)
      highest = Math.max(highest, senderValueIds[k]);
    const receiverValueOf = new Int32Array(highest + 1).fill(-1);
    for (let k = 0; k < senderValueIds.length; ++k)
      receiverValueOf[senderValueIds[k]] = receiverValueIds[k];
    return new MatchedValues(receiverValueOf);
  }

  get(senderValue: number): number | undefined {
    if (
      !Number.isInteger(senderValue) ||
      senderValue < 0 ||
      senderValue >= this.receiverValueOf.length
    )
      return undefined;
    const receiverValue = this.receiverValueOf[senderValue];
    return receiverValue < 0 ? undefined : receiverValue;
  }
}

/**
 * What one replay of the cascade produced: the matched table, and -- under
 * `many-to-many` alone -- the round each pair was matched in together with the
 * round's blocks, which the closure check reads
 * ({@link ./entityClosure.roundDiagonalClosureSteps}).
 *
 * Every other cardinality leaves `closure` absent: a matched value stands for
 * a group on one side at most, so a cluster is one record of the distinct side
 * with the group facing it, which the table's own shape already gives.
 */
export interface SinglePassReplay {
  readonly table: AssociationTable;
  readonly closure?: {
    readonly roundOfPair: Array<number>;
    readonly blocks: Array<ClosureBlock>;
  };
}

/**
 * Replay the cascade locally over both parties' index tables, applying the
 * record-level resolution rule (docs/spec/FAN_OUT_MATCHING.md, Record-level resolution).
 * For each linkage key in the agreed order:
 *
 * 1. lift the round's value-level matches to record-level candidate pairs, several
 *    equal value pairs between the same two records collapsing to one;
 * 2. sweep those pairs in ascending (sender row, receiver row) order. Under a
 *    one-to-one cardinality, accept a pair when some largest pairing of the
 *    round holds it and every pair accepted before it; under a deduplicating
 *    one, accept it unless a side held to one pair already has its record
 *    accepted;
 * 3. remove every record appearing in ANY of the round's candidate pairs --
 *    accepted or not -- from candidacy for every later key.
 *
 * The order is fixed normatively because it decides which of two ambiguous
 * matches wins, and both of its components are role-derived, so both
 * parties reproduce the same table from the same frames: the sweep walks
 * sender rows ascending and sorts each row's receiver candidates, reading
 * no map's iteration order, value bytes, or encrypted element position.
 *
 * `sides` holds the receiver's own resolved cardinality, feeding the two
 * steps a deduplicating one relaxes and nothing else: the "many" side keeps
 * a value several of its candidate records hold and stands the round's
 * position for that group -- {@link RoundValueOwners} materializes the
 * receiver's; a "many" sender needs no {@link RoundValueParticipation},
 * its group being just the rows its own ascending loop reaches -- and step
 * 2's acceptance clause binds the MANY side's record alone
 * (docs/spec/DEDUPLICATING_MATCHES.md, The per-side rules). Which side is which is read
 * from the receiver's label, reproducing what the cascade computes from
 * the two parties' mirror labels for the same exchange. Where both sides
 * keep them a matched value stands for a group on each side, the round's
 * pairs fall into one block per matched value, and those blocks are
 * returned beside the table for the closure check the cascade runs over its
 * own (docs/spec/DEDUPLICATING_MATCHES.md, The `many-to-many` entity closure).
 *
 * On inputs where every cell holds at most one value and neither side
 * deduplicates this reduces to the single-valued cascade: each round's
 * candidate pairs are then a partial one-to-one correspondence, so the
 * sweep accepts every pair and removal on a potential match coincides with
 * removal on a match.
 *
 * The replay runs on an open connection, so it comes as steps the caller
 * paces.
 */
export function* singlePassCascadeReplaySteps(
  receiverCells: Array<KeyCells>,
  senderCells: Array<KeyCells>,
  senderToReceiverDistinctValue: MatchedValueLookup,
  numReceiverRecords: number,
  numSenderRecords: number,
  sides: MultiplicitySides,
  shardEntries: number = MAX_MAP_SHARD_ENTRIES,
): PaceableSteps<SinglePassReplay> {
  const receiverKeepsDuplicates = sides.localKeepsDuplicates;
  const senderKeepsDuplicates = sides.partnerKeepsDuplicates;
  const acceptance = roundAcceptance(sides, false);

  const receiverOut = new Uint8Array(numReceiverRecords);
  const senderOut = new Uint8Array(numSenderRecords);
  const pairedWith = new Int32Array(numReceiverRecords).fill(-1);
  // Only a "many" SENDER pairs several of its records with one receiver record.
  // The first of them stays in `pairedWith`, so every other cardinality allocates
  // nothing here and records a pairing by assignment alone -- which is also what
  // leaves the second-pair path unreachable from those cardinalities rather than
  // guarded within one.
  const furtherSenderRows = senderKeepsDuplicates
    ? new ShardedMap<number, Array<number>>(shardEntries)
    : undefined;
  const acceptPair =
    furtherSenderRows === undefined
      ? (receiverRow: number, senderRow: number): void => {
          pairedWith[receiverRow] = senderRow;
        }
      : (receiverRow: number, senderRow: number): void => {
          if (pairedWith[receiverRow] < 0) {
            pairedWith[receiverRow] = senderRow;
            return;
          }
          const further = furtherSenderRows.get(receiverRow);
          if (further === undefined)
            furtherSenderRows.set(receiverRow, [senderRow]);
          else further.push(senderRow);
        };
  const receiverCandidates: Array<number> = [];
  // Both sides keeping their duplicates is what stands a matched value for a
  // group on each side, so the round's pairs fall into blocks and the table is
  // held to the closure over them. Every other cardinality allocates nothing
  // here and returns no closure.
  const bothSided = receiverKeepsDuplicates && senderKeepsDuplicates;
  const blocks: Array<ClosureBlock> | undefined = bothSided ? [] : undefined;
  // The round each receiver record was accepted in. One round holds all of a
  // record's pairs: a record standing in any of round j's candidate pairs
  // leaves candidacy for every later round (docs/spec/FAN_OUT_MATCHING.md, Removal on
  // a potential match), so the label per pair is read off its receiver row.
  const roundOfReceiverRow = bothSided
    ? new Int32Array(numReceiverRecords)
    : undefined;

  for (let j = 0; j < receiverCells.length; ++j) {
    const receiverOwners = yield* RoundValueOwners.forRound(
      receiverCells[j],
      numReceiverRecords,
      receiverOut,
      receiverKeepsDuplicates,
      shardEntries,
    );
    // Absent on a sender that keeps its duplicates: the loop below reads each
    // value off the candidate row it has reached, and such a sender keeps every
    // value one of its candidate rows holds, so there is nothing left to ask. Only
    // a sender that drops them has a round its own rows can fall out of.
    const senderParticipation = senderKeepsDuplicates
      ? undefined
      : yield* RoundValueParticipation.forRound(
          senderCells[j],
          numSenderRecords,
          senderOut,
          shardEntries,
        );
    // The round's record-level candidate pairs, emitted in the canonical
    // order the shared sweep resolves them in: the ascending sender-row loop
    // with each row's receiver candidates sorted. Rows ARE their own ranks
    // here, this strategy holding both parties' rows.
    const pairSenderRows: Array<number> = [];
    const pairReceiverRows: Array<number> = [];
    // One block per value this round matched, keyed by the receiver's own value
    // index: the pairing between the two parties' value indices is a bijection
    // over the matched values, so either side's index names one block.
    const blockOfValue = bothSided
      ? new ShardedMap<
          number,
          { localRows: ReadonlyArray<number>; partnerRows: Array<number> }
        >(shardEntries)
      : undefined;

    // The records walked and the pairs formed since the last yield.
    let work = 0;
    for (let senderRow = 0; senderRow < numSenderRecords; ++senderRow) {
      if (++work >= PACED_STRETCH_RECORDS) {
        work = 0;
        yield;
      }
      if (senderOut[senderRow]) continue;
      receiverCandidates.length = 0;
      const width = senderCells[j].count(senderRow);
      for (let k = 0; k < width; ++k) {
        const senderValue = senderCells[j].valueAt(senderRow, k);
        // Not held here means the value left the round: ambiguous within the
        // sender's own round, which only a side that drops its duplicates does.
        if (
          senderParticipation !== undefined &&
          !senderParticipation.holds(senderValue, senderRow)
        )
          continue;
        const receiverValue = senderToReceiverDistinctValue.get(senderValue);
        if (receiverValue === undefined) continue;
        const owned = receiverCandidates.length;
        receiverOwners.appendOwners(receiverValue, receiverCandidates);
        // A value every one of its receiver rows has already left candidacy for
        // owns nothing this round and forms no block.
        if (blockOfValue === undefined || receiverCandidates.length === owned)
          continue;
        let block = blockOfValue.get(receiverValue);
        if (block === undefined) {
          block = {
            localRows: receiverCandidates.slice(owned),
            partnerRows: [],
          };
          blockOfValue.set(receiverValue, block);
          blocks?.push(block);
        }
        // A row holding one value twice -- a candidate producer whose set did
        // not collapse its repeats -- stands in the block once.
        if (block.partnerRows[block.partnerRows.length - 1] !== senderRow)
          block.partnerRows.push(senderRow);
      }
      if (receiverCandidates.length === 0) continue;
      receiverCandidates.sort((a, b) => a - b);
      for (const receiverRow of receiverCandidates) {
        pairSenderRows.push(senderRow);
        pairReceiverRows.push(receiverRow);
      }
      work += receiverCandidates.length;
    }

    const resolved = yield* roundCandidatePairSweep(
      pairSenderRows,
      pairReceiverRows,
      acceptance,
    );
    for (let p = 0; p < resolved.acceptedSenderRanks.length; ++p) {
      if ((p + 1) % PACED_STRETCH_RECORDS === 0) yield;
      const receiverRow = resolved.acceptedReceiverRanks[p];
      acceptPair(receiverRow, resolved.acceptedSenderRanks[p]);
      if (roundOfReceiverRow !== undefined) roundOfReceiverRow[receiverRow] = j;
    }

    for (const row of resolved.touchedReceiverRanks) receiverOut[row] = 1;
    for (const row of resolved.touchedSenderRanks) senderOut[row] = 1;
  }

  // Walking the receiver's rows ascending, and each row's further sender rows in
  // the order the ascending sweep accepted them, leaves the table ordered by
  // (receiver row, sender row) -- the local half ascending, strictly so wherever a
  // receiver record stands in one pair.
  const result: AssociationTable = [[], []];
  const roundOfPair: Array<number> | undefined =
    roundOfReceiverRow === undefined ? undefined : [];
  for (let row = 0; row < numReceiverRecords; ++row) {
    if ((row + 1) % PACED_STRETCH_RECORDS === 0) yield;
    if (pairedWith[row] < 0) continue;
    result[0].push(row);
    result[1].push(pairedWith[row]);
    roundOfPair?.push(roundOfReceiverRow![row]);
    const further = furtherSenderRows?.get(row);
    if (further === undefined) continue;
    for (const senderRow of further) {
      if (result[0].length % PACED_STRETCH_RECORDS === 0) yield;
      result[0].push(row);
      result[1].push(senderRow);
      roundOfPair?.push(roundOfReceiverRow![row]);
    }
  }
  return roundOfPair !== undefined && blocks !== undefined
    ? { table: result, closure: { roundOfPair, blocks } }
    : { table: result };
}

/** @internal {@link singlePassCascadeReplaySteps} run without yielding. */
export function replaySinglePassCascade(
  ...replay: Parameters<typeof singlePassCascadeReplaySteps>
): SinglePassReplay {
  return runUnpaced(singlePassCascadeReplaySteps(...replay));
}
