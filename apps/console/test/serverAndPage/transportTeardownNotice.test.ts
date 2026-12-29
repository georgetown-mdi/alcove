import { afterEach, describe, expect, test, vi } from "vitest";

import { waitFor } from "@alcove/testkit/waitFor";

import { ERROR_MESSAGE_CHAIN_FIELD } from "@alcove/console-job-api/relayErrorChain";
import { LOG_LINE_PREFIX } from "@alcove/untrusted-text/logger";
import { TEARDOWN_LEFTOVER_FILES_CLAUSE } from "@alcove/connection/transportTeardownNotice";
import { WARNING_MESSAGE_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  createServerJobExchangeDriver,
  raiseTeardownLeftoverFilesNotice,
} from "@psi/jobClient/serverJobExchangeDriver";
import { JobManager } from "@jobs/jobManager";
import { SWEEP_CONTROL_LABEL } from "@psi/runDiagnosticsModel";
import { appendSanitizedRunWarning } from "@psi/runWarnings";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  STUB_CLI_PATH,
  VALID_SHARED_SECRET,
  openedConfigurationRun,
  validIntent,
  validLinkageTerms,
} from "../utils/jobFixtures";

import type {
  FinalRunStatus,
  JobApiClient,
  ServerJobExchangeDriverConfig,
} from "@psi/jobClient/serverJobExchangeDriver";
import type { JobRecord } from "@jobs/jobManager";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";
import type { RelayEvent } from "@alcove/console-job-api/relayEvent";

// A transport close that overran its ceiling leaves this party's protocol files
// in the shared exchange directory, and the CLI reports that on its operator log
// alone: the report comes after the run's terminal event, and nothing goes on fd
// 3 past that (docs/spec/CLI_EVENTS.md). The run's own terminal has closed the
// event stream by then, so the console states the report on the job's status and
// the browser reads it there -- these hold both halves: which run the status
// states it for, and that the read puts the console's own copy in front of the
// operator.

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(() => {
  for (const manager of managers.splice(0)) manager.shutdown();
  removeScratchDirs();
  vi.useRealTimers();
});

/**
 * A manager on the stub CLI whose child writes `stderr`, emits `events` on fd 3,
 * and exits with `exitCode`. The stub writes fd 3 before stderr, which is the
 * order the real CLI reports in: its terminal event, then whatever its teardown
 * puts on the log.
 */
function makeManager(options: {
  events: Array<unknown>;
  stderr?: string;
  exitCode?: number;
}): { manager: JobManager; dataRoot: string } {
  const dataRoot = scratchDir("teardown-root");
  const manager = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    childEnv: {
      STUB_EXIT_CODE: String(options.exitCode ?? 0),
      STUB_FD3_EVENTS: JSON.stringify(options.events),
      ...(options.stderr === undefined ? {} : { STUB_STDERR: options.stderr }),
    },
  });
  managers.push(manager);
  return { manager, dataRoot };
}

/** Run one job to its reconciled exit and return the manager and the record. */
async function runJob({
  manager,
  dataRoot,
}: ReturnType<typeof makeManager>): Promise<{
  manager: JobManager;
  record: JobRecord;
}> {
  const record = manager.getJob(
    await manager.createJob(
      openedConfigurationRun(dataRoot, validIntent(), {
        sharedFolder: scratchDir("teardown-rvz"),
      }),
    ),
  )!;
  await waitFor(() => record.terminal !== null, {
    timeoutMs: 5000,
    message: "timed out waiting for the exit",
  });
  return { manager, record };
}

/** What the status body states about the run's transport close. */
function teardownReportedBy(manager: JobManager, record: JobRecord): boolean {
  return manager.getJobView(record.id)!.transportTeardownOverran;
}

/** The warning events a finished job buffered, in order. */
function warningsOf(record: JobRecord): Array<RelayEvent> {
  return record.events
    .map((entry) => entry.event)
    .filter((event) => event.type === "warning");
}

const RESULT_EVENT = { v: 1, type: "result", resultWritten: true };

/** The line a run that failed logs for its own error. */
const RUN_ERROR =
  "[2026-09-18T00:00:00.000Z] [ERROR] [exchange] the partner never arrived\n";

/** How the stderr cause link introduces what the child wrote. */
const STDERR_CAUSE_LABEL = "the CLI wrote on stderr: ";

/** A logged line's message, without its prefix and line break. */
function loggedMessage(line: string): string {
  return line.replace(LOG_LINE_PREFIX, "").trimEnd();
}

/** The stderr cause link of a finished job's terminal event. */
function stderrLinkOf(record: JobRecord): string | undefined {
  const terminal = record.events[record.events.length - 1].event;
  return (terminal[ERROR_MESSAGE_CHAIN_FIELD] as Array<string>)[1];
}

