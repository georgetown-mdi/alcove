/**
 * The browser's own connectivity signal, as a subscribable store.
 *
 * Only ONE direction of `navigator.onLine` is trustworthy. `false` means the
 * browser has no network interface it could reach anything through, so a request
 * cannot succeed; `true` means only that an interface exists, not that the
 * origin, the peer-coordination server, or the partner is reachable. Everything
 * built on this store therefore states the offline case and stays silent
 * otherwise -- it is never used to claim an exchange will work.
 */

/** Whether the browser reports a usable network interface. `true` outside a
 * browser (server rendering), where there is no signal to read. */
export function isOnline(): boolean {
  if (typeof navigator === "undefined") return true;
  return navigator.onLine;
}

/** Subscribe to connectivity changes; returns the unsubscribe. Safe to call
 * outside a browser, where it subscribes to nothing. */
export function subscribeOnlineStatus(listener: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

/**
 * The file {@link requestOwnOrigin} asks this page's own server for: small,
 * static, in every build's output, and outside every path the service worker
 * answers (`apps/web/public/serviceWorker.js`), so the request reaches the
 * network rather than a cache.
 */
export const OWN_ORIGIN_PROBE_PATH = "/robots.txt";

/** How long the own-origin request has before it counts as no answer. */
export const OWN_ORIGIN_PROBE_TIMEOUT_MS = 10_000;

/** What one uncached request to this page's own server found: `reached` for
 * any HTTP answer, `networkError` where the request failed without one, and
 * `noAnswer` where it ran past {@link OWN_ORIGIN_PROBE_TIMEOUT_MS}, which says
 * nothing either way. */
export type OwnOriginReach = "reached" | "networkError" | "noAnswer";

/**
 * Ask this page's own server for {@link OWN_ORIGIN_PROBE_PATH}, bypassing the
 * HTTP cache. Safari keeps `navigator.onLine` true with the network off, while
 * a request to the page's own origin fails with a network error, so a failed
 * request is the offline signal there.
 */
export async function requestOwnOrigin(
  fetchFile: typeof fetch = (input, init) => fetch(input, init),
): Promise<OwnOriginReach> {
  try {
    const response = await fetchFile(OWN_ORIGIN_PROBE_PATH, {
      cache: "no-store",
      signal: AbortSignal.timeout(OWN_ORIGIN_PROBE_TIMEOUT_MS),
    });
    void response.body?.cancel().catch(() => undefined);
    return "reached";
  } catch (error) {
    return error instanceof DOMException && error.name === "TimeoutError"
      ? "noAnswer"
      : "networkError";
  }
}

let requestFailedOffline = false;
const requestReachListeners = new Set<() => void>();

/** Record what a request from this page found: `false` where it failed with
 * a network error, `true` where a later one reached the network. */
export function recordNetworkReached(reached: boolean): void {
  if (requestFailedOffline === !reached) return;
  requestFailedOffline = !reached;
  for (const listener of requestReachListeners) listener();
}

/** Whether this device is online as far as this page can tell: the browser's
 * signal, and no recorded request failure since a request last reached the
 * network ({@link recordNetworkReached}). */
export function isOnlineByRequests(): boolean {
  return isOnline() && !requestFailedOffline;
}

/** Subscribe to changes of {@link isOnlineByRequests}; returns the
 * unsubscribe. */
export function subscribeOnlineByRequests(listener: () => void): () => void {
  requestReachListeners.add(listener);
  const unsubscribeBrowser = subscribeOnlineStatus(listener);
  return () => {
    requestReachListeners.delete(listener);
    unsubscribeBrowser();
  };
}
