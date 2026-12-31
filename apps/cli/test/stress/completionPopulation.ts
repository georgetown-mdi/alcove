import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { runPipeline } from "@alcove/standardization/standardization";

import type { TransformStep } from "@alcove/linkage-terms/linkageTermsSchema";

// The completion run's synthetic population and the result a run with no size
// limit returns over it. A row's SSN serial and the first four letters of its
// last name together name the row, so no two rows agree on any built-in key,
// the SSN4 keys included, and the only rows that match are the shared ones.

// Row k is serial 1 + k % 9999 of block floor(k / 9999). A block is one SSN
// area and group, and three letters of the last name: never serial 0000 or
// group 00, which the built-in standardization drops.
const SERIALS_PER_BLOCK = 9_999;
const GROUPS_PER_AREA = 99;
const FIRST_AREA = 100;
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const BLOCKS = LETTERS.length ** 3;

// Past this many rows, two rows would share a serial and a last name.
const POPULATION_SIZE = BLOCKS * SERIALS_PER_BLOCK;

function blockOf(k: number): number {
  if (!Number.isInteger(k) || k < 0 || k >= POPULATION_SIZE)
    throw new RangeError(
      `population row ${k} is outside 0 to ${POPULATION_SIZE - 1}`,
    );
  return Math.floor(k / SERIALS_PER_BLOCK);
}

function populationSsnDigits(k: number): string {
  const block = blockOf(k);
  const area = FIRST_AREA + Math.floor(block / GROUPS_PER_AREA);
  const group = 1 + (block % GROUPS_PER_AREA);
  const serial = 1 + (k % SERIALS_PER_BLOCK);
  return String(area * 1_000_000 + group * 10_000 + serial);
}

/** The SSN of population row `k`, one distinct value a row. */
export function populationSsn(k: number): string {
  const digits = populationSsnDigits(k);
  return `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
}

// Q followed by the block in three letters: no listed placeholder or affix.
function populationLastName(k: number): string {
  const block = blockOf(k);
  const letter = (place: number) =>
    LETTERS[Math.floor(block / LETTERS.length ** place) % LETTERS.length];
  return `Q${letter(2)}${letter(1)}${letter(0)}`;
}

// The day runs from 2, so no date is 1 January, which no key reads.
function populationDob(k: number): string {
  return `${1 + (k % 12)}/${2 + (k % 27)}/${1940 + (k % 60)}`;
}

/**
 * Population row `k` as the input's `SSN,LastName,DOB` cells, which a party's
 * input writes after its own `Person_ID`.
 */
export function populationRow(k: number): string {
  return `${populationSsn(k)},${populationLastName(k)},${populationDob(k)}`;
}

/** The steps the built-in standardization cleans an `ssn` column with. */
function builtInSsnSteps(): TransformStep[] {
  const steps = getDefaultStandardization(
    [{ name: "SSN", type: "ssn", role: "linkage", isPayload: false }],
    getDefaultLinkageTerms(undefined),
  ).find(({ output }) => output === "ssn")?.steps;
  if (!steps) throw new Error("the built-in standardization cleans no ssn");
  return steps;
}

/**
 * A pattern matching every value of nine digits that one of `steps` changes or
 * nulls. The pipeline takes about two minutes over the largest population and
 * this a few seconds, so only the values it matches go through the pipeline.
 */
function nineDigitsChangedBy(steps: TransformStep[]): RegExp {
  const changed = steps.flatMap(({ function: name, params = {} }) => {
    // The steps write a code point as \x{...}, which JavaScript writes \u{...}.
    const pattern = String(params.pattern).replaceAll("\\x{", "\\u{");
    switch (name) {
      case "trim_whitespace":
      case "pad_left":
        return [];
      case "null_if":
        return [params.value, params.values]
          .flat()
          .filter((value) => /^\d{9}$/.test(String(value)))
          .map((value) => `^${String(value)}$`);
      case "filter_regex":
        return [`^(?!.*?(?:${pattern}))`];
      case "replace_regex":
        return [pattern];
      default:
        throw new Error(`nineDigitsChangedBy does not read the step ${name}`);
    }
  });
  return new RegExp(changed.join("|"), "u");
}

/**
 * The population rows below `populationSize` whose SSN the built-in
 * standardization nulls, so that they match on no key.
 */
export function nulledPopulationRows(populationSize: number): number[] {
  const steps = builtInSsnSteps();
  const changed = nineDigitsChangedBy(steps);
  const rows: number[] = [];
  for (let k = 0; k < populationSize; k++) {
    if (!changed.test(populationSsnDigits(k))) continue;
    if (runPipeline(populationSsn(k), steps) === null) rows.push(k);
  }
  return rows;
}

/**
 * How many rows a party's result holds when `rows` records a side are
 * exchanged: the starter's input is population rows 0 to rows - 1 and the
 * joiner's starts at `shared`, so the shared rows are population rows
 * `shared` to rows - 1, less any in `nulledRows`.
 */
export function expectedResultCount(
  rows: number,
  shared: number,
  nulledRows: readonly number[],
): number {
  return (
    rows - shared - nulledRows.filter((k) => k >= shared && k < rows).length
  );
}

/**
 * The rows of a party's result, in the order of its own 1-based Person_ID,
 * over the shared rows {@link expectedResultCount} counts. A result row is the
 * party's own Person_ID, then the partner's 0-based row index.
 */
export function* expectedResultPairs(
  rows: number,
  shared: number,
  party: "starter" | "joiner",
  nulledRows: readonly number[],
): Generator<[number, number]> {
  for (let j = 0; j < rows - shared; j++) {
    if (nulledRows.includes(shared + j)) continue;
    yield party === "starter" ? [shared + j + 1, j] : [j + 1, shared + j];
  }
}
