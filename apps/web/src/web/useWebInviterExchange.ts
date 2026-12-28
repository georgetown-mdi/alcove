import { useState } from "react";

import { useInviterExchange } from "@exchange/useInviterExchange";

import { browserInviterDriver } from "./browserInviterRun";
import { useBrowserRun } from "./useBrowserRun";
import { useFinishedRunTurnToken } from "./useFinishedRunTurnToken";

import type { BrowserInviterRunSettings } from "./browserInviterRun";
import type { BrowserRunExtras } from "./useBrowserRun";
import type { InviterExchange } from "@exchange/useInviterExchange";
import type { InviterRunBasis } from "@psi/invitation";
import type { JobExchangeOptions } from "@alcove/console-job-api/intentSchemas";
import type { RunRelayWatch } from "@psi/transport/runRelayWatch";

/** An invite run in this browser, as the web app's screens show it. */
export interface WebInviterExchange extends InviterExchange, BrowserRunExtras {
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
  const { extras, resetAppState, ...browserRun } = useBrowserRun(settings);
  const [listeningUntil, setListeningUntil] = useState<Date>();
  const [relayWatch, setRelayWatch] = useState<RunRelayWatch>();

  const exchange = useInviterExchange({
    ...browserRun,
    invitation,
    channel: settings.channel,
    options,
    driverFor: (minted) =>
      browserInviterDriver({
        ...settings,
        minted,
        onListeningUntil: setListeningUntil,
        onRelayWatch: setRelayWatch,
      }),
    resetAppState: () => {
      resetAppState();
      setListeningUntil(undefined);
      setRelayWatch(undefined);
    },
  });
  useFinishedRunTurnToken(
    exchange.outputs !== undefined,
    extras.rotatedSecret,
    settings.turnToken,
  );

  return { ...exchange, ...extras, listeningUntil, relayWatch };
}
