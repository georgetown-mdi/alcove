import { useEffect, useId, useMemo, useRef, useState } from "react";

import {
  Alert,
  Button,
  Checkbox,
  Loader,
  TextInput,
  Textarea,
  VisuallyHidden,
} from "@mantine/core";
import { ConfigRowList } from "@components/ConfigRowList";
import { Link } from "@tanstack/react-router";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { alertRoleFor } from "@theme";

import { downloadBlob, triggerBlobDownload } from "@components/blobDownload";
import { BusyButton } from "@components/BusyButton";

import {
  MAX_RECENT_RUNS,
  managedOwnRelayRead,
  managedSftpRunTarget,
  runnableManagedExchange,
} from "@psi/managed/managedExchangeRecord";
import {
  storedWorkingDirectoryUsable,
  workingDirectoryGrantSupported,
} from "@psi/managed/managedWorkingDirectory";
import {
  takesPartnerInvitationInPlace,
  takesPartnerReinvite,
} from "@psi/managed/managedRecordReinvite";

import { AsyncConfirmButton } from "@components/AsyncConfirmButton";
import { CopyableCode } from "@components/CopyableCode";
import { DisclosureSection } from "@components/DisclosureSection";
import { EXCHANGE_ALLOWED_RELAYS_SCOPE } from "@psi/transport/relayRestriction";
import { NamedStepNumberInput } from "@components/NamedStepNumberInput";
import { SpokenAlert } from "@components/SpokenAlert";
import { StatusRegion } from "@components/StatusRegion";
import { isConsoleBuild } from "@utils/clientConfig";
import { isInstalledRuntime } from "@utils/installedRuntime";
import { managedExchangeLapsed } from "@psi/managed/managedExpiry";
import { runListsRelay } from "@psi/transport/runRelayPlan";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";
import { useHashTarget } from "@components/useHashTarget";
import { useSpokenAfterOthers } from "@components/useDeferredAnnouncement";

import { dateTimeLabel } from "@psi/formatting";

import {
  KEYS_DOWNLOAD_CAVEAT,
  KEYS_DOWNLOAD_LABEL,
  RECORD_DOWNLOAD_LABEL,
  RecordPurposeNote,
} from "@exchange/RunSurface";
import { maxAgeCadenceNote } from "@exchange/manageOfferModel";
import styles from "@styles/app.module.css";

import {
  DELIVERY_NOT_RECORDED,
  NO_SCHEDULE_LINE,
  SIDE_LABELS,
  SUCCEEDED_RUNS_DISCLOSURE,
  completedRunRecorded,
  configurationSummary,
  connectionRows,
  defaultRelayRefusalLine,
  heldAppUpdateLine,
  lastRunMayHaveSentPayload,
  linkageTermsRows,
  partnerFingerprintRows,
  partnerNameRow,
  relayRegistrationOffered,
  runHistoryEntries,
  scheduleView,
} from "./managedDetailModel";
import {
  DISCLOSURE_EXPORT_MIME,
  DISCLOSURE_STORED_EXPORT_MIME,
  PARTIAL_DISCLOSURE_LABEL,
  disclosureAccountingCsv,
  disclosureAccountingFileName,
  disclosureEntries,
  mayHaveSentRuns,
  storedDisclosureAccountingDocument,
  storedDisclosureAccountingFileName,
  unfiledDisclosureRows,
  unfiledDisclosureShortfall,
} from "./disclosureAccountingModel";
import {
  MAX_PARTNER_SCHEDULE_TEXT_LENGTH,
  MAX_SCHEDULE_INTERVAL_DAYS,
  MAX_SCHEDULE_WINDOW_HOURS,
  MIN_SCHEDULE_WINDOW_HOURS,
  SECRET_EXPIRES_BEFORE_NEXT_RUN_TITLE,
  SECRET_EXPIRES_BETWEEN_RUNS_TITLE,
  WORKING_FOLDER_UNSUPPORTED_NOTE,
  cadenceAgainstTokenBound,
  defaultScheduleEntryFields,
  nextWindowPastExpiry,
  resolvedFirstWindowLabel,
  scheduleEntryErrors,
  scheduleEntryFieldsFrom,
  scheduleEntryFieldsFromPartnerText,
  scheduleEntryUsable,
  scheduleFormEdit,
  workingFolderGrant,
  workingFolderGrantedNote,
} from "./scheduleEntryModel";

import {
  CLEAR_HELD_FILES_NOTE,
  CLEAR_PARKED_RESULTS_NOTE,
  KEPT_EARLIER_RECORD_LABEL,
  KEPT_TERMS_FILE_LABEL,
  KEPT_TERMS_FILE_NOTE,
  NO_PARKED_RESULTS_NOTE,
  PARKED_RESULTS_RETENTION_NOTE,
  PARKED_RESULTS_SCHEDULE_NOTE,
  PARKED_RESULTS_SCHEDULE_TITLE,
  UNAVAILABLE_PARKED_RESULTS_NOTE,
  UNREADABLE_PARKED_RESULTS_NOTE,
  keptRecordFiles,
  parkedResultsRows,
  projectedResultSizeWarning,
} from "./parkedResultsModel";
import {
  REINVITE_HELD_BY_RUN_TEXT,
  STOP_RUN_AND_REINVITE_LABEL,
} from "./managedRunHolder";
import {
  REPEATED_MISS_TITLE,
  SCHEDULE_NEEDS_SIGN_IN_NOTE,
  UNCHANGED_INPUT_TITLE,
} from "./scheduleSurfacingModel";
import { ManagedRunHolderNote } from "./ManagedRunHolderNote";

import {
  LocalFieldsSaveFoot,
  LocalLabelField,
  MaxAgeFields,
} from "./LocalFieldsControls";
import {
  MANAGED_LABEL_FIELD_ID,
  MANAGED_SCHEDULE_SECTION_ID,
} from "./managedSectionIds";
import {
  OpensSection,
  SettingsSection,
  ShownFailures,
} from "./SettingsSection";
import { CHANGE_TERMS_TITLE } from "./managedTermsUpdateModel";
import { KeepRunningSection } from "./KeepRunningSection";
import { LocalDocumentFields } from "./LocalDocumentFields";
import { ManagedConnectionSettings } from "./ManagedConnectionSettings";
import { ManagedReceiptSetting } from "./ManagedReceiptSetting";
import { ManagedRelayRegistration } from "./ManagedRelayRegistration";
import { ManagedSftpConnectionSettings } from "./ManagedSftpConnectionSettings";
import { ManagedTermsUpdate } from "./ManagedTermsUpdate";
import { PARTNER_REINVITE_TITLE } from "./partnerReinviteModel";
import { PartnerReinvite } from "./PartnerReinvite";
import { showsReceiptSetting } from "./managedReceiptSettingModel";
import { useInputFileModifiedAt } from "./useInputFileModifiedAt";
import { useLocalFieldsDraft } from "./useLocalFieldsDraft";
import { useSeededForm } from "./useSeededForm";

import type {
  ScheduleEntryFields,
  ScheduleFormValues,
  WorkingFolderGrant,
} from "./scheduleEntryModel";
import type { ConfigRow } from "@components/ConfigRowList";
import type { DisclosureAccountingRead } from "@psi/disclosureAccountingStore";
import type { DisclosureFact } from "./disclosureAccountingModel";
import type { FormatMigrationError } from "@alcove/document-schema/formatMigration";
import type { KeptRecordFiles } from "@psi/parkedResults";
import type { ManagedExchangeLocalEditsSource } from "@psi/managed/managedRecordLocalEdits";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedReinviteFailureAlert } from "./managedRunRecoveryModel";
import type { ManagedRunHolder } from "./managedRunHolder";
import type { ManagedRunSurfaceHost } from "./useManagedRunSurface";
import type { ParkedResultsRead } from "@psi/parkedResultsStore";
import type { RecoveredDisclosureAccounting } from "@psi/disclosureAccounting";
import type { UnfiledDisclosureRead } from "@psi/unfiledDisclosureStore";

/**
 * The managed exchange detail sections composed onto the per-partnership home at
 * `/saved/$id` (below the run affordance in {@link ./ManagedRunSurface.tsx}).
 * What the exchange has been doing comes first -- the run schedule with what
 * keeping it running needs, the run history, and the results earlier runs left
 * for this visit -- then the settings: the read-only configuration, the terms
 * update, the relay registration where it applies, and the local-fields editor.
 * The accounting of disclosures closes the page. The settings and the
 * accounting are closed until asked for ({@link SettingsSection}), with every
 * alert inside them shown or opening its section. Derivations and copy come from
 * {@link ./managedDetailModel.ts}, {@link ./parkedResultsModel.ts}, and
 * {@link ./disclosureAccountingModel.ts}.
 *
 * The agreed terms are read-only in {@link ConfigurationView}; the columns this
 * party sends and what it matches on change, and a terms update is made or
 * applied, in {@link ManagedTermsUpdate}. The local fields edit in place
 * without touching the partnership ({@link LocalFieldsEditor}). The accounting
 * is self-attested and links to the verify page; it is never a signed receipt.
 */
