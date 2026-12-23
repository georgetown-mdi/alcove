import { createServer } from "node:http";

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { chromium } from "playwright";

import {
  serviceWorkerSource,
  serviceWorkerString,
} from "../utils/serviceWorkerHarness";
import { HASHED_ASSET_CACHE_CONTROL } from "../../hosted/headersFile";
import { serviceWorkerForDeployment } from "../../hosted/serviceWorkerDeployment";

import type { Browser, BrowserContext, Page } from "playwright";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

// What a redeploy does to the files the previous deployment's worker stored,
// in a real Chromium against an origin a test can redeploy: the worker is the
// shipped one, named per deployment as the hosted build names it. The origin
// answers as the static host does: `/assets/` files are immutable, and a file
// the deployment no longer has gets the root document with status 200.

/** An asset every deployment serves unchanged, under one URL. */
const SHARED_ASSET = "/assets/shared-AAAA1111.js";
const SHARED_BODY = "export const from = 'server';";

/** A chunk only `deployment` serves, linked but never loaded by its page. */
const lazyAsset = (deployment: string) => `/assets/lazy-${deployment}.js`;

const cachesOf = (deployment: string) => [
  `alcove-assets-${deployment}`,
  `alcove-shell-${deployment}`,
];

const appDocument = (deployment: string) => `<!doctype html>
<html><head>
<link rel="modulepreload" href="${SHARED_ASSET}">
<meta name="deployment" content="${deployment}">
<!-- "${lazyAsset(deployment)}" -->
</head><body>
<script>navigator.serviceWorker.register("/serviceWorker.js", { updateViaCache: "none" });</script>
</body></html>`;

describe("a redeploy and the files the previous deployment stored", () => {
  let server: Server;
  let origin: string;
  let browser: Browser;
  let context: BrowserContext;
  let deployment = "one";

  beforeAll(async () => {
    const worker = serviceWorkerSource();
    server = createServer((request, response) => {
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      const respond = (type: string, cacheControl: string, body: string) => {
        response.writeHead(200, {
          "Content-Type": type,
          "Cache-Control": cacheControl,
        });
        response.end(body);
      };
      if (path === "/serviceWorker.js")
        respond(
          "text/javascript",
          "no-store",
          serviceWorkerForDeployment(worker, deployment),
        );
      else if (path === SHARED_ASSET)
        respond("text/javascript", HASHED_ASSET_CACHE_CONTROL, SHARED_BODY);
      else if (path === lazyAsset(deployment))
        respond(
          "text/javascript",
          HASHED_ASSET_CACHE_CONTROL,
          `export const from = "${deployment}";`,
        );
      else respond("text/html", "no-store", appDocument(deployment));
    });
    await new Promise<void>((listening) =>
      server.listen(0, "127.0.0.1", listening),
    );
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await chromium.launch({ headless: true });
  }, 120_000);

  afterAll(async () => {
    await browser.close();
    await new Promise<void>((closed) => server.close(() => closed()));
  });

  beforeEach(async () => {
    deployment = "one";
    context = await browser.newContext();
  });

  afterEach(() => context.close());

  const cacheNames = (page: Page) =>
    page.evaluate(async () => (await caches.keys()).sort());

  /** Open the app in a tab and wait until a worker controls it. */
  async function openApp(): Promise<Page> {
    const page = await context.newPage();
    await page.goto(`${origin}/`);
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (navigator.serviceWorker.controller !== null) return;
      await new Promise((claimed) =>
        navigator.serviceWorker.addEventListener("controllerchange", claimed, {
          once: true,
        }),
      );
    });
    return page;
  }

  /** Redeploy as "two" and wait until its worker is installed and waiting
   * behind `page`, which stays on "one". */
  async function redeployBehind(page: Page): Promise<void> {
    deployment = "two";
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      await registration?.update();
    });
    await expect
      .poll(() =>
        page.evaluate(
          async () =>
            (await navigator.serviceWorker.getRegistration())?.waiting !== null,
        ),
      )
      .toBe(true);
  }

  /** Have the waiting worker take over from `page`, as the app applying an
   * update does. */
  async function takeOver(page: Page): Promise<void> {
    await page.evaluate(async (message) => {
      const registration = await navigator.serviceWorker.getRegistration();
      const taken = new Promise((changed) =>
        navigator.serviceWorker.addEventListener("controllerchange", changed, {
          once: true,
        }),
      );
      registration?.waiting?.postMessage(message);
      await taken;
    }, serviceWorkerString("SKIP_WAITING_MESSAGE"));
  }

  /** What `path` exports as `from` when `page` imports it, or undefined where
   * the import fails. Evaluated as text, since vitest rewrites an `import()`
   * in this file into a call the browser does not have. */
  const importFrom = (page: Page, path: string): Promise<string | undefined> =>
    page.evaluate(
      `import(${JSON.stringify(path)}).then((module) => module.from, () => undefined)`,
    );

  it("keeps them while its worker waits, and deletes them and anything planted beside them at the next launch", async () => {
    const page = await openApp();
    await page.evaluate(
      async ([name, path]) => {
        const cache = await caches.open(name);
        await cache.put(
          path,
          new Response("export const from = 'planted';", {
            headers: { "Content-Type": "text/javascript" },
          }),
        );
      },
      [cachesOf("one")[0], SHARED_ASSET],
    );
    expect(
      await page.evaluate(
        async (path) => (await fetch(path)).text(),
        SHARED_ASSET,
      ),
    ).toContain("planted");

    await redeployBehind(page);

    expect(await cacheNames(page)).toEqual(
      [...cachesOf("one"), ...cachesOf("two")].sort(),
    );
    expect(await importFrom(page, lazyAsset("one"))).toBe("one");

    await page.close();
    const relaunched = await openApp();
    await expect
      .poll(() => cacheNames(relaunched), { timeout: 10_000 })
      .toEqual(cachesOf("two"));
    await relaunched.reload();

    expect(await importFrom(relaunched, SHARED_ASSET)).toBe("server");
    expect(
      await relaunched.evaluate(
        async (name) =>
          (await (await caches.open(name)).keys())
            .map((request) => new URL(request.url).pathname)
            .sort(),
        cachesOf("two")[0],
      ),
    ).toEqual([lazyAsset("two"), SHARED_ASSET]);
  }, 60_000);

  describe("when another tab takes the update", () => {
    let open: Page;
    beforeEach(async () => {
      open = await openApp();
      const applying = await openApp();
      await redeployBehind(applying);
      await takeOver(applying);
      await expect
        .poll(() => cacheNames(open), { timeout: 10_000 })
        .toEqual(cachesOf("two"));
    });

    const openPageDeployment = () =>
      open.locator('meta[name="deployment"]').getAttribute("content");

    it("leaves a page of the old build running, its unloaded code coming from the browser's HTTP cache", async () => {
      expect(await openPageDeployment()).toBe("one");
      expect(await importFrom(open, lazyAsset("one"))).toBe("one");
    }, 60_000);

    it("fails that page's load of code the HTTP cache has dropped, until it is reloaded", async () => {
      const devtools = await context.newCDPSession(open);
      await devtools.send("Network.clearBrowserCache");

      expect(await importFrom(open, lazyAsset("one"))).toBeUndefined();
      expect(await openPageDeployment()).toBe("one");

      await open.reload();
      expect(await openPageDeployment()).toBe("two");
      expect(await importFrom(open, lazyAsset("two"))).toBe("two");
    }, 60_000);
  });
});
