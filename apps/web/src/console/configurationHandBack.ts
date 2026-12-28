import { MAX_TEXT_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";

import { NOTE_CONTROL_CHAR_PATTERN } from "@alcove/console-job-api/intentSchemas";
import { buildAdvancedInvite } from "@psi/authoring/advancedInviteTerms";
import { matchingKeyField } from "@psi/matchingKeyModel";
import { maxAgeDaysError } from "@psi/tokenMaxAge";
import { ownColumnsField } from "@psi/ownColumnsModel";
import { resolveCsvDelimiter } from "@components/csvDelimiterChoice";

import {
  exchangeFilesOptions,
  exchangeFilesProblems,
} from "@exchange/exchangeFilesModel";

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
} from "@alcove/console-job-api/intentSchemas";
import type {
  Metadata,
  OwnColumnSelection,
} from "@alcove/linkage-terms/metadata";
import type { InviterEditor } from "@psi/inviterEditor";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { OpenedExchangeRun } from "@psi/invitation";
import type { OpenedSftpServerChange } from "@alcove/console-job-api/sftpConnection";
import type { ReceiptsDraft } from "@psi/receiptsModel";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

import type { ConnectionTuningDraft } from "./connectionTuningModel";
import type { ExchangeFilesDraft } from "@exchange/exchangeFilesModel";
import type { LoadedAuthoringState } from "./loadedConfig";

/**
 * This party's own settings as the steps state them for an opened
 * configuration, in the file's units: undefined where the steps state none,
 * so the default applies. Compared, never sent whole.
 */
export type OwnSettings = {
  [Name in keyof Required<JobConfigurationSettings>]:
    NonNullable<JobConfigurationSettings[Name]> | undefined;
};

/** The drafts {@link ownSettings} reads. */
export interface OwnSettingsDrafts {
  /** A webrtc file takes no connection tuning or file handling from the
   * steps. */
  channel: "sftp" | "filedrop" | "webrtc";
  connectionTuning: ConnectionTuningDraft;
  exchangeFiles: ExchangeFilesDraft;
  csvDelimiter: string | undefined;
  /** The own-column choice, narrowed to the terms. */
  includeOwnColumns: OwnColumnSelection | undefined;
  /** The matched-key choice, narrowed to the terms. */
  includeMatchingKey: boolean | undefined;
  /** The columns marked "May be blank", those no key matches on included: a
   * save leaves out no mark the file holds. */
  allowedBlankColumns: Array<string> | undefined;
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
    drafts.channel === "webrtc"
      ? {}
      : (withConnectionTuning(
          exchangeFilesOptions(drafts.exchangeFiles),
          drafts.connectionTuning,
          drafts.channel === "sftp"
            ? SFTP_CONNECTION_TUNING
            : FILEDROP_CONNECTION_TUNING,
        ) ?? {});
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
    writeWithoutRenaming: options.writeWithoutRenaming,
    connectionPerPoll: options.connectionPerPoll,
    ignoreFilesOlderThanMs: options.ignoreFilesOlderThanMs,
    csvDelimiter: drafts.csvDelimiter,
    includeMatchingKey: drafts.includeMatchingKey,
    allowedBlankColumns: drafts.allowedBlankColumns,
    includeOwnColumns: drafts.includeOwnColumns,
    retentionDisposition: note === "" ? undefined : note,
    tokenMaxAgeDays:
      receipts.maxAgeEnabled && typeof receipts.maxAgeDays === "number"
        ? receipts.maxAgeDays
        : undefined,
    signingMode: receipts.mode,
  };
}

/** The own settings an open of a configuration filled in, which the steps are
 * compared against. */
export function openedOwnSettings(loaded: LoadedAuthoringState): OwnSettings {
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
    allowedBlankColumns: loaded.allowedBlankColumns,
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
    exchangeFilesProblems(drafts.exchangeFiles).length > 0 ||
    note.length > MAX_TEXT_LENGTH ||
    NOTE_CONTROL_CHAR_PATTERN.test(note) ||
    (receipts.maxAgeEnabled &&
      maxAgeDaysError(receipts.maxAgeDays) !== undefined)
  );
}

/** Whether two values of one own setting state the same; a list does in any
 * order. */
