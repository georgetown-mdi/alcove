/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test } from "vitest";

import { AFTER_EVERY_LINE_MS } from "@components/useDeferredAnnouncement";
import { INITIAL_CSV_DELIMITER_CHOICE } from "@components/csvDelimiterChoice";
import { YourFileSection } from "@exchange/YourFileSection";

import { createElement } from "react";

import { page } from "vitest/browser";

import { createAppMount, flushPendingUpdates } from "./renderApp";

const app = createAppMount();

afterEach(() => {
  app.unmount();
});

const refusal = { title: "Could not read your file", message: "It is empty." };

function render(alert: typeof refusal | undefined): void {
  app.render(
    createElement(YourFileSection, {
      name: "",
      onNameChange: () => {},
      intake: createElement("button", { type: "button" }, "Browse"),
      assuranceLine: "Your file stays on this computer.",
      delimiter: INITIAL_CSV_DELIMITER_CHOICE,
      reading: false,
      acquired: undefined,
      linkable: false,
      usesDefaults: false,
      alert,
      notice: undefined,
      onContinue: () => {},
    }),
  );
}

describe("the inviter's file step, when the file is refused", () => {
  const field = () => page.getByLabelText("Your name or agency");
  const browse = () => page.getByRole("button", { name: "Browse" });
  const spoken = () =>
    page
      .getByRole("status")
      .elements()
      .map((region) => region.textContent)
      .join("\n");
  const alert = () => page.getByRole("group", { name: refusal.title });

  test("the alert takes the focus from the file button", async () => {
    render(undefined);
    await expect.element(browse()).toBeVisible();
    (browse().element() as HTMLElement).focus();
    render(refusal);
    await expect.element(alert()).toHaveFocus();
    await expect.element(alert()).toHaveAccessibleDescription(refusal.message);
    // The focus speaks it, so no live region does as well.
    await new Promise((resolve) =>
      setTimeout(resolve, 2 * AFTER_EVERY_LINE_MS),
    );
    expect(alert().element().closest("[role=alert], [role=status]")).toBeNull();
    expect(page.getByRole("alert").query()).toBeNull();
    expect(spoken()).not.toContain(refusal.title);
  });

  test("a person who has moved on to the name keeps their place", async () => {
    render(undefined);
    await expect.element(field()).toBeVisible();
    (field().element() as HTMLElement).focus();
    render(refusal);
    await expect.element(alert()).toBeVisible();
    await flushPendingUpdates();
    await expect.element(field()).toHaveFocus();
    await expect
      .poll(spoken)
      .toContain("Could not read your file. It is empty.");
  });
});
