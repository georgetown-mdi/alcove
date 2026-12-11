import { MAX_TEXT_LENGTH } from "@alcove/core";

import { NOTE_CONTROL_CHAR_PATTERN } from "@jobContract/intentSchemas";
import { matchingKeyField } from "@psi/matchingKeyModel";
import { maxAgeDaysError } from "@psi/tokenMaxAge";
import { ownColumnsField } from "@psi/ownColumnsModel";
import { resolveCsvDelimiter } from "@components/csvDelimiterChoice";
import { standardizationForTerms } from "@psi/authoring/advancedInviteTerms";

import {
  CONFIG_EXCHANGE_FILES,
  exchangeFilesOptions,
  exchangeFilesProblems,
} from "./exchangeFilesModel";
import {
  FILEDROP_CONNECTION_TUNING,
  SFTP_CONNECTION_TUNING,
  connectionTuningProblems,
  withConnectionTuning,
} from "./connectionTuningModel";

import type {
  JobConfigurationHandBack,
  JobConfigurationSettings,
  JobConfigurationSettingsSave,
} from "@jobContract/intentSchemas";
import type {
  LinkageTerms,
  Metadata,
  OwnColumnSelection,
  Standardization,
} from "@alcove/core";
import type { InviterEditor } from "@psi/inviterEditor";
import type { ReceiptsDraft } from "@psi/receiptsModel";

import type { ConnectionTuningDraft } from "./connectionTuningModel";
import type { ExchangeFilesDraft } from "./exchangeFilesModel";
import type { LoadedAuthoringState } from "./loadedConfig";

/**
 * This party's own settings as the steps state them for an sftp or filedrop
 * configuration, in the file's units: undefined where the steps state none,
 * so the default applies. Compared, never sent whole.
 */
export type OwnSettings = {
  [Name in keyof Required<JobConfigurationSettings>]:
    NonNullable<JobConfigurationSettings[Name]> | undefined;
};

/** The drafts {@link ownSettings} reads. */
export interface OwnSettingsDrafts {
  channel: "sftp" | "filedrop";
  connectionTuning: ConnectionTuningDraft;
  exchangeFiles: ExchangeFilesDraft;
  csvDelimiter: string | undefined;
  /** The own-column choice, narrowed to the terms. */
  includeOwnColumns: OwnColumnSelection | undefined;
  /** The matched-key choice, narrowed to the terms. */
  includeMatchingKey: boolean | undefined;
  receipts: Pick<
    ReceiptsDraft,
    "mode" | "retentionDisposition" | "maxAgeEnabled" | "maxAgeDays"
  >;
}

/**
 * The own settings the drafts state, composed by the same functions a run's
 * intent is, so a draft the open filled in states what the file does. No
 * partner pin is among them: the save leaves the file's pin as it is.
 */
export function ownSettings(drafts: OwnSettingsDrafts): OwnSettings {
  const options =
    withConnectionTuning(
      exchangeFilesOptions(drafts.exchangeFiles, CONFIG_EXCHANGE_FILES),
      drafts.connectionTuning,
      drafts.channel === "sftp"
        ? SFTP_CONNECTION_TUNING
        : FILEDROP_CONNECTION_TUNING,
    ) ?? {};
  const { receipts } = drafts;
  const note = receipts.retentionDisposition.trim();
  return {
    pollIntervalMs: options.pollIntervalMs,
    peerTimeoutMs: options.peerTimeoutMs,
    inactivityTimeoutMs: options.inactivityTimeoutMs,
    serverConnectTimeoutMs: options.serverConnectTimeoutMs,
    maxReconnectAttempts: options.maxReconnectAttempts,
    retainFiles: options.retainFiles,
    timestampInFilename: options.timestampInFilename,
    locklessRendezvous: options.locklessRendezvous,
    peerId: options.peerId,
    unexpectedFiles: options.unexpectedFiles,
    writeWithoutRenaming: options.writeWithoutRenaming,
    connectionPerPoll: options.connectionPerPoll,
    ignoreFilesOlderThanMs: options.ignoreFilesOlderThanMs,
    csvDelimiter: drafts.csvDelimiter,
    includeMatchingKey: drafts.includeMatchingKey,
    includeOwnColumns: drafts.includeOwnColumns,
    retentionDisposition: note === "" ? undefined : note,
    tokenMaxAgeDays:
      receipts.maxAgeEnabled && typeof receipts.maxAgeDays === "number"
        ? receipts.maxAgeDays
        : undefined,
    signingMode: receipts.mode,
  };
}

/**
 * The own settings an open of an sftp or filedrop configuration filled in,
 * which a save compares the steps against; undefined for another channel.
 */
export function openedOwnSettings(
  loaded: LoadedAuthoringState,
): OwnSettings | undefined {
  if (loaded.channel !== "sftp" && loaded.channel !== "filedrop")
    return undefined;
  const delimiter = resolveCsvDelimiter(loaded.csvDelimiter);
  return ownSettings({
    channel: loaded.channel,
    connectionTuning: loaded.connectionTuning,
    exchangeFiles: loaded.exchangeFiles,
    csvDelimiter: delimiter.ok ? delimiter.delimiter : undefined,
    includeOwnColumns: ownColumnsField(loaded.ownColumns, loaded.linkageTerms)
      .includeOwnColumns,
    includeMatchingKey: matchingKeyField(
      loaded.matchingKey ? true : undefined,
      loaded.linkageTerms,
    ).includeMatchingKey,
    receipts: loaded.receipts,
  });
}

