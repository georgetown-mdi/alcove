import type { Readable } from "node:stream";

import {
  INTERRUPTED_EXIT_CODE,
  STOP_ON_STDIN_END_VARIABLE,
} from "@alcove/cli-contract";

/**
 * Where {@link STOP_ON_STDIN_END_VARIABLE} is `1` in `environment`, act on the
 * end of standard input as on Ctrl-C: the run's own SIGINT handlers clean up
 * and exit, and where none is installed the process exits as interrupted at
 * once. The variable is removed so that no process this one starts inherits
 * it. Without it, standard input is not touched.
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
    if (!process.emit("SIGINT", "SIGINT")) process.exit(INTERRUPTED_EXIT_CODE);
  };
  stdin.once("end", stop);
  // A read error on the pipe is its far end gone, as its close is.
  stdin.on("error", stop);
  stdin.resume();
  // Waiting for a stop must not keep a finished run alive. A pipe is a socket,
  // which has unref; a file on standard input has none.
  (stdin as { unref?: () => void }).unref?.();
}
