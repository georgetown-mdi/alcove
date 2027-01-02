/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, onTestFinished, test } from "vitest";

import {
  AFTER_EVERY_LINE_MS,
  AFTER_FILE_DIALOG_MS,
} from "@components/useDeferredAnnouncement";
import { YourFileSection } from "@exchange/YourFileSection";

import { createElement } from "react";

import { page } from "vitest/browser";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { listenForStatus } from "./spokenStatus";

const app = createAppMount();

afterEach(() => {
  app.unmount();
});

const refusal = { title: "Could not read your file", message: "It is empty." };

function render(
  alert: typeof refusal | undefined,
  fileChosenAt?: number,
  subject: object | undefined = alert,
): void {
  app.render(
    createElement(YourFileSection, {
      name: "",
      onNameChange: () => {},
      intake: createElement("button", { type: "button" }, "Browse"),
      assuranceLine: "Your file stays on this computer.",
      acquired: undefined,
      usesDefaults: false,
      view: {
        alert,
        subject,
        notice: undefined,
        listsProblems: true,
        held: { line: "A file is needed to proceed.", kind: "waiting" },
      },
      fileChoice:
        fileChosenAt === undefined
          ? undefined
          : { name: "empty.csv", chosenAt: fileChosenAt, dropped: false },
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

  test("the alert takes it again for another read, and not where it returns", async () => {
    const read = {};
    const focusBrowse = () => (browse().element() as HTMLElement).focus();
    render(refusal, undefined, read);
    await expect.element(alert()).toHaveFocus();
    focusBrowse();
    render(undefined, undefined, read);
    render(refusal, undefined, read);
    await expect.element(alert()).toBeVisible();
    await flushPendingUpdates();
    await expect.element(browse()).toHaveFocus();
    render(refusal, undefined, {});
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
    await expect
      .poll(spoken)
      .toContain("Could not read your file. It is empty.");
  });

  test("after a file dialog the alert is shown at once, takes the focus once the dialog has closed, and is spoken by nothing else", async () => {
    render(undefined);
    await expect.element(browse()).toBeVisible();
    (browse().element() as HTMLElement).focus();
    const status = listenForStatus();
    onTestFinished(status.stop);
    const chosenAt = performance.now();
    render(refusal, chosenAt);
    await expect.element(alert()).toBeVisible();
    expect(document.activeElement).toBe(browse().element());
    await expect.element(alert(), { timeout: 3000 }).toHaveFocus();
    expect(performance.now() - chosenAt).toBeGreaterThanOrEqual(
      AFTER_FILE_DIALOG_MS,
    );
    await new Promise((resolve) =>
      setTimeout(resolve, 2 * AFTER_EVERY_LINE_MS),
    );
    expect(status.heard()).toEqual([]);
  });

  test("a person who moves to the name while the dialog closes keeps their place, and the alert is spoken once", async () => {
    render(undefined);
    await expect.element(browse()).toBeVisible();
    (browse().element() as HTMLElement).focus();
    const status = listenForStatus();
    onTestFinished(status.stop);
    render(refusal, performance.now());
    await expect.element(alert()).toBeVisible();
    (field().element() as HTMLElement).focus();
    const heard = ["Could not read your file. It is empty."];
    await expect.poll(status.heard, { timeout: 5000 }).toEqual(heard);
    await expect.element(field()).toHaveFocus();
    await flushPendingUpdates();
    expect(status.heard()).toEqual(heard);
  });

  test("a file that took longer to read than the dialog to close waits no further", async () => {
    render(undefined);
    await expect.element(browse()).toBeVisible();
    (browse().element() as HTMLElement).focus();
    const shownAt = performance.now();
    render(refusal, shownAt - AFTER_FILE_DIALOG_MS);
    await expect.element(alert()).toHaveFocus();
    expect(performance.now() - shownAt).toBeLessThan(AFTER_FILE_DIALOG_MS);
  });
});
