/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import { DonePanel } from "@exchange/RunSurface";

import { createAppMount } from "./renderApp";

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
