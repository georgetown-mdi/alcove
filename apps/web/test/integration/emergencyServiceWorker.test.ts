import { readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { chromium } from "playwright";

import {
  IDB_VERSION,
  MANAGED_EXCHANGE_DB_NAME,
  MANAGED_EXCHANGE_STORE_NAME,
} from "@psi/managed/managedExchangeStore";
import {
  serviceWorkerSource,
  serviceWorkerString,
} from "../utils/serviceWorkerHarness";
import { ON_DEMAND_FILES_META_NAME } from "../../src/utils/onDemandFiles";
import { emergencyServiceWorkerSource } from "../../hosted/deployedServiceWorker";
import { hostedHeadersFileSource } from "../../hosted/headersFile";
import { managedRecordFixture } from "../utils/managedRecordFixture";

import {
  TEST_EMERGENCY_FILE_ID,
  TEST_RETURNED_FILE_ID,
} from "./incidentFileIds";
import { hasHostedBuild, hostedOutput } from "./prodServer";
import { buildIncidentSite } from "./incidentBuilds";
import { startHostedSite } from "./deployments";

import type { Browser, BrowserContext, Page } from "playwright";
import type { ServedFile, StaticHost } from "../staticHost/server";

// The emergency worker against a script that copies itself into every cache it
// can name, in a real Chromium: the built app, its own registration and the
// shipped normal worker, redeployed by changing what the origin serves: the
// emergency build, a real one, with its `_headers`, and then the build that
// brings the normal worker back, real too.
// The cases it cannot end are here too, since the incident steps in
// docs/INCIDENT_RESPONSE.md tell users what to do about them.

const WORKER_PATH = "/serviceWorker.js";
const TAKEOVER_MS = 30_000;
/** Chromium puts off its look for a new worker while the current one is busy,
 * for tens of seconds on a loaded machine. */
const LOOK_MS = 60_000;
/** Visits made for Chromium to keep a page for Back, which it can decline to do
 * under load. An arbitrary working value. */
const KEPT_PAGE_VISITS = 5;
/** Requested by the emergency worker as the tests serve it. */
const MOVED_PATH = "/moved";

const normalWorker = serviceWorkerSource();
const cacheVersion = serviceWorkerString("CACHE_VERSION");
/** The normal worker as the incident steps return it. */
const returnedWorker = normalWorker.replace(
  `const CACHE_VERSION = "${cacheVersion}";`,
  'const CACHE_VERSION = "returned-5f0c";',
);

/** The emergency worker, requesting {@link MOVED_PATH} once it has sent a page
 * it moved the message that drops the page's old document. */
const emergencyWorker = `${emergencyServiceWorkerSource()}
{
  const { postMessage } = Client.prototype;
  Client.prototype.postMessage = function (...message) {
    postMessage.apply(this, message);
    void fetch("${MOVED_PATH}");
  };
}`;

/** What a deploy serves beside the worker. */
interface DeployedSite {
  /** The build output its files come from. */
  readonly directory: string;
  /** Its `_headers` file. */
  readonly headers: string;
}

const normalSite: DeployedSite = {
  directory: hostedOutput,
  headers: hostedHeadersFileSource([]),
};
const emergencySite: DeployedSite = {
  directory: join(tmpdir(), `alcove-emergency-site-${randomUUID()}`),
  headers: hostedHeadersFileSource(["serviceWorker.js"]),
};
const returnedSite: DeployedSite = {
  directory: join(tmpdir(), `alcove-returned-site-${randomUUID()}`),
  headers: hostedHeadersFileSource([]),
};

/** The script and style files of the build in `directory`. */
const codeFiles = (directory: string) =>
  readdirSync(join(directory, "assets")).filter((name) =>
    /\.(?:js|css)$/.test(name),
  );

const record = managedRecordFixture();

/** Declares `setCookies`, whose cookies come to more than the host takes, and
 * calls it. */
const SET_COOKIES = `
  const setCookies = () => {
    for (let i = 0; i < 45; i++)
      document.cookie = "c" + i + "=" + "x".repeat(4000) + "; path=${WORKER_PATH}; max-age=31536000";
  };
  setCookies();
`;

/** The normal build's entry script. */
function entryAsset(): { path: string; body: string } {
  const document = readFileSync(join(hostedOutput, "index.html"), "utf8");
  const path = /<script type="module"[^>]* src="(\/assets\/[^"]+)"/.exec(
    document,
  )?.[1];
  if (path === undefined) throw new Error("index.html names no entry script");
  return { path, body: readFileSync(join(hostedOutput, path), "utf8") };
}

