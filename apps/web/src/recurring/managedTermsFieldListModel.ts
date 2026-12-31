/**
 * What the review of a partner's changed terms says of each field the new keys
 * read: the column it comes from, and the format of its dates. The names are
 * this party's own columns, shown as {@link isolatedColumnName} shows one, and
 * the partner's field names, escaped here.
 */

import {
  inDisplayQuotes,
  nameRepeatsCommonIdLabel,
} from "@alcove/consent/invitationSummary";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { SEMANTIC_TYPE_LABELS } from "@psi/metadataEditing";
import { isolatedColumnName } from "@components/ColumnName";

import type { ConfigRow } from "./managedDetailModel";
import type { ManagedFieldLine } from "@psi/managed/managedTermsFieldChoices";

/** The heading of the lines the change adds, or that had no column. */
export const CHECK_COLUMNS_HEADING = "Check these columns";

/** The heading of the other lines. */
export const UNCHANGED_COLUMNS_HEADING = "Unchanged";

/** What the list is. */
export const TERMS_COLUMNS_TEXT =
  "Each line is something the new terms match on, and the column of your " +
  "file it is read from. Nothing is saved until you accept the terms.";

/** What the list is where the exchange stores no choice of column. */
export const TERMS_COLUMNS_BY_NAME_TEXT =
  "Each line is something the new terms match on, and the column of your " +
  "file it is read from. Each run of this exchange finds the columns by their " +
  "names, so you cannot choose them here.";

/** The disabled first option of a line with no column. */
export const CHOOSE_COLUMN_LABEL = "Choose a column";

/** The option for a file that has no column for a line. */
export const NOT_IN_FILE_LABEL = "Not in my file";

/** What tells a person to choose between two date formats. */
export const DATE_FORMAT_CHOICE_TEXT =
  "The dates fit more than one format. Choose the one they are written in.";

const quotedColumn = (name: string): string => `"${isolatedColumnName(name)}"`;

/** What names each of `lines`: its type in plain words, and its own name where
 * another line has the same words, or it is a common ID. */
export function fieldLineLabels(
  lines: ReadonlyArray<ManagedFieldLine>,
): Array<string> {
  const words = lines.map(({ field }) => SEMANTIC_TYPE_LABELS[field.type]);
  return lines.map(({ field: { name, type } }, index) => {
    const alone =
      words.filter((other) => other === words[index]).length === 1 &&
      (type !== "common_id" || nameRepeatsCommonIdLabel(name));
    return alone
      ? words[index]
      : `${words[index]} ${inDisplayQuotes(redactAndSanitizeForDisplay(name))}`;
  });
}

/** What a line says under its column. */
export function fieldLineNotes(line: ManagedFieldLine): Array<string> {
  const { column, inFile, notInFile } = line;
  return [
    ...(column !== undefined && !inFile
      ? [
          `This exchange reads it from ${quotedColumn(column)}, which is not ` +
            "in your file.",
        ]
      : []),
    ...(notInFile !== undefined && "readInstead" in notInFile
      ? [
          `"${NOT_IN_FILE_LABEL}" is not a choice, because this exchange ` +
            `would then read it from ${quotedColumn(notInFile.readInstead)}.`,
        ]
      : []),
    ...(line.labelledRecords
      ? [
          "This column no longer labels the records in your results. They " +
            "are numbered instead.",
        ]
      : []),
    ...(line.columnsLeftOut
      ? ["A column this exchange cannot use here is not listed."]
      : []),
  ];
}

/** Whether another date format can be chosen for `line`. */
export function dateFormatChoosable({ dates }: ManagedFieldLine): boolean {
  return (
    dates?.choosable === true &&
    dates.formats.length > 1 &&
    dates.formats.includes(dates.format)
  );
}

/** What a line says of its dates where no other format can be chosen. */
export function dateFormatText({
  dates,
}: ManagedFieldLine): string | undefined {
  if (dates === undefined) return undefined;
  const { format, formats, choosable } = dates;
  if (formats.length === 0)
    return "No date this page can read was found in this column.";
  return choosable || formats.length === 1
    ? `Its dates are read as ${format}.`
    : `Its dates fit more than one format: ${formats.join(", ")}. Each run of ` +
        `this exchange reads them as ${format}, and you cannot change that here.`;
}

/** A line as a row, where no column can be chosen for it. */
export function fieldLineRow(line: ManagedFieldLine, label: string): ConfigRow {
  const dates = dateFormatText(line);
  return {
    label,
    ...(line.column === undefined
      ? { muted: "No column" }
      : { value: sanitizeForDisplay(line.column) }),
    ...(dates !== undefined && { note: dates }),
  };
}
