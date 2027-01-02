// Whether declared linkage terms can ever produce a value: the static, data-free
// half of standardization, run inside an exchange and by the apps ahead of one.
// The execution half is standardization.ts; the value-level companion is
// valueConstraints.ts.

import {
  chainDetailCauses,
  LinkageTermsUnsatisfiableError,
  OperatorConfigError,
  StandardizationTermsError,
  UsageError,
} from "@alcove/errors/errors";
import {
  separatorInSingleColumn,
  singleColumnDelimiterClause,
} from "@alcove/csv/csvDelimiter";
import {
  annotate,
  annotationKey,
  annotationOf,
} from "@alcove/errors/failureAnnotation";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import type {
  LinkageField,
  LinkageKey,
  LinkageTerms,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import type { ColumnMetadata } from "@alcove/linkage-terms/metadata";
import { DEFAULT_DATE_OUTPUT_FORMAT } from "@alcove/linkage-terms/keyElementWidth";
import { declaredFanOutFunction } from "@alcove/linkage-terms/fanOutFunctions";
import {
  candidateSetIsImplementedForStrategy,
  countOnlyStandardizationFanOutMessage,
  termsCandidateSetRefusal,
} from "@alcove/linkage-terms/linkageTermsPolicy";
import { frozenLookupTable } from "@alcove/linkage-terms/frozenLookupTable";
import { redactPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  applyStep,
  commitCompiledTransforms,
  compileSteps,
  fanOutDeclaredMessage,
  isTransformFunctionLabel,
  openTransformWorkMeter,
  parseDateFormat,
  renderDateOutput,
  resolveFieldColumns,
  STANDARDIZATION_FUNCTION_NAMES,
  stepCompileBudgetRefusalMessage,
  stepCompileRefusalMessage,
  stepCountRefusalMessage,
  uncompilableStepLabel,
  valueOverCeiling,
  YEAR_FORMAT_TOKENS,
} from "./standardization.ts";
import type {
  CompiledStep,
  FieldValue,
  Params,
  PendingCompiledTransforms,
  TransformWorkMeter,
} from "./standardization.ts";

/**
 * Each standardization output that names no linkage field in `terms` and each
 * step function that is not known, by its path in the block. Names are
 * interpolated raw, escaped once at the display sink.
 */
export function standardizationTermsProblems(
  standardization: Standardization,
  terms: Pick<LinkageTerms, "linkageFields">,
): Array<{ path: Array<string | number>; message: string }> {
  const fieldNames = new Set(terms.linkageFields.map((f) => f.name));
  return standardization.flatMap((t, index) => [
    ...(fieldNames.has(t.output)
      ? []
      : [
          {
            path: [index, "output"],
            message:
              `standardization output "${t.output}" does not match any ` +
              "linkage field name",
          },
        ]),
    ...(t.steps ?? []).flatMap((step, stepIndex) =>
      STANDARDIZATION_FUNCTION_NAMES.includes(step.function)
        ? []
        : [
            {
              path: [index, "steps", stepIndex, "function"],
              message:
                "unknown standardization function " +
                `"${step.function}" in transformation for "${t.output}"`,
            },
          ],
    ),
  ]);
}

/**
 * The messages of {@link standardizationTermsProblems}, empty when
 * `standardization` is consistent with `terms`.
 * @internal
 */
export function validateStandardizationAgainstTerms(
  standardization: Standardization,
  terms: LinkageTerms,
): string[] {
  return standardizationTermsProblems(standardization, terms).map(
    ({ message }) => message,
  );
}

/**
 * Throw when an authored standardization contradicts its linkage terms, the
 * check {@link validateStandardizationAgainstTerms} reports, at the mint
 * boundary and in {@link prepareForExchange}. Callers skip it for an absent
 * standardization, which is derived from the terms.
 *
 * @throws {StandardizationTermsError} a {@link UsageError}; its message names
 * only the authoring party's own outputs and functions.
 */
export function assertStandardizationMatchesTerms(
  standardization: Standardization,
  terms: LinkageTerms,
): void {
  const inconsistencies = validateStandardizationAgainstTerms(
    standardization,
    terms,
  );
  if (inconsistencies.length > 0)
    throw new StandardizationTermsError(
      "this configuration's standardization is inconsistent with its linkage " +
        `terms: ${inconsistencies.join("; ")}. Correct the standardization or ` +
        "the linkage terms so every transform output names a declared linkage " +
        "field and every step function is known.",
    );
}

/**
 * Refuse a per-(record, key) candidate set (a fan-out or a fuzzy expansion)
 * under a strategy that resolves none, and a fan-out this party's own
 * standardization declares under `psi-c`, before matching
 * (docs/spec/FAN_OUT_MATCHING.md#the-combinations-that-stay-unsupported, and docs/spec/PSI_C.md, Refusals
 * under count-only). Runs where terms are authored or minted, at prepare, and
 * at the run boundary; a parse already refuses the terms half
 * ({@link termsCandidateSetRefusal}).
 *
 * The local standardization half is refused here because a partner cannot
 * derive it. It throws {@link OperatorConfigError}, since no invitation contains a
 * standardization; the terms half throws {@link UsageError}, since the accept
 * path adopts the partner's keys. Neither message contains partner free text;
 * the count-only one names this party's own standardization output.
 * `standardization` is omitted where the caller no longer has one.
 */
export function assertFanOutImplemented(
  terms: LinkageTerms,
  standardization?: Standardization,
): void {
  const countOnly = terms.algorithm === "psi-c";
  if (!countOnly && candidateSetIsImplementedForStrategy(terms.linkageStrategy))
    return;
  for (const transformation of standardization ?? []) {
    const declared = declaredFanOutFunction(transformation.steps);
    if (declared !== undefined)
      throw new OperatorConfigError(
        countOnly
          ? countOnlyStandardizationFanOutMessage({
              functionName: declared,
              output: transformation.output,
            })
          : fanOutDeclaredMessage(declared),
      );
  }
  const termsRefusal = termsCandidateSetRefusal(terms);
  if (termsRefusal !== undefined) throw new UsageError(termsRefusal);
}

/**
 * The most transform steps one document may declare across its standardization
 * and every linkage-key element, checked before anything compiles so the
 * verdict is the same on every machine
 * (docs/spec/TRANSFORM_REGEX_DIALECT.md#transform-regex-linear-time-dialect).
 */
const TRANSFORM_COMPILE_MAX_STEPS = 512;

/**
 * Wall-clock budget, in milliseconds, for compiling one document's steps under
 * {@link TRANSFORM_COMPILE_MAX_STEPS}; steps past it are refused unchecked
 * (docs/spec/TRANSFORM_REGEX_DIALECT.md#transform-regex-linear-time-dialect).
 */
const TRANSFORM_COMPILE_TOTAL_BUDGET_MS = 2000;

/** Overrides for the compile walk's bounds, so tests can drive both refusals. */
interface TransformCompileBudget {
  /** See {@link TRANSFORM_COMPILE_TOTAL_BUDGET_MS}. */
  totalBudgetMs?: number;
  /** See {@link TRANSFORM_COMPILE_MAX_STEPS}. */
  maxSteps?: number;
}

/**
 * Which of {@link assertTransformsCompile}'s document-shaped refusals a failure
 * is, with values a front end can render: `stepLabel` comes from
 * {@link uncompilableStepLabel} and both counts are integers, so none contains
 * authored text. The wall-clock refusal is absent: it names no fault in the
 * document.
 */
export type TransformRefusal =
  | { readonly reason: "uncompilable-step"; readonly stepLabel: string }
  | {
      readonly reason: "too-many-steps";
      readonly declaredSteps: number;
      readonly maxSteps: number;
    };

const TRANSFORM_REFUSAL = annotationKey<TransformRefusal>("transform refusal");

// An annotation rather than a subclass: the class already states whose content
// the fault is, which the CLI exit code and the web config alert read.
function markTransformRefusal<E extends object>(
  error: E,
  refusal: TransformRefusal,
): E {
  return annotate(error, TRANSFORM_REFUSAL, refusal);
}

function isStepCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// Each renderable field is checked against the values the marking sites
// produce; anything else is no refusal, and the caller uses its own message.
function asTransformRefusal(value: unknown): TransformRefusal | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as Partial<Record<string, unknown>>;
  if (
    candidate.reason === "uncompilable-step" &&
    typeof candidate.stepLabel === "string" &&
    isTransformFunctionLabel(candidate.stepLabel)
  )
    return { reason: "uncompilable-step", stepLabel: candidate.stepLabel };
  if (
    candidate.reason === "too-many-steps" &&
    isStepCount(candidate.declaredSteps) &&
    isStepCount(candidate.maxSteps)
  )
    return {
      reason: "too-many-steps",
      declaredSteps: candidate.declaredSteps,
      maxSteps: candidate.maxSteps,
    };
  return undefined;
}