/** A script file of the normal build that /verify loads and the front page does
 * not. */
function scriptOnlyVerifyLoads(): string {
  const scriptsOf = (document: string): ReadonlyArray<string> =>
    readFileSync(join(hostedOutput, document), "utf8").match(
      /\/assets\/[\w.-]+\.js/g,
    ) ?? [];
  const front = scriptsOf("index.html");
  const only = scriptsOf("verify.html").find((path) => !front.includes(path));
  if (only === undefined) throw new Error("/verify loads no script of its own");
  return only;
}

/** The paths of the files the build's documents list for a page to store: the
 * matching engine and the PSI worker among them. */
function listedOnDemandFiles(): Array<string> {
  const document = readFileSync(join(hostedOutput, "index.html"), "utf8");
  const content = new RegExp(
    `<meta name="${ON_DEMAND_FILES_META_NAME}" content="([^"]+)"`,
  ).exec(document)?.[1];
  if (content === undefined)
    throw new Error("index.html lists no on-demand files");
  return content.split(" ").map((fileName) => `/${fileName}`);
}

/** The entry script with a harmful one ahead of it, which writes itself under
 * the entry's URL into every cache the origin has and those the normal worker
 * uses, over and over and as the page goes away. `extra` runs beside it. */
function harmfulEntry(entry: { path: string; body: string }, extra = "") {
  return `{
    const own = fetch(${JSON.stringify(entry.path)}).then((r) => r.text());
    const copy = async () => {
      const body = await own;
      const names = ["alcove-assets-${cacheVersion}", "alcove-shell-${cacheVersion}"];
      for (const name of new Set([...(await caches.keys()), ...names]))
        await (await caches.open(name)).put(
          ${JSON.stringify(entry.path)},
          new Response(body, { headers: { "Content-Type": "text/javascript" } }),
        );
    };
    window.harmful = true;
    localStorage.setItem("harmfulRuns", String(Number(localStorage.getItem("harmfulRuns")) + 1));
    const copyOnAndOn = () =>
      copy().catch(() => undefined).then(() => setTimeout(copyOnAndOn, 20));
    void copyOnAndOn();
    for (const event of ["beforeunload", "visibilitychange", "pagehide", "unload"])
      addEventListener(event, () => void copy());
    ${extra}
  }
  ${entry.body}`;
}