function sameSetting(one: unknown, other: unknown): boolean {
  if (!Array.isArray(one) || !Array.isArray(other)) return one === other;
  return (
    one.length === other.length && one.every((entry) => other.includes(entry))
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
    if (sameSetting(current[name], baseline[name])) continue;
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
 * The body of a save of an opened sftp or filedrop configuration: the own
 * settings {@link changedOwnSettings} sends, `terms` where the steps changed
 * them, `server` where they changed the SFTP connection, and the receipts card's identity location where it signs with a
 * certificate, which a save of a file naming no identity file writes into it.
 */
export function ownSettingsSave(
  baseline: OwnSettings,
  current: OwnSettings,
  terms: ConfigurationTerms | undefined,
  receipts?: Pick<ReceiptsDraft, "mode" | "identityLocation">,
  server?: OpenedSftpServerChange,
): JobConfigurationSettingsSave {
  return {
    ...changedOwnSettings(baseline, current),
    ...terms,
    ...(server !== undefined ? { server } : {}),
    ...(receipts?.mode === "certificate" &&
    receipts.identityLocation !== undefined
      ? { identityLocation: receipts.identityLocation }
      : {}),
  };
}

/** A hand-back as the steps build it, holding the terms they state. */
export type HandBackWithTerms = JobConfigurationHandBack & {
  linkageTerms: LinkageTerms;
};

/** The own-column and matched-key fields a save states, each absent where the
 * choice is none, off, or not one the terms admit. */
export interface OwnChoiceFields {
  includeOwnColumns?: OwnColumnSelection;
  includeMatchingKey?: true;
}

/**
 * The own-column and matched-key choices a save states, narrowed to the terms
 * the file holds once the save is written: the steps' terms where the save
 * sends them (`sendsTerms`), otherwise the opened file's, which a save that
 * sends none leaves as they are. Undefined where those terms are unknown.
 * Shared by the webrtc and the sftp and filedrop saves.
 */
export function ownChoiceFields({
  draft,
  sendsTerms,
  stepsTerms,
  fileTerms,
}: {
  draft: Pick<
    InviterEditor["draft"],
    "includeOwnColumns" | "includeMatchingKey"
  >;
  sendsTerms: boolean;
  stepsTerms: LinkageTerms | undefined;
  fileTerms: LinkageTerms | undefined;
}): OwnChoiceFields | undefined {
  const terms = sendsTerms ? stepsTerms : fileTerms;
  if (terms === undefined) return undefined;
  return {
    ...ownColumnsField(draft.includeOwnColumns ?? "none", terms),
    ...matchingKeyField(draft.includeMatchingKey, terms),
  };
}

/** The columns `draft` marks "May be blank", as a save states them: every
 * mark, whether or not a key matches on its column. */
function blankColumnsField(
  draft: Pick<InviterEditor["draft"], "allowedBlankColumns">,
): { allowedBlankColumns?: Array<string> } {
  const { allowedBlankColumns } = draft;
  return allowedBlankColumns === undefined ? {} : { allowedBlankColumns };
}

/**
 * `handBack` without its terms blocks: the save a plain Save of an opened
 * webrtc configuration sends, which leaves the file's terms as they are. The
 * two own choices are `ownChoices` where given, narrowed to the terms the file
 * keeps ({@link ownChoiceFields}), and as `handBack` states them otherwise.
 */
export function handBackWithoutTerms(
  handBack: JobConfigurationHandBack,
  ownChoices?: OwnChoiceFields,
): JobConfigurationHandBack {
  const {
    linkageTerms: _linkageTerms,
    metadata: _metadata,
    standardization: _standardization,
    ...own
  } = handBack;
  if (ownChoices === undefined) return own;
  const {
    includeOwnColumns: _includeOwnColumns,
    includeMatchingKey: _includeMatchingKey,
    ...rest
  } = own;
  return { ...rest, ...ownChoices };
}

/**
 * The settings the authoring steps edit, as the hand-back of an opened
 * configuration states them (`PUT /api/jobs/config`): the same values an
 * invitation minted from these steps would put in a run's configuration, read
 * off the same draft -- the reviewed terms, the column metadata, the cleaning
 * reconciled to those terms, the own-column and matched-key choices narrowed
 * to them, the columns that may be blank, the delimiter, and the receipt card's
 * mode, identity location, and retention note.
 *
 * Pure, so the mapping is tested without the screen.
 */
export function configurationHandBack({
  editor,
  terms = buildAdvancedInvite(editor.draft),
  csvDelimiter,
  receipts,
}: {
  /** The session the review step validated. */
  editor: InviterEditor;
  /** The terms blocks to state in place of those the session builds. */
  terms?: ConfigurationTerms;
  csvDelimiter: string | undefined;
  receipts: ReceiptsDraft;
}): HandBackWithTerms {
  const note = receipts.retentionDisposition.trim();
  return {
    ...terms,
    ...ownChoiceFields({
      draft: editor.draft,
      sendsTerms: true,
      stepsTerms: terms.linkageTerms,
      fileTerms: undefined,
    }),
    ...blankColumnsField(editor.draft),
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

/**
 * The run in place of an opened configuration whose terms, column roles and
 * cleaning the steps left as its file states them (`terms`), with the
 * own-column and matched-key choices narrowed to them. `alcove exchange` judges
 * that file, so nothing here is checked against the input's `columns`, and no
 * row is read.
 */
export function openedExchangeRun({
  editor,
  terms,
  columns,
}: {
  editor: InviterEditor;
  terms: ConfigurationTerms;
  columns: Array<string>;
}): OpenedExchangeRun {
  return {
    ...terms,
    ...ownChoiceFields({
      draft: editor.draft,
      sendsTerms: true,
      stepsTerms: terms.linkageTerms,
      fileTerms: undefined,
    }),
    ...blankColumnsField(editor.draft),
    rawRows: [],
    columns,
    continuesOpenedExchange: true,
  };
}
