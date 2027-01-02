import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import {
  createManagedExchange,
  getManagedExchange,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import { RotationPersistError } from "@psi/managed/managedRunRotate";
import { runManagedRerun } from "@psi/managed/managedRun";

import { createFakeIndexedDb } from "../../utils/fakeIndexedDb";
import { managedRecordFixture } from "../../utils/managedRecordFixture";

import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

// An age limit edited while a run is in its handshake, over the real store on
// the in-memory database: the limit the record holds as the next secret is
// stored is the one that secret takes.

const MS_PER_DAY = 86_400_000;
const NOW = Date.parse("2027-01-10T12:00:00.000Z");

const daysFromNow = (days: number): string =>
  new Date(NOW + days * MS_PER_DAY).toISOString();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubGlobal("indexedDB", createFakeIndexedDb().factory);
  vi.stubGlobal("navigator", {
    locks: {
      request: (
        _name: string,
        _options: unknown,
        critical: (lock: object) => Promise<unknown>,
      ) => critical({}),
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function storedExchange(
  tokenMaxAgeDays: number | undefined,
  side: ManagedExchangeRecord["side"] = "inviter",
): Promise<ManagedExchangeRecord> {
  const { label, exchangeFile, sharedSecret } = managedRecordFixture();
  return createManagedExchange({
    label,
    side,
    exchangeFile,
    sharedSecret,
    ...(tokenMaxAgeDays !== undefined && {
      tokenMaxAgeDays,
      expires: daysFromNow(tokenMaxAgeDays),
    }),
  });
}

/** Run `record`, with `duringHandshake` awaited in its handshake phase. */
function run(
  record: ManagedExchangeRecord,
  nextSecret: string,
  duringHandshake: () => Promise<unknown> = () => Promise.resolve(),
  now: () => number = Date.now,
) {
  return runManagedRerun(
    record,
    {
      acquireInput: () => Promise.resolve("rows"),
      handshake: async (_input, beginKeyExchange) => {
        await duringHandshake();
        await beginKeyExchange();
        return "carried";
      },
      dataExchange: (_carried, persistNextSecret) =>
        persistNextSecret(nextSecret),
    },
    { now },
  );
}

describe("an age limit changed during a run", () => {
  test("shortened during the handshake: the previous secret and the history keep no later expiry either", async () => {
    const shorten = (id: string) =>
      updateManagedExchangeLocalFields(id, { tokenMaxAgeDays: 7 });
    // An acceptor is the initiator, whose store keeps the secret it replaces.
    const during = await storedExchange(365, "acceptor");

    await run(during, generateSharedSecret(), () => shorten(during.id));

    const stored = await getManagedExchange(during.id);
    expect(stored?.previousSharedSecret).toBe(during.sharedSecret);
    expect(stored?.previousExpires).toBe(daysFromNow(7));
    expect(stored?.rotationHistory?.[0]?.expires).toBe(daysFromNow(7));
  });

  test("the run is handed the limit stored with the new secret", async () => {
    const created = await storedExchange(365);
    const nextSecret = generateSharedSecret();
    const { exchange } = await run(created, nextSecret, () =>
      updateManagedExchangeLocalFields(created.id, { tokenMaxAgeDays: 7 }),
    );
    expect(exchange).toEqual({ sharedSecret: nextSecret, tokenMaxAgeDays: 7 });
  });

  test("a date that cannot be worked out stores nothing and is no storage failure", async () => {
    const created = await storedExchange(undefined);
    const lastYear = Date.parse("9999-12-31T12:00:00.000Z");

    const error = await run(
      created,
      generateSharedSecret(),
      () =>
        updateManagedExchangeLocalFields(created.id, { tokenMaxAgeDays: 7 }),
      () => lastYear,
    ).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(RangeError);
    expect(error).not.toBeInstanceOf(RotationPersistError);
    const stored = await getManagedExchange(created.id);
    expect(stored?.sharedSecret).toBe(created.sharedSecret);
    expect(stored?.lastRun?.failureKind).not.toBe("storage");
  });

  test.each([
    ["added", undefined, 7],
    ["shortened", 365, 7],
    ["lengthened", 7, 365],
    ["turned off", 30, undefined],
  ] as const)(
    "%s during the handshake: the new secret's expiry is the one the change gives before a run",
    async (_change, before, after) => {
      const edit = (id: string) =>
        updateManagedExchangeLocalFields(id, {
          tokenMaxAgeDays: after ?? null,
        });
      const during = await storedExchange(before);
      const ahead = await storedExchange(before);
      await edit(ahead.id);
      const nextSecret = generateSharedSecret();

      await run(during, nextSecret, () => edit(during.id));
      await run(ahead, nextSecret);

      const stored = await getManagedExchange(during.id);
      expect(stored?.sharedSecret).toBe(nextSecret);
      expect(stored?.tokenMaxAgeDays).toBe(after);
      expect(stored?.expires).toBe(
        after === undefined ? undefined : daysFromNow(after),
      );
      expect(stored?.expires).toBe(
        (await getManagedExchange(ahead.id))?.expires,
      );
    },
  );
});
