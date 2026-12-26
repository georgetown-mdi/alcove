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

import "@mantine/core/styles.css";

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

  for (const state of ROUTE_STATES)
    test(`${state.route}: ${state.state}`, async () => {
      await showRouteState(app, state);
      expect(lostContent(app.container)).toEqual([]);
    });
});
