/**
 * The pure model behind a configuration-only exchange's surface and its row in
 * the list: what the operator is told about an exchange this browser holds the
 * settings of and does not run. No React and no store -- every line is derived
 * from the stored record, so it is shown where the import lands and on every
 * later visit alike.
 *
 * Three things are said, each only where it holds:
 *
 * - why nothing here runs it: the connection, where the document names a
 *   channel this app does not conduct or an SFTP connection its pair import
 *   refuses, and each part it states that this app cannot run (a `signing`
 *   block), or else the key file that stayed on the command line;
 * - which settings the document states that this surface keeps unchanged
 *   without showing or editing them (docs/spec/EXCHANGE_FILE.md, "What a
 *   consumer does with a setting it cannot honor");
 * - which settings name a file by `@path`, which this browser does not read
 *   and Alcove reads on the machine that runs the exported file.
 *
 * Every notice names a setting as the file spells it, in snake_case, and never
 * its value.
 */

import { snakeizeKey } from "@alcove/document-schema/camelizeKeys";

import {
  channelThisAppDoesNotRun,
  documentPartsThisAppDoesNotRun,
} from "@psi/managed/managedExchangeRecord";
import {
  connectionSettingsBeyondLocator,
  fileReferenceFields,
} from "@psi/managed/managedCommandLineDocument";
import { sftpConnectionNotRunHere } from "@psi/managed/managedCommandLineImport";

import { showsReceiptSetting } from "./managedReceiptSettingModel";

