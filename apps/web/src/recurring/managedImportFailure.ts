/**
 * What the import affordance says when it will not take a backup file (see
 * docs/MANAGED_EXCHANGE.md, "Eviction recovery is the import flow").
 *
 * A command-line configuration this app will not take is the one refusal that
 * states its own reason: the file is in front of the operator, who wrote it by
 * hand, and what stops it is a line in it -- a field off the exchange-file
 * schema, a channel this app does not run, a credential it will not store, a
 * missing role -- so the refusal names the lines and what to do about them
 * ({@link ManagedConfigurationRefusedError}).
 *
 * Three things stop a file that says nothing of its own, and they call for
 * different actions. Bytes that are not
 * a parseable document at all -- along with a file over the import cap, which is
 * refused before it is read -- leave only the file itself to check. A document
 * that parses and then fails the artifact's strict
 * reader-rejects-unknown schema has a cause the operator cannot see from the file:
 * an export written by a newer build holds keys, or an artifact version, that this
 * build's schema refuses whole (see docs/spec/MANAGED_EXCHANGE_CUSTODY.md, "Export
 * artifact"). That case names the version difference and both ways out of it --
 * bring this page up to date, or write the file from a build that matches -- before
 * the wrong-file and modified-file checks, which are what is left when the two
 * builds already agree. A file at an earlier artifact version is migrated on
 * read, so the one that stops is a migration that failed, and its refusal names
 * the versions and the cause.
 *
 * The refusals that name an exchange this browser already holds -- the same
 * secret, or the same agreed terms and side -- are here too, since they say what
 * to do with the listed exchange rather than with the file.
 */

import { ZodError } from "zod";

import { FormatMigrationError } from "@alcove/document-schema/formatMigration";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  ManagedConfigurationRefusedError,
  ManagedKeyFileRefusedError,
  ManagedPairSigningRefusedError,
} from "@psi/managed/managedCommandLineImport";
import {
  ManagedImportAlreadyHeldError,
  ManagedImportBackupNotConfigurationError,
  ManagedImportChosenCopyError,
} from "@psi/managed/managedExchangeImport";
import { CHECK_SERVER_KEY_LABEL } from "@psi/managed/managedFailureCopy";

import type { ManagedChosenCopyRefusal } from "@psi/managed/managedExchangeImport";
import type { ManagedStoredCopy } from "@psi/managed/managedPairRecognition";

/** The heading every import refusal here is shown under. */
export const IMPORT_FAILURE_TITLE = "That file could not be imported";

/** The file's bytes are not a document this app can parse, or it is over the
 * import cap and was refused before any parse. Nothing was placed, so what is left
 * to check is which file was chosen and whether it still holds what was exported. */
export const UNREADABLE_IMPORT_REASON =
  "The backup file could not be read. Check that you chose the backup file you " +
  "exported and that it was not modified.";

/** The file parsed and then failed the artifact schema. A newer build's export is
 * the cause the operator has no way to see, so it is named first, with the two
 * remedies that close a version gap; the file's own possible faults follow. */
export const UNRECOGNIZED_IMPORT_REASON =
  "This backup file is not recognized, possibly from a newer version of this " +
  "app. Reload this page, export it again, or check it is the file you " +
  "exported.";

/**
 * Which refusal an import error is shown as. A command-line configuration this
 * app cannot hold carries its own reason and is checked first; it is escaped for
 * display here, at the one altitude, since it names fields read out of the file.
 * A file at an earlier artifact version whose migration failed raises a
 * {@link FormatMigrationError}, which states its own versions and cause and is
 * escaped the same way: it would otherwise read as the newer-build case below,
 * whose remedies an older file does not have. A schema rejection anywhere else in the
 * parse-and-reconstruct -- the artifact's own strict schema, the embedded exchange
 * document, or the reconstructed record -- raises a {@link ZodError}, and that is
 * the version-difference case, unless every value it refuses is a relay url: a
 * newer build refuses that too, so the setting is named instead
 * ({@link refusedRelaySetting}). Everything else, a failed parse and a store that
 * would not take the record alike, leaves the operator with the file to check.
 */
export function importFailureReason(error: unknown): string {
  if (
    error instanceof ManagedConfigurationRefusedError ||
    error instanceof FormatMigrationError
  )
    return sanitizeErrorForDisplay(error);
  if (!(error instanceof ZodError)) return UNREADABLE_IMPORT_REASON;
  const relaySetting = refusedRelaySetting(error);
  return relaySetting === undefined
    ? UNRECOGNIZED_IMPORT_REASON
    : `This backup file's ${relaySetting} setting holds a relay url this app ` +
        "does not accept, or too many of them. Correct it in the backup file " +
        "and import it again, or set up the exchange again with your partner.";
}

