import { describe, expect, test } from "vitest";
import PSI from "@openmined/psi.js";

import {
  BROWSER_PSI_SET_MAX_ELEMENTS,
  MAX_FRAME_SIZE_BYTES,
  MAX_PSI_DECODE_ELEMENTS,
  MAX_RECORD_COUNT,
  MAX_SINGLE_PASS_SET_ELEMENTS,
} from "@alcove/connection/frameSize";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { partnerStepWaitMs } from "../../src/internal/connection/partnerStepWait.ts";
import { runExchange } from "../../src/exchange.ts";
import { prepared } from "../utils/preparedExchange.ts";

import type { LinkageStrategy } from "@alcove/linkage-terms/linkageTermsSchema";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { PreparedExchange } from "../../src/exchange.ts";

// When the exchange tells its connection the partner may be in a PSI step, and
// the wait it derives from the counts, a partner's overstated one included.

const psiLibrary = await PSI();

const HOUR_MS = 60 * 60 * 1000;

const LOCAL_ROWS = 5;

function rows(
  identity: string,
  count: number,
  linkageStrategy: LinkageStrategy,
): PreparedExchange {
  return prepared(
    identity,
    Array.from({ length: count }, (_unused, i) => ({
      first_name: `zq${String.fromCharCode(97 + i)}`,
    })),
    {
      terms: {
        linkageStrategy,
        linkageFields: [{ name: "firstName", type: "first_name" }],
      },
      columns: ["first_name"],
    },
  );
}

/** Runs a pair, and returns the waits this party's connection was given with
 * the number of frames it had sent and received at each. A `statedCount`
 * replaces the partner's record count in the frame that states it. */
async function runPair(params: {
  strategy: LinkageStrategy;
  statedCount?: number;
  stillWorkingFrames?: boolean;
  ceiling?: number;
}) {
  const [local, partner] = createMessagePipe({
    stillWorkingFrames: params.stillWorkingFrames ?? false,
  });
  const waits: Array<{ waitMs: number | undefined; frames: number }> = [];
  let frames = 0;
  let stated = false;
  const observed: MessageConnection = {
    send: async (data) => {
      await local.send(data);
      frames += 1;
    },
    receive: async (timeoutMs) => {
      const data = await local.receive(timeoutMs);
      frames += 1;
      if (
        params.statedCount === undefined ||
        typeof data !== "object" ||
        data === null ||
        !("recordCount" in data)
      )
        return data;
      stated = true;
      return { ...data, recordCount: params.statedCount };
    },
    close: () => local.close(),
    ...(params.stillWorkingFrames === true
      ? { exchangesStillWorkingFrames: () => true }
      : { outboundFileSyncFrameBound: () => MAX_FRAME_SIZE_BYTES }),
    ...(params.ceiling !== undefined && {
      inboundPsiSetElementCeiling: () => params.ceiling,
    }),
    setPartnerStepWait: (waitMs) => {
      waits.push({ waitMs, frames });
      // Under a restated count the two parties can resolve the same role and
      // wait on each other, so the run stops at the wait under test.
      if (params.statedCount !== undefined) void local.close();
    },
  };
  const [outcome] = await Promise.allSettled([
    runExchange(
      observed,
      "initiator",
      rows("Local Co", LOCAL_ROWS, params.strategy),
      { psiLibrary },
    ).finally(() => local.close()),
    runExchange(partner, "responder", rows("Partner Co", 4, params.strategy), {
      psiLibrary,
    }).finally(() => partner.close()),
  ]);
  expect(stated).toBe(params.statedCount !== undefined);
  return { outcome, waits, frames };
}

/** `conn` with each send and receive logged beside the step wait in force when
 * it was called; `undefined` is the connection's ordinary budget. */
function logWaits(conn: MessageConnection) {
  const log: Array<{ op: "send" | "receive"; waitMs: number | undefined }> = [];
  let inForce: number | undefined;
  const logged: MessageConnection = {
    send: (data) => {
      log.push({ op: "send", waitMs: inForce });
      return conn.send(data);
    },
    receive: (timeoutMs) => {
      log.push({ op: "receive", waitMs: inForce });
      return conn.receive(timeoutMs);
    },
    close: () => conn.close(),
    outboundFileSyncFrameBound: () => MAX_FRAME_SIZE_BYTES,
    setPartnerStepWait: (waitMs) => {
      inForce = waitMs;
    },
  };
  return { logged, log };
}

