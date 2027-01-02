import { useEffect, useMemo, useRef, useState } from "react";

import { Button, Group, VisuallyHidden } from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";

import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";

import { whenDiagnostic } from "@utils/diagnostics";

import {
  JobApiRequestError,
  createFetchJobApiClient,
  createServerJobReattachDriver,
  fetchSlotOccupancy,
  readWatchedRunError,
} from "@psi/jobClient/serverJobExchangeDriver";
import {
  clearAttachment,
  discardServerJob,
  readAttachment,
} from "@psi/jobClient/consoleJobAttachment";

import { appendSanitizedRunWarning } from "@psi/runWarnings";
import { fetchJobFolder } from "@psi/jobClient/jobFolder";
import { fetchWorkingFolderSettings } from "@psi/jobClient/workingFolderSettingsClient";

import { AnswerInPlace } from "@components/AnswerInPlace";
import { BusyButton } from "@components/BusyButton";
import { QuestionDialog } from "@components/QuestionDialog";
import { SpokenAlert } from "@components/SpokenAlert";
import { focusHeadingAbove } from "@components/focusWhenGone";
import styles from "@styles/app.module.css";

import {
  FINISHING_RECORD_TEXT,
  initialRun,
  runWithCompletion,
  runWithFailure,
  runWithFinishingRecord,
  runWithStage,
  runWithStages,
} from "@exchange/exchangeRun";
import { failureFor } from "@exchange/runFailure";

import {
  DISCARD_KEEPS_EXCHANGE_FILES,
  DiscardFolderList,
  discardFolderFor,
  useDiscardFolder,
} from "@exchange/discardFolder";
import {
  DonePanel,
  FailureBody,
  RunDownloads,
  RunWarningsAlert,
  recoveredExchangeHeading,
  runWarningsAnnouncement,
  untakenRecordConfirm,
} from "@exchange/RunSurface";
import { RecordDownload } from "@exchange/RecordDownload";
import { StatusPanel } from "@exchange/StatusPanel";
import { useJobExchangeRecordOffer } from "@exchange/useJobExchangeRecordOffer";

import { DiagnosticLogPanel } from "./DiagnosticLogPanel";
import { OPEN_THE_CONFIGURATION_FROM_THE_START_PAGE } from "./mountedConfiguration";
import { PartnerCertificateTrust } from "./PartnerCertificateTrust";
import { ReceiptDownload } from "./ReceiptDownload";
import { RecurringHandoff } from "./RecurringHandoff";
import { TermsChangeRecovery } from "./TermsChangeRecovery";
import { foundRunTrustAnsweredStep } from "./partnerCertificateRefusal";
import { reattachedRunState } from "./reattachedRunState";
import { recordInDownloads } from "./recordInDownloads";

import type { ReactNode } from "react";

import type { ConfigurationRewrites } from "./ConfigurationRewriteButton";
import type { ConsoleJobSeat } from "@psi/jobClient/consoleJobAttachment";
import type { DiscardFolder } from "@exchange/discardFolder";
import type { ExchangeRun } from "@exchange/exchangeRun";
import type { JobRunStatus } from "@psi/jobClient/serverJobExchangeDriver";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";
import type { PartnerCertificateTrustEnding } from "@psi/jobClient/partnerCertificateTrustClient";
import type { ReattachedRunState } from "@exchange/RunSurface";
import type { RunFailure } from "@exchange/runFailure";
import type { RunOutputs } from "@psi/runOutputs";

/**
 * The exchange the panel recovers: the job id to re-attach to and the seat that
 * heads its initial run. Read from the persisted attachment, or -- when this
 * browser holds none -- adopted from the slot-occupancy probe.
 */
interface RecoveryTarget {
  jobId: string;
  seat: ConsoleJobSeat;
}

/**
 * Resolve the exchange to recover: the persisted attachment when this browser has
 * one, else an occupancy probe of the console's single slot so a browser that
 * never started the exchange still sees it. A probe-adopted target is held in
 * component state only -- never written to storage -- until the operator acts
 * (re-attach or discard). Returns null when there is nothing to recover; the probe
 * fails safe to unoccupied, so a probe fault is treated as nothing to recover.
 */
