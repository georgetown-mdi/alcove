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
  IdentityFormatVersionError,
  signingIdentityRefusalReason,
} from "@alcove/party-files/signingIdentityFile";
import {
  camelizeKey,
  snakeizeKey,
  snakeizeKeys,
} from "@alcove/document-schema/camelizeKeys";
import {
  changeOwnSettings,
  ownSetting,
  warnOfIdentityChange,
} from "@alcove/party-files/ownSettings";
import {
  joinErrorCauseChain,
  redactAndFitUnescaped,
  redactPrivateKeyMaterial,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { DEFAULT_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";
import { UsageError } from "@alcove/errors/errors";
import { pathToWriteInConfigFile } from "@alcove/party-files/configFilePaths";

import { rawChainLinks } from "./consoleRelayRewrite";

import type {
  EditWords,
  UnloadedIdentity,
} from "@alcove/party-files/editWords";
import type {
  OwnSettingName,
  OwnSettingRequest,
} from "@alcove/party-files/ownSettings";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { JobConfigurationSettings } from "@alcove/console-job-api/intentSchemas";
import type { JobSftpServerEntry } from "@alcove/console-job-api/sftpConnection";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { SettingValue } from "@alcove/party-files/settingsEdit";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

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
  pollIntervalMs: "connection.options.poll_interval_ms",
  peerTimeoutMs: "connection.options.peer_timeout_ms",
  inactivityTimeoutMs: "connection.options.inactivity_timeout_ms",
  serverConnectTimeoutMs: "connection.options.server_connect_timeout_ms",
  maxReconnectAttempts: "connection.options.max_reconnect_attempts",
  retainFiles: "connection.options.retain_files",
  timestampInFilename: "connection.options.timestamp_in_filename",
  locklessRendezvous: "connection.options.lockless_rendezvous",
  peerId: "connection.options.peer_id",
  writeWithoutRenaming: "connection.options.write_without_renaming",
  connectionPerPoll: "connection.options.connection_per_poll",
  ignoreFilesOlderThanMs: "connection.options.ignore_files_older_than_ms",
  csvDelimiter: "csv_delimiter",
  includeMatchingKey: "include_matching_key",
  includeOwnColumns: "include_own_columns",
  retentionDisposition: "retention_disposition",
  tokenMaxAgeDays: "authentication.token_max_age_days",
  signingMode: "signing.mode",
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

/** What one edit writes. */
export interface OwnSettingsEdit {
  settings: OwnSettingValues;
  server?: OwnServerSettings;
  terms?: OwnTermsBlocks;
  /** The absolute path of this party's signing identity file. */
  identityFile?: string;
}

/** Whether `edit` asks for any change at all. */
export function changesAnything({
  settings,
  server = {},
  terms,
  identityFile,
}: OwnSettingsEdit): boolean {
  return (
    terms !== undefined ||
    identityFile !== undefined ||
    Object.keys(server).length > 0 ||
    settingRequests(settings).length > 0
  );
}

const REPLACE_IDENTITY_STEP =
  "Under Receipts and record keeping, choose another file, or replace this " +
  "one as 'About your signing identity' shows. Then try again.";

/** Why no identity loaded from a signing identity file, as what follows "the
 * signing identity", and the operator's next step on the console's screens. */
function unloadedIdentityWords(read: UnloadedIdentity): {
  reason: string;
  step: string;
} {
  if (read.kind === "missing")
    return {
      reason: "is not there",
      step: "Create or show your fingerprint under Receipts and record keeping, then try again.",
    };
  const { error } = read;
  if (error instanceof IdentityFormatVersionError && error.age === "newer")
    return {
      reason: "was made by a newer version of Alcove",
      step: "Update Alcove, then try again.",
    };
  const reason =
    error instanceof IdentityFormatVersionError
      ? "unmovable"
      : signingIdentityRefusalReason(error);
  switch (reason) {
    case "unmovable":
      return { reason: "is in an older format", step: REPLACE_IDENTITY_STEP };
    case "malformed":
      return {
        reason: "is damaged or is not a signing identity",
        step: REPLACE_IDENTITY_STEP,
      };
    case "unsignable":
      return {
        reason: "holds a key Alcove cannot sign with on this computer",
        step: REPLACE_IDENTITY_STEP,
      };
    case "unreadable":
    case undefined:
      return {
        reason: "cannot be read",
        step: "Check that it is a file Alcove is allowed to read, then try again.",
      };
  }
}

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
    const { reason, step } = unloadedIdentityWords(read);
    const message = messageWithOperatorText`the signing identity file at ${named} ${reason}. Nothing was written. ${step}`;
    // eslint-disable-next-line no-restricted-syntax -- the text of a message composed here, not a response body
    return keepOperatorSuppliedText(new UsageError(message.text), message);
  },
  unloadedReason: (read) => unloadedIdentityWords(read).reason,
  partnerTrusts:
    "trust it on their side, or accept a new invitation you create",
  shownPath: unescapedFragment,
  shownName: unescapedFragment,
};

/**
 * How an edit ended: `set` with what it warns of, or `refused` with why. A
 * refused edit leaves the file unchanged, except where flushing its folder
 * failed after the new file was in place. Each text is raw apart from redacted
 * key material: the screen showing it escapes it.
 */
export type OwnSettingsEditResult =
  | { kind: "set"; warnings: Array<string> }
  | { kind: "refused"; reason: string };

/**
 * Write `edit` into the configuration file at `configPath`. The file is read,
 * checked and replaced without yielding, so no other edit of this process
 * falls between.
 */
export async function editOwnSettings(
  configPath: string,
  { settings, server = {}, terms, identityFile }: OwnSettingsEdit,
): Promise<OwnSettingsEditResult> {
  const warnings: Array<string> = [];
  const log = { warn: (message: string) => void warnings.push(message) };
  try {
    const change = await changeOwnSettings({
      configPath,
      requests: [
        ...settingRequests(settings),
        ...serverRequests(configPath, server),
        ...(identityFile !== undefined
          ? [request("signing.identity_file", identityFile)]
          : []),
      ],
      ...(terms !== undefined ? { blocks: termsBlocks(terms) } : {}),
      words: CONSOLE_EDIT_WORDS,
      log,
    });
    await warnOfIdentityChange(configPath, change, log, CONSOLE_EDIT_WORDS);
  } catch (error) {
    return {
      kind: "refused",
      reason: redactPrivateKeyMaterial(
        joinErrorCauseChain(
          rawChainLinks(
            error instanceof Error ? error : new Error(String(error)),
          ),
        ),
      ),
    };
  }
  return { kind: "set", warnings };
}

/** `terms` as `alcove.yaml` spells them, an absent block left out. */
function termsBlocks(terms: OwnTermsBlocks): Record<string, unknown> {
  // eslint-disable-next-line no-restricted-properties -- a value serialized on this line
  return JSON.parse(JSON.stringify(snakeizeKeys(terms))) as Record<
    string,
    unknown
  >;
}
