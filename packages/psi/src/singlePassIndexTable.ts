import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import type { KeyCandidates } from "@alcove/linkage-terms/fanOutFunctions";
import { partnerProtocolError } from "./internal/partnerIndices.ts";
import {
  InternalConsistencyError,
  RoundSetLimitError,
  UsageError,
} from "@alcove/errors/errors";
import { DistinctValues } from "@alcove/large-collections/distinctValues";
import { MAX_MAP_SHARD_ENTRIES } from "@alcove/large-collections/shardedMap";
import { type IndexableIterable, requireSingleCandidate } from "./roundSet.ts";

// --- the distinct-value index table ------------------------------------------

// The largest value of an Int32 word of message 2's index table.
export const MAX_INT32 = 2 ** 31 - 1;

// One linkage key's cells for one party: the distinct-value indices each record
// contributes to that key's round. Read through this interface so the resolution
// sweep (singlePassReplay.ts) is ONE implementation over both of message 2's
// layouts and over the receiver's own locally built table -- the spec fixes one
// resolution rule, and a per-layout copy of it could drift from that rule
// silently.
/** @internal the shape both of message 2's index-table decoders return. */
export interface KeyCells {
  /** How many candidate values record `row` contributes to this key's round. */
  count(row: number): number;
  /** Record `row`'s `k`-th value index, `0 <= k < count(row)`. */
  valueAt(row: number, k: number): number;
}

// A party that declares no fan-out: one index per record, -1 where the record has
// no value for the key. Zero-copy over the decoded frame's own Int32Array.
class FixedWidthKeyCells implements KeyCells {
  private readonly indices: ArrayLike<number>;

  constructor(indices: ArrayLike<number>) {
    this.indices = indices;
  }
  count(row: number): number {
    return this.indices[row] < 0 ? 0 : 1;
  }
  valueAt(row: number): number {
    return this.indices[row];
  }
}

// A party that declares a fan-out: `starts[row]..starts[row + 1]` delimits record
// `row`'s slice of `values`, so a record with no value for the key is an empty
// slice rather than a marker value.
class RaggedKeyCells implements KeyCells {
  private readonly starts: Int32Array | Float64Array;
  private readonly values: Int32Array;

  constructor(starts: Int32Array | Float64Array, values: Int32Array) {
    this.starts = starts;
    this.values = values;
  }
  count(row: number): number {
    return this.starts[row + 1] - this.starts[row];
  }
  valueAt(row: number, k: number): number {
    return this.values[this.starts[row] + k];
  }
}

// One key's column of this party's own value indices, in whichever layout its
// declared width calls for. The two hold the same information; they differ only
// in what they cost to build and to ship (see getSortedDistinctValueIndices).
/** @internal the input getSortedDistinctValueIndices remaps onto the wire. */
export type LocalKeyColumn =
  | { readonly ragged: false; readonly indices: Array<number> }
  | {
      readonly ragged: true;
      readonly starts: Int32Array;
      readonly values: Int32Array;
    };

export function localKeyCells(column: LocalKeyColumn): KeyCells {
  return column.ragged
    ? new RaggedKeyCells(column.starts, column.values)
    : new FixedWidthKeyCells(column.indices);
}

