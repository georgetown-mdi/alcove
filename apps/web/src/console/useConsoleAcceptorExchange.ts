import { useEffect, useState } from "react";

import {
  JobAcceptanceChoicesRefusedError,
  JobAcceptanceRefusedError,
} from "@psi/jobClient/serverJobExchangeDriver";
import { runWithFailure } from "@exchange/exchangeRun";
import { useAcceptorExchange } from "@exchange/useAcceptorExchange";

import {
  consoleAcceptanceChoicesRefusedAlert,
  consoleAcceptanceRefusedAlert,
  keptFilesAcceptanceNotice,
} from "./consoleInvitationModel";
import { consoleAcceptorDriver } from "./consoleAcceptorRun";
import { useConsoleRunJob } from "./useConsoleRunJob";

import type {
  AcceptorExchange,
  AcceptorLaunch,
} from "@exchange/useAcceptorExchange";
import type { ConsoleRunStanding } from "./useConsoleRunParts";
import type { RunFailure } from "@exchange/runFailure";
import type { WorkingFolderExchangeFileName } from "@alcove/console-job-api/consoleInvitation";

/** The failure of a run whose `alcove accept` refused the invitation, or the
 * choices made for it; undefined for any other error. */
function acceptanceRefusedFailure(error: unknown): RunFailure | undefined {
  if (error instanceof JobAcceptanceRefusedError)
    return {
      category: "config",
      ...consoleAcceptanceRefusedAlert(error.cliMessage, error.filesKept),
      invitationMayResolve: true,
      retry: "withheld",
    };
  if (error instanceof JobAcceptanceChoicesRefusedError)
    return {
      category: "config",
      ...consoleAcceptanceChoicesRefusedAlert(error.detail),
      retry: "withheld",
    };
  return undefined;
}

/** The console's accept run ({@link useAcceptorExchange}), conducted by a job
 * on the console ({@link consoleAcceptorDriver}). */
export function useConsoleAcceptorExchange(
  launch: AcceptorLaunch | undefined,
): AcceptorExchange & ConsoleRunStanding {
  const job = useConsoleRunJob("acceptor");
  // The files `alcove accept` took the invitation into, which were already in
  // the working folder. A retry runs over that pair and skips the accept, so
  // its create names none: the list stays with the pair until the launch is
  // discarded or replaced.
  const [keptFiles, setKeptFiles] = useState<
    ReadonlyArray<WorkingFolderExchangeFileName>
  >([]);
  useEffect(() => setKeptFiles([]), [launch]);

  const exchange = useAcceptorExchange({
    launch,
    driverFor: (current) =>
      consoleAcceptorDriver({
        launch: current,
        onJobCreated: job.holdJob,
        onFilesKept: setKeptFiles,
      }),
    eventsFor: (state, { invitation, edits, inputSource, runDiagnostics }) => {
      const { channel } = invitation.endpoint;
      return job.eventsFor({
        ...state,
        channel,
        raiseFailure: (category, error, configuration) => {
          const refused = acceptanceRefusedFailure(error);
          if (refused !== undefined) {
            state.setRun((current) => runWithFailure(current));
            state.setFailure(refused);
            return;
          }
          state.raiseFailure(category, error, {
            inputSource,
            inputColumns: edits.metadata.map(({ name }) => name),
            channel,
            sweepExchangeFiles: runDiagnostics?.sweepExchangeFiles === true,
            ...configuration,
          });
        },
      });
    },
    resetAppState: job.resetAppState,
    discardRun: job.discardRun,
  });

  const keptFilesNotice = keptFilesAcceptanceNotice(keptFiles);
  return {
    ...exchange,
    ...job.standing,
    notices:
      keptFilesNotice === undefined
        ? exchange.notices
        : [keptFilesNotice, ...exchange.notices],
  };
}
