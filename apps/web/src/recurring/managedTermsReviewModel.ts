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

import {
  columnNamesFound,
  fieldsRead,
  noMatchingColumnIn,
} from "@psi/managed/managedTermsColumns";
import { managedColumnsChoosable } from "@psi/managed/managedTermsFieldChoices";

import { fieldLineLabels } from "./managedTermsFieldListModel";
import { inputFileNewColumns } from "./managedTermsUpdateModel";

import type {
  ManagedTermsDecision,
  ManagedTermsWeighed,
} from "@psi/managed/managedTermsDecision";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LinkageField } from "@alcove/linkage-terms/linkageTermsSchema";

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

/** The action that reads another file once one was read. */
export const CHOOSE_OTHER_TERMS_INPUT_FILE_LABEL = "Choose a different file";

/** What is said while the folder's file is read. */
export const READING_TERMS_INPUT_TEXT = "Reading your input file.";

/** What is said below the list once the terms can be accepted. */
export const TERMS_INPUT_COVERS_TEXT =
  "You can accept these terms with this file. Check the columns above first.";

/** What a person does about a field their file has no column for. */
interface NoColumnRemedy {
  /** What choosing a column is for. */
  aim: string;
  /** What to do where there is no such column, for one field or several. */
  without: (one: boolean) => string;
}

const ASK_PARTNER_WITHOUT: NoColumnRemedy = {
  aim: "To accept these terms",
  without: (one) => `ask your partner for terms without ${one ? "it" : "them"}`,
};

/** For this party's own change, whose keys it can turn off. */
export const TURN_OFF_KEYS: NoColumnRemedy = {
  aim: "To save",
  without: (one) => `turn off the linkage keys that use ${one ? "it" : "them"}`,
};

const capitalized = (text: string): string =>
  text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Why the terms `weighed` is for cannot be accepted, and what to do, below the
 * list of columns, or `undefined` where they can or the input file is not read
 * yet.
 */
export function termsNotAcceptableText(
  weighed: ManagedTermsWeighed,
): string | undefined {
  const { decision } = weighed;
  if (decision === undefined || decision.missing.length === 0)
    return otherReasonText(weighed);
  return decision.datesUnread
    ? undefined
    : missingColumnsText(decision, ASK_PARTNER_WITHOUT);
}

/** Which fields and columns of `decision` the file lacks, and what to do. */
export function missingColumnsText(
  decision: ManagedTermsDecision,
  remedy: NoColumnRemedy,
): string {
  const labels = missingLabels(decision);
  const one = labels.length === 1;
  return [
    ...(labels.length === 0
      ? []
      : [
          managedColumnsChoosable(decision.before)
            ? `${remedy.aim}, choose a column for: ${labels.join(", ")}. ` +
              `If your file has no such column${one ? "" : "s"}, ` +
              `${remedy.without(one)}.`
            : renameColumnsText(decision, remedy),
        ]),
    ...missingSentTexts(decision),
  ].join(" ");
}

/** Whether the file with `columns` has none of the exchange's: the wrong file,
 * or one read by the wrong separator. */
export function wrongInputFile(
  before: ExchangeSpec,
  columns: ReadonlyArray<string>,
): boolean {
  return before.metadata === undefined
    ? noMatchingColumnIn(before, columns)
    : inputFileNewColumns(before, columns).noneDeclared;
}

/** What a run in progress says of a change it cannot take on: why, and what to
 * do, by whether the partner's terms were `kept` for the exchange's page. */
export function termsStopRunText(
  weighed: ManagedTermsWeighed,
  kept: boolean,
): string {
  const { decision } = weighed;
  const where = kept
    ? "Their terms wait on this exchange's page."
    : "Their terms could not be kept for this exchange's page; your next run " +
      "shows them again.";
  if (decision === undefined || decision.missing.length === 0)
    return ["This run cannot go on.", otherReasonText(weighed), where]
      .filter((said) => said !== undefined)
      .join(" ");
  const labels = missingLabels(decision);
  const one = labels.length === 1;
  const choose = kept
    ? `Stop this run, then choose ${one ? "the column" : "a column for each"} ` +
      "on this exchange's page."
    : "Ask your partner for a terms update, and apply it on this exchange's " +
      `page to choose the column${one ? "" : "s"}.`;
  return [
    "This run cannot go on: no column of your file is in use for " +
      `${labels.join(", ")}.`,
    ...(managedColumnsChoosable(decision.before)
      ? [choose]
      : [renameColumnsText(decision, ASK_PARTNER_WITHOUT), where]),
    ...missingSentTexts(decision),
  ].join(" ");
}