/**
 * The {@link TransformRefusal} on `error` or its `cause` chain, or `undefined`.
 * How a caller tells the refusals apart and composes its own copy; the values
 * hold no text from the document.
 */
export function transformRefusalIn(
  error: unknown,
): TransformRefusal | undefined {
  return asTransformRefusal(annotationOf(error, TRANSFORM_REFUSAL));
}

/**
 * The refusal for a document declaring more than `maxSteps` steps in total, or
 * `undefined`. The class follows the surface whose steps cross the bound in
 * walk order; the message states the whole document's count.
 */
function stepCountRefusal(
  terms: LinkageTerms,
  standardization: Standardization | undefined,
  maxSteps: number,
): Error | undefined {
  const standardizationSteps = (standardization ?? []).reduce(
    (total, transformation) => total + (transformation.steps ?? []).length,
    0,
  );
  const elementSteps = terms.linkageKeys.reduce(
    (total, key) =>
      total +
      key.elements.reduce(
        (keyTotal, element) => keyTotal + (element.transform ?? []).length,
        0,
      ),
    0,
  );
  const declaredSteps = standardizationSteps + elementSteps;
  if (declaredSteps <= maxSteps) return undefined;
  return markTransformRefusal(
    standardizationSteps > maxSteps
      ? new OperatorConfigError(
          stepCountRefusalMessage(declaredSteps, maxSteps),
        )
      : new UsageError(stepCountRefusalMessage(declaredSteps, maxSteps)),
    { reason: "too-many-steps", declaredSteps, maxSteps },
  );
}

/**
 * Refuse a declared pipeline whose compile throws where the terms are
 * authored, minted or accepted, before the partner spends its setup effort; the
 * accept boundary walks the invitation's element transforms alone. The run
 * compiles again at key realization for terms that skipped both.
 *
 * The class split follows {@link assertFanOutImplemented}: a standardization
 * step throws {@link OperatorConfigError}, an element transform
 * {@link UsageError}; the message names only a recognized function label.
 * The walk is bounded by {@link TRANSFORM_COMPILE_MAX_STEPS} and
 * {@link TRANSFORM_COMPILE_TOTAL_BUDGET_MS}; the grading path's compiles are
 * bounded separately
 * (docs/spec/TRANSFORM_REGEX_DIALECT.md#transform-regex-linear-time-dialect).
 */
export function assertTransformsCompile(
  terms: LinkageTerms,
  standardization?: Standardization,
  budget: TransformCompileBudget = {},
): void {
  const totalBudgetMs =
    budget.totalBudgetMs ?? TRANSFORM_COMPILE_TOTAL_BUDGET_MS;
  const overCount = stepCountRefusal(
    terms,
    standardization,
    budget.maxSteps ?? TRANSFORM_COMPILE_MAX_STEPS,
  );
  if (overCount !== undefined) throw overCount;
  // Compiled steps are committed only where the whole walk finished, so a later
  // walk cannot resume past a refused one. The engine's pattern cache still
  // outlives a refusal, so only the count bound repeats.
  const pending: PendingCompiledTransforms = new Map();
  // Monotonic: a backward wall-clock step would leave the rest unbounded.
  const startedAt = performance.now();
  for (const transformation of standardization ?? []) {
    if (performance.now() - startedAt >= totalBudgetMs)
      throw new OperatorConfigError(
        stepCompileBudgetRefusalMessage(totalBudgetMs),
      );
    const label = uncompilableStepLabel(transformation.steps, pending);
    if (label !== undefined)
      throw markTransformRefusal(
        new OperatorConfigError(stepCompileRefusalMessage(label)),
        { reason: "uncompilable-step", stepLabel: label },
      );
  }
  for (const key of terms.linkageKeys) {
    for (const element of key.elements) {
      if (performance.now() - startedAt >= totalBudgetMs)
        throw new UsageError(stepCompileBudgetRefusalMessage(totalBudgetMs));
      const label = uncompilableStepLabel(element.transform, pending);
      if (label !== undefined)
        throw markTransformRefusal(
          new UsageError(stepCompileRefusalMessage(label)),
          { reason: "uncompilable-step", stepLabel: label },
        );
    }
  }
  commitCompiledTransforms(pending);
}

