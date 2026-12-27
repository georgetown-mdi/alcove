import { useEffect, useMemo, useRef, useState } from "react";

import {
  JobAcceptanceChoicesRefusedError,
  JobAcceptanceRefusedError,
  createFetchJobApiClient,
} from "@psi/jobClient/serverJobExchangeDriver";
import {
  consoleAcceptanceChoicesRefusedAlert,
  consoleAcceptanceRefusedAlert,
  keptFilesAcceptanceNotice,
} from "@console/consoleInvitationModel";
import { consoleAcceptorDriver } from "@console/consoleAcceptorRun";
import { discardServerJob } from "@psi/jobClient/consoleJobAttachment";
import { invitationUsable } from "@psi/formatting";
import { recordDownloadUrls } from "@psi/runOutputs";
import { selectExchangeDriver } from "@psi/exchangeDriverSelection";

import { deploymentProfile } from "@utils/clientConfig";
import { useRequestGeneration } from "@utils/requestGeneration";
import { whenDiagnostic } from "@utils/diagnostics";

import { failureFor, withPartnerCertificateAnswered } from "./runFailure";
import { initialRun, runWithFailure } from "./exchangeRun";
import { browserAcceptorDriver } from "./browserAcceptorRun";
import { buildRunEvents } from "./runEvents";
import { useFailedRunRecord } from "./useFailedRunRecord";
import { useFinishedRunTurnToken } from "./useFinishedRunTurnToken";

import type {
  AcceptableInvitation,
  AcceptorDataEdits,
} from "@psi/acceptInvitation";
import type { AvailableRecordOffer, RunOutputs } from "@psi/runOutputs";
import type { AcceptedSignalingServer } from "@console/signalingServerModel";
import type { CSVRow } from "@alcove/csv/file";
import type { ExchangeDriver } from "@psi/exchangeDriver";
import type { ExchangeErrorCategory } from "@psi/exchangeLifecycle";
import type { ExchangeRun } from "./exchangeRun";
import type { HostedSftpRun } from "./hostedSftpRun";
import type { JobExchangeOptions } from "@alcove/console-job-api/intentSchemas";
import type { JobRunStatus } from "@psi/jobClient/serverJobExchangeDriver";
import type { OneOffTurnToken } from "./oneOffTurnKey";
import type { OwnRelay } from "@psi/transport/ownRelaySetting";
import type { PartnerCertificateTrustEnding } from "@psi/jobClient/partnerCertificateTrustClient";
import type { ReceiptsIntentFields } from "@psi/receiptsModel";
import type { RunConfiguration } from "@alcove/console-job-api/runConfiguration";
import type { RunDiagnosticsIntentFields } from "@psi/runDiagnosticsModel";
import type { RunFailure } from "./runFailure";
import type { SigningKeyHandle } from "@alcove/core/records/signingIdentity";
import type { Transport } from "@psi/transportChooser";
import type { WorkingFolderExchangeFileName } from "@alcove/console-job-api/consoleInvitation";

/** The connection-endpoint channels the acceptor can drive, narrowed from the
 * token by {@link prepareAcceptedInvitation}: WebRTC and SFTP always, file-drop
 * on a console build. */
type AcceptEndpointChannel = AcceptableInvitation["endpoint"]["channel"];

const ENDPOINT_CHANNEL_TRANSPORT: Record<AcceptEndpointChannel, Transport> = {
  webrtc: "webrtc",
  filedrop: "filedrop",
  sftp: "sftp",
};

/** Map an accepted invitation's connection-endpoint channel to the
 * {@link Transport} the driver selector keys on: a WebRTC endpoint runs in this
 * browser off the console. Keying off the endpoint channel type means a widened
 * channel union fails to build here until it is mapped. */
function transportForEndpointChannel(
  channel: AcceptEndpointChannel,
  consoleBuild: boolean,
): Transport {
  if (channel === "webrtc" && !consoleBuild) return "browser";
  return ENDPOINT_CHANNEL_TRANSPORT[channel];
}

