import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, test, vi } from "vitest";

import { waitFor } from "@alcove/testkit/waitFor";

import { stringify as stringifyYaml } from "yaml";

import { formatLogPrefix } from "@alcove/untrusted-text/logger";
import { parseExchangeSpec } from "@alcove/core/config/exchangeSpec";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import { ERROR_MESSAGE_CHAIN_FIELD } from "@alcove/console-job-api/relayErrorChain";

import * as cliDriver from "@jobs/cliDriver";
import {
  ExchangeBusyError,
  JobRendezvousRetainRequiredError,
  JobRendezvousUnavailableError,
  JobSigningIdentityExposedError,
  MountedSigningIdentityMismatchError,
  OpenedConfigurationNotRunnableError,
  SftpUnavailableError,
} from "@jobs/jobErrors";
import {
  JobApiRequestError,
  createServerJobExchangeDriver,
} from "@psi/jobClient/serverJobExchangeDriver";
import {
  MAX_MOUNTED_KEY_FILE_BYTES,
  MountedKeyFileRefusedError,
} from "@jobs/mountedKeyFile";
import {
  PREVIOUS_CONFIGURATION_FILE_NAME,
  SIGNING_IDENTITY_FILE_NAME,
  TERMS_PROPOSAL_FILE_NAME,
} from "@alcove/console-job-api/intentSchemas";
import {
  SFTP_URL_DIRECTORY_REFUSAL,
  SIGNING_IDENTITY_IN_RENDEZVOUS_REFUSAL,
} from "@alcove/console-job-api/jobCreateRefusal";
import { generateJobId, writeJobFile } from "@jobs/workdir";
import { JobInputNotFoundError } from "@jobs/workInputs";
import { JobManager } from "@jobs/jobManager";
import { ZeroSetupRemoteDirectoryError } from "@jobs/intentArgv";
import { failureFor } from "@exchange/runFailure";
import { runArtifactNames } from "@alcove/console-job-api/runArtifactNames";

import { tempDataRoot, trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  STUB_CLI_PATH,
  TEST_HOST_KEY_FINGERPRINT,
  TEST_RUN_STAMP,
  VALID_SHARED_SECRET,
  awaitChildSettled,
  awaitTerminalEmitted,
  composedConnection,
  composedServer,
  validInputFileIntent,
  validIntent,
  validLinkageTerms,
  validSftpIntent,
  validWebrtcIntent,
  validZeroSetupIntent,
  validZeroSetupSftpIntent,
} from "../utils/jobFixtures";

import type { BufferedEvent, JobRecord } from "@jobs/jobManager";
import type { CliDriverHandlers, CliRunDiagnostics } from "@jobs/cliDriver";
import type {
  JobFiledropExchangeIntent,
  JobInputFileReference,
} from "@alcove/console-job-api/intentSchemas";
import type { ExchangeErrorCategory } from "@psi/exchangeLifecycle";
import type { JobApiClient } from "@psi/jobClient/serverJobExchangeDriver";
import type { RelayEvent } from "@alcove/console-job-api/relayEvent";

vi.mock("@jobs/workdir", { spy: true });

const roots: Array<string> = [];
const managers: Array<JobManager> = [];
const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();

afterEach(() => {
  for (const manager of managers.splice(0)) manager.shutdown();
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
  removeScratchDirs();
  vi.unstubAllEnvs();
  // Clear the spy call history and any per-test `*Once` overrides so a test can
  // never observe a prior test's calls (a cumulative `toHaveBeenCalled` is a
  // false-signal trap for the concurrency tests below).
  vi.restoreAllMocks();
});

/** A manager pointed at the stub CLI with shortened cancellation graces. */
function makeManager(options: {
  events?: Array<unknown>;
  raw?: string;
  exitCode?: number;
  outputFile?: string;
  stderr?: string;
  delayMs?: number;
  ignoreSigint?: boolean;
  ignoreSigterm?: boolean;
  readyFile?: string;
  cancelSigkillGraceMs?: number;
  eventBufferCap?: number;
  jobInputDir?: string;
  jobRendezvousDir?: string;
  jobRendezvousOutboundDir?: string;
  jobRendezvousProblem?: string;
  jobSecretsDir?: string;
  credentialScratchDir?: string;
  recordJson?: string;
}): JobManager {
  // The stub reads its scenario from the child environment; the driver's
  // sanitized child env drops ambient vars, so pass the config through childEnv.
  const childEnv: NodeJS.ProcessEnv = {
    STUB_FD3_EVENTS: JSON.stringify(options.events ?? []),
  };
  if (options.raw !== undefined) childEnv.STUB_FD3_RAW = options.raw;
  if (options.exitCode !== undefined)
    childEnv.STUB_EXIT_CODE = String(options.exitCode);
  if (options.outputFile !== undefined)
    childEnv.STUB_OUTPUT_FILE = options.outputFile;
  if (options.stderr !== undefined) childEnv.STUB_STDERR = options.stderr;
  if (options.recordJson !== undefined)
    childEnv.STUB_RECORD_JSON = options.recordJson;
  if (options.delayMs !== undefined)
    childEnv.STUB_DELAY_MS = String(options.delayMs);
  if (options.ignoreSigint) childEnv.STUB_IGNORE_SIGINT = "1";
  if (options.ignoreSigterm) childEnv.STUB_IGNORE_SIGTERM = "1";
  if (options.readyFile !== undefined)
    childEnv.STUB_READY_FILE = options.readyFile;

  // A filedrop job requires a configured rendezvous directory; default one so the
  // filedrop tests run, unless the case under test overrides it. Created before the
  // data root so the data root stays the last-pushed cleanup entry.
  let rendezvousDir = options.jobRendezvousDir;
  if (rendezvousDir === undefined) {
    rendezvousDir = tempDataRoot("rvz");
    roots.push(rendezvousDir);
    fs.mkdirSync(rendezvousDir, { recursive: true });
  }
  const root = tempDataRoot("mgr");
  roots.push(root);
  const manager = new JobManager({
    dataRoot: root,
    binaryPath: STUB_CLI_PATH,
    cancelSigtermGraceMs: 40,
    cancelSigkillGraceMs: options.cancelSigkillGraceMs ?? 40,
    eventBufferCap: options.eventBufferCap,
    jobInputDir: options.jobInputDir,
    jobRendezvousDir: rendezvousDir,
    jobRendezvousOutboundDir: options.jobRendezvousOutboundDir,
    jobRendezvousProblem: options.jobRendezvousProblem,
    jobSecretsDir: options.jobSecretsDir,
    credentialScratchDir: options.credentialScratchDir,
    childEnv,
  });
  managers.push(manager);
  return manager;
}

/** Author a real file-reference SFTP connection on the manager so an sftp job can
 * run, returning the credential's `@path`. The secret lives outside the data and
 * rendezvous roots, so it composes cleanly. */
function armSftpConnection(
  manager: JobManager,
  host = "sftp.example.org",
): { credentialRef: string } {
  const dir = tempDataRoot("armed-secret");
  roots.push(dir);
  fs.mkdirSync(dir, { recursive: true });
  const secretPath = path.join(dir, "password");
  fs.writeFileSync(secretPath, "s3cret\n");
  manager.authorSftpServer({
    host,
    port: 2222,
    username: "linkage",
    path: "/exchange",
    hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
    credential: { kind: "ref", ref: `@${secretPath}`, credType: "password" },
  });
  return { credentialRef: `@${secretPath}` };
}

/**
 * A manager whose spawn is stubbed to a child that reports "still running", so a
 * test can drive the terminal edge by hand -- the deterministic way to observe the
 * slot's release timing without racing a real child. The captured handlers are
 * exposed through the returned ref.
 */
function makeStubSpawnManager(): {
  manager: JobManager;
  handlersRef: { current: CliDriverHandlers | null };
} {
  const handlersRef: { current: CliDriverHandlers | null } = { current: null };
  vi.spyOn(cliDriver, "spawnExchangeJob").mockImplementation((args) => {
    handlersRef.current = args.handlers;
    return { signal: () => true, isRunning: () => true };
  });
  const root = tempDataRoot("slot-stub");
  roots.push(root);
  const manager = new JobManager({
    dataRoot: root,
    binaryPath: STUB_CLI_PATH,
    jobRendezvousDir: scratchDir("rvz"),
  });
  managers.push(manager);
  return { manager, handlersRef };
}

/** Resolve once the job has emitted its terminal event or the timeout elapses. */

/** What a hand-driven terminal delivers for a run with no stderr of its own. */
const NO_DIAGNOSTICS: CliRunDiagnostics = {
  stderrTail: null,
  transportTeardownOverran: false,
};

const RESULT_EVENT = { v: 1, type: "result", resultWritten: true };
const ERROR_EVENT = {
  v: 1,
  type: "error",
  category: "security",
  message: "key exchange authentication failed",
};

/** One line a run logs on stderr. */
function line(level: "INFO" | "WARN" | "ERROR", message: string): string {
  const method = level.toLowerCase() as "info" | "warn" | "error";
  return `${formatLogPrefix(new Date(0).toISOString(), method, "exchange")} ${message}\n`;
}

/** More progress than the console keeps of a run's stderr. */
const PROGRESS_LINES = line("INFO", "waiting for the partner").repeat(400);

describe("JobManager end-to-end via the stub CLI", () => {
  test("a successful run buffers the terminal result and marks succeeded", async ({
    signal,
  }) => {
    const manager = makeManager({ events: [RESULT_EVENT], exitCode: 0 });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    await awaitChildSettled(() => record.terminal !== null, signal);
    expect(record.status).toBe("succeeded");
    const terminal = record.events[record.events.length - 1].event;
    expect(terminal.type).toBe("result");
  });

  test("an interrupt (exit 130) maps to cancelled distinctly", async () => {
    const manager = makeManager({ exitCode: 130 });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    expect(record.status).toBe("cancelled");
    expect(record.terminal?.outcome).toBe("cancelled");
    expect(record.terminal?.exitCode).toBe(130);
  });

  test("exit 143 maps to cancelled distinctly", async () => {
    const manager = makeManager({ exitCode: 143 });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    expect(record.terminal?.exitCode).toBe(143);
    expect(record.status).toBe("cancelled");
  });

  test("another exit without a terminal event synthesizes a failure", async () => {
    // Exit 69 (transport failure) with NO fd-3 terminal event: the stream broke,
    // so the manager must synthesize a failure terminal.
    const manager = makeManager({ exitCode: 69 });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    expect(record.status).toBe("failed");
    const terminal = record.events[record.events.length - 1].event;
    expect(terminal.type).toBe("error");
    expect(String(terminal.message)).toContain("stream broke");
  });

  test("a non-zero exit with no terminal event reports the retained stderr", async () => {
    // What the CLI printed is the only account of the failure the console holds
    // when fd 3 stayed empty, so the synthesized terminal has to name it -- on a
    // cause link of its own, leaving the flat message this console's own text.
    const manager = makeManager({
      exitCode: 64,
      stderr: "no linkage key satisfied the configured terms\n",
    });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    const terminal = record.events[record.events.length - 1].event;
    expect(String(terminal.message)).toContain("stream broke");
    expect(String(terminal.message)).not.toContain("no linkage key");
    const chain = terminal[ERROR_MESSAGE_CHAIN_FIELD] as Array<string>;
    expect(chain[0]).toBe(terminal.message);
    expect(chain[1]).toBe(
      "the CLI wrote on stderr: no linkage key satisfied the " +
        "configured terms",
    );
  });

  test("a run that emitted its own terminal event repeats no stderr", async ({
    signal,
  }) => {
    // The CLI named the failure itself, so the terminal it sent stands alone:
    // appending the same text off stderr would show the operator the diagnosis
    // twice.
    const manager = makeManager({
      events: [
        {
          v: 1,
          type: "error",
          category: "exchange",
          message: "the partner aborted the exchange",
        },
      ],
      exitCode: 64,
      stderr: "the partner aborted the exchange\n",
    });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    await awaitChildSettled(() => record.terminal !== null, signal);
    const terminal = record.events[record.events.length - 1].event;
    expect(String(terminal.message)).toBe("the partner aborted the exchange");
    expect(
      record.events.every(
        (entry) => !JSON.stringify(entry.event).includes("wrote on stderr"),
      ),
    ).toBe(true);
  });

  test("a hostile stderr message crosses on its own link, its control characters replaced", async () => {
    // Its control characters bar the line break are REPLACED where the link is
    // composed, which is not an escape and so does not double at the seat that
    // renders the chain (stderrTailBudget.test.ts pins the escape count).
    const manager = makeManager({
      exitCode: 64,
      stderr: "\u001b[2J\u0007\u202eevil\r\nconfig load failed",
    });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    const terminal = record.events[record.events.length - 1].event;
    const chain = terminal[ERROR_MESSAGE_CHAIN_FIELD] as Array<string>;
    expect(chain[1]).toBe(
      "the CLI wrote on stderr: <1b>[2J<07>\u202eevil<0d>\n" +
        "config load failed",
    );
  });

  test.for([
    {
      what: "its last error, whole and with what follows it",
      after:
        line("ERROR", "the terms changed\ncaused by: a new column") +
        line("WARN", "files were left"),
      shown: "the terms changed\ncaused by: a new column\nfiles were left",
    },
    {
      what: "its last line where it logged no error, with the crash after it",
      after: line("INFO", "matching") + "FATAL ERROR: out of memory\n",
      shown: "matching\nFATAL ERROR: out of memory",
    },
  ])(
    "a run's stderr shows $what, without the log prefixes",
    async ({ after, shown }) => {
      const manager = makeManager({
        exitCode: 64,
        stderr: line("ERROR", "an early one") + PROGRESS_LINES + after,
      });
      const id = await manager.createJob(validIntent());
      const record = manager.getJob(id)!;
      await awaitTerminalEmitted(record);
      const terminal = record.events[record.events.length - 1].event;
      expect((terminal[ERROR_MESSAGE_CHAIN_FIELD] as Array<string>)[1]).toBe(
        `the CLI wrote on stderr: ${shown}`,
      );
    },
  );

  test("exit 73 beside the CLI's result terminal completes with a persistence loss", async ({
    signal,
  }) => {
    const manager = makeManager({
      events: [
        {
          v: 1,
          type: "warning",
          message: "the exchange record was not written",
        },
        RESULT_EVENT,
      ],
      exitCode: 73,
      outputFile: "a,b\n1,2\n",
    });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    await awaitChildSettled(() => record.terminal !== null, signal);
    expect(record.terminal).toEqual({
      outcome: "completedWithPersistenceLoss",
      exitCode: 73,
      signal: null,
    });
    // The exchange completed and its result file is on disk, so the artifact
    // promise stands: the loss rides the outcome, never the download gate.
    expect(record.status).toBe("succeeded");
    expect(manager.getJobView(id)?.resultAvailable).toBe(true);
    // The CLI's own warning is the prose naming what was lost, relayed as it
    // stands; the manager composes nothing over the terminal it emitted.
    expect(record.events[record.events.length - 1].event.type).toBe("result");
    expect(
      record.events.some(
        (entry) =>
          entry.event.type === "warning" &&
          String(entry.event.message).includes("exchange record"),
      ),
    ).toBe(true);
  });

  test("exit 73 beside an output error terminal keeps the loss outcome", async ({
    signal,
  }) => {
    // The one persistence loss that is the result file itself: the CLI reports it
    // as its terminal error, so there is no artifact to promise -- but the run
    // still must not be repeated.
    const manager = makeManager({
      events: [
        {
          v: 1,
          type: "error",
          category: "output",
          message: "no space left on device",
        },
      ],
      exitCode: 73,
    });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    await awaitChildSettled(() => record.terminal !== null, signal);
    expect(record.terminal?.outcome).toBe("completedWithPersistenceLoss");
    expect(record.status).toBe("failed");
    expect(manager.getJobView(id)?.resultAvailable).toBe(false);
    const terminal = record.events[record.events.length - 1].event;
    expect(terminal.category).toBe("output");
  });

  test("exit 73 without a terminal event synthesizes an output terminal", async ({
    signal,
  }) => {
    const manager = makeManager({
      exitCode: 73,
      stderr: "ENOSPC: no space left on device\n",
    });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    await awaitChildSettled(() => record.terminal !== null, signal);
    expect(record.terminal?.outcome).toBe("completedWithPersistenceLoss");
    expect(record.status).toBe("failed");
    const terminal = record.events[record.events.length - 1].event;
    expect(terminal.type).toBe("error");
    // `output`, not the retryable `exchange` every other broken stream takes:
    // that one renders a Try again control, which is the response this exit code
    // exists to prevent.
    expect(terminal.category).toBe("output");
    expect(String(terminal.message)).toContain("lost local write");
    // The do-not-repeat instruction is this console's own text at every width
    // of tail: what the CLI printed rides a cause link beside it.
    expect(String(terminal.message)).not.toContain("ENOSPC");
    expect(terminal[ERROR_MESSAGE_CHAIN_FIELD]).toEqual([
      terminal.message,
      "the CLI wrote on stderr: ENOSPC: no space left on device",
    ]);
  });

  test("an interrupt without a terminal event synthesizes a cancelled error", async () => {
    const manager = makeManager({ exitCode: 130 });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    const terminal = record.events[record.events.length - 1].event;
    expect(terminal.type).toBe("error");
    expect(terminal.cancelled).toBe(true);
  });

  test("a malformed fd-3 line degrades rather than crashing the relay", async () => {
    const manager = makeManager({
      events: [RESULT_EVENT],
      raw: "this is not json\n",
      exitCode: 0,
    });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    const degraded = record.events.some(
      (entry) => entry.event.degraded === true,
    );
    expect(degraded).toBe(true);
    expect(record.status).toBe("succeeded");
  });
});