async function resolveRecoveryTarget(
  signal: AbortSignal,
): Promise<{ target: RecoveryTarget; adoptedFromProbe: boolean } | null> {
  const stored = readAttachment();
  if (stored !== null)
    return {
      target: { jobId: stored.jobId, seat: stored.seat },
      adoptedFromProbe: false,
    };
  const occupancy = await fetchSlotOccupancy(signal);
  if (!occupancy.occupied) return null;
  return {
    target: { jobId: occupancy.id, seat: "inviter" },
    adoptedFromProbe: true,
  };
}

/** The exchange as the panel names it: one this browser started, or, where its
 * id came from the slot probe, one another browser may have. */
function exchangeOrigin(adoptedFromProbe: boolean): string {
  return adoptedFromProbe
    ? "an exchange started here"
    : "an exchange you started here";
}

/**
 * The panel's lead paragraph. The default names the exchange as one the operator
 * started in this browser; the probe-adopted variant does not claim that -- the id
 * came from the slot probe, so another browser (or this one before its attachment
 * was lost) may have started it -- and drops the "you", saying "started here" so
 * "it" refers only to the exchange and "here" names the console. `completed`
 * is a stopped run whose exchange completed, which must not run again.
 * `finishing` is a run that was stopped and is saving its record, which the
 * status panel below explains. The advice shown below a stopped run's lead names
 * the run screens' controls, so the lead says what stands for them here.
 */
function recoveryLead(
  state: ReattachedRunState,
  adoptedFromProbe: boolean,
  completed: boolean,
  finishing: boolean,
): string {
  const origin = exchangeOrigin(adoptedFromProbe);
  return state === "running"
    ? finishing
      ? `This console is stopping ${origin}. Wait for it to stop, or discard it and its files.`
      : `This console is still running ${origin}. Watch it finish, stop it, or discard it and its files.`
    : state === "finished"
      ? `This console finished ${origin}. Download its results below, or discard it to remove its files from this console.`
      : completed
        ? `This console completed ${origin}. What happened is shown below. Discarding it removes its files from this console.`
        : `This console stopped ${origin} before it finished, so there are no results to download. The reason and what to do are shown below. Where that says to try again, run it again or start over, discard this run first, then start the exchange again from the start page. Where it asks for a fresh invitation, create or accept one there instead. Discarding removes this run's files from this console.`;
}

/** The panel's heading over a stopped run that is saving its record. */
const STOPPING_HEADING = "An exchange started from this console is stopping";

/** The title over the panel's discard confirm where nothing beyond the exchange
 * and its results is at stake. */
const DISCARD_CONFIRM_TITLE = "Discard this exchange?";

/** What that confirm says: the removal is console-only and irreversible, and it
 * covers a run still going. It names no artifact beyond the results, which is why
 * a record standing on this panel takes {@link untakenRecordConfirm}'s copy
 * instead. */
export const DISCARD_CONFIRM_BODY =
  "Discarding removes this exchange and any results from this console, and " +
  "stops it if it is still running. This cannot be undone - download anything " +
  "you need first.";

/** That confirm while a stopped run saves its exchange record, which discarding
 * can lose. */
const STOPPING_DISCARD_CONFIRM = {
  title: "Discard this exchange before its record is saved?",
  body:
    "This run is saving the exchange record of what it may have sent to your " +
    "partner. Discarding now can end the run before the record is saved, and " +
    "removes any part of it from this console. To keep the record, wait for " +
    "the exchange to stop, then download it if it was saved. This cannot " +
    "be undone.",
};

/** What is spoken once each control has taken the panel away. */
const EXCHANGE_DISCARDED = "The exchange was discarded.";
const FOLDER_DISCARDED = "The folder was deleted.";
const FOLDER_KEPT = "The folder was kept.";

/** The heading over a folder a restart left behind. */
const LEFTOVER_FOLDER_HEADING = "Files from an exchange before a restart";