describe("the partner waits an exchange reports", () => {
  test.each([
    ["cascade", false],
    ["single-pass", false],
    ["cascade", true],
  ] as const)(
    "a %s exchange, still-working frames %s",
    async (strategy, stillWorkingFrames) => {
      const [first, second] = createMessagePipe({ stillWorkingFrames });
      const reports: Array<boolean> = [];
      const events: Array<string> = [];
      await Promise.all([
        runExchange(
          first,
          "initiator",
          rows("Local Co", LOCAL_ROWS, strategy),
          {
            psiLibrary,
            onPartnerWait: (waiting) => {
              reports.push(waiting);
              events.push(waiting ? "waiting" : "arrived");
              // A display that throws ends neither the wait nor the exchange.
              throw new Error("display fault");
            },
            onPsiProgress: ({ state }) => events.push(state),
          },
        ),
        runExchange(second, "responder", rows("Partner Co", 4, strategy), {
          psiLibrary,
        }),
      ]);
      if (stillWorkingFrames) {
        expect(reports).toEqual([]);
        return;
      }
      expect(reports.length).toBeGreaterThan(0);
      // Each wait ends before the next, and no crypto step runs inside one.
      events.forEach((event, i) => {
        if (event === "waiting") expect(events[i + 1]).toBe("arrived");
      });
      expect(events.at(-1)).toBe("arrived");
    },
  );
});

describe("the wait an exchange sets for its partner's PSI steps", () => {
  // An unsigned run ends on the payload exchange, one part each way.
  test.each(["cascade", "single-pass"] as const)(
    "a %s exchange keeps it until the partner's payload arrives, in both roles",
    async (strategy) => {
      const [first, second] = createMessagePipe({ stillWorkingFrames: false });
      const initiator = logWaits(first);
      const responder = logWaits(second);
      await Promise.all([
        runExchange(
          initiator.logged,
          "initiator",
          rows("Local Co", LOCAL_ROWS, strategy),
          { psiLibrary },
        ),
        runExchange(
          responder.logged,
          "responder",
          rows("Partner Co", 4, strategy),
          { psiLibrary },
        ),
      ]);
      expect(initiator.log.slice(-2)).toEqual([
        { op: "send", waitMs: HOUR_MS },
        { op: "receive", waitMs: HOUR_MS },
      ]);
      expect(responder.log.slice(-2)).toEqual([
        { op: "receive", waitMs: HOUR_MS },
        { op: "send", waitMs: undefined },
      ]);
    },
  );

  test.each(["cascade", "single-pass"] as const)(
    "a small %s exchange sets the hour once the counts are known, and clears it after the payload",
    async (strategy) => {
      const { outcome, waits } = await runPair({ strategy });
      expect(outcome.status).toBe("fulfilled");
      expect(waits.map(({ waitMs }) => waitMs)).toEqual([HOUR_MS, undefined]);
      expect(waits[0].frames).toBeGreaterThan(0);
      expect(waits[1].frames).toBeGreaterThan(waits[0].frames);
    },
  );

  test("a partner that sends still-working messages sets none", async () => {
    const { outcome, waits } = await runPair({
      strategy: "cascade",
      stillWorkingFrames: true,
    });
    expect(outcome.status).toBe("fulfilled");
    expect(waits.filter(({ waitMs }) => waitMs !== undefined)).toEqual([]);
  });

  test.each([
    ["cascade", undefined, MAX_PSI_DECODE_ELEMENTS],
    ["cascade", BROWSER_PSI_SET_MAX_ELEMENTS, BROWSER_PSI_SET_MAX_ELEMENTS],
    ["single-pass", undefined, MAX_SINGLE_PASS_SET_ELEMENTS],
  ] as const)(
    "the largest count a partner can state in a %s exchange, under a receive ceiling of %s, waits no longer than a set of %i",
    async (strategy, ceiling, elements) => {
      const { waits } = await runPair({
        strategy,
        statedCount: MAX_RECORD_COUNT,
        ceiling,
      });
      expect(waits[0]?.waitMs).toBe(
        partnerStepWaitMs({ local: LOCAL_ROWS, partner: elements }),
      );
    },
  );

  test("a count over the most a record count states is refused before any wait is set", async () => {
    const { outcome, waits } = await runPair({
      strategy: "cascade",
      statedCount: MAX_RECORD_COUNT + 1,
    });
    expect(outcome.status).toBe("rejected");
    expect(waits).toEqual([]);
  });
});
