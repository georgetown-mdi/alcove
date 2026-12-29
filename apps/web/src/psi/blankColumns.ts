/**
 * The columns of this party's file that the keys match on and that hold no
 * value in any row, as the setup screens list them from the page's own sweep
 * of the file, and the setting that allows one. The run makes the check that
 * decides, before it connects (`prepareForExchange`). No React.
 */

import {
  failureCauseOf,
  lastFourOnlyClause,
  matchingColumnBlankClause,
  matchingColumnBlankReason,
} from "@alcove/failure-causes/failureCause";
import { blankMatchingColumns } from "@alcove/standardization/blankColumns";
import { producesNoValue } from "@alcove/standardization/fieldCoverage";

import { isolatedColumnName } from "@components/ColumnName";

import { SEMANTIC_TYPE_LABELS } from "./metadataEditing";

import type { BlankMatchingColumn } from "@alcove/failure-causes/failureCause";
import type { FieldValueCoverage } from "@alcove/standardization/fieldCoverage";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

/** The label of the checkbox that allows a column to be blank. */
export const BLANK_COLUMN_LABEL = "May be blank";

/** What the checkbox does, stated at it, for a column that is blank or
 * (`lastFourOnly`) holds only the last four digits. */
export function blankColumnHelp(lastFourOnly: boolean): string {
  return (
    "An exchange stops before it connects when " +
    (lastFourOnly
      ? "a Social Security number column it matches on holds only the last " +
        "four digits"
      : "a column it matches on has no value in any row") +
    ", unless you tick this. Alcove does not tell your partner about this " +
    "setting. Your partner's software may be able to tell that a column had " +
    `no ${lastFourOnly ? "full numbers" : "values"}.`
  );
}

/** The checkbox beside each column of one screen. */
export interface BlankColumnsControl {
  /** The columns the page's sweep found blank, allowed ones included. */
  blank: ReadonlyArray<BlankMatchingColumn>;
  /** The columns the person allowed to be blank. */
  allowed: ReadonlyArray<string>;
  /** Whether the person still sets the terms, so a column can take the
   * last-four type. */
  offersLastFourType?: boolean;
  onAllowed: (column: string, allowed: boolean) => void;
}

/** `allowed` with `column` added or taken out, or undefined where that leaves
 * none. */
export function withBlankColumnAllowed(
  allowed: ReadonlyArray<string> | undefined,
  column: string,
  allow: boolean,
): Array<string> | undefined {
  const others = (allowed ?? []).filter((name) => name !== column);
  const next = allow ? [...others, column] : others;
  return next.length === 0 ? undefined : next;
}

/** The document field the setting contributes: the allowed columns that
 * `columns`, the file's own, include, and nothing where there is none. */
export function allowedBlankColumnsField(
  allowed: ReadonlyArray<string> | undefined,
  columns: ReadonlyArray<string>,
): { allowedBlankColumns?: Array<string> } {
  const kept = (allowed ?? []).filter((name) => columns.includes(name));
  return kept.length === 0 ? {} : { allowedBlankColumns: kept };
}

/** Whether the sweep `rates` found no value for the field `transformation`
 * cleans. A field it has not counted from that input column yet counts as
 * having one. */
function sweptWithoutValue(
  { output, input }: Pick<Standardization[number], "output" | "input">,
  rates: ReadonlyMap<string, FieldValueCoverage>,
): boolean {
  const rate = rates.get(output);
  return rate !== undefined && rate.input === input && producesNoValue(rate);
}

/** What a Cleaning tab says of a field with no value in any row. A run stops
 * over it (`stops`), or would but its column is marked to be blank (`marked`).
 * A run does not stop over a field no key reads to match on: `unused`, or
 * `condition-only` where a key's condition reads it. */
export type BlankFieldState = "stops" | "marked" | "unused" | "condition-only";

