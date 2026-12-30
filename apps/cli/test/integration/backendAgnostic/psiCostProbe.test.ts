import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect, test } from "vitest";

import { requireFreshCliBundle } from "../../../../../scripts/lib/distFreshness.mjs";
import { loadCliPsiBackend } from "../../../src/psiBackend";

import type { PsiCostRecord } from "../../bench/psiCostProbe";

// Runs each role of the memory probe on the built worker, small enough to say
// only that it works: the probe itself fails a run whose match or message
// sizes are wrong. Needs `npm run build -w apps/cli` first; skips otherwise.
const PROBE = fileURLToPath(
  new URL("../../bench/psiCostProbe.ts", import.meta.url),
);
const workerBuilt = existsSync(
  fileURLToPath(new URL("../../../dist/psiWorker.worker.js", import.meta.url)),
);
if (process.env.ALCOVE_REQUIRE_WORKER_BUILD === "1" && !workerBuilt)
  throw new Error(
    "ALCOVE_REQUIRE_WORKER_BUILD=1 but the CLI worker bundle is absent: run npm run build -w apps/cli",
  );

requireFreshCliBundle();

const { backend } = await loadCliPsiBackend();

const probe = async (...flags: string[]): Promise<PsiCostRecord> => {
  const { stdout } = await promisify(execFile)(process.execPath, [
    "--import",
    "tsx",
    PROBE,
    `--backend=${backend}`,
    ...flags,
  ]);
  return JSON.parse(stdout) as PsiCostRecord;
};

const stepsOf = (record: PsiCostRecord): Array<[string, number]> =>
  record.steps.map(({ operation, frameBytes }) => [operation, frameBytes]);

test.skipIf(!workerBuilt)(
  "measures a joiner's full round, step by step",
  async () => {
    const record = await probe("--role=joiner", "--elements=300");

    expect(stepsOf(record)).toEqual([
      ["receiveServerSetup", 300 * 49],
      ["createClientRequest", 0],
      ["computeAssociationTable", 300 * 49],
    ]);
    for (const { memory, workerHeap } of record.steps) {
      expect(memory.peakBytes).toBeGreaterThan(0);
      expect(workerHeap.samples).toBeGreaterThan(0);
      expect(workerHeap.peakUsedBytes).toBeGreaterThan(0);
    }
  },
  60_000,
);

test.skipIf(!workerBuilt)(
  "measures a joiner's match of a moved response",
  async () => {
    const record = await probe(
      "--role=joiner",
      "--elements=200",
      "--setup-elements=300",
      "--move-response",
    );

    expect(record).toMatchObject({ requestMoved: false, responseMoved: true });
    expect(stepsOf(record).at(-1)).toEqual([
      "computeAssociationTable",
      200 * 49,
    ]);
  },
  60_000,
);

test.skipIf(!workerBuilt)(
  "measures a starter's own setup and its answer to a moved request",
  async () => {
    const record = await probe(
      "--role=starter",
      "--elements=200",
      "--setup-elements=300",
      "--move-request",
    );

    expect(record).toMatchObject({
      elements: 200,
      setupElements: 300,
      requestMoved: true,
    });
    expect(stepsOf(record)).toEqual([
      ["createServerSetup", 0],
      ["processClientRequest", 200 * 49],
    ]);
  },
  60_000,
);
