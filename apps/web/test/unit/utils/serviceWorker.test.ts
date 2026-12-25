import { beforeEach, describe, expect, test } from "vitest";

import { OWN_ORIGIN_PROBE_PATH } from "@utils/networkStatus";
import { securityResponseHeaders } from "@alcove/page-serving/securityHeaders";

import {
  HARNESS_ORIGIN,
  createServiceWorkerHarness,
  navigationRequest,
  serviceWorkerConstant,
  serviceWorkerStringArray,
  settleBackgroundWork,
  subresourceRequest,
} from "../../utils/serviceWorkerHarness";

import type { ServiceWorkerHarness } from "../../utils/serviceWorkerHarness";

// The shipped app-shell worker (apps/web/public/serviceWorker.js), driven
// through a fabricated service-worker global scope so the real install,
// activate, message, and fetch handlers run. None of this needs a browser;
// what Chromium does own -- that an offline shell renders the list from the
// local store -- is test/browser/offlineShell.test.ts.

const SHELL_CACHE = "alcove-shell-v2";
const ASSET_CACHE = "alcove-assets-v2";

/** The app document as the server renders it: the asset graph the worker reads at
 * install is discovered from these references. */
function shellDocument(assets: Array<string> = ["/assets/index-AAAA1111.js"]) {
  const links = assets
    .map((asset) => `<link rel="modulepreload" href="${asset}"/>`)
    .join("");
  return `<!DOCTYPE html><html><head>${links}</head><body>Alcove</body></html>`;
}

function html(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

function javascript(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/javascript" },
  });
}

/** The content type a host serves each extension of the cached set with. */
const CONTENT_TYPE_BY_EXTENSION: Partial<Record<string, string>> = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  webmanifest: "application/manifest+json",
  ico: "image/vnd.microsoft.icon",
  png: "image/png",
};

/** `body` served as the file at `path` is, typed by its extension. */
function servedFile(path: string, body: string): Response {
  const extension = path.slice(path.lastIndexOf(".") + 1);
  const contentType = CONTENT_TYPE_BY_EXTENSION[extension];
  if (contentType === undefined)
    throw new Error(`no content type for the fixture path ${path}`);
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": contentType },
  });
}

/** A harness whose origin serves the shell, the static assets the worker
 * precaches, and one build asset. */
function servedHarness(assets: Array<string> = ["/assets/index-AAAA1111.js"]) {
  const harness = createServiceWorkerHarness();
  harness.network.route("/", () => html(shellDocument(assets)));
  for (const path of serviceWorkerStringArray("STATIC_ASSETS"))
    harness.network.route(path, () => servedFile(path, "icon"));
  for (const asset of assets)
    harness.network.route(asset, () => servedFile(asset, `// ${asset}`));
  return harness;
}

/** The document the worker would serve a navigation with no network: what is in
 * the shell cache, read the only way the worker exposes it. */
async function cachedShell(harness: ServiceWorkerHarness): Promise<Response> {
  harness.network.goOffline();
  const response = await harness.handleFetch(navigationRequest("/"));
  harness.network.goOnline();
  if (response === undefined)
    throw new Error("the worker did not answer the navigation");
  return response;
}

describe("install", () => {
  let harness: ServiceWorkerHarness;
  beforeEach(() => {
    harness = servedHarness([
      "/assets/index-AAAA1111.js",
      "/assets/app-BB22.css",
    ]);
  });

  test("caches the shell document, the static assets, and the shell's asset graph", async () => {
    await harness.install();

    expect(harness.cachedUrls(SHELL_CACHE).sort()).toEqual(
      ["/", ...serviceWorkerStringArray("STATIC_ASSETS")]
        .map((path) => `${HARNESS_ORIGIN}${path}`)
        .sort(),
    );
    // The precache runs concurrently, so the order entries land in is not fixed.
    expect(harness.cachedUrls(ASSET_CACHE).sort()).toEqual([
      `${HARNESS_ORIGIN}/assets/app-BB22.css`,
      `${HARNESS_ORIGIN}/assets/index-AAAA1111.js`,
    ]);
  });

  test("does not skip waiting, so a new worker cannot swap code under a running page", async () => {
    await harness.install();

    expect(harness.skipWaitingCalls).toBe(0);
  });

  test("still installs when the origin is unreachable", async () => {
    harness.network.goOffline();

    await expect(harness.install()).resolves.toBeUndefined();
    expect(harness.cachedUrls(SHELL_CACHE)).toEqual([]);
  });

  test("skips an asset that fails rather than discarding the whole precache", async () => {
    const partial = createServiceWorkerHarness();
    partial.network.route("/", () =>
      html(shellDocument(["/assets/present-1111.js", "/assets/gone-2222.js"])),
    );
    partial.network.route("/assets/present-1111.js", () => javascript("ok"));

    await partial.install();

    expect(partial.cachedUrls(ASSET_CACHE)).toEqual([
      `${HARNESS_ORIGIN}/assets/present-1111.js`,
    ]);
  });
});

