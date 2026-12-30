/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  OWN_ORIGIN_PROBE_PATH,
  OWN_ORIGIN_WATCH_INTERVAL_MS,
  recordNetworkReached,
} from "@utils/networkStatus";
import {
  clearManagedExchanges,
  createManagedExchange,
} from "@psi/managed/managedExchangeStore";
import { AppShellStatus } from "@components/AppShellStatus";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { SFTP_PASSWORD_LABEL } from "@web/SftpSignInFields";
import { SavedExchanges } from "@recurring/SavedExchanges";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";

import { restoreConnectivity, setConnectivity } from "./connectivity";
import { createAppMount } from "./renderApp";

import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";

// What the app does with no network, against real Chromium: the shell's accurate
// statement that it is offline, the recurring-exchange list rendering from the
// browser's own store with nothing fetched, and the one action that needs a
// connection saying so instead of failing opaquely when pressed.
//
// Chromium is where this belongs because the surfaces read real IndexedDB and the
// File System Access API, and because `navigator.onLine` and its events are the
// platform signal under test. The service worker that supplies the shell document
// itself is driven directly in test/unit/utils/serviceWorker.test.ts.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

// A run that starts stays live and dials no partner; the records it was started
// for are what a press test reads.
const runDriver = vi.hoisted(() => ({
  startedRecordIds: [] as Array<string>,
}));
vi.mock("@psi/managed/managedRunDriver", () => ({
  runManagedExchangeInBrowser: (config: { record: { id: string } }) => {
    runDriver.startedRecordIds.push(config.record.id);
    return new Promise(() => undefined);
  },
}));

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

function newExchange(
  overrides: Partial<NewManagedExchange> = {},
): NewManagedExchange {
  return {
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms,
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    ...overrides,
  };
}

/** A folder the run surface accepts as this exchange's working folder. An OPFS
 * handle is a real FileSystemDirectoryHandle and survives the structured clone
 * the record is stored through. */
async function workingFolder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return await root.getDirectoryHandle("managed-folder", { create: true });
}

const app = createAppMount();

beforeEach(async () => {
  await clearManagedExchanges();
});

afterEach(async () => {
  app.unmount();
  restoreConnectivity();
  recordNetworkReached(true);
  await clearManagedExchanges();
});

describe("the shell says what is unavailable", () => {
  // The offline title reads twice while the strip is up: the shell's polite
  // region announces it and the visible Alert is titled with it. The region is
  // rendered first, so `.last()` is the visible one.
  const offlineTitle = () => page.getByText("You are offline");

  test("an offline browser is told, as information, what needs a connection", async () => {
    setConnectivity(false);

    app.render(createElement(AppShellStatus));

    await expect.element(offlineTitle().last()).toBeVisible();
    const notice = page.getByTestId("offline-notice");
    await expect
      .element(notice)
      .toMatchTextContent("Running an exchange needs a connection.");
    expect(notice.element().textContent).not.toContain(
      "stored in this browser",
    );
    expect(notice.element().style.getPropertyValue("--alert-color")).toContain(
      "info",
    );
    // The announcement lands in the region the shell already held, and the
    // visible strip has no live role that would voice it a second time.
    await expect
      .element(page.getByRole("status"))
      .toMatchTextContent("You are offline");
    expect(app.container.querySelector('[role="alert"]')).toBeNull();
  });

  test("nothing is said while the browser has a connection", async () => {
    setConnectivity(true);

    app.render(createElement(AppShellStatus));

    // The region stays mounted and empty through the ordinary case: one that
    // appears with its strip is a freshly inserted node rather than a change to
    // something an assistive technology is already observing.
    await vi.waitFor(() => {
      expect(app.container.querySelector('[role="status"]')).not.toBeNull();
    });
    expect(app.container.querySelector('[role="status"]')?.textContent).toBe(
      "",
    );
    // Nothing is said either way: neither strip stands, and neither title is
    // announced.
    expect(offlineTitle().query()).toBeNull();
    expect(
      page.getByText("A new version of Alcove is ready").query(),
    ).toBeNull();
  });

  test("the notice clears when the connection comes back", async () => {
    setConnectivity(false);
    app.render(createElement(AppShellStatus));
    await expect.element(offlineTitle().last()).toBeVisible();

    setConnectivity(true);

    await expect.element(offlineTitle()).not.toBeInTheDocument();
    // The region outlives the flip, emptied rather than unmounted, so the next
    // strip is a change to it.
    await vi.waitFor(() => {
      const region = app.container.querySelector('[role="status"]');
      expect(region).not.toBeNull();
      expect(region?.textContent).toBe("");
    });
  });
});

describe("the recurring-exchange list with no network", () => {
  test("renders from the browser's own store", async () => {
    await createManagedExchange(newExchange());
    setConnectivity(false);

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText("Riverbend quarterly"))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Open exchange" }))
      .toBeInTheDocument();
  });
});

describe("the run action with no network", () => {
  test("is held back and says why, and comes back with the connection", async () => {
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: await workingFolder() }),
    );
    setConnectivity(false);

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    const runButton = page.getByRole("button", { name: "Run exchange" });
    await expect.element(runButton).toBeDisabled();
    await expect
      .element(page.getByText(/This device is offline/))
      .toBeInTheDocument();

    setConnectivity(true);

    await expect.element(runButton).toBeEnabled();
    await expect
      .element(page.getByText(/This device is offline/))
      .not.toBeInTheDocument();
  });
});

