import { useState } from "react";

import { readWatchedRunError } from "@psi/jobClient/serverJobExchangeDriver";
import { useInviterExchange } from "@exchange/useInviterExchange";

import { consoleInviterDriver } from "./consoleInviterRun";
import { useConsoleRunJob } from "./useConsoleRunJob";

import type { ConsoleInviterRunSettings } from "./consoleInviterRun";
import type { ConsoleRunStanding } from "./useConsoleRunParts";
import type { InviterExchange } from "@exchange/useInviterExchange";
import type { InviterRunBasis } from "@psi/invitation";

/** An invite run on the console, as the console's create screen shows it. */
export interface ConsoleInviterExchange
  extends InviterExchange, ConsoleRunStanding {
  /** Whether the failure is this screen's own run reporting that it stopped,
   * rather than a run re-attached to or one the page lost. */
  ownRunStopped: boolean;
  /** Leave the job on the console, so that no later leave or retry deletes
   * it. */
  releaseRun: () => void;
}

/** The console's invite run ({@link useInviterExchange}), conducted by a job
 * on the console ({@link consoleInviterDriver}). */
export function useConsoleInviterExchange({
  invitation,
  ...settings
}: ConsoleInviterRunSettings & {
  invitation: InviterRunBasis | undefined;
}): ConsoleInviterExchange {
  const { channel, inputSource, options, runDiagnostics } = settings;
  const [ownRunStopped, setOwnRunStopped] = useState(false);
  const job = useConsoleRunJob("inviter");

  const exchange = useInviterExchange({
    invitation,
    channel,
    options,
    driverFor: (minted) =>
      consoleInviterDriver({ ...settings, minted, onJobCreated: job.holdJob }),
    eventsFor: (state, { columns }) =>
      job.eventsFor({
        ...state,
        channel,
        raiseFailure: (category, error, configuration) => {
          state.raiseFailure(category, error, {
            inputSource,
            inputColumns: columns,
            sweepExchangeFiles: runDiagnostics?.sweepExchangeFiles === true,
            ...configuration,
          });
          setOwnRunStopped(readWatchedRunError(error) === "stopped");
        },
      }),
    resetAppState: () => {
      setOwnRunStopped(false);
      job.resetAppState();
    },
    discardRun: job.discardRun,
  });

  return {
    ...exchange,
    ...job.standing,
    ownRunStopped,
    releaseRun: job.releaseJob,
  };
}