describe("activate", () => {
  test("discards every cache outside the current scheme and claims open clients", async () => {
    const harness = servedHarness();
    await harness.seedCache("alcove-shell-v0");
    await harness.seedCache("alcove-assets-v0");
    await harness.seedCache("something-else");
    await harness.install();

    await harness.activate();

    expect(harness.cacheNames().sort()).toEqual([ASSET_CACHE, SHELL_CACHE]);
    expect(harness.clientsClaimed).toBe(1);
  });
});

describe("the skip-waiting message", () => {
  test("makes a waiting worker take over", async () => {
    const harness = servedHarness();

    await harness.postMessage("alcove-skip-waiting");

    expect(harness.skipWaitingCalls).toBe(1);
  });

  test("ignores any other message", async () => {
    const harness = servedHarness();

    await harness.postMessage({ type: "alcove-skip-waiting" });
    await harness.postMessage("something-else");

    expect(harness.skipWaitingCalls).toBe(0);
  });
});

describe("the warm-routes message", () => {
  /** A harness serving the shell plus a distinct code chunk per route, so what
   * each route contributes to the asset cache is identifiable. */
  function routedHarness() {
    const harness = servedHarness();
    for (const route of serviceWorkerStringArray("SHELL_ROUTES")) {
      const asset = `/assets/route${route.replaceAll("/", "-")}-1234.js`;
      harness.network.route(route, () =>
        html(`<html><head><script src="${asset}"></script></head></html>`),
      );
      harness.network.route(asset, () => javascript(`// ${route}`));
    }
    return harness;
  }

  test("caches the code behind every route, not just the shell's", async () => {
    const harness = routedHarness();
    await harness.install();
    await harness.activate();

    await harness.postMessage("alcove-warm-routes");

    for (const route of serviceWorkerStringArray("SHELL_ROUTES"))
      expect(harness.cachedUrls(ASSET_CACHE)).toContain(
        `${HARNESS_ORIGIN}/assets/route${route.replaceAll("/", "-")}-1234.js`,
      );
  });

  test("stores no document but the origin root's", async () => {
    const harness = routedHarness();
    await harness.install();
    await harness.activate();

    await harness.postMessage("alcove-warm-routes");

    expect(harness.cachedUrls(SHELL_CACHE)).not.toContain(
      `${HARNESS_ORIGIN}/saved`,
    );
  });

  test("re-fetches no asset it already holds", async () => {
    const harness = routedHarness();
    await harness.install();
    await harness.activate();
    await harness.postMessage("alcove-warm-routes");
    const assetRequests = () =>
      harness.network.requested.filter((path) => path.startsWith("/assets/"))
        .length;
    const before = assetRequests();

    await harness.postMessage("alcove-warm-routes");

    expect(assetRequests()).toBe(before);
  });

  test("stops rather than working through the list with no network", async () => {
    const harness = routedHarness();
    await harness.install();
    await harness.activate();
    harness.network.goOffline();
    const before = harness.network.requested.length;

    await harness.postMessage("alcove-warm-routes");

    expect(harness.network.requested.length).toBe(before + 1);
  });
});