/** The way on where the working folder still holds alcove.yaml and
 * .alcove.key after a restart. */
const RUN_THE_KEPT_FILES_STEP =
  "Your working folder still has alcove.yaml and .alcove.key. If they are " +
  "this exchange's, you can run it again: " +
  `${OPEN_THE_CONFIGURATION_FROM_THE_START_PAGE}.`;

/** {@link RUN_THE_KEPT_FILES_STEP} as the inviter reads it. */
export const EXCHANGE_FILES_KEPT_STEP =
  `${RUN_THE_KEPT_FILES_STEP} An invitation your partner has not used yet ` +
  "still works until it expires, so do not create a new one.";

/**
 * A folder an exchange this browser started left behind when the console
 * restarted: the console no longer runs or serves that exchange, and its files
 * stay on disk until the operator chooses. Keep forgets the folder here and
 * leaves it where it is; Discard deletes it, behind a confirm naming what it
 * holds. `onDiscard` resolves false when the folder was not deleted.
 */
function LeftoverFolderNotice({
  folder,
  adoptedFromProbe,
  exchangeFilesKept,
  seat,
  onKeep,
  onDiscard,
}: {
  folder: DiscardFolder;
  /** Whether another browser may have started the exchange. */
  adoptedFromProbe: boolean;
  /** Whether the working folder holds an exchange's configuration and key
   * file, which may be this exchange's or another's. */
  exchangeFilesKept: boolean;
  seat: ConsoleJobSeat;
  onKeep: () => void;
  onDiscard: () => Promise<boolean>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [discardFailed, setDiscardFailed] = useState(false);
  function discard() {
    if (discarding) return;
    setDiscarding(true);
    setDiscardFailed(false);
    void onDiscard().then((deleted) => {
      setDiscarding(false);
      if (deleted) return;
      setConfirming(false);
      setDiscardFailed(true);
    });
  }
  return (
    <>
      <p className={styles.small}>
        The console restarted and no longer holds{" "}
        {exchangeOrigin(adoptedFromProbe)}. Its files are still in the folder{" "}
        <code>{folder.name}</code> in the console&apos;s working directory, and
        this console can no longer show or download them. Keep the folder to
        copy files out of it yourself, or discard it.
      </p>
      {exchangeFilesKept && (
        <p className={styles.small}>
          {seat === "acceptor"
            ? RUN_THE_KEPT_FILES_STEP
            : EXCHANGE_FILES_KEPT_STEP}
        </p>
      )}
      {discardFailed && (
        <SpokenAlert
          color="error"
          icon={<IconAlertCircle aria-hidden />}
          title="The folder was not deleted"
          mt="md"
        >
          The console could not delete the folder <code>{folder.name}</code>.
          You can delete it yourself from the console&apos;s working directory.
        </SpokenAlert>
      )}
      <Group mt="md">
        <Button variant="default" onClick={onKeep}>
          Keep folder
        </Button>
        <BusyButton
          color="error"
          variant="light"
          busy={discarding}
          aria-haspopup="dialog"
          onClick={() => setConfirming(true)}
        >
          Discard folder
        </BusyButton>
      </Group>
      <QuestionDialog
        opened={confirming}
        onClose={() => setConfirming(false)}
        title="Delete this folder?"
        says={
          <>
            <DiscardFolderList folder={folder} />
            <p>This cannot be undone.</p>
          </>
        }
      >
        <Group mt="md">
          <Button variant="default" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
          <BusyButton
            color="error"
            variant="light"
            busy={discarding}
            onClick={discard}
          >
            Discard folder
          </BusyButton>
        </Group>
      </QuestionDialog>
    </>
  );
}

/**
 * The panel around what it found, on the page from the first render so that its
 * status region is there before the heading. The heading is spoken as the panel
 * appears and as the exchange ends; nothing else of the exchange's progress is,
 * since the person is at work on something else. `gone` is spoken once the
 * exchange has left the panel, and the heading it stood under takes any focus
 * that was lost with it. `kept` is what the person still needs to be told of an
 * exchange that has left: with any, `gone` is shown as well as spoken.
 */
function RecoveryPanel({
  found,
  gone,
  kept = [],
}: {
  found:
    | {
        label: string;
        heading: string;
        /** Spoken after the heading, for what the body shows. */
        spokenDetail?: string;
        body: ReactNode;
      }
    | undefined;
  gone: string | undefined;
  kept?: ReadonlyArray<string>;
}) {
  const panelRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (gone !== undefined && panelRef.current !== null)
      focusHeadingAbove(panelRef.current);
  }, [gone]);
  return (
    <section
      ref={panelRef}
      className={found === undefined ? undefined : styles.callout}
      aria-label={found?.label}
    >
      <div role="status">
        {found !== undefined ? (
          <h2 style={{ marginTop: 0 }}>
            {found.heading}
            {found.spokenDetail !== undefined && (
              <VisuallyHidden>. {found.spokenDetail}</VisuallyHidden>
            )}
          </h2>
        ) : (
          gone !== undefined &&
          (kept.length === 0 ? (
            <VisuallyHidden component="p">{gone}</VisuallyHidden>
          ) : (
            <p className={styles.small}>{gone}</p>
          ))
        )}
      </div>
      {found?.body}
      {found === undefined && kept.length > 0 && (
        <RunWarningsAlert warnings={[]} notices={kept} />
      )}
    </section>
  );
}

