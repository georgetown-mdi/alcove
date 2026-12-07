import type { LinkageTerms } from "./linkageTermsSchema.js";
import type { TransformParamRefusalOptions } from "./transformParamTypes.js";
import {
  frozenLookupTable,
  frozenLookupTableEntry,
} from "../utils/frozenLookupTable.js";
import {
  compileLinearRegex,
  inDialectWeightedSize,
  MAX_TRANSFORM_PATTERN_WEIGHTED_SIZE,
} from "../utils/linearRegex.js";

export { MAX_TRANSFORM_PATTERN_WEIGHTED_SIZE };

// Refuses a partner-supplied transform pattern outside the linear-time
// engine's dialect or over its weighted-size cap at terms validation, before
// either party commits. See
// docs/spec/TRANSFORM_REGEX_DIALECT.md#transform-regular-expression-dialect and
// docs/spec/TRANSFORM_REGEX_DIALECT.md#transform-regex-linear-time-dialect.

/**
 * The `params` key for the raw pattern of each standardization function
 * whose descriptor has `tier: "regex"`, a set a parity test keeps equal.
 */
export const REGEX_STEP_PATTERN_PARAM = frozenLookupTable({
  replace_regex: "pattern",
  extract_regex: "pattern",
  filter_regex: "pattern",
  split_on: "delimiter",
});

/**
 * The `params` key for the raw pattern of a step naming the
 * partner-authored `functionName`, or `undefined`, including for a name such
 * as `constructor` that only `Object.prototype` has.
 */
export function regexStepPatternParam(
  functionName: string,
): string | undefined {
  return frozenLookupTableEntry(REGEX_STEP_PATTERN_PARAM, functionName);
}

/**
 * Monotonic-clock budget, in milliseconds, for the conformance walks over one
 * terms set, its transform patterns and then its name-constraint classes,
 * since keys x elements x steps can make compilation itself a denial of
 * service; patterns left when it runs out are refused.
 */
const REGEX_DIALECT_TOTAL_BUDGET_MS = 2000;

/** Why {@link patternRefusal} refused one pattern. */
export type PatternRefusal =
  { reason: "nonconformant" } | { reason: "size"; weightedSize: number };

const NONCONFORMANT_PATTERN: PatternRefusal = Object.freeze({
  reason: "nonconformant",
});

/**
 * Why `pattern` is refused, or `undefined` when it compiles under the engine
 * within {@link MAX_TRANSFORM_PATTERN_WEIGHTED_SIZE}: the one check, from one
 * compile, that the terms gate, the step editor, and the name-constraint class
 * share. The engine's cache keeps only a pattern this admits.
 */
export function patternRefusal(pattern: string): PatternRefusal | undefined {
  const weightedSize = inDialectWeightedSize(pattern);
  if (weightedSize === undefined) return NONCONFORMANT_PATTERN;
  return weightedSize > MAX_TRANSFORM_PATTERN_WEIGHTED_SIZE
    ? { reason: "size", weightedSize }
    : undefined;
}

/**
 * The pattern the name-constraint check compiles for an `allowedCharacters`
 * class: the class anchored at both ends, with a leading `^` escaped to a
 * literal caret, since as class negation it would invert the check, and a `-`
 * right after it escaped too, so it is read as a literal rather than a range.
 * Built in one place so the schema checks the pattern the check runs.
 */
export function allowedCharactersPattern(allowedCharacters: string): string {
  let classBody = allowedCharacters;
  if (allowedCharacters.startsWith("^-"))
    classBody = `\\^\\-${allowedCharacters.slice(2)}`;
  else if (allowedCharacters.startsWith("^"))
    classBody = `\\^${allowedCharacters.slice(1)}`;
  return `^[${classBody}]$`;
}

/**
 * The size refusal the terms gate, the step editor, and the name-constraint
 * class show for a pattern of `weightedSize` over
 * {@link MAX_TRANSFORM_PATTERN_WEIGHTED_SIZE}.
 */