/**
 * The CLI's teardown notice as it writes it on a file-channel run that deleted
 * nothing (`teardownCeilingNotice`, apps/cli/src/transportTeardown.ts), behind
 * the log line's own prefix. Its last sentence is the one the console reads: the
 * notice holds {@link TEARDOWN_LEFTOVER_FILES_CLAUSE} exactly when the abandoned
 * close may have left this party's protocol files behind.
 */
const TEARDOWN_NOTICE_WITH_LEFTOVERS =
  "[2026-09-18T00:00:00.000Z] [ERROR] [protocol] the transport did not " +
  "finish closing within 90s, so this run stopped waiting on it; still held " +
  "by: socket. The exchange's own outcome and exit status are unchanged, and " +
  "everything it writes is already on disk. Check the exchange directory and " +
  `${TEARDOWN_LEFTOVER_FILES_CLAUSE}; deleting them is the part of the close ` +
  "that did not finish, and passing --sweep-exchange-files to the next run " +
  "removes them before it meets the partner.\n";

/**
 * The same notice as a run with no protocol files to leave writes it -- a WebRTC
 * run, or one retaining its files as a transcript. The close overran, and the
 * operator has nothing to clear.
 */
const TEARDOWN_NOTICE_WITHOUT_LEFTOVERS =
  "[2026-09-18T00:00:00.000Z] [ERROR] [protocol] the transport did not " +
  "finish closing within 360s, so this run stopped waiting on it; still held " +
  "by: socket. The exchange's own outcome and exit status are unchanged, and " +
  "everything it writes is already on disk.\n";

describe("the job's status states what the run reported about its close", () => {
  test("a run that terminated itself and left protocol files says so", async () => {
    const { manager, record } = await runJob(
      makeManager({
        events: [RESULT_EVENT],
        stderr: TEARDOWN_NOTICE_WITH_LEFTOVERS,
      }),
    );
    expect(teardownReportedBy(manager, record)).toBe(true);
    // The run's own outcome stands: the report is housekeeping the operator acts
    // on, and a completed run that reported failed would send them to re-run an
    // exchange that already disclosed. Nothing is appended past the terminal
    // either -- the report is on the status, not on the closed stream.
    expect(record.status).toBe("succeeded");
    expect(record.terminal?.outcome).toBe("succeeded");
    expect(warningsOf(record)).toEqual([]);
    expect(record.events[record.events.length - 1].event.type).toBe("result");
  });

  test("a run that terminated itself and overran nothing says nothing", async () => {
    const { manager, record } = await runJob(
      makeManager({
        events: [RESULT_EVENT],
        stderr:
          "[2026-09-18T00:00:00.000Z] [INFO] [protocol] exchange complete\n",
      }),
    );
    expect(teardownReportedBy(manager, record)).toBe(false);
    expect(record.status).toBe("succeeded");
  });

  test("a run whose close left nothing to clear says nothing", async () => {
    // The overrun alone is not the operator's problem: the CLI holds the
    // protocol-file grammar and states the leftovers clause only for a run whose
    // close is what deletes those files.
    const { manager, record } = await runJob(
      makeManager({
        events: [RESULT_EVENT],
        stderr: TEARDOWN_NOTICE_WITHOUT_LEFTOVERS,
      }),
    );
    expect(teardownReportedBy(manager, record)).toBe(false);
    expect(record.status).toBe("succeeded");
  });

  test.each([
    ["the clause", "SSN remove any protocol files this run left there"],
    [
      "the opening and the clause",
      `the transport did not finish closing within 90s; SSN ` +
        TEARDOWN_LEFTOVER_FILES_CLAUSE,
    ],
  ])(
    "a refusal quoting a partner's value that holds %s says nothing",
    async (_holds, partnerName) => {
      const { manager, record } = await runJob(
        makeManager({
          events: [],
          exitCode: 69,
          stderr:
            "[2026-09-18T00:00:00.000Z] [ERROR] [exchange] the partner's " +
            `linkage key "${partnerName}" was refused\n`,
        }),
      );
      expect(teardownReportedBy(manager, record)).toBe(false);
    },
  );

  test("a synthesized terminal holds a notice that is the only error, and the status states it", async () => {
    const { manager, record } = await runJob(
      makeManager({
        events: [],
        exitCode: 69,
        stderr: TEARDOWN_NOTICE_WITH_LEFTOVERS,
      }),
    );
    expect(teardownReportedBy(manager, record)).toBe(true);
    expect(record.status).toBe("failed");
    expect(stderrLinkOf(record)).toBe(
      STDERR_CAUSE_LABEL + loggedMessage(TEARDOWN_NOTICE_WITH_LEFTOVERS),
    );
  });

  test("a teardown error then a later error reports the later one", async () => {
    const { manager, record } = await runJob(
      makeManager({
        events: [],
        exitCode: 69,
        stderr: TEARDOWN_NOTICE_WITH_LEFTOVERS + RUN_ERROR,
      }),
    );
    expect(teardownReportedBy(manager, record)).toBe(true);
    expect(stderrLinkOf(record)).toBe(
      STDERR_CAUSE_LABEL + loggedMessage(RUN_ERROR),
    );
  });

  test.each([
    ["naming left files", TEARDOWN_NOTICE_WITH_LEFTOVERS, true],
    ["naming none", TEARDOWN_NOTICE_WITHOUT_LEFTOVERS, false],
  ])(
    "an error then the teardown notice %s reports the error",
    async (_form, notice, filesLeft) => {
      const { manager, record } = await runJob(
        makeManager({
          events: [],
          exitCode: 69,
          stderr: RUN_ERROR + notice,
        }),
      );
      expect(teardownReportedBy(manager, record)).toBe(filesLeft);
      expect(stderrLinkOf(record)).toBe(
        STDERR_CAUSE_LABEL + loggedMessage(RUN_ERROR),
      );
    },
  );
});

