import { STOP_ON_STDIN_END_VARIABLE } from "@alcove/cli-contract";

import type { ChildProcess } from "node:child_process";

/** What a spawn of the CLI adds so {@link signalCliChild} can stop the child. */
interface CliChildStopWiring {
  stdin: "ignore" | "pipe";
  env: NodeJS.ProcessEnv;
  windowsHide: boolean;
}

/**
 * On Windows, Node ends a child abruptly for any signal, so the child gets a
 * pipe on standard input whose close it acts on as an interrupt. `windowsHide`
 * is for a console of its own, so that a Ctrl+C or a close of the server's
 * window reaches the server alone, which then stops the child this one way
 * (scripts/packaged-console-smoke.mjs closes the window).
 */
export function cliChildStopWiring(): CliChildStopWiring {
  return process.platform === "win32"
    ? {
        stdin: "pipe",
        env: { [STOP_ON_STDIN_END_VARIABLE]: "1" },
        windowsHide: true,
      }
    : { stdin: "ignore", env: {}, windowsHide: false };
}

/**
 * Deliver `signal` to a child spawned with {@link cliChildStopWiring}, or
 * return false where it has exited. On Windows SIGINT and SIGTERM both close
 * its standard input, a second one changing nothing, and SIGKILL ends it
 * abruptly.
 */
export function signalCliChild(
  child: ChildProcess,
  signal: NodeJS.Signals,
): boolean {
  if (child.exitCode !== null || child.signalCode !== null) return false;
  if (signal === "SIGKILL" || child.stdin === null) return child.kill(signal);
  child.stdin.destroy();
  return true;
}
