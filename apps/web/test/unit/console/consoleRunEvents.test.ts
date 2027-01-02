import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { CONFIRMING_PROTOCOL_STAGE_ID } from "@alcove/exchange/exchange";
import { ProcessState } from "@alcove/psi/participant";
import { WARNING_SOURCES } from "@alcove/cli-contract";

import {
  JobApiRequestError,
  RelayedTerminalError,
  createServerJobReattachDriver,
} from "@psi/jobClient/serverJobExchangeDriver";
import {
  currentStageLabel,
  initialRun,
  partnerProgressLabel,
  psiProgressLabel,
} from "@exchange/exchangeRun";
import { buildRunEvents } from "@console/consoleRunEvents";

import type {
  FinalRunStatus,
  JobApiClient,
  JobRunStatus,
  JobStatusProbe,
} from "@psi/jobClient/serverJobExchangeDriver";
import type { BuiltExchangeRecord } from "@alcove/records/exchangeRecord";
import type { RelayEvent } from "@alcove/console-job-api/relayEvent";
import type { RunFailure } from "@exchange/runFailure";
import type { RunOutputs } from "@psi/runOutputs";

/** What the post-terminal status read answers for a run these tests do not
 * exercise it on: no record pair, no teardown report, and the exit already
 * reconciled so the driver asks once and stops. */
const SETTLED_WITH_NOTHING: FinalRunStatus = {
  record: { available: false },
  transportTeardownOverran: false,
  exitReconciled: true,
};

/** Install an in-memory localStorage: the busy (409) re-attach reads and writes
 * the console's persisted attachment through it. */
function installStorage(): void {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: () => null,
    get length() {
      return store.size;
    },
  });
}

async function* scriptedStream(
  events: Array<RelayEvent>,
): AsyncIterable<RelayEvent> {
  for (const event of events) {
    await Promise.resolve();
    yield event;
  }
}

/** A job API that answers the re-attach probe with `probe` and replays `replay`,
 * one completed run by default, or fails its stream with the error given,
 * recording the ids its stream was opened for. */
function reattachClient(
  probe: JobStatusProbe,
  replay: Array<RelayEvent> | Error = [
    { v: 1, type: "result", resultWritten: true },
  ],
) {
  const streamedIds: Array<string> = [];
  const client: JobApiClient = {
    createJob: () => Promise.reject(new Error("re-attach never creates")),
    openEventStream: (jobId) => {
      streamedIds.push(jobId);
      if (replay instanceof Error) throw replay;
      return scriptedStream(replay);
    },
    cancelJob: () => Promise.resolve(),
    deleteJob: () => Promise.resolve(),
    fetchJobStatus: () => Promise.resolve(probe),
    fetchFinalRunStatus: () => Promise.resolve(SETTLED_WITH_NOTHING),
  };
  return { client, streamedIds };
}

/** Apply a React `SetStateAction` the way `useState` would, so the callbacks'
 * updater form is exercised rather than restated. */
function applied<T>(current: T, update: T | ((current: T) => T)): T {
  return typeof update === "function"
    ? (update as (current: T) => T)(current)
    : update;
}

/** One console seat's run state behind the callbacks, backed by plain values.
 * `probe` is what the busy (409) re-attach finds when it looks for a live job,
 * and `replay` that job's events. */