export function transformPatternSizeMessage(weightedSize: number): string {
  return (
    `is too large: its size is ${weightedSize} (compiled instructions times ` +
    "one plus the number of capture groups), over the limit of " +
    `${MAX_TRANSFORM_PATTERN_WEIGHTED_SIZE}. A pattern with fewer or smaller ` +
    "counted repeats, or fewer capture groups, fits"
  );
}

/**
 * Whether the in-dialect `split_on` delimiter matches the empty string. One
 * that does can match between two characters without consuming either, so a
 * split on it can leave single characters: the empty delimiter, `-*`, `|`, and
 * `\B` each split `smith` into its five letters. Throws on a pattern outside
 * the dialect, as {@link compileLinearRegex} does.
 */
export function splitDelimiterMatchesEmptyString(delimiter: string): boolean {
  return compileLinearRegex(delimiter).matches("");
}

const EMPTY_MATCHING_DELIMITER_STATEMENT =
  "must not match the empty string, which can split a value into single " +
  "characters";

const EMPTY_MATCHING_DELIMITER_REMEDY =
  "write a delimiter that always matches at least one character, such as -+ " +
  "rather than -*";

/**
 * The refusal of a `split_on` delimiter {@link splitDelimiterMatchesEmptyString}
 * holds for. It names the step's function and param and interpolates nothing
 * the document wrote; the issue path locates the step. The remedy is for the
 * party who wrote the document, as the declared-type refusal's is.
 */
export function emptyMatchingDelimiterMessage(
  options: TransformParamRefusalOptions,
): string {
  const head = `split_on delimiter ${EMPTY_MATCHING_DELIMITER_STATEMENT}`;
  return options.readerCanEditTheDocument
    ? `${head}; ${EMPTY_MATCHING_DELIMITER_REMEDY}`
    : head;
}

/**
 * {@link emptyMatchingDelimiterMessage} for a step editor's inline error, which
 * sits under the delimiter's own input and so names neither step nor param.
 */
export const EMPTY_MATCHING_DELIMITER_FIELD_MESSAGE = `${EMPTY_MATCHING_DELIMITER_STATEMENT}; ${EMPTY_MATCHING_DELIMITER_REMEDY}`;

/** Optional overrides for the conformance walk. */
interface RegexDialectBudget {
  /** Overrides {@link REGEX_DIALECT_TOTAL_BUDGET_MS}. */
  totalBudgetMs?: number;
  /**
   * Longest pattern compiled; a longer one is refused on length alone, since
   * compile cost grows with length and the budget cannot interrupt a compile.
   * The schema passes MAX_TRANSFORM_PATTERN_LENGTH; omitted (unit tests
   * only), none is refused.
   */
  maxPatternLength?: number;
  /**
   * The `performance.now()` reading the budget runs from, so walks over one
   * document share one budget; omitted, the walk's own start.
   */
  startedAt?: number;
}

/** Why {@link findTransformRegexRefusal} refused a terms set. */
export type TransformRegexRefusal =
  /** Outside the dialect, over the source-length bound, or left unchecked
   * when the time budget ran out. */
  | { reason: "nonconformant" }
  /** In the dialect but over {@link MAX_TRANSFORM_PATTERN_WEIGHTED_SIZE}. */
  | {
      reason: "size";
      keyIndex: number;
      elementIndex: number;
      stepIndex: number;
      /** The step param holding the pattern: a {@link REGEX_STEP_PATTERN_PARAM} value. */
      paramKey: string;
      weightedSize: number;
    }
  /** A `split_on` delimiter {@link splitDelimiterMatchesEmptyString} holds for. */
  | {
      reason: "empty-matching-delimiter";
      keyIndex: number;
      elementIndex: number;
      stepIndex: number;
    };

const NONCONFORMANT: TransformRegexRefusal = Object.freeze({
  reason: "nonconformant",
});

/**
 * The first reason to refuse a transform pattern in `terms`, or `undefined`:
 * outside the dialect, longer than `budget.maxPatternLength`, over
 * {@link MAX_TRANSFORM_PATTERN_WEIGHTED_SIZE}, a `split_on` delimiter matching
 * the empty string, or left when the time budget runs out. A pattern that is
 * omitted or not a string is left to the step schema's own checks;
 * `parse_date` is not screened. A refusal contains positions and counts, never
 * a partner-controlled value.
 */
