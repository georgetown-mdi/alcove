import {
  inputMemoryNeedBytes,
  psiRoundMemoryNeedBytes,
} from "../../src/psiMemoryBudget";

// Reads the lines peakMemoryReport.mjs samples a party's memory into, and
// states them per linkage key beside the figures of
// docs/spec/FILE_SYNC_MEMORY.md.

interface FullCollection {
  before: number;
  after: number;
}

/** One line of a party's memory samples, in bytes. */
export interface MemorySample {
  /** When the sample was taken, in milliseconds since the epoch. */
  at: number;
  /** The linkage key the run was on, from 1; 0 before the first. */
  linkageKey: number;
  rss: number;
  /** The process's peak resident set from its start to this sample. */
  maxRss: number;
  /** Memory swapped out, on Linux. */
  swapped?: number;
  mainHeapUsed: number;
  /** The most main-thread heap in use as any collection since the last sample began. */
  mainHeapBeforeCollections: number;
  /** The main thread's full collections since the last sample. */
  fullCollections: FullCollection[];
  workers: Array<{ heapUsed: number }>;
}

/** What one stretch of a party's run peaked at, in bytes. */
export interface MemoryPeaks {
  peakRssBytes: number;
  /** The main thread's V8 heap in use, garbage included. */
  mainHeapPeakBytes: number;
  /**
   * The most main-thread heap any full collection left in use: what the run
   * keeps, read at the collections only. Undefined where none ran.
   */
  mainHeapLiveBytes?: number;
  fullCollections: number;
  workerHeapPeakBytes: number;
}

/** {@link MemoryPeaks} of one linkage key, or of the run before the first (0). */
export interface LinkageKeyMemory extends MemoryPeaks {
  linkageKey: number;
  /**
   * Whether the peak resident set is the kernel's own. Otherwise the process
   * peaked higher in an earlier key, and the figure is the highest sample.
   */
  peakRssExact: boolean;
}

/** A party's memory over its whole run and in each linkage key. */
export interface MemorySummary extends MemoryPeaks {
  /** The linkage key the peak resident set was reached in. */
  peakLinkageKey: number;
  /** The main thread's heap in use at the sample with the highest resident set. */
  mainHeapAtPeakBytes: number;
  /** What the first full collection after that sample left in use. */
  mainHeapLeftAfterPeakBytes?: number;
  /** The most memory swapped out at any sample; undefined off Linux. */
  peakSwappedBytes?: number;
  samples: number;
  linkageKeys: LinkageKeyMemory[];
}

function highest(values: number[]): number {
  return values.reduce((max, value) => Math.max(max, value), 0);
}

function peaksOf(samples: MemorySample[]): MemoryPeaks {
  const collections = samples.flatMap((sample) => sample.fullCollections);
  return {
    peakRssBytes: highest(samples.map((sample) => sample.maxRss)),
    mainHeapPeakBytes: highest(
      samples.flatMap((sample) => [
        sample.mainHeapUsed,
        sample.mainHeapBeforeCollections,
      ]),
    ),
    ...(collections.length > 0 && {
      mainHeapLiveBytes: highest(collections.map(({ after }) => after)),
    }),
    fullCollections: collections.length,
    workerHeapPeakBytes: highest(
      samples.flatMap((sample) =>
        sample.workers.map((worker) => worker.heapUsed),
      ),
    ),
  };
}

/**
 * The summary of the samples in `text`, one JSON line each, or undefined when
 * it holds none. A last line cut short by the process's death is left out.
 */
