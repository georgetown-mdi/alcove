import { useEffect, useMemo, useRef, useState } from "react";

import { InternalConsistencyError } from "@alcove/errors/errors";
import { assertFirstRoundWithinSetMaximum } from "@alcove/core/exchange/firstRoundCapacity";
import { getLogger } from "@alcove/untrusted-text/logger";
import { handshakeRoleForRendezvousRole } from "@alcove/core/rendezvous";
import { loadPsiBackend } from "@alcove/core/psi/psiBackend";

import {
  AcceptedSignalingServerUnsetError,
  putSignalingServer,
} from "@psi/jobClient/signalingServerClient";
import {
  JobAcceptanceChoicesRefusedError,
  JobAcceptanceRefusedError,
  createFetchJobApiClient,
  createServerJobExchangeDriver,
} from "@psi/jobClient/serverJobExchangeDriver";
import {
  consoleAcceptanceChoicesRefusedAlert,
  consoleAcceptanceRefusedAlert,
  keptFilesAcceptanceNotice,
} from "@console/consoleInvitationModel";
import {
  discardServerJob,
  writeAttachment,
} from "@psi/jobClient/consoleJobAttachment";
import { acceptedInvitationPin } from "@psi/browserSigning";
import { createBrowserExchangeDriver } from "@psi/exchangeDriver";
import { dialAsAcceptor } from "@psi/transport/rendezvous";
import { openOneShotPeerConnection } from "@psi/exchangeLifecycle";
import { openRunConnectionWithRelayFallback } from "@psi/transport/relayFallback";

import { deploymentProfile } from "@utils/clientConfig";
import { useRequestGeneration } from "@utils/requestGeneration";
import { whenDiagnostic } from "@utils/diagnostics";

import { selectExchangeDriver } from "@psi/exchangeDriverSelection";

import {
  HELD_ID_RUN_NOTICE,
  undeclaredColumnsRunNotice,
} from "@psi/runWarnings";

import { buildRunOutputs, recordDownloadUrls } from "@psi/runOutputs";
import { invitationUsable } from "@psi/formatting";
import { loadWebPsiEngine } from "@psi/webPsiEngine";

import {
  WAITING_STAGE_ID,
  initialRun,
  runWithFailure,
  stagesFor,
} from "./exchangeRun";
import { failureFor, withPartnerCertificateAnswered } from "./runFailure";
import { acceptorSentIdentity } from "./keptConfigurationReviewModel";
import { buildRunEvents } from "./runEvents";
import { oneOffRunRelayPlan } from "./oneOffTurnKey";
import { openHostedSftpRun } from "./hostedSftpRun";
import { prepareAcceptorExchange } from "./acceptorExchange";
import { useFailedRunRecord } from "./useFailedRunRecord";
import { useFinishedRunTurnToken } from "./useFinishedRunTurnToken";

import type {
  AcceptableInvitation,
  AcceptorDataEdits,
} from "@psi/acceptInvitation";
import type {
  Acquire,
  ExchangeErrorCategory,
  GenerateOutput,
} from "@psi/exchangeLifecycle";
import type { AvailableRecordOffer, RunOutputs } from "@psi/runOutputs";
import type {
  JobInputSource,
  JobRunStatus,
  ServerJobAcceptanceDriverConfig,
  ServerJobExchangeTransport,
} from "@psi/jobClient/serverJobExchangeDriver";
import type { AcceptedSignalingServer } from "@console/signalingServerModel";
import type { CSVRow } from "@alcove/csv/file";
import type { ExchangeDriver } from "@psi/exchangeDriver";
import type { ExchangeRun } from "./exchangeRun";
import type { HostedSftpRun } from "./hostedSftpRun";
import type { InvitationToken } from "@alcove/core/config/invitation";
import type { JobExchangeOptions } from "@alcove/console-job-api/intentSchemas";
import type { OneOffTurnToken } from "./oneOffTurnKey";
import type { OwnRelay } from "@psi/transport/ownRelaySetting";
import type { PartnerCertificateTrustEnding } from "@psi/jobClient/partnerCertificateTrustClient";
import type { ReceiptsIntentFields } from "@psi/receiptsModel";
import type { RunConfiguration } from "@alcove/console-job-api/runConfiguration";
import type { RunDiagnosticsIntentFields } from "@psi/runDiagnosticsModel";
import type { RunFailure } from "./runFailure";
import type { ServerJobRunChoices } from "./inviterServerJob";
import type { SigningKeyHandle } from "@alcove/core/records/signingIdentity";
import type { Transport } from "@psi/transportChooser";
import type { WorkingFolderExchangeFileName } from "@alcove/console-job-api/consoleInvitation";

const log = getLogger("useAcceptorExchange");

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

