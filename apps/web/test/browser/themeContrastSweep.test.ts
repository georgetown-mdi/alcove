/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// Load Mantine's stylesheet so the swept surfaces render with their real
// geometry and painted backgrounds (the .page ground, the input fills), not the
// unstyled DOM a contrast walk cannot resolve a background from.
import "@mantine/core/styles.css";

import { clearManagedExchanges } from "@psi/managed/managedExchangeStore";

import { ROUTE_STATES, declaredRoutes, leaveRouteState } from "./routeStates";
import {
  expectAaClean,
  mountAndSweep,
  sweepContrast,
  sweepControlBoundaries,
} from "./contrastSweep";
import { createAppMount } from "./renderApp";

// The contrast sweep (contrastSweep.ts) over every route the app declares on the
// hosted profile, at each state routeStates.ts lands it in, rendered through
// renderApp (the app's real MantineProvider + resolver config) in BOTH
// forceColorScheme: "light" and "dark", so a surface AA-clean in one scheme but
// not the other is still caught. The console profile's states are swept by
// themeContrastSweepConsole.test.ts.

// The lobby's action cards and the "recurring" links are Links; the stubbed
// plain anchors let those surfaces mount without the router.
vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

// The rendezvous dial and listen run only inside a run lifecycle these initial
// mounts never start.
vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

// Stub the run lifecycle so nothing dials; no run is launched from an initial
// mount, but the stub keeps the import inert either way.
vi.mock("@psi/exchangeLifecycle", async (importOriginal) =>
  (await import("./moduleMocks")).exchangeLifecycleMock(importOriginal),
);

const app = createAppMount();

beforeEach(async () => {
  await clearManagedExchanges();
});

afterEach(async () => {
  await leaveRouteState(app);
});

describe("primary-route contrast sweep (WCAG 2.1 AA)", () => {
  test("every declared route has a swept state", () => {
    const swept = new Set(ROUTE_STATES.map(({ route }) => route));
    expect(declaredRoutes().filter((route) => !swept.has(route))).toEqual([]);
  });

  test("the boundary check reports a field whose border and fill are under 3:1", () => {
    const fixture = document.createElement("div");
    fixture.style.background = "#ffffff";
    fixture.innerHTML = `
      <input aria-label="Faint" style="border: 1px solid #dddddd; background: #ffffff">
      <input aria-label="Bordered" style="border: 1px solid #767676; background: #ffffff">
      <input type="checkbox" aria-label="Filled" style="appearance: none; width: 16px; height: 16px; border: 0; background: #0b7285">`;
    document.body.appendChild(fixture);
    try {
      expect(
        sweepControlBoundaries(fixture).failures.map(({ control }) => control),
      ).toEqual(['<input> "Faint"']);
    } finally {
      fixture.remove();
    }
  });

  test("the sweep measures a field's value, or its placeholder while empty", () => {
    const faint = `style="color: #bbbbbb"`;
    const fixture = document.createElement("div");
    fixture.style.background = "#ffffff";
    fixture.innerHTML = `
      <style>.faint-hint::placeholder { color: #bbbbbb; }</style>
      <input aria-label="Value" value="Faint value" ${faint}>
      <textarea aria-label="Note" ${faint}>Faint note</textarea>
      <select aria-label="Choice" ${faint}><option>Faint choice</option></select>
      <input aria-label="Empty" class="faint-hint" placeholder="Faint hint">
      <input aria-label="Filled" class="faint-hint" placeholder="Unshown hint" value="Dark value">
      <input aria-label="Blank" ${faint}>
      <input type="checkbox" aria-label="Checkbox" ${faint}>
      <input aria-label="Disabled" value="Disabled value" disabled ${faint}>`;
    document.body.appendChild(fixture);
    try {
      expect(sweepContrast(fixture).failures.map(({ text }) => text)).toEqual([
        "Faint value",
        "Faint note",
        "Faint choice",
        "Faint hint",
      ]);
    } finally {
      fixture.remove();
    }
  });

  test("the boundary check records a control it cannot find a background for", () => {
    const fixture = document.createElement("div");
    fixture.innerHTML = `<input type="radio" aria-label="Unplaced">`;
    document.body.appendChild(fixture);
    document.documentElement.style.setProperty(
      "--mantine-color-body",
      "transparent",
    );
    try {
      expect(sweepControlBoundaries(fixture)).toEqual({
        failures: [],
        unresolved: ['<input radio> "Unplaced"'],
      });
    } finally {
      document.documentElement.style.removeProperty("--mantine-color-body");
      fixture.remove();
    }
  });

  for (const state of ROUTE_STATES)
    for (const scheme of ["light", "dark"] as const)
      test(`${state.route}: ${state.state} is AA-clean (${scheme})`, async () => {
        expectAaClean(await mountAndSweep(app, scheme, state), scheme, state);
      });
});
