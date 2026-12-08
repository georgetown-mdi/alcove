import { FINGERPRINT_REGEX, MAX_TEXT_LENGTH } from "@alcove/core";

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
} from "@jobContract/intentSchemas";
import type { LinkageTerms, OwnColumnSelection } from "@alcove/core";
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
    | "mode"
    | "partnerFingerprint"
    | "retentionDisposition"
    | "maxAgeEnabled"
    | "maxAgeDays"
  >;
}

/**
 * The own settings the drafts state, composed by the same functions a run's
 * intent is, so a draft the open filled in states what the file does. The
 * partner pin is read whatever the mode, so turning signing off keeps it.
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
  const pin = receipts.partnerFingerprint.trim();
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
    partnerFingerprint: pin === "" ? undefined : pin,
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
  const pin = receipts.partnerFingerprint.trim();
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
    (pin !== "" && !FINGERPRINT_REGEX.test(pin)) ||
    note.length > MAX_TEXT_LENGTH ||
    NOTE_CONTROL_CHAR_PATTERN.test(note) ||
    (receipts.maxAgeEnabled &&
      maxAgeDaysError(receipts.maxAgeDays) !== undefined)
  );
}

/**
 * The save body: each setting `current` states differently from `baseline`,
 * what the open or the last save filled in, as its value, or as null where
 * `current` states none. The own-column and matched-key choices are sent only
 * while `termsAsOpened`, since both are narrowed to terms this save does not
 * write.
 */
export function changedOwnSettings(
  baseline: OwnSettings,
  current: OwnSettings,
  { termsAsOpened }: { termsAsOpened: boolean },
): JobConfigurationSettings {
  const changed: Record<string, unknown> = {};
  for (const name of Object.keys(current) as Array<keyof OwnSettings>) {
    if (
      !termsAsOpened &&
      (name === "includeOwnColumns" || name === "includeMatchingKey")
    )
      continue;
    if (current[name] === baseline[name]) continue;
    changed[name] = current[name] ?? null;
  }
  return changed;
}

/**
 * What of `current` a save covers, which the review step compares the steps
 * against to show it saved: all of it while `termsAsOpened`, and otherwise all
 * but the two choices {@link changedOwnSettings} does not send, so a save never
 * shows those as saved.
 */
export function ownSettingsCovered(
  current: OwnSettings,
  { termsAsOpened }: { termsAsOpened: boolean },
): Partial<OwnSettings> {
  if (termsAsOpened) return current;
  const {
    includeOwnColumns: _ownColumns,
    includeMatchingKey: _matchingKey,
    ...covered
  } = current;
  return covered;
}

/** Whether a save of `current` leaves either of the two choices it does not
 * send on the steps only: stated otherwise than `baseline` states it. */
export function ownSettingsChoicesHeldBack(
  baseline: OwnSettings,
  current: OwnSettings,
  { termsAsOpened }: { termsAsOpened: boolean },
): boolean {
  return (
    !termsAsOpened &&
    (current.includeOwnColumns !== baseline.includeOwnColumns ||
      current.includeMatchingKey !== baseline.includeMatchingKey)
  );
}

/** The own settings the file states after a written save of
 * {@link changedOwnSettings}: `current`, with the two choices it did not send
 * kept as `baseline` holds them. */
export function ownSettingsAfterSave(
  baseline: OwnSettings,
  current: OwnSettings,
  { termsAsOpened }: { termsAsOpened: boolean },
): OwnSettings {
  if (termsAsOpened) return current;
  return {
    ...current,
    includeOwnColumns: baseline.includeOwnColumns,
    includeMatchingKey: baseline.includeMatchingKey,
  };
}

/**
 * The settings the authoring steps edit, as the hand-back of an opened
 * configuration states them (`PUT /api/jobs/config`): the same values an
 * invitation minted from these steps would put in a run's configuration, read
 * off the same draft -- the reviewed terms, the column metadata, the cleaning
 * reconciled to those terms, the own-column and matched-key choices narrowed
 * to them, the delimiter, and the receipt card's mode, pin, identity location,
 * and retention note.
 *
 * The receipt mode is sent as the card holds it, `session-derived` included,
 * so a file stating a mode the card offers disabled keeps its block. Pure, so
 * the mapping is tested without the screen.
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
}): JobConfigurationHandBack {
  const { metadata, standardization, includeOwnColumns, includeMatchingKey } =
    editor.draft;
  const pin = receipts.partnerFingerprint.trim();
  const note = receipts.retentionDisposition.trim();
  return {
    linkageTerms: terms,
    metadata,
    standardization: standardizationForTerms(standardization, terms),
    ...ownColumnsField(includeOwnColumns ?? "none", terms),
    ...matchingKeyField(includeMatchingKey, terms),
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
    signing: {
      mode: receipts.mode,
      ...(receipts.mode === "certificate" && pin !== ""
        ? { partnerFingerprint: pin }
        : {}),
      ...(receipts.mode === "certificate" &&
      receipts.identityLocation !== undefined
        ? { identityLocation: receipts.identityLocation }
        : {}),
    },
    ...(note !== "" ? { retentionDisposition: note } : {}),
  };
}
