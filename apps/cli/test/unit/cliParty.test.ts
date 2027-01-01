import { once } from "node:events";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import type { AddressInfo, Socket } from "node:net";

import { expect, onTestFinished, test } from "vitest";

import { startCli } from "@alcove/testkit/cliParty";

// How long a process below lives where nothing ends it.
const LIFETIME_MS = 30_000;

/** Connects to the port in its last argument, and ignores SIGTERM. */
const COMMAND = [
  process.execPath,
  "-e",
  `process.on("SIGTERM", () => {});
  require("node:net").connect(Number(process.argv.at(-1)), "127.0.0.1");
  setTimeout(() => process.exit(), ${LIFETIME_MS});`,
];

/** A test runner that starts {@link COMMAND} and waits for it. */
const runnerOn = (port: number) => `
  import { startCli } from ${JSON.stringify(
    pathToFileURL(
      createRequire(import.meta.url).resolve("@alcove/testkit/cliParty"),
    ).href,
  )};
  await startCli(${JSON.stringify({
    command: COMMAND,
    args: [String(port)],
    cwd: process.cwd(),
    timeoutMs: LIFETIME_MS,
  })});`;

/** A loopback port, and the connection a command makes to it. */
async function listen(): Promise<{
  port: number;
  connection: Promise<Socket>;
}> {
  const server = createServer();
  onTestFinished(() => void server.close());
  const connection = once(server, "connection").then(([socket]) => {
    // The command's end may reset the connection.
    (socket as Socket).on("error", () => {}).resume();
    return socket as Socket;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { port: (server.address() as AddressInfo).port, connection };
}

test("a command ends with a test runner that is killed", async () => {
  const { port, connection } = await listen();
  const runner = spawn(
    process.execPath,
    ["--input-type=module", "-e", runnerOn(port)],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  const socket = await connection;
  const closed = new Promise((resolve) => socket.once("close", resolve));
  runner.kill("SIGKILL");
  await closed;
});

test("a command past its time limit is ended, and the run says so", async () => {
  const { port } = await listen();
  const run = await startCli({
    command: COMMAND,
    args: [String(port)],
    cwd: process.cwd(),
    timeoutMs: 1_000,
  });
  expect(run.timedOut).toBe(true);
});
