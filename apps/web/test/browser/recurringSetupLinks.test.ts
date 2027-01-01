/// <reference types="@vitest/browser-playwright/context" />

import {
  Outlet,
  RouterProvider,
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createElement } from "react";
import { page } from "vitest/browser";

import "@mantine/core/styles.css";

import { RECURRING_SETUP_NOTE } from "@web/recurringSetup";
import { SavedExchanges } from "@recurring/SavedExchanges";
import { WebAcceptorScreen } from "@web/WebAcceptorScreen";
import { WebInviterScreen } from "@web/WebInviterScreen";
import { WebLobby } from "@web/WebLobby";
import { clearManagedExchanges } from "@psi/managed/managedExchangeStore";

import { createAppMount, flushPendingUpdates } from "./renderApp";

import type { RouterHistory } from "@tanstack/react-router";

/**
 * The links that open a page which reads its own address, under the real router
 * and the browser's own history: each stays in the window, where a whole page
 * load would end a run under way, and the page still reads what the link says.
 */

const PAGES = {
  "/saved": SavedExchanges,
  "/exchange": WebInviterScreen,
  "/quick": WebLobby,
  "/accept": WebAcceptorScreen,
};

const app = createAppMount();
const testAddress = window.location.href;
let history: RouterHistory | undefined;
let pageLoads = 0;
const countPageLoad = () => {
  pageLoads += 1;
};

beforeEach(async () => {
  pageLoads = 0;
  window.addEventListener("beforeunload", countPageLoad);
  await clearManagedExchanges();
});

afterEach(async () => {
  window.removeEventListener("beforeunload", countPageLoad);
  await flushPendingUpdates();
  app.unmount();
  history?.destroy();
  window.history.replaceState(null, "", testAddress);
});

function open(address: string): void {
  window.history.replaceState(null, "", address);
  history = createBrowserHistory();
  const root = createRootRoute({ component: () => createElement(Outlet) });
  const router = createRouter({
    routeTree: root.addChildren(
      Object.entries(PAGES).map(([path, component]) =>
        createRoute({ getParentRoute: () => root, path, component }),
      ),
    ),
    history,
  });
  app.render(createElement(RouterProvider, { router: router as never }));
}

const heading = () => page.getByRole("heading", { level: 1 });

describe("the links to a page that reads its own address", () => {
  test("Set up a recurring exchange opens the invite page with its note", async () => {
    open("/saved");
    await page
      .getByRole("link", { name: "Set up a recurring exchange" })
      .first()
      .click();
    await expect.element(heading()).toMatchTextContent("Your file");
    await expect
      .element(page.getByText(RECURRING_SETUP_NOTE))
      .toBeInTheDocument();
    expect(pageLoads).toBe(0);
  });

  test("the sample data link opens the invite page with the sample read", async () => {
    open("/quick");
    await page.getByRole("button", { name: /example data/ }).click();
    await expect
      .element(page.getByText("alcove-sample-inviter.csv", { exact: true }))
      .toBeInTheDocument();
    await expect.poll(() => window.location.pathname).toBe("/exchange");
    expect(window.location.search).toBe("");
    expect(pageLoads).toBe(0);
  });

  test.each([
    ["holds no invitation", "", "Paste the invitation on the start page"],
    ["arrived damaged", "#alcove", "paste it on the start page"],
  ])(
    "the link of an invitation that %s opens the start page at its field",
    async (_name, hash, name) => {
      open(`/accept${hash}`);
      await page.getByRole("link", { name }).click();
      await expect
        .poll(() => document.activeElement?.id)
        .toBe("accept-invitation");
      expect(window.location.pathname).toBe("/quick");
      expect(pageLoads).toBe(0);
    },
  );
});
