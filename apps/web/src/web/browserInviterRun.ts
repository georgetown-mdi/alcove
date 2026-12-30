import { BROWSER_PSI_SET_MAX_ELEMENTS } from "@alcove/connection/frameSize";
import { InternalConsistencyError } from "@alcove/errors/errors";
import { assertFirstRoundWithinSetMaximum } from "@alcove/core/exchange/firstRoundCapacity";
import { getLogger } from "@alcove/untrusted-text/logger";
import { handshakeRoleForRendezvousRole } from "@alcove/webrtc/rendezvous";
import { loadPsiBackend } from "@alcove/psi/psiBackend";
import { prepareForExchange } from "@alcove/core/exchange";

import {
  CoordinationServerUnreachableError,
  settingServerNamedBy,
} from "@psi/transport/signalingAddress";
import {
  DEFAULT_PEER_WAIT_TIMEOUT_MS,
  waitForIncomingConnection,
} from "@psi/transport/waitForConnection";
import {
  HELD_ID_RUN_NOTICE,
  undeclaredColumnsRunNotice,
} from "@psi/runWarnings";
import { RunRelayWatch } from "@psi/transport/runRelayWatch";
import { WAITING_STAGE_ID } from "@psi/waitingStage";
import { buildRunOutputs } from "@psi/runOutputs";
import { createBrowserExchangeDriver } from "@psi/exchangeDriver";
import { inviterExchangeDataSpec } from "@psi/authoring/advancedInvite";
import { listenAsInviter } from "@psi/transport/rendezvous";
import { loadWebPsiEngine } from "@psi/webPsiEngine";
import { mintedInvitation } from "@psi/invitation";
import { openOneShotPeerConnection } from "@psi/exchangeLifecycle";
import { openRunConnectionWithRelayFallback } from "@psi/transport/relayFallback";
import { ownRelayRead } from "@psi/transport/ownRelaySetting";
import { runRelayHosts } from "@psi/transport/runRelayPlan";

import { keptSftpRunRecord } from "@exchange/pendingInvitation";
import { oneOffRunRelayPlan } from "@exchange/oneOffTurnKey";
import { openHostedSftpRun } from "@exchange/hostedSftpRun";
import { stagesFor } from "@exchange/exchangeRun";

import type { DataConnection } from "peerjs";
import type Peer from "peerjs";

import type { Acquire, GenerateOutput } from "@psi/exchangeLifecycle";
import type { GeneratedInvitation, InviterRunBasis } from "@psi/invitation";
import type { ExchangeDriver } from "@psi/exchangeDriver";
import type { HostedSftpRun } from "@exchange/hostedSftpRun";
import type { OneOffTurnToken } from "@exchange/oneOffTurnKey";
import type { RunOutputs } from "@psi/runOutputs";
import type { SigningKeyHandle } from "@alcove/signing/signingIdentity";
import type { Transport } from "@psi/transportChooser";

const log = getLogger("browserInviterRun");

/** The invitation a browser run listens on. A run of the opened
 * configuration has none, and only the console runs it. */
function browserRunInvitation(basis: InviterRunBasis): GeneratedInvitation {
  const minted = mintedInvitation(basis);
  if (minted === undefined)
    throw new Error("a run of the opened configuration reached the browser");
  return minted;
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

/** What an invite run in this browser takes beside its invitation. */
export interface BrowserInviterRunSettings {
  inviterName: string;
  /** Over SFTP the run signs in to `hostedSftp`; over any other transport it
   * waits for the partner over WebRTC. */
  channel: Transport;
  /** The field delimiter this party chose for its own file, written into its
   * result file so that file reads back the way its input did. Undefined
   * writes commas, the default for a party that named none. */
  csvDelimiter?: string;
  /** The signing identity the run signs its receipt with; absent, it signs
   * none. */
  signer?: SigningKeyHandle;
  /** An SFTP run's connection; unused on every other run. */
  hostedSftp?: HostedSftpRun;
  /** The API token of the TURN key a WebRTC run mints from; unused where the
   * invitation's own relay names none. */
  turnToken?: OneOffTurnToken;
}

/**
 * One attempt at an invite run in this browser: listen on the invitation's
 * derived id, or meet the partner in the SFTP server's folders, and run the
 * exchange here.
 */
export function browserInviterDriver({
  minted,
  inviterName,
  channel,
  csvDelimiter,
  signer,
  hostedSftp,
  turnToken,
  onListeningUntil,
  onRelayWatch,
}: BrowserInviterRunSettings & {
  minted: InviterRunBasis;
  /** Takes when this browser stops waiting for the partner, once it is
   * listening. */
  onListeningUntil: (until: Date) => void;
  /** Takes the run's own relay connections, once it reaches them. */
  onRelayWatch: (watch: RunRelayWatch) => void;
}): ExchangeDriver<RunOutputs> {
  // Output-generation half. The URLs the build creates are revoked when the
  // outputs are replaced or the page unmounts (useExchangeRun); a throw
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
        allowedBlankColumns: minted.allowedBlankColumns,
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
    if (!signal.aborted) onRelayWatch(watch);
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
        if (!signal.aborted) onListeningUntil(waitUntil);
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
          if (!signal.aborted) onListeningUntil(until);
        },
        runRecord: keptSftpRunRecord(token.encoded),
      },
    );
    return { ...opened, psi, prepared };
  };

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
}