/**
 * The alert a filedrop inviter seat composes for the run `record` holds: its
 * real event buffer replayed through the job client's driver, and the one
 * failure the driver raises handed to the seat's classifier. A reworded
 * synthesized message is therefore re-composed here rather than asserted
 * against a copy of itself.
 */
async function alertForRelayedRun(
  id: string,
  record: JobRecord,
): Promise<ReturnType<typeof failureFor>> {
  const relayed = record.events.map((entry) => entry.event);
  const client: JobApiClient = {
    createJob: () => Promise.resolve({ id, filesKept: [] }),
    openEventStream: async function* (): AsyncIterable<RelayEvent> {
      for (const event of relayed) {
        await Promise.resolve();
        yield event;
      }
    },
    cancelJob: () => Promise.resolve(),
    deleteJob: () => Promise.resolve(),
    fetchJobStatus: () => Promise.resolve({ kind: "live", status: "failed" }),
    fetchFinalRunStatus: () =>
      Promise.resolve({
        record: { available: false },
        transportTeardownOverran: false,
        exitReconciled: true,
      }),
  };
  const failures: Array<{
    category: ExchangeErrorCategory;
    error: unknown;
  }> = [];
  await createServerJobExchangeDriver(
    {
      transport: { channel: "filedrop" },
      side: "inviter",
      linkageTerms: validLinkageTerms(),
      sharedSecret: VALID_SHARED_SECRET,
      inputSource: { kind: "inline", csv: "ssn\n111223333\n" },
    },
    client,
  ).run({
    signal: new AbortController().signal,
    onStages: () => undefined,
    onStage: () => undefined,
    onResult: () => undefined,
    onError: (failure) => failures.push(failure),
  });
  expect(failures).toHaveLength(1);
  return failureFor(failures[0].category, failures[0].error);
}

describe("a synthesized persistence-loss terminal reaches the operator's alert", () => {
  test("the composed alert claims no artifact its own cause cannot confirm", async () => {
    // End to end across the three layers that compose this alert: the manager
    // synthesizes the terminal (exit 73, no terminal event), the driver maps that
    // relay frame onto a lifecycle category and message, and the seat composes the
    // operator-facing copy from the pair. The manager's real event buffer is what
    // is replayed, so a reworded synthesized message is re-composed here rather
    // than asserted against a copy of itself.
    const manager = makeManager({ exitCode: 73 });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);

    const alert = await alertForRelayedRun(id, record);
    expect(alert.category).toBe("output");
    expect(alert.title).toBe("Results unavailable");
    // The alert leads with the do-not-repeat instruction, and the console's own
    // cause stands under its own label beside it. The lead must not name an
    // artifact that cause immediately says cannot be confirmed -- the two are
    // read together however they are separated.
    expect(alert.message).toContain("do not run this exchange again");
    expect(alert.message).toContain("a local write failed.");
    expect(alert.reportedCause).toContain(
      "cannot confirm which files reached disk",
    );
    expect(alert.message).not.toContain("generating the results file");
    expect(alert.reportedCause).not.toContain("generating the results file");
  });
});

describe("a run that exits with no terminal event, by the CLI's exit-code table", () => {
  test("exit 70 (EX_SOFTWARE, docs/CLI.md Exit codes) is an internal fault whose alert withholds Try again", async ({
    signal,
  }) => {
    const manager = makeManager({
      exitCode: 70,
      stderr: "a check on the run's own state failed\n",
    });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    await awaitChildSettled(() => record.terminal !== null, signal);
    expect(record.status).toBe("failed");

    const terminal = record.events[record.events.length - 1].event;
    expect(terminal.type).toBe("error");
    expect(terminal.category).toBe("exchange");
    expect(terminal.internalFault).toBe(true);
    expect(terminal.recoveryHint).toBe(true);
    expect(terminal[ERROR_MESSAGE_CHAIN_FIELD]).toEqual([
      terminal.message,
      "the CLI wrote on stderr: a check on the run's own state failed",
    ]);

    const alert = await alertForRelayedRun(id, record);
    expect(alert.category).toBe("exchange");
    expect(alert.retry).toBe("withheld");
    expect(alert.message).not.toContain("temporary connection problem");
    expect(alert.reportedCause).toContain(
      "stopped on a fault in Alcove itself before reporting it",
    );
    expect(alert.reportedCause).toContain(
      "report the fault with what the CLI wrote on stderr, below",
    );
    expect(alert.reportedCause).toContain("a check on the run's own state");
  });

  test("exit 70 from a run that wrote nothing to stderr names no report below", async () => {
    const manager = makeManager({ exitCode: 70 });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    const terminal = record.events[record.events.length - 1].event;
    expect(terminal.internalFault).toBe(true);
    expect(terminal[ERROR_MESSAGE_CHAIN_FIELD]).toBeUndefined();
    expect(String(terminal.message)).toMatch(
      /report the fault with this message$/,
    );
  });

  test("exit 70 from a run that captured a diagnostic log names that log", async () => {
    const { manager, handlersRef } = makeStubSpawnManager();
    const id = await manager.createJob(validIntent({ diagnosticRun: true }));
    const record = manager.getJob(id)!;
    fs.writeFileSync(record.logPath!, "debug lines\n");
    handlersRef.current!.onTerminal(
      { outcome: "failed", exitCode: 70, signal: null },
      NO_DIAGNOSTICS,
    );
    const terminal = record.events[record.events.length - 1].event;
    expect(terminal.internalFault).toBe(true);
    expect(String(terminal.message)).toMatch(
      /report the fault with the run log this page offers to download$/,
    );
  });

  test("exit 69 (EX_UNAVAILABLE, docs/CLI.md Exit codes) is a broken stream whose alert offers Try again", async ({
    signal,
  }) => {
    const manager = makeManager({
      exitCode: 69,
      stderr: "the connection to the server was reset\n",
    });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    await awaitChildSettled(() => record.terminal !== null, signal);
    expect(record.status).toBe("failed");

    const terminal = record.events[record.events.length - 1].event;
    expect(terminal.category).toBe("exchange");
    expect(terminal).not.toHaveProperty("internalFault");
    expect(terminal).not.toHaveProperty("recoveryHint");

    const alert = await alertForRelayedRun(id, record);
    expect(alert.category).toBe("exchange");
    expect(alert.retry).toBe("offered");
  });
});

describe("SSE replay", () => {
  test("replays the full history from zero with monotonic ids", async () => {
    const manager = makeManager({
      events: [{ v: 1, type: "stage", id: "s1", label: "one" }, RESULT_EVENT],
      exitCode: 0,
    });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    const { replay } = manager.subscribe(record, 0, () => undefined);
    expect(replay.map((entry) => entry.id)).toEqual([1, 2]);
    expect(replay[replay.length - 1].event.type).toBe("result");
  });

  test("resumes from a Last-Event-ID offset", async () => {
    const manager = makeManager({
      events: [
        { v: 1, type: "stage", id: "s1", label: "one" },
        { v: 1, type: "stage", id: "s2", label: "two" },
        RESULT_EVENT,
      ],
      exitCode: 0,
    });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    const { replay } = manager.subscribe(record, 1, () => undefined);
    expect(replay.map((entry) => entry.id)).toEqual([2, 3]);
  });

  test("a live subscriber receives events appended after subscribe", async () => {
    const manager = makeManager({ events: [RESULT_EVENT], delayMs: 60 });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    const seen: Array<BufferedEvent> = [];
    manager.subscribe(record, 0, (entry) => seen.push(entry));
    await awaitTerminalEmitted(record);
    expect(seen.some((entry) => entry.event.type === "result")).toBe(true);
  });

  test("a throwing listener is dropped and never breaks the relay", async () => {
    // Drive the append path directly so a listener whose enqueue throws (a
    // controller in an unexpected state) is isolated: it is unsubscribed, the
    // append does not throw, and every other subscriber still receives events.
    let handlers!: CliDriverHandlers;
    const spy = vi
      .spyOn(cliDriver, "spawnExchangeJob")
      .mockImplementation((args) => {
        handlers = args.handlers;
        return { signal: () => true, isRunning: () => true };
      });

    const root = tempDataRoot("throwing-listener");
    roots.push(root);
    const manager = new JobManager({
      dataRoot: root,
      binaryPath: STUB_CLI_PATH,
      jobRendezvousDir: scratchDir("rvz"),
    });
    managers.push(manager);

    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    const healthy: Array<BufferedEvent> = [];
    manager.subscribe(record, 0, () => {
      throw new Error("enqueue on a closed controller");
    });
    manager.subscribe(record, 0, (entry) => healthy.push(entry));

    expect(() =>
      handlers.onEvent({ v: 1, type: "stage", id: "s1", label: "one" }),
    ).not.toThrow();
    expect(record.listeners.size).toBe(1);
    handlers.onEvent({ v: 1, type: "stage", id: "s2", label: "two" });
    expect(healthy.map((entry) => entry.id)).toEqual([1, 2]);

    spy.mockRestore();
  });
});

describe("event cap fails the job", () => {
  test("overflow synthesizes a failure terminal rather than dropping events", async () => {
    const events = Array.from({ length: 5 }, (_, i) => ({
      v: 1,
      type: "stage",
      id: `s${i}`,
      label: `stage ${i}`,
    }));
    // Cap below the emitted count so the buffer overflows before the terminal.
    const manager = makeManager({ events, exitCode: 0, eventBufferCap: 3 });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    expect(record.status).toBe("failed");
    const terminal = record.events[record.events.length - 1].event;
    expect(terminal.type).toBe("error");
    expect(String(terminal.message)).toContain("buffer cap");
  });

  test("a clean child exit after overflow does not revert the failed status", async () => {
    // The overflow fails the job and signals SIGKILL, but the exit reconciliation
    // races that kill: if the child's own exit-0 close is observed first, the
    // succeeded outcome must not overwrite the failed status the overflow set. The
    // spawn is stubbed so both edges fire in the losing order with no timing luck.
    let handlers!: CliDriverHandlers;
    const spy = vi
      .spyOn(cliDriver, "spawnExchangeJob")
      .mockImplementation((args) => {
        handlers = args.handlers;
        return { signal: () => true, isRunning: () => true };
      });

    const root = tempDataRoot("overflow-exit-race");
    roots.push(root);
    const manager = new JobManager({
      dataRoot: root,
      binaryPath: STUB_CLI_PATH,
      eventBufferCap: 3,
      jobRendezvousDir: scratchDir("rvz"),
    });
    managers.push(manager);

    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    for (let i = 0; i < 5; i++)
      handlers.onEvent({
        v: 1,
        type: "stage",
        id: `s${i}`,
        label: `stage ${i}`,
      });
    expect(record.status).toBe("failed");

    handlers.onTerminal(
      { outcome: "succeeded", exitCode: 0, signal: null },
      NO_DIAGNOSTICS,
    );
    expect(record.status).toBe("failed");
    const terminal = record.events[record.events.length - 1].event;
    expect(terminal.type).toBe("error");
    expect(String(terminal.message)).toContain("buffer cap");

    spy.mockRestore();
  });
});

describe("progress in the event buffer", () => {
  async function startedJob(
    eventBufferCap?: number,
  ): Promise<{ record: JobRecord; manager: JobManager; emit: EmitEvent }> {
    let handlers!: CliDriverHandlers;
    vi.spyOn(cliDriver, "spawnExchangeJob").mockImplementation((args) => {
      handlers = args.handlers;
      return { signal: () => true, isRunning: () => true };
    });
    const root = tempDataRoot("partner-progress");
    roots.push(root);
    const manager = new JobManager({
      dataRoot: root,
      binaryPath: STUB_CLI_PATH,
      eventBufferCap,
      jobRendezvousDir: scratchDir("rvz"),
    });
    managers.push(manager);
    const id = await manager.createJob(validIntent());
    return {
      record: manager.getJob(id)!,
      manager,
      emit: (event) => handlers.onEvent({ v: 1, ...event }),
    };
  }
  type EmitEvent = (event: {
    type: RelayEvent["type"];
    [key: string]: unknown;
  }) => void;
  const stage = (n: number) => ({
    type: "stage" as const,
    id: `s${n}`,
    label: `stage ${n}`,
  });

  test("many progress events leave only the latest in the buffer", async () => {
    const { record, emit } = await startedJob();
    for (let percent = 1; percent <= 50; percent++)
      emit({ type: "partnerProgress", percent });
    emit({ type: "partnerProgress" });
    emit({ type: "partnerProgress", percent: 60 });

    const progress = record.events.filter(
      (entry) => entry.event.type === "partnerProgress",
    );
    expect(progress).toHaveLength(1);
    expect(progress[0].event.percent).toBe(60);
    expect(record.status).toBe("running");
  });

  test("only the latest of this party's own progress is kept, apart from the partner's", async () => {
    const { record, emit } = await startedJob();
    emit({ type: "partnerProgress", percent: 10 });
    for (let minutesLeft = 50; minutesLeft >= 1; minutesLeft--)
      emit({ type: "ownProgress", step: "first", minutesLeft });
    emit({ type: "partnerProgress", percent: 20 });

    expect(record.events.map((entry) => entry.event)).toEqual([
      { v: 1, type: "ownProgress", step: "first", minutesLeft: 1 },
      { v: 1, type: "partnerProgress", percent: 20 },
    ]);

    emit({ type: "ownProgress" });
    expect(record.events.map((entry) => entry.event)).toEqual([
      { v: 1, type: "partnerProgress", percent: 20 },
      { v: 1, type: "ownProgress" },
    ]);
  });

  test("a replaying reader sees the latest figure", async () => {
    const { record, manager, emit } = await startedJob();
    emit({ type: "partnerProgress", percent: 10 });
    emit(stage(1));
    emit({ type: "partnerProgress", percent: 90 });

    const { replay } = manager.subscribe(record, 0, () => undefined);
    expect(
      replay.map((entry) => [entry.event.type, entry.event.percent]),
    ).toEqual([
      ["stage", undefined],
      ["partnerProgress", 90],
    ]);
  });

  test("other events still count toward the cap", async () => {
    const { record, emit } = await startedJob(3);
    emit({ type: "partnerProgress", percent: 1 });
    emit({ type: "partnerProgress", percent: 2 });
    emit(stage(1));
    emit(stage(2));
    expect(record.status).toBe("running");
    emit({ type: "partnerProgress", percent: 3 });
    expect(record.status).toBe("running");
    emit(stage(3));

    expect(record.status).toBe("failed");
    const terminal = record.events[record.events.length - 1].event;
    expect(String(terminal.message)).toContain("buffer cap");
  });

  test("a reader past an older figure gets later events and the new figure once", async () => {
    const { record, manager, emit } = await startedJob();
    emit(stage(1));
    emit({ type: "partnerProgress", percent: 10 });
    const progressId = record.events[1].id;
    emit(stage(2));
    emit({ type: "partnerProgress", percent: 20 });
    emit(stage(3));

    const { replay } = manager.subscribe(record, progressId, () => undefined);
    expect(
      replay.map((entry) => [entry.event.type, entry.event.percent]),
    ).toEqual([
      ["stage", undefined],
      ["partnerProgress", 20],
      ["stage", undefined],
    ]);
    const ids = record.events.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    expect(replay.every((entry) => entry.id > progressId)).toBe(true);
  });

  test("a live listener receives each progress event under a new id", async () => {
    const { record, manager, emit } = await startedJob();
    const seen: Array<BufferedEvent> = [];
    manager.subscribe(record, 0, (entry) => seen.push(entry));
    emit({ type: "partnerProgress", percent: 10 });
    emit({ type: "partnerProgress", percent: 20 });

    expect(seen.map((entry) => entry.id)).toEqual([1, 2]);
    expect(record.events.map((entry) => entry.id)).toEqual([2]);
  });
});

