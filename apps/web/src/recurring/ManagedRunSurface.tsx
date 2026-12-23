import { useEffect, useRef } from "react";

import { Alert, Button, FileButton, Loader } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";

import { describeResolvedMatching } from "@alcove/core/pairTableProjection";

import {
  useActionAfterNetworkCheck,
  useOnlineStatusByRequests,
} from "@components/useOnlineStatus";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";

import {
  managedRelayUrlHold,
  managedSftpRunTarget,
  sftpDocumentNamesCredential,
} from "@psi/managed/managedExchangeRecord";
import { canReinviteFromRecord } from "@psi/managed/managedReinvite";
import { matchingKeyTurnedOffByWrite } from "@psi/managed/managedRecordTerms";
import { requestRunInputPermission } from "@psi/managed/managedInputHandle";

import {
  automaticBackupOnMarker,
  deriveManagedBackupState,
} from "@psi/managed/managedBackupState";

import { OFFLINE_EXCHANGE_REASON } from "@psi/offlineExchangeGate";

import {
  DonePanel,
  FailureBody,
  RunDownloads,
  RunWarningsAlert,
} from "@exchange/RunSurface";
import {
  SAVED_HOST_KEY_TRUST_EFFECT,
  useHostKeyConfirmation,
} from "@exchange/HostKeyConfirmDialog";
import { AppPage } from "@components/AppPage";
import styles from "@styles/app.module.css";

import {
  RELAY_URL_HOLD_TITLE,
  relayUrlHoldMessage,
} from "./managedConnectionSettingsModel";
import {
  RUN_OUTCOME_UNSAVED_NOTE,
  managedRunRetryable,
  recordedPartnerCertificateRefusal,
} from "./managedRunLaunchModel";
import { TermsChangeQuestion, TermsProposalPanel } from "./ManagedTermsChange";
import { RUN_IN_FLIGHT_EXPORT_NOTE } from "./managedCronExportModel";

import {
  BackupPanel,
  FolderWriteNote,
  SavedExchangesFoot,
  WorkingFolderPrompt,
} from "./ManagedRunSections";
import {
  CompromiseResponsePanel,
  FailureRecovery,
  PartnerCertificateTrustPanel,
  ReinvitePanel,
  StandingConditionSection,
} from "./ManagedRunRecovery";
import { DeleteExchangeButton } from "./SavedExchanges";
import { ManagedConfigurationSurface } from "./ManagedConfigurationSurface";
import { ManagedCronExportPanel } from "./ManagedCronExportPanel";
import { ManagedExchangeDetail } from "./ManagedExchangeDetail";
import { ManagedSftpSignInKey } from "./ManagedSftpSignInKey";
import { managedStandingConditionView } from "./managedStandingConditionModel";
import { useManagedRunSurface } from "./useManagedRunSurface";

import {
  managedConfirmationGranted,
  managedFailureHoldsReinvite,
  managedReinviteFailureAt,
  managedStandingConditionShown,
} from "./managedRunRecoveryModel";
import { managedSurfaceView } from "./managedRunSurfaceModel";
import { managedUnrecordedRunFlagged } from "./managedSurfaceReadsModel";

/**
 * The attended re-run surface: open a stored managed exchange, confirm the input,
 * and run -- reconnecting to the partner without a new invitation and completing
 * through the durable rotate-and-persist path. The record load, the per-run
 * input (the working folder, or a chosen file where none can be granted), the
 * run and every command the page offers are {@link useManagedRunSurface}'s;
 * this renders the state it holds.
 */