/**
 * The console's strand-recovery surface: a self-contained way back to the one
 * exchange the console holds, mounted on an idle console entry and the console
 * lobby. It is NOT a job list and NOT accept-later -- there is exactly one
 * exchange, named by this browser's stored attachment or, failing that, by the
 * console's single-slot occupancy.
 *
 * On mount it resolves the exchange to recover -- the persisted attachment when
 * this browser holds one, else an occupancy probe of the console's single slot
 * (`GET /api/jobs/slot`) so a browser that never started it still finds it --
 * then probes `GET /api/jobs/:id`. Nothing to recover renders nothing. A
 * probe-adopted id is held in state only, never persisted, until the operator
 * acts (re-attach or discard). A CONFIRMED-gone id (an HTTP 404: deleted, or a
 * restart forgot it) whose folder is still on disk renders the leftover-folder
 * notice, which deletes nothing until the operator chooses Discard; a gone id
 * with no folder, or with a folder holding none of the run's files, clears any
 * stored record and renders nothing. A transient/unreachable probe (a network
 * error or non-404 fault) renders nothing but LEAVES the record intact, so a
 * blip never destroys the way back to a live exchange. The run's event stream
 * is read alike once attached: a 404 takes the gone path, and a lost connection
 * keeps the state last known and asks for a reload. A live id renders the
 * panel: one of four headings -- still running, stopping while it saves its
 * record, finished, or stopped (failed/cancelled) -- the run's non-fatal
 * warnings, the re-attached run's
 * timeline (replayed through the same run-state fold the hooks use), the
 * console download hrefs on a finished run only, the collapsed "run this on a
 * schedule" graduation hand-off on any run that is not stopped (self-gated away
 * when the hand-off is unavailable), "Stop this exchange" while running and
 * connected, and
 * "Discard" (behind a confirm, since it is an irreversible removal of
 * console-only data -- naming the exchange record instead of the results where
 * the run is saving one or may have left one standing) always.
 *
 * Unmounting the panel aborts only its own stream consumption -- it has no
 * cancel intent, so the console's run keeps going and the panel is the way back
 * on the next visit. Only Discard (and the consoles' deliberate-leave paths)
 * cancel or delete. The re-attached outputs are console ENDPOINT hrefs, so the
 * panel creates no object URLs and there is nothing to revoke.
 */