describe("the store-files message", () => {
  const cap = serviceWorkerConstant("MAX_ASSET_ENTRIES");
  const ENGINE = "/assets/engine-HHHH8888.js";
  const WORKER = "/assets/psi.worker-JJJJ9999.js";
  const storeFiles = { type: "alcove-store-files", paths: [ENGINE, WORKER] };

  async function runningHarness() {
    const harness = servedHarness();
    for (const path of [ENGINE, WORKER])
      harness.network.route(path, () => javascript(`// ${path}`));
    await harness.install();
    await harness.activate();
    return harness;
  }

  const requestsFor = (harness: ServiceWorkerHarness, path: string) =>
    harness.network.requested.filter((requested) => requested === path).length;

  test("stores the files, which then load though the host has dropped them", async () => {
    const harness = await runningHarness();

    await harness.postMessage(storeFiles);
    for (const path of [ENGINE, WORKER])
      harness.network.route(path, () => html(shellDocument()));

    for (const path of [ENGINE, WORKER]) {
      const response = await harness.handleFetch(subresourceRequest(path));
      expect(await response?.text()).toBe(`// ${path}`);
      expect(requestsFor(harness, path)).toBe(1);
    }
  });

  test("asks for them past the HTTP cache, which a route warm does not", async () => {
    const harness = await runningHarness();
    const routeChunk = "/assets/saved-KKKK0000.js";
    harness.network.route("/saved", () =>
      html(`<link rel="modulepreload" href="${routeChunk}">`),
    );
    harness.network.route(routeChunk, () => javascript("// the route's code"));

    await harness.postMessage(storeFiles);
    await harness.postMessage("alcove-warm-routes");

    for (const path of [ENGINE, WORKER])
      expect(harness.network.cacheModesFor(path)).toEqual(["no-store"]);
    expect(harness.network.cacheModesFor(routeChunk)).toEqual([undefined]);
  });

  test("keeps a file stored several deployments ago ahead of the trim", async () => {
    const harness = await runningHarness();
    await harness.postMessage(storeFiles);
    const later = Array.from(
      { length: cap - 2 },
      (_, index) => `/assets/later-${String(index)}.js`,
    );
    for (const path of later)
      harness.network.route(path, () => javascript(`// ${path}`));
    for (const path of later.slice(0, cap / 2))
      await harness.handleFetch(subresourceRequest(path));

    await harness.postMessage(storeFiles);
    for (const path of later.slice(cap / 2))
      await harness.handleFetch(subresourceRequest(path));
    await harness.handleFetch(subresourceRequest("/assets/index-AAAA1111.js"));

    const cached = harness.cachedUrls(ASSET_CACHE);
    expect(cached.length).toBe(cap);
    for (const path of [ENGINE, WORKER]) {
      expect(cached).toContain(`${HARNESS_ORIGIN}${path}`);
      expect(requestsFor(harness, path)).toBe(1);
    }
  });

  test("stores no document the host answers for a file it has dropped", async () => {
    const harness = await runningHarness();
    harness.network.route(ENGINE, () => html(shellDocument()));

    await harness.postMessage(storeFiles);

    const cached = harness.cachedUrls(ASSET_CACHE);
    expect(cached).not.toContain(`${HARNESS_ORIGIN}${ENGINE}`);
    expect(cached).toContain(`${HARNESS_ORIGIN}${WORKER}`);
  });

  test("requests nothing but build assets", async () => {
    const harness = await runningHarness();
    const before = harness.network.requested.length;

    await harness.postMessage({
      type: "alcove-store-files",
      paths: ["/api/peerjs", "/saved/an-id", "/assets/../api/jobs.js"],
    });

    expect(harness.network.requested.length).toBe(before);
  });

  test("leaves the files to the network when the browser stores nothing", async () => {
    const harness = await runningHarness();
    harness.storageFails.put(true);

    await expect(harness.postMessage(storeFiles)).resolves.toBeUndefined();

    const response = await harness.handleFetch(subresourceRequest(ENGINE));
    expect(await response?.text()).toBe(`// ${ENGINE}`);
  });
});

describe("requests the worker does not intercept", () => {
  let harness: ServiceWorkerHarness;
  beforeEach(async () => {
    harness = servedHarness();
    await harness.install();
    await harness.activate();
  });

  test("leaves a non-GET request alone", async () => {
    const response = await harness.handleFetch(
      subresourceRequest("/assets/index-AAAA1111.js", "POST"),
    );

    expect(response).toBeUndefined();
  });

  test("leaves a cross-origin request alone", async () => {
    const response = await harness.handleFetch({
      url: "https://elsewhere.example/asset.js",
      method: "GET",
      mode: "cors",
    });

    expect(response).toBeUndefined();
  });

  test("leaves the API routes alone, so no exchange traffic reaches a cache", async () => {
    harness.network.route("/api/peerjs/id", () => new Response("peer-id"));

    const response = await harness.handleFetch(
      subresourceRequest("/api/peerjs/id"),
    );

    expect(response).toBeUndefined();
    expect(harness.cachedUrls(SHELL_CACHE)).not.toContain(
      `${HARNESS_ORIGIN}/api/peerjs/id`,
    );
  });

  test("leaves a same-origin file outside the cached set alone, the own-origin probe's file among them", async () => {
    harness.network.route(
      OWN_ORIGIN_PROBE_PATH,
      () => new Response("User-agent: *"),
    );

    const response = await harness.handleFetch(
      subresourceRequest(OWN_ORIGIN_PROBE_PATH),
    );

    expect(response).toBeUndefined();
  });
});

