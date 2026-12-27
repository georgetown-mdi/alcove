import type { RoundCandidates } from "../internal/psi/roundGrouping.ts";
import {
  fanOutReachedMatchingRefusal,
  type KeyCandidates,
} from "@alcove/linkage-terms/fanOutFunctions";
import { DistinctValues } from "@alcove/large-collections/distinctValues";
import {
  EventLoopPacer,
  PACED_STRETCH_RECORDS,
} from "@alcove/large-collections/eventLoop";
import { MAX_MAP_SHARD_ENTRIES } from "@alcove/large-collections/shardedMap";

export interface IndexableIterable<T> extends Iterable<T> {
  [index: number]: T | undefined;
}

/**
 * The value a round that resolves no candidate set reads a record through: a
 * record holding several is refused rather than narrowed to one candidate or
 * dropped, either of which would match on less than the terms declare. Key
 * realization holds the whole candidate set (buildKeyStrings), so this is the
 * point a round applies the refusal at. The cascade applies it behind the
 * strategy allowlist (docs/spec/PROTOCOL.md, Where a candidate set is
 * refused); a count-only round refuses a candidate set wider than its block
 * in `countOnlyRoundElements`.
 */
export function requireSingleCandidate(
  value: KeyCandidates,
): string | undefined {
  if (value === undefined || typeof value === "string") return value;
  throw fanOutReachedMatchingRefusal();
}

// Visits each candidate value a row contributes to the round in the order
// realization produced them. A round's set takes its rows in ascending order,
// which is what makes the candidate lists below ROW-MAJOR: one record's
// candidates are contiguous and records ascend, so ascending position order is
// ascending own-row order (docs/spec/FAN_OUT_CASCADE.md, The round's candidate list is
// row-major). `undefined` means the row has no value for this key -- "" is a
// real value and is kept (docs/spec/PROTOCOL.md, Key input data).
function forEachCandidateOfRow(
  candidates: KeyCandidates,
  visit: (value: string) => void,
): void {
  if (candidates === undefined) return;
  if (typeof candidates === "string") visit(candidates);
  else for (const value of candidates) visit(value);
}

// A value's first row in SingleHolderRoundSet and RoundSetCounter, once a
// second row holds the value too.
const HELD_BY_SEVERAL_ROWS = -1;

// A round's set under one of the two within-round rules, taking the round's
// rows one at a time in ascending order. `index` is the row's place in the
// input the round reads, which a carried-forward subset's `permutation` maps
// back to its original row.
interface RoundSet {
  add(index: number, candidates: KeyCandidates): void;
  finish(): [Array<string>, RoundCandidates];
}

/**
 * The round's candidate list for a party that drops its within-round
 * duplicates: each value exactly one of this party's candidate records holds,
 * against that record.
 *
 * The uniqueness rule applies per value rather than per record, so a record
 * whose other candidates are unique keeps them, and a record whose every
 * candidate is a duplicate participates with nothing
 * (docs/spec/FAN_OUT_MATCHING.md, Value-level round participation). Keeps each
 * distinct value's first row, marked once a second row holds the value, and
 * reads the survivors off in first-seen order, which is the row-major order.
 *
 * `permutation` maps a survivor's index back to its original row when the
 * input is a carried-forward subset of a later round. It holds any number of
 * distinct values ({@link DistinctValues}); tests lower `shardEntries`.
 */
class SingleHolderRoundSet implements RoundSet {
  private readonly distinct: DistinctValues;
  private readonly firstRow: Array<number> = [];
  private readonly permutation: Array<number> | undefined;

  constructor(permutation: Array<number> | undefined, shardEntries: number) {
    this.permutation = permutation;
    this.distinct = new DistinctValues({ shardEntries });
  }

