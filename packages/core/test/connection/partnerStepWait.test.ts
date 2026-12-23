import { afterEach, describe, expect, test, vi } from "vitest";

import { DEFAULT_PEER_INACTIVITY_TIMEOUT_MS } from "@alcove/connection-settings/waitDefaults";
import {
  BROWSER_PSI_SET_MAX_ELEMENTS,
  MAX_PSI_DECODE_ELEMENTS,
  MAX_RECORD_COUNT,
  MAX_SINGLE_PASS_SET_ELEMENTS,
} from "../../src/connection/frameSize.ts";
import {
  QueuedMessageConnection,
  isReceiveDeadlineFailure,
} from "../../src/connection/messageConnection.ts";
import {
  PSI_STEPS_BETWEEN_MESSAGES,
  PSI_STEP_RATE_MARGIN,
  SLOWEST_RECORDED_NATIVE_PSI_STEP,
  SLOWEST_RECORDED_PSI_STEP,
  partnerStepWaitMs,
} from "../../src/internal/connection/partnerStepWait.ts";
import { failureCauseOf } from "../../src/failureCause.ts";
import { MAX_TIMER_MS } from "@alcove/connection-settings/promise";

import type {
  InactivityLimitSource,
  TransportControls,
} from "../../src/connection/messageConnection.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

const sameSize = (elements: number): number =>
  partnerStepWaitMs({ local: elements, partner: elements });

describe("partnerStepWaitMs", () => {
  test("a small exchange keeps the one-hour default", () => {
    expect(DEFAULT_PEER_INACTIVITY_TIMEOUT_MS).toBe(HOUR_MS);
    for (const elements of [0, 1, 20_000])
      expect(sameSize(elements)).toBe(HOUR_MS);
  });

  test("the step time is added to the hour in whole minutes, then in whole hours", () => {
    expect(sameSize(100_000)).toBe(HOUR_MS + 5 * MINUTE_MS);
    expect(sameSize(1_000_000)).toBe(HOUR_MS + 49 * MINUTE_MS);
    expect(sameSize(2_000_000)).toBe(3 * HOUR_MS);
    expect(sameSize(BROWSER_PSI_SET_MAX_ELEMENTS)).toBe(8 * HOUR_MS);
  });

  test("past the browser maximum the wait follows the native rate, never under that maximum's wait", () => {
    expect(BROWSER_PSI_SET_MAX_ELEMENTS).toBe(8_388_608);
    expect(sameSize(BROWSER_PSI_SET_MAX_ELEMENTS + 1)).toBe(8 * HOUR_MS);
    expect(MAX_PSI_DECODE_ELEMENTS).toBe(16_777_216);
    expect(sameSize(MAX_PSI_DECODE_ELEMENTS)).toBe(8 * HOUR_MS);
    expect(MAX_SINGLE_PASS_SET_ELEMENTS).toBe(87_652_393);
    expect(sameSize(MAX_SINGLE_PASS_SET_ELEMENTS)).toBe(24 * HOUR_MS);
    const { durationMs, elements } = SLOWEST_RECORDED_NATIVE_PSI_STEP;
    for (const size of [MAX_PSI_DECODE_ELEMENTS, MAX_SINGLE_PASS_SET_ELEMENTS])
      expect(sameSize(size) - HOUR_MS).toBeGreaterThanOrEqual(
        (PSI_STEPS_BETWEEN_MESSAGES *
          PSI_STEP_RATE_MARGIN *
          size *
          durationMs) /
          elements,
      );
  });

  test("the native rate is the slowest one recorded for one thread", () => {
    // Microseconds an element: docs/notes/psi-p384-engine-results.md,
    // Package API, x86-64, and Native arm64, Apple M1 Max.
    const slowest = Math.max(
      ...[281.73, 281.89, 264.14, 262.4],
      ...[371.94, 368.78, 342.17, 342.68],
    );
    const { durationMs, elements } = SLOWEST_RECORDED_NATIVE_PSI_STEP;
    expect((durationMs / elements) * 1000).toBeCloseTo(slowest, 0);
    expect((durationMs / elements) * 1000).toBeGreaterThanOrEqual(slowest);
  });

  test("the larger set decides, whichever party holds it", () => {
    const large = sameSize(BROWSER_PSI_SET_MAX_ELEMENTS);
    expect(
      partnerStepWaitMs({ local: BROWSER_PSI_SET_MAX_ELEMENTS, partner: 1 }),
    ).toBe(large);
    expect(
      partnerStepWaitMs({ local: 1, partner: BROWSER_PSI_SET_MAX_ELEMENTS }),
    ).toBe(large);
  });

  test("at the browser's ceiling, what is left past the hour covers each recorded browser step and the starter's two in a row", () => {
    const pastTheHour = sameSize(BROWSER_PSI_SET_MAX_ELEMENTS) - HOUR_MS;
    // docs/notes/psi-p384-engine-results.md, Browser rounds at 2^23 a side.
    const [setup, answer, request, match] = [
      9_812_700, 9_146_000, 3_730_100, 9_239_200,
    ];
    expect(SLOWEST_RECORDED_PSI_STEP).toEqual({
      durationMs: Math.max(setup, answer, request, match),
      elements: BROWSER_PSI_SET_MAX_ELEMENTS,
    });
    expect(pastTheHour).toBeGreaterThanOrEqual(
      PSI_STEP_RATE_MARGIN * (setup + answer),
    );
  });

  test("a count over the most a set holds waits no longer than that many", () => {
    const longest = sameSize(MAX_SINGLE_PASS_SET_ELEMENTS);
    expect(longest).toBe(24 * HOUR_MS);
    expect(longest).toBeLessThan(MAX_TIMER_MS);
    expect(partnerStepWaitMs({ local: 1, partner: MAX_RECORD_COUNT })).toBe(
      longest,
    );
    expect(
      partnerStepWaitMs({ local: 1, partner: Number.POSITIVE_INFINITY }),
    ).toBe(longest);
  });
});

