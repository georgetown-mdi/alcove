import { beforeEach, describe, expect, test, vi } from "vitest";
import { getLogger } from "@alcove/untrusted-text/logger";

import {
  raiseBetweenVisitNotices,
  raiseInputMissingNotice,
} from "../../../src/psi/managed/managedScheduleRuntime.js";
import { applyManagedExchangeLocalEdits } from "../../../src/psi/managed/managedRecordLocalEdits.js";
import { dateTimeLabel } from "../../../src/psi/formatting.js";
import { providerTurnMintError } from "../../../src/psi/transport/providerTurn.js";
import { rerunFailureLastRun } from "../../../src/psi/managed/managedRun.js";

import { heldRecordFields } from "../../utils/heldRecords";
import { managedRecordFixture } from "../../utils/managedRecordFixture";

import type {
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
} from "../../../src/psi/managed/managedExchangeRecord.js";
import type { BetweenVisitNotice } from "../../../src/psi/managed/betweenVisitNotice.js";
import type { BetweenVisitNoticeSeams } from "../../../src/psi/managed/managedScheduleRuntime.js";
import type { ManagedLocalState } from "../../../src/psi/managed/managedLocalStateShape.js";
import type { ManagedScheduleTickEntry } from "../../../src/psi/managed/managedScheduleRunner.js";

/** A mint outcome that fails the run. */
type TurnProviderMintFailedOutcome = Parameters<
  typeof providerTurnMintError
>[1];

/**
 * What the runtime raises across its wakes: one notification per occurrence, one
 * for a wake that finds several windows elapsed, and nothing more while a state
 * the operator has already been told about stands.
 *
 * The run driver is mocked for its import alone -- nothing here runs an exchange
 * -- and the notice copy itself is betweenVisitNotice.test.ts's.
 */

vi.mock(
  "../../../src/psi/managed/managedRunDriver.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    runManagedExchangeInBrowser: vi.fn(),
  }),
);
vi.mock("@openmined/psi.js/psi_wasm_web", () => ({
  default: () => Promise.resolve({}),
}));
vi.mock("../../../src/psi/parkedResultsStore.js", () => ({
  parkRunResults: vi.fn(),
  recordParkedResultsRefusal: vi.fn(),
  recordResultsTooLarge: vi.fn(),
  recordResultsWrittenToFolder: vi.fn(),
}));

const NOW = Date.parse("2026-07-14T12:00:00.000Z");
const RUN_AT = "2026-07-14T09:00:00.000Z";
const ID = "riverbend";

function schedule(consecutiveMisses = 0): ManagedExchangeSchedule {
  return {
    anchor: "2026-07-01T09:00:00.000Z",
    intervalDays: 1,
    windowSeconds: 3600,
    nextWindow: "2026-07-15T09:00:00.000Z",
    consecutiveMisses,
  };
}

function record(
  overrides: Partial<ManagedExchangeRecord> = {},
): ManagedExchangeRecord {
  return managedRecordFixture({
    id: ID,
    schedule: schedule(),
    ...overrides,
  });
}

function entry(
  overrides: Partial<ManagedScheduleTickEntry> = {},
): ManagedScheduleTickEntry {
  return {
    id: ID,
    caughtUpMisses: 0,
    attempts: 1,
    ...overrides,
  };
}

/** The notification boundary, holding what each wake was handed. */
function notifier({
  armed = true,
  local,
  matched,
}: {
  armed?: boolean;
  local?: ManagedLocalState;
  matched?: { runAt: string; count: number };
} = {}) {
  const shown: Array<BetweenVisitNotice> = [];
  const reads = { records: 0 };
  let stored = record();
  const seams: BetweenVisitNoticeSeams = {
    now: () => NOW,
    listRecords: () => {
      reads.records += 1;
      return Promise.resolve({ records: [stored], unreadableIds: [] });
    },
    listLocalState: () =>
      Promise.resolve(
        new Map(local === undefined ? [] : [[ID, local] as const]),
      ),
    matchedRecordCount: (id, runAt) =>
      Promise.resolve(
        id === ID && runAt === matched?.runAt ? matched.count : undefined,
      ),
    armed: () => armed,
    show: (notice) => {
      shown.push(notice);
      return Promise.resolve();
    },
  };
  return {
    shown,
    reads,
    seams,
    /** Stand the store on a new record, as a window's bookkeeping write does. */
    store: (next: ManagedExchangeRecord) => {
      stored = next;
    },
  };
}

const announced = new Map<string, string>();

beforeEach(() => {
  announced.clear();
});

