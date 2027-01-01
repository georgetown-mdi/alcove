/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import { NO_MATCH_ADVICE } from "@alcove/exchange/noMatchAdvice";

import { DonePanel } from "@exchange/RunSurface";

import { createAppMount } from "./renderApp";

import type { RunOutputs } from "@psi/runOutputs";

const LINE = "Key exchange: P-256 ECDH (not post-quantum)";

const app = createAppMount();

afterEach(() => {
  app.unmount();
});

function render(keyExchangeSuite?: 3) {
  app.render(
    createElement(DonePanel, {
      outputs: { kind: "withheld", keyExchangeSuite },
      finishedAt: undefined,
    }),
  );
}

function toggle() {
  return page.getByRole("button", { name: "Technical detail" });
}

function renderOutputs(outputs: RunOutputs) {
  app.render(createElement(DonePanel, { outputs, finishedAt: undefined }));
}

describe("DonePanel: a run that matched nothing", () => {
  test.each<[string, RunOutputs]>([
    [
      "a result file",
      { kind: "matched", resultsUrl: "blob:none", matchedRecordCount: 0 },
    ],
    [
      "a count",
      { kind: "counted", intersectionCount: 0, countReportedByPartner: false },
    ],
  ])("says so, and what to check, for %s", async (_name, outputs) => {
    renderOutputs(outputs);
    await expect
      .element(page.getByText("Exchange complete - no records matched"))
      .toBeVisible();
    await expect.element(page.getByText(NO_MATCH_ADVICE)).toBeVisible();
  });

  test("says nothing of it where the console gave no count", async () => {
    renderOutputs({ kind: "matched", resultsUrl: "blob:none" });
    await expect.element(page.getByText("Exchange complete")).toBeVisible();
    expect(page.getByText(NO_MATCH_ADVICE).query()).toBeNull();
  });
});

describe("DonePanel: a run that left no result file", () => {
  test("states the count large, and right after it whose count it is", async () => {
    renderOutputs({
      kind: "counted",
      intersectionCount: 1234,
      countReportedByPartner: true,
    });
    const count = page.getByText("1,234 records in common");
    await expect.element(count).toBeVisible();
    const headline = page.getByText("Exchange complete - count only");
    expect(getComputedStyle(count.element()).fontSize).toBe(
      getComputedStyle(headline.element()).fontSize,
    );
    expect(count.element().nextElementSibling?.textContent).toMatch(
      /^Your partner ran the match and sent you this number/,
    );
  });

  test("says that the terms withheld the result", async () => {
    renderOutputs({ kind: "withheld" });
    await expect
      .element(page.getByText("Results withheld by the terms"))
      .toBeVisible();
  });
});

describe("DonePanel: the key-exchange line", () => {
  test("is shown only once its section is opened by keyboard", async () => {
    render(3);
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "false");
    await expect.element(page.getByText(LINE)).not.toBeVisible();

    await userEvent.tab();
    await expect.element(toggle()).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "true");
    await expect.element(page.getByText(LINE)).toBeVisible();

    await userEvent.keyboard("{Enter}");
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "false");
    await expect.element(toggle()).toHaveFocus();
    await expect.element(page.getByText(LINE)).not.toBeVisible();
  });

  test("has no section where the run names no suite", async () => {
    render();
    await expect.element(page.getByText("Exchange complete")).toBeVisible();
    expect(toggle().query()).toBeNull();
  });
});
