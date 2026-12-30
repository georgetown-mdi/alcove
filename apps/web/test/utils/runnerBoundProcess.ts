import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

import type { Readable, Writable } from "node:stream";
import type { ChildProcessByStdio } from "node:child_process";
import type { Socket } from "node:net";

const wrapper = fileURLToPath(new URL("./endWithRunner.ts", import.meta.url));

// After SIGTERM, how long the command's process group has to exit before it is
// sent SIGKILL, so teardown cannot hang on a stuck server.
const STOP_TIMEOUT_MS = 5_000;

/** A process that does not outlive the one that started it. */
export interface RunnerBoundProcess {
  /** The wrapper running the command: it has the command's output, and exits
   * with its exit code, or 128 plus the number of the signal that ended it. */
  child: ChildProcessByStdio<Writable, Readable, Readable>;
  /** Stops the command's process group, and resolves once it is gone.
   * Idempotent. */
  stop: () => Promise<void>;
}

/**
 * Starts `command` as a process group of its own that ends when this process
 * does, however that happens: a SIGKILL of this process, which runs no handler,
 * closes the pipe the wrapper (`endWithRunner.ts`) reads.
 *
 * The child and its pipes do not keep this process running.
 */
export function spawnRunnerBound(
  command: string,
  args: ReadonlyArray<string>,
  {
    stopTimeoutMs = STOP_TIMEOUT_MS,
    ...options
  }: { cwd?: string; env?: NodeJS.ProcessEnv; stopTimeoutMs?: number } = {},
): RunnerBoundProcess {
  // detached, so a signal to the runner's process group misses the wrapper.
  const child = spawn(
    process.execPath,
    [wrapper, String(stopTimeoutMs), command, ...args],
    { ...options, detached: true, stdio: ["pipe", "pipe", "pipe"] },
  );
  child.unref();
  for (const stream of [child.stdin, child.stdout, child.stderr])
    (stream as unknown as Socket).unref();

  const stop = (): Promise<void> => {
    if (
      child.pid === undefined ||
      child.exitCode !== null ||
      child.signalCode !== null
    )
      return Promise.resolve();
    // Without the ref, the event loop could drain and this process exit 0
    // before the child has ended and a setup error is rethrown.
    child.ref();
    return new Promise<void>((resolveStop) => {
      child.once("exit", () => resolveStop());
      child.kill("SIGTERM");
    });
  };

  return { child, stop };
}
