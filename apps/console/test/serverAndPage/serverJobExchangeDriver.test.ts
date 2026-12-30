import { afterEach, describe, expect, test, vi } from "vitest";

import {
  minimalExchangeResult,
  minimalPreparedExchange,
} from "@alcove/exchange/testing/minimalExchange";
import { ProcessState } from "@alcove/psi/participant";

import {
  JobAcceptanceChoicesRefusedError,
  JobApiRequestError,
  MAX_EVENT_STREAM_FRAME_CHARS,
  RelayedSelfExplainingError,
  RelayedTerminalError,
  createFetchJobApiClient,
  createServerJobExchangeDriver,
  createServerJobReattachDriver,
  createServerJobZeroSetupDriver,
  fetchSftpConnection,
  fetchSlotOccupancy,
  unknownFrameNotice,
} from "@psi/jobClient/serverJobExchangeDriver";
import { initialRun, runWithStage, runWithStages } from "@exchange/exchangeRun";
import { FD3_LINE_CAP } from "@jobs/cliDriver";
import { MAX_JOB_STATUS_RESPONSE_BYTES } from "@psi/jobClient/jobApiBody";
import { WAITING_STAGE_ID } from "@psi/waitingStage";
import { buildRunOutputs } from "@psi/runOutputs";
import { completionOutcome } from "@exchange/RunSurface";

import { VALID_SHARED_SECRET, validLinkageTerms } from "../utils/jobFixtures";

import type {
  FinalRunStatus,
  JobApiClient,
  RecordAvailability,
  ServerJobAcceptanceDriverConfig,
  ServerJobExchangeDriverConfig,
  ServerJobZeroSetupDriverConfig,
} from "@psi/jobClient/serverJobExchangeDriver";
import type { ObjectUrls, RunOutputs } from "@psi/runOutputs";
import type { ExchangeResult } from "@alcove/exchange/exchange";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { RelayEvent } from "@alcove/console-job-api/relayEvent";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import type { WorkingFolderExchangeFileName } from "@alcove/console-job-api/consoleInvitation";

/** The inline CSV content the reused config holds; the driver maps an `inline`
 * input source to the intent's `inputCsv` arm. */
const CONFIG_INPUT_CSV = "ssn\n111223334\n";

/** The construction-time config every test reuses (a filedrop transport unless
 * a test overrides it); the driver only passes it into the intent, so its
 * values are never validated here. */
function driverConfig(): ServerJobExchangeDriverConfig {
  return {
    transport: { channel: "filedrop" },
    side: "inviter",
    linkageTerms: validLinkageTerms(),
    sharedSecret: VALID_SHARED_SECRET,
    inputSource: { kind: "inline", csv: CONFIG_INPUT_CSV },
  };
}

function driverEvents(signal: AbortSignal) {
  return {
    signal,
    onStages: vi.fn(),
    onStage: vi.fn(),
    onResult: vi.fn(),
    onError: vi.fn(),
  };
}

/** What the post-terminal status read answers where a test drives neither the
 * record pair nor the teardown report: nothing to offer, and the exit already
 * reconciled so the driver asks once and stops. */
const SETTLED_WITH_NOTHING: FinalRunStatus = {
  record: { available: false },
  transportTeardownOverran: false,
  exitReconciled: true,
};

/** Wrap a scripted RelayEvent sequence in an async iterable so a run consumes it
 * exactly as it would a live stream. */
async function* scriptedStream(
  events: Array<RelayEvent>,
): AsyncIterable<RelayEvent> {
  for (const event of events) {
    // Yield on a microtask as a real network stream does, so a mid-stream abort
    // lands between events rather than all at once.
    await Promise.resolve();
    yield event;
  }
}

/** A {@link JobApiClient} whose event stream is a fixed script, capturing the
 * intent it was asked to create and each cancel it received. The record
 * availability defaults to unavailable; a test that exercises the record set
 * passes an availability (or a function that throws to script a failed query).
 * The post-terminal read reports no teardown leftovers and a reconciled exit
 * unless `teardown` says otherwise. */
function scriptedClient(
  events: Array<RelayEvent>,
  availability: RecordAvailability | (() => Promise<RecordAvailability>) = {
    available: false,
  },
  teardown: Partial<Omit<FinalRunStatus, "record">> = {},
) {
  const createdIntents: Array<unknown> = [];
  const cancelledIds: Array<string> = [];
  const deletedIds: Array<string> = [];
  const client: JobApiClient = {
    createJob: (intent) => {
      createdIntents.push(intent);
      return Promise.resolve({ id: "job-1", filesKept: [] });
    },
    openEventStream: () => scriptedStream(events),
    cancelJob: (jobId) => {
      cancelledIds.push(jobId);
      return Promise.resolve();
    },
    deleteJob: (jobId) => {
      deletedIds.push(jobId);
      return Promise.resolve();
    },
    fetchJobStatus: () => Promise.resolve({ kind: "live", status: "running" }),
    fetchFinalRunStatus: async () => ({
      record:
        typeof availability === "function"
          ? await availability()
          : availability,
      transportTeardownOverran: teardown.transportTeardownOverran === true,
      exitReconciled: teardown.exitReconciled !== false,
    }),
  };
  return { client, createdIntents, cancelledIds, deletedIds };
}

function stages(...ids: Array<string>): RelayEvent {
  return {
    v: 1,
    type: "stages",
    stages: ids.map((id) => ({ id, label: id })),
  };
}

function stage(id: string): RelayEvent {
  return { v: 1, type: "stage", id, label: id };
}

function stageEnd(id: string, durationMs: number): RelayEvent {
  return { v: 1, type: "stageEnd", id, durationMs };
}

function metrics(): RelayEvent {
  return {
    v: 1,
    type: "metrics",
    recordsProcessed: 1000,
    transportRetries: 0,
    reconnects: 1,
  };
}

function result(resultWritten: boolean): RelayEvent {
  return { v: 1, type: "result", resultWritten };
}

/** The count-only terminal event: no result file was written, and the count the
 * run reported rides the same event with the provenance that decides whether the
 * surface caveats it (docs/spec/CLI_EVENTS.md, `result`). */
function countOnlyResult(
  intersectionCount: number,
  countReportedByPartner = false,
): RelayEvent {
  return {
    v: 1,
    type: "result",
    resultWritten: false,
    intersectionCount,
    countReportedByPartner,
  };
}

/** The result download url a `matched` outputs shape has, and undefined for
 * the two shapes that have no result file at all -- so an assertion reads the field
 * it means without restating the narrowing at every call site. */
function resultsUrlOf(outputs: RunOutputs): string | undefined {
  return outputs.kind === "matched" ? outputs.resultsUrl : undefined;
}

/** The count a `counted` outputs shape has, and undefined for the other two. */
function countOf(outputs: RunOutputs): number | undefined {
  return outputs.kind === "counted" ? outputs.intersectionCount : undefined;
}