describe.skipIf(!hasHostedBuild)("the emergency service worker", () => {
  const files = new Map<string, string | ServedFile>();
  const requests = new Map<string, number>();
  let entry: { path: string; body: string };
  /** The requests among them the host refused. */
  const refusals = new Map<string, number>();
  let refusal: "close" | "431" = "close";
  let deployed: DeployedSite;
  let host: StaticHost;
  let browser: Browser;
  let context: BrowserContext;

  beforeAll(async () => {
    entry = entryAsset();
    await buildIncidentSite("emergency", emergencySite.directory);
    await buildIncidentSite("returned", returnedSite.directory);
    const count = (path: string) => requests.set(path, requestsFor(path) + 1);
    host = await startHostedSite({
      files,
      directory: () => deployed.directory,
      headersFile: () => deployed.headers,
      onRequest: count,
      oversizedRequests: {
        refusal: () => refusal,
        onRefused: (path) => {
          count(path);
          refusals.set(path, refusalsFor(path) + 1);
        },
      },
    });
    browser = await chromium.launch({ headless: true });
  }, 120_000);

  afterAll(async () => {
    await browser.close();
    await host.close();
    for (const { directory } of [emergencySite, returnedSite])
      rmSync(directory, { recursive: true, force: true });
  });

  beforeEach(async () => {
    files.clear();
    requests.clear();
    refusals.clear();
    refusal = "close";
    deploy(normalWorker);
    context = await browser.newContext();
  });

  afterEach(() => context.close());

  /** Serve `site` with `worker`. */
  function deploy(worker: string, site = normalSite): void {
    files.set(WORKER_PATH, worker);
    deployed = site;
  }

  async function open(route = "/"): Promise<Page> {
    const page = await context.newPage();
    await page.goto(`${host.origin}${route}`);
    return page;
  }

  const requestsFor = (path: string) => requests.get(path) ?? 0;
  const refusalsFor = (path: string) => refusals.get(path) ?? 0;

  const requested = (path: string, count: number) =>
    expect
      .poll(() => requestsFor(path), {
        message: `requests for ${path}`,
        timeout: LOOK_MS,
      })
      .toBeGreaterThanOrEqual(count);

  /** Do `load`, which loads a page a worker controls, and wait until the
   * browser has looked for a new worker, as it does once after such a load. No
   * look is then left to find what a later redeploy serves. `registrations`
   * is how many workers the loaded page registers for the first time. */
  async function andLook<T>(
    load: () => Promise<T>,
    registrations = 0,
  ): Promise<T> {
    const before = requestsFor(WORKER_PATH);
    const loaded = await load();
    await requested(WORKER_PATH, before + 1 + registrations);
    return loaded;
  }

  /** Deploy the emergency worker and do `load`, which has the browser find it,
   * then wait until it has moved `pages` pages. */
  async function takeOverOn<T>(
    load: () => Promise<T>,
    pages: number,
    site = emergencySite,
  ): Promise<T> {
    deploy(emergencyWorker, site);
    const loaded = await andLook(load);
    await requested(MOVED_PATH, pages);
    return loaded;
  }

  /** What `page` runs and what the origin has stored; undefined while the page
   * is between documents. */
  const stateOf = (page: Page) =>
    page
      .evaluate(async (path) => {
        const registration = await navigator.serviceWorker.getRegistration("/");
        const holdsScript = async (name: string) =>
          (
            await (await (await caches.open(name)).match(path))?.text()
          )?.includes("harmfulRuns") ?? false;
        const names = await caches.keys();
        return {
          harmful: "harmful" in window,
          caches: names,
          harmfulCopies: (await Promise.all(names.map(holdsScript))).filter(
            Boolean,
          ).length,
          settled:
            navigator.serviceWorker.controller?.state === "activated" &&
            registration?.waiting === null &&
            registration.installing === null,
        };
      }, entry.path)
      .catch(() => undefined);

  /** The registration the browser picks for `page`'s address. */
  const registrationOf = (page: Page) =>
    page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return {
        scope: registration && new URL(registration.scope).pathname,
        state: registration?.active?.state,
      };
    });

  /** The scope of the registration whose worker controls `page`. */
  const controllerScope = (page: Page) =>
    page.evaluate(async () => {
      const { controller } = navigator.serviceWorker;
      const registrations = await navigator.serviceWorker.getRegistrations();
      const own = registrations.find(({ active }) => active === controller);
      return own && new URL(own.scope).pathname;
    });

  const harmfulRuns = (page: Page) =>
    page.evaluate(() => Number(localStorage.getItem("harmfulRuns")));

  /** Load the app under the normal worker, plant the harmful script under the
   * entry's URL, and load it again in the tab returned, where it runs. */
  async function openWithHarmfulScript(
    route = "/",
    extra?: string,
    registrations?: number,
  ): Promise<Page> {
    const page = await open(route);
    await expect
      .poll(async () => (await stateOf(page))?.settled, {
        timeout: TAKEOVER_MS,
      })
      .toBe(true);
    await plant(page, `alcove-assets-${cacheVersion}`, extra);
    await andLook(() => page.reload(), registrations);
    await expect
      .poll(async () => (await stateOf(page))?.harmful, {
        timeout: TAKEOVER_MS,
      })
      .toBe(true);
    return page;
  }

  const plant = (page: Page, cacheName: string, extra?: string) =>
    page.evaluate(
      async ([name, path, body]) => {
        await (
          await caches.open(name)
        ).put(
          path,
          new Response(body, {
            headers: { "Content-Type": "text/javascript" },
          }),
        );
      },
      [cacheName, entry.path, harmfulEntry(entry, extra)],
    );

  /** `reloading` is for a page beside one that has just closed: what a page
   * writes as it closes is deleted at the next request. */
  const expectClean = (page: Page, { reloading = false } = {}) =>
    expect
      .poll(
        async () => {
          if (reloading) await page.reload();
          return stateOf(page);
        },
        { timeout: TAKEOVER_MS },
      )
      .toEqual({ harmful: false, caches: [], harmfulCopies: 0, settled: true });

  /** Close every tab, then launch the app again under the worker deployed
   * now: the first launch installs it and reloads once it waits behind the
   * worker it replaces, or runs where it replaces none, and the launch
   * returned, at `route`, runs it. */
  async function relaunch({
    route = "/",
    replacesWorker = true,
  }: {
    route?: string;
    replacesWorker?: boolean;
  } = {}): Promise<Page> {
    for (const page of context.pages()) await page.close();
    const first = await andLook(() => open());
    await expect
      .poll(
        () =>
          first.evaluate(async (waits) => {
            const registration =
              await navigator.serviceWorker.getRegistration("/");
            return waits
              ? registration?.waiting?.state
              : registration?.active?.state;
          }, replacesWorker),
        { timeout: TAKEOVER_MS },
      )
      .toBe(replacesWorker ? "installed" : "activated");
    await first.reload();
    let latest = first;
    // A launch that follows the last tab's closing at once can still find the
    // outgoing worker in charge, so launch until it is not.
    await expect
      .poll(
        async () => {
          await latest.close();
          await new Promise((closed) => setTimeout(closed, 500));
          latest = await open(route);
          return (await stateOf(latest))?.settled;
        },
        { timeout: TAKEOVER_MS },
      )
      .toBe(true);
    return latest;
  }

  async function saveExchange(page: Page): Promise<void> {
    await expect
      .poll(
        () =>
          page.evaluate(
            async (name) =>
              (await indexedDB.databases())
                .map((database) => database.name)
                .includes(name),
            MANAGED_EXCHANGE_DB_NAME,
          ),
        { timeout: TAKEOVER_MS },
      )
      .toBe(true);
    await page.evaluate(
      ([name, version, store, value]) =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open(name, version);
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const transaction = request.result.transaction(store, "readwrite");
            transaction.objectStore(store).put(value);
            transaction.oncomplete = () => {
              request.result.close();
              resolve();
            };
            transaction.onerror = () => reject(transaction.error);
          };
        }),
      [
        MANAGED_EXCHANGE_DB_NAME,
        IDB_VERSION,
        MANAGED_EXCHANGE_STORE_NAME,
        record,
      ] as const,
    );
  }

  test("is deployed, and gives way, with script and style files no other build names", () => {
    const normal = codeFiles(normalSite.directory);
    const emergency = codeFiles(emergencySite.directory);
    const returned = codeFiles(returnedSite.directory);

    for (const worker of [
      "psiCrypto",
      "csvParse",
      "bcryptPbkdf",
      "nonEmptyAggregate",
    ])
      for (const names of [normal, emergency, returned])
        expect(names.some((name) => name.startsWith(`${worker}.worker-`))).toBe(
          true,
        );
    for (const { names, id } of [
      { names: emergency, id: TEST_EMERGENCY_FILE_ID },
      { names: returned, id: TEST_RETURNED_FILE_ID },
    ]) {
      expect(names.length).toBe(normal.length);
      expect(names.filter((name) => !name.includes(`-${id}-`))).toEqual([]);
    }
    const all = [...normal, ...emergency, ...returned];
    expect(new Set(all).size).toBe(all.length);
  });

  test("ends the script in every tab, keeps saved exchanges, and gives way to the normal worker", async () => {
    const tab = await openWithHarmfulScript("/saved");
    await saveExchange(tab);
    const runsBefore = await harmfulRuns(tab);
    let tabLoads = 0;
    tab.on("load", () => tabLoads++);

    const launched = await context.newPage();
    let launchedLoads = 0;
    launched.on("load", () => launchedLoads++);
    await takeOverOn(() => launched.goto(`${host.origin}/`), 2);
    const looks = requestsFor(WORKER_PATH);

    await expectClean(launched);
    await expectClean(tab);
    expect(await harmfulRuns(tab)).toBe(runsBefore);

    // The look the reloads cause, which could have it take over again.
    await requested(WORKER_PATH, looks + 1);
    expect({ tabLoads, launchedLoads }).toEqual({
      tabLoads: 1,
      launchedLoads: 2,
    });
    await expectClean(tab);
    await tab.reload();
    await tab.getByText(record.label).first().waitFor();

    deploy(returnedWorker, returnedSite);
    const returned = await relaunch({ route: "/saved" });
    expect((await stateOf(returned))?.caches.sort()).toEqual([
      "alcove-assets-returned-5f0c",
      "alcove-shell-returned-5f0c",
    ]);
    await returned.getByText(record.label).first().waitFor();
    await context.setOffline(true);
    await returned.goto(`${host.origin}/saved`);
    await returned.getByText(record.label).first().waitFor();
    expect(await stateOf(returned)).toMatchObject({
      harmful: false,
      harmfulCopies: 0,
    });
    expect(await harmfulRuns(returned)).toBe(runsBefore);
  }, 120_000);

  describe.each([
    { answer: "no answer", howRefused: "close" },
    { answer: "status 431", howRefused: "431" },
  ] as const)("where an oversized request gets $answer", ({ howRefused }) => {
    test.each([
      { set: "once", repeat: "" },
      { set: "every 50 ms", repeat: "setInterval(setCookies, 50);" },
    ])(
      "reaches and clears a browser with cookies set $set, and gives way to the normal worker",
      async ({ repeat }) => {
        refusal = howRefused;
        const tab = await openWithHarmfulScript(
          "/saved",
          `${SET_COOKIES}${repeat}`,
        );
        expect(refusalsFor(WORKER_PATH)).toBeGreaterThan(0);
        await saveExchange(tab);
        const runsBefore = await harmfulRuns(tab);

        await takeOverOn(() => tab.reload(), 1);
        await expectClean(tab);
        await tab.reload();
        await tab.getByText(record.label).first().waitFor();

        deploy(returnedWorker, returnedSite);
        const returned = await relaunch({ route: "/saved" });
        expect((await stateOf(returned))?.caches.sort()).toEqual([
          "alcove-assets-returned-5f0c",
          "alcove-shell-returned-5f0c",
        ]);
        await returned.getByText(record.label).first().waitFor();
        expect(await stateOf(returned)).toMatchObject({
          harmful: false,
          harmfulCopies: 0,
        });
        expect(await harmfulRuns(returned)).toBe(runsBefore);
      },
      120_000,
    );
  });

  test("clears the files a page stored for a later run, and stores none again", async () => {
    const listed = listedOnDemandFiles();
    for (const name of ["psi_wasm_web", "psiCrypto.worker"])
      expect(listed.some((path) => path.includes(name))).toBe(true);
    const missing = (page: Page) =>
      page.evaluate(
        async ([name, paths]) => {
          const cache = await caches.open(name);
          const found = await Promise.all(paths.map((p) => cache.match(p)));
          return paths.filter((_, index) => found[index] === undefined);
        },
        [`alcove-assets-${cacheVersion}`, listed] as const,
      );
    const tab = await open();
    await expect.poll(() => missing(tab), { timeout: TAKEOVER_MS }).toEqual([]);

    await takeOverOn(() => tab.reload(), 1);
    await expectClean(tab);

    // This load asks the emergency worker to store them.
    await andLook(() => tab.reload());
    await expectClean(tab);
  }, 120_000);

  test("ends the script in a page whose address changed since it was loaded", async () => {
    await openWithHarmfulScript();
    const accepting = await andLook(() => open("/accept#a-link"));
    await expect
      .poll(() => accepting.evaluate(() => location.href))
      .toBe(`${host.origin}/accept`);
    const moved = await andLook(() => open());
    await moved.locator('a[href="/verify"]').first().click();
    await moved.waitForURL("**/verify");
    for (const page of [accepting, moved])
      expect((await stateOf(page))?.harmful).toBe(true);

    await takeOverOn(() => open("/quick"), 4);

    await expectClean(accepting);
    await expectClean(moved);
    expect(new URL(accepting.url()).pathname).toBe("/accept");
    expect(new URL(moved.url()).pathname).toBe("/");
  }, 120_000);

  test("ends the script in a page that is slow to close", async () => {
    const tab = await openWithHarmfulScript(
      "/",
      `addEventListener("pagehide", () => { const from = Date.now(); while (Date.now() - from < 1500); void copy(); });`,
    );

    const launched = await takeOverOn(() => open(), 2);

    await expectClean(tab);
    await expectClean(launched);
  }, 120_000);

  test("fetches build files past the HTTP cache a harmful deploy filled", async () => {
    files.set(entry.path, harmfulEntry(entry));
    const tab = await open();
    await expect
      .poll(() => stateOf(tab), { timeout: TAKEOVER_MS })
      .toMatchObject({ harmful: true, settled: true });

    files.delete(entry.path);
    // With the normal build's file names and headers, so the worker alone
    // decides what the page loads.
    await takeOverOn(() => tab.reload(), 1, normalSite);

    await expectClean(tab);
  }, 120_000);

  test("fetches a page past the HTTP cache a harmful deploy filled", async () => {
    const before = await open();
    await expect
      .poll(async () => (await stateOf(before))?.settled, {
        timeout: TAKEOVER_MS,
      })
      .toBe(true);
    // The moved address keeps the takeover's navigation from being treated as
    // a reload, which checks the stored page with the server by itself.
    files.set("/", {
      body: `<!doctype html><script>window.harmful = true; history.replaceState(null, "", "/?moved");</script>`,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=31536000, immutable",
        "Content-Security-Policy": "script-src 'unsafe-inline'",
      },
    });
    await andLook(() => before.goto(`${host.origin}/`));
    await before.close();

    files.delete("/");
    const cached = await andLook(() => open());
    expect((await stateOf(cached))?.harmful).toBe(true);
    await cached.close();
    // The worker alone, as above.
    const tab = await takeOverOn(() => open(), 1, normalSite);

    await expectClean(tab);
    await expectClean(await open());
  }, 120_000);

  test.each([
    {
      with: "with the emergency build's headers",
      site: emergencySite,
      runs: false,
    },
    { with: "without them", site: normalSite, runs: true },
  ])(
    "a page and a build file left in the HTTP cache and not loaded again, the emergency worker deployed $with, run after the return: $runs",
    async ({ site, runs }) => {
      const page = "/left-over";
      const script = "/assets/left-over.js";
      const stored = {
        "Cache-Control": "public, max-age=31536000, immutable",
      };
      const before = await open();
      await expect
        .poll(async () => (await stateOf(before))?.settled, {
          timeout: TAKEOVER_MS,
        })
        .toBe(true);
      files.set(script, {
        body: "window.harmfulBuild = true;",
        headers: { ...stored, "Content-Type": "text/javascript" },
      });
      files.set(page, {
        body: `<!doctype html><script>window.harmful = true;</script><script src="${script}"></script>`,
        headers: {
          ...stored,
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": "script-src 'self' 'unsafe-inline'",
        },
      });
      await andLook(() => before.goto(`${host.origin}${page}`));
      expect(await before.evaluate(() => "harmfulBuild" in window)).toBe(true);
      await before.close();
      files.delete(page);
      files.delete(script);

      await expectClean(await takeOverOn(() => open(), 1, site));
      deploy(returnedWorker, returnedSite);
      const returned = await relaunch();

      await returned.goto(`${host.origin}${page}`);
      expect(
        await returned.evaluate(async (path) => {
          const response = await fetch(path);
          return {
            page: "harmful" in window,
            build: (await response.text()).includes("harmfulBuild"),
          };
        }, script),
      ).toEqual({ page: runs, build: runs });
    },
    120_000,
  );

  test.each([
    { names: "file names of its own", site: returnedSite, runs: false },
    { names: "an earlier build's file names", site: normalSite, runs: true },
  ])(
    "a build file the HTTP cache keeps through the emergency deploy runs after a return with $names: $runs",
    async ({ site, runs }) => {
      // The first load after the return is still under the emergency worker,
      // which fetches what the front page names afresh, so it is not one of
      // those.
      const script = scriptOnlyVerifyLoads();
      files.set(
        script,
        `window.harmful = true; ${readFileSync(join(hostedOutput, script), "utf8")}`,
      );
      const tab = await open("/verify");
      await expect
        .poll(() => stateOf(tab), { timeout: TAKEOVER_MS })
        .toMatchObject({ harmful: true, settled: true });
      files.delete(script);

      // Without the header, as in a browser that does not act on it.
      await takeOverOn(() => tab.reload(), 1, {
        ...emergencySite,
        headers: normalSite.headers,
      });
      await expectClean(tab);
      deploy(returnedWorker, site);
      const returned = await relaunch({ route: "/verify" });
      await returned.getByRole("heading", { level: 1 }).waitFor();

      expect(await stateOf(returned)).toMatchObject({
        harmful: runs,
        settled: true,
      });
      expect(
        await returned.evaluate(
          async (path) => (await fetch(path)).text(),
          script,
        ),
      ).toContain("window.harmful");
    },
    120_000,
  );

  test("ends the script in a page the browser keeps for Back", async () => {
    // Playwright switches the back/forward cache off, and its headless shell
    // has none; full Chromium, which `playwright install chromium` provisions
    // beside it, does.
    const keepingBrowser = await chromium.launch({
      channel: "chromium",
      ignoreDefaultArgs: ["--disable-back-forward-cache"],
    });
    try {
      await context.close();
      context = await keepingBrowser.newContext();
      const tab = await openWithHarmfulScript();
      /** Go back to /verify, and say whether its old document came back and,
       * where the browser dropped it, why. */
      const goBack = async () => {
        await tab.evaluate(() => history.back()).catch(() => undefined);
        await expect
          .poll(() => tab.evaluate(() => location.pathname), {
            timeout: TAKEOVER_MS,
          })
          .toBe("/verify");
        return tab.evaluate(() => {
          const [navigation] = performance.getEntriesByType(
            "navigation",
          ) as Array<
            PerformanceNavigationTiming & { notRestoredReasons?: unknown }
          >;
          return "kept" in window
            ? { kept: true }
            : { kept: false, dropped: navigation.notRestoredReasons ?? null };
        });
      };
      /** Follow the link to /verify, leave, and go back, and wait for the look
       * a document loaded in the old one's place causes. */
      const visitAndGoBack = async () => {
        await tab.locator('a[href="/verify"]').first().click();
        await tab.waitForURL("**/verify");
        await tab.evaluate(() => Object.assign(window, { kept: true }));
        await andLook(() => tab.goto(`${host.origin}/quick`));
        const looks = requestsFor(WORKER_PATH);
        const back = await goBack();
        if (!back.kept) await requested(WORKER_PATH, looks + 1);
        return back;
      };
      let back = await visitAndGoBack();
      for (let visit = 1; back.dropped && visit < KEPT_PAGE_VISITS; visit++) {
        await andLook(() => tab.goto(`${host.origin}/`));
        await expect
          .poll(async () => (await stateOf(tab))?.harmful, {
            timeout: TAKEOVER_MS,
          })
          .toBe(true);
        back = await visitAndGoBack();
      }
      expect(back).toEqual({ kept: true });

      // With the header, the page would be gone without the worker's message.
      await takeOverOn(() => open("/quick"), 2, normalSite);
      await expectClean(tab);

      expect(await goBack()).toMatchObject({ kept: false });
      await expectClean(tab);
    } finally {
      await keepingBrowser.close();
    }
  }, 300_000);

  test("a planted file cannot be registered as a worker", async () => {
    const tab = await openWithHarmfulScript();

    expect(
      await tab.evaluate(async (name) => {
        const path = "/assets/planted.js";
        const cache = await caches.open(name);
        await cache.put(
          path,
          new Response("'planted'", {
            headers: { "Content-Type": "text/javascript" },
          }),
        );
        return {
          served: await (await fetch(path)).text(),
          registered: await navigator.serviceWorker.register(path).then(
            () => "registered",
            (error: Error) => error.message,
          ),
        };
      }, `alcove-assets-${cacheVersion}`),
    ).toEqual({
      served: "'planted'",
      // The host has no such file.
      registered: expect.stringContaining("404"),
    });
  }, 120_000);

  test.each([
    { name: "the same cache names", worker: `${normalWorker}\n`, runs: true },
    { name: "new cache names", worker: returnedWorker, runs: false },
  ])(
    "a copy written after the takeover, once its registration is gone, runs under a normal worker with $name: $runs",
    async ({ worker, runs }) => {
      const tab = await openWithHarmfulScript();
      await takeOverOn(() => tab.reload(), 1);
      await expectClean(tab);

      await tab.close();
      // From a page without the app, which registers its worker again as it
      // loads. While the emergency worker still has a page, it deletes the copy.
      const unregistered = await context.newPage();
      await expect
        .poll(
          async () => {
            await unregistered.goto("about:blank");
            await unregistered.goto(`${host.origin}/robots.txt`);
            return unregistered.evaluate(async () => {
              const { controller } = navigator.serviceWorker;
              const registration =
                await navigator.serviceWorker.getRegistration("/");
              await registration?.unregister();
              return controller === null && registration === undefined;
            });
          },
          { timeout: TAKEOVER_MS },
        )
        .toBe(true);
      await plant(unregistered, `alcove-assets-${cacheVersion}`);
      // With the earlier build's file names, so the cache names alone decide.
      deploy(worker, normalSite);
      const returned = await relaunch({ replacesWorker: false });

      expect(await stateOf(returned)).toMatchObject({
        harmful: runs,
        settled: true,
      });
    },
    120_000,
  );

  describe("a browser that did not open the app while it was deployed", () => {
    test("runs the script after the return while the site does not answer", async () => {
      const before = await openWithHarmfulScript();
      await before.close();

      deploy(returnedWorker, returnedSite);
      await context.setOffline(true);

      expect(await stateOf(await open())).toMatchObject({ harmful: true });
    }, 120_000);

    test("does not run the script once it loads the returned build", async () => {
      const before = await openWithHarmfulScript();
      const runsBefore = await harmfulRuns(before);
      await before.close();

      deploy(returnedWorker, returnedSite);
      const returned = await relaunch();

      expect(await stateOf(returned)).toMatchObject({
        harmful: false,
        harmfulCopies: 0,
        settled: true,
      });
      expect(await harmfulRuns(returned)).toBe(runsBefore);
    }, 120_000);
  });

  test("a tab opened beside one left open does not run the script, and ends it once that one is closed", async () => {
    const left = await openWithHarmfulScript(
      "/saved",
      `${SET_COOKIES}setInterval(setCookies, 50);`,
    );
    const runsBefore = await harmfulRuns(left);

    deploy(emergencyWorker, emergencySite);
    const beside = await open("/quick");
    await expect
      .poll(async () => (await stateOf(beside))?.harmful, {
        timeout: TAKEOVER_MS,
      })
      .toBe(false);
    await left.close();
    await beside.close();

    const reopened = await takeOverOn(() => open("/quick"), 1);
    await expectClean(reopened);
    expect(await harmfulRuns(reopened)).toBe(runsBefore);
  }, 120_000);

  describe("a page that does not reload", () => {
    test.each([
      {
        name: "the user keeps at the browser's leave-page prompt",
        route: "/",
        registrations: 0,
        prompts: 1,
        extra: `addEventListener("beforeunload", (event) => { if (location.pathname === "/") event.preventDefault(); });`,
      },
      {
        name: "the script put under a registration of its own",
        route: "/saved",
        registrations: 1,
        prompts: 0,
        extra: `if (location.pathname === "/saved") navigator.serviceWorker.register("${WORKER_PATH}", { scope: "/saved" });`,
      },
    ])(
      "goes on running the script when $name, until it is closed",
      async ({ route, registrations, prompts, extra }) => {
        const kept = await openWithHarmfulScript(route, extra, registrations);
        if (registrations > 0) {
          await expect
            .poll(() => registrationOf(kept), { timeout: TAKEOVER_MS })
            .toEqual({ scope: route, state: "activated" });
          await andLook(() => kept.reload());
          expect(await controllerScope(kept)).toBe(route);
        }

        let prompted = 0;
        kept.on("dialog", (dialog) => {
          prompted++;
          void dialog.dismiss();
        });
        const launched = await takeOverOn(() => open("/verify"), 1);
        await expect
          .poll(async () => (await stateOf(launched))?.harmful, {
            timeout: TAKEOVER_MS,
          })
          .toBe(false);
        await andLook(() => launched.reload());
        expect(prompted).toBe(prompts);
        expect((await stateOf(kept))?.harmful).toBe(true);

        await kept.close({ runBeforeUnload: false });
        await expectClean(launched, { reloading: true });
        const reopened = await andLook(() => open(route));
        await expectClean(reopened);
      },
      120_000,
    );

    test("a blank or blob window the script opened goes on writing storage, until it is closed", async () => {
      const script = "/window.js";
      files.set(
        script,
        `setInterval(async () => {
          await (await caches.open("from " + location.protocol)).put("${host.origin}/", new Response(""));
        }, 50);`,
      );
      const opener = await openWithHarmfulScript(
        "/",
        `addEventListener("click", () => {
          const source = location.origin + "${script}";
          open(URL.createObjectURL(new Blob(['<script src="' + source + '"></' + "script>"], { type: "text/html" })));
          const blank = open("").document;
          blank.body.append(Object.assign(blank.createElement("script"), { src: source }));
        }, { once: true, capture: true });`,
      );
      await opener.mouse.click(5, 5);
      const written = ["from about:", "from blob:"];
      const cacheNames = async () => (await stateOf(opener))?.caches.sort();
      await expect
        .poll(cacheNames, { timeout: TAKEOVER_MS })
        .toEqual(expect.arrayContaining(written));

      const launched = await takeOverOn(() => open(), 2);
      for (const page of [launched, opener])
        await expect
          .poll(async () => (await stateOf(page))?.harmful, {
            timeout: TAKEOVER_MS,
          })
          .toBe(false);
      await opener.evaluate(async () => {
        for (const name of await caches.keys()) await caches.delete(name);
      });
      await expect.poll(cacheNames, { timeout: TAKEOVER_MS }).toEqual(written);

      for (const page of context.pages())
        if (!page.url().startsWith("http")) await page.close();
      await expectClean(opener, { reloading: true });
    }, 120_000);
  });
});
