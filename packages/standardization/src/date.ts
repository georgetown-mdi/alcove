import { dateOfBirthParseSteps } from "./builtInStandardization.ts";
import { canonicalString } from "@alcove/document-schema/canonical";
import { columnCells, type CSVRows } from "@alcove/csv/packedRows";
import type { StandardizationStep } from "@alcove/linkage-terms/standardizationSchema";
import {
  compileSteps,
  DEFAULT_DATE_INPUT_FORMAT,
  runCompiledPipeline,
} from "./standardization.ts";

/**
 * Candidate date input formats tried by {@link inferDateFormat}, ordered from
 * most- to least-preferred. When two formats parse the same number of values
 * (e.g. all days <= 12), the earlier entry wins.
 */
export const CANDIDATE_DATE_FORMATS = [
  "MM/DD/YYYY",
  "YYYY-MM-DD",
  "MMDDYYYY",
  "YYYYMMDD",
  "MM-DD-YYYY",
  "MM/DD/YY",
  "YYYY/MM/DD",
  "DD/MM/YYYY",
  "DD-MM-YYYY",
] as const;

/** One of {@link CANDIDATE_DATE_FORMATS}. */
export type CandidateDateFormat = (typeof CANDIDATE_DATE_FORMATS)[number];

/**
 * Maximum number of non-empty values scanned by {@link inferDateFormat}.
 *
 * The cap counts every non-empty value iterated, including values that no
 * candidate can parse (noise). A column with many leading noise values may
 * exhaust the cap before any format is inferred.
 */
export const INFER_DATE_SCAN_CAP = 1000;

type FormatParser<Format extends string> = readonly [
  Format,
  (value: string) => boolean,
];

function formatParser<Format extends string>(
  format: Format,
  parsingSteps: StandardizationStep[],
): FormatParser<Format> {
  const steps = compileSteps(parsingSteps);
  return [format, (value) => runCompiledPipeline(value, steps) !== null];
}

let candidateParsers:
  ReadonlyArray<FormatParser<CandidateDateFormat>> | undefined;

// Each candidate is tested with the parsing steps of the default
// date_of_birth pipeline, not its screens: a placeholder or pre-1900 date still
// shows which layout the column is written in.
function getCandidateParsers(): ReadonlyArray<
  FormatParser<CandidateDateFormat>
> {
  candidateParsers ??= CANDIDATE_DATE_FORMATS.map((format) =>
    formatParser(format, dateOfBirthParseSteps(format)),
  );
  return candidateParsers;
}

/** What {@link inferDateFormatWithCounts} found in a column's values. */
export interface DateFormatInference {
  /** The inferred format, absent when no candidate qualifies. */
  format?: CandidateDateFormat;
  /** The non-empty values scanned, at most {@link INFER_DATE_SCAN_CAP}. */
  scanned: number;
  /** The scanned values {@link format} does not parse: all of them when no
   * format is inferred. */
  unparsed: number;
}

/**
 * An incremental {@link inferDateFormatWithCounts}, fed one value at a time so
 * a streaming reader can infer several columns in one pass.
 */
export interface DateFormatInferrer {
  /** Scan one value; an empty value is ignored. Returns false once the scan
   * cap is reached, after which every value is ignored. */
  add(value: string | undefined): boolean;
  /** The inference over the values scanned so far. */
  result(): DateFormatInference;
}

/** Start an incremental date-format inference; see {@link DateFormatInferrer}. */
export function createDateFormatInferrer(): DateFormatInferrer {
  const scan = createFormatScan(getCandidateParsers());
  return {
    add: scan.add,
    result() {
      const { formats, scanned, parsed } = scan.result();
      return formats.length === 0
        ? { scanned, unparsed: scanned }
        : { format: formats[0], scanned, unparsed: scanned - parsed };
    },
  };
}

/** Count the values each of `parsers` parses: `formats` are those that parse
 * the most, in the order given, or none where that is not more than half of
 * the values some format parses. */
