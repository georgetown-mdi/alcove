// Fuzz targets for `@alcove/psi`'s own readers of a partner's frames and
// tables. Each is held to a reference written from the PSI message documents in
// docs/spec/: naive where the reader is optimized, and sharing none of its
// code.

import { Buffer } from "node:buffer";

import { FAN_OUT_CANDIDATES_PER_ELEMENT } from "@alcove/linkage-terms/fanOutFunctions";
import { receiveCountReport } from "../../src/countReport.ts";
import {
  assertIndexTableNamesEachPseudonym,
  assertResponseElementsDistinct,
  decodeIndexTable,
} from "../../src/testing/countOnlyIndexTable.ts";
import {
  decodeFixedWidthIndexTable,
  decodeRaggedIndexTable,
} from "../../src/singlePassIndexTable.ts";
import {
  decodeSinglePassReply,
  decodeSinglePassReplyTail,
} from "../../src/singlePassReplyCodec.ts";
import { mappedElementEntryBytes } from "../../src/cascadeLink.ts";
import { receiveResolvedTable } from "../../src/singlePassLink.ts";
import { runUnpaced } from "@alcove/large-collections/eventLoop";
import { receivePsiSet, receivePsiSetInPieces } from "../../src/psiSetParts.ts";
import { readPartnerRoundGrouping } from "../../src/internal/roundGrouping.ts";
import {
  receiveRoundGrouping,
  receiveRoundIndexList,
} from "../../src/internal/roundTableParts.ts";
import {
  MAPPED_ELEMENT_LAYOUT,
  receiveWordList,
  RETURNED_ELEMENT_LAYOUT,
  wordListEntryBytes,
} from "../../src/uint32ListParts.ts";
import {
  assertPartnerIndices,
  assertPartnerIndexTable,
  assertPartnerPairTable,
  partnerProtocolError,
  resolveRunGroupedReturn,
  rowsOfAcceptedRank,
} from "../../src/internal/partnerIndices.ts";
import {
  EDGE_WORDS,
  listFrames,
  mutatedFrames,
  mutatedWord,
  referenceList,
  referenceSet,
  setFrames,
} from "./partFrames.ts";
import {
  expectEnding,
  Finding,
  frameBytes,
  OWN_LIMIT,
  REFUSED,
  ScriptedConnection,
  settle,
} from "./harness.ts";

import type { RoundGroupingField } from "../../src/internal/roundGrouping.ts";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { Ending, FuzzTarget, Random } from "./harness.ts";
import type { ListRules, ReferenceList, WordEntry } from "./partFrames.ts";

const ID = "fuzz";
const LARGEST_FRAME_BYTES = 536_870_888;

const accepted = (value: unknown): Ending => ({ kind: "accepted", value });

const strictlyAscending = (values: ReadonlyArray<number>): boolean =>
  values.every((value, at) => at === 0 || value > values[at - 1]!);

// --- PSI sets in parts -------------------------------------------------------

const psiSetInParts: FuzzTarget = {
  name: "psi-set-in-parts",
  sources: [
    "packages/psi/src/psiSetParts.ts",
    "packages/psi/src/internal/psiBinaryFrame.ts",
  ],
  pullRequestCases: 40_000,
  async run(random) {
    const set = random.bytes(random.pick([0, 1, 48, 49, random.below(500)]));
    const frames = mutatedFrames(random, setFrames(random, set));
    const maxBytes = Math.max(0, set.byteLength + random.between(-2, 60));
    const capacity = random.chance(0.2) ? random.below(500) : undefined;
    const cursor = { frames, at: 0 };
    let expected = referenceSet(cursor, maxBytes);
    // This party's own ceiling is read at the first part, from a header that
    // is otherwise in order.
    const [first] = frames;
    if (capacity !== undefined && first !== undefined) {
      const bytes =
        first instanceof ArrayBuffer ? new Uint8Array(first) : first;
      if (bytes instanceof Uint8Array && bytes.byteLength >= 16) {
        const head = Buffer.from(bytes);
        const declared = head.readBigUInt64BE(8);
        if (
          head.readUInt32BE(0) === 0 &&
          declared <= BigInt(maxBytes) &&
          declared > BigInt(capacity)
        ) {
          expected = OWN_LIMIT;
          cursor.at = 1;
        }
      }
    }
    const limit = { bytes: maxBytes, source: "bytes of the case" };
    const own =
      capacity === undefined
        ? undefined
        : { setBytes: capacity, elements: capacity };
    const readers: Array<(conn: MessageConnection) => Promise<Uint8Array>> = [
      (conn) => receivePsiSet(conn, ID, "request", limit, own),
      async (conn) => {
        const pieces: Array<Uint8Array> = [];
        await receivePsiSetInPieces(conn, ID, "setup", limit, own, (piece) => {
          pieces.push(piece);
        });
        return Buffer.concat(pieces);
      },
    ];
    for (const read of readers) {
      const conn = new ScriptedConnection(frames);
      const ending = await settle(frameBytes(frames), () => read(conn));
      expectEnding(ending, expected);
      expectFramesRead(conn, cursor.at);
      if ((ending.kind === "own-limit") !== conn.sent.length > 0)
        throw new Finding("the partner was not told of this party's own limit");
    }
    return expected.kind;
  },
};

