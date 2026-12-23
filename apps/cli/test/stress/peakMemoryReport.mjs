// Loaded with `--import` into each party a completion stress test spawns: as
// the process exits, it writes the process's peak resident set, in bytes, to
// the file ALCOVE_STRESS_PEAK_RSS_FILE names. The PSI worker is a thread of the
// same process, so the figure covers it.
//
// With ALCOVE_STRESS_MEMORY_SAMPLE_FILE set, it also appends one JSON line to
// that file every 200 ms, at the end of each linkage key, and as the process
// exits: the linkage key the run is on (0 before the first), the process's
// resident set and its peak so far, its swapped-out memory on Linux, the main
// thread's process.memoryUsage(), what the main thread's collections since the
// last line saw, and each live worker's V8 heap (memorySamples.ts reads it).
//
// - The timer does not run while the main thread is held, so the main heap's
//   peak comes from v8.GCProfiler, which records the heap before and after
//   every collection.
// - The key is read off the party's own "linking key N / M" line as it is
//   written to stderr, so a line belongs to the key it was measured in.
// - A preload does not run inside a worker, so the worker figures are read from
//   the main thread through a wrapped Worker constructor, which reaches a CLI
//   that reads `Worker` off the module when it starts one, as the bundled CLI
//   does; samples that list no worker during a round mean it did not.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { GCProfiler } from "node:v8";
import { isMainThread } from "node:worker_threads";

const LINKING_KEY = /\blinking key (\d+) \/ \d+/;

const target = process.env.ALCOVE_STRESS_PEAK_RSS_FILE;
if (isMainThread && target !== undefined)
  process.on("exit", () => {
    writeFileSync(target, String(process.resourceUsage().maxRSS * 1024));
  });

const sampleFile = process.env.ALCOVE_STRESS_MEMORY_SAMPLE_FILE;
if (isMainThread && sampleFile !== undefined) {
  const workerThreads = createRequire(import.meta.url)("node:worker_threads");
  const BaseWorker = workerThreads.Worker;
  const liveWorkers = new Set();
  workerThreads.Worker = class extends BaseWorker {
    constructor(...args) {
      super(...args);
      liveWorkers.add(this);
      this.once("exit", () => liveWorkers.delete(this));
    }
  };
  syncBuiltinESMExports();

  const startProfiler = () => {
    const started = new GCProfiler();
    started.start();
    return started;
  };
  let profiler = startProfiler();
  const collectionsSinceLast = () => {
    const finished = profiler;
    // Started before the other stops, so no collection falls between the two.
    profiler = startProfiler();
    const { statistics } = finished.stop();
    const used = (state) => state.heapStatistics.usedHeapSize;
    return {
      mainHeapBeforeCollections: statistics.reduce(
        (max, collection) => Math.max(max, used(collection.beforeGC)),
        0,
      ),
      fullCollections: statistics
        .filter(({ gcType }) => gcType === "MarkSweepCompact")
        .map(({ beforeGC, afterGC }) => ({
          before: used(beforeGC),
          after: used(afterGC),
        })),
    };
  };

  const swappedBytes = () => {
    if (process.platform !== "linux") return undefined;
    const kib = /^VmSwap:\s+(\d+) kB$/m.exec(
      readFileSync("/proc/self/status", "utf8"),
    )?.[1];
    return kib === undefined ? undefined : Number(kib) * 1024;
  };

  let linkageKey = 0;
  const readMain = () => {
    const main = process.memoryUsage();
    return {
      at: Date.now(),
      linkageKey,
      rss: main.rss,
      maxRss: process.resourceUsage().maxRSS * 1024,
      swapped: swappedBytes(),
      mainHeapUsed: main.heapUsed,
      mainHeapTotal: main.heapTotal,
      mainExternal: main.external,
      mainArrayBuffers: main.arrayBuffers,
      ...collectionsSinceLast(),
    };
  };
  const append = (sample) =>
    appendFileSync(sampleFile, JSON.stringify(sample) + "\n");

  const writeToStderr = process.stderr.write;
  process.stderr.write = function (chunk, ...rest) {
    const key = LINKING_KEY.exec(String(chunk))?.[1];
    if (key !== undefined) {
      append({ ...readMain(), workers: [] });
      linkageKey = Number(key);
    }
    return writeToStderr.call(this, chunk, ...rest);
  };
  process.on("exit", () => append({ ...readMain(), workers: [] }));

  let sampling = false;
  const sample = async () => {
    if (sampling) return;
    sampling = true;
    try {
      const main = readMain();
      const workers = await Promise.all(
        [...liveWorkers].map((worker) =>
          worker.getHeapStatistics().then(
            (heap) => ({
              heapUsed: heap.used_heap_size,
              heapTotal: heap.total_heap_size,
              external: heap.external_memory,
              malloced: heap.malloced_memory,
            }),
            () => undefined,
          ),
        ),
      );
      append({
        ...main,
        workers: workers.filter((worker) => worker !== undefined),
      });
    } finally {
      sampling = false;
    }
  };
  setInterval(() => void sample(), 200).unref();
}