describe("raiseBetweenVisitNotices: one notification per occurrence", () => {
  test("a completed run is announced once, however many wakes follow", async () => {
    const boundary = notifier();
    boundary.store(record({ lastRun: { at: RUN_AT, outcome: "succeeded" } }));
    const entries = [entry({ disposition: "succeeded" })];

    await raiseBetweenVisitNotices(entries, announced, boundary.seams);
    await raiseBetweenVisitNotices(entries, announced, boundary.seams);

    expect(boundary.shown).toHaveLength(1);
    expect(boundary.shown[0].kind).toBe("backup");
  });

  test("a completed run that was backed up is announced once, with its own count", async () => {
    const boundary = notifier({
      local: { backup: { backedUpAt: RUN_AT } },
      matched: { runAt: RUN_AT, count: 12 },
    });
    boundary.store(record({ lastRun: { at: RUN_AT, outcome: "succeeded" } }));
    const entries = [entry({ disposition: "succeeded" })];

    await raiseBetweenVisitNotices(entries, announced, boundary.seams);
    await raiseBetweenVisitNotices(entries, announced, boundary.seams);
    const LATER_RUN_AT = "2026-07-15T09:00:00.000Z";
    boundary.store(
      record({ lastRun: { at: LATER_RUN_AT, outcome: "succeeded" } }),
    );
    await raiseBetweenVisitNotices(entries, announced, boundary.seams);

    expect(boundary.shown.map((notice) => notice.body)).toEqual([
      "Riverbend quarterly ran: 12 matched records.",
      "Riverbend quarterly ran.",
    ]);
  });

  test("a success that is another run's is not announced", async () => {
    const boundary = notifier({ local: { backup: { backedUpAt: RUN_AT } } });
    boundary.store(record({ lastRun: { at: RUN_AT, outcome: "succeeded" } }));

    await raiseBetweenVisitNotices(
      [entry({ disposition: "succeeded", metByAnotherRun: true })],
      announced,
      boundary.seams,
    );

    expect(boundary.shown).toEqual([]);
  });

  test("a wake that finds several windows elapsed announces them once", async () => {
    const boundary = notifier();
    boundary.store(record({ schedule: schedule(3) }));

    await raiseBetweenVisitNotices(
      [entry({ caughtUpMisses: 3, attempts: 0, skipped: "not-due" })],
      announced,
      boundary.seams,
    );

    expect(boundary.shown).toHaveLength(1);
    expect(boundary.shown[0].kind).toBe("repeated-misses");
  });

  test("the escalation ends the per-miss notices while it stands", async () => {
    const boundary = notifier();
    const missed = [entry({ disposition: "missed" })];

    boundary.store(record({ schedule: schedule(1) }));
    await raiseBetweenVisitNotices(missed, announced, boundary.seams);
    boundary.store(record({ schedule: schedule(2) }));
    await raiseBetweenVisitNotices(missed, announced, boundary.seams);
    boundary.store(record({ schedule: schedule(3) }));
    await raiseBetweenVisitNotices(missed, announced, boundary.seams);

    expect(boundary.shown.map((notice) => notice.kind)).toEqual([
      "missed",
      "repeated-misses",
    ]);
  });

  test("each run that sent records for no usable result is announced, and none twice", async () => {
    const boundary = notifier();
    const failed = [entry({ disposition: "failed" })];
    const LATER_RUN_AT = "2026-07-15T09:00:00.000Z";
    const unusable = (at: string) =>
      record({
        lastRun: {
          at,
          outcome: "failed",
          failureKind: "partner-data-unusable",
        },
      });

    boundary.store(unusable(RUN_AT));
    await raiseBetweenVisitNotices(failed, announced, boundary.seams);
    await raiseBetweenVisitNotices(failed, announced, boundary.seams);
    boundary.store(unusable(LATER_RUN_AT));
    await raiseBetweenVisitNotices(failed, announced, boundary.seams);

    expect(boundary.shown).toHaveLength(2);
    [RUN_AT, LATER_RUN_AT].forEach((at, index) => {
      expect(boundary.shown[index].body).toContain(
        `Your records were sent on ${dateTimeLabel(new Date(at))}`,
      );
    });
  });

  test("a state that returns after a window that ran is announced again", async () => {
    const boundary = notifier({ local: { backup: { backedUpAt: RUN_AT } } });
    const failed = {
      at: RUN_AT,
      outcome: "failed" as const,
      failureKind: "input" as const,
    };

    boundary.store(record({ lastRun: failed }));
    await raiseBetweenVisitNotices(
      [entry({ disposition: "failed" })],
      announced,
      boundary.seams,
    );
    boundary.store(record({ lastRun: { at: RUN_AT, outcome: "succeeded" } }));
    await raiseBetweenVisitNotices(
      [entry({ disposition: "succeeded" })],
      announced,
      boundary.seams,
    );
    boundary.store(record({ lastRun: failed }));
    await raiseBetweenVisitNotices(
      [entry({ disposition: "failed" })],
      announced,
      boundary.seams,
    );

    expect(boundary.shown.map((notice) => notice.kind)).toEqual([
      "input",
      "succeeded",
      "input",
    ]);
  });
});

