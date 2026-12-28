import { useState } from "react";

import { browserInviterDriver } from "./browserInviterRun";
import { buildBrowserRunEvents } from "./runEvents";
import { useFailedRunRecord } from "./useFailedRunRecord";
import { useFinishedRunTurnToken } from "./useFinishedRunTurnToken";
import { useInviterExchange } from "./useInviterExchange";

import type { AvailableRecordOffer } from "@psi/runOutputs";
import type { BrowserInviterRunSettings } from "./browserInviterRun";
import type { InviterExchange } from "./useInviterExchange";
import type { InviterRunBasis } from "@psi/invitation";
import type { JobExchangeOptions } from "@alcove/console-job-api/intentSchemas";
import type { RunRelayWatch } from "@psi/transport/runRelayWatch";

/** An invite run in this browser, as the web app's screens show it. */
export interface WebInviterExchange extends InviterExchange {
  /** The next shared secret the completed run's terms exchange derived, the
   * one a hand-off to a managed exchange deposits; undefined before the run
   * completes. */
  rotatedSecret: string | undefined;
  /** The exchange record a failed run holds, offered for download beside the
   * failure. */
  runRecord: AvailableRecordOffer | undefined;
  /** When this browser stops waiting for the partner, once it is listening;
   * undefined before then. */
  listeningUntil: Date | undefined;
  /** The run's own relay connections, once it reaches them; undefined before
   * then. */
  relayWatch: RunRelayWatch | undefined;
}

/** The web app's invite run ({@link useInviterExchange}), conducted in this
 * browser ({@link browserInviterDriver}). */
export function useWebInviterExchange({
  invitation,
  options,
  ...settings
}: BrowserInviterRunSettings & {
  invitation: InviterRunBasis | undefined;
  options?: JobExchangeOptions;
}): WebInviterExchange {
  const { channel, hostedSftp, turnToken } = settings;
  const [rotatedSecret, setRotatedSecret] = useState<string>();
  const { runRecord, offerRunRecord, clearRunRecord } = useFailedRunRecord();
  const [listeningUntil, setListeningUntil] = useState<Date>();
  const [relayWatch, setRelayWatch] = useState<RunRelayWatch>();

  const exchange = useInviterExchange({
    invitation,
    channel,
    options,
    driverFor: (minted) =>
      browserInviterDriver({
        ...settings,
        minted,
        onListeningUntil: setListeningUntil,
        onRelayWatch: setRelayWatch,
      }),
    eventsFor: (state) =>
      buildBrowserRunEvents({
        ...state,
        setOutputs: (next) => {
          state.setOutputs(next);
          hostedSftp?.dropPassword();
        },
        setRotatedSecret,
        offerRunRecord,
      }),
    resetAppState: () => {
      setRotatedSecret(undefined);
      clearRunRecord();
      setListeningUntil(undefined);
      setRelayWatch(undefined);
    },
    dropRunSecrets: () => {
      hostedSftp?.dropPassword();
      turnToken?.dropToken();
    },
  });
  useFinishedRunTurnToken(
    exchange.outputs !== undefined,
    rotatedSecret,
    turnToken,
  );

  return { ...exchange, rotatedSecret, runRecord, listeningUntil, relayWatch };
}