export function RecoveredExchangePanel({
  rewrites,
  onTermsApplyUnconfirmed,
  onPartnerCertificateUnconfirmed,
  onConfigurationWritten,
}: {
  /** How a page that holds an opened configuration makes the writes to it
   * this panel offers. */
  rewrites?: ConfigurationRewrites;
  /** Told of an apply the console did not confirm. */
  onTermsApplyUnconfirmed?: () => void;
  /** Told of a trust of the partner's certificate it did not confirm. */
  onPartnerCertificateUnconfirmed?: () => void;
  /** Told that the console applied the run's terms to alcove.yaml, or pinned
   * the presented fingerprint in it, also once this panel is left. */
  onConfigurationWritten?: () => void;
}) {
  // undefined = probing (render nothing); null = nothing to recover (render
  // nothing); a target = a live re-attachment to render.
  const [attachment, setAttachment] = useState<RecoveryTarget | null>();
  // True when the target's id came from the slot-occupancy probe rather than this
  // browser's own stored attachment, which selects the neutral lead copy.
  const [adoptedFromProbe, setAdoptedFromProbe] = useState(false);
  const [run, setRun] = useState<ExchangeRun>();
  const [outputs, setOutputs] = useState<RunOutputs>();
  const [failure, setFailure] = useState<RunFailure>();
  // Whether the re-attached stream was lost, which says nothing of the run: the
  // panel keeps the state it last knew.
  const [connectionLost, setConnectionLost] = useState(false);
  const [trustAnswer, setTrustAnswer] =
    useState<PartnerCertificateTrustEnding>();
  const [openedConfiguration, setOpenedConfiguration] = useState(false);
  // The re-attached run's non-fatal warnings, each escaped at this display
  // boundary. The SSE replay is full-history, so a warning the exchange raised
  // before this browser attached arrives here too -- which is the whole point on
  // a seat that may never have seen the launch.
  const [warnings, setWarnings] = useState<Array<string>>([]);
  const [notices, setNotices] = useState<Array<string>>([]);
  // What a discard or a console restart does not undo.
  const [heldNotices, setHeldNotices] = useState<Array<string>>([]);
  // The probe's initial read of the run status, so a re-attached terminal run
  // heads correctly -- finished-successful or stopped -- immediately rather than
  // flashing "still running" until the replay lands.
  const [initialStatus, setInitialStatus] = useState<JobRunStatus>("running");
  const [confirming, setConfirming] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopUnconfirmed, setStopUnconfirmed] = useState(false);
  // A folder a restart left behind for the stored exchange, shown until the
  // operator keeps or discards it.
  const [leftover, setLeftover] = useState<DiscardFolder>();
  const [exchangeFilesKept, setExchangeFilesKept] = useState(false);
  const [leftoverSeat, setLeftoverSeat] = useState<ConsoleJobSeat>("inviter");
  // What is spoken of the control that took the panel away.
  const [gone, setGone] = useState<string>();

  const client = useMemo(() => createFetchJobApiClient(), []);
  const abortRef = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    abortRef.current = controller;
    const aborted = () => controller.signal.aborted;
    void (async () => {
      const resolved = await resolveRecoveryTarget(controller.signal);
      if (aborted()) return;
      if (resolved === null) {
        setAttachment(null);
        return;
      }
      const { target, adoptedFromProbe: fromProbe } = resolved;
      setAdoptedFromProbe(fromProbe);
      const status = await client.fetchJobStatus(
        target.jobId,
        controller.signal,
      );
      if (aborted()) return;
      // A CONFIRMED 404: the exchange is not on the console (deleted, or a
      // restart forgot it). A folder still on disk is the operator's to keep
      // or discard; an unanswered folder ask leaves the stored record for the
      // next visit to ask again.
      const recoverGone = async () => {
        const folder = await fetchJobFolder(target.jobId, controller.signal);
        if (aborted()) return;
        if (folder.kind === "present" && !folder.live) {
          const keepable = discardFolderFor(target.jobId, folder);
          if (keepable !== undefined) {
            setLeftover(keepable);
            setLeftoverSeat(target.seat);
            void fetchWorkingFolderSettings().then(({ filesKept }) => {
              if (aborted()) return;
              setExchangeFilesKept(
                [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key].every(
                  (name) => filesKept?.includes(name) === true,
                ),
              );
            });
          } else clearAttachment(target.jobId);
        } else if (folder.kind === "absent") clearAttachment(target.jobId);
        setAttachment(null);
      };
      if (status.kind === "gone") {
        await recoverGone();
        return;
      }
      if (status.kind === "unreachable") {
        // A transient unreachability, NOT a confirmed removal: render nothing but
        // LEAVE any record intact so the next mount can recover a still-live
        // exchange rather than the blip destroying the way back to it.
        setAttachment(null);
        return;
      }
      const { kind, status: initial, ...configuration } = status;
      setInitialStatus(initial);
      setOpenedConfiguration(configuration.openedConfiguration !== undefined);
      setRun(initialRun(target.seat));
      setAttachment(target);
      const driver = createServerJobReattachDriver(target.jobId, client);
      await driver.run({
        signal: controller.signal,
        onStages: (stages) =>
          setRun((current) =>
            current ? runWithStages(current, stages) : current,
          ),
        onStage: (stageId, at = new Date()) =>
          setRun((current) =>
            current ? runWithStage(current, stageId, at) : current,
          ),
        onFinishingRecord: () =>
          setRun((current) =>
            current ? runWithFinishingRecord(current) : current,
          ),
        onResult: (generated, completion) => {
          setOutputs(generated);
          setRun((current) =>
            current
              ? runWithCompletion(current, completion?.finishedAt ?? new Date())
              : current,
          );
        },
        onWarning: (message) =>
          setWarnings((current) => appendSanitizedRunWarning(current, message)),
        onNotice: (message) =>
          setNotices((current) => appendSanitizedRunWarning(current, message)),
        // A quick exchange records no column names, so once it is gone the
        // notice leaves the operator nothing to act on.
        ...(configuration.quickExchange !== true && {
          onHeldNotice: (message: string | MessageWithOperatorText) =>
            setHeldNotices((current) =>
              appendSanitizedRunWarning(current, message),
            ),
        }),
        onError: ({ category, error }) => {
          whenDiagnostic(() => console.error(error));
          const reading = readWatchedRunError(error);
          if (reading === "lost") {
            setConnectionLost(true);
            return;
          }
          if (reading === "gone") {
            void recoverGone();
            return;
          }
          setFailure(
            failureFor(category, error, {
              ...configuration,
              onStartPage: true,
              seat:
                configuration.acceptedInvitation === true
                  ? "acceptor"
                  : "inviter",
            }),
          );
          setRun((current) => (current ? runWithFailure(current) : current));
        },
      });
    })();
    return () => {
      controller.abort();
    };
  }, [client]);

  // Stop halts the console's run without removing its files (a graceful cancel);
  // the re-attached stream then delivers the cancelled terminal and the panel
  // settles. A second cancel would end the run before its record is written, so
  // the control is held once the first is asked for. Discard is the explicit
  // disk-remover.
  function stop() {
    if (attachment == null) return;
    setStopping(true);
    setStopUnconfirmed(false);
    void client.cancelJob(attachment.jobId).catch((error) => {
      setStopping(false);
      setStopUnconfirmed(true);
      whenDiagnostic(() => console.error(error));
    });
  }

  function discard() {
    if (attachment == null || discarding) return;
    setDiscarding(true);
    // Stop watching the stream (no cancel intent) while the discard's own
    // cancel/poll/DELETE runs; then the panel renders nothing.
    abortRef.current?.abort();
    void discardServerJob(client, attachment.jobId).then(() => {
      setAttachment(null);
      setGone(EXCHANGE_DISCARDED);
    });
  }

  // Three distinct states. A delivered terminal wins over the probe's initial
  // reading; before the replay lands, that reading drives the heading so a
  // re-attached terminal run never flashes the wrong copy. `stopped` (failed or
  // cancelled -- including this panel's own Stop) must NOT promise downloads:
  // there is no result, so the copy points at the failure alert and Discard.
  //
  // Derived above the nothing-to-recover return because the record ask below is a
  // hook and cannot sit behind one.
  const runState = reattachedRunState({
    failed: failure !== undefined,
    hasOutputs: outputs !== undefined,
    status: initialStatus,
  });
  const stopped = runState === "stopped";
  const running = runState === "running";
  const finishingRecord = running && run?.finishingRecord === true;
  // Shown once the exchange has left the panel. A run that ended first showed
  // its notice on the panel, in the words for how it ended.
  const keptNotices = running ? heldNotices : [];

  // Where the re-attached run's exchange record stands. A run that disclosed and
  // then stopped is exactly the `stopped` render, which promises no downloads at
  // all -- so without this the panel would offer that run's record nowhere while
  // its own Discard removes it.
  const recordOffer = useJobExchangeRecordOffer(
    attachment?.jobId,
    !running && outputs?.record === undefined,
  );
  const shown = recordInDownloads(outputs, recordOffer);
  // Discard is this panel's only destructive control and it removes the workdir
  // the record sits in, so where that ask found (or could not rule out) a record,
  // the confirm says which artifact is at stake instead of the generic wording
  // below, which names only the exchange and its results.
  const recordConfirm = untakenRecordConfirm(
    recordOffer,
    runState === "finished",
  );
  const discardWarning = finishingRecord
    ? STOPPING_DISCARD_CONFIRM
    : recordConfirm;
  const discardFolder = useDiscardFolder(attachment?.jobId, !running);

  function leaveFolder(folder: DiscardFolder, said: string) {
    clearAttachment(folder.name);
    setLeftover(undefined);
    setGone(said);
  }

  if (leftover !== undefined)
    return (
      <RecoveryPanel
        gone={gone}
        found={{
          label: LEFTOVER_FOLDER_HEADING,
          heading: LEFTOVER_FOLDER_HEADING,
          body: (
            <>
              <LeftoverFolderNotice
                folder={leftover}
                adoptedFromProbe={adoptedFromProbe}
                exchangeFilesKept={exchangeFilesKept}
                seat={leftoverSeat}
                onKeep={() => leaveFolder(leftover, FOLDER_KEPT)}
                onDiscard={async () => {
                  try {
                    await client.deleteJob(leftover.name);
                  } catch (error) {
                    // A 404 is a folder already gone, which is what Discard
                    // asked for.
                    const alreadyGone =
                      error instanceof JobApiRequestError &&
                      error.status === 404;
                    if (!alreadyGone) {
                      whenDiagnostic(() => console.error(error));
                      return false;
                    }
                  }
                  leaveFolder(leftover, FOLDER_DISCARDED);
                  return true;
                }}
              />
              {keptNotices.length > 0 && (
                <RunWarningsAlert warnings={[]} notices={keptNotices} />
              )}
            </>
          ),
        }}
        kept={keptNotices}
      />
    );

  if (attachment == null || run === undefined)
    return (
      <RecoveryPanel
        // With no control to say it, the console dropped the exchange itself.
        gone={
          gone ??
          (keptNotices.length > 0
            ? `The console no longer holds ${exchangeOrigin(adoptedFromProbe)}.`
            : undefined)
        }
        found={undefined}
        kept={keptNotices}
      />
    );

  const body = (
    <>
      {connectionLost ? (
        <SpokenAlert
          color="error"
          icon={<IconAlertCircle aria-hidden />}
          title="This page lost its connection to this exchange"
          mb="md"
        >
          What it shows may be out of date. Reload the page to see where the
          exchange stands.
        </SpokenAlert>
      ) : (
        <p className={styles.small}>
          {recoveryLead(
            runState,
            adoptedFromProbe,
            failure?.category === "output",
            finishingRecord,
          )}
        </p>
      )}
      {failure !== undefined && (
        <SpokenAlert
          color="error"
          icon={<IconAlertCircle aria-hidden />}
          title={failure.title}
          mb="md"
        >
          <FailureBody failure={failure} />
        </SpokenAlert>
      )}
      {failure?.termsChange !== undefined && (
        <TermsChangeRecovery
          termsChange={failure.termsChange}
          jobId={attachment.jobId}
          canApply={openedConfiguration}
          rewrites={rewrites}
          onApplied={onConfigurationWritten}
          onUnconfirmed={onTermsApplyUnconfirmed}
        />
      )}
      {failure?.partnerCertificate !== undefined &&
        (trustAnswer !== undefined ? (
          <AnswerInPlace>
            <p>{foundRunTrustAnsweredStep(trustAnswer, openedConfiguration)}</p>
          </AnswerInPlace>
        ) : (
          <PartnerCertificateTrust
            jobId={attachment.jobId}
            refused={failure.partnerCertificate}
            answer={undefined}
            openedRun={openedConfiguration}
            rewrites={rewrites}
            onUnconfirmed={onPartnerCertificateUnconfirmed}
            onAnswered={(outcome) => {
              setTrustAnswer(outcome);
              if (outcome !== "pin-changed") onConfigurationWritten?.();
            }}
          />
        ))}
      {outputs !== undefined && (
        <DonePanel outputs={outputs} finishedAt={run.finishedAt} />
      )}
      <RunWarningsAlert
        warnings={warnings}
        notices={notices}
        spoken={runState !== "finished"}
      />
      <StatusPanel
        run={run}
        outputs={outputs}
        halted={failure !== undefined || connectionLost}
        beside
      />
      {shown.outputs !== undefined && (
        <RunDownloads outputs={shown.outputs} heading="h3" />
      )}
      <RecordDownload offer={shown.panelOffer} />
      <ReceiptDownload jobId={attachment.jobId} settled={!running} />
      {/* Available for as long as the console holds the job, collapsed
          throughout on this compact panel -- the run seats' rule, less the
          expanded completion render this panel has no room for. A stopped
          (failed or cancelled) run has nothing to graduate. */}
      <DiagnosticLogPanel jobId={attachment.jobId} settled={!running} />
      {!stopped && <RecurringHandoff jobId={attachment.jobId} collapsible />}
      {/* A run saving its record was stopped, whatever the request answered. */}
      {stopUnconfirmed && running && !finishingRecord && !connectionLost && (
        <SpokenAlert
          color="error"
          icon={<IconAlertCircle aria-hidden />}
          title="The exchange was not stopped"
          mt="md"
        >
          The console did not confirm the stop, so the exchange may still be
          running and may still send data to your partner. Choose Stop this
          exchange again.
        </SpokenAlert>
      )}
      <Group mt="md">
        {running && !connectionLost && (
          <BusyButton
            variant="default"
            className={styles.wrapLabel}
            busy={stopping || finishingRecord}
            onClick={stop}
          >
            Stop this exchange
          </BusyButton>
        )}
        <BusyButton
          color="error"
          variant="light"
          busy={discarding}
          onClick={() => setConfirming(true)}
        >
          Discard
        </BusyButton>
      </Group>
      <QuestionDialog
        opened={confirming}
        onClose={() => setConfirming(false)}
        title={discardWarning?.title ?? DISCARD_CONFIRM_TITLE}
        says={
          <>
            <p>{discardWarning?.body ?? DISCARD_CONFIRM_BODY}</p>
            {discardFolder !== undefined && (
              <DiscardFolderList folder={discardFolder} />
            )}
            <p>{DISCARD_KEEPS_EXCHANGE_FILES}</p>
          </>
        }
      >
        <Group mt="md">
          <Button variant="default" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
          <BusyButton
            color="error"
            variant="light"
            busy={discarding}
            onClick={discard}
          >
            Discard
          </BusyButton>
        </Group>
      </QuestionDialog>
    </>
  );
  return (
    <RecoveryPanel
      gone={undefined}
      found={{
        label: "Recovered exchange",
        heading: finishingRecord
          ? STOPPING_HEADING
          : recoveredExchangeHeading(runState),
        ...(finishingRecord && { spokenDetail: FINISHING_RECORD_TEXT }),
        ...(runState === "finished" &&
          warnings.length > 0 && {
            spokenDetail: `${runWarningsAnnouncement(warnings.length)}.`,
          }),
        body,
      }}
    />
  );
}