/** The filedrop-transport config these folds run over; the driver only passes it
 * into the intent it posts, so its values are never validated here. */
function driverConfig(): ServerJobExchangeDriverConfig {
  return {
    transport: { channel: "filedrop" },
    side: "inviter",
    linkageTerms: validLinkageTerms(),
    sharedSecret: VALID_SHARED_SECRET,
    inputSource: { kind: "inline", csv: "ssn\n111223334\n" },
  };
}

/** The run's own terminal event when it failed rather than delivered. */
const ERROR_EVENT = {
  v: 1,
  type: "error",
  category: "exchange",
  message: "the partner never arrived",
};

/** A client whose stream is one terminal frame -- `terminal`, a result by
 * default -- and whose post-terminal read answers `final`, recording how many
 * times it was asked. */
function terminalThenStatus(
  final: FinalRunStatus | Array<FinalRunStatus>,
  terminal: unknown = RESULT_EVENT,
) {
  const answers = Array.isArray(final) ? [...final] : [final];
  const asks: Array<string> = [];
  const client: JobApiClient = {
    createJob: () => Promise.resolve({ id: "job-1", filesKept: [] }),
    openEventStream: async function* () {
      await Promise.resolve();
      yield terminal as RelayEvent;
    },
    cancelJob: () => Promise.resolve(),
    deleteJob: () => Promise.resolve(),
    fetchJobStatus: () => Promise.resolve({ kind: "live", status: "running" }),
    fetchFinalRunStatus: (jobId) => {
      asks.push(jobId);
      return Promise.resolve(
        answers.length > 1 ? answers.shift()! : answers[0],
      );
    },
  };
  return { client, asks };
}

/** A post-terminal read with nothing to offer, `overrides` applied. */
function finalStatus(overrides: Partial<FinalRunStatus> = {}): FinalRunStatus {
  return {
    record: { available: false },
    transportTeardownOverran: false,
    exitReconciled: true,
    ...overrides,
  };
}