function expectFramesRead(conn: ScriptedConnection, expected: number): void {
  if (conn.read !== expected)
    throw new Finding(
      `the reader read ${conn.read} frames where the reference read ${expected}`,
    );
}

// --- matched-record lists in parts -------------------------------------------

interface ListSite {
  readonly tags: ReadonlyArray<number>;
  /** The rules the spec states and a call that reads the list as entries. */
  draw(
    random: Random,
    entries: number,
  ): {
    readonly rules: ListRules;
    readonly frameBound?: number;
    read(conn: MessageConnection): Promise<ReferenceList>;
  };
}

const column = (values: ArrayLike<number>): ReferenceList["entries"] =>
  Array.from(values, (value) => ({ columns: [value], values: [] }));

const raggedEntries = (
  counts: ArrayLike<number>,
  values: ArrayLike<number>,
  fixed?: ArrayLike<number>,
): ReferenceList["entries"] => {
  let at = 0;
  return Array.from(counts, (count, entry) => ({
    columns: fixed === undefined ? [] : [fixed[entry]!],
    values: Array.from(values).slice(at, (at += count)),
  }));
};

const LIST_SITES: ReadonlyArray<ListSite> = [
  {
    tags: [1],
    draw: (_random, maxEntries) => ({
      rules: { tags: [1], maxEntries, entryBytes: 4 },
      read: async (conn) => ({
        tag: 1,
        entries: column(
          await receiveRoundIndexList(conn, ID, "index list", maxEntries),
        ),
      }),
    }),
  },
  {
    tags: [2, 3, 4],
    draw: (random, matchedPositions) => {
      const bounds = {
        maxPositionsPerRecord: random.between(1, 4),
        partnerRecordCount: random.pick([0, 1, 3, 20, 2 ** 40]),
        ownerLists: random.chance(0.5),
      };
      const frameBound = random.chance(0.4)
        ? random.between(24, 300)
        : undefined;
      const words = bounds.ownerLists
        ? matchedPositions +
          bounds.partnerRecordCount *
            Math.min(bounds.maxPositionsPerRecord, matchedPositions)
        : Math.min(matchedPositions, bounds.partnerRecordCount);
      return {
        frameBound,
        rules: {
          tags: [2, 3, 4],
          maxEntries: matchedPositions,
          listBytes: (parts) =>
            Math.max(
              24,
              Math.min(
                4 * words + 24 * parts,
                frameBound ?? LARGEST_FRAME_BYTES,
              ),
            ),
        },
        read: async (conn) => {
          const field = await receiveRoundGrouping(
            conn,
            ID,
            "grouping",
            matchedPositions,
            bounds,
          );
          if (field === undefined) return { tag: 2, entries: [] };
          return field.form === "run-lengths"
            ? { tag: 3, entries: column(field.runLengths) }
            : {
                tag: 4,
                entries: raggedEntries(field.ownerCounts, field.owners),
              };
        },
      };
    },
  },
  {
    tags: [5],
    draw: (random, entries) => {
      const positions = random.between(1, 3);
      return {
        rules: {
          tags: [5],
          maxEntries: entries,
          entryBytes: 8 + 4 * positions,
        },
        read: async (conn) => {
          const list = await receiveWordList(
            conn,
            ID,
            "mapped-element list",
            { entries, entryBytes: mappedElementEntryBytes(positions) },
            [MAPPED_ELEMENT_LAYOUT],
          );
          return {
            tag: 5,
            entries: raggedEntries(list.counts, list.values, list.columns[0]),
          };
        },
      };
    },
  },
  {
    tags: [6],
    draw: (_random, entries) => ({
      rules: { tags: [6], maxEntries: entries, entryBytes: 4 },
      read: async (conn) => {
        const list = await receiveWordList(
          conn,
          ID,
          "returned mapped-element list",
          { entries, entryBytes: wordListEntryBytes(RETURNED_ELEMENT_LAYOUT) },
          [RETURNED_ELEMENT_LAYOUT],
        );
        return { tag: 6, entries: column(list.columns[0]!) };
      },
    }),
  },
  {
    tags: [7],
    draw: (random, entries) => {
      const frameBound = random.chance(0.4)
        ? random.between(24, 300)
        : undefined;
      const maxEntries = random.chance(0.5) ? BigInt(entries) : entries;
      return {
        frameBound,
        rules: {
          tags: [7],
          maxEntries,
          entryBytes: 8,
          listBytes: () => frameBound ?? LARGEST_FRAME_BYTES,
        },
        read: async (conn) => {
          const [mine, theirs] = await receiveResolvedTable(
            conn,
            ID,
            maxEntries,
          );
          return {
            tag: 7,
            entries: mine.map((row, at) => ({
              columns: [row, theirs[at]!],
              values: [],
            })),
          };
        },
      };
    },
  },
];

