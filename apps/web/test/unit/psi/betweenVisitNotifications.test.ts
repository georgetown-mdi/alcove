import { beforeEach, describe, expect, test, vi } from "vitest";
import { getLogger } from "@alcove/untrusted-text/logger";

import {
  raiseBetweenVisitNotice,
  raiseInputMissingNotice,
  startManagedScheduleRuntime,
} from "../../../src/psi/managed/managedScheduleRuntime.js";
import { applyManagedExchangeLocalEdits } from "../../../src/psi/managed/managedRecordLocalEdits.js";
import { dateTimeLabel } from "../../../src/psi/formatting.js";
import { providerTurnMintError } from "../../../src/psi/transport/providerTurn.js";
import { rerunFailureLastRun } from "../../../src/psi/managed/managedRun.js";

import { heldRecordFields } from "../../utils/heldRecords";
import { managedRecordFixture } from "../../utils/managedRecordFixture";
import { repeatedMisses } from "../../utils/repeatedMisses";

import type {
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
} from "../../../src/psi/managed/managedExchangeRecord.js";
import type {
  ManagedScheduleTickEntry,
  ManagedScheduleTickSeams,
} from "../../../src/psi/managed/managedScheduleRunner.js";
import type { BetweenVisitNotice } from "../../../src/psi/managed/betweenVisitNotice.js";
import type { BetweenVisitNoticeSeams } from "../../../src/psi/managed/managedScheduleRuntime.js";
import type { ManagedLocalState } from "../../../src/psi/managed/managedLocalStateShape.js";
import type { MissCause } from "../../utils/repeatedMisses";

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
}: {
  armed?: boolean;
  local?: ManagedLocalState;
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

describe("raiseBetweenVisitNotice: one notification per occurrence", () => {
  test("a completed run is announced once, however many wakes follow", async () => {
    const boundary = notifier();
    boundary.store(record({ lastRun: { at: RUN_AT, outcome: "succeeded" } }));
    const succeeded = entry({ disposition: "succeeded", runAt: RUN_AT });

    await raiseBetweenVisitNotice(succeeded, announced, boundary.seams);
    await raiseBetweenVisitNotice(succeeded, announced, boundary.seams);

    expect(boundary.shown).toHaveLength(1);
    expect(boundary.shown[0].kind).toBe("backup");
  });

  test("a run that was backed up is announced once, by its own instant and not the stored one", async () => {
    const boundary = notifier({ local: { backup: { backedUpAt: RUN_AT } } });
    boundary.store(record({ lastRun: { at: RUN_AT, outcome: "succeeded" } }));
    const UNSAVED_RUN_AT = "2026-07-15T09:00:00.000Z";

    for (const runAt of [RUN_AT, RUN_AT, UNSAVED_RUN_AT, UNSAVED_RUN_AT])
      await raiseBetweenVisitNotice(
        entry({ disposition: "succeeded", runAt }),
        announced,
        boundary.seams,
      );

    expect(boundary.shown.map(({ body, tag }) => ({ body, tag }))).toEqual(
      [RUN_AT, UNSAVED_RUN_AT].map((runAt) => ({
        body: "Riverbend quarterly ran.",
        tag: `${ID}|succeeded:${runAt}`,
      })),
    );
  });

  test("a success that is another run's is not announced", async () => {
    const boundary = notifier({ local: { backup: { backedUpAt: RUN_AT } } });
    boundary.store(record({ lastRun: { at: RUN_AT, outcome: "succeeded" } }));

    await raiseBetweenVisitNotice(
      entry({ disposition: "succeeded", metByAnotherRun: true }),
      announced,
      boundary.seams,
    );

    expect(boundary.shown).toEqual([]);
  });

  test("a wake that finds several windows elapsed announces them once", async () => {
    const boundary = notifier();
    boundary.store(record({ schedule: schedule(3) }));

    await raiseBetweenVisitNotice(
      entry({ caughtUpMisses: 3, attempts: 0, skipped: "not-due" }),
      announced,
      boundary.seams,
    );

    expect(boundary.shown).toHaveLength(1);
    expect(boundary.shown[0].kind).toBe("repeated-misses");
  });

  test("the escalation ends the per-miss notices while it stands", async () => {
    const boundary = notifier();
    const missed = entry({ disposition: "missed" });

    boundary.store(record({ schedule: schedule(1) }));
    await raiseBetweenVisitNotice(missed, announced, boundary.seams);
    boundary.store(record({ schedule: schedule(2) }));
    await raiseBetweenVisitNotice(missed, announced, boundary.seams);
    boundary.store(record({ schedule: schedule(3) }));
    await raiseBetweenVisitNotice(missed, announced, boundary.seams);

    expect(boundary.shown.map((notice) => notice.kind)).toEqual([
      "missed",
      "repeated-misses",
    ]);
  });

  test("repeated misses are announced again only where their cause, and the steps with it, change", async () => {
    const boundary = notifier();
    const causes: Array<MissCause> = [];
    const announcedAfter = async (cause: MissCause) => {
      causes.push(cause);
      boundary.store(record(repeatedMisses(schedule(), causes)));
      await raiseBetweenVisitNotice(
        entry(
          cause === "no-partner"
            ? { disposition: "missed" }
            : { attempts: 0, caughtUpMisses: 1 },
        ),
        announced,
        boundary.seams,
      );
      return boundary.shown.length;
    };

    await announcedAfter("not-running");
    expect(await announcedAfter("not-running")).toBe(2);
    expect(await announcedAfter("no-partner")).toBe(2);
    expect(await announcedAfter("no-partner")).toBe(2);
    expect(await announcedAfter("no-partner")).toBe(3);
    expect(await announcedAfter("no-partner")).toBe(3);
    expect(boundary.shown[1].body).toContain("This app was not running");
    expect(boundary.shown[2].body).toContain("open different windows");
  });

  test("each run that sent records for no usable result is announced, and none twice", async () => {
    const boundary = notifier();
    const failed = entry({ disposition: "failed" });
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
    await raiseBetweenVisitNotice(failed, announced, boundary.seams);
    await raiseBetweenVisitNotice(failed, announced, boundary.seams);
    boundary.store(unusable(LATER_RUN_AT));
    await raiseBetweenVisitNotice(failed, announced, boundary.seams);

    expect(boundary.shown).toHaveLength(2);
    [RUN_AT, LATER_RUN_AT].forEach((at, index) => {
      expect(boundary.shown[index].body).toContain(
        `Your records were sent on ${dateTimeLabel(new Date(at))}`,
      );
    });
  });

  test("a failure that repeats is announced again only after an import over the exchange", async () => {
    const before = notifier();
    const after = notifier({ local: { imported: { importedAt: RUN_AT } } });
    const failed = entry({ disposition: "failed" });
    const signIn = record({
      lastRun: {
        at: RUN_AT,
        outcome: "failed",
        failureKind: "sftp-sign-in",
      },
    });
    before.store(signIn);
    after.store(signIn);

    await raiseBetweenVisitNotice(failed, announced, before.seams);
    await raiseBetweenVisitNotice(failed, announced, before.seams);
    expect(before.shown).toHaveLength(1);
    await raiseBetweenVisitNotice(failed, announced, after.seams);
    await raiseBetweenVisitNotice(failed, announced, after.seams);

    expect(after.shown).toEqual(before.shown);
  });

  test("a state that returns after a window that ran is announced again", async () => {
    const boundary = notifier({ local: { backup: { backedUpAt: RUN_AT } } });
    const failed = {
      at: RUN_AT,
      outcome: "failed" as const,
      failureKind: "input" as const,
    };

    boundary.store(record({ lastRun: failed }));
    await raiseBetweenVisitNotice(
      entry({ disposition: "failed" }),
      announced,
      boundary.seams,
    );
    boundary.store(record({ lastRun: { at: RUN_AT, outcome: "succeeded" } }));
    await raiseBetweenVisitNotice(
      entry({ disposition: "succeeded" }),
      announced,
      boundary.seams,
    );
    boundary.store(record({ lastRun: failed }));
    await raiseBetweenVisitNotice(
      entry({ disposition: "failed" }),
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

describe("one wake over several exchanges", () => {
  const WINDOW_OPENS = "2026-07-14T09:00:00.000Z";
  const FINISHES = "riverbend";
  const WAITS = "lakeside";

  const due = (id: string) =>
    record({
      id,
      label: id,
      workingDirectoryHandle: {} as FileSystemDirectoryHandle,
      schedule: { ...schedule(), nextWindow: WINDOW_OPENS },
      lastRun: { at: "2026-07-13T09:10:00.000Z", outcome: "succeeded" },
    });

  /** Wake the runtime once over `ids`, with every exchange's window open and
   * `runAttempt` as each one's run. */
  function wakeOver(
    ids: ReadonlyArray<string>,
    runAttempt: ManagedScheduleTickSeams["runAttempt"],
    show: (notice: BetweenVisitNotice) => Promise<void>,
  ) {
    const stored = new Map(ids.map((id) => [id, due(id)]));
    const controller = new AbortController();
    const listRecords = () =>
      Promise.resolve({ records: [...stored.values()], unreadableIds: [] });
    const states = new Map(
      ids.map((id) => [id, { backup: { backedUpAt: RUN_AT } }]),
    );
    startManagedScheduleRuntime({
      signal: controller.signal,
      seams: {
        now: () => Date.parse("2026-07-14T09:30:00.000Z"),
        listRecords,
        readRecord: (id) => Promise.resolve(stored.get(id)),
        listLocalState: () => Promise.resolve({ states, unreadableIds: [] }),
        persistAdvance: (id) => Promise.resolve(stored.get(id)!),
        runAttempt,
        lookForInput: () => Promise.resolve({ kind: "missing" }),
        onInputMissing: () => undefined,
        delay: () => Promise.resolve(),
        awaitLockTurn: () => Promise.resolve(),
        stopped: () => controller.signal.aborted,
        applyWaitingAppUpdate: () => Promise.resolve({ kind: "none-waiting" }),
      },
      notices: {
        now: () => NOW,
        listRecords,
        listLocalState: () => Promise.resolve(states),
        armed: () => true,
        show,
      },
    });
    return () => controller.abort();
  }

  const succeeded = {
    lastRun: { at: RUN_AT, outcome: "succeeded" as const },
  };

  test("announces a finished run while another exchange still waits", async () => {
    let finishWaiting = (): void => undefined;
    const waiting = new Promise<typeof succeeded>((resolve) => {
      finishWaiting = () => resolve(succeeded);
    });
    const shown: Array<BetweenVisitNotice> = [];
    const stop = wakeOver(
      [WAITS, FINISHES],
      (attempt) =>
        attempt.record.id === WAITS ? waiting : Promise.resolve(succeeded),
      (notice) => {
        shown.push(notice);
        return Promise.resolve();
      },
    );

    await vi.waitFor(() => expect(shown).toHaveLength(1));
    expect(shown[0].body).toBe("riverbend ran.");

    finishWaiting();
    await vi.waitFor(() => expect(shown).toHaveLength(2));
    expect(shown[1].body).toBe("lakeside ran.");
    stop();
  });

  test("announces every exchange but the one whose notice fails or never shows", async () => {
    vi.spyOn(getLogger("managedScheduleRuntime"), "warn").mockImplementation(
      () => {},
    );
    const shown: Array<string> = [];
    const stop = wakeOver(
      ["fails", "hangs", FINISHES],
      () => Promise.resolve(succeeded),
      (notice) => {
        if (notice.body === "fails ran.")
          return Promise.reject(new Error("the platform refused it"));
        if (notice.body === "hangs ran.")
          return new Promise<void>(() => undefined);
        shown.push(notice.body);
        return Promise.resolve();
      },
    );

    await vi.waitFor(() => expect(shown).toEqual(["riverbend ran."]));
    stop();
  });
});

describe("raiseBetweenVisitNotice: a Cloudflare TURN key the runs cannot mint from", () => {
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
    const failed = entry({ disposition: "failed" });

    boundary.store(afterMint({ kind: "no-token" }, RUN_AT));
    await raiseBetweenVisitNotice(failed, announced, boundary.seams);
    boundary.store(afterMint({ kind: "no-token" }, "2026-07-15T09:00:00.000Z"));
    await raiseBetweenVisitNotice(failed, announced, boundary.seams);

    expect(boundary.shown.map((notice) => notice.kind)).toEqual([
      "turn-provider-credential",
    ]);
  });

  test("a refused token is announced once too", async () => {
    const boundary = notifier();
    const failed = entry({ disposition: "failed" });

    boundary.store(afterMint({ kind: "refused", status: 401 }, RUN_AT));
    await raiseBetweenVisitNotice(failed, announced, boundary.seams);
    boundary.store(
      afterMint({ kind: "refused", status: 403 }, "2026-07-15T09:00:00.000Z"),
    );
    await raiseBetweenVisitNotice(failed, announced, boundary.seams);

    expect(boundary.shown.map((notice) => notice.kind)).toEqual([
      "turn-provider-credential",
    ]);
  });

  test("a provider answering 503 is a transport failure and raises nothing", async () => {
    const boundary = notifier();

    boundary.store(afterMint({ kind: "refused", status: 503 }, RUN_AT));
    await raiseBetweenVisitNotice(
      entry({ disposition: "failed" }),
      announced,
      boundary.seams,
    );

    expect(boundary.shown).toEqual([]);
  });
});

describe("raiseBetweenVisitNotice: windows passed while a setting holds the runs", () => {
  const held = record(heldRecordFields("a url in its own relay"));
  const passed = (heldWindows: number) =>
    entry({ attempts: 0, skipped: "setting-held", heldWindows });
  const between = entry({ attempts: 0, skipped: "not-due" });
  const insideWindow = entry({ attempts: 0, skipped: "setting-held" });

  test("the first is announced, and neither the second nor a wake between", async () => {
    const boundary = notifier();
    boundary.store(held);

    await raiseBetweenVisitNotice(insideWindow, announced, boundary.seams);
    expect(boundary.shown).toEqual([]);
    await raiseBetweenVisitNotice(passed(1), announced, boundary.seams);
    expect(boundary.shown).toHaveLength(1);
    await raiseBetweenVisitNotice(between, announced, boundary.seams);
    await raiseBetweenVisitNotice(insideWindow, announced, boundary.seams);
    await raiseBetweenVisitNotice(passed(1), announced, boundary.seams);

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
    await raiseBetweenVisitNotice(passed(1), announced, boundary.seams);

    boundary.store(
      applyManagedExchangeLocalEdits(both, {
        ownRelay: { turn: ["turns:relay.example.org:443"], stun: [] },
      }),
    );
    await raiseBetweenVisitNotice(passed(1), announced, boundary.seams);
    await raiseBetweenVisitNotice(passed(1), announced, boundary.seams);

    expect(boundary.shown).toHaveLength(2);
    expect(boundary.shown[0].body).toContain("a url in TURN server urls");
    expect(boundary.shown[1].body).toContain('step 1 for "last_name"');
  });

  test("three passed at one wake are announced once", async () => {
    const boundary = notifier();
    boundary.store(held);

    await raiseBetweenVisitNotice(passed(3), announced, boundary.seams);

    expect(boundary.shown).toHaveLength(1);
  });

  test("nothing is announced with notifications off", async () => {
    const boundary = notifier({ armed: false });
    boundary.store(held);

    await raiseBetweenVisitNotice(passed(1), announced, boundary.seams);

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

describe("raiseBetweenVisitNotice: what it does not report", () => {
  test("a refused permission raises nothing and reads no record", async () => {
    const boundary = notifier({ armed: false });
    boundary.store(record({ lastRun: { at: RUN_AT, outcome: "succeeded" } }));

    await raiseBetweenVisitNotice(
      entry({ disposition: "succeeded" }),
      announced,
      boundary.seams,
    );

    expect(boundary.shown).toEqual([]);
    expect(boundary.reads.records).toBe(0);
  });

  test("a window whose bookkeeping did not land is not reported", async () => {
    const boundary = notifier();
    boundary.store(record({ lastRun: { at: RUN_AT, outcome: "succeeded" } }));

    await raiseBetweenVisitNotice(
      entry({ disposition: "succeeded", skipped: "bookkeeping-failed" }),
      announced,
      boundary.seams,
    );

    expect(boundary.shown).toEqual([]);
  });

  test("a wake that occupied no window reads nothing at all", async () => {
    const boundary = notifier();

    await raiseBetweenVisitNotice(
      entry({ attempts: 0, skipped: "not-due" }),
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
      raiseBetweenVisitNotice(
        entry({ disposition: "succeeded" }),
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
      raiseBetweenVisitNotice(
        entry({ disposition: "succeeded" }),
        announced,
        seams,
      ),
    ).resolves.toBeUndefined();
    expect(boundary.shown).toEqual([]);
  });
});