function seat(
  probe: JobStatusProbe = { kind: "gone" },
  replay?: Array<RelayEvent> | Error,
) {
  const state = {
    run: initialRun(),
    outputs: undefined as RunOutputs | undefined,
    failure: undefined as RunFailure | undefined,
    rotatedSecret: undefined as string | undefined,
    warnings: [] as Array<string>,
    notices: [] as Array<string>,
    reattached: undefined as JobRunStatus | undefined,
    reattaching: false,
    jobId: undefined as string | undefined,
    released: false,
  };
  const raiseFailure = vi.fn();
  const offerRunRecord = vi.fn();
  const { client, streamedIds } = reattachClient(probe, replay);
  const events = buildRunEvents({
    signal: new AbortController().signal,
    seat: "inviter",
    channel: "sftp",
    client,
    raiseFailure,
    setFailure: (update) => {
      state.failure = applied(state.failure, update);
    },
    setRun: (update) => {
      state.run = applied(state.run, update);
    },
    setOutputs: (update) => {
      state.outputs = applied(state.outputs, update);
    },
    setRotatedSecret: (update) => {
      state.rotatedSecret = applied(state.rotatedSecret, update);
    },
    setWarnings: (update) => {
      state.warnings = applied(state.warnings, update);
    },
    setNotices: (update) => {
      state.notices = applied(state.notices, update);
    },
    setReattached: (update) => {
      state.reattached = applied(state.reattached, update);
    },
    setReattaching: (update) => {
      state.reattaching = applied(state.reattaching, update);
    },
    setJobId: (id) => {
      state.jobId = id;
    },
    releaseJob: () => {
      state.released = true;
    },
    offerRunRecord,
  });
  return { state, events, raiseFailure, offerRunRecord, streamedIds };
}

/** The dev-gated devtools sink `onError` writes the raw error to. Held so the
 * suite's output stays clean and the gating itself is asserted rather than
 * silenced. */
