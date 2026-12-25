import { expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import { PSIParticipant } from "../../src/psi/participant.ts";
import type { PsiProgress } from "../../src/psi/participant.ts";
import { InProcessPsiEngine, type PsiEngine } from "../../src/psi/psiEngine.ts";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { UNBOUNDED_PSI_ELEMENTS } from "../utils/psiElementBounds.ts";

// What a progress display reads off a round: the element count each crypto
// operation covers, and how long it ran. The counts are the whole point -- a
// display that names the wrong figure tells the operator a dataset size that is
// not the one being masked -- so each is asserted against the set that produced
// it rather than against a cap or a bound.

const psiLibrary = await PSI();

const senderValues = ["Alice", "Bob", "Carol", "David", "Elizabeth"];
const receiverValues = ["Carol", "Elizabeth", "Henry"];

// A set the engine splits at this size, so the mid-operation reports below are
// driven by the real chunk loop rather than a stand-in.
const CHUNK_ELEMENTS = 20;
const CHUNKED_VALUES = Array.from({ length: 100 }, (_, index) => `v-${index}`);

function chunkingEngine(role: "starter" | "joiner"): InProcessPsiEngine {
  return new InProcessPsiEngine(
    psiLibrary,
    role,
    role,
    "identifier-revealing",
    { chunkElements: CHUNK_ELEMENTS },
  );
}

function participant(
  id: string,
  role: "starter" | "joiner",
  reports: Array<PsiProgress>,
  engine?: PsiEngine,
): PSIParticipant {
  return new PSIParticipant(
    id,
    psiLibrary,
    { role, verbose: 0 },
    UNBOUNDED_PSI_ELEMENTS,
    engine,
    (progress) => reports.push(progress),
  );
}

// The reported operations in order, one entry per operation, with the count and
// the two states it reported. Pairing them here is what makes a missing or
// duplicated report a failure rather than something a per-field assertion
// happens to step over.
function operationsFrom(
  reports: ReadonlyArray<PsiProgress>,
): Array<{ operation: string; elements: number; states: Array<string> }> {
  const operations: Array<{
    operation: string;
    elements: number;
    states: Array<string>;
  }> = [];
  for (const report of reports) {
    const last = operations.at(-1);
    if (report.state === "started" || last === undefined) {
      operations.push({
        operation: report.operation,
        elements: report.elements,
        states: [report.state],
      });
      continue;
    }
    last.states.push(report.state);
  }
  return operations;
}

test("an identifier-revealing round reports each operation's element count", async () => {
  const [senderConn, receiverConn] = createMessagePipe();
  const senderReports: Array<PsiProgress> = [];
  const receiverReports: Array<PsiProgress> = [];

  await Promise.all([
    participant("sender", "starter", senderReports).identifyIntersection(
      senderConn,
      senderValues,
    ),
    participant("receiver", "joiner", receiverReports).identifyIntersection(
      receiverConn,
      receiverValues,
    ),
  ]);

  // The sender masks its own set, then the receiver's request -- the inbound
  // count read off the frame itself, which is why it is the receiver's set size
  // and not the sender's or an element bound.
  expect(operationsFrom(senderReports)).toStrictEqual([
    {
      operation: "createServerSetup",
      elements: senderValues.length,
      states: ["started", "finished"],
    },
    {
      operation: "processClientRequest",
      elements: receiverValues.length,
      states: ["started", "finished"],
    },
  ]);
  // The receiver masks its own set, then matches the response, which holds one
  // element per value it asked about.
  expect(operationsFrom(receiverReports)).toStrictEqual([
    {
      operation: "createClientRequest",
      elements: receiverValues.length,
      states: ["started", "finished"],
    },
    {
      operation: "computeAssociationTable",
      elements: receiverValues.length,
      states: ["started", "finished"],
    },
  ]);
});

test("a duration rides the settled report and nothing else", async () => {
  const reports: Array<PsiProgress> = [];
  await participant("sender", "starter", reports).createServerSetup(
    senderValues,
  );

  const [started, finished] = reports;
  expect(started.state).toBe("started");
  expect(started.durationMs).toBeUndefined();
  expect(finished.state).toBe("finished");
  expect(finished.durationMs).toBeGreaterThanOrEqual(0);
  expect(Number.isFinite(finished.durationMs)).toBe(true);
});

test("a count-only round reports the counting operation", async () => {
  const [senderConn, receiverConn] = createMessagePipe();
  const receiverReports: Array<PsiProgress> = [];
  const sender = participant(
    "sender",
    "starter",
    [],
    new InProcessPsiEngine(
      psiLibrary,
      "starter",
      "sender",
      "count-only-permuted",
    ),
  );
  const receiver = participant(
    "receiver",
    "joiner",
    receiverReports,
    new InProcessPsiEngine(
      psiLibrary,
      "joiner",
      "receiver",
      "count-only-permuted",
    ),
  );
  const declared = {
    senderRecords: senderValues.length,
    receiverRecords: receiverValues.length,
  };

  await Promise.all([
    sender.countPermutedRound(senderConn, senderValues, declared),
    receiver.countPermutedRound(receiverConn, receiverValues, declared),
  ]);
  expect(await receiver.finishPermutedCount(1)).toBe(2);

  expect(operationsFrom(receiverReports)).toStrictEqual([
    {
      operation: "createClientRequest",
      elements: receiverValues.length,
      states: ["started", "finished"],
    },
    {
      operation: "computeIntersectionCardinality",
      elements: receiverValues.length,
      states: ["started", "finished"],
    },
  ]);
});

test("an operation that raises reports failed, not finished", async () => {
  const reports: Array<PsiProgress> = [];
  const refusing = {
    createServerSetup: () => Promise.reject(new Error("engine refused")),
  } as unknown as PsiEngine;

  await expect(
    participant("sender", "starter", reports, refusing).createServerSetup(
      senderValues,
    ),
  ).rejects.toThrow("engine refused");

  expect(reports.map((report) => report.state)).toStrictEqual([
    "started",
    "failed",
  ]);
  expect(reports[1].elements).toBe(senderValues.length);
});

test("a raising reporter neither relabels nor repeats a finished operation", async () => {
  const reports: Array<PsiProgress> = [];
  const raising = new PSIParticipant(
    "sender",
    psiLibrary,
    { role: "starter", verbose: 0 },
    UNBOUNDED_PSI_ELEMENTS,
    undefined,
    (progress) => {
      reports.push(progress);
      if (progress.state === "finished") throw new Error("reporter refused");
    },
  );

  await expect(raising.createServerSetup(senderValues)).rejects.toThrow(
    "reporter refused",
  );

  expect(reports.map((report) => report.state)).toStrictEqual([
    "started",
    "finished",
  ]);
});

test("an operation over a set the engine splits reports its processed count", async () => {
  const reports: Array<PsiProgress> = [];
  await participant(
    "sender",
    "starter",
    reports,
    chunkingEngine("starter"),
  ).createServerSetup(CHUNKED_VALUES);

  expect(reports.map((report) => report.state)).toStrictEqual([
    "started",
    "progress",
    "progress",
    "progress",
    "progress",
    "finished",
  ]);
  const mid = reports.filter((report) => report.state === "progress");
  // Every mid-operation report names the operation the participant dispatched
  // and the set it covers, and holds a count short of that set: the figure the
  // last chunk reaches is what the finished report states.
  for (const report of mid) {
    expect(report.operation).toBe("createServerSetup");
    expect(report.elements).toBe(CHUNKED_VALUES.length);
    expect(report.durationMs).toBeUndefined();
    expect(report.processed).toBeLessThan(CHUNKED_VALUES.length);
  }
  expect(mid.map((report) => report.processed)).toStrictEqual([20, 40, 60, 80]);
  expect(reports.at(-1)?.processed).toBeUndefined();
});

test("a count the engine repeats, or one of 0, is not reported", async () => {
  const reports: Array<PsiProgress> = [];
  let tick: (processed: number) => void = () => {};
  const repeating = {
    observeProcessedElements: (report: (processed: number) => void) => {
      tick = report;
    },
    createServerSetup: () => {
      for (const processed of [0, 0, 2, 2, 2, 4, 4]) tick(processed);
      return Promise.resolve({ setup: new Uint8Array(), permutation: [] });
    },
  } as unknown as PsiEngine;
  const sender = participant("sender", "starter", reports, repeating);

  for (let operation = 0; operation < 2; operation += 1) {
    reports.length = 0;
    await sender.createServerSetup(senderValues);
    expect(
      reports.map(({ state, processed }) => [state, processed]),
    ).toStrictEqual([
      ["started", undefined],
      ["progress", 2],
      ["progress", 4],
      ["finished", undefined],
    ]);
  }
});

test("a reporter that raises mid-operation neither aborts nor repeats it", async () => {
  const reports: Array<PsiProgress> = [];
  const raising = new PSIParticipant(
    "sender",
    psiLibrary,
    { role: "starter", verbose: 0 },
    UNBOUNDED_PSI_ELEMENTS,
    chunkingEngine("starter"),
    (progress) => {
      reports.push(progress);
      if (progress.state === "progress") throw new Error("reporter refused");
    },
  );

  await expect(
    raising.createServerSetup(CHUNKED_VALUES),
  ).resolves.toHaveProperty("setup");
  expect(reports.map((report) => report.state)).toStrictEqual([
    "started",
    "progress",
    "progress",
    "progress",
    "progress",
    "finished",
  ]);
});

test("a processed-count sink is registered only where a caller renders one", () => {
  let registrations = 0;
  const counting = {
    observeProcessedElements: () => {
      registrations += 1;
    },
  } as unknown as PsiEngine;
  const build = (onProgress?: (progress: PsiProgress) => void): void => {
    new PSIParticipant(
      "sender",
      psiLibrary,
      { role: "starter", verbose: 0 },
      UNBOUNDED_PSI_ELEMENTS,
      counting,
      onProgress,
    );
  };

  build();
  expect(registrations).toBe(0);
  build(() => {});
  expect(registrations).toBe(1);
});

test("an engine that reports no processed count runs the operation anyway", async () => {
  const reports: Array<PsiProgress> = [];
  const countless = {
    createServerSetup: () =>
      Promise.resolve({ setup: new Uint8Array(), permutation: [] }),
  } as unknown as PsiEngine;

  await participant("sender", "starter", reports, countless).createServerSetup(
    senderValues,
  );
  expect(reports.map((report) => report.state)).toStrictEqual([
    "started",
    "finished",
  ]);
});

test("a participant given no reporter runs the operation unchanged", async () => {
  const silent = new PSIParticipant(
    "sender",
    psiLibrary,
    { role: "starter", verbose: 0 },
    UNBOUNDED_PSI_ELEMENTS,
  );

  await expect(silent.createServerSetup(senderValues)).resolves.toHaveProperty(
    "setup",
  );
});
