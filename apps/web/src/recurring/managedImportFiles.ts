/**
 * Which files an import control was given, read off their names before any is
 * opened: one file on its own -- a backup, or an `alcove.yaml` imported as a
 * configuration only -- or an `alcove.yaml` with its key file beside it.
 * The key file is the one whose name ends in `.key`, as the command line's
 * (`defaultKeyFileFor`, `apps/cli/src/keyFile.ts`) and this app's export both
 * do; the other file's contents decide what it is, as they do for one file
 * chosen alone.
 */

import {
  turnUrlIsAllowed,
  webSocketRelayUrlIsAllowed,
} from "@alcove/connection-settings/connection";
import { CLOUDFLARE_TURN_HOST } from "@alcove/relay/turnProvider";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { orderedRelayUrls, ownRelayRead } from "@psi/transport/ownRelaySetting";
import { BECAUSE_ALLOWED_RELAYS_LEAVE_OUT } from "@exchange/exchangeRelayCheckModel";
import { managedSigningFingerprint } from "@psi/managed/managedExchangeRecord";
import { providerTurnMintsUnder } from "@psi/transport/providerTurn";

import { relayUrlForDisplay, relayUrlRows } from "./managedDetailModel";
import { heldSettingsSentence } from "./managedConfigurationModel";

import type {
  ManagedKeptFromStored,
  OwnRelayKind,
} from "@psi/managed/managedRecordImport";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedImportGrantNotice } from "./managedImportGrantNotice";
import type { ManagedSettingLeftOut } from "@psi/managed/managedCommandLineImport";
import type { OwnRelay } from "@psi/transport/ownRelaySetting";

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
  "This is a key file on its own. Choose the alcove.yaml beside it as " +
  "well, both in the same file chooser, and import them together.";

/** Two files chosen, and not one configuration and one key file. */
export const NOT_A_PAIR_REASON =
  "Choose one file, or an alcove.yaml and the key file beside it.";

/** More than two files chosen. */
export const TOO_MANY_FILES_REASON =
  "Choose one file, or an alcove.yaml and the key file beside it.";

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
    `key whose fingerprint is ${fingerprint}.`
  );
}

/** What a pair import read from its files and did not keep, for
 * {@link pairImportedNotice} to name. */
export interface PairImportDropped {
  /** The names of the key-file fields the import did not read. */
  keyFileFields?: ReadonlyArray<string>;
  /** Whether the configuration names a Cloudflare TURN key that was not
   * imported, since the command line would not use it. */
  turnProvider?: true;
  /** The relay settings the import left out. */
  settings?: ReadonlyArray<ManagedSettingLeftOut>;
}

/** A left-out setting as the file spells it, and why it was left out; never a
 * value the file states. */
function settingLeftOutPhrase(setting: ManagedSettingLeftOut): string {
  switch (setting.kind) {
    case "turn-fixed-sign-in":
      return `entry ${setting.entry} in connection.turn (this app cannot use a fixed username and credential)`;
    case "turn-provider-without-key-file":
      return `entry ${setting.entry} in connection.turn (a Cloudflare TURN key, which needs the key file)`;
    case "relay-registrar-without-key-file":
      return "connection.relay_registrar (it needs the key file)";
  }
}

/** The line naming the settings an import left out, or `undefined` where it
 * left out none. */
function settingsLeftOutSentence(
  settings: ReadonlyArray<ManagedSettingLeftOut>,
): string | undefined {
  if (settings.length === 0) return undefined;
  const one = settings.length === 1;
  const needsKeyFile = settings.some(
    ({ kind }) => kind !== "turn-fixed-sign-in",
  );
  return (
    `${one ? "This setting was" : "These settings were"} not imported: ` +
    `${settings.map(settingLeftOutPhrase).join(", ")}. ` +
    (needsKeyFile
      ? "To include a setting that needs the key file, import alcove.yaml " +
        "and its key file together. "
      : "") +
    `An alcove.yaml downloaded here leaves ${one ? "it" : "them"} out, so ` +
    `add ${one ? "it" : "them"} back before you run that file.`
  );
}

/** The notice an `alcove.yaml` imported alone shows where the import left out
 * settings, or `undefined` where it left out none. */
export function configurationImportedNotice(
  settingsLeftOut: ReadonlyArray<ManagedSettingLeftOut> = [],
): ManagedImportGrantNotice | undefined {
  const lead = settingsLeftOutSentence(settingsLeftOut);
  return lead === undefined
    ? undefined
    : { title: "Some settings were not imported", lead, consequences: [] };
}

const UNUSED_TURN_PROVIDER_SENTENCE =
  "The file names a Cloudflare TURN key that a command-line run does not " +
  "use, because another TURN server comes first or allowed_relays leaves it " +
  "out. It was not imported.";

/** The settings of `relay` of the kinds `includes` admits, each labeled as the
 * Connection settings label it and escaped. */
function ownRelaySettings(
  { turn, stun, websocket, provider }: OwnRelay,
  includes: (kind: OwnRelayKind) => boolean,
): Array<string> {
  return [
    ...relayUrlRows({
      ...(includes("turn") && { turn }),
      ...(includes("stun") && { stun }),
      ...(includes("websocket") && { websocket }),
    }).map(({ label, values = [] }) => `${label}: ${values.join(", ")}`),
    ...(includes("turn") && provider !== undefined
      ? [`Cloudflare TURN key: ${sanitizeForDisplay(provider.keyId)}`]
      : []),
  ];
}