/**
 * Whether a draft states a value the save would otherwise drop as unset: a
 * field the cards report as a problem. The save waits for the operator to
 * fix it.
 */
export function ownSettingsHeld(drafts: OwnSettingsDrafts): boolean {
  const { receipts } = drafts;
  const note = receipts.retentionDisposition.trim();
  return (
    connectionTuningProblems(
      drafts.connectionTuning,
      drafts.channel === "sftp"
        ? SFTP_CONNECTION_TUNING
        : FILEDROP_CONNECTION_TUNING,
    ).length > 0 ||
    exchangeFilesProblems(drafts.exchangeFiles, CONFIG_EXCHANGE_FILES).length >
      0 ||
    note.length > MAX_TEXT_LENGTH ||
    NOTE_CONTROL_CHAR_PATTERN.test(note) ||
    (receipts.maxAgeEnabled &&
      maxAgeDaysError(receipts.maxAgeDays) !== undefined)
  );
}

/**
 * The own settings a save sends: each setting `current` states differently
 * from `baseline`, what the open or the last save filled in, as its value, or
 * as null where `current` states none.
 */
export function changedOwnSettings(
  baseline: OwnSettings,
  current: OwnSettings,
): JobConfigurationSettings {
  const changed: Record<string, unknown> = {};
  for (const name of Object.keys(current) as Array<keyof OwnSettings>) {
    if (current[name] === baseline[name]) continue;
    changed[name] = current[name] ?? null;
  }
  return changed;
}

/** The terms blocks a save writes, as a run's configuration would state them. */
export interface ConfigurationTerms {
  linkageTerms: LinkageTerms;
  metadata?: Metadata;
  standardization?: Standardization;
}

/**
 * The terms blocks the steps hold, as an invitation minted from them would
 * state them: `terms`, the reviewed terms, with the column metadata and the
 * cleaning reconciled to those terms.
 */
export function configurationTerms({
  editor,
  terms,
}: {
  editor: InviterEditor;
  terms: LinkageTerms;
}): ConfigurationTerms {
  const { metadata, standardization } = editor.draft;
  return {
    linkageTerms: terms,
    metadata,
    standardization: standardizationForTerms(standardization, terms),
  };
}

/**
 * The body of a save of an opened sftp or filedrop configuration: the own
 * settings {@link changedOwnSettings} sends, and `terms` where the steps
 * changed them.
 */
export function ownSettingsSave(
  baseline: OwnSettings,
  current: OwnSettings,
  terms: ConfigurationTerms | undefined,
): JobConfigurationSettingsSave {
  return { ...changedOwnSettings(baseline, current), ...terms };
}

/** A hand-back as the steps build it, holding the terms they state. */
export type HandBackWithTerms = JobConfigurationHandBack & {
  linkageTerms: LinkageTerms;
};

/**
 * `handBack` without its terms blocks: the save a plain Save of an opened
 * webrtc configuration sends, which leaves the file's terms as they are.
 */
export function handBackWithoutTerms(
  handBack: JobConfigurationHandBack,
): JobConfigurationHandBack {
  const {
    linkageTerms: _linkageTerms,
    metadata: _metadata,
    standardization: _standardization,
    ...own
  } = handBack;
  return own;
}

/**
 * The settings the authoring steps edit, as the hand-back of an opened
 * configuration states them (`PUT /api/jobs/config`): the same values an
 * invitation minted from these steps would put in a run's configuration, read
 * off the same draft -- the reviewed terms, the column metadata, the cleaning
 * reconciled to those terms, the own-column and matched-key choices narrowed
 * to them, the delimiter, and the receipt card's mode, identity location, and
 * retention note.
 *
 * The receipt mode is sent as the card holds it, `session-derived` included,
 * so a file stating a mode the card offers disabled keeps it. Pure, so the
 * mapping is tested without the screen.
 */
export function configurationHandBack({
  editor,
  terms,
  csvDelimiter,
  receipts,
}: {
  editor: InviterEditor;
  /** The terms the review step validated, as a mint would embed them. */
  terms: LinkageTerms;
  csvDelimiter: string | undefined;
  receipts: ReceiptsDraft;
}): HandBackWithTerms {
  const { includeOwnColumns, includeMatchingKey } = editor.draft;
  const note = receipts.retentionDisposition.trim();
  return {
    ...configurationTerms({ editor, terms }),
    ...ownColumnsField(includeOwnColumns ?? "none", terms),
    ...matchingKeyField(includeMatchingKey, terms),
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
    signing: {
      mode: receipts.mode,
      ...(receipts.mode === "certificate" &&
      receipts.identityLocation !== undefined
        ? { identityLocation: receipts.identityLocation }
        : {}),
    },
    ...(note !== "" ? { retentionDisposition: note } : {}),
  };
}