describe("raiseBetweenVisitNotices: a Cloudflare TURN key the runs cannot mint from", () => {
  const ownRelay = {
    turn: [],
    stun: [],
    provider: {
      provider: "cloudflare" as const,
      keyId: "0123456789abcdef0123456789abcdef",
    },
  };

  /** The record as a window's bookkeeping leaves it after a mint failure
   * at `at`, stamped by the run's own classifier. */
  function afterMint(outcome: TurnProviderMintFailedOutcome, at: string) {
    const lastRun = rerunFailureLastRun(
      providerTurnMintError("cloudflare", outcome),
      Date.parse(at),
      false,
      false,
    );
    return record({ ownRelay, ...(lastRun !== undefined && { lastRun }) });
  }

  test("a missing token is announced at the first window and not again while it stands", async () => {
    const boundary = notifier();
    const failed = [entry({ disposition: "failed" })];

    boundary.store(afterMint({ kind: "no-token" }, RUN_AT));
    await raiseBetweenVisitNotices(failed, announced, boundary.seams);
    boundary.store(afterMint({ kind: "no-token" }, "2026-07-15T09:00:00.000Z"));
    await raiseBetweenVisitNotices(failed, announced, boundary.seams);

    expect(boundary.shown.map((notice) => notice.kind)).toEqual([
      "turn-provider-credential",
    ]);
  });

  test("a refused token is announced once too", async () => {
    const boundary = notifier();
    const failed = [entry({ disposition: "failed" })];

    boundary.store(afterMint({ kind: "refused", status: 401 }, RUN_AT));
    await raiseBetweenVisitNotices(failed, announced, boundary.seams);
    boundary.store(
      afterMint({ kind: "refused", status: 403 }, "2026-07-15T09:00:00.000Z"),
    );
    await raiseBetweenVisitNotices(failed, announced, boundary.seams);

    expect(boundary.shown.map((notice) => notice.kind)).toEqual([
      "turn-provider-credential",
    ]);
  });

  test("a provider answering 503 is a transport failure and raises nothing", async () => {
    const boundary = notifier();

    boundary.store(afterMint({ kind: "refused", status: 503 }, RUN_AT));
    await raiseBetweenVisitNotices(
      [entry({ disposition: "failed" })],
      announced,
      boundary.seams,
    );

    expect(boundary.shown).toEqual([]);
  });
});

describe("raiseBetweenVisitNotices: windows passed while a setting holds the runs", () => {
  const held = record(heldRecordFields("a url in its own relay"));
  const passed = (heldWindows: number) => [
    entry({ attempts: 0, skipped: "setting-held", heldWindows }),
  ];
  const between = [entry({ attempts: 0, skipped: "not-due" })];
  const insideWindow = [entry({ attempts: 0, skipped: "setting-held" })];

  test("the first is announced, and neither the second nor a wake between", async () => {
    const boundary = notifier();
    boundary.store(held);

    await raiseBetweenVisitNotices(insideWindow, announced, boundary.seams);
    expect(boundary.shown).toEqual([]);
    await raiseBetweenVisitNotices(passed(1), announced, boundary.seams);
    expect(boundary.shown).toHaveLength(1);
    await raiseBetweenVisitNotices(between, announced, boundary.seams);
    await raiseBetweenVisitNotices(insideWindow, announced, boundary.seams);
    await raiseBetweenVisitNotices(passed(1), announced, boundary.seams);

    expect(boundary.shown.map((notice) => notice.kind)).toEqual([
      "setting-held",
    ]);
  });

  test("a second hold is announced once the first is corrected", async () => {
    const boundary = notifier();
    const both = {
      ...held,
      ...heldRecordFields("a standardization step"),
    };
    boundary.store(both);
    await raiseBetweenVisitNotices(passed(1), announced, boundary.seams);

    boundary.store(
      applyManagedExchangeLocalEdits(both, {
        ownRelay: { turn: ["turns:relay.example.org:443"], stun: [] },
      }),
    );
    await raiseBetweenVisitNotices(passed(1), announced, boundary.seams);
    await raiseBetweenVisitNotices(passed(1), announced, boundary.seams);

    expect(boundary.shown).toHaveLength(2);
    expect(boundary.shown[0].body).toContain("a url in TURN server urls");
    expect(boundary.shown[1].body).toContain('step 1 for "last_name"');
  });

  test("three passed at one wake are announced once", async () => {
    const boundary = notifier();
    boundary.store(held);

    await raiseBetweenVisitNotices(passed(3), announced, boundary.seams);

    expect(boundary.shown).toHaveLength(1);
  });

  test("nothing is announced with notifications off", async () => {
    const boundary = notifier({ armed: false });
    boundary.store(held);

    await raiseBetweenVisitNotices(passed(1), announced, boundary.seams);

    expect(boundary.shown).toEqual([]);
  });
});

