/**
 * The pure, React-free model behind the web standardization-authoring workbench:
 * the intent-grouped function menu, the settings beside a field's steps, and the
 * reading of a step that does nothing where it sits ({@link inertCoalesceCause}).
 * The function grouping is tested here rather than through the UI.
 * `@alcove/standardization` holds what this file reads rather than restates:
 * the param fields and their validation (`describeParamFields`, `isStepValid`),
 * the value-level constraint check the workbench renders as badges
 * (`checkValueConstraints`), and the coalesce classification.
 */

import {
  AT_LEAST_TWO_CHARACTERS_LABEL,
  describeTransformParamValue,
  isAtLeastTwoCharactersFilter,
} from "@alcove/linkage-terms/transformParamDisplay";
import { OperatorConfigError, UsageError } from "@alcove/errors/errors";
import {
  STANDARDIZATION_FUNCTION_DESCRIPTORS,
  derivedFieldSteps,
  runPipeline,
} from "@alcove/standardization/standardization";
import {
  assertFanOutImplemented,
  coalesceSubstitutesConstant,
  stepCanEmptyRealizedValue,
} from "@alcove/standardization/linkageSatisfiability";
import {
  describeParamFields,
  descriptorFor,
  isStepValid,
  validateParamValue,
} from "@alcove/standardization/standardizationStepParams";
import {
  replaceControlsInResultCell,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { FAN_OUT_FUNCTION_NAMES } from "@alcove/linkage-terms/fanOutFunctions";
import { StandardizationSchema } from "@alcove/linkage-terms/standardizationSchema";
import { lastNameColumn } from "@alcove/standardization/personColumns";

import type {
  FieldValue,
  StandardizationFunctionDescriptor,
} from "@alcove/standardization/standardization";
import type {
  LinkageField,
  LinkageTerms,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  Standardization,
  StandardizationStep,
} from "@alcove/linkage-terms/standardizationSchema";
import type { ColumnMetadata } from "@alcove/linkage-terms/metadata";
import type { ParamField } from "@alcove/standardization/standardizationStepParams";

/**
 * The operator's per-field authored step list, paired with the input column it was
 * authored against. The column is what makes a re-bind detectable: an override is
 * applied only while the field still binds to {@link FieldStepOverride.input} (see
 * {@link applyStepOverrides}).
 */
export interface FieldStepOverride {
  /** The input column the steps were authored against. */
  input: string;
  /** The authored pipeline steps. */
  steps: Array<StandardizationStep>;
}

/**
 * Layer per-field authored step overrides onto a derived standardization, keyed by
 * the field name (`output`) but gated on the input column: an override applies only
 * while the field is still bound to the column it was authored against. A field
 * re-bound to a DIFFERENT column drops its now-stale override and falls back to the
 * re-derived recommended pipeline, so steps authored to clean one column never
 * silently drive a different column after a remap; a field whose binding is
 * unchanged keeps its override across an unrelated metadata edit. Pure over its
 * inputs; the host re-derives `base` from the current metadata each render.
 */
export function applyStepOverrides(
  base: Standardization,
  overrides: ReadonlyMap<string, FieldStepOverride>,
): Standardization {
  return base.map((transformation) => {
    const override = overrides.get(transformation.output);
    return override !== undefined && override.input === transformation.input
      ? { ...transformation, steps: override.steps }
      : transformation;
  });
}

/**
 * Layer per-field input-column overrides onto a derived standardization: rebind
 * a field (`output`) to an operator-chosen input column. The steps are kept
 * unchanged when the column has the field's own semantic type, so the recommended
 * cleaning still applies. When the field is derived from the column's type (an
 * `ssn4` field read from an `ssn` column), the steps become
 * {@link derivedFieldSteps} for that pair, the same as the inviter's rebind, so the
 * own-type cleaning never runs on a column of the source type. This is what lets
 * two fields of one semantic type bind to DISTINCT columns, since the default type
 * fallback binds every same-typed field to the FIRST column of the type (see
 * {@link resolveFieldColumns}). Pure; the host passes only overrides whose
 * column is still a valid binding for the field, so a remap that invalidates an
 * override drops it rather than rebinding a wrong-typed column.
 */
export function applyInputOverrides(
  base: Standardization,
  overrides: ReadonlyMap<string, string>,
  linkageFields: ReadonlyArray<LinkageField>,
  metadata: ReadonlyArray<ColumnMetadata>,
): Standardization {
  return base.map((transformation) => {
    const column = overrides.get(transformation.output);
    if (column === undefined || column === transformation.input)
      return transformation;
    const fieldType = linkageFields.find(
      (field) => field.name === transformation.output,
    )?.type;
    const columnType = metadata.find((c) => c.name === column)?.type;
    const steps =
      fieldType === undefined || columnType === undefined
        ? undefined
        : derivedFieldSteps(fieldType, columnType);
    return steps === undefined
      ? { ...transformation, input: column }
      : { ...transformation, input: column, steps };
  });
}

// --- Function intent grouping ------------------------------------------------

/**
 * One intent group in the "add a step" menu: a plain-language heading and the
 * standardization functions filed under it, in display order. The function names
 * are snake_case keys into {@link STANDARDIZATION_FUNCTION_DESCRIPTORS}; the
 * editor renders each with the descriptor's own `label` and `blurb`, never the raw
 * name.
 */
export interface StandardizationFunctionGroup {
  /** Plain-language heading for the group (e.g. "Letter case"). */
  label: string;
  /** Library function names in this group, in display order. */
  functionNames: Array<string>;
}

/**
 * The standard-tier standardization functions, grouped by authoring intent for the
 * add-step menu. Covers exactly the functions whose descriptor `tier` is
 * `"standard"` (`coalesce` is one of them; the four `tier: "regex"` raw-pattern
 * functions are the only ones excluded); a parity test
 * ({@link authorableFunctionNames}) pins this set against the descriptor table in
 * both directions, so an added standard-tier function cannot ship without a
 * group here, and a regex-tier function cannot leak into the menu.
 *
 * The grouping is web-local intent metadata the descriptor table does not hold;
 * the per-function label and one-line blurb come from the descriptor.
 */
export const STANDARDIZATION_FUNCTION_GROUPS: Array<StandardizationFunctionGroup> =
  [
    { label: "Letter case", functionNames: ["to_upper_case", "to_lower_case"] },
    {
      label: "Whitespace",
      functionNames: ["trim_whitespace", "squash_spaces"],
    },
    {
      label: "Remove characters",
      functionNames: [
        "remove_accents",
        "remove_non_ascii",
        "remove_punctuation",
        "remove_dashes",
        "replace_separators_with_spaces",
      ],
    },
    { label: "Names", functionNames: ["remove_affixes", "phonetic"] },
    {
      label: "Reshape the value",
      functionNames: ["substring", "pad_left", "parse_date"],
    },
    {
      label: "Places",
      functionNames: ["zip3", "state_code", "usps_street_name"],
    },
    { label: "Email addresses", functionNames: ["gmail_address"] },
    { label: "Drop or default", functionNames: ["null_if", "coalesce"] },
  ];

/**
 * Every function name the workbench lets an operator add, flattened from
 * {@link STANDARDIZATION_FUNCTION_GROUPS}. Exported so the parity test can assert
 * this set equals the descriptor table's `tier: "standard"` names in both
 * directions.
 */
export const authorableFunctionNames: ReadonlySet<string> = new Set(
  STANDARDIZATION_FUNCTION_GROUPS.flatMap((group) => group.functionNames),
);

/**
 * The raw-pattern functions (`tier: "regex"`), grouped under the "advanced"
 * section of the add-step menu. Each authors an operator-supplied regular
 * expression: it runs under the linear-time engine (no catastrophic backtrack)
 * and the descriptor's schema bounds the pattern's length and dialect, but a
 * wrong pattern still shapes which records match -- so these sit apart from
 * {@link STANDARDIZATION_FUNCTION_GROUPS} and are never shown as a recommended
 * fix. The per-party cleaning editors offer them directly; the cross-party,
 * token-embedded element-transform editor holds them back (read-only) via the
 * same `allowRawPatterns` gate, except the fan-out functions
 * ({@link EXPERT_FUNCTION_GROUPS_FAN_OUT_ONLY}), which a key element accepts.
 *
 * A parity test ({@link expertFunctionNames}) pins this set to the descriptor
 * table's `tier: "regex"` names in both directions, so an added regex-tier
 * function cannot ship without a group here, and a standard-tier function
 * cannot leak into the expert menu.
 */
export const STANDARDIZATION_EXPERT_FUNCTION_GROUPS: Array<StandardizationFunctionGroup> =
  [
    {
      label: "Raw patterns (advanced)",
      functionNames: [
        "filter_regex",
        "extract_regex",
        "replace_regex",
        "split_on",
      ],
    },
  ];

/**
 * Every function name the advanced group lets an operator add, flattened from
 * {@link STANDARDIZATION_EXPERT_FUNCTION_GROUPS}. Exported so the parity test can
 * assert this set equals the descriptor table's `tier: "regex"` names in both
 * directions, and that it is disjoint from {@link authorableFunctionNames}.
 */
export const expertFunctionNames: ReadonlySet<string> = new Set(
  STANDARDIZATION_EXPERT_FUNCTION_GROUPS.flatMap(
    (group) => group.functionNames,
  ),
);

/** Whether @alcove/linkage-terms classes `functionName` as fan-out (`FAN_OUT_FUNCTION_NAMES`). */
export function isFanOutFunction(functionName: string): boolean {
  return FAN_OUT_FUNCTION_NAMES.includes(functionName);
}

function expertGroupsKeeping(
  keep: (functionName: string) => boolean,
): Array<StandardizationFunctionGroup> {
  return STANDARDIZATION_EXPERT_FUNCTION_GROUPS.map((group) => ({
    ...group,
    functionNames: group.functionNames.filter(keep),
  })).filter((group) => group.functionNames.length > 0);
}

/**
 * The advanced groups with every function the library classes as fan-out
 * removed, for a menu under terms that refuse one ({@link
 * cleaningFanOutRefusedUnder}).
 */
export const EXPERT_FUNCTION_GROUPS_WITHOUT_FAN_OUT: Array<StandardizationFunctionGroup> =
  expertGroupsKeeping((name) => !isFanOutFunction(name));

/**
 * The advanced groups narrowed to the functions the library classes as fan-out,
 * for the key-element editor: a key element accepts one, while every other raw
 * pattern stays read-only there. */
export const EXPERT_FUNCTION_GROUPS_FAN_OUT_ONLY: Array<StandardizationFunctionGroup> =
  expertGroupsKeeping(isFanOutFunction);

/** A cleaning step refused under the terms: the field it cleans, the
 * column that field is cleaned from, and the step's function. */
export interface RefusedCleaningFanOut {
  output: string;
  input: string;
  functionName: string;
}

/**
 * The first cleaning step that splits a value into several match candidates,
 * where the terms refuse one. Read from the library's own refusal
 * (`assertFanOutImplemented`, whose cleaning half throws an
 * `OperatorConfigError`), so this refuses exactly the cleaning the mint and the
 * run refuse. A refusal of the terms' own keys is not this question.
 */
export function refusedCleaningFanOut(
  terms: LinkageTerms,
  standardization: Standardization,
): RefusedCleaningFanOut | undefined {
  try {
    assertFanOutImplemented(terms, standardization);
    return undefined;
  } catch (error) {
    if (!(error instanceof OperatorConfigError)) {
      if (error instanceof UsageError) return undefined;
      throw error;
    }
  }
  for (const transformation of standardization) {
    const step = (transformation.steps ?? []).find((candidate) =>
      FAN_OUT_FUNCTION_NAMES.includes(candidate.function),
    );
    if (step !== undefined)
      return {
        output: transformation.output,
        input: transformation.input,
        functionName: step.function,
      };
  }
  throw new Error(
    "the library refused a cleaning fan-out, but no cleaning step is a fan-out",
  );
}

/** Whether `terms` refuse any cleaning step that splits a value, asked of
 * {@link refusedCleaningFanOut} over one step of each fan-out function. */
export function cleaningFanOutRefusedUnder(terms: LinkageTerms): boolean {
  return (
    refusedCleaningFanOut(
      terms,
      FAN_OUT_FUNCTION_NAMES.map((name) => ({
        output: name,
        input: name,
        steps: [{ function: name }],
      })),
    ) !== undefined
  );
}

/**
 * The plain-language label the add-step menu and the step rows show for
 * `coalesce`, in place of the descriptor's SQL term. It states the condition
 * the descriptor states -- a value an earlier rule of the SAME pipeline
 * emptied -- rather than the "fill in for an absent or empty input" framing,
 * which would invite an author to expect blank-ish records to participate. A
 * record whose field is absent never enters the pipeline at all; semantics are
 * in `docs/EXCHANGE_REFERENCE.md`, "Null propagation".
 */
const COALESCE_LABEL = "Substitute a default where a rule emptied the value";

/**
 * The editor-facing label and one-line blurb for a function. The blurb is always
 * the descriptor's own; the label is the descriptor's except for `coalesce`,
 * which takes {@link COALESCE_LABEL}.
 *
 * Falls back to the function name as the label when no descriptor matches --
 * unreachable from the add-step menu (parity-tested) but reachable via an
 * imported linkage-terms document, whose transform `function` is free text and
 * rendered raw. The fallback name is run through {@link sanitizeForDisplay}: a
 * partner-controlled string must never reach the DOM holding control, bidi-
 * override, or homoglyph bytes that could spoof a different, benign function
 * name -- the same sanitizing the acceptor consent screen applies.
 */
export function functionDisplay(functionName: string): {
  label: string;
  blurb: string;
} {
  const descriptor = descriptorFor(functionName);
  if (descriptor === undefined)
    return { label: sanitizeForDisplay(functionName), blurb: "" };
  return {
    label: functionName === "coalesce" ? COALESCE_LABEL : descriptor.label,
    blurb: descriptor.blurb,
  };
}

/**
 * The label a step row shows: the built-in two-character filter in plain
 * words, any other step its {@link functionDisplay} label. Recognition is
 * @alcove/linkage-terms's {@link isAtLeastTwoCharactersFilter}, exact pattern equality, so a
 * pattern the operator edits (or a partner wrote) shows as a raw filter.
 */
export function stepLabel(step: {
  function: string;
  params?: unknown;
}): string {
  if (isAtLeastTwoCharactersFilter(step))
    return `Keep values of ${AT_LEAST_TWO_CHARACTERS_LABEL}`;
  return functionDisplay(step.function).label;
}

// --- What a closed step or rule says ------------------------------------------

const INVISIBLE_CHARACTERS = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

/** One authored text on a closed line, its letters and backslashes as its input
 * shows them, its controls and invisible characters marked, and in quotes where
 * a reader could not otherwise tell where it starts and ends
 * (docs/spec/DISPLAY_ESCAPE.md, Result cells on a terminal). */
function shownText(text: string): string {
  if (text === "") return "(empty)";
  const shown = replaceControlsInResultCell(text).replace(
    INVISIBLE_CHARACTERS,
    (character) =>
      `<${character.codePointAt(0)!.toString(16).padStart(4, "0")}>`,
  );
  return /^\s|\s$|[,;"]/.test(text)
    ? `"${shown.replaceAll('"', '""')}"`
    : shown;
}

/** A list of authored texts on a closed line. */
export function shownTextList(texts: ReadonlyArray<string>): string {
  return texts.map(shownText).join(", ");
}

function shownParamValue(value: unknown): string {
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (Array.isArray(value))
    return value.length === 0
      ? "none"
      : shownTextList(value.map(describeTransformParamValue));
  return shownText(describeTransformParamValue(value));
}

/**
 * What a closed step says of its settings, as the run applies them: each one
 * stated, or left to its default, after its name where the step has several.
 * `undefined` where the step's label says all of it, or the step has no
 * settings here.
 */
export function stepSettingsText(step: {
  function: string;
  params?: Record<string, unknown>;
}): string | undefined {
  const descriptor = descriptorFor(step.function);
  if (descriptor === undefined || isAtLeastTwoCharactersFilter(step))
    return undefined;
  const fields = describeParamFields(descriptor);
  const settings = fields.flatMap(({ key, label, defaultValue }) => {
    const value = step.params?.[key] ?? defaultValue;
    return value === undefined
      ? []
      : [{ label, shown: shownParamValue(value) }];
  });
  if (settings.length === 0)
    return fields.length === 0 ? undefined : "Nothing entered";
  // The single value and the list of a null_if are two forms of one setting.
  const named = fields.length > 1 && step.function !== "null_if";
  return settings
    .map(({ label, shown }) => (named ? `${label}: ${shown}` : shown))
    .join("; ");
}

// --- An emptied setting ------------------------------------------------------

/**
 * What a step states for a text or list setting whose control was emptied, its
 * control having opened on `openedWith`: `undefined`, for a setting no longer
 * stated, where the step can do without it. One it needs is stated as empty,
 * which its validation names. A text the step can state as empty, and did when
 * the control opened, is stated so again: the box shows both alike, so emptying
 * it undoes what was typed.
 */
export function emptiedParamValue(
  descriptor: StandardizationFunctionDescriptor,
  { key, kind }: Pick<ParamField, "key" | "kind">,
  openedWith: unknown,
): "" | [] | undefined {
  const accepts = (value: unknown) =>
    validateParamValue(descriptor, key, value).ok;
  if (openedWith === "" && accepts("")) return "";
  if (accepts(undefined)) return undefined;
  return kind === "stringArray" ? [] : "";
}

// --- A coalesce that substitutes nothing where it sits -----------------------

/**
 * Why a declared `coalesce` substitutes nothing at the position it occupies:
 *
 * - `"no-emptying-rule"` -- no step before it can leave a realized value empty,
 *   so its substituting branch is never reached.
 * - `"no-text-default"` -- an emptying rule does precede it, but the step
 *   declares no `default` at all, which the library runs as a pass-through. A
 *   default
 *   declared as anything other than text does not reach here: the library
 *   refuses it
 *   where the document is decoded.
 */
type InertCoalesceCause = "no-emptying-rule" | "no-text-default";

/**
 * Why the `coalesce` at a position substitutes nothing there, or `undefined`
 * where it does substitute (and for any other function).
 *
 * The verdict is the library's: {@link coalesceSubstitutesConstant} decides
 * whether the substitution fires, {@link stepCanEmptyRealizedValue} decides its
 * position half, and the cause follows by elimination between them -- this
 * function classifies nothing of its own, so it cannot drift from the runtime.
 * Position is checked first because a coalesce with no preceding emptying rule
 * substitutes nothing regardless of its declared default.
 *
 * `precedingSteps` is required rather than defaulted: the verdict is a property
 * of the position, not of the step alone, so adding or moving an emptying step
 * re-answers this.
 */
export function inertCoalesceCause(
  step: TransformStep,
  precedingSteps: ReadonlyArray<TransformStep>,
): InertCoalesceCause | undefined {
  if (step.function !== "coalesce") return undefined;
  if (coalesceSubstitutesConstant(step, precedingSteps)) return undefined;
  return precedingSteps.some(stepCanEmptyRealizedValue)
    ? "no-text-default"
    : "no-emptying-rule";
}

/**
 * What the step editor tells an author about a coalesce that substitutes nothing
 * where it sits, one line per {@link InertCoalesceCause}, each naming the remedy
 * that reaches its own cause. Advice, not a refusal: a pipeline holding such a
 * step is valid, mints, and runs -- the pipeline runs the step as a
 * pass-through.
 */
export const INERT_COALESCE_ADVICE: Record<InertCoalesceCause, string> = {
  "no-emptying-rule":
    "This default is never used: no step before it can leave a value empty. " +
    "Move it after a step that can, or remove it.",
  "no-text-default":
    "This step substitutes nothing until it declares a text default value.",
};

// --- Settings beside the steps ----------------------------------------------

/**
 * The two settings of a field's cleaning that are not steps: the shared-value
 * limit and the last-name rule (docs/spec/DEFAULT_STANDARDIZATION.md,
 * Shared-value screens and First name beside a listed last name). An absent key
 * is a setting the field does not state.
 */
export type CleaningSettings = Pick<
  Standardization[number],
  "maxPeoplePerValue" | "nullIfLastName"
>;

/** The last-name rule's shape, as the configuration states it. */
export type NullIfLastNameRule = NonNullable<
  CleaningSettings["nullIfLastName"]
>;

/** The settings `transformation` states, leaving an unstated one absent. */
export function cleaningSettingsOf(
  transformation: Standardization[number],
): CleaningSettings {
  return {
    ...(transformation.maxPeoplePerValue === undefined
      ? {}
      : { maxPeoplePerValue: transformation.maxPeoplePerValue }),
    ...(transformation.nullIfLastName === undefined
      ? {}
      : { nullIfLastName: transformation.nullIfLastName }),
  };
}

/** `transformation` stating exactly `settings`: a setting absent from
 * `settings` is removed from it. */
export function transformationWithCleaningSettings(
  transformation: Standardization[number],
  settings: CleaningSettings,
): Standardization[number] {
  const {
    maxPeoplePerValue: _limit,
    nullIfLastName: _rule,
    ...binding
  } = transformation;
  return { ...binding, ...cleaningSettingsOf({ ...binding, ...settings }) };
}

/**
 * Whether `value` is a shared-value limit the configuration schema accepts,
 * judged by that schema itself so the editor admits exactly what the
 * command line reads. An unset limit is accepted: the field has no screen.
 */
export function isMaxPeoplePerValueValid(value: unknown): boolean {
  if (value === undefined) return true;
  return StandardizationSchema.safeParse([
    { output: "field", input: "column", maxPeoplePerValue: value },
  ]).success;
}

/** What the editor tells an author about a limit {@link isMaxPeoplePerValueValid}
 * refuses. */
export const MAX_PEOPLE_PER_VALUE_REFUSAL =
  "Enter a whole number of 1 or more, or leave it empty to keep shared values.";

/** What the closed shared-value limit says. */
export function maxPeoplePerValueText(limit: number | undefined): string {
  return limit === undefined ? "No limit" : String(limit);
}

/** What the closed last-name rule says. */
export function nullIfLastNameText(
  rule: NullIfLastNameRule | undefined,
): string {
  if (rule === undefined) return "Not set";
  const values =
    rule.values.length === 0 ? "no values" : shownTextList(rule.values);
  const lastNames =
    rule.lastNames.length === 0
      ? "no last names"
      : shownTextList(rule.lastNames);
  return `${values} beside ${lastNames}`;
}

/** The last-name rule two lists state, or none when both are empty. */
export function nullIfLastNameFromLists(
  values: Array<string>,
  lastNames: Array<string>,
): NullIfLastNameRule | undefined {
  return values.length === 0 && lastNames.length === 0
    ? undefined
    : { values, lastNames };
}

/**
 * The note for a last-name rule with exactly one of its two lists empty, which
 * drops nothing; `undefined` for an absent or complete rule.
 */
export function halfFilledLastNameRuleNotice(
  values: ReadonlyArray<string>,
  lastNames: ReadonlyArray<string>,
): string | undefined {
  if (values.length > 0 && lastNames.length === 0)
    return "Add at least one last name, or this rule drops nothing.";
  if (values.length === 0 && lastNames.length > 0)
    return "Add at least one value, or this rule drops nothing.";
  return undefined;
}

/**
 * The steps that clean this party's last names for a last-name rule, chosen by
 * the function the run chooses them with ({@link lastNameColumn}), or
 * `undefined` when `metadata` has no `role: linkage` last name column, where
 * the rule drops nothing.
 */
export function lastNameCleaningSteps(
  standardization: Standardization,
  metadata: ReadonlyArray<ColumnMetadata>,
  linkageFields: LinkageTerms["linkageFields"],
): Array<StandardizationStep> | undefined {
  // The rows decide only a date column's input format, never these steps.
  return lastNameColumn(standardization, metadata, { linkageFields }, [])
    ?.steps;
}

/**
 * Layer per-field cleaning settings onto a derived standardization, keyed by
 * the field name: each override states the field's limit and last-name rule
 * whole ({@link transformationWithCleaningSettings}). It is not gated on the
 * input column, so the settings stay across a rebind, as the inviter's do.
 */
export function applyCleaningSettingsOverrides(
  base: Standardization,
  overrides: ReadonlyMap<string, CleaningSettings>,
): Standardization {
  return base.map((transformation) => {
    const override = overrides.get(transformation.output);
    return override === undefined
      ? transformation
      : transformationWithCleaningSettings(transformation, override);
  });
}

/**
 * What `steps` make of an entry of the last-name rule, or `undefined` when the
 * entry comes through unchanged or a step cannot run yet. The rule compares
 * its entries, NFC-normalized, with cleaned values -- a value entry with the
 * field's, a last-name entry with the last names' -- so an entry the cleaning
 * changes never matches.
 */
export function lastNameRuleEntryCleaned(
  entry: string,
  steps: ReadonlyArray<StandardizationStep>,
): FieldValue | undefined {
  if (!steps.every(isStepValid)) return undefined;
  const normalized = entry.normalize("NFC");
  let cleaned: FieldValue;
  try {
    cleaned = runPipeline(normalized, [...steps]);
  } catch {
    return undefined;
  }
  if (cleaned === normalized) return undefined;
  if (cleaned instanceof Set && cleaned.size === 1 && cleaned.has(normalized))
    return undefined;
  return cleaned;
}

/** The warning beside a value entry the field's cleaning changes, given what
 * {@link lastNameRuleEntryCleaned} made of it. */
export function lastNameRuleEntryNotice(
  entry: string,
  cleaned: FieldValue,
): string {
  return changedEntryNotice("This field's cleaning", entry, cleaned);
}

/** The warning beside a last-name entry the party's last-name cleaning
 * ({@link lastNameCleaningSteps}) changes, given what
 * {@link lastNameRuleEntryCleaned} made of it. */
export function lastNameRuleLastNameNotice(
  entry: string,
  cleaned: FieldValue,
): string {
  return changedEntryNotice("Your last-name cleaning", entry, cleaned);
}

function changedEntryNotice(
  cleaning: string,
  entry: string,
  cleaned: FieldValue,
): string {
  const shown = `"${sanitizeForDisplay(entry)}"`;
  if (cleaned === null)
    return `${cleaning} drops ${shown}, so it never matches. Remove it.`;
  if (cleaned instanceof Set) {
    const parts = [...cleaned]
      .map((part) => `"${sanitizeForDisplay(part)}"`)
      .join(", ");
    return `${cleaning} splits ${shown} into ${parts}, so it never matches. Enter each part on its own instead.`;
  }
  const result = `"${sanitizeForDisplay(cleaned)}"`;
  return `${cleaning} turns ${shown} into ${result}, so it never matches. Enter ${result} instead.`;
}
