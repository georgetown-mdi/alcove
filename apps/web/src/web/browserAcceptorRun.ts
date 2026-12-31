import { InternalConsistencyError } from "@alcove/errors/errors";
import { assertFirstRoundWithinSetMaximum } from "@alcove/exchange/firstRoundCapacity";
import { getLogger } from "@alcove/untrusted-text/logger";
import { handshakeRoleForRendezvousRole } from "@alcove/webrtc/rendezvous";
import { loadPsiBackend } from "@alcove/psi/psiBackend";

import {
  HELD_ID_RUN_NOTICE,
  undeclaredColumnsRunNotice,
} from "@psi/runWarnings";
import { WAITING_STAGE_ID } from "@psi/waitingStage";
import { acceptedInvitationPin } from "@psi/browserSigning";
import { buildRunOutputs } from "@psi/runOutputs";
import { createBrowserExchangeDriver } from "@psi/exchangeDriver";
import { dialAsAcceptor } from "@psi/transport/rendezvous";
import { loadWebPsiEngine } from "@psi/webPsiEngine";
import { openOneShotPeerConnection } from "@psi/exchangeLifecycle";
import { openRunConnectionWithRelayFallback } from "@psi/transport/relayFallback";

import { oneOffRunRelayPlan } from "@exchange/oneOffTurnKey";
import { openHostedSftpRun } from "@exchange/hostedSftpRun";
import { stagesFor } from "@exchange/exchangeRun";

import { prepareAcceptorExchange } from "./acceptorExchange";

import type { Acquire, GenerateOutput } from "@psi/exchangeLifecycle";
import type { AcceptorLaunch } from "@exchange/useAcceptorExchange";
import type { ExchangeDriver } from "@psi/exchangeDriver";
import type { HostedSftpRun } from "@exchange/hostedSftpRun";
import type { InvitationToken } from "@alcove/exchange-file/invitation";
import type { OneOffTurnToken } from "@exchange/oneOffTurnKey";
import type { RunOutputs } from "@psi/runOutputs";

const log = getLogger("browserAcceptorRun");

/** What an accept run in this browser takes beside its launch. */
export interface BrowserAcceptorRunSettings {
  /** An SFTP run's connection; unused on every other run. */
  hostedSftp?: HostedSftpRun;
  /** The API token of the TURN key a WebRTC run mints from; unused where the
   * launch's own relay names none. */
  turnToken?: OneOffTurnToken;
}

/**
 * One attempt at an accept run in this browser: dial the inviter's derived id
 * ({@link dialAsAcceptor}), or meet the inviter in the SFTP server's folders
 * ({@link openHostedSftpRun}), and run the exchange here on the invitation's
 * terms, with the committed name and the confirm-columns edits
 * ({@link prepareAcceptorExchange}).
 */
export function browserAcceptorDriver({
  launch,
  hostedSftp,
  turnToken,
}: BrowserAcceptorRunSettings & {
  launch: AcceptorLaunch;
}): ExchangeDriver<RunOutputs> {
  const { invitation, acceptorName, rawRows, columns, edits, deduplicate } =
    launch;
  const { terms, endpoint } = invitation;
  // The accept screen refuses a file-drop invitation before a launch exists.
  if (endpoint.channel === "filedrop")
    return {
      run: ({ onError }) => {
        onError({
          category: "config",
          error: new Error("this build cannot run the accepted exchange"),
        });
        return Promise.resolve();
      },
    };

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
      launch.csvDelimiter,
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
          allowedRelays: launch.allowedRelays,
          ownRelay: launch.ownRelay,
          defaultRelayOn: launch.defaultRelayOn,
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
        onRunInformation: context.onExchangePath,
        onRunNoticeWithdrawn: context.onRunNoticeWithdrawn,
        accepting: true,
      },
    );
    return { ...opened, psi, prepared };
  };

  const signing = {
    ...(launch.signer !== undefined && { signer: launch.signer }),
    ...acceptedInvitationPin(terms),
  };
  // A run in this browser needs the invitation's secret, which only an
  // invitation this browser decoded holds; the console reviews its
  // invitations and runs every one as a server job.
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
}
