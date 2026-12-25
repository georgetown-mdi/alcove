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
// for a second build: once `deployAnotherBuild` runs, the host has none of the
// asset files the open pages came from.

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

  function deployAnotherBuild(): void {
    const body = readFileSync(join(hostedOutput, "index.html"), "utf8");
    for (const path of builtAssets)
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
    "completes an exchange with the files it stored",
    async () => {
      const inviter = await newPage({
        permissions: ["clipboard-read", "clipboard-write"],
      });
      const acceptor = await newPage();
      const invitation = await createInvitation(inviter, host.origin, broker);
      await acceptInvitation(acceptor, invitation);
      for (const party of [inviter, acceptor]) await untilBuildStored(party);

      deployAnotherBuild();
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
