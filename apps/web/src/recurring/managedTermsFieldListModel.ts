/**
 * What the review of a partner's changed terms, or of this party's own, says of
 * each field the new keys read: the column it comes from, and the format of its dates. The names are
 * this party's own columns, shown as {@link isolatedColumnName} shows one, and
 * the partner's field names, escaped here.
 */

import {
  displayText,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  inDisplayQuotes,
  nameRepeatsCommonIdLabel,
} from "@alcove/consent/invitationSummary";
import { formatCount } from "@alcove/failure-causes/formatCount";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { SEMANTIC_TYPE_LABELS } from "@psi/metadataEditing";
import { isolatedColumnName } from "@components/ColumnName";

import type { ConfigRow } from "@components/ConfigRowList";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { LinkageField } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ManagedFieldCount } from "@psi/managed/managedFieldCounts";
import type { ManagedFieldLine } from "@psi/managed/managedTermsFieldChoices";

/** The heading of the lines the change adds, or that had no column. */
export const CHECK_COLUMNS_HEADING = "Check these columns";

/** The heading of the other lines. */
export const OTHER_COLUMNS_HEADING = "Other columns";

/** What the list is. */
export const TERMS_COLUMNS_TEXT =
  "Check which column of your file each item comes from. Nothing is saved yet.";

/** What the list is where the exchange stores no choice of column. */
export const TERMS_COLUMNS_BY_NAME_TEXT =
  "This exchange finds these columns in your file by their names, so you " +
  "cannot choose them here.";

/** The words of the list that depend on whose change it is under. */
export interface FieldListWords {
  lead: string;
  /** The heading of the lines with nothing to check. */
  others: string;
  /** What starts the sentence on a column that stops labelling records. */
  onceTaken: string;
  /** What a line only a key's condition reads says of that, where it does. */
  conditionOnly?: string;
}

/** For a partner's changed terms. */
export const PARTNER_FIELD_LIST_WORDS: FieldListWords = {
  lead: TERMS_COLUMNS_TEXT,
  others: OTHER_COLUMNS_HEADING,
  onceTaken: "If you accept",
};

/** For this party's own change. */
export const OWN_FIELD_LIST_WORDS: FieldListWords = {
  lead:
    "Check which column of your file each item comes from. Nothing is saved " +
    "until you choose Save changes.",
  others: "Columns you match on",
  onceTaken: "Once you save",
  conditionOnly: "Used only to find records without it.",
};

/** The button that turns off every linkage key matching on a line. */
export const STOP_MATCHING_LABEL = "Stop matching on this";

/** The disabled first option of a line with no column. */
export const CHOOSE_COLUMN_LABEL = "Choose a column";

/** The option for a file that has no column for a line. */
export const NOT_IN_FILE_LABEL = "Not in my file";

/** The disabled first option of a date format that is not the dates' own. */
export const CHOOSE_DATE_FORMAT_LABEL = "Choose a format";

/** What tells a person to choose between two date formats. */
export const DATE_FORMAT_CHOICE_TEXT =
  "The dates fit more than one format. Choose the one they are written in.";

const quotedColumn = (name: string): string => `"${isolatedColumnName(name)}"`;

/** What names each of `fields`: its type in plain words, and its own name where
 * another of them has the same words, or it is a common ID. */
export function fieldLineLabels(
  fields: ReadonlyArray<LinkageField>,
): Array<Displayable> {
  const words = fields.map(({ type }) =>
    sanitizeForDisplay(SEMANTIC_TYPE_LABELS[type]),
  );
  return fields.map(({ name, type }, index) => {
    const alone =
      words.filter((other) => other === words[index]).length === 1 &&
      (type !== "common_id" || nameRepeatsCommonIdLabel(name));
    return alone
      ? words[index]
      : displayText`${words[index]} ${inDisplayQuotes(redactAndSanitizeForDisplay(name))}`;
  });
}

/** What a line says under its column, its dates included where no other format
 * can be chosen for them. */