describe("cancellation and deletion", () => {
  test("cancelling a running job drives it to a cancelled terminal", async () => {
    const manager = makeManager({ delayMs: 5000 });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    // Let the child come up, then cancel.
    await new Promise((resolve) => setTimeout(resolve, 50));
    manager.cancelJob(record);
    await awaitTerminalEmitted(record);
    expect(record.status).toBe("cancelled");
  });

  test("SIGINT-ignoring child escalates to SIGTERM", async () => {
    // Wait for the child to report its handlers installed, not for a fixed
    // interval: SIGINT delivered before registration takes the default action and
    // kills the child outright, so the escalation under test never happens and the
    // terminal holds no exit code at all.
    const readyFile = path.join(tempDataRoot("sigint-ready"), "ready");
    fs.mkdirSync(path.dirname(readyFile), { recursive: true });
    roots.push(path.dirname(readyFile));
    // A SIGKILL grace far above the child's SIGTERM exit, so a loaded host
    // cannot turn the escalation under test into a kill.
    const manager = makeManager({
      delayMs: 5000,
      ignoreSigint: true,
      readyFile,
      cancelSigkillGraceMs: 4000,
    });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await waitFor(() => fs.existsSync(readyFile));
    manager.cancelJob(record);
    await awaitTerminalEmitted(record);
    expect(record.status).toBe("cancelled");
    expect(record.terminal?.exitCode).toBe(143);
  });

  /** Cancel a stub run once its signal handlers are installed, and return the
   * run after its exit is reconciled. The stub ignores the first two signals
   * unless `options` says otherwise. */
  async function cancelledRun(options: Parameters<typeof makeManager>[0]) {
    const readyDir = tempDataRoot("cancel-ready");
    fs.mkdirSync(readyDir, { recursive: true });
    roots.push(readyDir);
    const readyFile = path.join(readyDir, "ready");
    const manager = makeManager({
      delayMs: 5000,
      ignoreSigint: true,
      ignoreSigterm: true,
      readyFile,
      ...options,
    });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await waitFor(() => fs.existsSync(readyFile));
    manager.cancelJob(record);
    await waitFor(() => record.terminal !== null);
    return {
      id,
      record,
      last: record.events[record.events.length - 1].event,
    };
  }
  // Long enough that the child ends by itself before the console kills it.
  const endsByItself = { delayMs: 200, cancelSigkillGraceMs: 4000 };

  test("a cancelled run that has to be killed is cancelled", async () => {
    const { id, record, last } = await cancelledRun({});
    expect(record.status).toBe("cancelled");
    expect(record.terminal).toEqual({
      outcome: "cancelled",
      exitCode: null,
      signal: "SIGKILL",
    });
    expect(last).toMatchObject({
      type: "error",
      cancelled: true,
      message: "run cancelled (SIGKILL)",
    });

    const alert = await alertForRelayedRun(id, record);
    expect(alert.title).toBe("Exchange cancelled");
    expect(alert.retry).toBe("offered");
    expect(alert.reportedCause).toBeUndefined();
    expect(alert.message).not.toContain("connection");
  });

  test.each([134, 70, 69])(
    "a cancelled run that ends with exit %s is cancelled",
    async (exitCode) => {
      const { record, last } = await cancelledRun({
        ...endsByItself,
        exitCode,
        stderr: "Aborted\n",
      });
      expect(record.status).toBe("cancelled");
      expect(record.terminal).toEqual({
        outcome: "cancelled",
        exitCode,
        signal: null,
      });
      expect(last).toMatchObject({
        type: "error",
        cancelled: true,
        message: `run cancelled (exit ${exitCode})`,
      });
      expect(last.internalFault).toBeUndefined();
    },
  );

  test("a run that finished before the cancel reached it shows its result", async () => {
    const reported = await cancelledRun({ events: [RESULT_EVENT] });
    expect(reported.record.status).toBe("succeeded");
    expect(reported.last.type).toBe("result");

    const exitedOnly = await cancelledRun({ ...endsByItself, exitCode: 0 });
    expect(exitedOnly.record.status).toBe("succeeded");
    expect(exitedOnly.last.type).toBe("result");
  });

  test("a run that failed before the cancel reached it shows its own failure", async () => {
    const { record, last } = await cancelledRun({
      ...endsByItself,
      events: [ERROR_EVENT],
      exitCode: 69,
    });
    expect(record.status).toBe("failed");
    expect(record.terminal?.outcome).toBe("failed");
    expect(last.cancelled).toBeUndefined();
  });

  test("a cancelled run that lost a local write says so", async () => {
    const { record, last } = await cancelledRun({
      ...endsByItself,
      exitCode: 73,
    });
    expect(record.terminal?.outcome).toBe("completedWithPersistenceLoss");
    expect(record.status).toBe("failed");
    expect(last.category).toBe("output");
    expect(last.cancelled).toBeUndefined();
  });

  test("the same exit with no cancel asked for is a failure", async () => {
    const manager = makeManager({ exitCode: 134 });
    const record = manager.getJob(await manager.createJob(validIntent()))!;
    await waitFor(() => record.terminal !== null);
    expect(record.status).toBe("failed");
    expect(record.terminal?.outcome).toBe("failed");
  });

  test("delete removes the record and the workdir", async () => {
    const manager = makeManager({ events: [RESULT_EVENT], exitCode: 0 });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    const workdir = record.workdir;
    expect(fs.existsSync(workdir)).toBe(true);
    expect(await manager.deleteJob(id)).toBe(true);
    expect(manager.getJob(id)).toBeUndefined();
    expect(fs.existsSync(workdir)).toBe(false);
  });

  test("a result file is written into the workdir and status is succeeded", async () => {
    const manager = makeManager({
      events: [RESULT_EVENT],
      exitCode: 0,
      outputFile: "id1,id2\n1,2\n",
    });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    expect(record.status).toBe("succeeded");
    const outputPath = manager.getJobView(id)!.outputPath!;
    expect(path.dirname(outputPath)).toBe(record.workdir);
    expect(path.basename(outputPath)).toMatch(/^alcove-results-.+\.csv$/);
    expect(fs.readFileSync(outputPath, "utf8")).toContain("id1,id2");
  });
});

test("the security error terminal is classified and closes the stream", async () => {
  const manager = makeManager({ events: [ERROR_EVENT], exitCode: 69 });
  const id = await manager.createJob(validIntent());
  const record = manager.getJob(id)!;
  await awaitTerminalEmitted(record);
  const terminal = record.events[record.events.length - 1].event;
  expect(terminal.type).toBe("error");
  expect(terminal.category).toBe("security");
  expect(record.status).toBe("failed");
});

describe("createJob failure cleanup", () => {
  test("a failed workdir write removes the directory, rethrows, and frees the slot", async () => {
    const manager = makeManager({ events: [RESULT_EVENT], exitCode: 0 });
    const root = roots[roots.length - 1];
    vi.mocked(writeJobFile).mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    await expect(manager.createJob(validIntent())).rejects.toThrow("disk full");
    expect(fs.readdirSync(root)).toEqual([]);
    // The slot did not leak: a fresh job is immediately acceptable and runs.
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    expect(record.status).toBe("succeeded");
  });

  test("a failed sftp job write frees the slot with the workdir", async () => {
    const manager = makeManager({
      events: [RESULT_EVENT],
      exitCode: 0,
    });
    const root = roots[roots.length - 1];
    armSftpConnection(manager);
    vi.mocked(writeJobFile).mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    await expect(manager.createJob(validSftpIntent())).rejects.toThrow(
      "disk full",
    );
    expect(fs.readdirSync(root)).toEqual([]);
    // The slot did not leak: a subsequent job is accepted and runs.
    const id = await manager.createJob(validSftpIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    expect(record.status).toBe("succeeded");
  });
});

/** Write a fresh work-input directory holding one CSV and return the directory plus
 * the reference a client would submit -- its opaque name. The CLI reads the mounted
 * file in place, so no size/mtime snapshot travels. */
function writeInputDir(
  label: string,
  content = "ssn,last_name,date_of_birth\n111223333,smith,1990-01-01\n",
  name = "input.csv",
): { dir: string; ref: JobInputFileReference } {
  const dir = tempDataRoot(label);
  roots.push(dir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), content);
  return { dir, ref: { name } };
}

describe("mounted work input read in place at create", () => {
  test("points the CLI at the mounted file and writes no input.csv into the workdir", async () => {
    const content = "ssn,last_name,date_of_birth\n555667777,jones,1975-06-02\n";
    const { dir, ref } = writeInputDir("inplace", content, "clients.csv");
    const captured: Array<{ inputPath: string; workdir: string }> = [];
    const spy = vi
      .spyOn(cliDriver, "spawnExchangeJob")
      .mockImplementation((args) => {
        captured.push({ inputPath: args.inputPath, workdir: args.workdir });
        return { signal: () => true, isRunning: () => true };
      });

    const inlineId = await manager0(dir).createJob(validIntent());
    const managerB = manager0(dir);
    const fileId = await managerB.createJob(validInputFileIntent(ref));

    const inline = captured.find((c) => c.workdir.endsWith(inlineId))!;
    const mounted = captured.find((c) => c.workdir.endsWith(fileId))!;
    // An inline job writes and reads input.csv in its own workdir; a mounted job
    // reads the operator's file in place, so the CLI's input path IS the mounted
    // file and nothing is copied into the job workdir.
    expect(inline.inputPath).toBe(path.join(inline.workdir, "input.csv"));
    expect(mounted.inputPath).toBe(path.join(dir, "clients.csv"));
    expect(fs.existsSync(path.join(mounted.workdir, "input.csv"))).toBe(false);

    spy.mockRestore();
  });

  function manager0(dir: string): JobManager {
    return makeManager({ jobInputDir: dir });
  }

  test("a valid mounted inputFile runs to a succeeded terminal", async () => {
    const { dir, ref } = writeInputDir("run");
    const manager = makeManager({
      events: [RESULT_EVENT],
      exitCode: 0,
      jobInputDir: dir,
    });
    const id = await manager.createJob(validInputFileIntent(ref));
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    expect(record.status).toBe("succeeded");
  });

  test("an unknown/vanished name is JobInputNotFoundError and leaves no workdir", async () => {
    const { dir } = writeInputDir("vanished");
    const manager = makeManager({ jobInputDir: dir });
    const root = roots[roots.length - 1]; // makeManager pushes the data root last
    await expect(
      manager.createJob(validInputFileIntent({ name: "absent.csv" })),
    ).rejects.toBeInstanceOf(JobInputNotFoundError);
    expect(fs.existsSync(root)).toBe(false);
  });

  test("an inputFile intent with no directory configured is JobInputNotFoundError", async () => {
    const rvz = tempDataRoot("rvz-only");
    roots.push(rvz);
    fs.mkdirSync(rvz, { recursive: true });
    const manager = makeManager({ jobRendezvousDir: rvz });
    await expect(
      manager.createJob(validInputFileIntent()),
    ).rejects.toBeInstanceOf(JobInputNotFoundError);
  });

  test.each([TERMS_PROPOSAL_FILE_NAME, PREVIOUS_CONFIGURATION_FILE_NAME])(
    "a console-written %s is refused as the input and starts no child",
    async (consoleWrittenName) => {
      const { dir, ref } = writeInputDir("console-written");
      fs.writeFileSync(
        path.join(dir, consoleWrittenName),
        "ssn,last_name,date_of_birth\n111223333,smith,1990-01-01\n",
      );
      const spawned: Array<string> = [];
      const spy = vi
        .spyOn(cliDriver, "spawnExchangeJob")
        .mockImplementation((args) => {
          spawned.push(args.inputPath);
          return { signal: () => true, isRunning: () => true };
        });
      const manager = makeManager({ jobInputDir: dir });

      await expect(
        manager.createJob(validInputFileIntent({ name: consoleWrittenName })),
      ).rejects.toBeInstanceOf(JobInputNotFoundError);
      expect(spawned).toEqual([]);

      await manager.createJob(validInputFileIntent(ref));
      expect(spawned).toEqual([path.join(dir, ref.name)]);
      spy.mockRestore();
    },
  );
});