  add(index: number, candidates: KeyCandidates): void {
    forEachCandidateOfRow(candidates, (value) => {
      const size = this.distinct.size;
      const position = this.distinct.add(value);
      if (position === size) {
        this.firstRow.push(index);
        return;
      }
      const first = this.firstRow[position];
      if (first !== index && first !== HELD_BY_SEVERAL_ROWS)
        this.firstRow[position] = HELD_BY_SEVERAL_ROWS;
    });
  }

  finish(): [Array<string>, { rows: Array<number> }] {
    const { permutation } = this;
    const data: Array<string> = [];
    const rows: Array<number> = [];
    this.distinct.values.forEach((value, position) => {
      const i = this.firstRow[position];
      if (i === HELD_BY_SEVERAL_ROWS) return;
      data.push(value);
      rows.push(permutation ? permutation[i] : i);
    });
    return [data, { rows }];
  }
}

/**
 * The deduplicating counterpart of {@link SingleHolderRoundSet}: a value
 * several of this party's records hold stays in the round, standing for the
 * group of those records rather than being dropped as ambiguous.
 *
 * The set holds each distinct value once, so it stays bounded by this party's
 * row count and no derived frame or dataset bound moves; the multiplicity is
 * re-expanded locally when a match comes back
 * (docs/spec/DEDUPLICATING_MATCHES.md, The per-side rules). Values appear in
 * first-occurrence order and each group's rows ascend, which is what makes the
 * expansion ordering reproducible on both parties. Like
 * {@link SingleHolderRoundSet}, it holds any number of distinct values; tests
 * lower `shardEntries`. A group's first row is held apart from the rest, so
 * only a value several records hold allocates a list.
 */
class GroupedRoundSet implements RoundSet {
  private readonly distinct: DistinctValues;
  private readonly firstRowAt: Array<number> = [];
  private readonly laterRowsAt: Array<Array<number> | undefined> = [];
  private readonly permutation: Array<number> | undefined;

  constructor(permutation: Array<number> | undefined, shardEntries: number) {
    this.permutation = permutation;
    this.distinct = new DistinctValues({ shardEntries });
  }

  add(index: number, candidates: KeyCandidates): void {
    const row = this.permutation ? this.permutation[index] : index;
    forEachCandidateOfRow(candidates, (value) => {
      const size = this.distinct.size;
      const position = this.distinct.add(value);
      if (position === size) {
        this.firstRowAt.push(row);
        this.laterRowsAt.push(undefined);
        return;
      }
      const laterRows = this.laterRowsAt[position];
      if (laterRows === undefined) {
        if (this.firstRowAt[position] !== row)
          this.laterRowsAt[position] = [row];
      } else if (laterRows[laterRows.length - 1] !== row) laterRows.push(row);
    });
  }

  finish(): [Array<string>, RoundCandidates] {
    const data = this.distinct.values;
    const rows: Array<number> = [];
    const groupStarts: Array<number> = new Array(data.length + 1);
    groupStarts[0] = 0;
    for (let position = 0; position < data.length; ++position) {
      rows.push(this.firstRowAt[position]);
      const laterRows = this.laterRowsAt[position];
      if (laterRows !== undefined) for (const row of laterRows) rows.push(row);
      groupStarts[position + 1] = rows.length;
    }
    return [data, { rows, groupStarts }];
  }
}

/**
 * Builds a round's set from `source`, this party's rows in ascending order,
 * each read through `read`: the {@link GroupedRoundSet} where
 * `keepsDuplicates`, else the {@link SingleHolderRoundSet}. Yields to the
 * event loop as `pacer` says, since a round is built on an open connection,
 * and throws what `pacer` stops on.
 *
 * @returns The set, and how many rows `source` held.
 * @internal exported for the round-construction tests.
 */
