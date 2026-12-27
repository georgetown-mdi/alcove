import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { BROWSER_PSI_SET_MAX_ELEMENTS } from "@alcove/connection/frameSize";
import { InternalConsistencyError } from "@alcove/errors/errors";
import { assertFirstRoundWithinSetMaximum } from "@alcove/core/exchange/firstRoundCapacity";
import { getLogger } from "@alcove/untrusted-text/logger";
import { handshakeRoleForRendezvousRole } from "@alcove/core/rendezvous";
import { loadPsiBackend } from "@alcove/core/psi/psiBackend";
import { prepareForExchange } from "@alcove/core/exchange";

import {
  JobApiRequestError,
  createFetchJobApiClient,
  createServerJobExchangeDriver,
  readWatchedRunError,
} from "@psi/jobClient/serverJobExchangeDriver";
import {
  discardServerJob,
  writeAttachment,
} from "@psi/jobClient/consoleJobAttachment";
import { RunRelayWatch } from "@psi/transport/runRelayWatch";
import { createBrowserExchangeDriver } from "@psi/exchangeDriver";
import { inviterExchangeDataSpec } from "@psi/authoring/advancedInvite";
import { listenAsInviter } from "@psi/transport/rendezvous";
import { openOneShotPeerConnection } from "@psi/exchangeLifecycle";
import { openRunConnectionWithRelayFallback } from "@psi/transport/relayFallback";
import { ownRelayRead } from "@psi/transport/ownRelaySetting";

import {
  CoordinationServerUnreachableError,
  settingServerNamedBy,
} from "@psi/transport/signalingAddress";
import {
  DEFAULT_PEER_WAIT_TIMEOUT_MS,
  waitForIncomingConnection,
} from "@psi/transport/waitForConnection";
import { runRelayHosts } from "@psi/transport/runRelayPlan";

import { isConsoleBuild } from "@utils/clientConfig";
import { useRequestGeneration } from "@utils/requestGeneration";
import { whenDiagnostic } from "@utils/diagnostics";

import {
  HELD_ID_RUN_NOTICE,
  undeclaredColumnsRunNotice,
} from "@psi/runWarnings";

import { buildRunOutputs, recordDownloadUrls } from "@psi/runOutputs";
import { invitationUsable } from "@psi/formatting";
import { loadWebPsiEngine } from "@psi/webPsiEngine";
import { mintedInvitation } from "@psi/invitation";
import { selectExchangeDriver } from "@psi/exchangeDriverSelection";

import { failureFor, withPartnerCertificateAnswered } from "./runFailure";
import {
  inviterServerJobConfig,
  inviterServerJobTransport,
} from "./inviterServerJob";
import { buildRunEvents } from "./runEvents";
import { oneOffRunRelayPlan } from "./oneOffTurnKey";
import { openHostedSftpRun } from "./hostedSftpRun";
import { useFailedRunRecord } from "./useFailedRunRecord";
import { useFinishedRunTurnToken } from "./useFinishedRunTurnToken";

import {
  WAITING_STAGE_ID,
  initialRun,
  runWithFailure,
  stagesFor,
} from "./exchangeRun";

import type { DataConnection } from "peerjs";
import type Peer from "peerjs";

import type { HostedSftpRun } from "./hostedSftpRun";
import type { OneOffTurnToken } from "./oneOffTurnKey";
import type { PartnerCertificateTrustEnding } from "@psi/jobClient/partnerCertificateTrustClient";
import type { RunFailure } from "./runFailure";
import type { SigningKeyHandle } from "@alcove/core/records/signingIdentity";

import type {
  Acquire,
  ExchangeErrorCategory,
  GenerateOutput,
} from "@psi/exchangeLifecycle";
import type { AvailableRecordOffer, RunOutputs } from "@psi/runOutputs";
import type {
  JobInputSource,
  JobRunStatus,
  ServerJobExchangeTransport,
} from "@psi/jobClient/serverJobExchangeDriver";
import type { ExchangeDriver } from "@psi/exchangeDriver";
import type { ExchangeRun } from "./exchangeRun";

import type { GeneratedInvitation, InviterRunBasis } from "@psi/invitation";
import type { JobExchangeOptions } from "@alcove/console-job-api/intentSchemas";