/** The line naming the relay addresses the landed exchange's runs here use of
 * its own, those of `keptKinds` as kept from before the import, each escaped,
 * or `undefined` where it has none. */
function ownRelaySentence(
  { ownRelay }: ManagedExchangeRecord,
  keptKinds: ReadonlyArray<OwnRelayKind>,
): string | undefined {
  if (ownRelay === undefined) return undefined;
  const fromFiles = ownRelaySettings(
    ownRelay,
    (kind) => !keptKinds.includes(kind),
  );
  const kept = ownRelaySettings(ownRelay, (kind) => keptKinds.includes(kind));
  return [
    "This exchange's settings here name these relays, which you can " +
      "change under Connection settings on its page.",
    ...(fromFiles.length > 0 ? [`${fromFiles.join("; ")}.`] : []),
    ...(kept.length > 0
      ? [
          "The files name none of the following that this app can use, so " +
            `this exchange keeps what it had. ${kept.join("; ")}.`,
        ]
      : []),
  ].join(" ");
}

/** The line naming the partner fingerprint the landed exchange kept from
 * before the import, or `undefined` where it kept none. */
function keptPartnerFingerprintSentence({
  partnerFingerprint,
}: ManagedKeptFromStored): string | undefined {
  if (partnerFingerprint === undefined) return undefined;
  return (
    "The files do not name your partner's fingerprint, so this exchange " +
    `keeps the one it had: ${sanitizeForDisplay(partnerFingerprint)}.`
  );
}

const NOTHING_KEPT: ManagedKeptFromStored = { relayKinds: [] };

/** The line naming the registrar the landed exchange registers its own relay's
 * key at, escaped, or `undefined` where it registers at none. */
function relayRegistrarSentence({
  relayRegistrar,
}: ManagedExchangeRecord): string | undefined {
  if (relayRegistrar === undefined) return undefined;
  return (
    "The file names this relay registrar, the server this exchange registers " +
    `its relay key at: ${relayUrlForDisplay(relayRegistrar.url)}.`
  );
}

/** The line naming the relay addresses the landed exchange holds from its
 * partner's invitation, each escaped, or `undefined` where it holds none. */
function invitationRelaySentence(
  record: ManagedExchangeRecord,
): string | undefined {
  const { connection } = record.exchangeFile;
  if (connection.channel !== "webrtc") return undefined;
  const { invitationRelay } = connection;
  if (invitationRelay === undefined) return undefined;
  const { registrar } = invitationRelay;
  const settings = [
    ...relayUrlRows(invitationRelay).map(
      ({ label, values = [] }) => `${label}: ${values.join(", ")}`,
    ),
    ...(registrar !== undefined
      ? [`Relay registrar url: ${relayUrlForDisplay(registrar)}`]
      : []),
  ];
  return (
    "The file names these relay addresses as coming from your partner's " +
    `invitation. ${settings.join("; ")}. ` +
    "If your partner does not recognize them, remove this exchange and ask " +
    "your partner for a new invitation."
  );
}

/** The line naming the TURN and WebSocket relay addresses, of the exchange's
 * own relays and of its partner's invitation, that its allowed relays leave
 * out of every run here, each escaped, or `undefined` where they leave out
 * none. */
function relaysLeftOutSentence({
  exchangeFile: { connection },
  ownRelay,
}: ManagedExchangeRecord): string | undefined {
  if (connection.channel !== "webrtc") return undefined;
  const { allowedRelays, invitationRelay } = connection;
  const { turn, websocket } = orderedRelayUrls(
    ownRelayRead(ownRelay),
    invitationRelay,
  );
  const provider = ownRelay?.provider;
  const leftOut = [
    ...(provider !== undefined &&
    !providerTurnMintsUnder(provider, allowedRelays)
      ? [CLOUDFLARE_TURN_HOST]
      : []),
    ...turn.filter((url) => !turnUrlIsAllowed(url, allowedRelays)),
    ...websocket.filter(
      (url) => !webSocketRelayUrlIsAllowed(url, allowedRelays),
    ),
  ];
  if (leftOut.length === 0) return undefined;
  return (
    `Runs here do not contact these hosts, ${BECAUSE_ALLOWED_RELAYS_LEAVE_OUT} ` +
    `${leftOut.map(relayUrlForDisplay).join(", ")}. ` +
    "Change the list under Local settings on its page."
  );
}

/** The notice a landed pair import shows: {@link PAIR_IMPORTED_NOTICE}, and a
 * line each for the identity it signs with, the partner fingerprint it kept,
 * its own relay addresses, those it kept among them, the
 * registrar it registers at, the addresses of its partner's invitation, those
 * its allowed relays leave out, the settings the imported document states that
 * this app keeps unchanged without a control, and what it did not keep. */
export function pairImportedNotice(
  record: ManagedExchangeRecord,
  dropped: PairImportDropped = {},
  kept: ManagedKeptFromStored = NOTHING_KEPT,
): ManagedImportGrantNotice {
  const lines = [
    pairSigningIdentitySentence(record),
    keptPartnerFingerprintSentence(kept),
    ownRelaySentence(record, kept.relayKinds),
    relayRegistrarSentence(record),
    invitationRelaySentence(record),
    relaysLeftOutSentence(record),
    heldSettingsSentence(record),
    settingsLeftOutSentence(dropped.settings ?? []),
    dropped.turnProvider === true ? UNUSED_TURN_PROVIDER_SENTENCE : undefined,
    unreadKeyFileFieldsSentence(dropped.keyFileFields ?? []),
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
