import { constants } from "node:os";
import { spawn } from "node:child_process";

/**
 * Runs a command in a process group of its own, writing to this process's
 * stdout and stderr, and exits with its exit code once that group is gone, or
 * has stayed visible too long after a SIGKILL. `spawnRunnerBound`
 * (`runnerBoundProcess.ts`) starts it, with stdin a pipe only the test runner
 * holds, which the operating system closes however the runner ends: the group
 * is then killed. A SIGTERM stops the group, and kills what is left of it after
 * the time in the first argument.
 */

// A system whose first process does not clear ended orphans keeps their group
// visible for ever.
const GONE_WAIT_MS = 5_000;
const GONE_POLL_MS = 20;

const [stopTimeoutMs, command = "", ...args] = process.argv.slice(2);

let stopping = false;
let groupGone = false;
let killedAt: number | undefined;
process.on("SIGTERM", () => {
  if (stopping) return;
  stopping = true;
  signalGroup("SIGTERM");
  setTimeout(() => signalGroup("SIGKILL"), Number(stopTimeoutMs));
});

const child = spawn(command, args, {
  detached: true,
  stdio: ["ignore", "inherit", "inherit"],
});

function signalGroup(signal: NodeJS.Signals | 0): void {
  // A group that is gone may have its id given to another.
  if (child.pid === undefined || groupGone) return;
  if (signal === "SIGKILL") killedAt ??= Date.now();
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    groupGone = (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

const runnerGone = (): void => {
  signalGroup("SIGKILL");
  process.exit(1);
};
process.stdin.on("close", runnerGone).on("error", runnerGone).resume();

child.once("error", (error) => {
  console.error(error.message);
  process.exit(1);
});
child.once("exit", (code, signal) => {
  if (!stopping) signalGroup("SIGKILL");
  const exitCode =
    code ?? 128 + (signal === null ? 0 : constants.signals[signal]);
  const exitOnceGone = (): void => {
    signalGroup(0);
    const waitedOut =
      killedAt !== undefined && Date.now() - killedAt >= GONE_WAIT_MS;
    if (groupGone || waitedOut) process.exit(exitCode);
    setTimeout(exitOnceGone, GONE_POLL_MS);
  };
  exitOnceGone();
});