/**
 * The linkage fields in `terms` the input `columns` cannot produce. Read off
 * the same {@link resolveFieldColumns} binding {@link buildStandardizedDataset}
 * uses, so this verdict cannot pass a field the builder cannot produce. Pass
 * `metadata` to match an exchange run from an explicit metadata block; omit it
 * for name-based inference, the accept-path default.
 *
 * A field only a key's missing-field condition reads is listed only where it is
 * bound to a column the input lacks: an input with no column for it runs the
 * key with every record lacking the field.
 */
export function unsatisfiedLinkageFields(
  columns: string[],
  terms: LinkageTerms,
  standardization?: Standardization,
  metadata?: ColumnMetadata[],
): LinkageField[] {
  return unsatisfiedFieldColumns(columns, terms, standardization, metadata).map(
    ({ field }) => field,
  );
}

/**
 * A linkage field the input cannot produce, beside the column the resolution
 * bound it to and the input lacks, or `undefined` where no column of the
 * field's type is roled for linkage.
 */
export interface UnsatisfiedFieldColumn {
  /** The field the input cannot produce. */
  field: LinkageField;
  /** The column the field is read from, absent from the input. */
  column: string | undefined;
  /** Set where the metadata has a column of the field's type, but does not say
   * that it is this field's: a `common_id` field of several, or one with
   * several such columns ({@link resolveFieldColumns}). */
  undecided?: true;
}

/**
 * {@link unsatisfiedLinkageFields}, each field beside the column it expects
 * ({@link UnsatisfiedFieldColumn}).
 */
export function unsatisfiedFieldColumns(
  columns: string[],
  terms: LinkageTerms,
  standardization?: Standardization,
  metadata?: ColumnMetadata[],
): UnsatisfiedFieldColumn[] {
  const present = new Set(columns);
  const resolution = resolveFieldColumns(
    terms,
    standardization,
    // A column list this is handed, not a read of its own (see resolveExchangeInputs).
    metadata ?? inferMetadata(columns, []),
  );
  const conditionOnly = conditionOnlyFieldNames(terms.linkageKeys);
  return terms.linkageFields.flatMap((field) => {
    const { column, undecided } = resolution.get(field.name) ?? {};
    if (undecided) return [{ field, column, undecided }];
    if (column === undefined && conditionOnly.has(field.name)) return [];
    return column === undefined || !present.has(column)
      ? [{ field, column }]
      : [];
  });
}

/**
 * The fields a key's missing-field condition names that no key element
 * reads: fields an input may lack a column for, every record then lacking the
 * field.
 */
function conditionOnlyFieldNames(keys: ReadonlyArray<LinkageKey>): Set<string> {
  const elementFields = new Set(
    keys.flatMap((key) => key.elements.map((element) => element.field)),
  );
  return new Set(
    keys.flatMap((key) =>
      key.condition === undefined ||
      elementFields.has(key.condition.missingField)
        ? []
        : [key.condition.missingField],
    ),
  );
}

/**
 * Whether a `parse_date` step's input format lacks a year (`YYYY` or `YY`),
 * `MM` or `DD` token, so {@link parseDateFactory} drops every value. Reads
 * the factory's own tokenizer ({@link parseDateFormat}) so the verdict cannot
 * drift from it. An absent format drops nothing; a non-string one is
 * reported dead without being tokenized.
 */
export function parseDateInputDropsEveryRecord(
  params: Params | undefined,
): boolean {
  const raw = params?.inputFormat;
  if (raw === null || raw === undefined) return false;
  if (typeof raw !== "string") return true;
  const present = new Set(parseDateFormat(raw).order);
  const hasYear = YEAR_FORMAT_TOKENS.some((token) => present.has(token));
  return !hasYear || !present.has("MM") || !present.has("DD");
}

/**
 * The functions whose step never returns null nor empties a candidate set, so
 * only another function can reach a later `coalesce`'s substituting branch. An
 * allowlist, so a new or unrecognized function counts as able to empty a value:
 * overstating a `coalesce`'s reach on a consent screen is the safe direction.
 * Name-only, held to the real functions by a drift test over a value corpus.
 */
const VALUE_PRESERVING_FUNCTION_NAMES: ReadonlySet<string> = new Set([
  "remove_non_ascii",
  "replace_separators_with_spaces",
  "squash_spaces",
  "remove_punctuation",
  "remove_dashes",
  "trim_whitespace",
  "to_upper_case",
  "to_lower_case",
  "remove_accents",
  "remove_affixes",
  "usps_street_name",
  "gmail_address",
  "pad_left",
  "replace_regex",
  "split_on",
  "coalesce",
]);

/**
 * Whether `step` can leave a realized value empty: the position half of
 * {@link coalesceSubstitutesConstant}.
 */
export function stepCanEmptyRealizedValue(step: TransformStep): boolean {
  return !VALUE_PRESERVING_FUNCTION_NAMES.has(step.function);
}

/**
 * Whether a `coalesce` at this position substitutes its fallback: its `default`
 * is a string and some step in `precedingSteps` can empty the value
 * ({@link stepCanEmptyRealizedValue}). A pipeline starts from a non-null string
 * and an absent field never runs its pipeline, so the records a substituting
 * coalesce puts on one constant are those an earlier rule emptied. The one
 * predicate {@link pipelineAlwaysDrops} and the consent header both read.
 */
