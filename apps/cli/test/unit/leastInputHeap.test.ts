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

// A least figure over what such an input keeps would stop a run that can finish.
test(
  "the leanest input keeps no row or cleaned value on an exchange's heap, and at least each least figure",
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
      expect(kept.verifyBytesPerRecord).toBeGreaterThanOrEqual(
        LEAST_READ_HEAP_BYTES_PER_RECORD,
      );
      expect(kept.roundBytesPerRecord).toBeGreaterThanOrEqual(
        LEAST_EXCHANGE_HEAP_BYTES_PER_RECORD,
      );
      // A list of the rows alone takes 8 bytes a record, a row's object more.
      expect(kept.readBytesPerRecord).toBeLessThan(4);
      expect(kept.countedBytesPerRecord).toBeLessThan(8);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
