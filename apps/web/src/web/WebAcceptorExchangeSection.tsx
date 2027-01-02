import { useEffect, useState } from "react";

import { Switch } from "@mantine/core";

import { DEFAULT_RELAY_SWITCH_LABEL } from "@psi/transport/defaultRelaySwitch";

import {
  BROWSER_RUN_KEEP_OPEN_BODY,
  CHANGE_SFTP_CONNECTION_LABEL,
  FailureRecoveryButton,
  browserSftpRunKeepOpenBody,
} from "@exchange/RunSurface";
import { AcceptorExchangeSection } from "@exchange/AcceptorExchangeSection";
import { CHANGE_CONNECTION_SETTINGS_LABEL } from "@exchange/webFailureRemedy";
import { acceptorRetryAllowed } from "@exchange/useAcceptorExchange";

import { DEFAULT_RELAY_SWITCH_HELP } from "./ExchangeConnectionSettings";
import { useRunSecretRetry } from "./useRunSecretRetry";
import { useWebRunParts } from "./useWebRunParts";

import type { AcceptorExchangeSectionProps } from "@exchange/AcceptorExchangeSection";
import type { AvailableRecordOffer } from "@psi/runOutputs";
import type { ReactNode } from "react";
import type { RunSecret } from "./useRunSecretRetry";

/** What the alert says beside {@link CHANGE_SFTP_CONNECTION_LABEL}, which goes
 * back to the columns step, where the acceptor's SFTP connection is set. */
export const CHANGE_SFTP_CONNECTION_ACCEPTOR_BODY =
  "The invitation stays valid until it expires.";

/**
 * The acceptor's run section in the web app: {@link AcceptorExchangeSection}
 * with the run this browser conducts and the connection settings that can fix a
 * failed one. A failure fixed in this party's SFTP connection returns to the
 * confirm-columns step, where that connection is set, and a refused sign-in
 * also takes the username and the password or key file beside its retry; a
 * refused TURN key returns to the review step. A run that did not connect with this site's relay
 * server switched off shows that switch beside its retry, and turned on there
 * the same launch runs again with it. No failure clears any operator input but a
 * secret typed for the run ({@link RunSecret}), which the retry asks for again.
 */
export function WebAcceptorExchangeSection({
  runRecord,
  runSecret,
  onTryAgain,
  onTryAgainWithDefaultRelay,
  onChangeConnectionSettings,
  serverRefusalNotice,
  ...section
}: AcceptorExchangeSectionProps & {
  /** The exchange record a failed run holds (`useFailedRunRecord`); undefined
   * on every other run. */
  runRecord: AvailableRecordOffer | undefined;
  /** The secret typed for this run in this browser, an SFTP password or key
   * file or a TURN key's API token; omitted where the run takes none. */
  runSecret?: RunSecret;
  /** Run the same launch again with this site's relay server on. */
  onTryAgainWithDefaultRelay: () => void;
  /** Return to the review step with every setting intact, where a refused TURN
   * key's id is changed. */
  onChangeConnectionSettings: () => void;
  /** The wait of an SFTP run whose server refused the relay's connection
   * (`useServerRefusalNotice`), rendered through every phase. */
  serverRefusalNotice?: ReactNode;
}) {
  const { invitation, run, outputs, failure, onFixColumns } = section;
  const parts = useWebRunParts(outputs, runRecord);
  const [relayTurnedOn, setRelayTurnedOn] = useState(false);
  useEffect(() => {
    setRelayTurnedOn(false);
  }, [failure]);
  const offersDefaultRelay = failure?.offersDefaultRelay === true;
  const secretRetry = useRunSecretRetry(
    runSecret,
    failure?.signInRefused === true,
    offersDefaultRelay && relayTurnedOn
      ? onTryAgainWithDefaultRelay
      : onTryAgain,
  );
  const noShow = failure?.partnerNoShow === true;
  const invitationRuns = acceptorRetryAllowed(
    invitation.terms.expires,
    new Date(),
  );
  const changeTurnKeyStep = invitationRuns
    ? failure?.changeTurnKeyStep
    : undefined;
  const changeConnectionSettings = (
    <FailureRecoveryButton
      label={CHANGE_CONNECTION_SETTINGS_LABEL}
      onAct={onChangeConnectionSettings}
      recordConfirm={undefined}
    />
  );
  return (
    <AcceptorExchangeSection
      {...section}
      {...parts}
      onTryAgain={secretRetry.retry}
      runNotice={serverRefusalNotice}
      keepOpen={[
        invitation.endpoint.channel === "sftp"
          ? browserSftpRunKeepOpenBody(run)
          : BROWSER_RUN_KEEP_OPEN_BODY,
      ]}
      beforeRetry={
        <>
          {noShow && (
            <p>
              {invitation.endpoint.channel === "sftp"
                ? "Agree on a time with your partner, then choose Keep " +
                  "waiting. If their alcove invite command was waiting for " +
                  "you and has stopped, or they can no longer run this " +
                  "exchange, ask them for a new invitation."
                : "Ask your partner to open their invitation page or start " +
                  "their command again, then choose Keep waiting. If they no " +
                  "longer have that page, or their alcove invite command was " +
                  "waiting for you and has stopped, ask them for a new " +
                  "invitation."}
            </p>
          )}
          {failure?.retryStep !== undefined && <p>{failure.retryStep}</p>}
          {offersDefaultRelay && (
            <Switch
              label={DEFAULT_RELAY_SWITCH_LABEL}
              description={DEFAULT_RELAY_SWITCH_HELP}
              checked={relayTurnedOn}
              mb="sm"
              onChange={(event) =>
                setRelayTurnedOn(event.currentTarget.checked)
              }
            />
          )}
          {secretRetry.field}
        </>
      }
      retryLabel={noShow ? "Keep waiting" : undefined}
      afterRetry={
        failure?.offersConnectionSettings === true && changeConnectionSettings
      }
      failureEnd={
        <>
          {changeTurnKeyStep !== undefined && (
            <>
              <p>{changeTurnKeyStep}</p>
              {changeConnectionSettings}
            </>
          )}
          {(failure?.changeSftpConnection === true ||
            (failure?.signInRefused === true && invitationRuns)) && (
            <>
              <p>{CHANGE_SFTP_CONNECTION_ACCEPTOR_BODY}</p>
              <FailureRecoveryButton
                label={CHANGE_SFTP_CONNECTION_LABEL}
                onAct={onFixColumns}
                recordConfirm={undefined}
              />
            </>
          )}
        </>
      }
    />
  );
}
