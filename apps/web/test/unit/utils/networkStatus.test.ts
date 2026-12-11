import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  OWN_ORIGIN_PROBE_PATH,
  OWN_ORIGIN_WATCH_INTERVAL_MS,
  isOnlineByRequests,
  ownOriginAllowsRun,
  recordNetworkReached,
  requestOwnOrigin,
  subscribeOnlineByRequests,
  watchOwnOrigin,
} from "@utils/networkStatus";

describe("requestOwnOrigin", () => {
  test("asks for a file every build copies from public/", () => {
    expect(
      existsSync(
        fileURLToPath(
          new URL(`../../../public${OWN_ORIGIN_PROBE_PATH}`, import.meta.url),
        ),
      ),
    ).toBe(true);
  });

  test("asks for the probe file past the HTTP cache, and any HTTP answer is reached", async () => {
    const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
    for (const status of [200, 404, 503]) {
      const reach = await requestOwnOrigin((input, init) => {
        calls.push([input, init]);
        return Promise.resolve(new Response("User-agent: *", { status }));
      });
      expect(reach).toBe("reached");
    }
    expect(calls.map(([input]) => input)).toEqual([
      OWN_ORIGIN_PROBE_PATH,
      OWN_ORIGIN_PROBE_PATH,
      OWN_ORIGIN_PROBE_PATH,
    ]);
    expect(calls[0]?.[1]?.cache).toBe("no-store");
  });

  test("a rejected request, as Safari rejects it with the network off, is a network error", async () => {
    await expect(
      requestOwnOrigin(() => Promise.reject(new TypeError("Load failed"))),
    ).resolves.toBe("networkError");
  });

  test("a request past the bound is no answer", async () => {
    const signals: Array<AbortSignal | null | undefined> = [];
    await expect(
      requestOwnOrigin((_input, init) => {
        signals.push(init?.signal);
        return Promise.reject(
          new DOMException("The operation timed out.", "TimeoutError"),
        );
      }),
    ).resolves.toBe("noAnswer");
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });
});

describe("isOnlineByRequests", () => {
  beforeEach(() => {
    vi.stubGlobal("navigator", { onLine: true });
  });

  afterEach(() => {
    recordNetworkReached(true);
    vi.unstubAllGlobals();
  });

  test("is false after a failed request until one reaches the network, and tells subscribers each change", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeOnlineByRequests(listener);
    expect(isOnlineByRequests()).toBe(true);

    recordNetworkReached(false);
    expect(isOnlineByRequests()).toBe(false);
    recordNetworkReached(false);
    expect(listener).toHaveBeenCalledTimes(1);

    recordNetworkReached(true);
    expect(isOnlineByRequests()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    recordNetworkReached(false);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  test("follows the browser's own offline signal whatever a request found", () => {
    vi.stubGlobal("navigator", { onLine: false });
    expect(isOnlineByRequests()).toBe(false);
  });
});

/** A `fetch` whose answer each test sets: reaching the server or failing as
 * Safari fails with the network off. */
function stubOwnOriginFetch() {
  const answer = { reaches: false };
  const fetchFile = vi.fn(() =>
    answer.reaches
      ? Promise.resolve(new Response("User-agent: *"))
      : Promise.reject(new TypeError("Load failed")),
  );
  vi.stubGlobal("fetch", fetchFile);
  return { answer, fetchFile };
}

describe("ownOriginAllowsRun", () => {
  beforeEach(() => {
    vi.stubGlobal("navigator", { onLine: true });
  });

  afterEach(() => {
    recordNetworkReached(true);
    vi.unstubAllGlobals();
  });

  test("a network error refuses the run and records offline; a reach allows it and clears that", async () => {
    const { answer, fetchFile } = stubOwnOriginFetch();
    await expect(ownOriginAllowsRun()).resolves.toBe(false);
    expect(isOnlineByRequests()).toBe(false);

    answer.reaches = true;
    await expect(ownOriginAllowsRun()).resolves.toBe(true);
    expect(isOnlineByRequests()).toBe(true);
    expect(fetchFile).toHaveBeenCalledTimes(2);
  });

  test("a browser reporting no network refuses the run with no request", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    const { fetchFile } = stubOwnOriginFetch();
    await expect(ownOriginAllowsRun()).resolves.toBe(false);
    expect(fetchFile).not.toHaveBeenCalled();
  });

  /** A `fetch` that stays out until the test settles it. */
  function stubPendingFetch() {
    const pending: { settle?: (reaches: boolean) => void } = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve, reject) => {
            pending.settle = (reaches) => {
              if (reaches) resolve(new Response("User-agent: *"));
              else reject(new TypeError("Load failed"));
            };
          }),
      ),
    );
    return pending;
  }

  test("starts the step alongside before the request answers, so a request still out holds no prompt back", async () => {
    const pending = stubPendingFetch();
    const step = vi.fn(() => Promise.resolve());

    const allowed = ownOriginAllowsRun(step);

    expect(step).toHaveBeenCalledTimes(1);
    expect(pending.settle).toBeDefined();
    pending.settle?.(true);
    await expect(allowed).resolves.toBe(true);
  });

  test("a network error after the step answers starts no run and records offline", async () => {
    const pending = stubPendingFetch();
    const order: Array<string> = [];
    const allowed = ownOriginAllowsRun(() => {
      order.push("permission asked");
      return Promise.resolve().then(() => order.push("permission answered"));
    });
    await Promise.resolve();
    await Promise.resolve();
    order.push("request failed");
    pending.settle?.(false);

    await expect(allowed).resolves.toBe(false);
    expect(order).toEqual([
      "permission asked",
      "permission answered",
      "request failed",
    ]);
    expect(isOnlineByRequests()).toBe(false);
  });

  test("waits for the step before it answers, and a failed step does not refuse the run", async () => {
    stubOwnOriginFetch().answer.reaches = true;
    let answerStep: (() => void) | undefined;
    let settled = false;
    const allowed = ownOriginAllowsRun(
      () =>
        new Promise<void>((_resolve, reject) => {
          answerStep = () => reject(new Error("permission refused"));
        }),
    );
    void allowed.then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);

    answerStep?.();
    await expect(allowed).resolves.toBe(true);
    expect(isOnlineByRequests()).toBe(true);
  });
});

