import { afterAll, beforeAll, expect, test, vi } from "vitest";

vi.mock("../../src/internal/roundResolution.ts", async (importOriginal) =>
  (await import("../../src/testing/greedyRoundSweep.ts")).withGreedySwitch(
    await importOriginal(),
  ),
);

import {
  measureDifferential,
  RECORDS,
  withoutCollector,
} from "../largestPairingDifferential.ts";

// The single-pass half of the differential in largestPairingDifferential.test.ts.

let restoreCollector = () => {};
beforeAll(() => {
  restoreCollector = withoutCollector();
});
afterAll(() => restoreCollector());

test(
  `every pair set on ${RECORDS} records a side, under single-pass`,
  { timeout: 600_000 },
  async () => {
    expect(await measureDifferential("single-pass")).toStrictEqual({
      inputs: 512,
      runs: 512 * 2 * 2,
      inputsWhereTablesDiffer: 95,
      largestGainInPairs: 1,
      inputsWhoseTableDependsOnTheRole: 2,
    });
  },
);