/** Why the terms cannot be accepted where every field has a column. */
function otherReasonText({
  decision,
  error,
}: ManagedTermsWeighed): string | undefined {
  if (decision === undefined)
    return (
      "A run under your partner's terms would stop before it sent anything. " +
      "Ask your partner about the change. The rule the terms break: " +
      sanitizeErrorForDisplay(error)
    );
  if (decision.acceptable || decision.inputNeeded || decision.datesUnread)
    return undefined;
  return decision.missingSent.length > 0
    ? missingSentTexts(decision).join(" ")
    : "A linkage key in the new terms has a rule that drops every record, " +
        "so a run under them cannot start. Ask your partner for corrected " +
        "terms.";
}

/** The fields a key of the new terms reads, a line of the list each. */
function listedFields({
  exchangeFile: { linkageTerms },
}: ManagedTermsDecision): Array<LinkageField> {
  const read = fieldsRead(linkageTerms);
  return linkageTerms.linkageFields.filter(({ name }) => read.has(name));
}

/** `fields`, each as its line of the list names it. */
function lineLabels(
  decision: ManagedTermsDecision,
  fields: ReadonlyArray<LinkageField>,
): Array<string> {
  const listed = listedFields(decision);
  const labels = fieldLineLabels(listed);
  return fields.map(
    (field) => labels[listed.findIndex(({ name }) => name === field.name)],
  );
}

/** The fields a run refuses the file for, as their lines name them. */
const missingLabels = (decision: ManagedTermsDecision): Array<string> =>
  lineLabels(
    decision,
    decision.missing.map(({ field }) => field),
  );

/** What a person does about the fields with no column where the exchange finds
 * its columns by their names: the name to give each, where there is one. */
function renameColumnsText(
  decision: ManagedTermsDecision,
  { without }: NoColumnRemedy,
): string {
  const { exchangeFile, missing, write } = decision;
  const names = columnNamesFound(
    exchangeFile.linkageTerms,
    write.header?.columns ?? [],
    missing.map(({ field }) => field),
  );
  const labels = missingLabels(decision);
  const renamed = missing.flatMap(({ field }, index) => {
    const name = names.get(field.name);
    return name === undefined ? [] : [`${labels[index]} to "${name}"`];
  });
  const unnamed = missing.flatMap(({ field }, index) =>
    names.has(field.name) ? [] : [labels[index]],
  );
  return [
    "Check that this is the right file.",
    ...(renamed.length === 0
      ? []
      : [
          `If it is, rename the column for ${renamed.join(", and the one for ")} ` +
            `in the file. If your file ${renamed.length === 1 ? "has no such column" : "lacks one of them"}, ` +
            `${without(true)}.`,
        ]),
    ...(unnamed.length === 0
      ? []
      : [
          "This exchange cannot tell by its name which column is right for: " +
            `${unnamed.join(", ")}. ${capitalized(without(unnamed.length === 1))}.`,
        ]),
  ].join(" ");
}

/** The columns this party sends that the file lacks. */
function missingSentTexts({
  missingSent,
}: ManagedTermsDecision): Array<string> {
  if (missingSent.length === 0) return [];
  const one = missingSent.length === 1;
  return [
    `Your file lacks ${one ? "a column" : "columns"} you send to your partner: ` +
      `${missingSent.map((name) => sanitizeForDisplay(name)).join(", ")}. Add ` +
      `${one ? "it" : "them"} back, or check that this is the right file.`,
  ];
}

/** What follows where no column is in use for a field that only a key's
 * condition reads: every record then meets the condition. Where another field
 * of its type is read too, the field is named as its line names it. `choosable`
 * is whether the reader can choose its column in the list above. */
export function termsNoColumnNotes(
  decision: ManagedTermsDecision,
  choosable: boolean,
): Array<string> {
  const { withoutColumn } = decision;
  const listed = listedFields(decision);
  const labels = lineLabels(decision, withoutColumn);
  const notes = withoutColumn.flatMap(({ type }, index) => {
    if (!admitsMissingFieldConditionType(type)) return [];
    const alone = listed.filter((field) => field.type === type).length === 1;
    return [
      alone
        ? `No column is in use for ${MISSING_FIELD_CONDITION_TYPE_WORDS[type]}, ` +
          "so all your records count as having none. A linkage key for " +
          "records without one can then match two different people."
        : `No column is in use for ${labels[index]}, so all your records ` +
          "count as having no value for it. A linkage key for records " +
          "without it can then match two different people.",
    ];
  });
  return [...new Set(notes)].map(
    (note) =>
      note +
      (choosable
        ? " If your file has the dates, choose their column above."
        : ""),
  );
}
