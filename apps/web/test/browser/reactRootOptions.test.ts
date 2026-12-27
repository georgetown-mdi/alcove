/// <reference types="@vitest/browser-playwright/context" />

import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createElement, startTransition } from "react";
import { createRoot } from "react-dom/client";
import { page } from "vitest/browser";

import { CleaningErrorBoundary } from "@components/CleaningErrorBoundary";
import { DIAGNOSTICS_STORAGE_KEY } from "@utils/diagnostics";
import { DefaultCatchBoundary } from "@components/DefaultCatchBoundary";
import { reactRootOptions } from "@utils/reactRootOptions";

import { renderApp } from "./renderApp";

import type { ReactNode } from "react";
import type { Root } from "react-dom/client";

// The React this suite loads is its development build, which calls the root's
// error options as the production build does. The built app itself is
// test/integration/unexpectedErrorPage.test.ts.

const PAGE_ERROR = new Error("partner text", {
  cause: new Error("server text"),
});

let container: HTMLElement;
let root: Root | undefined;
let logged: Array<Array<unknown>>;
let reported: Array<unknown>;

/** The router's development build names the failed route, without the error; its
 * production build does not. */
function isRouterDevelopmentLine([line]: ReadonlyArray<unknown>): boolean {
  return line === "Warning: Error in route match: __root__/";
}

function onWindowError(event: ErrorEvent): void {
  reported.push(event.error);
  event.preventDefault();
}

beforeEach(() => {
  vi.stubEnv("DEV", false);
  localStorage.removeItem(DIAGNOSTICS_STORAGE_KEY);
  logged = [];
  reported = [];
  for (const level of ["error", "warn", "info", "log", "debug"] as const)
    vi.spyOn(console, level).mockImplementation((...args) => {
      if (!isRouterDevelopmentLine(args)) logged.push(args);
    });
  window.addEventListener("error", onWindowError);
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  root?.unmount();
  root = undefined;
  container.remove();
  window.removeEventListener("error", onWindowError);
  localStorage.removeItem(DIAGNOSTICS_STORAGE_KEY);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function render(node: ReactNode): void {
  root = createRoot(container, reactRootOptions());
  root.render(renderApp(node));
}

function Failing(): ReactNode {
  throw PAGE_ERROR;
}

/** A page of the real router that fails, with the app's error page. */
function failingPage(): ReactNode {
  return createElement(RouterProvider, {
    router: createRouter({
      routeTree: createRootRoute({
        component: Failing,
        errorComponent: DefaultCatchBoundary,
      }),
      history: createMemoryHistory(),
    }) as never,
  });
}

function failingCleaningSection(): ReactNode {
  return createElement(CleaningErrorBoundary, {
    onReset: () => undefined,
    resetKey: "",
    children: createElement(Failing),
  });
}

const caught = [
  {
    boundary: "the error page",
    node: failingPage,
    shows: "This page could not be shown",
  },
  {
    boundary: "the cleaning section",
    node: failingCleaningSection,
    shows: "The cleaning editor hit an unexpected state",
  },
];

describe("a production build", () => {
  test.each(caught)(
    "logs nothing of an error $boundary catches",
    async ({ node, shows }) => {
      render(node());

      await expect.element(page.getByText(shows)).toBeInTheDocument();
      expect(logged).toEqual([]);
      expect(reported).toEqual([]);
    },
  );

  test.each(caught)(
    "logs the whole error $boundary catches once with diagnostics on",
    async ({ node, shows }) => {
      localStorage.setItem(DIAGNOSTICS_STORAGE_KEY, "1");
      render(node());

      await expect.element(page.getByText(shows)).toBeInTheDocument();
      expect(logged).toEqual([["Unexpected page error:", PAGE_ERROR]]);
      expect(logged[0][1]).toBe(PAGE_ERROR);
      expect(reported).toEqual([]);
    },
  );

  test("says that the page failed, and not how, when nothing caught the error", async () => {
    render(createElement(Failing));

    await expect.poll(() => logged).toHaveLength(1);
    expect(logged[0]).toEqual([
      expect.stringMatching(
        /^Alcove could not show this page .*localStorage\.setItem\("alcove:diagnostics", "1"\)/,
      ),
    ]);
    expect(reported).toEqual([]);
  });

  test("logs the whole uncaught error with diagnostics on", async () => {
    localStorage.setItem(DIAGNOSTICS_STORAGE_KEY, "1");
    render(createElement(Failing));

    await expect.poll(() => logged).toHaveLength(1);
    expect(logged[0][1]).toBe(PAGE_ERROR);
  });

  // React wraps the original error as the cause of its own.
  test.each([
    { diagnostics: "off", stored: "0" },
    { diagnostics: "on", stored: "1" },
  ])(
    "reports an error it recovered from, with diagnostics $diagnostics",
    async ({ stored }) => {
      localStorage.setItem(DIAGNOSTICS_STORAGE_KEY, stored);
      let attempts = 0;
      const FailingOnce = (): ReactNode => {
        attempts += 1;
        if (attempts === 1) throw PAGE_ERROR;
        return "recovered";
      };
      root = createRoot(container, reactRootOptions());
      startTransition(() => root?.render(createElement(FailingOnce)));

      await expect.poll(() => container.textContent).toBe("recovered");
      await expect.poll(() => logged).not.toHaveLength(0);
      expect(reported).toEqual([]);
      for (const line of logged)
        if (stored === "1")
          expect(line[1]).toMatchObject({ cause: PAGE_ERROR });
        else
          expect(line).toEqual([
            expect.stringMatching(/^Alcove recovered from an unexpected error/),
          ]);
    },
  );
});

describe("a development build", () => {
  test.each(caught)(
    "logs the whole error $boundary catches once",
    async ({ node, shows }) => {
      vi.stubEnv("DEV", true);
      render(node());

      await expect.element(page.getByText(shows)).toBeInTheDocument();
      expect(logged).toHaveLength(1);
      expect(logged[0]).toContain(PAGE_ERROR);
    },
  );
});
