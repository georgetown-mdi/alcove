import { z } from "zod";
import { maxCodeUnits } from "@alcove/document-schema/maxCodeUnits";
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  InternalConsistencyError,
  UnknownStandardizationFunctionError,
  UsageError,
} from "@alcove/errors/errors";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  frozenLookupTable,
  frozenLookupTableEntry,
} from "@alcove/linkage-terms/frozenLookupTable";
import { compileLinearRegex } from "@alcove/linkage-terms/linearRegex";
import {
  EMPTY_MATCHING_DELIMITER_FIELD_MESSAGE,
  emptyMatchingDelimiterMessage,
  patternRefusal,
  splitDelimiterMatchesEmptyString,
  transformPatternSizeMessage,
} from "@alcove/linkage-terms/transformRegexDialect";
import type { PatternRefusal } from "@alcove/linkage-terms/transformRegexDialect";
import {
  declaredTransformParamType,
  transformParamEntryTypeMessage,
  transformParamRequiredMessage,
  transformParamTypeMessage,
} from "@alcove/linkage-terms/transformParamTypes";
import type { TransformParamType } from "@alcove/linkage-terms/transformParamTypes";
import { usStateCode } from "./internal/usStateCodes.ts";
import { uspsStreetName } from "./internal/uspsStreetName.ts";
import type { ScanBudget } from "@alcove/linkage-terms/linearRegex";
import type {
  NullIfLastName,
  Standardization,
  StandardizationStep,
  StandardizationTransformation,
} from "@alcove/linkage-terms/standardizationSchema";
import type {
  GenerateFuzzyComparisons,
  LinkageKey,
  LinkageKeyElement,
  LinkageTerms,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
import {
  linkageKeyFieldNames,
  MAX_DATE_FORMAT_LENGTH,
  MAX_TRANSFORM_PATTERN_LENGTH,
} from "@alcove/linkage-terms/linkageTermsSchema";
import { isFillerDateOfBirth } from "./dateOfBirthFiller.ts";
import { roundRequiresMissingField } from "@alcove/linkage-terms/linkageKeyCondition";
import type { LinkageRound } from "@alcove/linkage-terms/linkageKeyCondition";
import {
  swapPairFuzzyComparisonsDiffer,
  swapPairTransformsDiffer,
} from "@alcove/linkage-terms/linkageTermsPolicy";
import {
  inferMetadataForEveryColumn,
  isDisclosedToPartner,
  undeclaredColumnNames,
} from "@alcove/linkage-terms/metadata";
import type { ColumnMetadata, Metadata } from "@alcove/linkage-terms/metadata";
import type { SemanticType } from "@alcove/linkage-terms/semanticType";
import {
  SSN4_FROM_SSN_STEPS,
  SSN_MAX_PEOPLE_PER_VALUE,
  SSN_STEPS,
} from "./ssnSteps.ts";
import { readRowColumn } from "@alcove/csv/file";
import {
  DistinctValues,
  SCAN_UP_TO_VALUES,
} from "@alcove/large-collections/distinctValues";
import {
  droppedSharedValues,
  type DroppedSharedValues,
  type PersonComponent,
} from "./internal/sharedValueScreen.ts";
import { PackedStrings } from "@alcove/large-collections/packedStrings";
import type { CSVRow } from "@alcove/csv/file";
import { rowCell, type CSVRows } from "@alcove/csv/packedRows";
import { isCalendarDateValid } from "@alcove/linkage-terms/calendarDate";
import { replaceLoneSurrogates } from "@alcove/untrusted-text/wellFormedString";
import {
  assertFuzzyExpansionAccepts,
  checksInputWithoutExpanding,
  expandFuzzyComparisons,
  expandsOnReceiverOnly,
} from "@alcove/linkage-terms/fuzzyComparisons";
import {
  DEFAULT_DATE_OUTPUT_FORMAT,
  SOUNDEX_CODE_LENGTH,
} from "@alcove/linkage-terms/keyElementWidth";
import {
  declaredKeyWidth,
  FAN_OUT_CANDIDATES_PER_ELEMENT,
  isListedFanOutFunction,
  localFanOutFactor,
  MAX_KEY_CANDIDATE_WIDTH,
} from "@alcove/linkage-terms/fanOutFunctions";
import type { KeyCandidates } from "@alcove/linkage-terms/fanOutFunctions";

export {
  candidateSetUnderStrategyMessage,
  declaredEffectiveKeyCount,
  declaredKeyWidth,
  fanOutDeclaredMessage,
  FAN_OUT_CANDIDATES_PER_ELEMENT,
  FAN_OUT_FUNCTION_NAMES,
  localFanOutFactor,
  termsDeclareCandidateSet,
} from "@alcove/linkage-terms/fanOutFunctions";
export { DEFAULT_DATE_OUTPUT_FORMAT } from "@alcove/linkage-terms/keyElementWidth";

/**
 * The `parse_date` input format used when none is supplied or inferred: the
 * step's own default, and the default `date_of_birth` pipeline's.
 */
export const DEFAULT_DATE_INPUT_FORMAT = "MM/DD/YYYY";

const logger = getLogger("cleaning");

// --- Value types -------------------------------------------------------------

/**
 * The result type for a single standardization pipeline or step.
 *
 * - `string` -- a single canonical value.
 * - `null` -- no valid value; the record is excluded from any linkage key that
 *   references this field.
 * - `Set<string>` -- multiple candidate values produced by a fan-out step such
 *   as `split_on`. `Set` enforces uniqueness: duplicate values from splitting or
 *   subsequent element-wise steps are automatically deduplicated.
 *   {@link buildKeyStrings} crosses these candidates into the key's candidate
 *   set; both linkage strategies and the count-only algorithm match on that
 *   set, and what refuses it is an expansion the agreed linkage terms and
 *   standardization do not account for (see
 *   {@link fanOutReachedMatchingRefusal}).
 */
export type FieldValue = string | null | Set<string>;

// --- Standardizing functions -------------------------------------------------

/**
 * The parameter bag a standardizing function is constructed with. Values are
 * `unknown` because the record admits a param no function reads, so a factory
 * reads each param it does read through the typed accessors below.
 *
 * @internal read by the satisfiability probes in `linkageSatisfiability.ts`.
 */
export type Params = Record<string, unknown>;

/**
 * The value a step declares for `param`, or undefined where it declares none.
 * Own-property lookup, not a bare index, so a name defined on a polluted
 * `Object.prototype` is never read as a declared param.
 */
function declaredParam(params: Params, param: string): unknown {
  return Object.hasOwn(params, param) ? params[param] : undefined;
}

/**
 * Refuse an accessor that reads a param as a type the declared-type table does
 * not declare for it. That table is what both decode paths check a document
 * against, so an accessor reading the same param as another type would admit at
 * compile what a decode refuses, or refuse what it admits, with the
 * disagreement stated nowhere. Every factory reads each param it reads through
 * an accessor when it is constructed, so a row that drifts from an accessor
 * fails at the first compile of that step.
 */
function assertTableDeclaresType(
  functionName: string,
  param: string,
  expected: TransformParamType,
): void {
  const declared = declaredTransformParamType(functionName, param);
  if (declared === expected) return;
  throw new InternalConsistencyError(
    `${functionName} ${param} is read as ${expected}, but the declared-type ` +
      `table ${declared === undefined ? "holds no row for it" : `declares it ${declared}`}`,
  );
}

/**
 * The text a step declares for `param`, or undefined where it declares none.
 *
 * A wrong type is refused rather than replaced with the function's default: the
 * declared value is what the operator and the partner read on the consent
 * surface and in the document, so a step that would run as something else stops
 * the pipeline at compile, before the first row. Every decode path types these
 * params already (`@alcove/linkage-terms/transformParamTypes`), so this is what holds a
 * caller that builds steps without one -- against the same table, which each
 * accessor checks its own reading against ({@link assertTableDeclaresType}).
 */
function textParam(
  functionName: string,
  params: Params,
  param: string,
): string | undefined {
  assertTableDeclaresType(functionName, param, "text");
  const declared = declaredParam(params, param);
  if (declared === undefined) return undefined;
  if (typeof declared !== "string")
    throw new UsageError(
      transformParamTypeMessage(functionName, param, "text", declared),
    );
  return declared;
}

/**
 * The text a step declares for a `param` the function reads no default for,
 * refusing a step that declares none.
 *
 * The raw pattern of a regex-tier step is the case: without it the engine has
 * nothing to compile, so a step omitting it would match, split, or filter on
 * whatever an absent value renders as. Both decode paths refuse it first
 * ({@link transformParamAbsenceRefusals}); this is the boundary for a caller
 * that builds steps without a parse.
 */
function requiredTextParam(
  functionName: string,
  params: Params,
  param: string,
): string {
  const declared = textParam(functionName, params, param);
  if (declared === undefined)
    throw new UsageError(transformParamRequiredMessage(functionName, param));
  return declared;
}

/** The true/false a step declares for `param`; see {@link textParam}. */
function booleanParam(
  functionName: string,
  params: Params,
  param: string,
): boolean | undefined {
  assertTableDeclaresType(functionName, param, "boolean");
  const declared = declaredParam(params, param);
  if (declared === undefined) return undefined;
  if (typeof declared !== "boolean")
    throw new UsageError(
      transformParamTypeMessage(functionName, param, "boolean", declared),
    );
  return declared;
}

/** The whole number a step declares for `param`; see {@link textParam}. */
function integerParam(
  functionName: string,
  params: Params,
  param: string,
): number | undefined {
  assertTableDeclaresType(functionName, param, "integer");
  const declared = declaredParam(params, param);
  if (declared === undefined) return undefined;
  if (typeof declared !== "number" || !Number.isInteger(declared))
    throw new UsageError(
      transformParamTypeMessage(functionName, param, "integer", declared),
    );
  return declared;
}

/** The list of text a step declares for `param`; see {@link textParam}. */
function textListParam(
  functionName: string,
  params: Params,
  param: string,
): string[] | undefined {
  assertTableDeclaresType(functionName, param, "text-list");
  const declared = declaredParam(params, param);
  if (declared === undefined) return undefined;
  if (!Array.isArray(declared))
    throw new UsageError(
      transformParamTypeMessage(functionName, param, "text-list", declared),
    );
  for (const entry of declared)
    if (typeof entry !== "string")
      throw new UsageError(
        transformParamEntryTypeMessage(functionName, param, entry),
      );
  return declared as string[];
}

// A compiled standardizing function: params are captured at construction time
// via the factory, so per-row calls pay no param-parsing or regex-compilation
// cost.
type StandardizingFn = PlainStandardizingFn | SearchChargedStandardizingFn;

type PlainStandardizingFn = (value: string) => FieldValue;

// A regex step (replace_regex, extract_regex, filter_regex, split_on,
// parse_date), which charges its search to `scan`, the row's transform work
// budget, absent where no budget runs. Built only through chargingItsSearch,
// whose tag is what tells applyStep to build the budget.
type SearchChargedStandardizingFn = ((
  value: string,
  scan: ScanBudget | undefined,
) => FieldValue) & { readonly chargesSearch: true };

function chargingItsSearch(
  fn: (value: string, scan: ScanBudget | undefined) => FieldValue,
): SearchChargedStandardizingFn {
  return Object.assign(fn, { chargesSearch: true as const });
}

// A factory pre-processes params once and returns a StandardizingFn closure.
type StandardizingFnFactory = (params: Params) => StandardizingFn;

function noParamFactory(fn: (s: string) => string): StandardizingFnFactory {
  return (_params) => fn;
}

function removeNonAscii(s: string): string {
  return s.replace(/[^\x00-\x7F]/g, "");
}

// The ASCII separators plus their typographic forms: the curly and modifier
// apostrophes (U+2018, U+2019, U+201B, U+02BC, U+FF07) and the Unicode
// hyphens, dashes, and minus signs (U+2010-U+2015, U+2212, U+FE58, U+FE63,
// U+FF0D), so a name typed with either spelling splits into the same words.
const SEPARATOR_PATTERN =
  /[-'&\/\\_\u2018\u2019\u201b\u02bc\uff07\u2010-\u2015\u2212\ufe58\ufe63\uff0d]/g;

function replaceSeparatorsWithSpaces(s: string): string {
  return s.replace(SEPARATOR_PATTERN, " ");
}

// The Unicode White_Space property rather than JavaScript's \s: the property
// includes U+0085 and excludes the zero-width U+FEFF, which is no word break.
const WHITESPACE_RUN_PATTERN = /\p{White_Space}+/gu;

function squashSpaces(s: string): string {
  return s.replace(WHITESPACE_RUN_PATTERN, " ");
}

function removePunctuation(s: string): string {
  return s.replace(/[!-/:-@[-`{-~]/g, "");
}

function removeDashes(s: string): string {
  return s.replace(/-/g, "");
}

function trimWhitespace(s: string): string {
  return s.trim();
}

function toUpperCase(s: string): string {
  return s.toUpperCase();
}

function toLowerCase(s: string): string {
  return s.toLowerCase();
}

// Google's normalization for Gmail: dots and a plus tag in the local part of a
// gmail.com or googlemail.com address name one mailbox, and every other domain
// keeps both (Google Ads API, "Manage online click conversions"). The non-`u`
// `i` flag folds only ASCII letters, so a lookalike domain is not matched.
const GMAIL_DOMAIN_PATTERN = /^(?:gmail|googlemail)\.com$/i;

function gmailAddress(s: string): string {
  const at = s.indexOf("@");
  if (at === -1 || at !== s.lastIndexOf("@")) return s;
  if (!GMAIL_DOMAIN_PATTERN.test(s.slice(at + 1))) return s;
  const plus = s.indexOf("+");
  const localEnd = plus !== -1 && plus < at ? plus : at;
  return `${s.slice(0, localEnd).replaceAll(".", "")}@gmail.com`;
}

// Latin letters with no canonical decomposition: the NFD strip leaves them
// whole, so a later remove_non_ascii would delete them. Each maps to the
// ASCII spelling a writer without the letter conventionally uses.
const LETTER_TRANSLITERATIONS: ReadonlyMap<string, string> = new Map([
  ["\u00df", "ss"], // sharp s
  ["\u1e9e", "SS"], // capital sharp s
  ["\u00c6", "AE"],
  ["\u00e6", "ae"],
  ["\u0152", "OE"],
  ["\u0153", "oe"],
  ["\u00de", "TH"], // thorn
  ["\u00fe", "th"],
  ["\u0141", "L"], // L with stroke
  ["\u0142", "l"],
  ["\u00d8", "O"], // O with stroke
  ["\u00f8", "o"],
  ["\u0110", "D"], // D with stroke
  ["\u0111", "d"],
  ["\u00d0", "D"], // eth
  ["\u00f0", "d"],
]);

const TRANSLITERATED_LETTER_PATTERN = new RegExp(
  `[${[...LETTER_TRANSLITERATIONS.keys()].join("")}]`,
  "g",
);

function removeAccents(s: string): string {
  // Re-normalize to NFC after the NFD strip: a combining mark outside the
  // stripped U+0300-U+036F range (e.g. the Arabic maddah U+0653) survives, so
  // without this the step would leak a decomposed residue into the key. Every
  // pipeline already receives NFC input (see runCompiledPipeline); this keeps
  // the step's output NFC as well.
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(
      TRANSLITERATED_LETTER_PATTERN,
      (letter) => LETTER_TRANSLITERATIONS.get(letter) ?? letter,
    )
    .normalize("NFC");
}

/**
 * @internal exported so the doc-parity test can hold DEFAULT_STANDARDIZATION.md's
 * Suffixes row to this exact list. Unescaped, for reading; {@link suffixWordPattern}
 * escapes each entry's periods when building the regex.
 */
export const suffixes = [
  "esq",
  "esquire",
  "jr",
  "jnr",
  "junior",
  "sr",
  "snr",
  "senior",
  "2",
  "2nd",
  "3rd",
  "4th",
  "ii",
  "iii",
  "iv",
  "md",
  "phd",
  "j.d",
  "ll.m",
  "m.d",
  "d.o",
  "d.c",
  "p.c",
  "ph.d",
];

/**
 * @internal exported so the doc-parity test can hold DEFAULT_STANDARDIZATION.md's
 * Titles row to this exact list.
 */
export const titles = [
  "dr",
  "miss",
  "mr",
  "mrs",
  "ms",
  "mx",
  "prof",
  "professor",
  "sir",
  "frau",
  "hr",
  "monsieur",
  "ind",
  "misc",
];

/**
 * The {@link titles} as a name pipeline holds them after `to_upper_case` and
 * `remove_punctuation`, for the default name pipelines' `null_if` that drops a
 * value that is only a title.
 */
export const cleanedTitles: readonly string[] = titles.map((title) =>
  removePunctuation(title.toUpperCase()),
);

const titleWordPattern = new RegExp(`^(?:${titles.join("|")})\\.?$`, "i");
const titleGluedToWordPattern = new RegExp(
  `^(?:${titles.join("|")})\\.(?=[\\p{L}\\p{N}])`,
  "iu",
);
const suffixWordPattern = new RegExp(
  `^(?:${suffixes.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\.?,?$`,
  "i",
);
const wordCharacterPattern = /[\p{L}\p{N}]/u;

// Titles strip only as leading words and suffixes only as trailing words,
// each only while another word remains, so a field never empties (a lone
// honorific is left for the pipeline's null_if step).
function removeAffixes(s: string): string {
  const trimmed = s.trim();
  if (trimmed === "") return trimmed;
  const words = trimmed.split(/\s+/);
  let wordCount = words.filter((w) => wordCharacterPattern.test(w)).length;
  let start = 0;
  let end = words.length;
  while (wordCount >= 2 && titleWordPattern.test(words[start])) {
    start += 1;
    wordCount -= 1;
  }
  const glued = titleGluedToWordPattern.exec(words[start]);
  if (glued !== null) words[start] = words[start].slice(glued[0].length);
  while (wordCount >= 2 && suffixWordPattern.test(words[end - 1])) {
    end -= 1;
    wordCount -= 1;
  }
  return words.slice(start, end).join(" ");
}

/**
 * The date-component tokens a `parse_date` format layout is built from. The web
 * consent screen's date-component detection pins this exact set -- adding a
 * token here breaks that consumer's build.
 *
 * `YY` is a prefix of `YYYY`, so tokenizing must go longest-first, not by
 * substring membership. `YY` parses a year only on input; in an OUTPUT format
 * it is not a substitution target and holds no year
 * ({@link dateFormatComponents} separates the two contexts).
 */
type DateFormatToken = "YYYY" | "YY" | "MM" | "DD";

/**
 * The year tokens {@link parseDateFormat} recognizes when parsing an INPUT
 * format, longest first so a greedy tokenizer consumes `YYYY` ahead of its `YY`
 * prefix. Either resolves to a four-digit year through the fixed century pivot
 * ({@link resolveTwoDigitYear}).
 *
 * @internal read by the date-collapse probes in `linkageSatisfiability.ts`.
 */
export const YEAR_FORMAT_TOKENS: readonly DateFormatToken[] = ["YYYY", "YY"];

/**
 * The protocol pivot for resolving a two-digit `YY` year to four digits: `yy <=
 * 68` resolves into the 2000s, otherwise the 1900s, giving the window
 * 1969-2068 (the POSIX two-digit-year convention). A fixed constant, not a
 * clock read: both parties resolve every `YY` against this same number
 * (window edges pinned in standardization.test.ts; full window in
 * docs/spec/TRANSFORM_REGEX_DIALECT.md).
 */
const TWO_DIGIT_YEAR_PIVOT = 68;

interface ParsedDateFormat {
  /** Anchored regex source compiled to match an input date string. */
  source: string;
  /** Capture-group order, parallel to the regex's groups. */
  order: DateFormatToken[];
}

/**
 * Resolve a two-digit year to a four-digit year against
 * {@link TWO_DIGIT_YEAR_PIVOT}: `68` -> `2068`, `69` -> `1969`, `00` -> `2000`,
 * `99` -> `1999`.
 */
function resolveTwoDigitYear(twoDigit: string): string {
  const value = Number(twoDigit);
  const resolved = value <= TWO_DIGIT_YEAR_PIVOT ? 2000 + value : 1900 + value;
  return String(resolved);
}

// The tokens a format is scanned for, LONGEST FIRST so `YYYY` wins the prefix it
// shares with `YY`; the year pair is taken from YEAR_FORMAT_TOKENS rather than
// re-listed, so the two orderings cannot drift apart.
const DATE_FORMAT_TOKENS_LONGEST_FIRST: readonly DateFormatToken[] = [
  ...YEAR_FORMAT_TOKENS,
  "MM",
  "DD",
];

// The capture group each token contributes to the input-matching regex.
const DATE_TOKEN_CAPTURE_SOURCES: Readonly<Record<DateFormatToken, string>> = {
  YYYY: "(\\d{4})",
  YY: "(\\d{2})",
  MM: "(\\d{1,2})",
  DD: "(\\d{1,2})",
};

/** One run of a tokenized date format: a recognized date token, or one
 * literal character from the format. */
interface DateFormatSegment {
  /** The token this segment is, or undefined for a literal character. */
  token?: DateFormatToken;
  /** The segment exactly as the format writes it. */
  text: string;
}

// The one greedy left-to-right scan every reading of a format goes through, so
// the regex source, the component set, and the output layout below all agree on
// where a token starts and ends rather than each re-scanning the string.
function tokenizeDateFormat(format: string): DateFormatSegment[] {
  const segments: DateFormatSegment[] = [];
  let i = 0;
  while (i < format.length) {
    const token = DATE_FORMAT_TOKENS_LONGEST_FIRST.find((candidate) =>
      format.startsWith(candidate, i),
    );
    if (token === undefined) {
      segments.push({ text: format[i] });
      i += 1;
    } else {
      segments.push({ token, text: token });
      i += token.length;
    }
  }
  return segments;
}

/**
 * Build the anchored regex source and capture order for a parse_date input
 * format. The format is partner-controlled; its MM/DD tokens expand into
 * adjacent `(\d{1,2})` groups, which catastrophically backtrack on the
 * JavaScript engine. parseDateFactory compiles this source under the
 * linear-time engine (compileLinearRegex), not `new RegExp`
 * (linearRegex.test.ts covers the adjacent-group expansion).
 *
 * @internal read by the date-collapse probes in `linkageSatisfiability.ts`.
 */
export function parseDateFormat(inputFormat: string): ParsedDateFormat {
  const order: DateFormatToken[] = [];
  let regexStr = "";

  for (const segment of tokenizeDateFormat(inputFormat)) {
    if (segment.token === undefined) {
      // Escape literal separator characters for use in a regex.
      regexStr += segment.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    } else {
      order.push(segment.token);
      regexStr += DATE_TOKEN_CAPTURE_SOURCES[segment.token];
    }
  }

  return { source: `^${regexStr}$`, order };
}

/**
 * The date COMPONENTS a `parse_date` format layout holds. `YY` differs by
 * context: on `"input"` it parses a year and collapses to `"YYYY"`
 * ({@link YEAR_FORMAT_TOKENS}); on `"output"` it is not a substitution target,
 * so it emits literally and holds no year. `MM` and `DD` map to themselves
 * in both contexts. Tokenized via {@link parseDateFormat}'s own greedy scan,
 * not a substring check, since `YY` is a prefix of `YYYY`.
 */
export function dateFormatComponents(
  format: string,
  context: "input" | "output",
): Set<DateFormatToken> {
  const components = new Set<DateFormatToken>();
  for (const token of parseDateFormat(format).order) {
    if (token === "YY") {
      // A YY input token parses a year; a YY output token is an unsubstituted
      // literal that holds no year and so contributes no component.
      if (context === "input") components.add("YYYY");
    } else {
      components.add(token);
    }
  }
  return components;
}

/**
 * The characters a `parse_date` step emits for one date: the output format with
 * EVERY occurrence of each substituted token replaced by its (padded) component
 * value, in the fixed order all YYYY, then all MM, then all DD
 * (docs/spec/TRANSFORM_REGEX_DIALECT.md). The factory renders through this, and so does the
 * terms-level collapse verdict below, which renders probe dates to measure what a
 * later step reads out of them -- so a layout the verdict measures is the one the
 * runtime actually emits.
 *
 * @internal read by the date-collapse probes in `linkageSatisfiability.ts`.
 */
export function renderDateOutput(
  outputFormat: string,
  year: string,
  month: string,
  day: string,
): string {
  return outputFormat
    .replaceAll("YYYY", year)
    .replaceAll("MM", month)
    .replaceAll("DD", day);
}

// Parse `input_format` -> YAML camelizes keys but not values, so format
// string tokens YYYY / YY / MM / DD stay as written; delimiter characters are
// literal. Params arrive as camelCase after camelizeKeys (e.g. inputFormat).
function parseDateFactory(params: Params): SearchChargedStandardizingFn {
  const inputFormat =
    textParam("parse_date", params, "inputFormat") ?? DEFAULT_DATE_INPUT_FORMAT;
  const outputFormat =
    textParam("parse_date", params, "outputFormat") ??
    DEFAULT_DATE_OUTPUT_FORMAT;

  const { source, order } = parseDateFormat(inputFormat);
  // Compile the anchored source under the linear-time engine, not `new RegExp`:
  // the MM/DD tokens expand into adjacent `(\d{1,2})` groups that backtrack
  // catastrophically on the JavaScript engine, so a partner-controlled format
  // would otherwise hang the per-row loop; linearRegex.test.ts drives that
  // expansion through compileLinearRegex.
  const re = compileLinearRegex(source);

  return chargingItsSearch((s, scan) => {
    // Normalize before matching (see the STANDARDIZING_FUNCTIONS contract). Date
    // separators are ASCII in practice, so this is a no-op on real input, but it
    // keeps parse_date inside the same authored-pattern-matching family as the
    // other regex steps rather than a silent exception.
    const groups = re.matchGroups(s.normalize("NFC"), scan);
    if (groups === null) return null;

    let year: string | undefined;
    let month: string | undefined;
    let day: string | undefined;
    order.forEach((token, idx) => {
      // The source anchors every token group, so a successful whole-string match
      // populates each; guard the null only to satisfy the type and to leave the
      // component unset (caught by the presence check below) if it ever did not
      // participate.
      const value = groups[idx + 1];
      if (value === null) return;
      if (token === "YYYY") year = value;
      else if (token === "YY") year = resolveTwoDigitYear(value);
      else if (token === "MM") month = value.padStart(2, "0");
      else if (token === "DD") day = value.padStart(2, "0");
    });

    // Either year token satisfies the year component.
    if (!year || !month || !day) return null;

    if (!isCalendarDateValid(year, month, day)) return null;

    return renderDateOutput(outputFormat, year, month, day);
  });
}

// The half-open `[start, end)` index range a `substring` step reads out of a
// value of `valueLength` characters, or undefined where it reads nothing. This
// is the single reading of the substring convention: substringFactory slices by
// it at runtime, and the terms-level breadth verdicts here read it against a
// rendered layout without any data, so the two cannot drift.
//
// The bounds arrive typed: a non-integer is refused where the document is
// decoded (`@alcove/linkage-terms/transformParamTypes`) and again by the accessor the
// factory reads them through, which is what keeps an unguarded non-number
// `length` from turning `startIndex + length` into string concatenation. What
// remains here is the `start === 0` no-op and an absent bound, which read
// nothing -- the ignore path a degenerate bound takes, refused one layer up by
// the dead-pipeline grading.
//
// The two ends of the `String.prototype.slice` call this describes clamp by
// different rules: a NEGATIVE `length` drives the end argument below zero, where
// slice counts back from the end of the value rather than yielding the empty
// string, so such a step reads a real window running from the start bound to
// `valueLength + length`. Both bounds are determinate only because the caller
// supplies the length of the value being sliced.
function substringWindow(
  start: number | undefined,
  length: number | undefined,
  valueLength: number,
): { start: number; end: number } | undefined {
  if (start === undefined || length === undefined || start === 0)
    return undefined;
  // SQL SUBSTR convention: a positive start is 1-indexed; a negative one counts
  // back from the end and clamps at the front of the value.
  const startIndex = start > 0 ? start - 1 : Math.max(0, valueLength + start);
  const endArgument = startIndex + length;
  const from = Math.min(startIndex, valueLength);
  const to =
    endArgument < 0
      ? Math.max(valueLength + endArgument, 0)
      : Math.min(endArgument, valueLength);
  // An end at or before the start slices "", which the factory returns as null.
  return to > from ? { start: from, end: to } : undefined;
}

function substringFactory(params: Params): PlainStandardizingFn {
  const start = integerParam("substring", params, "start");
  const length = integerParam("substring", params, "length");
  // substringWindow holds the whole convention -- SQL SUBSTR indexing and the
  // clamps -- and needs the length of the value being sliced to fix either
  // bound, so the window is resolved per value rather than hoisted out of the
  // returned fn. A window that reads nothing is the drop this step takes for a
  // degenerate bound.
  return (s) => {
    const window = substringWindow(start, length, s.length);
    if (window === undefined) return null;
    return s.slice(window.start, window.end);
  };
}

const SOUNDEX: Record<string, string> = {
  B: "1",
  F: "1",
  P: "1",
  V: "1",
  C: "2",
  G: "2",
  J: "2",
  K: "2",
  Q: "2",
  S: "2",
  X: "2",
  Z: "2",
  D: "3",
  T: "3",
  L: "4",
  M: "5",
  N: "5",
  R: "6",
};

function soundex(s: string): string {
  const upper = s.toUpperCase().replace(/[^A-Z]/g, "");
  if (!upper) return "0000";
  const first = upper[0];
  let result = first;
  let prev = SOUNDEX[first] ?? "0";
  for (
    let idx = 1;
    idx < upper.length && result.length < SOUNDEX_CODE_LENGTH;
    idx++
  ) {
    const c = upper[idx];
    if (c === "H" || c === "W") continue;
    const code = SOUNDEX[c] ?? "0";
    if (code !== "0" && code !== prev) result += code;
    prev = code;
  }
  return result.padEnd(SOUNDEX_CODE_LENGTH, "0");
}

function phoneticFactory(params: Params): PlainStandardizingFn {
  const algorithm = textParam("phonetic", params, "algorithm") ?? "soundex";
  if (algorithm === "soundex") {
    return (s) => {
      const result = soundex(s);
      return result !== "0000" ? result : null;
    };
  }
  throw new Error(`unsupported phonetic algorithm: "${algorithm}"`);
}

function padLeftFactory(params: Params): PlainStandardizingFn {
  const length = integerParam("pad_left", params, "length");
  if (length === undefined || length <= 0)
    throw new Error(`pad_left: "length" must be a positive integer`);
  // Normalize before validating the length, not after: NFC can change the
  // code-unit count (a combining mark like U+0344 -> U+0308 U+0301 expands to
  // two), and padStart treats a multi-unit fill as a cycling pattern, so the
  // one-character contract must hold on the normalized value.
  const char = (textParam("pad_left", params, "char") ?? "0").normalize("NFC");
  if (char.length !== 1)
    throw new Error(`pad_left: "char" must be exactly one character`);
  return (s) => s.padStart(length, char);
}

const FIVE_DIGIT_ZIP_PATTERN = /^\d{5}$/;

function zip3(s: string): string | null {
  return FIVE_DIGIT_ZIP_PATTERN.test(s) ? s.slice(0, 3) : null;
}

function nullIfFactory(params: Params): PlainStandardizingFn {
  // `values` first, then the single `value`: a step declaring both excludes
  // the list.
  const declaredValues = textListParam("null_if", params, "values");
  const singleValue = textParam("null_if", params, "value");
  const values =
    declaredValues ?? (singleValue !== undefined ? [singleValue] : []);
  // NFC-normalize the exclusion values so one authored in a different form
  // (e.g. NFD from a YAML file written on macOS) still matches the runtime
  // value.
  const excluded = new DistinctValues({ scanUpTo: SCAN_UP_TO_VALUES });
  for (const value of values) excluded.add(value.normalize("NFC"));
  // NFC-normalize the value before comparing (see the STANDARDIZING_FUNCTIONS
  // contract): an upstream case-fold can leave non-NFC bytes against which an
  // authored-NFC exclusion would otherwise silently miss. Return the original
  // value on a non-match so emitted bytes for already-canonical inputs are
  // untouched.
  return (s) => (excluded.indexOf(s.normalize("NFC")) !== -1 ? null : s);
}

function replaceRegexFactory(params: Params): SearchChargedStandardizingFn {
  const pattern = requiredTextParam("replace_regex", params, "pattern");
  // NFC-normalize the replacement literal so it cannot inject a non-NFC byte
  // sequence into the key (the pattern itself is matched as authored; author
  // it in NFC to match NFC runtime values).
  const replacement = (
    textParam("replace_regex", params, "replacement") ?? ""
  ).normalize("NFC");
  const re = compileLinearRegex(pattern);
  // Normalize before matching (see the STANDARDIZING_FUNCTIONS contract) so an
  // authored-NFC pattern matches a value left non-NFC by an upstream case-fold;
  // the result is derived from the normalized value, byte-identical for
  // already-canonical inputs. replaceAll is global, like the old `g` flag.
  return chargingItsSearch((s, scan) =>
    re.replaceAll(s.normalize("NFC"), replacement, scan),
  );
}

function extractRegexFactory(params: Params): SearchChargedStandardizingFn {
  const pattern = requiredTextParam("extract_regex", params, "pattern");
  const re = compileLinearRegex(pattern);
  // Match AND slice on the NFC-normalized value (see the STANDARDIZING_FUNCTIONS
  // contract): an authored-NFC pattern must match a value left non-NFC by an
  // upstream case-fold, and the returned capture must come from the same
  // normalized string -- NFC can change the code-unit count, so a capture taken
  // from the original could misalign. extractFirst returns capture substrings of
  // the string it ran against, so slicing follows the normalized value for free.
  return chargingItsSearch((s, scan) =>
    re.extractFirst(s.normalize("NFC"), scan),
  );
}

function filterRegexFactory(params: Params): SearchChargedStandardizingFn {
  const pattern = requiredTextParam("filter_regex", params, "pattern");
  const re = compileLinearRegex(pattern);
  // NFC-normalize before testing (see the STANDARDIZING_FUNCTIONS contract) so
  // an authored-NFC pattern matches a value left non-NFC by an upstream
  // case-fold; return the original value on a match so emitted bytes for
  // already-canonical inputs are untouched.
  return chargingItsSearch((s, scan) =>
    re.test(s.normalize("NFC"), scan) ? s : null,
  );
}

function splitOnFactory(params: Params): SearchChargedStandardizingFn {
  const delimiter = requiredTextParam("split_on", params, "delimiter");
  const includeOriginal =
    booleanParam("split_on", params, "includeOriginal") ?? false;
  const re = compileLinearRegex(delimiter);
  // Both decode paths refuse this first; this is the boundary for a caller
  // that builds steps without a parse.
  if (splitDelimiterMatchesEmptyString(delimiter))
    throw new UsageError(
      emptyMatchingDelimiterMessage({ readerCanEditTheDocument: false }),
    );
  return chargingItsSearch((s, scan) => {
    // Normalize before splitting (see the STANDARDIZING_FUNCTIONS contract) so
    // an authored-NFC delimiter matches a value left non-NFC by an upstream
    // case-fold. Parts (and the unsplit value) come from the normalized form,
    // like extract_regex, since the split offsets are computed on it; this is a
    // no-op for already-canonical inputs.
    const n = s.normalize("NFC");
    const parts = re.split(n, scan).filter((p) => p.length > 0);
    if (parts.length <= 1) return new Set([n]);
    return includeOriginal ? new Set([n, ...parts]) : new Set(parts);
  });
}

// Each entry here needs a matching descriptor in
// STANDARDIZATION_FUNCTION_DESCRIPTORS (its drift test fails CI without one)
// and an entry in docs/EXCHANGE_REFERENCE.md, "Available functions" (no test
// enforces that).
//
// NFC-comparison contract: a step that matches an authored value, pattern, or
// delimiter against the intermediate value must NFC-normalize that value
// first -- an upstream step can emit non-NFC bytes even from NFC input, and
// buildKeyStrings normalizes only the EMITTED key, after these mid-pipeline
// reads. The family today is null_if, filter_regex, extract_regex,
// replace_regex, split_on, and parse_date, by this property rather than the
// list. A pass-through step (null_if, filter_regex) returns the ORIGINAL
// value; a deriving step (extract_regex, replace_regex, split_on,
// parse_date) derives from the normalized value.
const STANDARDIZING_FUNCTIONS = frozenLookupTable({
  remove_non_ascii: noParamFactory(removeNonAscii),
  replace_separators_with_spaces: noParamFactory(replaceSeparatorsWithSpaces),
  squash_spaces: noParamFactory(squashSpaces),
  remove_punctuation: noParamFactory(removePunctuation),
  remove_dashes: noParamFactory(removeDashes),
  trim_whitespace: noParamFactory(trimWhitespace),
  to_upper_case: noParamFactory(toUpperCase),
  to_lower_case: noParamFactory(toLowerCase),
  remove_accents: noParamFactory(removeAccents),
  remove_affixes: noParamFactory(removeAffixes),
  substring: substringFactory,
  parse_date: parseDateFactory,
  pad_left: padLeftFactory,
  phonetic: phoneticFactory,
  zip3: (_params) => zip3,
  state_code: (_params) => usStateCode,
  usps_street_name: noParamFactory(uspsStreetName),
  gmail_address: noParamFactory(gmailAddress),
  null_if: nullIfFactory,
  replace_regex: replaceRegexFactory,
  extract_regex: extractRegexFactory,
  filter_regex: filterRegexFactory,
  split_on: splitOnFactory,
} satisfies Record<string, StandardizingFnFactory>);

// The functions above whose compiled step can return SEVERAL candidates for
// ONE input value -- CAPABILITY, separate from FAN_OUT_FUNCTION_NAMES's
// POLICY question of whether an expansion is a declared fan-out. Capability
// must stay a property of the function, not the listing: the lever that
// stands `split_on` in for an unlisted producer moves only the listing, and
// the step it compiles still expands.
//
// Hand-listed because whether a factory can return a multi-value `Set` is not
// derivable from the registry. {@link accumulationFateAtCharge}'s runtime
// safety check catches a factory added here without an entry only where the
// expansion lands before the row's crossing; one landing after a crossing
// already resolved to a drop is invisible to it.
const MULTI_VALUE_FUNCTION_NAMES: ReadonlySet<string> = new Set(["split_on"]);

/**
 * @internal exported so the drift test can hold this classification to
 * {@link FAN_OUT_FUNCTION_NAMES}: a declared fan-out producer that cannot expand
 * a value classifies a key as producing no multiplicity, which costs the drop
 * that producer's width bound specifies.
 */
export function canProduceMultipleValues(functionName: string): boolean {
  return MULTI_VALUE_FUNCTION_NAMES.has(functionName);
}

/**
 * The names of every standardization function the library recognizes,
 * including `coalesce`, which {@link compileStep} handles specially, outside
 * {@link STANDARDIZING_FUNCTIONS}. The single source of truth for "which
 * function names a step may name": {@link validateStandardizationAgainstTerms}
 * checks against it, and the web consent screen's plain-language glossary
 * asserts it covers every name here.
 * @internal
 */
export const STANDARDIZATION_FUNCTION_NAMES: readonly string[] = [
  ...Object.keys(STANDARDIZING_FUNCTIONS),
  "coalesce",
];

// --- Function descriptors ----------------------------------------------------

/**
 * The authoring-risk tier of a standardization function.
 *
 * - `standard` -- every function whose params are plain typed values.
 * - `regex` -- the raw-pattern family (`replace_regex`, `extract_regex`,
 *   `filter_regex`, `split_on`), whose param is an operator-authored regular
 *   expression. These patterns run under the linear-time engine (see
 *   @alcove/linkage-terms/linearRegex), so an unbounded pattern cannot hang on
 *   adversarial input; the tier instead marks raw-pattern inputs an editor should
 *   validate against the dialect ({@link patternRefusal}, the same check
 *   {@link regexPatternSchema} applies) and present with extra care, since a
 *   pattern still shapes which records match.
 */
type StandardizationFunctionTier = "standard" | "regex";

/**
 * A single standardization function's editor-facing descriptor: enough for a web
 * step editor to render a typed, plain-language input for it without re-encoding
 * the function's parameter shape, label, or risk tier.
 *
 * The descriptor table {@link STANDARDIZATION_FUNCTION_DESCRIPTORS} is the single
 * source of truth both expert editors (the linkage-terms transform editor and the
 * metadata/standardization editor) drive their parameterized step UIs from, kept
 * in lockstep with {@link STANDARDIZATION_FUNCTION_NAMES} -- and so with the
 * {@link STANDARDIZING_FUNCTIONS} registry it derives from -- by a parity test in
 * both directions.
 */
export interface StandardizationFunctionDescriptor {
  /**
   * The snake_case function name the pipeline dispatches on; equals the table
   * key.
   */
  name: string;
  /** Human-readable label for an editor control (e.g. "Pad left"). */
  label: string;
  /** One-line plain-language description of what the function does. */
  blurb: string;
  /** The authoring-risk tier; see {@link StandardizationFunctionTier}. */
  tier: StandardizationFunctionTier;
  /**
   * Typed Zod schema for the function's `params` object, so an editor can drive
   * form fields off `params.shape` and validate authored params.
   *
   * KEYS are camelCase, matching the runtime params each factory reads AFTER
   * {@link camelizeKeys} (e.g. `inputFormat`, `includeOriginal`), not the
   * snake_case an operator writes in YAML. A defaulted param's default is set
   * via Zod `.default(...)`, so a parse of omitted params yields the same value
   * the factory falls back to. These schemas describe well-formed editor output
   * (a value, or an omitted default); they are NOT the wire params, which the
   * wire schema types only as far as the declared param types
   * (`@alcove/linkage-terms/transformParamTypes`), count bounds, and string-length bounds in
   * `@alcove/linkage-terms/linkageTermsSchema`. The drift test pins each schema against its
   * factory so a descriptor cannot disagree with the function it describes.
   *
   * Typed `ZodObject<ZodRawShape>` rather than a per-function shape because the
   * table is homogeneous (a `Record` over one descriptor type). An editor drives
   * form fields by iterating `params.shape` at RUNTIME, where each entry is its
   * concrete Zod type (`ZodNumber`, `ZodEnum`, ...); the interface widens the
   * static shape to `ZodRawShape`, so a consumer that wants a param's static type
   * narrows the concrete schema, not this field.
   */
  params: z.ZodObject<z.ZodRawShape>;
}

/** Functions that take no params: their `params` schema accepts an empty object. */
const noParams = z.object({});

/** The string bounds every regular-expression param shares. */
const regexPatternBaseSchema = z
  .string()
  .min(1)
  .check(
    maxCodeUnits(
      MAX_TRANSFORM_PATTERN_LENGTH,
      `must not exceed ${MAX_TRANSFORM_PATTERN_LENGTH} characters`,
    ),
  );

/**
 * Why a pattern param is refused beyond its length bounds, or `undefined`. An
 * over-length source is refused without a compile: the ceiling in
 * {@link regexPatternBaseSchema} does not abort (Zod string checks are
 * non-aborting), and RE2 compile is super-linear in length, which a live
 * editor preview must never pay on the main thread.
 */
function regexParamRefusal(pattern: string): PatternRefusal | undefined {
  return pattern.length > MAX_TRANSFORM_PATTERN_LENGTH
    ? { reason: "nonconformant" }
    : patternRefusal(pattern);
}

function regexParamRefusalIssue(refusal: PatternRefusal): {
  code: "custom";
  message: string;
} {
  return {
    code: "custom",
    message:
      refusal.reason === "size"
        ? transformPatternSizeMessage(refusal.weightedSize)
        : "must be a valid regular expression in the linear-time dialect " +
          "(RE2 syntax, without backreferences, lookaround, escapes RE2 " +
          "lacks, deeply nested groups or very large repeat counts)",
  };
}

/**
 * A user-authored regular-expression param. Required, bounded in length, and
 * validated to compile under the linear-time dialect within the weighted-size
 * cap ({@link patternRefusal}, one compile for both) -- the same
 * engine and the same checks the linkage-terms gate applies, so the editor accepts
 * the patterns an exchange will execute and rejects what RE2 drops (backreferences,
 * lookaround) or what the gate would refuse as too large. See docs/spec/TRANSFORM_REGEX_DIALECT.md.
 *
 * The length cap matches {@link MAX_TRANSFORM_PATTERN_LENGTH} (the same bound the
 * linkage-terms validation gate applies to wire patterns). The refine below
 * re-checks the length and skips the compile when it is exceeded: Zod's string checks
 * do not abort, so a bare `.max` would still let `.refine` compile an oversized
 * source, and an in-dialect pattern compiles in time super-linear in its length --
 * which a live editor preview must never incur on the main thread for a
 * pathological-length paste. Stricter than the factory (which compiles any
 * length), by design, like substring's hazard rejections; the descriptor drift
 * test pins only short patterns, so this divergence does not break it.
 */
const regexPatternSchema = regexPatternBaseSchema.superRefine(
  (pattern, ctx) => {
    const refusal = regexParamRefusal(pattern);
    if (refusal !== undefined) ctx.addIssue(regexParamRefusalIssue(refusal));
  },
);

/**
 * `split_on`'s delimiter: the {@link regexPatternSchema} checks plus a refusal
 * of a delimiter matching the empty string, as both decode paths and the
 * factory do ({@link splitDelimiterMatchesEmptyString}). One refinement reads
 * {@link regexParamRefusal} once: a delimiter refused for length, dialect, or
 * size gets that issue and nothing more, and one that is not is checked for an
 * empty match. The empty delimiter is left to the minimum length.
 */
const splitDelimiterSchema = regexPatternBaseSchema.superRefine(
  (delimiter, ctx) => {
    const refusal = regexParamRefusal(delimiter);
    if (refusal !== undefined) {
      ctx.addIssue(regexParamRefusalIssue(refusal));
      return;
    }
    if (delimiter.length === 0) return;
    if (splitDelimiterMatchesEmptyString(delimiter))
      ctx.addIssue({
        code: "custom",
        message: EMPTY_MATCHING_DELIMITER_FIELD_MESSAGE,
      });
  },
);

/**
 * Editor-facing descriptor for every standardization function the library
 * recognizes -- every member of {@link STANDARDIZING_FUNCTIONS} plus `coalesce`.
 * Co-located with the registry so a new function is added beside its descriptor;
 * the parity test enforces that neither can ship without the other.
 *
 * Param schemas are pinned to their factory behavior by the drift test: each
 * accepts the well-formed param shapes its factory accepts and rejects malformed
 * ones (e.g. `pad_left` rejects a non-positive `length` and a multi-character
 * `char`, exactly as its factory throws).
 *
 * Typed with a string index signature rather than over its own function names,
 * which the sibling registries are: the web step editor and its tests read a
 * descriptor by a name held in a variable, and a name-keyed type would refuse
 * every one of those reads. The table itself carries no prototype, so a name
 * reaching only `Object.prototype` misses whatever the type admits.
 */
export const STANDARDIZATION_FUNCTION_DESCRIPTORS: Readonly<
  Record<string, StandardizationFunctionDescriptor>
> = frozenLookupTable({
  remove_non_ascii: {
    name: "remove_non_ascii",
    label: "Remove non-ASCII",
    blurb:
      "Drop every character outside the ASCII set (accented letters, emoji, symbols).",
    tier: "standard",
    params: noParams,
  },
  replace_separators_with_spaces: {
    name: "replace_separators_with_spaces",
    label: "Replace separators with spaces",
    blurb:
      "Turn hyphens, dashes, apostrophes (straight or curly), ampersands, slashes, and underscores into spaces.",
    tier: "standard",
    params: noParams,
  },
  squash_spaces: {
    name: "squash_spaces",
    label: "Turn whitespace into single spaces",
    blurb:
      "Turn every run of whitespace, including tabs, line breaks, and non-breaking spaces, into a single space.",
    tier: "standard",
    params: noParams,
  },
  remove_punctuation: {
    name: "remove_punctuation",
    label: "Remove punctuation",
    blurb:
      "Remove ASCII punctuation and symbols, keeping letters, digits, and spaces.",
    tier: "standard",
    params: noParams,
  },
  remove_dashes: {
    name: "remove_dashes",
    label: "Remove dashes",
    blurb: "Remove hyphens from the value.",
    tier: "standard",
    params: noParams,
  },
  trim_whitespace: {
    name: "trim_whitespace",
    label: "Trim whitespace",
    blurb: "Remove leading and trailing whitespace.",
    tier: "standard",
    params: noParams,
  },
  to_upper_case: {
    name: "to_upper_case",
    label: "Uppercase",
    blurb:
      "Convert the value to uppercase so values differing only in case can match.",
    tier: "standard",
    params: noParams,
  },
  to_lower_case: {
    name: "to_lower_case",
    label: "Lowercase",
    blurb:
      "Convert the value to lowercase so values differing only in case can match.",
    tier: "standard",
    params: noParams,
  },
  remove_accents: {
    name: "remove_accents",
    label: "Remove accents",
    blurb:
      "Strip accents and diacritics, keeping the base letters, and spell out letters with no accent form in ASCII (sharp s as ss, O-stroke as O).",
    tier: "standard",
    params: noParams,
  },
  remove_affixes: {
    name: "remove_affixes",
    label: "Remove titles and suffixes",
    blurb:
      "Remove name titles (Mr., Dr.) from the start and suffixes (Jr., III) from the end, keeping at least one word.",
    tier: "standard",
    params: noParams,
  },
  substring: {
    name: "substring",
    label: "Substring",
    blurb: "Keep a fixed slice of the value by start position and length.",
    tier: "standard",
    // The factory throws on a non-integer bound and drops every row for a 0
    // start, but takes a negative length, which reads a window ending that many
    // characters short of the end of the value. This schema is stricter than
    // both, by design: it refuses the hazard shapes -- a fractional position, a
    // non-positive length, a 0 start -- at parse time with a message, rather
    // than leaving the operator a step that drops every row. Positions are
    // 1-indexed, with a negative start counting from the end.
    params: z.object({
      start: z
        .number()
        .int()
        .refine((n) => n !== 0, {
          message: "start must not be 0 (positions are 1-indexed)",
        }),
      length: z.number().int().positive(),
    }),
  },
  parse_date: {
    name: "parse_date",
    label: "Parse date",
    blurb:
      "Reformat a date between token layouts (YYYY, YY, MM, DD) so different formats can match.",
    tier: "standard",
    // Format strings are bounded to non-empty and to MAX_DATE_FORMAT_LENGTH (the
    // same bound the linkage-terms gate applies to wire formats), but NOT to their
    // token content: a tokenless format is accepted, mirroring the factory, which
    // builds a regex from any string and simply matches little (yielding null)
    // rather than throwing. Requiring a YYYY/MM/DD token would reject a shape the
    // factory accepts; flagging a tokenless format is editor guidance, not
    // validation. The length cap IS enforced here (stricter than the factory,
    // by design, like regexPatternSchema): the factory expands the format into
    // a regex compiled under the linear-time engine, so an over-length format
    // pays a super-linear compile that a live editor preview must not incur on
    // the main thread -- the same vector regexPatternSchema bounds, through a
    // sibling param.
    params: z.object({
      inputFormat: z
        .string()
        .min(1)
        .check(
          maxCodeUnits(
            MAX_DATE_FORMAT_LENGTH,
            `must not exceed ${MAX_DATE_FORMAT_LENGTH} characters`,
          ),
        )
        .default(DEFAULT_DATE_INPUT_FORMAT),
      outputFormat: z
        .string()
        .min(1)
        .check(
          maxCodeUnits(
            MAX_DATE_FORMAT_LENGTH,
            `must not exceed ${MAX_DATE_FORMAT_LENGTH} characters`,
          ),
        )
        .default("YYYYMMDD"),
    }),
  },
  pad_left: {
    name: "pad_left",
    label: "Pad left",
    blurb: "Left-pad the value with a fill character up to a target length.",
    tier: "standard",
    params: z.object({
      length: z.number().int().positive(),
      // Exactly one character after NFC normalization, mirroring the factory's
      // own check (a multi-unit fill corrupts padStart's cycling).
      char: z
        .string()
        .refine((c) => c.normalize("NFC").length === 1, {
          message: "char must be exactly one character",
        })
        .default("0"),
    }),
  },
  phonetic: {
    name: "phonetic",
    label: "Phonetic encoding",
    blurb:
      "Replace the value with a sound-alike phonetic code so names that sound alike can match; drops a value with no letters.",
    tier: "standard",
    // Only soundex is implemented; the factory throws on any other algorithm, so
    // the schema admits only what the factory accepts.
    params: z.object({
      algorithm: z.enum(["soundex"]).default("soundex"),
    }),
  },
  zip3: {
    name: "zip3",
    label: "First 3 ZIP digits",
    blurb:
      "Keep the first three digits of a five-digit ZIP code; drop any other value.",
    tier: "standard",
    params: noParams,
  },
  state_code: {
    name: "state_code",
    label: "State code",
    blurb:
      "Replace a US state, DC, or territory name with its two-letter postal abbreviation, keeping an abbreviation as it is; drop any other value.",
    tier: "standard",
    params: noParams,
  },
  usps_street_name: {
    name: "usps_street_name",
    label: "USPS street name",
    blurb:
      "Write a street name's suffix and directionals in their USPS forms by position, abbreviating or spelling each out (MAIN STREET NORTH to MAIN ST N, N AVE to NORTH AVE), keeping the other words.",
    tier: "standard",
    params: noParams,
  },
  gmail_address: {
    name: "gmail_address",
    label: "Gmail address",
    blurb:
      "For a gmail.com or googlemail.com address, remove dots and a plus tag before the @ and write the domain as gmail.com (Jane.Doe+news@googlemail.com to JaneDoe@gmail.com); keep any other address as it is.",
    tier: "standard",
    params: noParams,
  },
  null_if: {
    name: "null_if",
    label: "Drop these values",
    blurb: "Drop the value when it matches one of the listed values.",
    tier: "standard",
    // Either a single `value` or a list of `values`; the factory reads `values`
    // first and falls back to `value`, treating neither as an empty exclusion
    // list, so both are optional.
    params: z.object({
      value: z.string().optional(),
      values: z.array(z.string()).optional(),
    }),
  },
  replace_regex: {
    name: "replace_regex",
    label: "Replace (regex)",
    blurb: "Replace every regular-expression match with a replacement string.",
    tier: "regex",
    params: z.object({
      pattern: regexPatternSchema,
      replacement: z.string().default(""),
    }),
  },
  extract_regex: {
    name: "extract_regex",
    label: "Extract (regex)",
    blurb:
      "Keep the first regular-expression capture group, or the whole match if the pattern has none; drop the value on no match or an empty result.",
    tier: "regex",
    params: z.object({
      pattern: regexPatternSchema,
    }),
  },
  filter_regex: {
    name: "filter_regex",
    label: "Filter (regex)",
    blurb: "Drop the value unless it matches the regular expression.",
    tier: "regex",
    params: z.object({
      pattern: regexPatternSchema,
    }),
  },
  split_on: {
    name: "split_on",
    label: "Split on",
    blurb:
      "Split the value on a regular-expression delimiter into several match candidates.",
    tier: "regex",
    params: z.object({
      delimiter: splitDelimiterSchema,
      includeOriginal: z.boolean().default(false),
    }),
  },
  coalesce: {
    name: "coalesce",
    label: "Coalesce",
    blurb:
      "Substitute a fallback value where an earlier rule left the value empty, which can create matches that would not otherwise occur.",
    tier: "standard",
    params: z.object({
      default: z.string().optional(),
    }),
  },
} satisfies Record<string, StandardizationFunctionDescriptor>);

// --- Step compilation --------------------------------------------------------

/**
 * `isListedFanOutFunction` records whether this step's function is one of the
 * declared fan-out producers (FAN_OUT_FUNCTION_NAMES) and
 * `canProduceMultipleValues` whether it can expand one value at all, both
 * captured at compile time because the compiled closure no longer keeps its
 * name. Together they are what lets a key say which producers its steps can
 * expand it with BEFORE any of them runs, which the width bound binds on
 * (buildKeyStrings).
 *
 * @internal run by the probe pipelines in `linkageSatisfiability.ts`.
 */
export type CompiledStep =
  | {
      kind: "fn";
      fn: StandardizingFn;
      isListedFanOutFunction: boolean;
      canProduceMultipleValues: boolean;
    }
  | { kind: "coalesce"; default: string | undefined };

function compileStep(step: {
  function: string;
  params?: Params;
}): CompiledStep {
  const params = step.params ?? {};
  if (step.function === "coalesce") {
    // NFC-normalize the literal default so coalesce cannot substitute a non-NFC
    // value into the key (it replaces the whole value, often as the last step).
    const declaredDefault = textParam("coalesce", params, "default");
    return {
      kind: "coalesce",
      default: declaredDefault?.normalize("NFC"),
    };
  }
  // The table's own read path: a name that reaches only Object.prototype
  // (`constructor`, `toString`) answers undefined rather than an inherited
  // member, which would compile to a non-callable step and throw at the first
  // row instead of taking the refusal below.
  const factory = frozenLookupTableEntry(
    STANDARDIZING_FUNCTIONS,
    step.function,
  );
  // On the element-transform path the name is partner-authored free text -- the
  // wire schema types `function` as a bounded string, not as one of the names
  // this build knows -- so it is narrowed rather than echoed, as the magnitude
  // refusals narrow theirs.
  if (!factory)
    throw new UnknownStandardizationFunctionError(
      `unknown standardization function: ${transformFunctionLabel(step.function)}`,
    );
  return {
    kind: "fn",
    fn: factory(params),
    isListedFanOutFunction: isListedFanOutFunction(step.function),
    canProduceMultipleValues: canProduceMultipleValues(step.function),
  };
}

/**
 * Compile a whole declared pipeline, step by step.
 *
 * @internal run by the probe pipelines in `linkageSatisfiability.ts`.
 */
export function compileSteps(
  steps: Array<{ function: string; params?: Params }>,
): CompiledStep[] {
  return steps.map(compileStep);
}

/**
 * The label of the first step in `steps` whose compile throws, or `undefined`
 * when every step compiles. A pipeline is compiled once, before the first row is
 * read, so a step the factory refuses -- a `pad_left` with no `length`, a
 * multi-character fill, a `phonetic` naming an algorithm this build does not
 * implement, a function name it does not recognize -- aborts the run before it
 * matches anything.
 *
 * Total over what a compile throws, by class as well as by cause: the question
 * asked is whether compiling this step throws, and the answer must not depend on
 * which error the factory chose. Each step is compiled ALONE, which asks the same
 * question the pipeline compile does -- {@link compileStep} reads one step and
 * holds no state across the list -- and is what lets the offending step be named.
 *
 * The name is narrowed to a literal this build recognizes before it is returned,
 * so an element transform's partner-authored `function` never reaches a message
 * through it.
 *
 * Answered out of the memo the run itself reads
 * ({@link compiledElementTransforms}): a compile is the expensive part of the
 * question -- a partner-authored pattern compiles under the linear-time
 * engine -- so a second pass over the same step array pays nothing, and the run
 * reuses what this compiled. The memo is keyed on the array's identity, so a
 * document rebuilt from its source is a fresh compile.
 *
 * What this compiles is held in `pending` rather than written to the memo, and
 * the caller commits it ({@link commitCompiledTransforms}) once its whole walk
 * has finished. A walk that refuses part way -- the caller bounds its own cost
 * in wall-clock time -- must leave the memo as it found it, or the next walk
 * over the same arrays would resume where this one stopped and admit, unedited,
 * a document this one refused.
 *
 * Read by `assertTransformsCompile` in `linkageSatisfiability.ts`.
 */
export function uncompilableStepLabel(
  steps: TransformStep[] | undefined,
  pending: PendingCompiledTransforms,
): string | undefined {
  if (steps === undefined || steps.length === 0) return undefined;
  if (compiledElementTransforms.has(steps) || pending.has(steps))
    return undefined;
  const compiled: CompiledStep[] = [];
  for (const step of steps) {
    try {
      compiled.push(compileStep(step));
    } catch {
      return transformFunctionLabel(step.function);
    }
  }
  pending.set(steps, compiled);
  return undefined;
}

/**
 * The steps one walk of {@link uncompilableStepLabel} has compiled and not yet
 * committed to the memo, keyed by the step array's identity as the memo is.
 *
 * @internal held by `assertTransformsCompile` in `linkageSatisfiability.ts`.
 */
export type PendingCompiledTransforms = Map<TransformStep[], CompiledStep[]>;

/**
 * Whether `steps` already has compiled steps in the memo the run reads.
 *
 * @internal pins where the compile walk commits, in
 * `linkageSatisfiability.test.ts`: a refused walk must leave the memo as it
 * found it, which nothing else observes.
 */
export function hasMemoizedCompiledSteps(steps: TransformStep[]): boolean {
  return compiledElementTransforms.has(steps);
}

/**
 * Move a completed walk's compiled steps into the memo the run reads, so the
 * run pays for them once between them. Called only where the walk finished:
 * a refused document leaves its buffer to be dropped, so no later walk resumes
 * past what this one paid for. What makes a refusal repeatable is the step
 * count bound instead, since the engine's pattern cache is process-global.
 *
 * @internal called by `assertTransformsCompile` in `linkageSatisfiability.ts`.
 */
export function commitCompiledTransforms(
  pending: PendingCompiledTransforms,
): void {
  for (const [steps, compiled] of pending)
    compiledElementTransforms.set(steps, compiled);
}

/**
 * The message both compile refusals hold, raised by `assertTransformsCompile`
 * where terms are authored, minted, accepted, or changed by a terms update,
 * before this party agrees to them. `label` is a {@link transformFunctionLabel},
 * which narrows the function name to a fixed literal, so no partner free text
 * reaches the message; the offending parameter is not named, since its name
 * and value are partner-controlled on the element-transform half. The two
 * refusals share the wording and differ only in error class, by whose content
 * the fault is (see `assertTransformsCompile`).
 *
 * The remedy is the author's own -- correct the parameters or remove the step --
 * because the terms are not yet agreed. The run, where they are, words its own
 * refusals (`runStepCompileRefusalMessage`, `runUnknownStepFunctionMessage`).
 *
 * @internal composed by `assertTransformsCompile` in `linkageSatisfiability.ts`.
 */
export function stepCompileRefusalMessage(label: string): string {
  return (
    "a transform step cannot be built from the parameters it declares " +
    `(${label}). Correct that step's parameters, or remove the step.`
  );
}

// The run's refusals for an element transform step that does not compile.
// The terms are agreed by then and may be the partner's, so the remedy goes to
// whoever wrote them; `label` is a transformFunctionLabel, as above.
function runStepCompileRefusalMessage(label: string): string {
  return (
    "a transform step in the agreed terms cannot be built from the parameters " +
    `it declares (${label}). Whoever wrote the terms must correct that step's ` +
    "parameters or remove the step, which changes the agreed terms."
  );
}

function runUnknownStepFunctionMessage(label: string): string {
  return (
    "a transform step in the agreed terms cannot run on this version of " +
    `Alcove (${label}). Update Alcove, or ask whoever wrote the terms to ` +
    "remove the step."
  );
}

/**
 * The message the compile check holds for a document declaring more transform
 * steps than it checks. Both values are counts -- what the document declares and
 * the build's own limit -- so no partner text reaches it, and both are stated
 * because the remedy is to get from the one to the other.
 *
 * @internal composed by `assertTransformsCompile` in `linkageSatisfiability.ts`.
 */
export function stepCountRefusalMessage(
  declaredSteps: number,
  maxSteps: number,
): string {
  return (
    "these transforms declare more steps than one set of terms may hold: " +
    `${declaredSteps} steps, against a limit of ${maxSteps}. Reduce the ` +
    "number of linkage keys, key elements, or transform steps they declare."
  );
}

/**
 * The message the compile check holds when its wall-clock budget runs out
 * before every step has been compiled -- the fail-closed half of
 * `assertTransformsCompile`, whose budget is the value interpolated here. The
 * terms are refused rather than admitted unchecked, so the remedy is a smaller
 * document; no step is named, because none was found at fault. The count limit
 * above is what an author acts on; this fires only for a document under that
 * limit whose steps are individually expensive.
 *
 * @internal composed by `assertTransformsCompile` in `linkageSatisfiability.ts`.
 */
export function stepCompileBudgetRefusalMessage(budgetMs: number): string {
  return (
    "checking that every transform step can be built did not finish within " +
    `the ${budgetMs} ms allowed. Reduce the number of linkage keys, key ` +
    "elements, or transform steps they declare."
  );
}

/**
 * Where a compiled pipeline can realize multiplicity: through a step that is a
 * declared fan-out producer, through one that is not, or neither.
 *
 * Read from the compiled steps rather than from a realized row, so a key's fate
 * at the accumulating bound is settled before any of its elements runs
 * ({@link keyAccumulationFate}).
 */
interface MultiplicitySources {
  readonly listed: boolean;
  readonly unlisted: boolean;
}

function pipelineMultiplicitySources(
  steps: ReadonlyArray<CompiledStep>,
): MultiplicitySources {
  let listed = false;
  let unlisted = false;
  for (const step of steps) {
    if (step.kind !== "fn" || !step.canProduceMultipleValues) continue;
    if (step.isListedFanOutFunction) listed = true;
    else unlisted = true;
  }
  return { listed, unlisted };
}

// --- Step execution ----------------------------------------------------------

/**
 * Where a realization's multiplicity came from, threaded out of the pipeline so
 * {@link buildKeyStrings} can bind the width bound's drop to the declared
 * producers alone (docs/spec/FAN_OUT_MATCHING.md, Fan-out matching, whose every rule
 * binds `split_on` and it alone).
 *
 * It is an observation of the steps that have already run, so it is what the
 * ASSEMBLED limbs read -- they run once every element exists -- and it is the
 * fail-closed safety check the accumulating bound reads beside its own pre-run
 * classification ({@link accumulationFateAtCharge}).
 */
interface FanOutProvenance {
  /**
   * Set once any step whose function is NOT in {@link FAN_OUT_FUNCTION_NAMES}
   * has expanded one value into several candidates.
   */
  fromUnlistedFunction: boolean;
}

// A step that returns several candidates for ONE input value is the producer of
// that multiplicity, so an unlisted producer is recorded where it expands. The
// count is read per input value rather than across the whole set because that is
// what separates producing multiplicity from merely passing it along: a later
// step run element-wise over an already-expanded set returns one candidate per
// value and produces none of it.
function noteFanOutProducer(
  result: FieldValue,
  isListedFanOutFunction: boolean,
  provenance: FanOutProvenance | undefined,
): void {
  if (provenance === undefined || isListedFanOutFunction) return;
  if (result instanceof Set && result.size > 1)
    provenance.fromUnlistedFunction = true;
}

// The characters an element's candidate list retains, the footing both the
// accumulating charge and the assembled projection measure an element on.
function totalCandidateCharacters(values: readonly string[]): number {
  return values.reduce((total, value) => total + value.length, 0);
}

// Add one candidate to a step's accumulating output and report the characters it
// RETAINED: a duplicate the set collapses retains nothing, so it is not charged
// to the accumulation bound.
function addCandidate(
  out: { readonly size: number; add(candidate: string): unknown },
  candidate: string,
): number {
  const size = out.size;
  out.add(candidate);
  return out.size > size ? candidate.length : 0;
}

/**
 * `coalesce` is the only function that operates on null (or an empty array
 * produced by prior null-filtering). All other functions null-propagate.
 *
 * `site` is supplied on the partner-authored element-transform path alone: the
 * magnitude bound below is the one the agreed terms make necessary, and the
 * operator's own standardization pipeline -- its config and its data both local
 * -- runs without it (docs/notes/bound-transformed-value.md). `work` is the
 * budget on what the partner's steps may SPEND, charged wherever this runs one
 * of them: the probe pipelines open a meter of their own. `stepAt` locates the
 * step on the element-transform path, so a crossing inside its search names it.
 *
 * @internal run by the probe pipelines in `linkageSatisfiability.ts`.
 */
export function applyStep(
  current: FieldValue,
  step: CompiledStep,
  provenance?: FanOutProvenance,
  site?: CandidateAccumulationSite,
  work?: TransformWorkMeter,
  stepAt?: TransformStepLocation,
): FieldValue {
  if (step.kind === "coalesce") {
    if (current === null || (current instanceof Set && current.size === 0)) {
      const substituted = step.default ?? null;
      // A pass-through costs nothing to charge for: `coalesce` reads whether the
      // value is there, not what it holds, and returns the same object. Only the
      // default it substitutes is produced work.
      chargeTransformWork(
        work,
        producedCodeUnits(substituted),
        site,
        provenance,
      );
      return substituted;
    }
    return current;
  }

  if (current === null) return null;

  if (current instanceof Set) {
    const out = new Set<string>();
    // The row's magnitude invariant, enforced as the candidates are allocated
    // rather than once they all exist: a step runs element-wise over an expanded
    // set, so it allocates one output per candidate, and the per-value ceiling
    // (applyElementTransform) reads the finished set -- by which point a set N
    // times the ceiling has already been built. Charging each candidate as it
    // lands holds the accumulated set to the same total the assembled key
    // strings hold, plus the one candidate being produced when the total
    // crosses.
    let accumulated = 0;
    for (const v of current) {
      // The read is charged before the step runs, so a row out of budget stops
      // here rather than after one more invocation.
      chargeTransformWork(work, v.length, site, provenance);
      const r = runStandardizingFn(step.fn, v, work, site, provenance, stepAt);
      // Noted before the produced units are charged, so a crossing decided on
      // this invocation reads the provenance this invocation established, as
      // the accumulating charge below does.
      noteFanOutProducer(r, step.isListedFanOutFunction, provenance);
      chargeTransformWork(work, producedCodeUnits(r), site, provenance);
      if (r === null) continue;
      if (r instanceof Set) {
        for (const sv of r) accumulated += addCandidate(out, sv);
      } else {
        accumulated += addCandidate(out, r);
      }
      if (
        site !== undefined &&
        accumulated > MAX_ASSEMBLED_KEY_LENGTH_PER_ROW
      ) {
        // The key's own fate, decided before any of its elements ran, so which
        // step happens to be charging the crossing does not move it.
        if (
          accumulationFateAtCharge(
            site.fate,
            provenance?.fromUnlistedFunction === true,
          ) === "drop"
        )
          throw new AccumulatedCandidatesDrop(accumulated);
        throw accumulatedCandidatesTooLongRefusal(site, accumulated);
      }
    }
    return out.size === 0 ? null : out;
  }

  chargeTransformWork(work, current.length, site, provenance);
  const result = runStandardizingFn(
    step.fn,
    current,
    work,
    site,
    provenance,
    stepAt,
  );
  noteFanOutProducer(result, step.isListedFanOutFunction, provenance);
  chargeTransformWork(work, producedCodeUnits(result), site, provenance);
  return result;
}

// --- Pipeline ----------------------------------------------------------------

/**
 * Run a pipeline already compiled with {@link compileSteps}: {@link runPipeline}
 * without the per-call compile, for a caller applying one pipeline to many
 * values.
 */
export function runCompiledPipeline(
  input: string,
  steps: CompiledStep[],
  provenance?: FanOutProvenance,
): FieldValue {
  // Unicode NFC normalization is the unconditional first transform of every
  // standardized field. The cleaned string becomes the PSI set element verbatim,
  // so two parties holding the same logical value in different normalization
  // forms (precomposed NFC vs decomposed NFD -- the common macOS-filesystem vs
  // Windows/most-DB split) would otherwise emit different bytes and the same
  // person would silently fail to match. It runs here, before any step and for
  // every pipeline -- including the identity (no-steps) passthrough and custom
  // pipelines that never strip to ASCII -- rather than being gated on a
  // remove_accents step that is not guaranteed to run.
  let current: FieldValue = input.normalize("NFC");
  for (const step of steps) {
    current = applyStep(current, step, provenance);
  }
  return current;
}

/**
 * Apply a sequence of cleaning steps to a raw string value.
 *
 * Returns `null` if any step filters the value out, `Set<string>` if a fan-out
 * step (e.g. `split_on`) was applied, or a plain `string` otherwise.
 *
 * The input is normalized to NFC before the first step, but the returned value
 * is not guaranteed NFC: a step such as `to_upper_case` can leave non-NFC bytes,
 * and the canonical-key NFC guarantee is applied downstream by
 * {@link buildKeyStrings}, not here. A direct caller that needs a canonical
 * string must normalize the result itself.
 */
export function runPipeline(
  input: string,
  steps: Array<{ function: string; params?: Params }>,
): FieldValue {
  return runCompiledPipeline(input, compileSteps(steps));
}

// Convert a pipeline result to a value set. An empty array means the record
// has no valid value for this field and is excluded from the linkage protocol.
function toValueSet(result: FieldValue): string[] {
  if (result === null) return [];
  if (result instanceof Set) return [...result];
  return [result];
}

// --- Standardized field ------------------------------------------------------

// One row's standardized values plus the provenance of any multiplicity among
// them, cached together because the pipeline produces both in one pass.
interface RealizedFieldValues {
  readonly values: string[];
  readonly fanOutFromUnlistedFunction: boolean;
}

// What a row's cleaning gave: not yet read, no value, one value, or several.
// The provenance flag is set beside any of the last three.
const UNREAD = 0;
const NO_VALUE = 1;
const ONE_VALUE = 2;
const SEVERAL_VALUES = 3;
const FROM_UNLISTED_FUNCTION = 4;

// Each row's realization once it is computed, held as bytes: one string a row,
// and none for a row with no value. Several values are one string, their lengths
// and then the values end to end: "3,2:abcde" is "abc" and "de".
class RealizationCache {
  private readonly rowCount: number;
  private states: Uint8Array | undefined;
  private readonly packed = new PackedStrings();

  constructor(rowCount: number) {
    this.rowCount = rowCount;
  }

  get(index: number): RealizedFieldValues | undefined {
    const state = this.states?.[index] ?? UNREAD;
    if (state === UNREAD) return undefined;
    const fanOutFromUnlistedFunction = (state & FROM_UNLISTED_FUNCTION) !== 0;
    const kind = state & ~FROM_UNLISTED_FUNCTION;
    if (kind === NO_VALUE) return { values: [], fanOutFromUnlistedFunction };
    const packed = this.packed.get(index)!;
    return {
      values: kind === ONE_VALUE ? [packed] : separateValues(packed),
      fanOutFromUnlistedFunction,
    };
  }

  set(index: number, realized: RealizedFieldValues): void {
    this.states ??= new Uint8Array(this.rowCount);
    const { values, fanOutFromUnlistedFunction } = realized;
    let kind = NO_VALUE;
    if (values.length === 1) {
      kind = ONE_VALUE;
      this.packed.set(index, values[0]);
    } else if (values.length > 1) {
      kind = SEVERAL_VALUES;
      const lengths = values.map((value) => value.length).join(",");
      this.packed.set(index, `${lengths}:${values.join("")}`);
    }
    this.states[index] =
      kind | (fanOutFromUnlistedFunction ? FROM_UNLISTED_FUNCTION : 0);
  }
}

function separateValues(packed: string): string[] {
  const colon = packed.indexOf(":");
  const values: string[] = [];
  let at = colon + 1;
  for (const length of packed.slice(0, colon).split(",")) {
    const end = at + Number(length);
    values.push(packed.slice(at, end));
    at = end;
  }
  return values;
}

// The no-value realization. Built fresh per call rather than shared, because
// `values` is handed to callers as a mutable array.
function noRealizedValues(): RealizedFieldValues {
  return { values: [], fanOutFromUnlistedFunction: false };
}

interface SharedValueScreen {
  readonly maxPeople: number;
  readonly personFields: ReadonlyArray<StandardizedField>;
}

// Both lists NFC-normalized, as a null_if step normalizes its values.
interface LastNameRule {
  readonly values: ReadonlySet<string>;
  readonly lastNames: ReadonlySet<string>;
  readonly lastNameField: StandardizedField;
}

/**
 * A lazily-evaluated, cached mapping from a raw dataset row index to the set
 * of standardized string values for one linkage field.
 *
 * An empty array indicates that the record has no valid value for this field and
 * is excluded from any linkage key that references it. More than one value is a
 * fan-out: {@link buildKeyStrings} crosses every value into the key's candidate
 * set, which the single-pass strategy matches on and every other one refuses
 * (see {@link assertFanOutImplemented}).
 */
export class StandardizedField {
  readonly name: string;

  /** The input column this field cleans, the only one it reads. */
  readonly inputColumn: string;

  /**
   * Which producers this field's pipeline can realize several values for one row
   * with, read from its compiled steps.
   *
   * A raw cell is one string, so every value a row realizes beyond the first
   * comes from a step here -- which is what lets {@link buildKeyStrings} settle
   * a key's fate at the accumulating bound before it reads a single row.
   */
  readonly multiplicitySources: MultiplicitySources;

  private readonly compiledSteps: CompiledStep[];
  private readonly rawRows: CSVRows;
  private readonly cache: RealizationCache;
  private sharedValueScreen: SharedValueScreen | undefined;
  private sharedValuesDropped: DroppedSharedValues | undefined;
  private followedScreens: ReadonlyArray<StandardizedField> = [];
  private lastNameRule: LastNameRule | undefined;

  constructor(
    name: string,
    inputColumn: string,
    steps: StandardizationStep[],
    rawRows: CSVRows,
  ) {
    this.name = name;
    this.inputColumn = inputColumn;
    this.compiledSteps = compileSteps(steps);
    this.multiplicitySources = pipelineMultiplicitySources(this.compiledSteps);
    this.rawRows = rawRows;
    this.cache = new RealizationCache(rawRows.length);
  }

  /**
   * Standardize a SINGLE row's value for this field, using the pipeline compiled
   * once in the constructor and consulting no cache. An empty array signals the
   * record has no valid value for this field.
   *
   * This is the compile-once, feed-a-row entry point a STREAMING consumer uses:
   * it can construct the field once (paying the pipeline compile a single time)
   * over an empty backing row set and then hand rows in as they arrive, retaining
   * none -- the server-side coverage sweep over a CLI-scale mounted file does
   * exactly this. {@link get} is the cached, by-index counterpart for a consumer
   * that holds the whole row set in memory; both run the same compiled pipeline,
   * so the two drivers cannot diverge.
   */
  evaluateRow(row: CSVRow): string[] {
    return this.evaluateCell(this.rawCell(row));
  }

  /** {@link evaluateRow} over the row's cell in {@link inputColumn}. */
  evaluateCell(cell: string | undefined): string[] {
    return this.realizeCell(cell).values;
  }

  /** The cell of `row` that {@link evaluateRow} cleans, and all it reads. */
  rawCell(row: CSVRow): string | undefined {
    return readRowColumn(row, this.inputColumn);
  }

  /**
   * Return the standardized values for the row at `index`.
   *
   * The result is computed on first access and cached for subsequent calls.
   * An empty array signals that the record has no valid value for this field.
   * A value the field's shared-value screen drops ({@link screenSharedValues})
   * or its last-name rule drops ({@link dropBesideLastNames}) is left out, and
   * a row whose value a followed screen drops ({@link followSharedValueScreens})
   * has none; {@link evaluateRow} reads one row and applies none of these.
   */
  get(index: number): string[] {
    const values = this.withoutLastNameRuleValues(
      index,
      this.realize(index).values,
    );
    if (values.length === 0) return values;
    if (this.followedScreens.some((source) => source.dropsSharedValueAt(index)))
      return [];
    const screen = this.sharedValueScreen;
    if (screen === undefined) return values;
    const dropped = this.screenedValues(screen);
    if (dropped.none) return values;
    return values.some((value) => dropped.has(value))
      ? values.filter((value) => !dropped.has(value))
      : values;
  }

  /**
   * Whether this field's shared-value screen drops a value of the row at
   * `index`. False for a field with no screen.
   */
  dropsSharedValueAt(index: number): boolean {
    const screen = this.sharedValueScreen;
    if (screen === undefined) return false;
    const values = this.realize(index).values;
    if (values.length === 0) return false;
    const dropped = this.screenedValues(screen);
    return !dropped.none && values.some((value) => dropped.has(value));
  }

  /**
   * Leave a row no values of this field where the shared-value screen of one
   * of `sources` drops a value of that row
   * ({@link dropsSharedValueAt}; docs/spec/DEFAULT_STANDARDIZATION.md,
   * Shared-value screens).
   */
  followSharedValueScreens(sources: ReadonlyArray<StandardizedField>): void {
    this.followedScreens = sources;
  }

  /**
   * Drop a value of this field listed in `rule.values` from every row whose
   * value of `lastNameField` is listed in `rule.lastNames`
   * (docs/spec/DEFAULT_STANDARDIZATION.md, First name beside a listed last
   * name).
   */
  dropBesideLastNames(
    rule: NullIfLastName,
    lastNameField: StandardizedField,
  ): void {
    this.lastNameRule = {
      values: new Set(rule.values.map((value) => value.normalize("NFC"))),
      lastNames: new Set(rule.lastNames.map((name) => name.normalize("NFC"))),
      lastNameField,
    };
  }

  private withoutLastNameRuleValues(index: number, values: string[]): string[] {
    const rule = this.lastNameRule;
    if (rule === undefined) return values;
    const listed = (value: string) => rule.values.has(value.normalize("NFC"));
    if (!values.some(listed)) return values;
    const besideListedLastName = rule.lastNameField
      .realize(index)
      .values.some((name) => rule.lastNames.has(name.normalize("NFC")));
    return besideListedLastName
      ? values.filter((value) => !listed(value))
      : values;
  }

  /**
   * Drop from every row a value of this field that more than `maxPeople`
   * distinct people in the row set hold, a person being the row's values of
   * `personFields` (docs/spec/DEFAULT_STANDARDIZATION.md, Shared-value
   * screens). Counted over the whole row set on the first {@link get}.
   */
  screenSharedValues(
    maxPeople: number,
    personFields: ReadonlyArray<StandardizedField>,
  ): void {
    this.sharedValueScreen = { maxPeople, personFields };
    this.sharedValuesDropped = undefined;
  }

  private screenedValues({
    maxPeople,
    personFields,
  }: SharedValueScreen): DroppedSharedValues {
    if (this.sharedValuesDropped !== undefined) return this.sharedValuesDropped;
    this.sharedValuesDropped = droppedSharedValues(
      maxPeople,
      this.rawRows.length,
      (index) => this.realize(index).values,
      (index) => personFields.map((field) => field.personComponent(index)),
    );
    return this.sharedValuesDropped;
  }

  // This field's values for one row as one component of a person, before any
  // shared-value screen, or undefined when the row has none.
  private personComponent(index: number): PersonComponent {
    const values = this.realize(index).values;
    if (values.length <= 1) return values[0];
    return [...values].sort();
  }

  /**
   * Whether the row at `index` realized several values through a standardizing
   * function OUTSIDE {@link FAN_OUT_FUNCTION_NAMES}.
   *
   * The width bound's drop is normative for the declared fan-out producers alone
   * (docs/spec/FAN_OUT_MATCHING.md, Fan-out matching), so {@link buildKeyStrings} reads
   * this to keep multiplicity from any other producer fail-closed: passed
   * through to the strategy that refuses it rather than dropped.
   */
  fanOutFromUnlistedFunction(index: number): boolean {
    return this.realize(index).fanOutFromUnlistedFunction;
  }

  private realizeCell(raw: string | undefined): RealizedFieldValues {
    if (raw === undefined) return noRealizedValues();
    const provenance: FanOutProvenance = { fromUnlistedFunction: false };
    const result = runCompiledPipeline(raw, this.compiledSteps, provenance);
    return {
      values: toValueSet(result),
      fanOutFromUnlistedFunction: provenance.fromUnlistedFunction,
    };
  }

  private realize(index: number): RealizedFieldValues {
    const cached = this.cache.get(index);
    if (cached !== undefined) return cached;

    const realized = this.realizeCell(
      rowCell(this.rawRows, index, this.inputColumn),
    );
    this.cache.set(index, realized);
    return realized;
  }
}

// --- Standardized dataset ----------------------------------------------------

/**
 * A collection of {@link StandardizedField}s that bridge between a raw dataset
 * and the linkage fields required by linkage keys. Each field is lazily
 * evaluated per row index and cached.
 */
export class StandardizedDataset {
  /**
   * Whether a linkage field one of `linkageKeys`'s elements READS is cleaned by a
   * pipeline declaring a fan-out producer -- the local authoring surface the
   * partner cannot see.
   *
   * Scoped to the fields those keys' elements read because they are the only
   * fields whose values a key is built from, so a fan-out on any other field --
   * a key condition's field among them -- widens no key's candidate set and
   * declares nothing. It is what {@link localFanOutFactor} multiplies this
   * party's DECLARED RECORD COUNT by, and what widens the per-key bound the row
   * builder holds a record's candidate set to.
   */
  readonly declaresFanOut: boolean;

  private readonly fieldMap: ReadonlyMap<string, StandardizedField>;
  private readonly fillerMarkedFields: ReadonlySet<string>;

  /**
   * @param fields - The standardized fields this dataset serves.
   * @param linkageKeys - The linkage keys the dataset will be read for, which
   *   scope {@link declaresFanOut}.
   * @param fillerMarkedFields - The `date_of_birth` fields, whose filler values
   *   {@link keyValues} leaves out.
   */
  constructor(
    fields: StandardizedField[],
    linkageKeys: ReadonlyArray<LinkageKey>,
    fillerMarkedFields: ReadonlySet<string> = new Set(),
  ) {
    this.fieldMap = new Map(fields.map((f) => [f.name, f]));
    this.fillerMarkedFields = fillerMarkedFields;
    const elementFields = new Set(
      linkageKeys.flatMap((key) => key.elements.map((e) => e.field)),
    );
    this.declaresFanOut = fields.some(
      (field) =>
        field.multiplicitySources.listed && elementFields.has(field.name),
    );
  }

  /**
   * The values a key reads for field `name` at row `index`: the field's values
   * ({@link StandardizedField.get}) less a filler date of birth
   * ({@link isFillerDateOfBirth}), which the field keeps and no key reads.
   * Empty where the dataset has no such field.
   */
  keyValues(name: string, index: number): string[] {
    const field = this.fieldMap.get(name);
    if (field === undefined) return [];
    const values = field.get(index);
    if (!this.fillerMarkedFields.has(name)) return values;
    return values.some(isFillerDateOfBirth)
      ? values.filter((value) => !isFillerDateOfBirth(value))
      : values;
  }

  /**
   * This dataset with the fields in `names` as `other` serves them, for
   * `linkageKeys`. Both are built over the same rows and terms.
   */
  withFieldsFrom(
    other: StandardizedDataset,
    names: ReadonlySet<string>,
    linkageKeys: ReadonlyArray<LinkageKey>,
  ): StandardizedDataset {
    return new StandardizedDataset(
      [
        ...[...this.fieldMap.values()].filter(({ name }) => !names.has(name)),
        ...[...other.fieldMap.values()].filter(({ name }) => names.has(name)),
      ],
      linkageKeys,
      this.fillerMarkedFields,
    );
  }

  /** Names of the linkage fields this dataset provides. */
  get fieldNames(): ReadonlySet<string> {
    return new Set(this.fieldMap.keys());
  }

  /**
   * Return the {@link StandardizedField} for `name`, or `undefined` if absent.
   */
  getField(name: string): StandardizedField | undefined {
    return this.fieldMap.get(name);
  }
}

// --- Column resolution -------------------------------------------------------

/**
 * How one declared linkage field resolves to an input column -- the single
 * binding the dataset builder and the satisfiability checker both consume, so
 * the two cannot encode the resolution rules independently and drift (the
 * detector-vs-runtime divergence class). Produced by {@link resolveFieldColumns}.
 *
 * @internal The return shape of an internal resolution primitive; exported only
 * because it is {@link resolveFieldColumns}'s return type, not as a supported
 * entry point.
 */
interface FieldColumnResolution {
  /**
   * The input column the field binds to, regardless of whether that column is
   * present in the data, or `undefined` when no column resolves the field. The
   * builder reads rows from this column (an absent column yields no values); a
   * presence-only consumer (the satisfiability checker) treats the field as
   * producible exactly when this is defined AND present in the input columns.
   */
  column: string | undefined;
  /**
   * The explicit standardization transformation that bound the field, when the
   * binding came from one, or the derivation's default pipeline for a derived
   * binding (rule 3 of {@link resolveFieldColumns}); `undefined` for a
   * semantic-type-fallback binding. The builder takes its `steps`;
   * presence-only consumers ignore it.
   */
  transform: StandardizationTransformation | undefined;
  /**
   * Set on an unbound `common_id` field the metadata holds a column for that no
   * explicit transformation of such a field reads, so a person has to say which
   * column the field reads (rule 4 of {@link resolveFieldColumns}).
   */
  undecided?: true;
}

// The semantic type whose column the default cleaning derives a field of the
// keyed type from, when the input has no column of that type, the steps that
// derive it, and the default steps and shared-value limit of a field of the
// source type, which screen such a column no declared field of that type reads.
const DERIVED_FIELD_SOURCE_TYPE: ReadonlyMap<
  SemanticType,
  {
    sourceType: SemanticType;
    steps: ReadonlyArray<StandardizationStep>;
    sourceSteps: ReadonlyArray<StandardizationStep>;
    sourceMaxPeoplePerValue: number;
  }
> = new Map([
  [
    "ssn4",
    {
      sourceType: "ssn",
      steps: SSN4_FROM_SSN_STEPS,
      sourceSteps: SSN_STEPS,
      sourceMaxPeoplePerValue: SSN_MAX_PEOPLE_PER_VALUE,
    },
  ],
]);

function linkageColumnOfType(
  type: SemanticType,
  metadata: ReadonlyArray<ColumnMetadata>,
): ColumnMetadata | undefined {
  return metadata.find((c) => c.type === type && c.role === "linkage");
}

// Rules 2 and 3 of resolveFieldColumns: the binding a field takes with no
// authored standardization.
function defaultFieldResolution(
  field: { name: string; type: SemanticType },
  metadata: ReadonlyArray<ColumnMetadata>,
): FieldColumnResolution {
  const own = linkageColumnOfType(field.type, metadata);
  if (own !== undefined) return { column: own.name, transform: undefined };
  const derived = DERIVED_FIELD_SOURCE_TYPE.get(field.type);
  const source =
    derived === undefined
      ? undefined
      : linkageColumnOfType(derived.sourceType, metadata);
  if (derived === undefined || source === undefined)
    return { column: undefined, transform: undefined };
  return {
    column: source.name,
    transform: {
      output: field.name,
      input: source.name,
      steps: structuredClone([...derived.steps]),
    },
  };
}

// Rule 4 of resolveFieldColumns: how each common_id field no transformation in
// `explicit` names resolves, or undefined where rule 2 binds it.
function unlistedCommonIdResolution(
  terms: LinkageTerms,
  explicit: ReadonlyMap<string, StandardizationTransformation>,
  metadata: ReadonlyArray<ColumnMetadata>,
): FieldColumnResolution | undefined {
  const fields = terms.linkageFields.filter(({ type }) => type === "common_id");
  const columns = metadata.filter(
    ({ type, role }) => type === "common_id" && role === "linkage",
  );
  if (fields.length === 1 && columns.length === 1) return undefined;
  const read = new Set(fields.map(({ name }) => explicit.get(name)?.input));
  const undecided = columns.some(({ name }) => !read.has(name));
  return {
    column: undefined,
    transform: undefined,
    ...(undecided ? { undecided } : {}),
  };
}

/**
 * The column types a field of `fieldType` may read: its own, then the type
 * the default cleaning derives it from ({@link resolveFieldColumns}, rule 3),
 * if any.
 */
export function fieldSourceColumnTypes(
  fieldType: SemanticType,
): Array<SemanticType> {
  const derived = DERIVED_FIELD_SOURCE_TYPE.get(fieldType);
  return derived === undefined ? [fieldType] : [fieldType, derived.sourceType];
}

/**
 * The default steps that derive a field of `fieldType` from a column of
 * `columnType` ({@link resolveFieldColumns}, rule 3), as a fresh copy, or
 * `undefined` when the field is not derived from a column of that type.
 */
export function derivedFieldSteps(
  fieldType: SemanticType,
  columnType: SemanticType,
): Array<StandardizationStep> | undefined {
  const derived = DERIVED_FIELD_SOURCE_TYPE.get(fieldType);
  if (derived === undefined || derived.sourceType !== columnType)
    return undefined;
  return structuredClone([...derived.steps]);
}

/**
 * The semantic types a field may take from `metadata` with no authored
 * standardization: each type {@link resolveFieldColumns} binds to a column
 * there, by a `role: linkage` column of the type or by derivation from one
 * of another type.
 */
export function fieldTypesSuppliedByDefault(
  metadata: ReadonlyArray<ColumnMetadata>,
): Set<SemanticType> {
  const candidates = new Set<SemanticType>([
    ...metadata.map((c) => c.type),
    ...DERIVED_FIELD_SOURCE_TYPE.keys(),
  ]);
  return new Set(
    [...candidates].filter(
      (type) =>
        defaultFieldResolution({ name: type, type }, metadata).column !==
        undefined,
    ),
  );
}

/**
 * Resolve every declared linkage field to the input column an exchange would
 * bind it to, encoding the column-to-field resolution rules in ONE place so the
 * dataset builder ({@link buildStandardizedDataset}), the satisfiability checker
 * ({@link unsatisfiedLinkageFields}), and the default-standardization derivation
 * (`getDefaultStandardization`) cannot drift apart.
 *
 * The rules, per field:
 *
 * 1. Explicit standardization preempts the type fallback: if `standardization`
 *    contains a transformation whose `output` is the field name, the field
 *    binds to that transformation's `input` column -- whether or not the
 *    column is present in the data -- UNLESS that column is present and is not
 *    `role: linkage`, in which case the field binds to nothing: matching
 *    participation is the operator's explicit `linkage` role, and that role wins
 *    over a contradictory explicit transform naming an `identifier`, `payload`,
 *    or `ignored` column. (An ABSENT named column still binds, so the field is
 *    shown as unsatisfiable by presence, unchanged. When two transformations
 *    name the same output, the last one wins.)
 * 2. Type fallback: otherwise the field binds to the FIRST `metadata` column of
 *    its semantic type that is `role: linkage`
 *    (`metadata.find(c => c.type === field.type && c.role === "linkage")`), or to
 *    nothing when no such column exists. First-match -- not "any same-typed
 *    column" -- because the exchange reads exactly that column. A column roled
 *    `identifier`, `payload`, or `ignored` is skipped even when it is the only
 *    one of its type, so it never participates in matching by type alone.
 * 3. Derived fallback, defaults only: with no `standardization` at all, an
 *    `ssn4` field that rule 2 leaves unbound binds to the first `role: linkage`
 *    `ssn` column, with the default `ssn4` pipeline as its transformation, so
 *    every consumer -- the builder included -- takes the last four digits.
 *    An authored standardization gets no derived binding: an uncovered field's
 *    identity transformation would hash the whole SSN as its last four.
 * 4. A `common_id` field takes rule 2 only where the terms declare one such
 *    field and the metadata one `role: linkage` column of the type. With more
 *    of either, the type does not say which ID a field or a column holds, so a
 *    field no transformation names binds to nothing.
 *
 * Matching participation keys on `role: linkage`, NOT on semantic type: a
 * column is hashed into a PSI key only when the operator roled it for linkage.
 * That is a separate axis from transmission ({@link isDisclosedToPartner} =
 * `isPayload && role !== "ignored"`); a column that both matches and is sent is
 * `role: linkage` with `isPayload: true`, which binds here unchanged.
 *
 * Binding is independent of whether the bound column is present in the input:
 * the builder reads rows from the column and a presence-only consumer layers the
 * presence test on top. `metadata` is the resolved metadata the caller already
 * chose (an explicit block or `inferMetadata`). An explicit transform may name
 * a column `metadata` has no entry for: an undeclared input column, which binds
 * because the transform is the operator's own statement that the column is a
 * linkage input, or a column the input lacks, which the presence test reports.
 *
 * @internal Shared primitive for the resolution's in-package consumers
 * (builder, satisfiability checker, default-standardization derivation,
 * {@link heldBackColumnNames});
 * exported for those cross-module imports, not as a supported entry point. The
 * web and CLI paths consume {@link assessLinkageSatisfiability} /
 * {@link unsatisfiedLinkageFields}, not this directly.
 */
export function resolveFieldColumns(
  terms: LinkageTerms,
  standardization: Standardization | undefined,
  metadata: ColumnMetadata[],
): Map<string, FieldColumnResolution> {
  // Field output -> its explicit transformation; last wins on a duplicate
  // output (the schema forbids duplicates, so this only differs for terms not
  // built through it).
  const explicit = new Map<string, StandardizationTransformation>();
  for (const t of standardization ?? []) explicit.set(t.output, t);
  const unlistedCommonId = unlistedCommonIdResolution(
    terms,
    explicit,
    metadata,
  );

  const resolution = new Map<string, FieldColumnResolution>();
  for (const field of terms.linkageFields) {
    const transform = explicit.get(field.name);
    if (transform !== undefined) {
      // An explicit standardization binds its input column into linkage only
      // when the operator roled that column `linkage`. Matching participation is
      // a single explicit axis keyed on `role`, so a present column roled
      // `identifier` (a local row index), `payload` (sent to the partner), or
      // `ignored` (used for nothing) does NOT participate -- and that role wins
      // over a contradictory explicit transform. The field then resolves to no
      // column (reported as unsatisfiable through the shared checker) rather
      // than silently hashing a column the operator did not designate for
      // matching into a PSI key. A named column with no metadata entry binds:
      // an undeclared input column is matched on as the transform states, and
      // one the input lacks is reported as unsatisfiable by presence downstream
      // (the documented preempt-the-fallback behavior). "Match and send" stays
      // expressible as a `role: linkage` column with `isPayload: true`.
      const inputColumn = metadata.find((c) => c.name === transform.input);
      if (inputColumn !== undefined && inputColumn.role !== "linkage") {
        resolution.set(field.name, { column: undefined, transform: undefined });
      } else {
        resolution.set(field.name, { column: transform.input, transform });
      }
      continue;
    }
    if (field.type === "common_id" && unlistedCommonId !== undefined) {
      resolution.set(field.name, unlistedCommonId);
      continue;
    }
    // Bind only a `role: linkage` column: matching participation is the
    // operator's explicit `linkage` role, not merely a matching semantic `type`.
    // A column roled `identifier`, `payload`, or `ignored` is never a default
    // match field even when its type matches the field -- so a column marked
    // sent-to-partner or row-identifier is not silently hashed into a PSI key.
    // This is the one chokepoint the builder, the satisfiability checker, and the
    // default-standardization derivation share, so narrowing it once keeps a
    // non-linkage column out of all three. Transmission is a separate axis
    // (`isDisclosedToPartner`); see this function's header.
    if (standardization === undefined) {
      resolution.set(field.name, defaultFieldResolution(field, metadata));
      continue;
    }
    const col = linkageColumnOfType(field.type, metadata);
    resolution.set(field.name, { column: col?.name, transform: undefined });
  }
  return resolution;
}

/**
 * The input column of each linkage field a key reads
 * ({@link linkageKeyFieldNames}: an element's field or its condition's), by
 * field name, as {@link resolveFieldColumns} binds it. A field bound to no
 * column is absent.
 */
export function matchedFieldColumns(
  metadata: ColumnMetadata[],
  terms: LinkageTerms,
  standardization: Standardization | undefined,
): Map<string, string> {
  const resolution = resolveFieldColumns(terms, standardization, metadata);
  const matched = new Map<string, string>();
  for (const key of terms.linkageKeys)
    for (const field of linkageKeyFieldNames(key)) {
      const column = resolution.get(field)?.column;
      if (column !== undefined) matched.set(field, column);
    }
  return matched;
}

/**
 * The columns of the input the run neither sends nor reads for a key, in input
 * order: declared in `metadata` and present in `inputColumns`, not disclosed
 * ({@link isDisclosedToPartner}), and bound by {@link resolveFieldColumns} to
 * no field a linkage key reads ({@link matchedFieldColumns}). A `metadata`
 * entry the input lacks is not listed. In a direct run these are the columns
 * whose names Alcove recognizes as linkage keys but no key of the terms reads,
 * such as `phone`, or a second date-of-birth column.
 */
export function heldBackColumnNames(
  metadata: ColumnMetadata[],
  inputColumns: ReadonlyArray<string>,
  terms: LinkageTerms,
  standardization: Standardization | undefined,
): Array<string> {
  const matchedColumns = new Set(
    matchedFieldColumns(metadata, terms, standardization).values(),
  );
  const declared = new Map(metadata.map((column) => [column.name, column]));
  return inputColumns.filter((name) => {
    const column = declared.get(name);
    return (
      column !== undefined &&
      !isDisclosedToPartner(column) &&
      !matchedColumns.has(name)
    );
  });
}

/**
 * The columns `metadata` declares `common_id` with `role: linkage` that no
 * linkage key of `terms` reads, in `metadata` order. Empty while a key element
 * reads a field `metadata` supplies no column for: that shortfall is reported
 * on its own, and the field may be the one the column is for.
 */
export function unusedCommonIdColumns(
  metadata: ColumnMetadata[],
  terms: LinkageTerms,
  standardization: Standardization | undefined,
): Array<string> {
  const matched = matchedFieldColumns(metadata, terms, standardization);
  const declared = new Set(metadata.map(({ name }) => name));
  const allSupplied = terms.linkageKeys.every(({ elements }) =>
    elements.every(({ field }) => declared.has(matched.get(field) ?? "")),
  );
  if (!allSupplied) return [];
  const read = new Set(matched.values());
  return metadata
    .filter(
      ({ name, type, role }) =>
        type === "common_id" && role === "linkage" && !read.has(name),
    )
    .map(({ name }) => name);
}

/**
 * What a screen or command says of one of {@link unusedCommonIdColumns}.
 * `keyTerm` is what it calls a key elsewhere, `shownColumn` the column's name
 * escaped for display, and `where` the place its reader adds a key.
 */
export function unusedCommonIdNote(
  keyTerm: "linkage key" | "matching key",
  shownColumn: string,
  where: string,
): string {
  return (
    `No ${keyTerm} uses the Common ID column "${shownColumn}"; to match on ` +
    `it, add a key in ${where}.`
  );
}

/**
 * `metadata` with the input's common ID column given `role: identifier`, so it
 * labels this party's rows in the result, where it is the input's only ID
 * column and no linkage key of `terms` reads it. Returned as it was otherwise:
 * where a column already has the role, another column is an ID of either kind
 * (`identifier` or `common_id`, by its declared type or, undeclared, by name),
 * the terms match on the column, or it is not `role: linkage`.
 *
 * The column's `isPayload` is kept, so what the partner is sent does not
 * depend on this.
 */
export function withCommonIdAsRowLabel(
  metadata: Metadata,
  inputColumns: ReadonlyArray<string>,
  terms: LinkageTerms,
  standardization: Standardization | undefined,
): Metadata {
  if (metadata.some((column) => column.role === "identifier")) return metadata;
  // Inference refuses an empty name, which the run's intake has done already.
  const undeclared = undeclaredColumnNames(inputColumns, metadata).filter(
    (name) => name.length > 0,
  );
  const [commonId, ...otherIds] = [
    ...metadata,
    ...inferMetadataForEveryColumn(undeclared, []),
  ].filter(({ type }) => type === "identifier" || type === "common_id");
  if (
    commonId?.type !== "common_id" ||
    commonId.role !== "linkage" ||
    otherIds.length > 0 ||
    !inputColumns.includes(commonId.name)
  )
    return metadata;
  const matched = matchedFieldColumns(metadata, terms, standardization);
  if ([...matched.values()].includes(commonId.name)) return metadata;
  return metadata.map((column) =>
    column === commonId ? { ...column, role: "identifier" } : column,
  );
}

/**
 * One of a party's own columns with the steps that clean it, read beside the
 * linkage fields: a column whose cleaned values tell one person in its file
 * from another, for the shared-value screens, as `personColumns` selects them,
 * or the last name column a `nullIfLastName` rule reads, as `lastNameColumn`
 * selects it.
 */
export interface PersonColumn {
  /** The column's semantic type. */
  readonly type: SemanticType;
  /** The input column. */
  readonly column: string;
  /** The steps that clean it. */
  readonly steps: StandardizationStep[];
}

/**
 * Build a {@link StandardizedDataset} for the linkage fields in `terms`, binding
 * each field to an input column via {@link resolveFieldColumns}: an explicit
 * standardization transformation when one names the field (its steps run on the
 * bound column), otherwise the identity transformation over the `role: linkage`
 * metadata column its semantic type binds.
 *
 * Linkage fields that resolve to no column are absent from the dataset; records
 * referencing those fields are excluded from the corresponding linkage keys.
 * A transformation stating `maxPeoplePerValue` screens its field's values over
 * the whole of `rawRows` ({@link StandardizedField.screenSharedValues}),
 * counting people from `personColumns`, which such a screen requires. One
 * stating `nullIfLastName` reads the last name from `lastNameColumn`
 * ({@link StandardizedField.dropBesideLastNames}), and drops nothing without
 * one.
 *
 * `terms` are this party's own. Where they set `deduplicate`, a field of a type
 * derived from another ({@link fieldSourceColumnTypes}), such as `ssn4`, has no
 * value in a row whose value of its column the screen of that other type drops
 * ({@link StandardizedField.followSharedValueScreens}): the screen of each
 * declared field of that type reading the column, or, where none reads it and
 * `metadata` gives the column that type, the type's default steps and limit.
 */
export function buildStandardizedDataset(
  standardization: Standardization | undefined,
  rawRows: CSVRows,
  metadata: ColumnMetadata[],
  terms: LinkageTerms,
  personColumns?: ReadonlyArray<PersonColumn>,
  lastNameColumn?: PersonColumn,
): StandardizedDataset {
  const resolution = resolveFieldColumns(terms, standardization, metadata);
  const fields: StandardizedField[] = [];
  const screens: Array<{ field: StandardizedField; maxPeople: number }> = [];
  const builtFields: Array<{
    type: SemanticType;
    resolved: FieldColumnResolution;
    standardized: StandardizedField;
  }> = [];

  for (const field of terms.linkageFields) {
    const resolved = resolution.get(field.name);
    if (resolved === undefined || resolved.column === undefined) continue;
    // Explicit binding has its own steps; a type-fallback binding is the
    // identity transformation (pass the raw column value through unchanged).
    const standardized = new StandardizedField(
      field.name,
      resolved.column,
      resolved.transform?.steps ?? [],
      rawRows,
    );
    fields.push(standardized);
    const maxPeople = resolved.transform?.maxPeoplePerValue;
    if (maxPeople !== undefined)
      screens.push({ field: standardized, maxPeople });
    builtFields.push({ type: field.type, resolved, standardized });
  }

  const followers: Array<{
    field: StandardizedField;
    sources: StandardizedField[];
  }> = [];
  const undeclaredSources = new Map<string, StandardizedField>();
  if (terms.deduplicate)
    for (const { type, resolved, standardized } of builtFields) {
      const derived = DERIVED_FIELD_SOURCE_TYPE.get(type);
      const column = resolved.column;
      if (derived === undefined || column === undefined) continue;
      const declared = builtFields.filter(
        (candidate) =>
          candidate.type === derived.sourceType &&
          candidate.resolved.column === column,
      );
      if (declared.length > 0) {
        const sources = declared
          .filter(
            (candidate) =>
              candidate.resolved.transform?.maxPeoplePerValue !== undefined,
          )
          .map((candidate) => candidate.standardized);
        if (sources.length > 0)
          followers.push({ field: standardized, sources });
        continue;
      }
      if (metadata.find((c) => c.name === column)?.type !== derived.sourceType)
        continue;
      let source = undeclaredSources.get(column);
      if (source === undefined) {
        source = new StandardizedField(
          derived.sourceType,
          column,
          structuredClone([...derived.sourceSteps]),
          rawRows,
        );
        undeclaredSources.set(column, source);
        screens.push({
          field: source,
          maxPeople: derived.sourceMaxPeoplePerValue,
        });
      }
      followers.push({ field: standardized, sources: [source] });
    }

  // A person or last name column cleaned as a linkage field shares that
  // field's cache.
  const fieldOf = ({ type, column, steps }: PersonColumn) =>
    builtFields.find(
      ({ resolved }) =>
        resolved.column === column && resolved.transform?.steps === steps,
    )?.standardized ?? new StandardizedField(type, column, steps, rawRows);

  const lastNameRules = builtFields.flatMap(({ resolved, standardized }) => {
    const rule = resolved.transform?.nullIfLastName;
    return rule === undefined ? [] : [{ field: standardized, rule }];
  });
  if (lastNameRules.length > 0 && lastNameColumn !== undefined) {
    const lastNameField = fieldOf(lastNameColumn);
    for (const { field, rule } of lastNameRules)
      field.dropBesideLastNames(rule, lastNameField);
  }

  const fillerMarkedFields = new Set(
    terms.linkageFields
      .filter((field) => field.type === "date_of_birth")
      .map((field) => field.name),
  );
  if (screens.length === 0)
    return new StandardizedDataset(
      fields,
      terms.linkageKeys,
      fillerMarkedFields,
    );
  if (personColumns === undefined)
    throw new Error(
      "buildStandardizedDataset: a shared-value screen needs the party's person columns",
    );
  const personFields = personColumns.map(fieldOf);
  for (const { field, maxPeople } of screens)
    field.screenSharedValues(maxPeople, personFields);
  for (const { field, sources } of followers)
    field.followSharedValueScreens(sources);

  return new StandardizedDataset(fields, terms.linkageKeys, fillerMarkedFields);
}

// --- Key building ------------------------------------------------------------

/**
 * Every combination of one candidate per element, concatenated in element
 * order with the last element varying fastest. Each stage extends the previous
 * stage's strings by one element, so the work is the element count times the
 * combinations.
 *
 * With `sortedPair`, the positions of a key's `swap` pair, lower first, each
 * combination places the pair's two candidates in UTF-16 code unit order: the
 * lesser at the lower position, whichever element it came from.
 *
 * @internal exported for the key-assembly test.
 */
export function assembleKeyStrings(
  candidates: ReadonlyArray<ReadonlyArray<string>>,
  sortedPair?: readonly [number, number],
): string[] {
  if (sortedPair === undefined)
    return candidates.reduce<string[]>(
      (prefixes, values) =>
        prefixes.flatMap((prefix) => values.map((value) => prefix + value)),
      [""],
    );
  const [low, high] = sortedPair;
  const pairs: Array<readonly [string, string]> = [];
  for (const first of candidates[low])
    for (const second of candidates[high])
      pairs.push(second < first ? [second, first] : [first, second]);
  // Each partial string remembers which of `pairs` it took at the lower
  // position, so the higher one appends that same pair's other value.
  let partials: Array<{ prefix: string; pair: number }> = [
    { prefix: "", pair: -1 },
  ];
  candidates.forEach((values, position) => {
    if (position === low)
      partials = partials.flatMap(({ prefix }) =>
        pairs.map(([lesser], pair) => ({ prefix: prefix + lesser, pair })),
      );
    else if (position === high)
      partials = partials.map(({ prefix, pair }) => ({
        prefix: prefix + pairs[pair][1],
        pair,
      }));
    else
      partials = partials.flatMap(({ prefix, pair }) =>
        values.map((value) => ({ prefix: prefix + value, pair })),
      );
  });
  return partials.map(({ prefix }) => prefix);
}

// Compiled element transforms, memoized by the step array's identity. buildKeyStrings
// calls applyElementTransform once per value PER ROW with the same `element.transform`
// array (the parsed LinkageKey is reused for every row), so without this each row
// would recompile -- and a regex step recompiles its pattern under the linear-time
// engine. A hostile-but-schema-valid terms set can contain far more distinct
// patterns than the engine's own compile cache holds, so per-row recompilation
// would thrash that cache into an unbounded per-row compile cost over a large
// dataset -- a
// fail-open CPU denial of service, the volume sibling of the catastrophic-
// backtracking vector the linear-time engine closes. Compiling each element
// transform once bounds total compile work to the (gate-bounded) distinct element
// transforms, independent of row count. A WeakMap keys on the array so entries are
// released with the terms. The compiled steps are stateless (each factory closure
// builds a fresh matcher per call), so reuse across rows is safe.
//
// `uncompilableStepLabel` reads and fills the same entries, so the mint-boundary
// compile check and the run compile one document's transforms once between them.
const compiledElementTransforms = new WeakMap<
  TransformStep[],
  CompiledStep[]
>();

// The compiled steps for one element's transform, memoized as above. Reached
// both by the run and by the pre-run classification below, so the fate a key's
// crossing takes is read from the same compiled steps that will produce it.
//
// A step that does not compile is refused naming only its function label: the
// factory's own message may quote a partner-authored parameter value, and these
// terms may have reached the run without the accept boundary's check. A defect
// of this build's own tables is not the terms' fault and passes as is.
function compiledElementSteps(
  steps: TransformStep[] | undefined,
): CompiledStep[] {
  if (steps === undefined || steps.length === 0) return [];
  const memoized = compiledElementTransforms.get(steps);
  if (memoized !== undefined) return memoized;
  const compiled: CompiledStep[] = [];
  for (const step of steps) {
    try {
      compiled.push(compileStep(step));
    } catch (err) {
      if (err instanceof InternalConsistencyError) throw err;
      const label = transformFunctionLabel(step.function);
      throw err instanceof UnknownStandardizationFunctionError
        ? new UnknownStandardizationFunctionError(
            runUnknownStepFunctionMessage(label),
          )
        : new UsageError(runStepCompileRefusalMessage(label));
    }
  }
  compiledElementTransforms.set(steps, compiled);
  return compiled;
}

/**
 * The longest single value a partner-authored key element may read or produce.
 *
 * The partner authors the element transforms and this party runs them over its
 * own rows, so the SIZE of what a row derives is partner-influenced while the
 * data is local. The wire schema bounds what the partner may WRITE (a param's
 * content length, @alcove/linkage-terms/linkageTermsSchema) but not what a row DERIVES from it: a
 * `replace_regex` replacement is a substitution template whose match-context
 * sequences re-insert the operator's own cell at every match position, and steps
 * compose, each fed the previous one's output. This ceiling is the bound on the
 * produced value, applied to what an element READS and to what every step
 * PRODUCES, so each step's input is bounded as well as its output and a chain
 * cannot compound past it.
 *
 * A legitimate key element is a name, a date, an identifier, or an address --
 * tens of characters, a few hundred at the outside -- so 4096 is far above any
 * legitimate one while holding the derived value to a size the rest of the row
 * pipeline (`split_on`, the fuzzy expansion, key assembly) can handle. An
 * over-ceiling value is REFUSED, never truncated: both parties must derive
 * byte-identical keys, so a unilateral clamp would break matching and show up
 * as a terms mismatch against the hashed agreement -- the same reason the param
 * bounds refuse rather than trim. The recorded rationale and the limits this
 * placement does not reach live in docs/spec/TRANSFORM_PARAMETER_BOUNDS.md.
 */
const MAX_TRANSFORMED_VALUE_LENGTH = 4096;

const UNRECOGNIZED_TRANSFORM_FUNCTION_LABEL =
  "a function this build does not recognize";

// Every number in the refusals below is a derived integer and the step's
// function name is narrowed to a fixed literal before it is interpolated, so
// neither the value (this party's own PII) nor partner free text reaches the
// message. The key's own `name` is partner-authored, which is why the path
// locates the element by index rather than naming the key.
function transformFunctionLabel(functionName: string): string {
  return STANDARDIZATION_FUNCTION_NAMES.includes(functionName)
    ? `"${functionName}"`
    : UNRECOGNIZED_TRANSFORM_FUNCTION_LABEL;
}

/**
 * Whether `label` is one {@link transformFunctionLabel} produces: a quoted name
 * from {@link STANDARDIZATION_FUNCTION_NAMES}, or the fixed stand-in for a name
 * this build does not have.
 *
 * @internal read by `asTransformRefusal` in `linkageSatisfiability.ts`, which
 * checks a label reaching it against what the tagging site produced.
 */
export function isTransformFunctionLabel(label: string): boolean {
  return (
    label === UNRECOGNIZED_TRANSFORM_FUNCTION_LABEL ||
    STANDARDIZATION_FUNCTION_NAMES.some((name) => `"${name}"` === label)
  );
}

// The issue path locating an element in the agreed terms. The key index is
// present on the exchange path, which is the partner-reachable one; a direct
// caller that builds keys for one key object alone has no position to report, so
// the path is rooted at the element there.
function keyElementPath(
  keyIndex: number | undefined,
  elementIndex: number,
): string {
  const root = keyIndex === undefined ? "" : `linkage_keys[${keyIndex}].`;
  return `${root}elements[${elementIndex}]`;
}

function elementValueTooLongRefusal(
  keyIndex: number | undefined,
  elementIndex: number,
  rowIndex: number,
  length: number,
): UsageError {
  return new UsageError(
    `a linkage key element reads a ${length}-character value from row ` +
      `${rowIndex} of your data (the column bound at ` +
      `${keyElementPath(keyIndex, elementIndex)}), longer than the ` +
      `${MAX_TRANSFORMED_VALUE_LENGTH}-character value an element may put ` +
      "into a key string. Bind the element to a shorter column, or shorten " +
      "the field in your own standardization before the key element reads " +
      "it.",
  );
}

function transformStepValueTooLongRefusal(
  keyIndex: number | undefined,
  elementIndex: number,
  stepIndex: number,
  functionName: string,
  rowIndex: number,
  length: number,
): UsageError {
  return new UsageError(
    "a linkage key element transform step produced a " +
      `${length}-character value from row ${rowIndex} ` +
      `(${keyElementPath(keyIndex, elementIndex)}.transform[${stepIndex}], ` +
      `${transformFunctionLabel(functionName)}), longer than the ` +
      `${MAX_TRANSFORMED_VALUE_LENGTH}-character value an element may put ` +
      "into a key string. Remove or narrow that step in the agreed linkage " +
      "terms, or shorten the field the element reads.",
  );
}

/**
 * The first value over the ceiling, if any. A step that expands one value into
 * several candidates is measured candidate by candidate, because a candidate is
 * what the next step is handed and what one key string holds; the row's total
 * across the candidates is bounded where the key is assembled (buildKeyStrings).
 *
 * @internal read by the probe pipelines in `linkageSatisfiability.ts`.
 */
export function valueOverCeiling(result: FieldValue): number | undefined {
  if (result === null) return undefined;
  if (typeof result === "string")
    return result.length > MAX_TRANSFORMED_VALUE_LENGTH
      ? result.length
      : undefined;
  for (const value of result)
    if (value.length > MAX_TRANSFORMED_VALUE_LENGTH) return value.length;
  return undefined;
}

// One element's candidate values for one row: an element-level fan-out step
// contributes its candidates to that element's position in the key's
// cross-product, exactly as a fan-out on the field feeding the element does, so
// one semantics and one width bound cover both authoring surfaces
// (docs/spec/FAN_OUT_MATCHING.md, Fan-out matching). Joining the candidates into one
// string instead would match on a value neither party's data holds. An empty
// array is the null realization: the record has no value for this element.
//
// The steps run through applyStep, which is what applies each later step
// element-wise across the candidates and drops a candidate a null-producing step
// filters -- the same execution the field-level pipeline uses, so the two
// surfaces cannot drift.
function applyElementTransform(
  value: string,
  steps: TransformStep[] | undefined,
  provenance: FanOutProvenance,
  site: CandidateAccumulationSite,
  work: TransformWorkMeter,
): string[] {
  // The magnitude ceiling's base case, ahead of the no-steps early return so it
  // also binds an element that declares no transform at all and passes a raw
  // cell straight into the key.
  if (value.length > MAX_TRANSFORMED_VALUE_LENGTH)
    throw elementValueTooLongRefusal(
      site.keyIndex,
      site.elementIndex,
      site.rowIndex,
      value.length,
    );
  // No steps: the value passes through unchanged (the empty-pipeline identity),
  // and nothing is compiled or memoized.
  if (steps === undefined || steps.length === 0) return [value];
  const compiled = compiledElementSteps(steps);
  let current: FieldValue = value;
  for (const [stepIndex, step] of compiled.entries()) {
    current = applyStep(current, step, provenance, site, work, {
      stepIndex,
      functionName: steps[stepIndex].function,
    });
    const over = valueOverCeiling(current);
    if (over !== undefined)
      throw transformStepValueTooLongRefusal(
        site.keyIndex,
        site.elementIndex,
        stepIndex,
        steps[stepIndex].function,
        site.rowIndex,
        over,
      );
  }
  return toValueSet(current);
}

// The two positions a key's `swap` names, lower first, whose values both
// parties sort at assembly (assembleKeyStrings). Undefined for no swap, a
// dangling target, or a swap naming one element twice. Each element still
// reads its own field under its own transforms, so the sort compares like with
// like only where the pair declares one transform and one expansion, which the
// terms schema requires (@alcove/linkage-terms/linkageTermsSchema).
function swapPairPositions(
  elements: ReadonlyArray<LinkageKeyElement>,
  swap: readonly [string, string] | undefined,
): [number, number] | undefined {
  if (swap === undefined) return undefined;
  const [idA, idB] = swap.map((name) =>
    elements.findIndex((e) => (e.name ?? e.field) === name),
  );
  if (idA === -1 || idB === -1 || idA === idB) return undefined;
  return idA < idB ? [idA, idB] : [idB, idA];
}

/**
 * The hard cap on the key strings ONE row may contribute to a single key round.
 *
 * The key's own declared width ({@link declaredKeyWidth}) bounds the record's
 * candidate set for that key, dropping a record a declared fan-out widened above
 * it and refusing one a fuzzy expansion did. This cap is the resource bound
 * underneath the cross-product itself: the product multiplies each element's
 * candidate count, and the decision to expand an element comes from the
 * partner-authored linkage terms while the values expanded are local rows, so the
 * product is not something the local operator alone controls. A fan-out never
 * REFUSES on it -- a row whose product is too wide to assemble is dropped like
 * any other over-width row -- so the refusal binds only the other candidate
 * producer, `generateFuzzyComparisons` (docs/spec/FAN_OUT_MATCHING.md, The width bound).
 *
 * It is {@link MAX_KEY_CANDIDATE_WIDTH}, the ceiling on any one key's declared
 * width, so the two coincide: a key the terms declare wider than a row can be
 * assembled for is refused where the width is derived, before any row is read,
 * and what reaches this cap is a row whose realized product outgrew a width the
 * terms admit. It
 * bounds the COUNT of key strings, not their bytes: a fuzzy element's value is
 * bounded by MAX_FUZZY_EXPANSION_INPUT_LENGTH, but a non-fuzzy element in the
 * same key holds its full local cell, which the product replicates, so the
 * per-row byte total would scale with the operator's own longest cell times
 * this cap. What holds it is the byte limb beside this one,
 * {@link MAX_ASSEMBLED_KEY_LENGTH_PER_ROW}, measured on the same projection.
 * Both are recorded in docs/spec/TRANSFORM_PARAMETER_BOUNDS.md.
 */
const MAX_KEY_STRINGS_PER_ROW = MAX_KEY_CANDIDATE_WIDTH;

/**
 * The hard cap on the total characters one row's key strings may hold for a
 * single key round -- the byte limb beside {@link MAX_KEY_STRINGS_PER_ROW}'s
 * count limb.
 *
 * The count cap bounds how MANY key strings a row assembles, not how large they
 * are: every combination concatenates one candidate from each element, so a row
 * at the count cap replicates each element's value across all of them. A fuzzy
 * element's own candidates are short ({@link MAX_FUZZY_EXPANSION_INPUT_LENGTH}),
 * but a non-fuzzy sibling in the same key contributes its whole transformed
 * value to every combination, and that value is partner-influenced in size
 * ({@link MAX_TRANSFORMED_VALUE_LENGTH}) -- so bytes need a limb of their own.
 * It is set at the count cap times the per-value ceiling: a row may hold the
 * equivalent of one ceiling-sized element replicated across the full width the
 * count cap allows, which is orders of magnitude above any legitimate row (a
 * wide fuzzy key over canonical dates and names assembles a few hundred
 * candidates of a few dozen characters). Measured on the PROJECTED total,
 * before the cross-product is materialized, for the same reason the count
 * limb is.
 */
const MAX_ASSEMBLED_KEY_LENGTH_PER_ROW =
  MAX_KEY_STRINGS_PER_ROW * MAX_TRANSFORMED_VALUE_LENGTH;

// The value is local row data and the key name is partner-authored free text, so
// neither is interpolated; the count is a derived integer and names no value.
//
// Both openings the refusal covers are named, because the operator cannot tell
// them apart from the count: fuzzy comparisons, and a standardization or element
// step that expands one value into several candidates without being a declared
// fan-out producer (which is what routes it here rather than to the drop).
function keyStringFanOutCapRefusal(
  projected: number,
  keyIndex: number | undefined,
): UsageError {
  const key =
    keyIndex === undefined
      ? "a linkage key"
      : `the linkage key at linkage_keys[${keyIndex}]`;
  return new UsageError(
    `${key} expands one row into ${projected} key strings, above the ` +
      `${MAX_KEY_STRINGS_PER_ROW} this exchange builds per row, because the ` +
      "candidates of its expanding elements multiply (fuzzy comparisons, or " +
      "a step that turns one value into several candidates). Declare fuzzy " +
      "comparisons on fewer of the " +
      "key's elements, drop the expanding step from the transforms, or " +
      "shorten the expanded fields with an element transform.",
  );
}

// The width bound's refusal for a row a fuzzy expansion widened past the width
// the key declares. The realized count and the declared width are derived
// integers and the key path locates the offender, so it echoes neither a local
// value nor the partner's free text, like the two cap refusals around it.
//
// A declared fan-out producer takes the logged drop at this same bound instead;
// what separates them is that the drop is the fan-out rules' own normative
// exceedance behavior, while every candidate a fuzzy element declares is one the
// consent surface states matches independently.
function fuzzyWidthCapRefusal(
  realized: number,
  width: number,
  keyIndex: number | undefined,
): UsageError {
  const key =
    keyIndex === undefined
      ? "a linkage key"
      : `the linkage key at linkage_keys[${keyIndex}]`;
  return new UsageError(
    `${key} expands one row into ${realized} candidate values through fuzzy ` +
      `comparisons, above the ${width} the agreed terms declare for one ` +
      "record on this key. Declare fuzzy " +
      "comparisons on fewer of the key's elements, or shorten the expanded " +
      "fields with an element transform.",
  );
}

// The byte limb's refusal, on the same footing as the count limb's above: the
// projected total names no value, and the key path locates the offender where
// the exchange path supplies it.
function keyStringLengthCapRefusal(
  projected: number,
  keyIndex: number | undefined,
): UsageError {
  const key =
    keyIndex === undefined
      ? "a linkage key"
      : `the linkage key at linkage_keys[${keyIndex}]`;
  return new UsageError(
    `${key} assembles ${projected} characters of key strings for one row, ` +
      `above the ${MAX_ASSEMBLED_KEY_LENGTH_PER_ROW} this exchange builds ` +
      "per row, because every combination of its expanding elements repeats " +
      "each element's value. " +
      "Declare fuzzy comparisons on fewer of the key's elements, drop the " +
      "expanding step from the transforms, or shorten the expanded fields " +
      "with an element transform.",
  );
}

/**
 * What one row contributes to a key's round once its candidates cross
 * {@link MAX_ASSEMBLED_KEY_LENGTH_PER_ROW} as they accumulate: nothing for that
 * key (`drop`, the exceedance behavior the declared fan-out producers'
 * width bound specifies, logged and leaving the row eligible for later keys), or
 * an ended exchange (`refuse`).
 */
type AccumulationFate = "drop" | "refuse";

/**
 * The fate a crossing of this key's accumulating candidates takes, decided from
 * the compiled steps of the key's elements and of the fields feeding them --
 * BEFORE any of those elements runs.
 *
 * A raw cell is one string and a compiled step is fixed for the whole run, so
 * every producer that can expand this row is knowable here. That is what makes
 * the fate a property of the (row, key) pair rather than of the moment the
 * crossing happens to land: an element order, or a crossing charged while the
 * expanding element is still being built, cannot move it.
 *
 * `refuse` unless every producer that can expand the key is a declared fan-out
 * producer. A producer outside {@link FAN_OUT_FUNCTION_NAMES} is outside the
 * width bound's rules (docs/spec/FAN_OUT_MATCHING.md, Fan-out matching) and stays
 * fail-closed however wide it went. A key no producer can expand at all names
 * none to bind a drop to, so it takes that same fail-closed default; what holds
 * such a key is the per-value ceiling on each of its elements
 * ({@link MAX_TRANSFORMED_VALUE_LENGTH}) rather than a crossing here.
 *
 * Both roles classify the same authored elements, so over ONE dataset the
 * sender and the receiver of a key reach the same verdict, and cannot end one
 * run with a dropped row and the other with a refusal. That scope is the
 * dataset's, not the exchange's -- each party classifies from its OWN local
 * standardization's field pipelines, so two partners whose local configs
 * realize a key's fields differently can classify the same key differently.
 */
function keyAccumulationFate(
  elements: ReadonlyArray<LinkageKeyElement>,
  dataset: StandardizedDataset,
): AccumulationFate {
  let listedProducer = false;
  for (const element of elements) {
    const field = dataset.getField(element.field)?.multiplicitySources;
    const transform = pipelineMultiplicitySources(
      compiledElementSteps(element.transform),
    );
    if (field?.unlisted === true || transform.unlisted) return "refuse";
    listedProducer ||= field?.listed === true || transform.listed;
  }
  return listedProducer ? "drop" : "refuse";
}

/**
 * @internal exported so the fail-closed safety check below is driven by a test
 * of its own: a correct classification leaves it unreachable, which is what
 * makes it a check rather than a branch a shape can be written for.
 *
 * The fate {@link keyAccumulationFate} settled, unless a step expanded a value
 * while unlisted -- which under a `drop` classification is a producer that
 * classification did not see as one at all. That is a fault in the
 * classification rather than a fate the row earned, so the crossing refuses
 * rather than dropping a row whose fan-out nothing declared.
 */
export function accumulationFateAtCharge(
  fate: AccumulationFate,
  unlistedProducerExpandedTheRow: boolean,
): AccumulationFate {
  return fate === "drop" && unlistedProducerExpandedTheRow ? "refuse" : fate;
}

/**
 * The key element whose candidates are accumulating, so the bound applied where
 * they are allocated ({@link applyStep}, and the row's candidate accumulation in
 * {@link buildKeyStrings}) can locate its refusal by the same issue path the
 * per-value ceiling uses, paired with the fate a crossing there takes. One per
 * (element, row) on the partner-authored path; the fate is the whole key's.
 */
interface CandidateAccumulationSite {
  readonly keyIndex: number | undefined;
  readonly elementIndex: number;
  readonly rowIndex: number;
  readonly fate: AccumulationFate;
}

// The byte limb again, measured while the candidates accumulate rather than on
// the finished projection. The row index and the total are derived integers and
// the path locates the element by index, so the message echoes neither the value
// nor the partner's free text. The total is whichever accumulation crossed --
// one step's output set, the row's retained candidates across the key's
// elements, or those candidates once an element's declared fuzzy comparison
// expanded them -- and the path names the element it was accumulating at, so
// the message states the key rather than attributing the whole total to that
// element.
//
// The fate here is the refusal, which is what a key {@link keyAccumulationFate}
// classifies `refuse` takes at either of its charges: one involving a producer
// unlisted in FAN_OUT_FUNCTION_NAMES, and one no producer can expand at all.
// A key classified `drop` takes {@link AccumulatedCandidatesDrop} at both.
function accumulatedCandidatesTooLongRefusal(
  site: CandidateAccumulationSite,
  accumulated: number,
): UsageError {
  return new UsageError(
    `a linkage key accumulated ${accumulated} characters of candidate ` +
      `values from row ${site.rowIndex} of your data ` +
      `(${keyElementPath(site.keyIndex, site.elementIndex)}), above the ` +
      `${MAX_ASSEMBLED_KEY_LENGTH_PER_ROW} characters of key strings this ` +
      "exchange builds for one row. Remove or narrow " +
      "the expanding step in the agreed linkage terms, declare fuzzy " +
      "comparisons on fewer of the key's elements, or shorten the field the " +
      "element reads.",
  );
}

// The drop a step's own expansion takes when it charges the accumulating total
// of a key classified `drop` past the cap, raised where the candidates are
// allocated so the expansion stops at the crossing rather than finishing a row
// that contributes nothing. It passes the total up to {@link buildKeyStrings},
// which owns a row's fate for the key round, and it reports no fault of the
// terms, so it is not a UsageError. That it reaches no operator is pinned by a
// test rather than asserted here: the class is unexported, and the shapes that
// raise it return a dropped row rather than propagating.
class AccumulatedCandidatesDrop extends Error {
  readonly accumulated: number;

  constructor(accumulated: number) {
    super("a declared fan-out expansion crossed the row's key-string bound");
    this.accumulated = accumulated;
  }
}

/**
 * The hard cap on the transform WORK one row may spend on a single key -- the
 * work limb beside the count limb ({@link MAX_KEY_STRINGS_PER_ROW}) and the
 * byte limb ({@link MAX_ASSEMBLED_KEY_LENGTH_PER_ROW}).
 *
 * Both limbs beside it charge what a row RETAINS, which is a bound on the bytes
 * the row holds and not on the work that produced them: a step that expands its
 * candidates toward the byte limb and a later step that collapses them onto one
 * string leave the row holding almost nothing while the engine allocated and
 * scanned the whole expansion, once per step and once per element, on every row
 * of the dataset. This limb charges what the row's steps PRODUCE and READ,
 * gross and monotone, so a collapse returns nothing to the budget.
 *
 * It is eight times the byte limb, so the two move together from one number.
 * The multiple is what leaves the byte limb reachable: the measured row that
 * limb's boundary is pinned on spends five times the byte cap retaining it,
 * since every character it keeps was produced, read into a following step, and
 * produced again. What an honest pipeline spends against this limb, and the
 * residual per-row CPU the limb leaves, are measured in
 * docs/spec/TRANSFORM_PARAMETER_BOUNDS.md rather than argued here. A row over
 * it takes the fate its key already has ({@link keyAccumulationFate}), like the
 * byte limb.
 */
const MAX_TRANSFORM_WORK_PER_ROW = 8 * MAX_ASSEMBLED_KEY_LENGTH_PER_ROW;

/**
 * The transform work one (record, key) has spent so far, in UTF-16 code units.
 *
 * One meter per (record, key) on the exchange path, and one per grading pass on
 * the display-time measurement, which shares the compiled pipeline
 * (`linkageSatisfiability.ts`). Monotone: a crossing is decided on the gross
 * total, so no collapse, dedupe or filter credits work back.
 *
 * @internal exported for the display-time grading pass, which opens one of its
 * own ({@link openTransformWorkMeter}).
 */
export interface TransformWorkMeter {
  spent: number;
}

/**
 * A meter for one (record, key) or one display-time grading pass.
 *
 * @internal read by `linkageSatisfiability.ts`.
 */
export function openTransformWorkMeter(): TransformWorkMeter {
  return { spent: 0 };
}

// The code units a step invocation produced: the value it returned, or every
// candidate of the set it expanded into, whether or not the accumulating set
// keeps them.
function producedCodeUnits(result: FieldValue): number {
  if (result === null) return 0;
  if (typeof result === "string") return result.length;
  return totalCandidateCharacters([...result]);
}

// The crossing raised where the budget runs out: the drop a key classified
// `drop` takes, and the only outcome the display-time measurement has, since
// that pass blanks the probe it was running and reports a breadth it could not
// measure. On the exchange path it reaches {@link buildKeyStrings}, which owns
// the row's fate for the key round; like the drop beside it, it reports no fault
// of the terms and so is not a UsageError.
class TransformWorkBudgetCrossed extends Error {
  readonly spent: number;
  readonly scanAt: LocatedTransformStep | undefined;

  constructor(spent: number, scanAt?: LocatedTransformStep) {
    super("the row's transform work crossed the per-row budget");
    this.spent = spent;
    this.scanAt = scanAt;
  }
}

/**
 * A step's place in the element transform that declares it, read by a refusal
 * that names the step.
 *
 * @internal the shape {@link applyStep} takes.
 */
export interface TransformStepLocation {
  readonly stepIndex: number;
  readonly functionName: string;
}

// A step located on the element-transform path, where the key and element are
// the site's.
interface LocatedTransformStep extends TransformStepLocation {
  readonly keyIndex: number | undefined;
  readonly elementIndex: number;
}

function locatedStepPath(step: LocatedTransformStep): string {
  return (
    `${keyElementPath(step.keyIndex, step.elementIndex)}` +
    `.transform[${step.stepIndex}], ` +
    transformFunctionLabel(step.functionName)
  );
}

function regexSearchBudgetRefusal(
  site: CandidateAccumulationSite,
  spent: number,
  step: LocatedTransformStep,
): UsageError {
  return new UsageError(
    `a linkage key spent ${spent} code units of transform work on row ` +
      `${site.rowIndex} of your data, above the ` +
      `${MAX_TRANSFORM_WORK_PER_ROW} one row may spend deriving one key, ` +
      "while a regular-expression step searched the value " +
      `(${locatedStepPath(step)}). Change or ` +
      "remove that step's pattern in the agreed linkage terms, or shorten " +
      "the field the element reads.",
  );
}

function runStandardizingFn(
  fn: StandardizingFn,
  value: string,
  work: TransformWorkMeter | undefined,
  site: CandidateAccumulationSite | undefined,
  provenance: FanOutProvenance | undefined,
  stepAt: TransformStepLocation | undefined,
): FieldValue {
  return "chargesSearch" in fn
    ? fn(value, scanBudget(work, site, provenance, stepAt))
    : fn(value);
}

// The budget a regex step charges its search to, on a path that runs one.
function scanBudget(
  work: TransformWorkMeter | undefined,
  site: CandidateAccumulationSite | undefined,
  provenance: FanOutProvenance | undefined,
  stepAt: TransformStepLocation | undefined,
): ScanBudget | undefined {
  if (work === undefined) return undefined;
  const scanAt =
    site === undefined || stepAt === undefined
      ? undefined
      : {
          ...stepAt,
          keyIndex: site.keyIndex,
          elementIndex: site.elementIndex,
        };
  return {
    remaining: MAX_TRANSFORM_WORK_PER_ROW - work.spent,
    charge: (units) =>
      chargeTransformWork(work, units, site, provenance, scanAt),
  };
}

// The work limb's refusal. The spent total and the row index are derived
// integers and the path locates the element the crossing landed at, so the
// message echoes neither this party's value nor the partner's free text, like
// the limbs beside it.
function transformWorkBudgetRefusal(
  site: CandidateAccumulationSite,
  spent: number,
): UsageError {
  return new UsageError(
    `a linkage key spent ${spent} code units of transform work on row ` +
      `${site.rowIndex} of your data ` +
      `(${keyElementPath(site.keyIndex, site.elementIndex)}), above the ` +
      `${MAX_TRANSFORM_WORK_PER_ROW} one row may spend deriving one key. ` +
      "Every step counts what it reads and produces, across all of the " +
      "key's elements. Remove or narrow the expanding step in " +
      "the agreed linkage terms, or declare fewer steps on the key's " +
      "elements.",
  );
}

// Charge `units` to the row's budget and stop its work where the budget runs
// out. Called at each site where a value is read or produced, so the crossing
// lands inside the step that spent it rather than once the element finishes.
//
// A meter with no `site` is the display-time measurement's: that pass runs no
// row and refuses nothing, so every crossing there is the blanked probe
// TransformWorkBudgetCrossed stands for. On the exchange path the fate is the
// key's own, read exactly as the byte limb reads it, so a row's outcome does not
// turn on which limb or which site the crossing landed at.
//
// `scanAt` is set where the charge is a regex step's search, so the crossing
// names that step; the fate is the same either way.
function chargeTransformWork(
  work: TransformWorkMeter | undefined,
  units: number,
  site: CandidateAccumulationSite | undefined,
  provenance: FanOutProvenance | undefined,
  scanAt?: LocatedTransformStep,
): void {
  if (work === undefined) return;
  work.spent += units;
  if (work.spent <= MAX_TRANSFORM_WORK_PER_ROW) return;
  if (
    site === undefined ||
    accumulationFateAtCharge(
      site.fate,
      provenance?.fromUnlistedFunction === true,
    ) === "drop"
  )
    throw new TransformWorkBudgetCrossed(work.spent, scanAt);
  if (scanAt !== undefined)
    throw regexSearchBudgetRefusal(site, work.spent, scanAt);
  throw transformWorkBudgetRefusal(site, work.spent);
}

/**
 * How many rows one key round reports in full, per kind of row line, before it
 * states the rest as a count. The bounds a drop is taken at, and the count that
 * makes a row wide, are crossed by the SHAPE of the terms and the data, so terms
 * that put every row over one of them reach every row: without a ceiling here the
 * operator's log holds one line per row per key, at a volume the partner's
 * authored terms choose. A handful of lines shows which rows and which bound; the
 * round's closing summaries ({@link summarizeKeyRoundDrops},
 * {@link summarizeKeyRoundWideRows}) state the totals the suppressed lines would
 * have counted out one at a time.
 */
export const MAX_ROW_LINES_PER_KEY_ROUND = 5;

// What one key round has counted at one of its row sinks: every row the sink
// reached, how many of those it named in a line of their own, and the total its
// last closing line stated. The last two are separate notions -- the
// individual-line allowance stops at MAX_ROW_LINES_PER_KEY_ROUND while the
// watermark follows the total -- so a round closed twice states each further row
// once and against the right number. One tally per ROUND rather than per key, so
// a sender and a receiver reading the same key object in one process keep their
// counts apart, and one per sink, so a round's drops and its wide rows spend
// their allowances independently.
interface KeyRoundRowTally {
  rows: number;
  reportedIndividually: number;
  summarizedThrough: number;
}

function newKeyRoundRowTally(): KeyRoundRowTally {
  return { rows: 0, reportedIndividually: 0, summarizedThrough: 0 };
}

// Count one row at a sink and answer whether the round still has an individual
// line to spend on it.
function chargeKeyRoundRowLine(tally: KeyRoundRowTally): boolean {
  tally.rows += 1;
  if (tally.reportedIndividually >= MAX_ROW_LINES_PER_KEY_ROUND) return false;
  tally.reportedIndividually += 1;
  return true;
}

// The counts a sink's closing line has left to state, or `undefined` where its
// individual lines and its earlier summaries already covered every row it
// counted. `sinceLastSummary` is set only past a round's first summary, which is
// the one measured against the individual-line allowance. Advancing the watermark
// to the counted total makes a close idempotent -- a second call has nothing left
// to state -- so a caller may close a round it has already closed, and a round
// that goes on counting past a close covers the further rows at its next one.
interface PendingKeyRoundRowSummary {
  readonly total: number;
  readonly beyondIndividualLines: number;
  readonly sinceLastSummary: number | undefined;
}

function takePendingKeyRoundRowSummary(
  tally: KeyRoundRowTally,
): PendingKeyRoundRowSummary | undefined {
  const covered = Math.max(tally.reportedIndividually, tally.summarizedThrough);
  if (tally.rows <= covered) return undefined;
  const summarizedThroughBefore = tally.summarizedThrough;
  tally.summarizedThrough = tally.rows;
  return {
    total: tally.rows,
    beyondIndividualLines: tally.rows - tally.reportedIndividually,
    sinceLastSummary:
      summarizedThroughBefore === 0
        ? undefined
        : tally.rows - summarizedThroughBefore,
  };
}

// A record whose candidate set for one key is too wide contributes nothing to
// that key's round and stays eligible for later keys, exactly as a record with no
// value for the key does. The row index and the derived counts name no value; the
// key name is partner-authored free text, so it is escaped at this sink.
function dropRowFromKeyRound(
  tally: KeyRoundRowTally,
  key: LinkageKey,
  index: number,
  reason: string,
): null {
  if (chargeKeyRoundRowLine(tally))
    logger.info(
      `row ${index}, key "${redactAndSanitizeForDisplay(key.name)}": ` +
        `${reason}, so the record contributes no value to this key's round ` +
        "and remains eligible for later keys",
    );
  return null;
}

// The round's closing line for the rows its drop sink counted but neither named
// individually nor already summarized, on the same logger and level those lines
// use. It names counts and the key alone, as they do.
function summarizeKeyRoundDrops(
  key: LinkageKey,
  tally: KeyRoundRowTally,
): void {
  const pending = takePendingKeyRoundRowSummary(tally);
  if (pending === undefined) return;
  const escapedName = redactAndSanitizeForDisplay(key.name);
  const eligibility =
    "; each contributes no value to this key's round and remains eligible " +
    "for later keys";
  if (pending.sinceLastSummary === undefined)
    logger.info(
      `key "${escapedName}": ${pending.total} rows dropped from this key's ` +
        `round, ${pending.beyondIndividualLines} of them beyond ` +
        `the ${MAX_ROW_LINES_PER_KEY_ROUND} reported individually` +
        eligibility,
    );
  else
    logger.info(
      `key "${escapedName}": ${pending.sinceLastSummary} ` +
        "further rows dropped from this key's round since its last summary, " +
        `${pending.total} in total` +
        eligibility,
    );
}

// The privacy advisory for a record whose assembled candidate set is wide, and
// which still contributes every one of those candidates to the round -- the
// counterpart of the drop sink above, coalesced the same way and for the same
// reason: the count that makes a row wide is a property of the partner-authored
// terms, so terms that widen every row would otherwise put one line per row in
// front of the operator. The row index and the count name no value; the key name
// is escaped as it is at the drop sink. The key is part of the agreed terms, so
// the remedy names the command that changes them with the partner.
const WIDE_ROW_PRIVACY_AND_REMEDY =
  "When both parties receive output, a row this wide tells your partner " +
  "more about it. To narrow it, change the key in the agreed terms with " +
  "'alcove terms update', or the cleaning steps in your configuration.";

function warnWideRowInKeyRound(
  tally: KeyRoundRowTally,
  key: LinkageKey,
  index: number,
  realized: number,
): void {
  if (!chargeKeyRoundRowLine(tally)) return;
  logger.warn(
    `row ${index}, key "${redactAndSanitizeForDisplay(key.name)}": ` +
      `produced ${realized} key strings. ${WIDE_ROW_PRIVACY_AND_REMEDY}`,
  );
}

// The wide-row sink's closing line, on the drop summary's own footing.
function summarizeKeyRoundWideRows(
  key: LinkageKey,
  tally: KeyRoundRowTally,
): void {
  const pending = takePendingKeyRoundRowSummary(tally);
  if (pending === undefined) return;
  const escapedName = redactAndSanitizeForDisplay(key.name);
  const privacy = `. ${WIDE_ROW_PRIVACY_AND_REMEDY}`;
  if (pending.sinceLastSummary === undefined)
    logger.warn(
      `key "${escapedName}": ${pending.total} rows produced more than ` +
        `${FAN_OUT_CANDIDATES_PER_ELEMENT} key strings in this key's round, ` +
        `${pending.beyondIndividualLines} of them beyond the ` +
        `${MAX_ROW_LINES_PER_KEY_ROUND} reported individually` +
        privacy,
    );
  else
    logger.warn(
      `key "${escapedName}": ${pending.sinceLastSummary} further rows ` +
        "produced more than " +
        `${FAN_OUT_CANDIDATES_PER_ELEMENT} key strings in this key's round ` +
        `since its last summary, ${pending.total} in total` +
        privacy,
    );
}

/**
 * How one party reads one key, all of it fixed for the whole run: the key's
 * elements in authored order, the positions of a `swap` pair whose values are
 * sorted at assembly, the fuzzy expansion each position applies under this
 * party's role, and the fate a crossing of the accumulating bound determines
 * ({@link keyAccumulationFate}).
 *
 * Nothing here varies with the row, so a caller iterating a key's rows
 * ({@link StandardizedKeyIterable}) reads it once rather than repeating the walk
 * over every element's compiled steps per row.
 *
 * The plan is also what makes a round a scope the drop sink can count against:
 * the rows one plan builds are one key's round, and `drops` accumulates across
 * them.
 */
interface KeyReadPlan {
  readonly elements: LinkageKeyElement[];
  /**
   * The two positions of a key's `swap`, lower first, whose values each
   * assembled combination places in sorted order ({@link assembleKeyStrings}).
   * The same on both parties, so neither builds a second order.
   */
  readonly sortedPair: [number, number] | undefined;
  readonly fuzzyExpansions: ReadonlyArray<GenerateFuzzyComparisons | undefined>;
  readonly fate: AccumulationFate;
  /**
   * The candidate values one record may contribute to this key's round: the
   * width the agreed terms declare ({@link declaredKeyWidth}) times this
   * party's local fan-out factor -- the multiple by which its declared record
   * count is scaled. The product of the two is exactly this party's share of
   * the key's value slots per record, so a row within this bound can never
   * outgrow the slot bound the partner derives.
   */
  readonly width: number;
  readonly drops: KeyRoundRowTally;
  /**
   * The rows this round assembled a wide candidate set for, counted at the
   * privacy advisory's own sink so its allowance and its closing line are
   * independent of the drops beside it: a round can drop rows and widen others,
   * and neither total is a slice of the other.
   */
  readonly wideRows: KeyRoundRowTally;
}

// The expansion each element position actually applies, positionally aligned with
// `elements`. A receiver-only kind ({@link expandsOnReceiverOnly}) resolves to
// `undefined` on the sender, which builds that element's exact value alone; every
// other declaration resolves to itself on both parties.
function planFuzzyExpansions(
  elements: ReadonlyArray<LinkageKeyElement>,
  isReceiver: boolean,
): ReadonlyArray<GenerateFuzzyComparisons | undefined> {
  return elements.map((element) => {
    const kind = element.generateFuzzyComparisons;
    if (kind === undefined) return undefined;
    return !isReceiver && expandsOnReceiverOnly(kind) ? undefined : kind;
  });
}

// Sorting the swap pair's values compares like with like only where the pair's
// two positions declare the same transform and the same expansion -- the shape
// the terms schema requires (@alcove/linkage-terms/linkageTermsSchema). Reading it off the
// terms again here rather than trusting that rule keeps the assumption a check:
// a key assembled outside the schema is refused on both parties instead of
// sorting values from different transforms. The key path locates the offender,
// as the width refusals do, so the message echoes none of the partner's free
// text.
function assertSwapPairPositionsAgree(
  key: LinkageKey,
  keyIndex: number | undefined,
): void {
  if (!swapPairTransformsDiffer(key) && !swapPairFuzzyComparisonsDiffer(key))
    return;
  const site =
    keyIndex === undefined
      ? "a linkage key"
      : `the linkage key at linkage_keys[${keyIndex}]`;
  throw new UsageError(
    `${site} declares a swap whose two elements do not declare the same ` +
      "transform and generate_fuzzy_comparisons. Give the " +
      "swapped pair one transform and one expansion in the agreed linkage " +
      "terms.",
  );
}

function planKeyRead(
  key: LinkageKey,
  dataset: StandardizedDataset,
  isReceiver: boolean,
  keyIndex?: number,
): KeyReadPlan {
  const sortedPair = swapPairPositions(key.elements, key.swap);
  if (sortedPair !== undefined) assertSwapPairPositionsAgree(key, keyIndex);
  return {
    elements: key.elements,
    sortedPair,
    fuzzyExpansions: planFuzzyExpansions(key.elements, isReceiver),
    fate: keyAccumulationFate(key.elements, dataset),
    width:
      declaredKeyWidth(key, keyIndex) *
      localFanOutFactor(dataset.declaresFanOut),
    drops: newKeyRoundRowTally(),
    wideRows: newKeyRoundRowTally(),
  };
}

/**
 * Build the candidate key strings one record contributes to one linkage key
 * round, given a standardized dataset and a row index.
 *
 * Returns `null` when the record contributes nothing to the round: an element's
 * field value set is empty (the `NULL`/absent realization), or a candidate set a
 * function in {@link FAN_OUT_FUNCTION_NAMES} expanded exceeds the width the key
 * declares ({@link declaredKeyWidth}) or a magnitude bound on the key strings one
 * row builds, which is dropped the same way and logged.
 * Otherwise it returns the deduplicated cross-product across the elements'
 * candidate values -- one entry per distinct combination, and a set of more than
 * one entry is a fan-out (docs/spec/FAN_OUT_MATCHING.md, Fan-out matching).
 *
 * All returned strings belong to the same original row at `index`; the caller
 * is responsible for preserving that association when adding entries to the PSI
 * set.
 *
 * `isReceiver` controls which fuzzy expansions run. The receiver applies every
 * declared expansion; the sender does not apply one
 * {@link expandsOnReceiverOnly} classifies (see {@link planFuzzyExpansions}),
 * since one party building the whole set of one-transposition variants is what
 * that set is for, and the second party building them too would only double
 * the work (docs/notes/one-sided-fuzzy-expansion.md). A key's `swap` takes no
 * role: both parties place the pair's two values in sorted order, so records
 * whose two values agree and records whose two values are reversed build the
 * same string.
 *
 * `keyIndex` is this key's position in the agreed terms' `linkageKeys`, kept
 * only so a magnitude refusal ({@link MAX_TRANSFORMED_VALUE_LENGTH},
 * {@link MAX_ASSEMBLED_KEY_LENGTH_PER_ROW}) can locate the offending element by
 * the same issue path the terms-validation refusals use. A caller that holds one
 * key alone omits it and the path is rooted at the element.
 *
 * An element whose expansion this party applies contributes its whole candidate
 * set to the cross-product rather than a single value, so a fuzzy element
 * multiplies the row's key strings by its candidate count. The expansion runs on
 * the element's TRANSFORMED value (see the note at the expansion site), every
 * candidate flows through the same final NFC pass, and the assembled count is
 * bounded by {@link declaredKeyWidth} -- the width the agreed terms declare for
 * the key, which compounds its elements' factors -- under the
 * {@link MAX_KEY_STRINGS_PER_ROW} assembly cap, a row above either being
 * refused rather than narrowed.
 *
 * One call is a round of its own, so a drop it takes and a wide-row advisory it
 * raises are always reported in full: a caller building a whole round row by row
 * through this entry point reports one line per such row, where
 * {@link StandardizedKeyIterable} -- the round the exchange runs -- reports the
 * first {@link MAX_ROW_LINES_PER_KEY_ROUND} of each and summarizes the rest.
 * @internal
 */
export function buildKeyStrings(
  key: LinkageKey,
  dataset: StandardizedDataset,
  index: number,
  isReceiver = false,
  keyIndex?: number,
): Set<string> | null {
  const built = buildKeyStringsUnderPlan(
    key,
    planKeyRead(key, dataset, isReceiver, keyIndex),
    dataset,
    index,
    keyIndex,
  );
  return built === null ? null : new Set(built.values);
}

/**
 * The transform work one row spends deriving one key, in UTF-16 code units --
 * the total {@link MAX_TRANSFORM_WORK_PER_ROW} bounds, read off the same row
 * read {@link buildKeyStrings} runs. A row that crosses the budget throws
 * instead, stating its own total in the refusal.
 *
 * @internal exported so what a pipeline spends is measured by the tests that
 * pin it rather than computed from the charge rule.
 */
export function transformWorkSpentDerivingKey(
  key: LinkageKey,
  dataset: StandardizedDataset,
  index: number,
): number {
  const work = openTransformWorkMeter();
  readRowUnderPlan(
    key,
    planKeyRead(key, dataset, false, undefined),
    dataset,
    index,
    undefined,
    work,
  );
  return work.spent;
}

// The row build under a plan the caller already holds. Unexported, and the
// entry point above takes no plan: a caller-supplied fate would be a lever for
// reading a key this build classifies `refuse` as a `drop` instead.
//
// The work limb's drop is caught here rather than inside the read below, so a
// crossing at any of the sites that charge it leaves the row by the one path a
// dropped row leaves by.
function buildKeyStringsUnderPlan(
  key: LinkageKey,
  plan: KeyReadPlan,
  dataset: StandardizedDataset,
  index: number,
  keyIndex: number | undefined,
): DistinctValues | null {
  try {
    // One meter for the whole (record, key): what the key's elements spend
    // accumulates across them, since the element count is a partner-authored
    // multiplier like the step count.
    return readRowUnderPlan(
      key,
      plan,
      dataset,
      index,
      keyIndex,
      openTransformWorkMeter(),
    );
  } catch (err) {
    if (!(err instanceof TransformWorkBudgetCrossed)) throw err;
    return dropRowFromKeyRound(
      plan.drops,
      key,
      index,
      `spends ${err.spent} code units of transform work on this key's ` +
        `declared fan-out, more than the ${MAX_TRANSFORM_WORK_PER_ROW} one ` +
        "row may spend deriving one key" +
        (err.scanAt === undefined
          ? ""
          : `, crossing it while a regular-expression step searched the ` +
            `value (${locatedStepPath(err.scanAt)})`),
    );
  }
}

function readRowUnderPlan(
  key: LinkageKey,
  {
    elements,
    sortedPair,
    fuzzyExpansions,
    fate,
    width,
    drops,
    wideRows,
  }: KeyReadPlan,
  dataset: StandardizedDataset,
  index: number,
  keyIndex: number | undefined,
  work: TransformWorkMeter,
): DistinctValues | null {
  const elementValues: string[][] = [];
  // Whether a fuzzy expansion this party applies actually widened the row, which
  // is what routes the width bound below to its refusal. Measured on the
  // expansion's own output rather than on the declaration: a kind that emits no
  // candidate for this value leaves the row exactly as wide as the producers
  // beside it made it, and the fate is theirs.
  let fuzzyWidened = false;
  // Whether any element contributed several candidates before fuzzy expansion --
  // the fan-out signature -- and, with the provenance beside it, what decides
  // whether the row is dropped or refused at the ASSEMBLED limbs, which run once
  // every element exists and so read what the row actually realized.
  let fansOut = false;
  // Which producer realized that multiplicity, accumulated across the row's
  // elements: the drop binds the DECLARED producers alone (see the drop sites).
  const provenance: FanOutProvenance = { fromUnlistedFunction: false };

  // The candidate characters this ROW's elements have retained so far. The
  // assembled projection below is reachable only once every element's candidates
  // exist, and an element transform runs once per realized field value, so a
  // step that amplifies a short value builds one amplified candidate per value
  // here without ever expanding one of them -- multiplicity the per-value
  // ceiling does not see. One total across the elements, not one per element:
  // what the bound holds is the row's live candidate set, and a per-element
  // total would let the element count (MAX_KEY_ELEMENTS) multiply the cap.
  let rowCandidateCharacters = 0;

  for (const [elementIndex, element] of elements.entries()) {
    const field = dataset.getField(element.field);
    const raw = dataset.keyValues(element.field, index);
    if (raw.length === 0) return null;
    if (field?.fanOutFromUnlistedFunction(index))
      provenance.fromUnlistedFunction = true;

    const site: CandidateAccumulationSite = {
      keyIndex,
      elementIndex,
      rowIndex: index,
      fate,
    };

    // A record contributes each DISTINCT candidate once, so duplicates collapse
    // as they land rather than multiplying the cross-product the width bound
    // measures: two raw values can transform to the same string, and two splits
    // can share a part. Charging the row's total on what the set RETAINS
    // (addCandidate, the footing the steps inside the element use) is what keeps
    // a collapsing transform -- every value of a multi-value cell mapped to one
    // candidate -- from being charged once per value for bytes the row holds
    // once.
    const transformed = new DistinctValues({ scanUpTo: SCAN_UP_TO_VALUES });
    try {
      for (const v of raw) {
        // The cell the element reads is the work its steps are handed, and it is
        // the whole of an element's work where the element declares no step at
        // all.
        chargeTransformWork(work, v.length, site, provenance);
        const realized = applyElementTransform(
          v,
          element.transform,
          provenance,
          site,
          work,
        );
        // Added one at a time, never spread into a call: a spread passes the
        // candidates as arguments, and a field realizing one candidate per value
        // can hand this loop more of them than the engine accepts (measured
        // between 125,000 and 150,000 here, fewer wherever the stack is
        // smaller), which raises a RangeError in place of the assembly cap's
        // refusal below -- fail-closed, but reporting a fault the row does not
        // have.
        //
        // Each lone surrogate is replaced with U+FFFD here, where a candidate
        // enters the element's set, so the dedup, the caps and the swap pair's
        // sort below all read the string the two engine backends encode (a
        // `substring` can split an astral character into one, which the
        // backends would otherwise encode differently). A replacement is one
        // code unit for one, so the lengths the caps count do not move.
        for (const candidate of realized)
          rowCandidateCharacters += addCandidate(
            transformed,
            replaceLoneSurrogates(candidate),
          );
        // The same key fate the charge inside a step takes, so a row's outcome
        // does not turn on which of the two the crossing lands at either.
        if (rowCandidateCharacters > MAX_ASSEMBLED_KEY_LENGTH_PER_ROW) {
          if (
            accumulationFateAtCharge(fate, provenance.fromUnlistedFunction) ===
            "drop"
          )
            return dropRowFromKeyRound(
              drops,
              key,
              index,
              `accumulates ${rowCandidateCharacters} characters of candidate ` +
                "values across the key's elements, more than the " +
                `${MAX_ASSEMBLED_KEY_LENGTH_PER_ROW} characters of key ` +
                "strings this exchange builds for one row",
            );
          throw accumulatedCandidatesTooLongRefusal(
            site,
            rowCandidateCharacters,
          );
        }
      }
    } catch (err) {
      if (!(err instanceof AccumulatedCandidatesDrop)) throw err;
      return dropRowFromKeyRound(
        drops,
        key,
        index,
        `accumulates ${err.accumulated} characters of candidate values as a ` +
          "step runs over the values this key's declared fan-out expands, " +
          `more than the ${MAX_ASSEMBLED_KEY_LENGTH_PER_ROW} characters of ` +
          "key strings this exchange builds for one row",
      );
    }
    if (transformed.size === 0) return null;

    const candidates = transformed.values;
    if (candidates.length > 1) fansOut = true;

    // Fuzzy expansion runs AFTER the element transform, on the value that would
    // otherwise have been hashed. The transform is what puts a value in the
    // canonical space the partner's own value occupies, and a candidate can only
    // ever match there: `adjacent_years` needs the year at a known offset, which
    // only a parse_date transform guarantees, and expanding first would then feed
    // each candidate back through a pipeline free to collapse several to one
    // string or filter one to null -- shrinking the declared candidate set
    // silently.
    //
    // The expansion is the ROLE-KEYED one the plan resolved, not the element's
    // raw designation: a receiver-only kind builds candidates on the receiver
    // and the exact value alone on the sender (see planFuzzyExpansions).
    const fuzzy = fuzzyExpansions[elementIndex];
    if (fuzzy === undefined) {
      const declared = element.generateFuzzyComparisons;
      if (declared !== undefined && checksInputWithoutExpanding(declared))
        for (const value of candidates)
          assertFuzzyExpansionAccepts(value, declared);
      elementValues[elementIndex] = candidates;
      continue;
    }
    // The element retains the expanded list in place of the candidates charged
    // above, so the row's total is corrected to what it RETAINS: a total left
    // at the pre-expansion figure would let a row sitting at the cap hold
    // whatever the expansion multiplied the earlier elements into. The list is
    // charged rather than its distinct values, since the cross-product reads
    // the list and deduplicates only the assembled strings.
    //
    // One value at a time rather than a flatMap over the whole list, charged as
    // the candidates land: expanding the list in one call allocates the
    // element's entire expansion before any total is read, which is the
    // allocation this charge refuses. The transient at a crossing is one
    // value's expansion, bounded by the kind's ceiling and
    // MAX_FUZZY_EXPANSION_INPUT_LENGTH without reference to the row.

    // The refusal for a value the kind cannot expand is read over the whole
    // pre-expansion list first, because the loop below can settle the row at
    // the accumulating bound before it reaches a later value -- which would
    // leave whether the operator hears about an unexpandable value to where in
    // the element's candidate order it sits. The list is already charged and
    // bounded by the row cap, so the pass allocates nothing.
    for (const value of candidates) assertFuzzyExpansionAccepts(value, fuzzy);
    rowCandidateCharacters -= totalCandidateCharacters(candidates);
    const expanded: string[] = [];
    for (const value of candidates) {
      // The expansion is charged what it reads and what it produces, like a
      // step: it replicates the element's work once per candidate the earlier
      // producers left, which is the same multiplier a step runs under.
      chargeTransformWork(work, value.length, site, provenance);
      for (const candidate of expandFuzzyComparisons(value, fuzzy)) {
        expanded.push(candidate);
        rowCandidateCharacters += candidate.length;
        chargeTransformWork(work, candidate.length, site, provenance);
      }
      if (rowCandidateCharacters > MAX_ASSEMBLED_KEY_LENGTH_PER_ROW) {
        if (
          accumulationFateAtCharge(fate, provenance.fromUnlistedFunction) ===
          "drop"
        )
          return dropRowFromKeyRound(
            drops,
            key,
            index,
            `accumulates ${rowCandidateCharacters} characters of candidate ` +
              "values once this key's fuzzy comparisons expand them, more " +
              `than the ${MAX_ASSEMBLED_KEY_LENGTH_PER_ROW} characters of ` +
              "key strings this exchange builds for one row",
          );
        throw accumulatedCandidatesTooLongRefusal(site, rowCandidateCharacters);
      }
    }
    if (expanded.length > candidates.length) fuzzyWidened = true;
    elementValues[elementIndex] = expanded;
  }

  // Dropping on exceedance is normative for the DECLARED fan-out producers and
  // for them alone -- every rule of docs/spec/FAN_OUT_MATCHING.md (Fan-out matching)
  // binds `split_on`. Multiplicity any other function realized is outside that
  // rule and stays fail-closed at both bounds below: it is never traded for a
  // completed run that matches fewer records than the terms describe, but
  // passed to the strategy (count-only and single-pass refuse it; the cascade
  // does not), or refused here when the row cannot be assembled at all.
  const dropsOnExceedance = fansOut && !provenance.fromUnlistedFunction;

  // Bound the cross-product BEFORE materializing it: it multiplies each element's
  // candidate count, so a few wide elements multiply into a per-row set large
  // enough to exhaust memory as it is built. The count is a product of array
  // lengths, so it is known without allocating the product itself.
  //
  // A row this wide is over the key's declared width too, once assembled, in
  // every case but one: distinct combinations that concatenate to the same string
  // could in principle collapse a large product into a small candidate set. That
  // collapse is not measurable without the allocation this cap exists to prevent,
  // so a fan-out row is dropped on the projected count -- the same treatment an
  // over-width row gets, and never the run refusal, which the fan-out path does
  // not take, by design (docs/spec/FAN_OUT_MATCHING.md, The width bound). Fuzzy
  // expansion keeps the refusal, the fate it takes at the width bound below too,
  // as does multiplicity from a function outside FAN_OUT_FUNCTION_NAMES.
  // Sorting a swap pair reorders the values inside each combination and adds
  // none, so the projections below bound a swapped key as they bound any other.
  const projectedKeyStrings = elementValues.reduce(
    (count, values) => count * values.length,
    1,
  );
  if (projectedKeyStrings > MAX_KEY_STRINGS_PER_ROW) {
    if (!dropsOnExceedance)
      throw keyStringFanOutCapRefusal(projectedKeyStrings, keyIndex);
    return dropRowFromKeyRound(
      drops,
      key,
      index,
      `expands into ${projectedKeyStrings} key-string combinations, more than ` +
        `the ${MAX_KEY_STRINGS_PER_ROW} this exchange assembles for one row`,
    );
  }

  // The byte limb of the same projection, on the counts and candidate lengths
  // already in hand: each of the projectedKeyStrings combinations holds one
  // candidate from every element, so element i contributes its whole candidate
  // total once per combination that selects from it -- the exact assembled
  // total, without materializing the product the count limb just bounded (which
  // is what keeps the multiplication small enough to be exact).
  //
  // Both limbs take the same fate. Dropping is normative for the declared
  // fan-out producers, and a row must not take different fates depending on
  // which limb of one projection fired.
  const projectedKeyStringLength = elementValues.reduce(
    (total, values) =>
      total +
      (projectedKeyStrings / values.length) * totalCandidateCharacters(values),
    0,
  );
  if (projectedKeyStringLength > MAX_ASSEMBLED_KEY_LENGTH_PER_ROW) {
    if (!dropsOnExceedance)
      throw keyStringLengthCapRefusal(projectedKeyStringLength, keyIndex);
    return dropRowFromKeyRound(
      drops,
      key,
      index,
      `assembles ${projectedKeyStringLength} characters of key strings, more ` +
        `than the ${MAX_ASSEMBLED_KEY_LENGTH_PER_ROW} this exchange builds ` +
        "for one row",
    );
  }

  // Final NFC pass on the assembled key. Each part is already NFC, but this is
  // the one chokepoint every PSI key string flows through, so it also covers the
  // element-transform path (which assembles keys outside runCompiledPipeline) and
  // the case where concatenating two NFC parts crosses a base + combining-mark
  // boundary that itself composes (NFC is not closed under concatenation).
  // Every part is well-formed here (pinned by keyStringAssembly.test.ts), so the joined key string is too.
  const result = new DistinctValues({ scanUpTo: SCAN_UP_TO_VALUES });
  for (const keyString of assembleKeyStrings(elementValues, sortedPair))
    result.add(keyString.normalize("NFC"));

  // The width bound is measured on the assembled, DEDUPLICATED candidate set,
  // which is what a record contributes to the round, and it binds both candidate
  // producers, each on the fate its own exceedance rule names. A row that fans out
  // through a declared producer at all takes the drop, one that also expands
  // fuzzily included: the drop is that producer's normative behavior and a row
  // must not take two fates for one crossing. A row only a fuzzy expansion widened
  // is refused, on the same footing as the projection caps above -- the width this
  // key declares is the cap itself (KeyReadPlan.width), so contributing part of a
  // wider set would match on less than the terms declare while every derived bound
  // was computed as though the whole set fit.
  if (result.size > width) {
    if (dropsOnExceedance)
      return dropRowFromKeyRound(
        drops,
        key,
        index,
        `realizes ${result.size} candidate values, more than the ` +
          `${width} one record may contribute to this key`,
      );
    if (fuzzyWidened) throw fuzzyWidthCapRefusal(result.size, width, keyIndex);
  }

  // The operator advisory is a gate of its own, on the fan-out cap rather than
  // on the width the key declares: a row is called wide at the same count
  // whatever its key's width, where reading the width would put a privacy line
  // in front of the operator for every row two candidates wide on a width-1 key.
  if (result.size > FAN_OUT_CANDIDATES_PER_ELEMENT)
    warnWideRowInKeyRound(wideRows, key, index, result.size);

  return result;
}

// --- Standardized key iterable ----------------------------------------------

/**
 * The key iterable for one round of a run (`linkageRounds`), read in this
 * party's role: on the lacking role's half of a key with a missing-field
 * condition, only the records lacking the condition's field.
 */
export function roundKeyIterable(
  round: LinkageRound,
  dataset: StandardizedDataset,
  rowCount: number,
  isReceiver: boolean,
  reportRows = true,
): StandardizedKeyIterable {
  return new StandardizedKeyIterable(
    round.key,
    dataset,
    rowCount,
    isReceiver,
    round.keyIndex,
    reportRows,
    roundRequiresMissingField(round, isReceiver),
  );
}

/**
 * An {@link IndexableIterable} over a single {@link LinkageKey} round,
 * bridging the {@link StandardizedDataset} + {@link buildKeyStrings} pipeline
 * to the `Array<IndexableIterable<KeyCandidates>>` interface required by
 * `linkViaPSI` and `linkViaSinglePassPSI`.
 *
 * Per-row behaviour, the three {@link KeyCandidates} cases:
 * - `null` from {@link buildKeyStrings} -> `undefined` (record excluded from
 *   this round, and eligible for later keys).
 * - Singleton `Set<string>` -> the one string, unwrapped.
 * - Multi-value `Set<string>` -> the whole set, every candidate the record
 *   realized. Narrowing it here would match on less than the terms declare;
 *   both linkage strategies match the whole set.
 */
export class StandardizedKeyIterable {
  [index: number]: KeyCandidates;

  readonly length: number;
  private readonly key: LinkageKey;
  private readonly dataset: StandardizedDataset;
  private readonly isReceiver: boolean;
  private readonly keyIndex: number | undefined;
  private readonly reportRows: boolean;
  private readonly onlyRecordsLacking: string | undefined;
  // Read at the first row rather than in the constructor, so an element
  // transform that does not compile refuses from the row read rather than from
  // the construction of the round's iterables.
  private plan: KeyReadPlan | undefined;

  /**
   * @param reportRows - Whether the rows this round drops or finds wide are
   *   reported; false for a read that only sizes the round ahead of it.
   * @param onlyRecordsLacking - A field this round is built only for records
   *   lacking: a row with a value a key reads for it
   *   ({@link StandardizedDataset.keyValues}) contributes nothing. Set on the
   *   lacking role's half of a key with a missing-field condition
   *   (`roundRequiresMissingField`).
   */
  constructor(
    key: LinkageKey,
    dataset: StandardizedDataset,
    rowCount: number,
    isReceiver = false,
    keyIndex?: number,
    reportRows = true,
    onlyRecordsLacking?: string,
  ) {
    this.key = key;
    this.dataset = dataset;
    this.length = rowCount;
    this.isReceiver = isReceiver;
    this.keyIndex = keyIndex;
    this.reportRows = reportRows;
    this.onlyRecordsLacking = onlyRecordsLacking;

    return new Proxy(this, {
      get: (target, prop, receiver) => {
        if (prop === Symbol.iterator)
          return target[Symbol.iterator].bind(target);
        if (prop === "length") return target.length;
        if (typeof prop === "string" && /^[0-9]+$/.test(prop))
          return target.at(Number(prop));
        return Reflect.get(target, prop, receiver);
      },
    });
  }

  private valueAt(index: number): KeyCandidates {
    if (
      this.onlyRecordsLacking !== undefined &&
      this.dataset.keyValues(this.onlyRecordsLacking, index).length > 0
    )
      return undefined;
    if (this.plan === undefined) {
      this.plan = planKeyRead(
        this.key,
        this.dataset,
        this.isReceiver,
        this.keyIndex,
      );
      // A tally whose individual lines are spent reports no row; left unclosed,
      // it states no summary either.
      if (!this.reportRows) {
        this.plan.drops.reportedIndividually = MAX_ROW_LINES_PER_KEY_ROUND;
        this.plan.wideRows.reportedIndividually = MAX_ROW_LINES_PER_KEY_ROUND;
      }
    }
    const result = buildKeyStringsUnderPlan(
      this.key,
      this.plan,
      this.dataset,
      index,
      this.keyIndex,
    );
    // An empty set is the record-excluded sentinel like `null`, and a singleton
    // is unwrapped, so a set that survives to a consumer always holds two or
    // more candidates. `""` is a real value and reaches the round as one.
    if (result === null || result.size === 0) return undefined;
    if (result.size === 1) return result.values[0];
    return new Set(result.values);
  }

  *[Symbol.iterator](): Iterator<KeyCandidates> {
    for (let i = 0; i < this.length; i++) {
      yield this.valueAt(i);
    }
  }

  at(index: number): KeyCandidates {
    if (index < 0 || index >= this.length) return undefined;
    return this.valueAt(index);
  }

  /**
   * Close the round's per-row reporting, emitting one summary line per sink for
   * the rows it counted past the {@link MAX_ROW_LINES_PER_KEY_ROUND} it reported
   * in full: the rows dropped from the round, and the rows whose assembled
   * candidate set was wide enough to raise the privacy advisory. Each sink is
   * silent where it counted nothing, or few enough to have reported every one,
   * and each is idempotent. A round read on past a close covers the rows it
   * counts after it at its next close, against the total that line stated.
   *
   * The consumer calls it: a round is read by index as well as by iteration
   * (the cascade reads only the rows still unmatched after the previous key), so
   * the rows this round will be asked for are the consumer's to know, not this
   * object's.
   *
   * The two lines go to one logger, each caught on its own, so a sink that
   * refuses one still receives the other; this method never throws.
   */
  closeRowReporting(): void {
    if (this.plan === undefined) return;
    try {
      summarizeKeyRoundDrops(this.key, this.plan.drops);
    } catch {
      // Nothing to report it through: the reporting channel is what failed.
    }
    try {
      summarizeKeyRoundWideRows(this.key, this.plan.wideRows);
    } catch {
      // Nothing to report it through: the reporting channel is what failed.
    }
  }
}
