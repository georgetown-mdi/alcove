// Starts a relay host's service as its systemd unit starts it, for the tests
// that run the built files: the unit's ExecStart and Environment lines, from a
// tree holding services/, under this process's Node.

import { spawn } from "node:child_process";

const START_TIMEOUT_MS = 20_000;

/** Every value the unit gives `name`, in order. */
export const unitDirective = (unit, name) =>
  [...unit.matchAll(new RegExp(`^${name}=(.*)$`, "gm"))].map(
    (match) => match[1],
  );

/**
 * Runs `unit`'s ExecStart in `tree` and resolves once the service prints its
 * ready line, to its port and a `stop` that ends it with SIGTERM and gives its
 * exit code. `replace` maps text of the command to what this run has instead,
 * such as a path on the host; each must be there. `env` is added to the unit's
 * own Environment lines, the child's whole environment beside PATH.
 */
export async function startUnitService(unit, tree, { replace, env } = {}) {
  let command = unitDirective(unit, "ExecStart")[0];
  for (const [from, to] of Object.entries(replace ?? {})) {
    if (!command.includes(from)) {
      throw new Error(`the unit's command has no ${from}: ${command}`);
    }
    command = command.replaceAll(from, to);
  }
  const [node, ...args] = command.split(" ");
  if (node !== "/usr/local/bin/node") {
    throw new Error(`the unit runs ${node}, not /usr/local/bin/node`);
  }
  const child = spawn(process.execPath, args, {
    cwd: tree,
    env: {
      PATH: process.env.PATH,
      ...Object.fromEntries(
        unitDirective(unit, "Environment").map((line) => line.split("=")),
      ),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const exited = new Promise((done) => child.on("exit", done));
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
    }
    return await exited;
  };
  try {
    const port = await new Promise((done, fail) => {
      const deadline = setTimeout(
        () => fail(new Error(`${args[0]} did not listen: ${stderr}`)),
        START_TIMEOUT_MS,
      );
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
        const ready = /^alcove-[a-z-]+ (\d+)\n$/.exec(stdout);
        if (ready !== null) {
          clearTimeout(deadline);
          done(Number(ready[1]));
        }
      });
      child.on("exit", (code) => {
        clearTimeout(deadline);
        fail(new Error(`${args[0]} exited ${code}: ${stderr}`));
      });
    });
    return { port, stop, stderr: () => stderr };
  } catch (error) {
    await stop();
    throw error;
  }
}
