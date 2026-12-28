/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { ConsoleLobby } from "@console/ConsoleLobby";

import {
  CONSOLE_CARD_STATES,
  CONSOLE_ROUTE_STATES,
  stubConsoleJobApi,
} from "./consoleStates";
import { declaredRoutes, leaveRouteState, showRouteState } from "./routeStates";
import { createAppMount } from "./renderApp";
import { expectStepAccessible } from "./stepChecks";

// The checks the keyboard journeys run at each step (stepChecks.ts: the rule
// scan, axe, the control boundary sweep, and the layout checks under the WCAG
// text spacing and at 320 CSS pixels), over the console profile's route states
// and its cards' empty, error and running states (consoleStates.ts). The
// states only input reaches are checked by the console keyboard journeys.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../utils/clientConfigMock")).consoleClientConfigMock(
    importOriginal,
  ),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

vi.mock("@psi/exchangeLifecycle", async (importOriginal) =>
  (await import("./moduleMocks")).exchangeLifecycleMock(importOriginal),
);

const app = createAppMount();

afterEach(async () => {
  await leaveRouteState(app);
  vi.unstubAllGlobals();
});

describe("console accessibility (WCAG 2.1 AA)", () => {
  test("every declared route the console renders has a checked state", () => {
    const checked = new Set(CONSOLE_ROUTE_STATES.map(({ route }) => route));
    expect(
      declaredRoutes().filter(
        (route) => !route.startsWith("/saved") && !checked.has(route),
      ),
    ).toEqual([]);
  });

  // The console has no recurring exchange pages; its start page is one way to
  // the verify page and the quick exchange.
  test("the start page links to the verify page and the quick exchange (WCAG 2.4.5)", async () => {
    stubConsoleJobApi();
    app.render(createElement(ConsoleLobby));
    await expect
      .element(
        page.getByRole("link", {
          name: "Verify an exchange record",
          exact: true,
        }),
      )
      .toHaveAttribute("href", "/verify");
    await expect
      .element(
        page.getByRole("link", {
          name: "Start an exchange without an invitation",
        }),
      )
      .toHaveAttribute("href", "/direct");
  });

  for (const state of [...CONSOLE_ROUTE_STATES, ...CONSOLE_CARD_STATES])
    test(`${state.route}: ${state.state}`, async () => {
      stubConsoleJobApi(state.jobApi);
      await showRouteState(app, state);
      await expectStepAccessible(app.container);
    });
});