import type {
  DocumentPartThisAppDoesNotRun,
  ManagedElsewhereChannel,
  ManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";

/** How the operator is told which channel a configuration runs over: the plain
 * name, then the `channel` value as the file spells it. */
const ELSEWHERE_CHANNEL_NAMES: Record<ManagedElsewhereChannel, string> = {
  sftp: "SFTP (channel: sftp)",
  filedrop: "a shared folder (channel: filedrop)",
};

/** What the list names a configuration by in place of a side, where its channel
 * has none. */
const ELSEWHERE_CHANNEL_ROW_LABELS: Record<ManagedElsewhereChannel, string> = {
  sftp: "SFTP exchange",
  filedrop: "Shared-folder exchange",
};

/** What a configuration-only exchange on this app's own channel leads with: the
 * absent key file is the whole reason it does not run here. */
const KEY_FILE_ELSEWHERE_LEAD =
  "This exchange was imported without its key file, so it does not run " +
  "in this browser. Edit its settings here and run the downloaded " +
  "alcove.yaml with Alcove.";

/** The list row's status for a configuration-only exchange on this app's own
 * channel. */
const KEY_FILE_ELSEWHERE_STATUS =
  "Configuration only - edit it here, run it with Alcove";

/** What a configuration-only SFTP exchange this app runs once its key file is
 * imported leads with. */
const SFTP_KEY_FILE_ELSEWHERE_LEAD =
  `This configuration uses ${ELSEWHERE_CHANNEL_NAMES.sftp} and was imported without ` +
  "its key file, so it does not run in this browser. To run it here, " +
  "import the alcove.yaml together with its key file. To run it on the " +
  "command line, edit its settings here and run the downloaded alcove.yaml " +
  "with Alcove.";

/** The list row's status for a configuration-only SFTP exchange this app runs
 * once its key file is imported. */
const SFTP_KEY_FILE_ELSEWHERE_STATUS =
  "Configuration only - import it with its key file to run it here";

/** The list row's status for a configuration on a connection this app does
 * not run. */
const CHANNEL_ELSEWHERE_STATUS =
  "Configuration only - this app cannot run it, run it with Alcove";

/** Why this app does not run a document's connection even with its key file:
 * a channel it does not conduct, or an SFTP connection the pair import
 * refuses, with the reason ({@link sftpConnectionNotRunHere}). */
interface ConnectionNotRunHere {
  channel: ManagedElsewhereChannel;
  sftpReason?: string;
}

/** {@link ConnectionNotRunHere} for `record`, or `undefined` where the pair
 * import accepts its connection. */
function connectionNotRunHere(
  record: ManagedExchangeRecord,
): ConnectionNotRunHere | undefined {
  const channel = channelThisAppDoesNotRun(record.exchangeFile);
  if (channel === undefined) return undefined;
  const { connection } = record.exchangeFile;
  if (connection.channel !== "sftp") return { channel };
  const sftpReason = sftpConnectionNotRunHere(connection);
  return sftpReason === undefined ? undefined : { channel, sftpReason };
}

/** Why this app cannot run each part {@link documentPartsThisAppDoesNotRun}
 * names, as `record` states it. Importing with the key file is offered only
 * on a connection whose pair import this app accepts. */
const UNRUNNABLE_PART_REASONS: Record<
  DocumentPartThisAppDoesNotRun,
  (record: ManagedExchangeRecord) => string
> = {
  signing: (record) => {
    if (connectionNotRunHere(record) !== undefined)
      return "this app does not sign receipts for an exchange it does not run";
    return (
      "this app signs receipts only for an exchange whose alcove.yaml is " +
      "imported together with its key file, where you choose the " +
      "key it signs with"
    );
  },
};

/** The parts a document states that this app cannot run, named as the file
 * spells them. */
function unrunnablePartNames(record: ManagedExchangeRecord): Array<string> {
  return documentPartsThisAppDoesNotRun(record.exchangeFile).map((part) =>
    snakeizeKey(part),
  );
}

/**
 * The sentences naming the parts a document states that this app cannot run,
 * and why, or undefined where it states none. Each part is named as the file
 * spells it and never with its value.
 */
function unrunnablePartsSentences(
  record: ManagedExchangeRecord,
): string | undefined {
  const parts = documentPartsThisAppDoesNotRun(record.exchangeFile);
  if (parts.length === 0) return undefined;
  const one = parts.length === 1;
  return (
    `This configuration states ${unrunnablePartNames(record).join(", ")}, ` +
    "which this app cannot run: " +
    parts.map((part) => UNRUNNABLE_PART_REASONS[part](record)).join("; ") +
    ". The downloaded alcove.yaml keeps " +
    (one ? "it" : "them") +
    " as written."
  );
}

/** The document settings the configuration surface shows: the connection and
 * the terms read-only, and the five this party's settings editor edits. Every
 * other setting the document states is held without being shown. */
const SHOWN_DOCUMENT_FIELDS: ReadonlySet<string> = new Set([
  "connection",
  "linkageTerms",
  "includeOwnColumns",
  "includeMatchingKey",
  "allowedBlankColumns",
  "csvDelimiter",
  "retentionDisposition",
]);

/**
 * What a configuration-only surface leads with: why this browser does not run
 * the exchange, and where it does run. A connection this app does not run
 * even with the key file is named first ({@link connectionNotRunHere}), then
 * each part the document states that this app cannot run, with why
 * ({@link UNRUNNABLE_PART_REASONS}); with neither, the reason is the key file
 * that stayed with the command line.
 */
export function configurationOnlyLead(record: ManagedExchangeRecord): string {
  const notRun = connectionNotRunHere(record);
  const parts = unrunnablePartsSentences(record);
  const sftp = record.exchangeFile.connection.channel === "sftp";
  if (notRun === undefined) {
    if (parts === undefined)
      return sftp ? SFTP_KEY_FILE_ELSEWHERE_LEAD : KEY_FILE_ELSEWHERE_LEAD;
    return (
      (sftp
        ? `This configuration uses ${ELSEWHERE_CHANNEL_NAMES.sftp}. `
        : "This exchange was imported from a command-line configuration. ") +
      `${parts} Its other settings are editable here; run the exchange ` +
      "with Alcove."
    );
  }
  const channelLead =
    `This configuration uses ${ELSEWHERE_CHANNEL_NAMES[notRun.channel]}` +
    (notRun.sftpReason === undefined
      ? ", which this app cannot run. "
      : `, and this app cannot run it because it ${notRun.sftpReason}. `) +
    "Edit its settings here and run the downloaded alcove.yaml with Alcove " +
    "on the command line.";
  return parts === undefined ? channelLead : `${channelLead} ${parts}`;
}

/** The list row's one-line status for a configuration-only exchange: the
 * connection where this app does not run it, with the parts it cannot run
 * beside it, then the key file that stayed on the command line. */
export function configurationOnlyStatus(record: ManagedExchangeRecord): string {
  const notRun = connectionNotRunHere(record);
  const parts = unrunnablePartNames(record);
  if (notRun !== undefined)
    return parts.length === 0
      ? CHANNEL_ELSEWHERE_STATUS
      : `Configuration only - this app cannot run its ${notRun.channel} ` +
          `${notRun.sftpReason === undefined ? "channel" : "connection"} or ` +
          `its ${parts.join(", ")} settings, run it with Alcove`;
  if (parts.length > 0)
    return (
      `Configuration only - this app cannot run its ${parts.join(", ")} ` +
      "settings, run it with Alcove"
    );
  return record.exchangeFile.connection.channel === "sftp"
    ? SFTP_KEY_FILE_ELSEWHERE_STATUS
    : KEY_FILE_ELSEWHERE_STATUS;
}

/** What the list names a sideless configuration by: the channel this app does
 * not run, where the record holds no side for the list to name. */
export function sidelessRowLabel(
  elsewhereChannel: ManagedElsewhereChannel | undefined,
): string {
  return elsewhereChannel === undefined
    ? ""
    : ELSEWHERE_CHANNEL_ROW_LABELS[elsewhereChannel];
}

/** Whether `signing` is a mode-`none` block stating nothing beyond a partner
 * pin: the form signing off leaves on a saved exchange, with the pin kept for
 * signing turned back on, or without it where the exchange held none. */
function signingOffKeepingPin(signing: ExchangeSpec["signing"]): boolean {
  return (
    signing?.mode === "none" &&
    Object.keys(signing).every(
      (field) => field === "mode" || field === "partnerFingerprint",
    )
  );
}

/**
 * The settings a stored document states that the configuration view does not
 * edit, named in snake_case and sorted: every top-level setting but
 * the connection, the linkage terms, the five the settings editor edits, the
 * parts the lead names as ones this app cannot run, and, where the receipt
 * setting is shown ({@link showsReceiptSetting}), a `signing` block in the
 * form signing off leaves (that setting shows it), then the connection's
 * `options` block and every connection setting beyond the channel's locator.
 * Each is written back to the
 * configuration the surface exports exactly as it was read.
 */
export function heldSettings(record: ManagedExchangeRecord): Array<string> {
  const { exchangeFile } = record;
  const notHeld: ReadonlySet<string> = new Set([
    ...SHOWN_DOCUMENT_FIELDS,
    ...documentPartsThisAppDoesNotRun(exchangeFile),
    ...(showsReceiptSetting(record) &&
    signingOffKeepingPin(exchangeFile.signing)
      ? ["signing"]
      : []),
  ]);
  const topLevel = Object.keys(exchangeFile)
    .filter((field) => !notHeld.has(field))
    .map((field) => snakeizeKey(field));
  const connectionOptions =
    "options" in exchangeFile.connection &&
    exchangeFile.connection.options !== undefined
      ? ["connection.options"]
      : [];
  return [
    ...topLevel,
    ...connectionOptions,
    ...connectionSettingsBeyondLocator(exchangeFile.connection),
  ].sort();
}

/** {@link heldSettings}'s names as the sentence gives them: the column types and
 * the cleaning in words, first, and every other setting by its name in the
 * file, where it is edited. */
function heldSettingWords(fields: ReadonlyArray<string>): Array<string> {
  const inWords = [
    ...(fields.includes("metadata") ? ["column types"] : []),
    ...(fields.includes("standardization") ? ["cleaning steps"] : []),
  ].join(" and ");
  return [
    ...(inWords === "" ? [] : [inWords]),
    ...fields.filter(
      (field) => field !== "metadata" && field !== "standardization",
    ),
  ];
}

/** The sentence naming the settings {@link heldSettings} names, or undefined
 * where the document states none. */
export function heldSettingsSentence(
  record: ManagedExchangeRecord,
): string | undefined {
  const fields = heldSettings(record);
  if (fields.length === 0) return undefined;
  return (
    "This configuration states " +
    (fields.length === 1 ? "a setting" : "settings") +
    " this app keeps unchanged but does not edit: " +
    heldSettingWords(fields).join(", ") +
    "."
  );
}

/** What a configuration-only surface tells the operator about the settings
 * {@link heldSettings} names, and where to edit them, or undefined where the
 * document states none. */
export function heldSettingsNotice(
  record: ManagedExchangeRecord,
): string | undefined {
  const sentence = heldSettingsSentence(record);
  if (sentence === undefined) return undefined;
  const one = heldSettings(record).length === 1;
  return `${sentence} Edit ${one ? "it" : "them"} in the downloaded alcove.yaml.`;
}

/**
 * What the operator is told where the document names a file by `@path`, or
 * undefined where it names none: this browser never opens the file, and the
 * exported configuration keeps the reference for Alcove to read on the
 * machine that runs it.
 */
export function fileReferenceNotice(
  record: ManagedExchangeRecord,
): string | undefined {
  const fields = fileReferenceFields(record.exchangeFile.connection);
  if (fields.length === 0) return undefined;
  const one = fields.length === 1;
  return (
    "This configuration names " +
    (one ? "a file" : "files") +
    " with @ and a path (" +
    fields.join(", ") +
    "), which this browser does not open. Check " +
    (one ? "the path" : "each path") +
    " on the machine that runs the exchange."
  );
}

/**
 * What the export panel says about the settings {@link fileReferenceNotice}
 * names, or undefined where the document names no file by `@path`.
 */
export function fileReferenceExportNote(
  record: ManagedExchangeRecord,
): string | undefined {
  const fields = fileReferenceFields(record.exchangeFile.connection);
  if (fields.length === 0) return undefined;
  const one = fields.length === 1;
  return (
    "The file keeps " +
    fields.join(", ") +
    " as " +
    (one ? "an @ reference." : "@ references.")
  );
}

/**
 * What the export tells the operator an SFTP configuration still needs before
 * Alcove runs it, or undefined where it names both a credential and a host
 * key, and on any other channel.
 */
export function sftpCredentialNote(
  record: ManagedExchangeRecord,
): string | undefined {
  const { connection } = record.exchangeFile;
  if (connection.channel !== "sftp") return undefined;
  const { server } = connection;
  const noCredential =
    server.password === undefined && server.privateKey === undefined;
  const noHostKey = server.hostKeyFingerprint === undefined;
  if (!noCredential && !noHostKey) return undefined;
  const credentialLine =
    "private_key or password under connection.server - written as @ and " +
    "the path of the file that holds it";
  const hostKeyLine = "the server's host_key_fingerprint";
  if (noCredential && noHostKey)
    return (
      "This configuration names no SFTP credential and no server " +
      `fingerprint. Before you run it, add ${credentialLine} - and ${hostKeyLine}.`
    );
  if (noCredential)
    return (
      "This configuration names no SFTP credential. Before you run it, add " +
      `${credentialLine}.`
    );
  return (
    "This configuration names no SFTP server fingerprint. Before you run it, add " +
    `${hostKeyLine} under connection.server.`
  );
}