export function coalesceSubstitutesConstant(
  step: TransformStep,
  precedingSteps: ReadonlyArray<TransformStep>,
): boolean {
  return (
    step.function === "coalesce" &&
    typeof step.params?.default === "string" &&
    precedingSteps.some(stepCanEmptyRealizedValue)
  );
}

/**
 * Whether a `substring` step's declared bounds read nothing from a value of any
 * length: `start` is 0 or not an integer, `length` is not an integer or 0, or
 * `length` is negative and the end cannot pass the start for any value. Other
 * negative lengths read a window once the value is long enough, which the data
 * decides. A second reading of {@link substringWindow}, held to it by a
 * differential sweep in `linkageSatisfiability.test.ts`.
 *
 * @internal exported for `unusableSteps.ts`, that sweep and the
 * rescue-equivalence sweep.
 */
export function substringWindowDropsEveryValue(
  params: Params | undefined,
): boolean {
  const start = params?.start;
  const length = params?.length;
  if (typeof start !== "number" || !Number.isInteger(start) || start === 0)
    return true;
  if (typeof length !== "number" || !Number.isInteger(length)) return true;
  if (length > 0) return false;
  return length === 0 || start === -1 || start + length >= 1;
}

/**
 * The dates {@link substringCollapsesParsedDateToConstant} measures a pipeline
 * over. The first two differ in every digit of every component, so a window
 * reading any character the date supplied differs between them; every date is
 * a real calendar date inside the `YY` pivot window. The dates are public, so a
 * declared step that drops one leaves the verdict to the others.
 *
 * @internal exported so a test can name a real probe's rendered value.
 */
export const DATE_COLLAPSE_PROBES: ReadonlyArray<{
  year: string;
  month: string;
  day: string;
}> = [
  { year: "1971", month: "01", day: "02" },
  { year: "2068", month: "12", day: "31" },
  { year: "1990", month: "05", day: "13" },
  { year: "2007", month: "11", day: "24" },
];

// What a compiled run leaves one starting value on. `unread` covers a value over
// {@link MAX_TRANSFORMED_VALUE_LENGTH}, an empty set and an empty string; the
// caller resolves it to the broader breadth word, so an inviter cannot inflate
// one probe to buy a milder marker. A fan-out inside a measured run is also a
// can't-measure.
type MeasuredRunOutcome =
  | { kind: "value"; value: string }
  | { kind: "dropped" }
  | { kind: "candidates" }
  | { kind: "unread" };

// Charges the per-value ceiling and the work budget as the runtime does, but
// not the per-row assembled charge, which one probe cannot reach. A work-budget
// crossing throws, leaving the probe unread
// (docs/spec/TRANSFORM_REGEX_DIALECT.md#transform-regex-linear-time-dialect).
function runCompiledSteps(
  input: string,
  compiled: ReadonlyArray<CompiledStep>,
  work: TransformWorkMeter,
): MeasuredRunOutcome {
  let current: FieldValue = input;
  for (const step of compiled) {
    current = applyStep(current, step, undefined, undefined, work);
    if (valueOverCeiling(current) !== undefined) return { kind: "unread" };
  }
  return measuredValueOutcome(current);
}

function measuredValueOutcome(current: FieldValue): MeasuredRunOutcome {
  if (current === null) return { kind: "dropped" };
  if (current instanceof Set)
    return current.size > 0 ? { kind: "candidates" } : { kind: "unread" };
  return current === ""
    ? { kind: "unread" }
    : { kind: "value", value: current };
}

/**
 * The functions that read no content: applied to two dates rendered under one
 * output format, they leave values that share a length and are null together.
 * A run built only from these drops every date or none, so an all-probes drop
 * through it is dead rather than data-dependent. A function left out makes the
 * run report a value-dependent drop, the safe side.
 *
 * @internal exported for the drift test, which drives one params shape per
 * function over dates under several output formats; membership stays a review
 * call.
 */
export const LAYOUT_DETERMINED_FUNCTION_NAMES: ReadonlySet<string> = new Set([
  "remove_non_ascii",
  "replace_separators_with_spaces",
  "squash_spaces",
  "remove_punctuation",
  "remove_dashes",
  "trim_whitespace",
  "to_upper_case",
  "to_lower_case",
  "remove_accents",
  "substring",
  "pad_left",
  "zip3",
  "coalesce",
]);

// What a run's measurement over {@link DATE_COLLAPSE_PROBES}
// establishes. `undetermined` (no measurement, or distinct survivors) resolves
// to the milder marker; `cannotMeasure` (a ceiling crossing, a candidate set, a
// throw) resolves up to the collapse word, since understating breadth is the
// harmful direction on a consent screen.
type ParsedDateRunReading =
  | { kind: "collapsed"; value: string }
  | { kind: "valueDependentDrop" }
  | { kind: "layoutDeterminedDrop" }
  | { kind: "undetermined" }
  | { kind: "cannotMeasure" };

const UNDETERMINED: ParsedDateRunReading = { kind: "undetermined" };
const CANNOT_MEASURE: ParsedDateRunReading = { kind: "cannotMeasure" };

/**
 * One element's steps compiled at most once each; a compile failure is held and
 * rethrown on every later ask. Per-step compiles match the whole-array compile,
 * since each factory reads only its own parameters.
 */
function stepCompilerFor(
  steps: ReadonlyArray<TransformStep>,
): (index: number) => CompiledStep {
  const compiled = new Map<
    number,
    { step: CompiledStep } | { failure: unknown }
  >();
  return (index: number): CompiledStep => {
    let held = compiled.get(index);
    if (held === undefined) {
      try {
        held = { step: compileSteps([steps[index]])[0] };
      } catch (failure) {
        held = { failure };
      }
      compiled.set(index, held);
    }
    if ("failure" in held) throw held.failure;
    return held.step;
  };
}

/**
 * The probe values from a `parse_date` up to the run end being read. A
 * probe is `undefined` once a step took it past the per-value ceiling or threw,
 * and stays so for the rest of the span.
 */
