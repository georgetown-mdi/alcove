/**
 * The columns of this party's file that the keys match on and that hold no
 * value in any row, as the setup screens list them from the page's own sweep
 * of the file, and the setting that allows one. The run makes the check that
 * decides, before it connects (`prepareForExchange`). No React.
 */

import {
  failureCauseOf,
  matchingColumnBlankClause,
} from "@alcove/failure-causes/failureCause";
import { blankMatchingColumns } from "@alcove/standardization/blankColumns";
import { producesNoValue } from "@alcove/standardization/fieldCoverage";

import { isolatedColumnName } from "@components/ColumnName";

import type { BlankMatchingColumn } from "@alcove/failure-causes/failureCause";
import type { FieldValueCoverage } from "@alcove/standardization/fieldCoverage";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

/** The label of the checkbox that allows a column to be blank. */
export const BLANK_COLUMN_LABEL = "May be blank";

/** What the checkbox does, stated at it. */
export const BLANK_COLUMN_HELP =
  "An exchange stops before it connects when a column it matches on has no " +
  "value in any row, unless you tick this. Alcove does not tell your partner " +
  "about this setting. Your partner's software may be able to tell that a " +
  "column had no values.";

/** The checkbox beside each column of one screen. */
export interface BlankColumnsControl {
  /** The columns the page's sweep found blank, allowed ones included. */
  blank: ReadonlyArray<BlankMatchingColumn>;
  /** The columns the person allowed to be blank. */
  allowed: ReadonlyArray<string>;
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

/** Whether the sweep `rate` found no value in any row of a column not allowed
 * to be blank: what a Cleaning tab warns of. */
export function blankNotAllowed(
  rate: FieldValueCoverage,
  allowed: ReadonlyArray<string> | undefined,
): boolean {
  return producesNoValue(rate) && allowed?.includes(rate.input) !== true;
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
  }).map(({ name, types: [type] }) => ({ name, type }));
}

/** `columns` without those the person allowed to be blank. */
export function notAllowedBlank(
  columns: ReadonlyArray<BlankMatchingColumn>,
  allowed: ReadonlyArray<string> | undefined,
): Array<BlankMatchingColumn> {
  return columns.filter(({ name }) => allowed?.includes(name) !== true);
}

/** What `columns` lack, as a clause: `column "ssn" produces no Social Security
 * number in any row`. */
export function blankColumnsClause(
  columns: ReadonlyArray<BlankMatchingColumn>,
): string {
  return matchingColumnBlankClause(
    columns.map(({ name, type }) => ({
      name: isolatedColumnName(name),
      type,
    })),
  );
}

function capitalized(clause: string): string {
  return clause.charAt(0).toUpperCase() + clause.slice(1);
}

/** What is said of blank `columns` allowed to be, which stop nothing. */
export function allowedBlankColumnsNote(
  columns: ReadonlyArray<BlankMatchingColumn>,
): string {
  return (
    `${capitalized(blankColumnsClause(columns))}. ` +
    `${columns.length === 1 ? "It is" : "They are"} marked ` +
    `"${BLANK_COLUMN_LABEL}".`
  );
}

/** {@link blankColumnsClause} as a sentence that says what it stops. */
export function blankColumnsSentence(
  columns: ReadonlyArray<BlankMatchingColumn>,
): string {
  return (
    capitalized(blankColumnsClause(columns)) +
    `, so ${columns.length === 1 ? "it" : "they"} cannot be used for matching.`
  );
}

/** The title over a run that stopped on `count` blank columns. */
export function blankColumnsTitle(count: number): string {
  return count === 1
    ? "A column used for matching is blank"
    : "Columns used for matching are blank";
}

/** What to do about `count` blank columns, after `first` where the screen that
 * holds the columns has to be reached. */
export function blankColumnsStep(count: number, first = ""): string {
  return (
    `${first}${first === "" ? "C" : "c"}hoose a corrected file, or tick ` +
    `"${BLANK_COLUMN_LABEL}" beside ` +
    (count === 1 ? "the column." : "each column.")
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

/** What stops a setup screen over `columns`, with what to do. */
export function blankColumnsProblem(
  columns: ReadonlyArray<BlankMatchingColumn>,
): string {
  return `${blankColumnsSentence(columns)} ${blankColumnsStep(columns.length)}`;
}
