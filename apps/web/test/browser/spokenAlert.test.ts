/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, expect, test } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement, useState } from "react";

import { FocusedAlert } from "@components/FocusedAlert";
import { SpokenAlert } from "@components/SpokenAlert";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { listenForStatus } from "./spokenStatus";

import type { ReactNode } from "react";

// VoiceOver spoke only the title of an alert that arrived without the focus.
// What it spoke whole is a box that is no live region, with a hidden status
// region that says the title and the reason.

const TITLE = "Could not save the setting";
const REASON = "This browser is out of space. Free some, then try again.";
const SPOKEN = `${TITLE}. ${REASON}`;

const app = createAppMount();
let status: ReturnType<typeof listenForStatus>;

beforeEach(() => {
  status = listenForStatus();
});

afterEach(async () => {
  status.stop();
  await flushPendingUpdates();
  app.unmount();
});

/** The live regions `element` stands in. */
function regionAround(element: Element): Element | null {
  return element.closest(
    "[aria-live]:not([aria-live=off]), [role=alert], [role=status]",
  );
}

/** A button that shows `notice`, as a press that fails does. */
function Failing({ notice }: { notice: ReactNode }) {
  const [failed, setFailed] = useState(false);
  return createElement(
    "div",
    null,
    createElement(
      "button",
      { type: "button", onClick: () => setFailed(true) },
      "Save",
    ),
    failed && notice,
  );
}

async function press(): Promise<void> {
  await page.getByRole("button", { name: "Save" }).click();
}

test("a notice that leaves the focus says its title and its reason, once, and is no alert", async () => {
  app.render(
    createElement(Failing, {
      notice: createElement(SpokenAlert, {
        color: "error",
        title: TITLE,
        children: createElement("ul", null, createElement("li", null, REASON)),
        controls: createElement("button", { type: "button" }, "Try again"),
      }),
    }),
  );
  await press();
  const reason = page.getByText(REASON, { exact: true });
  await expect.element(reason).toBeVisible();
  expect(regionAround(reason.element())).toBeNull();
  expect(
    regionAround(page.getByText(TITLE, { exact: true }).element()),
  ).toBeNull();
  expect(page.getByRole("alert").query()).toBeNull();
  await expect.poll(status.heard).toEqual([SPOKEN]);
  await expect
    .element(page.getByRole("button", { name: "Save" }))
    .toHaveFocus();
  await flushPendingUpdates();
  expect(status.heard()).toEqual([SPOKEN]);
});

test("a notice whose words change is spoken again, and one drawn again is not", async () => {
  const notice = (reason: string) =>
    createElement(SpokenAlert, {
      color: "error",
      title: TITLE,
      children: reason,
    });
  app.render(notice(REASON));
  await expect.poll(status.heard).toEqual([SPOKEN]);
  app.render(notice(REASON));
  await flushPendingUpdates();
  expect(status.heard()).toEqual([SPOKEN]);
  app.render(notice("Choose a folder first."));
  await expect
    .poll(status.heard)
    .toEqual([SPOKEN, `${TITLE}. Choose a folder first.`]);
});

test("the same refusal of a second try is spoken again", async () => {
  const notice = (retrying: boolean) =>
    createElement(SpokenAlert, {
      color: "error",
      title: TITLE,
      retrying,
      children: REASON,
    });
  app.render(notice(false));
  await expect.poll(status.heard).toEqual([SPOKEN]);
  app.render(notice(true));
  await expect
    .poll(() => page.getByRole("status").element().textContent)
    .toBe("");
  app.render(notice(false));
  await expect.poll(status.heard).toEqual([SPOKEN, SPOKEN]);
});

test("a notice with no title draws no title row or label, and speaks its text alone", async () => {
  app.render(
    createElement(Failing, {
      notice: createElement(SpokenAlert, {
        color: "error",
        children: REASON,
      }),
    }),
  );
  await press();
  await expect.poll(status.heard).toEqual([REASON]);
  const box = document.querySelector(".mantine-Alert-root");
  expect(box?.textContent).toBe(REASON);
  expect(box?.querySelector(".mantine-Alert-title")).toBeNull();
  expect(box?.hasAttribute("aria-labelledby")).toBe(false);
});

test("a notice that takes the focus is a group and in no status region", async () => {
  app.render(
    createElement(Failing, {
      notice: createElement(FocusedAlert, {
        ref: (box: HTMLDivElement | null) => box?.focus(),
        color: "error",
        title: TITLE,
        children: REASON,
      }),
    }),
  );
  await press();
  const box = page.getByRole("group", { name: TITLE });
  await expect.element(box).toHaveFocus();
  await expect.element(box).toHaveAccessibleDescription(REASON);
  await new Promise((resolve) => setTimeout(resolve, 2000));
  expect(page.getByRole("status").query()).toBeNull();
  expect(page.getByRole("alert").query()).toBeNull();
});

test("a notice whose focus is left with a person who moved on is spoken", async () => {
  app.render(
    createElement(Failing, {
      notice: createElement(FocusedAlert, {
        ref: () => undefined,
        color: "error",
        title: TITLE,
        children: REASON,
      }),
    }),
  );
  await press();
  await expect.poll(status.heard).toEqual([SPOKEN]);
  await userEvent.tab();
  expect(status.heard()).toEqual([SPOKEN]);
});
