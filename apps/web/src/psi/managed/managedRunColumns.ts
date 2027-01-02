/**
 * The columns and cleaning a completed run of a saved exchange used, stored in
 * the exchange where it holds none, so that a later run does not choose them
 * again from another file (docs/spec/MANAGED_EXCHANGE_RUNS.md, "The columns and
 * cleaning a completed run saves").
 */

import {
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  redactPrivateKeyMaterial,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { getLogger } from "@alcove/untrusted-text/logger";
import { linkageKeyFieldNames } from "@alcove/linkage-terms/linkageTermsSchema";
import { missingBlocks } from "@alcove/standardization/columnSettingsToSave";
import { unnamedPartyIdentity } from "@alcove/linkage-terms/partyIdentityLabel";

import { ZodError } from "zod";

import { CHANGE_MATCHING_LABEL } from "../termsUpdateLabels";
import { SEMANTIC_TYPE_LABELS } from "../metadataEditing";

import {
  ManagedExchangeNotStoredError,
  persistManagedRunColumnSettings,
} from "./managedExchangeStore";
import { storeErrorReason } from "./managedExchangeRun";

import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import type { StatedColumnSettings } from "@alcove/standardization/columnSettings";
import type { UnsettledDates } from "@alcove/standardization/columnSettingsToSave";

const log = getLogger("managedRunColumns");

/** What a completed run says of its columns. Each line is composed raw, since
 * the sink that shows it escapes it once. */
export interface ManagedRunColumnNotes {
  /** That they were saved, and which column serves each field. */
  information: ReadonlyArray<string>;
  /** What was not saved, and why. */
  warnings: ReadonlyArray<string>;
}

const NOTHING_TO_SAY: ManagedRunColumnNotes = { information: [], warnings: [] };

/**
 * Store what the exchange `id` lacks of the columns and cleaning the completed
 * run `prepared` used ({@link missingBlocks}). `read` is the document the run
 * read: nothing is stored, and nothing said of a save, where the stored
 * exchange no longer matches on the same things by the same columns and
 * cleaning ({@link persistManagedRunColumnSettings}), or is gone.
 *
 * Nothing is stored where `matchedRecords` is 0, which a wrong column can
 * cause. It is `undefined` for a run that gives this party no count.
 *
 * Never rejects: the exchange is complete, and a later run stores what this
 * one could not.
 */
export async function saveManagedRunColumns({
  id,
  read,
  prepared,
  matchedRecords,
}: {
  id: string;
  read: ExchangeSpec;
  prepared: Pick<
    PreparedExchange,
    "columnSettingsUsed" | "linkageTerms" | "rawRows" | "includeOwnColumns"
  >;
  matchedRecords: number | undefined;
}): Promise<ManagedRunColumnNotes> {
  const used = prepared.columnSettingsUsed;
  if (
    used === undefined ||
    (read.metadata !== undefined && read.standardization !== undefined)
  )
    return NOTHING_TO_SAY;
  const matchedNothing = matchedRecords === 0;
  let add: StatedColumnSettings = {};
  const information: Array<string> = [];
  const warnings: Array<string> = [];
  try {
    const missing = missingBlocks(
      prepared.linkageTerms,
      used,
      prepared.rawRows,
      prepared.includeOwnColumns === "all",
    );
    add = missing.add;
    warnings.push(...missing.unsettledDates.map(unsettledDatesNote));
    if (
      !matchedNothing &&
      Object.keys(add).length > 0 &&
      (await persistManagedRunColumnSettings(id, read, add)) !== undefined
    )
      information.push(
        savedNote(add, prepared.linkageTerms, missing.columnByField),
      );
  } catch (error) {
    if (matchedNothing || error instanceof ManagedExchangeNotStoredError)
      return NOTHING_TO_SAY;
    log.warn(
      `managed exchange ${id}: the columns the run used were not saved ` +
        `(${sanitizeErrorForDisplay(error)})`,
    );
    warnings.unshift(notSavedNote(add, error));
  }
  return { information, warnings };
}

/** What tells a field from the others: its type, and for a common ID its name
 * too. */
function fieldWords({
  name,
  type,
}: LinkageTerms["linkageFields"][number]): string {
  return type === "common_id"
    ? `${SEMANTIC_TYPE_LABELS[type]} (${quoted(name)})`
    : SEMANTIC_TYPE_LABELS[type];
}

/** `name` in quotes, which a quote in it cannot seem to end. */
const quoted = (name: string): string =>
  `"${redactPrivateKeyMaterial(name).replaceAll('"', '""')}"`;

/** That `add` was saved, and the column of each field a key of `terms` reads,
 * as many as the sink has room for. */
function savedNote(
  add: StatedColumnSettings,
  terms: LinkageTerms,
  columnByField: ReadonlyMap<string, string>,
): string {
  const read = new Set(terms.linkageKeys.flatMap(linkageKeyFieldNames));
  const fields = [
    ...new Set(
      terms.linkageFields.flatMap((field) => {
        const column = read.has(field.name)
          ? columnByField.get(field.name)
          : undefined;
        return column === undefined
          ? []
          : [`${fieldWords(field)} from ${quoted(column)}`];
      }),
    ),
  ];
  const [what, later] =
    add.metadata === undefined
      ? ["how it cleaned the columns it used", "clean them the same way"]
      : add.standardization === undefined
        ? ["the columns it used", "use the same ones"]
        : ["the columns it used and how it cleaned them", "use the same ones"];
  // The page offers the change to an exchange whose terms name this party.
  const remedy =
    unnamedPartyIdentity(terms.identity) === undefined
      ? ` If a column is wrong, choose "${CHANGE_MATCHING_LABEL}" on this ` +
        "exchange's page."
      : "";
  const noteListing = (shown: number): string => {
    const more = fields.length - shown;
    return (
      `This run saved ${what}: ${fields.slice(0, shown).join(", ")}` +
      `${more > 0 ? `, and ${String(more)} more` : ""}. ` +
      `Later runs ${later}.${remedy}`
    );
  };
  let shown = fields.length;
  while (shown > 1 && !fitsSink(noteListing(shown))) shown--;
  return noteListing(shown);
}

const fitsSink = (message: string): boolean =>
  sanitizeForDisplay(message, { maxLength: Number.POSITIVE_INFINITY }).length <=
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH;

const unsettledDatesNote = ({ column, readAs }: UnsettledDates): string =>
  "This run did not save how it cleaned its columns. It read the dates in " +
  `${quoted(column)} as ${readAs}, and they do not show that this is right. ` +
  "If it is right, do nothing. If it is not, matches may be missing: write " +
  "the dates in your file as YYYY-MM-DD, then run the exchange again.";

/** That `add` was not saved, and why. */
function notSavedNote(add: StatedColumnSettings, error: unknown): string {
  const [what, later] =
    add.metadata === undefined && add.standardization !== undefined
      ? ["how it cleaned its columns", "clean them another way"]
      : add.metadata !== undefined && add.standardization === undefined
        ? ["the columns it used", "choose other columns"]
        : [
            "the columns it used and how it cleaned them",
            "choose other columns",
          ];
  const reason =
    error instanceof ZodError
      ? "a saved exchange cannot hold one of the column names in your file"
      : storeErrorReason(error);
  return (
    `This exchange is complete, but this browser could not save ${what}, so ` +
    `a later run may ${later}. Reason: ${reason}. The next run tries again.`
  );
}
