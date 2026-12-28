/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test } from "vitest";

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
  const alert = () => page.getByRole("alert");

  test("the alert takes the focus from the file button", async () => {
    render(undefined);
    await expect.element(browse()).toBeVisible();
    (browse().element() as HTMLElement).focus();
    render(refusal);
    await expect.element(alert()).toHaveFocus();
  });

  test("a person who has moved on to the name keeps their place", async () => {
    render(undefined);
    await expect.element(field()).toBeVisible();
    (field().element() as HTMLElement).focus();
    render(refusal);
    await expect.element(alert()).toBeVisible();
    await flushPendingUpdates();
    await expect.element(field()).toHaveFocus();
  });
});