/** Whether a failed acceptor run on an invitation with this `expires` may be
 * retried on the same invitation: only while it is still usable. A token with no
 * `expires` is refused, as the inviter's kept invitation is. */
export function acceptorRetryAllowed(
  expires: string | undefined,
  now: Date,
): boolean {
  return expires !== undefined && invitationUsable(expires, now);
}

/** Where the acceptor's own input comes from on a server-job run. `inline` holds
 * the browser's File, whose text the hook reads at run time (the hosted-shaped path);
 * `workFile` holds only a REFERENCE to a file in the console's mounted work-input
 * directory (the console picker's profiled snapshot), so no content transits the
 * browser. The hook resolves this to the driver's {@link JobInputSource} -- reading
 * `inline`'s text into `{kind:"inline",csv}`, passing `workFile` through -- and the
 * browser (WebRTC) path uses the retained `rawRows`/`columns` and never reads it. */
export type AcceptorLaunchSource =
  { kind: "inline"; file: File } | { kind: "workFile"; name: string };

/** The launch the acceptor commits to on "Start exchange": the decoded
 * invitation, the committed name recorded in the exchange record, the acquired
 * CSV, the confirm-columns edits, and the input source. A fresh object per
 * launch keys the run effect, so a superseded or discarded launch aborts and
 * resets. */
export interface AcceptorLaunch {
  invitation: AcceptableInvitation;
  acceptorName: string;
  rawRows: Array<CSVRow>;
  columns: Array<string>;
  edits: AcceptorDataEdits;
  /** Where the console reads this party's input from on a server-job run
   * ({@link AcceptorLaunchSource}): the browser File on the hosted-shaped inline
   * path, or the console picker's mounted-file reference. The browser (WebRTC) path
   * uses the retained `rawRows`/`columns` and never reads it. Mirrors the inviter's
   * `inputSource`. */
  inputSource: AcceptorLaunchSource;
  /** Whether several of THIS party's records may match one of the partner's, as
   * the accepting operator set it at the terms-review seat. Fixed into the
   * launch like every other committed choice, so the run cannot be retuned under
   * itself, and carried on both the browser and the server-job path. */
  deduplicate: boolean;
  /** The relays this exchange may use, as the terms review step committed
   * them; unset restricts nothing. A browser run lists only the TURN urls they
   * keep (`relayPlanForRun`); a console WebRTC run sends them in its job
   * request (`acceptorWebrtcTransport`). */
  allowedRelays: ReadonlyArray<string> | undefined;
  /** The exchange's own relay, as the review step's Connection settings
   * committed it, which a browser run lists. */
  ownRelay?: OwnRelay;
  /** Whether the same settings turn on the relay server the build offers
   * switched off. */
  defaultRelayOn: boolean;
  /** The confirm-columns step's file-handling choices for a server-job accept,
   * already resolved through the retain-mode implication. Fixed into the launch
   * so the run cannot be retuned under itself; absent when the operator changed
   * nothing, and unused on the browser (WebRTC) path. */
  options?: JobExchangeOptions;
  /** The same step's per-run diagnostic and recovery choices, fixed into the
   * launch for the same reason and unused on the browser path. */
  runDiagnostics?: RunDiagnosticsIntentFields;
  /** The same step's receipt-signing and retention choices, fixed into the launch
   * for the same reason and unused on the browser path, which produces no CLI
   * config and signs through `signer`. */
  receipts?: ReceiptsIntentFields;
  /** The signing identity a browser run signs its receipt with; absent, it
   * signs none. Unused on a server-job run. */
  signer?: SigningKeyHandle;
  /** The field delimiter this party's file was read by at the consent gate,
   * written into its own result file so that file reads back the way its input
   * did, and passed to the CLI by a server-job accept.
   * Undefined reads and writes commas, the default for a party that named
   * none. */
  csvDelimiter?: string;
  /** For a console WebRTC accept, the coordination server the review step
   * showed, which the console is set to before the run is created. */
  signalingServer?: AcceptedSignalingServer;
}

