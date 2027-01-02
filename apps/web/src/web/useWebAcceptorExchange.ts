import { useEffect, useRef, useState } from "react";

import { useAcceptorExchange } from "@exchange/useAcceptorExchange";

import { browserAcceptorDriver } from "./browserAcceptorRun";
import { useBrowserRun } from "./useBrowserRun";
import { useFinishedRunSecrets } from "./useFinishedRunSecrets";

import type {
  AcceptorExchange,
  AcceptorLaunch,
} from "@exchange/useAcceptorExchange";
import type { BrowserAcceptorRunSettings } from "./browserAcceptorRun";
import type { BrowserRunExtras } from "./useBrowserRun";

/** An accept run in this browser, as the web app's accept screen shows it. */
export type WebAcceptorExchange = AcceptorExchange & BrowserRunExtras;

/** The web app's accept run ({@link useAcceptorExchange}), conducted in this
 * browser ({@link browserAcceptorDriver}). `tryAgain` starts the run after the
 * next render, so it runs on the settings changed in the same event. */
export function useWebAcceptorExchange({
  launch,
  ...settings
}: BrowserAcceptorRunSettings & {
  launch: AcceptorLaunch | undefined;
}): WebAcceptorExchange {
  const { extras, eventsFor, ...browserRun } = useBrowserRun(settings);
  const { hostedSftp } = settings;
  const exchange = useAcceptorExchange({
    ...browserRun,
    launch,
    driverFor: (current) =>
      browserAcceptorDriver({ ...settings, launch: current }),
    eventsFor: (state, { invitation: { endpoint } }) =>
      eventsFor({
        ...state,
        raiseFailure: (category, error, known) =>
          state.raiseFailure(category, error, {
            channel:
              endpoint.channel === "webrtc" ? "browser" : endpoint.channel,
            ...(hostedSftp?.relayEntered === true && {
              enteredRelayHost: hostedSftp.connection.server.host,
            }),
            ...known,
          }),
      }),
  });
  useFinishedRunSecrets(
    exchange.outputs !== undefined,
    extras.rotatedSecret,
    settings,
  );
  const [retriesAsked, setRetriesAsked] = useState(0);
  const retryRef = useRef(exchange.tryAgain);
  retryRef.current = exchange.tryAgain;
  useEffect(() => {
    if (retriesAsked > 0) retryRef.current();
  }, [retriesAsked]);
  return {
    ...exchange,
    ...extras,
    tryAgain: () => setRetriesAsked((asked) => asked + 1),
  };
}
