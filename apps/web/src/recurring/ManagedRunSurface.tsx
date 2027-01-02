import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  Alert,
  Button,
  FileButton,
  Loader,
  VisuallyHidden,
} from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";

import { PARTNER_REACHED_TEXT } from "@alcove/exchange/stepTimeLeft";
import { describeResolvedMatching } from "@alcove/exchange/pairTableProjection";

import {
  useActionAfterNetworkCheck,
  useOnlineStatusByRequests,
} from "@components/useOnlineStatus";
import { BusyButton } from "@components/BusyButton";
import { questionOverPagesHasFocus } from "@utils/questionOverPages";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";

import {
  managedRunHold,
  managedScheduledRunHold,
} from "@psi/managed/managedRunHold";
import { SCHEDULE_STILL_ON_REASON } from "@psi/managed/managedFailureConfirmation";
import { backupRefusal } from "@psi/managed/managedCommandLineDocument";
import { canReinviteFromRecord } from "@psi/managed/managedReinvite";
import { managedExchangeLapsed } from "@psi/managed/managedExpiry";
import { managedSigningFingerprint } from "@psi/managed/managedExchangeRecord";
import { requestRunInputPermission } from "@psi/managed/managedInputHandle";
import { runHoldTitle } from "@psi/managed/managedRunHoldLine";

import {
  automaticBackupOnMarker,
  deriveManagedBackupState,
} from "@psi/managed/managedBackupState";

import { OFFLINE_EXCHANGE_REASON } from "@psi/offlineExchangeGate";
import { runWarningsToShow } from "@psi/runWarnings";

import {
  AFTER_OTHER_LINES_MS,
  useSpokenAfterOthers,
} from "@components/useDeferredAnnouncement";
import {
  CompletionHeading,
  DonePanel,
  FailureBody,
  REPORTED_CAUSE_LABEL,
  RunDownloads,
  RunWarningsAlert,
} from "@exchange/RunSurface";
import { AppPage } from "@components/AppPage";
import { ServerRefusalNotice } from "@exchange/ServerRefusalNotice";
import { SpokenAlert } from "@components/SpokenAlert";
import { StatusRegion } from "@components/StatusRegion";
import styles from "@styles/app.module.css";

import { PARTNER_NAME_NOTE, lastRunPartnerName } from "./managedDetailModel";
import {
  RUN_OUTCOME_UNSAVED_NOTE,
  expiredSecretNotice,
  managedRunReinvites,
  managedRunRetryable,
  recordedRunFailure,
  settingsStopFailure,
  unusablePartnerDataWarning,
} from "./managedRunLaunchModel";
import {
  managedRunConnectingToPartner,
  managedRunStoppable,
} from "./managedRunModel";
import { RUN_IN_FLIGHT_EXPORT_NOTE } from "./managedCronExportModel";
import { runHoldMessage } from "./managedRunHoldModel";

import {
  BackupLeftOutAccountingAlert,
  BackupMissingDisclosureAlert,
  BackupPanel,
  BackupRefusedAlert,
  FolderWriteNote,
  SavedExchangesFoot,
  WorkingFolderPrompt,
} from "./ManagedRunSections";
import {
  CompromiseAdvice,
  FailureRecovery,
  PartnerCertificateTrustPanel,
  ReinvitePanel,
  ReinviteRecovery,
  StandingConditionSection,
} from "./ManagedRunRecovery";
import { HeldRunFiles, anyNotDownloaded } from "./HeldRunFiles";
import {
  ManagedSftpSignIn,
  SIGN_IN_NOT_CHANGED_TITLE,
  useManagedSftpSignIn,
} from "./ManagedSftpSignIn";
import {
  forgetImported,
  importedSentence,
  justImported,
} from "./importedExchange";
import { DeleteExchangeButton } from "./SavedExchanges";
import { ManagedConfigurationSurface } from "./ManagedConfigurationSurface";
import { ManagedCronExportPanel } from "./ManagedCronExportPanel";
import { ManagedExchangeDetail } from "./ManagedExchangeDetail";
import { STOP_RUN_LABEL } from "./managedTermsChangeModel";
import { TermsProposalPanel } from "./ManagedTermsChange";
import { managedStandingConditionView } from "./managedStandingConditionModel";
import { runNotStartedHereText } from "./managedRunHolder";
import { useManagedRunSurface } from "./useManagedRunSurface";

