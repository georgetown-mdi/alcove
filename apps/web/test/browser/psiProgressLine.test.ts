/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, onTestFinished, test, vi } from "vitest";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { NO_MATCH_ADVICE } from "@alcove/exchange/noMatchAdvice";
import { PARTNER_SILENCE_BOUND_MS } from "@alcove/connection-settings/waitDefaults";
import { ProcessState } from "@alcove/psi/participant";
import { SINGLE_PASS_STAGE_IDS } from "@alcove/psi/singlePassLink";

import {
  initialRun,
  runWithCompletion,
  runWithFailure,
  runWithOwnProgress,
  runWithPsiProgress,
  runWithStage,
  runWithStages,
} from "@exchange/exchangeRun";
import { StatusPanel } from "@exchange/StatusPanel";

import { createAppMount, flushPendingUpdates } from "./renderApp";

import type { ExchangeRun } from "@exchange/exchangeRun";
import type { RunOutputs } from "@psi/runOutputs";

// What the operator reads while a PSI operation runs: that the line is there at
// all, that it stops stating a time left once the reports stop, that it is gone
// whenever no operation runs, and that it sits outside the region a screen
// reader announces -- a line restating itself for hours inside that region
// would talk over everything else the screen says.

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
});

const MINUTE_MS = 60_000;

/** A run whose PSI operation started 20 minutes before its latest report,
 * `sinceReportMs` ago, with four fifths of its values still to do. */
function reported(sinceReportMs: number): ExchangeRun {
  const operation = "createServerSetup";
  const lastReportAt = Date.now() - sinceReportMs;
  let run = runWithStage(
    initialRun(),
    SINGLE_PASS_STAGE_IDS.encryptingOwnData,
    new Date(),
  );
  run = runWithPsiProgress(
    run,
    { operation, elements: 1000, state: "started" },
    new Date(lastReportAt - 20 * MINUTE_MS),
  );
  for (const [processed, minutesBefore] of [
    [100, 10],
    [200, 0],
  ])
    run = runWithPsiProgress(
      run,
      { operation, elements: 1000, state: "progress", processed },
      new Date(lastReportAt - minutesBefore * MINUTE_MS),
    );
  return run;
}

/** The mounted panel's whole text, once React has painted it. */
async function mountedText(
  run: ExchangeRun,
  flags: { outputs: RunOutputs | undefined; halted: boolean } = {
    outputs: undefined,
    halted: false,
  },
): Promise<string> {
  app.render(createElement(StatusPanel, { run, ...flags }));
  return await vi.waitFor(() => {
    const text = app.container.textContent;
    if (text === "") throw new Error("the status panel is not mounted");
    return text;
  });
}

test("a running operation states its step and the time left", async () => {
  expect(await mountedText(reported(0))).toContain(
    "Step 1 of 2, about 1 h 20 min left",
  );
});

test("the time left gives way to words once the reports stop", async () => {
  // A 10 minute gap between reports, and the bound on a silent partner.
  const overdueAfterMs = 10 * MINUTE_MS + PARTNER_SILENCE_BOUND_MS;
  expect(await mountedText(reported(overdueAfterMs - 1500))).toContain("left");

  await vi.waitFor(
    () => {
      expect(app.container.textContent).toContain("Step 1 of 2, still working");
    },
    { interval: 100 },
  );
});

test("the stage label alone stands where no operation runs", async () => {
  // The fallback: a console-conducted run reports no progress at all, and every
  // run has gaps between operations.
  const text = await mountedText(
    runWithStage(
      initialRun(),
      SINGLE_PASS_STAGE_IDS.encryptingOwnData,
      new Date(),
    ),
  );

  expect(text).toContain("Encrypting your data");
  expect(text).not.toContain("Step");
});

test("nothing of the status is shown once the run completes", async () => {
  await mountedText(reported(0));
  app.render(
    createElement(StatusPanel, {
      run: runWithCompletion(reported(0), new Date()),
      outputs: { kind: "withheld" },
      halted: false,
    }),
  );
  await vi.waitFor(() =>
    expect(app.container.querySelector("section")).toBeNull(),
  );
  // The region that speaks the completion stays on the page.
  expect(app.container.querySelectorAll('[role="status"]')).toHaveLength(1);
});

/** A run of 30 keys that has just begun its key `key`. */
function matchingRun(key: number): ExchangeRun {
  let run = runWithStages(
    initialRun(),
    Array.from({ length: 30 }, (_, index) => ({
      id: `stage ${index + 1} / 30`,
      label: "",
      state: ProcessState.Working,
    })),
  );
  for (let at = 1; at <= key; at++)
    run = runWithStage(run, `stage ${at} / 30`, new Date());
  return run;
}

