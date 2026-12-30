/**
 * What the review of a partner's changed terms says, for a terms update and
 * for terms kept from a run alike: the full new terms, the input
 * file they need, the columns to choose, and why they cannot be accepted yet.
 */

import {
  displayText,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { SEMANTIC_TYPE_LABELS } from "@psi/metadataEditing";
import { fieldLabels } from "@psi/authoring/linkageFieldLabel";

import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  ManagedChosenDateFormat,
  ManagedOwnSideEffects,
} from "@psi/managed/managedTermsColumns";
import type {
  ManagedTermsDecision,
  ManagedTermsShortfall,
} from "@psi/managed/managedTermsDecision";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";

/** What frames the full new terms, which no invitation holds. */
export const NEW_TERMS_FRAMING = {
  heading: "The new terms in full",
  intro: "Your next run uses all of these once you accept.",
  agreementHeading: "These terms attach a legal agreement.",
} as const;

/** What a person does about a key marked less certain in a partner's terms. */
export const NEW_TERMS_LESS_CERTAIN_REMEDY =
  "To leave them out, decline and ask your partner for terms without them.";

/** Why the input file is asked for. */
export const TERMS_INPUT_FILE_TEXT =
  "Choose the input file you use for this exchange, so this page can check " +
  "that your columns cover the new terms. It is read in your browser and not " +
  "saved.";

/** The action that reads it. */
export const CHOOSE_TERMS_INPUT_FILE_LABEL = "Choose your input file";

/** What is said while the folder's file is read. */
export const READING_TERMS_INPUT_TEXT = "Reading your input file.";

/** The heading over the column choices. */
export const TERMS_COLUMNS_HEADING = "Choose your column for each of these";

export const TERMS_COLUMNS_TEXT =
  "The new terms match on these, and your exchange has no column for them. " +
  "Choosing a column matches on it. It does not change whether the column " +
  "is sent to your partner.";

/** The placeholder of a column choice. */
export const CHOOSE_COLUMN_LABEL = "Choose a column";

/** The label of the choice for `field`, among the fields of `terms`: its type,
 * and for a common ID the name the partner gave it, escaped. */
export function termsFieldLabel(
  field: LinkageField,
  terms: LinkageTerms,
): Displayable {
  return sanitizeForDisplay(
    fieldLabels(terms.linkageFields).get(field.name) ??
      SEMANTIC_TYPE_LABELS[field.type],
  );
}

/** Under which layout a column's dates are read, and how certain it is. */
function chosenDateFormatNote({
  column,
  format,
  replaced,
  fitting,
}: ManagedChosenDateFormat): Displayable {
  const shown = sanitizeForDisplay(format);
  const instead =
    replaced === undefined
      ? displayText``
      : displayText` and not as ${sanitizeForDisplay(replaced)}`;
  const read = displayText`Dates in your column ${sanitizeForDisplay(column)} will be read as ${shown}`;
  const others = fitting
    .filter((other) => other !== format)
    .map((other) => sanitizeForDisplay(other));
  if (fitting.length === 1)
    return displayText`${read}, the format they are written in,${instead}.`;
  const doubt =
    others.length === 0
      ? displayText`they do not show which format they are in`
      : displayText`they fit ${others.reduce((list, other) => displayText`${list} and ${other}`)} as well`;
  return displayText`${read}${instead}, but ${doubt}. Check that they are ${shown}, and rewrite them that way in your file if not.`;
}

/** What accepting does to this party's own side that neither the terms nor the
 * columns and cleaning listed under them show. */