/**
 * The state of each field of `cleaning` the sweep `rates` found no value for,
 * by its name there; none before the first sweep. `terms`, `standardization`
 * and `metadata` are the run's, and `termsNames` holds the name `terms` give a
 * field that `cleaning` knows by another.
 */
export function blankFieldStates({
  terms,
  standardization,
  metadata,
  allowedBlankColumns,
  rates,
  cleaning = standardization,
  termsNames,
}: {
  terms: LinkageTerms;
  standardization: Standardization;
  metadata: Metadata;
  allowedBlankColumns: ReadonlyArray<string> | undefined;
  rates: ReadonlyMap<string, FieldValueCoverage> | null;
  cleaning?: Standardization;
  termsNames?: ReadonlyMap<string, string>;
}): Map<string, BlankFieldState> {
  const states = new Map<string, BlankFieldState>();
  if (rates === null) return states;
  // The fields a run judges: the ones it asks about.
  const judged = new Set<string>();
  blankMatchingColumns({
    terms,
    standardization,
    metadata,
    allowedBlankColumns: [],
    hasValue: (field) => {
      judged.add(field);
      return true;
    },
    holdsLastFourOnly: () => false,
  });
  const conditions = new Set(
    terms.linkageKeys.map(({ condition }) => condition?.missingField),
  );
  for (const { output } of cleaning) {
    const rate = rates.get(output);
    if (rate === undefined || !producesNoValue(rate)) continue;
    const name = termsNames?.get(output) ?? output;
    states.set(
      output,
      judged.has(name)
        ? allowedBlankColumns?.includes(rate.input) === true
          ? "marked"
          : "stops"
        : conditions.has(name)
          ? "condition-only"
          : "unused",
    );
  }
  return states;
}

/** The columns an element of one of `terms`' keys reads: the ones a run stops
 * over when they are blank and not allowed to be. */
export function columnsMatchedOn({
  terms,
  standardization,
  metadata,
}: {
  terms: LinkageTerms;
  standardization: Standardization;
  metadata: Metadata;
}): Set<string> {
  return new Set(
    blankMatchingColumns({
      terms,
      standardization,
      metadata,
      allowedBlankColumns: [],
      hasValue: () => false,
      holdsLastFourOnly: () => false,
    }).map(({ name }) => name),
  );
}

/** The columns `terms`' keys match on that the sweep `rates` found no value
 * in; none before the first sweep. */
export function sweptBlankColumns({
  terms,
  standardization,
  metadata,
  rates,
}: {
  terms: LinkageTerms;
  standardization: Standardization;
  metadata: Metadata;
  rates: ReadonlyMap<string, FieldValueCoverage> | null;
}): Array<BlankMatchingColumn> {
  if (rates === null) return [];
  const empty = new Set(
    standardization
      .filter((transformation) => sweptWithoutValue(transformation, rates))
      .map(({ output }) => output),
  );
  return blankMatchingColumns({
    terms,
    standardization,
    metadata,
    allowedBlankColumns: [],
    hasValue: (field) => !empty.has(field),
    holdsLastFourOnly: (field) => rates.get(field)?.lastFourOnly === true,
  }).map(({ name, types: [type], lastFourOnly }) => ({
    name,
    type,
    ...(lastFourOnly === true ? { lastFourOnly } : {}),
  }));
}

/** `columns` without those the person allowed to be blank. */
export function notAllowedBlank(
  columns: ReadonlyArray<BlankMatchingColumn>,
  allowed: ReadonlyArray<string> | undefined,
): Array<BlankMatchingColumn> {
  return columns.filter(({ name }) => allowed?.includes(name) !== true);
}

function withIsolatedNames(
  columns: ReadonlyArray<BlankMatchingColumn>,
): Array<BlankMatchingColumn> {
  return columns.map((column) => ({
    ...column,
    name: isolatedColumnName(column.name),
  }));
}

/** What `columns` lack, as a clause: `column "ssn" produces no Social Security
 * number in any row` ({@link matchingColumnBlankClause}). */