// For this party, the distinct values (pooled across all keys) plus, for every
// record and key, the indices of the values in that cell. Equal indices mean equal
// values, so the receiver can recover which records share a value without seeing
// the values themselves. "" is a real value with its own index, distinct from the
// fixed-width layout's -1 absent marker (docs/spec/PROTOCOL.md, Key input data).
//
// `fansOut` and `cellWidths` are the party's DECLARATION, not an observation of
// its data: a record's candidate set is refused here when it is wider than the
// per-key width declared for it, so the slot bound derived from that declaration
// -- which the partner's element bounds, read gate, and decode all rest on --
// cannot be outgrown by the data. Values stay pooled across keys with no per-key
// tag, exactly as they are without fan-out, and the replay compares them only
// within one key's round. A set over `maxDistinctValues` is refused before any
// value is masked. `shardEntries` is lowered only by tests.
/** @internal */
export function getDistinctValuesAndIndices(
  data: Array<IndexableIterable<KeyCandidates>>,
  fansOut: boolean,
  cellWidths: ReadonlyArray<number>,
  maxDistinctValues: number,
  shardEntries: number = MAX_MAP_SHARD_ENTRIES,
): {
  distinctValues: Array<string>;
  columns: Array<LocalKeyColumn>;
  numRecords: number;
  slotCount: number;
} {
  // Looked up by hash, as no Map or Set is asked about the value itself
  // (docs/spec/FILE_SYNC_MEMORY.md, The practical input bound).
  const valueIds = new DistinctValues({ shardEntries });
  const distinctValues = valueIds.values;
  const columns: Array<LocalKeyColumn> = [];
  let numRecords = 0;
  let slotCount = 0;
  const idOf = (value: string): number => {
    const id = valueIds.add(value);
    if (id === maxDistinctValues) {
      const cause = {
        kind: "single-pass-over-limit",
        limit: "distinct-values",
        limitValues: maxDistinctValues,
      } as const;
      throw markFailureCause(
        new RoundSetLimitError(failureCauseSentence(cause), "over-set-maximum"),
        cause,
      );
    }
    return id;
  };
  for (let j = 0; j < data.length; ++j) {
    const column = fansOut
      ? Array.from(data[j])
      : Array.from(data[j], requireSingleCandidate);
    if (j === 0) {
      numRecords = column.length;
    } else if (column.length !== numRecords) {
      throw new InternalConsistencyError(
        `single-pass: linkage key ${j} has ${column.length} records, ` +
          `expected ${numRecords}; all columns must have the same length`,
      );
    }
    if (!fansOut) {
      const indices: Array<number> = new Array(column.length);
      for (let i = 0; i < column.length; ++i) {
        const value = column[i] as string | undefined;
        if (value === undefined) {
          indices[i] = -1;
          continue;
        }
        indices[i] = idOf(value);
        slotCount += 1;
      }
      columns.push({ ragged: false, indices });
      continue;
    }
    const starts = new Int32Array(column.length + 1);
    const values: Array<number> = [];
    for (let i = 0; i < column.length; ++i) {
      const candidates = column[i];
      if (candidates !== undefined) {
        // A record's candidate set is a SET, so each distinct value it realizes
        // enters the round once; a singleton arrives unwrapped from realization
        // and costs no iteration.
        if (typeof candidates === "string") values.push(idOf(candidates));
        else for (const value of candidates) values.push(idOf(value));
      }
      const width = values.length - starts[i];
      // Usage-typed rather than internal: realization drops an over-width row for
      // the DECLARED fan-out producers alone (docs/spec/FAN_OUT_MATCHING.md, The width
      // bound), so what reaches this bound at full width is a producer that rule
      // does not bind -- a fuzzy comparison, or an expansion from a function
      // outside FAN_OUT_FUNCTION_NAMES -- and each is a configuration its operator
      // can change.
      if (width > cellWidths[j])
        throw new UsageError(
          `record ${i} gives ${width} candidate value(s) to linkage key ` +
            `${j}, more than the ${cellWidths[j]} your agreed terms and ` +
            "standardization declare for it. Drop the step that expands this " +
            "record's value for that key: a fuzzy comparison, or a transform " +
            "that expands one value without being a declared fan-out function.",
        );
      starts[i + 1] = values.length;
    }
    slotCount += values.length;
    columns.push({ ragged: true, starts, values: Int32Array.from(values) });
  }
  return { distinctValues, columns, numRecords, slotCount };
}

// Remap this party's index table from build order into the setup message's
// sorted order, so it points at the distinct values as the setup message
// holds them, and flatten it into the wire words of message 2 part (d).
// createServerSetup yields permutation[sortedPos] = buildId, so the
// permutation is inverted first. Uses fresh storage, leaving the caller's
// columns untouched.
//
// Two layouts, chosen by the sender's declared width and read the same way
// on the receiver (docs/spec/FAN_OUT_MATCHING.md, Wire-format deltas):
//   - fixed-width: one word per (key, record), -1 where the record has no
//     value;
//   - ragged: per (key, record) a count word then that many value-index
//     words, strictly ascending within the cell. The remap permutes the
//     indices, so each cell is re-sorted after it -- the ordering is a
//     property of the SORTED indices the receiver validates, not of the
//     build order they came from.
/** @internal exported for the index-table layout conformance vectors. */
export function getSortedDistinctValueIndices(
  columns: Array<LocalKeyColumn>,
  permutation: Array<number>,
  numRecords: number,
): Int32Array {
  const sortedPosOf = new Array<number>(permutation.length);
  for (let sortedPos = 0; sortedPos < permutation.length; ++sortedPos) {
    sortedPosOf[permutation[sortedPos]] = sortedPos;
  }
  // Typed and sized up front: across keys the words can outnumber the
  // elements a JS Array holds.
  let words = 0;
  for (const column of columns)
    words += column.ragged
      ? numRecords + column.values.length
      : column.indices.length;
  const result = new Int32Array(words);
  let at = 0;
  const cell: Array<number> = [];
  for (const column of columns) {
    if (!column.ragged) {
      for (const index of column.indices)
        result[at++] = index >= 0 ? sortedPosOf[index] : -1;
      continue;
    }
    for (let row = 0; row < numRecords; ++row) {
      const from = column.starts[row];
      const to = column.starts[row + 1];
      result[at++] = to - from;
      cell.length = 0;
      for (let k = from; k < to; ++k) cell.push(sortedPosOf[column.values[k]]);
      cell.sort((a, b) => a - b);
      for (const index of cell) result[at++] = index;
    }
  }
  return result;
}

