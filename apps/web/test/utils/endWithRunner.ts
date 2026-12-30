import { constants } from "node:os";
import { spawn } from "node:child_process";

/**
 * Runs the command its arguments name, and ends its whole process group when
 * its own stdin closes. `spawnRunnerBound` (`runnerBoundProcess.ts`) starts it,
 * as the leader of a new process group and with stdin a pipe only the test
 * runner holds, which the operating system closes however the runner ends.
 */

const [command = "", ...args] = process.argv.slice(2);
const child = spawn(command, args, {
  stdio: ["ignore", "inherit", "inherit"],
});

// SIGKILL, because nothing is left to escalate for a command slow to stop.
const endGroup = (): void => {
  process.kill(0, "SIGKILL");
};
process.stdin.on("close", endGroup).on("error", endGroup).resume();

// The runner signals the group, so the command has the signal too, and this
// process ends only once the command has.
process.on("SIGTERM", () => undefined);

child.once("error", (error) => {
  console.error(error.message);
  process.exit(1);
});
child.once("exit", (code, signal) => {
  process.exit(code ?? 128 + (signal === null ? 0 : constants.signals[signal]));
});