describe("sftp server resolution", () => {
  test("an absent server rejects every sftp intent and creates NO workdir", async () => {
    const manager = makeManager({});
    const root = roots[roots.length - 1];
    await expect(manager.createJob(validSftpIntent())).rejects.toThrow(
      SftpUnavailableError,
    );
    // The server resolves BEFORE the slot is claimed and BEFORE createWorkdir:
    // nothing touched the disk, not even the data root.
    expect(fs.existsSync(root)).toBe(false);
  });

  test("an sftp job completes end-to-end and writes an sftp config", async () => {
    const manager = makeManager({
      events: [RESULT_EVENT],
      exitCode: 0,
    });
    const { credentialRef } = armSftpConnection(manager);
    const id = await manager.createJob(validSftpIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    expect(record.status).toBe("succeeded");
    const configYaml = fs.readFileSync(`${record.workdir}/alcove.yaml`, "utf8");
    const server = composedServer(configYaml);
    expect(configYaml).toContain("channel: sftp");
    expect(server.host).toBe("sftp.example.org");
    // The authored connection's @path credential reference lands verbatim; no
    // secret byte reaches the composed config.
    expect(server.password).toBe(credentialRef);
    expect(configYaml).not.toContain("s3cret");
  });

  test("filedrop jobs are unaffected by an absent sftp server", async () => {
    const manager = makeManager({ events: [RESULT_EVENT], exitCode: 0 });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    expect(record.status).toBe("succeeded");
  });
});

describe("the in-app authored sftp connection", () => {
  /** A secret file outside any data/rendezvous root, plus an authoring body that
   * references it. */
  function authoredBody(host = "authored.partner.example") {
    const dir = tempDataRoot("secrets");
    roots.push(dir);
    fs.mkdirSync(dir, { recursive: true });
    const secretPath = path.join(dir, "password");
    fs.writeFileSync(secretPath, "s3cret\n");
    return {
      host,
      port: 2022,
      path: "/drop",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "ref", ref: `@${secretPath}`, credType: "password" },
    };
  }

  test("authoring holds the connection and projects it credential-free", () => {
    const manager = makeManager({});
    expect(manager.sftpProjection()).toBeNull();
    const projection = manager.authorSftpServer(authoredBody());
    expect(projection).toEqual({
      host: "authored.partner.example",
      port: 2022,
      path: "/drop",
      // The authored secret lives outside the data root, so no warning.
      credentialWarnings: [],
    });
    expect(manager.sftpProjection()).toEqual(projection);
  });

  test.each([
    [
      "a dot-segment directory",
      { path: "/exchange/../in" },
      SFTP_URL_DIRECTORY_REFUSAL,
      ZeroSetupRemoteDirectoryError,
    ],
    [
      "the root directory",
      { path: "/" },
      SFTP_URL_DIRECTORY_REFUSAL,
      ZeroSetupRemoteDirectoryError,
    ],
    [
      "a split pair whose inbound half has a dot segment",
      { path: undefined, inboundPath: "./in", outboundPath: "/out" },
      SFTP_URL_DIRECTORY_REFUSAL,
      ZeroSetupRemoteDirectoryError,
    ],
  ])(
    "%s: the projection names the refusal quick-exchange job create raises",
    async (_label, overrides, reason, refusalError) => {
      const manager = makeManager({});
      manager.authorSftpServer({ ...authoredBody(), ...overrides });
      expect(manager.sftpProjection()?.zeroSetupRefusal).toBe(reason);
      await expect(
        manager.createJob(validZeroSetupSftpIntent()),
      ).rejects.toThrow(refusalError);
    },
  );

  test("a credential inside the data root raises a non-blocking warning", () => {
    const manager = makeManager({});
    const dataRoot = roots[roots.length - 1];
    fs.mkdirSync(dataRoot, { recursive: true });
    const secretPath = path.join(dataRoot, "password");
    fs.writeFileSync(secretPath, "s3cret\n");
    const projection = manager.authorSftpServer({
      host: "authored.partner.example",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "ref", ref: `@${secretPath}`, credType: "password" },
    });
    // Authored (not rejected), holding a warning that persists to a later
    // projection (a console reload) and clears with the connection.
    expect(projection.credentialWarnings).toHaveLength(1);
    expect(projection.credentialWarnings?.[0]).toContain("inside your folder");
    expect(manager.sftpProjection()?.credentialWarnings).toHaveLength(1);
    manager.clearAuthoredSftpServer();
    expect(manager.sftpProjection()).toBeNull();
  });

  test("an sftp job composes the authored connection into its config", async () => {
    const manager = makeManager({ events: [RESULT_EVENT], exitCode: 0 });
    const dir = tempDataRoot("secrets-compose");
    roots.push(dir);
    fs.mkdirSync(dir, { recursive: true });
    const secretPath = path.join(dir, "password");
    fs.writeFileSync(secretPath, "s3cret\n");
    manager.authorSftpServer({
      host: "authored.partner.example",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "ref", ref: `@${secretPath}`, credType: "password" },
    });
    const id = await manager.createJob(validSftpIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    expect(record.status).toBe("succeeded");
    const configYaml = fs.readFileSync(`${record.workdir}/alcove.yaml`, "utf8");
    const server = composedServer(configYaml);
    expect(configYaml).toContain("channel: sftp");
    expect(server.host).toBe("authored.partner.example");
    expect(server.password).toBe(`@${secretPath}`);
    expect(configYaml).not.toContain("s3cret");
  });

  test("a split-directory connection reaches the run's config as the pair", async () => {
    const manager = makeManager({ events: [RESULT_EVENT], exitCode: 0 });
    const dir = tempDataRoot("secrets-split");
    roots.push(dir);
    fs.mkdirSync(dir, { recursive: true });
    const secretPath = path.join(dir, "password");
    fs.writeFileSync(secretPath, "s3cret\n");
    const projection = manager.authorSftpServer({
      host: "authored.partner.example",
      inboundPath: "/exchange/in",
      outboundPath: "/exchange/out",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "ref", ref: `@${secretPath}`, credType: "password" },
    });
    // The projection the console reads back names both halves and no shared path.
    expect(projection.inboundPath).toBe("/exchange/in");
    expect(projection.outboundPath).toBe("/exchange/out");
    expect(projection.path).toBeUndefined();

    const id = await manager.createJob(
      validSftpIntent({
        options: {
          retainFiles: true,
          timestampInFilename: true,
          locklessRendezvous: true,
        },
      }),
    );
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    expect(record.status).toBe("succeeded");
    const server = composedServer(
      fs.readFileSync(`${record.workdir}/alcove.yaml`, "utf8"),
    );
    expect(server.inbound_path).toBe("/exchange/in");
    expect(server.outbound_path).toBe("/exchange/out");
    expect(server.path).toBeUndefined();
  });

  test("a split-directory connection refuses a job created without retain mode", async () => {
    const manager = makeManager({});
    const dir = tempDataRoot("secrets-split-delete");
    roots.push(dir);
    fs.mkdirSync(dir, { recursive: true });
    const secretPath = path.join(dir, "password");
    fs.writeFileSync(secretPath, "s3cret\n");
    manager.authorSftpServer({
      host: "authored.partner.example",
      inboundPath: "/exchange/in",
      outboundPath: "/exchange/out",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "ref", ref: `@${secretPath}`, credType: "password" },
    });
    await expect(manager.createJob(validSftpIntent())).rejects.toThrow();
  });

  test("authoring resolves a mountRef against the manager's secrets mount", () => {
    const secretsDir = tempDataRoot("author-secrets");
    roots.push(secretsDir);
    fs.mkdirSync(secretsDir, { recursive: true });
    fs.writeFileSync(path.join(secretsDir, "partner-password"), "s3cret\n");
    const manager = makeManager({ jobSecretsDir: secretsDir });
    const projection = manager.authorSftpServer({
      host: "authored.partner.example",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: {
        kind: "mountRef",
        mount: "secrets",
        subPath: ["partner-password"],
        credType: "password",
      },
    });
    expect(projection).toEqual({
      host: "authored.partner.example",
      credentialWarnings: [],
    });
    expect(manager.sftpProjection()).toEqual(projection);
  });

  test("a mountRef with no secrets mount configured is refused", () => {
    const manager = makeManager({});
    expect(() =>
      manager.authorSftpServer({
        host: "authored.partner.example",
        hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        credential: {
          kind: "mountRef",
          mount: "secrets",
          subPath: ["partner-password"],
          credType: "password",
        },
      }),
    ).toThrow();
    expect(manager.sftpProjection()).toBeNull();
  });

  test("clearing forgets the authored connection", () => {
    const manager = makeManager({});
    manager.authorSftpServer(authoredBody());
    expect(manager.sftpProjection()).not.toBeNull();
    manager.clearAuthoredSftpServer();
    expect(manager.sftpProjection()).toBeNull();
  });

  test("deleting the exchange keeps the authored connection", async ({
    signal,
  }) => {
    const manager = makeManager({ events: [RESULT_EVENT], exitCode: 0 });
    const shown = manager.authorSftpServer(authoredBody());
    const id = await manager.createJob(validSftpIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    await awaitChildSettled(() => record.terminal !== null, signal);
    expect(await manager.deleteJob(id)).toBe(true);
    expect(manager.sftpProjection()).toEqual(shown);
  });

  test("a rejected authoring body never replaces a held connection", () => {
    const manager = makeManager({});
    manager.authorSftpServer(authoredBody("first.example"));
    // An invalid body (inline credential) is refused; the prior connection stands.
    expect(() =>
      manager.authorSftpServer({
        host: "second.example",
        hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        credential: {
          kind: "ref",
          ref: "inline-not-a-path",
          credType: "password",
        },
      }),
    ).toThrow();
    expect(manager.sftpProjection()?.host).toBe("first.example");
  });

  /** A raw-paste authoring body holding a pasted credential value. */
  function rawBody(value = "s3cret-password") {
    return {
      host: "authored.partner.example",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "raw", value, credType: "password" as const },
    };
  }

  test("a pasted credential materializes to the scratch dir, projected credential-free", () => {
    const scratch = scratchDir("cred-scratch");
    const manager = makeManager({ credentialScratchDir: scratch });
    const projection = manager.authorSftpServer(rawBody());
    // The projection holds only the locator -- never the value.
    expect(projection).toEqual({
      host: "authored.partner.example",
      credentialWarnings: [],
    });
    // Exactly one materialized secret, owner-only, holding the pasted value.
    const files = fs.readdirSync(scratch);
    expect(files).toHaveLength(1);
    const materialized = path.join(scratch, files[0]);
    expect(fs.statSync(materialized).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(materialized, "utf8")).toBe("s3cret-password");
  });

  test("clearing deletes the materialized pasted credential", () => {
    const scratch = scratchDir("cred-scratch");
    const manager = makeManager({ credentialScratchDir: scratch });
    manager.authorSftpServer(rawBody());
    expect(fs.readdirSync(scratch)).toHaveLength(1);
    manager.clearAuthoredSftpServer();
    expect(fs.readdirSync(scratch)).toEqual([]);
    expect(manager.sftpProjection()).toBeNull();
  });

  test("re-authoring deletes the prior pasted credential", () => {
    const scratch = scratchDir("cred-scratch");
    const manager = makeManager({ credentialScratchDir: scratch });
    manager.authorSftpServer(rawBody("first-secret"));
    manager.authorSftpServer(rawBody("second-secret"));
    // The prior scratch file is gone; only the new one remains.
    const files = fs.readdirSync(scratch);
    expect(files).toHaveLength(1);
    expect(fs.readFileSync(path.join(scratch, files[0]), "utf8")).toBe(
      "second-secret",
    );
  });

  test("re-authoring with a file reference drops the prior pasted credential", () => {
    const scratch = scratchDir("cred-scratch");
    const manager = makeManager({ credentialScratchDir: scratch });
    manager.authorSftpServer(rawBody());
    expect(fs.readdirSync(scratch)).toHaveLength(1);
    // A file-reference re-author has no materialized secret; the prior one is swept.
    manager.authorSftpServer(authoredBody("file.example"));
    expect(fs.readdirSync(scratch)).toEqual([]);
    expect(manager.sftpProjection()?.host).toBe("file.example");
  });

  test("a pasted credential composes into the sftp config as an @path, not a value", async () => {
    const scratch = scratchDir("cred-scratch");
    const manager = makeManager({
      events: [RESULT_EVENT],
      exitCode: 0,
      credentialScratchDir: scratch,
    });
    manager.authorSftpServer(rawBody("s3cret-in-config"));
    const id = await manager.createJob(validSftpIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    expect(record.status).toBe("succeeded");
    const configYaml = fs.readFileSync(`${record.workdir}/alcove.yaml`, "utf8");
    // The composed config holds the @path reference, never the pasted value.
    const server = composedServer(configYaml);
    expect(configYaml).toContain("channel: sftp");
    expect(String(server.password).startsWith(`@${scratch}/`)).toBe(true);
    expect(configYaml).not.toContain("s3cret-in-config");
  });

  test("a retry after deleting a failed job runs over the connection the console still shows", async ({
    signal,
  }) => {
    const scratch = scratchDir("cred-scratch");
    const manager = makeManager({ exitCode: 1, credentialScratchDir: scratch });
    manager.authorSftpServer(rawBody("s3cret-for-retry"));
    const shown = manager.sftpProjection();
    const failedId = await manager.createJob(validSftpIntent());
    const failed = manager.getJob(failedId)!;
    await awaitTerminalEmitted(failed);
    await awaitChildSettled(() => failed.terminal !== null, signal);
    expect(failed.status).not.toBe("succeeded");
    // Try again deletes the failed job before it creates the next one.
    expect(await manager.deleteJob(failedId)).toBe(true);
    expect(manager.sftpProjection()).toEqual(shown);

    const retryId = await manager.createJob(validSftpIntent());
    const retry = manager.getJob(retryId)!;
    await awaitTerminalEmitted(retry);
    const server = composedServer(
      fs.readFileSync(`${retry.workdir}/alcove.yaml`, "utf8"),
    );
    expect(server.host).toBe(shown?.host);
    const credentialPath = String(server.password).slice(1);
    expect(path.dirname(credentialPath)).toBe(scratch);
    expect(fs.readFileSync(credentialPath, "utf8")).toBe("s3cret-for-retry");
  });

  test("a raw paste with no scratch dir configured is refused", () => {
    const manager = makeManager({});
    expect(() => manager.authorSftpServer(rawBody())).toThrow();
    expect(manager.sftpProjection()).toBeNull();
  });
});

