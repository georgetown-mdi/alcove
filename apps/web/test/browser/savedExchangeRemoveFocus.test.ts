/// <reference types="@vitest/browser-playwright/context" />

import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  clearManagedExchanges,
  createManagedExchange,
} from "@psi/managed/managedExchangeStore";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";

import { SavedExchanges, SavedExchangesHome } from "@recurring/SavedExchanges";
import {
  beginAttendedRun,
  heldRuns,
  resetAttendedRuns,
} from "@recurring/attendedRuns";
import { HOME_HEADLINE } from "@exchange/homeCopy";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";

import { createAppMount, flushPendingUpdates } from "./renderApp";

/** Where the focus goes once a removal takes its button off the page, under the
 * real router, and what goes with the exchange. */

const app = createAppMount();

beforeEach(async () => {
  await clearManagedExchanges();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  resetAttendedRuns();
  await clearManagedExchanges();
});

function createExchange() {
  return createManagedExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
  });
}

async function remove(): Promise<void> {
  await userEvent.click(page.getByRole("button", { name: /^Remove/ }));
  await userEvent.click(
    page.getByRole("dialog").getByRole("button", { name: "Remove" }),
  );
}

async function expectFocusOn(name: string): Promise<void> {
  const heading = page.getByRole("heading", { name, exact: true });
  await expect.element(heading).toBeInTheDocument();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await flushPendingUpdates();
  expect(document.activeElement).toBe(heading.element());
}

/** The home route, the list, and an exchange's own page, opened at `path`. */
function renderAt(path: string): void {
  const root = createRootRoute();
  const exchange = createRoute({
    getParentRoute: () => root,
    path: "/saved/$id",
    component: () =>
      createElement(ManagedRunSurface, { id: exchange.useParams().id }),
  });
  const list = createRoute({
    getParentRoute: () => root,
    path: "/saved",
    // Loaded late, as the app's code-split route can be.
    component: lazyRouteComponent(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return { default: SavedExchanges };
    }),
  });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: SavedExchangesHome,
  });
  app.render(
    createElement(RouterProvider, {
      router: createRouter({
        routeTree: root.addChildren([home, exchange, list]),
        history: createMemoryHistory({ initialEntries: [path] }),
      }) as never,
    }),
  );
}

describe("removing an exchange", () => {
  test("from its page gives the focus to the list's heading", async () => {
    const record = await createExchange();
    renderAt(`/saved/${record.id}`);
    await remove();
    await expectFocusOn("Recurring exchanges");
  });

  test("drops the files this window holds of its runs, and no other exchange's", async () => {
    const removed = await createExchange();
    const kept = await createExchange();
    for (const { id } of [removed, kept]) {
      const run = beginAttendedRun(id);
      run.hold({
        runAt: new Date().toISOString(),
        stopped: false,
        files: [
          {
            kind: "result",
            fileName: "alcove-results.csv",
            url: URL.createObjectURL(new Blob(["id\nA-19\n"])),
          },
        ],
        toFolder: [],
        onScreen: false,
      });
      run.end();
    }
    renderAt(`/saved/${removed.id}`);
    await expect
      .element(page.getByRole("link", { name: /Download result/ }))
      .toBeInTheDocument();

    await remove();

    await expectFocusOn("Recurring exchanges");
    expect(heldRuns(removed.id)).toEqual([]);
    expect(heldRuns(kept.id)).toHaveLength(1);
  });

  test("that was the last one on the home route gives the focus to the quick path's heading", async () => {
    await createExchange();
    renderAt("/");
    await remove();
    await expectFocusOn(HOME_HEADLINE);
  });
});
