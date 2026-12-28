/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, test, vi } from "vitest";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { SINGLE_PASS_STAGE_IDS } from "@alcove/core/psi/singlePassLink";

import {
  initialRun,
  runWithCompletion,
  runWithFailure,
  runWithPartnerProgress,
  runWithPartnerReached,
  runWithPartnerWait,
  runWithPsiProgress,
  runWithStage,
} from "@exchange/exchangeRun";
import { StatusPanel } from "@exchange/StatusPanel";

import { createAppMount, flushPendingUpdates } from "./renderApp";

import type { ExchangeRun } from "@exchange/exchangeRun";
import type { RunOutputs } from "@psi/runOutputs";

// What the operator reads while waiting on a partner's crypto operation: the
// partner's figure under the stage label, in its own status region apart from
// the stage label's, gone once this party's own operation or the end of the
// run takes the panel, and never anything but an integer from 0 to 100.

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
});

const FIGURE_TEXT = "their current calculation";

function waitingRun(): ExchangeRun {
  return runWithStage(
    initialRun(),
    SINGLE_PASS_STAGE_IDS.encryptingPartnerData,
    new Date(),
  );
}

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

test("a waiting party reads the partner's figure in its own status region", async () => {
  const text = await mountedText(runWithPartnerProgress(waitingRun(), 40));

  expect(text).toContain(
    "Waiting for your partner: their current calculation is 40% done",
  );
  const stage = app.container.querySelector("[aria-live]");
  expect(stage?.textContent).not.toContain(FIGURE_TEXT);
  const status = app.container.querySelector('[role="status"]');
  expect(status?.getAttribute("aria-atomic")).toBe("true");
  expect(status?.textContent).toBe(
    "Waiting for your partner: their current calculation is 40% done",
  );
});

test("a partner reached with no connection open is spoken, and replaces Getting ready in the history", async () => {
  expect(await mountedText(initialRun())).toContain("Getting ready");
  const spoken = app.container.querySelector('[aria-live="polite"]');

  app.render(
    createElement(StatusPanel, {
      run: runWithPartnerReached(initialRun()),
      outputs: undefined,
      halted: false,
    }),
  );
  await vi.waitFor(() =>
    expect(spoken?.textContent).toBe(
      "Reached your partner. Trying to connect to them",
    ),
  );
  expect(app.container.querySelector("ol")?.textContent).toBe(
    "Reached your partner. Trying to connect to them",
  );
});

test("a wait on a partner that sends no progress is announced with no time", async () => {
  await mountedText(runWithPartnerWait(waitingRun(), true));

  expect(app.container.querySelector('[role="status"]')?.textContent).toBe(
    "Waiting for your partner",
  );
});

test("a figure of 0 reads as a calculation that has started", async () => {
  await mountedText(runWithPartnerProgress(waitingRun(), 0));

  expect(app.container.querySelector('[role="status"]')?.textContent).toBe(
    "Waiting for your partner: their current calculation has started",
  );
});

test("the figure is gone once cleared, and its status region stays mounted", async () => {
  const cleared = runWithPartnerProgress(
    runWithPartnerProgress(waitingRun(), 40),
    undefined,
  );

  expect(await mountedText(cleared)).not.toContain(FIGURE_TEXT);
  expect(app.container.querySelector('[role="status"]')?.textContent).toBe("");
});

test("this party's own line is not a status region", async () => {
  const running = runWithPsiProgress(
    waitingRun(),
    { operation: "processClientRequest", elements: 1204, state: "started" },
    new Date(),
  );

  expect(await mountedText(running)).toContain("Step 2 of 2, working");
  expect(app.container.querySelector('[role="status"]')?.textContent).toBe("");
});

test("this party's own operation takes the line over the partner's figure", async () => {
  const running = runWithPsiProgress(
    runWithPartnerProgress(waitingRun(), 40),
    { operation: "processClientRequest", elements: 1204, state: "started" },
    new Date(),
  );

  const text = await mountedText(running);
  expect(text).toContain("Step 2 of 2, working");
  expect(text).not.toContain(FIGURE_TEXT);
});

test("the figure is gone once the run completes or fails", async () => {
  const shown = runWithPartnerProgress(waitingRun(), 40);

  expect(
    await mountedText(runWithCompletion(shown, new Date()), {
      outputs: { kind: "withheld" },
      halted: false,
    }),
  ).not.toContain(FIGURE_TEXT);
  expect(
    await mountedText(runWithFailure(shown), {
      outputs: undefined,
      halted: true,
    }),
  ).not.toContain(FIGURE_TEXT);
});

test.each([101, -1, 4.5, "42" as unknown as number])(
  "a figure of %s never reaches the screen",
  async (percent) => {
    const viaModel = runWithPartnerProgress(waitingRun(), percent);
    expect(viaModel.partnerPercent).toBeUndefined();
    expect(await mountedText(viaModel)).not.toContain(FIGURE_TEXT);

    // A run whose state holds the value anyway still renders no figure.
    const forced = { ...waitingRun(), partnerPercent: percent };
    expect(await mountedText(forced)).not.toContain(FIGURE_TEXT);
  },
);