export function ManagedExchangeDetail({
  record,
  host,
  sftpSignInSaved,
  sftpBrowserKeySaved,
  runUnderWay,
  accountingRead,
  backupLeftOutAccounting = false,
  unfiledDisclosureRead,
  unrecordedRunFlagged,
  parkedResultsRead,
  holdsFiles = false,
  onReinviteToChangeTerms,
  recordChanged,
  canReinvite,
  onStopRunAndReinvite,
  onRecheckRunLock,
  reinviteFailure,
  shownFailures = [],
}: {
  record: ManagedExchangeRecord;
  /** The run surface's state and commands these sections take unchanged. A run
   * in flight holds the terms re-invite and the relay registration writes,
   * which take the run lock. */
  host: Pick<
    ManagedRunSurfaceHost,
    | "fileUnfiled"
    | "removeMayHaveSentRun"
    | "dropUnrecordedRunFlag"
    | "resetAccounting"
    | "retryAccountingRead"
    | "retryParkedResultsRead"
    | "clearParked"
    | "saveLocalFields"
    | "checkingSftpServerKey"
    | "checkSftpServerKey"
    | "grantWorkingFolder"
    | "stopUsingWorkingFolder"
    | "runInFlight"
    | "runHolder"
    | "runLockRefused"
    | "reinviting"
    | "invitationTaken"
  >;
  /** Whether this browser holds what an SFTP exchange signs in with; absent
   * while that is not known and for any other exchange. */
  sftpSignInSaved?: boolean | undefined;
  /** Whether that is a key made in this browser. */
  sftpBrowserKeySaved?: boolean;
  /** Whether a run started on this page is under way, from the press on. */
  runUnderWay: boolean;
  /** How reading this exchange's accounting of disclosures turned out;
   * `undefined` while the read is in flight. One classified outcome rather than an
   * accounting beside flags, so a failed read can never render as "nothing was
   * disclosed" and a store that did not answer can never render as a value this
   * build refused. */
  accountingRead: DisclosureAccountingRead | undefined;
  /** Whether the stored backup marker says the latest backup does not hold the
   * accounting, which was too large for it. */
  backupLeftOutAccounting?: boolean;
  /** How reading the note of any run whose record never reached the accounting
   * turned out; `undefined` while the read is in flight. Classified like the
   * accounting read: a store that did not answer must not render as "nothing is
   * missing". */
  unfiledDisclosureRead: UnfiledDisclosureRead | undefined;
  /** Whether this browser could store neither a run's record nor the note of it,
   * and flagged the exchange instead (see {@link ../psi/unfiledDisclosureFlag.ts}).
   * The run cannot be recovered, so the section states it and names the run
   * history as the place the run itself is recorded. */
  unrecordedRunFlagged: boolean;
  /** How reading the results a scheduled run left for this visit turned out;
   * `undefined` while the read is in flight. Classified for the same reason the
   * accounting read is: a store that did not answer must not render as "no run
   * left anything here". */
  parkedResultsRead: ParkedResultsRead | undefined;
  /** Whether this window holds a run's file that was not downloaded. */
  holdsFiles?: boolean;
  /** Enter the fast re-invite flow -- refresh the partnership with a new secret on
   * the SAME terms (it does not change them; a terms change is a new exchange). The
   * inviter mints a fresh invitation; the acceptor's affordance names asking the
   * partner instead (the caller routes by {@link canReinvite}). */
  onReinviteToChangeTerms: () => void;
  /** Read the stored exchange again after {@link ManagedTermsUpdate} or
   * {@link ManagedRelayRegistration} wrote it. */
  recordChanged: () => void;
  /** Whether this party can mint a re-invite (inviter-only); drives the terms
   * re-invite affordance's copy. */
  canReinvite: boolean;
  /** Stop this window's run still waiting for its partner, then re-invite. */
  onStopRunAndReinvite: () => void;
  /** Re-read the run lock now. */
  onRecheckRunLock: () => void;
  /** The last re-invite attempt's failure, shown beside the terms button;
   * `undefined` where it did not fail. Shared with the run surface's re-invite
   * state. */
  reinviteFailure: ManagedReinviteFailureAlert | undefined;
  /** The text of each failure the page shows above these sections. */
  shownFailures?: ReadonlyArray<string>;
}) {
  const [notReady, setNotReady] = useState<ReadonlyArray<string>>([]);
  const failures = [
    ...shownFailures,
    ...notReady,
    ...(reinviteFailure === undefined ? [] : [reinviteFailure.message]),
  ];
  const {
    fileUnfiled,
    removeMayHaveSentRun,
    dropUnrecordedRunFlag,
    resetAccounting,
    retryAccountingRead,
    retryParkedResultsRead,
    clearParked,
    saveLocalFields,
    checkingSftpServerKey,
    checkSftpServerKey,
    grantWorkingFolder,
    stopUsingWorkingFolder,
    runInFlight,
    runHolder,
    runLockRefused,
    reinviting,
    invitationTaken,
  } = host;
  // The last run's own declared counts are what a projection of the next run's
  // result size is drawn from, and they are kept beside what that run left. The
  // notice they raise is shown once, in the run schedule section. The size
  // bound only binds an unattended run, so it is withheld once the schedule is
  // off.
  const scheduled = record.schedule !== undefined;
  const parked =
    parkedResultsRead?.kind === "parked"
      ? parkedResultsRead.results
      : undefined;
  const resultSizeWarning = scheduled
    ? projectedResultSizeWarning(
        parked,
        record.workingDirectoryHandle !== undefined &&
          storedWorkingDirectoryUsable(record.workingDirectoryHandle),
      )
    : undefined;
  const relayRegistrationShown = useMemo(
    () => relayRegistrationOffered(record),
    [record],
  );
  return (
    <ShownFailures.Provider value={failures}>
      <RunSchedule
        record={record}
        resultSizeWarning={resultSizeWarning}
        onSave={saveLocalFields}
      />
      {scheduled && !isConsoleBuild() && (
        <KeepRunningSection
          record={record}
          sftpSignInSaved={sftpSignInSaved}
          onNotReady={setNotReady}
        />
      )}
      <RunHistory record={record} />
      <ParkedResultsView
        read={parkedResultsRead}
        onRetryRead={retryParkedResultsRead}
        onClear={clearParked}
        holdsFiles={holdsFiles}
      />
      <ConfigurationView
        record={record}
        accountingRead={accountingRead}
        onReinviteToChangeTerms={onReinviteToChangeTerms}
        canReinvite={canReinvite}
        runInFlight={runInFlight}
        runHolder={runHolder}
        onStopRunAndReinvite={onStopRunAndReinvite}
        reinviting={reinviting}
        reinviteFailure={reinviteFailure}
      />
      {takesPartnerReinvite(record) && (
        <PartnerReinvite
          record={record}
          runInFlight={runInFlight}
          runHolder={runHolder}
          onRunLockRefused={runLockRefused}
          onRecheckRunLock={onRecheckRunLock}
          onChanged={() => {
            invitationTaken();
            recordChanged();
          }}
        />
      )}
      {runnableManagedExchange(record) && (
        <ManagedTermsUpdate record={record} onChanged={recordChanged} />
      )}
      {runnableManagedExchange(record) &&
        !isConsoleBuild() &&
        record.exchangeFile.connection.channel === "webrtc" && (
          <ManagedConnectionSettings record={record} onSave={saveLocalFields} />
        )}
      {!isConsoleBuild() && managedSftpRunTarget(record) !== undefined && (
        <ManagedSftpConnectionSettings
          record={record}
          signInSaved={sftpSignInSaved === true}
          browserKeySaved={sftpBrowserKeySaved === true}
          checkingKey={checkingSftpServerKey}
          runUnderWay={runUnderWay}
          onSave={saveLocalFields}
          onCheckServerKey={checkSftpServerKey}
        />
      )}
      {showsReceiptSetting(record) && (
        <ManagedReceiptSetting record={record} onSave={saveLocalFields} />
      )}
      {runnableManagedExchange(record) && relayRegistrationShown && (
        <ManagedRelayRegistration
          record={record}
          runInFlight={runInFlight}
          runHolder={runHolder}
          onRunLockRefused={runLockRefused}
          onRecheckRunLock={onRecheckRunLock}
          onChanged={recordChanged}
        />
      )}
      <LocalFieldsEditor
        record={record}
        onSave={saveLocalFields}
        onGrantWorkingFolder={grantWorkingFolder}
        onStopUsingWorkingFolder={stopUsingWorkingFolder}
      />
      <DisclosureAccountingView
        read={accountingRead}
        leftOutOfBackup={backupLeftOutAccounting}
        unfiledRead={unfiledDisclosureRead}
        unrecordedRunFlagged={unrecordedRunFlagged}
        completedRunOnRecord={completedRunRecorded(record)}
        lastRunMayHaveSent={lastRunMayHaveSentPayload(record)}
        onFileUnfiled={fileUnfiled}
        runInFlight={runInFlight}
        onRemoveMayHaveSent={removeMayHaveSentRun}
        onUnrecordedRunFlagShown={dropUnrecordedRunFlag}
        onReset={resetAccounting}
        onRetryRead={retryAccountingRead}
      />
    </ShownFailures.Provider>
  );
}

/**
 * The read-only configuration view: this party's side, the channel and partner
 * endpoint, and the agreed linkage terms, as the persisted exchange-file
 * document states them (see docs/spec/MANAGED_EXCHANGE_RECORD.md, the
 * `exchangeFile` row). The columns this party sends and what is matched on
 * change in place, in {@link ManagedTermsUpdate}; the identifier column does
 * not, and changing it is a new exchange. The re-invite affordance refreshes the
 * partnership with a new secret on the SAME terms: the inviter mints a fresh
 * invitation; the acceptor is told the terms cannot change by re-invite, and
 * that other terms mean a new exchange from the partner. It is withheld while a
 * run holds the exchange, since the mint takes the run lock
 * ({@link ./managedRunHolder.ts} holds that copy).
 */
function ConfigurationView({
  record,
  accountingRead,
  onReinviteToChangeTerms,
  canReinvite,
  runInFlight,
  runHolder,
  onStopRunAndReinvite,
  reinviting,
  reinviteFailure,
}: {
  record: ManagedExchangeRecord;
  accountingRead: DisclosureAccountingRead | undefined;
  onReinviteToChangeTerms: () => void;
  canReinvite: boolean;
  runInFlight: boolean;
  runHolder: ManagedRunHolder | undefined;
  onStopRunAndReinvite: () => void;
  reinviting: boolean;
  reinviteFailure: ManagedReinviteFailureAlert | undefined;
}) {
  return (
    <div className={styles.callout}>
      <SettingsSection
        title="Configuration"
        summary={configurationSummary(record.exchangeFile)}
      >
        <ConfigRowList
          rows={[
            ...(record.side !== undefined
              ? [
                  {
                    label: "Your side",
                    value: sanitizeForDisplay(SIDE_LABELS[record.side]),
                  },
                ]
              : []),
            ...connectionRows(record.exchangeFile),
            partnerNameRow(accountingRead),
            ...partnerFingerprintRows(record.exchangeFile),
            ...linkageTermsRows(record.exchangeFile),
          ]}
        />
        <p className={`${styles.small} ${styles.sub}`}>
          Re-inviting gives the exchange a new secret on the same terms. What
          you can change is under {CHANGE_TERMS_TITLE} below; for anything else,
          set up a <Link to="/exchange">new exchange</Link>.
        </p>
        {canReinvite ? (
          <>
            <p className={styles.small}>
              {record.exchangeFile.connection.channel === "sftp"
                ? "The new invitation names this exchange's SFTP server and relay."
                : "The new invitation names this exchange's coordination server."}
            </p>
            <BusyButton
              variant="default"
              onClick={onReinviteToChangeTerms}
              busy={reinviting}
              disabled={runInFlight}
            >
              Re-invite with the same terms
            </BusyButton>
            <ManagedRunHolderNote
              holder={runHolder}
              text={REINVITE_HELD_BY_RUN_TEXT}
              stopLabel={STOP_RUN_AND_REINVITE_LABEL}
              busy={reinviting}
              onStop={onStopRunAndReinvite}
            />
          </>
        ) : takesPartnerReinvite(record) ? (
          <p className={styles.small}>
            Only your partner can re-invite, and only on the same terms. Paste
            their invitation, or open the file they sent, under{" "}
            {PARTNER_REINVITE_TITLE} below.
          </p>
        ) : takesPartnerInvitationInPlace(record) ? (
          <p className={styles.small}>
            Only your partner can re-invite, and only on the same terms. Open
            their invitation in this browser, and the page offers to use it for
            this exchange.
          </p>
        ) : (
          <p className={styles.small}>
            Only your partner can re-invite, and only on the same terms. What
            you can change is under {CHANGE_TERMS_TITLE} below; for anything
            else, your partner sets up a new exchange and sends you its
            invitation.
          </p>
        )}
      </SettingsSection>
      {canReinvite && reinviteFailure !== undefined && (
        <SpokenAlert color="error" title={reinviteFailure.title} mt="sm">
          {reinviteFailure.message}
        </SpokenAlert>
      )}
    </div>
  );
}

