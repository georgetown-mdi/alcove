import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  OWN_ORIGIN_PROBE_PATH,
  isOnlineByRequests,
  recordNetworkReached,
  requestOwnOrigin,
  subscribeOnlineByRequests,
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
