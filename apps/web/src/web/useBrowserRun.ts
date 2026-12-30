import { useState } from "react";

import { buildBrowserRunEvents } from "@exchange/runEvents";

import { useFailedRunRecord } from "./useFailedRunRecord";

import type {
  AppExchangeRun,
  ExchangeRunState,
} from "@exchange/useExchangeRun";
import type { AvailableRecordOffer, RunOutputs } from "@psi/runOutputs";
import type { ExchangeDriverEvents } from "@psi/exchangeDriver";
import type { HostedSftpRun } from "@exchange/hostedSftpRun";
import type { OneOffTurnToken } from "@exchange/oneOffTurnKey";

/** What a run in this browser shows beside what every run does. */
export interface BrowserRunExtras {
  /** The next shared secret the completed run's terms exchange derived, the
   * one a hand-off to a managed exchange deposits; undefined before the run
   * completes. */
  rotatedSecret: string | undefined;
  /** The exchange record a failed run holds, offered for download beside the
   * failure. */
  runRecord: AvailableRecordOffer | undefined;
}

/**
 * The state a run in this browser holds on either side of the exchange: the
 * secret it rotated to, the record of a failed run, and the secrets typed for
 * it. All of them are dropped once the run fails, and a typed SFTP password or
 * opened key once it completes. `useFinishedRunSecrets` drops what a finished
 * run used.
 */
export function useBrowserRun({
  hostedSftp,
  turnToken,
}: {
  hostedSftp?: HostedSftpRun | undefined;
  turnToken?: OneOffTurnToken | undefined;
}): {
  extras: BrowserRunExtras;
  eventsFor: (state: ExchangeRunState) => ExchangeDriverEvents<RunOutputs>;
} & Required<Pick<AppExchangeRun<never>, "resetAppState" | "dropRunSecrets">> {
  const [rotatedSecret, setRotatedSecret] = useState<string>();
  const { runRecord, offerRunRecord, clearRunRecord } = useFailedRunRecord();
  return {
    extras: { rotatedSecret, runRecord },
    eventsFor: (state) =>
      buildBrowserRunEvents({
        ...state,
        setOutputs: (next) => {
          state.setOutputs(next);
          hostedSftp?.dropTypedSignIn();
        },
        setRotatedSecret,
        offerRunRecord,
      }),
    resetAppState: () => {
      setRotatedSecret(undefined);
      clearRunRecord();
      hostedSftp?.dropSignedInWith();
    },
    dropRunSecrets: () => {
      hostedSftp?.dropSignIn();
      turnToken?.dropToken();
    },
  };
}