/** The backup file's settings that hold relay urls, by where a refusal places
 * each: in the file itself, in the exchange document it embeds, or in the record
 * built from the two. */
const RELAY_URL_SETTINGS: ReadonlyArray<{
  path: ReadonlyArray<string>;
  name: string;
}> = [
  ...["turn", "stun", "websocket"].flatMap((list) => [
    { path: ["local", "ownRelay", list], name: `local.ownRelay.${list}` },
    {
      path: ["connection", "invitationRelay", list],
      name: `connection.invitation_relay.${list}`,
    },
  ]),
  {
    path: ["connection", "websocketRelay"],
    name: "connection.websocket_relay",
  },
  { path: ["sftpRelayUrl"], name: "local.sftpRelayUrl" },
];

/** The first setting `error` refuses, where each value it refuses is a relay
 * url; undefined where it refuses anything else. */
function refusedRelaySetting({ issues }: ZodError): string | undefined {
  const settings = issues.map(
    (issue) =>
      RELAY_URL_SETTINGS.find(({ path }) =>
        path.every((key, index) => issue.path[index] === key),
      )?.name,
  );
  return settings.includes(undefined) ? undefined : settings[0];
}

/** The configuration-only import's file is not a document this app can parse,
 * or it is over the import cap and was refused before any parse. */
export const UNREADABLE_CONFIGURATION_REASON =
  "The configuration file could not be read. Check that you chose the " +
  "alcove.yaml the command line runs and that it is a valid YAML file.";

/** The pair import was given the app's backup file as its configuration. */
export const BACKUP_NOT_PAIR_REASON =
  "This is a backup file exported from this app, not a command-line " +
  "alcove.yaml. A backup file is imported on its own, without a key file.";

/** The pair import's key file is over the cap, refused before it is read. */
export const OVERSIZE_KEY_FILE_REASON =
  "This file is too large to be a key file, so nothing was imported. " +
  "Choose the key file Alcove wrote beside this alcove.yaml and import both " +
  "again.";

/**
 * Which refusal an alcove.yaml imported with its `.alcove.key` is shown as,
 * where the refusal is about the files. A configuration or key file this app
 * will not take, and a signing identity chosen for it that cannot sign it,
 * state their own reason, escaped for display at this one altitude; no reason
 * holds a byte of the key file. A backup file is named as one; everything else
 * leaves the configuration file to check.
 */
export function pairImportFailureReason(error: unknown): string {
  if (
    error instanceof ManagedConfigurationRefusedError ||
    error instanceof ManagedKeyFileRefusedError ||
    error instanceof ManagedPairSigningRefusedError
  )
    return sanitizeErrorForDisplay(error);
  if (error instanceof ManagedImportBackupNotConfigurationError)
    return BACKUP_NOT_PAIR_REASON;
  return UNREADABLE_CONFIGURATION_REASON;
}

/** The heading an import is refused under when this browser already runs the
 * exchange its file belongs to. */
export const ALREADY_HELD_IMPORT_TITLE = "That exchange is already here";

/** What a refusal names a held exchange as: its label, or "That exchange". */
function heldName(label: string): string {
  return label === "" ? "That exchange" : `"${label}"`;
}

/** What a held-exchange refusal says where the held record's saved state does
 * not parse: its page cannot be opened, so the way on is to remove it and
 * import `what` again. */
function unreadableHeldReason(
  label: string,
  secret: string,
  what: string,
): string {
  return (
    `${heldName(label)} is in this browser with ${secret} but cannot be ` +
    "opened: part of its saved state is unreadable. Remove it from the list, " +
    `then import ${what} again.`
  );
}

/** The refusal a pair import meets when a record this browser runs already
 * holds the key file's secret: it is the same exchange, so nothing is added.
 * `stateUnreadable` where that record's saved state does not parse. */
export function alreadyHeldImportReason(
  label: string,
  stateUnreadable = false,
): string {
  if (stateUnreadable)
    return unreadableHeldReason(
      label,
      "the secret this key file holds",
      "these files",
    );
  return (
    `${heldName(label)} already runs here with this key, so nothing was ` +
    "imported. If the command line also schedules it, stop one: the copy " +
    "that falls behind cannot connect."
  );
}

