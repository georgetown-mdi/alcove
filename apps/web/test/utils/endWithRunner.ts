import { constants } from "node:os";
import { spawn } from "node:child_process";

/**
 * Runs a command in a process group of its own, and exits only once that group
 * is gone, with the command's exit code. `spawnRunnerBound`
 * (`runnerBoundProcess.ts`) starts it, with stdin a pipe only the test runner
 * holds, which the operating system closes however the runner ends: the group
 * is then killed. A SIGTERM stops the group, and kills what is left of it after
 * the time in the first argument.
 */

const [stopTimeoutMs, command = "", ...args] = process.argv.slice(2);

let stopping = false;
process.on("SIGTERM", () => {
  if (stopping) return;
  stopping = true;
  signalGroup("SIGTERM");
  setTimeout(() => signalGroup("SIGKILL"), Number(stopTimeoutMs));
});

const child = spawn(command, args, {
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);

function signalGroup(signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    // already gone
  }
}

const runnerGone = (): void => {
  signalGroup("SIGKILL");
  process.exit(1);
};
process.stdin.on("close", runnerGone).on("error", runnerGone).resume();
process.stdout.on("error", runnerGone);
process.stderr.on("error", runnerGone);

child.once("error", (error) => {
  console.error(error.message);
  process.exit(1);
});
child.once("exit", () => {
  if (!stopping) signalGroup("SIGKILL");
});
// Fires once every process holding the command's output has ended, which is
// later than the command's own exit where it leaves others behind.
child.once("close", (code, signal) => {
  signalGroup("SIGKILL");
  process.exit(code ?? 128 + (signal === null ? 0 : constants.signals[signal]));
});
