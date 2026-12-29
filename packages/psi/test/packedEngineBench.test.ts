import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import {
  MIN_VALUE_BYTES,
  WasmMemoryMeter,
  benchValue,
  memoryTargetBytesPerElement,
  median,
  parseRunFlags,
  prepareInputs,
  prepareOperation,
  summarize,
} from "./packedEngineBench.ts";
import { loadNativeAddonOrSkip } from "@alcove/testkit/nativeAddon";

import type { PackedEngine } from "@openmined/psi.js/packed";
import type {
  BenchOperation,
  BenchRecord,
  BenchSpec,
} from "./packedEngineBench.ts";

const OPERATIONS: ReadonlyArray<BenchOperation> = [
  "mask",
  "setup",
  "remask",
  "match",
];

const specOf = (
  operation: BenchOperation,
  overrides: Partial<BenchSpec> = {},
): BenchSpec => ({
  operation,
  elements: 24,
  valueBytes: 8,
  threads: 1,
  overlap: 0,
  pieceBytes: 100,
  ...overrides,
});

describe("the bench's values", () => {
  test("are distinct and average the length asked for", () => {
    for (const valueBytes of [MIN_VALUE_BYTES, 8, 40]) {
      const values = Array.from({ length: 3_000 }, (_, index) =>
        Buffer.from(benchValue(index, valueBytes)).toString("utf8"),
      );
      expect(new Set(values).size).toBe(values.length);
      expect(values.join("").length / values.length).toBe(valueBytes);
      expect(values.every((value) => /^[a-z0-9]+$/.test(value))).toBe(true);
    }
  });
});

describe.each(["wasm", "native"] as const)(
  "the operations on %s",
  (backend) => {
    let engine: PackedEngine | undefined;
    let directory: string;

    beforeAll(async () => {
      directory = mkdtempSync(join(tmpdir(), "packed-engine-bench-test-"));
      engine = backend === "wasm" ? await PSI() : await loadNativeAddonOrSkip();
    });

    afterAll(() => rmSync(directory, { recursive: true, force: true }));

    const drive = (spec: BenchSpec, samples: number): void => {
      const operation = prepareOperation(
        engine!,
        spec,
        prepareInputs(engine!, spec, directory),
      );
      try {
        // Twice, since a timed run repeats the pass over the same buffers.
        for (let pass = 0; pass < 2; pass += 1) {
          operation.pass();
          operation.check(samples);
        }
      } finally {
        operation.dispose();
      }
    };

    test.for(OPERATIONS)(
      "%s gives the independent reference's points at every element",
      (operation, { skip }) => {
        if (!engine) skip("no native addon ships for this platform");
        for (const valueBytes of [8, 40])
          drive(specOf(operation, { valueBytes, overlap: 9 }), 24);
      },
    );

    test.for([0, 24])("a match with %i shared values", (overlap, { skip }) => {
      if (!engine) skip("no native addon ships for this platform");
      drive(specOf("match", { overlap }), 24);
    });

    // The WebAssembly engine runs one thread.
    test.for(backend === "native" ? OPERATIONS : [])(
      "%s on three threads",
      (operation, { skip }) => {
        if (!engine) skip("no native addon ships for this platform");
        drive(
          specOf(operation, { elements: 800, threads: 3, overlap: 300 }),
          8,
        );
      },
    );

    test("a check refuses output that is not the operation's", ({ skip }) => {
      if (!engine) skip("no native addon ships for this platform");
      const spec = specOf("remask", { valueBytes: 9 });
      const inputs = prepareInputs(engine!, spec, directory);
      const operation = prepareOperation(
        engine!,
        { ...spec, valueBytes: 10 },
        inputs,
      );
      operation.pass();
      expect(() => operation.check(2)).toThrow("the reference is");
      operation.dispose();
    });
  },
);

describe("the WebAssembly memory meter", () => {
  test("bounds what an allocation needs to a page each side", async () => {
    const meter = new WasmMemoryMeter();
    try {
      const engine = await PSI();
      meter.fill(engine);
      for (const bytes of [300_000, 5_000_000]) {
        meter.begin();
        const buffer = engine.allocateBytes(bytes);
        const memory = meter.end();
        expect(memory.growthExact).toBe(true);
        expect(memory.addedLowerBytes).toBeLessThanOrEqual(bytes);
        expect(memory.addedUpperBytes).toBeGreaterThanOrEqual(bytes);
        expect(memory.addedUpperBytes - memory.addedLowerBytes).toBe(131_072);
        expect(buffer.view().every((byte) => byte === 0)).toBe(true);
      }
    } finally {
      meter.uninstall();
    }
  });
});