const drawnWord = (random: Random): number =>
  random.chance(0.8) ? random.below(12) : random.pick(EDGE_WORDS);

const matchedListInParts: FuzzTarget = {
  name: "matched-list-in-parts",
  sources: [
    "packages/psi/src/matchedListParts.ts",
    "packages/psi/src/uint32ListParts.ts",
    "packages/psi/src/internal/roundTableParts.ts",
    "packages/psi/src/internal/psiBinaryFrame.ts",
    "packages/psi/src/cascadeLink.ts",
    "packages/psi/src/singlePassLink.ts",
  ],
  pullRequestCases: 60_000,
  async run(random) {
    const site = random.pick(LIST_SITES);
    const tag = random.chance(0.95)
      ? random.pick(site.tags)
      : random.between(1, 7);
    const laterTag = random.chance(0.1) ? random.pick(site.tags) : tag;
    const length = tag === 2 ? 0 : random.below(9);
    const entries = Array.from({ length }, (): WordEntry => ({
      columns: [drawnWord(random), drawnWord(random)],
      values: Array.from({ length: random.below(4) }, () => drawnWord(random)),
    }));
    const frames = mutatedFrames(
      random,
      listFrames(random, tag, entries, laterTag),
    );
    const admitted = random.chance(0.7)
      ? length
      : Math.max(0, length + random.between(-1, 5));
    const { rules, frameBound, read } = site.draw(random, admitted);
    const cursor = { frames, at: 0 };
    const expected = referenceList(cursor, rules);
    const conn = new ScriptedConnection(frames, frameBound);
    const ending = await settle(frameBytes(frames), () => read(conn));
    expectEnding(ending, expected);
    expectFramesRead(conn, cursor.at);
    return expected.kind;
  },
};

// --- a round's grouping ------------------------------------------------------

// The owners of each position, or undefined for a grouping to refuse.
function referenceOwners(
  field: RoundGroupingField | undefined,
  positionCount: number,
  bounds: {
    readonly maxPositionsPerRecord: number;
    readonly partnerRecordCount: number;
    readonly ownerLists: boolean;
  },
): Array<Array<number>> | undefined {
  if (field === undefined)
    return positionCount <= bounds.partnerRecordCount
      ? Array.from({ length: positionCount }, (_, at) => [at])
      : undefined;
  if ((field.form === "owner-lists") !== bounds.ownerLists) return undefined;
  const owners: Array<Array<number>> = [];
  if (field.form === "run-lengths") {
    const lengths = Array.from(field.runLengths);
    if (
      lengths.some(
        (length) => length < 1 || length > bounds.maxPositionsPerRecord,
      ) ||
      lengths.length > bounds.partnerRecordCount ||
      lengths.reduce((sum, length) => sum + length, 0) !== positionCount
    )
      return undefined;
    lengths.forEach((length, record) => {
      for (let k = 0; k < length; k++) owners.push([record]);
    });
    return owners;
  }
  let at = 0;
  for (const count of Array.from(field.ownerCounts))
    owners.push(Array.from(field.owners).slice(at, (at += count)));
  const named = new Map<number, number>();
  for (const ordinal of Array.from(field.owners))
    named.set(ordinal, (named.get(ordinal) ?? 0) + 1);
  const holds =
    owners.length === positionCount &&
    at === field.owners.length &&
    owners.every((list) => list.length > 0 && strictlyAscending(list)) &&
    [...named.keys()].every((ordinal) => ordinal < named.size) &&
    named.size <= bounds.partnerRecordCount &&
    [...named.values()].every((held) => held <= bounds.maxPositionsPerRecord);
  return holds ? owners : undefined;
}

function drawnGrouping(
  random: Random,
  positionCount: number,
  ownerLists: boolean,
): RoundGroupingField {
  if (!ownerLists) {
    const runLengths: Array<number> = [];
    for (let left = positionCount; left > 0;) {
      const length = random.between(1, Math.min(3, left));
      runLengths.push(length);
      left -= length;
    }
    return { form: "run-lengths", runLengths: Uint32Array.from(runLengths) };
  }
  const records = random.between(1, positionCount + 2);
  const lists = Array.from({ length: positionCount }, () =>
    random
      .distinct(random.between(1, Math.min(3, records)), records)
      .sort((a, b) => a - b),
  );
  // Renamed so the ordinals named are 0 upward with none skipped.
  const ranks = new Map(
    [...new Set(lists.flat())]
      .sort((a, b) => a - b)
      .map((o, rank) => [o, rank]),
  );
  return {
    form: "owner-lists",
    ownerCounts: Uint32Array.from(lists, (list) => list.length),
    owners: Uint32Array.from(lists.flat(), (ordinal) => ranks.get(ordinal)!),
  };
}

