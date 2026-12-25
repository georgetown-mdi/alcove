import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
} from "vitest";
import { chromium } from "playwright";

import {
  serviceWorkerSource,
  serviceWorkerString,
} from "../utils/serviceWorkerHarness";
import { HASHED_ASSET_CACHE_CONTROL } from "../../hosted/headersFile";
import { browserDisableFeaturesSwitch } from "../../vite.config.ts";
import { startStandaloneBroker } from "../utils/standaloneBroker.ts";

import {
  EXCHANGE_TIMEOUT_MS,
  LOAD_TIMEOUT_MS,
  acceptInvitation,
  createInvitation,
  startExchange,
  untilExchangeComplete,
} from "./exchangeParties.js";
import { hasHostedBuild, hostedOutput } from "./prodServer.js";
import { startHostedSite } from "./deployments.js";

import type { Browser, BrowserContextOptions, Page } from "playwright";
import type { ServedFile, StaticHost } from "../staticHost/server.js";
import type { StandaloneBroker } from "../utils/standaloneBroker.ts";

// A page left open across a deployment, on a host that answers a file of the
// build before it with 200 and its root document. The deployment is a stand-in
// for a second build: once every asset file is removed from the host, it has
// none of the files the open pages came from.

const STORE_TIMEOUT_MS = 30_000;
const SETUP_TIMEOUT_MS = 120_000;

const assetCache = `alcove-assets-${serviceWorkerString("CACHE_VERSION")}`;

/** The paths of the build files stored in `page`'s browser. */
function storedAssets(page: Page): Promise<Array<string>> {
  return page.evaluate(
    async (name) =>
      (await (await caches.open(name)).keys())
        .map((request) => new URL(request.url).pathname)
        .sort(),
    assetCache,
  );
}