import type { ReceiptsIntentFields } from "@psi/receiptsModel";
import type { RunConfiguration } from "@alcove/console-job-api/runConfiguration";
import type { RunDiagnosticsIntentFields } from "@psi/runDiagnosticsModel";
import type { Transport } from "@psi/transportChooser";

const log = getLogger("useInviterExchange");

/** The invitation a browser run listens on. A run of the opened
 * configuration has none, and only the console runs it. */
function browserRunInvitation(basis: InviterRunBasis): GeneratedInvitation {
  const minted = mintedInvitation(basis);
  if (minted === undefined)
    throw new Error("a run of the opened configuration reached the browser");
  return minted;
}

/** Which driver conducts a run over `channel` in this build. */
function runModeFor(channel: Transport) {
  return selectExchangeDriver(channel, isConsoleBuild() ? "console" : "hosted")
    .kind;
}

/**
 * Register the inviter at the coordination server `minted` names. A
 * registration that server did not answer, where it is the one the
 * invitation's Connection settings named rather than the deployment's own
 * ({@link settingServerNamedBy}), fails with
 * {@link CoordinationServerUnreachableError}, naming it.
 *
 * @internal exported for testing
 */
export async function listenAtInvitationServer(
  minted: Pick<GeneratedInvitation, "sharedSecret" | "connectionEndpoint">,
  options: NonNullable<Parameters<typeof listenAsInviter>[2]>,
): Promise<Peer> {
  const endpoint = minted.connectionEndpoint;
  if (endpoint?.channel !== "webrtc")
    throw new Error("a browser exchange's invitation names no webrtc endpoint");
  const registration = { unanswered: false };
  try {
    return await listenAsInviter(minted.sharedSecret, endpoint, {
      ...options,
      onPathFailed: (failure) => {
        if (failure === "signaling-unreachable") registration.unanswered = true;
        options.onPathFailed?.(failure);
      },
    });
  } catch (error) {
    const server = registration.unanswered
      ? settingServerNamedBy(endpoint)
      : undefined;
    if (server === undefined) throw error;
    throw new CoordinationServerUnreachableError(server, { cause: error });
  }
}

/**
 * The run half of the inviter console, started the moment the invitation is
 * minted: listen on the invitation's derived id, run the exchange when the
 * partner connects, and show the downloads. The connection lifecycle
 * (acquire/open/run/teardown, abort in any phase) is
 * {@link runExchangeLifecycle}; this hook owns the single AbortController per
 * invitation and folds the lifecycle's events into the console's pure
 * {@link ExchangeRun} model for the timeline and status panel.
 *
 * A regenerated invitation (a new object after start-over) restarts the whole
 * run: the effect keyed on `invitation` aborts the old lifecycle and starts a
 * fresh one.
 */