// `words` with up to two of them changed, one dropped or one added.
function mutatedWords(random: Random, words: ArrayLike<number>): Uint32Array {
  const mutated = Array.from(words);
  for (let left = random.pick([0, 0, 1, 1, 2]); left > 0; left--) {
    const at = random.below(mutated.length + 1);
    const way = random.below(4);
    if (way === 0) mutated.splice(at, 0, drawnWord(random));
    else if (at < mutated.length) {
      if (way === 1) mutated.splice(at, 1);
      else mutated[at] = mutatedWord(random, mutated[at]!);
    }
  }
  return Uint32Array.from(mutated);
}

const roundGrouping: FuzzTarget = {
  name: "round-grouping",
  sources: ["packages/psi/src/internal/roundGrouping.ts"],
  pullRequestCases: 100_000,
  async run(random) {
    const positionCount = random.below(9);
    const matched = random.distinct(positionCount, 30);
    if (random.chance(0.1) && positionCount > 0)
      matched[random.below(positionCount)] = random.chance(0.5)
        ? matched[0]!
        : random.pick(EDGE_WORDS);
    const bounds = {
      participantId: ID,
      maxPositionsPerRecord: random.pick([1, 2, 3, 20]),
      partnerRecordCount: random.pick([1, 4, 10, 2 ** 40]),
      ownerLists: random.chance(0.5),
    };
    const drawn = drawnGrouping(
      random,
      positionCount,
      random.chance(0.05) ? !bounds.ownerLists : bounds.ownerLists,
    );
    const field: RoundGroupingField | undefined = random.chance(0.05)
      ? undefined
      : drawn.form === "run-lengths"
        ? { ...drawn, runLengths: mutatedWords(random, drawn.runLengths) }
        : {
            ...drawn,
            ownerCounts: mutatedWords(random, drawn.ownerCounts),
            owners: mutatedWords(random, drawn.owners),
          };
    const owners =
      new Set(matched).size === positionCount &&
      matched.every((position) => position < 2 ** 31)
        ? referenceOwners(field, positionCount, bounds)
        : undefined;
    const positions = [...matched].sort((a, b) => a - b);
    const recordCount = new Set(owners?.flat()).size;
    const expected =
      owners === undefined
        ? REFUSED
        : accepted({
            recordCount,
            positions,
            owners,
            canonical: Array.from(
              { length: recordCount },
              (_, record) =>
                positions[owners.findIndex((list) => list.includes(record))],
            ),
          });
    const ending = await settle(4 * 3 * (positionCount + 4), () => {
      const read = readPartnerRoundGrouping(field, matched, bounds);
      return {
        recordCount: read.recordCount,
        positions: read.positions,
        owners: positions.map((_, slot) =>
          read.ordinals.slice(read.starts[slot], read.starts[slot + 1]),
        ),
        canonical: read.canonicalPosition,
      };
    });
    expectEnding(ending, expected);
    return expected.kind;
  },
};

// --- index lists and tables --------------------------------------------------

const NOT_AN_INDEX = [-1, 0.5, NaN, Infinity, -Infinity, 2 ** 53, 1e300];

// Changes entries of `values` in place: repeated, out of order, out of range
// or no whole number, and unless `keepsLength` one added or dropped.
function mutateIndices(
  random: Random,
  values: Array<number>,
  keepsLength = false,
): void {
  for (let left = random.pick([0, 0, 1, 1, 2]); left > 0; left--) {
    const at = random.below(values.length + 1);
    const way = random.between(keepsLength ? 2 : 0, 5);
    if (way === 0) values.splice(at, 0, random.below(12));
    else if (at >= values.length) continue;
    else if (way === 1) values.splice(at, 1);
    else if (way === 2) values[at] = random.pick(values);
    else if (way === 3) values[at] = random.pick(NOT_AN_INDEX);
    else if (way === 4) values[at] = mutatedWord(random, values[at]!);
    else {
      const other = random.below(values.length);
      [values[at], values[other]] = [values[other]!, values[at]!];
    }
  }
}

const inRange = (values: ReadonlyArray<number>, bound: number): boolean =>
  values.every(
    (value) => Number.isInteger(value) && value >= 0 && value < bound,
  );
const allDistinct = (values: ReadonlyArray<unknown>): boolean =>
  new Set(values).size === values.length;
const nonDecreasing = (values: ReadonlyArray<number>): boolean =>
  values.every((value, at) => at === 0 || value >= values[at - 1]!);