describe("raiseInputMissingNotice", () => {
  const CLOSES_AT = Date.parse("2026-07-14T13:00:00.000Z");

  test("names the exchange and the file while the window is open", async () => {
    const boundary = notifier();

    await raiseInputMissingNotice(ID, CLOSES_AT, boundary.seams);

    expect(boundary.shown).toHaveLength(1);
    expect(boundary.shown[0].body).toContain(
      "Riverbend quarterly: input.csv is missing",
    );
  });

  test("reads nothing with notifications off, and says nothing of a deleted exchange", async () => {
    const off = notifier({ armed: false });
    await raiseInputMissingNotice(ID, CLOSES_AT, off.seams);
    expect(off.reads.records).toBe(0);
    expect(off.shown).toEqual([]);

    const boundary = notifier();
    await raiseInputMissingNotice("deleted", CLOSES_AT, boundary.seams);
    expect(boundary.shown).toEqual([]);
  });
});

describe("raiseBetweenVisitNotices: what it does not report", () => {
  test("a refused permission raises nothing and reads no record", async () => {
    const boundary = notifier({ armed: false });
    boundary.store(record({ lastRun: { at: RUN_AT, outcome: "succeeded" } }));

    await raiseBetweenVisitNotices(
      [entry({ disposition: "succeeded" })],
      announced,
      boundary.seams,
    );

    expect(boundary.shown).toEqual([]);
    expect(boundary.reads.records).toBe(0);
  });

  test("a window whose bookkeeping did not land is not reported", async () => {
    const boundary = notifier();
    boundary.store(record({ lastRun: { at: RUN_AT, outcome: "succeeded" } }));

    await raiseBetweenVisitNotices(
      [entry({ disposition: "succeeded", skipped: "bookkeeping-failed" })],
      announced,
      boundary.seams,
    );

    expect(boundary.shown).toEqual([]);
  });

  test("a wake that occupied no window reads nothing at all", async () => {
    const boundary = notifier();

    await raiseBetweenVisitNotices(
      [entry({ attempts: 0, skipped: "not-due" })],
      announced,
      boundary.seams,
    );

    expect(boundary.reads.records).toBe(0);
    expect(boundary.shown).toEqual([]);
  });

  test("a store read that fails costs the notice and nothing else", async () => {
    // The loss reports itself to the diagnostic log, which is where an operator
    // looks for it; kept out of the suite's output.
    vi.spyOn(getLogger("managedScheduleRuntime"), "warn").mockImplementation(
      () => {},
    );
    const boundary = notifier();
    const seams: BetweenVisitNoticeSeams = {
      ...boundary.seams,
      listRecords: () =>
        Promise.reject(new Error("the database would not open")),
    };

    await expect(
      raiseBetweenVisitNotices(
        [entry({ disposition: "succeeded" })],
        announced,
        seams,
      ),
    ).resolves.toBeUndefined();
    expect(boundary.shown).toEqual([]);
  });

  test("a seam that throws checking armed costs the notice and nothing else", async () => {
    vi.spyOn(getLogger("managedScheduleRuntime"), "warn").mockImplementation(
      () => {},
    );
    const boundary = notifier();
    boundary.store(record({ lastRun: { at: RUN_AT, outcome: "succeeded" } }));
    const seams: BetweenVisitNoticeSeams = {
      ...boundary.seams,
      armed: () => {
        throw new Error("the permission check failed");
      },
    };

    await expect(
      raiseBetweenVisitNotices(
        [entry({ disposition: "succeeded" })],
        announced,
        seams,
      ),
    ).resolves.toBeUndefined();
    expect(boundary.shown).toEqual([]);
  });
});