/**
 * The local-fields editor: the label, the max-token-age policy, the working
 * folder, and the document's own-columns choice, separator,
 * retention note, and allowed relays ({@link LocalDocumentFields}) edit in
 * place, without touching
 * the partnership (see docs/spec/MANAGED_EXCHANGE_RECORD.md -- none of them is
 * a terms change or a credential). Editing the max-age policy
 * re-derives `expires` conservatively at the store boundary (an edit never
 * extends the stored credential's life without a rotation); this form only
 * collects the policy, not the derivation.
 *
 * A bound shorter than the stored schedule's cadence lapses the secret between
 * runs, which is said beside the bound as it is typed
 * ({@link cadenceAgainstTokenBound}). Once it is saved,
 * {@link SavedScheduleExpiryWarning} says it.
 *
 * The working folder is offered here ({@link WorkingFolderGrantField}), schedule
 * or no schedule, since every run reads its input from it. It takes effect on
 * its own gesture rather than on a save.
 */
function LocalFieldsEditor({
  record,
  onSave,
  onGrantWorkingFolder,
  onStopUsingWorkingFolder,
}: {
  record: ManagedExchangeRecord;
  onSave: (
    edits: ManagedExchangeLocalEditsSource,
  ) => Promise<ManagedExchangeRecord>;
  onGrantWorkingFolder: () => Promise<void>;
  onStopUsingWorkingFolder: () => Promise<void>;
}) {
  const connection = record.exchangeFile.connection;
  const draft = useLocalFieldsDraft(
    record,
    record.ownRelay?.provider !== undefined ||
      runListsRelay(
        connection.channel === "webrtc"
          ? connection.invitationRelay
          : undefined,
        {
          readOwn: () => managedOwnRelayRead(record),
          switchedOn: () => record.defaultRelayOn === true,
        },
      ),
  );
  const { edits, tokenMaxAgeDays, canSave, submit } = draft;
  const cadenceNote = maxAgeCadenceNote(tokenMaxAgeDays);
  const cadenceProblem =
    record.schedule !== undefined && tokenMaxAgeDays !== record.tokenMaxAgeDays
      ? cadenceAgainstTokenBound(record.schedule.intervalDays, tokenMaxAgeDays)
      : undefined;
  const grant = workingFolderGrant(
    record.workingDirectoryHandle,
    storedWorkingDirectoryUsable(record.workingDirectoryHandle),
    workingDirectoryGrantSupported(),
  );
  const folder = useWorkingFolderChange();
  const [labelLinked] = useState(
    () => window.location.hash === `#${MANAGED_LABEL_FIELD_ID}`,
  );

  return (
    <div className={styles.callout}>
      <SettingsSection
        title="Local settings"
        failureNames={["Local settings", "local settings"]}
        summary={folderSummary(grant)}
        opens={labelLinked}
        notices={<FolderChangeFailure failed={folder.failed} grant={grant} />}
      >
        <p className={styles.small}>
          These settings live only in this browser and edit in place, without
          re-inviting your partner or changing the agreed terms.
        </p>
        <LocalLabelField draft={draft} />
        <WorkingFolderGrantField
          grant={grant}
          busy={folder.busy}
          onGrant={() => folder.change("grant", onGrantWorkingFolder)}
          onStopUsing={() =>
            folder.change("stop-using", onStopUsingWorkingFolder)
          }
        />
        <MaxAgeFields draft={draft} />
        {cadenceNote !== undefined && (
          <p className={`${styles.small} ${styles.sub}`}>{cadenceNote}</p>
        )}
        {cadenceProblem !== undefined && (
          <Alert
            color="warn"
            title={SECRET_EXPIRES_BETWEEN_RUNS_TITLE}
            mt="sm"
            mb="sm"
          >
            {cadenceProblem}
            <OpensSection />
          </Alert>
        )}
        <p className={`${styles.small} ${styles.sub}`}>
          Shortening it applies now. Turning it off or a longer limit applies
          from the next run.
        </p>
        {record.expires === undefined && (
          <p className={`${styles.small} ${styles.sub}`}>
            The shared secret does not expire.
          </p>
        )}
        <LocalDocumentFields
          draft={draft}
          allowedRelaysScope={EXCHANGE_ALLOWED_RELAYS_SCOPE}
        />
        <LocalFieldsSaveFoot
          draft={draft}
          canSave={canSave}
          savedText="Settings saved."
          onSave={() => {
            if (canSave) submit(() => onSave(edits));
          }}
        />
      </SettingsSection>
    </div>
  );
}

/**
 * The schedule's own form, closed until asked for: whether the exchange runs on
 * a schedule, and its cadence. Turning one on says where a scheduled run's
 * files go when the folder cannot take them, which the section goes on saying
 * once it is saved. A typed cadence that outlasts the saved max-age policy is
 * said inside the form; {@link SavedScheduleExpiryWarning} says it of the saved
 * one.
 */
function ScheduleEditor({
  record,
  opens,
  onSave,
}: {
  record: ManagedExchangeRecord;
  /** Whether an alert above asks for the form. */
  opens: boolean;
  onSave: (
    edits: ManagedExchangeLocalEditsSource,
  ) => Promise<ManagedExchangeRecord>;
}) {
  const [defaultCadence] = useState(() =>
    defaultScheduleEntryFields(Date.now()),
  );
  // Shows a stored schedule as the cadence the operator agreed on their own
  // clock rather than the UTC instant it was resolved to.
  const scheduleForm = useSeededForm(
    record.schedule,
    (stored): ScheduleFormValues => ({
      ...(stored !== undefined
        ? scheduleEntryFieldsFrom(stored)
        : defaultCadence),
      enabled: stored !== undefined,
    }),
  );
  const schedule = scheduleForm.values;
  // The suspected-compromise answer turns the stored schedule off while this
  // form is open; a cadence left typed would show a schedule the save does
  // not turn on again.
  const scheduleGone =
    scheduleForm.seed !== undefined && record.schedule === undefined;
  const discardSchedule = scheduleForm.discard;
  useEffect(() => {
    if (scheduleGone) discardSchedule();
  }, [scheduleGone, discardSchedule]);
  const scheduleErrors = schedule.enabled
    ? scheduleEntryErrors(schedule, scheduleForm.seed)
    : {};
  const typedCadenceProblem =
    schedule.enabled && schedule.intervalDays !== record.schedule?.intervalDays
      ? cadenceAgainstTokenBound(schedule.intervalDays, record.tokenMaxAgeDays)
      : undefined;
  const [save, setSave] = useState<"saving" | "saved" | "failed">();
  // The title of the notice the tick shows, which a schedule already stored
  // has on the page.
  const spokenNotice = useSpokenAfterOthers(
    schedule.enabled && record.schedule === undefined
      ? PARKED_RESULTS_SCHEDULE_TITLE
      : "",
  );

  function editSchedule(fields: Partial<ScheduleFormValues>) {
    scheduleForm.edit(fields);
    setSave(undefined);
  }

  function saveSchedule() {
    const now = Date.now();
    setSave("saving");
    void scheduleForm
      .save(async () => {
        const stored = await onSave((current) => {
          const edit = scheduleFormEdit(
            schedule,
            scheduleForm.seed,
            current.schedule,
            now,
          );
          return edit === undefined ? {} : { schedule: edit };
        });
        return stored.schedule;
      })
      .then(
        () => setSave("saved"),
        () => setSave("failed"),
      );
  }

  return (
    <SettingsSection
      title="Run schedule"
      label={
        record.schedule === undefined
          ? "Set up a schedule"
          : "Change the schedule"
      }
      headingOrder={3}
      opens={opens}
    >
      <Checkbox
        label="Run this exchange on an agreed schedule"
        description="Enter the cadence and window you agreed on with your partner. It is never sent anywhere."
        checked={schedule.enabled}
        onChange={(event) =>
          editSchedule({ enabled: event.currentTarget.checked })
        }
        mt="sm"
      />
      {schedule.enabled && (
        <ScheduleEntryFieldset
          fields={schedule}
          errors={scheduleErrors}
          onEdit={editSchedule}
        />
      )}
      {typedCadenceProblem !== undefined && (
        <Alert
          color="warn"
          title={SECRET_EXPIRES_BETWEEN_RUNS_TITLE}
          mt="sm"
          mb="sm"
        >
          {typedCadenceProblem}
          <OpensSection />
        </Alert>
      )}
      {schedule.enabled && managedSftpRunTarget(record) !== undefined && (
        <p className={styles.small}>{SCHEDULE_NEEDS_SIGN_IN_NOTE}</p>
      )}
      <VisuallyHidden role="status">{spokenNotice}</VisuallyHidden>
      {schedule.enabled && record.schedule === undefined && (
        <ScheduledFilesKeptNote />
      )}
      <LocalFieldsSaveFoot
        draft={{
          saving: save === "saving",
          saved: save === "saved",
          failed: save === "failed",
        }}
        canSave={
          save !== "saving" &&
          (!schedule.enabled ||
            scheduleEntryUsable(schedule, scheduleForm.seed))
        }
        savedText="Schedule saved."
        saveLabel="Save schedule"
        onSave={saveSchedule}
      />
    </SettingsSection>
  );
}

/**
 * That the saved schedule leaves the shared secret to expire before a run
 * renews it: its cadence against the saved max-age policy, or else its next
 * window against the expiry. It is outside the schedule's form, so it shows
 * while the form is closed, and reads nothing typed there.
 */
function SavedScheduleExpiryWarning({
  record,
  upcoming,
}: {
  record: ManagedExchangeRecord;
  /** The next window the section shows; absent while one is open. */
  upcoming: { opensAt: string; opensAtMs: number } | undefined;
}) {
  if (record.schedule === undefined) return null;
  const cadenceProblem = cadenceAgainstTokenBound(
    record.schedule.intervalDays,
    record.tokenMaxAgeDays,
  );
  const problem =
    cadenceProblem ??
    nextWindowPastExpiry(record.expires, upcoming, Date.now());
  if (problem === undefined) return null;
  return (
    <Alert
      color="warn"
      title={
        cadenceProblem !== undefined
          ? SECRET_EXPIRES_BETWEEN_RUNS_TITLE
          : SECRET_EXPIRES_BEFORE_NEXT_RUN_TITLE
      }
      mt="sm"
      mb="sm"
    >
      {problem}
    </Alert>
  );
}