interface ParsedDateSpan {
  probes: Array<FieldValue | undefined>;
  /** Whether every step measured so far is in
   * {@link LAYOUT_DETERMINED_FUNCTION_NAMES}. */
  everyStepLayoutDetermined: boolean;
}

/** Whether `index` ends a measured run: a maximal run of consecutive
 * `substring` steps, whose last link decides the value the run leaves, or a
 * `zip3`, which keeps the first three characters of a five-digit value. */
function endsMeasuredRun(
  steps: ReadonlyArray<TransformStep>,
  index: number,
): boolean {
  const { function: name } = steps[index];
  return (
    name === "zip3" ||
    (name === "substring" && steps[index + 1]?.function !== "substring")
  );
}

/** The probe values a live `parse_date` lays out; a date the output format
 * cannot render leaves that probe unreadable. */
function openParsedDateSpan(parseDateStep: TransformStep): ParsedDateSpan {
  const rawOutputFormat = parseDateStep.params?.outputFormat;
  const outputFormat =
    typeof rawOutputFormat === "string"
      ? rawOutputFormat
      : DEFAULT_DATE_OUTPUT_FORMAT;
  return {
    probes: DATE_COLLAPSE_PROBES.map((probe) => {
      try {
        return renderDateOutput(
          outputFormat,
          probe.year,
          probe.month,
          probe.day,
        );
      } catch {
        return undefined;
      }
    }),
    everyStepLayoutDetermined: true,
  };
}

/** Apply one measured step to every probe still readable. A refused compile
 * blanks every probe for the rest of the span. */
function advanceParsedDateSpan(
  span: ParsedDateSpan,
  step: TransformStep,
  index: number,
  compiledStep: (index: number) => CompiledStep,
  work: TransformWorkMeter,
): void {
  if (!LAYOUT_DETERMINED_FUNCTION_NAMES.has(step.function))
    span.everyStepLayoutDetermined = false;
  let compiled: CompiledStep;
  try {
    compiled = compiledStep(index);
  } catch {
    span.probes = span.probes.map(() => undefined);
    return;
  }
  span.probes = span.probes.map((value) => {
    if (value === undefined) return undefined;
    try {
      const next = applyStep(value, compiled, undefined, undefined, work);
      return valueOverCeiling(next) === undefined ? next : undefined;
    } catch {
      return undefined;
    }
  });
}

/**
 * What the span's probes leave the window holding at a run end. Dropped probes
 * do not defeat the reading, since the probe dates are public: the survivors
 * decide, and with none the run is a layout-determined or value-dependent drop.
 * An unreadable probe gives `cannotMeasure`, unless two earlier probes already
 * hold distinct values.
 */
function parsedDateSpanReading(span: ParsedDateSpan): ParsedDateRunReading {
  const survivors = new Set<string>();
  for (const value of span.probes) {
    if (value === undefined) return CANNOT_MEASURE;
    const outcome = measuredValueOutcome(value);
    if (outcome.kind === "unread" || outcome.kind === "candidates")
      return CANNOT_MEASURE;
    if (outcome.kind === "value") survivors.add(outcome.value);
    if (survivors.size > 1) return UNDETERMINED;
  }
  const [collapsed] = survivors;
  if (collapsed !== undefined) return { kind: "collapsed", value: collapsed };
  return span.everyStepLayoutDetermined
    ? { kind: "layoutDeterminedDrop" }
    : { kind: "valueDependentDrop" };
}

/**
 * The reading of every measured run of one element, by the index that ends
 * it; an absent index is `undetermined`. A run is measured only where it ends a
 * maximal `substring` run, or is a `zip3`, with a `parse_date` ahead whose input
 * format can parse a date; the nearest such `parse_date` laid out the value.
 * One forward pass per span keeps the walk linear in the declared steps
 * (docs/spec/TRANSFORM_REGEX_DIALECT.md#transform-regex-linear-time-dialect).
 */
function parsedDateRunReadings(
  steps: ReadonlyArray<TransformStep>,
  compiledStep: (index: number) => CompiledStep,
  work: TransformWorkMeter,
): ParsedDateRunReading[] {
  const readings = steps.map(() => UNDETERMINED);
  for (const [parseDateIndex, parseDateStep] of steps.entries()) {
    if (parseDateStep.function !== "parse_date") continue;
    if (parseDateInputDropsEveryRecord(parseDateStep.params)) continue;
    let spanEnd = parseDateIndex + 1;
    while (spanEnd < steps.length && steps[spanEnd].function !== "parse_date")
      spanEnd += 1;
    let lastRunEnd = -1;
    for (let index = parseDateIndex + 1; index < spanEnd; index += 1)
      if (endsMeasuredRun(steps, index)) lastRunEnd = index;
    if (lastRunEnd < 0) continue;
    const span = openParsedDateSpan(parseDateStep);
    for (let index = parseDateIndex + 1; index <= lastRunEnd; index += 1) {
      advanceParsedDateSpan(span, steps[index], index, compiledStep, work);
      if (!endsMeasuredRun(steps, index)) continue;
      readings[index] = parsedDateSpanReading(span);
    }
  }
  return readings;
}

/**
 * Whether the `substring` run (or `zip3`) ending at `index` leaves every record
 * that survives an earlier `parse_date` on one constant, such as a window inside
 * an output format's literal region (`ACME-YYYYMMDD` read as `ACME`). Measured by
 * running the shipped steps over {@link DATE_COLLAPSE_PROBES}, since whether a
 * step preserves what a window reads depends on the window too.
 *
 * True where every surviving probe has one identical non-empty value and the
 * rest of the pipeline keeps it, where no probe survives a run that is not
 * layout-determined, and where the run cannot be measured: understating breadth
 * is the harmful direction on a consent screen. The limit runs toward
 * overstating: a content step that drops real records but passes the probes, or
 * runs before the `parse_date`, is not measured. The consent header's collapse
 * marker in `invitationSummary.ts` reads this.
 */
