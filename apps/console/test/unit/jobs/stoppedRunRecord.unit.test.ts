import fs from "node:fs";
import path from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";
import { waitFor } from "@alcove/testkit/waitFor";

import { JobManager } from "@jobs/jobManager";

import {
  STUB_CLI_PATH,
  openedConfigurationRun,
  validIntent,
} from "../../utils/jobFixtures";

import type { JobRecord } from "@jobs/jobManager";

// How long a cancelled run has before the signals that end it, by whether it
// says that it is saving its exchange record
// (docs/spec/SERVER_JOB_SUBPROCESS.md, Cancellation escalation).

const { scratchDir, cleanup } = trackScratchDirs();

/** Each of the two graces, long enough for a loaded machine to deliver an
 * event inside one. */
const GRACE_MS = 500;
/** How long a run that is told to end by itself goes on. */
const FINISH_MS = 3 * GRACE_MS;
/** Longer than any test here waits. */
const NEVER_MS = "60000";

const FINISHING = { v: 1, type: "finishingRecord" };
const INTERRUPTED = { outcome: "cancelled", exitCode: 130, signal: null };
const KILLED = { outcome: "cancelled", exitCode: null, signal: "SIGKILL" };

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

interface RunningJob {
  manager: JobManager;
  id: string;
  record: JobRecord;
  /** Every signal the console sent the child, in order. */
  signals: Array<NodeJS.Signals>;
}

/** A manager running one stub exchange whose signal handlers are in place. */
async function runningJob(
  childEnv: NodeJS.ProcessEnv,
  stoppedRunRecordLimitMs?: number,
): Promise<RunningJob> {
  const readyFile = path.join(scratchDir("stopped-run"), "ready");
  const dataRoot = scratchDir("stopped-run-root");
  const manager = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    cancelSigtermGraceMs: GRACE_MS,
    cancelSigkillGraceMs: GRACE_MS,
    stoppedRunRecordLimitMs,
    childEnv: {
      STUB_FD3_EVENTS: "[]",
      STUB_DELAY_MS: NEVER_MS,
      STUB_READY_FILE: readyFile,
      ...childEnv,
    },
  });
  const id = await manager.createJob(
    openedConfigurationRun(dataRoot, validIntent(), {
      sharedFolder: scratchDir("stopped-run-rvz"),
    }),
  );
  const record = manager.getJob(id)!;
  await waitFor(() => fs.existsSync(readyFile));
  const signals: Array<NodeJS.Signals> = [];
  const handle = record.handle!;
  const send = handle.signal.bind(handle);
  vi.spyOn(handle, "signal").mockImplementation((signal) => {
    signals.push(signal);
    return send(signal);
  });
  return { manager, id, record, signals };
}

const saysItFinishes = (record: JobRecord): boolean =>
  record.events.some(({ event }) => event.type === "finishingRecord");

const ended = (record: JobRecord): Promise<void> =>
  waitFor(() => record.terminal !== null);

test("a cancelled run that is saving its record is sent one signal, and ends by itself", async () => {
  const { manager, record, signals } = await runningJob({
    STUB_FINISH_RECORD_MS: String(FINISH_MS),
  });
  manager.cancelJob(record);
  await ended(record);
  expect(record.terminal).toEqual(INTERRUPTED);
  expect(signals).toEqual(["SIGINT"]);
});

test("past the limit it is terminated and then killed, however often it says so", async () => {
  const limitMs = 3 * GRACE_MS;
  const { manager, record, signals } = await runningJob(
    { STUB_FINISH_RECORD_MS: NEVER_MS, STUB_IGNORE_SIGTERM: "1" },
    limitMs,
  );
  const started = Date.now();
  manager.cancelJob(record);
  await ended(record);
  expect(Date.now() - started).toBeGreaterThanOrEqual(limitMs + GRACE_MS - 50);
  expect(record.terminal).toEqual(KILLED);
  expect(signals).toEqual(["SIGINT", "SIGTERM", "SIGKILL"]);
});

test.each([
  ["says nothing of its record", []],
  ["said that before it was cancelled", [FINISHING]],
])(
  "a cancelled run that %s is killed after the two graces",
  async (_which, events) => {
    const { manager, record, signals } = await runningJob({
      STUB_FD3_EVENTS: JSON.stringify(events),
      STUB_IGNORE_SIGINT: "1",
      STUB_IGNORE_SIGTERM: "1",
    });
    await waitFor(() => saysItFinishes(record) === events.length > 0);
    manager.cancelJob(record);
    await ended(record);
    expect(record.terminal).toEqual(KILLED);
    expect(signals).toEqual(["SIGINT", "SIGTERM", "SIGKILL"]);
  },
);

test("a second cancel ends a run that is saving its record at once", async () => {
  const { manager, record, signals } = await runningJob({
    STUB_FINISH_RECORD_MS: NEVER_MS,
  });
  manager.cancelJob(record);
  await waitFor(() => saysItFinishes(record));
  manager.cancelJob(record);
  await ended(record);
  expect(record.terminal).toEqual(INTERRUPTED);
  expect(signals).toEqual(["SIGINT", "SIGINT"]);
});

test("a second cancel is followed by the two graces where the run ignores it", async () => {
  const { manager, record, signals } = await runningJob({
    STUB_FD3_EVENTS: JSON.stringify([FINISHING]),
    STUB_IGNORE_SIGINT: "1",
    STUB_IGNORE_SIGTERM: "1",
  });
  manager.cancelJob(record);
  manager.cancelJob(record);
  await ended(record);
  expect(record.terminal).toEqual(KILLED);
  expect(signals.slice(0, 3)).toEqual(["SIGINT", "SIGINT", "SIGTERM"]);
  expect(signals.at(-1)).toBe("SIGKILL");
});

test("a discard kills a run that is saving its record", async () => {
  const { manager, id, record, signals } = await runningJob({
    STUB_FINISH_RECORD_MS: NEVER_MS,
  });
  manager.cancelJob(record);
  await waitFor(() => saysItFinishes(record));
  expect(await manager.deleteJob(id)).toBe(true);
  await ended(record);
  expect(record.terminal?.signal).toBe("SIGKILL");
  expect(signals).toEqual(["SIGINT", "SIGKILL"]);
});

test("a server shutdown does not wait for the record", async () => {
  const { manager, record, signals } = await runningJob({
    STUB_FINISH_RECORD_MS: NEVER_MS,
    STUB_IGNORE_SIGTERM: "1",
  });
  manager.cancelJob(record);
  await waitFor(() => saysItFinishes(record));
  await manager.shutdown();
  expect(record.terminal?.signal).toBe("SIGKILL");
  expect(signals).toEqual(["SIGINT", "SIGTERM", "SIGKILL"]);
});