/** Where a scheduled run's files go when the folder cannot take them. */
function ScheduledFilesKeptNote() {
  return (
    <Alert
      color="info"
      role="presentation"
      title={PARKED_RESULTS_SCHEDULE_TITLE}
      mt="sm"
      mb="sm"
    >
      {PARKED_RESULTS_SCHEDULE_NOTE}
    </Alert>
  );
}

/**
 * The cadence fields of {@link ScheduleEditor}, shown once the operator opts
 * the exchange into a schedule. The entered wall-clock time is echoed back as
 * the instant it resolves to: a time the operator's zone skips or repeats
 * across a daylight-saving transition names a different instant than the wall
 * clock reads, and the instant is what both runners meet at (see
 * {@link ./scheduleEntryModel.ts}).
 *
 * The date and time are native inputs rather than a date picker: the value is a
 * cadence agreed on with a partner and read off a message, and typing it back is
 * the shortest path from that message to the field. Where the message is the
 * partner's own copy of the schedule, pasting it fills every field at once; a
 * text that is not one is refused at the paste field and the fields keep what
 * they held.
 */
function ScheduleEntryFieldset({
  fields,
  errors,
  onEdit,
}: {
  fields: ScheduleEntryFields;
  errors: ReturnType<typeof scheduleEntryErrors>;
  onEdit: (edits: Partial<ScheduleEntryFields>) => void;
}) {
  const resolved = resolvedFirstWindowLabel(fields);
  // NumberInput rounds what it displays and clamps an out-of-range value to
  // bounds on blur when decimals are off; on a stored width finer than whole
  // hours or below the entry floor (an import, a hand-edited record), a bare
  // focus and blur would silently write that rounded, clamped number into the
  // save. Decimals are opened exactly where the stored value needs them and
  // the clamp is off entirely; scheduleEntryErrors still enforces the bounds
  // at the field.
  const widthNeedsDecimals = !Number.isInteger(fields.windowHours);
  const [partnerText, setPartnerText] = useState("");
  useAppShellUpdateHold(partnerText !== "", "edits");
  const [partnerTextError, setPartnerTextError] = useState<string | undefined>(
    undefined,
  );
  const [filledFromPartner, setFilledFromPartner] = useState(false);

  function fillFromPartnerText() {
    const fill = scheduleEntryFieldsFromPartnerText(partnerText);
    if (fill.kind === "refused") {
      setPartnerTextError(fill.message);
      setFilledFromPartner(false);
      return;
    }
    onEdit(fill.fields);
    setPartnerText("");
    setPartnerTextError(undefined);
    setFilledFromPartner(true);
  }

  return (
    <>
      <Textarea
        label="Your partner's schedule"
        description='Paste the schedule your partner copied from "Copy this schedule for your partner" in this app to fill in the fields below on your own clock.'
        autosize
        minRows={2}
        maxRows={8}
        value={partnerText}
        error={partnerTextError}
        errorProps={{ role: "alert" }}
        onChange={(event) => {
          // Held one past the bound, so the fill still sees an over-long paste
          // and refuses it rather than reading a truncated one.
          setPartnerText(
            event.currentTarget.value.slice(
              0,
              MAX_PARTNER_SCHEDULE_TEXT_LENGTH + 1,
            ),
          );
          setPartnerTextError(undefined);
          setFilledFromPartner(false);
        }}
        mt="xs"
      />
      <BusyButton
        variant="default"
        mt="xs"
        disabled={partnerText.trim() === ""}
        onClick={fillFromPartnerText}
      >
        Fill in from this schedule
      </BusyButton>
      <StatusRegion>
        {filledFromPartner && (
          <p className={`${styles.small} ${styles.statusLineOk}`}>
            Filled in from your partner&apos;s schedule. Check the fields below,
            then save.
          </p>
        )}
      </StatusRegion>
      <TextInput
        label="First agreed run window (date)"
        description="The date, on your own calendar, of the first window you and your partner agreed on."
        type="date"
        value={fields.firstWindowDate}
        error={errors.firstWindowDate}
        onChange={(event) =>
          onEdit({ firstWindowDate: event.currentTarget.value })
        }
        mt="xs"
      />
      <TextInput
        label="Time the window opens"
        description="On your own clock. It is stored as the exact moment it names, so the window does not move when the clocks change."
        type="time"
        value={fields.firstWindowTime}
        error={errors.firstWindowTime}
        onChange={(event) =>
          onEdit({ firstWindowTime: event.currentTarget.value })
        }
        mt="xs"
      />
      <NamedStepNumberInput
        label="A window opens every (days)"
        stepUnit="day"
        fieldName="window interval"
        value={fields.intervalDays}
        min={1}
        max={MAX_SCHEDULE_INTERVAL_DAYS}
        step={1}
        allowDecimal={false}
        error={errors.intervalDays}
        onChange={(value) => onEdit({ intervalDays: value })}
        mt="xs"
      />
      <NamedStepNumberInput
        label="Each window stays open (hours)"
        stepUnit="hour"
        fieldName="window length"
        description="Both of you must be running during the same window; a wider window allows for clock differences."
        value={fields.windowHours}
        min={MIN_SCHEDULE_WINDOW_HOURS}
        max={MAX_SCHEDULE_WINDOW_HOURS}
        step={1}
        allowDecimal={widthNeedsDecimals}
        clampBehavior="none"
        error={errors.windowHours}
        onChange={(value) => onEdit({ windowHours: value })}
        mt="xs"
      />
      {resolved !== undefined && (
        <p className={`${styles.small} ${styles.sub}`}>
          The first window opens {resolved}. Check it matches what you agreed;
          later windows are counted from it.
        </p>
      )}
    </>
  );
}

/**
 * The working-folder grant: the one folder each run reads its input from, by its
 * one conventioned name, and a run with nobody present writes its results into.
 *
 * The grant is taken HERE rather than when the run happens, because the browser
 * hands a site a folder only under the operator's own gesture and a scheduled run
 * has nobody to make one. The click therefore reaches the picker with no awaited
 * work in front of it.
 *
 * A browser that cannot grant a folder says so rather than offering a control
 * that would fail. With no folder chosen, the page's folder prompt
 * (`WorkingFolderPrompt`) states what the folder is for and its reach, so
 * this field adds only its button; once one is chosen, it states what runs do
 * there.
 */
function WorkingFolderGrantField({
  grant,
  busy,
  onGrant,
  onStopUsing,
}: {
  grant: WorkingFolderGrant;
  busy: boolean;
  onGrant: () => void;
  onStopUsing: () => void;
}) {
  if (grant.kind === "unsupported")
    return (
      <p className={`${styles.small} ${styles.sub}`}>
        {WORKING_FOLDER_UNSUPPORTED_NOTE}
      </p>
    );
  return (
    <div className={styles.callout}>
      <h3 className={styles.eyebrow}>Folder</h3>
      {/* A live region mounted before a folder is chosen, here or in the
          page's folder prompt, so the choice is announced. */}
      <div role="status">
        {grant.kind === "granted" && (
          <p className={`${styles.small} ${styles.sub}`}>
            {workingFolderGrantedNote(grant.name)}
          </p>
        )}
      </div>
      <BusyButton variant="default" busy={busy} onClick={onGrant}>
        {grant.kind === "granted"
          ? "Choose a different folder"
          : "Choose folder"}
      </BusyButton>
      {grant.kind === "granted" && (
        <BusyButton
          variant="subtle"
          mt="xs"
          disabled={busy}
          onClick={onStopUsing}
        >
          Stop using this folder
        </BusyButton>
      )}
    </div>
  );
}

type WorkingFolderChange = "grant" | "stop-using";

/** A change of the working folder under way, and the last one that failed. */
function useWorkingFolderChange() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<WorkingFolderChange>();

  function change(which: WorkingFolderChange, action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setFailed(undefined);
    void action()
      .catch(() => setFailed(which))
      .finally(() => setBusy(false));
  }
  return { busy, failed, change };
}

/** That the last change of the working folder did not take. */
function FolderChangeFailure({
  failed,
  grant,
}: {
  failed: WorkingFolderChange | undefined;
  grant: WorkingFolderGrant;
}) {
  // A failed grant leaves runs on the folder they had; with none, a run with
  // nobody present cannot happen until one is chosen.
  const grantFailedColor = grant.kind === "granted" ? "info" : "warn";
  if (failed === undefined) return null;
  return failed === "grant" ? (
    <Alert
      color={grantFailedColor}
      role={alertRoleFor(grantFailedColor)}
      title="That folder was not set"
      mt="sm"
      mb="sm"
    >
      Nothing changed: runs keep using whatever they used before. Try choosing
      the folder again.
    </Alert>
  ) : (
    <Alert color="warn" title="That folder was not removed" mt="sm" mb="sm">
      Nothing changed: runs keep using this folder. Try stopping again.
    </Alert>
  );
}

/** The working folder, beside the title of the closed local settings. */
function folderSummary(grant: WorkingFolderGrant) {
  if (grant.kind === "unsupported") return undefined;
  if (grant.kind !== "granted") return "No folder chosen";
  return <span className={styles.wrapLongText}>Folder: {grant.name}</span>;
}

/**
 * The run schedule: the agreed cadence, where the recurrence stands
 * at this render, and the states this runtime owes the operator accurately
 * around it -- whether an unattended run happens here at all, that a browser
 * holding no working folder cannot meet a window with nobody present, that the
 * input file in that folder has not changed since the last successful run,
 * once misses have accumulated, the coordination prompt, and where a folder
 * is granted, that a run's result could exceed what this browser keeps.
 *
 * A record with no agreed schedule is attended-only, and this says so above the
 * form that sets one up ({@link ScheduleEditor}). Its input file is not read.
 *
 * The instant is read at render (`Date.now()`) rather than held in state: this
 * section reads where the recurrence stands when the operator opened it, and a
 * window that opens or closes while they sit on the page is the next visit's
 * reading, not a ticking one. The runtime reading beside it is read the same
 * way and cannot change while the page is open (see {@link isInstalledRuntime}).
 * The input file's own instant is the one reading that cannot be taken at render
 * -- the platform read is asynchronous -- so it arrives a beat later and the
 * note it feeds appears with it.
 */
