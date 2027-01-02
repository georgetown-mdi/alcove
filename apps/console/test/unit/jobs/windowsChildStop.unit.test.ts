import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { STOP_ON_STDIN_END_VARIABLE } from "@alcove/cli-contract";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";
import { waitFor } from "@alcove/testkit/waitFor";

import { JobManager } from "@jobs/jobManager";
import { runCapturedCliChild } from "@jobs/capturedCliChild";

import {
  STUB_CLI_PATH,
  openedConfigurationRun,
  validIntent,
} from "../../utils/jobFixtures";
import { stubIcacls } from "../../utils/stubIcacls";
import { stubPlatform } from "../../utils/stubPlatform";

import type { JobRecord } from "@jobs/jobManager";

// On Windows the console stops a CLI child by closing its standard input. The
// platform is stubbed, so this shows which request is sent and what follows a
// child that ignores it; what Windows does with the pipe is
// scripts/packaged-console-smoke.mjs's to show.

const { scratchDir, cleanup } = trackScratchDirs();

beforeEach(() => {
  stubPlatform("win32");
  stubIcacls(scratchDir("windows-stop-icacls"));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  cleanup();
});

/** A manager running one stub exchange that stays up until it is stopped. */
async function runningJob(
  childEnv: NodeJS.ProcessEnv = {},
): Promise<{ manager: JobManager; record: JobRecord }> {
  const readyFile = path.join(scratchDir("windows-stop"), "ready");
  const dataRoot = scratchDir("windows-stop-root");
  const manager = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    cancelSigtermGraceMs: 200,
    cancelSigkillGraceMs: 200,
    childEnv: {
      STUB_FD3_EVENTS: "[]",
      STUB_DELAY_MS: "30000",
      STUB_READY_FILE: readyFile,
      ...childEnv,
    },
  });
  const record = manager.getJob(
    await manager.createJob(
      openedConfigurationRun(dataRoot, validIntent(), {
        sharedFolder: scratchDir("windows-stop-rvz"),
      }),
    ),
  )!;
  await waitFor(() => fs.existsSync(readyFile));
  return { manager, record };
}

const INTERRUPTED = { outcome: "cancelled", exitCode: 130, signal: null };
const KILLED = { outcome: "failed", exitCode: null, signal: "SIGKILL" };
const CANCELLED_BY_KILL = { ...KILLED, outcome: "cancelled" };

describe("an exchange child on Windows", () => {
  test("a cancel interrupts it", async () => {
    const { manager, record } = await runningJob();
    manager.cancelJob(record);
    await waitFor(() => record.terminal !== null);
    expect(record.terminal).toEqual(INTERRUPTED);
  });

  test("a cancel it ignores ends in the kill after both time limits", async () => {
    const { manager, record } = await runningJob({
      STUB_IGNORE_STDIN_STOP: "1",
    });
    const started = Date.now();
    manager.cancelJob(record);
    await waitFor(() => record.terminal !== null);
    expect(Date.now() - started).toBeGreaterThanOrEqual(350);
    expect(record.terminal).toEqual(CANCELLED_BY_KILL);
  });

  test("a cancelled run that is saving its record outlasts both time limits", async () => {
    const { manager, record } = await runningJob({
      STUB_FINISH_RECORD_MS: "1000",
    });
    const started = Date.now();
    manager.cancelJob(record);
    await waitFor(() => record.terminal !== null);
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(record.terminal).toEqual(INTERRUPTED);
  });

  test("the server's shutdown interrupts it", async () => {
    const { manager, record } = await runningJob();
    await manager.shutdown();
    expect(record.terminal).toEqual(INTERRUPTED);
  });

  test("a shutdown it ignores ends in the kill", async () => {
    const { manager, record } = await runningJob({
      STUB_IGNORE_STDIN_STOP: "1",
    });
    await manager.shutdown();
    expect(record.terminal).toEqual(KILLED);
  });
});

/** Run a captured child that prints whether it was given the stop request,
 * then waits until it is stopped. */
function capturedChild(onStdinEnd: string, stop: AbortSignal) {
  const program =
    `process.stdout.write(String(process.env.${STOP_ON_STDIN_END_VARIABLE}));` +
    `process.stdin.on('end', () => { ${onStdinEnd} });` +
    "process.stdin.resume();" +
    "setTimeout(() => {}, 30000);" +
    "require('node:fs').writeFileSync(process.argv[1], 'ready');";
  const readyFile = path.join(scratchDir("windows-captured"), "ready");
  return {
    ready: () => waitFor(() => fs.existsSync(readyFile)),
    outcome: runCapturedCliChild({
      argv: ["-e", program, readyFile],
      sigtermMs: 20_000,
      sigkillGraceMs: 1_000,
      stop: { signal: stop, sigkillGraceMs: 200 },
    }),
  };
}

describe("a captured child on Windows", () => {
  test("a stop interrupts it", async () => {
    const stop = new AbortController();
    const { ready, outcome } = capturedChild("process.exit(130)", stop.signal);
    await ready();
    stop.abort();
    await expect(outcome).resolves.toEqual({
      kind: "exited",
      code: 130,
      stdout: "1",
    });
  });

  test("a stop it ignores ends in the kill", async () => {
    const stop = new AbortController();
    const { ready, outcome } = capturedChild("", stop.signal);
    await ready();
    stop.abort();
    await expect(outcome).resolves.toEqual({
      kind: "exited",
      code: null,
      stdout: "1",
    });
  });
});

test("a child elsewhere has no standard input and is not given the request", async () => {
  stubPlatform("linux");
  // With standard input ignored, its end arrives at once.
  const { outcome } = capturedChild(
    "process.exit(3)",
    new AbortController().signal,
  );
  await expect(outcome).resolves.toEqual({
    kind: "exited",
    code: 3,
    stdout: "undefined",
  });
});
