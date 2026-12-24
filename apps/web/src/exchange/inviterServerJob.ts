import { intentFor } from "@psi/jobClient/serverJobExchangeDriver";

import type {
  ConsoleInvitationMintRequest,
  GeneratedInvitation,
} from "@psi/invitation";
import type {
  JobExchangeOptions,
  JobInvitationRequest,
} from "@alcove/console-job-api/intentSchemas";
import type {
  JobInputSource,
  ServerJobExchangeDriverConfig,
  ServerJobExchangeTransport,
} from "@psi/jobClient/serverJobExchangeDriver";
import type { LoadedEnforcementRecords } from "@console/loadedConfig";
import type { ReceiptsIntentFields } from "@psi/receiptsModel";
import type { RunDiagnosticsIntentFields } from "@psi/runDiagnosticsModel";
import type { Transport } from "@psi/transportChooser";

/**
 * The transport a console server-job run rides. No arm has a connection
 * field: the console holds the authored SFTP connection and coordination
 * server. The webrtc arm names the server and relay the invitation sends the
 * partner to, for the console to refuse the run unless they are the ones it
 * holds. An
 * endpoint the console cannot mint (no host or no path) throws. A run of the
 * opened configuration, `mountedConfigurationOpened`, dials the server its
 * file names, so its webrtc arm names none.
 */
export function inviterServerJobTransport(
  channel: Exclude<Transport, "browser">,
  minted: Pick<GeneratedInvitation, "connectionEndpoint">,
  mountedConfigurationOpened = false,
): ServerJobExchangeTransport {
  if (channel !== "webrtc" || mountedConfigurationOpened) return { channel };
  const endpoint = minted.connectionEndpoint;
  if (endpoint?.channel !== "webrtc") return { channel };
  if (endpoint.host === "" || endpoint.path === undefined)
    throw new Error(
      "The console minted a WebRTC invitation endpoint with no host or no " +
        `path (host "${endpoint.host}", path ${String(endpoint.path)}).`,
    );
  return {
    channel,
    signalingServer: {
      host: endpoint.host,
      ...(endpoint.port !== undefined ? { port: endpoint.port } : {}),
      path: endpoint.path,
      ...(endpoint.relay !== undefined ? { relay: endpoint.relay } : {}),
    },
  };
}

/** The run choices both seats' server-job configs forward to the intent, each
 * composing no key when absent. */
export interface ServerJobRunChoices {
  /** The field delimiter the operator chose at the file step, composed into the
   * config the console hands the CLI so the run reads the mounted file and writes
   * its result the way the console profiled it. Absent composes no key, which
   * reads and writes commas. */
  csvDelimiter?: string;
  /** The file-handling choices of the step before the run (the inviter's review
   * step, the acceptor's confirm-columns step), already resolved through the
   * retain-mode implication. Absent when the operator changed nothing, so the
   * composed config has no `options` block at all. */
  options?: JobExchangeOptions;
  /** The same step's per-run diagnostic and recovery choices, forwarded to the
   * intent unchanged. */
  runDiagnostics?: RunDiagnosticsIntentFields;
  /** The same step's receipt-signing and retention choices, forwarded to the
   * intent unchanged. */
  receipts?: ReceiptsIntentFields;
}

/**
 * Assemble the {@link ServerJobExchangeDriverConfig} for a console server-job
 * invite -- a file-drop, SFTP or WebRTC exchange the console runs on this
 * party's behalf. `transport` picks the intent arm; the SFTP arm has no connection
 * field because the console reads the operator-authored connection off
 * `GET /api/jobs/sftp`, so no host, credential, or fingerprint transits the
 * browser. Everything below the discriminant is channel-independent.
 * `linkageTerms` is the same value embedded in the minted token, reused
 * rather than re-derived, so the terms the partner adopts cannot diverge
 * from the terms this run executes on.
 *
 * This party's authored metadata and standardization ride along when the
 * mint resolved them, so the console's CLI honors the operator's data-prep
 * edits rather than inferring metadata from the CSV column names; an
 * unresolved field is forwarded as absent, matching how the browser path
 * guards these fields.
 *
 * `loadedEnforcementRecords` are the records a configuration opened from the
 * mount states and this console has no control for. An invitation authored here
 * states none of its own, so they ride to the intent as the file stated them
 * and the composed configuration states them back (docs/spec/EXCHANGE_FILE.md,
 * "The record that must survive").
 *
 * Pure and exported so the derivation is the tested boundary, pinned without
 * running the hook.
 *
 * @internal
 */