export function substringCollapsesParsedDateToConstant(
  steps: ReadonlyArray<TransformStep>,
  index: number,
): boolean {
  const compiledStep = stepCompilerFor(steps);
  const work = openTransformWorkMeter();
  const readings = parsedDateRunReadings(steps, compiledStep, work);
  return collapsesAtRunEnd(steps, index, readings[index], compiledStep, work);
}

/**
 * Whether any substring run of `steps` collapses every parsed date onto one
 * constant ({@link substringCollapsesParsedDateToConstant}), over one walk. A
 * caller also asking {@link pipelineAlwaysDrops} uses
 * {@link gradeElementPipeline} to compile each step once for both.
 */
export function pipelineCollapsesParsedDateToConstant(
  steps: ReadonlyArray<TransformStep>,
): boolean {
  return gradeElementPipeline(steps).collapsesParsedDateToConstant();
}

/**
 * Whether the run ending at `index` collapses, resolving its reading against
 * the rest of the pipeline. An unmeasurable run and a value-dependent drop
 * resolve up to the collapse word.
 */
function collapsesAtRunEnd(
  steps: ReadonlyArray<TransformStep>,
  index: number,
  reading: ParsedDateRunReading | undefined,
  compiledStep: (index: number) => CompiledStep,
  work: TransformWorkMeter,
): boolean {
  if (reading === undefined) return false;
  if (reading.kind === "cannotMeasure" || reading.kind === "valueDependentDrop")
    return true;
  if (reading.kind !== "collapsed") return false;
  try {
    const tail = runCompiledSteps(
      reading.value,
      steps
        .slice(index + 1)
        .map((_step, offset) => compiledStep(index + 1 + offset)),
      work,
    );
    // The tail runs on the one collapsed value; only a measured drop
    // withdraws the collapse, and an unmeasurable tail keeps it.
    return tail.kind !== "dropped";
  } catch {
    return true;
  }
}

/**
 * Whether the `substring` run ending at `index` drops every date an earlier
 * `parse_date` can render, such as a window sliced back out of range. Claimed
 * only for a layout-determined run, so the probes represent every date.
 *
 * @internal exported for the rescue-equivalence sweep.
 */
export function substringRunDropsEveryParsedDate(
  steps: ReadonlyArray<TransformStep>,
  index: number,
): boolean {
  return (
    parsedDateRunReadings(
      steps,
      stepCompilerFor(steps),
      openTransformWorkMeter(),
    )[index]?.kind === "layoutDeterminedDrop"
  );
}

/**
 * The transform params a consent verdict reads, by function name: the ones that
 * could push the breadth marker toward a milder word. A consent screen shows
 * them ahead of a step's other params, so a partner cannot push their rows past
 * the display cap. Content steps between the `parse_date` and the run are
 * absent: they can only widen the word. A test requires each listed param to
 * move its verdict; a new param that could soften the marker is a review call.
 */
export const CONSENT_VERDICT_PARAM_NAMES = frozenLookupTable({
  parse_date: ["inputFormat", "outputFormat"] as const,
  substring: ["start", "length"] as const,
  coalesce: ["default"] as const,
} satisfies Record<string, ReadonlyArray<string>>);

/**
 * Whether a pipeline produces no value for any input, from the terms alone. The
 * value-independent drops: a `parse_date` input format missing a component
 * ({@link parseDateInputDropsEveryRecord}), `substring` bounds that open no
 * window ({@link substringWindowDropsEveryValue}), and a layout-determined
 * substring run past every rendered date
 * ({@link substringRunDropsEveryParsedDate}). A later `coalesce` with a string
 * default rescues the drop to a constant key. Value-dependent drops are left to
 * the runtime coverage sweep, so this never calls a producible pipeline dead.
 * @internal
 */
export function pipelineAlwaysDrops(
  steps: ReadonlyArray<TransformStep> | undefined,
): boolean {
  if (steps === undefined) return false;
  return gradeElementPipeline(steps).alwaysDrops();
}

/** The always-drops verdict over readings the caller already has. */
function alwaysDropsGivenRunReadings(
  steps: ReadonlyArray<TransformStep>,
  readings: ReadonlyArray<ParsedDateRunReading>,
): boolean {
  let dropped = false;
  for (const [index, step] of steps.entries()) {
    if (step.function === "coalesce") {
      // The rescue-equivalence sweep in linkageSatisfiability.test.ts checks
      // that the predicate's position half withholds no rescue here.
      if (dropped && coalesceSubstitutesConstant(step, steps.slice(0, index)))
        dropped = false;
      continue;
    }
    if (dropped) continue;
    if (
      (step.function === "parse_date" &&
        parseDateInputDropsEveryRecord(step.params)) ||
      (step.function === "substring" &&
        substringWindowDropsEveryValue(step.params)) ||
      readings[index].kind === "layoutDeterminedDrop"
    )
      dropped = true;
  }
  return dropped;
}

/** One element's two grading verdicts, each measured on first ask. */
export interface ElementPipelineGrading {
  /** See {@link pipelineAlwaysDrops}. */
  alwaysDrops(): boolean;
  /** See {@link pipelineCollapsesParsedDateToConstant}. */
  collapsesParsedDateToConstant(): boolean;
}

/**
 * Both element-level gradings over one compiled-step memo and one forward pass,
 * so the consent header compiles each measured step once for the pair
 * (docs/spec/TRANSFORM_REGEX_DIALECT.md#transform-regex-linear-time-dialect).
 * Neither verdict is measured unasked.
 */
export function gradeElementPipeline(
  steps: ReadonlyArray<TransformStep>,
): ElementPipelineGrading {
  const compiledStep = stepCompilerFor(steps);
  // One work meter for the element's whole grading pass.
  const work = openTransformWorkMeter();
  let readings: ParsedDateRunReading[] | undefined;
  const runReadings = (): ParsedDateRunReading[] =>
    (readings ??= parsedDateRunReadings(steps, compiledStep, work));
  return {
    alwaysDrops: () => alwaysDropsGivenRunReadings(steps, runReadings()),
    collapsesParsedDateToConstant: () =>
      runReadings().some((reading, index) =>
        collapsesAtRunEnd(steps, index, reading, compiledStep, work),
      ),
  };
}

