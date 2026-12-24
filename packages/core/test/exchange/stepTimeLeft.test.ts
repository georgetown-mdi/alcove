import { describe, expect, test, vi } from "vitest";

import { PARTNER_SILENCE_BOUND_MS } from "@alcove/connection-settings/waitDefaults";

import {
  partnerProgressText,
  settledPartnerWait,
  shownStepProgress,
  shownStepProgressText,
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
    ["countFirstRoundValues", undefined, "Counting the values to send"],
  ] as const)("%s under stage %s", (operation, stageId, expected) => {
    expect(textAt(stepAfter(100, [], operation), 0, stageId)).toBe(expected);
  });
});

describe("the time left", () => {
  test("no figure is given before two reports, however long the step runs", () => {
    expect(textAt(stepAfter(100, []), 500)).toBe("Step 1 of 2, working");
    expect(textAt(stepAfter(100, [[1, 10]]), 1)).toBe("Step 1 of 2, working");
  });

  test("no figure is given before the step has run twice as long as its first report took", () => {
    const step = stepAfter(100, [
      [10, 10],
      [11, 20],
    ]);
    expect(textAt(step, 19.9)).toBe("Step 1 of 2, working");
    expect(textAt(step, 20)).toBe("Step 1 of 2, about 44 min left");
  });

  test("the first-round count takes a time once its reports support one", () => {
    const step = stepAfter(
      100,
      [
        [1, 10],
        [2, 20],
      ],
      "countFirstRoundValues",
    );
    expect(textAt(step, 2)).toBe(
      "Counting the values to send, about 8 min left",
    );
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

  test("workers that report in bursts never read more than half as long again as the truth", () => {
    // Eight workers, each taking a minute over a chunk, 3 seconds apart.
    const chunks = 480;
    const atSeconds: Array<number> = [];
    for (let round = 1; round <= chunks / 8; round += 1)
      for (let worker = 0; worker < 8; worker += 1)
        atSeconds.push(round * 60 + worker * 3);
    const endSeconds = atSeconds.at(-1)!;

    let step = stepAfter(chunks, []);
    let processed = 0;
    let firstShownAt: number | undefined;
    const tooHigh: Array<string> = [];
    for (let second = 1; second <= endSeconds; second += 1) {
      while (atSeconds[processed]! <= second) {
        step = withStepReport(
          step,
          {
            operation: "createServerSetup",
            elements: chunks,
            state: "progress",
            processed: processed + 1,
          },
          START_MS + atSeconds[processed]! * 1000,
        )!;
        processed += 1;
      }
      const text = textAt(step, second / 60);
      if (text === "Step 1 of 2, working") continue;
      firstShownAt ??= second;
      const [, hours, rest, minutes] =
        /(?:about (\d+) h(?: (\d+) min)?|about (\d+) min) left$/.exec(text) ??
        [];
      const shownMinutes = Number(minutes ?? 0) + Number(hours ?? 0) * 60;
      const figureMinutes = shownMinutes + Number(rest ?? 0);
      // To the next whole minute, the finest the words state.
      const limit = Math.ceil((1.5 * (endSeconds - second)) / 60);
      if (figureMinutes > limit) tooHigh.push(`${second}s: ${text}`);
    }
    expect(firstShownAt).toBe(120);
    expect(tooHigh).toEqual([]);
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

describe("what is shown, as data", () => {
  const shownAt = (step: StepReports, minutes: number, stageId?: string) =>
    shownStepProgress(step, stageId, START_MS + minutes * MINUTE_MS);
  const reports = [
    [1, 10],
    [2, 20],
  ] as const;

  test("nothing before there is a time left", () => {
    expect(shownAt(stepAfter(100, [[1, 10]]), 1)).toBeUndefined();
  });

  test.each([
    ["createServerSetup", undefined, { step: "first" }],
    ["processClientRequest", "stage 1 / 1", { step: "second" }],
    [
      "computeAssociationTable",
      "stage 2 / 3",
      { step: "second", key: 2, keys: 3 },
    ],
    ["countFirstRoundValues", "stage 2 / 3", { step: "count" }],
  ] as const)("%s under stage %s", (operation, stageId, expected) => {
    const step = stepAfter(100, reports, operation);
    expect(shownAt(step, 2, stageId)).toStrictEqual({
      ...expected,
      minutesLeft: 8,
    });
    expect(shownAt(step, 5000, stageId)).toStrictEqual(expected);
  });

  test("the minutes are rounded as the words are, and give the live line's words", () => {
    for (const [elements, minutesLeft] of [
      [21, 0],
      [610, 59],
      [616, 60],
      [1360, 130],
    ] as const) {
      const step = stepAfter(elements, reports);
      const shown = shownAt(step, 2, "stage 2 / 3")!;
      expect(shown.minutesLeft).toBe(minutesLeft);
      expect(shownStepProgressText(shown)).toBe(textAt(step, 2, "stage 2 / 3"));
    }
  });
});

describe("reports that stop", () => {
  const boundMinutes = PARTNER_SILENCE_BOUND_MS / MINUTE_MS;
  const step = stepAfter(100, [
    [2.5, 10],
    [5, 20],
  ]);

  test("the figure holds until they are overdue by the silence bound, then gives way", () => {
    // The longest gap is 2.5 minutes.
    const lastHeldAt = 5 + 2.5 + boundMinutes;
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

test.each([
  [0, "Waiting for your partner: their current calculation has started"],
  [40, "Waiting for your partner: their current calculation is 40% done"],
])("a partner %i%% through its calculation is stated", (percent, expected) => {
  expect(partnerProgressText(percent)).toBe(expected);
});

describe("the partner wait shown", () => {
  function shownWaits(
    run: (wait: ReturnType<typeof settledPartnerWait>) => void,
  ) {
    vi.useFakeTimers();
    try {
      const shown: Array<boolean> = [];
      run(settledPartnerWait((waiting) => shown.push(waiting)));
      return shown;
    } finally {
      vi.useRealTimers();
    }
  }

  /** `count` waits of `waitMs`, each followed by `gapMs` without one. */
  function waits(
    wait: ReturnType<typeof settledPartnerWait>,
    count: number,
    waitMs: number,
    gapMs: number,
  ): void {
    for (let i = 0; i < count; i += 1) {
      wait.report(true);
      vi.advanceTimersByTime(waitMs);
      wait.report(false);
      vi.advanceTimersByTime(gapMs);
    }
  }

  test("many short receives show nothing", () => {
    const shown = shownWaits((wait) => {
      waits(wait, 100, 900, 10);
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(5000);
    });
    expect(shown).toEqual([]);
  });

  test("a long wait is shown once, and cleared a second after it ends", () => {
    const shown = shownWaits((wait) => {
      wait.report(true);
      vi.advanceTimersByTime(60_000);
      wait.report(false);
      vi.advanceTimersByTime(999);
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(1);
    });
    expect(shown).toEqual([true, false]);
  });

  test("waits split by short gaps keep one unbroken line", () => {
    const shown = shownWaits((wait) => {
      waits(wait, 1, 1500, 500);
      waits(wait, 20, 200, 900);
      expect(vi.getTimerCount()).toBe(1);
    });
    expect(shown).toEqual([true]);
  });

  test("ending clears the line at once and leaves no timer", () => {
    const shown = shownWaits((wait) => {
      wait.report(true);
      vi.advanceTimersByTime(1000);
      wait.report(false);
      wait.end();
      expect(vi.getTimerCount()).toBe(0);
      wait.report(true);
      wait.end();
      expect(vi.getTimerCount()).toBe(0);
    });
    expect(shown).toEqual([true, false]);
  });
});