// --- decoding the partner's index table --------------------------------------

// The fixed-width layout a sender that declares no fan-out ships: exactly one word
// per (key, record), each -1 or a value index below `slotBound`, the bound
// decodeRaggedIndexTable holds an index to. A frame failing either check is a
// clean protocol error rather than a wrong reconstruction. subarray returns a view
// over the decoded frame rather than a copy, so nothing is duplicated here.
/** @internal exported for the index-table layout conformance vectors. */
export function decodeFixedWidthIndexTable(
  participantId: string,
  words: Int32Array,
  keyCount: number,
  numRecords: number,
  slotBound: number,
): Array<KeyCells> {
  if (words.length !== keyCount * numRecords)
    throw partnerProtocolError(
      participantId,
      "the single-pass distinct-value index table length does not match the " +
        "agreed key count",
    );
  for (const word of words)
    if (word < -1 || word >= slotBound)
      throw partnerProtocolError(
        participantId,
        "the single-pass distinct-value index table names a value index " +
          "outside the sender's declared value set",
      );
  const cells: Array<KeyCells> = [];
  for (let j = 0; j < keyCount; ++j)
    cells.push(
      new FixedWidthKeyCells(
        words.subarray(j * numRecords, (j + 1) * numRecords),
      ),
    );
  return cells;
}

/**
 * Decode the ragged layout a sender that declares a fan-out ships, validating it
 * against authenticated session state before it drives any allocation
 * (docs/spec/FAN_OUT_MATCHING.md, Wire-format deltas). In key-major then row order each
 * (key, record) cell is a count word `c` followed by `c` value-index words; there
 * is no absent marker, a record with no value for the key being `c = 0`.
 *
 * Every bound comes from state the partner cannot choose: `keyWidths`, the
 * per-key widths the AGREED terms declare (scaled by the fan-out factor the
 * two exchanged record counts fix); the number of rows the reply declares,
 * held to the sender's exchanged record count; and `slotBound` -- the
 * sender's effective key count times that exchanged record count, which
 * also bounds the setup frame's element count, so an index at or above it
 * addresses no value the sender could legitimately have sent. Checked, in
 * the order the fixed-width layout's own length check ran: exactly
 * `keyWidths.length * numRecords` cells, each count within that key's
 * declared width, the counts totalling no more than the slot bound, each
 * cell's indices strictly ascending (which also rejects a repeat) and
 * inside the value bound, and the words ending exactly at the last index
 * word. `maxInt32Offset` is lowered only by tests.
 *
 * @internal exported for the malformed-frame wire-message tests.
 */
export function decodeRaggedIndexTable(
  participantId: string,
  words: Int32Array,
  keyWidths: ReadonlyArray<number>,
  numRecords: number,
  slotBound: number,
  maxInt32Offset: number = MAX_INT32,
): Array<KeyCells> {
  const refuse = (detail: string): never => {
    throw partnerProtocolError(
      participantId,
      `the single-pass distinct-value index table ${detail}`,
    );
  };
  const keyCount = keyWidths.length;
  const cellCount = keyCount * numRecords;
  if (words.length < cellCount)
    refuse("declares fewer cells than the agreed key and record counts");
  // Every word is either one of the cellCount count words or one of the index
  // words they account for, so the total is known before a single cell is read --
  // which is what lets the slot bound be enforced ahead of the allocation.
  const totalIndexWords = words.length - cellCount;
  if (totalIndexWords > slotBound)
    refuse("has more candidate values than the sender's declared width");

  const values = new Int32Array(totalIndexWords);
  // Each key's cell offsets run to totalIndexWords: Int32 slots while that
  // fits one, else Float64, exact to 2^53.
  const Offsets = totalIndexWords > maxInt32Offset ? Float64Array : Int32Array;
  const starts: Array<Int32Array | Float64Array> = [];
  let read = 0;
  let written = 0;
  for (let j = 0; j < keyCount; ++j) {
    const keyStarts = new Offsets(numRecords + 1);
    keyStarts[0] = written;
    for (let row = 0; row < numRecords; ++row) {
      if (read >= words.length)
        refuse("is truncated inside a cell it declared");
      const width = words[read++];
      if (width < 0 || width > keyWidths[j])
        refuse("declares a cell wider than the agreed terms declare for a key");
      if (read + width > words.length)
        refuse("is truncated inside a cell it declared");
      let previous = -1;
      for (let k = 0; k < width; ++k) {
        const index = words[read++];
        if (index <= previous)
          refuse(
            "declares a cell whose value indices are not strictly ascending",
          );
        if (index >= slotBound)
          refuse("names a value index outside the sender's declared value set");
        previous = index;
        values[written++] = index;
      }
      keyStarts[row + 1] = written;
    }
    starts.push(keyStarts);
  }
  if (read !== words.length) refuse("has trailing words past its last cell");
  return starts.map((keyStarts) => new RaggedKeyCells(keyStarts, values));
}
