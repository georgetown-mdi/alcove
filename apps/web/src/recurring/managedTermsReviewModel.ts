/**
 * What the review of a partner's changed terms says, for a terms update, for
 * terms kept from a run and for a run in progress alike: the input file they
 * are checked against, and why they cannot be accepted.
 */

import {
  MISSING_FIELD_CONDITION_TYPE_WORDS,
  admitsMissingFieldConditionType,
} from "@alcove/linkage-terms/linkageKeyCondition";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { fieldLabels } from "@psi/authoring/linkageFieldLabel";
import { managedColumnsChoosable } from "@psi/managed/managedTermsFieldChoices";

import { CHECK_COLUMNS_HEADING } from "./managedTermsFieldListModel";

import type {
  ManagedTermsDecision,
  ManagedTermsWeighed,
} from "@psi/managed/managedTermsDecision";

/** The control that opens the new terms. */
export const NEW_TERMS_LABEL = "The new terms";

/** The heading and first line over the new terms, and the heading of a legal
 * agreement among them. */
export const NEW_TERMS_FRAMING = {
  heading: NEW_TERMS_LABEL,
  intro: "This exchange uses these terms if you accept them.",
  agreementHeading: "These terms attach a legal agreement.",
} as const;

/** What a person does about a key marked less certain in a partner's terms. */
export const NEW_TERMS_LESS_CERTAIN_REMEDY =
  "To leave them out, ask your partner for terms without them.";

/** Why the input file is asked for. */
export const TERMS_INPUT_FILE_TEXT =
  "Choose the input file you use for this exchange, so this page can check " +
  "that your columns cover the new terms. It is read in your browser and not " +
  "saved.";

/** The action that reads it. */
export const CHOOSE_TERMS_INPUT_FILE_LABEL = "Choose your input file";

/** What is said while the folder's file is read. */
export const READING_TERMS_INPUT_TEXT = "Reading your input file.";

/** What is said once the file is read and the terms can be accepted. */
export const TERMS_INPUT_COVERS_TEXT =
  "This exchange can use your input file with the new terms.";

/** Where the reader is told why the terms cannot be accepted: at the list of
 * columns, or in a run that stops, with the terms `kept` for that list or not. */
type TermsReviewPlace = "list" | "run-kept" | "run";

/**
 * Why the terms `weighed` is for cannot be accepted, and what to do, or
 * `undefined` where they can or the input file is not read yet.
 */
export function termsNotAcceptableText(
  { decision, error }: ManagedTermsWeighed,
  place: TermsReviewPlace = "list",
): string | undefined {
  if (decision === undefined)
    return (
      "A run under your partner's terms would stop before it sent anything. " +
      "Nothing was changed. Ask your partner about the change. The rule the " +
      `terms break: ${sanitizeErrorForDisplay(error)}`
    );
  if (decision.acceptable || decision.inputNeeded || decision.datesUnread)
    return undefined;
  return decision.missing.length + decision.missingSent.length > 0
    ? missingColumnsText(decision, place)
    : "A linkage key in the new terms has a rule that drops every record, " +
        "so a run under them cannot start. Nothing was changed. Ask your " +
        "partner for corrected terms.";
}

/** Names each field with no column, beside the column the exchange reads it
 * from where it names one, and each column it sends that the file lacks. */
function missingColumnsText(
  { before, exchangeFile, missing, missingSent }: ManagedTermsDecision,
  place: TermsReviewPlace,
): string {
  const labels = fieldLabels(exchangeFile.linkageTerms.linkageFields);
  const named = missing.map(({ field, column }) => {
    const label = labels.get(field.name) ?? sanitizeForDisplay(field.name);
    return column === undefined
      ? label
      : `${label} (this exchange reads it from ${sanitizeForDisplay(column)})`;
  });
  named.push(
    ...missingSent.map(
      (column) =>
        `${sanitizeForDisplay(column)} (this exchange sends it to your partner)`,
    ),
  );
  const readsNamed =
    missingSent.length > 0 ||
    missing.some(({ column }) => column !== undefined);
  return [
    "Your input file has no column this exchange can use for: " +
      `${[...new Set(named)].join(", ")}. Nothing was changed.`,
    ...(readsNamed
      ? [
          "Add each column named here back to the file, or check that this " +
            "is the right file.",
        ]
      : []),
    ...(missing.length === 0
      ? []
      : managedColumnsChoosable(before)
        ? [CHOOSE_COLUMNS_REMEDY[place]]
        : [
            "Check that this is the right file, or rename the column for each " +
              "in it to a name Alcove recognizes. If that does not help, ask " +
              "your partner for terms without them.",
          ]),
  ].join(" ");
}

/** What a person does about a field with no column. */
const CHOOSE_COLUMNS_REMEDY: Record<TermsReviewPlace, string> = {
  list:
    `To use these terms, choose a column for each under "${CHECK_COLUMNS_HEADING}". ` +
    "To go on without them, ask your partner for terms that leave them out.",
  "run-kept":
    "To use these terms, choose a column for each on this page. To go on " +
    "without them, ask your partner for terms that leave them out.",
  run: "To go on without them, ask your partner for terms that leave them out.",
};

/** What follows where the input file has no column for a field that only a
 * key's condition reads: every record then meets the condition. */
export function termsNoColumnNotes({
  withoutColumn,
}: ManagedTermsDecision): Array<string> {
  const words = withoutColumn.flatMap(({ type }) =>
    admitsMissingFieldConditionType(type)
      ? [MISSING_FIELD_CONDITION_TYPE_WORDS[type]]
      : [],
  );
  return [...new Set(words)].map(
    (word) =>
      `Your input file has no column for ${word}, so every record of yours ` +
      "counts as having none, and a linkage key only for records without one " +
      "can match any of them. Such a key can then match two different people.",
  );
}

/** What a run in progress says of a change it cannot take on: where the
 * partner's terms are, by whether they were `kept` for the page, and why. */
export function termsStopRunText(
  weighed: ManagedTermsWeighed,
  kept: boolean,
): string {
  const stops = kept
    ? "This run stops, and their terms wait on this page."
    : "This run stops. Their terms could not be kept for this page; your " +
      "next run shows them again.";
  const reason = termsNotAcceptableText(weighed, kept ? "run-kept" : "run");
  return reason === undefined ? stops : `${stops} ${reason}`;
}
