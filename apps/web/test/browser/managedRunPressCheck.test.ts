/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret, getDefaultLinkageTerms } from "@alcove/core";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  OWN_ORIGIN_PROBE_PATH,
  recordNetworkReached,
} from "@utils/networkStatus";
import {
  clearManagedExchanges,
  createManagedExchange,
} from "@psi/managed/managedExchangeStore";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { OFFLINE_EXCHANGE_REASON } from "@psi/offlineExchangeGate";
import { composeManagedExchangeFile } from "@psi/managed/managedExchangeRecord";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { restoreConnectivity, setConnectivity } from "./connectivity";

import type { NewManagedExchange } from "@psi/managed/managedExchangeRecord";

// The press check on a saved exchange's page (`/saved/$id` renders
// ManagedRunSurface), driven through the real Run exchange button: the press
// makes its own request to this page's server, and only a network error on that
// request refuses the run. The request fails the way a browser with the network
// off fails it, a rejected fetch, while `navigator.onLine` stays true, which is
// Safari's condition. A started run is observed where the page hands it to the
// run driver, and by the running line the page shows.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

// A started run stays live and dials no partner.
const runDriver = vi.hoisted(() => ({ startedRecordIds: [] as Array<string> }));
vi.mock("@psi/managed/managedRunDriver", () => ({
  runManagedExchangeInBrowser: (config: { record: { id: string } }) => {
    runDriver.startedRecordIds.push(config.record.id);
    return new Promise(() => undefined);
  },
}));

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

const SAVED_EXCHANGES: Array<{
  channel: string;
  exchange: () => NewManagedExchange;
}> = [
  {
    channel: "webrtc",
    exchange: () => ({
      label: "Riverbend quarterly",
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "webrtc", host: "signaling.example.org" },
        linkageTerms,
      }),
      side: "inviter",
      sharedSecret: generateSharedSecret(),
    }),
  },
  {
    channel: "sftp",
    exchange: () => ({
      label: "Riverbend quarterly",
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
      sharedSecret: generateSharedSecret(),
      sftpRelayUrl: "wss://relay.example.org/sftp",
    }),
  },
];

const WORKING_FOLDER_NAME = "press-check-folder";

async function workingFolder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(WORKING_FOLDER_NAME, { create: true });
}

const ownOrigin = { reaches: true, requests: 0 };
const realFetch = window.fetch.bind(window);

const app = createAppMount();

beforeEach(async () => {
  ownOrigin.reaches = true;
  ownOrigin.requests = 0;
  runDriver.startedRecordIds = [];
  await clearManagedExchanges();
  // The page's background request repeats on an interval; held still here, so
  // the requests a test sees are the mount's, the press's, and any it triggers.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  vi.stubGlobal(
    "fetch",
    (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (input !== OWN_ORIGIN_PROBE_PATH) return realFetch(input, init);
      ownOrigin.requests += 1;
      return ownOrigin.reaches
        ? Promise.resolve(new Response("User-agent: *"))
        : Promise.reject(new TypeError("Failed to fetch"));
    },
  );
  setConnectivity(true);
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  restoreConnectivity();
  recordNetworkReached(true);
  await clearManagedExchanges();
  const root = await navigator.storage.getDirectory();
  await root
    .removeEntry(WORKING_FOLDER_NAME, { recursive: true })
    .catch(() => undefined);
});

const runButton = () => page.getByRole("button", { name: "Run exchange" });
const offlineSentence = () => page.getByText(OFFLINE_EXCHANGE_REASON);
const runningLine = () => page.getByText(/Connecting to your partner/);

/** Render the saved exchange's page and wait until its Run exchange button
 * can be pressed, the mount's own request having reached. */
async function openSavedExchange(
  exchange: () => NewManagedExchange,
): Promise<string> {
  const created = await createManagedExchange({
    ...exchange(),
    workingDirectoryHandle: await workingFolder(),
  });
  app.render(createElement(ManagedRunSurface, { id: created.id }));
  await expect.element(runButton()).toBeEnabled();
  await vi.waitFor(() => expect(ownOrigin.requests).toBeGreaterThan(0));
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

describe.each(SAVED_EXCHANGES)(
  "Run exchange on a saved $channel exchange",
  ({ exchange }) => {
    test("with the request failing at the network, says the device is offline and starts no run", async () => {
      await openSavedExchange(exchange);

      const requestsAtPress = await pressRunExchange(false);

      await expect.element(offlineSentence()).toBeInTheDocument();
      await expect.element(runButton()).toBeDisabled();
      expect(ownOrigin.requests).toBeGreaterThan(requestsAtPress);

      // The button stays disabled while the press is still being decided, so
      // it coming back enabled means the press was refused, not still pending.
      ownOrigin.reaches = true;
      window.dispatchEvent(new Event("focus"));
      await expect.element(runButton()).toBeEnabled();
      await expect.element(offlineSentence()).not.toBeInTheDocument();
      expect(runDriver.startedRecordIds).toEqual([]);
      expect(runningLine().query()).toBeNull();
    });

    test("with the request answering, starts the run", async () => {
      const id = await openSavedExchange(exchange);

      const requestsAtPress = await pressRunExchange(true);

      await expect.element(runningLine()).toBeInTheDocument();
      await vi.waitFor(() => expect(runDriver.startedRecordIds).toEqual([id]));
      expect(ownOrigin.requests).toBeGreaterThan(requestsAtPress);
      expect(offlineSentence().query()).toBeNull();
    });
  },
);