export function useInviterExchange({
  invitation,
  inviterName,
  channel,
  csvDelimiter,
  inputSource,
  options,
  runDiagnostics,
  receipts,
  signer,
  mountedConfigurationOpened,
  hostedSftp,
  turnToken,
}: {
  invitation: InviterRunBasis | undefined;
  inviterName: string;
  /** The transport chosen at Review & create, driving which {@link ExchangeDriver}
   * this run builds. A live run only ever starts for a channel the selector maps
   * to a live kind; the owner withholds the invitation for a save-file channel. */
  channel: Transport;
  /** The field delimiter this party chose for its own file: read by it on the
   * browser path and written into its own result file so that file reads back the
   * way its input did, and composed into the config a server-job run hands the
   * CLI. Undefined reads and writes commas, the default for a party that named
   * none. */
  csvDelimiter?: string;
  /** Where the console reads this party's input from on a server-job run
   * ({@link JobInputSource}): the console picker's mounted-file reference. Undefined
   * on the browser path, which re-parses the retained rows off the minted invitation
   * and never reads this. */
  inputSource: JobInputSource | undefined;
  /** The review step's file-handling choices for a server-job run. Undefined when
   * the operator changed nothing; unused on the browser path, which conducts the
   * exchange over WebRTC and has no shared directory to tune. */
  options?: JobExchangeOptions;
  /** The review step's per-run diagnostic and recovery choices, forwarded to the
   * intent unchanged; unused on the browser path for the same reason. */
  runDiagnostics?: RunDiagnosticsIntentFields;
  /** The review step's receipt-signing and retention choices, forwarded to the
   * intent unchanged; unused on the browser path, which produces no CLI config
   * and signs through `signer`. */
  receipts?: ReceiptsIntentFields;
  /** The signing identity a browser run signs its receipt with; absent, it
   * signs none. Unused on a server-job run. */
  signer?: SigningKeyHandle;
  /** Whether the operator opened the working folder's `alcove.yaml` for this
   * exchange. Forwarded to the intent, where true has the run use that file,
   * and the key file beside it or the key store it names, in place; unused on
   * the browser path, which has no working folder. */
  mountedConfigurationOpened?: boolean;
  /** A hosted SFTP run's connection; unused on every other run. */
  hostedSftp?: HostedSftpRun;
  /** The API token of the TURN key a browser WebRTC run mints from; unused
   * where the invitation's own relay names none. */
  turnToken?: OneOffTurnToken;
}): {
  run: ExchangeRun;
  outputs: RunOutputs | undefined;
  /** The next shared secret the completed in-browser run's terms exchange
   * derived, the one a hand-off to a managed exchange deposits; undefined before the run
   * completes and on a console-conducted run. */
  rotatedSecret: string | undefined;
  failure: RunFailure | undefined;
  /** Whether the failed run is known to have stopped without finishing: false
   * where the page lost contact with it, since it may still be going. */
  runStopped: boolean;
  /** The exchange record a failed in-browser run holds, offered for download
   * beside the failure; undefined on every other run. */
  runRecord: AvailableRecordOffer | undefined;
  warnings: ReadonlyArray<string>;
  /** The driver's `onNotice` lines, which ask nothing of the operator,
   * escaped as the warnings are. */
  notices: ReadonlyArray<string>;
  /** The console job id of the current server-job run, once created; undefined
   * on a browser run and before the job exists. Drives the completed-run recurring
   * hand-off panel. */
  jobId: string | undefined;
  /** The live status of the exchange this run re-attached to on a busy (409)
   * create, or undefined on a fresh run. Set when a start-time 409 re-attaches to
   * the exchange holding the console's single slot -- the run surface then heads
   * with recovery-style copy rather than fresh-success copy. */
  reattached: JobRunStatus | undefined;
  /** True from the moment a busy (409) create is detected until the liveness probe
   * settles: the interim during which the run surface suppresses the fresh-run
   * share block and shows a brief reconnecting notice, before it either resolves
   * to the recovery view (`reattached`) or falls back to the run's alert. */
  reattaching: boolean;
  /** When this browser stops waiting for the partner, once it is listening;
   * undefined before then and on a server-job run. */
  listeningUntil: Date | undefined;
  /** The browser run's own relay connections, once it reaches them;
   * undefined before then and on a server-job run. */
  relayWatch: RunRelayWatch | undefined;
  tryAgain: () => void;
  /** Record the console's answer to trusting the presented partner
   * certificate, which decides whether the retry is offered. */
  partnerCertificateAnswered: (outcome: PartnerCertificateTrustEnding) => void;
  abandonRun: () => void;
} {
  const [run, setRun] = useState<ExchangeRun>(initialRun);
  const [outputs, setOutputs] = useState<RunOutputs>();
  const [rotatedSecret, setRotatedSecret] = useState<string>();
  const [failure, setFailure] = useState<RunFailure>();
  const [ownRunStopped, setOwnRunStopped] = useState(false);
  const { runRecord, offerRunRecord, clearRunRecord } = useFailedRunRecord();
  const [warnings, setWarnings] = useState<Array<string>>([]);
  const [notices, setNotices] = useState<Array<string>>([]);
  const [listeningUntil, setListeningUntil] = useState<Date>();
  const [relayWatch, setRelayWatch] = useState<RunRelayWatch>();
  // The status of an exchange this run re-attached to on a busy (409) create,
  // else undefined. Drives the run surface's recovery-style copy; reset when a run
  // restarts or the invitation is discarded.
  const [reattached, setReattached] = useState<JobRunStatus>();
  // True while a detected busy (409) create is being resolved to a re-attachment,
  // before the liveness probe settles. Drives the interim reconnecting notice and
  // the fresh-run share-block suppression; reset when a run restarts or the
  // invitation is discarded.
  const [reattaching, setReattaching] = useState(false);
  // The current run's console job id as reactive state (the ref below drives the
  // synchronous discard paths). Set on create, cleared when a run restarts or the
  // invitation is discarded, so the recurring hand-off panel reads only the live run.
  const [currentJobId, setCurrentJobId] = useState<string>();

  // Back to the state before a run. Stable, since the start effect depends on
  // it: a new one each render would abort and restart the run. The first
  // render's `clearRunRecord` serves every later one: it only sets state.
  const resetRun = useCallback(() => {
    setRun(initialRun());
    setOutputs(undefined);
    setRotatedSecret(undefined);
    setFailure(undefined);
    setOwnRunStopped(false);
    clearRunRecord();
    setWarnings([]);
    setNotices([]);
    setCurrentJobId(undefined);
    setReattached(undefined);
    setReattaching(false);
    setListeningUntil(undefined);
    setRelayWatch(undefined);
  }, []);

  // The job API client, one instance per hook: `tryAgain` and `abandonRun`
  // discard a job through it, and a run refused because the console is busy
  // re-attaches to the job in its slot through it. The server-job driver
  // keeps its own default client.
  const jobApiClient = useMemo(() => createFetchJobApiClient(), []);

  // The console job id of the current run, set by the driver's `onJobCreated`
  // once `POST /api/jobs` resolves, or on a re-attachment to the job in the
  // console's slot. `tryAgain` reads it to DELETE the failed job before
  // recreating, which the console would otherwise refuse with a 409, and
  // `abandonRun` to discard the job when the operator leaves; each clears it.
  // Undefined on a browser run, and until the first job is created.
  const currentJobIdRef = useRef<string | undefined>(undefined);

  // Drives the lifecycle's AbortSignal; the effect cleanup below aborts it so
  // an unmount (or a superseded invitation) tears down any in-flight wait or
  // exchange and every owner-driven callback stops firing. The cleanup also
  // clears the ref: under React StrictMode's mount/unmount/mount the start
  // effect re-runs, and a stale aborted controller left in the ref would trip
  // the re-entry guard and the real run would never start.
  const abortRef = useRef<AbortController | undefined>(undefined);

  // Which retry is the live one: a server-job retry starts its run only once the
  // failed job's discard settles, and a superseded invitation, a leave, or a
  // newer retry in that window means that run is no longer wanted.
  const retryGeneration = useRequestGeneration();

  // Revoke this run's object URLs when they are replaced or the owner
  // unmounts: createObjectURL keeps each Blob alive until revoked, and the
  // verification-keys blob is private material, so it should not outlive the
  // run that backs it.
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

  function start(minted: InviterRunBasis) {
    // Guard against re-entry: once a run is in flight its AbortController is
    // stored here, and starting a second would orphan the first's signal and
    // race two lifecycles on shared state. A deliberate restart (try again,
    // a new invitation) clears the ref first.
    if (abortRef.current) return;
    const controller = new AbortController();
    abortRef.current = controller;

    resetRun();

    // Output-generation half. The URLs the build creates are revoked when the
    // outputs are replaced or the console unmounts (effect above); a throw
    // mid-build revokes its own partial URLs (see buildRunOutputs).
    const generateOutput: GenerateOutput<RunOutputs> = (
      result,
      prepared,
      receipt,
    ) => {
      log.info("linkage complete, generating results and record files");
      return buildRunOutputs(
        result,
        prepared,
        {
          create: (blob) => window.URL.createObjectURL(blob),
          revoke: (url) => window.URL.revokeObjectURL(url),
        },
        csvDelimiter,
        receipt,
      );
    };

    // The WASM library is awaited before the inviter listens, so a load that
    // fails ends the run before any partner is waited for.
    const prepareRun = async ({
      signal,
      onStages,
      onPsiProgress,
      onRunNotice,
    }: Parameters<Acquire>[0]) => {
      const psi = loadPsiBackend(
        { loadWasm: loadWebPsiEngine },
        { isNode: false },
      ).then((selection) => selection.library);
      // A preparation that throws first never reaches the await below; this
      // keeps a load rejecting after it from being an unhandled rejection.
      void psi.catch(() => undefined);

      // The exchange runs on the very terms embedded in the token (the
      // acceptor adopts them from the invitation), with this party's authored
      // metadata and standardization threaded in locally, through the
      // builder that reconciles authored standardization to the terms.
      const prepared = prepareForExchange(
        inviterExchangeDataSpec(minted.linkageTerms, {
          metadata: minted.metadata,
          standardization: minted.standardization,
          includeOwnColumns: minted.includeOwnColumns,
          includeMatchingKey: minted.includeMatchingKey,
        }),
        inviterName,
        minted.rawRows,
        minted.columns,
        undefined,
        undefined,
        BROWSER_PSI_SET_MAX_ELEMENTS,
      );
      await assertFirstRoundWithinSetMaximum(prepared, {
        onProgress: onPsiProgress,
        signal,
      });
      onStages(stagesFor(prepared));
      const undeclaredNotice = undeclaredColumnsRunNotice(prepared);
      if (undeclaredNotice !== undefined) onRunNotice(undeclaredNotice);
      await psi;
      return { psi, prepared };
    };

    const acquire: Acquire = async (context) => {
      const { signal, onCloseOutcome, onStage, onRunNotice } = context;
      const { onPartnerReached, onRunNoticeWithdrawn } = context;
      const token = browserRunInvitation(minted);
      const { psi, prepared } = await prepareRun(context);

      onStage(WAITING_STAGE_ID);
      const relaySources = {
        readOwn: () => ownRelayRead(minted.ownRelay),
        switchedOn: () => minted.defaultRelayOn === true,
      };
      const watch = new RunRelayWatch(
        runRelayHosts(undefined, minted.allowedRelays, relaySources),
      );
      if (!signal.aborted) setRelayWatch(watch);
      // Listen on the derived inviter id, then await the acceptor's inbound
      // connection. Destroy the peer on a wait failure so acquisition stays
      // atomic (the lifecycle's teardown only ever covers a returned
      // connection); the open below tears down its own failure.
      const relayPlan = await oneOffRunRelayPlan(
        token.sharedSecret,
        minted,
        turnToken,
        {
          signal,
          onRunNotice,
          onDefaultRelayEnrollment: watch.onDefaultRelayEnrollment,
        },
      );
      const connection = await openRunConnectionWithRelayFallback({
        role: "inviter",
        sharedSecret: token.sharedSecret,
        relays: relayPlan.websocketRelays,
        relayWatch: watch,
        signal,
        onCloseOutcome,
        onExchangePath: context.onExchangePath,
        openWebRtc: async ({ signal: webRtcSignal, onPathFailed }) => {
          const peer = await listenAtInvitationServer(token, {
            signal: webRtcSignal,
            ...relayPlan,
            onIdHeld: () => onRunNotice(HELD_ID_RUN_NOTICE),
            onIdFreed: () => onRunNoticeWithdrawn?.(HELD_ID_RUN_NOTICE),
            ...(onPathFailed !== undefined ? { onPathFailed } : {}),
          });
          // The wait ends at the partner-wait ceiling, or sooner where the
          // invitation expires first, and the share screen states that
          // deadline.
          const waitUntil = new Date(
            Math.min(
              Date.now() + DEFAULT_PEER_WAIT_TIMEOUT_MS,
              Date.parse(token.expires),
            ),
          );
          if (!signal.aborted) setListeningUntil(waitUntil);
          let conn: DataConnection;
          try {
            conn = await waitForIncomingConnection(peer, {
              signal: webRtcSignal,
              until: waitUntil,
              onPathFailed,
              onPartnerReached,
            });
          } catch (error) {
            peer.destroy();
            throw error;
          }
          return openOneShotPeerConnection(peer, conn, {
            signal: webRtcSignal,
            onCloseOutcome,
            onPathFailed,
            partnerOpenedChannel: true,
          });
        },
      });
      return { ...connection, psi, prepared };
    };

    // A hosted SFTP run meets the partner in the shared directory, which
    // assigns the handshake role.
    const sftpAcquire: Acquire = async (context) => {
      const { signal, onStage, onRunNotice } = context;
      if (hostedSftp === undefined)
        throw new InternalConsistencyError(
          "an SFTP run reached the browser with no connection",
        );
      const token = browserRunInvitation(minted);
      const { psi, prepared } = await prepareRun(context);
      onStage(WAITING_STAGE_ID);
      const opened = await openHostedSftpRun(
        hostedSftp,
        { basis: minted, expires: token.expires },
        {
          signal,
          onRunNotice,
          onWaitUntil: (until) => {
            if (!signal.aborted) setListeningUntil(until);
          },
        },
      );
      return { ...opened, psi, prepared };
    };

    const browserDriver = (): ExchangeDriver<RunOutputs> => {
      const token = browserRunInvitation(minted);
      if (channel === "sftp")
        return createBrowserExchangeDriver<RunOutputs>({
          acquire: sftpAcquire,
          sharedSecret: token.sharedSecret,
          expires: token.expires,
          ...(signer !== undefined && { signer }),
          generateOutput,
        });
      return createBrowserExchangeDriver<RunOutputs>({
        acquire,
        exchangeRole: handshakeRoleForRendezvousRole("inviter"),
        sharedSecret: token.sharedSecret,
        expires: token.expires,
        ...(signer !== undefined && { signer }),
        generateOutput,
      });
    };

    // Reached only for a server-job selection, which the selector never
    // produces for `browser`.
    const serverJobTransport = (): ServerJobExchangeTransport => {
      if (channel === "browser")
        throw new Error("a browser exchange reached the server-job driver");
      return inviterServerJobTransport(
        channel,
        mintedInvitation(minted) ?? {},
        mountedConfigurationOpened === true,
      );
    };

    // The console conducts the exchange: the driver POSTs the sealed
    // terms, this party's authored metadata/standardization (when
    // present, so the CLI honors the operator's data-prep edits rather than
    // inferring), the shared secret, and the input source to the job API, then
    // maps the server's event stream onto the same lifecycle events. The input
    // source is a REFERENCE to the operator-mounted file, so no content
    // transits the browser. It owns no peer connection or PSI library, so
    // `acquire`/`generateOutput` go unused on this path.
    const serverJobDriver = (): ExchangeDriver<RunOutputs> => {
      if (inputSource === undefined)
        throw new Error("no input source for the server-job exchange");
      const transport = serverJobTransport();
      return createServerJobExchangeDriver({
        ...inviterServerJobConfig({
          minted,
          inputSource,
          transport,
          csvDelimiter,
          options,
          runDiagnostics,
          receipts,
          mountedConfigurationOpened,
        }),
        // Persist the created job's id so a reload or hard tab close can re-attach
        // to the console's run, and track it for the deliberate-discard paths.
        onJobCreated: (jobId) => {
          currentJobIdRef.current = jobId;
          setCurrentJobId(jobId);
          writeAttachment({
            jobId,
            seat: "inviter",
            channel: transport.channel,
          });
        },
      });
    };

    const runMode = runModeFor(channel);

    // Raise a failure's alert and freeze the run: the terminal path for every
    // error except a busy (409) create, which re-attaches instead. Whether this
    // party's own file read as a single column, which chooses a failure's copy,
    // is taken from the columns the mint bound.
    const raiseFailure = (
      category: ExchangeErrorCategory,
      error: unknown,
      configuration: RunConfiguration,
    ) => {
      setFailure(
        failureFor(category, error, {
          inputSource,
          channel,
          seat: "inviter",
          singleColumnInput: minted.columns.length === 1,
          thisSideNamed: options?.peerId !== undefined,
          sweepExchangeFiles: runDiagnostics?.sweepExchangeFiles === true,
          retainFiles: options?.retainFiles === true,
          ...configuration,
        }),
      );
      // With no job, only a create the console answered, or one refused
      // before it was sent, is known to have started none.
      setOwnRunStopped(
        currentJobIdRef.current === undefined
          ? category === "config" || error instanceof JobApiRequestError
          : readWatchedRunError(error) !== "lost",
      );
      setRun((current) => runWithFailure(current));
      dropRunSecrets();
    };

    const runEvents = buildRunEvents({
      signal: controller.signal,
      seat: "inviter",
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
    });

    void (async () => {
      let driver: ExchangeDriver<RunOutputs>;
      try {
        driver = runMode === "server-job" ? serverJobDriver() : browserDriver();
      } catch (error) {
        if (controller.signal.aborted) return;
        whenDiagnostic(() => console.error(error));
        setFailure(failureFor("exchange", error));
        setOwnRunStopped(true);
        setRun((current) => runWithFailure(current));
        dropRunSecrets();
        return;
      }
      await driver.run(runEvents);
    })();
  }

  // Start the run the moment an invitation exists -- the console's partner may
  // open the link right away, so the inviter listens without a Start press.
  // Keyed on the invitation: a superseded or discarded invitation aborts its
  // run, and a fresh mint after start-over begins a fresh one.
  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => {
    if (invitation === undefined) {
      // Start-over discarded the invitation: drop the finished run's state so
      // the output URLs are revoked now (the revocation effect's cleanup)
      // rather than lingering until the console unmounts.
      resetRun();
      return;
    }
    startRef.current(invitation);
    return () => {
      retryGeneration.invalidate();
      abortRef.current?.abort();
      abortRef.current = undefined;
    };
  }, [invitation, retryGeneration, resetRun]);

  // Offered by the retryable-failure alert alone: the run is over (the
  // lifecycle tore down), so a fresh listen on the same invitation cannot race
  // it, and the same secret stays valid for the partner's original link --
  // the security category instead forces a fresh invitation, and an output
  // failure must not re-run an exchange that already succeeded. Gated on the
  // invitation's expiry as well: re-listening on a lapsed credential cannot
  // succeed (no peer can pass it) and would keep the dead link advertised.
  // A run of the opened configuration has no invitation to lapse.
  function tryAgain() {
    const minted = mintedInvitation(invitation);
    if (
      invitation === undefined ||
      failure?.retry !== "offered" ||
      (minted !== undefined && !invitationUsable(minted.expires, new Date()))
    )
      return;
    const retryInvitation = invitation;
    abortRef.current?.abort();
    abortRef.current = undefined;
    const runMode = runModeFor(channel);
    if (failure.runGone === true) currentJobIdRef.current = undefined;
    const failedJobId = currentJobIdRef.current;
    // A server-job retry must DELETE the failed (already-terminal) job before
    // recreating: reject-until-DELETE 409s the create while the prior exchange
    // still occupies the console's single slot. A browser retry re-listens with
    // no server job to discard.
    if (runMode === "server-job" && failedJobId !== undefined) {
      currentJobIdRef.current = undefined;
      const retry = retryGeneration.next();
      void discardServerJob(jobApiClient, failedJobId).then(() => {
        if (retryGeneration.isCurrent(retry)) start(retryInvitation);
      });
      return;
    }
    start(retryInvitation);
  }

  // Discard the current server-job exchange when the operator leaves (start
  // over, run another): cancel-if-running, DELETE, clear the recovery record.
  // Fire-and-forget -- the caller navigates away -- and a no-op on a browser
  // run or before any job exists. This is what frees the console's single
  // slot for the next exchange.
  function abandonRun() {
    retryGeneration.invalidate();
    if (failure?.runGone === true) currentJobIdRef.current = undefined;
    const jobId = currentJobIdRef.current;
    if (jobId === undefined) return;
    currentJobIdRef.current = undefined;
    void discardServerJob(jobApiClient, jobId);
  }

  return {
    run,
    outputs,
    rotatedSecret,
    failure,
    runStopped:
      failure !== undefined &&
      outputs === undefined &&
      failure.category !== "output" &&
      (reattached === undefined ? ownRunStopped : failure.retry === "offered"),
    runRecord,
    warnings,
    notices,
    jobId: currentJobId,
    reattached,
    reattaching,
    listeningUntil,
    relayWatch,
    tryAgain,
    partnerCertificateAnswered: (outcome) =>
      setFailure((current) => withPartnerCertificateAnswered(current, outcome)),
    abandonRun,
  };
}