function makeQueued(options: {
  inactivityTimeoutMs?: number;
  inactivityTimeoutIsDefault?: boolean;
  inactivityTimeoutSetting?: string;
  inactivityHint?: (limit: InactivityLimitSource) => string;
}): {
  conn: QueuedMessageConnection;
  controls: TransportControls;
  send: ReturnType<typeof vi.fn>;
  setPartnerStepWait: ReturnType<typeof vi.fn>;
} {
  let controls!: TransportControls;
  const send = vi.fn();
  const setPartnerStepWait = vi.fn();
  const conn = new QueuedMessageConnection((c) => {
    controls = c;
    return { send, close: vi.fn(), setPartnerStepWait };
  }, options);
  return { conn, controls, send, setPartnerStepWait };
}

const ON_DEFAULT = {
  inactivityTimeoutMs: HOUR_MS,
  inactivityTimeoutIsDefault: true,
};

const NAMED = { inactivityTimeoutSetting: "inactivity_timeout_ms" };

describe("a connection told its partner may be in a PSI step", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("a receive waits out a step longer than the default", async () => {
    vi.useFakeTimers();
    const { conn, controls } = makeQueued(ON_DEFAULT);
    conn.setPartnerStepWait(8 * HOUR_MS);
    const received = conn.receive();
    await vi.advanceTimersByTimeAsync(8 * HOUR_MS - 1);
    controls.deliver("setup", 5);
    expect(await received).toBe("setup");
  });

  test("a partner silent for the whole wait ends the run with the time waited", async () => {
    vi.useFakeTimers();
    const { conn } = makeQueued(ON_DEFAULT);
    conn.setPartnerStepWait(8 * HOUR_MS);
    const received = conn.receive().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(8 * HOUR_MS);
    const failure = await received;
    expect(isReceiveDeadlineFailure(failure)).toBe(true);
    expect(failureCauseOf(failure)).toEqual({
      kind: "partner-stopped-responding",
      silentMs: 8 * HOUR_MS,
    });
    expect((failure as Error).message).toBe(
      "Your partner stopped responding during matching: nothing arrived from " +
        "them for 8 hours.",
    );
  });

  test("a connection with guidance of its own names the record counts and tells the guidance so", async () => {
    vi.useFakeTimers();
    const sources: InactivityLimitSource[] = [];
    const { conn } = makeQueued({
      ...ON_DEFAULT,
      ...NAMED,
      inactivityHint: (limit) => {
        sources.push(limit);
        return "hint";
      },
    });
    conn.setPartnerStepWait(8 * HOUR_MS);
    const received = conn.receive().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(8 * HOUR_MS);
    const failure = await received;
    expect(failureCauseOf(failure)).toBeUndefined();
    expect((failure as Error).message).toBe(
      `no message arrived within ${8 * HOUR_MS} ms (8 hours, the wait set ` +
        "from the two parties' record counts); the partner appears to have " +
        "gone silent. hint",
    );
    expect(sources).toEqual(["record counts"]);
  });

  test("a wait no longer than the default still names the setting", async () => {
    vi.useFakeTimers();
    const sources: InactivityLimitSource[] = [];
    const { conn } = makeQueued({
      ...ON_DEFAULT,
      ...NAMED,
      inactivityHint: (limit) => {
        sources.push(limit);
        return "hint";
      },
    });
    conn.setPartnerStepWait(HOUR_MS);
    const received = conn.receive().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(HOUR_MS);
    expect(((await received) as Error).message).toContain(
      "(the limit inactivity_timeout_ms sets)",
    );
    expect(sources).toEqual(["setting"]);
  });

  test.each([
    [2 * MINUTE_MS, "setting under record counts"],
    [8 * HOUR_MS, "setting"],
    [12 * HOUR_MS, "setting"],
  ] as const)(
    "a set budget of %i ms tells the guidance the limit is the %s",
    async (inactivityTimeoutMs, source) => {
      vi.useFakeTimers();
      const { conn } = makeQueued({
        ...NAMED,
        inactivityTimeoutMs,
        inactivityHint: (limit) => `guidance for ${limit}`,
      });
      conn.setPartnerStepWait(8 * HOUR_MS);
      const received = conn.receive().catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(inactivityTimeoutMs);
      const { message } = (await received) as Error;
      expect(message).toContain("(the limit inactivity_timeout_ms sets)");
      expect(message.endsWith(`guidance for ${source}`)).toBe(true);
    },
  );

  test.each([2 * MINUTE_MS, 12 * HOUR_MS])(
    "a budget of %i ms the operator set is used as given",
    async (inactivityTimeoutMs) => {
      vi.useFakeTimers();
      const { conn } = makeQueued({ inactivityTimeoutMs });
      conn.setPartnerStepWait(8 * HOUR_MS);
      let failure: unknown;
      conn.receive().catch((e: unknown) => {
        failure = e;
      });
      await vi.advanceTimersByTimeAsync(inactivityTimeoutMs - 1);
      expect(failure).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(failureCauseOf(failure)).toEqual({
        kind: "partner-stopped-responding",
        silentMs: inactivityTimeoutMs,
      });
    },
  );

  test("a receive's own shorter limit still ends it, as before", async () => {
    vi.useFakeTimers();
    const { conn } = makeQueued(ON_DEFAULT);
    conn.setPartnerStepWait(8 * HOUR_MS);
    const received = conn.receive(MINUTE_MS).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    const failure = await received;
    expect(failureCauseOf(failure)).toBeUndefined();
    expect((failure as Error).message).toContain(
      `no message arrived within ${MINUTE_MS} ms`,
    );
  });

  test("a send's hand-off is bounded by the same wait", async () => {
    vi.useFakeTimers();
    const { conn, send } = makeQueued(ON_DEFAULT);
    conn.setPartnerStepWait(8 * HOUR_MS);
    send.mockReturnValue(new Promise(() => {}));
    let failure: unknown;
    conn.send("x").catch((e: unknown) => {
      failure = e;
    });
    await vi.advanceTimersByTimeAsync(8 * HOUR_MS - 1);
    expect(failure).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(failureCauseOf(failure)).toEqual({
      kind: "partner-stopped-responding",
      silentMs: 8 * HOUR_MS,
    });
  });

  test("clearing it returns a parked receive to the default and its message", async () => {
    vi.useFakeTimers();
    const { conn, setPartnerStepWait } = makeQueued(ON_DEFAULT);
    conn.setPartnerStepWait(8 * HOUR_MS);
    const received = conn.receive().catch((e: unknown) => e);
    conn.setPartnerStepWait(undefined);
    await vi.advanceTimersByTimeAsync(HOUR_MS);
    expect(((await received) as Error).message).toBe(
      `no message arrived within ${HOUR_MS} ms; the partner appears to have ` +
        "gone silent",
    );
    expect(setPartnerStepWait.mock.calls).toEqual([[8 * HOUR_MS], [undefined]]);
  });

  test("the wait is held to the longest a timer can run", () => {
    const { conn, setPartnerStepWait } = makeQueued(ON_DEFAULT);
    conn.setPartnerStepWait(Number.MAX_SAFE_INTEGER);
    expect(setPartnerStepWait).toHaveBeenCalledWith(MAX_TIMER_MS);
  });
});
