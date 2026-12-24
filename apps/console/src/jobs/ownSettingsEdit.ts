/**
 * The edit of this party's choices into the working folder's configuration,
 * made in this process with the code `alcove config set` edits the file with
 * (@alcove/party-files): the steps' edits to an opened configuration, an
 * acceptance's choices on the file `alcove accept` wrote, a retry's allowed
 * relays, and a trusted partner certificate's fingerprint. Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "Saving settings to an opened
 * configuration" and "Saving an opened configuration back", and
 * docs/spec/SERVER_JOB_SUBPROCESS.md, "Accept invocation".
 */

import {
  changeOwnSettings,
  ownSetting,
  warnOfIdentityChange,
} from "@alcove/party-files/ownSettings";
import {
  joinErrorCauseChain,
  redactPrivateKeyMaterial,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { UsageError } from "@alcove/errors/errors";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import { rawChainLinks } from "./consoleRelayRewrite";

import type {
  OwnSettingName,
  OwnSettingRequest,
} from "@alcove/party-files/ownSettings";
import type { EditWords } from "@alcove/party-files/editWords";
import type { JobConfigurationSettings } from "@alcove/console-job-api/intentSchemas";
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
  serverSecure?: boolean;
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
  unexpectedFiles: "connection.options.unexpected_files",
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
  terms?: OwnTermsBlocks;
  /** The absolute path of this party's signing identity file. */
  identityFile?: string;
}

/** Whether `edit` asks for any change at all. */
export function changesAnything({
  settings,
  terms,
  identityFile,
}: OwnSettingsEdit): boolean {
  return (
    terms !== undefined ||
    identityFile !== undefined ||
    settingRequests(settings).length > 0
  );
}

/** How a refusal or warning of a console edit names the editor and the
 * operator's next step on its screens. */
const CONSOLE_EDIT_WORDS: EditWords = {
  editor: "Alcove",
  again: "save again",
  noIdentityFile: ({ named }) => {
    const message = messageWithOperatorText`no signing identity file is at ${named}, so nothing was written. Create or show your fingerprint under Receipts and record keeping, then save again.`;
    // eslint-disable-next-line no-restricted-syntax -- the text of a message composed here, not a response body
    return keepOperatorSuppliedText(new UsageError(message.text), message);
  },
  partnerTrusts:
    "trust it on their side, or accept a new invitation you create",
};

/**
 * How an edit ended: `set` with what it warns of, or `refused` with why, the
 * file unchanged. Each text is raw apart from redacted key material: the
 * screen showing it escapes it.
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
  { settings, terms, identityFile }: OwnSettingsEdit,
): Promise<OwnSettingsEditResult> {
  const warnings: Array<string> = [];
  const log = { warn: (message: string) => void warnings.push(message) };
  try {
    const change = await changeOwnSettings({
      configPath,
      requests: [
        ...settingRequests(settings),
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