// Safari's condition: `navigator.onLine` stays true with the network off, and a
// request to the page's own server fails with a network error.
describe("the run action while the browser reports a network no request reaches", () => {
  const ownOrigin = { reaches: false, requests: 0 };
  const realFetch = window.fetch.bind(window);

  beforeEach(() => {
    ownOrigin.reaches = false;
    ownOrigin.requests = 0;
    runDriver.startedRecordIds = [];
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    vi.stubGlobal(
      "fetch",
      (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        if (input !== OWN_ORIGIN_PROBE_PATH) return realFetch(input, init);
        ownOrigin.requests += 1;
        return ownOrigin.reaches
          ? Promise.resolve(new Response("User-agent: *"))
          : Promise.reject(new TypeError("Load failed"));
      },
    );
    setConnectivity(true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const runButton = () => page.getByRole("button", { name: "Run exchange" });
  const offlineSentence = () => page.getByText(/This device is offline/);

  const passwordField = () =>
    page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true });

  const SAVED_EXCHANGES: Array<{
    channel: string;
    exchange: () => NewManagedExchange;
  }> = [
    {
      channel: "sftp",
      exchange: () =>
        newExchange({
          exchangeFile: composeManagedExchangeFile({
            connection: {
              channel: "sftp",
              server: {
                host: "sftp.example.org",
                path: "/exchange",
                username: "riverbend",
              },
            },
            linkageTerms,
          }),
          side: "acceptor",
          sftpRelayUrl: "wss://relay.example.org/sftp",
        }),
    },
    { channel: "webrtc", exchange: () => newExchange() },
  ];

  /** Render a saved exchange's page with this page's server answering, and wait
   * until its Run exchange button can be pressed, the mount's own request
   * having reached and an SFTP exchange having its password, without which a
   * press makes no request. */
  async function openAnsweringExchange(
    exchange: () => NewManagedExchange,
  ): Promise<string> {
    ownOrigin.reaches = true;
    const created = await createManagedExchange({
      ...exchange(),
      workingDirectoryHandle: await workingFolder(),
    });
    app.render(createElement(ManagedRunSurface, { id: created.id }));
    await expect.element(runButton()).toBeEnabled();
    await vi.waitFor(() => expect(ownOrigin.requests).toBeGreaterThan(0));
    if (created.exchangeFile.connection.channel === "sftp")
      await userEvent.fill(passwordField(), "example-test-password");
    return created.id;
  }

  /** Press Run exchange, setting whether this page's server answers at the
   * moment the click is delivered, so no request made before the press sees
   * that state. Returns the request count at the press. */
  async function pressRunExchange(reaches: boolean): Promise<number> {
    let requestsAtPress = -1;
    window.addEventListener(
      "click",
      () => {
        ownOrigin.reaches = reaches;
        requestsAtPress = ownOrigin.requests;
      },
      { capture: true, once: true },
    );
    await runButton().click();
    expect(requestsAtPress).toBeGreaterThanOrEqual(0);
    return requestsAtPress;
  }

  test.each(SAVED_EXCHANGES)(
    "on a $channel exchange, with no readiness check, is held by the background request until one reaches",
    async ({ exchange }) => {
      const created = await createManagedExchange({
        ...exchange(),
        workingDirectoryHandle: await workingFolder(),
      });

      app.render(createElement(ManagedRunSurface, { id: created.id }));

      await expect.element(runButton()).toBeDisabled();
      await expect.element(offlineSentence()).toBeInTheDocument();

      ownOrigin.reaches = true;
      await vi.advanceTimersByTimeAsync(OWN_ORIGIN_WATCH_INTERVAL_MS);

      await expect.element(runButton()).toBeEnabled();
      await expect.element(offlineSentence()).not.toBeInTheDocument();
    },
  );

  const runningLine = () => page.getByText(/Connecting to your partner/);

  test.each(SAVED_EXCHANGES)(
    "on a $channel exchange, a press whose request fails starts no run and says why",
    async ({ exchange }) => {
      await openAnsweringExchange(exchange);

      const requestsAtPress = await pressRunExchange(false);

      await expect.element(offlineSentence()).toBeInTheDocument();
      await expect.element(runButton()).toBeDisabled();
      expect(ownOrigin.requests).toBeGreaterThan(requestsAtPress);

      // The button stays disabled while the press is still being decided, so
      // it coming back enabled means the press was refused, not still pending.
      ownOrigin.reaches = true;
      window.dispatchEvent(new Event("focus"));
      await expect.element(runButton()).toBeEnabled();
      expect(runDriver.startedRecordIds).toEqual([]);
      expect(runningLine().query()).toBeNull();
      expect(page.getByText(/^Enter the password/).query()).toBeNull();
    },
  );

  test.each(SAVED_EXCHANGES)(
    "on a $channel exchange, a press whose request reaches starts the run",
    async ({ exchange }) => {
      const id = await openAnsweringExchange(exchange);

      const requestsAtPress = await pressRunExchange(true);

      await expect.element(runningLine()).toBeInTheDocument();
      await vi.waitFor(() => expect(runDriver.startedRecordIds).toEqual([id]));
      expect(ownOrigin.requests).toBeGreaterThan(requestsAtPress);
      expect(offlineSentence().query()).toBeNull();
    },
  );
});