describe("navigations", () => {
  let harness: ServiceWorkerHarness;
  beforeEach(async () => {
    harness = servedHarness();
    await harness.install();
    await harness.activate();
  });

  test("serve the network's document while it is reachable", async () => {
    harness.network.route("/", () => html("<html>fresh deployment</html>"));

    const response = await harness.handleFetch(navigationRequest("/"));

    expect(await response?.text()).toContain("fresh deployment");
  });

  test("refresh the cached shell from a root navigation", async () => {
    harness.network.route("/", () => html("<html>fresh deployment</html>"));

    await harness.handleFetch(navigationRequest("/"));

    const cached = await cachedShell(harness);
    expect(await cached.text()).toContain("fresh deployment");
  });

  test("serve the cached shell when the network fails", async () => {
    harness.network.goOffline();

    const response = await harness.handleFetch(navigationRequest("/saved"));

    expect(response?.status).toBe(200);
    expect(await response?.text()).toContain("Alcove");
  });

  test("answer every route from the one cached shell", async () => {
    harness.network.goOffline();

    const list = await harness.handleFetch(navigationRequest("/saved"));
    const run = await harness.handleFetch(
      navigationRequest("/saved/9f2c1b7e-managed"),
    );

    expect(list?.status).toBe(200);
    expect(run?.status).toBe(200);
  });

  test("never store a document for a route below the origin root", async () => {
    harness.network.route("/saved/9f2c1b7e-managed", () =>
      html("<html>a saved exchange</html>"),
    );

    await harness.handleFetch(navigationRequest("/saved/9f2c1b7e-managed"));

    expect(harness.cachedUrls(SHELL_CACHE)).not.toContain(
      `${HARNESS_ORIGIN}/saved/9f2c1b7e-managed`,
    );
  });

  test("never store a document fetched with a query string", async () => {
    harness.network.route("/", () => html("<html>with a query</html>"));

    await harness.handleFetch(navigationRequest("/?token=abc"));

    const cached = await cachedShell(harness);
    expect(await cached.text()).not.toContain("with a query");
  });

  test("do not store a failed document", async () => {
    harness.network.route("/", () => new Response("gateway", { status: 502 }));

    await harness.handleFetch(navigationRequest("/"));

    const cached = await cachedShell(harness);
    expect(await cached.text()).not.toContain("gateway");
  });

  test("say so when nothing is cached and the network is gone", async () => {
    const cold = createServiceWorkerHarness();
    cold.network.goOffline();

    const response = await cold.handleFetch(navigationRequest("/"));

    expect(response?.status).toBe(503);
    expect(await response?.text()).toContain("Alcove is offline");
  });
});

