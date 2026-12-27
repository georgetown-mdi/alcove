import {
  AcceptedSignalingServerUnsetError,
  putSignalingServer,
} from "@psi/jobClient/signalingServerClient";
import { acceptorSentIdentity } from "@exchange/keptConfigurationReviewModel";
import { createServerJobExchangeDriver } from "@psi/jobClient/serverJobExchangeDriver";
import { writeAttachment } from "@psi/jobClient/consoleJobAttachment";

import type {
  AcceptorLaunch,
  AcceptorLaunchSource,
} from "@exchange/useAcceptorExchange";
import type {
  JobInputSource,
  ServerJobAcceptanceDriverConfig,
  ServerJobExchangeTransport,
} from "@psi/jobClient/serverJobExchangeDriver";
import type { AcceptedSignalingServer } from "./signalingServerModel";
import type { AcceptorDataEdits } from "@psi/acceptInvitation";
import type { ExchangeDriver } from "@psi/exchangeDriver";
import type { RunOutputs } from "@psi/runOutputs";
import type { ServerJobRunChoices } from "@exchange/inviterServerJob";
import type { WorkingFolderExchangeFileName } from "@alcove/console-job-api/consoleInvitation";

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

/** The transport the console runs `launch` over: an SFTP endpoint takes the
 * sftp arm (the console connects to the operator-authored server), a WebRTC
 * endpoint the webrtc arm, every other endpoint the filedrop arm. None holds
 * connection material -- the SFTP host/credential/fingerprint and the
 * coordination server live on the console, which holds the invitation's server
 * against the one it was set to. */
async function serverJobTransport({
  invitation: { endpoint },
  signalingServer,
  allowedRelays,
}: AcceptorLaunch): Promise<ServerJobExchangeTransport> {
  if (endpoint.channel === "sftp") return { channel: "sftp" };
  if (endpoint.channel === "filedrop") return { channel: "filedrop" };
  if (signalingServer === undefined)
    throw new Error(
      "a console WebRTC accept was launched without its coordination server",
    );
  return acceptorWebrtcTransport(signalingServer, allowedRelays);
}

/**
 * One attempt at an accept run on the console: the driver POSTs the reference
 * of the invitation the console holds, with the input source, to the job API,
 * and maps the server's event stream onto the lifecycle events. The input
 * source is a REFERENCE to the operator-mounted file, so no content transits
 * the browser. Building it is asynchronous: a WebRTC accept first sets the
 * console to the invitation's coordination server
 * ({@link acceptorWebrtcTransport}).
 */
export async function consoleAcceptorDriver({
  launch,
  onJobCreated,
  onFilesKept,
}: {
  launch: AcceptorLaunch;
  /** Takes the id of the job the console created for this run. */
  onJobCreated: (jobId: string) => void;
  /** Takes the files `alcove accept` took the invitation into, which were
   * already in the working folder. */
  onFilesKept: (files: ReadonlyArray<WorkingFolderExchangeFileName>) => void;
}): Promise<ExchangeDriver<RunOutputs>> {
  const { invitation, acceptorName, edits, deduplicate } = launch;
  const { csvDelimiter, options, runDiagnostics, receipts } = launch;
  if (invitation.source !== "reviewed")
    throw new Error("a console acceptance runs a reviewed invitation");
  const inputSource = await resolveJobInputSource(launch.inputSource);
  const transport = await serverJobTransport(launch);
  const sentIdentity = acceptorSentIdentity(invitation, acceptorName);
  return createServerJobExchangeDriver({
    ...acceptorServerJobConfig({
      invitationReference: invitation.invitationReference,
      ...(sentIdentity !== undefined ? { acceptorName: sentIdentity } : {}),
      edits,
      inputSource,
      transport,
      deduplicate,
      csvDelimiter,
      options,
      runDiagnostics,
      receipts,
    }),
    onJobCreated: (jobId) => {
      onJobCreated(jobId);
      // A reload or hard tab close re-attaches to the console's run by this.
      writeAttachment({ jobId, seat: "acceptor", channel: transport.channel });
    },
    onFilesKept,
  });
}
