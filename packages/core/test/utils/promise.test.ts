import { describe, expect, test, vi } from "vitest";

import {
  MAX_TIMER_MS,
  TimeoutError,
  withTimeout,
  retryPromise,
  unrefTimer,
} from "../../src/utils/promise.ts";

describe("unrefTimer", () => {
  test("unrefs a Node timer and leaves a browser's numeric timer alone", () => {
    const timer = setTimeout(() => {}, 1_000);
    try {
      expect(timer.hasRef()).toBe(true);
      unrefTimer(timer);
      expect(timer.hasRef()).toBe(false);
    } finally {
      clearTimeout(timer);
    }
    expect(() =>
      unrefTimer(7 as unknown as ReturnType<typeof setTimeout>),
    ).not.toThrow();
  });
});

describe("TimeoutError", () => {
  test("is an Error subclass holding the message and a stable name", () => {
    const err = new TimeoutError("boom");
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(TimeoutError);
    // The name is the brand the LocalFSClient.connect retry predicate falls
    // back to when a dual-package split would defeat instanceof; pin it.
    expect(err.name).toBe("TimeoutError");
    expect(err.message).toBe("boom");
  });
});

describe("withTimeout", () => {
  test("resolves with the operation's value when it settles first", async () => {
    await expect(
      withTimeout(Promise.resolve(42), 1_000, "deadline"),
    ).resolves.toBe(42);
  });

  test("propagates the operation's own rejection unchanged when the deadline does not fire", async () => {
    const original = new Error("real failure");
    // The loser of the race is the deadline; the rejection reaching the caller
    // is the operation's own error, not a TimeoutError -- this is what lets a
    // caller's shouldRetry predicate distinguish a transient failure from a
    // deadline.
    await expect(
      withTimeout(Promise.reject(original), 1_000, "deadline"),
    ).rejects.toBe(original);
  });

  test("rejects with a TimeoutError holding the message when the deadline fires first", async () => {
    vi.useFakeTimers();
    try {
      // Never settles, so only the deadline can resolve the race.
      const caught = withTimeout(
        new Promise(() => {}),
        5_000,
        "timed out waiting",
      ).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(5_000);
      const err = await caught;
      expect(err).toBeInstanceOf(TimeoutError);
      expect((err as TimeoutError).message).toBe("timed out waiting");
    } finally {
      vi.useRealTimers();
    }
  });

  test("clears its deadline timer once the operation settles", async () => {
    vi.useFakeTimers();
    try {
      await withTimeout(Promise.resolve("ok"), 10_000, "deadline");
      // The .finally(clearTimeout) must have run; a lingering timer would keep
      // the process alive past a resolved operation.
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test.each([
    ["above the timer ceiling", MAX_TIMER_MS + 1],
    ["infinite", Number.POSITIVE_INFINITY],
    ["NaN", Number.NaN],
    ["negative", -1],
  ])("refuses a deadline %s without arming a timer", async (_label, ms) => {
    vi.useFakeTimers();
    try {
      const refused = withTimeout(new Promise(() => {}), ms, "probe");
      expect(vi.getTimerCount()).toBe(0);
      await expect(refused).rejects.toThrow(RangeError);
      await expect(refused).rejects.toThrow(
        `deadline for "probe" must be from 0 to 2147483647 ms; got ${String(ms)}`,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  test("accepts a deadline at the timer ceiling", async () => {
    await expect(
      withTimeout(Promise.resolve("ok"), MAX_TIMER_MS, "deadline"),
    ).resolves.toBe("ok");
  });

  test("observes the raced promise when the deadline is refused", async () => {
    const onUnhandled = vi.fn();
    process.on("unhandledRejection", onUnhandled);
    try {
      const failing = Promise.reject(new Error("late failure"));
      await expect(
        withTimeout(failing, Number.POSITIVE_INFINITY, "probe"),
      ).rejects.toThrow(RangeError);
      await new Promise((resolve) => setImmediate(resolve));
      expect(onUnhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

describe("retryPromise", () => {
  test("resolves on the first success without retrying", async () => {
    let calls = 0;
    const result = await retryPromise(
      () => {
        calls++;
        return Promise.resolve("done");
      },
      3,
      1_000,
    );
    expect(result).toBe("done");
    expect(calls).toBe(1);
  });

  test("retries up to the budget and resolves on eventual success", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const p = retryPromise(
        () => {
          calls++;
          return calls < 3
            ? Promise.reject(new Error("transient"))
            : Promise.resolve("ok");
        },
        3,
        1_000,
      );
      const assertion = expect(p).resolves.toBe("ok");
      // Two 1s retry delays; the third attempt succeeds.
      await vi.advanceTimersByTimeAsync(2_000);
      await assertion;
      expect(calls).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  test("rejects with the last error after exhausting the retry budget", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const p = retryPromise(
        () => {
          calls++;
          return Promise.reject(new Error(`fail ${calls}`));
        },
        2,
        1_000,
      );
      const assertion = expect(p).rejects.toThrow("fail 3");
      // Initial attempt plus two retries, 1s apart.
      await vi.advanceTimersByTimeAsync(2_000);
      await assertion;
      expect(calls).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  test("does not retry an error its shouldRetry predicate rejects", async () => {
    let calls = 0;
    const terminal = new Error("terminal");
    await expect(
      retryPromise(
        () => {
          calls++;
          return Promise.reject(terminal);
        },
        3,
        1_000,
        (err) => err !== terminal,
      ),
    ).rejects.toBe(terminal);
    // A non-retryable error rejects at once, consuming no retry.
    expect(calls).toBe(1);
  });
});

describe("withTimeout + retryPromise composition", () => {
  test("a timeout is terminal when shouldRetry excludes TimeoutError", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      // The pattern LocalFSClient.connect uses: a per-attempt deadline whose
      // expiry must NOT be retried (retrying a hung probe only strands another
      // worker), while non-timeout errors would still retry.
      const p = retryPromise(
        () => {
          calls++;
          return withTimeout(new Promise(() => {}), 5_000, "timed out");
        },
        3,
        1_000,
        (err) => !(err instanceof TimeoutError),
      );
      const assertion = expect(p).rejects.toBeInstanceOf(TimeoutError);
      // Past the first deadline and well past several retry-delay windows: a
      // terminal timeout must schedule no further attempt.
      await vi.advanceTimersByTimeAsync(30_000);
      await assertion;
      expect(calls).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
