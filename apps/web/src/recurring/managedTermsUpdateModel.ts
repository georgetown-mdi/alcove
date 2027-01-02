import {
  TERMS_UPDATE_NEWER_REMEDY,
  TermsUpdateRefusedError,
} from "@alcove/exchange-file/termsUpdate";
import {
  partnerCommandsSentence,
  partnerTermsApplyCommands,
} from "@alcove/failure-causes/partnerCommands";
import { MAX_CSV_FILE_BYTES } from "@alcove/csv/file";
import { MAX_NAME_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { disclosedColumnNames } from "@alcove/linkage-terms/metadata";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  managedMetadataForSending,
  managedNewFileColumns,
} from "@psi/managed/managedRecordTerms";
import { MAX_TERMS_UPDATE_TEXT_LENGTH } from "@alcove/console-job-api/termsUpdate";
import { ManagedTermsUpdateNotAppliedError } from "@psi/managed/managedTermsUpdate";
import { matchingKeyTurnedOffNotice } from "@psi/matchingKeyModel";

import type { ColumnMetadata, Metadata } from "@alcove/linkage-terms/metadata";
import type {
  ManagedTermsUpdateApplyRefusal,
  ManagedTermsUpdateReading,
  ManagedTermsUpdateRefusal,
} from "@psi/managed/managedTermsUpdate";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";

export const CHANGE_TERMS_TITLE = "Change terms";

export const SENT_COLUMNS_TEXT =
  "Choose which of your columns your partner receives for matched records. " +
  "Their next run asks them to accept your terms, unless they applied a " +
  "terms update from you first.";

export const SAVE_SENT_COLUMNS_LABEL = "Save columns";

export const SENT_COLUMNS_SAVED_TEXT =
  "Saved. Your next run sends these columns. Send your partner a terms " +
  "update to apply before then.";

/** Why a column matched on that the exchange does not declare offers no send
 * choice. */
export const UNDECLARED_MATCHING_COLUMN_NOTE =
  "You match on this column. This page cannot change whether it is sent.";

/** Marks a declared column used to match, whose send choice
 * {@link MATCHING_COLUMN_NOTE} describes. */
export const MATCHING_COLUMN_MARK = "Used to match";

/** What the send choice of every column marked {@link MATCHING_COLUMN_MARK}
 * controls, above the list. */
export const MATCHING_COLUMN_NOTE =
  `Where a column is marked "${MATCHING_COLUMN_MARK}", its box sets only ` +
  "whether it is sent; you match on it either way.";

/** What the send choice of the record identifier controls. */
export const IDENTIFIER_COLUMN_NOTE =
  "Your record identifier. This box sets only whether it is sent; it stays " +
  "your record identifier either way.";

/** How many columns the exchange sends the partner, beside the closed section's
 * title. */
export function sentColumnsSummary(exchangeFile: ExchangeSpec): string {
  const sent = disclosedColumnNames(
    managedMetadataForSending(exchangeFile),
  ).length;
  if (sent === 0) return "You send no columns";
  return sent === 1 ? "You send 1 column" : `You send ${sent} columns`;
}

/** The note beside a declared column's send choice, where it has one: its mark
 * if it is used to match, or what the box controls if it is the record
 * identifier. */
export function sentColumnNote({ role }: ColumnMetadata): string | undefined {
  if (role === "identifier") return IDENTIFIER_COLUMN_NOTE;
  return role === "linkage" ? MATCHING_COLUMN_MARK : undefined;
}

/** Marks a column of the input file the exchange does not declare. */
export const NEW_COLUMN_NOTE = "New in your file";

/** {@link NEW_COLUMN_NOTE} for a column whose name is too long to send. */
export const OVERLONG_NEW_COLUMN_NOTE =
  `New in your file. Its name is longer than ${MAX_NAME_LENGTH} characters, ` +
  "so it cannot be sent; shorten it in the file's header.";

