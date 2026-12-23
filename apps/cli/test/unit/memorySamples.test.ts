import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { memoryReport, summarizeMemorySamples } from "../stress/memorySamples";

import type { MemorySample } from "../stress/memorySamples";

function sample(values: Partial<MemorySample>): MemorySample {
  return {
    at: 0,
    linkageKey: 0,
    rss: 0,
    maxRss: 0,
    mainHeapUsed: 0,
    mainHeapBeforeCollections: 0,
    fullCollections: [],
    workers: [],
    ...values,
  };
}

function lines(samples: MemorySample[]): string {
  return samples.map((each) => JSON.stringify(each) + "\n").join("");
}

const RUN = [
  sample({ at: 1, rss: 100, maxRss: 110, mainHeapUsed: 40 }),
  sample({
    at: 2,
    linkageKey: 1,
    rss: 300,
    maxRss: 320,
    mainHeapUsed: 90,
    mainHeapBeforeCollections: 120,
    fullCollections: [{ before: 120, after: 80 }],
    workers: [{ heapUsed: 30 }],
    swapped: 0,
  }),
  sample({
    at: 3,
    linkageKey: 1,
    rss: 250,
    maxRss: 320,
    mainHeapUsed: 70,
    fullCollections: [{ before: 95, after: 65 }],
    swapped: 5,
  }),
  sample({ at: 4, linkageKey: 2, rss: 260, maxRss: 320, mainHeapUsed: 85 }),
];

describe("a party's memory by linkage key", () => {
  it("takes the main heap's peak from the collections as well as the samples", () => {
    const memory = summarizeMemorySamples(lines(RUN));
    expect(memory).toMatchObject({
      peakRssBytes: 320,
      peakLinkageKey: 1,
      mainHeapPeakBytes: 120,
      mainHeapLiveBytes: 80,
      fullCollections: 2,
      workerHeapPeakBytes: 30,
      peakSwappedBytes: 5,
    });
  });

  it("reads what the peak left live at the next full collection, not an earlier one", () => {
    expect(summarizeMemorySamples(lines(RUN))).toMatchObject({
      mainHeapAtPeakBytes: 90,
      mainHeapLeftAfterPeakBytes: 65,
    });
  });

  it("marks a key the process had already peaked before as a sampled floor", () => {
    const memory = summarizeMemorySamples(lines(RUN));
    expect(
      memory?.linkageKeys.map(({ linkageKey, peakRssBytes, peakRssExact }) => [
        linkageKey,
        peakRssBytes,
        peakRssExact,
      ]),
    ).toEqual([
      [0, 110, true],
      [1, 320, true],
      [2, 260, false],
    ]);
  });

  it("states no live heap where no full collection ran", () => {
    const last = summarizeMemorySamples(lines(RUN))?.linkageKeys.at(-1);
    expect(last?.fullCollections).toBe(0);
    expect(last?.mainHeapLiveBytes).toBe(undefined);
  });

  it("leaves out a last line cut short", () => {
    expect(summarizeMemorySamples(lines(RUN) + '{"at":5,"rs')?.samples).toBe(4);
    expect(summarizeMemorySamples('{"at":5,"rs')).toBe(undefined);
  });
});

describe("the memory sampler", () => {
  it("puts each full collection in the linkage key it ran in while the thread is held", () => {
    const dir = mkdtempSync(join(tmpdir(), "alcove-memory-samples-"));
    try {
      const program = join(dir, "program.mjs");
      const sampleFile = join(dir, "samples");
      // Holds 80 MB through key 1 only, never yielding to the sampler's timer.
      writeFileSync(
        program,
        `const held = () => Array.from({ length: 1e7 }, () => 1.5);
         process.stderr.write("linking key 1 / 2\\n");
         let kept = held();
         gc();
         if (kept.length === 0) throw new Error();
         kept = undefined;
         process.stderr.write("linking key 2 / 2\\n");
         gc();`,
      );
      const run = spawnSync(
        process.execPath,
        [
          "--expose-gc",
          `--import=${
            pathToFileURL(
              fileURLToPath(
                new URL("../stress/peakMemoryReport.mjs", import.meta.url),
              ),
            ).href
          }`,
          program,
        ],
        {
          env: { ...process.env, ALCOVE_STRESS_MEMORY_SAMPLE_FILE: sampleFile },
          encoding: "utf8",
        },
      );
      expect(run.status).toBe(0);
      expect(run.stderr).toBe("linking key 1 / 2\nlinking key 2 / 2\n");
      const memory = summarizeMemorySamples(readFileSync(sampleFile, "utf8"));
      const [, first, second] = memory?.linkageKeys ?? [];
      expect([first.linkageKey, second.linkageKey]).toEqual([1, 2]);
      expect(first.mainHeapLiveBytes).toBeGreaterThan(80_000_000);
      expect(second.mainHeapLiveBytes).toBeLessThan(40_000_000);
      expect(first.mainHeapPeakBytes).toBeGreaterThanOrEqual(
        first.mainHeapLiveBytes ?? Number.NaN,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the report a completion run logs", () => {
  it("states the peak beyond the matching and the heap a record", () => {
    const report = memoryReport("sender (party a)", 1_000_000, {
      peakRssBytes: 1_665_000_000,
      peakLinkageKey: 2,
      mainHeapPeakBytes: 900_000_000,
      mainHeapLiveBytes: 700_000_000,
      fullCollections: 3,
      workerHeapPeakBytes: 0,
      mainHeapAtPeakBytes: 800_000_000,
      samples: 9,
      linkageKeys: [],
    });
    expect(report).toContain("1,000,000,000 (1000.0 a record)");
    expect(report).toContain("900,000,000 (900.0 a record)");
    expect(report).toContain("700,000,000 (700.0 a record)");
  });
});