describe("build assets", () => {
  let harness: ServiceWorkerHarness;
  beforeEach(async () => {
    harness = servedHarness();
    await harness.install();
    await harness.activate();
  });

  test("come from the cache without a second request", async () => {
    const before = harness.network.requested.length;

    const response = await harness.handleFetch(
      subresourceRequest("/assets/index-AAAA1111.js"),
    );

    expect(await response?.text()).toContain("/assets/index-AAAA1111.js");
    expect(harness.network.requested.length).toBe(before);
  });

  test("that miss the cache are asked for once, taking the HTTP cache's copy", async () => {
    const asset = "/assets/index-DDDD4444.js";
    harness.network.route(asset, () => javascript("// not stored yet"));

    await harness.handleFetch(subresourceRequest(asset));

    expect(harness.network.cacheModesFor(asset)).toEqual([undefined]);
  });

  test.each([
    ["the root document", () => html("<html>the root</html>")],
    ["a missing file", () => new Response("gone", { status: 404 })],
  ])(
    "answered with %s are asked for again, checked with the host",
    async (_, wrong) => {
      const asset = "/assets/index-DDDD4444.js";
      let answers = 0;
      harness.network.route(asset, () =>
        answers++ === 0 ? wrong() : javascript("// the real file"),
      );

      const response = await harness.handleFetch(subresourceRequest(asset));

      expect(await response?.text()).toBe("// the real file");
      expect(harness.network.cacheModesFor(asset)).toEqual([
        undefined,
        "no-cache",
      ]);
      expect(harness.cachedUrls(ASSET_CACHE)).toContain(
        `${HARNESS_ORIGIN}${asset}`,
      );
    },
  );

  test("keep the first answer when the second request fails", async () => {
    const asset = "/assets/index-DDDD4444.js";
    let answers = 0;
    harness.network.route(asset, () => {
      if (answers++ > 0) throw new TypeError("Failed to fetch");
      return html("<html>the first answer</html>");
    });

    const response = await harness.handleFetch(subresourceRequest(asset));

    expect(await response?.text()).toBe("<html>the first answer</html>");
    expect(answers).toBe(2);
    expect(harness.cachedUrls(ASSET_CACHE)).not.toContain(
      `${HARNESS_ORIGIN}${asset}`,
    );
  });

  test("a new deployment's asset misses the cache and is fetched", async () => {
    harness.network.route("/assets/index-CCCC3333.js", () =>
      javascript("// the new deployment"),
    );

    const response = await harness.handleFetch(
      subresourceRequest("/assets/index-CCCC3333.js"),
    );

    expect(await response?.text()).toContain("the new deployment");
    expect(harness.cachedUrls(ASSET_CACHE)).toContain(
      `${HARNESS_ORIGIN}/assets/index-CCCC3333.js`,
    );
  });

  test("are bounded, oldest first, so redeployments cannot grow the cache forever", async () => {
    const cap = serviceWorkerConstant("MAX_ASSET_ENTRIES");
    for (let index = 0; index <= cap; index += 1) {
      const path = `/assets/chunk-${index}.js`;
      harness.network.route(path, () => javascript(`// ${index}`));
      await harness.handleFetch(subresourceRequest(path));
    }

    const cached = harness.cachedUrls(ASSET_CACHE);
    expect(cached.length).toBe(cap);
    expect(cached).not.toContain(`${HARNESS_ORIGIN}/assets/index-AAAA1111.js`);
    expect(cached).toContain(`${HARNESS_ORIGIN}/assets/chunk-${cap}.js`);
  });
});

describe("the asset-cache cap", () => {
  const cap = serviceWorkerConstant("MAX_ASSET_ENTRIES");

  /** `count` distinct build-asset paths, numbered so their insertion order is
   * readable in a failure. */
  function chunkPaths(prefix: string, count: number): Array<string> {
    return Array.from(
      { length: count },
      (_, index) => `/assets/${prefix}-${String(index).padStart(4, "0")}.js`,
    );
  }

  /** Serve `assets` from `route`, as a document naming them plus the assets
   * themselves. */
  function routeServing(
    harness: ServiceWorkerHarness,
    route: string,
    assets: Array<string>,
  ): void {
    const scripts = assets
      .map((asset) => `<script src="${asset}"></script>`)
      .join("");
    harness.network.route(route, () =>
      html(`<html><head>${scripts}</head></html>`),
    );
    for (const asset of assets)
      harness.network.route(asset, () => javascript(`// ${asset}`));
  }

  test("bounds an install whose own asset graph overflows it", async () => {
    const harness = servedHarness(chunkPaths("install", cap + 12));

    await harness.install();

    // Which of the batch's own entries survive is the order its concurrent adds
    // completed in, so the count is what the worker fixes here.
    expect(harness.cachedUrls(ASSET_CACHE).length).toBe(cap);
    expect(harness.cachedUrls(SHELL_CACHE)).toContain(`${HARNESS_ORIGIN}/`);
  });

  test("bounds a warm, keeping the routes it reached last", async () => {
    const routes = serviceWorkerStringArray("SHELL_ROUTES");
    const perRoute = Math.ceil((cap * 2) / routes.length);
    const harness = servedHarness();
    await harness.install();
    await harness.activate();
    // Registered after the install so the shell's own asset is the cache's
    // oldest entry, which is what the cap should reach first.
    const assetsOf = new Map(
      routes.map((route) => [
        route,
        chunkPaths(`route${route.replaceAll("/", "-")}`, perRoute),
      ]),
    );
    for (const [route, assets] of assetsOf)
      routeServing(harness, route, assets);

    await harness.postMessage("alcove-warm-routes");

    const cached = harness.cachedUrls(ASSET_CACHE);
    expect(cached.length).toBe(cap);
    expect(cached).not.toContain(`${HARNESS_ORIGIN}/assets/index-AAAA1111.js`);
    // The warm stores a route's batch whole before moving on, so eviction walks
    // the route list from its start rather than touching what was just written.
    for (const asset of assetsOf.get(routes[routes.length - 1]) ?? [])
      expect(cached).toContain(`${HARNESS_ORIGIN}${asset}`);
    for (const asset of assetsOf.get(routes[0]) ?? [])
      expect(cached).not.toContain(`${HARNESS_ORIGIN}${asset}`);
  });
});

