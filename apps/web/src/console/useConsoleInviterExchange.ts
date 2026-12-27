import { useMemo, useRef, useState } from "react";

import {
  createFetchJobApiClient,
  readWatchedRunError,
} from "@psi/jobClient/serverJobExchangeDriver";
import { buildRunEvents } from "@exchange/runEvents";
import { discardServerJob } from "@psi/jobClient/consoleJobAttachment";
import { useInviterExchange } from "@exchange/useInviterExchange";

import { consoleInviterDriver } from "./consoleInviterRun";

import type { ConsoleInviterRunSettings } from "./consoleInviterRun";
import type { ConsoleRunStanding } from "./useConsoleRunParts";
import type { InviterExchange } from "@exchange/useInviterExchange";
import type { InviterRunBasis } from "@psi/invitation";
import type { JobRunStatus } from "@psi/jobClient/serverJobExchangeDriver";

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
  const [reattached, setReattached] = useState<JobRunStatus>();
  const [reattaching, setReattaching] = useState(false);
  // The run's job id for the surface to render from; the ref below is what the
  // discard paths read.
  const [jobId, setJobId] = useState<string>();

  // Discards a job, and re-attaches to the one in the console's slot. The
  // server-job driver keeps its own default client.
  const client = useMemo(() => createFetchJobApiClient(), []);

  // The job a retry or a leave deletes: the one this run created, or the one
  // in the console's slot it re-attached to. Undefined until then, and once a
  // discard has taken it or the run is released.
  const heldJobId = useRef<string | undefined>(undefined);
  const holdJob = (id: string) => {
    heldJobId.current = id;
    setJobId(id);
  };
  const releaseRun = () => {
    heldJobId.current = undefined;
  };

  const exchange = useInviterExchange({
    invitation,
    channel,
    options,
    driverFor: (minted) =>
      consoleInviterDriver({ ...settings, minted, onJobCreated: holdJob }),
    eventsFor: (state) =>
      buildRunEvents({
        ...state,
        seat: "inviter",
        channel,
        client,
        raiseFailure: (category, error, configuration) => {
          state.raiseFailure(category, error, {
            inputSource,
            sweepExchangeFiles: runDiagnostics?.sweepExchangeFiles === true,
            ...configuration,
          });
          setOwnRunStopped(readWatchedRunError(error) === "stopped");
        },
        setReattached,
        setReattaching,
        setJobId: holdJob,
        releaseJob: releaseRun,
      }),
    resetAppState: () => {
      setOwnRunStopped(false);
      setJobId(undefined);
      setReattached(undefined);
      setReattaching(false);
    },
    // The console refuses a create (409) while a job, even a stopped one,
    // occupies its single slot: a retry deletes it first, and a leave frees
    // the slot for the next exchange.
    discardRun: () => {
      const id = heldJobId.current;
      if (id === undefined) return undefined;
      releaseRun();
      return discardServerJob(client, id);
    },
  });

  return {
    ...exchange,
    jobId,
    reattached,
    reattaching,
    ownRunStopped,
    releaseRun,
  };
}
