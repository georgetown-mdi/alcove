import {
  inputMemoryNeedBytes,
  psiRoundMemoryNeedBytes,
} from "../../src/psiMemoryBudget";

// Reads the lines peakMemoryReport.mjs samples a party's memory into, and
// states them per linkage key, and after matching, beside the figures of
// docs/spec/FILE_SYNC_MEMORY.md.

interface FullCollection {
  before: number;
  after: number;
}

/** When a line was written, and which part of the run it belongs to. */
interface SampleLine {
  /** In milliseconds since the epoch. */
  at: number;
  /** The linkage key the run was on, from 1; 0 before the first. */
  linkageKey: number;
  /** Set once the party has logged the end of matching. */
  afterMatching?: boolean;
}

/** One line of a party's process and main-thread memory, in bytes. */
export interface MemorySample extends SampleLine {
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
}

/** One worker's heap, in bytes, on the line written as it answered. */
export interface WorkerHeapSample extends SampleLine {
  worker: { heapUsed: number };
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

/**
 * {@link MemoryPeaks} of one linkage key, of the run before the first (0), or of
 * the run after matching.
 */
export interface LinkageKeyMemory extends MemoryPeaks {
  linkageKey: number;
  /**
   * `before key 1`, `key N`, or `after key N` for what followed matching. Where
   * the party logged no end of matching, its last key is `key N and after`.
   */
  name: string;
  /**
   * Whether the peak resident set is the kernel's own. Otherwise the process
   * peaked higher in an earlier key, and the figure is the highest sample.
   */
  peakRssExact: boolean;
}

/** A party's memory over its whole run and in each linkage key. */
export interface MemorySummary extends MemoryPeaks {
  /** The name of the row the peak resident set was reached in. */
  peakRowName: string;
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

function peaksOf(
  samples: MemorySample[],
  workerSamples: WorkerHeapSample[],
): MemoryPeaks {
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
      workerSamples.map((sample) => sample.worker.heapUsed),
    ),
  };
}

// Orders the run's parts: each key, then what followed its matching.
function partOf(line: SampleLine): number {
  return 2 * line.linkageKey + (line.afterMatching ? 1 : 0);
}

function nameOf(part: number, openEnded: boolean): string {
  const linkageKey = Math.floor(part / 2);
  if (linkageKey === 0) return "before key 1";
  if (part % 2 === 1) return `after key ${linkageKey}`;
  return openEnded ? `key ${linkageKey} and after` : `key ${linkageKey}`;
}

/**
 * The summary of the lines in `text`, one JSON object each, or undefined when
 * it holds no memory sample. A last line cut short by the process's death is
 * left out.
 */
export function summarizeMemorySamples(
  text: string,
): MemorySummary | undefined {
  const written = text
    .slice(0, text.lastIndexOf("\n") + 1)
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as MemorySample | WorkerHeapSample)
    .sort((a, b) => a.at - b.at);
  const samples = written.filter(
    (line): line is MemorySample => !("worker" in line),
  );
  const workerSamples = written.filter(
    (line): line is WorkerHeapSample => "worker" in line,
  );
  if (samples.length === 0) return undefined;

  const parts = [...new Set(samples.map(partOf))].sort((a, b) => a - b);
  const matchingEnded = samples.some((sample) => sample.afterMatching);
  let earlierPeak = 0;
  const linkageKeys = parts.map((part): LinkageKeyMemory => {
    const inPart = samples.filter((sample) => partOf(sample) === part);
    const peaks = peaksOf(
      inPart,
      workerSamples.filter((sample) => partOf(sample) === part),
    );
    const peakRssExact = peaks.peakRssBytes > earlierPeak;
    earlierPeak = Math.max(earlierPeak, peaks.peakRssBytes);
    return {
      linkageKey: Math.floor(part / 2),
      name: nameOf(part, !matchingEnded && part === parts.at(-1)),
      ...peaks,
      ...(!peakRssExact && {
        peakRssBytes: highest(inPart.map((sample) => sample.rss)),
      }),
      peakRssExact,
    };
  });

  const whole = peaksOf(samples, workerSamples);
  const highestSample = samples.reduce((max, sample) =>
    sample.rss > max.rss ? sample : max,
  );
  const nextCollection = samples
    .slice(samples.indexOf(highestSample) + 1)
    .flatMap((sample) => sample.fullCollections)[0];
  const swapped = samples.flatMap((sample) => sample.swapped ?? []);
  return {
    ...whole,
    peakRowName: linkageKeys.reduce((max, key) =>
      key.peakRssExact ? key : max,
    ).name,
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
      key.name,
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
      `${memory.peakRowName}; less the ${bytes(round)} the ` +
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
    `  most swapped out ${
      memory.peakSwappedBytes === undefined
        ? "not measured"
        : bytes(memory.peakSwappedBytes)
    }; ${memory.samples} samples`,
    ...table.map(
      (row) =>
        "  " +
        row
          .map((cell, column) =>
            column === 0 ? cell.padEnd(17) : cell.padStart(18),
          )
          .join(""),
    ),
  ].join("\n");
}