describe("the targets", () => {
  test("are the Targets table's at 8-byte values", () => {
    const at8 = (operation: BenchOperation, backend: "native" | "wasm") =>
      memoryTargetBytesPerElement(
        specOf(operation, { elements: 100, overlap: 50 }),
        backend,
        8,
      );
    expect(OPERATIONS.map((operation) => at8(operation, "wasm"))).toEqual([
      61, 114, 98, 53,
    ]);
    expect(OPERATIONS.map((operation) => at8(operation, "native"))).toEqual([
      53, 106, 49, 53,
    ]);
  });
});

describe("the summary", () => {
  const record = (overrides: Partial<BenchRecord>): BenchRecord => ({
    ...specOf("mask", { elements: 1_000 }),
    date: "2026-01-01T00:00:00.000Z",
    backend: "native",
    engineVersion: "0",
    measuredValueBytes: 8,
    memory: {
      measure: "resident set",
      beforeBytes: 0,
      peakBytes: 55_000,
      addedLowerBytes: 55_000,
      addedUpperBytes: 55_000,
      highWaterReset: true,
    },
    secondsPerElement: [6e-6, 6e-6, 9e-6],
    medianSecondsPerElement: 6e-6,
    firstPassSeconds: {},
    host: "host",
    cpu: "cpu",
    hardwareThreads: 6,
    nodeVersion: "v0",
    loadAverageOneMinute: 0,
    ...overrides,
  });
  const withBounds = (lower: number, upper: number): BenchRecord =>
    record({
      memory: {
        ...record({}).memory,
        addedLowerBytes: lower,
        addedUpperBytes: upper,
      },
    });

  test.each([
    [55_000, 55_000, "within"],
    [50_000, 60_000, "undecided"],
    [56_000, 56_000, "over"],
  ])("%i to %i bytes over 1,000 elements is %s", (lower, upper, result) => {
    const summary = summarize([withBounds(lower, upper)]);
    expect(summary).toContain(`| 53.0 | 55.7 | ${result} | - |`);
  });

  test("takes the largest memory figure of like runs", () => {
    const summary = summarize([
      withBounds(50_000, 50_000),
      withBounds(70_000, 70_000),
    ]);
    expect(summary).toContain("| 2 | 70.0 | 53.0 | 55.7 | over |");
  });

  test("gives the speedup over one thread of the same run only", () => {
    const summary = summarize([
      record({}),
      record({ threads: 6, secondsPerElement: [2e-6] }),
      record({ threads: 6, secondsPerElement: [2e-6], elements: 2_000 }),
    ]);
    expect(summary).toContain("| 6 | 1 | 2.00 | 3.00x |");
    expect(summary).toContain("| 6 | 1 | 2.00 | no one-thread run |");
  });

  test("says when the high-water mark was not reset", () => {
    const { memory } = record({});
    const summary = summarize([
      record({ memory: { ...memory, highWaterReset: false } }),
    ]);
    expect(summary).toContain("high-water mark not reset");
  });

  test("the median of an even count is the middle two's mean", () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

describe("the flags", () => {
  test.each([
    [["--operation=other", "--backend=wasm", "--elements=9"], "--operation"],
    [["--operation=mask", "--backend=gpu", "--elements=9"], "--backend"],
    [["--operation=mask", "--backend=wasm"], "--elements"],
    [
      ["--operation=mask", "--backend=wasm", "--elements=9", "--threads=2"],
      "one thread",
    ],
    [
      ["--operation=mask", "--backend=native", "--elements=9", "--threads=2"],
      "at least 512 elements",
    ],
    [
      ["--operation=match", "--backend=wasm", "--elements=9", "--overlap=10"],
      "--overlap",
    ],
    [
      ["--operation=mask", "--backend=wasm", "--elements=9", "--value-bytes=5"],
      "--value-bytes",
    ],
  ])("%j is refused", (args, message) => {
    expect(() => parseRunFlags(args)).toThrow(message);
  });
});
