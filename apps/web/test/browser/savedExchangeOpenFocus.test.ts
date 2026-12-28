/// <reference types="@vitest/browser-playwright/context" />

import {
  Link,
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { Fragment, createElement } from "react";

import "@mantine/core/styles.css";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  clearManagedExchanges,
  createManagedExchange,
} from "@psi/managed/managedExchangeStore";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { focusHeadingOnNavigation } from "@utils/focusHeadingOnNavigation";

import { createAppMount, flushPendingUpdates } from "./renderApp";

import type * as ManagedExchangeStore from "@psi/managed/managedExchangeStore";

/** Where the focus is on a saved exchange's page that a link inside the app
 * opened, under the real router, while its record is slow to read and after. */

const read = vi.hoisted(() => ({
  release: () => {},
  released: Promise.resolve(),
}));
vi.mock("@psi/managed/managedExchangeStore", async () => {
  const store = await vi.importActual<typeof ManagedExchangeStore>(
    "@psi/managed/managedExchangeStore",
  );
  return {
    ...store,
    getManagedExchange: async (id: string) => {
      await read.released;
      return store.getManagedExchange(id);
    },
  };
});

const app = createAppMount();

beforeEach(async () => {
  read.released = new Promise((resolve) => {
    read.release = resolve;
  });
  await clearManagedExchanges();
});

afterEach(async () => {
  read.release();
  await flushPendingUpdates();
  app.unmount();
  window.history.replaceState(null, "", window.location.pathname);
  await clearManagedExchanges();
});

async function createExchange(): Promise<string> {
  const { id } = await createManagedExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
  });
  return id;
}

const heading = (name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const elsewhere = () => page.getByRole("button", { name: "Elsewhere" });

/** Follows a link to the exchange `id`, and returns the heading that has the
 * focus while its record is read. */
async function openByLink(id: string): Promise<Element> {
  const root = createRootRoute({
    component: () =>
      createElement(
        Fragment,
        null,
        createElement("button", { type: "button" }, "Elsewhere"),
        createElement(Outlet),
      ),
  });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () =>
      createElement(
        "main",
        null,
        createElement(Link, { to: "/saved/$id", params: { id } }, "Open"),
      ),
  });
  const exchange = createRoute({
    getParentRoute: () => root,
    path: "/saved/$id",
    component: () =>
      createElement(ManagedRunSurface, { id: exchange.useParams().id }),
  });
  const router = createRouter({
    routeTree: root.addChildren([home, exchange]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  focusHeadingOnNavigation(router);
  app.render(createElement(RouterProvider, { router: router as never }));
  await userEvent.click(page.getByRole("link", { name: "Open" }));
  await expect.element(heading("Loading exchange")).toHaveFocus();
  return heading("Loading exchange").element();
}

describe("a saved exchange opened by a link, once its record is read", () => {
  test.each([
    ["the exchange's own", createExchange, "Riverbend quarterly"],
    [
      "the one that says it was not found",
      () => Promise.resolve("no-such-exchange"),
      "Exchange not found",
    ],
  ])(
    "gives the focus to a new heading, %s",
    async (_name, exchangeToOpen, settled) => {
      const loading = await openByLink(await exchangeToOpen());
      read.release();
      await expect.element(heading(settled)).toHaveFocus();
      expect(heading(settled).element()).not.toBe(loading);
    },
  );

  test("leaves the focus where the person has moved it", async () => {
    await openByLink(await createExchange());
    await userEvent.click(elsewhere());
    read.release();
    await expect.element(heading("Riverbend quarterly")).toBeInTheDocument();
    await flushPendingUpdates();
    await expect.element(elsewhere()).toHaveFocus();
  });

  test("leaves the focus on the section its address names", async () => {
    window.history.replaceState(null, "", "#backup");
    await openByLink(await createExchange());
    read.release();
    await expect.element(heading("Riverbend quarterly")).toBeInTheDocument();
    await flushPendingUpdates();
    expect(document.activeElement?.id).toBe("backup");
  });
});
