import { describe, expect, test, vi } from "vitest";

import { computeFieldCoverage } from "@alcove/standardization/fieldCoverage";

import {
  NON_EMPTY_WORKER_CHAR_THRESHOLD,
  NON_EMPTY_WORKER_ROW_THRESHOLD,
  shouldComputeOffThread,
} from "../../../src/psi/workers/nonEmptyAggregate.js";

import { NonEmptyRateController } from "../../../src/psi/workers/nonEmptyAggregateController.js";

import type {
  AggregateRequest,
  AggregateResponse,
  AggregateWorker,
} from "../../../src/psi/workers/nonEmptyAggregateController.js";

import type { CSVRow } from "@alcove/csv/file";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

// A fake worker that mirrors the real one: it stores the seeded rows and, on a
// compute request, runs the SAME pure function the real worker runs and posts the
// result back asynchronously (a microtask, like a real worker message).
class FakeAggregateWorker implements AggregateWorker {
  onmessage: ((event: { data: AggregateResponse }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessageerror: ((event: unknown) => void) | null = null;
  readonly received: Array<AggregateRequest> = [];
  terminated = false;
  // A reply that fails to deserialize fires onmessageerror and never onmessage.
  replyFailsToDeserialize = false;
  private rows: ReadonlyArray<CSVRow> = [];

  postMessage(message: AggregateRequest): void {
    this.received.push(message);
    if (message.kind === "rows") {
      this.rows = message.rawRows;
      return;
    }
    if (this.replyFailsToDeserialize) {
      queueMicrotask(() => this.onmessageerror?.({ data: null }));
      return;
    }
    const response: AggregateResponse = {
      token: message.token,
      rates: computeFieldCoverage(this.rows, message.standardization),
    };
    queueMicrotask(() => this.onmessage?.({ data: response }));
  }

  terminate(): void {
    this.terminated = true;
  }
}

function rowsOf(count: number): Array<Record<string, string>> {
  return Array.from({ length: count }, (_, i) => ({ n: `name${i}` }));
}

const UPPER: Standardization = [
  { output: "first_name", input: "n", steps: [{ function: "to_upper_case" }] },
];

describe("NonEmptyRateController: off-main-thread dispatch above the threshold", () => {
  test("the threshold predicate moves to the worker strictly above the row cap", () => {
    expect(shouldComputeOffThread(rowsOf(NON_EMPTY_WORKER_ROW_THRESHOLD))).toBe(
      false,
    );
    expect(
      shouldComputeOffThread(rowsOf(NON_EMPTY_WORKER_ROW_THRESHOLD + 1)),
    ).toBe(true);
  });

  test("a few very large cells move off-thread even below the row cap", () => {
    // The sweep cost is rows x fields x per-cell, so a tiny-row file with huge cells
    // would freeze the main thread inline; the size budget catches it. A normal small
    // file stays inline.
    const huge = "x".repeat(NON_EMPTY_WORKER_CHAR_THRESHOLD + 1);
    expect(shouldComputeOffThread([{ n: huge }])).toBe(true);
    expect(shouldComputeOffThread([{ n: "small" }, { n: "rows" }])).toBe(false);
  });

  test("computes inline below the threshold without spawning a worker", async () => {
    const spawn = vi.fn(() => new FakeAggregateWorker());
    const rows = rowsOf(3);
    const controller = new NonEmptyRateController(rows, spawn);
    expect(controller.offThread).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
    await expect(controller.compute(UPPER)).resolves.toEqual(
      computeFieldCoverage(rows, UPPER),
    );
  });

  test("runs off the main thread above the threshold: spawns the worker, seeds the rows once, computes there", async () => {
    const fake = new FakeAggregateWorker();
    const spawn = vi.fn(() => fake);
    const rows = rowsOf(NON_EMPTY_WORKER_ROW_THRESHOLD + 1);
    const controller = new NonEmptyRateController(rows, spawn);

    // The off-thread path was taken, and the worker was seeded with the rows once at
    // construction (so a later edit posts only the standardization, never re-clones).
    expect(controller.offThread).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(fake.received).toEqual([{ kind: "rows", rawRows: rows }]);

    const rates = await controller.compute(UPPER);
    expect(fake.received).toContainEqual({
      kind: "compute",
      token: 0,
      standardization: UPPER,
    });
    expect(rates).toEqual(computeFieldCoverage(rows, UPPER));

    // A second recompute reuses the same worker and re-seeds nothing.
    await controller.compute(UPPER);
    const rowSeedings = fake.received.filter((m) => m.kind === "rows");
    expect(rowSeedings).toHaveLength(1);
    expect(fake.received.filter((m) => m.kind === "compute")).toHaveLength(2);

    controller.dispose();
    expect(fake.terminated).toBe(true);
  });

  test("a worker error fails the in-flight compute and a later compute rejects, never hanging", async () => {
    const fake = new FakeAggregateWorker();
    const controller = new NonEmptyRateController(
      rowsOf(NON_EMPTY_WORKER_ROW_THRESHOLD + 1),
      () => fake,
    );

    // The compute in flight when the worker dies is rejected (not left hanging), so
    // the hook can settle to an unavailable state.
    const inFlight = controller.compute(UPPER);
    fake.onerror?.("boom");
    await expect(inFlight).rejects.toBe("boom");
    // The broken worker is torn down so nothing keeps posting to it.
    expect(fake.terminated).toBe(true);

    // A later compute on the now-failed controller rejects at once rather than posting
    // to the dead worker and hanging on a promise it can never answer (the regression
    // this guards: a one-off worker error otherwise wedged the check in `pending`).
    await expect(controller.compute(UPPER)).rejects.toThrow(
      "aggregate worker failed",
    );
  });

  test("a reply that fails to deserialize fails the in-flight compute and a later compute rejects", async () => {
    const fake = new FakeAggregateWorker();
    const controller = new NonEmptyRateController(
      rowsOf(NON_EMPTY_WORKER_ROW_THRESHOLD + 1),
      () => fake,
    );

    fake.replyFailsToDeserialize = true;
    await expect(controller.compute(UPPER)).rejects.toEqual({ data: null });
    expect(fake.terminated).toBe(true);
    await expect(controller.compute(UPPER)).rejects.toThrow(
      "aggregate worker failed",
    );
  });

  test("a compute after dispose neither posts to the terminated worker nor settles", async () => {
    const fake = new FakeAggregateWorker();
    const controller = new NonEmptyRateController(
      rowsOf(NON_EMPTY_WORKER_ROW_THRESHOLD + 1),
      () => fake,
    );
    controller.dispose();

    const settled = vi.fn();
    void controller.compute(UPPER).then(settled, settled);
    // Flush microtasks: the disposed compute must not resolve, reject, or post a
    // compute message to the terminated worker.
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    expect(fake.received.filter((m) => m.kind === "compute")).toHaveLength(0);
  });
});