/** The refusal a backup import meets when a record this browser runs already
 * holds the backup's secret: it is the same exchange, and nothing is added.
 * `stateUnreadable` where that record's saved state does not parse. */
export function alreadyHeldBackupImportReason(
  label: string,
  stateUnreadable = false,
): string {
  if (stateUnreadable)
    return unreadableHeldReason(label, "this backup's secret", "this backup");
  return (
    `${heldName(label)} already runs in this browser with the secret this ` +
    "backup file holds, so nothing was imported. Open it from the list to " +
    "run it."
  );
}

/** The heading a backup import stops under when a listed exchange has the
 * backup's agreed terms and side. */
export const LIVE_COPY_IMPORT_TITLE =
  "This may be an exchange you already have";

/** The listed names a several-exchange question gives in brackets: each label,
 * then a count of those with none. Empty when none is named. */
function listedNames(labels: ReadonlyArray<string>): string {
  const names = labels.filter((label) => label !== "").map((l) => `"${l}"`);
  const unnamed = labels.length - names.length;
  return names.length === 0
    ? ""
    : ` (${names.join(", ")}${unnamed === 0 ? "" : `, and ${unnamed} with no name`})`;
}

/** The sentences stating the order each listed exchange of several has
 * against the import, where the rotation histories found one: `subject` is
 * the import as the question names it. Empty where none was found. */
function listedOrders(
  copies: ReadonlyArray<ManagedStoredCopy>,
  subject: "This backup is" | "These files are",
): string {
  return copies
    .map(({ label, order }, index) => {
      if (order === undefined) return "";
      const named =
        label === "" ? `listed exchange ${index + 1}` : `"${label}"`;
      return ` ${subject} ${order === "import-newer" ? "newer" : "older"} than ${named}.`;
    })
    .join("");
}

/** The sentences, for each of `copies` whose saved SFTP sign-in a replace
 * removes, or keeps for a server key the copy does not trust, that say so.
 * `source` is where the import holds that key. Empty where a replace does
 * neither. */
function signInChanges(
  copies: ReadonlyArray<ManagedStoredCopy>,
  source: "the file" | "these files",
): string {
  return copies
    .map(({ label, signInRemoved, signInKeptForNewServerKey }, index) => {
      if (
        signInRemoved === undefined &&
        signInKeptForNewServerKey === undefined
      )
        return "";
      const named =
        copies.length === 1
          ? "it"
          : label === ""
            ? `listed exchange ${index + 1}`
            : `"${label}"`;
      if (signInKeptForNewServerKey === "first")
        return (
          ` Replacing ${named} takes the server fingerprint in ${source} and ` +
          "keeps the SFTP sign-in saved for it. The saved copy trusts no fingerprint " +
          "yet. To check the fingerprint yourself first, " +
          (source === "the file" ? "keep the saved copy" : "cancel") +
          `, choose ${CHECK_SERVER_KEY_LABEL} on its page, then import ` +
          `${source} again.`
        );
      if (signInRemoved === undefined)
        return (
          ` Replacing ${named} changes the server fingerprint its runs accept and ` +
          "keeps the SFTP sign-in saved for it. Replace the exchange only if " +
          "the SFTP server's administrator confirms that the server's fingerprint has " +
          "changed."
        );
      return (
        ` Replacing ${named} changes its server, user name or relay, so ` +
        (signInRemoved === "browser-key"
          ? "the SFTP key an earlier version of Alcove made for it in this " +
            "browser will be removed and cannot be recovered."
          : "the SFTP sign-in saved for it in this browser will be removed.")
      );
    })
    .join("");
}

/**
 * What a backup import says when it stops to ask: one or more listed exchanges
 * have the same agreed terms and side, and a different secret. Either copy may
 * be the newer -- the backup, where the exchange ran elsewhere since, or the
 * saved copy, where it ran here since the backup was taken. Where the two
 * rotation histories order them ({@link ManagedStoredCopy.order}) the question
 * states that order; otherwise it states when each answer fits. Either way the
 * operator chooses: replace the saved copy, keep it, or add the backup as a
 * separate exchange with the same terms. A listed exchange holding a
 * configuration only never ran here, so the backup completes it where it is of
 * that exchange. Nothing is imported until they answer.
 */