function createFormatScan<Format extends string>(
  parsers: ReadonlyArray<FormatParser<Format>>,
): {
  add(value: string | undefined): boolean;
  result(): { formats: Format[]; scanned: number; parsed: number };
} {
  const counts = parsers.map(() => 0);
  let scanned = 0;
  let parsedByAny = 0;

  return {
    add(value) {
      if (scanned >= INFER_DATE_SCAN_CAP) return false;
      if (value === undefined || value.trim() === "") return true;
      let parsedHere = false;
      parsers.forEach(([, parses], index) => {
        if (parses(value)) {
          counts[index] += 1;
          parsedHere = true;
        }
      });
      if (parsedHere) parsedByAny += 1;
      scanned += 1;
      return scanned < INFER_DATE_SCAN_CAP;
    },
    result() {
      const parsed = Math.max(...counts);
      const formats =
        parsed * 2 <= parsedByAny
          ? []
          : parsers.flatMap(([format], index) =>
              counts[index] === parsed ? [format] : [],
            );
      return { formats, scanned, parsed };
    },
  };
}

/**
 * Infers the date format of a column from its values, and counts the scanned
 * values the result does not parse.
 *
 * Each of the first {@link INFER_DATE_SCAN_CAP} non-empty values is tested
 * against every {@link CANDIDATE_DATE_FORMATS} entry with the parsing steps of
 * the default `date_of_birth` pipeline, before its screens. The result is the
 * candidate that parses the most values, the earliest in the table on a tie
 * (a column whose days are all 12 or under parses equally as `MM/DD/YYYY` and
 * `DD/MM/YYYY`). A value no candidate parses is noise and supports none. The
 * result is refused unless it parses more than half of the values some
 * candidate parses, so a few mistyped values cannot choose the format, and a
 * column split between two layouts yields none.
 *
 * The `values` iterable is consumed lazily in a single pass: empty values are
 * skipped without consuming the scan budget, and iteration stops at the cap, so
 * a large or unbounded source (e.g. {@link columnValues} over a whole file) is
 * read only up to that bound rather than materialized in full.
 */
export function inferDateFormatWithCounts(
  values: Iterable<string>,
): DateFormatInference {
  const inferrer = createDateFormatInferrer();
  for (const value of values) {
    if (!inferrer.add(value)) break;
  }
  return inferrer.result();
}

/**
 * The format {@link inferDateFormatWithCounts} infers, or `undefined` when
 * the values yield none.
 */
export function inferDateFormat(values: Iterable<string>): string | undefined {
  return inferDateFormatWithCounts(values).format;
}

/** The index of the step that reads a column's dates: the first `parse_date`,
 * or -1. */
function dateParsingStepIndex(
  steps: ReadonlyArray<StandardizationStep>,
): number {
  return steps.findIndex((step) => step.function === "parse_date");
}

/**
 * The layout the first `parse_date` step of `steps` reads a column's dates
 * under, or `undefined` where no step parses a date.
 */
export function statedDateInputFormat(
  steps: ReadonlyArray<StandardizationStep>,
): string | undefined {
  const step = steps.at(dateParsingStepIndex(steps));
  if (step?.function !== "parse_date") return undefined;
  const stated = step.params?.inputFormat;
  return typeof stated === "string" ? stated : DEFAULT_DATE_INPUT_FORMAT;
}

/**
 * `steps` with the first `parse_date` step reading `format`, and every other
 * step as it was. Built-in parsing steps are replaced by the built-in ones for
 * `format`, since those of `MMDDYYYY` also restore a leading zero.
 */
export function withDateInputFormat(
  steps: ReadonlyArray<StandardizationStep>,
  format: string,
): StandardizationStep[] {
  const index = dateParsingStepIndex(steps);
  const stated = statedDateInputFormat(steps);
  if (stated === undefined) return [...steps];
  const parsing = steps.slice(0, index + 1);
  const { params, ...step } = steps[index];
  const builtIn =
    canonicalString(parsing) === canonicalString(dateOfBirthParseSteps(stated));
  return [
    ...(builtIn
      ? dateOfBirthParseSteps(format)
      : [
          ...parsing.slice(0, -1),
          { ...step, params: { ...params, inputFormat: format } },
        ]),
    ...steps.slice(index + 1),
  ];
}

/**
 * The layouts under which the first `parse_date` of `steps` parses the most of
 * `values`, each tried behind the steps before it: the one it states first,
 * then {@link CANDIDATE_DATE_FORMATS}, then `others`. None where
 * {@link inferDateFormatWithCounts} would infer none, no step parses a date, or
 * a step cannot be built. The scan is bounded as that one is.
 */