export function summarizeMemorySamples(
  text: string,
): MemorySummary | undefined {
  const samples = text
    .slice(0, text.lastIndexOf("\n") + 1)
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as MemorySample)
    .sort((a, b) => a.at - b.at);
  if (samples.length === 0) return undefined;

  let earlierPeak = 0;
  const linkageKeys = [...new Set(samples.map((sample) => sample.linkageKey))]
    .sort((a, b) => a - b)
    .map((linkageKey): LinkageKeyMemory => {
      const inKey = samples.filter(
        (sample) => sample.linkageKey === linkageKey,
      );
      const peaks = peaksOf(inKey);
      const peakRssExact = peaks.peakRssBytes > earlierPeak;
      earlierPeak = Math.max(earlierPeak, peaks.peakRssBytes);
      return {
        linkageKey,
        ...peaks,
        ...(!peakRssExact && {
          peakRssBytes: highest(inKey.map((sample) => sample.rss)),
        }),
        peakRssExact,
      };
    });

  const whole = peaksOf(samples);
  const highestSample = samples.reduce((max, sample) =>
    sample.rss > max.rss ? sample : max,
  );
  const nextCollection = samples
    .slice(samples.indexOf(highestSample) + 1)
    .flatMap((sample) => sample.fullCollections)[0];
  const swapped = samples.flatMap((sample) => sample.swapped ?? []);
  return {
    ...whole,
    peakLinkageKey: linkageKeys.reduce((max, key) =>
      key.peakRssExact ? key : max,
    ).linkageKey,
    mainHeapAtPeakBytes: highestSample.mainHeapUsed,
    ...(nextCollection !== undefined && {
      mainHeapLeftAfterPeakBytes: nextCollection.after,
    }),
    ...(swapped.length > 0 && { peakSwappedBytes: highest(swapped) }),
    samples: samples.length,
    linkageKeys,
  };
}

function bytes(value: number | undefined): string {
  return value === undefined ? "none" : value.toLocaleString("en-US");
}

/** The lines a completion run logs for a party of `rows` records. */
export function memoryReport(
  party: string,
  rows: number,
  memory: MemorySummary,
): string {
  const aRecord = (value: number | undefined): string =>
    value === undefined ? "" : ` (${(value / rows).toFixed(1)} a record)`;
  const round = psiRoundMemoryNeedBytes(rows);
  const need = round + inputMemoryNeedBytes(rows);
  const nameOf = (linkageKey: number): string =>
    linkageKey === 0 ? "before key 1" : `key ${linkageKey}`;
  const table = [
    [
      "",
      "peak RSS",
      "main heap peak",
      "main heap live",
      "full collections",
      "worker heap peak",
    ],
    ...memory.linkageKeys.map((key) => [
      nameOf(key.linkageKey),
      (key.peakRssExact ? "" : ">= ") + bytes(key.peakRssBytes),
      bytes(key.mainHeapPeakBytes),
      bytes(key.mainHeapLiveBytes),
      String(key.fullCollections),
      bytes(key.workerHeapPeakBytes),
    ]),
  ];
  return [
    `${party}, ${rows} records, memory in bytes:`,
    `  peak RSS ${bytes(memory.peakRssBytes)}, in ` +
      `${nameOf(memory.peakLinkageKey)}; less the ${bytes(round)} the ` +
      `matching is counted at, ${bytes(memory.peakRssBytes - round)}` +
      aRecord(memory.peakRssBytes - round),
    `  the memory check counts ${bytes(need)}, ` +
      `${((need / memory.peakRssBytes) * 100).toFixed(1)}% of the peak`,
    `  main heap peak ${bytes(memory.mainHeapPeakBytes)}` +
      `${aRecord(memory.mainHeapPeakBytes)}; live after a full collection, ` +
      `at most ${bytes(memory.mainHeapLiveBytes)}` +
      aRecord(memory.mainHeapLiveBytes),
    `  at the highest sample, main heap ${bytes(memory.mainHeapAtPeakBytes)}; ` +
      `left by the next full collection ` +
      bytes(memory.mainHeapLeftAfterPeakBytes),
    `  most swapped out ${bytes(memory.peakSwappedBytes)}; ` +
      `${memory.samples} samples`,
    ...table.map(
      (row) =>
        "  " +
        row
          .map((cell, column) =>
            column === 0 ? cell.padEnd(13) : cell.padStart(18),
          )
          .join(""),
    ),
  ].join("\n");
}