/** Whether a new column's name is one the partner's copy would refuse. */
export function newColumnNameOverlong(column: ColumnMetadata): boolean {
  return column.name.length > MAX_NAME_LENGTH;
}

/** The action that lists a chosen file's new columns, where the exchange has
 * no working folder whose input file can be read. */
export const CHECK_FILE_FOR_NEW_COLUMNS_LABEL =
  "Check your file for new columns";

/** What a file holding none of the exchange's columns says. */
export const NO_DECLARED_COLUMNS_TEXT =
  "None of this exchange's columns are in this file. Check that it is the " +
  'right file and that "How your file separates fields" matches it.';

/** {@link NO_DECLARED_COLUMNS_TEXT} of the file in the exchange's folder. */
export const NO_DECLARED_COLUMNS_IN_FOLDER_TEXT =
  "None of this exchange's columns are in input.csv in this exchange's " +
  "folder. Put the right file there, or check that " +
  '"How your file separates fields" matches it.';

/**
 * The new columns to list from an input file with the header `fileColumns`
 * (`undefined` where none was read). A header holding none of the columns the
 * exchange declares lists none and sets `noneDeclared`: it is the wrong file,
 * or one read by the wrong separator.
 */
export function inputFileNewColumns(
  exchangeFile: ExchangeSpec,
  fileColumns: ReadonlyArray<string> | undefined,
): { newColumns: Metadata; noneDeclared: boolean } {
  if (fileColumns === undefined) return { newColumns: [], noneDeclared: false };
  const declared = new Set(exchangeFile.metadata?.map((column) => column.name));
  return fileColumns.some((name) => declared.has(name))
    ? {
        newColumns: managedNewFileColumns(exchangeFile, fileColumns),
        noneDeclared: false,
      }
    : { newColumns: [], noneDeclared: true };
}

/** What a chosen file with no new column says. */
export const NO_NEW_COLUMNS_TEXT = "This file has no new columns.";

/** What a chosen file whose header could not be read says. */
export const NEW_COLUMNS_FILE_UNREADABLE_TEXT =
  "Could not read that file's columns. Choose a CSV file under " +
  `${MAX_CSV_FILE_BYTES / 1024 ** 2} MB.`;

/** What an input file whose header leaves the column at `position`, counted
 * from 1, unnamed says. The read names any later unnamed column itself. */
export function unnamedInputColumnText(position: number): string {
  return (
    `Could not use your input file: column ${position} has no name. In the ` +
    "file's first line, name it or remove it, then choose the file again."
  );
}

/** What the column choice says when a save did not complete. */
export const SENT_COLUMNS_FAILURE_TEXT =
  "The columns could not be saved, and the exchange was not changed. " +
  "Reload the page and try again.";

/** What it says when the stored exchange, read again since, does not offer
 * the choice. */
export const SENT_COLUMNS_REFUSED_TEXT =
  "This exchange changed after you opened this page, so your choice was not " +
  "saved.";

/** Follows {@link SENT_COLUMNS_REFUSED_TEXT} where the columns are shown. */
export const SENT_COLUMNS_CHECK_TEXT = "Check the columns below.";

export const SEND_TERMS_UPDATE_LABEL = "Send a terms update";

export const SEND_TERMS_UPDATE_TEXT =
  "A terms update lists the linkage terms and the columns you send, as last " +
  "saved, with no secret. Your partner applies it on this exchange's page or " +
  "on the command line. Once you make it, the command for each version " +
  "of Alcove shows here.";

/** What the make control says once an update is made. */
export const TERMS_UPDATE_MADE_TEXT =
  "The terms update is ready. Copy it or download it below, and send it to " +
  "your partner.";

export const TERMS_UPDATE_COPY_HINT =
  "Send all of it to your partner, unchanged. If a run between you goes " +
  "ahead before they apply it, make a new one.";