/** The inputs {@link acceptorServerJobConfig} assembles a driver config from. */
type AcceptorServerJobArgs = {
  /** The reference of the invitation the console holds. */
  invitationReference: string;
  /** This party's name, sent as `--identity`; absent over a kept
   * `alcove.yaml` ({@link acceptorSentIdentity}). */
  acceptorName?: string;
  edits: AcceptorDataEdits;
  inputSource: JobInputSource;
  transport: ServerJobExchangeTransport;
  /** Whether several of THIS party's records may match one of the partner's, as
   * the accepting operator set it at the seat. The console's `alcove accept`
   * writes it into this party's terms, so the run the console conducts
   * presents the value the operator consented to. */
  deduplicate: boolean;
} & ServerJobRunChoices;

/**
 * Assemble the driver config for a console server-job accept -- a file-drop,
 * SFTP or WebRTC exchange the console runs on this party's behalf -- as an
 * acceptance ({@link ServerJobAcceptanceDriverConfig}): the invitation as
 * `encoded`, this party's name and `deduplicate`, and its choices, from which
 * the console's `alcove accept` writes the working folder's `alcove.yaml` and
 * `.alcove.key`. No arm has a connection field: the console holds the
 * connection the operator set up, so no host, credential, or fingerprint
 * transits the browser.
 *
 * The confirm-columns `edits` are threaded into the config so the CLI honors
 * them rather than inferring metadata from the CSV column names.
 *
 * Pure and exported so the derivation is the tested boundary, without running
 * the hook.
 *
 * @internal
 */
