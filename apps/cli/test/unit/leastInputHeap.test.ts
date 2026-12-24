import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { expect, test } from "vitest";

import {
  LEAST_EXCHANGE_HEAP_BYTES_PER_RECORD,
  LEAST_READ_HEAP_BYTES_PER_RECORD,
} from "../../src/inputHeapCheck";

import type { LeastInputHeapResult } from "./leastInputHeap.probe";

const PROBE = fileURLToPath(
  new URL("./leastInputHeap.probe.ts", import.meta.url),
);
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const RECORDS = 500_000;
const PROBE_TIMEOUT_MS = 90_000;

// A figure over what such an input keeps would stop a run that can finish.
test(
  "each least figure is at or under the heap the leanest input keeps after a full collection",
  { timeout: PROBE_TIMEOUT_MS + 10_000 },
  () => {
    const dir = mkdtempSync(join(tmpdir(), "alcove-least-heap-"));
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    try {
      const kept = JSON.parse(
        execFileSync(
          process.execPath,
          ["--expose-gc", "--import", TSX, PROBE, dir, String(RECORDS)],
          { encoding: "utf8", env, timeout: PROBE_TIMEOUT_MS },
        ),
      ) as LeastInputHeapResult;
      expect(kept.records).toBe(RECORDS);
      expect(kept.readBytesPerRecord).toBeGreaterThanOrEqual(
        LEAST_READ_HEAP_BYTES_PER_RECORD,
      );
      expect(kept.exchangeBytesPerRecord).toBeGreaterThanOrEqual(
        LEAST_EXCHANGE_HEAP_BYTES_PER_RECORD,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