const partnerIndexTables: FuzzTarget = {
  name: "partner-index-tables",
  sources: ["packages/psi/src/internal/partnerIndices.ts"],
  pullRequestCases: 150_000,
  async run(random) {
    const length = random.below(8);
    const bound = (): number =>
      random.chance(0.1) ? 2 ** 40 : length + random.below(6);
    const [mineBound, theirsBound] = [bound(), bound()];
    const shape = random.pick([
      "list",
      "grouped",
      "round",
      "one",
      "many",
      "both",
    ] as const);
    const pool = (limit: number): number => Math.max(1, Math.min(limit, 40));
    const repeated = (limit: number): Array<number> =>
      Array.from({ length }, () => random.below(pool(limit)));
    const distinct = (limit: number): Array<number> =>
      random.distinct(length, pool(limit));
    const ascending = (values: Array<number>): Array<number> =>
      values.sort((a, b) => a - b);
    let mine: Array<number>;
    let theirs: Array<number>;
    if (shape === "both") {
      const pairs = random
        .distinct(length, 64)
        .map((pair) => [pair >> 3, pair & 7] as const)
        .sort((a, b) => a[0] - b[0]);
      mine = pairs.map((pair) => pair[0] % pool(mineBound));
      ascending(mine);
      theirs = pairs.map((pair) => pair[1] % pool(theirsBound));
    } else {
      mine =
        shape === "many"
          ? ascending(repeated(mineBound))
          : shape === "round"
            ? distinct(mineBound)
            : ascending(distinct(mineBound));
      theirs = shape === "one" ? repeated(theirsBound) : distinct(theirsBound);
    }
    const rounds = Array.from({ length }, () => random.below(2));
    const groups = Array.from({ length }, () => random.below(3));
    if (shape === "grouped") {
      const taken = new Map<string, number>();
      theirs = rounds.map((round, at) => {
        const key = `${round}:${groups[at]}`;
        if (!taken.has(key)) taken.set(key, theirs[at]!);
        return taken.get(key)!;
      });
    }
    // A grouped list's length is pinned before the check that reads it.
    mutateIndices(random, theirs, shape === "grouped");
    mutateIndices(random, mine);
    const oneShort = Math.max(0, length - 1);
    const maxPairs =
      shape === "both"
        ? BigInt(random.pick([length, oneShort, mineBound * theirsBound, 64]))
        : 0n;

    const pairKeys = mine.map((row, at) => `${row}:${theirs[at]}`);
    const inBounds =
      inRange(mine, mineBound) &&
      inRange(theirs, theirsBound) &&
      mine.length === theirs.length;
    const holds = {
      list: () => inRange(theirs, theirsBound) && allDistinct(theirs),
      grouped: () => {
        const keys = rounds.map((round, at) => `${round}:${groups[at]}`);
        return (
          inRange(theirs, theirsBound) &&
          keys.every((a, i) =>
            keys.every((b, j) => (a === b) === (theirs[i] === theirs[j])),
          )
        );
      },
      round: () => inBounds && allDistinct(mine) && allDistinct(theirs),
      one: () => inBounds && strictlyAscending(mine),
      many: () => inBounds && nonDecreasing(mine) && allDistinct(theirs),
      both: () =>
        inBounds &&
        nonDecreasing(mine) &&
        allDistinct(pairKeys) &&
        BigInt(mine.length) <= maxPairs,
    }[shape]();
    const half = (indices: Array<number>, exclusiveBound: number) => ({
      what: "a half",
      indices,
      exclusiveBound,
    });
    const minePart = half(mine, mineBound);
    const theirsPart = half(theirs, theirsBound);
    const checks = {
      list: () => assertPartnerIndices(ID, "a list", theirs, theirsBound),
      grouped: () =>
        assertPartnerIndices(ID, "a list", theirs, theirsBound, {
          repeatsGroupedBy: { rounds, groups },
        }),
      round: () => assertPartnerIndexTable(ID, minePart, theirsPart),
      one: () =>
        assertPartnerIndexTable(
          ID,
          { ...minePart, ascending: true },
          { ...theirsPart, repeats: true },
        ),
      many: () =>
        assertPartnerIndexTable(ID, theirsPart, {
          ...minePart,
          ascending: true,
          repeats: true,
        }),
      both: () => assertPartnerPairTable(ID, minePart, theirsPart, maxPairs),
    };
    const expected = holds ? accepted(undefined) : REFUSED;
    expectEnding(
      await settle(8 * (mine.length + theirs.length), checks[shape]),
      expected,
    );
    return expected.kind;
  },
};