export function liveCopyImportReason(
  copies: ReadonlyArray<ManagedStoredCopy>,
): string {
  const lastSentences =
    signInChanges(copies, "the file") +
    " If it is a separate exchange, add it as a new one.";
  if (copies.length === 1) {
    const [{ label, state, order }] = copies;
    const named = label === "" ? "an exchange in the list" : `"${label}"`;
    if (state === "configuration-only")
      return (
        `Nothing was imported: ${named} has this backup's terms and side but ` +
        "no key file. If the backup is of that exchange, replace the saved " +
        "copy with it." +
        lastSentences
      );
    const found =
      `Nothing was imported: ${named} has this backup's terms and side, ` +
      "with a different secret.";
    if (order === "import-newer")
      return (
        `${found} This backup is newer: replace the saved copy with it, ` +
        "keeping its run history and accounting." +
        lastSentences
      );
    if (order === "import-older")
      return `${found} This backup is older, so keep the saved copy.${lastSentences}`;
    return (
      `${found} If it ran elsewhere since it last ran here, replace the ` +
      "saved copy with this backup, keeping its run history and accounting; " +
      "otherwise keep the saved copy." +
      lastSentences
    );
  }
  const names = listedNames(copies.map(({ label }) => label));
  const orders = listedOrders(copies, "This backup is");
  if (copies.every(({ state }) => state === "runs-here"))
    return (
      `Nothing was imported: ${copies.length} saved exchanges${names} have ` +
      "this backup's terms and side. If it is newer than one, replace that " +
      "copy, keeping its run history and accounting; otherwise keep them." +
      orders +
      lastSentences
    );
  const runsHere = copies.some(({ state }) => state === "runs-here");
  return (
    `Nothing was imported: ${copies.length} saved exchanges${names} have ` +
    "this backup's terms and side, and none has its secret. If the backup is " +
    "of one of them, replace that copy." +
    (runsHere
      ? " Replace one that runs here only if it ran elsewhere since it last " +
        "ran here; its run history and accounting are kept."
      : "") +
    orders +
    lastSentences
  );
}

/** The button replacing the listed exchange at `index` of `labels` with the
 * backup, from {@link liveCopyImportReason}'s alert: one button when one
 * exchange is listed, else one per exchange, named by its label or its place
 * in the list. */
export function liveCopyReplaceLabel(
  labels: ReadonlyArray<string>,
  index: number,
): string {
  if (labels.length === 1) return "Replace saved copy";
  const label = labels[index];
  return label === ""
    ? `Replace listed exchange ${index + 1}`
    : `Replace "${label}"`;
}

/** The button on {@link liveCopyImportReason}'s alert that imports nothing
 * and keeps the `count` listed exchanges as they are. */
export function liveCopyKeepLabel(count: number): string {
  return count === 1 ? "Keep saved copy" : "Keep saved copies";
}

/** The button on {@link liveCopyImportReason}'s alert that adds the backup
 * beside every listed exchange. */
export const LIVE_COPY_IMPORT_CONFIRM = "Add as a new exchange";

/** The heading a pair import stops under when a stored exchange it may belong
 * to has its agreed terms and side. */
export const STORED_COPY_IMPORT_TITLE =
  "These files may belong to an exchange you already have";

/**
 * What a pair import says when it stops to ask: no stored exchange holds the
 * key file's secret, and one or more have its agreed terms and side. One that
 * holds a configuration only is completed with the files; one that runs here
 * is replaced by them, and as on the backup import, either copy may be the
 * newer, so the question states the order the rotation histories found, if
 * any, and the operator chooses. Two exchanges can share terms and side, so
 * nothing is imported until they answer.
 */
export function storedCopyImportReason(
  copies: ReadonlyArray<ManagedStoredCopy>,
): string {
  const lastSentences =
    signInChanges(copies, "these files") +
    " If they are a separate exchange, add them as a new one.";
  if (copies.length === 1) {
    const [{ label, state, order }] = copies;
    const named = label === "" ? "an exchange in the list" : `"${label}"`;
    if (state === "configuration-only")
      return (
        `Nothing was imported: ${named} has these files' terms and side but ` +
        "no key file. If they belong to it, complete it with these files." +
        lastSentences
      );
    const found =
      `Nothing was imported: ${named} runs here with these files' terms and ` +
      "side, and a different secret.";
    if (order === "import-newer")
      return (
        `${found} These files are newer: replace the saved copy with them, ` +
        "keeping its run history and accounting." +
        lastSentences
      );
    if (order === "import-older")
      return (
        `${found} These files are older, so cancel to keep the saved copy.` +
        lastSentences
      );
    return (
      `${found} If it ran from these files since it last ran here, replace ` +
      "the saved copy with them, keeping its run history and accounting; " +
      "otherwise cancel." +
      lastSentences
    );
  }
  const runsHere = copies.some(({ state }) => state === "runs-here");
  return (
    `Nothing was imported: ${copies.length} saved exchanges` +
    `${listedNames(copies.map(({ label }) => label))} have these files' ` +
    "terms and side, and none has their secret. If they belong to one, " +
    "choose it below." +
    (runsHere
      ? " Replace one that runs here only if it ran from these files since " +
        "it last ran here; its run history and accounting are kept."
      : "") +
    listedOrders(copies, "These files are") +
    lastSentences
  );
}

