import { hideBin } from "yargs/helpers";

import {
  onProxyNotice,
  useEnvironmentProxy,
} from "@alcove/connection-settings/environmentProxy";
import { getLogger } from "@alcove/untrusted-text/logger";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { buildCli } from "./cliParser";
import { isRunEnded, reportUncaughtError } from "./util/exit";
import { armProcessReturnGate } from "./util/exitGate";
import { armStdinStopRequest } from "./util/stdinStopRequest";
import { failUnfinishedCommand } from "./util/unfinishedCommand";

armStdinStopRequest();

useEnvironmentProxy();
// At info, the default level, so a scheduled run's log holds the proxy in use.
onProxyNotice(({ level, text }) =>
  getLogger("proxy")[level](redactAndSanitizeForDisplay(text)),
);

// An async function, so an error yargs throws synchronously out of
// parseAsync -- a usage fault its fail handler ends the run on -- arrives as
// a rejection at the catch below.
async function parseAndRun(): Promise<void> {
  await buildCli(hideBin(process.argv)).parseAsync();
}

const commandSettled = failUnfinishedCommand();

parseAndRun()
  .catch((err: unknown) => {
    // A failure boundary already reported its failure and set the exit code
    // (endRun). Anything else escaped every command handler: it is rendered
    // through the display-boundary sanitizer rather than console.error(err),
    // since a raw transport error can hold partner- or server-controlled
    // bytes in its message or cause chain, and its stack frames are dropped.
    if (!isRunEnded(err)) reportUncaughtError(err);
  })
  .then(() => {
    commandSettled();
    // The command has finished everything it owes -- every local write, the
    // drain that hands a stdout result to its reader, the terminal event, the
    // log flush -- so from here the process is only waiting for the event loop
    // to empty. Bound that wait (see armProcessReturnGate); a clean loop exits
    // before it and says nothing.
    armProcessReturnGate();
  });