export function bestDateInputFormats(
  steps: ReadonlyArray<StandardizationStep>,
  values: Iterable<string>,
  others: ReadonlyArray<string> = [],
): string[] {
  const stated = statedDateInputFormat(steps);
  if (stated === undefined) return [];
  const parsing = steps.slice(0, dateParsingStepIndex(steps) + 1);
  let parsers: Array<FormatParser<string>>;
  try {
    parsers = [...new Set([stated, ...CANDIDATE_DATE_FORMATS, ...others])].map(
      (format) => formatParser(format, withDateInputFormat(parsing, format)),
    );
  } catch {
    return [];
  }
  const scan = createFormatScan(parsers);
  for (const value of values) {
    if (!scan.add(value)) break;
  }
  return scan.result().formats;
}

/** Each layout a run infers that starts with the day or the month, and the one
 * that swaps the two. */
const DAY_AND_MONTH_SWAPPED: ReadonlyMap<string, string> = new Map(
  [
    ["MM/DD/YYYY", "DD/MM/YYYY"],
    ["MM-DD-YYYY", "DD-MM-YYYY"],
    ["MMDDYYYY", "DDMMYYYY"],
    ["MM/DD/YY", "DD/MM/YY"],
  ].flatMap(([a, b]): Array<[string, string]> => [
    [a, b],
    [b, a],
  ]),
);

/** How a column's values bear out the layout they were read under. */
export type DateLayoutEvidence =
  /** They are in that layout, whatever a few of them show. */
  | { shows: "layout" }
  /** Every date reads as well under `other`. */
  | { shows: "either"; other: string }
  /** More of them read only under `other` than only as they were read. */
  | { shows: "other"; other: string }
  /** They are in more than one layout, and none is most of them. */
  | { shows: "several" }
  /** None is a date in that layout or the one it is compared with. */
  | { shows: "none" };

/**
 * Whether `values` are in the layout `read`, which the run inferred for `steps`,
 * the cleaning it read them by. It is compared only with the one that swaps its
 * day and month: any other that reads the same digits, such as `DDMMYYYY` for a
 * `YYYYMMDD` date, gives another year. The scan is bounded as
 * {@link inferDateFormatWithCounts} is.
 */
export function dateLayoutEvidence(
  read: string,
  steps: ReadonlyArray<StandardizationStep>,
  values: Iterable<string>,
): DateLayoutEvidence {
  const parsing = dateParsingStepIndex(steps);
  const parserOf = (inputFormat: string) =>
    formatParser(
      inputFormat,
      steps.map((step, at) =>
        at === parsing
          ? { ...step, params: { ...step.params, inputFormat } }
          : step,
      ),
    )[1];
  const other = DAY_AND_MONTH_SWAPPED.get(read);
  const parsesAsRead = parserOf(read);
  const parsesSwapped = other === undefined ? () => false : parserOf(other);
  const inferrer = createDateFormatInferrer();
  let both = 0;
  let onlyAsRead = 0;
  let onlySwapped = 0;
  for (const value of values) {
    const asRead = parsesAsRead(value);
    const swapped = parsesSwapped(value);
    if (asRead && swapped) both += 1;
    else if (asRead) onlyAsRead += 1;
    else if (swapped) onlySwapped += 1;
    if (!inferrer.add(value)) break;
  }
  if (both + onlyAsRead + onlySwapped === 0) return { shows: "none" };
  if (other !== undefined && onlySwapped > onlyAsRead)
    return { shows: "other", other };
  if (inferrer.result().format === undefined) return { shows: "several" };
  if (other === undefined || onlyAsRead > onlySwapped)
    return { shows: "layout" };
  return onlyAsRead === 0 ? { shows: "either", other } : { shows: "several" };
}

/**
 * Lazily yields one column's value per row (the empty string when the column is
 * absent from a row), so {@link inferDateFormat} can scan a bounded prefix of a
 * large file without first materializing the whole column. Pair the two:
 * `inferDateFormat(columnValues(rows, dobColumn))`.
 */
export function* columnValues(
  rows: CSVRows,
  column: string,
): Generator<string> {
  for (const cell of columnCells(rows, column)) yield cell ?? "";
}
