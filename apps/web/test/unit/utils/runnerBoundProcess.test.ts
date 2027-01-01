import { connect } from "node:net";
import { createRequire } from "node:module";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";

import { expect, onTestFinished, test } from "vitest";

import { spawnRunnerBound } from "@alcove/testkit/runnerBoundProcess";

import type { Readable } from "node:stream";

// How long a process below lives where the test fails to end it.
const LIFETIME_MS = 30_000;

/** A server printing its port, under a shell as `npm run dev` puts Vite, that
 * runs `script` first. */
const serverRunning = (script: string) => ({
  command: "sh",
  args: [
    "-c",
    '"$0" -e "$1"; true',
    process.execPath,
    `const server = require("node:net").createServer();
    ${script}
    server.listen(0, "127.0.0.1", () => console.log(server.address().port));
    setTimeout(() => process.exit(), ${LIFETIME_MS});`,
  ],
});

const SERVER = serverRunning("");

/** A test runner that starts {@link SERVER} and never stops it. */
const RUNNER = `
  import { spawnRunnerBound } from ${JSON.stringify(
    pathToFileURL(
      createRequire(import.meta.url).resolve(
        "@alcove/testkit/runnerBoundProcess",
      ),
    ).href,
  )};
  const { command, args } = ${JSON.stringify(SERVER)};
  spawnRunnerBound(command, args).child.stdout.pipe(process.stdout);
  setTimeout(() => process.exit(), ${LIFETIME_MS});`;

/** Connects to the server that prints its port on `output`. `closed` resolves
 * as the server's process ends, which may reset the connection: `once` would
 * reject on that. */
async function connectionToServer(
  output: Readable,
): Promise<{ port: number; closed: Promise<void> }> {
  const [printed] = (await once(output, "data")) as [Buffer];
  const port = Number(printed.toString());
  const socket = connect(port, "127.0.0.1");
  onTestFinished(() => void socket.destroy());
  const closed = new Promise<void>((resolve) => {
    socket.once("close", () => resolve());
  });
  socket.on("error", () => undefined);
  await once(socket, "connect");
  return { port, closed };
}

test.each(["SIGKILL", "SIGTERM", "SIGINT"] as const)(
  "a server ends with a runner that %s ends",
  async (signal) => {
    const runner = spawn(
      process.execPath,
      ["--input-type=module", "-e", RUNNER],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    const { closed } = await connectionToServer(runner.stdout);
    const exited = once(runner, "exit");
    runner.kill(signal);
    await closed;
    await exited;
    expect(runner.signalCode).toBe(signal);
  },
);

test.each([
  ["ends on SIGTERM", ""],
  [
    "takes a while to end on SIGTERM",
    'process.on("SIGTERM", () => setTimeout(() => process.exit(), 500));',
  ],
  ["ignores SIGTERM", 'process.on("SIGTERM", () => {});'],
])("a server that %s is gone once stop resolves", async (_, script) => {
  const { command, args } = serverRunning(script);
  const { child, stop } = spawnRunnerBound(command, args, {
    stopTimeoutMs: 1_500,
  });
  const { port } = await connectionToServer(child.stdout);
  await stop();
  expect(child.exitCode).toBe(128 + 15);
  await expect(
    once(connect(port, "127.0.0.1"), "connect"),
  ).rejects.toMatchObject({ code: "ECONNREFUSED" });
  await stop();
});

test("a server ends with the command that started it", async () => {
  const { command, args } = serverRunning(
    'server.on("connection", () => process.kill(process.ppid, "SIGTERM"));',
  );
  const { child } = spawnRunnerBound(command, args);
  const exited = once(child, "exit");
  const { closed } = await connectionToServer(child.stdout);
  await closed;
  await exited;
  expect(child.exitCode).toBe(128 + 15);
});

test("a command that ends by itself passes its exit code on", async () => {
  const { child } = spawnRunnerBound("sh", ["-c", "exit 7"]);
  await once(child, "exit");
  expect(child.exitCode).toBe(7);
});