let devtoolsSink: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  devtoolsSink = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("buildRunEvents", () => {
  test("advances the run model through the lifecycle's stage events", () => {
    const { state, events } = seat();

    events.onStages([
      { id: "one", label: "One", state: ProcessState.Working },
      { id: "two", label: "Two", state: ProcessState.Working },
    ]);
    events.onStage("two");

    expect(state.run.stages.map((stage) => stage.id)).toEqual(["one", "two"]);
    expect(state.run.stageId).toBe("two");
    expect(state.run.failed).toBe(false);
  });

  test("folds each PSI progress report onto the run model", () => {
    // The reporter is called from the exchange's own call path, so the
    // callback's whole job is to fold the report into the state the status
    // panel renders from, opening the line on a start and closing it on a
    // settle.
    const { state, events } = seat();

    events.onPsiProgress?.({
      operation: "createServerSetup",
      elements: 1204,
      state: "started",
    });
    expect(psiProgressLabel(state.run, new Date())).toBe(
      "Step 1 of 2, working",
    );

    events.onPsiProgress?.({
      operation: "createServerSetup",
      elements: 1204,
      state: "finished",
      durationMs: 4000,
    });

    expect(psiProgressLabel(state.run, new Date())).toBeUndefined();
  });

  test("a partner reached with no connection open replaces Getting ready until the first protocol stage", () => {
    const { state, events } = seat();
    expect(currentStageLabel(state.run)).toBe("Getting ready");

    events.onPartnerReached?.();
    expect(currentStageLabel(state.run)).toBe(
      "Reached your partner. Trying to connect to them",
    );

    events.onStage(CONFIRMING_PROTOCOL_STAGE_ID);
    expect(currentStageLabel(state.run)).toBe("Checking settings match");
    expect(state.run.visits[0].label).toBe("Getting ready");
  });

  test("folds the partner's figure, and its clear, onto the run model", () => {
    const { state, events } = seat();

    events.onPartnerProgress?.(40);
    expect(partnerProgressLabel(state.run)).toBe(
      "Waiting for your partner: their current calculation is 40% done",
    );
    events.onPartnerProgress?.(undefined);
    expect(partnerProgressLabel(state.run)).toBeUndefined();
  });

  test("folds this party's own step from the CLI, and its clear, onto the run model", () => {
    const { state, events } = seat();

    events.onOwnProgress?.({ step: "second", minutesLeft: 0 });
    expect(psiProgressLabel(state.run, new Date())).toBe(
      "Step 2 of 2, less than a minute left",
    );
    events.onOwnProgress?.(undefined);
    expect(psiProgressLabel(state.run, new Date())).toBeUndefined();
  });

  test("folds a stopped run that is saving its record onto the run model", () => {
    const { state, events } = seat();

    events.onFinishingRecord?.();
    expect(state.run.finishingRecord).toBe(true);
  });

  test("folds a wait on the partner, and its end, onto the run model", () => {
    const { state, events } = seat();

    events.onPartnerWait?.(true);
    expect(partnerProgressLabel(state.run)).toBe("Waiting for your partner");
    events.onPartnerWait?.(false);
    expect(partnerProgressLabel(state.run)).toBeUndefined();
  });

  test("the first-round count's line names the count", () => {
    const { state, events } = seat();

    events.onPsiProgress?.({
      operation: "countFirstRoundValues",
      elements: 16_131_937,
      state: "started",
    });
    expect(psiProgressLabel(state.run, new Date())).toBe(
      "Counting the values to send",
    );
  });

  test("a failure is raised with the alcove.yaml the console stated for the run", () => {
    const { events, raiseFailure } = seat();
    const error = new RelayedTerminalError("the run failed");
    const configuration = { openedConfiguration: { keyStoreNamed: true } };

    events.onRunConfiguration?.(configuration);
    events.onError({ category: "exchange", error });

    expect(raiseFailure).toHaveBeenCalledWith("exchange", error, configuration);
  });

  test.each([
    { category: "config", raised: "exchange", retry: "offered" },
    { category: "security", raised: "exchange", retry: "offered" },
    { category: "output", raised: "output", retry: "withheld" },
  ] as const)(
    "a $category failure of the run a busy create re-attached to states nothing the run said",
    async ({ category, raised, retry }) => {
      installStorage();
      const { state, events, raiseFailure } = seat(
        { kind: "live", status: "running", keptConfiguration: true },
        [{ v: 1, type: "error", category, message: "it failed" }],
      );

      events.onError({
        category: "exchange",
        error: new JobApiRequestError(409, "busy", "job-live"),
      });

      await vi.waitFor(() =>
        expect(state.failure).toEqual({
          category: raised,
          title: "That exchange has stopped",
          message: "The start page shows why, and what to do next.",
          retry,
        }),
      );
      expect(state.run.failed).toBe(true);
      expect(raiseFailure).not.toHaveBeenCalled();
    },
  );

  test("losing the events of the run a busy create re-attached to does not say it stopped", async () => {
    installStorage();
    const { state, events, raiseFailure } = seat(
      { kind: "live", status: "running" },
      [],
    );

    events.onError({
      category: "exchange",
      error: new JobApiRequestError(409, "busy", "job-live"),
    });

    await vi.waitFor(() =>
      expect(state.failure).toEqual({
        category: "exchange",
        title: "This page lost its connection to that exchange",
        message:
          "It may still be running. The start page shows where it stands.",
        retry: "withheld",
      }),
    );
    expect(raiseFailure).not.toHaveBeenCalled();
  });

  test("losing the events of a console run started here does not say it stopped", () => {
    const { state, events, raiseFailure } = seat();

    events.onRunConfiguration?.({});
    events.onError({ category: "exchange", error: new Error("lost") });

    expect(state.failure).toEqual({
      category: "exchange",
      title: "This page lost its connection to this exchange",
      message: "It may still be running. The start page shows where it stands.",
      connectionLost: true,
      retry: "withheld",
    });
    expect(state.released).toBe(false);
    expect(state.run.failed).toBe(true);
    expect(raiseFailure).not.toHaveBeenCalled();
  });

  test("a console run started here that the console no longer has does not read as failed", () => {
    const { state, events, raiseFailure } = seat();

    events.onRunConfiguration?.({});
    events.onError({
      category: "exchange",
      error: new JobApiRequestError(404, "no such job"),
    });

    expect(state.failure).toEqual({
      category: "exchange",
      title: "The console no longer has this exchange",
      message:
        "It was discarded, or the console restarted. It may have sent your " +
        "data to your partner, so check with them before you run it again.",
      runGone: true,
      retry: "offered",
    });
    expect(state.released).toBe(true);
    expect(state.run.failed).toBe(true);
    expect(raiseFailure).not.toHaveBeenCalled();
  });

  test("a create the console answers 404 made no run to lose", () => {
    const { events, raiseFailure } = seat();
    const error = new JobApiRequestError(404, "no such route");

    events.onError({ category: "exchange", error });

    expect(raiseFailure).toHaveBeenCalledWith("exchange", error, {});
  });

  test("a run the console no longer has once re-attached to leaves the retry offered", async () => {
    installStorage();
    const { state, events, raiseFailure } = seat(
      { kind: "live", status: "running" },
      new JobApiRequestError(404, "no such job"),
    );

    events.onError({
      category: "exchange",
      error: new JobApiRequestError(409, "busy", "job-live"),
    });

    await vi.waitFor(() =>
      expect(state.failure).toEqual({
        category: "exchange",
        title: "The console no longer has that exchange",
        message:
          "It was discarded, or the console restarted. It may have sent your " +
          "data to your partner, so check with them before you run it again.",
        runGone: true,
        retry: "offered",
      }),
    );
    expect(state.released).toBe(true);
    expect(state.jobId).toBe("job-live");
    expect(raiseFailure).not.toHaveBeenCalled();
  });

  test("a result sets the outputs and finishes the run", () => {
    const { state, events } = seat();
    const outputs: RunOutputs = { kind: "withheld" };

    events.onResult(outputs);

    expect(state.outputs).toBe(outputs);
    expect(state.run.finishedAt).toBeInstanceOf(Date);
    expect(state.run.failed).toBe(false);
  });

  test("an in-browser result holds the secret the run rotated to", () => {
    const { state, events } = seat();

    events.onResult({ kind: "withheld" }, { rotatedSecret: "rotated" });

    expect(state.rotatedSecret).toBe("rotated");
  });

  test("a console-conducted result clears any rotated secret held", () => {
    const { state, events } = seat();
    state.rotatedSecret = "earlier";

    events.onResult({ kind: "withheld" });

    expect(state.rotatedSecret).toBeUndefined();
  });

  test("a warning is escaped once at the shared display boundary", () => {
    const { state, events } = seat();

    events.onWarning?.("a partner file called back\\slash[31m");

    expect(state.warnings).toEqual([
      "a partner file called back\\\\slash\\x1b[31m",
    ]);
  });

  test("a notice is escaped once at the same boundary and is not a warning", () => {
    const { state, events } = seat();

    events.onNotice?.("a partner file called back\\slash\u001b[31m");

    expect(state.notices).toEqual([
      "a partner file called back\\\\slash\\x1b[31m",
    ]);
    expect(state.warnings).toEqual([]);
  });

  test("a withdrawn line leaves the warnings or the notices, whichever hold it", () => {
    const { state, events } = seat();
    for (const message of ["kept", "taken back"]) {
      events.onWarning?.(message);
      events.onNotice?.(message);
    }

    events.onWarningWithdrawn?.("taken back");

    expect(state.warnings).toEqual(["kept"]);
    expect(state.notices).toEqual(["kept"]);
  });

  test("a seat that holds no notices leaves the driver to raise them as warnings", () => {
    const events = buildRunEvents({
      signal: new AbortController().signal,
      seat: "inviter",
      channel: "sftp",
      client: reattachClient({ kind: "gone" }).client,
      raiseFailure: vi.fn(),
      setFailure: vi.fn(),
      setRun: vi.fn(),
      setOutputs: vi.fn(),
      setWarnings: vi.fn(),
      setReattached: vi.fn(),
      setReattaching: vi.fn(),
      setJobId: vi.fn(),
      releaseJob: vi.fn(),
    });

    expect(events.onNotice).toBeUndefined();
  });

  test("a relayed line of an information source reaches the notices, and every other line the warnings", async () => {
    const { state, events } = seat();
    const lines = WARNING_SOURCES.map((source) => ({
      v: 1,
      type: "warning" as const,
      source,
      message: `line from ${source}`,
    }));
    const client: JobApiClient = {
      ...reattachClient({ kind: "gone" }).client,
      openEventStream: () =>
        scriptedStream([
          ...lines,
          { v: 1, type: "warning", message: "line with no source" },
        ]),
    };

    await createServerJobReattachDriver("job-1", client).run(events);

    expect(state.notices).toEqual([
      "line from termsExchange",
      "line from partnerCertificatePinned",
      "line from resolvedCardinality",
      "line from pairTableAdvisory",
      "line from undeclaredColumns",
      "line from payloadReceiveTaken",
      "line from writeWithoutRenaming",
      "line from invitationRelayEnrollment",
      "line from networkProxy",
      "line from slowerMatching",
      "line from sessionPerPoll",
      "line from fieldsReadAsTyped",
      "line from datesNotRead",
      "line from foundColumnsWithNoMatch",
      "line from cleaningNotSaved",
    ]);
    expect(state.warnings).toEqual([
      ...WARNING_SOURCES.filter(
        (source) => !state.notices.includes(`line from ${source}`),
      ).map((source) => `line from ${source}`),
      "line with no source",
    ]);
    expect(state.warnings).toContain("line from hostKeyDivergence");
    expect(state.warnings).toContain("line from persistenceLoss");
  });

  test("a non-busy failure raises the seat's alert", () => {
    const { state, events, raiseFailure } = seat();
    const error = new Error("transport died");

    events.onError({ category: "exchange", error });

    expect(raiseFailure).toHaveBeenCalledWith("exchange", error, {});
    expect(state.reattaching).toBe(false);
    // The raw error object reaches devtools, where a developer can expand its
    // cause chain; the operator's alert is composed separately at the seat.
    expect(devtoolsSink).toHaveBeenCalledWith(error);
  });

  test("a failure holding a run's record offers it beside the alert", () => {
    const { events, raiseFailure, offerRunRecord } = seat();
    const error = new Error("peer closed after the payload send");
    const record = {
      record: { outcome: "receipt-swap-terminated" },
      keys: {},
    } as unknown as BuiltExchangeRecord;

    events.onError({ category: "exchange", error, record });

    expect(offerRunRecord).toHaveBeenCalledExactlyOnceWith(record);
    expect(raiseFailure).toHaveBeenCalledWith("exchange", error, {});
  });

  test("a failure holding no record offers none", () => {
    const { events, offerRunRecord } = seat();

    events.onError({ category: "exchange", error: new Error("no send yet") });

    expect(offerRunRecord).not.toHaveBeenCalled();
  });

  test("a production build with diagnostics off puts no raw error on the console", () => {
    // The suite otherwise runs under vitest's dev-true default, which is why
    // the test above sees the raw error at devtools; a deployed client with no
    // diagnostics toggle set is the disclosure property this pins; only the
    // diagnostics gate's own test (utils/diagnostics.test.ts) covered the
    // sink's off behavior before this, never a real onError call.
    vi.stubEnv("DEV", false);
    vi.stubGlobal("localStorage", { getItem: () => null });
    const { events, raiseFailure } = seat();
    const error = new Error("transport died, partner said: attacker payload");

    events.onError({ category: "exchange", error });

    expect(raiseFailure).toHaveBeenCalledWith("exchange", error, {});
    expect(devtoolsSink).not.toHaveBeenCalled();
  });

  test("a busy create re-attaches onto the same callbacks instead of alerting", async () => {
    installStorage();
    const { state, events, raiseFailure, streamedIds } = seat({
      kind: "live",
      status: "running",
    });

    events.onError({
      category: "exchange",
      error: new JobApiRequestError(409, "busy", "job-live"),
    });
    await vi.waitFor(() => expect(state.outputs).toBeDefined());

    expect(streamedIds).toEqual(["job-live"]);
    expect(state.jobId).toBe("job-live");
    expect(state.reattached).toBe("running");
    expect(state.reattaching).toBe(false);
    expect(raiseFailure).not.toHaveBeenCalled();
  });

  test("a busy create with no live job to re-attach to falls back to the alert", async () => {
    installStorage();
    const { state, events, raiseFailure, streamedIds } = seat({ kind: "gone" });
    const error = new JobApiRequestError(409, "busy", "job-dead");

    events.onError({ category: "exchange", error });
    await vi.waitFor(() => expect(raiseFailure).toHaveBeenCalled());

    expect(streamedIds).toEqual([]);
    expect(raiseFailure).toHaveBeenCalledWith("exchange", error, {});
    expect(state.reattaching).toBe(false);
    expect(state.jobId).toBeUndefined();
  });
});