describe("watchOwnOrigin", () => {
  const visibility = { state: "visible" as DocumentVisibilityState };
  let page: EventTarget;
  let browserWindow: EventTarget;

  beforeEach(() => {
    vi.useFakeTimers();
    visibility.state = "visible";
    page = new EventTarget();
    Object.defineProperty(page, "visibilityState", {
      get: () => visibility.state,
    });
    browserWindow = new EventTarget();
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", browserWindow);
    vi.stubGlobal("navigator", { onLine: true });
  });

  afterEach(() => {
    recordNetworkReached(true);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test("records offline from a failed request, and the next one that reaches clears it", async () => {
    const { answer, fetchFile } = stubOwnOriginFetch();
    const release = watchOwnOrigin();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchFile).toHaveBeenCalledTimes(1);
    expect(isOnlineByRequests()).toBe(false);

    answer.reaches = true;
    await vi.advanceTimersByTimeAsync(OWN_ORIGIN_WATCH_INTERVAL_MS);
    expect(fetchFile).toHaveBeenCalledTimes(2);
    expect(isOnlineByRequests()).toBe(true);
    release();
  });

  test("the browser's online event clears a recorded failure", async () => {
    stubOwnOriginFetch();
    const release = watchOwnOrigin();
    await vi.advanceTimersByTimeAsync(0);
    expect(isOnlineByRequests()).toBe(false);

    browserWindow.dispatchEvent(new Event("online"));
    expect(isOnlineByRequests()).toBe(true);
    release();
  });

  test("makes no request while the page is hidden, and one at once when it becomes visible or regains focus", async () => {
    visibility.state = "hidden";
    const { fetchFile } = stubOwnOriginFetch();
    const release = watchOwnOrigin();
    await vi.advanceTimersByTimeAsync(OWN_ORIGIN_WATCH_INTERVAL_MS * 3);
    expect(fetchFile).not.toHaveBeenCalled();

    visibility.state = "visible";
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchFile).toHaveBeenCalledTimes(1);

    browserWindow.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchFile).toHaveBeenCalledTimes(2);

    visibility.state = "hidden";
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(OWN_ORIGIN_WATCH_INTERVAL_MS * 3);
    expect(fetchFile).toHaveBeenCalledTimes(2);
    release();
  });

  test("callers share one timer, and the last release stops it", async () => {
    const { fetchFile } = stubOwnOriginFetch();
    const releaseFirst = watchOwnOrigin();
    const releaseSecond = watchOwnOrigin();
    await vi.advanceTimersByTimeAsync(OWN_ORIGIN_WATCH_INTERVAL_MS);
    expect(fetchFile).toHaveBeenCalledTimes(2);

    releaseFirst();
    releaseFirst();
    await vi.advanceTimersByTimeAsync(OWN_ORIGIN_WATCH_INTERVAL_MS);
    expect(fetchFile).toHaveBeenCalledTimes(3);

    releaseSecond();
    await vi.advanceTimersByTimeAsync(OWN_ORIGIN_WATCH_INTERVAL_MS * 3);
    expect(fetchFile).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("a browser reporting no network makes no request", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    const { fetchFile } = stubOwnOriginFetch();
    const release = watchOwnOrigin();
    await vi.advanceTimersByTimeAsync(OWN_ORIGIN_WATCH_INTERVAL_MS * 2);
    browserWindow.dispatchEvent(new Event("focus"));
    expect(fetchFile).not.toHaveBeenCalled();
    release();
  });
});