function RunSchedule({
  record,
  resultSizeWarning,
  onSave,
}: {
  record: ManagedExchangeRecord;
  /** What a further run on the terms the last one declared projects for the size
   * of its result, where that is more than this browser keeps and a folder is
   * granted; absent otherwise (see {@link ./parkedResultsModel.ts}). */
  resultSizeWarning: string | undefined;
  onSave: (
    edits: ManagedExchangeLocalEditsSource,
  ) => Promise<ManagedExchangeRecord>;
}) {
  const inputModifiedAtMs = useInputFileModifiedAt(
    record.schedule !== undefined ? record.workingDirectoryHandle : undefined,
  );
  const view = scheduleView(
    record,
    storedWorkingDirectoryUsable(record.workingDirectoryHandle),
    isInstalledRuntime(),
    Date.now(),
    inputModifiedAtMs,
  );
  const sectionRef = useHashTarget<HTMLDivElement>(MANAGED_SCHEDULE_SECTION_ID);
  return (
    <div
      className={styles.callout}
      id={MANAGED_SCHEDULE_SECTION_ID}
      tabIndex={-1}
      ref={sectionRef}
    >
      <h2 className={styles.eyebrow}>Run schedule</h2>
      {view === undefined ? (
        <p className={styles.small}>{NO_SCHEDULE_LINE}</p>
      ) : (
        <>
          <p className={styles.calloutLead}>{view.dueLine}</p>
          <p className={styles.small}>{view.cadence}</p>
          {view.coordination !== undefined && (
            <Alert color="warn" title={REPEATED_MISS_TITLE} mt="sm" mb="sm">
              {view.coordination.prompt}
            </Alert>
          )}
          {view.unchangedInputNote !== undefined && (
            <Alert color="warn" title={UNCHANGED_INPUT_TITLE} mt="sm" mb="sm">
              {view.unchangedInputNote}
            </Alert>
          )}
          {resultSizeWarning !== undefined && (
            <Alert
              color="info"
              title="A result on these terms could exceed what this browser keeps"
              mt="sm"
              mb="sm"
            >
              {resultSizeWarning}
            </Alert>
          )}
          <p className={`${styles.small} ${styles.sub}`}>
            {view.attendanceNote}
          </p>
          {view.inputReselectionNote !== undefined && (
            <p className={`${styles.small} ${styles.sub}`}>
              {view.inputReselectionNote}
            </p>
          )}
        </>
      )}
      {record.expires !== undefined && (
        <p className={`${styles.small} ${styles.sub}`}>
          {managedExchangeLapsed(record, Date.now())
            ? `The shared secret expired ${dateTimeLabel(new Date(record.expires))}.`
            : `The shared secret expires ${dateTimeLabel(new Date(record.expires))} unless the exchange runs first.`}
        </p>
      )}
      {view !== undefined && <ScheduledFilesKeptNote />}
      <ScheduleEditor
        record={record}
        opens={view?.coordination !== undefined}
        onSave={onSave}
      />
      <SavedScheduleExpiryWarning record={record} upcoming={view?.upcoming} />
      {view !== undefined && (
        <>
          <h3 className={styles.eyebrow}>
            Copy this schedule for your partner
          </h3>
          <p className={`${styles.small} ${styles.sub}`}>
            Send this to your partner so both sides open the same windows. It
            holds no secret and no invitation.
          </p>
          <CopyableCode
            code={view.partnerText}
            ariaLabel="schedule for your partner"
          />
        </>
      )}
    </div>
  );
}

/**
 * The run history: what each of the runs the record keeps DID, newest first,
 * whether or not it completed, with the failure kind it recorded (see
 * docs/spec/MANAGED_EXCHANGE_RECORD.md, the `recentRuns` row). The disclosure
 * filing it points to is {@link ../psi/managed/managedRunDriver.ts}'s; a run
 * that stopped before disclosing never enters the accounting. A
 * saved-but-never-run exchange renders the plain empty state.
 */