export function blankColumnsClause(
  columns: ReadonlyArray<BlankMatchingColumn>,
): string {
  return matchingColumnBlankClause(withIsolatedNames(columns));
}

/** Whether every one of `columns` holds only the last four digits. */
function allLastFourOnly(columns: ReadonlyArray<BlankMatchingColumn>): boolean {
  return columns.every(({ lastFourOnly }) => lastFourOnly === true);
}

/** `count` columns that lack values in more ways than one, as a clause. */
export function columnsMissingValuesClause(count: number): string {
  return `${count} columns used for matching are missing values`;
}

function capitalized(clause: string): string {
  return clause.charAt(0).toUpperCase() + clause.slice(1);
}

const UNSTOPPED_REASON = {
  marked: `It is marked "${BLANK_COLUMN_LABEL}".`,
  unused: "No matching key that is turned on uses it.",
  "condition-only": "No matching key uses it to match.",
} satisfies Record<Exclude<BlankFieldState, "stops">, string>;

/** What is said of a blank `column` no run stops over. */
export function unstoppedBlankColumnNote(
  column: BlankMatchingColumn,
  state: Exclude<BlankFieldState, "stops">,
): string {
  const clause =
    column.lastFourOnly === true && state !== "marked"
      ? lastFourOnlyClause([isolatedColumnName(column.name)])
      : blankColumnsClause([column]);
  return `${capitalized(clause)}. ${UNSTOPPED_REASON[state]}`;
}

/** {@link blankColumnsClause} as a sentence that says what it stops. */
export function blankColumnsSentence(
  columns: ReadonlyArray<BlankMatchingColumn>,
): string {
  return `${capitalized(matchingColumnBlankReason(withIsolatedNames(columns)))}.`;
}

/** The title over a run that stopped on `columns`. */
export function blankColumnsTitle(
  columns: ReadonlyArray<BlankMatchingColumn>,
): string {
  if (columns.length === 1)
    return allLastFourOnly(columns)
      ? "A column used for matching holds only the last four digits"
      : "A column used for matching is blank";
  return columns.some(({ lastFourOnly }) => lastFourOnly === true)
    ? "Columns used for matching are missing values"
    : "Columns used for matching are blank";
}

/** What to do about the blank `columns`, after `first` where the screen that
 * holds them has to be reached. `offersLastFourType` where the person still
 * sets the terms, so a column of last four digits can take their type. */
export function blankColumnsStep(
  columns: ReadonlyArray<BlankMatchingColumn>,
  {
    first = "",
    offersLastFourType = false,
  }: { first?: string; offersLastFourType?: boolean } = {},
): string {
  const lastFour = columns.some(({ lastFourOnly }) => lastFourOnly === true);
  const typed = allLastFourOnly(columns)
    ? columns.length === 1
      ? "the column's type"
      : "each column's type"
    : "the type of a column that holds only the last four digits";
  return (
    `${first}${first === "" ? "C" : "c"}hoose a corrected file, ` +
    (offersLastFourType && lastFour
      ? `set ${typed} to "${SEMANTIC_TYPE_LABELS.ssn4}", `
      : "") +
    `or tick "${BLANK_COLUMN_LABEL}" beside ` +
    (columns.length === 1 ? "the column." : "each column.")
  );
}

/** The blank columns `error` stopped a run over, or undefined for any other
 * failure. */
export function blankColumnsStoppedOver(
  error: unknown,
): ReadonlyArray<BlankMatchingColumn> | undefined {
  const cause = failureCauseOf(error);
  return cause?.kind === "matching-column-blank" ? cause.columns : undefined;
}

/** What stops a setup screen over `columns`, with what to do
 * ({@link blankColumnsStep}). */
export function blankColumnsProblem(
  columns: ReadonlyArray<BlankMatchingColumn>,
  offersLastFourType = false,
): string {
  return (
    `${blankColumnsSentence(columns)} ` +
    blankColumnsStep(columns, { offersLastFourType })
  );
}
