import type { Readable } from "node:stream";

import {
  INTERRUPTED_EXIT_CODE,
  STOPPED_RUN_RECORD_LIMIT_MS,
  STOP_ON_STDIN_END_VARIABLE,
  TERMINATED_EXIT_CODE,
} from "@alcove/cli-contract";

import { endProcess } from "./exitGate";

/**
 * How long after the stop request a run still going is sent the second
 * signal, unless {@link putOffSecondSignal} puts it off. On a cancel the
 * console ends the process abruptly 10 s after the request, and on Windows an
 * exit inside a native PSI call loses the exit code, so this leaves such a call
 * and the run's clean-up most of that time to finish.
 */
const SECOND_SIGNAL_DELAY_MS = 9_000;

/** The second signal still to come, once the stop request has been made. */
let secondSignal: NodeJS.Timeout | undefined;

function raiseSecondSignalIn(delayMs: number): void {
  clearTimeout(secondSignal);
  secondSignal = setTimeout(() => {
    secondSignal = undefined;
    raise("SIGTERM", TERMINATED_EXIT_CODE);
  }, delayMs).unref();
}

/**
 * Put off the second signal of a stop request to
 * {@link STOPPED_RUN_RECORD_LIMIT_MS} from now, for a run that goes on to write
 * its exchange record. Does nothing where no such signal is to come.
 */
export function putOffSecondSignal(): void {
  if (secondSignal !== undefined)
    raiseSecondSignalIn(STOPPED_RUN_RECORD_LIMIT_MS);
}

/**
 * Where {@link STOP_ON_STDIN_END_VARIABLE} is `1` in `environment`, act on the
 * end of standard input as on Ctrl-C: the run's own SIGINT handlers clean up
 * and exit, and where none is installed the process exits as interrupted at
 * once. A process still running at the second signal acts as on SIGTERM, since a
 * closed input cannot ask twice. The variable is removed so
 * that no process this one starts inherits it. Without it, standard input is
 * not touched.
 */
export function armStdinStopRequest(
  environment: NodeJS.ProcessEnv = process.env,
  standardInput: () => Readable = () => process.stdin,
): void {
  const requested = environment[STOP_ON_STDIN_END_VARIABLE] === "1";
  delete environment[STOP_ON_STDIN_END_VARIABLE];
  if (!requested) return;
  const stdin = standardInput();
  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    raiseSecondSignalIn(SECOND_SIGNAL_DELAY_MS);
    raise("SIGINT", INTERRUPTED_EXIT_CODE);
  };
  stdin.once("end", stop);
  // A read error on the pipe is its far end gone, as its close is.
  stdin.on("error", stop);
  stdin.resume();
  // Waiting for a stop must not keep a finished run alive. A pipe is a socket,
  // which has unref; a file on standard input has none.
  (stdin as { unref?: () => void }).unref?.();
}

/** Run the handlers of `signal`, or exit with `exitCode` where it has none. */
function raise(signal: "SIGINT" | "SIGTERM", exitCode: number): void {
  if (!process.emit(signal, signal)) endProcess(exitCode);
}