const returnedRuns: FuzzTarget = {
  name: "returned-runs",
  sources: ["packages/psi/src/internal/partnerIndices.ts"],
  pullRequestCases: 80_000,
  async run(random) {
    // This party's records, in entry order, each with a round and the ranks it
    // was accepted with there.
    const entries = Array.from({ length: random.below(6) }, () => ({
      round: random.below(2),
      ranks: random.distinct(random.between(1, 3), 4).sort((a, b) => a - b),
    }));
    const claimantsOf = (round: number, rank: number): string =>
      entries
        .flatMap((entry, at) =>
          entry.round === round && entry.ranks.includes(rank) ? [at] : [],
        )
        .join();
    // Each set of records accepted together has rows of its own.
    const rowsOf = new Map<string, Array<number>>();
    const free = random.permutation(40);
    const keyed = (round: number, rank: number): string =>
      `${round}/${claimantsOf(round, rank)}`;
    for (const { round, ranks } of entries)
      for (const rank of ranks)
        if (!rowsOf.has(keyed(round, rank)))
          rowsOf.set(keyed(round, rank), free.splice(0, random.between(1, 2)));
    const runs = entries.map(({ round, ranks }) =>
      random.shuffled(
        new Set(ranks.flatMap((rank) => rowsOf.get(keyed(round, rank))!)),
      ),
    );
    const list = runs.flat();
    const length = list.length;
    // The list's length is pinned before the check that reads it.
    mutateIndices(random, list, true);
    const bound = random.pick([40, 40, 39, 2 ** 40]);

    let at = 0;
    const received = runs.map((run) => list.slice(at, (at += run.length)));
    const claimants = new Map<string, { round: number; by: Array<number> }>();
    let holds = inRange(list, bound) && received.every(allDistinct);
    const roundsOfRow = new Map<number, Set<number>>();
    received.forEach((run, entry) => {
      const { round } = entries[entry]!;
      for (const row of run) {
        const claim = claimants.get(`${round}:${row}`) ?? { round, by: [] };
        claim.by.push(entry);
        claimants.set(`${round}:${row}`, claim);
        const named = roundsOfRow.get(row) ?? new Set();
        roundsOfRow.set(row, named.add(round));
      }
    });
    holds &&= [...roundsOfRow.values()].every((named) => named.size === 1);
    const accountedFor = new Set(
      [...claimants.values()].map(({ round, by }) => `${round}/${by.join()}`),
    );
    holds &&=
      [...accountedFor].every((key) => rowsOf.has(key)) &&
      [...rowsOf.keys()].every((key) => accountedFor.has(key));
    const named = entries.flatMap(({ round, ranks }) =>
      ranks.map((rank) => `${round}:${rank}`),
    );
    const rowsNamed = (round: number, rank: number): Array<number> =>
      [...claimants]
        .filter(
          ([, claim]) =>
            claim.round === round &&
            claim.by.join() === claimantsOf(round, rank),
        )
        .map(([key]) => Number(key.split(":")[1]))
        .sort((a, b) => a - b);
    const expected = holds
      ? accepted(
          [...new Set(named)].sort().map((key) => {
            const [round, rank] = key.split(":").map(Number);
            return [key, rowsNamed(round!, rank!)];
          }),
        )
      : REFUSED;

    const ownerStarts = [0];
    for (const { ranks } of entries)
      ownerStarts.push(ownerStarts.at(-1)! + ranks.length);
    const ending = await settle(8 * length, () => {
      const read = runUnpaced(
        resolveRunGroupedReturn(ID, "a returned list", list, bound, {
          rounds: entries.map((entry) => entry.round),
          runLengths: runs.map((run) => run.length),
          ownerStarts,
          owners: entries.flatMap((entry) => entry.ranks),
        }),
      );
      return [...new Set(named)]
        .map((key) => {
          const [round, rank] = key.split(":").map(Number);
          return [key, rowsOfAcceptedRank(read, round!, rank!)] as const;
        })
        .sort((a, b) => (a[0] < b[0] ? -1 : 1));
    });
    expectEnding(ending, expected);
    return expected.kind;
  },
};

// --- the count-only tables ---------------------------------------------------

const countOnlyIndexTable: FuzzTarget = {
  name: "count-only-index-table",
  sources: ["packages/psi/src/internal/countOnlyPermutation.ts"],
  pullRequestCases: 80_000,
  async run(random) {
    const records = random.below(7);
    const width = random.between(1, 3);
    const words = random.shuffled(
      Array.from({ length: records * width }, (_, at) =>
        Math.floor(at / width),
      ),
    );
    const table = Buffer.alloc(4 * words.length);
    words.forEach((word, at) => table.writeInt32LE(word, 4 * at));
    // The frame has no header: the mutations read its first words as one.
    const [frame] = mutatedFrames(random, [new Uint8Array(table)]);
    const bytes =
      frame instanceof ArrayBuffer
        ? new Uint8Array(frame)
        : frame instanceof Uint8Array
          ? frame
          : new Uint8Array(0);
    const held = Buffer.from(bytes);
    const read =
      held.byteLength % 4 === 0
        ? Array.from({ length: held.byteLength / 4 }, (_, at) =>
            held.readInt32LE(4 * at),
          )
        : [];
    const holds =
      held.byteLength === 4 * records * width &&
      Array.from({ length: records }, (_, name) => name).every(
        (name) => read.filter((entry) => entry === name).length === width,
      );
    const expected = holds ? accepted(read) : REFUSED;
    const ending = await settle(bytes.byteLength, () => {
      const decoded = decodeIndexTable(ID, bytes, records, width);
      assertIndexTableNamesEachPseudonym(ID, decoded, width);
      return decoded;
    });
    expectEnding(ending, expected);
    return expected.kind;
  },
};

