/*
 * The emergency service worker. It is deployed in place of
 * `public/serviceWorker.js`, at the same URL, after a build that may have left
 * a harmful script in the browser's stored files. When and how to deploy it:
 * docs/INCIDENT_RESPONSE.md, "Clear stored files from users' browsers".
 *
 * It takes over at once, deletes every cache of the origin, and loads each open
 * page again at the address it was first loaded at. While it is in place, pages
 * and build files come from the server, not from a cache the browser keeps. It
 * leaves IndexedDB and the rest of the browser's storage alone. It cannot stop
 * script already running in a page it cannot load again; what survives it is
 * measured in
 * `apps/web/test/integration/emergencyServiceWorker.test.ts`.
 */

"use strict";

/** How often it asks again to take over, in milliseconds. */
const TAKEOVER_RETRY_MS = 1000;

let takeoverRetry;

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
  // Chromium can leave this worker waiting for half a minute when a page loads
  // just as it installs. Asking again nearly always ends the wait. The asking
  // lasts while the browser keeps this worker running, about 30 seconds.
  takeoverRetry = setInterval(() => {
    void self.skipWaiting();
  }, TAKEOVER_RETRY_MS);
});

self.addEventListener("activate", (event) => {
  clearInterval(takeoverRetry);
  event.waitUntil(takeOver());
});

self.addEventListener("fetch", (event) => {
  // A page on its way out can write a cache after the takeover, so every
  // request deletes again, until the normal worker that replaces this one is
  // installing and filling its own.
  if (
    self.registration.installing === null &&
    self.registration.waiting === null
  )
    event.waitUntil(deleteAllCaches());
  const request = event.request;
  if (request.method !== "GET") return;
  if (new URL(request.url).origin !== self.location.origin) return;
  // Without this the browser's HTTP cache could answer with what a harmful
  // deploy served: a page it gave a long lifetime, or a build file whose name
  // the deployed build also uses.
  event.respondWith(fetch(request, { cache: "reload" }));
});

async function takeOver() {
  await deleteAllCaches();
  await self.clients.claim();
  const pages = await self.clients.matchAll({ type: "window" });
  // Not awaited: a page's reload is itself held until this activation ends.
  for (const page of pages) {
    // An address with a fragment can be answered inside the document already
    // open, which would leave its script running.
    const address = new URL(page.url);
    address.hash = "";
    // Chromium can keep the page this replaces and run it again on Back. It
    // drops a kept page that is sent a message; the content does not matter.
    page
      .navigate(address.href)
      .catch(() => undefined)
      .then(() => page.postMessage(""));
  }
}

/** Never rejects, so a browser that refuses storage still gets the takeover. */
async function deleteAllCaches() {
  try {
    const names = await caches.keys();
    await Promise.all(names.map((name) => caches.delete(name)));
  } catch {
    // Storage is switched off or failing, so there is nothing to serve from it.
  }
}