describe.skipIf(!hasHostedBuild)("a page left open across a deployment", () => {
  const files = new Map<string, string | ServedFile>();
  let assetRequests: Array<string> = [];
  let builtAssets: Array<string> = [];
  let host: StaticHost;
  let broker: StandaloneBroker;
  let browser: Browser;

  beforeAll(async () => {
    builtAssets = readdirSync(join(hostedOutput, "assets"))
      .map((name) => `/assets/${name}`)
      .sort();
    host = await startHostedSite({
      files,
      onRequest: (path) => {
        if (path.startsWith("/assets/")) assetRequests.push(path);
      },
    });
    broker = await startStandaloneBroker("signaling broker setup failure:");
    browser = await chromium.launch({
      headless: true,
      args: [browserDisableFeaturesSwitch],
    });
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    await browser.close();
    await broker.stop();
    await host.close();
  }, SETUP_TIMEOUT_MS);

  beforeEach(() => {
    files.clear();
    files.set("/serviceWorker.js", serviceWorkerSource());
    assetRequests = [];
  });

  async function newPage(options?: BrowserContextOptions): Promise<Page> {
    const context = await browser.newContext(options);
    onTestFinished(() => context.close());
    return context.newPage();
  }

  const untilBuildStored = (page: Page) =>
    expect
      .poll(() => storedAssets(page), { timeout: STORE_TIMEOUT_MS })
      .toEqual(builtAssets);

  /** Has the host answer `paths` as it does a file it does not have. */
  function removeFromHost(paths: Array<string>): void {
    const body = readFileSync(join(hostedOutput, "index.html"), "utf8");
    for (const path of paths)
      files.set(path, {
        body,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": HASHED_ASSET_CACHE_CONTROL,
        },
      });
  }

  test(
    "has every file of its build stored after its first load, each requested once",
    async () => {
      const page = await newPage();
      await page.goto(`${host.origin}/`);

      await untilBuildStored(page);
      expect([...assetRequests].sort()).toEqual(builtAssets);

      await page.reload();
      await page.locator("h1").first().waitFor({ timeout: LOAD_TIMEOUT_MS });
      expect(assetRequests).toHaveLength(builtAssets.length);
    },
    STORE_TIMEOUT_MS + LOAD_TIMEOUT_MS * 2,
  );

  test(
    "stores a file the HTTP cache has the root document for, once the host has it again",
    async () => {
      const engine = builtAssets.find((path) => path.includes("psi_wasm_web"))!;
      const page = await newPage();
      const answeredType = () =>
        page.evaluate(async (path) => {
          const response = await fetch(path);
          await response.text();
          return response.headers.get("Content-Type");
        }, engine);
      // A page of this origin that registers no worker.
      files.set("/blank.html", "<!doctype html>");
      await page.goto(`${host.origin}/blank.html`);
      removeFromHost([engine]);
      expect(await answeredType()).toContain("text/html");
      files.delete(engine);
      assetRequests = [];
      expect(await answeredType()).toContain("text/html");
      expect(assetRequests).toEqual([]);

      await page.goto(`${host.origin}/`);

      await untilBuildStored(page);
      expect(await answeredType()).toContain("javascript");
    },
    STORE_TIMEOUT_MS + LOAD_TIMEOUT_MS * 2,
  );

  test(
    "starts a worker again from the HTTP cache once the host no longer has its file",
    async () => {
      const script = "/assets/probe.worker-AAAA1111.js";
      files.set(script, {
        body: 'postMessage("started");',
        headers: {
          "Content-Type": "text/javascript",
          "Cache-Control": HASHED_ASSET_CACHE_CONTROL,
        },
      });
      const page = await newPage();
      const startWorker = () =>
        page.evaluate(
          (path) =>
            new Promise<string>((resolve) => {
              const worker = new Worker(path, { type: "module" });
              const settle = (outcome: string) => {
                worker.terminate();
                resolve(outcome);
              };
              worker.onmessage = () => settle("started");
              worker.onerror = () => settle("failed to start");
            }),
          script,
        );
      await page.goto(`${host.origin}/`);
      await untilBuildStored(page);
      expect(await startWorker()).toBe("started");
      expect(await storedAssets(page)).toContain(script);
      const dropped = await page.evaluate(
        async ([name, path]) => (await caches.open(name)).delete(path),
        [assetCache, script],
      );
      expect(dropped).toBe(true);
      removeFromHost([script]);
      assetRequests = [];

      expect(await startWorker()).toBe("started");

      expect(assetRequests).toEqual([]);
      expect(await storedAssets(page)).toContain(script);
    },
    STORE_TIMEOUT_MS + LOAD_TIMEOUT_MS * 2,
  );

  test(
    "gets a file right on its next request after the host answered it with the root document",
    async () => {
      const engine = builtAssets.find((path) => path.includes("psi_wasm_web"))!;
      const page = await newPage();
      const askedFor = () =>
        page.evaluate(async (path) => {
          const response = await fetch(path);
          await response.text();
          return response.headers.get("Content-Type");
        }, engine);
      removeFromHost([engine]);
      await page.goto(`${host.origin}/`);
      await expect
        .poll(() => storedAssets(page), { timeout: STORE_TIMEOUT_MS })
        .toEqual(builtAssets.filter((path) => path !== engine));
      expect(await askedFor()).toContain("text/html");
      files.delete(engine);
      assetRequests = [];

      expect(await askedFor()).toContain("javascript");

      expect(assetRequests).toEqual([engine]);
      expect(await storedAssets(page)).toEqual(builtAssets);
    },
    STORE_TIMEOUT_MS * 2 + LOAD_TIMEOUT_MS,
  );

  test(
    "completes an exchange with the files it stored",
    async () => {
      const inviter = await newPage({
        permissions: ["clipboard-read", "clipboard-write"],
      });
      const acceptor = await newPage();
      const invitation = await createInvitation(inviter, host.origin, broker);
      await acceptInvitation(acceptor, invitation);
      for (const party of [inviter, acceptor]) await untilBuildStored(party);

      removeFromHost(builtAssets);
      const answered = await fetch(`${host.origin}${builtAssets[0]}`);
      await answered.body?.cancel();
      expect(answered.status).toBe(200);
      expect(answered.headers.get("Content-Type")).toContain("text/html");
      assetRequests = [];

      await startExchange(acceptor);
      for (const party of [acceptor, inviter])
        await untilExchangeComplete(party);
      expect(assetRequests).toEqual([]);
    },
    LOAD_TIMEOUT_MS * 6 + STORE_TIMEOUT_MS * 2 + EXCHANGE_TIMEOUT_MS * 2,
  );
});