/** Per-key coverage of an input's columns against linkage terms, for a surface
 * that reports it. Whether a run may proceed is
 * {@link LinkageTermsVerdict.fullySatisfied}. */
interface LinkageSatisfiability {
  /** The linkage fields the columns cannot produce. */
  unsatisfied: LinkageField[];
  /** Keys whose element fields are all satisfiable: the column-shape count,
   * which does not subtract {@link deadKeys}. */
  satisfiableKeyCount: number;
  /**
   * Keys whose columns are present but an element's declared cleaning drops
   * every record ({@link pipelineAlwaysDrops}), so the remedy is the terms, not
   * the CSV. The caller sanitizes the partner-controlled key names.
   */
  deadKeys: LinkageKey[];
}

/**
 * Per-key coverage of `columns` against `terms`, projected from
 * {@link decideLinkageTermsVerdict}. A key is satisfiable only when every
 * element field is declared and producible and its condition's field, if any,
 * is declared and, where bound to a column, has it. Column shape only: a column
 * whose every row standardizes to empty still counts, which can over-claim but
 * never wrongly block. Callers own wording and display sanitization.
 */
export function assessLinkageSatisfiability(
  columns: string[],
  terms: LinkageTerms,
  standardization?: Standardization,
  metadata?: ColumnMetadata[],
): LinkageSatisfiability {
  const verdict = decideLinkageTermsVerdict(
    columns,
    terms,
    standardization,
    metadata,
  );
  return {
    unsatisfied: verdict.unsatisfiedFieldColumns.map(({ field }) => field),
    satisfiableKeyCount: verdict.keys.length - verdict.unsatisfiableKeys.length,
    deadKeys: verdict.deadKeys,
  };
}

/**
 * How one declared linkage key fares against an input's columns:
 * `unsatisfiable` when an element field cannot be produced or the condition's
 * field is undeclared or bound to a column the input lacks, `dead` when the
 * fields resolve but an element's cleaning drops every record
 * ({@link pipelineAlwaysDrops}; fixed in the terms, not the input), else
 * `satisfiable`.
 */
export type LinkageKeyFitness = "satisfiable" | "unsatisfiable" | "dead";

/**
 * One declared linkage key and its {@link LinkageKeyFitness}. An
 * `unsatisfiable` key names `missingField`, the first element field the
 * columns cannot produce, else its condition field; the field name is the
 * terms' text, which the caller escapes for display.
 */
export type GradedLinkageKey =
  | { key: LinkageKey; fitness: "satisfiable" | "dead" }
  | { key: LinkageKey; fitness: "unsatisfiable"; missingField: string };

/**
 * Whether an input may be run under agreed linkage terms, and what a surface
 * needs to say why not: at least one key declared and every key `satisfiable`.
 * No key at all is refused because `linkageTermsFromRuleSet` can narrow to none.
 */
export interface LinkageTermsVerdict {
  /** Whether the input may be run under these terms. */
  fullySatisfied: boolean;
  /** Every declared key with its grade, in declaration order. */
  keys: GradedLinkageKey[];
  /** The declared keys graded `unsatisfiable`, in declaration order. */
  unsatisfiableKeys: LinkageKey[];
  /** The declared keys graded `dead`, in declaration order. */
  deadKeys: LinkageKey[];
  /** The linkage fields the columns cannot produce, each beside the column it
   * expects ({@link unsatisfiedFieldColumns}). Can be empty while keys are
   * unsatisfiable, when an element names an undeclared field. */
  unsatisfiedFieldColumns: UnsatisfiedFieldColumn[];
}

/**
 * Grade `columns` against agreed `terms` and decide whether the run may
 * proceed: the gate in {@link prepareForExchange} and every earlier notice
 * read this. Pass the authored `standardization` and `metadata` (`undefined`
 * where none), so the notice and the gate grade identical inputs.
 */
export function decideLinkageTermsVerdict(
  columns: string[],
  terms: LinkageTerms,
  standardization?: Standardization,
  metadata?: ColumnMetadata[],
): LinkageTermsVerdict {
  const missing = unsatisfiedFieldColumns(
    columns,
    terms,
    standardization,
    metadata,
  );
  const unsatisfiedNames = new Set(missing.map(({ field }) => field.name));
  const absentBoundNames = new Set(
    missing.flatMap(({ field, column }) =>
      column === undefined ? [] : [field.name],
    ),
  );
  const declaredNames = new Set(terms.linkageFields.map((f) => f.name));
  // Declared and producible. The schema refuses an element naming an undeclared
  // field; this still grades one unsatisfiable for terms built without a parse.
  const producibleNames = new Set(
    [...declaredNames].filter((name) => !unsatisfiedNames.has(name)),
  );
  // Compiles each measured step once (pinned in linkageProbeCost.test.ts).
  // A condition's field needs its declaration, and the column it is bound to
  // where it is bound to one: an input with no column for it runs the key with
  // every record lacking the field.
  const keys: GradedLinkageKey[] = terms.linkageKeys.map((key) => {
    const conditionField = key.condition?.missingField;
    const missing =
      key.elements
        .map((element) => element.field)
        .find((field) => !producibleNames.has(field)) ??
      (conditionField !== undefined &&
      (!declaredNames.has(conditionField) ||
        absentBoundNames.has(conditionField))
        ? conditionField
        : undefined);
    if (missing !== undefined)
      return { key, fitness: "unsatisfiable", missingField: missing };
    return {
      key,
      fitness: key.elements.some((e) => pipelineAlwaysDrops(e.transform))
        ? "dead"
        : "satisfiable",
    };
  });
  const withFitness = (fitness: LinkageKeyFitness): LinkageKey[] =>
    keys.filter((graded) => graded.fitness === fitness).map((g) => g.key);
  const unsatisfiableKeys = withFitness("unsatisfiable");
  const deadKeys = withFitness("dead");
  return {
    fullySatisfied:
      keys.length > 0 &&
      unsatisfiableKeys.length === 0 &&
      deadKeys.length === 0,
    keys,
    unsatisfiableKeys,
    deadKeys,
    unsatisfiedFieldColumns: missing,
  };
}