export function acceptorServerJobConfig({
  invitationReference,
  acceptorName,
  edits,
  inputSource,
  transport,
  deduplicate,
  csvDelimiter,
  options,
  runDiagnostics,
  receipts,
}: AcceptorServerJobArgs): ServerJobAcceptanceDriverConfig {
  if (inputSource.kind !== "workFile")
    throw new Error("a console acceptance reads a mounted input file");
  return {
    transport,
    side: "acceptor",
    invitationReference,
    ...(acceptorName !== undefined ? { identity: acceptorName } : {}),
    deduplicate,
    inputSource,
    metadata: edits.metadata,
    standardization: edits.standardization,
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
    ...(options !== undefined ? { options } : {}),
    ...(runDiagnostics !== undefined ? { runDiagnostics } : {}),
    ...(receipts !== undefined ? { receipts } : {}),
  };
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
   * request ({@link acceptorWebrtcTransport}). */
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
 * Set the console to the coordination server and relay a WebRTC accept dials,
 * which the console holds the invitation's against, refusing the run if a
 * later change replaced them, and return the transport the create rides. The
 * create also states `allowedRelays`, the relays the review committed, which
 * the console writes into the run's `alcove.yaml`; unset restricts nothing.
 *
 * @throws {AcceptedSignalingServerUnsetError} when the console is not set to it.
 */
export async function acceptorWebrtcTransport(
  accepted: AcceptedSignalingServer,
  allowedRelays: ReadonlyArray<string> | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<ServerJobExchangeTransport> {
  const { relay } = accepted.signalingServer;
  const put = await putSignalingServer(
    accepted.address,
    fetchImpl,
    relay !== undefined ? { invitationRelay: relay } : undefined,
  );
  if (put.kind === "refused")
    throw new AcceptedSignalingServerUnsetError(true, put.message);
  if (put.kind !== "ok")
    throw new AcceptedSignalingServerUnsetError(
      false,
      put.kind === "superseded"
        ? "The coordination server setting changed while it was being set."
        : "The console did not answer when it was set.",
    );
  return {
    channel: "webrtc",
    ...(allowedRelays !== undefined ? { allowedRelays } : {}),
  };
}

/** Resolve an {@link AcceptorLaunchSource} to the driver's {@link JobInputSource}:
 * an `inline` File is read to its text (the hosted path keeps File + text()), a
 * `workFile` reference passes through unchanged (the console path submits no
 * content). */
async function resolveJobInputSource(
  source: AcceptorLaunchSource,
): Promise<JobInputSource> {
  return source.kind === "inline"
    ? { kind: "inline", csv: await source.file.text() }
    : { kind: "workFile", name: source.name };
}

/**
 * The run half of the acceptor console, started the moment the launch appears
 * (the confirm-columns step's "Start exchange" is the start; no second
 * press). It mirrors {@link useInviterExchange}'s shape -- a single
 * AbortController per run, StrictMode/re-entry guards, the URL-revocation
 * effect, and an effect keyed on the launch so a superseded launch aborts and
 * resets -- with the acceptor's own differences:
 *
 *  - The acceptor is the PSI INITIATOR ({@link handshakeRoleForRendezvousRole}).
 *  - It DIALS the inviter's derived id ({@link dialAsAcceptor}), which tears down
 *    its own peer on failure, so no redundant destroy here.
 *  - The prepared exchange adopts the invitation's terms with the committed name
 *    and the confirm-columns edits ({@link prepareAcceptorExchange}).
 *
 * On the hosted build an SFTP invitation runs in this browser through an SFTP
 * relay ({@link openHostedSftpRun}), where the shared directory assigns the
 * handshake role.
 *
 * On a console build accepting a filedrop or SFTP invitation the console runs
 * the exchange through the job API instead ({@link acceptorServerJobConfig} ->
 * {@link createServerJobExchangeDriver}), mirroring the inviter's server-job
 * path: no dial, no PSI library here, and the acceptor's own-perspective terms
 * go to the console alongside its mounted-file reference (no file content
 * transits the browser). An SFTP accept additionally reads the
 * operator-authored connection off the console, so no host, credential, or
 * fingerprint transits the browser either.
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

    const { invitation, acceptorName, rawRows, columns, edits, inputSource } =
      current;
    const { options, runDiagnostics, receipts, deduplicate } = current;
    const { csvDelimiter } = current;
    const { terms, endpoint } = invitation;
    // The console transport this endpoint runs over, threaded to failureFor so a
    // console mounted-file create rejection (a workFile 400) names the file cause
    // and routes recovery to the file step. On a console build this is `filedrop`,
    // `sftp` or `webrtc` (each -> server-job); off it, `browser` for WebRTC
    // and `sftp` for SFTP, each run in this browser.
    const channel = transportForEndpointChannel(
      endpoint.channel,
      deploymentProfile() === "console",
    );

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
        current.csvDelimiter,
        receipt,
      );
    };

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

      // The exchange runs on the invitation's terms (adopted with this party's
      // identity), with the confirm-columns edits threaded in locally -- the
      // same spec assembly the browser accept path performs.
      const prepared = prepareAcceptorExchange({
        linkageTerms: terms.linkageTerms,
        acceptorName,
        edits,
        rawRows,
        columns,
        deduplicate,
      });
      await assertFirstRoundWithinSetMaximum(prepared, {
        onProgress: onPsiProgress,
        signal,
      });
      onStages(stagesFor(prepared, "acceptor"));
      const undeclaredNotice = undeclaredColumnsRunNotice(prepared);
      if (undeclaredNotice !== undefined) onRunNotice(undeclaredNotice);

      // Fail fast: await the WASM library before connecting, so a WASM-load
      // failure is reported before this party publishes anything on the wire.
      // The owner's later `await psi` on the same (now-resolved) promise is
      // then instant.
      await psi;
      return { psi, prepared };
    };

    // Dial the inviter's derived id. dialAsAcceptor and the open after it
    // each tear down their own failure, so acquisition stays atomic without a
    // redundant destroy here.
    const acquireWith =
      (token: InvitationToken): Acquire =>
      async (context) => {
        const { signal, onCloseOutcome, onStage, onRunNotice } = context;
        const { onPartnerReached, onRunNoticeWithdrawn } = context;
        if (endpoint.channel !== "webrtc")
          throw new InternalConsistencyError(
            "a WebRTC accept reached the browser with another endpoint",
          );
        const { psi, prepared } = await prepareRun(context);
        onStage(WAITING_STAGE_ID);
        const relayPlan = await oneOffRunRelayPlan(
          token.sharedSecret,
          {
            invitationRelay: endpoint.relay,
            allowedRelays: current.allowedRelays,
            ownRelay: current.ownRelay,
            defaultRelayOn: current.defaultRelayOn,
          },
          turnToken,
          { signal, onRunNotice },
        );
        const connection = await openRunConnectionWithRelayFallback({
          role: "acceptor",
          sharedSecret: token.sharedSecret,
          relays: relayPlan.websocketRelays,
          signal,
          onCloseOutcome,
          onExchangePath: context.onExchangePath,
          openWebRtc: async ({ signal: webRtcSignal, onPathFailed }) => {
            const [peer, conn] = await dialAsAcceptor(
              token.sharedSecret,
              endpoint,
              {
                signal: webRtcSignal,
                ...relayPlan,
                onIdHeld: () => onRunNotice(HELD_ID_RUN_NOTICE),
                onIdFreed: () => onRunNoticeWithdrawn?.(HELD_ID_RUN_NOTICE),
                onPathFailed,
                onPartnerReached,
              },
            );
            return openOneShotPeerConnection(peer, conn, {
              signal: webRtcSignal,
              onCloseOutcome,
              onPathFailed,
            });
          },
        });
        return { ...connection, psi, prepared };
      };

    // A hosted SFTP accept meets the inviter in the shared directory, which
    // assigns the handshake role.
    const sftpAcquire: Acquire = async (context) => {
      if (hostedSftp === undefined)
        throw new InternalConsistencyError(
          "an SFTP accept reached the browser with no connection",
        );
      const { psi, prepared } = await prepareRun(context);
      context.onStage(WAITING_STAGE_ID);
      const opened = await openHostedSftpRun(
        hostedSftp,
        { basis: invitation, expires: terms.expires },
        {
          signal: context.signal,
          onRunNotice: context.onRunNotice,
          accepting: true,
        },
      );
      return { ...opened, psi, prepared };
    };

    const signing = {
      ...(current.signer !== undefined && { signer: current.signer }),
      ...acceptedInvitationPin(terms),
    };
    // A run in this browser needs the invitation's secret, which only an
    // invitation this browser decoded holds; the console reviews its
    // invitations and runs every one as a server job.
    const browserDriver = (): ExchangeDriver<RunOutputs> => {
      if (invitation.source !== "decoded")
        throw new InternalConsistencyError(
          "an invitation the console reviewed reached a run in this browser",
        );
      const { token } = invitation;
      return endpoint.channel === "sftp"
        ? createBrowserExchangeDriver<RunOutputs>({
            acquire: sftpAcquire,
            sharedSecret: token.sharedSecret,
            expires: token.expires,
            ...signing,
            generateOutput,
          })
        : createBrowserExchangeDriver<RunOutputs>({
            acquire: acquireWith(token),
            exchangeRole: handshakeRoleForRendezvousRole("acceptor"),
            sharedSecret: token.sharedSecret,
            expires: token.expires,
            ...signing,
            generateOutput,
          });
    };

    // The intent arm the console runs this accept over: an SFTP endpoint takes
    // the sftp arm (the console connects to the operator-authored server), a
    // WebRTC endpoint the webrtc arm, every other server-job endpoint the
    // filedrop arm. None holds connection material -- the SFTP
    // host/credential/fingerprint and the coordination server live on the
    // console, which holds the invitation's server against the one it was set
    // to.
    const fixedTransport: ServerJobExchangeTransport | undefined =
      endpoint.channel === "sftp"
        ? { channel: "sftp" }
        : endpoint.channel === "filedrop"
          ? { channel: "filedrop" }
          : undefined;
    const { signalingServer, allowedRelays } = current;
    const serverJobTransport =
      async (): Promise<ServerJobExchangeTransport> => {
        if (fixedTransport !== undefined) return fixedTransport;
        if (signalingServer === undefined)
          throw new Error(
            "a console WebRTC accept was launched without its coordination server",
          );
        return acceptorWebrtcTransport(signalingServer, allowedRelays);
      };

    // The console performs the server-job exchange: the driver POSTs the
    // reference of the invitation the console holds, with the input source,
    // to the job API,
    // and maps the server's event stream onto the same lifecycle
    // events. It owns no peer connection or PSI library, so `acquire`/`generateOutput`
    // and the dial go unused on this path. The input source is a
    // REFERENCE to the operator-mounted file (no content transits the browser);
    // resolving it (a `workFile` passes through, an inline File is read to text) is
    // the only async step before the run, so it precedes the driver build. The
    // resolved source is captured so failureFor can name the file cause on a create
    // rejection.
    let jobInputSource: JobInputSource | undefined;
    const serverJobDriver = async (): Promise<ExchangeDriver<RunOutputs>> => {
      if (invitation.source !== "reviewed")
        throw new Error("a console acceptance runs a reviewed invitation");
      jobInputSource = await resolveJobInputSource(inputSource);
      const transport = await serverJobTransport();
      const sentIdentity = acceptorSentIdentity(invitation, acceptorName);
      return createServerJobExchangeDriver({
        ...acceptorServerJobConfig({
          invitationReference: invitation.invitationReference,
          ...(sentIdentity !== undefined ? { acceptorName: sentIdentity } : {}),
          edits,
          inputSource: jobInputSource,
          transport,
          deduplicate,
          csvDelimiter,
          options,
          runDiagnostics,
          receipts,
        }),
        // Persist the created job's id so a reload or hard tab close can re-attach
        // to the console's run, and track it for the deliberate-discard paths.
        onJobCreated: (jobId) => {
          currentJobIdRef.current = jobId;
          setCurrentJobId(jobId);
          writeAttachment({
            jobId,
            seat: "acceptor",
            channel: transport.channel,
          });
        },
        onFilesKept: setKeptFiles,
      });
    };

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
          inputSource: jobInputSource,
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
            ? await serverJobDriver()
            : browserDriver();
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