import {
  heldRuns,
  heldRunsOnServer,
  subscribeAttendedRuns,
} from "./attendedRuns";
import {
  managedConfirmationGranted,
  managedFailureHoldsReinvite,
  managedGateUnanswered,
  managedReinviteFailureAt,
  managedStandingConditionShown,
} from "./managedRunRecoveryModel";
import { parkedRowPlaces, withoutNotesOfRuns } from "./parkedResultsModel";
import { backupMissingDisclosureNote } from "./disclosureAccountingModel";
import { managedSurfaceView } from "./managedRunSurfaceModel";
import { managedUnrecordedRunFlagged } from "./managedSurfaceReadsModel";

import type { ManagedRunFailure } from "./managedRunLaunchModel";

/** A stop as its status region speaks it: all that its box shows. */
function failureSentences(failure: ManagedRunFailure): string {
  const said = `${failure.title}. ${failure.message}`;
  return failure.reportedCause === undefined
    ? said
    : `${said} ${REPORTED_CAUSE_LABEL}: ${failure.reportedCause}`;
}

/**
 * The attended re-run surface: open a stored managed exchange, confirm the input,
 * and run -- reconnecting to the partner without a new invitation and completing
 * through the durable rotate-and-persist path. The record load, the per-run
 * input (the working folder, or a chosen file where none can be granted) and
 * every command the page offers are {@link useManagedRunSurface}'s; this renders
 * the state it holds, and the run, which the window holds.
 */