export async function buildRoundSet(
  source: Iterable<KeyCandidates>,
  read: (value: KeyCandidates) => KeyCandidates,
  keepsDuplicates: boolean,
  permutation?: Array<number>,
  pacer: EventLoopPacer = new EventLoopPacer(),
  shardEntries: number = MAX_MAP_SHARD_ENTRIES,
): Promise<{ set: [Array<string>, RoundCandidates]; rowCount: number }> {
  const set: RoundSet = keepsDuplicates
    ? new GroupedRoundSet(permutation, shardEntries)
    : new SingleHolderRoundSet(permutation, shardEntries);
  let rowCount = 0;
  for (const candidates of source) {
    set.add(rowCount, read(candidates));
    if (++rowCount % PACED_STRETCH_RECORDS === 0) await pacer.yieldWhenDue();
  }
  return { set: set.finish(), rowCount };
}

/** @internal The set {@link SingleHolderRoundSet} builds, for the tests. */
export function removeDuplicatesAndUndefineds(
  dataWithDuplicatesAndUndefineds: ReadonlyArray<KeyCandidates>,
  permutation?: Array<number>,
  shardEntries: number = MAX_MAP_SHARD_ENTRIES,
): [Array<string>, Array<number>] {
  const set = new SingleHolderRoundSet(permutation, shardEntries);
  dataWithDuplicatesAndUndefineds.forEach((candidates, index) =>
    set.add(index, candidates),
  );
  const [data, { rows }] = set.finish();
  return [data, rows];
}

/**
 * How many values a round sends under this party's own within-round rule,
 * counted one row at a time: every distinct value when it keeps a value
 * several of its records hold (`keepsDuplicates`, its `deduplicate` term), the
 * set {@link GroupedRoundSet} builds, and otherwise only the values exactly
 * one record holds, the set {@link SingleHolderRoundSet} builds. A record
 * holding a candidate set contributes each candidate, as the round's own set
 * does. Rows are added in ascending order, one call each. Tests lower
 * `shardEntries`.
 *
 * @internal
 */
export class RoundSetCounter {
  private readonly distinct: DistinctValues;
  // Each value's first row, by position, until a second row holds it.
  private readonly rowOf: Array<number> = [];
  private heldByOneRow = 0;
  private readonly keepsDuplicates: boolean;

  constructor(
    keepsDuplicates: boolean,
    shardEntries: number = MAX_MAP_SHARD_ENTRIES,
  ) {
    this.keepsDuplicates = keepsDuplicates;
    this.distinct = new DistinctValues({ shardEntries });
  }

  /** Count the candidates of row `row`. */
  add(row: number, candidates: KeyCandidates): void {
    if (candidates === undefined) return;
    if (typeof candidates === "string") this.addValue(row, candidates);
    else for (const value of candidates) this.addValue(row, value);
  }

  private addValue(row: number, value: string): void {
    const size = this.distinct.size;
    const position = this.distinct.add(value);
    if (position === size) {
      this.rowOf.push(row);
      ++this.heldByOneRow;
      return;
    }
    const holder = this.rowOf[position];
    if (holder !== row && holder !== HELD_BY_SEVERAL_ROWS) {
      this.rowOf[position] = HELD_BY_SEVERAL_ROWS;
      --this.heldByOneRow;
    }
  }

  /** The round's set size over the rows added so far. */
  get size(): number {
    return this.keepsDuplicates ? this.distinct.size : this.heldByOneRow;
  }

  /**
   * Whether {@link size} can only grow as rows are added, so a size over a
   * bound stays over it: true where duplicates are kept. Where they are
   * dropped, a later row can take a value back out of the set.
   */
  get sizeOnlyGrows(): boolean {
    return this.keepsDuplicates;
  }
}

/** @internal The set {@link GroupedRoundSet} builds, for the tests. */
export function groupDuplicatesAndRemoveUndefineds(
  dataWithDuplicatesAndUndefineds: ReadonlyArray<KeyCandidates>,
  permutation?: Array<number>,
  shardEntries: number = MAX_MAP_SHARD_ENTRIES,
): [Array<string>, RoundCandidates] {
  const set = new GroupedRoundSet(permutation, shardEntries);
  dataWithDuplicatesAndUndefineds.forEach((candidates, index) =>
    set.add(index, candidates),
  );
  return set.finish();
}