const ELEMENT_BYTES = 49;

const repeatedResponseElements: FuzzTarget = {
  name: "repeated-response-elements",
  sources: ["packages/psi/src/internal/countOnlyPermutation.ts"],
  pullRequestCases: 40_000,
  async run(random) {
    // Few distinct bytes at few places, so elements agree in long prefixes.
    const base = random.bytes(ELEMENT_BYTES);
    const elements = Array.from({ length: random.below(12) }, () => {
      const element = base.slice();
      for (let left = random.below(3); left > 0; left--)
        element[random.pick([0, 1, 4, 5, 48, random.below(ELEMENT_BYTES)])] =
          random.below(4);
      return element;
    });
    const joined = Buffer.concat(elements);
    const response = random.chance(0.1)
      ? joined.subarray(0, random.below(joined.byteLength + 1))
      : joined;
    const whole = response.byteLength % ELEMENT_BYTES === 0;
    const held = Array.from(
      { length: Math.floor(response.byteLength / ELEMENT_BYTES) },
      (_, at) =>
        response.toString("hex", at * ELEMENT_BYTES, (at + 1) * ELEMENT_BYTES),
    );
    const expected = whole && allDistinct(held) ? accepted(undefined) : REFUSED;
    const ending = await settle(response.byteLength, () =>
      assertResponseElementsDistinct(ID, new Uint8Array(response)),
    );
    expectEnding(ending, expected);
    return expected.kind;
  },
};

// --- the single-pass reply ---------------------------------------------------

type Cells = Array<Array<Array<number>>>;

// The index table's cells per key and row, or undefined for one to refuse.
function referenceCells(
  words: ReadonlyArray<number>,
  widths: ReadonlyArray<number>,
  records: number,
  ragged: boolean,
  slotBound: number,
): Cells | undefined {
  const cells: Cells = widths.map(() => []);
  if (!ragged) {
    if (words.length !== widths.length * records) return undefined;
    if (words.some((word) => word !== -1 && !(word >= 0 && word < slotBound)))
      return undefined;
    words.forEach((word, at) =>
      cells[Math.floor(at / records)]!.push(word < 0 ? [] : [word]),
    );
    return cells;
  }
  if (words.length - widths.length * records > slotBound) return undefined;
  let at = 0;
  for (const [key, width] of widths.entries())
    for (let row = 0; row < records; row++) {
      const count = words[at++];
      if (count === undefined || count < 0 || count > width) return undefined;
      const cell = words.slice(at, (at += count));
      if (cell.length !== count || !strictlyAscending(cell)) return undefined;
      if (cell.some((index) => index < 0 || index >= slotBound))
        return undefined;
      cells[key]!.push(cell);
    }
  return at === words.length ? cells : undefined;
}

const singlePassReply: FuzzTarget = {
  name: "single-pass-reply",
  sources: [
    "packages/psi/src/singlePassIndexTable.ts",
    "packages/psi/src/singlePassReplyCodec.ts",
  ],
  pullRequestCases: 60_000,
  async run(random) {
    const records = random.below(6);
    const ragged = random.chance(0.6);
    const widths = Array.from({ length: random.between(1, 3) }, () =>
      ragged ? random.between(1, FAN_OUT_CANDIDATES_PER_ELEMENT) : 1,
    );
    const slotBound = widths.reduce((sum, width) => sum + width, 0) * records;
    const words: Array<number> = [];
    for (const width of widths)
      for (let row = 0; row < records; row++)
        if (!ragged) words.push(random.between(-1, slotBound - 1));
        else {
          const cell = random
            .distinct(random.below(Math.min(width, 4) + 1), slotBound)
            .sort((a, b) => a - b);
          words.push(cell.length, ...cell);
        }
    const setup = random.bytes(random.below(30));
    const response = random.bytes(random.below(30));
    const reply = Buffer.alloc(
      12 + setup.byteLength + response.byteLength + 4 * words.length,
    );
    let at = reply.writeUInt32LE(setup.byteLength, 0);
    reply.set(setup, at);
    at = reply.writeUInt32LE(response.byteLength, at + setup.byteLength);
    reply.set(response, at);
    const tailAt = at + response.byteLength;
    at = reply.writeUInt32LE(records, tailAt);
    for (const word of words) at = reply.writeInt32LE(word, at);
    const inParts = random.chance(0.3);
    const frame = mutatedReply(
      random,
      inParts ? reply.subarray(tailAt) : reply,
      inParts ? [0] : [0, 4 + setup.byteLength, tailAt],
    );

    const reference = (): Ending => {
      const view = Buffer.from(frame);
      let from = 0;
      const slices: Array<Buffer> = [];
      for (let field = 0; field < (inParts ? 0 : 2); field++) {
        if (from + 4 > view.byteLength) return REFUSED;
        const length = view.readUInt32LE(from);
        if (from + 4 + length > view.byteLength) return REFUSED;
        slices.push(view.subarray(from + 4, from + 4 + length));
        from += 4 + length;
      }
      const tail = view.subarray(from);
      if (tail.byteLength < 4 || tail.byteLength % 4 !== 0) return REFUSED;
      const rows = tail.readUInt32LE(0);
      if (rows > records) return REFUSED;
      const table = Array.from({ length: tail.byteLength / 4 - 1 }, (_, k) =>
        tail.readInt32LE(4 * (k + 1)),
      );
      const cells = referenceCells(table, widths, rows, ragged, slotBound);
      return cells === undefined ? REFUSED : accepted({ slices, cells });
    };
    const expected = reference();
    const ending = await settle(frame.byteLength, () => {
      const slices: Array<Uint8Array> = [];
      let read: ReturnType<typeof decodeSinglePassReplyTail>;
      if (inParts) read = decodeSinglePassReplyTail(frame);
      else {
        const whole = decodeSinglePassReply(frame);
        slices.push(whole.setup, whole.response);
        read = whole;
      }
      const rows = read.numRecords;
      if (rows > records)
        throw partnerProtocolError(
          ID,
          "more records than the sender exchanged",
        );
      const keys = ragged
        ? decodeRaggedIndexTable(
            ID,
            read.distinctValueIndices,
            widths,
            rows,
            slotBound,
          )
        : decodeFixedWidthIndexTable(
            ID,
            read.distinctValueIndices,
            widths.length,
            rows,
            slotBound,
          );
      return {
        slices,
        cells: keys.map((key) =>
          Array.from({ length: rows }, (_, row) =>
            Array.from({ length: key.count(row) }, (_, k) =>
              key.valueAt(row, k),
            ),
          ),
        ),
      };
    });
    expectEnding(ending, expected);
    return expected.kind;
  },
};