export function fieldLineNotes(
  line: ManagedFieldLine,
  words: Pick<
    FieldListWords,
    "onceTaken" | "conditionOnly"
  > = PARTNER_FIELD_LIST_WORDS,
): Array<string> {
  const { cleared, column, inFile, notInFile } = line;
  const dates = dateFormatChoosable(line) ? undefined : dateFormatText(line);
  return [
    ...conditionOnlyNotes(line, words),
    ...(cleared !== undefined
      ? [
          `Your earlier choice, ${clearedChoice(cleared)}, no longer fits your ` +
            "file and was cleared.",
        ]
      : []),
    ...(column !== undefined && !inFile
      ? [
          `This exchange reads it from ${quotedColumn(column)}, which is not ` +
            "in your file. If the right column is not listed, rename it in " +
            `your file to ${quotedColumn(column)}.`,
        ]
      : []),
    ...(notInFile !== undefined && "readInstead" in notInFile
      ? [
          `"${NOT_IN_FILE_LABEL}" is not offered, because this exchange would ` +
            `use ${quotedColumn(notInFile.readInstead)} instead.`,
        ]
      : []),
    ...(line.labelledRecords
      ? [
          `${words.onceTaken}, this column no longer labels the records in your ` +
            "results. They are numbered instead.",
        ]
      : []),
    ...(line.columnsLeftOut && column === undefined
      ? ["A column this exchange cannot use here is not listed."]
      : []),
    ...(dates !== undefined ? [dates] : []),
  ];
}

const conditionOnlyNotes = (
  line: ManagedFieldLine,
  { conditionOnly }: Pick<FieldListWords, "conditionOnly">,
): Array<string> =>
  line.conditionOnly && conditionOnly !== undefined ? [conditionOnly] : [];

function clearedChoice(
  cleared: NonNullable<ManagedFieldLine["cleared"]>,
): string {
  if ("dateInputFormat" in cleared) return cleared.dateInputFormat;
  return cleared.column === null
    ? `"${NOT_IN_FILE_LABEL}"`
    : quotedColumn(cleared.column);
}

/** Whether another date format can be chosen for `line`: more than one fits the
 * dates, or the one they are read under is not the one that fits. One chosen
 * here goes on being shown as a choice. */
export function dateFormatChoosable({
  chosen,
  dates,
}: ManagedFieldLine): boolean {
  return (
    dates?.choosable === true &&
    dates.formats.length > 0 &&
    (dates.formats.length > 1 ||
      !dates.formats.includes(dates.format) ||
      chosen?.dateInputFormat !== undefined)
  );
}

/** What a line says of its dates, beside the choice of their format where there
 * is one. */
export function dateFormatText({
  column,
  columnChoices,
  dates,
}: ManagedFieldLine): string | undefined {
  if (dates === undefined) return undefined;
  const { format, formats, choosable } = dates;
  if (formats.length === 0)
    return (
      "No single date format fits this column. " +
      (columnChoices.some((other) => other !== column)
        ? "Choose the column that holds the dates, or write"
        : "Write") +
      " its dates all in one format, such as YYYY-MM-DD."
    );
  if (!formats.includes(format))
    return (
      `Not all dates in this column are written as ${format}. Choose the ` +
      "format they are written in."
    );
  if (formats.length === 1) return `Its dates are read as ${format}.`;
  const others = formats.filter((other) => other !== format);
  return choosable
    ? DATE_FORMAT_CHOICE_TEXT
    : `Its dates are read as ${format}, but they also fit ` +
        `${others.join(", ")}. If ${format} is wrong, write the dates in ` +
        "your file as YYYY-MM-DD.";
}

/** What a line says of the records its column gives a usable value in, where
 * they were counted. */
export function fieldCountText(
  line: ManagedFieldLine,
  count: ManagedFieldCount | undefined,
): string | undefined {
  if (count === undefined) return undefined;
  const { usable, total, whole, stopsRun } = count;
  if (usable === 0)
    return (
      (whole
        ? "No record in your file"
        : `None of the first ${formatCount(total)} records`) +
      ` has a usable value${stopsRun === true ? ", so a run with this file will stop" : ""}. ` +
      (dateFormatChoosable(line)
        ? "Check the column and its date format."
        : "Check the column.")
    );
  return (
    `Usable in ${formatCount(usable)} of ` +
    `${whole ? "" : "the first "}${formatCount(total)} ` +
    `${total === 1 ? "record" : "records"}.`
  );
}

/** A line as a row, where no column can be chosen for it. */
export function fieldLineRow(
  line: ManagedFieldLine,
  label: string,
  count?: ManagedFieldCount,
  words: Pick<FieldListWords, "conditionOnly"> = PARTNER_FIELD_LIST_WORDS,
): ConfigRow {
  const notes = [
    ...conditionOnlyNotes(line, words),
    dateFormatText(line),
    fieldCountText(line, count),
  ].filter((note) => note !== undefined);
  return {
    label,
    ...(line.column === undefined
      ? { muted: "No column" }
      : { value: sanitizeForDisplay(line.column) }),
    ...(notes.length > 0 && { note: notes.join(" ") }),
  };
}
