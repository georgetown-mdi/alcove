/**
 * Which files an import control was given, read off their names before any is
 * opened: one file on its own -- a backup, or an `alcove.yaml` imported as a
 * configuration only -- or an `alcove.yaml` with the `.alcove.key` beside it.
 * The key file is the one whose name ends in `.key`, the name Alcove writes
 * (`DEFAULT_KEY_PATH`, `apps/cli/src/keyFile.ts`) and the one a browser download
 * keeps; the other file's contents decide what it is, as they do for one file
 * chosen alone.
 */

import { sanitizeForDisplay } from "@alcove/core";

import { managedSigningFingerprint } from "@psi/managed/managedExchangeRecord";

import { heldSettingsSentence } from "./managedConfigurationModel";

import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedImportGrantNotice } from "./managedImportGrantNotice";

/** The file extension that marks a chosen file as the key file. */
const KEY_FILE_EXTENSION = ".key";

/** Why chosen files are refused unopened: a key file without its
 * configuration, two files that are not one of each, or more than two. */
export type ManagedImportFileRefusalCause =
  "key-file-alone" | "not-a-pair" | "too-many-files";

/** What a control's chosen files are, or why they are refused unopened. */
export type ManagedImportFileChoice<TFile> =
  | { kind: "one"; file: TFile }
  | { kind: "pair"; configurationFile: TFile; keyFile: TFile }
  | {
      kind: "refused";
      cause: ManagedImportFileRefusalCause;
      reason: string;
    };

/** A key file chosen without the configuration it belongs beside. */
export const KEY_FILE_ALONE_REASON =
  "This is a .alcove.key on its own. Choose the alcove.yaml beside it as " +
  "well, both in the same file chooser, and import them together.";

/** Two files chosen, and not one configuration and one key file. */
export const NOT_A_PAIR_REASON =
  "Choose one file, or an alcove.yaml and the .alcove.key beside it.";

/** More than two files chosen. */
export const TOO_MANY_FILES_REASON =
  "Choose one file, or an alcove.yaml and the .alcove.key beside it.";

/** What a pair import that installed or revived a record says before the
 * operator opens it: that this exchange runs here now, unlike one imported
 * from its alcove.yaml alone, and the command-line run to stop. */
export const PAIR_IMPORTED_NOTICE: ManagedImportGrantNotice = {
  title: "Imported with its key file",
  lead:
    "This exchange runs in this browser now. Stop any command-line schedule " +
    "for it, or the copy that falls behind cannot connect to your partner.",
  consequences: [],
};

/** The line naming the fields a pair's key file holds that the import did
 * not read, each escaped for display, or `undefined` where it holds none. */
function unreadKeyFileFieldsSentence(
  unreadKeyFileFields: ReadonlyArray<string>,
): string | undefined {
  if (unreadKeyFileFields.length === 0) return undefined;
  return (
    "The key file holds fields this app does not read, so they were not " +
    "imported: " +
    unreadKeyFileFields.map((name) => sanitizeForDisplay(name)).join(", ") +
    "."
  );
}

/** The line naming each relay url an imported alcove.yaml lists that the
 * import left out, each escaped for display, or `undefined` where it left out
 * none. It does not call a url not valid: one may be left out only for being
 * past the eighth an entry may hold. */
function relayUrlsLeftOutSentence(
  relayUrlsLeftOut: ReadonlyArray<string>,
): string | undefined {
  if (relayUrlsLeftOut.length === 0) return undefined;
  const one = relayUrlsLeftOut.length === 1;
  return (
    `The alcove.yaml lists ${one ? "a relay url" : "relay urls"} the import ` +
    `could not use, so the import left ${one ? "it" : "them"} out and kept the ` +
    "other urls of the same entry: " +
    relayUrlsLeftOut.map((entry) => sanitizeForDisplay(entry)).join("; ") +
    "."
  );
}

/** What an import of an alcove.yaml on its own says when it left out a relay
 * url, or `undefined` where it left out none. */
export function configurationImportedNotice(
  relayUrlsLeftOut: ReadonlyArray<string>,
): ManagedImportGrantNotice | undefined {
  const sentence = relayUrlsLeftOutSentence(relayUrlsLeftOut);
  if (sentence === undefined) return undefined;
  return {
    title: "Imported without a relay url",
    lead: "Check the exchange's relay settings before it runs.",
    consequences: [sentence],
  };
}

/** The line naming the identity a landed pair signs its receipts with, or
 * `undefined` where it signs none. */
export function pairSigningIdentitySentence(
  record: ManagedExchangeRecord,
): string | undefined {
  const fingerprint = managedSigningFingerprint(record);
  if (fingerprint === undefined) return undefined;
  const name = sanitizeForDisplay(
    record.exchangeFile.linkageTerms.identity ?? "",
  );
  return (
    `This browser signs this exchange's receipts as "${name}", with the ` +
    `identity whose fingerprint is ${fingerprint}.`
  );
}

/** What a pair import read from its files and did not keep, for
 * {@link pairImportedNotice} to name. */
export interface PairImportDropped {
  /** The names of the key-file fields the import did not read. */
  keyFileFields?: ReadonlyArray<string>;
  /** Each relay url the import left out, as `<setting>: <why>`. */
  relayUrls?: ReadonlyArray<string>;
}

/** The notice a landed pair import shows: {@link PAIR_IMPORTED_NOTICE}, and a
 * line each for the identity it signs with, the settings the imported
 * document states that this app keeps unchanged without a control, and the
 * key-file fields and relay urls it did not read. */
export function pairImportedNotice(
  record: ManagedExchangeRecord,
  dropped: PairImportDropped = {},
): ManagedImportGrantNotice {
  const lines = [
    pairSigningIdentitySentence(record),
    heldSettingsSentence(record),
    unreadKeyFileFieldsSentence(dropped.keyFileFields ?? []),
    relayUrlsLeftOutSentence(dropped.relayUrls ?? []),
  ].filter((line) => line !== undefined);
  return { ...PAIR_IMPORTED_NOTICE, consequences: lines };
}

/** Whether a file's name marks it as the key file. */
function isKeyFileName(name: string): boolean {
  return name.toLowerCase().endsWith(KEY_FILE_EXTENSION);
}

/**
 * Sort a control's chosen files into one file or a configuration and its key
 * file, or refuse them, reading names only. `undefined` where nothing was
 * chosen.
 */
export function managedImportFileChoice<TFile extends { name: string }>(
  files: ReadonlyArray<TFile>,
): ManagedImportFileChoice<TFile> | undefined {
  if (files.length === 0) return undefined;
  if (files.length > 2)
    return {
      kind: "refused",
      cause: "too-many-files",
      reason: TOO_MANY_FILES_REASON,
    };
  if (files.length === 1) {
    const [file] = files;
    return isKeyFileName(file.name)
      ? {
          kind: "refused",
          cause: "key-file-alone",
          reason: KEY_FILE_ALONE_REASON,
        }
      : { kind: "one", file };
  }
  const keys = files.filter((file) => isKeyFileName(file.name));
  const configurations = files.filter((file) => !isKeyFileName(file.name));
  if (keys.length !== 1 || configurations.length !== 1)
    return { kind: "refused", cause: "not-a-pair", reason: NOT_A_PAIR_REASON };
  return {
    kind: "pair",
    configurationFile: configurations[0],
    keyFile: keys[0],
  };
}
