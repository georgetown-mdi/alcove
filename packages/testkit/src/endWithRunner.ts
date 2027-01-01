import { constants } from "node:os";
import { spawn } from "node:child_process";

/**
 * Runs a command in a process group of its own, and exits only once that group
 * is gone and all it wrote has been handed on, with the command's exit code.
 * `spawnRunnerBound`
 * (`runnerBoundProcess.ts`) starts it, with stdin a pipe only the test runner
 * holds, which the operating system closes however the runner ends: the group
 * is then killed. A SIGTERM stops the group, and kills what is left of it after
 * the time in the first argument.
 */

const [stopTimeoutMs, command = "", ...args] = process.argv.slice(2);

let stopping = false;
let stopTimeUp = false;
// Set once the command's output has closed.
let exitCode: number | undefined;
process.on("SIGTERM", () => {
  if (stopping) return;
  stopping = true;
  signalGroup("SIGTERM");
  setTimeout(() => {
    signalGroup("SIGKILL");
    stopTimeUp = true;
    // Nobody may be reading what is still to be handed on.
    if (exitCode !== undefined) process.exit(exitCode);
    // `close` waits for the output to be read, which a pipe nobody reads holds
    // back.
    for (const [source, sink] of [
      [child.stdout, process.stdout],
      [child.stderr, process.stderr],
    ] as const)
      source
        .unpipe()
        .on("data", (chunk: Buffer) => sink.write(chunk))
        .resume();
  }, Number(stopTimeoutMs));
});

const child = spawn(command, args, {
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);

function signalGroup(signal: NodeJS.Signals): void {
  // The group is gone by then, and its id may be given to another.
  if (child.pid === undefined || exitCode !== undefined) return;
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
  exitCode = code ?? 128 + (signal === null ? 0 : constants.signals[signal]);
  if (stopTimeUp) process.exit(exitCode);
  // process.exit() drops what a stream still holds; a write's callback runs
  // once the stream has handed on everything before it.
  let unflushed = 2;
  for (const stream of [process.stdout, process.stderr])
    stream.write("", () => {
      unflushed -= 1;
      if (unflushed === 0) process.exit(exitCode);
    });
});
