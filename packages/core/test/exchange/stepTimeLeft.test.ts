import { describe, expect, test } from "vitest";

import { PARTNER_SILENCE_BOUND_MS } from "@alcove/connection-settings/waitDefaults";

import {
  stepProgressText,
  withStepReport,
  type StepReports,
} from "../../src/exchange/stepTimeLeft.ts";

import type { PsiOperation } from "../../src/psi/participant.ts";

const MINUTE_MS = 60_000;
const START_MS = 5_000_000;

/** A step of `elements`, with a report of each `[minutes in, processed]`. */
function stepAfter(
  elements: number,
  reports: ReadonlyArray<readonly [number, number]>,
  operation: PsiOperation = "createServerSetup",
): StepReports {
  let step = withStepReport(
    undefined,
    { operation, elements, state: "started" },
    START_MS,
  );
  for (const [minutes, processed] of reports)
    step = withStepReport(
      step,
      { operation, elements, state: "progress", processed },
      START_MS + minutes * MINUTE_MS,
    );
  return step!;
}

const textAt = (step: StepReports, minutes: number, stageId?: string) =>
  stepProgressText(step, stageId, START_MS + minutes * MINUTE_MS);

describe("the step's name", () => {
  test.each([
    ["createServerSetup", undefined, "Step 1 of 2, working"],
    ["createClientRequest", "stage 1 / 1", "Step 1 of 2, working"],
    ["processClientRequest", "stage 2 / 3", "Key 2 of 3, step 2 of 2, working"],
    ["computeAssociationTable", "encrypting my data", "Step 2 of 2, working"],
    ["computeIntersectionCardinality", undefined, "Step 2 of 2, working"],
    [
      "countFirstRoundValues",
      undefined,
      "Counting the values to send, working",
    ],
  ] as const)("%s under stage %s", (operation, stageId, expected) => {
    expect(textAt(stepAfter(100, [], operation), 0, stageId)).toBe(expected);
  });
});

describe("the time left", () => {
  test("no figure is given before two reports, however long the step runs", () => {
    expect(textAt(stepAfter(100, []), 500)).toBe("Step 1 of 2, working");
    expect(textAt(stepAfter(100, [[1, 10]]), 1)).toBe("Step 1 of 2, working");
  });

  test("the figure comes from the rate of this step's own reports", () => {
    const step = stepAfter(100, [
      [1, 10],
      [2, 20],
    ]);
    expect(textAt(step, 2)).toBe("Step 1 of 2, about 8 min left");
  });

  test.each([
    [21, "less than a minute left"],
    [30, "about 1 min left"],
    [610, "about 59 min left"],
    [616, "about 1 h left"],
    [1320, "about 2 h 10 min left"],
    [1360, "about 2 h 10 min left"],
    [1820, "about 3 h left"],
  ])("%i values at 10 a minute, 20 done: %s", (elements, expected) => {
    const step = stepAfter(elements, [
      [1, 10],
      [2, 20],
    ]);
    expect(textAt(step, 2)).toBe(`Step 1 of 2, ${expected}`);
  });

  test("workers that report in bursts do not move the figure up", () => {
    // Four workers, each taking 10 minutes over 10 values, a little apart.
    const reports: Array<[number, number]> = [];
    const figures: Array<number> = [];
    for (let round = 1; round <= 5; round += 1)
      for (let worker = 0; worker < 4; worker += 1) {
        reports.push([round * 10 + worker / 60, reports.length * 10 + 10]);
        if (reports.length < 4) continue;
        const text = textAt(stepAfter(240, reports), reports.at(-1)![0]);
        figures.push(Number(/about (\d+) min left/.exec(text)?.[1]));
      }
    expect(figures).toEqual([...figures].sort((a, b) => b - a));
    expect(figures[0]).toBe(50);
    expect(figures.at(-1)).toBe(10);
  });

  test("a processed count past the total leaves no time rather than less than none", () => {
    const step = stepAfter(10, [
      [1, 6],
      [2, 12],
    ]);
    expect(textAt(step, 2)).toBe("Step 1 of 2, less than a minute left");
  });

  test("reports that arrive with the start, or state nothing done, give no figure", () => {
    const atStart: Array<[number, number]> = [
      [0, 10],
      [0, 20],
    ];
    const nothingDone: Array<[number, number]> = [
      [1, 0],
      [2, 0],
    ];
    for (const reports of [atStart, nothingDone])
      expect(textAt(stepAfter(100, reports), 2)).toBe("Step 1 of 2, working");
  });
});

describe("reports that stop", () => {
  const boundMinutes = PARTNER_SILENCE_BOUND_MS / MINUTE_MS;
  const step = stepAfter(100, [
    [3, 10],
    [5, 20],
  ]);

  test("the figure holds until they are overdue by the silence bound, then gives way", () => {
    // The longest gap is the 3 minutes before the first report.
    const lastHeldAt = 5 + 3 + boundMinutes;
    for (const minutes of [5, 6, 8, lastHeldAt])
      expect(textAt(step, minutes)).toBe("Step 1 of 2, about 20 min left");
    expect(textAt(step, lastHeldAt + 0.1)).toBe("Step 1 of 2, still working");
    expect(textAt(step, 5000)).toBe("Step 1 of 2, still working");
  });

  test("a later report brings a figure back", () => {
    const resumed = withStepReport(
      step,
      {
        operation: "createServerSetup",
        elements: 100,
        state: "progress",
        processed: 50,
      },
      START_MS + 20 * MINUTE_MS,
    )!;
    expect(textAt(resumed, 20)).toMatch(/^Step 1 of 2, about \d+ min left$/);
  });
});

test("a finished or failed report ends the step, and a count with none open opens none", () => {
  const step = stepAfter(100, [[1, 10]]);
  for (const state of ["finished", "failed"] as const)
    expect(
      withStepReport(
        step,
        { operation: "createServerSetup", elements: 100, state },
        START_MS,
      ),
    ).toBeUndefined();
  expect(
    withStepReport(
      undefined,
      {
        operation: "createServerSetup",
        elements: 100,
        state: "progress",
        processed: 10,
      },
      START_MS,
    ),
  ).toBeUndefined();
});
