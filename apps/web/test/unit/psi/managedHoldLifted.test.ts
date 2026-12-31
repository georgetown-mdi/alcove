import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";

import {
  getManagedExchange,
  listReadableManagedExchanges,
  persistManagedExchangeHostKeyPin,
  persistManagedExchangeScheduleAdvance,
  putManagedExchange,
  replaceManagedExchangeFromImport,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import { managedReplaceTarget } from "@psi/managed/managedPairRecognition";
import { managedScheduledRunHold } from "@psi/managed/managedRunHold";
import { tickManagedSchedules } from "@psi/managed/managedScheduleRunner";

import {
  SFTP_RECORD_FIELDS,
  SFTP_RECORD_FINGERPRINT,
} from "../../utils/sftpNoShow";
import { createFakeIndexedDb } from "../../utils/fakeIndexedDb";
import { heldRecordFields } from "../../utils/heldRecords";
import { managedRecordFixture } from "../../utils/managedRecordFixture";

import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

/**
 * What a write that lifts a hold does to the windows that passed under it,
 * through the store and the runner's own tick: the runner next looks only once
 * the hold is gone, so nothing it reads then shows that there was one.
 */

const OWN_RELAY = { turn: ["turns:relay.example.org:443"], stun: [] };

/** Weekly windows of three hours; the first opens on 6 January. */
const SCHEDULE = {
  anchor: "2026-01-06T14:00:00.000Z",
  intervalDays: 7,
  windowSeconds: 3 * 60 * 60,
  nextWindow: "2026-01-06T14:00:00.000Z",
  consecutiveMisses: 0,
  missCauses: { partnerAbsent: 0, notRunning: 0 },
};

/** After the second window closed and before the third opens. */
const LIFTED_AT = "2026-01-14T09:00:00.000Z";
const THIRD_WINDOW = "2026-01-20T14:00:00.000Z";

beforeEach(() => {
  vi.stubGlobal("indexedDB", createFakeIndexedDb().factory);
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(LIFTED_AT) });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function stored(
  fields: Partial<ManagedExchangeRecord>,
): Promise<ManagedExchangeRecord> {
  const record = managedRecordFixture({ ...fields, schedule: SCHEDULE });
  await putManagedExchange(record);
  return record;
}

/** The runner's next look at the stored exchanges, at `at`. */
async function look(at: string) {
  vi.setSystemTime(Date.parse(at));
  const [entry] = await tickManagedSchedules({
    now: () => Date.now(),
    listRecords: listReadableManagedExchanges,
    readRecord: getManagedExchange,
    listLocalState: () =>
      Promise.resolve({ states: new Map(), unreadableIds: [] }),
    persistAdvance: persistManagedExchangeScheduleAdvance,
    runAttempt: () => Promise.reject(new Error("no window is due")),
    lookForInput: () => Promise.reject(new Error("no window is due")),
    onInputMissing: () => undefined,
    delay: () => Promise.resolve(),
    awaitLockTurn: () => Promise.resolve(),
    stopped: () => false,
    applyWaitingAppUpdate: () => Promise.resolve({ kind: "none-waiting" }),
  });
  return entry;
}

const RELAY_HELD = heldRecordFields("a url in its own relay");

const { exchangeFile: PINNED_FILE, sftpRelayUrl } = SFTP_RECORD_FIELDS;

/** {@link SFTP_RECORD_FIELDS} with no key pinned. */
function sftpWithoutPin(): Partial<ManagedExchangeRecord> {
  const { connection } = PINNED_FILE;
  if (connection.channel !== "sftp") throw new Error("the fixture is sftp");
  const { hostKeyFingerprint: _pin, ...server } = connection.server;
  return {
    sftpRelayUrl,
    exchangeFile: { ...PINNED_FILE, connection: { ...connection, server } },
  };
}

describe("windows that passed while something held the runs", () => {
  test.each([
    {
      hold: "a setting no run can use",
      fields: RELAY_HELD,
      lift: ({ id }: ManagedExchangeRecord) =>
        updateManagedExchangeLocalFields(id, { ownRelay: OWN_RELAY }),
    },
    {
      hold: "an SFTP server's key nobody has trusted",
      fields: sftpWithoutPin(),
      lift: ({ id }: ManagedExchangeRecord) =>
        persistManagedExchangeHostKeyPin(id, SFTP_RECORD_FINGERPRINT, {
          host: "sftp.example.org",
        }),
    },
    {
      hold: "a setting an import corrects",
      fields: RELAY_HELD,
      lift: async (record: ManagedExchangeRecord) => {
        const outcome = await replaceManagedExchangeFromImport(
          managedReplaceTarget(record),
          LIFTED_AT,
          {
            ...record,
            sharedSecret: generateSharedSecret(),
            ownRelay: OWN_RELAY,
          },
          "command-line",
        );
        return outcome.kind === "replaced" ? outcome.record : undefined;
      },
    },
  ])(
    "count as no miss where the app next looks after $hold is gone",
    async ({ fields, lift }) => {
      const record = await stored(fields);
      expect(managedScheduledRunHold(record)).toBeDefined();

      const lifted = await lift(record);

      expect(lifted).toEqual(await getManagedExchange(record.id));
      expect(lifted?.schedule).toEqual({
        ...SCHEDULE,
        nextWindow: THIRD_WINDOW,
      });
      expect(managedScheduledRunHold(lifted!)).toBeUndefined();

      expect(await look("2026-01-15T09:00:00.000Z")).toMatchObject({
        caughtUpMisses: 0,
        skipped: "not-due",
      });
      const after = await getManagedExchange(record.id);
      expect(after?.schedule?.consecutiveMisses).toBe(0);
      expect(after?.lastRun).toBeUndefined();

      // The next window is one like any other.
      expect(await look("2026-01-21T09:00:00.000Z")).toMatchObject({
        caughtUpMisses: 1,
      });
    },
  );

  test("leave a window still open at the correction to be run", async () => {
    vi.setSystemTime(Date.parse("2026-01-13T15:00:00.000Z"));
    const { id } = await stored(RELAY_HELD);
    const { schedule } = await updateManagedExchangeLocalFields(id, {
      ownRelay: OWN_RELAY,
    });
    expect(schedule?.nextWindow).toBe("2026-01-13T14:00:00.000Z");
  });

  test("keep the outcome a run recorded in one of them", async () => {
    const record = await stored(RELAY_HELD);
    await putManagedExchange({
      ...record,
      schedule: { ...SCHEDULE, consecutiveMisses: 1 },
      lastRun: { at: "2026-01-06T15:00:00.000Z", outcome: "succeeded" },
    });
    const { schedule } = await updateManagedExchangeLocalFields(record.id, {
      ownRelay: OWN_RELAY,
    });
    expect(schedule).toMatchObject({
      consecutiveMisses: 0,
      nextWindow: THIRD_WINDOW,
    });
  });

  test("do not keep the correction from being stored where the schedule cannot be read", async () => {
    const record = await stored(RELAY_HELD);
    const unusable = { ...SCHEDULE, nextWindow: "0001-01-01T00:00:00.000Z" };
    await putManagedExchange({ ...record, schedule: unusable });
    const corrected = await updateManagedExchangeLocalFields(record.id, {
      ownRelay: OWN_RELAY,
    });
    expect(corrected.ownRelay).toEqual(OWN_RELAY);
  });
});

describe("a write that lifts no hold leaves the schedule as it is", () => {
  test("on an exchange nothing holds, whose passed windows count", async () => {
    const { id } = await stored({});
    const { schedule } = await updateManagedExchangeLocalFields(id, {
      label: "Riverbend",
    });
    expect(schedule).toEqual(SCHEDULE);
    expect(await look("2026-01-15T09:00:00.000Z")).toMatchObject({
      caughtUpMisses: 2,
    });
  });

  test("on one still held after it", async () => {
    const { id } = await stored(RELAY_HELD);
    const { schedule } = await updateManagedExchangeLocalFields(id, {
      label: "Riverbend",
    });
    expect(schedule).toEqual(SCHEDULE);
  });
});
