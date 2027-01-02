/**
 * The edit of this party's choices into the working folder's configuration,
 * made in this process with the code `alcove config set` edits the file with
 * (@alcove/party-files): the steps' edits to an opened configuration, an
 * acceptance's choices and corrected SFTP connection on the file
 * `alcove accept` wrote, and a trusted partner certificate's fingerprint.
 * Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "Saving settings to an opened
 * configuration" and "Saving an opened configuration back", and
 * docs/spec/SERVER_JOB_SUBPROCESS.md, "Accept invocation".
 */

import {
  CREDENTIAL_FILE_FIELDS,
  credentialFileReference,
} from "@alcove/printed-run-commands/connectionPathFields";
import {
  camelizeKey,
  snakeizeKey,
  snakeizeKeys,
} from "@alcove/document-schema/camelizeKeys";
import {
  changeOwnSettings,
  ownSetting,
  settingToChange,
  warnOfIdentityChange,
} from "@alcove/party-files/ownSettings";
import { keepsKeyStore, keyStoresLeft } from "@alcove/party-files/settingsEdit";
import {
  messageWithOperatorText,
  operatorUsageError,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { DEFAULT_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";
import { pathToWriteInConfigFile } from "@alcove/party-files/configFilePaths";
import { redactAndFitUnescaped } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { unloadedIdentityReason } from "@alcove/party-files/editWords";

import { CARD_SETTING_KEYS } from "./cardSettings";
import { documentServerIdentity } from "./configLoad";
import { otherSettingRequests } from "./otherSettings";
import { sharedCodeRefusalDetail } from "./consoleRelayRewrite";

import type {
  EditWords,
  UnloadedIdentityKind,
} from "@alcove/party-files/editWords";
import type {
  OwnSettingName,
  OwnSettingRequest,
} from "@alcove/party-files/ownSettings";
import type {
  SettingValue,
  SettingsBefore,
} from "@alcove/party-files/settingsEdit";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { JobConfigurationSettings } from "@alcove/console-job-api/intentSchemas";
import type { JobSftpServerEntry } from "@alcove/console-job-api/sftpConnection";
import type { KeyStoreConfig } from "@alcove/exchange-file/keyStore";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { OtherSettingValues } from "@alcove/console-job-api/otherSettings";
import type { RelayRegistrar } from "@alcove/connection-settings/connection";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import type { TurnEntriesEdit } from "@alcove/party-files/turnEntriesEdit";

/**
 * The settings one edit writes: those a save request carries, the webrtc
 * connection settings only the console states, which an acceptance and a run
 * over the console's pair write, and the partner pin a trust of a refused
 * certificate writes from the value the run recorded. A null value removes
 * the setting.
 */
export interface OwnSettingValues extends JobConfigurationSettings {
  allowedRelays?: ReadonlyArray<string> | null;
  serverSecure?: boolean | null;
  partnerFingerprint?: string;
}

/**
 * Every setting an edit writes and its key in `alcove.yaml`: an allowlist
 * keyed by the request's own field names, so a key written is always one
 * named here and never a client string.
 */
const SETTING_KEYS: {
  readonly [Name in keyof Required<OwnSettingValues>]: OwnSettingName;
} = {
  ...CARD_SETTING_KEYS,
  allowedRelays: "connection.allowed_relays",
  serverSecure: "connection.server.secure",
  partnerFingerprint: "signing.partner_fingerprint",
};

/** The settings `document` states, by the names an edit gives them. */
export function statedSettings(document: ExchangeSpec): OwnSettingValues {
  return Object.fromEntries(
    Object.entries(SETTING_KEYS).flatMap(([field, name]) => {
      const value = name
        .split(".")
        .reduce<unknown>(
          (block, key) =>
            (block as Record<string, unknown> | undefined)?.[camelizeKey(key)],
          document,
        );
      return value === undefined ? [] : [[field, value]];
    }),
  );
}

function request(
  name: OwnSettingName,
  value: SettingValue | undefined,
): OwnSettingRequest {
  return { setting: ownSetting(name), label: name, value };
}

/** What `settings` asks for, in the allowlist's order. */
function settingRequests(settings: OwnSettingValues): Array<OwnSettingRequest> {
  return Object.entries(SETTING_KEYS).flatMap(([field, name]) => {
    const value = settings[field as keyof OwnSettingValues];
    return value === undefined ? [] : [request(name, value ?? undefined)];
  });
}

/** The `connection.server` settings of an sftp file an edit writes, each
 * credential an `@path` reference. A null value removes the setting. */
export type OwnServerSettings = {
  [Name in keyof JobSftpServerEntry]?: JobSftpServerEntry[Name] | null;
};

/** What `server` asks for. A credential's path is written to name the same
 * file from the configuration's folder, as `alcove accept` writes it. */
function serverRequests(
  configPath: string,
  server: OwnServerSettings,
): Array<OwnSettingRequest> {
  return Object.entries(server).map(([field, value]) => {
    const label = `connection.server.${snakeizeKey(field)}`;
    const credentialPath =
      typeof value === "string" &&
      (CREDENTIAL_FILE_FIELDS as ReadonlyArray<string>).includes(field)
        ? credentialFileReference(value)
        : undefined;
    return {
      setting: { keyPath: label.split("."), channels: ["sftp"] },
      label,
      value:
        credentialPath !== undefined
          ? `@${pathToWriteInConfigFile(configPath, label, credentialPath).written}`
          : (value ?? undefined),
    };
  });
}

/**
 * The terms blocks an edit writes: each block given replaces the file's where
 * the two differ once loaded, a null one removes the file's, and an absent
 * one leaves the file's as it is.
 */
export interface OwnTermsBlocks {
  linkageTerms?: LinkageTerms;
  metadata?: Metadata | null;
  standardization?: Standardization | null;
}

/** The relays of a webrtc file an edit changes, an absent part left as the
 * file states it. */
export interface OwnRelayEdit {
  turn?: TurnEntriesEdit;
  websocket?: string | null;
  relayRegistrar?: Partial<RelayRegistrar> | null;
}

/** What `relay` asks for beside its `turn` entries. */
function relayRequests({
  websocket,
  relayRegistrar,
}: OwnRelayEdit): Array<OwnSettingRequest> {
  const asked: Array<[string, string | null | undefined]> = [
    ["connection.websocket_relay", websocket],
    ...(relayRegistrar === null
      ? [["connection.relay_registrar", null] as [string, null]]
      : ([
          ["connection.relay_registrar.url", relayRegistrar?.url],
          [
            "connection.relay_registrar.exchange_id",
            relayRegistrar?.exchangeId,
          ],
        ] as Array<[string, string | undefined]>)),
  ];
  return asked.flatMap(([name, value]) =>
    value === undefined
      ? []
      : [
          {
            setting: settingToChange(name),
            label: name,
            value: value ?? undefined,
          },
        ],
  );
}

/** What one edit writes. */
export interface OwnSettingsEdit {
  settings: OwnSettingValues;
  server?: OwnServerSettings;
  terms?: OwnTermsBlocks;
  /** The absolute path of this party's signing identity file. */
  identityFile?: string;
  /** The settings no card edits, by name ({@link otherSettingRequests}). */
  otherSettings?: OtherSettingValues;
  relay?: OwnRelayEdit;
}

/** Whether `edit` asks for any change at all. */
export function changesAnything({
  settings,
  server = {},
  terms,
  identityFile,
  otherSettings = {},
  relay = {},
}: OwnSettingsEdit): boolean {
  return (
    relay.turn !== undefined ||
    relayRequests(relay).length > 0 ||
    Object.keys(otherSettings).length > 0 ||
    terms !== undefined ||
    identityFile !== undefined ||
    Object.keys(server).length > 0 ||
    settingRequests(settings).length > 0
  );
}

const REPLACE_IDENTITY_STEP =
  "Under Receipts and record keeping, choose another file, or replace this " +
  "one as 'About your signing key' shows. Then try again.";

/** The operator's next step on the console's screens, by why no identity loaded
 * from a signing identity file. */
const UNLOADED_IDENTITY_STEPS: Record<UnloadedIdentityKind, string> = {
  missing:
    "Create or show your fingerprint under Receipts and record keeping, then try again.",
  newer: "Update Alcove, then try again.",
  unmovable: REPLACE_IDENTITY_STEP,
  malformed: REPLACE_IDENTITY_STEP,
  unsignable: REPLACE_IDENTITY_STEP,
  unreadable:
    "Check that it is a file Alcove is allowed to read, then try again.",
};

/** `text` redacted, cut where its escape on the screen would run past the
 * length one fragment is shown at, and not escaped. */
function unescapedFragment(text: string): string {
  return redactAndFitUnescaped(text, DEFAULT_MAX_DISPLAY_LENGTH);
}

/** How a refusal or warning of a console edit names the editor, the
 * operator's next step on its screens, and the paths and names it holds. */
const CONSOLE_EDIT_WORDS: EditWords = {
  editor: "Alcove",
  again: "try again",
  unloadedIdentity: ({ named, read }) => {
    const { kind, reason } = unloadedIdentityReason(read);
    const message = messageWithOperatorText`the signing key file at ${named} ${reason}. Nothing was written. ${UNLOADED_IDENTITY_STEPS[kind]}`;
    return operatorUsageError(message);
  },
  reconcileIdentity:
    "Set 'Your name or agency' to the name the key is bound to, or " +
    "replace the key as 'About your signing key' shows. A new " +
    "key changes your fingerprint, so your partner must pin the new one.",
  rekeyIdentity:
    "Replace the key as 'About your signing key' shows, then have " +
    "every partner pin the new fingerprint.",
  partnerTrusts:
    "trust it on their side, or accept a new invitation you create",
  shownPath: unescapedFragment,
  shownName: unescapedFragment,
};

/** Where the shared secret is once an edit sets, removes, or points
 * `key_store` at another secret, or undefined where it does none of these. The
 * edit moves no secret. */
function keyStoreChangeNotice(
  before: SettingsBefore["keyStores"],
  after: KeyStoreConfig | undefined,
): string | undefined {
  if (keepsKeyStore(before, after)) return undefined;
  if (before.length === 0)
    return (
      "Runs now read the shared secret from the key store that key_store " +
      "names. The secret was not moved: if runs used a key file, it is still " +
      "there. Move it to the key store with 'alcove config move-key'."
    );
  return (
    (after === undefined
      ? "Runs now read the shared secret from the key file"
      : "Runs now read the shared secret from the key store that key_store " +
        "now names") +
    (after !== undefined && before.length > 1
      ? ". The file also named " +
        redactAndFitUnescaped(
          keyStoresLeft(before, after).join(" and "),
          DEFAULT_MAX_DISPLAY_LENGTH,
        ) +
        ", and if the secret was kept there, it is still there. "
      : ". The secret was not moved: it is still in the key store named before. ") +
    "To run with it again, set key_store back."
  );
}

/**
 * How an edit ended: `set` with what it warns of and the identity of the SFTP
 * server the written file names, if any, or `refused` with why. A refused edit
 * leaves the file unchanged, except where flushing its folder failed after the
 * new file was in place. Each text is raw apart from redacted key material: the
 * screen showing it escapes it.
 */
export type OwnSettingsEditResult =
  | { kind: "set"; warnings: Array<string>; serverIdentity?: string }
  | { kind: "refused"; reason: string };

/**
 * Write `edit` into the configuration file at `configPath`. The file is read,
 * checked and replaced without yielding, so no other edit of this process
 * falls between. `beforeRead` runs just before that read, with nothing yielding
 * between them: where it throws, the edit is refused and the file unchanged.
 */
export async function editOwnSettings(
  configPath: string,
  {
    settings,
    server = {},
    terms,
    identityFile,
    otherSettings = {},
    relay = {},
  }: OwnSettingsEdit,
  beforeRead?: () => void,
): Promise<OwnSettingsEditResult> {
  const warnings: Array<string> = [];
  const log = { warn: (message: string) => void warnings.push(message) };
  let serverIdentity: string | undefined;
  try {
    const change = await changeOwnSettings({
      configPath,
      requests: [
        ...settingRequests(settings),
        ...serverRequests(configPath, server),
        ...(identityFile !== undefined
          ? [request("signing.identity_file", identityFile)]
          : []),
        ...otherSettingRequests(configPath, otherSettings),
        ...relayRequests(relay),
      ],
      turn: relay.turn,
      ...(terms !== undefined ? { blocks: termsBlocks(terms) } : {}),
      words: CONSOLE_EDIT_WORDS,
      log,
      beforeRead,
    });
    serverIdentity = documentServerIdentity(change.spec);
    for (const setting of change.unusable)
      log.warn(`No run can use the configuration until you correct ${setting}`);
    const keyStoreNotice = keyStoreChangeNotice(
      change.before.keyStores,
      change.spec.keyStore,
    );
    if (keyStoreNotice !== undefined) log.warn(keyStoreNotice);
    await warnOfIdentityChange(configPath, change, log, CONSOLE_EDIT_WORDS);
  } catch (error) {
    return { kind: "refused", reason: sharedCodeRefusalDetail(error) };
  }
  return {
    kind: "set",
    warnings,
    ...(serverIdentity !== undefined ? { serverIdentity } : {}),
  };
}

/** `terms` as `alcove.yaml` spells them, an absent block left out. */
function termsBlocks(terms: OwnTermsBlocks): Record<string, unknown> {
  // eslint-disable-next-line no-restricted-properties -- a value serialized on this line
  return JSON.parse(JSON.stringify(snakeizeKeys(terms))) as Record<
    string,
    unknown
  >;
}
