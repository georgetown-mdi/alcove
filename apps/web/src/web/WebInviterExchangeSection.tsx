import { dateTimeLabel } from "@psi/formatting";
import { mintedInvitation } from "@psi/invitation";

import {
  BROWSER_RUN_KEEP_OPEN_BODY,
  CHANGE_SFTP_CONNECTION_LABEL,
  CopyRow,
  FailureRecoveryButton,
  browserListeningBody,
  browserSftpRunKeepOpenBody,
} from "@exchange/RunSurface";
import {
  InviterExchangeSection,
  inviterRetryOffered,
} from "@exchange/InviterExchangeSection";
import { CLOUDFLARE_RELAY_NOT_CHECKED } from "@exchange/exchangeRelayCheckModel";
import { awaitingPartner } from "@exchange/exchangeRun";
import { invitationReach } from "@exchange/invitationReach";

import { InviterRelayCheck } from "./InviterRelayCheck";
import { invitationMessage } from "./invitationMessage";
import { inviterRelayCheckShown } from "./inviterRelayCheckModel";
import { useRunSecretRetry } from "./useRunSecretRetry";
import { useWebRunParts } from "./useWebRunParts";

import type { AvailableRecordOffer } from "@psi/runOutputs";
import type { InviterExchangeSectionProps } from "@exchange/InviterExchangeSection";
import type { ReactNode } from "react";
import type { RunRelayWatch } from "@psi/transport/runRelayWatch";
import type { RunSecret } from "./useRunSecretRetry";

/** What the alert says beside {@link CHANGE_SFTP_CONNECTION_LABEL}, which goes
 * back to Review & create, where the inviter's SFTP connection is set. */
export const CHANGE_SFTP_CONNECTION_INVITER_BODY =
  "Changing the SFTP connection replaces this invitation: its link " +
  "stops working, and you go back to Review & create with your choices " +
  "kept. Send your partner the new invitation.";

/** {@link CHANGE_SFTP_CONNECTION_INVITER_BODY} for a run waiting again after a
 * reload, which kept none of the steps. */
export const CHANGE_SFTP_CONNECTION_RESUMED_BODY =
  "Changing the SFTP connection replaces this invitation: its link " +
  "stops working, and you go back to the first step to set up the exchange " +
  "again. Send your partner the new invitation.";

/**
 * The inviter's run section in the web app: {@link InviterExchangeSection} with
 * the run this browser conducts, the message and relay check beside its
 * invitation, and the secret a retry takes again.
 */
export function WebInviterExchangeSection({
  inviterName,
  runRecord,
  listeningUntil,
  relayWatch,
  resumableAfterReload = false,
  resumed,
  runSecret,
  onTryAgain,
  serverRefusalNotice,
  ...section
}: InviterExchangeSectionProps & {
  /** The name the inviter gave, which signs the message offered for a
   * browser partner. */
  inviterName: string;
  /** The exchange record a failed run holds (`useFailedRunRecord`); undefined
   * on every other run. */
  runRecord: AvailableRecordOffer | undefined;
  /** When this browser stops waiting for the partner, once it is listening. */
  listeningUntil?: Date;
  /** The run's own relay connections, which the relay check reads; undefined
   * before the run reaches them. */
  relayWatch?: RunRelayWatch;
  /** Whether a reload offers this invitation back to wait on again. */
  resumableAfterReload?: boolean;
  /** Whether this run waits again on an invitation created before a reload. */
  resumed?: boolean;
  /** The secret typed for this run in this browser, an SFTP password or key
   * file or a TURN key's API token; omitted where the run takes none. */
  runSecret?: RunSecret;
  /** The wait of an SFTP run whose server refused the relay's connection
   * (`useServerRefusalNotice`), rendered through every phase. */
  serverRefusalNotice?: ReactNode;
}) {
  const { invitation, run, outputs, failure, partnerAcceptsByCli } = section;
  const parts = useWebRunParts(outputs, runRecord);
  const secretRetry = useRunSecretRetry(
    runSecret,
    failure?.signInRefused === true,
    onTryAgain,
  );
  const minted = mintedInvitation(invitation);
  const waiting = outputs === undefined && awaitingPartner(run);
  const noShow = failure?.partnerNoShow === true;
  const retryOffered = inviterRetryOffered(invitation, failure);
  // A fix in the SFTP connection takes its own way back to Review & create: a
  // fresh invitation alone pins the same key and signs in the same way. After a
  // refused sign-in, a folder that cannot be used or a relay that did not
  // answer, it stands beside the retry.
  const connectionCanResolve =
    failure?.changeSftpConnection === true ||
    failure?.signInRefused === true ||
    failure?.connectionMayResolve === true;
  return (
    <InviterExchangeSection
      {...section}
      {...parts}
      onTryAgain={secretRetry.retry}
      resumed={resumed}
      runNotice={serverRefusalNotice}
      keepOpen={[
        waiting
          ? browserListeningBody(
              listeningUntil,
              resumableAfterReload,
              runSecret?.kind === "sftp-sign-in",
            )
          : minted?.connectionEndpoint?.channel === "sftp"
            ? browserSftpRunKeepOpenBody(run)
            : BROWSER_RUN_KEEP_OPEN_BODY,
      ]}
      failureLead={
        noShow && (
          <p>
            {retryOffered
              ? (minted === undefined
                  ? ""
                  : "Your invitation can still be accepted until " +
                    dateTimeLabel(new Date(minted.expires)) +
                    ". ") +
                "Agree on a time with your partner, then choose Keep waiting."
              : "Your invitation has expired. Start over with a fresh " +
                "invitation and send it to your partner."}
          </p>
        )
      }
      beforeRetry={
        <>
          {failure?.retryStep !== undefined && <p>{failure.retryStep}</p>}
          {secretRetry.field}
        </>
      }
      retryLabel={noShow ? "Keep waiting" : undefined}
      startOverWithheld={connectionCanResolve}
      failureEnd={
        connectionCanResolve && (
          <>
            <p>
              {resumed === true
                ? CHANGE_SFTP_CONNECTION_RESUMED_BODY
                : CHANGE_SFTP_CONNECTION_INVITER_BODY}
            </p>
            <FailureRecoveryButton
              label={CHANGE_SFTP_CONNECTION_LABEL}
              onAct={section.onStartOver}
              heldReason={section.reopenHeldReason}
              recordConfirm={undefined}
            />
          </>
        )
      }
      messageToSend={
        !partnerAcceptsByCli &&
        minted !== undefined && (
          <CopyRow
            label="A message to send"
            hint="The link with a note on what it is and when it expires"
            value={invitationMessage({
              inviterName,
              deepLink: minted.deepLink,
              expires: minted.expires,
              practiceOrigin: practiceOriginFor(minted.deepLink),
            })}
            previewOf={minted.deepLink}
            noun="message"
          />
        )
      }
      invitationFileHoldsLink
      relayCheck={
        relayWatch !== undefined &&
        inviterRelayCheckShown({
          phase: waiting ? "share" : "running",
          failed: failure !== undefined,
          hosts: relayWatch.hosts,
        }) && (
          <InviterRelayCheck
            watch={relayWatch}
            {...(minted?.ownRelay?.provider !== undefined && {
              scope: CLOUDFLARE_RELAY_NOT_CHECKED,
            })}
          />
        )
      }
    />
  );
}

/**
 * The site a browser partner can practice on before accepting: this one, when
 * it is reachable from beyond this network.
 */
function practiceOriginFor(link: string): string | undefined {
  return invitationReach(link) === "anywhere"
    ? new URL(link).origin
    : undefined;
}