/** The label of the row that gives a made update as a file. */
export const TERMS_UPDATE_FILE_LABEL = "Terms update as a file";

/** The action that saves a made update as a file. */
export const DOWNLOAD_TERMS_UPDATE_FILE_LABEL = "Download terms update file";

/** The line beside {@link DOWNLOAD_TERMS_UPDATE_FILE_LABEL}. */
export const TERMS_UPDATE_FILE_NOTE =
  "Your partner opens this file on their exchange's page, or applies it " +
  `on the command line. ${partnerCommandsSentence(partnerTermsApplyCommands("@<file>"))}`;

/**
 * The name of a terms update file made at `at`, the name `alcove terms update`
 * saves its file under: `terms-update-` and the UTC time, to the second.
 */
export function termsUpdateFileName(at: Date): string {
  const compactUtc = at.toISOString().slice(0, 19).replace(/[-:]/g, "");
  return `terms-update-${compactUtc}Z.txt`;
}

/** The text of a terms update file holding `update`: the update and a line
 * break, as `alcove terms update` writes it. */
export function termsUpdateFileContent(update: string): string {
  return `${update}\n`;
}

export const TERMS_UPDATE_NOT_MADE_TEXT =
  "The terms update could not be made. Reload the page and try again.";

/** Why a terms update is not made or applied, by the reason
 * `managedTermsUpdateRefusal` gives. */
export const TERMS_UPDATE_WITHHELD_TEXT = {
  lapsed:
    "This exchange's shared secret has expired, so it cannot make or apply a " +
    "terms update. Re-invite your partner to run again.",
  "no-identity":
    "This exchange's terms name no identity for you, so it cannot make or " +
    "apply a terms update. Start a new exchange that names your agency.",
} as const satisfies Record<ManagedTermsUpdateRefusal, string>;

export const APPLY_TERMS_UPDATE_LABEL = "Apply a terms update";

export const APPLY_TERMS_UPDATE_TEXT =
  "Paste a terms update from your partner, or open the file they sent. You " +
  "see the change before anything is saved.";

/** The action that opens a terms update file the partner sent. */
export const OPEN_TERMS_UPDATE_FILE_LABEL = "Open a terms update file";

/** What a read of a terms update file found other than its text. */
export type TermsUpdateFileRead =
  | { kind: "text"; contents: string }
  | { kind: "file-too-large" | "file-unreadable" };

/** Why a chosen file was not taken as a terms update, by the reason
 * {@link readTermsUpdateFile} gives. */
export const TERMS_UPDATE_FILE_REFUSAL_TEXT = {
  "file-too-large":
    "This file is too large to be a terms update. Nothing was changed. " +
    "Choose the file your partner sent, or paste the update.",
  "file-unreadable":
    "Could not read that file. Nothing was changed. Choose it again, or " +
    "paste the update.",
} as const satisfies Record<
  Exclude<TermsUpdateFileRead["kind"], "text">,
  string
>;

/**
 * Read `file`, a terms update file the user chose, under
 * {@link MAX_TERMS_UPDATE_TEXT_LENGTH} bytes, the bound a pasted update is
 * taken under: `file-too-large` past it, and `file-unreadable` where the
 * browser cannot read it. The text is checked as a paste of it is.
 */
export async function readTermsUpdateFile(
  file: Blob,
): Promise<TermsUpdateFileRead> {
  if (file.size > MAX_TERMS_UPDATE_TEXT_LENGTH)
    return { kind: "file-too-large" };
  try {
    return { kind: "text", contents: await file.text() };
  } catch {
    return { kind: "file-unreadable" };
  }
}

export const TERMS_UPDATE_INPUT_LABEL = "Terms update from your partner";

export const READ_TERMS_UPDATE_LABEL = "Check update";

export const TERMS_UPDATE_APPLIED_TEXT =
  "Applied. Your next run uses your partner's new terms.";