// A reply changed at one of its length and count fields, in its table, or cut.
function mutatedReply(
  random: Random,
  reply: Buffer,
  fields: ReadonlyArray<number>,
): Uint8Array {
  const frame = Buffer.from(reply);
  for (let left = random.pick([0, 0, 1, 1, 2]); left > 0; left--) {
    const tailAt = fields.at(-1)!;
    const tableWords = Math.floor((frame.byteLength - tailAt) / 4);
    const at = random.chance(0.4)
      ? random.pick(fields)
      : tailAt + 4 * random.below(Math.max(1, tableWords));
    if (at + 4 <= frame.byteLength)
      frame.writeUInt32LE(mutatedWord(random, frame.readUInt32LE(at)), at);
  }
  const way = random.below(12);
  if (way === 0)
    return new Uint8Array(
      frame.subarray(0, random.below(frame.byteLength + 1)),
    );
  if (way === 1)
    return new Uint8Array(
      Buffer.concat([frame, random.bytes(random.pick([1, 4, 8]))]),
    );
  return new Uint8Array(frame);
}

// --- the count report --------------------------------------------------------

const LARGEST_RECORD_COUNT = 1_000_000_000_000;

const countReport: FuzzTarget = {
  name: "count-report",
  sources: ["packages/psi/src/countReport.ts"],
  pullRequestCases: 40_000,
  async run(random) {
    const maxCount = random.pick([0, 1, 5, 2 ** 31, 2 ** 40]);
    const stated: unknown = random.pick([
      random.below(maxCount + 1),
      maxCount,
      maxCount + 1,
      ...[-1, -0, 0.5, NaN, Infinity, 2 ** 53, 1e300],
      ...[String(maxCount), 1n, true, null, undefined, [1], { valueOf: 1 }],
    ]);
    const frame: unknown = random.pick([
      { intersectionCount: stated },
      { intersectionCount: stated },
      { intersectionCount: stated, more: random.bytes(4) },
      { intersectioncount: stated },
      ...[stated, [stated], random.bytes(8), new ArrayBuffer(8)],
    ]);
    const count = (frame as { intersectionCount?: unknown } | null | undefined)
      ?.intersectionCount;
    const expected =
      Number.isSafeInteger(count) &&
      (count as number) >= 0 &&
      (count as number) <= Math.min(maxCount, LARGEST_RECORD_COUNT)
        ? accepted(count)
        : REFUSED;
    const ending = await settle(8, () =>
      receiveCountReport(new ScriptedConnection([frame]), maxCount),
    );
    expectEnding(ending, expected);
    return expected.kind;
  },
};

/** Every target over `@alcove/psi`'s own readers. */
export const TABLE_TARGETS: ReadonlyArray<FuzzTarget> = [
  psiSetInParts,
  matchedListInParts,
  roundGrouping,
  partnerIndexTables,
  returnedRuns,
  countOnlyIndexTable,
  repeatedResponseElements,
  singlePassReply,
  countReport,
];