describe("sftp job driven by a mounted work input", () => {
  test("an inputFile naming no file fails and leaves the slot free", async () => {
    const { dir } = writeInputDir("sftp-input-missing");
    const manager = makeManager({
      events: [RESULT_EVENT],
      exitCode: 0,
      jobInputDir: dir,
    });
    const root = roots[roots.length - 1];
    armSftpConnection(manager);
    await expect(
      manager.createJob(
        validSftpIntent({
          inputCsv: undefined,
          inputFile: { name: "absent.csv" },
        }),
      ),
    ).rejects.toBeInstanceOf(JobInputNotFoundError);
    // The input resolves inside the try, before createWorkdir: nothing on disk,
    // not even the data root, and the slot is freed by the catch.
    expect(fs.existsSync(root)).toBe(false);
    // The slot did not leak: a subsequent valid job is accepted and runs.
    const id = await manager.createJob(validSftpIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    expect(record.status).toBe("succeeded");
  });

  test("a valid inputFile reads the mount in place and composes the sftp config", async () => {
    const { dir, ref } = writeInputDir("sftp-input-valid");
    const manager = makeManager({
      events: [RESULT_EVENT],
      exitCode: 0,
      jobInputDir: dir,
    });
    armSftpConnection(manager);
    const id = await manager.createJob(
      validSftpIntent({ inputCsv: undefined, inputFile: ref }),
    );
    const record = manager.getJob(id)!;
    // Read in place: nothing is copied into the workdir.
    expect(fs.existsSync(path.join(record.workdir, "input.csv"))).toBe(false);
    await awaitTerminalEmitted(record);
    expect(record.status).toBe("succeeded");
    const configYaml = fs.readFileSync(`${record.workdir}/alcove.yaml`, "utf8");
    expect(configYaml).toContain("channel: sftp");
  });
});

describe("filedrop rendezvous facilitation", () => {
  test("composes the configured rendezvous mount as the filedrop connection path", async () => {
    const rvz = tempDataRoot("rvz-path");
    roots.push(rvz);
    fs.mkdirSync(rvz, { recursive: true });
    const manager = makeManager({ jobRendezvousDir: rvz });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    const configYaml = fs.readFileSync(`${record.workdir}/alcove.yaml`, "utf8");
    expect(configYaml).toContain("channel: filedrop");
    expect(configYaml).toContain(`path: ${rvz}`);
  });

  test("a filedrop intent with no rendezvous configured is rejected, no workdir", async () => {
    const root = tempDataRoot("no-rvz");
    roots.push(root);
    const manager = new JobManager({
      dataRoot: root,
      binaryPath: STUB_CLI_PATH,
      childEnv: { STUB_FD3_EVENTS: "[]" },
    });
    managers.push(manager);
    await expect(manager.createJob(validIntent())).rejects.toBeInstanceOf(
      JobRendezvousUnavailableError,
    );
    expect(fs.existsSync(root)).toBe(false);
  });

  test("the single-mount layout opens a run with one notice, about what leaves", async () => {
    // One mount is the data root, the input directory and the rendezvous at once,
    // and holds only the operator's own files: no sweep to ask for, and the one
    // overlap stated once rather than once per directory it overlaps.
    const root = tempDataRoot("single-mount");
    roots.push(root);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, "patients.csv"), "id\n1\n");
    fs.writeFileSync(path.join(root, "alcove.yaml"), "");
    const manager = new JobManager({
      dataRoot: root,
      binaryPath: STUB_CLI_PATH,
      jobInputDir: root,
      jobRendezvousDir: root,
      childEnv: { STUB_FD3_EVENTS: JSON.stringify([RESULT_EVENT]) },
    });
    managers.push(manager);
    const id = await manager.createJob(validIntent());
    const warnings = manager
      .getJob(id)!
      .events.map((entry) => entry.event)
      .filter((event) => event.type === "warning")
      .map((event) => event.message);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(
      "holds your input files, configuration, and results, so whoever syncs " +
        "it gets them",
    );
  });

  test("warns through the job stream when the rendezvous mount is missing", async () => {
    const rvz = path.join(tempDataRoot("rvz-missing"), "not-created");
    const manager = makeManager({
      events: [RESULT_EVENT],
      exitCode: 0,
      jobRendezvousDir: rvz,
    });
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    const warnings = record.events.filter(
      (entry) => entry.event.type === "warning",
    );
    expect(warnings.length).toBeGreaterThan(0);
  });

  /** The leftover-files lead a job created over a mount holding leftovers put on its
   * own event stream. The relay event's payload is an open record, so the message
   * is treated as unknown and is narrowed rather than cast. */
  async function notEmptyLeadFor(
    intent: JobFiledropExchangeIntent,
    entry = "console-partner-lock.json",
  ): Promise<string | undefined> {
    const rvz = scratchDir("rvz");
    fs.writeFileSync(path.join(rvz, entry), "");
    const manager = makeManager({
      events: [RESULT_EVENT],
      exitCode: 0,
      jobRendezvousDir: rvz,
    });
    const id = await manager.createJob(intent);
    return manager
      .getJob(id)!
      .events.map((logged) => logged.event)
      .filter((event) => event.type === "warning")
      .map((event) => event.message)
      .find(
        (message): message is string =>
          typeof message === "string" &&
          message.includes("holds an earlier exchange's files"),
      );
  }

  test("the leftover-files lead follows this launch's own sweep intent", async () => {
    // The lead is composed moments before the same intent reaches the child as
    // --sweep-exchange-files, so a launch already holding the sweep is told the
    // control's state rather than told to turn it on -- and one that is not still
    // gets the instruction, which is the only recovery it has.
    const sweeping = await notEmptyLeadFor(
      validIntent({ sweepExchangeFiles: true }),
    );
    expect(sweeping).toContain(
      '"Clear leftover exchange files" is on and runs first; your own ' +
        "input and results are not what it sweeps.",
    );
    expect(sweeping).not.toContain("Turn on");

    expect(await notEmptyLeadFor(validIntent())).toContain(
      'Turn on "Clear leftover exchange files"',
    );
  });

  test("a partner's hello raises no lead, and the run's own peer_id decides whose it is", async () => {
    const hello = "county-health-hello-48.json";
    expect(await notEmptyLeadFor(validIntent(), hello)).toBeUndefined();
    expect(
      await notEmptyLeadFor(
        validIntent({
          options: { peerId: "county-health", timestampInFilename: true },
        }),
        hello,
      ),
    ).toContain("holds an earlier exchange's files");
  });

  test("under a peer_id with fields, a partner's hello raises no lead", async () => {
    const templated = validIntent({
      options: { peerId: "site-%Y%m%d", timestampInFilename: true },
    });
    expect(
      await notEmptyLeadFor(templated, "county-health-hello-48.json"),
    ).toBeUndefined();
    expect(
      await notEmptyLeadFor(templated, "site-20261207-hello-48.json"),
    ).toContain("holds an earlier exchange's files");
  });
});