function RunHistory({ record }: { record: ManagedExchangeRecord }) {
  const entries = runHistoryEntries(record);
  const heldUpdate = heldAppUpdateLine(record);
  const relayRefusal = defaultRelayRefusalLine(record);
  return (
    <div className={styles.callout}>
      <h2 className={styles.eyebrow}>Run history</h2>
      {heldUpdate !== undefined && (
        <p className={`${styles.small} ${styles.sub}`}>{heldUpdate}</p>
      )}
      {relayRefusal !== undefined && (
        <p className={`${styles.small} ${styles.sub}`}>{relayRefusal}</p>
      )}
      {entries.length === 0 ? (
        <p className={styles.small}>
          No run since you saved it. Runs appear here when they end.
        </p>
      ) : (
        <>
          <p className={`${styles.small} ${styles.sub}`}>
            Up to {MAX_RECENT_RUNS} runs, newest first.
          </p>
          {entries.some((entry) => entry.disclosure === undefined) && (
            <p className={styles.small}>{SUCCEEDED_RUNS_DISCLOSURE}</p>
          )}
          <ol aria-label="Recent runs" className={styles.runHistoryList}>
            {entries.map((entry, index) => (
              <li key={`${String(index)}-${entry.at}`} className={styles.dlRow}>
                <p className={styles.dlLabel}>
                  {entry.outcome}
                  {entry.failure !== undefined
                    ? `: ${entry.failure}`
                    : ""} - {entry.when}
                </p>
                {entry.failureDetail !== undefined && (
                  <p className={styles.dlNote}>{entry.failureDetail}</p>
                )}
                {entry.matched !== undefined && <p>{entry.matched}</p>}
                {entry.disclosure !== undefined && <p>{entry.disclosure}</p>}
                {entry.healNote !== undefined && (
                  <p className={styles.dlNote}>{entry.healNote}</p>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

/**
 * The results a run nobody was present for left behind, and the one section that
 * collects them. A scheduled run builds the same results file an attended run
 * does, with nobody there to take it, so it keeps the file in this browser and
 * this section hands it over at the next visit.
 *
 * It renders under the detail sections of the exchange's page.
 *
 * Every state a read can be in renders as itself: a store that did not answer
 * says so, a stored value this build cannot read says so, and only a read that
 * found nothing says nothing is here. A run this browser refused to store the
 * results of renders as its own row, so the operator meets the state rather than
 * a gap.
 *
 * It renders nothing where the read FOUND nothing, or is still in flight on a
 * first visit, so a visit never flashes the loading state only to collapse once
 * the read lands on nothing. Once the section has shown something real, it holds
 * its ground rather than vanishing under a retry the operator just asked for.
 */
export function ParkedResultsView({
  read,
  onRetryRead,
  onClear,
  holdsFiles = false,
}: {
  read: ParkedResultsRead | undefined;
  onRetryRead: () => void;
  /** Remove everything this exchange's runs left here. Rejects on a
   * store failure, which the confirm shows while staying open. */
  onClear: () => Promise<void>;
  /** Whether this window holds a file the clear would drop undownloaded. */
  holdsFiles?: boolean;
}) {
  const rows = read?.kind === "parked" ? parkedResultsRows(read.results) : [];
  const shownBefore = useRef(false);
  const emptyForNow = read === undefined || read.kind === "none";
  if (emptyForNow && !shownBefore.current) return null;
  shownBefore.current = true;
  const keptRecords = rows.flatMap((row) => keptRecordFiles(row.entry) ?? []);
  return (
    <div className={styles.callout}>
      <h2 className={styles.eyebrow}>Results from earlier runs</h2>
      {/* Not shown for a value this build cannot read: the retention it states
          is the one that does not apply to such a value, and the statement
          below says so. */}
      {read?.kind !== "unreadable" && (
        <p className={styles.small}>{PARKED_RESULTS_RETENTION_NOTE}</p>
      )}
      {read === undefined ? (
        <>
          <Loader size="sm" />
          <p className={styles.small}>
            Reading what this browser kept for you.
          </p>
        </>
      ) : read.kind === "unavailable" ? (
        <Alert
          color="info"
          title="Whether anything is kept here could not be read right now"
          mt="sm"
        >
          <p>{UNAVAILABLE_PARKED_RESULTS_NOTE}</p>
          <BusyButton variant="default" mt="sm" onClick={onRetryRead}>
            Try reading them again
          </BusyButton>
        </Alert>
      ) : read.kind === "unreadable" ? (
        <Alert color="warn" title="These results cannot be read" mt="sm">
          {UNREADABLE_PARKED_RESULTS_NOTE}
        </Alert>
      ) : rows.length === 0 ? (
        <p className={`${styles.small} ${styles.sub}`}>
          {NO_PARKED_RESULTS_NOTE}
        </p>
      ) : (
        rows.map((row) => {
          const parked = row.entry.kind === "results" ? row.entry : undefined;
          const recordFiles = keptRecordFiles(row.entry);
          const receipt =
            "receipt" in row.entry && row.entry.receipt?.kind === "kept"
              ? row.entry.receipt
              : undefined;
          return (
            <div key={row.runAt} className={styles.dlRow}>
              <p className={styles.dlLabel}>{row.when}</p>
              <p>{row.summary}</p>
              {parked !== undefined && (
                <Button
                  variant="light"
                  mt="xs"
                  onClick={() => downloadBlob(parked.fileName, parked.csv)}
                >
                  Download result
                </Button>
              )}
              {recordFiles !== undefined && (
                <KeptRecordDownloads files={recordFiles} />
              )}
              {receipt !== undefined && (
                <Button
                  variant="light"
                  mt="xs"
                  onClick={() =>
                    downloadBlob(receipt.fileName, receipt.receipt)
                  }
                >
                  Download signed receipt
                </Button>
              )}
              <p className={`${styles.dlNote} ${styles.small} ${styles.sub}`}>
                {parked !== undefined ||
                recordFiles !== undefined ||
                receipt !== undefined
                  ? `Kept until ${row.until}.`
                  : `Recorded here until ${row.until}.`}
              </p>
            </div>
          );
        })
      )}
      {keptRecords.length > 0 && (
        <RecordPurposeNote
          describeContents={keptRecords.some(
            (files) => files.terms === undefined,
          )}
        />
      )}
      {keptRecords.some((files) => files.terms !== undefined) && (
        <p className={styles.small}>{KEPT_TERMS_FILE_NOTE}</p>
      )}
      {/* Offered for anything this exchange has here, including a value this
          build cannot read -- the delete needs no parse, and it is the only way
          out of that state short of removing the exchange. Withheld only where
          the read found nothing to clear or did not reach the store, which a
          clear could not speak for either. */}
      {(read?.kind === "parked" || read?.kind === "unreadable") && (
        <ClearParkedResultsControl onClear={onClear} holdsFiles={holdsFiles} />
      )}
    </div>
  );
}

/** The files of a run's record kept in this browser, under the labels a
 * completed run offers them by. */
function KeptRecordDownloads({ files }: { files: KeptRecordFiles }) {
  return [
    {
      label:
        files.terms === undefined
          ? RECORD_DOWNLOAD_LABEL
          : KEPT_EARLIER_RECORD_LABEL,
      file: files.record,
    },
    {
      label: `${KEYS_DOWNLOAD_LABEL} (${KEYS_DOWNLOAD_CAVEAT})`,
      file: files.keys,
    },
    ...(files.terms === undefined
      ? []
      : [{ label: KEPT_TERMS_FILE_LABEL, file: files.terms }]),
  ].map(({ label, file }) => (
    <Button
      key={file.fileName}
      className={styles.wrapLabel}
      variant="light"
      mt="xs"
      onClick={() =>
        triggerBlobDownload(file.fileName, file.content, "application/json")
      }
    >
      {label}
    </Button>
  ));
}

/**
 * The control that removes what this exchange's runs left in this
 * browser, now rather than at the retention: the rows, the notes of results
 * written to the granted folder, and the states recorded where results were not
 * kept, in one step.
 *
 * Behind a confirm, because the rows are the run's own result and this browser
 * holds no second copy of them. A rejected clear keeps the confirm open with the
 * failure beside it, so nothing reads as a delete that did not happen.
 */
export function ClearParkedResultsControl({
  onClear,
  holdsFiles,
}: {
  onClear: () => Promise<void>;
  /** Whether this window holds a file the clear would drop undownloaded. */
  holdsFiles: boolean;
}) {
  return (
    <AsyncConfirmButton
      triggerLabel="Clear what is kept here"
      title="Clear what is kept here"
      confirmLabel="Clear these results"
      failureTitle="Nothing was cleared"
      failureText="What is kept here was not removed. Nothing changed; try again."
      onConfirm={onClear}
      placeTrigger={(trigger) => (
        <div
          className={`${styles.savedRowActions} ${styles.savedRowActionsBelow}`}
        >
          {trigger}
        </div>
      )}
    >
      <p>{CLEAR_PARKED_RESULTS_NOTE}</p>
      {holdsFiles && <p>{CLEAR_HELD_FILES_NOTE}</p>}
      <p className={`${styles.small} ${styles.sub}`}>
        Download anything you still want first.
      </p>
    </AsyncConfirmButton>
  );
}

/** One disclosure fact as a configuration row, rendered in the same voice as
 * the agreed terms above it: its values when it has any, its named empty state
 * when it does not. */
function factRow(fact: DisclosureFact): ConfigRow {
  return fact.values.length > 0
    ? {
        label: fact.label,
        values: fact.values,
        ...(fact.note !== undefined ? { note: fact.note } : {}),
      }
    : { label: fact.label, muted: fact.muted };
}

/**
 * The accounting of disclosures: one entry per run that sent this party's
 * payload, each read off that run's own self-attested exchange record (see
 * docs/spec/EXCHANGE_RECORD.md), plus the CSV a compliance reader is handed.
 * Entries are the records themselves, not a summary beside them, so this view
 * holds no facts of its own that could drift from the underlying record.
 *
 * A run that stopped after sending files an entry too, and the record's own
 * outcome is what marks it: the collapsed row states it beside the instant, so
 * an accounting drawn from the list does not take an unconfirmed send for a
 * delivered one. Either kind of run raises a notice when its filing fails, which
 * is what keeps the intro's own promise from overstating what is here
 * ({@link ../psi/managed/managedRunDriver.ts}).
 *
 * A failed read renders as its own state, never as an empty accounting -- an
 * empty accounting is a claim ("nothing was disclosed") this view must not
 * make on a read it could not perform. The read's own classification picks
 * which state ({@link UnreadableAccountingRecovery},
 * {@link StalePageAccountingNotice}, {@link UnavailableAccountingNotice}).
 * All three replace the CSV export and the footer's offer of it, since none
 * can speak for entries this read did not obtain.
 *
 * A run that disclosed and whose record never reached the accounting is stated
 * above the entries ({@link UnfiledDisclosureNotice}), and the number of such
 * runs qualifies the count of entries, so neither a list of entries nor an empty
 * state reads as a complete account of what this exchange disclosed.
 *
 * Each entry starts collapsed behind its date and partner, keeping a long
 * history scannable.
 *
 * A read still IN FLIGHT is its own state: an absent classification is not
 * the `"none"` one, so the empty accounting must not stand in for it. It has
 * no affordance either -- the recovery arms belong to a read that reached a
 * verdict.
 *
 * Every count and empty state here speaks for THIS browser's copy: a backup
 * restores the accounting as of when it was made, or without it where that was
 * too large for the file, and the command line's files hold none, so an
 * unqualified "nothing was disclosed" on an imported exchange would be treated
 * as the partnership's whole history.
 */
function DisclosureAccountingView({
  read,
  leftOutOfBackup,
  unfiledRead,
  unrecordedRunFlagged,
  completedRunOnRecord,
  lastRunMayHaveSent,
  onFileUnfiled,
  runInFlight,
  onRemoveMayHaveSent,
  onUnrecordedRunFlagShown,
  onReset,
  onRetryRead,
}: {
  read: DisclosureAccountingRead | undefined;
  /** Whether the latest backup does not hold this accounting, which was too large
   * for it. */
  leftOutOfBackup: boolean;
  /** How reading the note of the runs this accounting is short turned out (see
   * {@link UnfiledDisclosureNotice}). */
  unfiledRead: UnfiledDisclosureRead | undefined;
  /** Whether a run of this exchange is flagged as one this browser could not
   * record at all (see {@link UnfiledDisclosureNotice}). */
  unrecordedRunFlagged: boolean;
  /** Whether the record beside this accounting remembers a completed run,
   * which an empty accounting must reflect accurately (see
   * {@link EmptyAccountingNotice}). */
  completedRunOnRecord: boolean;
  /** Whether the record's retained run leaves open that this party's payload was
   * sent, which the empty accounting must not deny (see
   * {@link EmptyAccountingNotice}). */
  lastRunMayHaveSent: boolean;
  onFileUnfiled: () => Promise<void>;
  /** Whether a run of this exchange is under way in any window or tab, which
   * withholds removing a run that may have sent. */
  runInFlight: boolean;
  onRemoveMayHaveSent: (at: string) => Promise<boolean>;
  /** Fired where the flag's alert renders, which is what drops the flag (see
   * {@link UnrecordedRunAlert}). */
  onUnrecordedRunFlagShown: () => void;
  onReset: () => Promise<void>;
  onRetryRead: () => void;
}) {
  const [openedNonce, setOpenedNonce] = useState<string>();
  const [removedAnnouncement, setRemovedAnnouncement] = useState("");
  const headingRef = useRef<HTMLHeadingElement>(null);
  // The pressed button goes with its row, so focus moves to the section's
  // heading unless the operator has since moved on.
  async function removeMayHaveSent(
    { at, when }: { at: string; when: string },
    button: HTMLElement,
  ): Promise<void> {
    setRemovedAnnouncement("");
    if (!(await onRemoveMayHaveSent(at))) return;
    setRemovedAnnouncement(`Removed the run of ${when} from the warning.`);
    const focused = document.activeElement;
    if (focused === button || focused === document.body)
      headingRef.current?.focus();
  }
  // Entries come only from the validated accounting, so the stored form the
  // recovery hands back as a file has no path into anything rendered here.
  const accounting = read?.kind === "accounting" ? read.accounting : undefined;
  const entries = useMemo(
    () => (accounting === undefined ? [] : disclosureEntries(accounting)),
    [accounting],
  );
  const emptyAccounting =
    (read?.kind === "accounting" || read?.kind === "none") &&
    entries.length === 0;
  const partialCount = entries.filter((entry) => entry.partial).length;
  // How many runs the accounting is short, which qualifies the count of entries
  // below: a count of what is here reads as a count of what was disclosed unless
  // what is missing is stated beside it.
  const unfiledCount =
    unfiledRead?.kind === "unfiled"
      ? unfiledDisclosureRows(unfiledRead.disclosures).length
      : 0;
  const count =
    (entries.length === 1
      ? "1 disclosure recorded in this browser."
      : `${entries.length} disclosures recorded in this browser.`) +
    (partialCount === 0
      ? ""
      : partialCount === 1
        ? " 1 of them stopped before the run finished."
        : ` ${partialCount} of them stopped before the run finished.`) +
    (unfiledCount === 0 ? "" : ` ${unfiledDisclosureShortfall(unfiledCount)}`);
  const exportCsv = () => {
    if (accounting === undefined) return;
    triggerBlobDownload(
      disclosureAccountingFileName(new Date()),
      disclosureAccountingCsv(accounting),
      DISCLOSURE_EXPORT_MIME,
    );
  };
  return (
    <div className={styles.callout}>
      <SettingsSection
        title="Accounting of disclosures"
        failureNames={[
          "Accounting of disclosures",
          "accounting of disclosures",
        ]}
        headingRef={headingRef}
        summary={
          read === undefined
            ? "Reading"
            : accounting === undefined && read.kind !== "none"
              ? "Could not be read"
              : entries.length === 0
                ? "Nothing recorded in this browser"
                : count
        }
        notices={
          <>
            <VisuallyHidden role="status" aria-live="polite" aria-atomic="true">
              {removedAnnouncement}
            </VisuallyHidden>
            <UnfiledDisclosureNotice
              read={unfiledRead}
              flagged={unrecordedRunFlagged}
              onFile={onFileUnfiled}
              runInFlight={runInFlight}
              onRemoveMayHaveSent={removeMayHaveSent}
              onFlagShown={onUnrecordedRunFlagShown}
            />
            {read?.kind === "unavailable" && (
              <UnavailableAccountingNotice onRetryRead={onRetryRead} />
            )}
            {read?.kind === "stale-page" && (
              <StalePageAccountingNotice stored={read.stored} />
            )}
            {read?.kind === "unreadable" && (
              <UnreadableAccountingRecovery
                stored={read.stored}
                migrationFailure={read.migrationFailure}
                fromEarlierRelease={read.fromEarlierRelease === true}
                onReset={onReset}
              />
            )}
            {emptyAccounting && (
              <EmptyAccountingNotice
                completedRunOnRecord={completedRunOnRecord}
                lastRunMayHaveSent={lastRunMayHaveSent}
              />
            )}
          </>
        }
      >
        <p className={styles.small}>
          Each run that sent your columns files a record here, even if it
          failed. A run cut off, as by a closed tab, may leave none. Records are
          unsigned and cannot prove to anyone else what was sent.
        </p>
        {read === undefined && (
          <>
            <Loader size="sm" />
            <p className={styles.small}>
              Reading this browser&apos;s copy of the accounting.
            </p>
          </>
        )}
        {emptyAccounting && !completedRunOnRecord && !lastRunMayHaveSent && (
          <p className={styles.small}>
            No run has filed a disclosure here yet. An exchange imported from
            the command line&apos;s files, or from a backup made by an earlier
            version of this app, does not bring its earlier accounting.
          </p>
        )}
        {entries.length > 0 && (
          <>
            <p className={`${styles.small} ${styles.sub}`}>{count}</p>
            {entries.map((entry) => (
              <DisclosureSection
                key={entry.bindingNonce}
                label={
                  entry.partial
                    ? `${entry.when} - ${PARTIAL_DISCLOSURE_LABEL}`
                    : entry.when
                }
                summary={entry.partner}
                open={openedNonce === entry.bindingNonce}
                onToggle={(open) =>
                  setOpenedNonce(open ? entry.bindingNonce : undefined)
                }
                headingOrder={3}
              >
                <ConfigRowList rows={entry.facts.map(factRow)} />
              </DisclosureSection>
            ))}
            <Button variant="default" onClick={exportCsv} mt="sm">
              Export this accounting (CSV)
            </Button>
          </>
        )}
        <p className={`${styles.small} ${styles.sub}`}>
          Kept in this browser until you remove the exchange.{" "}
          {leftOutOfBackup
            ? "The latest backup does not contain the accounting of disclosures, which was too large for a backup file."
            : "Each backup file contains a copy as of when it was made."}{" "}
          {entries.length > 0 &&
            (leftOutOfBackup
              ? "To keep a copy, export it as CSV. "
              : "Export it to keep a copy. ")}
          To check a saved run record, open the{" "}
          <Link to="/verify">verify page</Link>.
        </p>
      </SettingsSection>
    </div>
  );
}

/**
 * What this accounting owes and does not hold: the runs that disclosed and whose
 * records never reached it.
 *
 * It renders above the entries, in every state of the accounting's own read: the
 * shortfall is a fact about this exchange rather than about the accounting's
 * readability, and an accounting that reads perfectly is exactly where a missing
 * run would otherwise pass unseen. The run that hit it raised a notice at the
 * time, which needed somebody present; this is what the next visit reads (see
 * {@link ../psi/unfiledDisclosure.ts}).
 *
 * Each state offers only what it supports. A run whose record was retained can
 * be filed, and the control says so. A run that cannot be filed is told plainly
 * rather than given a control that would do nothing, and its note says which of
 * the two states it is in -- no record was built, or one is stored that this
 * build cannot read -- since the second still holds bytes. A note this build
 * cannot read states that a run is missing without naming it, since the fact and
 * the record are separate things at rest. A flagged run -- the one this
 * browser could store nothing about -- names the two places the run may still be
 * stated, since neither is certain to name it. A run that may have sent is stated
 * apart from all of them, and never as one that disclosed
 * ({@link MayHaveSentAlert}).
 *
 * Nothing is offered for a read that never reached the store: it is the
 * accounting's own storage, whose read states that condition and offers the
 * retry that re-reads both.
 */
function UnfiledDisclosureNotice({
  read,
  flagged,
  onFile,
  runInFlight,
  onRemoveMayHaveSent,
  onFlagShown,
}: {
  read: UnfiledDisclosureRead | undefined;
  flagged: boolean;
  onFile: () => Promise<void>;
  runInFlight: boolean;
  onRemoveMayHaveSent: RemoveMayHaveSent;
  onFlagShown: () => void;
}) {
  const rows =
    read?.kind === "unfiled" ? unfiledDisclosureRows(read.disclosures) : [];
  const fileable = rows.filter((row) => row.fileable).length;
  const mayHaveSent =
    read?.kind === "unfiled" ? mayHaveSentRuns(read.disclosures) : [];
  return (
    <>
      {flagged && <UnrecordedRunAlert onShown={onFlagShown} />}
      {mayHaveSent.length > 0 && (
        <MayHaveSentAlert
          runs={mayHaveSent}
          runInFlight={runInFlight}
          onRemove={onRemoveMayHaveSent}
        />
      )}
      {read?.kind === "unreadable" && (
        <Alert
          color="warn"
          title="A run's record may be missing from this accounting"
          mt="sm"
        >
          <p>
            A run of this exchange disclosed your columns, or may have, and its
            record may not have been saved, so the accounting below may be
            missing at least one entry.
          </p>
          {read.migrationFailure !== undefined && (
            <p>{sanitizeErrorForDisplay(read.migrationFailure)}</p>
          )}
        </Alert>
      )}
      {read?.kind === "stale-page" && (
        <Alert
          color="warn"
          title="A run's record may be missing from this accounting"
          mt="sm"
        >
          <p>
            A run of this exchange disclosed your columns, or may have, and its
            record may not have been saved, so the accounting below may be
            missing at least one entry. Reload this page to see which run (a run
            under way ends).
          </p>
        </Alert>
      )}
      {read?.kind === "unavailable" && (
        <p className={`${styles.small} ${styles.sub}`}>
          Whether any run&apos;s record is missing from this accounting could
          not be read from this browser&apos;s storage.
        </p>
      )}
      {rows.length > 0 && (
        <Alert
          color="warn"
          title={
            rows.length === 1
              ? "A run's record is missing from this accounting"
              : "Some runs' records are missing from this accounting"
          }
          mt="sm"
        >
          <p>
            Each run below disclosed your columns, and its record is missing
            from the accounting and any export of it.
          </p>
          {rows.map((row) => (
            <div key={row.key} className={styles.dlRow}>
              <p className={styles.dlLabel}>{row.when}</p>
              {row.partner !== undefined && <p>{row.partner}</p>}
              <p className={`${styles.dlNote} ${styles.small} ${styles.sub}`}>
                {row.note}
              </p>
            </div>
          ))}
          {fileable > 0 && (
            <FileUnfiledDisclosuresControl count={fileable} onFile={onFile} />
          )}
        </Alert>
      )}
    </>
  );
}

/** Remove the entry of one run that may have sent, on the press of `button`. */
type RemoveMayHaveSent = (
  run: { at: string; when: string },
  button: HTMLElement,
) => Promise<void>;

/**
 * The runs whose note that they may have sent still stands, each by the time it
 * was about to send: a run that did not finish, one that could not clear its
 * note, and one still going in another tab. A run's record can be in the
 * accounting all the same, so the copy does not say there is none. Each has a
 * button that removes its entry once the operator has checked it, disabled
 * while a run of the exchange is under way.
 */
function MayHaveSentAlert({
  runs,
  runInFlight,
  onRemove,
}: {
  runs: ReadonlyArray<{ at: string; when: string }>;
  runInFlight: boolean;
  onRemove: RemoveMayHaveSent;
}) {
  const [removeFailed, setRemoveFailed] = useState(false);
  // A second press during the write would meet the first one's lock and read
  // as a run under way. Disabling the button instead would drop its focus.
  const removing = useRef(false);
  const idPrefix = useId();

  function remove(
    run: { at: string; when: string },
    button: HTMLElement,
  ): void {
    if (removing.current) return;
    removing.current = true;
    setRemoveFailed(false);
    void onRemove(run, button)
      .catch(() => setRemoveFailed(true))
      .finally(() => {
        removing.current = false;
      });
  }

  return (
    <Alert
      color="warn"
      title={
        runs.length === 1
          ? "A run may have sent your columns"
          : "Some runs may have sent your columns"
      }
      mt="sm"
    >
      <p>
        The accounting below may have no entry for{" "}
        {runs.length === 1 ? "this run" : "these runs"}. Some, all, or none of
        your data may have reached your partner.
      </p>
      {runs.map((run) => (
        <div key={run.at} className={styles.dlRow}>
          <p id={`${idPrefix}-${run.at}`} className={styles.dlLabel}>
            {run.when}
          </p>
          <Button
            variant="default"
            aria-describedby={`${idPrefix}-${run.at}`}
            disabled={runInFlight}
            onClick={(event) => remove(run, event.currentTarget)}
          >
            Remove from this warning
          </Button>
        </div>
      ))}
      <p>
        If a run of this exchange is still going, it saves its record when it
        ends. If not, and you keep an account of disclosures, check that it has{" "}
        {runs.length === 1 ? "this run" : "these runs"}. Your partner can tell
        you whether they received anything. You can run this exchange again.
        {!runInFlight &&
          " Once you have checked a run, you can remove it from this warning."}
      </p>
      {runInFlight && (
        <p className={styles.small}>
          A run of this exchange is under way. You can remove a run from this
          warning once it ends.
        </p>
      )}
      {removeFailed && !runInFlight && (
        <p className={styles.small}>
          Could not remove the run from this warning. It is still listed. Reload
          this page and try again.
        </p>
      )}
    </Alert>
  );
}

/**
 * The flag's own alert: a run this browser could store nothing about, named by
 * the exchange alone.
 *
 * It reports that it has been shown, which is what drops the flag. The fact has
 * no detail to come back to, so an operator who has read it once is not shown it
 * again; a visit that renders this nowhere leaves the flag standing, since the
 * flag is then still the only trace of that run.
 */
function UnrecordedRunAlert({ onShown }: { onShown: () => void }) {
  useEffect(() => {
    onShown();
  }, [onShown]);
  return (
    <Alert
      color="warn"
      title="At least one run of this exchange could not be recorded"
      mt="sm"
    >
      <p>
        A run of this exchange disclosed your columns, and this browser could
        not store its record, so the accounting below has no entry for it.
        Record the disclosure in your own compliance material. If this browser
        is low on storage, free space so the next run can store its record.
      </p>
    </Alert>
  );
}

/**
 * The control that adds the retained records to the accounting. No confirm: it
 * files an entry for a disclosure that happened, which is what the accounting is
 * for, and the append it runs is idempotent on the record's own binding nonce so
 * a second press cannot double an entry.
 *
 * A rejected filing keeps the records where they are and says what to do next:
 * the one failure the operator can act on is an accounting this build cannot
 * append to, whose own recovery is below.
 */
function FileUnfiledDisclosuresControl({
  count,
  onFile,
}: {
  count: number;
  onFile: () => Promise<void>;
}) {
  const [filing, setFiling] = useState(false);
  const [fileFailed, setFileFailed] = useState(false);

  function file() {
    setFiling(true);
    setFileFailed(false);
    void onFile()
      .catch(() => setFileFailed(true))
      .finally(() => setFiling(false));
  }

  return (
    <>
      <BusyButton variant="default" mt="sm" busy={filing} onClick={file}>
        {count === 1
          ? "Add this record to the accounting"
          : "Add these records to the accounting"}
      </BusyButton>
      {fileFailed && (
        <p className={styles.small}>
          The records could not be added and are still kept in this browser. If
          the accounting below cannot be read, start a fresh accounting first,
          then add them again.
        </p>
      )}
    </>
  );
}

/**
 * The store was read and holds no accounting for this exchange, in the terms
 * the record beside it supports.
 *
 * An empty accounting is not by itself evidence that no run has disclosed. The
 * recovery reset destroys the entries while leaving the exchange -- run history
 * included -- standing; an import can bring the exchange without its
 * accounting; and a run that stopped after sending files
 * its entry best-effort, so a failed filing leaves an entry missing whether or
 * not anybody was there for the notice it raises (see
 * docs/spec/MANAGED_DISCLOSURE_ACCOUNTING.md, "When an entry is written"). So
 * each of the three readings states what is recorded here, and none of them
 * reports an absence of disclosures:
 *
 * - A record remembering a COMPLETED run: the emptiness is stated as fact
 *   beside the run that refutes an absence of runs, naming the two paths to it.
 * - A record whose retained run could have sent ({@link
 *   ./managedDetailModel.ts}, `lastRunMayHaveSentPayload`): the same limit the
 *   run history states for that run, in the same words, since an empty
 *   accounting settles it no better than the run bookkeeping does.
 * - Anything else -- no run, or one that provably stopped before sending:
 *   nothing here. The section states the plain empty state once it is open.
 *
 * No reading claims the exchange disclosed nothing: all three speak for this
 * browser's copy, since the exchange may have arrived without its accounting.
 */
function EmptyAccountingNotice({
  completedRunOnRecord,
  lastRunMayHaveSent,
}: {
  completedRunOnRecord: boolean;
  lastRunMayHaveSent: boolean;
}) {
  if (completedRunOnRecord)
    return (
      <p className={styles.small}>
        This accounting is empty although a run completed, so it does not cover
        everything this exchange disclosed. It may have been cleared, or the
        exchange restored from a file without its accounting.
      </p>
    );
  if (lastRunMayHaveSent)
    return (
      <p className={styles.small}>
        The last run did not complete. {DELIVERY_NOT_RECORDED}; an empty
        accounting does not show that nothing was sent.
      </p>
    );
  return null;
}

/**
 * The state where the accounting could not be OBTAINED: the browser's store
 * did not open, or the read did not complete. Nothing is known about what is
 * stored, so this state makes no claim about it and offers no arm of the
 * recovery -- not the reset, which destroys records this read has no evidence
 * are damaged. The documented cause is transient and self-healing (another tab
 * holding an older version of the store open; see
 * {@link ../psi/managed/managedExchangeStore.ts}), so the affordance is to read again.
 *
 * Reading again rather than reloading the page: a reload ends a run in
 * progress, and this section sits below the run controls.
 */
function UnavailableAccountingNotice({
  onRetryRead,
}: {
  onRetryRead: () => void;
}) {
  return (
    <Alert color="info" title="This accounting could not be read right now">
      <p>
        This does not mean nothing was disclosed, and nothing stored was
        changed. Close any other tab this app is open in, then try again.
      </p>
      <BusyButton variant="default" mt="sm" onClick={onRetryRead}>
        Try reading it again
      </BusyButton>
    </Alert>
  );
}

/** Hand the stored accounting back as the file it is stored as. Shared by the two
 * states that hold a stored value, so what an operator downloads does not depend
 * on which one they reached it from. */
function downloadStoredAccounting(stored: RecoveredDisclosureAccounting): void {
  triggerBlobDownload(
    storedDisclosureAccountingFileName(new Date()),
    storedDisclosureAccountingDocument(stored),
    DISCLOSURE_STORED_EXPORT_MIME,
  );
}

/**
 * The state where the stored entries were written by a LATER version of the
 * app than this page is running: a new deployment activated while this tab
 * went on running the code it loaded with (the service worker does not swap
 * code under a running page; see {@link ../utils/appShellUpdate.ts}), and the
 * entries that build filed name a record format this one does not admit.
 *
 * The records are not stranded and nothing here is damaged -- a build that
 * reads them exists, and this page simply is not it. This state offers no
 * reset: clearing would destroy records the newer version reads, over a
 * condition a reload, or that version's redeploy after a rollback, clears.
 * The stored-form export stays, since handing back stored bytes asserts
 * nothing about them and costs nothing.
 *
 * Like the stranded state, a run from this page discloses and files nothing
 * here: this build's read failure is a write failure too, which is what makes
 * the reload urgent rather than cosmetic.
 *
 * The reload is named rather than pressed: this section sits below the run
 * controls, a reload ends a run in progress, and the app's own update banner
 * holds the reload button, above every route.
 *
 * Where the accounting's own envelope is the later one, this build has no
 * stored form to hand back, and the download is not offered.
 */
function StalePageAccountingNotice({
  stored,
}: {
  stored: RecoveredDisclosureAccounting | undefined;
}) {
  return (
    <>
      <Alert
        color="info"
        title="This page is running an older version of Alcove"
      >
        <p>
          This exchange&apos;s disclosure records were filed by a newer version,
          and runs from this page file none here. Reload to use the current
          version (a run under way ends).
        </p>
      </Alert>
      {stored !== undefined && (
        <>
          <p className={`${styles.small} ${styles.sub}`}>
            You can still download the records in the form they are stored in,
            for your own files. This app version cannot read that file back or
            check it.
          </p>
          <div
            className={`${styles.savedRowActions} ${styles.savedRowActionsBelow}`}
          >
            <Button
              variant="default"
              onClick={() => downloadStoredAccounting(stored)}
            >
              Download stored records (JSON)
            </Button>
          </div>
        </>
      )}
    </>
  );
}

/**
 * The recovery affordance for an accounting this build cannot read: an earlier
 * format whose migration failed, or a damaged value, which the validating read
 * refuses wholesale. An earlier format that migrates reads as an accounting and
 * never reaches this. Reached only for an envelope and entries this build is
 * not BEHIND; the opposite direction is a stale page rather than a stranded
 * accounting, and takes {@link StalePageAccountingNotice}.
 *
 * Two arms, offered export-then-reset (see
 * docs/spec/MANAGED_DISCLOSURE_ACCOUNTING.md,
 * "The recovery offered is export then reset"): the EXPORT is the only thing
 * that retains the record -- the accounting is a HIPAA/FERPA disclosure
 * source and nothing else in this browser holds it --
 * and the RESET is the only thing that restores appendability, since the read
 * failure is an append failure too. Reversing the order loses the record the
 * export would have saved.
 *
 * Whether the export is offered is read off the stored value: an entry whose
 * migration failed leaves the envelope parsable and the entries come back
 * whole; corruption that takes the envelope leaves nothing to hand over, and
 * that state says so. The reset is offered either way -- it is what restores
 * appendability -- but only behind an explicit confirm naming what is
 * destroyed and what is kept. A failed migration's refusal is shown beside
 * the explanation, escaped here, so the operator sees which one this is. An
 * accounting a release before the exchange-record reset filed is named as
 * that instead of as damage.
 */
function UnreadableAccountingRecovery({
  stored,
  migrationFailure,
  fromEarlierRelease,
  onReset,
}: {
  stored: RecoveredDisclosureAccounting | undefined;
  migrationFailure: FormatMigrationError | undefined;
  fromEarlierRelease: boolean;
  onReset: () => Promise<void>;
}) {
  // Whether the download was TAKEN here, not whether the file landed: the browser
  // writes it after the click and reports nothing back. It drives a prompt to check
  // for the file, never a claim that it is saved.
  const [downloadTaken, setDownloadTaken] = useState(false);

  function downloadStored() {
    if (stored === undefined) return;
    downloadStoredAccounting(stored);
    setDownloadTaken(true);
  }

  return (
    <>
      <SpokenAlert color="error" title="This accounting could not be read">
        {fromEarlierRelease ? (
          <p>
            The disclosure records stored for this exchange are from an earlier
            version of Alcove, and this version cannot read them, so they are
            not shown. This does not mean nothing was disclosed.
          </p>
        ) : (
          <p>
            The disclosure records stored for this exchange could not be read,
            so they are not shown. This does not mean nothing was disclosed.
            They are damaged, or this version of the app could not convert them
            from the format an earlier version stored them in.
          </p>
        )}
        {migrationFailure !== undefined && (
          <p>{sanitizeErrorForDisplay(migrationFailure)}</p>
        )}
        <p>Until it is cleared, runs still disclose but file no record here.</p>
        {stored !== undefined ? (
          <p>
            The records themselves are still stored, in the form the app that
            wrote them used. Download them first, since this browser holds no
            other copy, and then start a fresh accounting, which destroys them
            and lets this exchange file its disclosures again.
          </p>
        ) : (
          <p>
            What is stored could not be read even in its stored form, so there
            is no export of it from here. What remains is any run&apos;s record
            file you downloaded or that a run wrote to the folder you chose, and
            any backup file made before this. Starting a fresh accounting
            destroys what is stored and lets this exchange file its disclosures
            again.
          </p>
        )}
      </SpokenAlert>
      {stored !== undefined && (
        <p className={`${styles.small} ${styles.sub}`}>
          The downloaded file is the stored form of this accounting, for your
          own records. This app cannot read it back.
        </p>
      )}
      <AsyncConfirmButton
        triggerLabel="Start a fresh accounting"
        title="Start a fresh accounting"
        confirmLabel="Remove these records"
        failureTitle="That accounting could not be reset"
        failureText="The stored records were not removed. Nothing changed; try again."
        onConfirm={onReset}
        placeTrigger={(trigger, confirming) => (
          <div
            className={`${styles.savedRowActions} ${styles.savedRowActionsBelow}`}
          >
            {stored !== undefined && !confirming && (
              // Withdrawn while the confirm is open, which re-offers the same
              // download: the modal renders over this rather than replacing it, so
              // leaving both mounted would put two buttons under one accessible name
              // in the tree a screen reader walks.
              <Button variant="default" onClick={downloadStored}>
                Download stored records (JSON)
              </Button>
            )}
            {trigger}
          </div>
        )}
      >
        <p>
          Remove the disclosure records stored for this exchange? They are
          destroyed permanently, this browser holds no other copy, and it cannot
          be undone.
        </p>
        <p className={`${styles.small} ${styles.sub}`}>
          The exchange and its terms, secret, schedule, and run history are
          kept; its next completed run starts the new accounting.
        </p>
        {stored !== undefined ? (
          <>
            <p className={`${styles.small} ${styles.sub}`}>
              {downloadTaken
                ? "Check that the download reached your downloads folder before continuing."
                : "You have not downloaded the stored records from here. Download them first if you need to keep them."}
            </p>
            <Button variant="default" onClick={downloadStored}>
              Download stored records (JSON)
            </Button>
          </>
        ) : (
          <p className={`${styles.small} ${styles.sub}`}>
            There is nothing to download first: what is stored could not be read
            even in its stored form.
          </p>
        )}
      </AsyncConfirmButton>
    </>
  );
}