/**
 * What an accept run is, started the moment the launch appears (the
 * confirm-columns step's "Start exchange" is the start; no second press): its
 * states, its retry, its abort, and what leaving it clears. It mirrors
 * {@link useInviterExchange}'s shape -- a single AbortController per run,
 * StrictMode/re-entry guards, the URL-revocation effect, and an effect keyed on
 * the launch so a superseded launch aborts and resets. A run is conducted in
 * this browser ({@link browserAcceptorDriver}) or by a job on the console
 * ({@link consoleAcceptorDriver}).
 *
 * Try again (only where the failure's `retry` is offered) re-dials the same
 * invitation while it is still usable, exactly like the inviter's re-listen.
 */
export function useAcceptorExchange({
  launch,
  hostedSftp,
  turnToken,
}: {
  launch: AcceptorLaunch | undefined;
  /** A hosted SFTP accept's connection; unused on every other run. */
  hostedSftp?: HostedSftpRun;
  /** The API token of the TURN key a browser WebRTC accept mints from; unused
   * where the launch's own relay names none. */
  turnToken?: OneOffTurnToken;
}): {
  run: ExchangeRun;
  outputs: RunOutputs | undefined;
  /** The next shared secret the completed in-browser run's terms exchange
   * derived, the one a hand-off to a managed exchange deposits; undefined before the run
   * completes and on a console-conducted run. */
  rotatedSecret: string | undefined;
  failure: RunFailure | undefined;
  /** The exchange record a failed in-browser run holds, offered for download
   * beside the failure; undefined on every other run. */
  runRecord: AvailableRecordOffer | undefined;
  /** The run's non-fatal warnings in arrival order, each already escaped at the
   * run callbacks' display boundary ({@link buildRunEvents}). The console's
   * rendezvous preflight raises these before the exchange starts -- a non-empty
   * mount, an overlap with the input directory or the data root -- and the accepting
   * seat is the one most likely to launch into a mount the partner has been syncing
   * into, so they must reach it as they reach the inviter. */
  warnings: ReadonlyArray<string>;
  /** The driver's `onNotice` lines, which ask nothing of the operator,
   * escaped as the warnings are. */
  notices: ReadonlyArray<string>;
  /** The console job id of the current server-job accept, once created; undefined
   * on a browser accept and before the job exists. Drives the completed-run
   * recurring hand-off panel. */
  jobId: string | undefined;
  /** The live status of the exchange this accept re-attached to on a busy (409)
   * create, or undefined on a fresh run. Set when a start-time 409 re-attaches to
   * the exchange holding the console's single slot -- the run surface then heads
   * with recovery-style copy rather than fresh-success copy. */
  reattached: JobRunStatus | undefined;
  /** True from the moment a busy (409) create is detected until the liveness probe
   * settles: the interim during which the run surface suppresses the fresh-run
   * framing and shows a brief reconnecting notice, before it either resolves to the
   * recovery view (`reattached`) or falls back to the run's alert. */
  reattaching: boolean;
  tryAgain: () => void;
  /** Record the console's answer to trusting the presented partner
   * certificate, which decides whether the retry is offered. */
  partnerCertificateAnswered: (outcome: PartnerCertificateTrustEnding) => void;
  abandonRun: () => void;
} {
  const [run, setRun] = useState<ExchangeRun>(() => initialRun("acceptor"));
  const [outputs, setOutputs] = useState<RunOutputs>();
  const [rotatedSecret, setRotatedSecret] = useState<string>();
  const [failure, setFailure] = useState<RunFailure>();
  const { runRecord, offerRunRecord, clearRunRecord } = useFailedRunRecord();
  const [warnings, setWarnings] = useState<Array<string>>([]);
  const [notices, setNotices] = useState<Array<string>>([]);
  // The files `alcove accept` took the invitation into, which were already in
  // the working folder. A retry runs over that pair and skips the accept, so
  // its create names none: the list stays with the pair until the launch is
  // discarded or replaced.
  const [keptFiles, setKeptFiles] = useState<
    ReadonlyArray<WorkingFolderExchangeFileName>
  >([]);
  // The status of an exchange this accept re-attached to on a busy (409) create,
  // else undefined. Drives the run surface's recovery-style copy; reset when a run
  // restarts or the launch is discarded.
  const [reattached, setReattached] = useState<JobRunStatus>();
  // True while a detected busy (409) create is being resolved to a re-attachment,
  // before the liveness probe settles. Drives the interim reconnecting notice and
  // the fresh-run framing suppression; reset when a run restarts or the launch is
  // discarded.
  const [reattaching, setReattaching] = useState(false);
  // The current accept's console job id as reactive state (the ref below drives
  // the synchronous discard paths). Set on create, cleared when the run restarts or
  // the launch is discarded, so the recurring hand-off panel reads only the live run.
  const [currentJobId, setCurrentJobId] = useState<string>();

  // The job API client the deliberate-discard paths use (try again, start over via
  // the run column's fresh-invitation link, back-to-columns), mirroring the
  // inviter hook. The server-job driver keeps its own default client.
  const jobApiClient = useMemo(() => createFetchJobApiClient(), []);

  // The console job id of the current accept, stamped by the driver's
  // `onJobCreated`. Read by `tryAgain` (DELETE the failed job before recreating,
  // which reject-until-DELETE would otherwise 409) and `abandonRun` (discard on a
  // deliberate leave). Undefined on a browser accept and before the job is created.
  const currentJobIdRef = useRef<string | undefined>(undefined);

  // Drives the lifecycle's AbortSignal; the effect cleanup below aborts it so an
  // unmount (or a superseded launch) tears down any in-flight dial or exchange
  // and every owner-driven callback stops firing. The cleanup also clears the ref:
  // under React StrictMode's mount/unmount/mount the start effect re-runs, and a
  // stale aborted controller left in the ref would trip the re-entry guard and
  // the real run would never start.
  const abortRef = useRef<AbortController | undefined>(undefined);

  // Which retry is the live one: a server-job retry starts its run only once the
  // failed job's discard settles, and a superseded launch, a leave, or a newer
  // retry in that window means that run is no longer wanted.
  const retryGeneration = useRequestGeneration();

  // Revoke this run's object URLs when they are replaced or the owner unmounts:
  // createObjectURL keeps each Blob alive until revoked, and the verification-
  // keys blob is private material, so it should not outlive the run that backs it.
  useEffect(() => {
    if (outputs === undefined) return;
    return () => {
      if (outputs.kind === "matched")
        window.URL.revokeObjectURL(outputs.resultsUrl);
      if (outputs.record !== undefined)
        for (const url of recordDownloadUrls(outputs.record))
          window.URL.revokeObjectURL(url);
      if (outputs.receipt !== undefined)
        window.URL.revokeObjectURL(outputs.receipt.receiptUrl);
    };
  }, [outputs]);

  useFinishedRunTurnToken(outputs !== undefined, rotatedSecret, turnToken);

  function dropRunSecrets() {
    hostedSftp?.dropPassword();
    turnToken?.dropToken();
  }

  function start(current: AcceptorLaunch) {
    // Guard against re-entry: once a run is in flight its AbortController is
    // stored here, and starting a second would orphan the first's signal and
    // race two lifecycles on shared state. A deliberate restart (try again)
    // clears the ref first.
    if (abortRef.current) return;
    const controller = new AbortController();
    abortRef.current = controller;

    setRun(initialRun("acceptor"));
    setOutputs(undefined);
    setRotatedSecret(undefined);
    setFailure(undefined);
    clearRunRecord();
    setWarnings([]);
    setNotices([]);
    setCurrentJobId(undefined);
    setReattached(undefined);
    setReattaching(false);

    const { invitation, inputSource, options, runDiagnostics } = current;
    // The console transport this endpoint runs over, threaded to failureFor so a
    // console mounted-file create rejection (a workFile 400) names the file cause
    // and routes recovery to the file step. On a console build this is `filedrop`,
    // `sftp` or `webrtc` (each -> server-job); off it, `browser` for WebRTC
    // and `sftp` for SFTP, each run in this browser.
    const channel = transportForEndpointChannel(
      invitation.endpoint.channel,
      deploymentProfile() === "console",
    );

    // The launch reaches this hook only for an endpoint prepareAcceptedInvitation
    // admitted -- WebRTC or SFTP off the console (-> browser), or any console
    // accept (-> server-job) --
    // so the selection is one of those two live kinds. A residual non-drivable kind
    // (a save-file, which the guard fails closed before a launch can exist) is
    // shown as the run's own failure alert rather than thrown out of the start
    // effect, which would crash the render.
    // The sftp-configured flag is the selector's sftp-only input; an accepted sftp
    // endpoint still resolves to server-job with it false on the console (the
    // connection is authored before launch), so it is passed constant false here.
    const selection = selectExchangeDriver(channel, deploymentProfile());
    if (selection.kind === "save-file") {
      setFailure(
        failureFor(
          "config",
          new Error("this build cannot run the accepted exchange"),
        ),
      );
      setRun((prev) => runWithFailure(prev));
      return;
    }

    // Raise a failure's alert and freeze the run: the terminal path for every
    // error except a busy (409) create, which re-attaches instead. Whether a
    // location was picked is the draft's own field, never anything the refusal
    // reports, and it chooses that refusal's copy.
    const raiseFailure = (
      category: ExchangeErrorCategory,
      error: unknown,
      configuration: RunConfiguration,
    ) => {
      setRun((prev) => runWithFailure(prev));
      dropRunSecrets();
      if (error instanceof JobAcceptanceRefusedError) {
        setFailure({
          category: "config",
          ...consoleAcceptanceRefusedAlert(error.cliMessage, error.filesKept),
          invitationMayResolve: true,
          retry: "withheld",
        });
        return;
      }
      if (error instanceof JobAcceptanceChoicesRefusedError) {
        setFailure({
          category: "config",
          ...consoleAcceptanceChoicesRefusedAlert(error.detail),
          retry: "withheld",
        });
        return;
      }
      setFailure(
        failureFor(category, error, {
          ...(selection.kind === "server-job" &&
            inputSource.kind === "workFile" && { inputSource }),
          channel,
          seat: "acceptor",
          thisSideNamed: options?.peerId !== undefined,
          sweepExchangeFiles: runDiagnostics?.sweepExchangeFiles === true,
          retainFiles: options?.retainFiles === true,
          ...configuration,
        }),
      );
    };

    const runEvents = buildRunEvents({
      signal: controller.signal,
      seat: "acceptor",
      channel,
      client: jobApiClient,
      raiseFailure,
      setFailure,
      setRun,
      setOutputs: (next) => {
        setOutputs(next);
        hostedSftp?.dropPassword();
      },
      setRotatedSecret,
      setWarnings,
      setNotices,
      setReattached,
      setReattaching,
      offerRunRecord,
      setJobId: (id) => {
        currentJobIdRef.current = id;
        setCurrentJobId(id);
      },
      releaseJob: () => {
        currentJobIdRef.current = undefined;
      },
    });

    void (async () => {
      let driver: ExchangeDriver<RunOutputs>;
      try {
        driver =
          selection.kind === "server-job"
            ? await consoleAcceptorDriver({
                launch: current,
                onJobCreated: (jobId) => {
                  currentJobIdRef.current = jobId;
                  setCurrentJobId(jobId);
                },
                onFilesKept: setKeptFiles,
              })
            : browserAcceptorDriver({
                launch: current,
                hostedSftp,
                turnToken,
              });
      } catch (error) {
        if (controller.signal.aborted) return;
        whenDiagnostic(() => console.error(error));
        setFailure(failureFor("exchange", error));
        setRun((prev) => runWithFailure(prev));
        dropRunSecrets();
        return;
      }
      await driver.run(runEvents);
    })();
  }

  // Start the run the moment a launch exists -- the columns step's
  // "Start exchange" is the start, so the acceptor dials without a second press,
  // exactly as the inviter listens on the minted invitation. Keyed on the
  // launch: a superseded or discarded launch aborts its run and resets.
  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => {
    setKeptFiles([]);
    if (launch === undefined) {
      setRun(initialRun("acceptor"));
      setOutputs(undefined);
      setRotatedSecret(undefined);
      setFailure(undefined);
      clearRunRecord();
      setWarnings([]);
      setNotices([]);
      setCurrentJobId(undefined);
      setReattached(undefined);
      setReattaching(false);
      return;
    }
    startRef.current(launch);
    return () => {
      retryGeneration.invalidate();
      abortRef.current?.abort();
      abortRef.current = undefined;
    };
  }, [launch, retryGeneration]);

  // Offered by the retryable-failure alert alone: the run is over (the lifecycle
  // tore down), so a fresh dial on the same invitation cannot race it, and the
  // same secret stays valid for the original link -- the security category
  // instead forces a fresh invitation, and an output failure must not re-run an
  // exchange that already succeeded. Gated on the invitation's expiry as well:
  // re-dialing a lapsed credential cannot succeed (no peer can pass it).
  function tryAgain() {
    if (launch === undefined || failure?.retry !== "offered") return;
    if (!acceptorRetryAllowed(launch.invitation.terms.expires, new Date()))
      return;
    const retryLaunch = launch;
    abortRef.current?.abort();
    abortRef.current = undefined;
    const channel = transportForEndpointChannel(
      retryLaunch.invitation.endpoint.channel,
      deploymentProfile() === "console",
    );
    const runMode = selectExchangeDriver(channel, deploymentProfile()).kind;
    const failedJobId = currentJobIdRef.current;
    // A server-job retry DELETEs the failed (already-terminal) job before
    // recreating: reject-until-DELETE 409s the create while the prior exchange
    // still holds the console's single slot. A browser retry re-dials with no
    // server job to discard.
    if (runMode === "server-job" && failedJobId !== undefined) {
      currentJobIdRef.current = undefined;
      const retry = retryGeneration.next();
      void discardServerJob(jobApiClient, failedJobId).then(() => {
        if (retryGeneration.isCurrent(retry)) start(retryLaunch);
      });
      return;
    }
    start(retryLaunch);
  }

  // Discard the current server-job accept when the operator leaves
  // (the run column's fresh-invitation link, back-to-columns): cancel-if-running,
  // DELETE, clear the recovery record. Fire-and-forget, and a no-op on a browser
  // accept or before any job exists. Frees the console's single slot.
  function abandonRun() {
    retryGeneration.invalidate();
    const jobId = currentJobIdRef.current;
    if (jobId === undefined) return;
    currentJobIdRef.current = undefined;
    void discardServerJob(jobApiClient, jobId);
  }

  const keptFilesNotice = keptFilesAcceptanceNotice(keptFiles);

  return {
    run,
    outputs,
    rotatedSecret,
    failure,
    runRecord,
    warnings,
    notices:
      keptFilesNotice === undefined ? notices : [keptFilesNotice, ...notices],
    jobId: currentJobId,
    reattached,
    reattaching,
    tryAgain,
    partnerCertificateAnswered: (outcome) =>
      setFailure((current) => withPartnerCertificateAnswered(current, outcome)),
    abandonRun,
  };
}
