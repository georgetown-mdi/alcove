import { describe, expect, test, vi } from "vitest";

import { SftpHeartbeat } from "../../src/connection/sftpHeartbeat.ts";
import { SFTP_HEARTBEAT_INTERVAL_MS } from "../../src/connection/transportOperationBounds.ts";

// The application-layer keepalive that defeats a server's SFTP-command idle
// timeout. These pin the behaviors the SFTP clients rely on: it beats only after
// a genuine idle interval, never while a real operation is in flight
// (ssh2-sftp-client forbids concurrent ops on one client), never stacks beats,
// and stops dead on teardown so nothing outlives the session.

const log = () => ({ trace: vi.fn() });

const INTERVAL_MS = SFTP_HEARTBEAT_INTERVAL_MS;

// A controllable ping: resolves immediately by default, or parks until released
// so a "slow keepalive" can be modeled.
function makePing() {
  const calls: Array<{ resolve: () => void; reject: (e: unknown) => void }> =
    [];
  const ping = vi.fn(
    () =>
      new Promise<void>((resolve, reject) => {
        calls.push({ resolve, reject });
      }),
  );
  return { ping, calls };
}

describe("SftpHeartbeat", () => {
  test("the interval holds its documented value", () => {
    // The interval must stay at half of Azure Blob SFTP's fixed 2-minute idle
    // timeout so a delayed beat still lands with a full interval of margin.
    expect(SFTP_HEARTBEAT_INTERVAL_MS).toBe(60_000);
  });

  test("issues a keepalive after a full idle interval and reschedules", async () => {
    vi.useFakeTimers();
    try {
      // Each keepalive resolves at once, so the next beat re-arms on its settle.
      const ping = vi.fn(() => Promise.resolve());
      const hb = new SftpHeartbeat({ ping, log: log() });
      hb.start();
      // Just short of the interval: still idle, no beat yet.
      await vi.advanceTimersByTimeAsync(INTERVAL_MS - 1);
      expect(ping).not.toHaveBeenCalled();
      // Crossing the interval issues exactly one keepalive.
      await vi.advanceTimersByTimeAsync(1);
      expect(ping).toHaveBeenCalledTimes(1);
      // The settled ping re-arms the next beat: a second interval issues a second.
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("suppresses the keepalive while an operation is in flight", async () => {
    vi.useFakeTimers();
    try {
      const { ping } = makePing();
      const hb = new SftpHeartbeat({ ping, log: log() });
      hb.start();
      // A long operation spans the interval boundary: the operation itself keeps
      // the session alive, so no concurrent keepalive is issued (which would be
      // an unsafe second op on the one ssh2-sftp-client connection).
      const op = hb.opStarted();
      await vi.advanceTimersByTimeAsync(5 * INTERVAL_MS);
      expect(ping).not.toHaveBeenCalled();
      // Once it settles the idle clock restarts; a keepalive follows one interval
      // of genuine quiet later, not immediately.
      hb.opSettled(op);
      await vi.advanceTimersByTimeAsync(INTERVAL_MS - 1);
      expect(ping).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(ping).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test("resets the idle clock on activity, deferring the beat by the remainder", async () => {
    vi.useFakeTimers();
    try {
      const { ping } = makePing();
      const hb = new SftpHeartbeat({ ping, log: log() });
      hb.start();
      // A brief operation lands halfway through the window and resets the clock,
      // so the pending beat must not fire at the original interval.
      await vi.advanceTimersByTimeAsync(INTERVAL_MS / 2);
      const op = hb.opStarted();
      hb.opSettled(op);
      await vi.advanceTimersByTimeAsync(INTERVAL_MS / 2);
      expect(ping).not.toHaveBeenCalled();
      // A full interval after the activity, the beat fires.
      await vi.advanceTimersByTimeAsync(INTERVAL_MS / 2);
      expect(ping).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test("does not stack beats while a keepalive is still in flight", async () => {
    vi.useFakeTimers();
    try {
      const { ping, calls } = makePing();
      const hb = new SftpHeartbeat({ ping, log: log() });
      hb.start();
      // First beat fires and parks (the server is slow to answer the realPath).
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(1);
      // Several more intervals elapse with the first ping unresolved: no second
      // ping is issued, since the next beat is only armed once a ping settles.
      await vi.advanceTimersByTimeAsync(5 * INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(1);
      // Releasing it re-arms the schedule; the next interval issues the next beat.
      calls[0].resolve();
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a failed keepalive is swallowed and the heartbeat keeps beating", async () => {
    vi.useFakeTimers();
    try {
      const { ping, calls } = makePing();
      const trace = vi.fn();
      const hb = new SftpHeartbeat({
        ping,
        log: { trace },
      });
      hb.start();
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(1);
      // The server rejects the keepalive: it is logged at trace, never rethrown,
      // and the next beat still arms.
      calls[0].reject(new Error("channel closed"));
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(2);
      expect(trace).toHaveBeenCalledWith(
        expect.stringContaining("SFTP keepalive failed"),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  test("without a log, a beat's outcome is dropped and the heartbeat keeps beating", async () => {
    vi.useFakeTimers();
    try {
      const { ping, calls } = makePing();
      const hb = new SftpHeartbeat({ ping });
      hb.start();
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(1);
      calls[0].reject(new Error("channel closed"));
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(2);
      calls[1].resolve();
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(3);
      hb.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  // A browser timer is a number with no `unref`; a Node timer is an object
  // with one. Each fake timer handle is swapped for one of those shapes.
  function stubTimerHandles(makeHandle: (id: number) => unknown) {
    const fakeSetTimeout = globalThis.setTimeout;
    const fakeClearTimeout = globalThis.clearTimeout;
    const handles = new Map<unknown, ReturnType<typeof setTimeout>>();
    let nextId = 0;
    vi.stubGlobal("setTimeout", (callback: () => void, delayMs?: number) => {
      nextId += 1;
      const handle = makeHandle(nextId);
      handles.set(handle, fakeSetTimeout(callback, delayMs));
      return handle;
    });
    vi.stubGlobal("clearTimeout", (handle: unknown) => {
      fakeClearTimeout(handles.get(handle));
    });
  }

  test("beats on a timer with no unref, as a browser's is", async () => {
    vi.useFakeTimers();
    try {
      stubTimerHandles((id) => id);
      const { ping, calls } = makePing();
      const hb = new SftpHeartbeat({ ping });
      hb.start();
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(1);
      calls[0].resolve();
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(2);
      hb.stop();
      calls[1].resolve();
      await vi.advanceTimersByTimeAsync(10 * INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  test("unrefs every timer that has unref, so it does not hold a Node process open", async () => {
    vi.useFakeTimers();
    try {
      const unrefs: Array<ReturnType<typeof vi.fn>> = [];
      stubTimerHandles(() => {
        const unref = vi.fn();
        unrefs.push(unref);
        return { unref };
      });
      const hb = new SftpHeartbeat({ ping: () => Promise.resolve() });
      hb.start();
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(unrefs.length).toBeGreaterThanOrEqual(2);
      for (const unref of unrefs) expect(unref).toHaveBeenCalledTimes(1);
      hb.stop();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  test("stop() halts all further beats, including one already scheduled", async () => {
    vi.useFakeTimers();
    try {
      const { ping } = makePing();
      const hb = new SftpHeartbeat({ ping, log: log() });
      hb.start();
      hb.stop();
      // No beat ever fires after stop, however long the process idles.
      await vi.advanceTimersByTimeAsync(10 * INTERVAL_MS);
      expect(ping).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test("a keepalive settling after stop() does not re-arm a torn-down heartbeat", async () => {
    vi.useFakeTimers();
    try {
      const { ping, calls } = makePing();
      const hb = new SftpHeartbeat({ ping, log: log() });
      hb.start();
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(1);
      // Teardown lands while the keepalive is still in flight; its late settle
      // must not schedule another beat.
      hb.stop();
      calls[0].resolve();
      await vi.advanceTimersByTimeAsync(10 * INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test("start() after stop() re-arms cleanly (reconnect)", async () => {
    vi.useFakeTimers();
    try {
      const { ping } = makePing();
      const hb = new SftpHeartbeat({ ping, log: log() });
      hb.start();
      hb.stop();
      // A reconnect re-arms the heartbeat; a fresh idle interval issues a beat.
      hb.start();
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a reconnect while a prior keepalive is still in flight still beats, and the stale ping is inert", async () => {
    vi.useFakeTimers();
    try {
      const { ping, calls } = makePing();
      const hb = new SftpHeartbeat({ ping, log: log() });
      hb.start();
      // A beat fires and its keepalive is still unanswered (the server is slow)...
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(1);
      // ...when a fatal error tears the session down mid-ping and the adapter then
      // reconnects. The new session must beat on its own interval, not stay
      // suppressed by the prior cycle's stuck `pinging` flag.
      hb.stop();
      hb.start();
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(2);
      // The interrupted first ping settling late is inert: it must not reschedule
      // onto the new session (which would stack a second, racing beat). With the new
      // session's own ping still in flight (so no beat is armed on a timer), nothing
      // else can fire, so the count holds.
      calls[0].resolve();
      await vi.advanceTimersByTimeAsync(5 * INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(2);
      // The new session's own ping still drives its next beat normally.
      calls[1].resolve();
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  test("start() clears a stuck in-flight count left by a torn-down session", async () => {
    vi.useFakeTimers();
    try {
      const { ping } = makePing();
      const hb = new SftpHeartbeat({ ping, log: log() });
      hb.start();
      // An operation is in flight when the session is torn down (a fatal error),
      // and is never balanced by opSettled on that dead session.
      hb.opStarted();
      hb.stop();
      // Reconnect: the new session must not inherit the stale in-flight count, which
      // would make every tick skip the beat.
      hb.start();
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      expect(ping).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a stale operation settling after a reconnect does not decrement the new session's in-flight count", async () => {
    vi.useFakeTimers();
    try {
      const { ping } = makePing();
      const hb = new SftpHeartbeat({ ping, log: log() });
      hb.start();
      // Session A issues an operation whose settlement is deferred -- a large
      // transfer, or a request buffered on a channel that is about to die.
      const staleOp = hb.opStarted();
      // A fatal error tears session A down, then the adapter reconnects on the SAME
      // heartbeat instance (stop() zeroes the count; start() re-arms).
      hb.stop();
      hb.start();
      // Session B now has a genuine long operation in flight, so no keepalive may
      // fire while it runs (a second concurrent op on the one client is unsafe).
      hb.opStarted();
      // Session A's deferred operation finally settles. Its epoch has moved on, so
      // it must NOT decrement session B's in-flight count -- a stale decrement would
      // zero the count and let a beat fire concurrently with session B's live op.
      hb.opSettled(staleOp);
      await vi.advanceTimersByTimeAsync(5 * INTERVAL_MS);
      expect(ping).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