test("the list holds one row for all the matching keys", async () => {
  const text = await mountedText(matchingRun(17));
  const rows = [...app.container.querySelectorAll("li")];
  expect(
    rows.filter((row) => row.textContent.includes("Matching records")),
  ).toHaveLength(1);
  expect(text).toContain("Matching records (key 17 of 30)");
});

test("a failed run keeps the stage it stopped at and lists no stages", async () => {
  const text = await mountedText(runWithFailure(matchingRun(17)), {
    outputs: undefined,
    halted: true,
  });
  expect(text).toContain("Matching records (key 17 of 30)");
  expect(app.container.querySelectorAll("li")).toHaveLength(0);
});

test("a run that failed before the partner connected shows no status", async () => {
  await mountedText(initialRun());
  app.render(
    createElement(StatusPanel, {
      run: runWithFailure(initialRun()),
      outputs: undefined,
      halted: true,
    }),
  );
  await vi.waitFor(() =>
    expect(app.container.querySelector("section")).toBeNull(),
  );
});

/** Every text a status region of the panel comes to hold from here on. */
function spokenTexts(): Array<string> {
  const { container } = app;
  const spoken: Array<string> = [];
  const observer = new MutationObserver(() => {
    for (const region of container.querySelectorAll('[role="status"]')) {
      const text = region.textContent;
      if (text !== "" && text !== spoken.at(-1)) spoken.push(text);
    }
  });
  observer.observe(container, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  onTestFinished(() => observer.disconnect());
  return spoken;
}

test("a stage is spoken as it begins, and the figures are not", async () => {
  await mountedText(initialRun());
  const spoken = spokenTexts();

  await mountedText(reported(0));
  await vi.waitFor(() => expect(spoken).toEqual(["Encrypting your data"]));
  expect(app.container.textContent).toContain("Step 1 of 2");
});

test("matching is spoken once as it begins and then at every tenth key, while the label shows each", async () => {
  let run = runWithStages(
    initialRun(),
    Array.from({ length: 23 }, (_, index) => ({
      id: `stage ${index + 1} / 23`,
      label: "",
      state: ProcessState.Working,
    })),
  );
  await mountedText(run);
  const spoken = spokenTexts();

  for (let key = 1; key <= 23; key++) {
    run = runWithStage(run, `stage ${key} / 23`, new Date());
    app.render(
      createElement(StatusPanel, { run, outputs: undefined, halted: false }),
    );
    await vi.waitFor(() =>
      expect(app.container.querySelector("p")?.textContent).toBe(
        `Matching records (key ${key} of 23)`,
      ),
    );
  }
  expect(spoken).toEqual([
    "Matching records (key 1 of 23)",
    "Matching records (key 10 of 23)",
    "Matching records (key 20 of 23)",
  ]);
});

const FINISHED: Array<[string, RunOutputs, string]> = [
  [
    "a result",
    { kind: "matched", resultsUrl: "blob:none", matchedRecordCount: 41 },
    "Exchange complete - 41 matched records",
  ],
  [
    "a count",
    { kind: "counted", intersectionCount: 1234, countReportedByPartner: false },
    "Exchange complete - count only. 1,234 records in common.",
  ],
  [
    "a count of one",
    { kind: "counted", intersectionCount: 1, countReportedByPartner: false },
    "Exchange complete - count only. 1 record in common.",
  ],
  [
    "a result with no matches",
    { kind: "matched", resultsUrl: "blob:none", matchedRecordCount: 0 },
    `Exchange complete - no records matched. ${NO_MATCH_ADVICE}`,
  ],
  [
    "a withheld result",
    { kind: "withheld" },
    "Exchange complete. Results withheld by the terms.",
  ],
];

test.each(FINISHED)(
  "%s at the end of the run is spoken once, with its outcome",
  async (_name, outputs, line) => {
    await mountedText(reported(0));
    const spoken = spokenTexts();

    const finished = runWithCompletion(reported(0), new Date());
    await mountedText(finished, { outputs, halted: false });
    await vi.waitFor(() => expect(spoken).toEqual([line]));
  },
);

test("a console run's own line comes from the CLI and is not a status region", async () => {
  const run = runWithOwnProgress(initialRun(), {
    step: "first",
    minutesLeft: 130,
  });

  expect(await mountedText(run)).toContain(
    "Step 1 of 2, about 2 h 10 min left",
  );
  expect(app.container.querySelector('[role="status"]')?.textContent).toBe("");
});
