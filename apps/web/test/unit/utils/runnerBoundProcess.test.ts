import { connect } from "node:net";
import { once } from "node:events";
import { spawn } from "node:child_process";

import { expect, onTestFinished, test } from "vitest";

import { spawnRunnerBound } from "../../utils/runnerBoundProcess.ts";

import type { Readable } from "node:stream";
import type { Socket } from "node:net";

// How long a process below lives where the test fails to end it.
const LIFETIME_MS = 30_000;

/** A server printing its port, under a shell as `npm run dev` puts Vite. */
const SERVER = {
  command: "sh",
  args: [
    "-c",
    '"$0" -e "$1"; true',
    process.execPath,
    `const server = require("node:net").createServer();
    server.listen(0, "127.0.0.1", () => console.log(server.address().port));
    setTimeout(() => process.exit(), ${LIFETIME_MS});`,
  ],
};

/** A test runner that starts {@link SERVER} and never stops it. */
const RUNNER = `
  import { spawnRunnerBound } from ${JSON.stringify(
    new URL("../../utils/runnerBoundProcess.ts", import.meta.url).href,
  )};
  const { command, args } = ${JSON.stringify(SERVER)};
  spawnRunnerBound(command, args).child.stdout.pipe(process.stdout);
  setTimeout(() => process.exit(), ${LIFETIME_MS});`;

/** A connection to the server that prints its port on `output`: it closes as
 * the server's process ends. */
async function connectionToServer(output: Readable): Promise<Socket> {
  const [printed] = (await once(output, "data")) as [Buffer];
  const socket = connect(Number(printed.toString()), "127.0.0.1");
  onTestFinished(() => void socket.destroy());
  await once(socket, "connect");
  // A killed server may reset the connection rather than close it.
  socket.on("error", () => undefined);
  return socket;
}

test.each(["SIGKILL", "SIGTERM", "SIGINT"] as const)(
  "a server ends with a runner that %s ends",
  async (signal) => {
    const runner = spawn(
      process.execPath,
      ["--input-type=module", "-e", RUNNER],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    const socket = await connectionToServer(runner.stdout);
    const closed = once(socket, "close");
    runner.kill(signal);
    await closed;
    expect(runner.signalCode).toBe(signal);
  },
);

test("stop ends the server and resolves once its wrapper has exited", async () => {
  const { child, stop } = spawnRunnerBound(SERVER.command, SERVER.args);
  const socket = await connectionToServer(child.stdout);
  const closed = once(socket, "close");
  await stop();
  expect(child.exitCode).toBe(128 + 15);
  await closed;
  await stop();
});

test("a command that ends by itself passes its exit code on", async () => {
  const { child } = spawnRunnerBound("sh", ["-c", "exit 7"]);
  await once(child, "exit");
  expect(child.exitCode).toBe(7);
});