describe("a split-provisioned filedrop console", () => {
  /** A manager mounted with two disjoint, existing rendezvous legs. */
  function splitManager(options: { events?: Array<unknown> } = {}): {
    manager: JobManager;
    inbound: string;
    outbound: string;
  } {
    const inbound = scratchDir("rvz");
    const outbound = scratchDir("rvz");
    return {
      manager: makeManager({
        ...options,
        exitCode: 0,
        jobRendezvousDir: inbound,
        jobRendezvousOutboundDir: outbound,
      }),
      inbound,
      outbound,
    };
  }

  /** The retain trio a split rendezvous requires, as the console's file-handling
   * card resolves it. */
  const RETAIN_OPTIONS = {
    retainFiles: true,
    timestampInFilename: true,
    locklessRendezvous: true,
  };

  test("composes both mounts as the inbound/outbound pair, never a shared path", async () => {
    const { manager, inbound, outbound } = splitManager({
      events: [RESULT_EVENT],
    });
    const id = await manager.createJob(
      validIntent({ options: RETAIN_OPTIONS }),
    );
    const record = manager.getJob(id)!;
    const connection = composedConnection(
      fs.readFileSync(`${record.workdir}/alcove.yaml`, "utf8"),
    );
    expect(connection.channel).toBe("filedrop");
    expect(connection.inbound_path).toBe(inbound);
    expect(connection.outbound_path).toBe(outbound);
    expect(connection.path).toBeUndefined();
  });

  test("refuses a job created without retain mode, leaving nothing on disk", async () => {
    const { manager } = splitManager();
    await expect(manager.createJob(validIntent())).rejects.toBeInstanceOf(
      JobRendezvousRetainRequiredError,
    );
    // The refusal lands before the slot is claimed, so the next create is free to
    // take it rather than meeting a busy exchange.
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("refuses every filedrop create while the provisioning is incoherent", async () => {
    const manager = makeManager({
      jobRendezvousProblem:
        "the two rendezvous folders resolve to one directory",
    });
    await expect(
      manager.createJob(validIntent({ options: RETAIN_OPTIONS })),
    ).rejects.toBeInstanceOf(JobRendezvousUnavailableError);
  });

  test("preflights each leg by name, so a fault names the folder it is in", async () => {
    const inbound = scratchDir("rvz");
    const outbound = path.join(tempDataRoot("rvz-out-missing"), "not-created");
    const manager = makeManager({
      events: [RESULT_EVENT],
      exitCode: 0,
      jobRendezvousDir: inbound,
      jobRendezvousOutboundDir: outbound,
    });
    fs.writeFileSync(path.join(inbound, "console-partner-lock.json"), "");
    const id = await manager.createJob(
      validIntent({ options: RETAIN_OPTIONS }),
    );
    const record = manager.getJob(id)!;
    // The relay event's payload is an open record, so the message is treated as
    // unknown; narrow it here rather than asserting on a cast.
    const warnings = record.events
      .map((entry) => entry.event)
      .filter((event) => event.type === "warning")
      .map((event) => event.message)
      .filter((message) => typeof message === "string");
    expect(
      warnings.some(
        (message) =>
          message.includes("the inbound shared folder") &&
          message.includes("holds an earlier exchange's files"),
      ),
    ).toBe(true);
    expect(
      warnings.some(
        (message) =>
          message.includes("the outbound shared folder") &&
          message.includes("does not exist yet"),
      ),
    ).toBe(true);
  });

  test("forwards the outbound leg to a zero-setup run as --outbound-path", async () => {
    const spawnZeroSetup = vi.spyOn(cliDriver, "spawnZeroSetupJob");
    const { manager, inbound, outbound } = splitManager({
      events: [RESULT_EVENT],
    });
    await manager.createJob(validZeroSetupIntent({ options: RETAIN_OPTIONS }));
    const connectionArgs = spawnZeroSetup.mock.calls[0][0].connectionArgs;
    expect(connectionArgs[0]).toBe(pathToFileURL(inbound).href);
    expect(connectionArgs).toContain(`--outbound-path=${outbound}`);
  });

  test("names both legs on the hand-off template at the fixed mount points", async () => {
    const { manager, inbound, outbound } = splitManager({
      events: [RESULT_EVENT],
    });
    const id = await manager.createJob(
      validIntent({ options: RETAIN_OPTIONS }),
    );
    const handoff = manager.getJobHandoff(id)!;
    const yaml =
      handoff.template.kind === "config" ? handoff.template.yaml : "";
    expect(yaml).toMatch(/inbound_path: "?\/rendezvous"?$/m);
    expect(yaml).toMatch(/outbound_path: "?\/rendezvous-out"?$/m);
    expect(yaml).not.toContain(inbound);
    expect(yaml).not.toContain(outbound);
  });

  test("an outbound leg with no inbound one still joins the credential exclusions", () => {
    // Not reachable from the environment -- the inbound leg falls back to the data
    // root, which an enabled job API always has -- so the state is driven at the
    // manager. The enumeration's rule is that each leg joins the containment list
    // independently, so a mount that resolves at all is a partner-synced folder a
    // credential must not be referenced out of, whether or not an exchange could
    // run over the pair it belongs to.
    const outbound = scratchDir("rvz");
    const root = tempDataRoot("outbound-only");
    roots.push(root);
    const manager = new JobManager({
      dataRoot: root,
      binaryPath: STUB_CLI_PATH,
      jobRendezvousOutboundDir: outbound,
    });
    managers.push(manager);
    const secretPath = path.join(outbound, "password");
    fs.writeFileSync(secretPath, "s3cret\n");
    const projection = manager.authorSftpServer({
      host: "sftp.example.org",
      port: 2222,
      username: "linkage",
      path: "/exchange",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: {
        kind: "ref",
        ref: `@${secretPath}`,
        credType: "password",
      },
    });
    expect(projection.credentialWarnings).toHaveLength(1);
    expect(projection.credentialWarnings?.[0]).toContain(
      "inside the shared folder",
    );
  });
});

describe("zero-setup mode end-to-end via the stub CLI", () => {
  test("a filedrop zero-setup job runs and writes NO config or key file", async () => {
    const manager = makeManager({ events: [RESULT_EVENT], exitCode: 0 });
    const id = await manager.createJob(validZeroSetupIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    expect(record.status).toBe("succeeded");
    // The zero-setup workdir holds only input (inline), output, and the record
    // pair -- never a composed config document or a key file.
    expect(fs.existsSync(path.join(record.workdir, "alcove.yaml"))).toBe(false);
    expect(fs.existsSync(path.join(record.workdir, ".alcove.key"))).toBe(false);
    expect(fs.existsSync(path.join(record.workdir, "input.csv"))).toBe(true);
  });

  test("an sftp zero-setup job runs and writes NO config or key file", async () => {
    const manager = makeManager({
      events: [RESULT_EVENT],
      exitCode: 0,
    });
    armSftpConnection(manager);
    const id = await manager.createJob(validZeroSetupSftpIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    expect(record.status).toBe("succeeded");
    expect(fs.existsSync(path.join(record.workdir, "alcove.yaml"))).toBe(false);
    expect(fs.existsSync(path.join(record.workdir, ".alcove.key"))).toBe(false);
  });

  test("routes to spawnZeroSetupJob with the connection argv and selectors", async () => {
    const captured: Array<Parameters<typeof cliDriver.spawnZeroSetupJob>[0]> =
      [];
    const zsSpy = vi
      .spyOn(cliDriver, "spawnZeroSetupJob")
      .mockImplementation((args) => {
        captured.push(args);
        return { signal: () => true, isRunning: () => true };
      });
    const exSpy = vi.spyOn(cliDriver, "spawnExchangeJob");

    const manager = makeManager({});
    const { credentialRef } = armSftpConnection(manager);
    await manager.createJob(
      validZeroSetupSftpIntent({
        identity: "county-health",
        linkageStrategy: "single-pass",
      }),
    );

    expect(exSpy).not.toHaveBeenCalled();
    expect(captured).toHaveLength(1);
    const args = captured[0];
    // The connection argv is the authored connection's URL plus its @path
    // credential and the mandatory pinned fingerprint -- no client contribution.
    expect(args.connectionArgs[0]).toBe(
      "sftp://sftp.example.org:2222/exchange",
    );
    // Value-bearing connection flags ride single `--flag=value` tokens.
    expect(
      args.connectionArgs.some((token) =>
        token.startsWith("--server-host-key-fingerprint="),
      ),
    ).toBe(true);
    expect(args.connectionArgs).toContain(`--server-password=${credentialRef}`);
    expect(args.identity).toBe("county-health");
    expect(args.linkageStrategy).toBe("single-pass");

    zsSpy.mockRestore();
    exSpy.mockRestore();
  });

  test("a connection pinning two fingerprints starts, with one flag for each", async () => {
    const second = `SHA256:${"B".repeat(42)}A`;
    const captured: Array<Parameters<typeof cliDriver.spawnZeroSetupJob>[0]> =
      [];
    const zsSpy = vi
      .spyOn(cliDriver, "spawnZeroSetupJob")
      .mockImplementation((args) => {
        captured.push(args);
        return { signal: () => true, isRunning: () => true };
      });

    const manager = makeManager({});
    const { credentialRef } = armSftpConnection(manager);
    manager.authorSftpServer({
      host: "sftp.example.org",
      path: "/exchange",
      hostKeyFingerprint: [TEST_HOST_KEY_FINGERPRINT, second],
      credential: { kind: "ref", ref: credentialRef, credType: "password" },
    });
    expect(manager.sftpProjection()?.zeroSetupRefusal).toBeUndefined();
    await manager.createJob(validZeroSetupSftpIntent());

    expect(
      captured[0].connectionArgs.filter((token) =>
        token.startsWith("--server-host-key-fingerprint="),
      ),
    ).toEqual([
      `--server-host-key-fingerprint=${TEST_HOST_KEY_FINGERPRINT}`,
      `--server-host-key-fingerprint=${second}`,
    ]);
    zsSpy.mockRestore();
  });

  test("a terms mismatch shows up as a failed job with the CLI error", async () => {
    // Zero-setup infers terms from each party's file; a mismatch aborts the
    // exchange. The stub emits the CLI's terminal error event and exits non-zero,
    // which the manager must report as a failed job holding that error.
    const manager = makeManager({
      events: [
        {
          v: 1,
          type: "error",
          category: "config",
          message: "linkage terms do not match the partner's inferred terms",
        },
      ],
      exitCode: 69,
    });
    const id = await manager.createJob(validZeroSetupIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    expect(record.status).toBe("failed");
    const terminal = record.events[record.events.length - 1].event;
    expect(terminal.type).toBe("error");
    expect(String(terminal.message)).toContain("do not match");
  });

  test("an sftp zero-setup intent with no server is SftpUnavailableError, no workdir", async () => {
    const manager = makeManager({});
    const root = roots[roots.length - 1];
    await expect(manager.createJob(validZeroSetupSftpIntent())).rejects.toThrow(
      SftpUnavailableError,
    );
    expect(fs.existsSync(root)).toBe(false);
  });

  test("a running zero-setup blocks an exchange create and vice versa", async () => {
    const manager = makeManager({
      delayMs: 5000,
    });
    armSftpConnection(manager);
    const firstId = await manager.createJob(validZeroSetupIntent());
    const first = manager.getJob(firstId)!;
    await expect(manager.createJob(validIntent())).rejects.toThrow(
      ExchangeBusyError,
    );
    await expect(manager.createJob(validZeroSetupSftpIntent())).rejects.toThrow(
      ExchangeBusyError,
    );
    manager.cancelJob(first);
    await awaitTerminalEmitted(first);
  });
});

describe("the single exchange slot", () => {
  test("the busy rejection holds the occupying exchange's id", async () => {
    // The slot occupant's id rides the error so the route can emit it and the
    // browser can re-attach to the running exchange.
    const manager = makeManager({ delayMs: 5000 });
    const firstId = await manager.createJob(validIntent());
    const first = manager.getJob(firstId)!;

    const error = await manager
      .createJob(validIntent())
      .catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ExchangeBusyError);
    expect((error as ExchangeBusyError).activeJobId).toBe(firstId);

    manager.cancelJob(first);
    await awaitTerminalEmitted(first);
  });

  test("a running filedrop job rejects a second create of either channel", async () => {
    const manager = makeManager({
      delayMs: 5000,
    });
    armSftpConnection(manager);
    const firstId = await manager.createJob(validIntent());
    const first = manager.getJob(firstId)!;

    await expect(manager.createJob(validIntent())).rejects.toThrow(
      ExchangeBusyError,
    );
    await expect(manager.createJob(validSftpIntent())).rejects.toThrow(
      ExchangeBusyError,
    );

    manager.cancelJob(first);
    await awaitTerminalEmitted(first);
  });

  test("a running sftp job rejects a second create of either channel", async () => {
    const manager = makeManager({
      delayMs: 5000,
    });
    armSftpConnection(manager);
    const firstId = await manager.createJob(validSftpIntent());
    const first = manager.getJob(firstId)!;

    await expect(manager.createJob(validSftpIntent())).rejects.toThrow(
      ExchangeBusyError,
    );
    await expect(manager.createJob(validIntent())).rejects.toThrow(
      ExchangeBusyError,
    );

    manager.cancelJob(first);
    await awaitTerminalEmitted(first);
  });

  test("overflow-SIGKILL keeps the slot occupied until the exchange is deleted", async ({
    signal,
  }) => {
    const manager = makeManager({ delayMs: 5000 });
    const firstId = await manager.createJob(validIntent());
    const first = manager.getJob(firstId)!;

    // The overflow path SIGKILLs and fails the job, but the exchange was never
    // deleted, so the slot stays occupied: a create is still rejected.
    (
      manager as unknown as { failOnOverflow: (record: JobRecord) => void }
    ).failOnOverflow(first);
    expect(first.status).toBe("failed");
    await expect(manager.createJob(validIntent())).rejects.toThrow(
      ExchangeBusyError,
    );

    // Even after the killed child's close is observed, the slot is held: only a
    // DELETE frees a terminal exchange.
    await awaitTerminalEmitted(first);
    await awaitChildSettled(() => first.terminal !== null, signal);
    await expect(manager.createJob(validIntent())).rejects.toThrow(
      ExchangeBusyError,
    );
  });

  test("DELETE of a running job holds the slot until the child's exit", async () => {
    const { manager, handlersRef } = makeStubSpawnManager();
    const firstId = await manager.createJob(validIntent());

    expect(await manager.deleteJob(firstId)).toBe(true);
    // Deleted, but the SIGKILLed child has not closed: the slot is still occupied,
    // so a successor cannot rendezvous with the dying child.
    await expect(manager.createJob(validIntent())).rejects.toThrow(
      ExchangeBusyError,
    );

    // The child's close frees the slot; a successor create then succeeds.
    handlersRef.current!.onTerminal(
      { outcome: "failed", exitCode: null, signal: "SIGKILL" },
      NO_DIAGNOSTICS,
    );
    const secondId = await manager.createJob(validIntent());
    expect(secondId).not.toBe(firstId);
  });

  test("a terminal but undeleted exchange rejects a create; DELETE frees the slot", async ({
    signal,
  }) => {
    const manager = makeManager({ events: [RESULT_EVENT], exitCode: 0 });
    const firstId = await manager.createJob(validIntent());
    const first = manager.getJob(firstId)!;
    await awaitTerminalEmitted(first);
    await awaitChildSettled(() => first.terminal !== null, signal);

    // Reject-until-DELETE: the settled exchange keeps the slot until it is deleted.
    await expect(manager.createJob(validIntent())).rejects.toThrow(
      ExchangeBusyError,
    );

    expect(await manager.deleteJob(firstId)).toBe(true);
    expect(manager.getJob(firstId)).toBeUndefined();
    const secondId = await manager.createJob(validIntent());
    expect(secondId).not.toBe(firstId);
  });

  test("DELETE of a running job 404s the surface immediately", async () => {
    const { manager } = makeStubSpawnManager();
    const id = await manager.createJob(validIntent());
    expect(manager.getJob(id)).toBeDefined();
    expect(await manager.deleteJob(id)).toBe(true);
    // The slot is still occupied (child not yet closed), but the surface is gone.
    expect(manager.getJob(id)).toBeUndefined();
    expect(manager.getJobView(id)).toBeNull();
  });
});

describe("occupiedSlotId reports the slot occupant", () => {
  test("is null when the slot is free", () => {
    const manager = makeManager({});
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("is the occupant id while an exchange is active, then null once it frees", async ({
    signal,
  }) => {
    const manager = makeManager({ events: [RESULT_EVENT], exitCode: 0 });
    const id = await manager.createJob(validIntent());
    // Occupied the instant the exchange holds the slot -- exactly when a create
    // would 409 -- and it stays occupied through the settled-but-undeleted state.
    expect(manager.occupiedSlotId()).toBe(id);
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    await awaitChildSettled(() => record.terminal !== null, signal);
    expect(manager.occupiedSlotId()).toBe(id);
    // DELETE frees the slot once the child's exit is observed.
    expect(await manager.deleteJob(id)).toBe(true);
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("stays the occupant id while deleted but the child is still dying", async () => {
    const { manager, handlersRef } = makeStubSpawnManager();
    const id = await manager.createJob(validIntent());
    expect(manager.occupiedSlotId()).toBe(id);

    // Deleted, but the SIGKILLed child has not closed: the slot is held under the
    // same id, so the probe agrees with the create that still 409s here.
    expect(await manager.deleteJob(id)).toBe(true);
    expect(manager.occupiedSlotId()).toBe(id);

    // The child's close frees the slot; the probe then reads free.
    handlersRef.current!.onTerminal(
      { outcome: "failed", exitCode: null, signal: "SIGKILL" },
      NO_DIAGNOSTICS,
    );
    expect(manager.occupiedSlotId()).toBeNull();
  });
});

describe("the disk-only DELETE arm", () => {
  /** A bare manager over an existing data root, wired to the stub but never
   * spawning: it exercises only the disk-only DELETE arm. */
  function bareManager(root: string): JobManager {
    const manager = new JobManager({
      dataRoot: root,
      binaryPath: STUB_CLI_PATH,
      childEnv: { STUB_FD3_EVENTS: JSON.stringify([]) },
    });
    managers.push(manager);
    return manager;
  }

  const RESULT_NAME = runArtifactNames(TEST_RUN_STAMP).result;

  test("removes a restart-orphaned workdir named by a valid id", async () => {
    const root = tempDataRoot("orphan");
    roots.push(root);
    const id = generateJobId();
    const workdir = path.join(root, id);
    fs.mkdirSync(workdir, { recursive: true });
    fs.writeFileSync(path.join(workdir, RESULT_NAME), "id\n1\n");

    const manager = bareManager(root);
    expect(await manager.deleteJob(id)).toBe(true);
    expect(fs.existsSync(workdir)).toBe(false);
    expect(await manager.deleteJob(id)).toBe(false);
  });

  test("rejects a symlinked leaf rather than following it", async () => {
    const root = tempDataRoot("orphan-symlink");
    roots.push(root);
    fs.mkdirSync(root, { recursive: true });
    const outside = tempDataRoot("orphan-outside");
    roots.push(outside);
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, RESULT_NAME), "id\n1\n");
    const linkId = generateJobId();
    fs.symlinkSync(outside, path.join(root, linkId), "dir");

    const manager = bareManager(root);
    // lstat sees a symlink, not a directory, so the leaf is refused and its
    // outside target is never removed.
    expect(await manager.deleteJob(linkId)).toBe(false);
    expect(fs.existsSync(path.join(outside, RESULT_NAME))).toBe(true);
  });

  test("a malformed id resolves nothing and is false", async () => {
    const root = tempDataRoot("orphan-malformed");
    roots.push(root);
    fs.mkdirSync(root, { recursive: true });
    const manager = bareManager(root);
    expect(await manager.deleteJob("../../etc/passwd")).toBe(false);
  });

  test("refuses the slot's own id", async () => {
    // The active-matching arm owns the running exchange's id; a re-delete must not
    // fall through to the disk arm and touch a workdir a live or dying child owns.
    const { manager } = makeStubSpawnManager();
    const id = await manager.createJob(validIntent());
    expect(await manager.deleteJob(id)).toBe(true);
    // The child is still "running", so the slot is held under this id; the disk
    // arm refuses it.
    expect(await manager.deleteJob(id)).toBe(false);
  });
});

/** A canonical-format partner fingerprint, the pin a certificate-mode intent
 * must hold. */
const PARTNER_FINGERPRINT = "C".repeat(42) + "A";

describe("a filedrop run that would publish the signing identity", () => {
  /** A manager over an explicit data root, so a test can put the rendezvous mount
   * exactly where the layout under test wants it relative to the folder holding
   * the signing identity. */
  function makeSigningManager(options: {
    dataRoot: string;
    jobRendezvousDir?: string;
    jobRendezvousOutboundDir?: string;
    delayMs?: number;
  }): JobManager {
    const manager = new JobManager({
      dataRoot: options.dataRoot,
      binaryPath: STUB_CLI_PATH,
      childEnv: {
        STUB_FD3_EVENTS: "[]",
        ...(options.delayMs !== undefined
          ? { STUB_DELAY_MS: String(options.delayMs) }
          : {}),
      },
      jobRendezvousDir: options.jobRendezvousDir ?? options.dataRoot,
      jobRendezvousOutboundDir: options.jobRendezvousOutboundDir,
    });
    managers.push(manager);
    return manager;
  }

  /** Put a signing identity in the data root, as the console's own fingerprint
   * request does. Only its presence is read by the check under test, so these
   * bytes stand in for the document the CLI writes. */
  function writeIdentity(dataRoot: string): void {
    fs.writeFileSync(
      path.join(dataRoot, SIGNING_IDENTITY_FILE_NAME),
      "{}\n",
      "utf8",
    );
  }

  test("refuses when the rendezvous mount IS the folder holding the identity", async () => {
    // The single-mount console: JOB_RENDEZVOUS_DIR falls back to the data root,
    // so the folder the partner writes into is the folder the key sits in.
    const root = scratchDir("signing-shared");
    writeIdentity(root);
    const manager = makeSigningManager({ dataRoot: root });
    await expect(manager.createJob(validIntent())).rejects.toBeInstanceOf(
      JobSigningIdentityExposedError,
    );
    // Refused before the slot is claimed, so no workdir is left and the next
    // create is not met with a busy rejection.
    expect(fs.readdirSync(root)).toEqual([SIGNING_IDENTITY_FILE_NAME]);
  });

  /** Whether this process is root, which reads a mode-`000` file regardless of
   * its permissions -- so the unreadable-identity case cannot be staged as that
   * account and the test below states so by skipping rather than passing on a
   * file it could read after all. */
  const runningAsRoot = process.getuid?.() === 0;

  test.skipIf(runningAsRoot)(
    "refuses on an identity file the console cannot read",
    async () => {
      // The probe answers presence, not readability. A key the console's own uid
      // cannot open -- mode 000 here, a uid-mapped mount or a key minted under
      // another account in the field -- is a key the partner's sync copies all the
      // same, so a readability test would admit exactly the run this refusal is
      // for.
      const root = scratchDir("signing-unreadable");
      writeIdentity(root);
      fs.chmodSync(path.join(root, SIGNING_IDENTITY_FILE_NAME), 0o000);
      const manager = makeSigningManager({ dataRoot: root });
      await expect(manager.createJob(validIntent())).rejects.toBeInstanceOf(
        JobSigningIdentityExposedError,
      );
    },
  );

  test("refuses when the rendezvous mount HOLDS the folder holding the identity", async () => {
    const rendezvous = scratchDir("signing-holder");
    const root = path.join(rendezvous, "work");
    fs.mkdirSync(root, { recursive: true });
    writeIdentity(root);
    const manager = makeSigningManager({
      dataRoot: root,
      jobRendezvousDir: rendezvous,
    });
    await expect(manager.createJob(validIntent())).rejects.toBeInstanceOf(
      JobSigningIdentityExposedError,
    );
  });

  test("refuses when the OUTBOUND leg of a split console holds it", async () => {
    // Both legs are partner-synced, so which leg the collision is on does not
    // change what the run would publish.
    const root = scratchDir("signing-split");
    writeIdentity(root);
    const manager = makeSigningManager({
      dataRoot: root,
      jobRendezvousDir: scratchDir("signing-split-inbound"),
      jobRendezvousOutboundDir: root,
    });
    const intent = validIntent();
    await expect(
      manager.createJob({
        ...intent,
        options: { ...intent.options, retainFiles: true },
      }),
    ).rejects.toBeInstanceOf(JobSigningIdentityExposedError);
  });

  test("admits a rendezvous mount beside the identity's folder", async () => {
    const root = scratchDir("signing-sibling");
    writeIdentity(root);
    const manager = makeSigningManager({
      dataRoot: root,
      jobRendezvousDir: scratchDir("signing-sibling-rvz"),
    });
    await expect(manager.createJob(validIntent())).resolves.toBeTypeOf(
      "string",
    );
  });

  test("admits a rendezvous mount INSIDE the identity's folder", async () => {
    // Directional: the partner writes into a folder below the one the key sits
    // in, so the key is not among the files that run publishes.
    const root = scratchDir("signing-nested");
    writeIdentity(root);
    const rendezvous = path.join(root, "rendezvous");
    fs.mkdirSync(rendezvous, { recursive: true });
    const manager = makeSigningManager({
      dataRoot: root,
      jobRendezvousDir: rendezvous,
    });
    await expect(manager.createJob(validIntent())).resolves.toBeTypeOf(
      "string",
    );
  });

  test("admits the shared layout for an unsigned run with no identity", async () => {
    // Nothing to publish: no key on disk, and a run signing nothing creates
    // none.
    const root = scratchDir("signing-absent");
    const manager = makeSigningManager({ dataRoot: root });
    await expect(
      manager.createJob(validIntent({ signing: { mode: "none" } })),
    ).resolves.toBeTypeOf("string");
  });

  test("admits the shared layout for a signed run with no identity", async () => {
    // Nothing to publish here either: the CLI loads this party's identity from
    // the path the console names and refuses the run when nothing is there
    // (`resolveSigningPersist`), so a signed run never creates the key it would
    // go on to sync. The run fails at the child, with the CLI's own guidance.
    const root = scratchDir("signing-first-run");
    const manager = makeSigningManager({ dataRoot: root });
    await expect(
      manager.createJob(validIntent({ signing: { mode: "certificate" } })),
    ).resolves.toBeTypeOf("string");
  });

  test("admits a shared layout the comparison could not establish", async () => {
    // A leg whose real path cannot be read cannot be ruled out of holding the
    // identity's folder, and a refusal is owed a positive finding: the run goes
    // ahead and the receipts card's advisory is what the operator gets. The key
    // is on disk, so the other half of the refusal holds.
    const root = scratchDir("signing-unresolved");
    writeIdentity(root);
    const rendezvous = scratchDir("signing-unresolved-rvz");
    const manager = makeSigningManager({
      dataRoot: root,
      jobRendezvousDir: rendezvous,
    });
    const realpathSync = fs.realpathSync;
    const spy = vi
      .spyOn(fs, "realpathSync")
      .mockImplementation((target, options) => {
        if (path.resolve(String(target)) === rendezvous) {
          const error: NodeJS.ErrnoException = new Error(
            "EACCES: permission denied",
          );
          error.code = "EACCES";
          throw error;
        }
        return realpathSync(target, options);
      });
    try {
      await expect(manager.createJob(validIntent())).resolves.toBeTypeOf(
        "string",
      );
    } finally {
      spy.mockRestore();
    }
  });

  test("answers an occupied console with the busy rejection, not this one", async () => {
    // A create posted to recover a lost attachment folds onto the running
    // exchange on the busy rejection alone, so the refusal is raised after it: a
    // browser that lost its attachment while the identity appeared mid-run would
    // otherwise meet this refusal and have no way back to its own exchange.
    const root = scratchDir("signing-busy");
    const manager = makeSigningManager({ dataRoot: root, delayMs: 5000 });
    const running = await manager.createJob(validIntent());
    writeIdentity(root);
    const error = await manager
      .createJob(validIntent())
      .catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ExchangeBusyError);
    expect((error as ExchangeBusyError).activeJobId).toBe(running);
  });

  test("admits an sftp run out of the shared layout", async () => {
    // Nobody syncs the mount on an sftp exchange, so the layout costs nothing
    // there and the run stays the operator's to make.
    const root = scratchDir("signing-sftp");
    writeIdentity(root);
    const manager = makeSigningManager({ dataRoot: root });
    armSftpConnection(manager);
    await expect(manager.createJob(validSftpIntent())).resolves.toBeTypeOf(
      "string",
    );
  });

  test("names the refusal to the operator through the console's alert", () => {
    // The layers that compose the operator's copy: the route answers the
    // manager's refusal with the fixed token, the driver reads it off the body,
    // and the seat composes the alert.
    const alert = failureFor(
      "config",
      new JobApiRequestError(
        400,
        "POST /api/jobs failed with status 400",
        undefined,
        SIGNING_IDENTITY_IN_RENDEZVOUS_REFUSAL,
      ),
    );
    expect(alert.category).toBe("config");
    expect(alert.message).toBe(
      "The console did not start this exchange: a file at your signing " +
        "key's path is in a folder the exchange shares with your " +
        "partner, who could use a signing key there to sign receipts in your " +
        "name. Share a folder that does not hold that file, then run the " +
        "exchange again. A key " +
        "that was in that folder may already have been copied: the console " +
        "guide says what to do, under " +
        '"Signing a receipt, and noting where the result is filed".',
    );
  });

  test("the refusal's copy claims the path, not the file at it", () => {
    // What the check read is the presence of one fixed name in the folder the
    // partner syncs into -- never the file's contents, and never a key the run
    // would go on to create, which no run does. Copy calling that file the
    // operator's signing key asserts what nothing verified, and a partner who
    // plants a file at that name makes the console say it. So the message states
    // the path alone. True of both layouts' copy.
    for (const [picked, sentence] of [
      [false, "a file at your signing key's path"],
      [true, "a file at the location you picked for your signing key"],
    ] as const) {
      const alert = failureFor(
        "config",
        new JobApiRequestError(
          400,
          "POST /api/jobs failed with status 400",
          undefined,
          SIGNING_IDENTITY_IN_RENDEZVOUS_REFUSAL,
        ),
        { seat: "inviter", identityLocationPicked: picked },
      );
      expect(alert.message).toContain(sentence);
      expect(alert.message).not.toMatch(/create|mint/);
      expect(alert.title).toBe(
        "This exchange shares your signing key's folder",
      );
      const section = /under "([^"]+)"\.$/.exec(alert.message)?.[1];
      expect(
        fs
          .readFileSync(
            new URL("../../../../docs/CONSOLE.md", import.meta.url),
            "utf8",
          )
          .split("\n"),
      ).toContain(`## ${section}`);
    }
  });

  test("the refusal's copy names both paths the check reads", () => {
    // With a location picked the refusal fires on the identity this run loads OR
    // on the key left at the console's default path, and the token names neither.
    // An operator who moved their identity into the secrets mount and is refused
    // over the leftover key would inspect the file they picked -- which is in no
    // synced folder -- and read the console as wrong, leaving the disclosed key
    // where it is. So the copy names both paths. What replacing a signing key
    // costs is in the guide (docs/CONSOLE.md).
    const alert = failureFor(
      "config",
      new JobApiRequestError(
        400,
        "POST /api/jobs failed with status 400",
        undefined,
        SIGNING_IDENTITY_IN_RENDEZVOUS_REFUSAL,
      ),
      { seat: "inviter", identityLocationPicked: true },
    );
    expect(alert.message).toBe(
      "The console did not start this exchange: a file at the location you " +
        "picked for your signing key, or at its default path in your " +
        "working folder, is in a folder the exchange shares with your " +
        "partner, who could use a signing key there to sign receipts in your " +
        "name. Move the file out of every folder you share with a partner. " +
        "If you moved the one you picked, pick it again in its new place. " +
        "Then run the exchange again. A key that was in that folder may " +
        "already have been copied: the console guide says what to do, under " +
        '"Signing a receipt, and noting where the result is filed".',
    );
  });

  test("the refusal's copy on the default layout names one path", () => {
    // With no location picked there is one path the check reads, and the file at
    // it is this party's only signing key rather than a leftover: copy telling
    // the operator to move a file at a location they never picked names an
    // action they cannot take, and a removal remedy costs them the key every
    // partner pinned. Which layout the operator is in is the client's own draft
    // field, not anything the refusal reports, so the copy is chosen from it.
    const alert = failureFor(
      "config",
      new JobApiRequestError(
        400,
        "POST /api/jobs failed with status 400",
        undefined,
        SIGNING_IDENTITY_IN_RENDEZVOUS_REFUSAL,
      ),
    );
    expect(alert.message).toContain(
      "Share a folder that does not hold that file",
    );
    expect(alert.message).not.toMatch(/location you picked/);
    expect(alert.message).not.toMatch(/remove|delete/i);
  });

  describe("the fingerprint request into the same layout", () => {
    test("creates the identity on demand, whatever the layout", async () => {
      // The key is created in the working directory on demand -- the default
      // this console keeps. Refusing here instead would take certificate mode
      // away from every channel on a one-mount console, since the rendezvous
      // falls back to the data root: an SFTP or WebRTC exchange out of that
      // mount publishes nothing, and only a shared-folder run is refused.
      const root = scratchDir("fingerprint-mint");
      const manager = makeSigningManager({ dataRoot: root });
      await expect(
        manager.resolveSigningFingerprint({
          identityLabel: "Agency A",
          exportCertificate: false,
        }),
      ).resolves.toMatchObject({ kind: "ok", created: true });
    });

    test("reads an identity already in that folder", async () => {
      const root = scratchDir("fingerprint-read");
      writeIdentity(root);
      const manager = makeSigningManager({ dataRoot: root });
      await expect(
        manager.resolveSigningFingerprint({
          identityLabel: "Agency A",
          exportCertificate: false,
        }),
      ).resolves.toMatchObject({ kind: "ok", created: false });
    });

    test("refuses the create while a shared-folder run is syncing that folder", async () => {
      // The run's own create-time check ran before this key existed, so nothing
      // else stops the console dropping a private key into the folder that run
      // is syncing as it goes. No child spawns, so no key is written.
      const root = scratchDir("fingerprint-live-filedrop");
      const manager = makeSigningManager({ dataRoot: root, delayMs: 5000 });
      await manager.createJob(validIntent());
      await expect(
        manager.resolveSigningFingerprint({
          identityLabel: "Agency A",
          exportCertificate: false,
        }),
      ).resolves.toEqual({ kind: "syncing" });
      expect(fs.existsSync(path.join(root, SIGNING_IDENTITY_FILE_NAME))).toBe(
        false,
      );
    });

    test("creates while an sftp run holds the slot", async () => {
      // Nobody syncs the mount on an sftp exchange, so the run in the slot says
      // nothing about where the key may be written.
      const root = scratchDir("fingerprint-live-sftp");
      // The stub honors one delay for every child it is spawned as, so the
      // exchange child's hold on the slot is bounded by what the fingerprint
      // child below can wait out. The gate is read before that child spawns.
      const manager = makeSigningManager({ dataRoot: root, delayMs: 800 });
      armSftpConnection(manager);
      await manager.createJob(validSftpIntent());
      await expect(
        manager.resolveSigningFingerprint({
          identityLabel: "Agency A",
          exportCertificate: false,
        }),
      ).resolves.toMatchObject({ kind: "ok", created: true });
    });

    test("creates on the same layout with no run in the slot", async () => {
      // The gate is the live run, not the layout: on the default one-mount
      // console with nothing running, the key is created on demand.
      const root = scratchDir("fingerprint-idle-slot");
      const manager = makeSigningManager({ dataRoot: root });
      await expect(
        manager.resolveSigningFingerprint({
          identityLabel: "Agency A",
          exportCertificate: false,
        }),
      ).resolves.toMatchObject({ kind: "ok", created: true });
    });

    test("reads an identity already there while that run syncs the folder", async () => {
      // Only the create is refused. The key reached the folder after the run
      // started -- the only way both hold at once -- and it is on disk whatever
      // this request does, so withholding the fingerprint would leave the
      // operator unable to read the one they have.
      const root = scratchDir("fingerprint-live-read");
      const manager = makeSigningManager({ dataRoot: root, delayMs: 800 });
      await manager.createJob(validIntent());
      writeIdentity(root);
      await expect(
        manager.resolveSigningFingerprint({
          identityLabel: "Agency A",
          exportCertificate: false,
        }),
      ).resolves.toMatchObject({ kind: "ok", created: false });
    });
  });
});

// The hand-off's merge base is the configuration the operator opened, as the
// open read it. An `alcove.yaml` in the mount that nobody opened is not read at
// all, so an exchange authored in the console exports only what it composed.
describe("the mounted configuration as the hand-off's merge base", () => {
  /** A manager whose mounted working folder holds a command-line configuration
   * naming its own shared folder and a max-age policy, and its key file. */
  function managerOverMountedConfiguration(): {
    manager: JobManager;
    root: string;
  } {
    const rendezvousDir = scratchDir("rvz");
    const root = tempDataRoot("mounted-config");
    roots.push(root);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(
      path.join(root, "alcove.yaml"),
      stringifyYaml(
        snakeizeKeys({
          connection: { channel: "filedrop", path: "/srv/exchange" },
          linkageTerms: validLinkageTerms(),
          authentication: { tokenMaxAgeDays: 30 },
        }),
      ),
    );
    fs.writeFileSync(
      path.join(root, ".alcove.key"),
      JSON.stringify({ sharedSecret: MOUNTED_SHARED_SECRET }),
      { mode: 0o600 },
    );
    const manager = new JobManager({
      dataRoot: root,
      binaryPath: STUB_CLI_PATH,
      jobRendezvousDir: rendezvousDir,
      childEnv: { STUB_FD3_EVENTS: JSON.stringify([RESULT_EVENT]) },
    });
    managers.push(manager);
    return { manager, root };
  }

  async function handoffTemplate(
    manager: JobManager,
    intent: JobFiledropExchangeIntent,
  ): Promise<string> {
    const id = await manager.createJob(intent);
    const handoff = manager.getJobHandoff(id)!;
    return handoff.template.kind === "config" ? handoff.template.yaml : "";
  }

  test("an exchange authored here keeps nothing from the mounted file", async () => {
    const { manager } = managerOverMountedConfiguration();
    manager.openMountedConfiguration();
    expect(await handoffTemplate(manager, validIntent())).not.toContain(
      "token_max_age_days",
    );
  });

  // A run of the opened file runs it in place, so its hand-off is the working
  // folder it ran, whatever the file held at the open.
  test("a run of the opened file hands off the working folder it ran", async () => {
    const { manager } = managerOverMountedConfiguration();
    manager.openMountedConfiguration();
    const id = await manager.createJob(openedIntent());
    expect(manager.getJobHandoff(id)!.template.kind).toBe("workingFolder");
  });

  test.each([
    ["changed after the open", true],
    ["never opened here", false],
  ])("a file %s runs as it stands", async (_label, openFirst) => {
    const { manager, root } = managerOverMountedConfiguration();
    if (openFirst) manager.openMountedConfiguration();
    const configPath = path.join(root, "alcove.yaml");
    fs.writeFileSync(
      configPath,
      fs
        .readFileSync(configPath, "utf8")
        .replace("/srv/exchange", "/srv/changed"),
    );
    const id = await manager.createJob(openedIntent());
    expect(manager.getJobHandoff(id)!.template.kind).toBe("workingFolder");
  });
});

describe("an opened configuration's own signing paths", () => {
  const OPERATOR_IDENTITY = "/home/operator/.alcove/identity.json";
  const OPERATOR_FOLDER = "/srv/exchange";

  /** A manager whose mounted configuration names the operator's own signing
   * identity under `mode`, and its key file. */
  function managerOverSignedConfiguration(
    mode: "certificate" | "none",
  ): JobManager {
    const root = tempDataRoot("signed-config");
    roots.push(root);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(
      path.join(root, "alcove.yaml"),
      stringifyYaml(
        snakeizeKeys({
          connection: { channel: "filedrop", path: OPERATOR_FOLDER },
          linkageTerms: validLinkageTerms(),
          signing: {
            mode,
            identityFile: OPERATOR_IDENTITY,
          },
        }),
      ),
    );
    fs.writeFileSync(
      path.join(root, ".alcove.key"),
      JSON.stringify({ sharedSecret: MOUNTED_SHARED_SECRET }),
      { mode: 0o600 },
    );
    const manager = new JobManager({
      dataRoot: root,
      binaryPath: STUB_CLI_PATH,
      jobRendezvousDir: scratchDir("rvz"),
      childEnv: { STUB_FD3_EVENTS: JSON.stringify([RESULT_EVENT]) },
    });
    managers.push(manager);
    manager.openMountedConfiguration();
    return manager;
  }

  function signedOpenedIntent(): JobFiledropExchangeIntent {
    return { ...openedIntent(), signing: { mode: "certificate" } };
  }

  // The run is of the file in place, which signs with the identity it names.
  test("a signed run of it is refused before anything is written", async () => {
    const manager = managerOverSignedConfiguration("certificate");
    const refusal = await manager
      .createJob(signedOpenedIntent())
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(MountedSigningIdentityMismatchError);
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("an unsigned run of it runs in place, its hand-off the working folder", async () => {
    const manager = managerOverSignedConfiguration("none");
    const id = await manager.createJob(openedIntent());
    expect(manager.getJobHandoff(id)!.template.kind).toBe("workingFolder");
  });
});

/** A secret of the canonical shape, distinct from {@link VALID_SHARED_SECRET},
 * standing for the one a command-line run left in the mounted key file. */
const MOUNTED_SHARED_SECRET = "B".repeat(42) + "A";

/** A filedrop intent for a run of the opened configuration: no secret, since
 * the run uses the key file beside the configuration. */
function openedIntent(): JobFiledropExchangeIntent {
  const { sharedSecret: _omitted, ...intent } = validIntent();
  return { ...intent, mountedConfigurationOpened: true };
}

// A run of the opened configuration continues the exchange under the key file
// beside it: the CLI is pointed at that file, which it rotates in place, and
// no secret is minted or written into the run's own folder.
describe("the key file beside the opened configuration", () => {
  /** A mounted working folder holding a configuration over `connection` and,
   * unless told otherwise, the given key-file body. */
  function mountWith(
    keyFile: string | undefined,
    connection: Record<string, unknown> = {
      channel: "filedrop",
      path: "/srv/exchange",
    },
  ): string {
    const root = tempDataRoot("opened-key");
    roots.push(root);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(
      path.join(root, "alcove.yaml"),
      stringifyYaml(
        snakeizeKeys({ connection, linkageTerms: validLinkageTerms() }),
      ),
    );
    if (keyFile !== undefined)
      fs.writeFileSync(path.join(root, ".alcove.key"), keyFile, {
        mode: 0o600,
      });
    return root;
  }

  /** A manager over `root` whose spawn is captured rather than run. */
  function capturingManager(root: string): {
    manager: JobManager;
    spawned: Array<{ configPath: string; keyPath: string }>;
  } {
    const spawned: Array<{ configPath: string; keyPath: string }> = [];
    vi.spyOn(cliDriver, "spawnExchangeJob").mockImplementation((args) => {
      spawned.push({ configPath: args.configPath, keyPath: args.keyPath });
      return { signal: () => true, isRunning: () => true };
    });
    const manager = new JobManager({
      dataRoot: root,
      binaryPath: STUB_CLI_PATH,
      jobRendezvousDir: scratchDir("rvz"),
    });
    managers.push(manager);
    return { manager, spawned };
  }

  test("an opened configuration's run uses the key file beside it", async () => {
    const root = mountWith(
      JSON.stringify({ sharedSecret: MOUNTED_SHARED_SECRET }),
    );
    const { manager, spawned } = capturingManager(root);
    manager.openMountedConfiguration();
    const id = await manager.createJob(openedIntent());
    expect(spawned).toHaveLength(1);
    expect(spawned[0].keyPath).toBe(path.join(root, ".alcove.key"));
    const record = manager.getJob(id)!;
    expect(fs.existsSync(path.join(record.workdir, ".alcove.key"))).toBe(false);
    expect(
      JSON.parse(fs.readFileSync(path.join(root, ".alcove.key"), "utf8")),
    ).toEqual({ sharedSecret: MOUNTED_SHARED_SECRET });
    expect(manager.getJobHandoff(id)?.keyFileBesideConfiguration).toBe(true);
  });

  test("an opened configuration naming a key_store runs with no key file, its composed configuration naming the same store", async () => {
    const keyStore = {
      backend: "vault",
      address: "https://vault.example.org:8200",
      path: "alcove/county",
      auth: {
        method: "kubernetes",
        role: "alcove-county",
        serviceAccountToken: "@/var/run/secrets/token",
      },
    };
    const root = mountWith(undefined);
    fs.writeFileSync(
      path.join(root, "alcove.yaml"),
      stringifyYaml(
        snakeizeKeys({
          connection: { channel: "filedrop", path: "/srv/exchange" },
          linkageTerms: validLinkageTerms(),
          keyStore,
        }),
      ),
    );
    const { manager, spawned } = capturingManager(root);
    expect(manager.openMountedConfiguration().keyFileFault).toBeUndefined();
    const id = await manager.createJob(openedIntent());
    expect(spawned).toHaveLength(1);
    expect(spawned[0].keyPath).toBe(path.join(root, ".alcove.key"));
    const composed = parseExchangeSpec(
      parseSensitiveYaml(
        fs.readFileSync(spawned[0].configPath, "utf8"),
        "composed configuration",
      ),
    );
    expect(composed.keyStore).toEqual(keyStore);
    const record = manager.getJob(id)!;
    expect(fs.existsSync(path.join(record.workdir, ".alcove.key"))).toBe(false);
    expect(fs.existsSync(path.join(root, ".alcove.key"))).toBe(false);
    expect(manager.getJobHandoff(id)).toMatchObject({
      usedKeyFile: false,
      keyFileBesideConfiguration: false,
    });
  });

  test("a signed run of an opened configuration holds the partner pin that file states", async () => {
    // The browser sends no partner pin; the run loads the file itself, whose
    // pin it checks the partner against.
    const root = tempDataRoot("opened-pin");
    roots.push(root);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(
      path.join(root, "alcove.yaml"),
      stringifyYaml(
        snakeizeKeys({
          connection: { channel: "filedrop", path: "/srv/exchange" },
          linkageTerms: validLinkageTerms(),
          signing: { mode: "none", partnerFingerprint: PARTNER_FINGERPRINT },
        }),
      ),
    );
    fs.writeFileSync(
      path.join(root, ".alcove.key"),
      JSON.stringify({ sharedSecret: MOUNTED_SHARED_SECRET }),
      { mode: 0o600 },
    );
    const { manager, spawned } = capturingManager(root);
    manager.openMountedConfiguration();
    const id = await manager.createJob({
      ...openedIntent(),
      signing: { mode: "certificate" },
    });
    expect(spawned).toHaveLength(1);
    expect(spawned[0].configPath).toBe(path.join(root, "alcove.yaml"));
    expect(fs.readFileSync(spawned[0].configPath, "utf8")).toContain(
      `partner_fingerprint: ${PARTNER_FINGERPRINT}`,
    );
    expect(manager.getJob(id)?.runsInWorkingFolder).toBe(true);
  });

  // A filedrop run of an opened file runs that file in place, which only a
  // filedrop configuration permits.
  test.each([
    [
      "sftp",
      {
        channel: "sftp",
        server: { host: "sftp.partner.example", username: "county" },
      },
    ],
    [
      "webrtc",
      {
        channel: "webrtc",
        role: "inviter",
        server: { host: "broker.example", port: 443, secure: true },
      },
    ],
  ] as const)(
    "a filedrop run of an opened %s configuration is refused before anything is written",
    async (_channel, connection) => {
      const root = mountWith(
        JSON.stringify({ sharedSecret: MOUNTED_SHARED_SECRET }),
        connection,
      );
      const { manager, spawned } = capturingManager(root);
      manager.openMountedConfiguration();
      await expect(manager.createJob(openedIntent())).rejects.toThrow(
        OpenedConfigurationNotRunnableError,
      );
      expect(spawned).toHaveLength(0);
      expect(manager.occupiedSlotId()).toBeNull();
      expect(fs.readdirSync(root).sort()).toEqual([
        ".alcove.key",
        "alcove.yaml",
      ]);
    },
  );

  // An sftp run of an opened file runs that file in place, which only an sftp
  // configuration permits.
  test("an sftp run of an opened filedrop configuration is refused before anything is written", async () => {
    const root = mountWith(
      JSON.stringify({ sharedSecret: MOUNTED_SHARED_SECRET }),
    );
    const { manager, spawned } = capturingManager(root);
    armSftpConnection(manager);
    manager.openMountedConfiguration();
    const { sharedSecret: _omitted, ...intent } = validSftpIntent();
    await expect(
      manager.createJob({ ...intent, mountedConfigurationOpened: true }),
    ).rejects.toThrow(OpenedConfigurationNotRunnableError);
    expect(spawned).toHaveLength(0);
    expect(manager.occupiedSlotId()).toBeNull();
    expect(fs.readdirSync(root).sort()).toEqual([".alcove.key", "alcove.yaml"]);
  });

  // A webrtc run of an opened file runs that file in place, which only a
  // webrtc configuration permits.
  test.each([
    [
      "sftp",
      {
        channel: "sftp",
        server: { host: "sftp.partner.example", username: "county" },
      },
    ],
    ["filedrop", { channel: "filedrop", path: "/srv/exchange" }],
  ] as const)(
    "a webrtc run of an opened %s configuration is refused before anything is written",
    async (_channel, connection) => {
      const root = mountWith(
        JSON.stringify({ sharedSecret: MOUNTED_SHARED_SECRET }),
        connection,
      );
      const { manager, spawned } = capturingManager(root);
      manager.openMountedConfiguration();
      await expect(
        manager.createJob(
          validWebrtcIntent({
            sharedSecret: undefined,
            mountedConfigurationOpened: true,
          }),
        ),
      ).rejects.toThrow(OpenedConfigurationNotRunnableError);
      expect(spawned).toHaveLength(0);
      expect(manager.occupiedSlotId()).toBeNull();
      expect(fs.readdirSync(root).sort()).toEqual([
        ".alcove.key",
        "alcove.yaml",
      ]);
    },
  );

  test("a key file stating its version, an expiry, and a rotation in flight is one the run accepts", async () => {
    // The CLI's reader takes an ISO expiry and rotation-in-flight instant, so
    // the console refuses no file the run itself would read.
    const root = mountWith(
      JSON.stringify({
        version: 1,
        sharedSecret: MOUNTED_SHARED_SECRET,
        expires: "2030-01-01T00:00:00.000Z",
        rotationInFlightSince: "2029-12-01T00:00:00.000Z",
      }),
    );
    const { manager, spawned } = capturingManager(root);
    await manager.createJob(openedIntent());
    expect(spawned[0].keyPath).toBe(path.join(root, ".alcove.key"));
  });

  test("a key file holding a field the run does not read is refused, as the run would refuse it", async () => {
    const root = mountWith(
      JSON.stringify({
        sharedSecret: MOUNTED_SHARED_SECRET,
        note: "kept by the operator",
      }),
    );
    const { manager, spawned } = capturingManager(root);
    await expect(manager.createJob(openedIntent())).rejects.toThrow(
      MountedKeyFileRefusedError,
    );
    expect(spawned).toHaveLength(0);
  });

  test("a key file recording a pending relay registration is one the run accepts", async () => {
    // The CLI writes relayRegistrationPendingSince after a rotation its relay
    // registrar has not confirmed, and reads it as an ISO 8601 instant.
    const root = mountWith(
      JSON.stringify({
        sharedSecret: MOUNTED_SHARED_SECRET,
        relayRegistrationPendingSince: "2029-12-01T00:00:00.000Z",
      }),
    );
    const { manager, spawned } = capturingManager(root);
    await manager.createJob(openedIntent());
    expect(spawned[0].keyPath).toBe(path.join(root, ".alcove.key"));
  });

  test("an exchange authored here still mints its own key file", async () => {
    const root = mountWith(
      JSON.stringify({ sharedSecret: MOUNTED_SHARED_SECRET }),
    );
    const { manager, spawned } = capturingManager(root);
    manager.openMountedConfiguration();
    const id = await manager.createJob(validIntent());
    const record = manager.getJob(id)!;
    const workdirKey = path.join(record.workdir, ".alcove.key");
    expect(spawned[0].keyPath).toBe(workdirKey);
    expect(JSON.parse(fs.readFileSync(workdirKey, "utf8"))).toEqual({
      sharedSecret: VALID_SHARED_SECRET,
    });
    expect(manager.getJobHandoff(id)?.keyFileBesideConfiguration).toBe(false);
  });

  test.each([
    ["absent", undefined],
    ["invalid", "not json"],
    ["invalid", JSON.stringify({ sharedSecret: "too-short" })],
    ["newer", JSON.stringify({ secret: MOUNTED_SHARED_SECRET })],
    [
      "invalid",
      JSON.stringify({ sharedSecret: MOUNTED_SHARED_SECRET, expires: "soon" }),
    ],
    [
      "invalid",
      JSON.stringify({
        sharedSecret: MOUNTED_SHARED_SECRET,
        rotationInFlightSince: "soon",
      }),
    ],
    [
      "invalid",
      JSON.stringify({
        sharedSecret: MOUNTED_SHARED_SECRET,
        relayRegistrationPendingSince: "soon",
      }),
    ],
    [
      "newer",
      JSON.stringify({ version: 3, sharedSecret: MOUNTED_SHARED_SECRET }),
    ],
  ] as const)(
    "refuses the run, before anything is written, when the key file is %s",
    async (fault, keyFile) => {
      const root = mountWith(keyFile);
      const { manager, spawned } = capturingManager(root);
      manager.openMountedConfiguration();
      const refusal = await manager
        .createJob(openedIntent())
        .catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(MountedKeyFileRefusedError);
      expect((refusal as MountedKeyFileRefusedError).fault).toBe(fault);
      expect(String((refusal as Error).message)).not.toContain(
        MOUNTED_SHARED_SECRET,
      );
      expect(spawned).toHaveLength(0);
      expect(manager.occupiedSlotId()).toBeNull();
      expect(
        fs
          .readdirSync(root)
          .filter((name) => name !== "alcove.yaml" && name !== ".alcove.key"),
      ).toEqual([]);
    },
  );

  test("a key file that is a directory is refused as invalid", async () => {
    const root = mountWith(undefined);
    fs.mkdirSync(path.join(root, ".alcove.key"));
    const { manager } = capturingManager(root);
    await expect(manager.createJob(openedIntent())).rejects.toMatchObject({
      fault: "invalid",
    });
  });

  test("a FIFO named .alcove.key is refused as invalid, without blocking", async () => {
    let mkfifoAvailable = true;
    const root = mountWith(undefined);
    try {
      execFileSync("mkfifo", [path.join(root, ".alcove.key")]);
    } catch {
      mkfifoAvailable = false;
    }
    if (!mkfifoAvailable) {
      console.warn("skipping FIFO test: mkfifo is not available");
      return;
    }
    const { manager, spawned } = capturingManager(root);
    const started = Date.now();
    await expect(manager.createJob(openedIntent())).rejects.toMatchObject({
      fault: "invalid",
    });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(spawned).toHaveLength(0);
  });

  test("a .alcove.key symlink to /dev/zero is refused as invalid, without blocking", async () => {
    if (!fs.existsSync("/dev/zero")) {
      console.warn("skipping /dev/zero test: /dev/zero is not available");
      return;
    }
    const root = mountWith(undefined);
    fs.symlinkSync("/dev/zero", path.join(root, ".alcove.key"));
    const { manager, spawned } = capturingManager(root);
    const started = Date.now();
    await expect(manager.createJob(openedIntent())).rejects.toMatchObject({
      fault: "invalid",
    });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(spawned).toHaveLength(0);
  });

  test("a key file over the size cap is refused as invalid", async () => {
    const root = mountWith("x".repeat(MAX_MOUNTED_KEY_FILE_BYTES + 1));
    const { manager, spawned } = capturingManager(root);
    await expect(manager.createJob(openedIntent())).rejects.toMatchObject({
      fault: "invalid",
    });
    expect(spawned).toHaveLength(0);
  });

  test("a well-formed key file padded past the size cap is refused as invalid", async () => {
    const padded =
      JSON.stringify({ sharedSecret: MOUNTED_SHARED_SECRET }) +
      " ".repeat(MAX_MOUNTED_KEY_FILE_BYTES + 1);
    const root = mountWith(padded);
    const { manager, spawned } = capturingManager(root);
    await expect(manager.createJob(openedIntent())).rejects.toMatchObject({
      fault: "invalid",
    });
    expect(spawned).toHaveLength(0);
  });

  test("no job-API answer for an opened run holds the mounted secret", async () => {
    const root = mountWith(
      JSON.stringify({ sharedSecret: MOUNTED_SHARED_SECRET }),
    );
    const manager = new JobManager({
      dataRoot: root,
      binaryPath: STUB_CLI_PATH,
      jobRendezvousDir: scratchDir("rvz"),
      childEnv: { STUB_FD3_EVENTS: JSON.stringify([RESULT_EVENT]) },
    });
    managers.push(manager);
    const opened = manager.openMountedConfiguration();
    fs.appendFileSync(path.join(root, "alcove.yaml"), "# edited\n");
    const id = await manager.createJob(openedIntent());
    const record = manager.getJob(id)!;
    await awaitTerminalEmitted(record);
    const answers = JSON.stringify([
      opened,
      manager.getJobView(id),
      manager.getJobHandoff(id),
      record.events,
    ]);
    expect(answers).not.toContain(MOUNTED_SHARED_SECRET);
  });
});
