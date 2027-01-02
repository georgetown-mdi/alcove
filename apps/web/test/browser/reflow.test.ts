/// <reference types="@vitest/browser-playwright/context" />

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";
import { Button } from "@mantine/core";

import styles from "@styles/app.module.css";

import { clearManagedExchanges } from "@psi/managed/managedExchangeStore";

import { REFLOW_HEIGHT, REFLOW_WIDTH, lostContent } from "./reflowChecks";
import { ROUTE_STATES, leaveRouteState, showRouteState } from "./routeStates";
import { createAppMount } from "./renderApp";

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

vi.mock("@psi/exchangeLifecycle", async (importOriginal) =>
  (await import("./moduleMocks")).exchangeLifecycleMock(importOriginal),
);

const app = createAppMount();

beforeAll(async () => {
  await page.viewport(REFLOW_WIDTH, REFLOW_HEIGHT);
});

afterAll(async () => {
  await page.viewport(1280, 800);
});

beforeEach(async () => {
  await clearManagedExchanges();
});

afterEach(async () => {
  await leaveRouteState(app);
});

describe("reflow at 320 CSS pixels (WCAG 1.4.10)", () => {
  test("the check reports content past the viewport's edge", () => {
    const fixture = document.createElement("div");
    fixture.innerHTML = `<p style="width: 400px">Wider than the viewport</p>`;
    document.body.appendChild(fixture);
    try {
      expect(lostContent(fixture)).toEqual([
        "the page scrolls sideways: 400 px of content in 320 px",
        expect.stringContaining("Wider than the viewport"),
      ]);
    } finally {
      fixture.remove();
    }
  });

  test("a chosen file's action goes to a line of its own rather than being cut", () => {
    const card = document.createElement("div");
    card.className = styles.fileCard;
    card.innerHTML =
      '<svg viewBox="0 0 24 24"></svg><div><div>clients.csv</div></div>' +
      '<button type="button" style="white-space: nowrap; overflow: hidden; ' +
      'width: 190px; flex-shrink: 1">Choose a different file</button>';
    document.body.appendChild(card);
    try {
      const [icon, words, action] = [...card.children].map((child) =>
        child.getBoundingClientRect(),
      );
      expect(action.width).toBe(190);
      expect(action.top).toBeGreaterThanOrEqual(words.bottom);
      expect(words.left).toBeGreaterThan(icon.right);
      expect(words.top).toBeLessThan(icon.bottom);
    } finally {
      card.remove();
    }
  });

  test.each([REFLOW_WIDTH, 1280])(
    "a step's continue label keeps the lower part of its letters at %i px",
    async (width) => {
      await page.viewport(width, REFLOW_HEIGHT);
      app.render(
        createElement(
          "div",
          { className: styles.workFoot },
          createElement(Button<"button">, {
            children: "Continue to matching & sharing",
          }),
        ),
      );
      const button = page.getByRole("button", { name: /^Continue/ });
      await expect.element(button).toBeVisible();
      const label = button
        .element()
        .querySelector<HTMLElement>(".mantine-Button-label")!;
      const letters = document.createRange();
      letters.selectNodeContents(label);
      const text = letters.getBoundingClientRect();
      const clipping: Array<Element> = [];
      for (
        let box: Element | null = label;
        box !== null && button.element().contains(box);
        box = box.parentElement
      )
        if (getComputedStyle(box).overflowY !== "visible") clipping.push(box);
      for (const box of clipping) {
        const { top, bottom } = box.getBoundingClientRect();
        expect(top).toBeLessThanOrEqual(text.top);
        expect(bottom).toBeGreaterThanOrEqual(text.bottom);
      }
      await page.viewport(REFLOW_WIDTH, REFLOW_HEIGHT);
    },
  );

  test.each(
    [
      { rule: "workFoot", parent: styles.workFoot, child: undefined },
      { rule: "wrapLabel", parent: undefined, child: styles.wrapLabel },
    ].flatMap((selector) =>
      (["a", "button"] as const).flatMap((tag) =>
        [
          { lines: "one line", text: "Back to recurring exchanges" },
          {
            lines: "wrapped",
            text: "Back to the recurring exchanges saved in this browser",
          },
        ].map((label) => ({ ...selector, ...label, tag })),
      ),
    ),
  )(
    "a <$tag> button under .$rule centers its label, $lines",
    async ({ parent, child, tag, lines, text }) => {
      const props = {
        variant: "default",
        className: child,
        children: text,
      } as const;
      app.render(
        createElement(
          "div",
          { className: parent },
          tag === "a"
            ? createElement(Button<"a">, {
                ...props,
                component: "a",
                href: "#",
              })
            : createElement(Button<"button">, props),
        ),
      );
      await expect.element(page.getByText(text)).toBeVisible();
      const root = app.container.querySelector(tag)!;
      const label = root.querySelector(".mantine-Button-label")!;
      const letters = document.createRange();
      letters.selectNodeContents(label);
      const lineTops = new Set(
        [...letters.getClientRects()].map((rect) => Math.round(rect.top)),
      );
      expect(lineTops.size > 1).toBe(lines === "wrapped");
      const frame = root.getBoundingClientRect();
      const box = label.getBoundingClientRect();
      expect(
        Math.abs(box.top - frame.top - (frame.bottom - box.bottom)),
      ).toBeLessThanOrEqual(1);
    },
  );

  for (const state of ROUTE_STATES)
    test(`${state.route}: ${state.state}`, async () => {
      await showRouteState(app, state);
      expect(lostContent(app.container)).toEqual([]);
    });
});