/**
 * Who is held to the terms a shortfall is stated against: `"agreed"` when both
 * parties are, `"draft"` for the operator's own terms before an invitation.
 */
export type LinkageTermsStanding = "agreed" | "draft";

/**
 * One sentence fragment stating which declared keys the input cannot produce
 * and which drop every record, shared by every surface refusing on
 * {@link decideLinkageTermsVerdict}. Fixed copy and counts only, since names are
 * partner content. `standing` is required so each caller states it. Yields
 * nothing for terms declaring no key.
 */
export function summarizeLinkageShortfall(
  verdict: LinkageTermsVerdict,
  standing: LinkageTermsStanding,
): string {
  const total = verdict.keys.length;
  const qualifier = standing === "agreed" ? "agreed " : "";
  const keysPhrase = (count: number): string =>
    total === 1
      ? `the one ${qualifier}linkage key`
      : count === total
        ? `all ${total} ${qualifier}linkage keys`
        : `${count} of the ${total} ${qualifier}linkage keys`;
  const shortfalls: string[] = [];
  if (verdict.unsatisfiableKeys.length > 0)
    shortfalls.push(
      `${keysPhrase(verdict.unsatisfiableKeys.length)} cannot be produced ` +
        "from this input's columns",
    );
  if (verdict.deadKeys.length > 0)
    shortfalls.push(
      `the cleaning declared for ${keysPhrase(verdict.deadKeys.length)} ` +
        "drops every record",
    );
  return shortfalls.join(", and ");
}

/** The columns most keys are made of, each with the type its name gives. */
const COMMON_MATCHING_COLUMNS = [
  "first_name",
  "last_name",
  "date_of_birth",
  "ssn",
] as const;

/**
 * The refusal for terms inferred from `columns` that came out with no key:
 * nobody agreed them, so it speaks of the file alone. Fixed copy.
 */
function noKeyInferredMessage(
  columns: string[],
  metadata: ReadonlyArray<ColumnMetadata>,
): string {
  const clause = singleColumnDelimiterClause(columns);
  if (separatorInSingleColumn(columns) !== undefined)
    return `${clause}Nothing was sent.`;
  const matched = new Set(
    metadata.filter(({ role }) => role === "linkage").map(({ type }) => type),
  );
  const examples = new Intl.ListFormat("en", { type: "disjunction" }).format(
    COMMON_MATCHING_COLUMNS.filter((name) => !matched.has(name)),
  );
  const [problem, step] =
    matched.size === 0
      ? [
          "No column in your file has a name Alcove matches on, such as " +
            examples,
          "rename your columns",
        ]
      : [
          "Your file has too few columns that Alcove can match on",
          `add or rename columns, such as ${examples}`,
        ];
  const opening =
    clause === ""
      ? step[0].toUpperCase() + step.slice(1)
      : `${clause}Otherwise, ${step}`;
  return `${problem}. Nothing was sent. ${opening}, then run again.`;
}

/**
 * Fail closed in {@link prepareForExchange}, before anything is sent, on an
 * input that does not fully satisfy the agreed terms
 * ({@link decideLinkageTermsVerdict}), including terms with no key. The remedy
 * is new terms or a conforming input, never a retry. A one-column header adds
 * {@link singleColumnDelimiterClause}. `termsInferred` says the run derived
 * `terms` from these columns, so no partner agreed them.
 *
 * The message contains only fixed copy and counts. Field and key names are partner
 * content, so each category goes raw on a cause link of its own, which the
 * display boundary caps and escapes, and each name is redacted
 * ({@link redactPrivateKeyMaterial}) so a planted marker cannot take the names
 * after it.
 */
export function assertLinkageTermsSatisfiable(
  columns: string[],
  terms: LinkageTerms,
  standardization?: Standardization,
  metadata?: ColumnMetadata[],
  termsInferred = false,
): void {
  const verdict = decideLinkageTermsVerdict(
    columns,
    terms,
    standardization,
    metadata,
  );
  if (verdict.fullySatisfied) return;

  if (verdict.keys.length === 0)
    throw new LinkageTermsUnsatisfiableError(
      termsInferred
        ? noKeyInferredMessage(columns, metadata ?? [])
        : "the agreed linkage terms declare no linkage key, so this exchange has " +
            "nothing to match on. Nothing was sent. " +
            singleColumnDelimiterClause(columns) +
            "Run it with an input whose columns can supply at " +
            "least one linkage key, or agree on terms declaring one with your " +
            "partner and run the exchange under those.",
    );

  const details: string[] = [];
  if (verdict.unsatisfiedFieldColumns.length > 0)
    details.push(
      `unsatisfied linkage fields (${verdict.unsatisfiedFieldColumns.length}): ` +
        verdict.unsatisfiedFieldColumns
          .map(
            ({ field }) =>
              `${redactPrivateKeyMaterial(field.name)} (${field.type})`,
          )
          .join(", "),
    );
  if (verdict.deadKeys.length > 0)
    details.push(
      `linkage keys whose cleaning drops every record ` +
        `(${verdict.deadKeys.length}): ` +
        verdict.deadKeys
          .map((key) => redactPrivateKeyMaterial(key.name))
          .join(", "),
    );
  if (verdict.unsatisfiableKeys.length > 0)
    details.push(
      `linkage keys this input cannot produce ` +
        `(${verdict.unsatisfiableKeys.length}): ` +
        verdict.unsatisfiableKeys
          .map((key) => redactPrivateKeyMaterial(key.name))
          .join(", "),
    );

  throw new LinkageTermsUnsatisfiableError(
    `this input cannot satisfy every linkage key the agreed terms declare: ` +
      `${summarizeLinkageShortfall(verdict, "agreed")}. ` +
      singleColumnDelimiterClause(columns) +
      "Nothing was sent. Agree on new terms with your partner over the keys " +
      "and fields both files can supply, or run with an input file that " +
      "satisfies the current terms.",
    details.length > 0
      ? { cause: chainDetailCauses(details as [string, ...string[]]) }
      : undefined,
  );
}
