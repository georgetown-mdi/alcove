import { useMemo, useRef, useState } from "react";

import { createFetchJobApiClient } from "@psi/jobClient/serverJobExchangeDriver";
import { discardServerJob } from "@psi/jobClient/consoleJobAttachment";

import { buildRunEvents } from "./consoleRunEvents";

import type {
  AppExchangeRun,
  ExchangeRunSetters,
} from "@exchange/useExchangeRun";
import type { ConsoleJobSeat } from "@psi/jobClient/consoleJobAttachment";
import type { ConsoleRunStanding } from "./useConsoleRunParts";
import type { ExchangeDriverEvents } from "@psi/exchangeDriver";
import type { JobRunStatus } from "@psi/jobClient/serverJobExchangeDriver";
import type { RunEventsConfig } from "@exchange/runEvents";
import type { RunOutputs } from "@psi/runOutputs";

/**
 * The job that conducts a run on the console, on either side of the exchange:
 * its id, the run it re-attached to where the console was busy, and its
 * discard. `seat` is the side recorded for a later re-attachment.
 */
export function useConsoleRunJob(seat: ConsoleJobSeat): {
  standing: ConsoleRunStanding;
  /** Take the id of the job this run created. */
  holdJob: (jobId: string) => void;
  /** Leave the job on the console, so that no later leave or retry deletes
   * it. */
  releaseJob: () => void;
  eventsFor: (
    state: ExchangeRunSetters &
      Pick<RunEventsConfig, "signal" | "channel" | "raiseFailure">,
  ) => ExchangeDriverEvents<RunOutputs>;
} & Required<Pick<AppExchangeRun<never>, "resetAppState" | "discardRun">> {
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
  const releaseJob = () => {
    heldJobId.current = undefined;
  };

  return {
    standing: { jobId, reattached, reattaching },
    holdJob,
    releaseJob,
    eventsFor: (state) =>
      buildRunEvents({
        ...state,
        seat,
        client,
        setReattached,
        setReattaching,
        setJobId: holdJob,
        releaseJob,
      }),
    resetAppState: () => {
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
      releaseJob();
      return discardServerJob(client, id);
    },
  };
}