describe("the console reads that report off the job's status", () => {
  test("a final status holding the report puts the notice in run state", async () => {
    const { client } = terminalThenStatus(
      finalStatus({ transportTeardownOverran: true }),
    );
    const warnings: Array<string | MessageWithOperatorText> = [];
    const results: Array<unknown> = [];

    await createServerJobExchangeDriver(driverConfig(), client).run({
      signal: new AbortController().signal,
      onStages: () => undefined,
      onStage: () => undefined,
      onResult: (outputs) => results.push(outputs),
      onError: () => undefined,
      onWarning: (message) => {
        warnings.push(...appendSanitizedRunWarning([], message));
      },
    });

    // The run still reports its result, and the notice arrives beside it as the
    // seat would render it.
    expect(results).toHaveLength(1);
    expect(warnings).toHaveLength(1);
    const notice = String(warnings[0]);
    expect(notice).toContain("protocol files");
    expect(notice).toContain(`"${SWEEP_CONTROL_LABEL}"`);
    // The console's own copy, not a relay of the CLI's: the flag behind the
    // control and the CLI's own sentences stay out of it.
    expect(notice).not.toContain("--sweep-exchange-files");
    expect(notice.length).toBeLessThanOrEqual(
      WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
    );
  });

  test("a final status without the report raises no notice", async () => {
    const { client, asks } = terminalThenStatus(finalStatus());
    const warnings: Array<string | MessageWithOperatorText> = [];

    await createServerJobExchangeDriver(driverConfig(), client).run({
      signal: new AbortController().signal,
      onStages: () => undefined,
      onStage: () => undefined,
      onResult: () => undefined,
      onError: () => undefined,
      onWarning: (message) => warnings.push(message),
    });

    expect(warnings).toEqual([]);
    // A reconciled exit is the whole answer, so the run asks once.
    expect(asks).toEqual(["job-1"]);
  });

  test("a run that failed is told about the files its close left too", async () => {
    // The close is abandoned whichever way the run ended, and the files it
    // would have removed outlive the failure, so the notice follows the failure
    // alert rather than being held back by it.
    const { client } = terminalThenStatus(
      finalStatus({ transportTeardownOverran: true }),
      ERROR_EVENT,
    );
    const sequence: Array<string> = [];
    const warnings: Array<string | MessageWithOperatorText> = [];

    await createServerJobExchangeDriver(driverConfig(), client).run({
      signal: new AbortController().signal,
      onStages: () => undefined,
      onStage: () => undefined,
      onResult: () => undefined,
      onError: () => sequence.push("error"),
      onWarning: (message) => {
        sequence.push("warning");
        warnings.push(message);
      },
    });

    expect(sequence).toEqual(["error", "warning"]);
    expect(String(warnings[0])).toContain("protocol files");
  });

  test("a run that failed and reported no overrun is told nothing extra", async () => {
    const { client, asks } = terminalThenStatus(finalStatus(), ERROR_EVENT);
    const warnings: Array<string | MessageWithOperatorText> = [];
    const errors: Array<unknown> = [];

    await createServerJobExchangeDriver(driverConfig(), client).run({
      signal: new AbortController().signal,
      onStages: () => undefined,
      onStage: () => undefined,
      onResult: () => undefined,
      onError: (failure) => errors.push(failure),
      onWarning: (message) => warnings.push(message),
    });

    expect(errors).toHaveLength(1);
    expect(warnings).toEqual([]);
    expect(asks).toEqual(["job-1"]);
  });

  test("a read that arrived before the exit is asked again", async () => {
    // The CLI reports its outcome before it closes the transport, so the read
    // that follows the result frame usually finds the child still closing: the
    // report exists only once the console has reconciled its exit.
    const { client, asks } = terminalThenStatus([
      finalStatus({ exitReconciled: false }),
      finalStatus({ exitReconciled: false }),
      finalStatus({ transportTeardownOverran: true }),
    ]);
    const warnings: Array<string | MessageWithOperatorText> = [];

    await raiseTeardownLeftoverFilesNotice(
      client,
      "job-1",
      finalStatus({ exitReconciled: false }),
      new AbortController().signal,
      (message) => warnings.push(message),
      () => Promise.resolve(),
    );

    expect(asks).toHaveLength(3);
    expect(warnings).toHaveLength(1);
    expect(String(warnings[0])).toContain("protocol files");
  });

  test("an abort while waiting stops the asks and says nothing", async () => {
    const controller = new AbortController();
    const { client, asks } = terminalThenStatus(
      finalStatus({ exitReconciled: false }),
    );
    const warnings: Array<string | MessageWithOperatorText> = [];

    await raiseTeardownLeftoverFilesNotice(
      client,
      "job-1",
      finalStatus({ exitReconciled: false }),
      controller.signal,
      (message) => warnings.push(message),
      () => {
        controller.abort();
        return Promise.resolve();
      },
    );

    expect(asks).toEqual([]);
    expect(warnings).toEqual([]);
  });

  test("a child that never settles is given up on, not asked forever", async () => {
    vi.useFakeTimers();
    const { client, asks } = terminalThenStatus(
      finalStatus({ exitReconciled: false }),
    );
    const warnings: Array<string | MessageWithOperatorText> = [];

    await raiseTeardownLeftoverFilesNotice(
      client,
      "job-1",
      finalStatus({ exitReconciled: false }),
      new AbortController().signal,
      (message) => warnings.push(message),
      (ms) => {
        vi.advanceTimersByTime(ms);
        return Promise.resolve();
      },
    );

    // Bounded by the budget the wait holds rather than by the child, and silent:
    // nothing was ever reported about the close.
    expect(asks.length).toBeGreaterThan(1);
    expect(asks.length).toBeLessThan(200);
    expect(warnings).toEqual([]);
  });

  test("a run with no warning sink asks nothing at all", async () => {
    const { client, asks } = terminalThenStatus(
      finalStatus({ transportTeardownOverran: true, exitReconciled: false }),
    );

    await raiseTeardownLeftoverFilesNotice(
      client,
      "job-1",
      finalStatus({ exitReconciled: false }),
      new AbortController().signal,
      undefined,
      () => Promise.resolve(),
    );

    expect(asks).toEqual([]);
  });
});