/**
 * What the apply control says once an update is applied, naming the
 * matched-key column it turned off, if it did.
 */
export function termsUpdateAppliedText(
  reading: ManagedTermsUpdateReading,
): string {
  return reading.matchingKeyTurnedOff === undefined
    ? TERMS_UPDATE_APPLIED_TEXT
    : `${TERMS_UPDATE_APPLIED_TEXT} ${matchingKeyTurnedOffNotice(reading.matchingKeyTurnedOff, "did")}`;
}

const NOTHING_CHANGED = "Nothing was changed.";

/** Why a partner's terms update was not applied, by the reason
 * `ManagedTermsUpdateNotAppliedError` gives. */
export const TERMS_UPDATE_NOT_APPLIED_TEXT = {
  ...TERMS_UPDATE_WITHHELD_TEXT,
  format:
    "This is not a terms update, or not all of one. " +
    `${NOTHING_CHANGED} Ask your partner to send the whole update again.`,
  partnership:
    "This terms update is for a different exchange, or was made under a " +
    "shared secret a run between you has since replaced. " +
    `${NOTHING_CHANGED} Ask your partner to make a new one from this ` +
    "exchange.",
  authentication:
    "This terms update names this exchange, but its content was changed " +
    `after your partner made it. ${NOTHING_CHANGED} Ask your partner to ` +
    "send it again.",
  "own-terms":
    "This terms update was made from your own terms for this exchange, not " +
    `your partner's. ${NOTHING_CHANGED} Send it to your partner to apply ` +
    "instead.",
  "not-applicable":
    "This exchange cannot be saved with the terms in this update. " +
    `${NOTHING_CHANGED} Ask your partner about the change, or set up a new ` +
    "exchange on the new terms.",
  "not-runnable":
    "A run on the terms in this update would stop before it sent anything. " +
    `${NOTHING_CHANGED} Ask your partner about the change.`,
  changed:
    "This exchange changed after the update was checked. " +
    `${NOTHING_CHANGED} Reload the page and check the update again to see ` +
    "the change as it now stands.",
  columns:
    "Your input file does not cover the terms in this update. " +
    `${NOTHING_CHANGED} Reload the page and check the update again to see ` +
    "which column is missing.",
  "input-changed":
    "Your input file could not be read again, or its columns or date format " +
    `changed while you reviewed this update. ${NOTHING_CHANGED} If this ` +
    "page asks for the file, choose it. Then review the change again.",
} as const satisfies Record<ManagedTermsUpdateApplyRefusal, string>;

/** Why a terms update a newer Alcove made was not applied, and the remedy. */
export const NEWER_TERMS_UPDATE_TEXT =
  "This terms update was made by a newer version of Alcove than this one. " +
  `${NOTHING_CHANGED} ${TERMS_UPDATE_NEWER_REMEDY}`;

/**
 * What the apply control says when a terms update was not applied: the
 * reason it was refused, or a write that failed. A `not-runnable` refusal adds
 * the library's message naming the rule the terms break, the one `alcove terms
 * apply` prints for the same update. An update a newer Alcove made says so and
 * gives the update remedy.
 */
export function termsUpdateNotAppliedText(error: unknown): string {
  if (error instanceof ManagedTermsUpdateNotAppliedError) {
    if (
      error.cause instanceof TermsUpdateRefusedError &&
      error.cause.madeByNewerAlcove
    )
      return NEWER_TERMS_UPDATE_TEXT;
    return error.refusal === "not-runnable" && error.cause !== undefined
      ? `${TERMS_UPDATE_NOT_APPLIED_TEXT["not-runnable"]} The rule the ` +
          `terms break: ${sanitizeErrorForDisplay(error.cause)}`
      : TERMS_UPDATE_NOT_APPLIED_TEXT[error.refusal];
  }
  return (
    "The terms update could not be saved to this exchange, and the " +
    "exchange was not changed. Reload the page and try again."
  );
}
