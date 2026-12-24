import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { emergencyServiceWorkerSource } from "../../hosted/deployedServiceWorker";

// The one thing a real browser cannot be made to show every time: Chromium
// leaves a worker that asked once to take over waiting only in some of the
// runs that load a page as it installs. The rest of the worker is driven in
// test/integration/emergencyServiceWorker.test.ts.

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

test("asks to take over every second, while it runs, until it has", async () => {
  const listeners = new Map<string, (event: unknown) => void>();
  const skipWaiting = vi.fn(() => Promise.resolve());
  const evaluate = new Function(
    "self",
    "caches",
    emergencyServiceWorkerSource(),
  ) as (scope: unknown, caches: unknown) => void;
  evaluate(
    {
      addEventListener: (type: string, listener: (event: unknown) => void) =>
        listeners.set(type, listener),
      skipWaiting,
      clients: {
        claim: () => Promise.resolve(),
        matchAll: () => Promise.resolve([]),
      },
    },
    { keys: () => Promise.resolve([]) },
  );
  const fire = async (type: string) => {
    const pending: Array<Promise<unknown>> = [];
    listeners.get(type)?.({
      waitUntil: (work: Promise<unknown>) => pending.push(work),
    });
    await Promise.all(pending);
  };

  await fire("install");
  expect(skipWaiting).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(3000);
  expect(skipWaiting).toHaveBeenCalledTimes(4);

  await fire("activate");
  await vi.advanceTimersByTimeAsync(3000);
  expect(skipWaiting).toHaveBeenCalledTimes(4);
});