export function ManagedRunSurface({ id }: { id: string }) {
  const { confirmPresentedKey, dialog: hostKeyDialog } = useHostKeyConfirmation(
    SAVED_HOST_KEY_TRUST_EFFECT,
  );
  const host = useManagedRunSurface(id, confirmPresentedKey);
  const {
    state: surfaceState,
    runInFlight,
    runLockHeld,
    runHolder,
    recheckRunLock,
    running,
    liveFailure,
    runCompletion,
    compromiseResponse,
    reinviting,
    reselected,
    reselect,
    hasFolder,
    folderGrantable,
    runInputSource,
    completion,
    run,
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
  } = host;
  const {
    load,
    run: runState,
    recovery,
    reads,
    exports,
    termsProposal,
  } = surfaceState;
  const accountingRead = reads.accounting.read;
  const parkedResultsRead = reads.parkedResults.read;
  const exportBusy = exports.export.kind === "busy";
  const exportFailed = exports.export.kind === "failed";
  const runnable = load.kind === "runnable" ? load : undefined;
  const record = runnable?.record;
  const localState = runnable?.localState;
  const outputs = runCompletion?.outputs;
  const folderWrite = runCompletion?.folderWrite;
  const finishedAt = runCompletion?.finishedAt;
  const runOutcomeUnsavedReason = runCompletion?.unsavedReason;
  const failure = liveFailure?.alert;
  const { warnings: runWarnings, matching, termsChangeQuestion } = runState;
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
  const { start: startRun, checking: preparingRun } =
    useActionAfterNetworkCheck(
      () => run(pressAsked.current),
      async () => {
        pressAsked.current = false;
        pressAsked.current = await requestRunInputPermission(runInputSource);
      },
    );
  // The Tier-2 confirmation gate: once the operator confirms a real partner-side
  // failure, the surface proceeds to re-invite; a "does not add up" reply routes to
  // the compromise-response copy instead.
  const confirmationGated = managedConfirmationGranted(recovery, liveFailure);
  const respondingCompromise = recovery.compromise.write.kind === "writing";
  const compromiseWriteFailed = recovery.compromise.write.kind === "failed";
  const standingSettled = recovery.standing.settled;
  const clearingStanding = recovery.standing.clear.kind === "clearing";
  const clearStandingFailed = recovery.standing.clear.kind === "failed";
  const reinvite = recovery.reinvite.composed;
  const reinviteSource = recovery.reinvite.site;

  // A finished run's downloads, a failure's detail, a minted re-invitation and
  // a chosen input file are held only in this page.
  useAppShellUpdateHold(
    runCompletion !== undefined ||
      liveFailure !== undefined ||
      reinvite !== undefined,
    "results",
  );
  useAppShellUpdateHold(reselected !== undefined, "file");

  // The re-invite result panel, scrolled into view when the detail section (far below
  // the panel) triggered the mint, so the operator lands on the artifacts they need.
  const reinvitePanelRef = useRef<HTMLDivElement | null>(null);

  const navigate = useNavigate();

  // The ReinvitePanel renders near the top of the surface; the detail section that
  // can trigger it is far below, so a detail-triggered mint would land the result
  // off-screen. Scroll it into view once it renders for the detail source. The
  // failure-path recovery already renders where that user is looking, so it is left
  // alone.
  useEffect(() => {
    if (
      reinvite !== undefined &&
      reinviteSource === "detail" &&
      reinvitePanelRef.current !== null
    )
      reinvitePanelRef.current.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
  }, [reinvite, reinviteSource]);

  // The standing condition as the page would render it, and whether it renders at
  // all. A live run's own failure already speaks for this run, and where it landed
  // on the state the condition resolves to it holds that state's recovery and the
  // compromise response answered here -- so the section stands down rather than
  // putting a second copy beside the first. It returns as soon as the live state is
  // something else, and at the next visit; once cleared it holds its place.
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

  // A scheduled run's refusal of a changed partner certificate is trusted here,
  // at the next visit, and never by the run, so the page shows it from the
  // record where no live failure speaks for a run.
  const recordedCertificateRefusal =
    failure === undefined && record !== undefined
      ? recordedPartnerCertificateRefusal(record)
      : undefined;

  const relayUrlHold =
    record !== undefined ? managedRelayUrlHold(record) : undefined;

  // Which of the surface's views the main column shows, in the order the render
  // below chooses them. A change replaces the whole column, so focus moves to the
  // incoming h1 (each has tabIndex -1) rather than staying on a control that no
  // longer exists. The first settle out of loading is the page arriving, not a
  // step, so it leaves focus at the top of the document.
  const surfaceView = managedSurfaceView(surfaceState);
  const surfaceRef = useRef<HTMLElement>(null);
  const previousSurfaceView = useRef(surfaceView);
  useEffect(() => {
    const previous = previousSurfaceView.current;
    previousSurfaceView.current = surfaceView;
    if (previous === surfaceView || previous === "loading") return;
    surfaceRef.current?.querySelector("h1")?.focus();
  }, [surfaceView]);

  return (
    <AppPage>
      <main className={styles.lobby} ref={surfaceRef}>
        {load.kind === "missing" ? (
          <>
            <h1 tabIndex={-1}>Exchange not found</h1>
            <p className={styles.sub}>
              This exchange&apos;s browser copy was not found. It may have been
              deleted or cleared.
            </p>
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
            <SavedExchangesFoot />
          </>
        ) : load.kind === "configuration" ? (
          <ManagedConfigurationSurface
            record={load.configuration}
            onRecordEdited={editConfiguration}
            onDeleted={() => void navigate({ to: "/saved" })}
          />
        ) : load.kind === "loading" ? (
          <>
            <h1 tabIndex={-1}>Loading exchange</h1>
            <Loader />
          </>
        ) : outputs !== undefined ? (
          <>
            <h1 tabIndex={-1}>Run complete</h1>
            <DonePanel outputs={outputs} finishedAt={finishedAt} />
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
            <RunWarningsAlert warnings={runWarnings} />
            <RunDownloads
              outputs={outputs}
              resultNote={
                folderWrite !== undefined && (
                  <FolderWriteNote write={folderWrite} />
                )
              }
            />
            {completion.backupHook !== undefined && (
              <div className={styles.callout}>
                <p className={styles.calloutLead}>Back up this exchange.</p>
                <p className={styles.small}>
                  This run changed the shared secret, so your backup is out of
                  date. Download a new one: it holds the secret in plain text,
                  so keep it where only you can read it.
                </p>
                {exportFailed && (
                  <Alert
                    role="alert"
                    color="error"
                    title="Could not save the backup"
                    mb="sm"
                  >
                    Nothing changed here; try again.
                  </Alert>
                )}
                <Button
                  mt="sm"
                  onClick={downloadUpdatedBackup}
                  loading={exportBusy}
                >
                  Download updated backup
                </Button>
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
              {load.record.label === ""
                ? "Run this exchange"
                : load.record.label}
            </h1>
            <p className={styles.sub}>
              Run this exchange again with the same partner, without a new
              invitation. Your partner must run their side at the same time.
            </p>
            {reinvite !== undefined ? (
              // A re-invite has superseded the failure: the record is rotated to the
              // fresh secret and its consumed failure cleared, so the stale tier alert
              // and its recovery are gone -- the operator forwards the fresh invitation
              // and the next run derives from the new secret.
              <ReinvitePanel
                record={load.record}
                reinvite={reinvite}
                panelRef={reinvitePanelRef}
              />
            ) : (
              failure !== undefined && (
                <>
                  <Alert
                    role="alert"
                    color="error"
                    title={failure.title}
                    mb="md"
                  >
                    <FailureBody failure={failure} />
                  </Alert>
                  {/* Below the failure, not in place of it: a run that stopped
                      after sending raises its own notice when it could not file
                      the disclosure, and that notice speaks for a run with no
                      completion surface to show it on. */}
                  <RunWarningsAlert warnings={runWarnings} />
                  {/* The recovery is the whole of what a compromise response
                      withholds: every branch of it either mints or asks a gate
                      the operator has answered. The failure's own account of
                      what happened stays above it. */}
                  {!compromiseResponse &&
                    failure.partnerCertificate !== undefined && (
                      <PartnerCertificateTrustPanel
                        record={load.record}
                        runInFlight={runInFlight || running}
                        onTrust={trustPartnerCertificate}
                      />
                    )}
                  {!compromiseResponse && (
                    <FailureRecovery
                      failure={failure}
                      record={load.record}
                      confirmationGated={confirmationGated}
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
                      onStopRunAndReinvite={() =>
                        stopRunAndReinvite("recovery")
                      }
                      onResolveConfirmation={resolveConfirmation}
                    />
                  )}
                </>
              )
            )}
            {reinvite === undefined &&
              recordedCertificateRefusal !== undefined &&
              !compromiseResponse && (
                <>
                  <Alert
                    color="warn"
                    title={recordedCertificateRefusal.failure.title}
                    mb="md"
                  >
                    {recordedCertificateRefusal.failure.message}
                  </Alert>
                  {recordedCertificateRefusal.failure.recovery ===
                    "trust-certificate" && (
                    <PartnerCertificateTrustPanel
                      record={load.record}
                      runInFlight={runInFlight || running}
                      onTrust={trustPartnerCertificate}
                    />
                  )}
                </>
              )}
            {compromiseResponse && (
              <CompromiseResponsePanel
                unsaved={compromiseWriteFailed}
                // The acknowledgement waits out the answer's own write, which it
                // cannot be taken ahead of.
                clearing={clearingStanding || respondingCompromise}
                clearFailed={clearStandingFailed}
                onAcknowledge={() => clearStanding(true)}
              />
            )}
            {showStanding && !compromiseResponse && (
              <StandingConditionSection
                record={load.record}
                view={standingView}
                settled={standingSettled}
                clearing={clearingStanding}
                clearFailed={clearStandingFailed}
                reinviting={reinviting}
                runInFlight={runInFlight}
                runHolder={runHolder}
                reinviteFailure={managedReinviteFailureAt(recovery, "recovery")}
                reinviteHeldByFailure={failureHoldsReinvite}
                onReinvite={() => reinviteNow("recovery")}
                onStopRunAndReinvite={() => stopRunAndReinvite("recovery")}
                onClear={() => clearStanding(false)}
                onResolve={resolveStanding}
              />
            )}
            {!hasFolder && folderGrantable && (
              <WorkingFolderPrompt onGrant={grantWorkingFolder} />
            )}
            {!hasFolder && !folderGrantable && (
              <div className={styles.callout}>
                <p className={styles.calloutLead}>Choose your input file.</p>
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
                proposal={load.localState.termsProposal}
                matchingKeyTurnedOff={matchingKeyTurnedOffByWrite(load.record, {
                  scope: "apply",
                  partnerTerms: load.localState.termsProposal.partnerTerms,
                })}
                busy={termsProposal.kind === "busy"}
                failure={
                  termsProposal.kind === "failed"
                    ? termsProposal.failure
                    : undefined
                }
                onApply={() => void settleTermsProposal(true)}
                onDecline={() => void settleTermsProposal(false)}
              />
            )}
            {termsChangeQuestion !== undefined && (
              <TermsChangeQuestion
                change={termsChangeQuestion.change}
                matchingKeyTurnedOff={termsChangeQuestion.matchingKeyTurnedOff}
                onAnswer={termsChangeQuestion.answer}
              />
            )}
            {relayUrlHold !== undefined && (
              <Alert color="warn" title={RELAY_URL_HOLD_TITLE} mb="md">
                {relayUrlHoldMessage(relayUrlHold)} Backing it up and exporting
                it for the command line wait for the same fix.
              </Alert>
            )}
            <p>
              <Button
                onClick={startRun}
                loading={running || preparingRun}
                disabled={
                  runInputSource === undefined ||
                  !online ||
                  relayUrlHold !== undefined
                }
              >
                Run exchange
              </Button>
            </p>
            {!online && (
              <p className={styles.sub}>
                {OFFLINE_EXCHANGE_REASON} Everything else here is available.
              </p>
            )}
            {running && (
              <p className={styles.sub}>
                Connecting to your partner and running the exchange. Keep this
                tab open.
              </p>
            )}
            {running && matching !== undefined && (
              <p className={styles.sub}>{describeResolvedMatching(matching)}</p>
            )}
            <BackupPanel
              marker={load.backupMarker}
              busy={exportBusy}
              failed={exportFailed}
              runInFlight={runInFlight}
              scheduleOn={load.record.schedule !== undefined}
              withheld={relayUrlHold !== undefined}
              onBackUp={backUp}
            />
            {managedSftpRunTarget(load.record) !== undefined && (
              <ManagedSftpSignInKey
                id={load.record.id}
                commandLineCredential={sftpDocumentNamesCredential(
                  load.record.exchangeFile,
                )}
              />
            )}
            <ManagedCronExportPanel
              record={load.record}
              runInFlight={runInFlight}
            />
            <ManagedExchangeDetail
              record={load.record}
              host={host}
              accountingRead={accountingRead}
              unfiledDisclosureRead={reads.unfiled}
              unrecordedRunFlagged={managedUnrecordedRunFlagged(reads, id)}
              parkedResultsRead={parkedResultsRead}
              onReinviteToChangeTerms={() => reinviteNow("detail")}
              recordChanged={rereadRecord}
              canReinvite={canReinviteFromRecord(load.record)}
              onStopRunAndReinvite={() => stopRunAndReinvite("detail")}
              onRecheckRunLock={() => void recheckRunLock()}
              // The failed alert renders here only when the detail section triggered
              // the mint, so it and the failure-path recovery do not both show it.
              reinviteFailure={managedReinviteFailureAt(recovery, "detail")}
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
                onDeleted={() => void navigate({ to: "/saved" })}
              />
            </div>
            {failure !== undefined && !managedRunRetryable(failure) && (
              <SavedExchangesFoot />
            )}
          </>
        )}
      </main>
      {hostKeyDialog}
    </AppPage>
  );
}
