import {
  goneRunFailure,
  lostRunFailure,
  reattachedRunFailure,
} from "@exchange/runFailure";
import { readWatchedRunError } from "@psi/jobClient/serverJobExchangeDriver";
import { runStateEvents } from "@exchange/runEvents";
import { runWithFailure } from "@exchange/exchangeRun";

import { isExchangeBusyError, reattachOnBusy } from "./reattachOnBusy";

import type { ExchangeDriverEvents } from "@psi/exchangeDriver";
import type { RunConfiguration } from "@alcove/console-job-api/runConfiguration";
import type { RunEventsConfig } from "@exchange/runEvents";
import type { RunOutputs } from "@psi/runOutputs";

/**
 * Build one run's lifecycle callbacks over a console seat's run state, shared by
 * the inviter, acceptor, and direct hooks.
 *
 * The callbacks are built once and referenced from inside their own `onError`,
 * so a busy (409) create folds the already-running exchange's stream onto the
 * SAME surface: it re-attaches to the exchange holding the console's single slot
 * under recovery-style copy (`reattached`) rather than dead-ending on the
 * "already running" alert. A later failure of that run takes
 * {@link reattachedRunFailure}, a console run started here whose events this
 * page lost {@link lostRunFailure}, and one the console no longer has
 * {@link goneRunFailure}; every other failure goes to
 * {@link RunEventsConfig.raiseFailure}, the terminal path.
 */
export function buildRunEvents(
  config: RunEventsConfig,
): ExchangeDriverEvents<RunOutputs> {
  const { seat, channel, client, raiseFailure, setFailure, setRun } = config;
  const { setReattached, setReattaching, setJobId, releaseJob } = config;
  let configuration: RunConfiguration = {};
  let jobCreated = false;
  let reattachedRun = false;
  const events: ExchangeDriverEvents<RunOutputs> = {
    ...runStateEvents(config, ({ category, error }) => {
      if (isExchangeBusyError(error)) {
        // Enter the reconnecting interim the instant the 409 is known, before
        // the liveness probe round trip -- this suppresses the fresh-run framing
        // (which would otherwise flash) and announces the reconnect.
        setReattaching(true);
        void reattachOnBusy({
          error,
          client,
          seat,
          channel,
          events,
          onReattaching: (id, status) => {
            reattachedRun = true;
            setJobId(id);
            setReattaching(false);
            setReattached(status);
          },
        }).then((didReattach) => {
          if (!didReattach) {
            setReattaching(false);
            raiseFailure(category, error, configuration);
          }
        });
        return;
      }
      const reading = readWatchedRunError(error);
      if (reading === "gone" && (reattachedRun || jobCreated)) releaseJob();
      if (reattachedRun) {
        setFailure(reattachedRunFailure(category, error));
        setRun(runWithFailure);
        return;
      }
      if (jobCreated && reading !== "stopped") {
        setFailure(reading === "gone" ? goneRunFailure() : lostRunFailure());
        setRun(runWithFailure);
        return;
      }
      raiseFailure(category, error, configuration);
    }),
    onRunConfiguration: (stated) => {
      configuration = stated;
      jobCreated = true;
    },
  };
  return events;
}
