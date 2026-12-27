/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, test, vi } from "vitest";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { PARTNER_SILENCE_BOUND_MS } from "@alcove/connection-settings/waitDefaults";
import { SINGLE_PASS_STAGE_IDS } from "@alcove/core/psi/singlePassLink";

import {
  initialRun,
  runWithCompletion,
  runWithOwnProgress,
  runWithPsiProgress,
  runWithStage,
} from "@exchange/exchangeRun";
import { StatusPanel } from "@exchange/StatusPanel";

import { createAppMount, flushPendingUpdates } from "./renderApp";

import type { ExchangeRun } from "@exchange/exchangeRun";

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
  flags: { done: boolean; halted: boolean } = { done: false, halted: false },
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
    { timeout: 6000, interval: 100 },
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

test("the line is gone once the run completes", async () => {
  const finished = runWithCompletion(reported(0), new Date());

  const text = await mountedText(finished, { done: true, halted: false });

  expect(text).not.toContain("Step");
});

test("the figures sit outside the announced region", async () => {
  await mountedText(reported(0));

  const announced = app.container.querySelector("[aria-live]");
  expect(announced?.textContent).toBe("Encrypting your data");
});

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
