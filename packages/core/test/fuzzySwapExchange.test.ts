import { expect, test } from "vitest";

// A driven exchange is the only place the width both parties declare for a
// swapped or expanded key and the candidates they build are composed rather
// than checked apart, so the four expansion kinds and the swap's sorted pair
// are pinned end to end on the shipped build.

import PSI from "@openmined/psi.js";

import { runExchange } from "../src/exchange.ts";
import { createMessagePipe } from "@alcove/connection/messageConnection";

import type {
  ExchangeResult,
  RunExchangeOptions,
  SinglePassPartnerSize,
} from "../src/exchange.ts";
import type { CSVRow } from "@alcove/csv/file";
import type {
  LinkageKey,
  LinkageStrategy,
  LinkageTerms,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
import { prepared } from "./utils/preparedExchange.ts";

const psiLibrary = await PSI();

type NameRow = { first_name: string; last_name: string };

const baseTerms = {
  version: "1.0.0",
  date: "2026-01-01",
  algorithm: "psi" as const,
  linkageStrategy: "single-pass" as const,
  deduplicate: false,
  linkageFields: [
    { name: "firstName", type: "first_name" as const },
    { name: "lastName", type: "last_name" as const },
  ],
};

// The pair a swap is authored for: one element reads the first name and the
// other the last, and both parties place the two values in sorted order.
const swappedKey: LinkageKey = {
  name: "FN + LN",
  elements: [{ field: "firstName" }, { field: "lastName" }],
  swap: ["firstName", "lastName"],
};

// Every candidate of an all-pairs transposition is quadratic in the value's
// width, so a transposed element bounds its value with a transform; two
// characters is the narrowest bound that transposes to anything at all.
const BOUND_TO_TWO_CHARACTERS: TransformStep[] = [
  { function: "substring", params: { start: 1, length: 2 } },
];

// The same pair, with the transposition expansion on both of its positions --
// the arrangement the terms schema requires of a swap pair. The receiver
// sorts each combination of the two transpositions of each element.
const transposedSwappedKey: LinkageKey = {
  name: "FN2 + LN2",
  elements: [
    {
      field: "firstName",
      transform: BOUND_TO_TWO_CHARACTERS,
      generateFuzzyComparisons: "transpositions",
    },
    {
      field: "lastName",
      transform: BOUND_TO_TWO_CHARACTERS,
      generateFuzzyComparisons: "transpositions",
    },
  ],
  swap: ["firstName", "lastName"],
};

// Rows no arrangement of either party's key can meet, padding one party's count
// so role resolution designates the other the receiver. Alphabetic throughout:
// the default name cleaning keeps letters and drops the rest.
const filler = (party: string, count: number): NameRow[] =>
  Array.from({ length: count }, (_unused, i) => ({
    first_name: `${party}FILLERFIRST${"ABCDEFGHIJ"[i % 10]}`,
    last_name: `${party}FILLERLAST${"ABCDEFGHIJ"[i % 10]}`,
  }));

/**
 * Drive one exchange between two already-padded parties over a fresh message
 * pipe, each side preparing its own rows under `terms` with `key` as the one
 * linkage key.
 */
async function runFuzzyExchange<Row extends CSVRow>(
  key: LinkageKey,
  authoredRows: Row[],
  reversedRows: Row[],
  terms: Partial<LinkageTerms>,
  columns: Array<string>,
  authoredOptions: Partial<RunExchangeOptions> = {},
): Promise<{ authored: ExchangeResult; reversed: ExchangeResult }> {
  const [connAuthored, connReversed] = createMessagePipe();
  const [authored, reversed] = await Promise.all([
    runExchange(
      connAuthored,
      "initiator",
      prepared("Authored Co", authoredRows, {
        terms: { ...terms, linkageKeys: [key] },
        columns,
      }),
      { psiLibrary, ...authoredOptions },
    ),
    runExchange(
      connReversed,
      "responder",
      prepared("Reversed Co", reversedRows, {
        terms: { ...terms, linkageKeys: [key] },
        columns,
      }),
      { psiLibrary },
    ),
  ]);
  return { authored, reversed };
}

/**
 * Drive one exchange between the party holding the records as authored and the
 * party holding some of them the other way round, with `receiver` naming which
 * of the two role resolution is to designate.
 *
 * Both parties expect output, so the role follows the declared record counts
 * (`resolveRole`): the party to be the receiver is left at its own row count and
 * the other is padded with rows nothing matches, which moves the role without
 * moving the intersection.
 */
async function runSwapExchange(
  key: LinkageKey,
  authoredRows: NameRow[],
  reversedRows: NameRow[],
  receiver: "authored" | "reversed",
  linkageStrategy: LinkageStrategy = "single-pass",
  authoredOptions: Partial<RunExchangeOptions> = {},
): Promise<{ authored: ExchangeResult; reversed: ExchangeResult }> {
  const padding = 3;
  return runFuzzyExchange(
    key,
    [
      ...authoredRows,
      ...(receiver === "authored" ? [] : filler("AUTH", padding)),
    ],
    [
      ...reversedRows,
      ...(receiver === "reversed" ? [] : filler("REV", padding)),
    ],
    { ...baseTerms, linkageStrategy },
    ["first_name", "last_name"],
    authoredOptions,
  );
}

// The matched (local row, partner row) pairs in ascending local order, which is
// the shape both parties' tables are already built in.
function matchedPairs(result: ExchangeResult): Array<[number, number]> {
  const table = result.associationTable;
  expect(table).toBeDefined();
  return table![0].map((local, i) => [local, table![1][i]]);
}

// One pair whose two records agree on the arrangement, and one whose records are
// reversed against each other. Each record of the reversed pair builds the
// same sorted value, so a run matching both is a run in which the sort reached
// both parties.
const AGREEING_AND_REVERSED: {
  authored: NameRow[];
  reversed: NameRow[];
} = {
  authored: [
    { first_name: "CAROL", last_name: "SMITH" },
    { first_name: "ALICE", last_name: "JONES" },
  ],
  reversed: [
    { first_name: "CAROL", last_name: "SMITH" },
    { first_name: "JONES", last_name: "ALICE" },
  ],
};

for (const strategy of ["cascade", "single-pass"] as const)
  for (const receiver of ["authored", "reversed"] as const) {
    test(`a swapped key matches both arrangements under ${strategy} with the ${receiver} party as receiver`, async () => {
      const { authored, reversed } = await runSwapExchange(
        swappedKey,
        AGREEING_AND_REVERSED.authored,
        AGREEING_AND_REVERSED.reversed,
        receiver,
        strategy,
      );

      expect(authored.resolvedRole).toBe(
        receiver === "authored" ? "receiver" : "sender",
      );
      expect(reversed.resolvedRole).toBe(
        receiver === "reversed" ? "receiver" : "sender",
      );

      // Both records meet, the agreeing pair and the reversed one. Each party
      // names the same two pairs from its own side, which is the intersection
      // both resolved.
      expect(matchedPairs(authored)).toEqual([
        [0, 0],
        [1, 1],
      ]);
      expect(matchedPairs(reversed)).toEqual([
        [0, 0],
        [1, 1],
      ]);
    });
  }

for (const receiver of ["authored", "reversed"] as const) {
  test(`a swapped key takes one value slot per record with the ${receiver} party as receiver`, async () => {
    // The slots each party declares are its record count times the key's
    // width, so a width of 1 states one slot per record on both sides.
    const sizes: SinglePassPartnerSize[] = [];
    const { authored } = await runSwapExchange(
      swappedKey,
      AGREEING_AND_REVERSED.authored,
      AGREEING_AND_REVERSED.reversed,
      receiver,
      "single-pass",
      { checkSinglePassPartnerSize: (size) => void sizes.push(size) },
    );
    const authoredRows = receiver === "authored" ? 2 : 5;
    const reversedRows = receiver === "reversed" ? 2 : 5;
    expect(sizes).toHaveLength(1);
    expect(sizes[0].localValueSlots).toBe(authoredRows);
    expect(sizes[0].partnerValueSlots).toBe(reversedRows);
    expect(matchedPairs(authored)).toHaveLength(2);

    // The cascade weighs the partner's first round at the same one value a
    // record.
    const rounds: number[] = [];
    await runSwapExchange(
      swappedKey,
      AGREEING_AND_REVERSED.authored,
      AGREEING_AND_REVERSED.reversed,
      receiver,
      "cascade",
      { checkPartnerRoundCapacity: (values) => void rounds.push(values) },
    );
    expect(rounds).toEqual([reversedRows]);
  });
}

// One record entered the other way round AND with the two leading characters of
// one of its values transposed, so meeting it needs the swap's second
// arrangement and the transposition expansion at once.
const REVERSED_AND_TRANSPOSED: {
  authored: NameRow[];
  reversed: NameRow[];
} = {
  authored: [{ first_name: "ABEL", last_name: "CDIXON" }],
  reversed: [{ first_name: "DCIXON", last_name: "ABEL" }],
};

for (const receiver of ["authored", "reversed"] as const) {
  test(`a swapped key with a transposed pair matches with the ${receiver} party as receiver`, async () => {
    const { authored, reversed } = await runSwapExchange(
      transposedSwappedKey,
      REVERSED_AND_TRANSPOSED.authored,
      REVERSED_AND_TRANSPOSED.reversed,
      receiver,
    );

    // Whichever party expands reaches the other's single exact value, so the
    // pair meets under either role resolution -- the involution the one-sided
    // model rests on, driven rather than argued.
    expect(matchedPairs(authored)).toEqual([[0, 0]]);
    expect(matchedPairs(reversed)).toEqual([[0, 0]]);
  });
}

test("a swapped key still matches nothing the arrangements do not reach", async () => {
  // Sorting the pair matches a record in either arrangement, not a
  // match between records that share neither. Without this the tests above would
  // pass on a key that matched everything.
  const { authored, reversed } = await runSwapExchange(
    swappedKey,
    [{ first_name: "CAROL", last_name: "SMITH" }],
    [{ first_name: "HENRY", last_name: "BROWN" }],
    "reversed",
  );
  expect(matchedPairs(authored)).toEqual([]);
  expect(matchedPairs(reversed)).toEqual([]);
});

// A transform still bounds this pair even though the test's own values are
// short: without one, an element's declared width defaults to
// MAX_FUZZY_EXPANSION_INPUT_LENGTH rather than the actual value length, and
// that declared width is what the key's width multiplies across its two
// elements and the swap's two orders (declaredKeyWidth, fanOutFunctions.ts).
const BOUND_TO_SIX_CHARACTERS: TransformStep[] = [
  { function: "substring", params: { start: 1, length: 6 } },
];

const editDistanceSwappedKey: LinkageKey = {
  name: "FN3 + LN3",
  elements: [
    {
      field: "firstName",
      transform: BOUND_TO_SIX_CHARACTERS,
      generateFuzzyComparisons: "edit_distances",
    },
    {
      field: "lastName",
      transform: BOUND_TO_SIX_CHARACTERS,
      generateFuzzyComparisons: "edit_distances",
    },
  ],
  swap: ["firstName", "lastName"],
};

// One record entered the other way round AND with one leading character of one
// of its values dropped, so meeting it needs the swap's second arrangement and
// the deletion expansion at once.
const REVERSED_AND_SHORTENED: {
  authored: NameRow[];
  reversed: NameRow[];
} = {
  authored: [{ first_name: "ABEL", last_name: "CDIXON" }],
  reversed: [{ first_name: "DIXON", last_name: "ABEL" }],
};

for (const receiver of ["authored", "reversed"] as const) {
  test(`a swapped key with a shortened pair matches with the ${receiver} party as receiver`, async () => {
    const { authored, reversed } = await runSwapExchange(
      editDistanceSwappedKey,
      REVERSED_AND_SHORTENED.authored,
      REVERSED_AND_SHORTENED.reversed,
      receiver,
    );

    // Both parties expand a deletion kind, so the shortened value meets the
    // other's exact one whichever side role resolution designates the
    // receiver.
    expect(matchedPairs(authored)).toEqual([[0, 0]]);
    expect(matchedPairs(reversed)).toEqual([[0, 0]]);
  });
}

// The date kinds (`adjacent_years`, `adjacent_days`, `day_month_swaps`) expand a single
// canonical-date element rather than a swapped pair, so they are driven over
// their own single-element key and a `date_of_birth` field instead of
// `swappedKey`'s name pair. Raw values are MM/DD/YYYY, the default
// `date_of_birth` input format `prepareForExchange` infers absent an explicit
// standardization (exchange.ts).
type DobRow = { date_of_birth: string };

const dobTerms = {
  version: "1.0.0",
  date: "2026-01-01",
  algorithm: "psi" as const,
  linkageStrategy: "single-pass" as const,
  deduplicate: false,
  linkageFields: [{ name: "dob", type: "date_of_birth" as const }],
};

// Padding rows for role resolution, dated well outside either test pair so
// none of them collides with a candidate either kind's expansion realizes.
// Only one side is ever padded in a given run (the receiver keeps its own row
// count), so the two calls below never share an exchange.
const dobFiller = (count: number): DobRow[] =>
  Array.from({ length: count }, (_unused, i) => ({
    date_of_birth: `06/15/19${20 + i}`,
  }));

// As `runSwapExchange` above, but over `DobRow`s and `dobFiller`'s single
// padding shape rather than one per party.
async function runDobExchange(
  key: LinkageKey,
  authoredRows: DobRow[],
  reversedRows: DobRow[],
  receiver: "authored" | "reversed",
): Promise<{ authored: ExchangeResult; reversed: ExchangeResult }> {
  const padding = 3;
  return runFuzzyExchange(
    key,
    [...authoredRows, ...(receiver === "authored" ? [] : dobFiller(padding))],
    [...reversedRows, ...(receiver === "reversed" ? [] : dobFiller(padding))],
    dobTerms,
    ["date_of_birth"],
  );
}

const adjacentYearsKey: LinkageKey = {
  name: "DOB adjacent years",
  elements: [{ field: "dob", generateFuzzyComparisons: "adjacent_years" }],
};

for (const receiver of ["authored", "reversed"] as const) {
  test(`a date one year off matches with the ${receiver} party as receiver`, async () => {
    const { authored, reversed } = await runDobExchange(
      adjacentYearsKey,
      [{ date_of_birth: "01/15/1990" }],
      [{ date_of_birth: "01/15/1991" }],
      receiver,
    );
    expect(matchedPairs(authored)).toEqual([[0, 0]]);
    expect(matchedPairs(reversed)).toEqual([[0, 0]]);
  });
}

const adjacentDaysKey: LinkageKey = {
  name: "DOB adjacent days",
  elements: [{ field: "dob", generateFuzzyComparisons: "adjacent_days" }],
};

for (const receiver of ["authored", "reversed"] as const) {
  test(`a date one day off across a leap day matches with the ${receiver} party as receiver`, async () => {
    const { authored, reversed } = await runDobExchange(
      adjacentDaysKey,
      [{ date_of_birth: "02/29/2000" }],
      [{ date_of_birth: "03/01/2000" }],
      receiver,
    );
    expect(matchedPairs(authored)).toEqual([[0, 0]]);
    expect(matchedPairs(reversed)).toEqual([[0, 0]]);
  });
}

const dayMonthSwapsKey: LinkageKey = {
  name: "DOB day-month swap",
  elements: [{ field: "dob", generateFuzzyComparisons: "day_month_swaps" }],
};

for (const receiver of ["authored", "reversed"] as const) {
  test(`a date with its day and month exchanged matches with the ${receiver} party as receiver`, async () => {
    const { authored, reversed } = await runDobExchange(
      dayMonthSwapsKey,
      [{ date_of_birth: "03/07/1990" }],
      [{ date_of_birth: "07/03/1990" }],
      receiver,
    );
    expect(matchedPairs(authored)).toEqual([[0, 0]]);
    expect(matchedPairs(reversed)).toEqual([[0, 0]]);
  });
}
