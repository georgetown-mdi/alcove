/// <reference types="@vitest/browser-playwright/context" />

import {
  Link,
  Outlet,
  RouterProvider,
  createBrowserHistory,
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
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  clearManagedExchanges,
  createManagedExchange,
} from "@psi/managed/managedExchangeStore";
import {
  encodeManagedExchangeArtifact,
  serializeManagedExchangeArtifact,
} from "@psi/managed/managedExchangeArtifact";
import { ARRIVAL_DELAY_MS } from "@components/useDeferredAnnouncement";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { SavedExchanges } from "@recurring/SavedExchanges";
import { appendDisclosureRecordToStore } from "@psi/disclosureAccountingStore";
import { focusHeadingOnNavigation } from "@utils/focusHeadingOnNavigation";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { disclosureRecord } from "../utils/disclosureFixtures";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { listenForStatus } from "./spokenStatus";

import type * as ManagedExchangeStore from "@psi/managed/managedExchangeStore";

import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { RouterHistory } from "@tanstack/react-router";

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

async function createExchange(
  overrides: Partial<NewManagedExchange> = {},
): Promise<string> {
  const { id } = await createManagedExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    ...overrides,
  });
  return id;
}

const heading = (name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const elsewhere = () => page.getByRole("button", { name: "Elsewhere" });

/** Shows the page a link to the exchange `id` is on, under a router that also
 * has the list of saved exchanges. Returns what opens another path. */
function renderHome(
  id: string,
  at = "/",
  history: RouterHistory = createMemoryHistory({ initialEntries: [at] }),
): (path: string) => Promise<void> {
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
        createElement(Link, { to: `/saved/${id}` }, "Open"),
      ),
  });
  const list = createRoute({
    getParentRoute: () => root,
    path: "/saved",
    component: () => createElement(SavedExchanges),
  });
  const exchange = createRoute({
    getParentRoute: () => root,
    path: "/saved/$id",
    component: () =>
      createElement(ManagedRunSurface, { id: exchange.useParams().id }),
  });
  const router = createRouter({
    routeTree: root.addChildren([home, list, exchange]),
    history,
  });
  focusHeadingOnNavigation(router);
  app.render(createElement(RouterProvider, { router: router as never }));
  return (path) => router.navigate({ to: path as never });
}

/** Follows a link to the exchange `id`, and returns the heading that has the
 * focus while its record is read. */
async function openByLink(id: string): Promise<Element> {
  renderHome(id);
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

describe("the link that names an exchange with no label", () => {
  // The page reads the fragment from the address bar, so these run on the
  // browser's own history.
  const testAddress = window.location.href;
  let history: RouterHistory | undefined;
  afterEach(() => {
    history?.destroy();
    window.history.replaceState(null, "", testAddress);
  });

  test.each<[string, Partial<NewManagedExchange>, string]>([
    ["that runs here", {}, "Run this exchange"],
    [
      "imported from an alcove.yaml",
      { sharedSecret: undefined },
      "Imported configuration",
    ],
  ])(
    "puts the focus in the Label field of one %s, once its record is read",
    async (_name, overrides, settled) => {
      const id = await createExchange({ label: "", ...overrides });
      window.history.replaceState(null, "", "/saved");
      history = createBrowserHistory();
      renderHome(id, "/saved", history);
      const link = page.getByRole("link", { name: "Name this exchange" });
      await expect.element(link).toBeInTheDocument();
      (link.element() as HTMLElement).focus();
      await userEvent.keyboard("{Enter}");
      await expect.element(heading("Loading exchange")).toHaveFocus();
      read.release();

      await expect.element(heading(settled)).toBeInTheDocument();
      const field = page.getByRole("textbox", { name: "Label", exact: true });
      await expect.element(field).toHaveFocus();
      await flushPendingUpdates();
      await expect.element(field).toHaveFocus();
      await expect
        .element(page.getByText("Label", { exact: true }))
        .toBeInViewport();
      await userEvent.keyboard("Riverbend quarterly");
      await expect.element(field).toHaveValue("Riverbend quarterly");
    },
  );

  test("on each row names that row's exchange and the Label field", async () => {
    const unnamed = await createExchange({ label: "" });
    const ran = await createExchange({ label: "" });
    await appendDisclosureRecordToStore(
      ran,
      await disclosureRecord({ partnerIdentity: "Riverbend" }),
    );
    renderHome(unnamed, "/saved");

    for (const [id, name] of [
      [unnamed, "(unnamed exchange)"],
      [ran, "(unnamed exchange) with Riverbend, a name not verified"],
    ])
      await expect
        .element(
          page.getByRole("link", {
            name: `Name this exchange: ${name}`,
            exact: true,
          }),
        )
        .toHaveAttribute("href", `/saved/${id}#label`);
  });

  test("is the only way there: the exchange opened without it has its heading focused", async () => {
    const id = await createExchange({ label: "" });
    await openByLink(id);
    read.release();
    await expect.element(heading("Run this exchange")).toHaveFocus();
  });
});

describe("the link back to the list on a saved exchange's page", () => {
  test("is not the current page", async () => {
    await openByLink("no-such-exchange");
    read.release();
    const back = page.getByRole("link", {
      name: "Back to recurring exchanges",
    });
    await expect.element(back).toBeInTheDocument();
    expect(back.element().getAttribute("href")).toBe("/saved");
    expect(back.element().getAttribute("aria-current")).toBeNull();
  });
});

describe("an exchange an import has just opened", () => {
  test("says that it was imported and its name, once, after its heading", async () => {
    read.release();
    const navigate = renderHome("unused", "/saved");
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();
    const status = listenForStatus();
    const file = serializeManagedExchangeArtifact(
      encodeManagedExchangeArtifact(
        runnableManagedExchangeOrRefuse(
          buildManagedExchangeRecord({
            label: "Riverbend quarterly",
            exchangeFile: composeManagedExchangeFile({
              connection: { channel: "webrtc", host: "signaling.example.org" },
              linkageTerms: getDefaultLinkageTerms("County Health Dept"),
            }),
            side: "inviter",
            sharedSecret: generateSharedSecret(),
          }),
        ),
      ),
    );
    await userEvent.upload(
      page.elementLocator(
        document.querySelector('input[type="file"][multiple]') as HTMLElement,
      ),
      new File([file], "alcove-backup.json"),
    );
    await expect.element(heading("Riverbend quarterly")).toBeInTheDocument();
    await expect
      .poll(() => status.heard(), { timeout: 5000 })
      .toContain('Imported "Riverbend quarterly".');
    status.stop();

    const later = listenForStatus();
    await navigate("/saved");
    await userEvent.click(page.getByRole("button", { name: "Open exchange" }));
    await expect.element(heading("Riverbend quarterly")).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 2 * ARRIVAL_DELAY_MS));
    expect(later.heard().join()).not.toContain("Imported");
    later.stop();
  });
});