export function findTransformRegexRefusal(
  terms: Pick<LinkageTerms, "linkageKeys">,
  budget: RegexDialectBudget = {},
): TransformRegexRefusal | undefined {
  const totalBudgetMs = budget.totalBudgetMs ?? REGEX_DIALECT_TOTAL_BUDGET_MS;
  const maxPatternLength = budget.maxPatternLength ?? Infinity;
  // Monotonic, so a backward system-clock step cannot leave the walk unbounded.
  const startedAt = budget.startedAt ?? performance.now();

  for (const [keyIndex, key] of terms.linkageKeys.entries()) {
    for (const [elementIndex, element] of key.elements.entries()) {
      for (const [stepIndex, step] of (element.transform ?? []).entries()) {
        const paramKey = regexStepPatternParam(step.function);
        if (paramKey === undefined) continue;
        const source = step.params?.[paramKey];
        // Left to transformParamTypes.ts: stringifying here would run a
        // partner-declared `toString`.
        if (typeof source !== "string") continue;

        if (performance.now() - startedAt >= totalBudgetMs)
          return NONCONFORMANT;
        if (source.length > maxPatternLength) return NONCONFORMANT;
        const refusal = patternRefusal(source);
        if (refusal?.reason === "nonconformant") return NONCONFORMANT;
        if (refusal?.reason === "size")
          return {
            reason: "size",
            keyIndex,
            elementIndex,
            stepIndex,
            paramKey,
            weightedSize: refusal.weightedSize,
          };
        // Read here rather than in the step schema: this walk bounds what
        // compiling a partner's pattern costs, and this compile is cached.
        if (
          step.function === "split_on" &&
          splitDelimiterMatchesEmptyString(source)
        )
          return {
            reason: "empty-matching-delimiter",
            keyIndex,
            elementIndex,
            stepIndex,
          };
      }
    }
  }
  return undefined;
}

/** Optional overrides for {@link findNameClassRefusal}. */
interface NameClassBudget extends Pick<
  RegexDialectBudget,
  "totalBudgetMs" | "startedAt"
> {
  /**
   * Longest class compiled; a longer one is skipped, since the field's own
   * length ceiling refuses it. The schema passes MAX_NAME_LENGTH; omitted
   * (unit tests only), none is skipped.
   */
  maxClassLength?: number;
}

/**
 * Why {@link findNameClassRefusal} refused the `allowedCharacters` class of
 * `linkageFields[fieldIndex]`: a {@link PatternRefusal} of its built pattern,
 * or `nonconformant` for a class left when the time budget ran out.
 */
export type NameClassRefusal = PatternRefusal & { fieldIndex: number };

/**
 * The first name field whose `allowedCharacters` class is refused, or
 * `undefined`: its {@link allowedCharactersPattern} fails {@link
 * patternRefusal}, or it is left when the time budget runs out. Passing the
 * transform walk's `startedAt` puts both walks under one budget.
 */
export function findNameClassRefusal(
  terms: Pick<LinkageTerms, "linkageFields">,
  budget: NameClassBudget = {},
): NameClassRefusal | undefined {
  const totalBudgetMs = budget.totalBudgetMs ?? REGEX_DIALECT_TOTAL_BUDGET_MS;
  const maxClassLength = budget.maxClassLength ?? Infinity;
  const startedAt = budget.startedAt ?? performance.now();

  for (const [fieldIndex, field] of terms.linkageFields.entries()) {
    if (field.type !== "first_name" && field.type !== "last_name") continue;
    const allowedCharacters = field.constraints?.allowedCharacters;
    if (typeof allowedCharacters !== "string") continue;
    if (allowedCharacters.length > maxClassLength) continue;

    if (performance.now() - startedAt >= totalBudgetMs)
      return { reason: "nonconformant", fieldIndex };
    const refusal = patternRefusal(allowedCharactersPattern(allowedCharacters));
    if (refusal !== undefined) return { ...refusal, fieldIndex };
  }
  return undefined;
}
