/**
 * The browser's own connectivity signal, and a second store that also counts
 * what requests to this page's own server found.
 *
 * Only the `false` direction of `navigator.onLine` is trustworthy. `false` means
 * the browser has no network interface it could reach anything through, so a
 * request cannot succeed; `true` means only that an interface exists, not that
 * the origin, the peer-coordination server, or the partner is reachable. Safari
 * keeps it `true` with the network off and fires no `offline` event, so a
 * request that fails with a network error is the offline signal there
 * ({@link isOnlineByRequests}). Everything built on either store states the
 * offline case and stays silent otherwise -- it is never used to claim an
 * exchange will work.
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

/** One {@link requestOwnOrigin}, recorded: whether a run may start. With the
 * browser reporting no network it makes no request; a timeout lets the run
 * start and report its own failure.
 *
 * `alongside` is the run's first step that needs the click's transient
 * activation, such as a folder permission prompt: it starts at the same time
 * as the request rather than after it, and the answer waits for both. Its
 * failure is the run's own to report, so it does not refuse the run. */
export async function ownOriginAllowsRun(
  alongside: () => Promise<unknown> = () => Promise.resolve(),
): Promise<boolean> {
  if (!isOnline()) return false;
  const step = alongside().catch(() => undefined);
  const reach = await requestOwnOrigin();
  if (reach !== "noAnswer") recordNetworkReached(reach === "reached");
  await step;
  return reach !== "networkError";
}

/** How often {@link watchOwnOrigin} asks while the page is visible: a working
 * value, not a measured one, and open to change. */
export const OWN_ORIGIN_WATCH_INTERVAL_MS = 15_000;

let ownOriginWatchers = 0;
let stopOwnOriginWatch: (() => void) | undefined;

/**
 * Keep {@link isOnlineByRequests} current while the page is visible: one
 * {@link requestOwnOrigin} at once, then every
 * {@link OWN_ORIGIN_WATCH_INTERVAL_MS}, and at once again when the page becomes
 * visible or the window regains focus. Callers share one timer; returns the
 * release, and the last release stops it.
 */
export function watchOwnOrigin(): () => void {
  if (ownOriginWatchers === 0) stopOwnOriginWatch = startOwnOriginWatch();
  ownOriginWatchers += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    ownOriginWatchers -= 1;
    if (ownOriginWatchers > 0) return;
    stopOwnOriginWatch?.();
    stopOwnOriginWatch = undefined;
  };
}

function startOwnOriginWatch(): () => void {
  let stopped = false;
  let inFlight = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const requestNow = () => {
    if (stopped || inFlight || !isOnline()) return;
    inFlight = true;
    void requestOwnOrigin().then((reach) => {
      inFlight = false;
      if (!stopped && reach !== "noAnswer")
        recordNetworkReached(reach === "reached");
    });
  };
  const followVisibility = () => {
    clearInterval(timer);
    timer = undefined;
    if (document.visibilityState !== "visible") return;
    requestNow();
    timer = setInterval(requestNow, OWN_ORIGIN_WATCH_INTERVAL_MS);
  };
  const clearOnOnline = () => recordNetworkReached(true);
  document.addEventListener("visibilitychange", followVisibility);
  window.addEventListener("focus", followVisibility);
  window.addEventListener("online", clearOnOnline);
  followVisibility();
  return () => {
    stopped = true;
    clearInterval(timer);
    document.removeEventListener("visibilitychange", followVisibility);
    window.removeEventListener("focus", followVisibility);
    window.removeEventListener("online", clearOnOnline);
  };
}
