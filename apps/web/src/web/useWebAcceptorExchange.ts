import { useAcceptorExchange } from "@exchange/useAcceptorExchange";

import { browserAcceptorDriver } from "./browserAcceptorRun";
import { useBrowserRun } from "./useBrowserRun";
import { useFinishedRunTurnToken } from "./useFinishedRunTurnToken";

import type {
  AcceptorExchange,
  AcceptorLaunch,
} from "@exchange/useAcceptorExchange";
import type { BrowserAcceptorRunSettings } from "./browserAcceptorRun";
import type { BrowserRunExtras } from "./useBrowserRun";

/** An accept run in this browser, as the web app's accept screen shows it. */
export type WebAcceptorExchange = AcceptorExchange & BrowserRunExtras;

/** The web app's accept run ({@link useAcceptorExchange}), conducted in this
 * browser ({@link browserAcceptorDriver}). */
export function useWebAcceptorExchange({
  launch,
  ...settings
}: BrowserAcceptorRunSettings & {
  launch: AcceptorLaunch | undefined;
}): WebAcceptorExchange {
  const { extras, eventsFor, ...browserRun } = useBrowserRun(settings);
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
            ...known,
          }),
      }),
  });
  useFinishedRunTurnToken(
    exchange.outputs !== undefined,
    extras.rotatedSecret,
    settings.turnToken,
  );
  return { ...exchange, ...extras };
}
