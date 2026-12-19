import { afterEach, beforeEach } from "vitest";

import {
  installTerminalFailureReporter,
  observeRunEnd,
} from "../src/util/exit";

// Opening the event stream installs the exit boundary's reporter for the whole
// process. A test file runs many runs in one process, so without this a later
// test's exit would write an earlier run's terminal event to whatever fd 3 the
// worker holds -- its own IPC channel, under the forks pool.
afterEach(() => {
  installTerminalFailureReporter(undefined);
});

// A failure boundary sets the real process.exitCode (endRun), which would
// otherwise become the test worker's own exit status and a later test's
// starting value. The exit capture's observer (test/exitCapture.ts) goes with it.
let exitCodeBeforeTest: typeof process.exitCode;
beforeEach(() => {
  exitCodeBeforeTest = process.exitCode;
});
afterEach(() => {
  observeRunEnd(undefined);
  process.exitCode = exitCodeBeforeTest;
});