/** The button taking the pair into the stored exchange at `index` of `copies`
 * from {@link storedCopyImportReason}'s alert, in the words of what it does
 * to that exchange, named by its label or its place in the list. */
export function storedCopyTakeLabel(
  copies: ReadonlyArray<ManagedStoredCopy>,
  index: number,
): string {
  const { label, state } = copies[index];
  if (state === "runs-here") {
    const named =
      label !== ""
        ? `"${label}"`
        : copies.length === 1
          ? "saved copy"
          : `listed exchange ${index + 1}`;
    return `Replace ${named}`;
  }
  const named =
    label !== ""
      ? `"${label}"`
      : copies.length === 1
        ? "it"
        : `listed exchange ${index + 1}`;
  return `Complete ${named}`;
}

/** The decline on {@link storedCopyImportReason}'s alert: the pair installs as
 * a new exchange beside every one named. */
export const STORED_COPY_IMPORT_CONFIRM = "Add them as a new exchange";

/** The heading an import is refused under when the exchange the operator
 * chose to take it in can no longer take it. */
export const CHOSEN_COPY_IMPORT_TITLE = "Nothing was imported";

/** Why the exchange the operator chose could not take the import, and what to
 * do: wait for a run to finish, or choose `what` again to be asked afresh. */
export function chosenCopyImportReason(
  reason: ManagedChosenCopyRefusal,
  what: "backup" | "files",
): string {
  return reason === "run-in-flight"
    ? "That exchange is running right now - in this browser, in another " +
        "tab, or on its schedule - so nothing was imported. When the run " +
        `finishes, import the ${what} again.`
    : "That exchange was deleted or changed after you were asked about it, " +
        "so nothing was imported. Choose the " +
        `${what === "backup" ? "backup file" : "files"} again.`;
}

/** What the import affordance shows when nothing was imported: the alert's color,
 * its heading, and the reason under it. */
export interface ImportFailureAlert {
  color: "error" | "info" | "warn";
  title: string;
  reason: string;
}

/** Which alert a backup import failure is shown as. A refusal the store raises
 * is about an exchange this browser holds, not the file: nothing changed, so it
 * is information under its own heading. Everything else is the file's own
 * failure. */
export function importFailureAlert(error: unknown): ImportFailureAlert {
  if (error instanceof ManagedImportChosenCopyError)
    return {
      color: "info",
      title: CHOSEN_COPY_IMPORT_TITLE,
      reason: chosenCopyImportReason(error.reason, "backup"),
    };
  if (error instanceof ManagedImportAlreadyHeldError)
    return {
      color: "info",
      title: ALREADY_HELD_IMPORT_TITLE,
      reason: alreadyHeldBackupImportReason(error.label, error.stateUnreadable),
    };
  return {
    color: "error",
    title: IMPORT_FAILURE_TITLE,
    reason: importFailureReason(error),
  };
}

/** Which alert an alcove.yaml imported with its `.alcove.key` is refused with:
 * as {@link importFailureAlert}, in words that speak of the two files rather
 * than a backup ({@link pairImportFailureReason}), except that a refusal over
 * an exchange already held here is a warning: its reason asks the operator to
 * stop a second schedule of that exchange. */
export function pairImportFailureAlert(error: unknown): ImportFailureAlert {
  if (error instanceof ManagedImportChosenCopyError)
    return {
      color: "info",
      title: CHOSEN_COPY_IMPORT_TITLE,
      reason: chosenCopyImportReason(error.reason, "files"),
    };
  if (error instanceof ManagedImportAlreadyHeldError)
    return {
      color: "warn",
      title: ALREADY_HELD_IMPORT_TITLE,
      reason: alreadyHeldImportReason(error.label, error.stateUnreadable),
    };
  return {
    color: "error",
    title: IMPORT_FAILURE_TITLE,
    reason: pairImportFailureReason(error),
  };
}
