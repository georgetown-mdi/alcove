import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { INTERNAL_FAULT_EXIT_CODE } from "@alcove/cli-contract";

import { describeCliRun, startCli } from "../../cliProcess";
import { startInProcessSftpServer } from "../../sftpServer";
import { UNFINISHED_COMMAND_NOTICE } from "../../../src/util/unfinishedCommand";
import type { RunningCli } from "../../cliProcess";
import type { InProcessSftpServer } from "../../sftpServer";

vi.setConfig({ testTimeout: 60_000 });

const RUN_BUDGET_MS = 50_000;

/**
 * Loaded ahead of the CLI so that no timer holds its process open. A server
 * that then drops the connection leaves the command waiting on nothing.
 */
const NO_TIMER_HOLDS_THE_PROCESS =
  "--import=data:text/javascript," +
  encodeURIComponent(
    "const arm = globalThis.setTimeout;" +
      "globalThis.setTimeout = (...args) => arm(...args).unref();",
  );

let work: string;
let server: InProcessSftpServer;

beforeEach(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-unfinished-"));
  server = await startInProcessSftpServer();
});

afterEach(async () => {
  await server.stop();
  fs.rmSync(work, { recursive: true, force: true });
});

function start(args: string[], env?: NodeJS.ProcessEnv): RunningCli {
  return startCli({
    args,
    cwd: work,
    env,
    timeoutMs: RUN_BUDGET_MS,
    // The run is then the child itself, which a signal reaches directly.
    eventStream: true,
  });
}

function startExchange(env?: NodeJS.ProcessEnv): RunningCli {
  fs.writeFileSync(
    path.join(work, "in.csv"),
    "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
  );
  const credential = path.join(work, "password");
  fs.writeFileSync(credential, server.handle.usera.password ?? "", {
    mode: 0o600,
  });
  const { host, port, hostKeyFingerprint, remoteRoot } = server.handle;
  return start(
    [
      "--identity",
      "usera",
      "--server-host-key-fingerprint",
      hostKeyFingerprint,
      "--server-password",
      `@${credential}`,
      `sftp://usera@${host}:${port}${remoteRoot}`,
      "in.csv",
      "out",
    ],
    env,
  );
}

test("a command left waiting on nothing exits 70 and says so once", async () => {
  server.inject.answerInstead = ({ op }) =>
    op === "READDIR" ? "truncated-name-then-drop" : undefined;
  const run = await startExchange({
    NODE_OPTIONS: NO_TIMER_HOLDS_THE_PROCESS,
  }).finished;
  const said = describeCliRun("usera", run);
  expect(run.exitCode, said).toBe(INTERNAL_FAULT_EXIT_CODE);
  expect(run.stderr.split(UNFINISHED_COMMAND_NOTICE), said).toHaveLength(2);
});

test.each([
  ["--help", 0],
  ["--version", 0],
  ["--no-such-option", 64],
])("%s exits %i without the notice", async (arg, exitCode) => {
  const run = await start([arg]).finished;
  const said = describeCliRun(arg, run);
  expect(run.exitCode, said).toBe(exitCode);
  expect(run.stderr, said).not.toContain(UNFINISHED_COMMAND_NOTICE);
});

test("a run stopped by a signal exits on the signal's status without the notice", async () => {
  const running = startExchange();
  await vi.waitFor(
    () => expect(running.stderrSoFar()).toContain("synchronizing"),
    { timeout: 30_000, interval: 20 },
  );
  running.signal("SIGTERM");
  const run = await running.finished;
  const said = describeCliRun("usera", run);
  expect(run.exitCode, said).toBe(143);
  expect(run.stderr, said).not.toContain(UNFINISHED_COMMAND_NOTICE);
});