export function inviterServerJobConfig({
  minted,
  inputSource,
  transport,
  csvDelimiter,
  options,
  runDiagnostics,
  receipts,
  loadedEnforcementRecords,
  mountedConfigurationOpened,
}: {
  minted: Pick<
    GeneratedInvitation,
    | "linkageTerms"
    | "metadata"
    | "standardization"
    | "includeOwnColumns"
    | "includeMatchingKey"
  > &
    Partial<Pick<GeneratedInvitation, "sharedSecret">>;
  inputSource: JobInputSource;
  transport: ServerJobExchangeTransport;
  /** The enforcement records a loaded configuration stated, forwarded unchanged.
   * Absent for an exchange authored here, which states none. */
  loadedEnforcementRecords?: LoadedEnforcementRecords;
  /** Whether the operator opened the mounted configuration for this exchange,
   * forwarded unchanged. False for an exchange authored here, whose hand-off
   * then merges nothing from the mount. True sends no secret: the run uses
   * the key file beside the opened configuration. */
  mountedConfigurationOpened?: boolean;
} & ServerJobRunChoices): ServerJobExchangeDriverConfig {
  return {
    transport,
    side: "inviter",
    linkageTerms: minted.linkageTerms,
    ...(mountedConfigurationOpened === true || minted.sharedSecret === undefined
      ? {}
      : { sharedSecret: minted.sharedSecret }),
    inputSource,
    ...(minted.metadata !== undefined ? { metadata: minted.metadata } : {}),
    ...(minted.standardization !== undefined
      ? { standardization: minted.standardization }
      : {}),
    ...(minted.includeOwnColumns !== undefined
      ? { includeOwnColumns: minted.includeOwnColumns }
      : {}),
    ...(minted.includeMatchingKey !== undefined
      ? { includeMatchingKey: minted.includeMatchingKey }
      : {}),
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
    ...(options !== undefined ? { options } : {}),
    ...(runDiagnostics !== undefined ? { runDiagnostics } : {}),
    ...(receipts !== undefined ? { receipts } : {}),
    ...(mountedConfigurationOpened !== undefined
      ? { mountedConfigurationOpened }
      : {}),
    ...loadedEnforcementRecords,
  };
}

/**
 * The body of the console's `POST /api/jobs/invitation`: the settings the
 * run's intent states ({@link inviterServerJobConfig}), less any secret, and
 * the lifetime, so the `alcove.yaml` the console writes before `alcove invite`
 * mints over it is the one the run reads.
 *
 * @internal exported for testing
 */
export function consoleInvitationRequest({
  prepared,
  inputSource,
  transport,
  ...choices
}: {
  prepared: ConsoleInvitationMintRequest;
  inputSource: JobInputSource;
  /** The run's channel; a webrtc one names the server this page showed, for
   * the console to refuse the mint unless it is the one it holds. */
  transport: ServerJobExchangeTransport;
} & ServerJobRunChoices): JobInvitationRequest {
  if (inputSource.kind !== "workFile")
    throw new Error("a console invitation reads a mounted input file");
  const intent = intentFor(
    inviterServerJobConfig({
      minted: prepared,
      inputSource,
      transport,
      ...choices,
    }),
  );
  const {
    mode: _mode,
    sharedSecret: _sharedSecret,
    inputCsv: _inputCsv,
    expectedPartnerDeduplicate: _expectedPartnerDeduplicate,
    mountedConfigurationOpened: _mountedConfigurationOpened,
    ...settings
  } = intent;
  return {
    ...settings,
    side: "inviter",
    inputFile: { name: inputSource.name },
    lifetimeSeconds: prepared.lifetimeSeconds,
  };
}