export function ManagedRunSurface({ id }: { id: string }) {
  const host = useManagedRunSurface(id);
  const {
    state: surfaceState,
    runState,
    runInFlight,
    runLockHeld,
    runHolder,
    otherRun,
    waitingForPartner,
    recheckRunLock,
    running,
    liveFailure,
    runCompletion,
    reinviting,
    reselected,
    reselect,
    hasFolder,
    folderGrantable,
    runInputSource,
    completion,
    run,
    stopRun,
    backUp,
    downloadUpdatedBackup,
    reinviteNow,
    stopRunAndReinvite,
    resolveConfirmation,
    clearStanding,
    resolveStanding,
    trustPartnerCertificate,
    grantWorkingFolder,
    settleTermsProposal,
    rereadRecord,
    editConfiguration,
    clearParked,
    fileDownloaded,
  } = host;
  const { load, recovery, reads, exports, termsProposal } = surfaceState;
  const accountingRead = reads.accounting.read;
  const partnerName = lastRunPartnerName(accountingRead);
  const held = useSyncExternalStore(
    subscribeAttendedRuns,
    () => heldRuns(id),
    heldRunsOnServer,
  );
  const parkedResultsRead = withoutNotesOfRuns(
    reads.parkedResults.read,
    held.map((run) => run.runAt),
  );
  // The section of earlier runs has the clear control wherever it has a row.
  const clearsElsewhere =
    parkedResultsRead?.kind === "parked" ||
    parkedResultsRead?.kind === "unreadable";
  const missingDisclosure = backupMissingDisclosureNote(
    reads.unfiled,
    managedUnrecordedRunFlagged(reads, id),
  );
  const exportBusy = exports.export.kind === "busy";
  const exportFailed = exports.export.kind === "failed";
  const { accountingLeftOut } = exports;
  const runnable = load.kind === "runnable" ? load : undefined;
  const record = runnable?.record;
  const localState = runnable?.localState;
  const outputs = runCompletion?.outputs;
  const folderWrite = runCompletion?.folderWrite;
  const finishedAt = runCompletion?.finishedAt;
  const runOutcomeUnsavedReason = runCompletion?.unsavedReason;
  const stopped = liveFailure?.alert;
  // The settings saved since the stop decide what to do about a blank column
  // or a changed server fingerprint.
  const settingsStop = liveFailure?.settingsStop;
  const failure =
    settingsStop !== undefined && record !== undefined
      ? settingsStopFailure(settingsStop, record)
      : stopped;
  const {
    warnings: runWarnings,
    notices: runNotices,
    matching,
    partnerMet,
    serverRefusalWait,
  } = runState;
  const matchingLine = matching && describeResolvedMatching(matching);
  // The record, its detail, and the backup affordances all read the browser's own
  // store and render offline; a run is a live two-party session and cannot. The
  // gate is the browser's signal plus requests to this page's own server, made in
  // the background and on each press, since Safari reports a network with none.
  // Only the offline direction is gated (see @utils/networkStatus). The press's
  // folder prompt goes out with its request, inside the click's activation.
  const online = useOnlineStatusByRequests();
  // What the press's own prompt did is carried to the run it starts, so the
  // run's read does not ask a second time after a refusal.
  const pressAsked = useRef(false);
  const sftpSignIn = useManagedSftpSignIn(
    record,
    rereadRecord,
    host.signInNotSaved,
    host.signInNotSavedShown,
    runState.signInSaveSettled,
  );
  const { start: startRun, checking: preparingRun } =
    useActionAfterNetworkCheck(
      () => run(pressAsked.current, sftpSignIn.take()),
      async () => {
        pressAsked.current = false;
        pressAsked.current = await requestRunInputPermission(runInputSource);
      },
    );
  // The Tier-2 confirmation gate: once the operator confirms a real partner-side
  // failure, the surface proceeds to re-invite; a suspected compromise routes to
  // the advice and turns the schedule off instead.
  const confirmationGated = managedConfirmationGranted(recovery, liveFailure);
  const { compromiseAnswer } = recovery;
  const answering = compromiseAnswer === "writing";
  // The alert of a run stopped before it exchanged data says to run it again,
  // which the advice warns against.
  const stoppedByAnswer =
    compromiseAnswer !== "none" && failure?.kind === "stopped";
  const standingSettled = recovery.standing.settled;
  const clearingStanding = recovery.standing.clear.kind === "clearing";
  const clearStandingFailed = recovery.standing.clear.kind === "failed";
  const reinvite = recovery.reinvite.composed;
  const reinviteSource = recovery.reinvite.site;

  // A minted re-invitation and a chosen input file are held only in this page.
  useAppShellUpdateHold(reinvite !== undefined, "results");
  useAppShellUpdateHold(reselected !== undefined, "file");

  const reinviteLeadRef = useRef<HTMLParagraphElement | null>(null);

  const navigate = useNavigate();

  // The ReinvitePanel takes the focus once it renders: it replaces the recovery
  // that triggered the mint, or renders far above the detail section that did,
  // and is then scrolled into view. A layout effect, so the focus does not rest
  // on the heading above a removed button first.
  useLayoutEffect(() => {
    if (reinvite === undefined || reinviteLeadRef.current === null) return;
    reinviteLeadRef.current.focus({ preventScroll: true });
    if (reinviteSource === "detail")
      reinviteLeadRef.current.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
  }, [reinvite, reinviteSource]);

  // The standing condition as the page would render it, and whether it renders at
  // all. A live run's own failure already speaks for this run, and where it landed
  // on the state the condition resolves to it holds that state's recovery -- so the
  // section stands down rather than putting a second copy beside the first. It
  // returns as soon as the live state is something else, and at the next visit;
  // once cleared it holds its place.
  const standingView =
    record !== undefined
      ? managedStandingConditionView(record, localState, Date.now())
      : undefined;
  const showStanding = managedStandingConditionShown(
    recovery,
    standingView,
    failure,
  );

  // Whether the live failure holds the re-invite: it offers the mint directly, or it
  // holds the confirmation gate, whose two outcomes decide whether one happens at
  // all. Both mint from this record, so the standing section keeps its status and
  // its clear control and adds no button of its own -- neither a second copy of the
  // offer, whose failed mint would alert twice, nor a way around the gate.
  const failureHoldsReinvite = managedFailureHoldsReinvite(failure);
  const failureOffersReinvite =
    confirmationGated ||
    (failure !== undefined && managedRunReinvites(failure));
  const gateUnanswered = managedGateUnanswered(
    recovery,
    standingView,
    failure,
    confirmationGated,
  );

  // Read once for each secret, so one that expires while the page is open leaves
  // the page as it is, and the run says so.
  const expires = record?.expires;
  const openedExpired = useMemo(
    () => managedExchangeLapsed({ expires }, Date.now()),
    [id, expires],
  );
  const expiredNotice =
    openedExpired &&
    record !== undefined &&
    reinvite === undefined &&
    !running &&
    !preparingRun &&
    failure?.kind !== "expired"
      ? expiredSecretNotice(record)
      : undefined;

  // What a scheduled run left for its operator to do is shown from the record,
  // where no live failure speaks for a run.
  const recordedFailure =
    failure === undefined && record !== undefined
      ? recordedRunFailure(
          record,
          localState,
          Date.now(),
          running || runInFlight,
        )
      : undefined;

  const startable =
    record !== undefined &&
    runInputSource !== undefined &&
    online &&
    otherRun === undefined &&
    managedRunHold(record) === undefined;
  const stoppable = managedRunStoppable(runState);
  // The live failure's own alert states the warning while it is on the page.
  const partnerDataWarning =
    record === undefined ||
    (failure?.kind === "partner-data-unusable" && reinvite === undefined)
      ? undefined
      : unusablePartnerDataWarning(record, Date.now());

  // Shown whichever runs it holds; Run waits for managedRunHold alone.
  const runHold =
    record !== undefined ? managedScheduledRunHold(record) : undefined;
  const refusedBackup = useMemo(
    () => (record !== undefined ? backupRefusal(record) : undefined),
    [record],
  );

  const shownWarnings = runWarningsToShow(runWarnings, running && !partnerMet);
  // The run view shows a run's warnings and notices while it goes on and beside
  // its failure; at any other time the state still holds the previous run's.
  const runViewShowsRun =
    running || (failure !== undefined && reinvite === undefined);
  const runViewWarnings = runViewShowsRun ? shownWarnings : [];
  const runViewNotices = runViewShowsRun ? runNotices : [];

  // Which of the surface's views the main column shows, in the order the render
  // below chooses them. A change replaces the whole column, so focus moves to the
  // incoming h1 (each has tabIndex -1) rather than staying on a control that no
  // longer exists. The first settle out of loading is the page arriving: the
  // heading then states what the page turned out to be, unless a section the
  // address names, or the operator, has taken the focus already. A question a
  // run asks over the page keeps the focus.
  const surfaceView = managedSurfaceView({ load, run: runState });
  const surfaceRef = useRef<HTMLElement>(null);
  const previousSurfaceView = useRef(surfaceView);
  useEffect(() => {
    const previous = previousSurfaceView.current;
    previousSurfaceView.current = surfaceView;
    if (previous === surfaceView || questionOverPagesHasFocus()) return;
    if (previous === "loading" && document.activeElement !== document.body)
      return;
    surfaceRef.current?.querySelector("h1")?.focus();
  }, [surfaceView]);

  // An import opens this page, which then says so.
  const [imported] = useState(() => justImported(id));
  useEffect(() => forgetImported(), []);
  const importedRecord =
    load.kind === "configuration" ? load.configuration : record;
  const importSpoken = useSpokenAfterOthers(
    imported && importedRecord !== undefined
      ? importedSentence(importedRecord.label)
      : "",
  );

  const failureShown =
    reinvite === undefined && !stoppedByAnswer ? failure : undefined;
  const stopShown =
    failureShown?.message === stopped?.message ? failureShown : undefined;
  const otherRunText =
    otherRun !== undefined && record !== undefined
      ? runNotStartedHereText(otherRun, record.schedule !== undefined)
      : undefined;
  // Every failure above the sections of the page, whose text can name one.
  const shownFailures = [
    failureShown?.message,
    recordedFailure?.message,
    partnerDataWarning?.message,
    showStanding ? standingView?.message : undefined,
    runHold !== undefined && record !== undefined
      ? runHoldMessage(runHold, record)
      : undefined,
    otherRunText,
    managedReinviteFailureAt(recovery, "recovery")?.message,
    refusedBackup,
    termsProposal.kind === "failed" ? termsProposal.failure : undefined,
    compromiseAnswer === "failed" ? SCHEDULE_STILL_ON_REASON : undefined,
  ].filter((text) => text !== undefined);
  // The focus does not go to a stop here, so this region speaks it, after the
  // lines that change with it.
  const stopSpoken = useSpokenAfterOthers(
    stopShown === undefined ? "" : failureSentences(stopShown),
    AFTER_OTHER_LINES_MS,
  );

  // Shown by the views that leave out the sign-in section, which states it itself.
  const signInNotChanged = sftpSignIn.writeFailure !== undefined && (
    <Alert color="warn" title={SIGN_IN_NOT_CHANGED_TITLE} mb="sm">
      {sftpSignIn.writeFailure}
    </Alert>
  );

  return (
    <AppPage>
      <main className={styles.lobby} ref={surfaceRef}>
        <VisuallyHidden role="status">{importSpoken}</VisuallyHidden>
        <VisuallyHidden role="status" data-testid="stop-announcement">
          {stopSpoken}
        </VisuallyHidden>
        {load.kind === "missing" ? (
          <>
            <h1 tabIndex={-1}>Exchange not found</h1>
            <p className={styles.sub}>
              This exchange&apos;s browser copy was not found. It may have been
              deleted or cleared.
            </p>
            {signInNotChanged}
            <HeldRunFiles runs={held} />
            <SavedExchangesFoot />
          </>
        ) : load.kind === "unloadable" ? (
          <>
            <h1 tabIndex={-1}>This exchange cannot be loaded</h1>
            <p className={styles.sub}>
              This exchange&apos;s stored copy can no longer be loaded by this
              version of the app. Re-invite your partner to set up the exchange
              again.
            </p>
            {signInNotChanged}
            <HeldRunFiles runs={held} />
            <SavedExchangesFoot />
          </>
        ) : load.kind === "configuration" ? (
          <ManagedConfigurationSurface
            record={load.configuration}
            onRecordEdited={editConfiguration}
            onDeleted={() => navigate({ to: "/saved" })}
          />
        ) : load.kind === "loading" ? (
          // Keyed, so that this heading leaves the page with the focus and the
          // settled view's own heading takes it.
          <Fragment key="loading">
            <h1 tabIndex={-1}>Loading exchange</h1>
            <Loader />
          </Fragment>
        ) : outputs !== undefined ? (
          <>
            <CompletionHeading
              outputs={outputs}
              warnings={shownWarnings.length}
            />
            <DonePanel
              outputs={outputs}
              finishedAt={finishedAt}
              headline={false}
            />
            {runOutcomeUnsavedReason !== undefined && (
              <Alert
                color="warn"
                title={RUN_OUTCOME_UNSAVED_NOTE.title}
                mb="sm"
              >
                <div>{RUN_OUTCOME_UNSAVED_NOTE.message}</div>
                <div>Reason: {runOutcomeUnsavedReason}.</div>
              </Alert>
            )}
            {signInNotChanged}
            <RunWarningsAlert
              warnings={shownWarnings}
              notices={runNotices}
              spoken={false}
            />
            <RunDownloads
              outputs={outputs}
              onDownload={fileDownloaded}
              resultNote={
                folderWrite !== undefined && (
                  <FolderWriteNote write={folderWrite} />
                )
              }
            />
            <HeldRunFiles runs={held} />
            {completion.backupHook !== undefined && (
              <div className={styles.callout}>
                <p className={styles.calloutLead}>Back up this exchange.</p>
                <p className={styles.small}>
                  This run changed the shared secret, so your backup is out of
                  date. Download a new one: it holds the secret in plain text,
                  so keep it where only you can read it.
                </p>
                {exportFailed && (
                  <SpokenAlert
                    color="error"
                    title="Could not save the backup"
                    mb="sm"
                  >
                    Nothing changed here; try again.
                  </SpokenAlert>
                )}
                {accountingLeftOut && <BackupLeftOutAccountingAlert />}
                <BackupMissingDisclosureAlert note={missingDisclosure} />
                {refusedBackup === undefined ? (
                  <BusyButton
                    variant="default"
                    mt="sm"
                    onClick={downloadUpdatedBackup}
                    busy={exportBusy}
                  >
                    Download updated backup
                  </BusyButton>
                ) : (
                  <BackupRefusedAlert refusal={refusedBackup} />
                )}
                {runLockHeld && (
                  <p className={styles.small}>{RUN_IN_FLIGHT_EXPORT_NOTE}</p>
                )}
              </div>
            )}
            <SavedExchangesFoot />
          </>
        ) : (
          <>
            <h1 tabIndex={-1}>
              {load.record.label !== ""
                ? load.record.label
                : (partnerName ?? "Run this exchange")}
            </h1>
            {load.record.label === "" && partnerName !== undefined && (
              <p className={`${styles.small} ${styles.sub}`}>
                {PARTNER_NAME_NOTE}
              </p>
            )}
            {expiredNotice === undefined && (
              <p className={styles.sub}>
                Run this exchange again with the same partner, without a new
                invitation. Your partner must run their side at the same time.
              </p>
            )}
            <StatusRegion>
              {otherRunText !== undefined && <p>{otherRunText}</p>}
            </StatusRegion>
            {reinvite !== undefined ? (
              // A re-invite has superseded the failure: the record is rotated to the
              // fresh secret and its consumed failure cleared, so the stale tier alert
              // and its recovery are gone -- the operator forwards the fresh invitation
              // and the next run derives from the new secret.
              <ReinvitePanel
                record={load.record}
                reinvite={reinvite}
                leadRef={reinviteLeadRef}
              />
            ) : (
              failureShown !== undefined &&
              (stopShown !== undefined ? (
                <Alert
                  role="presentation"
                  color="error"
                  title={stopShown.title}
                  classNames={{ body: styles.wrapLongText }}
                  mb="md"
                >
                  <FailureBody failure={stopShown} />
                </Alert>
              ) : (
                // The save that changed the text has its own answer, which a
                // live region would cut off.
                <Alert
                  role="note"
                  color="warn"
                  title={failureShown.title}
                  classNames={{ body: styles.wrapLongText }}
                  mb="md"
                >
                  <FailureBody failure={failureShown} />
                </Alert>
              ))
            )}
            <ServerRefusalNotice wait={serverRefusalWait} />
            {/* One mount for the run and its failure, so the polite region
                stands before a notice arrives and none is shown twice. */}
            <RunWarningsAlert
              warnings={runViewWarnings}
              notices={runViewNotices}
            />
            {reinvite === undefined && failure !== undefined && (
              <>
                {failure.partnerCertificate !== undefined && (
                  <PartnerCertificateTrustPanel
                    record={load.record}
                    runInFlight={runInFlight || running}
                    onTrust={trustPartnerCertificate}
                  />
                )}
                {/* An expired secret waits for the gate below, as its notice
                    does where the page opened on it. */}
                {!(failure.kind === "expired" && gateUnanswered) && (
                  <FailureRecovery
                    failure={failure}
                    record={load.record}
                    confirmationGated={confirmationGated}
                    answering={answering}
                    reinviting={reinviting}
                    runInFlight={runInFlight}
                    runHolder={runHolder}
                    // The failed alert renders only at the site that triggered the
                    // mint, so the recovery and the detail section do not both show it.
                    reinviteFailure={managedReinviteFailureAt(
                      recovery,
                      "recovery",
                    )}
                    onReinvite={() => reinviteNow("recovery")}
                    onStopRunAndReinvite={() => stopRunAndReinvite("recovery")}
                    onResolveConfirmation={resolveConfirmation}
                  />
                )}
              </>
            )}
            {reinvite === undefined && recordedFailure !== undefined && (
              <>
                <Alert
                  color="warn"
                  title={recordedFailure.title}
                  classNames={{ body: styles.wrapLongText }}
                  mb="md"
                >
                  {recordedFailure.message}
                </Alert>
                {recordedFailure.partnerCertificate !== undefined && (
                  <PartnerCertificateTrustPanel
                    record={load.record}
                    runInFlight={runInFlight || running}
                    onTrust={trustPartnerCertificate}
                  />
                )}
              </>
            )}
            {partnerDataWarning !== undefined && (
              <Alert color="warn" title={partnerDataWarning.title} mb="md">
                {partnerDataWarning.message}
              </Alert>
            )}
            {compromiseAnswer !== "none" && (
              <CompromiseAdvice
                answer={compromiseAnswer}
                run={recovery.compromiseRun}
                runHolder={runHolder}
                scheduleOn={load.record.schedule !== undefined}
              />
            )}
            {showStanding && (
              <StandingConditionSection
                record={load.record}
                view={standingView}
                settled={standingSettled}
                scheduleOffNoted={
                  compromiseAnswer === "none" &&
                  load.record.schedule === undefined
                }
                answering={answering}
                clearing={clearingStanding}
                clearFailed={clearStandingFailed}
                reinviting={reinviting}
                runInFlight={runInFlight}
                runHolder={runHolder}
                reinviteFailure={managedReinviteFailureAt(recovery, "recovery")}
                reinviteHeldElsewhere={
                  failureHoldsReinvite || expiredNotice !== undefined
                }
                onReinvite={() => reinviteNow("recovery")}
                onStopRunAndReinvite={() => stopRunAndReinvite("recovery")}
                onClear={clearStanding}
                onResolve={resolveStanding}
              />
            )}
            {expiredNotice !== undefined && (
              <>
                <Alert color="warn" title={expiredNotice.title} mb="md">
                  {expiredNotice.message}
                </Alert>
                {!failureOffersReinvite && !gateUnanswered && (
                  <ReinviteRecovery
                    record={load.record}
                    reinviting={reinviting}
                    runInFlight={runInFlight}
                    runHolder={runHolder}
                    reinviteFailure={managedReinviteFailureAt(
                      recovery,
                      "recovery",
                    )}
                    onReinvite={() => reinviteNow("recovery")}
                    onStopRunAndReinvite={() => stopRunAndReinvite("recovery")}
                  />
                )}
              </>
            )}
            <HeldRunFiles
              kept={parkedRowPlaces(parkedResultsRead).kept}
              runs={held}
              onClear={clearsElsewhere ? undefined : clearParked}
            />
            {expiredNotice === undefined && !hasFolder && folderGrantable && (
              <WorkingFolderPrompt onGrant={grantWorkingFolder} />
            )}
            {expiredNotice === undefined && !hasFolder && !folderGrantable && (
              <div className={styles.callout}>
                <h2 className={styles.calloutLead}>Choose your input file.</h2>
                <p className={styles.small}>
                  This browser cannot give a site a folder, so choose your file
                  for this run. Its contents are read in your browser and never
                  stored.
                </p>
                <FileButton
                  accept="text/csv,.csv"
                  onChange={(file) => file !== null && reselect(file)}
                >
                  {(props) => (
                    <Button mt="sm" variant="default" {...props}>
                      {reselected === undefined
                        ? "Choose file"
                        : `Chosen: ${reselected.name}`}
                    </Button>
                  )}
                </FileButton>
              </div>
            )}
            {load.localState?.termsProposal !== undefined && (
              <TermsProposalPanel
                key={load.localState.termsProposal.proposedAt}
                record={load.record}
                proposal={load.localState.termsProposal}
                busy={termsProposal.kind === "busy"}
                failure={
                  termsProposal.kind === "failed"
                    ? termsProposal.failure
                    : undefined
                }
                onApply={(decision, source) =>
                  settleTermsProposal({ decision, source })
                }
                onDecline={() => void settleTermsProposal("decline")}
              />
            )}
            {runHold !== undefined && (
              <Alert color="warn" title={runHoldTitle(runHold)} mb="md">
                {runHoldMessage(runHold, load.record)}
              </Alert>
            )}
            {sftpSignIn.section !== undefined && (
              <ManagedSftpSignIn
                {...sftpSignIn.section}
                imported={load.localState?.imported !== undefined}
                running={running || preparingRun}
              />
            )}
            {expiredNotice === undefined && (
              <p>
                {/* One element for both, so the focus stays on it. */}
                <BusyButton
                  variant={stoppable ? "default" : undefined}
                  onClick={(event) => {
                    // The second click of a double click, under either label.
                    if (event.detail >= 2) return;
                    if (stoppable) stopRun();
                    else if (sftpSignIn.ready()) startRun();
                  }}
                  onKeyDown={(event) => {
                    // A held Enter would press the button again and again.
                    if (event.repeat && event.key === "Enter")
                      event.preventDefault();
                  }}
                  busy={!stoppable && (running || preparingRun)}
                  disabled={
                    !stoppable &&
                    (!startable ||
                      host.checkingSftpServerKey ||
                      sftpSignIn.reading)
                  }
                >
                  {stoppable ? STOP_RUN_LABEL : "Run exchange"}
                </BusyButton>
              </p>
            )}
            {expiredNotice === undefined && !online && (
              <p className={styles.sub}>
                {OFFLINE_EXCHANGE_REASON} Everything else here is available.
              </p>
            )}
            <StatusRegion>
              {running && (
                <p className={styles.sub}>
                  {waitingForPartner
                    ? "Waiting for your partner."
                    : "Connecting to your partner and running the exchange."}{" "}
                  Keep this tab open.
                </p>
              )}
            </StatusRegion>
            {running && (
              // Mounted, empty, from the run's start, because a region mounted
              // together with its text is often not announced.
              <p className={styles.sub} role="status" aria-atomic="true">
                {managedRunConnectingToPartner(runState)
                  ? PARTNER_REACHED_TEXT
                  : ""}
              </p>
            )}
            {running && matchingLine !== undefined && (
              <p className={styles.sub}>{matchingLine}</p>
            )}
            <BackupPanel
              marker={load.backupMarker}
              busy={exportBusy}
              failed={exportFailed}
              runInFlight={runInFlight}
              scheduleOn={load.record.schedule !== undefined}
              signsReceipts={
                managedSigningFingerprint(load.record) !== undefined
              }
              refusal={refusedBackup}
              missingDisclosure={missingDisclosure}
              onBackUp={backUp}
            />
            <ManagedCronExportPanel
              record={load.record}
              runInFlight={runInFlight}
            />
            <ManagedExchangeDetail
              record={load.record}
              host={host}
              sftpSignInSaved={sftpSignIn.saved}
              sftpBrowserKeySaved={sftpSignIn.browserKeySaved}
              runUnderWay={running || preparingRun}
              accountingRead={accountingRead}
              backupLeftOutAccounting={
                load.backupMarker?.accountingLeftOut === true
              }
              unfiledDisclosureRead={reads.unfiled}
              unrecordedRunFlagged={managedUnrecordedRunFlagged(reads, id)}
              parkedResultsRead={parkedResultsRead}
              holdsFiles={anyNotDownloaded(held)}
              onReinviteToChangeTerms={() => reinviteNow("detail")}
              recordChanged={rereadRecord}
              canReinvite={canReinviteFromRecord(load.record)}
              onStopRunAndReinvite={() => stopRunAndReinvite("detail")}
              onRecheckRunLock={() => void recheckRunLock()}
              // The failed alert renders here only when the detail section triggered
              // the mint, so it and the failure-path recovery do not both show it.
              reinviteFailure={managedReinviteFailureAt(recovery, "detail")}
              shownFailures={shownFailures}
            />
            <div className={styles.workFoot}>
              <DeleteExchangeButton
                id={load.record.id}
                label={load.record.label}
                backedUp={
                  deriveManagedBackupState(load.backupMarker).kind ===
                  "backed-up"
                }
                folderBackup={automaticBackupOnMarker(load.backupMarker)}
                onDeleted={() => navigate({ to: "/saved" })}
              />
            </div>
            {failure !== undefined && !managedRunRetryable(failure) && (
              <SavedExchangesFoot />
            )}
          </>
        )}
      </main>
    </AppPage>
  );
}