describe("the manifest and icons", () => {
  test("come from the cache and are revalidated behind the response", async () => {
    const harness = servedHarness();
    await harness.install();
    await harness.activate();
    harness.network.route("/site.webmanifest", () =>
      servedFile("/site.webmanifest", "a redeployed manifest"),
    );

    const first = await harness.handleFetch(
      subresourceRequest("/site.webmanifest"),
    );
    expect(await first?.text()).toBe("icon");

    await settleBackgroundWork();
    const second = await harness.handleFetch(
      subresourceRequest("/site.webmanifest"),
    );
    expect(await second?.text()).toBe("a redeployed manifest");
  });

  test("hold that revalidation on the fetch event, not merely start it", async () => {
    const harness = servedHarness();
    await harness.install();
    await harness.activate();
    harness.network.route("/site.webmanifest", () =>
      servedFile("/site.webmanifest", "a redeployed manifest"),
    );

    const served = await harness.handleFetch(
      subresourceRequest("/site.webmanifest"),
    );
    expect(await served?.text()).toBe("icon");

    // A browser may terminate the worker the moment its response settles, so the
    // refresh is handed to the event rather than left running loose: settling
    // exactly what the browser was handed -- no timers, nothing else -- is what
    // stores the fresh copy.
    expect(harness.heldByLastFetch).toHaveLength(1);
    await Promise.all(harness.heldByLastFetch);

    const second = await harness.handleFetch(
      subresourceRequest("/site.webmanifest"),
    );
    expect(await second?.text()).toBe("a redeployed manifest");
  });

  test("hold nothing when the response came from the network", async () => {
    // No install, so nothing is stored: the request is answered by the network
    // and there is no cached copy behind it to revalidate.
    const harness = servedHarness();

    const response = await harness.handleFetch(
      subresourceRequest("/site.webmanifest"),
    );

    expect(await response?.text()).toBe("icon");
    expect(harness.heldByLastFetch).toHaveLength(0);
  });

  test("keep the stored copy when the revalidation fails", async () => {
    const harness = servedHarness();
    await harness.install();
    await harness.activate();
    harness.network.goOffline();

    const response = await harness.handleFetch(
      subresourceRequest("/site.webmanifest"),
    );
    await settleBackgroundWork();

    expect(await response?.text()).toBe("icon");
    const again = await harness.handleFetch(
      subresourceRequest("/site.webmanifest"),
    );
    expect(await again?.text()).toBe("icon");
  });
});

// A static host answers a path it does not have with its fallback document,
// 200 text/html. Under a content-hashed URL that would be served cache-first
// for as long as the entry lasts, so it must reach the page and never a cache.