export function termsOwnSideNotes(
  effects: ManagedOwnSideEffects,
): Array<Displayable> {
  const { rowLabel, resultColumnsLost, resultColumnsGained } = effects;
  const named = (columns: ReadonlyArray<string>) =>
    columns
      .map((name) => sanitizeForDisplay(name))
      .reduce((list, name) => displayText`${list}, ${name}`);
  const labelText = (label: string | undefined) =>
    label === undefined
      ? displayText`your own row number`
      : displayText`your column ${sanitizeForDisplay(label)}`;
  return [
    ...(effects.cleaningStored
      ? [
          displayText`Until now each run filled in your cleaning from your file. If you accept, your exchange keeps the cleaning listed below, and reads later files by the same column names and date formats.`,
        ]
      : []),
    ...(effects.columnsStored
      ? [
          displayText`Until now each run worked out your columns from your file. If you accept, your exchange keeps this file's list of columns. A column that only a later file has is not used, and is left out of your result file.`,
        ]
      : []),
    ...new Set(effects.dateFormats.map(chosenDateFormatNote)),
    ...(effects.columnsNotScreenedBy.length > 0
      ? [
          displayText`Cleaning that counts how many people share a value, or that checks the last name, does not read these columns: ${named(effects.columnsNotScreenedBy)}.`,
        ]
      : []),
    ...(rowLabel !== undefined
      ? [
          displayText`The first column of your result file will hold ${labelText(rowLabel.after)}, and not ${labelText(rowLabel.before)}.`,
        ]
      : []),
    ...(resultColumnsLost.length > 0
      ? [
          displayText`Your result file will no longer hold these columns of yours: ${named(resultColumnsLost)}.`,
        ]
      : []),
    ...(resultColumnsGained.length > 0
      ? [
          displayText`Your result file will also hold these columns of yours: ${named(resultColumnsGained)}.`,
        ]
      : []),
  ];
}

const DEAD_KEYS_TEXT =
  "The new terms hold a linkage key whose own rule drops every record, so a " +
  "run under them cannot start.";

/**
 * Why a change whose input file is read cannot be accepted, and what to do, or
 * `undefined` where it can.
 */
export function termsNotAcceptableText(
  decision: ManagedTermsDecision,
): string | undefined {
  if (decision.acceptable || decision.inputNeeded) return undefined;
  if (decision.missing.some(({ column }) => column === undefined))
    return (
      "You can accept once every field above has a column. If your file has " +
      "none for one of them, add it to the file, or decline and ask your " +
      "partner for terms without it."
    );
  if (decision.deadKeyCount > 0)
    return `${DEAD_KEYS_TEXT} Decline, and ask your partner for corrected terms.`;
  return (
    "The columns you chose do not cover every linkage key. Choose a " +
    "different column for each field."
  );
}

/** Why kept terms cannot be reviewed: the record cannot hold them, or a run
 * under them would refuse, with the rule they break. */
export function termsNotRunnableText(error: unknown): string {
  return (
    "A run under your partner's terms would stop before it sent anything. " +
    "Decline, and ask your partner about the change. The rule the terms " +
    `break: ${sanitizeErrorForDisplay(error)}`
  );
}

/** What a run in progress says of a change it cannot take on: why, that it
 * stops, and where the change is answered. */
export function termsShortfallText(
  shortfall: ManagedTermsShortfall,
  terms: LinkageTerms,
): string {
  const stops =
    "This run stops, and your exchange is not changed. Their terms wait on " +
    "this page";
  switch (shortfall.kind) {
    case "columns": {
      const fields = shortfall.missing.map((field) =>
        termsFieldLabel(field, terms),
      );
      return (
        "Your partner's terms differ, as shown below, and match on something " +
        `your exchange has no column for: ${fields.join(", ")}. ${stops}, ` +
        "where you can choose the column and apply them."
      );
    }
    case "dead-keys":
      return (
        `Your partner's terms differ, as shown below. ${DEAD_KEYS_TEXT} ` +
        `${stops}. Ask your partner for corrected terms.`
      );
    case "not-runnable":
      return (
        "Your partner's terms differ, as shown below, and a run under them " +
        `would stop before it sent anything. ${stops}. Ask your partner about ` +
        "the change. The rule the terms break: " +
        sanitizeErrorForDisplay(shortfall.cause)
      );
  }
}
