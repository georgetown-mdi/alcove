import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";

import { UnusableInvitationError } from "@alcove/exchange-file/unusableInvitation";

import { triggerBlobDownload } from "@components/blobDownload";

import {
  ManagedExchangeSecretChangedError,
  clearManagedExchangeStandingCondition,
  getManagedExchange,
  persistManagedExchangeWorkingDirectory,
  readRecordAndMarkBackedUp,
  trustManagedExchangePartnerCertificate,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import {
  dropMayHaveSentRun,
  fileUnfiledDisclosures,
  readUnfiledDisclosures,
} from "@psi/unfiledDisclosureStore";
import { clearParkedResults } from "@psi/parkedResultsStore";
import { exportManagedBackup } from "@psi/managed/managedExchangeExport";
import { resetDisclosureAccounting } from "@psi/disclosureAccountingStore";
import { routeConfirmationReply } from "@psi/managed/managedFailureConfirmation";

import {
  ManagedExchangeLockUnavailableError,
  withManagedExchangeLock,
} from "@psi/managed/managedExchangeLock";
import {
  ManagedReinviteTermsRefusedError,
  canReinviteFromRecord,
} from "@psi/managed/managedReinvite";
import {
  runnableManagedExchange,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import { MANAGED_EXCHANGE_ARTIFACT_MIME } from "@psi/managed/managedExchangeArtifact";
import { ManagedPartnerCertificateRefusalChangedError } from "@psi/managed/managedRecordPartnerCertificate";
import { ManagedSignalingEndpointRefusedError } from "@psi/managed/managedRendezvous";
import { checkManagedSftpServerKey } from "@psi/managed/managedSftpRun";
import { raisedStandingCondition } from "@psi/managed/managedRecordLastRun";
import { stopWaitingManagedWindowRun } from "@psi/managed/managedWindowRuns";

import {
  chooseManagedWorkingDirectory,
  storedWorkingDirectoryUsable,
  workingDirectoryGrantSupported,
} from "@psi/managed/managedWorkingDirectory";

import { getManagedLocalState } from "@psi/managed/managedLocalState";
import { managedRerunCompletion } from "@psi/managed/managedCompletionSurface";
import { reinviteManagedExchange } from "@psi/managed/managedReinviteDriver";
import { whenDiagnostic } from "@utils/diagnostics";

import {
  applyManagedTermsProposal,
  declineManagedTermsProposal,
} from "@psi/managed/managedTermsProposal";

import {
  attendedRun,
  clearAttendedRunFailure,
  clearHeldRuns,
  leaveAttendedRun,
  noteHeldFileDownloaded,
  noteSignInNotSavedShown,
  onAttendedRunRecordRead,
  stopAttendedRun,
  subscribeAttendedRuns,
} from "./attendedRuns";
import { askAboutServerKey } from "./managedRunQuestions";
import { lastRunPartnerName } from "./managedDetailModel";
import { launchAttendedRun } from "./attendedRunLauncher";
import { termsProposalFailureText } from "./managedTermsChangeModel";
import { useManagedRunInFlight } from "./useManagedRunInFlight";

import {
  MANAGED_RUN_INITIAL,
  managedRunAwaitingPartner,
  managedRunCompletion,
  managedRunInProgress,
  managedRunLiveFailure,
} from "./managedRunModel";
import {
  MANAGED_RUN_SURFACE_INITIAL,
  managedRunInputSource,
  managedRunSurfaceReducer,
} from "./managedRunSurfaceModel";
import {
  managedReinviteInFlight,
  managedReinviteTermsRefusal,
} from "./managedRunRecoveryModel";
import { useManagedSurfaceReads } from "./useManagedSurfaceReads";
import { useStoreRefresh } from "./useStoreRefresh";

import type { AttendedSftpSignIn } from "./attendedRunLauncher";
import type { DivergentPartnerCertificate } from "@alcove/exchange/signingChecks";
import type { ManagedBackupMarker } from "@psi/managed/managedBackupState";
import type { ManagedExchangeLocalEditsSource } from "@psi/managed/managedRecordLocalEdits";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedInputSource } from "@psi/managed/managedInputHandle";
import type { ManagedRunHolder } from "./managedRunHolder";
import type { ManagedRunState } from "./managedRunModel";
import type { ManagedRunSurfaceState } from "./managedRunSurfaceModel";
import type { ManagedSftpKeyCheck } from "@psi/managed/managedSftpRun";
import type { ManagedTermsDecision } from "@psi/managed/managedTermsDecision";
import type { RunFileKind } from "@psi/parkedResults";

/** The kept proposal's change as its panel showed it, and the input file it was
 * decided over. */
interface ManagedTermsProposalApply {
  decision: ManagedTermsDecision;
  source: ManagedInputSource | undefined;
}

/** A reply to a failure gate's out-of-band confirmation. */
type ConfirmationReply = Parameters<typeof routeConfirmationReply>[0];

/** What {@link useManagedRunSurface} hands the run surface: the composed state,
 * the readings and choices that live beside it, and every command the surface's
 * controls take. */
export interface ManagedRunSurfaceHost {
  /** The page's own composed state. */
  state: ManagedRunSurfaceState;
  /** The run this page shows, which goes on without it
   * ({@link ./attendedRuns.ts}). */
  runState: ManagedRunState;
  /** Whether a run of this exchange is in flight anywhere this browser profile
   * can see (see {@link useManagedRunInFlight}). */
  runInFlight: boolean;
  /** Whether the run lock reads as held, apart from this surface's own run state:
   * a finished run's completion screen reads it, since that run released the
   * lock before its outputs reached the screen. */
  runLockHeld: boolean;
  /** Which run holds the exchange, as the last reading saw it; `undefined`
   * where none does. The re-invite and relay controls state it. */
  runHolder: ManagedRunHolder | undefined;
  /** Which run this page did not start is going; `undefined` where none is. */
  otherRun: ManagedRunHolder | undefined;
  /** Whether the run this page shows has not met the partner yet. */
  waitingForPartner: boolean;
  /** Re-read the run lock now, for a control acting on {@link runHolder}. */
  recheckRunLock: () => Promise<boolean>;
  /** Report that an operation taking the run lock found it held. */
  runLockRefused: () => void;
  /** The input file the operator chose, on a browser that cannot grant a folder. */
  reselected: File | undefined;
  /** Choose the input file for the next run. */
  reselect: (file: File) => void;
  /** Whether the record has a working folder this browser can use. */
  hasFolder: boolean;
  /** Whether this browser can grant a site a folder at all. */
  folderGrantable: boolean;
  /** Where the next run reads its input; undefined while neither is available. */
  runInputSource: ManagedInputSource | undefined;
  /** Whether a run this window started is in progress. */
  running: boolean;
  /** The live failure of the run, if it failed. */
  liveFailure: ReturnType<typeof managedRunLiveFailure>;
  /** What the run finished with, once it has. */
  runCompletion: ReturnType<typeof managedRunCompletion>;
  /** Whether a re-invite is being minted. */
  reinviting: boolean;
  /** The completion surface's backup affordance for a finished run. */
  completion: ReturnType<typeof managedRerunCompletion>;
  /** Start a run. `pressAsked` is whether the Run press already asked for the
   * working folder's permission, so the run only checks it, and
   * `sftpSignIn` is what the operator gave an SFTP run to sign in with. */
  run: (pressAsked?: boolean, sftpSignIn?: AttendedSftpSignIn) => void;
  /** Why the sign-in the run was given was not saved, where this page shows
   * that and has not yet. */
  signInNotSaved: string | undefined;
  /** This page shows {@link signInNotSaved}. */
  signInNotSavedShown: () => void;
  /** Stop the run in progress ({@link stopAttendedRun}). */
  stopRun: () => void;
  /** Download a backup. */
  backUp: () => void;
  /** Download the backup a finished run made current. */
  downloadUpdatedBackup: () => void;
  /** Mint a fresh invitation, from the recovery or the detail section. */
  reinviteNow: (source: "recovery" | "detail") => void;
  /** Stop this window's run waiting for the partner, then mint. */
  stopRunAndReinvite: (source: "recovery" | "detail") => void;
  /** Route the reply to the live failure's confirmation gate. */
  resolveConfirmation: (outcome: ConfirmationReply) => void;
  /** Clear the standing condition the page shows. Where the store holds
   * another one, nothing is written and the page adopts the stored record. */
  clearStanding: () => void;
  /** Route the reply to the standing condition's confirmation gate. */
  resolveStanding: (outcome: ConfirmationReply) => void;
  /** Make the fingerprint the stored record's last run refused the
   * exchange's partner pin, only while the stored refusal holds the two
   * fingerprints of `shown`, the refusal the page displayed, and the stored
   * record still pins the fingerprint that refusal was checked against;
   * rejects where nothing was written. Where the stored refusal differs, it
   * adopts the stored record first and rejects with
   * {@link ManagedPartnerCertificateRefusalChangedError}. */
  trustPartnerCertificate: (
    shown: DivergentPartnerCertificate,
  ) => Promise<void>;
  /** Persist an edit to the record's local fields, and with it any API token
   * of its provider TURN key, resolving to the record as stored; rejects when
   * it did not save. */
  saveLocalFields: (
    edits: ManagedExchangeLocalEditsSource,
    turnProviderToken?: string,
  ) => Promise<ManagedExchangeRecord>;
  /** Whether the SFTP server's key is being read or asked about, apart from a
   * run. */
  checkingSftpServerKey: boolean;
  /** Read the key of the stored exchange's SFTP server and ask the operator,
   * over whichever page is open by then, whether to trust it; rejects where it
   * was not read. */
  checkSftpServerKey: () => Promise<ManagedSftpKeyCheck>;
  /** Ask for a working folder and persist the grant. MUST reach the picker
   * without an intervening await: the browser grants a folder only under the
   * operator's own gesture. Resolves unchanged where they dismissed the picker,
   * and rejects where the grant or its write failed. */
  grantWorkingFolder: () => Promise<void>;
  /** Drop the record's working folder; rejects on a store failure. */
  stopUsingWorkingFolder: () => Promise<void>;
  /** File the disclosures the unfiled-run note retained, then re-read; rejects
   * where the store refused it or the accounting cannot be appended to. */
  fileUnfiled: () => Promise<void>;
  /** Remove the entry of the run that may have sent at `at`, which the operator
   * has checked. Resolves false, removing nothing, while a run of the exchange
   * holds its lock; rejects where the removal fails. */
  removeMayHaveSentRun: (at: string) => Promise<boolean>;
  /** Delete the accounting this build cannot read, then re-read; rejects on a
   * store failure. */
  resetAccounting: () => Promise<void>;
  /** Read the accounting again after a read that never reached the store. */
  retryAccountingRead: () => void;
  /** Read the parked results again after a read that never reached the store. */
  retryParkedResultsRead: () => void;
  /** Delete the parked results, drop the files this window offers of the
   * exchange's runs ({@link clearHeldRuns}), then re-read; rejects, dropping
   * nothing, on a store failure. */
  clearParked: () => Promise<void>;
  /** The operator followed the completion screen's link to a file. */
  fileDownloaded: (kind: RunFileKind) => void;
  /** Drop the store's unrecorded-run flag once its alert has rendered. */
  dropUnrecordedRunFlag: () => void;
  /** Accept or decline the stored terms proposal. */
  settleTermsProposal: (
    answer: "decline" | ManagedTermsProposalApply,
  ) => Promise<void>;
  /** Load the record again after a change elsewhere on the page wrote it. */
  rereadRecord: () => void;
  /** Drop the compromise advice once the partner's new invitation is taken. */
  invitationTaken: () => void;
  /** Adopt the record the configuration surface saved. */
  editConfiguration: (configuration: ManagedExchangeRecord) => void;
}

/**
 * The attended run surface's state and commands for managed exchange `id`: the
 * record load, the store reads beside it, the window's run of the exchange, and
 * every recovery and export the surface offers. The run is the window's, not the
 * page's ({@link ./attendedRuns.ts}): leaving the page stops nothing, and a page
 * opened during a run shows it as it stands.
 */
export function useManagedRunSurface(id: string): ManagedRunSurfaceHost {
  const [reselected, setReselected] = useState<File>();
  const [checkingSftpServerKey, setCheckingSftpServerKey] = useState(false);
  const [surfaceState, dispatchSurface] = useReducer(
    managedRunSurfaceReducer,
    MANAGED_RUN_SURFACE_INITIAL,
  );
  const { load, recovery, reads, exports } = surfaceState;
  const shownRun = useSyncExternalStore(
    subscribeAttendedRuns,
    () => attendedRun(id),
    () => undefined,
  );
  const runState = shownRun?.state ?? MANAGED_RUN_INITIAL;
  const exportBusy = exports.export.kind === "busy";
  const runnable = load.kind === "runnable" ? load : undefined;
  const record = runnable?.record;
  const localState = runnable?.localState;
  // Every store write this surface makes keeps the secret the record it read
  // holds -- a rotation, a local-fields edit, a folder grant -- so adopting the
  // returned record restates what this surface holds rather than admitting a
  // shape it has no controls for.
  const adoptRecord = useCallback(
    (updated: ManagedExchangeRecord) =>
      dispatchSurface({
        type: "record-adopted",
        record: runnableManagedExchangeOrRefuse(updated),
      }),
    [],
  );
  const running = managedRunInProgress(runState);
  const runCompletion = managedRunCompletion(runState);
  const finishedAt = runCompletion?.finishedAt;
  const liveFailure = managedRunLiveFailure(runState);
  // The notes beside the exports, the re-invite mint below and the relay form
  // read one in-flight signal, which sees a run started anywhere in this browser
  // profile -- here, in a second tab, or by the scheduled runtime -- not just the
  // one this surface started. The completion screen's note reads the lock alone:
  // its run released the lock before the outputs were shown.
  const {
    inFlight: runInFlight,
    lockHeld: runLockHeld,
    holder: runHolder,
    otherRun,
    windowStage,
    recheckLock,
    lockRefused,
  } = useManagedRunInFlight(id, running);
  const answering = recovery.compromiseAnswer === "writing";
  const clearingStanding = recovery.standing.clear.kind === "clearing";
  const reinviting = managedReinviteInFlight(recovery);

  // Which run this page has shown the state of: nothing of a run shows while the
  // record loads.
  const runKey = shownRun?.key;
  const loadKind = useRef(load.kind);
  const runSeen = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    loadKind.current = load.kind;
    runSeen.current = load.kind === "loading" ? undefined : runKey;
  }, [load.kind, runKey]);
  useEffect(
    () => () => {
      if (runSeen.current !== undefined) leaveAttendedRun(runSeen.current);
    },
    [],
  );
  // A page with no record to run has no completion screen, and lists the files.
  useEffect(() => {
    if (runKey !== undefined && load.kind !== "loading" && record === undefined)
      leaveAttendedRun(runKey);
  }, [runKey, load.kind, record, runState.phase.kind]);

  useEffect(
    () =>
      onAttendedRunRecordRead(id, (read) => {
        // Rendered before the failure that follows it, whose controls read the
        // record. The page's own first read may have been made before the run's.
        flushSync(() =>
          dispatchSurface(
            loadKind.current === "loading"
              ? { type: "record-read-requested" }
              : read,
          ),
        );
      }),
    [id],
  );

  useEffect(() => {
    let live = true;
    Promise.all([getManagedExchange(id), getManagedLocalState(id)])
      .then(([loaded, local]) => {
        if (live)
          dispatchSurface({
            type: "record-read",
            record: loaded,
            localState: local,
          });
      })
      .catch(() => {
        if (live) dispatchSurface({ type: "record-read-failed" });
      });
    return () => {
      live = false;
    };
  }, [id, load.reads]);

  const refreshesStarted = useRef(0);
  const refresh = useCallback(() => {
    refreshesStarted.current += 1;
    const number = refreshesStarted.current;
    // Dispatched before the read starts, so the reducer sees this refresh in
    // order with every change the page takes.
    dispatchSurface({ type: "record-refresh-started", refresh: number });
    // A read that fails, or finds no record to run, leaves the page as it is:
    // replacing it would drop the edits open on it.
    Promise.all([getManagedExchange(id), getManagedLocalState(id)])
      .then(([stored, local]) => {
        // A run in progress here holds the record it was launched with.
        if (managedRunInProgress(attendedRun(id)?.state ?? MANAGED_RUN_INITIAL))
          return;
        if (stored !== undefined && runnableManagedExchange(stored))
          dispatchSurface({
            type: "record-refreshed",
            refresh: number,
            record: stored,
            localState: local,
          });
      })
      .catch(() => undefined);
  }, [id]);
  useStoreRefresh(refresh);

  const { dropUnrecordedRunFlag } = useManagedSurfaceReads(
    id,
    reads,
    finishedAt,
    liveFailure?.runNumber,
    load.refresh?.started ?? 0,
    dispatchSurface,
  );

  // With a usable working folder the run reads its input from it (attended, so a
  // gone permission may be re-prompted once). A browser that can grant a folder
  // runs from one and asks for it until it is chosen; one that cannot has the
  // operator choose the file each run.
  const folder = record?.workingDirectoryHandle;
  const usableFolder = storedWorkingDirectoryUsable(folder)
    ? folder
    : undefined;
  const hasFolder = usableFolder !== undefined;
  const folderGrantable = workingDirectoryGrantSupported();

  const runInputSource = managedRunInputSource({
    recordLoaded: record !== undefined,
    usableFolder,
    folderGrantable,
    chosenFile: reselected,
  });

  const signInNotSavedShown = useCallback(
    () => noteSignInNotSavedShown(id),
    [id],
  );

  function run(pressAsked = false, sftpSignIn?: AttendedSftpSignIn) {
    const chosen = runInputSource;
    if (record === undefined || chosen === undefined || running) return;
    const source: ManagedInputSource =
      pressAsked && chosen.kind === "folder"
        ? { ...chosen, pressAsked: true }
        : chosen;
    dispatchSurface({ type: "run-started" });
    launchAttendedRun({
      record,
      source,
      ...(sftpSignIn !== undefined && { sftpSignIn }),
    });
  }

  const downloadArtifact = (fileName: string, content: string) =>
    triggerBlobDownload(fileName, content, MANAGED_EXCHANGE_ARTIFACT_MIME);

  // The backup reads the record fresh from the store and marks it in one atomic step
  // (readRecordAndMarkBackedUp), so a mount-time React snapshot -- with a
  // pre-rotation secret -- is never what it serializes or the marker attests. A
  // run in flight does not withhold it: the run's rotation clears the marker this
  // step sets, so the file it leaves reads as stale once that run lands.
  const exportDeps = {
    readAndMark: readRecordAndMarkBackedUp,
    download: downloadArtifact,
    now: () => new Date(),
  };

  function backUp() {
    if (record === undefined || exportBusy) return;
    dispatchSurface({ type: "export-started" });
    void exportManagedBackup(record.id, exportDeps).then(
      (result) =>
        dispatchSurface({
          type: "backup-exported",
          marker: downloadedMarker(result),
        }),
      () => dispatchSurface({ type: "export-failed" }),
    );
  }

  // The run just rotated the secret, so the previous backup is stale; the completion
  // surface offers "download updated backup", which reads the just-rotated secret
  // fresh from the store and marks the backup current (returning the exchange to
  // green). It reads by id, never the mount-time React record, so it exports the
  // rotated secret the store now holds.
  const completion =
    record === undefined
      ? managedRerunCompletion()
      : managedRerunCompletion({
          downloadUpdatedBackup: () =>
            exportManagedBackup(record.id, exportDeps).then(
              ({ accountingLeftOut }) => accountingLeftOut === true,
            ),
        });

  // Drive the completion surface's refreshed backup with the shared busy/failure
  // state, so a failed export shows without claiming the backup was taken.
  function downloadUpdatedBackup() {
    if (completion.backupHook === undefined || exportBusy) return;
    dispatchSurface({ type: "export-started" });
    void completion.backupHook.downloadUpdatedBackup().then(
      (accountingLeftOut) =>
        dispatchSurface({ type: "export-finished", accountingLeftOut }),
      () => dispatchSurface({ type: "export-failed" }),
    );
  }

  // Fast re-invite: compose a fresh invitation from the record's OWN document (terms
  // and locator), persist the fresh secret onto the record, and hand the operator the
  // shareable artifacts to forward out-of-band. The operator re-authors nothing. The
  // driver returns the rotated record; adopting it drops the stale in-memory secret so
  // a subsequent run derives the rendezvous from the fresh one, and clearing the
  // consumed failure shows "fresh invitation sent" rather than the recovered tier.
  function reinviteNow(source: "recovery" | "detail") {
    // Closed at the mint rather than at each control that reaches it: a run in
    // flight is connecting on the secret the mint replaces. It is a second check
    // over the driver's own refusal, which is decided on the lock a run holds.
    if (record === undefined || reinviting || runInFlight) return;
    mint(record, source, false);
  }

  // The stop control: end this window's run while it still waits for the
  // partner, then mint with the lock requested queued, so the mint takes the
  // lock the stopped run releases before any later scheduled attempt can. A
  // run past that point keeps going, and the next reading states it.
  function stopRunAndReinvite(source: "recovery" | "detail") {
    if (record === undefined || reinviting) return;
    if (stopWaitingManagedWindowRun(record.id) !== "stopped") {
      void recheckLock();
      return;
    }
    mint(record, source, true);
  }

  function mint(
    from: ManagedExchangeRecord,
    source: "recovery" | "detail",
    afterStop: boolean,
  ) {
    dispatchSurface({ type: "reinvite-started", site: source });
    void (async () => {
      try {
        // The controls above render from a poll, so a run started since the last
        // reading is still news here; re-reading also puts the reason on screen. A
        // run this reading still misses is refused by the driver, which takes the
        // run's lock. After a stop the lock is still held by the run unwinding,
        // and the mint queues for it instead.
        if (!afterStop && (await recheckLock())) {
          dispatchSurface({ type: "reinvite-held-by-run" });
          return;
        }
        const result = await reinviteManagedExchange(
          from.id,
          afterStop ? {} : { ifAvailable: true },
        );
        dispatchSurface({
          type: "reinvite-composed",
          reinvite: result.reinvite,
          record: runnableManagedExchangeOrRefuse(result.record),
        });
        clearAttendedRunFailure(from.id);
      } catch (error) {
        if (error instanceof ManagedExchangeLockUnavailableError) {
          // The reading counts as held until the next poll, which then says
          // which run holds the exchange.
          lockRefused();
          dispatchSurface({ type: "reinvite-held-by-run" });
        } else if (error instanceof ManagedExchangeSecretChangedError) {
          dispatchSurface({ type: "reinvite-failed", cause: "secret-changed" });
          dispatchSurface({ type: "record-read-requested" });
        } else if (error instanceof ManagedReinviteTermsRefusedError) {
          dispatchSurface({
            type: "reinvite-failed",
            ...managedReinviteTermsRefusal(from, error.reasons, Date.now()),
          });
        } else if (error instanceof UnusableInvitationError) {
          dispatchSurface({
            type: "reinvite-failed",
            cause: "unusable-setting",
            stated: error.stated,
            kinds: error.kinds,
          });
        } else {
          whenDiagnostic(() => console.error(error));
          dispatchSurface({
            type: "reinvite-failed",
            cause:
              error instanceof ManagedSignalingEndpointRefusedError
                ? "saved-server-refused"
                : "other",
          });
        }
      }
    })();
  }

  // The operator's suspected-compromise answer, from either gate:
  // turning the schedule off is all it stores. The write starts before the stop,
  // in one synchronous step: a stopped scheduled attempt's window reads the
  // record again before its next attempt, and must find the schedule off.
  function respondCompromise() {
    if (record === undefined || answering) return;
    const scheduleOff = updateManagedExchangeLocalFields(record.id, {
      schedule: null,
    });
    dispatchSurface({
      type: "compromise-answered",
      answer: "writing",
      run: stopWaitingManagedWindowRun(record.id),
    });
    void scheduleOff
      .then((updated) => {
        adoptRecord(updated);
        dispatchSurface({ type: "compromise-answered", answer: "written" });
      })
      .catch((error) => {
        whenDiagnostic(() => console.error(error));
        dispatchSurface({ type: "compromise-answered", answer: "failed" });
      });
  }

  // The two-outcome gate: a confirmed real partner-side failure proceeds to re-invite;
  // a suspected compromise turns the schedule off and mints nothing. The
  // inviter side mints the fresh invitation right away; the acceptor side cannot
  // mint one from its mirrored document, so the gated recovery names asking the
  // partner instead.
  function resolveConfirmation(outcome: ConfirmationReply) {
    if (routeConfirmationReply(outcome) === "compromise-response") {
      respondCompromise();
      return;
    }
    dispatchSurface({
      type: "confirmation-granted",
      runNumber: liveFailure?.runNumber,
    });
    if (record !== undefined && canReinviteFromRecord(record))
      reinviteNow("recovery");
  }

  // The standing condition's clear-and-acknowledge: the operator's own act, and the
  // only clearance a page offers (a re-invite drops the condition in its own rotation
  // write, and deleting the exchange takes it with the record). The re-invite stays
  // offered afterwards, which is why the section holds its place rather than
  // disappearing on the write.
  function clearStanding() {
    if (record === undefined || clearingStanding) return;
    const condition = raisedStandingCondition(record);
    if (condition === undefined) return;
    dispatchSurface({ type: "standing-clear-started" });
    clearManagedExchangeStandingCondition(record.id, condition.since)
      .then((updated) => {
        if (raisedStandingCondition(updated) !== undefined) {
          adoptRecord(updated);
          dispatchSurface({ type: "standing-clear-superseded" });
          return;
        }
        dispatchSurface({
          type: "standing-cleared",
          since: condition.since,
          record: runnableManagedExchangeOrRefuse(updated),
        });
      })
      .catch((error) => {
        whenDiagnostic(() => console.error(error));
        dispatchSurface({ type: "standing-clear-failed" });
      });
  }

  // The standing condition's two-outcome gate, the same routing the live Tier-2
  // failure takes: a confirmed partner-side failure clears the condition, and a
  // suspected compromise clears nothing and routes to the compromise response.
  function resolveStanding(outcome: ConfirmationReply) {
    if (routeConfirmationReply(outcome) === "compromise-response") {
      respondCompromise();
      return;
    }
    clearStanding();
  }

  // A refusal replaced in the store after the page showed it writes nothing:
  // the page adopts the stored record, so the panel shows the refusal on file,
  // and the rejection still reaches the panel to say the refusal changed.
  async function trustPartnerCertificate(
    shown: DivergentPartnerCertificate,
  ): Promise<void> {
    if (record === undefined) return;
    try {
      adoptRecord(
        await trustManagedExchangePartnerCertificate(record.id, shown),
      );
    } catch (error) {
      if (error instanceof ManagedPartnerCertificateRefusalChangedError) {
        const stored = await getManagedExchange(record.id);
        if (stored === undefined || !runnableManagedExchange(stored))
          throw new Error(
            `managed exchange ${record.id} could not be read after its refusal changed`,
          );
        adoptRecord(stored);
      }
      throw error;
    }
  }

  // Persist an in-place edit to the local fields (label, max-token-age policy)
  // through the single-transaction store path, then adopt the returned record so
  // the surface reflects the edit -- including the conservatively re-derived
  // `expires` an age-policy edit produces. The detail editor shows the failure;
  // rethrowing keeps its form and its "not saved" message accurate.
  async function saveLocalFields(
    edits: ManagedExchangeLocalEditsSource,
    turnProviderToken?: string,
  ): Promise<ManagedExchangeRecord> {
    if (record === undefined) throw new Error("no exchange is loaded");
    const updated = await updateManagedExchangeLocalFields(
      record.id,
      edits,
      turnProviderToken,
    );
    adoptRecord(updated);
    return updated;
  }

  async function checkSftpServerKey(): Promise<ManagedSftpKeyCheck> {
    setCheckingSftpServerKey(true);
    try {
      const checked = await checkManagedSftpServerKey(
        id,
        askAboutServerKey({
          label: record?.label ?? "",
          partnerName: lastRunPartnerName(surfaceState.reads.accounting.read),
        }),
      );
      if (checked.kind === "confirmed") adoptRecord(checked.record);
      if (checked.kind === "same" || checked.kind === "changed") refresh();
      return checked;
    } finally {
      setCheckingSftpServerKey(false);
    }
  }

  // The picker is reached with no awaited work in front of it: a browser hands a
  // site a folder only under the operator's own gesture, and an await before the
  // call spends it. A dismissed picker yields no handle and changes nothing.
  function grantWorkingFolder(): Promise<void> {
    const held = record;
    if (held === undefined) return Promise.resolve();
    return chooseManagedWorkingDirectory().then(async (directory) => {
      if (directory === undefined) return;
      adoptRecord(
        await persistManagedExchangeWorkingDirectory(held.id, directory),
      );
    });
  }

  async function stopUsingWorkingFolder(): Promise<void> {
    if (record === undefined) return;
    adoptRecord(await persistManagedExchangeWorkingDirectory(record.id, null));
  }

  // Queue a fresh read of the accounting, dropping the standing verdict as it
  // goes: the section returns to its in-flight state rather than rendering the
  // previous verdict and its buttons under a click that has already been taken --
  // which displays as an inert control, beside an irreversible one.
  function readAccountingAgain(): void {
    dispatchSurface({ type: "accounting-read-requested" });
  }

  // File the records the unfiled-run note retained, then read both again so the
  // section shows what the store holds afterwards: a filing that did not take
  // leaves the shortfall standing rather than an entry that is not there.
  async function fileUnfiled(): Promise<void> {
    await fileUnfiledDisclosures(id);
    readAccountingAgain();
  }

  // Under the run lock, since a run's entry is the only statement of it until
  // the run ends. The note alone is read again, so the section stays on screen.
  async function removeMayHaveSentRun(at: string): Promise<boolean> {
    try {
      await withManagedExchangeLock(id, () => dropMayHaveSentRun(id, at), {
        ifAvailable: true,
      });
    } catch (error) {
      if (error instanceof ManagedExchangeLockUnavailableError) {
        lockRefused();
        return false;
      }
      whenDiagnostic(() => console.error(error));
      throw error;
    }
    dispatchSurface({
      type: "unfiled-disclosures-read",
      read: await readUnfiledDisclosures(id),
    });
    return true;
  }

  // Destroy the accounting this build cannot read, then re-read it: the surface
  // shows what the store holds afterwards, so a delete that did not take leaves
  // the unreadable state standing rather than a stale empty one.
  async function resetAccounting(): Promise<void> {
    await resetDisclosureAccounting(id);
    readAccountingAgain();
  }

  // Read the accounting again after a read that never reached the store. It is
  // offered instead of asking for a page reload because a reload ends a run in
  // progress, while the blocked-open condition this recovers from clears on its
  // own as soon as the other tab's connection yields.
  function retryAccountingRead(): void {
    readAccountingAgain();
  }

  // Read the parked results again after a read that never reached the store,
  // dropping the standing verdict as it goes so the section returns to its
  // in-flight state rather than rendering a notice under a click already taken.
  // Offered instead of a page reload for the reason the accounting's retry is:
  // a reload ends a run in progress, and the blocked-open condition it recovers
  // from clears on its own.
  function retryParkedResultsRead(): void {
    dispatchSurface({ type: "parked-results-read-requested" });
  }

  // Read the store again after the answer, so the surface shows the terms the
  // exchange now holds and the proposal is gone.
  async function settleTermsProposal(
    answer: "decline" | ManagedTermsProposalApply,
  ): Promise<void> {
    const proposal = localState?.termsProposal;
    if (record === undefined || proposal === undefined) return;
    dispatchSurface({ type: "terms-proposal-started" });
    try {
      if (answer === "decline")
        await declineManagedTermsProposal(record.id, proposal.proposedAt);
      else
        await applyManagedTermsProposal(
          record.id,
          proposal.proposedAt,
          answer.decision,
          answer.source,
        );
      dispatchSurface({ type: "terms-proposal-settled" });
      clearAttendedRunFailure(record.id);
    } catch (error) {
      whenDiagnostic(() => console.error(error));
      dispatchSurface({
        type: "terms-proposal-failed",
        failure: termsProposalFailureText(error),
      });
    }
  }

  // Remove everything this exchange's runs left in this browser and window, then
  // read the store again: what the section shows afterwards is what the store
  // holds, not an assumption that the delete took. A rejection reaches the
  // control, which keeps its confirm open and states the failure.
  async function clearParked(): Promise<void> {
    await clearHeldRuns(id, () => clearParkedResults(id));
    dispatchSurface({ type: "parked-results-read-requested" });
  }

  return {
    state: surfaceState,
    runState,
    runInFlight,
    runLockHeld,
    runHolder,
    otherRun,
    waitingForPartner:
      windowStage !== "exchanging" && managedRunAwaitingPartner(runState),
    recheckRunLock: recheckLock,
    runLockRefused: lockRefused,
    running,
    liveFailure,
    runCompletion,
    reinviting,
    reselected,
    reselect: setReselected,
    hasFolder,
    folderGrantable,
    runInputSource,
    completion,
    run,
    signInNotSaved:
      load.kind === "runnable" ||
      load.kind === "missing" ||
      load.kind === "unloadable"
        ? runState.signInNotSaved
        : undefined,
    signInNotSavedShown,
    stopRun: () => stopAttendedRun(id),
    backUp,
    downloadUpdatedBackup,
    reinviteNow,
    stopRunAndReinvite,
    resolveConfirmation,
    clearStanding,
    resolveStanding,
    trustPartnerCertificate,
    saveLocalFields,
    checkingSftpServerKey,
    checkSftpServerKey,
    grantWorkingFolder,
    stopUsingWorkingFolder,
    fileUnfiled,
    removeMayHaveSentRun,
    resetAccounting,
    retryAccountingRead,
    retryParkedResultsRead,
    clearParked,
    fileDownloaded: (kind) => {
      if (runKey !== undefined) noteHeldFileDownloaded(runKey, kind);
    },
    dropUnrecordedRunFlag,
    settleTermsProposal,
    rereadRecord: () => dispatchSurface({ type: "record-read-requested" }),
    invitationTaken: () => dispatchSurface({ type: "invitation-taken" }),
    editConfiguration: (configuration) =>
      dispatchSurface({ type: "configuration-edited", configuration }),
  };
}

/** The marker a download export stamped as of `backedUpAt` under `fileName`, for
 * the panel to show without a second store read. */
function downloadedMarker(exported: {
  backedUpAt: Date;
  fileName: string;
  accountingLeftOut?: true;
}): ManagedBackupMarker {
  return {
    backedUpAt: exported.backedUpAt.toISOString(),
    savedAs: { kind: "downloaded", fileName: exported.fileName },
    ...(exported.accountingLeftOut ? { accountingLeftOut: true } : {}),
  };
}
