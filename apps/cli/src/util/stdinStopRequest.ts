import type { Readable } from "node:stream";

import {
  INTERRUPTED_EXIT_CODE,
  STOP_ON_STDIN_END_VARIABLE,
  TERMINATED_EXIT_CODE,
} from "@alcove/cli-contract";

import { endProcess } from "./exitGate";

/**
 * How long after the stop request a run still going is sent the second
 * signal. On a cancel the console ends the process abruptly 10 s after the
 * request, and on Windows an exit inside a native PSI call loses the exit code,
 * so this leaves such a call and the run's clean-up most of that time to
 * finish.
 */
const SECOND_SIGNAL_DELAY_MS = 9_000;

/**
 * Where {@link STOP_ON_STDIN_END_VARIABLE} is `1` in `environment`, act on the
 * end of standard input as on Ctrl-C: the run's own SIGINT handlers clean up
 * and exit, and where none is installed the process exits as interrupted at
 * once. A process still running {@link SECOND_SIGNAL_DELAY_MS} later acts as on
 * SIGTERM, since a closed input cannot ask twice. The variable is removed so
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
    setTimeout(
      () => raise("SIGTERM", TERMINATED_EXIT_CODE),
      SECOND_SIGNAL_DELAY_MS,
    ).unref();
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
