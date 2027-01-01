import { connect } from "node:net";
import { createRequire } from "node:module";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { setTimeout } from "node:timers/promises";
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

/** More than the pipes between the command and its reader hold. */
const OUTPUT_BYTES = 250_000;

/** More than the wrapper takes in while nobody reads, so the command cannot
 * finish writing it. */
const UNWRITABLE_BYTES = 5_000_000;

/** How long the tests below leave the output unread, for the command to write
 * all of it first. An arbitrary working value. */
const READ_DELAY_MS = 2_000;

/** A script that writes `bytes` to each of its streams. */
const writing = (bytes: number) => `process.stdout.write("o".repeat(${bytes}));
  process.stderr.write("e".repeat(${bytes}));`;

test("a reader that starts late gets all a command wrote", async () => {
  const { child } = spawnRunnerBound(process.execPath, [
    "-e",
    writing(OUTPUT_BYTES),
  ]);
  const received = [child.stdout, child.stderr].map((stream) => {
    const chunks: Array<Buffer> = [];
    // Listening from the start: Node discards the unread output of a process
    // that ends with no listener on it.
    stream.on("data", (chunk: Buffer) => chunks.push(chunk)).pause();
    return chunks;
  });
  const closed = once(child, "close");
  await setTimeout(READ_DELAY_MS);
  child.stdout.resume();
  child.stderr.resume();
  await closed;
  expect(received.map((chunks) => Buffer.concat(chunks).length)).toEqual([
    OUTPUT_BYTES,
    OUTPUT_BYTES,
  ]);
  expect(child.exitCode).toBe(0);
});

test.each([
  ["has ended", 0, process.execPath, ["-e", writing(OUTPUT_BYTES)]],
  [
    "is still writing",
    128 + 15,
    process.execPath,
    ["-e", writing(UNWRITABLE_BYTES)],
  ],
  [
    "left a process behind that ignores SIGTERM",
    128 + 15,
    "sh",
    [
      "-c",
      '"$0" -e "$1"; true',
      process.execPath,
      `process.on("SIGTERM", () => {});
      ${writing(UNWRITABLE_BYTES)}
      setTimeout(() => process.exit(), ${LIFETIME_MS});`,
    ],
  ],
])(
  "stop ends a command that %s and whose output nobody reads",
  async (_, exitCode, command, args) => {
    const { child, stop } = spawnRunnerBound(command, args, {
      stopTimeoutMs: 500,
    });
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", () => undefined).pause();
    await setTimeout(READ_DELAY_MS);
    await stop();
    expect(child.exitCode).toBe(exitCode);
  },
);