describe("a response whose content type does not match its path", () => {
  const MISSING_ASSET = "/assets/missing-DDDD4444.js";

  test("is served from the fetch path but not stored", async () => {
    const harness = servedHarness();
    await harness.install();
    await harness.activate();
    harness.network.route(MISSING_ASSET, () => html(shellDocument()));

    const response = await harness.handleFetch(
      subresourceRequest(MISSING_ASSET),
    );

    expect(response?.headers.get("Content-Type")).toContain("text/html");
    expect(harness.cachedUrls(ASSET_CACHE)).not.toContain(
      `${HARNESS_ORIGIN}${MISSING_ASSET}`,
    );
  });

  test("is fetched again on the next request rather than served from a cache", async () => {
    const harness = servedHarness();
    harness.network.route(MISSING_ASSET, () => html(shellDocument()));
    await harness.handleFetch(subresourceRequest(MISSING_ASSET));
    harness.network.route(MISSING_ASSET, () =>
      javascript("// the asset, deployed"),
    );

    const response = await harness.handleFetch(
      subresourceRequest(MISSING_ASSET),
    );

    expect(await response?.text()).toBe("// the asset, deployed");
    expect(harness.cachedUrls(ASSET_CACHE)).toEqual([
      `${HARNESS_ORIGIN}${MISSING_ASSET}`,
    ]);
  });

  test("is not served from the store, and the file replaces it", async () => {
    const harness = servedHarness();
    await harness.seedCache(ASSET_CACHE, {
      [MISSING_ASSET]: html(shellDocument()),
    });
    harness.network.route(MISSING_ASSET, () =>
      javascript("// the asset, deployed"),
    );

    for (let request = 0; request < 2; request += 1) {
      const response = await harness.handleFetch(
        subresourceRequest(MISSING_ASSET),
      );
      expect(await response?.text()).toBe("// the asset, deployed");
    }
    expect(harness.network.requested).toEqual([MISSING_ASSET]);
  });

  test("is not stored when its type names another kind of asset", async () => {
    const harness = servedHarness();
    harness.network.route("/assets/app-EEEE5555.css", () =>
      javascript("// not a stylesheet"),
    );

    await harness.handleFetch(subresourceRequest("/assets/app-EEEE5555.css"));

    expect(harness.cachedUrls(ASSET_CACHE)).toEqual([]);
  });

  test("is not stored when it has no content type", async () => {
    const harness = servedHarness();
    harness.network.route(
      "/assets/untyped-GGGG7777.js",
      () => new Response(new Uint8Array([1]), { status: 200 }),
    );

    const response = await harness.handleFetch(
      subresourceRequest("/assets/untyped-GGGG7777.js"),
    );

    expect(response?.headers.has("Content-Type")).toBe(false);
    expect(harness.cachedUrls(ASSET_CACHE)).toEqual([]);
  });

  test("is stored when its type is any the extension allows", async () => {
    const harness = servedHarness();
    harness.network.route(
      "/assets/legacy-FFFF6666.js",
      () =>
        new Response("// legacy", {
          status: 200,
          headers: { "Content-Type": "Application/JavaScript; charset=UTF-8" },
        }),
    );

    await harness.handleFetch(subresourceRequest("/assets/legacy-FFFF6666.js"));

    expect(harness.cachedUrls(ASSET_CACHE)).toEqual([
      `${HARNESS_ORIGIN}/assets/legacy-FFFF6666.js`,
    ]);
  });

  test("is not stored by the install precache", async () => {
    const harness = servedHarness(["/assets/index-AAAA1111.js"]);
    harness.network.route("/", () =>
      html(shellDocument(["/assets/index-AAAA1111.js", MISSING_ASSET])),
    );
    const refused: Array<Response> = [];
    const refusedDocument = () => {
      const response = html(shellDocument());
      refused.push(response);
      return response;
    };
    harness.network.route(MISSING_ASSET, refusedDocument);
    harness.network.route("/favicon.ico", refusedDocument);

    await harness.install();

    expect(harness.cachedUrls(ASSET_CACHE)).toEqual([
      `${HARNESS_ORIGIN}/assets/index-AAAA1111.js`,
    ]);
    expect(harness.cachedUrls(SHELL_CACHE)).not.toContain(
      `${HARNESS_ORIGIN}/favicon.ico`,
    );
    // An unread body holds its connection in a browser, so a refused response
    // is consumed rather than left for the batch to stall on.
    expect(refused.map((response) => response.bodyUsed)).toEqual([true, true]);
  });

  test("is not stored by the route warm", async () => {
    const harness = servedHarness();
    await harness.install();
    await harness.activate();
    harness.network.route("/saved", () => html(shellDocument([MISSING_ASSET])));
    harness.network.route(MISSING_ASSET, () => html(shellDocument()));

    await harness.postMessage("alcove-warm-routes");

    expect(harness.network.requested).toContain(MISSING_ASSET);
    expect(harness.cachedUrls(ASSET_CACHE)).not.toContain(
      `${HARNESS_ORIGIN}${MISSING_ASSET}`,
    );
  });

  test("is served for a manifest or icon but not stored", async () => {
    const harness = servedHarness();
    harness.network.route("/favicon.ico", () => html(shellDocument()));

    const response = await harness.handleFetch(
      subresourceRequest("/favicon.ico"),
    );

    expect(response?.headers.get("Content-Type")).toContain("text/html");
    expect(harness.cachedUrls(SHELL_CACHE)).toEqual([]);
  });

  test("does not replace a stored manifest when it answers the revalidation", async () => {
    const harness = servedHarness();
    await harness.install();
    await harness.activate();
    harness.network.route("/site.webmanifest", () => html(shellDocument()));

    await harness.handleFetch(subresourceRequest("/site.webmanifest"));
    await Promise.all(harness.heldByLastFetch);
    const again = await harness.handleFetch(
      subresourceRequest("/site.webmanifest"),
    );

    expect(await again?.text()).toBe("icon");
  });
});

// A browser can refuse a cache at any moment -- quota exhausted, storage
// switched off, the bucket evicted under the worker. A storage failure may
// cost the offline copy, but never the response: it must not fail a request
// the network answered, nor serve a stale document over a fresher one the
// network delivered.