function errorEvent(category: string, message: string): RelayEvent {
  return { v: 1, type: "error", category, message };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("createServerJobExchangeDriver event mapping", () => {
  test("forwards stages then each stage id in order", async () => {
    const { client } = scriptedClient([
      stages("prepare", "exchange", "finish"),
      stage("prepare"),
      stage("exchange"),
      stage("finish"),
      result(true),
    ]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    expect(events.onStages).toHaveBeenCalledTimes(1);
    expect(events.onStages).toHaveBeenCalledWith([
      { id: "prepare", label: "prepare", state: ProcessState.BeforeStart },
      { id: "exchange", label: "exchange", state: ProcessState.BeforeStart },
      { id: "finish", label: "finish", state: ProcessState.BeforeStart },
    ]);
    expect(events.onStage.mock.calls.map((call) => call[0])).toEqual([
      "prepare",
      "exchange",
      "finish",
    ]);
    expect(events.onStage.mock.invocationCallOrder.at(-1)).toBeLessThan(
      events.onResult.mock.invocationCallOrder[0],
    );
  });

  test("consumes stageEnd and metrics events, then still delivers the result", async () => {
    const { client } = scriptedClient([
      stages("prepare", "exchange"),
      stage("prepare"),
      stageEnd("prepare", 12),
      stage("exchange"),
      stageEnd("exchange", 34),
      metrics(),
      result(true),
    ]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    // stageEnd and metrics have no lifecycle mapping: they are neither dropped
    // as unknown nor treated as an error, so the run reaches its terminal result.
    expect(events.onError).not.toHaveBeenCalled();
    expect(events.onResult).toHaveBeenCalledTimes(1);
    expect(events.onStage.mock.calls.map((call) => call[0])).toEqual([
      "prepare",
      "exchange",
    ]);
  });

  test("a waitingForPartner event enters the waiting stage at the time the console took it in", async () => {
    const relayedAt = "2026-07-08T14:32:00.000Z";
    const { client } = scriptedClient([
      { v: 1, type: "waitingForPartner", relayedAt },
      { v: 1, type: "stage", id: "confirming protocol", label: "Confirming" },
      result(true),
    ]);
    const events = driverEvents(new AbortController().signal);

    await createServerJobExchangeDriver(driverConfig(), client).run(events);

    expect(vi.mocked(events.onStage).mock.calls).toEqual([
      [WAITING_STAGE_ID, new Date(relayedAt)],
      ["confirming protocol", undefined],
    ]);
  });

  test.each([
    [
      "the run's page",
      (client: JobApiClient) =>
        createServerJobExchangeDriver(driverConfig(), client),
    ],
    [
      "a page that attaches again",
      (client: JobApiClient) => createServerJobReattachDriver("job-1", client),
    ],
  ])(
    "a late or repeated waitingForPartner event changes nothing on %s",
    async (_, driverOf) => {
      const waiting = { v: 1, type: "waitingForPartner" } as const;
      const runAfter = async (script: Array<RelayEvent>) => {
        const { client } = scriptedClient([...script, result(true)]);
        const signal = new AbortController().signal;
        let run = initialRun();
        const at = new Date(0);
        await driverOf(client).run({
          ...driverEvents(signal),
          onStages: (list) => (run = runWithStages(run, list)),
          onStage: (id) => (run = runWithStage(run, id, at)),
        });
        return run;
      };
      const [listed, first, second] = [
        stages("confirming protocol", "stage 1 / 2", "stage 2 / 2"),
        stage("confirming protocol"),
        stage("stage 1 / 2"),
      ];
      const expected = await runAfter([waiting, listed, first, second]);
      expect(expected.stageId).toBe("stage 1 / 2");
      expect(
        await runAfter([
          waiting,
          waiting,
          listed,
          first,
          waiting,
          second,
          waiting,
        ]),
      ).toEqual(expected);
      expect(await runAfter([listed, first, second, waiting])).toEqual(
        await runAfter([listed, first, second]),
      );
    },
  );

  test("a CLI that sends no waitingForPartner event enters no waiting stage", async () => {
    const { client } = scriptedClient([
      { v: 1, type: "stage", id: "confirming protocol", label: "Confirming" },
      result(true),
    ]);
    const events = driverEvents(new AbortController().signal);

    await createServerJobExchangeDriver(driverConfig(), client).run(events);

    expect(vi.mocked(events.onStage).mock.calls).toEqual([
      ["confirming protocol", undefined],
    ]);
  });

  test("a partnerReached event reaches onPartnerReached", async () => {
    const { client } = scriptedClient([
      { v: 1, type: "partnerReached" },
      result(true),
    ]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const onPartnerReached = vi.fn();

    await driver.run({
      ...driverEvents(new AbortController().signal),
      onPartnerReached,
    });

    expect(onPartnerReached).toHaveBeenCalledTimes(1);
  });

  test("a partnerProgress event reaches onPartnerProgress, and one with no figure clears it", async () => {
    const { client } = scriptedClient([
      { v: 1, type: "partnerProgress", percent: 40 },
      { v: 1, type: "partnerProgress" },
      result(true),
    ]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const onPartnerProgress = vi.fn();

    await driver.run({
      ...driverEvents(new AbortController().signal),
      onPartnerProgress,
    });

    expect(onPartnerProgress.mock.calls).toEqual([[40], [undefined]]);
  });

  test.each([101, -1, 4.5, "42", null])(
    "a relayed figure of %s never reaches onPartnerProgress",
    async (percent) => {
      const { client } = scriptedClient([
        { v: 1, type: "partnerProgress", percent },
        result(true),
      ]);
      const driver = createServerJobExchangeDriver(driverConfig(), client);
      const onPartnerProgress = vi.fn();

      await driver.run({
        ...driverEvents(new AbortController().signal),
        onPartnerProgress,
      });

      expect(onPartnerProgress.mock.calls).toEqual([[undefined]]);
    },
  );

  test("an ownProgress event reaches onOwnProgress, and one with no step or a bad one clears it", async () => {
    const step = { step: "first", key: 1, keys: 3, minutesLeft: 40 };
    const { client } = scriptedClient([
      { v: 1, type: "ownProgress", ...step },
      { v: 1, type: "ownProgress" },
      { v: 1, type: "ownProgress", ...step, minutesLeft: "40" },
      result(true),
    ]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const onOwnProgress = vi.fn();

    await driver.run({
      ...driverEvents(new AbortController().signal),
      onOwnProgress,
    });

    expect(onOwnProgress.mock.calls).toEqual([
      [step],
      [undefined],
      [undefined],
    ]);
  });

  test("a written result maps to onResult with the console result url", async () => {
    const { client } = scriptedClient([result(true)]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    expect(events.onError).not.toHaveBeenCalled();
    expect(events.onResult).toHaveBeenCalledTimes(1);
    const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
    expect(outputs.kind).not.toBe("withheld");
    expect(resultsUrlOf(outputs)).toBe("/api/jobs/job-1/result");
  });

  test.each([1204, 0])(
    "a written result's matchedRows of %i reaches the completion headline",
    async (matchedRows) => {
      const { client } = scriptedClient([{ ...result(true), matchedRows }]);
      const events = driverEvents(new AbortController().signal);

      await createServerJobExchangeDriver(driverConfig(), client).run(events);

      const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
      expect(outputs.kind).toBe("matched");
      expect(outputs.matchedRecordCount).toBe(matchedRows);
      expect(completionOutcome(outputs)).toEqual({
        count: matchedRows,
        label: "matched records",
      });
    },
  );

  test.each([
    ["absent", undefined],
    ["negative", -1],
    ["fractional", 2.5],
    ["a string", "12"],
    ["unsafe", Number.MAX_SAFE_INTEGER + 1],
  ])(
    "a written result whose matchedRows is %s states completion alone",
    async (_label, matchedRows) => {
      const { client } = scriptedClient([
        matchedRows === undefined
          ? result(true)
          : { ...result(true), matchedRows },
      ]);
      const events = driverEvents(new AbortController().signal);

      await createServerJobExchangeDriver(driverConfig(), client).run(events);

      const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
      expect(outputs.kind).toBe("matched");
      expect(resultsUrlOf(outputs)).toBe("/api/jobs/job-1/result");
      expect(outputs.matchedRecordCount).toBeUndefined();
      expect(completionOutcome(outputs)).toBeUndefined();
    },
  );

  test("a withheld result maps to the withheld outputs variant", async () => {
    const { client } = scriptedClient([result(false)]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    expect(events.onError).not.toHaveBeenCalled();
    const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
    expect(outputs.kind).toBe("withheld");
    expect(resultsUrlOf(outputs)).toBeUndefined();
  });

  test("a count-only result maps to the counted outputs, not the withheld ones", async () => {
    const { client } = scriptedClient([countOnlyResult(42)]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    expect(events.onError).not.toHaveBeenCalled();
    const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
    // The count is the run's whole result: nothing was withheld from this party,
    // and there is no result file on the console to point a download at.
    expect(outputs.kind).toBe("counted");
    expect(countOf(outputs)).toBe(42);
    expect(resultsUrlOf(outputs)).toBeUndefined();
    // The completion headline reads the counted shape's own field, so the count
    // must not also arrive as a matched-row figure.
    expect(outputs.matchedRecordCount).toBeUndefined();
  });

  test("the count's provenance rides the event onto the counted outputs", async () => {
    // The console operator reading a count it did not compute gets the same
    // trust-contingent caveat the CLI's own completion line has, so the seat
    // must survive the relay rather than being flattened to the local reading.
    const reported = scriptedClient([countOnlyResult(42, true)]);
    const reportedEvents = driverEvents(new AbortController().signal);
    await createServerJobExchangeDriver(driverConfig(), reported.client).run(
      reportedEvents,
    );
    expect(reportedEvents.onResult.mock.calls[0][0]).toMatchObject({
      kind: "counted",
      countReportedByPartner: true,
    });

    // A frame that omits the field renders the count as this party's own reading:
    // a caveat on a locally computed count would be a false statement about an
    // enforced outcome.
    const bare = scriptedClient([
      { v: 1, type: "result", resultWritten: false, intersectionCount: 42 },
    ]);
    const bareEvents = driverEvents(new AbortController().signal);
    await createServerJobExchangeDriver(driverConfig(), bare.client).run(
      bareEvents,
    );
    expect(bareEvents.onResult.mock.calls[0][0]).toMatchObject({
      kind: "counted",
      countReportedByPartner: false,
    });
  });

  test("a zero count is still a count, not a withheld result", async () => {
    // The field's presence is the discriminant, so an empty intersection reports
    // as the count-only outcome rather than falling into the withheld shape.
    const { client } = scriptedClient([countOnlyResult(0)]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
    expect(countOf(outputs)).toBe(0);
    expect(outputs.kind).not.toBe("withheld");
  });

  test("a malformed count falls back to the event's own resultWritten shape", async () => {
    // A frame outside the contract must not render a nonsense figure: the run is
    // reported by what resultWritten says, which here is a withheld result.
    const { client } = scriptedClient([
      { v: 1, type: "result", resultWritten: false, intersectionCount: -1 },
    ]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
    expect(countOf(outputs)).toBeUndefined();
    expect(outputs.kind).toBe("withheld");
  });

  test("a written result outranks a count the same event has", async () => {
    // An out-of-contract event: the contract states a count only on the
    // resultWritten:false arm (docs/spec/CLI_EVENTS.md, `result`). Reading the count
    // first would cost the operator the download link for a result the console did
    // write, so resultWritten stays the outer discriminant.
    const { client } = scriptedClient([
      { v: 1, type: "result", resultWritten: true, intersectionCount: 7 },
    ]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
    expect(resultsUrlOf(outputs)).toBe("/api/jobs/job-1/result");
    expect(countOf(outputs)).toBeUndefined();
    expect(outputs.kind).not.toBe("withheld");
  });

  test("the console seat passes the cluster summary through to its outputs", async () => {
    // The CLI states the same figures on an info log line no relay event holds,
    // so the terminal event is the only route to this seat: without the
    // forward, the console's completion panel can never state the grouping the
    // browser path already states.
    const entityClusters = {
      clusterCount: 2,
      localRows: 3,
      partnerRows: 3,
      shapes: [
        { localRows: 2, partnerRows: 2, distinctValues: 2, clusters: 1 },
        { localRows: 1, partnerRows: 1, distinctValues: 1, clusters: 1 },
      ],
    };
    const { client } = scriptedClient([{ ...result(true), entityClusters }]);
    const events = driverEvents(new AbortController().signal);

    await createServerJobExchangeDriver(driverConfig(), client).run(events);

    const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
    expect(outputs.kind === "matched" && outputs.entityClusters).toEqual(
      entityClusters,
    );
  });

  test.each([3, 4])(
    "the console seat takes key-exchange suite %i from the CLI's result event on every outcome",
    async (keyExchangeSuite) => {
      // The CLI logs the suite on an info line no relay event holds, so the
      // terminal event is this seat's one route to it.
      for (const terminal of [
        result(true),
        result(false),
        countOnlyResult(12),
      ]) {
        const { client } = scriptedClient([{ ...terminal, keyExchangeSuite }]);
        const events = driverEvents(new AbortController().signal);

        await createServerJobExchangeDriver(driverConfig(), client).run(events);

        const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
        expect(outputs.keyExchangeSuite).toBe(keyExchangeSuite);
      }
    },
  );

  test("a key-exchange suite this build does not implement, or none, leaves the outputs naming none", async () => {
    for (const keyExchangeSuite of [undefined, 5, "4", 3.5, null]) {
      const { client } = scriptedClient([
        {
          ...result(true),
          ...(keyExchangeSuite !== undefined && { keyExchangeSuite }),
        },
      ]);
      const events = driverEvents(new AbortController().signal);

      await createServerJobExchangeDriver(driverConfig(), client).run(events);

      const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
      expect("keyExchangeSuite" in outputs).toBe(false);
    }
  });

  test("a cluster summary the relay frame malforms leaves the panel stating none", async () => {
    // The relay forwards the CLI's fields verbatim, so every figure is checked
    // rather than assumed: a negative or fractional count, a missing shape
    // figure, or a non-array distribution leaves the seat stating no grouping
    // rather than a distribution missing part of itself.
    for (const entityClusters of [
      { clusterCount: -1, localRows: 1, partnerRows: 1, shapes: [] },
      { clusterCount: 1, localRows: 1.5, partnerRows: 1, shapes: [] },
      { clusterCount: 1, localRows: 1, partnerRows: 1 },
      {
        clusterCount: 1,
        localRows: 1,
        partnerRows: 1,
        shapes: [{ localRows: 1, partnerRows: 1, clusters: 1 }],
      },
      { clusterCount: 1, localRows: 1, partnerRows: 1, shapes: "2 x 2" },
      "two clusters",
      null,
    ]) {
      const { client } = scriptedClient([{ ...result(true), entityClusters }]);
      const events = driverEvents(new AbortController().signal);
      await createServerJobExchangeDriver(driverConfig(), client).run(events);
      const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
      expect(
        outputs.kind === "matched" ? outputs.entityClusters : undefined,
      ).toBeUndefined();
    }
  });

  test("a cluster summary whose shapes miss its own counts is dropped", async () => {
    // `@alcove/psi` composes the counts and the distribution from one pass over
    // the same clusters, so a frame whose halves disagree -- a positive cluster
    // count with no shapes, shapes short of the count, records the totals do
    // not reach -- is malformed, and the panel states no grouping rather than a
    // total the shapes beside it contradict.
    for (const entityClusters of [
      { clusterCount: 3, localRows: 1, partnerRows: 1, shapes: [] },
      {
        clusterCount: 2,
        localRows: 3,
        partnerRows: 3,
        shapes: [
          { localRows: 2, partnerRows: 2, distinctValues: 2, clusters: 1 },
        ],
      },
      {
        clusterCount: 1,
        localRows: 9,
        partnerRows: 1,
        shapes: [
          { localRows: 1, partnerRows: 1, distinctValues: 1, clusters: 1 },
        ],
      },
    ]) {
      const { client } = scriptedClient([{ ...result(true), entityClusters }]);
      const events = driverEvents(new AbortController().signal);
      await createServerJobExchangeDriver(driverConfig(), client).run(events);
      const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
      expect(
        outputs.kind === "matched" ? outputs.entityClusters : undefined,
      ).toBeUndefined();
    }
  });

  test("a cluster summary whose shapes account for its counts is kept", async () => {
    // A shape entry stands for every cluster of that shape, so the records it
    // names count once per cluster: four 1 x 1 clusters and one 3 x 2 reach the
    // 7 and 6 the summary states.
    const entityClusters = {
      clusterCount: 5,
      localRows: 7,
      partnerRows: 6,
      shapes: [
        { localRows: 3, partnerRows: 2, distinctValues: 2, clusters: 1 },
        { localRows: 1, partnerRows: 1, distinctValues: 1, clusters: 4 },
      ],
    };
    const { client } = scriptedClient([{ ...result(true), entityClusters }]);
    const events = driverEvents(new AbortController().signal);

    await createServerJobExchangeDriver(driverConfig(), client).run(events);

    const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
    expect(outputs.kind === "matched" && outputs.entityClusters).toEqual(
      entityClusters,
    );
  });

  test("a security error passes its category through VERBATIM", async () => {
    // The single most important fidelity requirement: a CLI-classified security
    // terminal must never be downgraded to the retryable 'exchange'.
    const { client } = scriptedClient([
      errorEvent("security", "key exchange authentication failed"),
    ]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    expect(events.onResult).not.toHaveBeenCalled();
    expect(events.onError).toHaveBeenCalledTimes(1);
    const failure = events.onError.mock.calls[0][0] as {
      category: string;
      error: unknown;
    };
    expect(failure.category).toBe("security");
    expect(failure.error).toBeInstanceOf(Error);
    expect((failure.error as Error).message).toBe(
      "key exchange authentication failed",
    );
  });

  test("a refusal marked as stating its own step arrives as one", async () => {
    // The seat picks its copy off the class, so the marker has to survive the
    // relay rather than being read again from the raw event at the alert.
    const { client } = scriptedClient([
      {
        ...errorEvent("security", "the partner's certificate is not the pin"),
        recoveryHint: true,
      },
    ]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    const failure = events.onError.mock.calls[0][0] as {
      category: string;
      error: unknown;
    };
    expect(failure.category).toBe("security");
    expect(failure.error).toBeInstanceOf(RelayedSelfExplainingError);
  });

  test("only the literal marker counts, so a forged shape claims nothing", async () => {
    // The field is an assurance a consumer acts on, so anything but the boolean
    // the CLI emits takes the class that shows fixed copy.
    for (const forged of ["true", 1, {}, null]) {
      const { client } = scriptedClient([
        { ...errorEvent("security", "unverifiable"), recoveryHint: forged },
      ]);
      const events = driverEvents(new AbortController().signal);
      await createServerJobExchangeDriver(driverConfig(), client).run(events);
      const failure = events.onError.mock.calls[0][0] as { error: unknown };
      expect(failure.error).toBeInstanceOf(RelayedTerminalError);
      expect(failure.error).not.toBeInstanceOf(RelayedSelfExplainingError);
    }
  });

  test("a relayed catalog cause and exit code reach the failure", async () => {
    const cause = {
      kind: "partner-never-arrived",
      channel: "filedrop",
      waitedMs: 90_000,
    };
    const { client } = scriptedClient([
      {
        ...errorEvent("exchange", "Your partner did not arrive."),
        recoveryHint: true,
        exitCode: 69,
        cause,
      },
    ]);
    const events = driverEvents(new AbortController().signal);
    await createServerJobExchangeDriver(driverConfig(), client).run(events);
    const failure = events.onError.mock.calls[0][0] as { error: unknown };
    expect(failure.error).toBeInstanceOf(RelayedSelfExplainingError);
    expect((failure.error as RelayedTerminalError).failureCause).toEqual(cause);
    expect((failure.error as RelayedTerminalError).exitCode).toBe(69);
  });

  test("a cause off the catalog and an exit code that is not a whole number are not read", async () => {
    const { client } = scriptedClient([
      {
        ...errorEvent("exchange", "the exchange stopped"),
        exitCode: "76",
        cause: { kind: "partner-refused" },
      },
    ]);
    const events = driverEvents(new AbortController().signal);
    await createServerJobExchangeDriver(driverConfig(), client).run(events);
    const failure = events.onError.mock.calls[0][0] as { error: unknown };
    expect(
      (failure.error as RelayedTerminalError).failureCause,
    ).toBeUndefined();
    expect((failure.error as RelayedTerminalError).exitCode).toBeUndefined();
  });

  test("an unmarked error stays the class that shows fixed copy", async () => {
    const { client } = scriptedClient([
      errorEvent("security", "key exchange authentication failed"),
    ]);
    const events = driverEvents(new AbortController().signal);
    await createServerJobExchangeDriver(driverConfig(), client).run(events);
    const failure = events.onError.mock.calls[0][0] as { error: unknown };
    expect(failure.error).toBeInstanceOf(RelayedTerminalError);
    expect(failure.error).not.toBeInstanceOf(RelayedSelfExplainingError);
  });

  test("a non-security error category also passes through unchanged", async () => {
    const { client } = scriptedClient([
      errorEvent("output", "could not write result"),
    ]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    const failure = events.onError.mock.calls[0][0] as { category: string };
    expect(failure.category).toBe("output");
  });

  test("an unknown error category falls back to 'exchange'", async () => {
    const { client } = scriptedClient([errorEvent("bogus", "something odd")]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    const failure = events.onError.mock.calls[0][0] as { category: string };
    expect(failure.category).toBe("exchange");
  });

  test("fires exactly one terminal and stops at it", async () => {
    // A stray event after the terminal result must not be mapped.
    const { client } = scriptedClient([
      result(true),
      stage("after-terminal"),
      errorEvent("exchange", "should be ignored"),
    ]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    expect(events.onResult).toHaveBeenCalledTimes(1);
    expect(events.onError).not.toHaveBeenCalled();
    expect(events.onStage).not.toHaveBeenCalled();
  });

  test("a stream that ends without a terminal fails as 'exchange'", async () => {
    // The server reconciles a terminal for every job, so a stream that closes
    // after only progress events is a truncation; the driver must not leave the
    // run hung with no onResult/onError.
    const { client } = scriptedClient([stages("prepare"), stage("prepare")]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    expect(events.onResult).not.toHaveBeenCalled();
    expect(events.onError).toHaveBeenCalledTimes(1);
    const failure = events.onError.mock.calls[0][0] as { category: string };
    expect(failure.category).toBe("exchange");
  });

  test("a warning event is dropped when no onWarning is provided", async () => {
    // Not a terminal, and with the optional slot absent the message goes
    // nowhere.
    const { client } = scriptedClient([
      { v: 1, type: "warning", message: "a non-fatal warning" },
      result(true),
    ]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    expect(events.onResult).toHaveBeenCalledTimes(1);
    expect(events.onError).not.toHaveBeenCalled();
  });

  test("a warning event forwards its message to onWarning, then the run continues", async () => {
    // The operator-visibility requirement: the CLI's structured warning (e.g.
    // the cross-party host-key divergence notice) must reach the consumer's
    // optional slot, without becoming a terminal.
    const { client } = scriptedClient([
      { v: 1, type: "warning", message: "host key fingerprints diverge" },
      { v: 1, type: "warning", message: "second notice" },
      result(true),
    ]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const onWarning = vi.fn();
    const events = {
      ...driverEvents(new AbortController().signal),
      onWarning,
    };

    await driver.run(events);

    expect(onWarning.mock.calls.map((call) => call[0])).toEqual([
      "host key fingerprints diverge",
      "second notice",
    ]);
    expect(events.onResult).toHaveBeenCalledTimes(1);
    expect(events.onError).not.toHaveBeenCalled();
  });

  test("a stage and the result carry the time the console took them in, and an unreadable one is left out", async () => {
    const { client } = scriptedClient([
      stages("prepare", "exchange"),
      { ...stage("prepare"), relayedAt: "2026-12-28T12:00:00.000Z" },
      { ...stage("exchange"), relayedAt: "soon" },
      { ...result(true), relayedAt: "2026-12-28T12:05:00.000Z" },
    ]);
    const events = driverEvents(new AbortController().signal);

    await createServerJobExchangeDriver(driverConfig(), client).run(events);

    expect(events.onStage.mock.calls).toEqual([
      ["prepare", new Date("2026-12-28T12:00:00.000Z")],
      ["exchange", undefined],
    ]);
    expect(events.onResult.mock.calls[0][1]).toEqual({
      finishedAt: new Date("2026-12-28T12:05:00.000Z"),
    });
  });

  describe("a notice whose words depend on how the run ends", () => {
    const TAKEN: RelayEvent = {
      v: 1,
      type: "warning",
      source: "payloadReceiveTaken",
      message: "declared",
      finishedMessage: "sent",
    };

    test.each<[string, Array<RelayEvent>, string]>([
      ["a result", [result(true)], "sent"],
      [
        "a failure",
        [{ v: 1, type: "error", category: "exchange", message: "stopped" }],
        "declared",
      ],
      ["a stream cut before either", [], "declared"],
    ])("is shown once, as information, on %s", async (_name, ending, shown) => {
      const { client } = scriptedClient([TAKEN, ...ending]);
      const onNotice = vi.fn();
      const onWarning = vi.fn();

      await createServerJobExchangeDriver(driverConfig(), client).run({
        ...driverEvents(new AbortController().signal),
        onNotice,
        onWarning,
      });

      expect(onNotice.mock.calls).toEqual([[shown]]);
      expect(onWarning).not.toHaveBeenCalled();
    });

    test("is handed over as it arrives, to a consumer that then stops reading", async () => {
      const { client } = scriptedClient([TAKEN, result(true)]);
      const stop = new AbortController();
      const onNotice = vi.fn();
      const onHeldNotice = vi.fn(() => stop.abort());
      const events = driverEvents(stop.signal);

      await createServerJobExchangeDriver(driverConfig(), client).run({
        ...events,
        onNotice,
        onHeldNotice,
      });

      expect(onHeldNotice.mock.calls).toEqual([["declared"]]);
      expect(onNotice).not.toHaveBeenCalled();
      expect(events.onResult).not.toHaveBeenCalled();
    });
  });

  test("a warning with a missing or empty message never reaches onWarning", async () => {
    const { client } = scriptedClient([
      { v: 1, type: "warning" },
      { v: 1, type: "warning", message: "" },
      { v: 1, type: "warning", message: 7 },
      result(true),
    ]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const onWarning = vi.fn();
    const events = {
      ...driverEvents(new AbortController().signal),
      onWarning,
    };

    await driver.run(events);

    expect(onWarning).not.toHaveBeenCalled();
    expect(events.onResult).toHaveBeenCalledTimes(1);
  });
});

describe("createServerJobExchangeDriver record downloads", () => {
  const CREATED_AT = "2026-07-08T14:32:00.000Z";
  const RECORD_NAME = "alcove-record-2026-07-08T14-32-00-000Z.json";
  const KEYS_NAME = "alcove-record-2026-07-08T14-32-00-000Z.keys.json";

  test("a completed job with an available record yields the full result set", async () => {
    const { client } = scriptedClient([result(true)], {
      available: true,
      createdAt: CREATED_AT,
      termsAvailable: false,
    });
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    expect(events.onError).not.toHaveBeenCalled();
    const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
    expect(resultsUrlOf(outputs)).toBe("/api/jobs/job-1/result");
    expect(outputs.record).toEqual({
      recordUrl: "/api/jobs/job-1/record",
      recordFileName: RECORD_NAME,
      keysUrl: "/api/jobs/job-1/keys",
      keysFileName: KEYS_NAME,
    });
  });

  test("the agreed-terms file is offered beside the pair when the console holds it", async () => {
    const { client } = scriptedClient([result(true)], {
      available: true,
      createdAt: CREATED_AT,
      termsAvailable: true,
    });
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
    expect(outputs.record?.terms).toEqual({
      url: "/api/jobs/job-1/terms",
      fileName: "alcove-record-2026-07-08T14-32-00-000Z.terms.json",
    });
  });

  test("the result is saved under the file name the result event states", async () => {
    const resultName = "alcove-results-2026-07-08T14-32-00-000Z.csv";
    const { client } = scriptedClient(
      [{ ...result(true), resultPath: `/data/job-1/${resultName}` }],
      { available: false },
    );
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
    expect(outputs.kind === "matched" && outputs.resultFileName).toBe(
      resultName,
    );
  });

  test("a result event naming no file takes the record's stamp for its save name", async () => {
    const { client } = scriptedClient([result(true)], {
      available: true,
      createdAt: CREATED_AT,
      termsAvailable: false,
    });
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
    expect(outputs.kind === "matched" && outputs.resultFileName).toBe(
      "alcove-results-2026-07-08T14-32-00-000Z.csv",
    );
  });

  test("a withheld result still offers the record when available", async () => {
    const { client } = scriptedClient([result(false)], {
      available: true,
      createdAt: CREATED_AT,
      termsAvailable: false,
    });
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
    expect(outputs.kind).toBe("withheld");
    expect(resultsUrlOf(outputs)).toBeUndefined();
    expect(outputs.record?.recordUrl).toBe("/api/jobs/job-1/record");
    expect(outputs.record?.keysUrl).toBe("/api/jobs/job-1/keys");
  });

  test("a not-yet-available record omits the record but still delivers the result", async () => {
    const { client } = scriptedClient([result(true)], { available: false });
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    expect(events.onError).not.toHaveBeenCalled();
    const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
    expect(resultsUrlOf(outputs)).toBe("/api/jobs/job-1/result");
    expect(outputs.record).toBeUndefined();
  });

  test("a failed availability query degrades gracefully to no record", async () => {
    // The result CSV is the primary artifact; a metadata-fetch failure must not
    // fail the run or block the download.
    const { client } = scriptedClient([result(true)], () =>
      Promise.reject(new Error("status fetch failed")),
    );
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    expect(events.onError).not.toHaveBeenCalled();
    const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
    expect(resultsUrlOf(outputs)).toBe("/api/jobs/job-1/result");
    expect(outputs.record).toBeUndefined();
  });

  test("an abort during the availability query stays silent", async () => {
    const controller = new AbortController();
    const { client } = scriptedClient([result(true)], () => {
      controller.abort();
      return Promise.resolve({
        available: true,
        createdAt: CREATED_AT,
        termsAvailable: false,
      });
    });
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(controller.signal);

    await driver.run(events);

    // A caller-initiated abort mid-query is silent: neither terminal fires.
    expect(events.onResult).not.toHaveBeenCalled();
    expect(events.onError).not.toHaveBeenCalled();
  });

  test("the record filenames are byte-identical to the in-browser path's", () => {
    // buildRunOutputs is the in-browser parity reference: for the same createdAt
    // the console driver must produce the same record/keys filenames.
    const created: Array<string> = [];
    const urls: ObjectUrls = {
      create: (blob) => {
        const url = `blob:${created.length}-${blob.type}`;
        created.push(url);
        return url;
      },
      revoke: () => {},
    };
    // Only createdAt drives the filenames under test; the rest of the record and
    // its keys are never read, so they stay the smallest cast fixture rather than
    // an authored ExchangeRecord.
    const audit = {
      record: { createdAt: CREATED_AT },
      keys: { salts: {} },
    } as unknown as NonNullable<ExchangeResult["audit"]>;
    const inBrowser = buildRunOutputs(
      minimalExchangeResult({ partnerTerms: validLinkageTerms(), audit }),
      minimalPreparedExchange({ linkageTerms: validLinkageTerms() }),
      urls,
    );

    expect(inBrowser.record?.recordFileName).toBe(RECORD_NAME);
    expect(inBrowser.record?.keysFileName).toBe(KEYS_NAME);
  });
});

describe("createServerJobExchangeDriver intent and cancellation", () => {
  test("POSTs an intent with channel 'filedrop' and eventStream true", async () => {
    const { client, createdIntents } = scriptedClient([result(true)]);
    const config = driverConfig();
    const driver = createServerJobExchangeDriver(config, client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    expect(createdIntents).toHaveLength(1);
    expect(createdIntents[0]).toMatchObject({
      channel: "filedrop",
      eventStream: true,
      sharedSecret: config.sharedSecret,
      inputCsv: CONFIG_INPUT_CSV,
    });
  });

  test("a filedrop transport serializes to exactly the bare filedrop intent", async () => {
    // The transport discriminator must be invisible on the wire for filedrop:
    // the serialized intent -- field set AND order -- is the intent arm's own
    // fields, with no transport artifact riding along.
    const { client, createdIntents } = scriptedClient([result(true)]);
    const config = driverConfig();
    await createServerJobExchangeDriver(config, client).run(
      driverEvents(new AbortController().signal),
    );

    expect(JSON.stringify(createdIntents[0])).toBe(
      JSON.stringify({
        channel: "filedrop",
        side: config.side,
        linkageTerms: config.linkageTerms,
        sharedSecret: config.sharedSecret,
        inputCsv: CONFIG_INPUT_CSV,
        eventStream: true,
      }),
    );
  });

  test("a workFile input source maps to the intent's inputFile arm, not inputCsv", async () => {
    const { client, createdIntents } = scriptedClient([result(true)]);
    const config: ServerJobExchangeDriverConfig = {
      ...driverConfig(),
      inputSource: {
        kind: "workFile",
        name: "clients.csv",
      },
    };
    await createServerJobExchangeDriver(config, client).run(
      driverEvents(new AbortController().signal),
    );

    const intent = createdIntents[0] as Record<string, unknown>;
    expect(intent.inputCsv).toBeUndefined();
    expect(intent.inputFile).toEqual({
      name: "clients.csv",
    });
  });

  test("an sftp transport POSTs the sftp arm holding NO connection field", async () => {
    const { client, createdIntents } = scriptedClient([result(true)]);
    const config: ServerJobExchangeDriverConfig = {
      ...driverConfig(),
      transport: { channel: "sftp" },
    };
    await createServerJobExchangeDriver(config, client).run(
      driverEvents(new AbortController().signal),
    );

    const intent = createdIntents[0] as Record<string, unknown>;
    expect(intent.channel).toBe("sftp");
    // Only the shared fields beyond the discriminant: no remote, host, port,
    // path, or any other connection material can ride the intent.
    expect(Object.keys(intent).sort()).toEqual([
      "channel",
      "eventStream",
      "inputCsv",
      "linkageTerms",
      "sharedSecret",
      "side",
    ]);
  });

  test("the event mapping is channel-independent: an sftp run maps a result identically", async () => {
    const { client } = scriptedClient([
      stages("prepare", "exchange"),
      stage("prepare"),
      result(true),
    ]);
    const driver = createServerJobExchangeDriver(
      {
        ...driverConfig(),
        transport: { channel: "sftp" },
      },
      client,
    );
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    expect(events.onStages).toHaveBeenCalledTimes(1);
    expect(events.onStage).toHaveBeenCalledWith("prepare", undefined);
    const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
    expect(resultsUrlOf(outputs)).toBe("/api/jobs/job-1/result");
    expect(events.onError).not.toHaveBeenCalled();
  });

  test("forwards the config's metadata and standardization into the intent", async () => {
    // Both builders (acceptor and inviter) funnel their operator-authored data-prep
    // edits through this driver config; the driver must pass them into the intent
    // so the console's CLI honors them rather than inferring metadata.
    const metadata: Metadata = [
      { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
      { name: "secret", type: "other", role: "ignored", isPayload: true },
    ];
    const standardization: Standardization = [
      { output: "ssn", input: "ssn", steps: [{ function: "trim" }] },
    ];
    const { client, createdIntents } = scriptedClient([result(true)]);
    const driver = createServerJobExchangeDriver(
      { ...driverConfig(), metadata, standardization },
      client,
    );
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    expect(createdIntents[0]).toMatchObject({ metadata, standardization });
  });

  test("forwards the party's own field delimiter into the intent", async () => {
    // The choice made at the file step reaches the CLI only through this field;
    // the console composes the config at a separate invocation, so a delimiter
    // held in the browser alone would leave the run reading commas.
    const { client, createdIntents } = scriptedClient([result(true)]);
    const driver = createServerJobExchangeDriver(
      { ...driverConfig(), csvDelimiter: "\t" },
      client,
    );

    await driver.run(driverEvents(new AbortController().signal));

    expect(createdIntents[0]).toMatchObject({ csvDelimiter: "\t" });
  });

  test("omits the field delimiter when the config names none", async () => {
    const { client, createdIntents } = scriptedClient([result(true)]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);

    await driver.run(driverEvents(new AbortController().signal));

    expect(
      (createdIntents[0] as Record<string, unknown>).csvDelimiter,
    ).toBeUndefined();
  });

  test("states the columns that may be blank in the intent, and nothing where there are none", async () => {
    const intentOf = async (config: ServerJobExchangeDriverConfig) => {
      const { client, createdIntents } = scriptedClient([result(true)]);
      await createServerJobExchangeDriver(config, client).run(
        driverEvents(new AbortController().signal),
      );
      return createdIntents[0];
    };
    const config = driverConfig();
    expect(
      await intentOf({ ...config, allowedBlankColumns: ["ssn", "dob"] }),
    ).toMatchObject({ allowedBlankColumns: ["ssn", "dob"] });
    expect(await intentOf(config)).not.toHaveProperty("allowedBlankColumns");
  });

  test("omits metadata and standardization when the config sets neither", async () => {
    const { client, createdIntents } = scriptedClient([result(true)]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    const intent = createdIntents[0] as Record<string, unknown>;
    expect(intent.metadata).toBeUndefined();
    expect(intent.standardization).toBeUndefined();
  });

  test("an already-aborted signal starts no job", async () => {
    const { client, createdIntents } = scriptedClient([result(true)]);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const controller = new AbortController();
    controller.abort();
    const events = driverEvents(controller.signal);

    await driver.run(events);

    expect(createdIntents).toHaveLength(0);
    expect(events.onResult).not.toHaveBeenCalled();
    expect(events.onError).not.toHaveBeenCalled();
  });

  test("onJobCreated fires with the created id before the stream opens", async () => {
    const order: Array<string> = [];
    const created: Array<string> = [];
    const client: JobApiClient = {
      createJob: () => {
        order.push("create");
        return Promise.resolve({ id: "job-77", filesKept: [] });
      },
      openEventStream: () => {
        order.push("stream");
        return scriptedStream([result(true)]);
      },
      cancelJob: () => Promise.resolve(),
      deleteJob: () => Promise.resolve(),
      fetchJobStatus: () =>
        Promise.resolve({ kind: "live", status: "running" }),
      fetchFinalRunStatus: () => Promise.resolve(SETTLED_WITH_NOTHING),
    };
    const config: ServerJobExchangeDriverConfig = {
      ...driverConfig(),
      onJobCreated: (jobId) => {
        order.push("onJobCreated");
        created.push(jobId);
      },
    };

    await createServerJobExchangeDriver(config, client).run(
      driverEvents(new AbortController().signal),
    );

    expect(created).toEqual(["job-77"]);
    // onJobCreated fires after create resolves and before the event stream opens,
    // so the recovery record is persisted the instant the job exists on the console.
    expect(order).toEqual(["create", "onJobCreated", "stream"]);
  });

  test("aborting mid-stream does NOT POST cancel and emits no spurious error", async () => {
    const controller = new AbortController();
    // The stream aborts itself after the first stage, standing in for an unmount /
    // reload / tab close mid-run. An abort now has NO cancel intent: it only
    // stops consuming the stream silently, and the console's run keeps going.
    async function* abortingStream(): AsyncIterable<RelayEvent> {
      await Promise.resolve();
      yield stage("prepare");
      controller.abort();
      yield stage("exchange");
    }
    const cancelledIds: Array<string> = [];
    const client: JobApiClient = {
      createJob: () => Promise.resolve({ id: "job-42", filesKept: [] }),
      openEventStream: () => abortingStream(),
      cancelJob: (jobId) => {
        cancelledIds.push(jobId);
        return Promise.resolve();
      },
      deleteJob: () => Promise.resolve(),
      fetchJobStatus: () =>
        Promise.resolve({ kind: "live", status: "running" }),
      fetchFinalRunStatus: () => Promise.resolve(SETTLED_WITH_NOTHING),
    };
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(controller.signal);

    await driver.run(events);

    expect(cancelledIds).toEqual([]);
    // The abort is a silent user-leave: no error, and the post-abort stage is
    // never mapped.
    expect(events.onError).not.toHaveBeenCalled();
    expect(events.onResult).not.toHaveBeenCalled();
    expect(events.onStage.mock.calls.map((call) => call[0])).toEqual([
      "prepare",
    ]);
  });

  test("a rejected intent (HTTP 400) is category 'config'", async () => {
    const failingClient: JobApiClient = {
      createJob: () =>
        Promise.reject(new JobApiRequestError(400, "bad intent")),
      openEventStream: () => scriptedStream([]),
      cancelJob: () => Promise.resolve(),
      deleteJob: () => Promise.resolve(),
      fetchJobStatus: () => Promise.resolve({ kind: "gone" }),
      fetchFinalRunStatus: () => Promise.resolve(SETTLED_WITH_NOTHING),
    };
    const driver = createServerJobExchangeDriver(driverConfig(), failingClient);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    const failure = events.onError.mock.calls[0][0] as { category: string };
    expect(failure.category).toBe("config");
  });

  test("a server/network failure (HTTP 500) is category 'exchange'", async () => {
    const client: JobApiClient = {
      createJob: () =>
        Promise.reject(new JobApiRequestError(500, "server error")),
      openEventStream: () => scriptedStream([]),
      cancelJob: () => Promise.resolve(),
      deleteJob: () => Promise.resolve(),
      fetchJobStatus: () => Promise.resolve({ kind: "gone" }),
      fetchFinalRunStatus: () => Promise.resolve(SETTLED_WITH_NOTHING),
    };
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    const failure = events.onError.mock.calls[0][0] as { category: string };
    expect(failure.category).toBe("exchange");
  });
});

describe("an acceptance whose create names files already in the working folder", () => {
  function acceptanceConfig(
    onFilesKept: ServerJobAcceptanceDriverConfig["onFilesKept"],
  ): ServerJobAcceptanceDriverConfig {
    return {
      transport: { channel: "filedrop" },
      side: "acceptor",
      invitationReference: "invitation-1",
      identity: "Accepting Org",
      deduplicate: false,
      inputSource: { kind: "workFile", name: "clients.csv" },
      onFilesKept,
    };
  }

  function creating(
    filesKept: Array<WorkingFolderExchangeFileName>,
  ): JobApiClient {
    return {
      ...scriptedClient([result(true)]).client,
      createJob: () => Promise.resolve({ id: "job-1", filesKept }),
    };
  }

  test("tells the caller the files once the job is created", async () => {
    const onFilesKept = vi.fn();
    const created: Array<string> = [];
    const driver = createServerJobExchangeDriver(
      {
        ...acceptanceConfig(onFilesKept),
        onJobCreated: (id) => created.push(id),
      },
      creating(["alcove.yaml", ".alcove.key"]),
    );
    await driver.run(driverEvents(new AbortController().signal));
    expect(created).toEqual(["job-1"]);
    expect(onFilesKept.mock.calls).toEqual([[["alcove.yaml", ".alcove.key"]]]);
  });

  test("says nothing where the create kept none", async () => {
    const onFilesKept = vi.fn();
    const driver = createServerJobExchangeDriver(
      acceptanceConfig(onFilesKept),
      creating([]),
    );
    await driver.run(driverEvents(new AbortController().signal));
    expect(onFilesKept).not.toHaveBeenCalled();
  });

  test("the fetch client reads the files off the 201 body, and none where it names none", async () => {
    const answer = (body: unknown) =>
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 201,
            headers: { "content-type": "application/json" },
          }),
        ),
      ) as unknown as typeof fetch;
    const intent = { mode: "exchange" } as unknown as Parameters<
      JobApiClient["createJob"]
    >[0];
    const signal = new AbortController().signal;
    await expect(
      createFetchJobApiClient(
        answer({ id: "job-1", filesKept: ["alcove.yaml"] }),
      ).createJob(intent, signal),
    ).resolves.toEqual({ id: "job-1", filesKept: ["alcove.yaml"] });
    await expect(
      createFetchJobApiClient(answer({ id: "job-1" })).createJob(
        intent,
        signal,
      ),
    ).resolves.toEqual({ id: "job-1", filesKept: [] });
  });
});

test("a create states the alcove.yaml its run uses before the run's events", async () => {
  const signal = new AbortController().signal;
  const answer = vi.fn(() =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          id: "job-1",
          filesKept: [],
          openedConfiguration: { keyStoreNamed: true },
          keptConfiguration: "yes",
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      ),
    ),
  ) as unknown as typeof fetch;
  const client: JobApiClient = {
    ...scriptedClient([result(true)]).client,
    createJob: createFetchJobApiClient(answer).createJob,
  };
  const events = { ...driverEvents(signal), onRunConfiguration: vi.fn() };
  await createServerJobExchangeDriver(driverConfig(), client).run(events);
  expect(events.onRunConfiguration.mock.calls).toEqual([
    [{ openedConfiguration: { keyStoreNamed: true } }],
  ]);
  expect(events.onRunConfiguration.mock.invocationCallOrder[0]).toBeLessThan(
    events.onResult.mock.invocationCallOrder[0],
  );
});

test("the fetch client reads why an acceptance's choices were not saved off the 400 body", async () => {
  const intent = { mode: "exchange" } as unknown as Parameters<
    JobApiClient["createJob"]
  >[0];
  const refusal = await createFetchJobApiClient(() =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          reason: "acceptance-choices-refused",
          detail: "connection.path: too long",
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      ),
    ),
  )
    .createJob(intent, new AbortController().signal)
    .catch((error: unknown) => error);
  expect(refusal).toBeInstanceOf(JobAcceptanceChoicesRefusedError);
  expect((refusal as JobAcceptanceChoicesRefusedError).detail).toBe(
    "connection.path: too long",
  );
});

describe("an unreadable job-API body is classified as a thrown SyntaxError was", () => {
  const unreadableBodies = [
    { name: "a body that is not JSON", body: "{not json" },
    {
      name: "a body over the status cap",
      body: JSON.stringify({
        id: "job-1",
        pad: "a".repeat(MAX_JOB_STATUS_RESPONSE_BYTES),
      }),
    },
  ];

  const answering =
    (body: string, status: number): typeof fetch =>
    () =>
      Promise.resolve(
        new Response(body, {
          status,
          headers: { "content-type": "application/json" },
        }),
      );

  async function run(client: JobApiClient) {
    const events = driverEvents(new AbortController().signal);
    await createServerJobExchangeDriver(driverConfig(), client).run(events);
    return events;
  }

  const thrownSyntaxError = () =>
    Promise.reject(new SyntaxError("Unexpected token n in JSON"));

  test.for(unreadableBodies)(
    "a create answering $name fails as a thrown SyntaxError does",
    async ({ body }) => {
      const { client: read } = scriptedClient([result(true)]);
      read.createJob = createFetchJobApiClient(answering(body, 201)).createJob;
      const { client: thrown } = scriptedClient([result(true)]);
      thrown.createJob = thrownSyntaxError;

      const categories = async (client: JobApiClient) =>
        (await run(client)).onError.mock.calls.map(
          (call) => (call[0] as { category: string }).category,
        );
      const readCategories = await categories(read);
      expect(readCategories).toEqual(["exchange"]);
      expect(readCategories).toEqual(await categories(thrown));
    },
  );

  test.for(unreadableBodies)(
    "a post-terminal read answering $name still delivers the result, as a thrown SyntaxError does",
    async ({ body }) => {
      const { client: read } = scriptedClient([result(true)]);
      read.fetchFinalRunStatus = createFetchJobApiClient(
        answering(body, 200),
      ).fetchFinalRunStatus;
      const { client: thrown } = scriptedClient([result(true)]);
      thrown.fetchFinalRunStatus = thrownSyntaxError;

      const delivered = async (client: JobApiClient) => {
        const events = await run(client);
        expect(events.onError).not.toHaveBeenCalled();
        return events.onResult.mock.calls[0][0] as RunOutputs;
      };
      const readOutputs = await delivered(read);
      expect(resultsUrlOf(readOutputs)).toBe("/api/jobs/job-1/result");
      expect(readOutputs.record).toBeUndefined();
      expect(readOutputs).toEqual(await delivered(thrown));
    },
  );
});

describe("createFetchJobApiClient over an injected fetch", () => {
  /** A Response whose body streams the given SSE text in one chunk. */
  function sseResponse(text: string): Response {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  }

  test("POSTs the intent and maps a streamed result frame end to end", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const fetchImpl = vi.fn(
      (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = String(input);
        calls.push({
          url,
          method: init?.method ?? "GET",
          body: init?.body as string | undefined,
        });
        if (url === "/api/jobs")
          return Promise.resolve(
            new Response(JSON.stringify({ id: "job-9" }), {
              status: 201,
              headers: { "Content-Type": "application/json" },
            }),
          );
        if (url === "/api/jobs/job-9")
          return Promise.resolve(
            new Response(
              JSON.stringify({
                recordAvailable: true,
                recordCreatedAt: "2026-07-08T14:32:00.000Z",
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            ),
          );
        return Promise.resolve(
          sseResponse(
            'id: 1\ndata: {"v":1,"type":"result","resultWritten":true}\n\n',
          ),
        );
      },
    ) as unknown as typeof fetch;

    const client = createFetchJobApiClient(fetchImpl);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    // The intent was POSTed to /api/jobs with channel filedrop.
    const post = calls.find((call) => call.url === "/api/jobs");
    expect(post?.method).toBe("POST");
    expect(JSON.parse(post?.body ?? "{}")).toMatchObject({
      channel: "filedrop",
      eventStream: true,
    });
    // The events stream was opened for the returned id.
    expect(calls.some((call) => call.url === "/api/jobs/job-9/events")).toBe(
      true,
    );
    // The streamed result frame reached onResult, with the record pair fetched
    // off the status endpoint.
    const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
    expect(resultsUrlOf(outputs)).toBe("/api/jobs/job-9/result");
    expect(outputs.record).toEqual({
      recordUrl: "/api/jobs/job-9/record",
      recordFileName: "alcove-record-2026-07-08T14-32-00-000Z.json",
      keysUrl: "/api/jobs/job-9/keys",
      keysFileName: "alcove-record-2026-07-08T14-32-00-000Z.keys.json",
    });
  });

  test("recognizes streamed stageEnd and metrics frames (relayed, not dropped)", async () => {
    const fetchImpl = ((input: RequestInfo | URL): Promise<Response> => {
      void input;
      return Promise.resolve(
        sseResponse(
          'id: 1\ndata: {"v":1,"type":"stageEnd","id":"stage 1 / 2","durationMs":1234}\n\n' +
            'id: 2\ndata: {"v":1,"type":"metrics","recordsProcessed":1000,"transportRetries":0,"reconnects":1}\n\n' +
            'id: 3\ndata: {"v":1,"type":"result","resultWritten":true}\n\n',
        ),
      );
    }) as typeof fetch;

    const client = createFetchJobApiClient(fetchImpl);
    const received: Array<RelayEvent> = [];
    for await (const event of client.openEventStream(
      "job-7",
      new AbortController().signal,
    ))
      received.push(event);

    // An unknown frame would arrive as a warning, so all three arriving as
    // themselves means the schema accepts them.
    expect(received.map((event) => event.type)).toEqual([
      "stageEnd",
      "metrics",
      "result",
    ]);
  });

  /** A Response whose body streams `chunks` one read at a time. */
  function chunkedSseResponse(chunks: Array<string>): Response {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  }

  /** An event frame of exactly `length` characters, its blank line excluded. */
  function frameOfLength(id: number, length: number): string {
    const start = `id: ${id}\ndata: {"v":1,"type":"warning","message":"`;
    const end = '"}';
    return start + "m".repeat(length - start.length - end.length) + end;
  }

  async function eventsFrom(chunks: Array<string>): Promise<Array<RelayEvent>> {
    const fetchImpl = ((input: RequestInfo | URL): Promise<Response> => {
      void input;
      return Promise.resolve(chunkedSseResponse(chunks));
    }) as typeof fetch;
    const client = createFetchJobApiClient(fetchImpl);
    const received: Array<RelayEvent> = [];
    for await (const event of client.openEventStream(
      "job-7",
      new AbortController().signal,
    ))
      received.push(event);
    return received;
  }

  const RESULT_FRAME =
    'id: 3\ndata: {"v":1,"type":"result","resultWritten":true}\n\n';

  test("the frame cap sits above the longest event line the console relays", () => {
    expect(MAX_EVENT_STREAM_FRAME_CHARS).toBe(4_194_304);
    expect(MAX_EVENT_STREAM_FRAME_CHARS).toBe(4 * FD3_LINE_CAP);
  });

  test("a frame at the cap is read, and one past it is skipped with a warning", async () => {
    const atCap = frameOfLength(1, MAX_EVENT_STREAM_FRAME_CHARS);
    const pastCap = frameOfLength(2, MAX_EVENT_STREAM_FRAME_CHARS + 1);
    const received = await eventsFrom([
      atCap + "\n\n",
      pastCap + "\n\n",
      RESULT_FRAME,
    ]);
    expect(received.map((event) => event.type)).toEqual([
      "warning",
      "warning",
      "result",
    ]);
    expect(received[0].message).toMatch(/^m+$/);
    expect(received[1].message).toMatch(
      /^An event from the console was longer than the 4194304 characters this page reads, so it was skipped\./,
    );
  });

  test("an unterminated frame past the cap is dropped as it arrives, up to its blank line", async () => {
    // Streamed one piece per read with no blank line until well past the cap,
    // so the warning must arrive before the reader has read the frame's end.
    const piece = "m".repeat(1024 * 1024);
    const chunks = [
      'id: 2\ndata: {"v":1,"type":"warning","message":"',
      ...Array.from({ length: 6 }, () => piece),
      '"}\n',
      "\n" + RESULT_FRAME,
    ];
    const encoder = new TextEncoder();
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (pulled === chunks.length) controller.close();
          else controller.enqueue(encoder.encode(chunks[pulled++]));
        },
      },
      { highWaterMark: 0 },
    );
    const fetchImpl = ((input: RequestInfo | URL): Promise<Response> => {
      void input;
      return Promise.resolve(
        new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
      );
    }) as typeof fetch;
    const received: Array<{ event: RelayEvent; pulled: number }> = [];
    for await (const event of createFetchJobApiClient(
      fetchImpl,
    ).openEventStream("job-7", new AbortController().signal))
      received.push({ event, pulled });

    expect(received.map(({ event }) => event.type)).toEqual([
      "warning",
      "result",
    ]);
    expect(received[0].event.message).toMatch(
      /^An event from the console was longer/,
    );
    expect(received[0].pulled).toBeLessThan(chunks.length - 2);
  });

  test("a frame outside the schema arrives as a warning naming it, and the stream continues", async () => {
    const fetchImpl = ((input: RequestInfo | URL): Promise<Response> => {
      void input;
      return Promise.resolve(
        sseResponse(
          'id: 1\ndata: {"v":1,"type":"invented"}\n\n' +
            'id: 2\ndata: {"v":2,"type":"stage","id":"one"}\n\n' +
            "id: 3\ndata: not json\n\n" +
            "id: 4\ndata: [1]\n\n" +
            ": keepalive\n\n" +
            'id: 5\ndata: {"v":1,"type":"result","resultWritten":true}\n\n',
        ),
      );
    }) as typeof fetch;
    const client = createFetchJobApiClient(fetchImpl);
    const received: Array<RelayEvent> = [];
    for await (const event of client.openEventStream(
      "job-7",
      new AbortController().signal,
    ))
      received.push(event);

    const remedy =
      "which this page does not read, so it was skipped. Reload the page " +
      "to load the console's current version.";
    expect(received).toEqual([
      {
        v: 1,
        type: "warning",
        message: `The console sent an event of type "invented", ${remedy}`,
      },
      {
        v: 1,
        type: "warning",
        message: `The console sent an event of schema version 2, ${remedy}`,
      },
      {
        v: 1,
        type: "warning",
        message: `The console sent an event that is not readable JSON, ${remedy}`,
      },
      {
        v: 1,
        type: "warning",
        message: `The console sent an event that is not a JSON object, ${remedy}`,
      },
      { v: 1, type: "result", resultWritten: true },
    ]);
  });

  test("an unknown frame's notice quotes its type fitted, and states a missing one", () => {
    const notice = unknownFrameNotice({ v: 1, type: "t".repeat(500) });
    expect(notice).toContain(`"${"t".repeat(40)}`);
    expect(notice).not.toContain("t".repeat(65));
    expect(unknownFrameNotice({ v: 1 })).toContain("an event of type (none),");
  });

  test("a streamed security error frame maps to category 'security'", async () => {
    const fetchImpl = (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      if (url === "/api/jobs")
        return Promise.resolve(
          new Response(JSON.stringify({ id: "job-x" }), {
            status: 201,
            headers: { "Content-Type": "application/json" },
          }),
        );
      return Promise.resolve(
        sseResponse(
          'id: 1\ndata: {"v":1,"type":"error","category":"security","message":"tamper detected"}\n\n',
        ),
      );
    };

    const client = createFetchJobApiClient(fetchImpl);
    const driver = createServerJobExchangeDriver(driverConfig(), client);
    const events = driverEvents(new AbortController().signal);

    await driver.run(events);

    const failure = events.onError.mock.calls[0][0] as { category: string };
    expect(failure.category).toBe("security");
  });

  test("a non-2xx create reports the status as a JobApiRequestError", async () => {
    const fetchImpl = (() =>
      Promise.resolve(new Response(null, { status: 400 }))) as typeof fetch;
    const client = createFetchJobApiClient(fetchImpl);

    await expect(
      client.createJob(
        {
          channel: "filedrop",
          side: "inviter",
          linkageTerms: validLinkageTerms(),
          sharedSecret: VALID_SHARED_SECRET,
          inputCsv: "x\n",
          eventStream: true,
        },
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(JobApiRequestError);
  });

  test("a busy (409) create has the occupying job id on the error", async () => {
    // The single slot is occupied: the body names its occupant so the client can
    // re-attach to the running exchange rather than dead-end on the alert.
    const fetchImpl = (() =>
      Promise.resolve(
        new Response(JSON.stringify({ id: "job-busy" }), {
          status: 409,
          headers: { "Content-Type": "application/json" },
        }),
      )) as typeof fetch;
    const client = createFetchJobApiClient(fetchImpl);

    const error = (await client
      .createJob(
        {
          channel: "filedrop",
          side: "inviter",
          linkageTerms: validLinkageTerms(),
          sharedSecret: VALID_SHARED_SECRET,
          inputCsv: "x\n",
          eventStream: true,
        },
        new AbortController().signal,
      )
      .catch((thrown: unknown) => thrown)) as JobApiRequestError;
    expect(error).toBeInstanceOf(JobApiRequestError);
    expect(error.status).toBe(409);
    expect(error.activeJobId).toBe("job-busy");
  });

  test("an empty-bodied 409 leaves activeJobId undefined (client falls back)", async () => {
    // A 409 with no `{ id }` body (an older server, or an empty response): the
    // client parses no id and falls back to its persisted attachment id.
    const fetchImpl = (() =>
      Promise.resolve(new Response(null, { status: 409 }))) as typeof fetch;
    const client = createFetchJobApiClient(fetchImpl);

    const error = (await client
      .createJob(
        {
          channel: "filedrop",
          side: "inviter",
          linkageTerms: validLinkageTerms(),
          sharedSecret: VALID_SHARED_SECRET,
          inputCsv: "x\n",
          eventStream: true,
        },
        new AbortController().signal,
      )
      .catch((thrown: unknown) => thrown)) as JobApiRequestError;
    expect(error).toBeInstanceOf(JobApiRequestError);
    expect(error.status).toBe(409);
    expect(error.activeJobId).toBeUndefined();
  });

  test("a refused (400) create takes the refusal token off the body", async () => {
    // The refusal is about the console's mounts, which this browser never learns,
    // so the token is what lets the seat compose copy the operator can act on.
    const fetchImpl = (() =>
      Promise.resolve(
        new Response(JSON.stringify({ reason: "rendezvous-retain-required" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        }),
      )) as typeof fetch;
    const client = createFetchJobApiClient(fetchImpl);

    const error = (await client
      .createJob(
        {
          channel: "filedrop",
          side: "inviter",
          linkageTerms: validLinkageTerms(),
          sharedSecret: VALID_SHARED_SECRET,
          inputCsv: "x\n",
          eventStream: true,
        },
        new AbortController().signal,
      )
      .catch((thrown: unknown) => thrown)) as JobApiRequestError;
    expect(error.status).toBe(400);
    expect(error.refusalReason).toBe("rendezvous-retain-required");
  });

  test("a changed-server refusal takes the server the file names off the body", async () => {
    const refused = async (server: unknown) => {
      const fetchImpl = (() =>
        Promise.resolve(
          new Response(
            JSON.stringify({ reason: "sftp-server-changed", server }),
            { status: 400 },
          ),
        )) as typeof fetch;
      return (await createFetchJobApiClient(fetchImpl)
        .createJob(
          {
            channel: "filedrop",
            side: "inviter",
            linkageTerms: validLinkageTerms(),
            sharedSecret: VALID_SHARED_SECRET,
            inputCsv: "x\n",
            eventStream: true,
          },
          new AbortController().signal,
        )
        .catch((thrown: unknown) => thrown)) as JobApiRequestError;
    };
    const named = await refused({
      host: "sftp.elsewhere.example",
      port: 2222,
      username: "county",
      password: "not-read",
    });
    expect(named.refusalReason).toBe("sftp-server-changed");
    expect(named.refusedSftpServer).toEqual({
      host: "sftp.elsewhere.example",
      port: 2222,
      username: "county",
    });
    for (const unreadable of [undefined, "host", { host: 4 }, { host: "" }]) {
      const error = await refused(unreadable);
      expect(error.refusalReason).toBe("sftp-server-changed");
      expect(error.refusedSftpServer).toBeUndefined();
    }
  });

  test("an unknown or absent 400 reason leaves refusalReason undefined", async () => {
    // Every other create rejection is empty-bodied, and a token this bundle does
    // not know is treated as none: the seat falls back to its generic copy rather
    // than rendering something it cannot interpret.
    for (const body of [null, JSON.stringify({ reason: "who-knows" })]) {
      const fetchImpl = (() =>
        Promise.resolve(new Response(body, { status: 400 }))) as typeof fetch;
      const error = (await createFetchJobApiClient(fetchImpl)
        .createJob(
          {
            channel: "filedrop",
            side: "inviter",
            linkageTerms: validLinkageTerms(),
            sharedSecret: VALID_SHARED_SECRET,
            inputCsv: "x\n",
            eventStream: true,
          },
          new AbortController().signal,
        )
        .catch((thrown: unknown) => thrown)) as JobApiRequestError;
      expect(error.status).toBe(400);
      expect(error.refusalReason).toBeUndefined();
    }
  });

  test("a 500 create reads its reason, and an empty 500 has none", async () => {
    for (const [body, reason] of [
      [
        JSON.stringify({ reason: "working-folder-unwritable" }),
        "working-folder-unwritable",
      ],
      [null, undefined],
    ] as const) {
      const fetchImpl = (() =>
        Promise.resolve(new Response(body, { status: 500 }))) as typeof fetch;
      const error = (await createFetchJobApiClient(fetchImpl)
        .createJob(
          {
            channel: "filedrop",
            side: "inviter",
            linkageTerms: validLinkageTerms(),
            sharedSecret: VALID_SHARED_SECRET,
            inputCsv: "x\n",
            eventStream: true,
          },
          new AbortController().signal,
        )
        .catch((thrown: unknown) => thrown)) as JobApiRequestError;
      expect(error.status).toBe(500);
      expect(error.refusalReason).toBe(reason);
    }
  });

  test("fetchFinalRunStatus reads the record pair, the report, and the exit", async () => {
    const statusResponse =
      (body: unknown): typeof fetch =>
      () =>
        Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
    const signal = new AbortController().signal;

    await expect(
      createFetchJobApiClient(
        statusResponse({
          recordAvailable: true,
          recordCreatedAt: "2026-07-08T14:32:00.000Z",
          transportTeardownOverran: true,
          terminal: { outcome: "succeeded", exitCode: 0, signal: null },
        }),
      ).fetchFinalRunStatus("job-1", signal),
    ).resolves.toEqual({
      record: {
        available: true,
        createdAt: "2026-07-08T14:32:00.000Z",
        termsAvailable: false,
      },
      transportTeardownOverran: true,
      exitReconciled: true,
    });

    // recordAvailable false and a missing createdAt alike withhold the pair; a
    // null `terminal` is the child still running, so the teardown report has not
    // had its chance to arrive.
    await expect(
      createFetchJobApiClient(
        statusResponse({ recordAvailable: false, terminal: null }),
      ).fetchFinalRunStatus("job-1", signal),
    ).resolves.toEqual({
      record: { available: false },
      transportTeardownOverran: false,
      exitReconciled: false,
    });
    await expect(
      createFetchJobApiClient(
        statusResponse({ recordAvailable: true, terminal: null }),
      ).fetchFinalRunStatus("job-1", signal),
    ).resolves.toEqual({
      record: { available: false },
      transportTeardownOverran: false,
      exitReconciled: false,
    });
    // A body holding no `terminal` answers nothing about the exit, so it is not
    // one to keep asking either.
    await expect(
      createFetchJobApiClient(
        statusResponse({ recordAvailable: false }),
      ).fetchFinalRunStatus("job-1", signal),
    ).resolves.toEqual({
      record: { available: false },
      transportTeardownOverran: false,
      exitReconciled: true,
    });
    // A non-2xx is nothing more to read: no pair, no report, and no run left to
    // keep asking about.
    const notFound: typeof fetch = () =>
      Promise.resolve(new Response(null, { status: 404 }));
    await expect(
      createFetchJobApiClient(notFound).fetchFinalRunStatus("job-1", signal),
    ).resolves.toEqual({
      record: { available: false },
      transportTeardownOverran: false,
      exitReconciled: true,
    });
  });
});

describe("createFetchJobApiClient event-stream reconnect limits", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A fetch whose first `/events` call streams one non-terminal frame and then
   * closes, and whose later `/events` calls answer with `later`. */
  function droppingEventsFetch(later: () => Promise<Response>) {
    const calls: Array<RequestInit | undefined> = [];
    const fetchImpl = ((
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      if (!String(input).endsWith("/events"))
        return Promise.resolve(new Response(null, { status: 404 }));
      calls.push(init);
      if (calls.length > 1) return later();
      return Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  'id: 1\ndata: {"v":1,"type":"stage","id":"one"}\n\n',
                ),
              );
              controller.close();
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        ),
      );
    }) as typeof fetch;
    return { fetchImpl, calls };
  }

  /** Drain the client's event stream, resolving the events it delivered or the
   * error it ended on. */
  async function drain(
    client: ReturnType<typeof createFetchJobApiClient>,
  ): Promise<{ events: Array<RelayEvent>; error: unknown }> {
    const events: Array<RelayEvent> = [];
    try {
      for await (const event of client.openEventStream(
        "job-1",
        new AbortController().signal,
      ))
        events.push(event);
      return { events, error: undefined };
    } catch (error) {
      return { events, error };
    }
  }

  test("an unrecoverable drop ends as a stream-lost state, not a failed run", async () => {
    // Every reconnect is refused, so the client runs out of attempts. The
    // console's exchange is not known to have failed -- only to be unobservable
    // from here -- so the operator is told to reload and re-attach.
    vi.useFakeTimers();
    const { fetchImpl, calls } = droppingEventsFetch(() =>
      Promise.reject(new TypeError("network error")),
    );
    const outcome = drain(createFetchJobApiClient(fetchImpl));
    await vi.advanceTimersByTimeAsync(60000);
    const { events, error } = await outcome;

    expect(events.map((event) => event.type)).toEqual(["stage"]);
    expect((error as Error).message).toContain("reload to re-attach");
    // Bounded, not forever: the connect plus one attempt per backoff step.
    expect(calls).toHaveLength(6);
  });

  test("each reconnect resumes from the last id delivered", async () => {
    vi.useFakeTimers();
    const { fetchImpl, calls } = droppingEventsFetch(() =>
      Promise.reject(new TypeError("network error")),
    );
    const outcome = drain(createFetchJobApiClient(fetchImpl));
    await vi.advanceTimersByTimeAsync(60000);
    await outcome;

    const resumeHeaders = calls.map(
      (init) =>
        (init?.headers as Record<string, string> | undefined)?.[
          "Last-Event-ID"
        ],
    );
    // The first connect asks for the whole history; every later one resumes past
    // the frame already delivered.
    expect(resumeHeaders[0]).toBeUndefined();
    expect(resumeHeaders.slice(1).every((value) => value === "1")).toBe(true);
  });

  test("a 404 while resuming stops the retries: the job is gone", async () => {
    // The console no longer has the exchange (deleted, or forgotten by a
    // restart). Retrying cannot bring it back, so the client reports it at once.
    vi.useFakeTimers();
    const { fetchImpl, calls } = droppingEventsFetch(() =>
      Promise.resolve(new Response(null, { status: 404 })),
    );
    const outcome = drain(createFetchJobApiClient(fetchImpl));
    await vi.advanceTimersByTimeAsync(60000);
    const { error } = await outcome;

    expect(error).toBeInstanceOf(JobApiRequestError);
    expect((error as JobApiRequestError).status).toBe(404);
    expect(calls).toHaveLength(2);
  });

  test("the budget resets on progress, surviving drops that together exceed it", async () => {
    // Two progress points, each followed by three failed reconnects -- six
    // failures in all, over the five-attempt budget if it never reset, though no
    // single stretch reaches it. The run still completes: pinning that the
    // counter resets on a progressing reconnect rather than merely staying under
    // a never-reset ceiling.
    vi.useFakeTimers();
    const calls: Array<RequestInit | undefined> = [];
    const failingCalls = new Set([2, 3, 4, 6, 7, 8]);
    const frames = [
      'id: 1\ndata: {"v":1,"type":"stage","id":"one"}\n\n',
      'id: 2\ndata: {"v":1,"type":"stage","id":"two"}\n\n',
      'id: 3\ndata: {"v":1,"type":"result","resultWritten":true}\n\n',
    ];
    let nextFrame = 0;
    const fetchImpl = ((
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      if (!String(input).endsWith("/events"))
        return Promise.resolve(new Response(null, { status: 404 }));
      calls.push(init);
      if (failingCalls.has(calls.length))
        return Promise.reject(new TypeError("network error"));
      const frame = frames[nextFrame++];
      return Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(frame));
              controller.close();
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        ),
      );
    }) as typeof fetch;

    const outcome = drain(createFetchJobApiClient(fetchImpl));
    await vi.advanceTimersByTimeAsync(60000);
    const { events, error } = await outcome;

    expect(events.map((event) => event.type)).toEqual([
      "stage",
      "stage",
      "result",
    ]);
    expect(error).toBeUndefined();
    expect(calls).toHaveLength(9);
  });
});

describe("createServerJobZeroSetupDriver intent", () => {
  /** A base zero-setup config (filedrop transport, inline input) tests override. */
  function zeroSetupConfig(): ServerJobZeroSetupDriverConfig {
    return {
      transport: { channel: "filedrop" },
      inputSource: { kind: "inline", csv: CONFIG_INPUT_CSV },
    };
  }

  test("POSTs a zero-setup intent: mode zeroSetup, filedrop, eventStream, no secret or terms", async () => {
    const { client, createdIntents } = scriptedClient([result(true)]);
    await createServerJobZeroSetupDriver(zeroSetupConfig(), client).run(
      driverEvents(new AbortController().signal),
    );

    expect(createdIntents).toHaveLength(1);
    const intent = createdIntents[0] as Record<string, unknown>;
    expect(intent.mode).toBe("zeroSetup");
    expect(intent.channel).toBe("filedrop");
    expect(intent.eventStream).toBe(true);
    expect(intent.inputCsv).toBe(CONFIG_INPUT_CSV);
    // The zero-setup mode has no exchange-mode credential or terms material.
    expect(intent.sharedSecret).toBeUndefined();
    expect(intent.linkageTerms).toBeUndefined();
    expect(intent.metadata).toBeUndefined();
  });

  test("an sftp zero-setup intent has NO connection field", async () => {
    const { client, createdIntents } = scriptedClient([result(true)]);
    await createServerJobZeroSetupDriver(
      { ...zeroSetupConfig(), transport: { channel: "sftp" } },
      client,
    ).run(driverEvents(new AbortController().signal));

    const intent = createdIntents[0] as Record<string, unknown>;
    expect(intent.channel).toBe("sftp");
    // Only the discriminants and the input source: no remote, host, port, path, or
    // any other connection material can ride the intent (the console composes the
    // connection from its own effective server).
    expect(Object.keys(intent).sort()).toEqual([
      "channel",
      "eventStream",
      "inputCsv",
      "mode",
    ]);
  });

  test("a workFile input source maps to the inputFile arm, not inputCsv", async () => {
    const { client, createdIntents } = scriptedClient([result(true)]);
    await createServerJobZeroSetupDriver(
      {
        ...zeroSetupConfig(),
        inputSource: { kind: "workFile", name: "clients.csv" },
      },
      client,
    ).run(driverEvents(new AbortController().signal));

    const intent = createdIntents[0] as Record<string, unknown>;
    expect(intent.inputCsv).toBeUndefined();
    expect(intent.inputFile).toEqual({ name: "clients.csv" });
  });

  test("forwards the optional identity and linkageStrategy", async () => {
    const { client, createdIntents } = scriptedClient([result(true)]);
    await createServerJobZeroSetupDriver(
      {
        ...zeroSetupConfig(),
        identity: "County Health",
        linkageStrategy: "single-pass",
      },
      client,
    ).run(driverEvents(new AbortController().signal));

    expect(createdIntents[0]).toMatchObject({
      identity: "County Health",
      linkageStrategy: "single-pass",
    });
  });

  test("omits identity and linkageStrategy when the config sets neither", async () => {
    const { client, createdIntents } = scriptedClient([result(true)]);
    await createServerJobZeroSetupDriver(zeroSetupConfig(), client).run(
      driverEvents(new AbortController().signal),
    );

    const intent = createdIntents[0] as Record<string, unknown>;
    expect(intent.identity).toBeUndefined();
    expect(intent.linkageStrategy).toBeUndefined();
  });

  test("forwards the party's own field delimiter into the intent", async () => {
    // A zero-setup run composes no configuration document, so the choice made at
    // the file step reaches the CLI only as this field and the flag it becomes.
    const { client, createdIntents } = scriptedClient([result(true)]);
    await createServerJobZeroSetupDriver(
      { ...zeroSetupConfig(), csvDelimiter: "\t" },
      client,
    ).run(driverEvents(new AbortController().signal));

    expect(createdIntents[0]).toMatchObject({ csvDelimiter: "\t" });
  });

  test("omits the field delimiter when the config names none", async () => {
    const { client, createdIntents } = scriptedClient([result(true)]);
    await createServerJobZeroSetupDriver(zeroSetupConfig(), client).run(
      driverEvents(new AbortController().signal),
    );

    expect(
      (createdIntents[0] as Record<string, unknown>).csvDelimiter,
    ).toBeUndefined();
  });

  test("states the columns that may be blank in the intent, and nothing where there are none", async () => {
    const intentOf = async (config: ServerJobZeroSetupDriverConfig) => {
      const { client, createdIntents } = scriptedClient([result(true)]);
      await createServerJobZeroSetupDriver(config, client).run(
        driverEvents(new AbortController().signal),
      );
      return createdIntents[0];
    };
    const config = zeroSetupConfig();
    expect(
      await intentOf({ ...config, allowedBlankColumns: ["ssn", "dob"] }),
    ).toMatchObject({ allowedBlankColumns: ["ssn", "dob"] });
    expect(await intentOf(config)).not.toHaveProperty("allowedBlankColumns");
  });

  test("maps the console event stream onto the lifecycle (shared run body)", async () => {
    const { client } = scriptedClient([
      stages("prepare"),
      stage("prepare"),
      result(true),
    ]);
    const events = driverEvents(new AbortController().signal);
    await createServerJobZeroSetupDriver(zeroSetupConfig(), client).run(events);

    expect(events.onStages).toHaveBeenCalledTimes(1);
    expect(events.onStage).toHaveBeenCalledWith("prepare", undefined);
    const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
    expect(resultsUrlOf(outputs)).toBe("/api/jobs/job-1/result");
    expect(events.onError).not.toHaveBeenCalled();
  });

  test("onJobCreated fires with the created id", async () => {
    const created: Array<string> = [];
    const { client } = scriptedClient([result(true)]);
    await createServerJobZeroSetupDriver(
      { ...zeroSetupConfig(), onJobCreated: (jobId) => created.push(jobId) },
      client,
    ).run(driverEvents(new AbortController().signal));

    expect(created).toEqual(["job-1"]);
  });

  test("a terms-mismatch error (category config) passes through verbatim", async () => {
    // The zero-setup terms mismatch reaches the browser as a category-config error
    // event; the driver must preserve the category and message so the run surface
    // renders it clearly.
    const { client } = scriptedClient([
      errorEvent(
        "config",
        "linkage terms do not match the partner's inferred terms",
      ),
    ]);
    const events = driverEvents(new AbortController().signal);
    await createServerJobZeroSetupDriver(zeroSetupConfig(), client).run(events);

    const failure = events.onError.mock.calls[0][0] as {
      category: string;
      error: unknown;
    };
    expect(failure.category).toBe("config");
    expect((failure.error as Error).message).toBe(
      "linkage terms do not match the partner's inferred terms",
    );
  });
});

describe("createServerJobReattachDriver", () => {
  test("replays a finished job's full history to onResult, creating no job", async () => {
    const { client, createdIntents } = scriptedClient([
      stages("prepare", "exchange"),
      stage("prepare"),
      stage("exchange"),
      result(true),
    ]);
    const events = driverEvents(new AbortController().signal);

    await createServerJobReattachDriver("job-1", client).run(events);

    // Re-attach never creates a job; it only reads the id's stream.
    expect(createdIntents).toHaveLength(0);
    expect(events.onStages).toHaveBeenCalledTimes(1);
    expect(events.onStage.mock.calls.map((call) => call[0])).toEqual([
      "prepare",
      "exchange",
    ]);
    expect(events.onResult).toHaveBeenCalledTimes(1);
    const outputs = events.onResult.mock.calls[0][0] as RunOutputs;
    expect(resultsUrlOf(outputs)).toBe("/api/jobs/job-1/result");
    expect(events.onError).not.toHaveBeenCalled();
  });

  test("a stream 404 is reported as the onError the recovery panel maps to stale", async () => {
    const client: JobApiClient = {
      createJob: () => Promise.reject(new Error("re-attach never creates")),
      // Match the real stream: the non-ok status throws on the first pull.
      openEventStream: () => ({
        [Symbol.asyncIterator]: () => ({
          next: () =>
            Promise.reject(
              new JobApiRequestError(
                404,
                "GET /api/jobs/job-x/events failed with status 404",
              ),
            ),
        }),
      }),
      cancelJob: () => Promise.resolve(),
      deleteJob: () => Promise.resolve(),
      fetchJobStatus: () => Promise.resolve({ kind: "gone" }),
      fetchFinalRunStatus: () => Promise.resolve(SETTLED_WITH_NOTHING),
    };
    const events = driverEvents(new AbortController().signal);

    await createServerJobReattachDriver("job-x", client).run(events);

    expect(events.onResult).not.toHaveBeenCalled();
    expect(events.onError).toHaveBeenCalledTimes(1);
    const failure = events.onError.mock.calls[0][0] as {
      category: string;
      error: unknown;
    };
    expect(failure.category).toBe("exchange");
    expect(failure.error).toBeInstanceOf(JobApiRequestError);
    expect((failure.error as JobApiRequestError).status).toBe(404);
  });

  test("an already-aborted signal reads nothing", async () => {
    const { client } = scriptedClient([result(true)]);
    const controller = new AbortController();
    controller.abort();
    const events = driverEvents(controller.signal);

    await createServerJobReattachDriver("job-1", client).run(events);

    expect(events.onResult).not.toHaveBeenCalled();
    expect(events.onError).not.toHaveBeenCalled();
  });
});

describe("createFetchJobApiClient deleteJob and fetchJobStatus", () => {
  function statusFetch(body: unknown, status = 200): typeof fetch {
    return () =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          status,
          headers: { "Content-Type": "application/json" },
        }),
      );
  }

  test("deleteJob issues a DELETE to the job endpoint", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method ?? "GET" });
      return Promise.resolve(new Response(null, { status: 204 }));
    }) as typeof fetch;

    await createFetchJobApiClient(fetchImpl).deleteJob("job-5");

    expect(calls).toEqual([{ url: "/api/jobs/job-5", method: "DELETE" }]);
  });

  test("deleteJob rejects when the console does not answer 2xx", async () => {
    const fetchImpl = (() =>
      Promise.resolve(new Response(null, { status: 500 }))) as typeof fetch;

    const rejection = createFetchJobApiClient(fetchImpl).deleteJob("job-5");
    await expect(rejection).rejects.toThrow("500");
    await expect(rejection).rejects.toBeInstanceOf(JobApiRequestError);
    await expect(rejection).rejects.toMatchObject({ status: 500 });
  });

  test("fetchJobStatus reads a terminal status off a 200 as live", async () => {
    const signal = new AbortController().signal;
    await expect(
      createFetchJobApiClient(
        statusFetch({ status: "succeeded" }),
      ).fetchJobStatus("job-1", signal),
    ).resolves.toEqual({ kind: "live", status: "succeeded" });
  });

  test("fetchJobStatus reads the opened configuration a run used, and nothing from a value it cannot read", async () => {
    const signal = new AbortController().signal;
    const statusOf = (openedConfiguration: unknown) =>
      createFetchJobApiClient(
        statusFetch({ status: "failed", openedConfiguration }),
      ).fetchJobStatus("job-1", signal);
    for (const keyStoreNamed of [true, false])
      await expect(statusOf({ keyStoreNamed })).resolves.toEqual({
        kind: "live",
        status: "failed",
        openedConfiguration: { keyStoreNamed },
      });
    for (const unreadable of [undefined, null, true, {}, { keyStoreNamed: 1 }])
      await expect(statusOf(unreadable)).resolves.toEqual({
        kind: "live",
        status: "failed",
      });
  });

  test.each(["keptConfiguration", "acceptedInvitation", "quickExchange"])(
    "fetchJobStatus reads %s, and nothing from a value it cannot read",
    async (field) => {
      const statusOf = (value: unknown) =>
        createFetchJobApiClient(
          statusFetch({ status: "failed", [field]: value }),
        ).fetchJobStatus("job-1", new AbortController().signal);
      const live = { kind: "live", status: "failed" };
      await expect(statusOf(true)).resolves.toEqual({ ...live, [field]: true });
      await expect(statusOf("yes")).resolves.toEqual(live);
    },
  );

  test("a 200 with no recognizable status is live, defaulting to running (never gone)", async () => {
    const signal = new AbortController().signal;
    // A live in-memory job the status route answered 200 for must never resolve
    // to gone, or the recovery panel would delete it; default to running.
    await expect(
      createFetchJobApiClient(statusFetch({})).fetchJobStatus("job-1", signal),
    ).resolves.toEqual({ kind: "live", status: "running" });
  });

  test("only a confirmed 404 is gone; a 500 or a network error is unreachable", async () => {
    const signal = new AbortController().signal;
    const notFound: typeof fetch = () =>
      Promise.resolve(new Response(null, { status: 404 }));
    // A confirmed 404 is the only outcome that authorizes a destructive reclaim.
    await expect(
      createFetchJobApiClient(notFound).fetchJobStatus("job-1", signal),
    ).resolves.toEqual({ kind: "gone" });
    // A non-404 fault and a network error are transient, NOT a removal: the caller
    // leaves the record intact rather than delete a live exchange over a blip.
    await expect(
      createFetchJobApiClient(statusFetch(null, 500)).fetchJobStatus(
        "job-1",
        signal,
      ),
    ).resolves.toEqual({ kind: "unreachable" });
    await expect(
      createFetchJobApiClient(() =>
        Promise.reject(new Error("offline")),
      ).fetchJobStatus("job-1", signal),
    ).resolves.toEqual({ kind: "unreachable" });
  });
});

describe("fetchSftpConnection", () => {
  function jsonResponse(body: unknown, status = 200): typeof fetch {
    return () =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          status,
          headers: { "Content-Type": "application/json" },
        }),
      );
  }

  const none = { connection: null };

  test("returns the validated projection, optional fields preserved", async () => {
    await expect(
      fetchSftpConnection(
        jsonResponse({
          configured: true,
          host: "sftp.example.gov",
          port: 2222,
          path: "/x",
        }),
      ),
    ).resolves.toEqual({
      connection: {
        host: "sftp.example.gov",
        port: 2222,
        path: "/x",
        credentialWarnings: [],
      },
    });
    await expect(
      fetchSftpConnection(
        jsonResponse({ configured: true, host: "dr.example.gov" }),
      ),
    ).resolves.toEqual({
      connection: { host: "dr.example.gov", credentialWarnings: [] },
    });
  });

  test("keeps a well-formed username and fingerprint, and drops any other", async () => {
    const fingerprint = `SHA256:${"A".repeat(43)}`;
    const answered = (fields: Record<string, unknown>) =>
      fetchSftpConnection(
        jsonResponse({ configured: true, host: "h", ...fields }),
      );
    for (const hostKeyFingerprint of [
      fingerprint,
      [fingerprint, `SHA256:${"E".repeat(43)}`],
    ])
      await expect(
        answered({ username: "linkage", hostKeyFingerprint }),
      ).resolves.toEqual({
        connection: {
          host: "h",
          username: "linkage",
          hostKeyFingerprint,
          credentialWarnings: [],
        },
      });
    for (const fields of [
      { username: "" },
      { username: 7 },
      { hostKeyFingerprint: "MD5:00" },
      { hostKeyFingerprint: [] },
      { hostKeyFingerprint: [fingerprint, 7] },
      { password: "s3cret", passwordRef: "@/secrets/pw" },
    ])
      await expect(answered(fields)).resolves.toEqual({
        connection: { host: "h", credentialWarnings: [] },
      });
  });

  test("returns a whole split-directory pair", async () => {
    await expect(
      fetchSftpConnection(
        jsonResponse({
          configured: true,
          host: "sftp.example.gov",
          inboundPath: "/exchange/in",
          outboundPath: "/exchange/out",
        }),
      ),
    ).resolves.toEqual({
      connection: {
        host: "sftp.example.gov",
        inboundPath: "/exchange/in",
        outboundPath: "/exchange/out",
        credentialWarnings: [],
      },
    });
  });

  test("a half pair, or a pair beside a shared path, resolves to none configured", async () => {
    // Neither is a shape the console can author. Dropping the connection is
    // what keeps a run -- and the invitation minted from the same projection --
    // from naming a directory layout the browser only half read.
    const incoherent: Array<unknown> = [
      { configured: true, host: "h", inboundPath: "/in" },
      { configured: true, host: "h", outboundPath: "/out" },
      { configured: true, host: "h", inboundPath: "/in", outboundPath: "" },
      {
        configured: true,
        host: "h",
        path: "/x",
        inboundPath: "/in",
        outboundPath: "/out",
      },
    ];
    for (const body of incoherent)
      await expect(fetchSftpConnection(jsonResponse(body))).resolves.toEqual(
        none,
      );
  });

  test("parses credentialWarnings, dropping non-string entries", async () => {
    await expect(
      fetchSftpConnection(
        jsonResponse({
          configured: true,
          host: "sftp.example.gov",
          credentialWarnings: [
            "a credential is in the mounted folder",
            7,
            null,
          ],
        }),
      ),
    ).resolves.toEqual({
      connection: {
        host: "sftp.example.gov",
        credentialWarnings: ["a credential is in the mounted folder"],
      },
    });
  });

  test.each(["sftp-url-directory"])(
    "keeps the quick-exchange refusal %s",
    async (zeroSetupRefusal) => {
      await expect(
        fetchSftpConnection(
          jsonResponse({
            configured: true,
            host: "sftp.example.gov",
            credentialWarnings: [],
            zeroSetupRefusal,
          }),
        ),
      ).resolves.toEqual({
        connection: {
          host: "sftp.example.gov",
          credentialWarnings: [],
          zeroSetupRefusal,
        },
      });
    },
  );

  test.each(["rendezvous-retain-required", "unknown-token", 7])(
    "drops a quick-exchange refusal it does not know (%s)",
    async (zeroSetupRefusal) => {
      await expect(
        fetchSftpConnection(
          jsonResponse({
            configured: true,
            host: "sftp.example.gov",
            credentialWarnings: [],
            zeroSetupRefusal,
          }),
        ),
      ).resolves.toEqual({
        connection: { host: "sftp.example.gov", credentialWarnings: [] },
      });
    },
  );

  test("GETs the sftp route", async () => {
    const urls: Array<string> = [];
    await fetchSftpConnection((input: RequestInfo | URL) => {
      urls.push(String(input));
      return Promise.resolve(
        new Response(JSON.stringify({ configured: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    });
    expect(urls).toEqual(["/api/jobs/sftp"]);
  });

  test("an enabled API with no server resolves to none configured", async () => {
    await expect(
      fetchSftpConnection(jsonResponse({ configured: false })),
    ).resolves.toEqual(none);
  });

  test("a non-2xx resolves to none configured (fail toward authoring)", async () => {
    // 404 is also the gate's disabled-API response; any non-2xx means "no
    // server-job run can start here".
    for (const status of [404, 500])
      await expect(
        fetchSftpConnection(
          jsonResponse({ configured: true, host: "h" }, status),
        ),
      ).resolves.toEqual(none);
  });

  test("a malformed body resolves to none configured, never a partial connection", async () => {
    const malformed: Array<unknown> = [
      [],
      "prod_east",
      null,
      { configured: true },
      { configured: true, host: "" },
      { host: "h" },
      { configured: false, host: "h" },
      { configured: true, host: "h", port: "2222" },
      { configured: true, host: "h", port: 0 },
      { configured: true, host: "h", port: 65536 },
      { configured: true, host: "h", path: "" },
    ];
    for (const body of malformed)
      await expect(fetchSftpConnection(jsonResponse(body))).resolves.toEqual(
        none,
      );
  });

  test("a network error and a non-JSON body resolve to none configured", async () => {
    await expect(
      fetchSftpConnection(() => Promise.reject(new Error("offline"))),
    ).resolves.toEqual(none);
    const htmlResponse: typeof fetch = () =>
      Promise.resolve(
        new Response("<html>gateway error</html>", { status: 200 }),
      );
    await expect(fetchSftpConnection(htmlResponse)).resolves.toEqual(none);
  });
});

describe("fetchSlotOccupancy", () => {
  const signal = new AbortController().signal;

  function jsonResponse(body: unknown, status = 200): typeof fetch {
    return () =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          status,
          headers: { "Content-Type": "application/json" },
        }),
      );
  }

  const free = { occupied: false };

  test("reads occupied plus the occupant id off an occupied slot", async () => {
    await expect(
      fetchSlotOccupancy(
        signal,
        jsonResponse({
          occupied: true,
          id: "11111111-2222-4333-8444-555555555555",
        }),
      ),
    ).resolves.toEqual({
      occupied: true,
      id: "11111111-2222-4333-8444-555555555555",
    });
  });

  test("reads occupied:false off a free slot", async () => {
    await expect(
      fetchSlotOccupancy(signal, jsonResponse({ occupied: false })),
    ).resolves.toEqual(free);
  });

  test("GETs the slot route", async () => {
    const urls: Array<string> = [];
    await fetchSlotOccupancy(signal, (input: RequestInfo | URL) => {
      urls.push(String(input));
      return Promise.resolve(
        new Response(JSON.stringify({ occupied: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    });
    expect(urls).toEqual(["/api/jobs/slot"]);
  });

  test("a non-2xx resolves to free (a disabled API's 404 among them)", async () => {
    for (const status of [404, 500])
      await expect(
        fetchSlotOccupancy(
          signal,
          jsonResponse({ occupied: true, id: "x" }, status),
        ),
      ).resolves.toEqual(free);
  });

  test("a malformed body resolves to free, never a partial occupancy", async () => {
    const malformed: Array<unknown> = [
      [],
      "occupied",
      null,
      { occupied: true },
      { occupied: true, id: "" },
      { occupied: true, id: 7 },
      { occupied: "true", id: "x" },
      { id: "x" },
    ];
    for (const body of malformed)
      await expect(
        fetchSlotOccupancy(signal, jsonResponse(body)),
      ).resolves.toEqual(free);
  });

  test("a network error and a non-JSON body resolve to free", async () => {
    await expect(
      fetchSlotOccupancy(signal, () => Promise.reject(new Error("offline"))),
    ).resolves.toEqual(free);
    const htmlResponse: typeof fetch = () =>
      Promise.resolve(
        new Response("<html>gateway error</html>", { status: 200 }),
      );
    await expect(fetchSlotOccupancy(signal, htmlResponse)).resolves.toEqual(
      free,
    );
  });
});