describe("a fetch handler meeting a failing cache", () => {
  let harness: ServiceWorkerHarness;
  const NEW_ASSET = "/assets/index-CCCC3333.js";

  beforeEach(async () => {
    harness = servedHarness();
    await harness.install();
    await harness.activate();
    harness.network.route(NEW_ASSET, () => javascript("// the new deployment"));
  });

  test("serves the navigation the network delivered when the write fails", async () => {
    harness.network.route("/", () => html("<html>fresh deployment</html>"));
    harness.storageFails.put(true);

    const response = await harness.handleFetch(navigationRequest("/"));

    expect(response?.status).toBe(200);
    expect(await response?.text()).toContain("fresh deployment");
  });

  test("serves the navigation the network delivered when the cache will not open", async () => {
    harness.network.route("/", () => html("<html>fresh deployment</html>"));
    harness.storageFails.open(true);

    const response = await harness.handleFetch(navigationRequest("/"));

    expect(response?.status).toBe(200);
    expect(await response?.text()).toContain("fresh deployment");
  });

  test("says the app is offline when the network is gone and the fallback cannot be read", async () => {
    harness.network.goOffline();
    harness.storageFails.match(true);

    const response = await harness.handleFetch(navigationRequest("/"));

    expect(response?.status).toBe(503);
    expect(await response?.text()).toContain("Alcove is offline");
  });

  test("serves a build asset when the cache will not open", async () => {
    harness.storageFails.open(true);

    const response = await harness.handleFetch(subresourceRequest(NEW_ASSET));

    expect(await response?.text()).toContain("the new deployment");
  });

  test("serves a build asset when the write fails", async () => {
    harness.storageFails.put(true);

    const response = await harness.handleFetch(subresourceRequest(NEW_ASSET));

    expect(await response?.text()).toContain("the new deployment");
    expect(harness.cachedUrls(ASSET_CACHE)).not.toContain(
      `${HARNESS_ORIGIN}${NEW_ASSET}`,
    );
  });

  test("serves a build asset when the trim fails, having stored it", async () => {
    harness.storageFails.keys(true);

    const response = await harness.handleFetch(subresourceRequest(NEW_ASSET));

    expect(await response?.text()).toContain("the new deployment");
    expect(harness.cachedUrls(ASSET_CACHE)).toContain(
      `${HARNESS_ORIGIN}${NEW_ASSET}`,
    );
  });

  test("re-fetches a stored build asset when the lookup fails", async () => {
    harness.storageFails.match(true);

    const response = await harness.handleFetch(
      subresourceRequest("/assets/index-AAAA1111.js"),
    );

    expect(await response?.text()).toContain("/assets/index-AAAA1111.js");
  });

  test("serves a static asset when the cache will not open", async () => {
    harness.storageFails.open(true);

    const response = await harness.handleFetch(
      subresourceRequest("/site.webmanifest"),
    );

    expect(await response?.text()).toBe("icon");
  });
});

describe("the worker's lifecycle meeting a failing cache", () => {
  test("installs with nothing stored rather than failing the install", async () => {
    const harness = servedHarness();
    harness.storageFails.open(true);

    await expect(harness.install()).resolves.toBeUndefined();

    expect(harness.cacheNames()).toEqual([]);
  });

  test("still claims its clients when the caches cannot be enumerated", async () => {
    const harness = servedHarness();
    await harness.install();
    harness.storageFails.keys(true);

    await expect(harness.activate()).resolves.toBeUndefined();

    expect(harness.clientsClaimed).toBe(1);
  });

  test("settles a route warm rather than leaving waitUntil rejected", async () => {
    const harness = servedHarness();
    await harness.install();
    await harness.activate();
    harness.storageFails.open(true);

    await expect(
      harness.postMessage("alcove-warm-routes"),
    ).resolves.toBeUndefined();
  });
});

describe("the synthesized offline document", () => {
  test("has the security headers every other document of this origin does", async () => {
    const cold = createServiceWorkerHarness();
    cold.network.goOffline();

    const response = await cold.handleFetch(navigationRequest("/"));

    // Held against the server's own header set rather than a copy of the values,
    // so the worker's literals cannot drift from what every rendered document
    // has. The count keeps the loop from passing vacuously.
    expect(Object.keys(securityResponseHeaders).length).toBe(4);
    for (const [header, value] of Object.entries(securityResponseHeaders))
      expect(response?.headers.get(header)).toBe(value);
  });
});
