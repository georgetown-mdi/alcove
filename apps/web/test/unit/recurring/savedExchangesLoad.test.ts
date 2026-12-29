import { describe, expect, test } from "vitest";

import { appendDisclosureRecord } from "@psi/disclosureAccounting";
import { loadSavedExchanges } from "@recurring/savedExchangesLoad";

import { disclosureRecord } from "../../utils/disclosureFixtures";
import { managedRecordFixture as record } from "../../utils/managedRecordFixture";

import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedLocalState } from "@psi/managed/managedLocalState";
import type { SavedExchangesLoadDeps } from "@recurring/savedExchangesLoad";

// The home list's async load model, tested in Node with the store reads injected:
// the loading -> populated and loading -> empty ordering (the promise never resolves
// to a non-loading outcome before the reads settle), and the two failure classes --
// a store that cannot be opened at all (degrade to the quick path) versus a store
// that opens but whose read fails.

const NOW = Date.parse("2026-07-14T12:00:00.000Z");

/** A deferred promise whose settlement the test drives, so the load's ordering is
 * observable: nothing about the outcome is decided until the test resolves it. */
function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function deps(
  overrides: Partial<SavedExchangesLoadDeps> = {},
): SavedExchangesLoadDeps {
  return {
    openStore: () => Promise.resolve({ close: () => undefined }),
    listExchanges: () => Promise.resolve([]),
    listLocalState: () => Promise.resolve(new Map<string, ManagedLocalState>()),
    now: () => NOW,
    ...overrides,
  };
}

describe("loadSavedExchanges", () => {
  test("loading -> populated: resolves ready with a row per stored record", async () => {
    const result = await loadSavedExchanges(
      deps({
        listExchanges: () => Promise.resolve([record()]),
      }),
    );
    expect(result.kind).toBe("ready");
    if (result.kind !== "ready") throw new Error("expected ready");
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.label).toBe("Riverbend quarterly");
  });

  test("a row with no label takes the partner's name from its last run, escaped, and no other row's accounting is read", async () => {
    const read: Array<string> = [];
    const named = await disclosureRecord({
      partnerIdentity: "River\u202ebend",
    });
    const result = await loadSavedExchanges(
      deps({
        listExchanges: () =>
          Promise.resolve([
            record({ id: "ran", label: "" }),
            record({ id: "never", label: "" }),
            record({ id: "fails", label: "" }),
            record({ id: "labeled" }),
          ]),
        readAccounting: (id) => {
          read.push(id);
          if (id === "fails") return Promise.reject(new Error("no read"));
          return Promise.resolve(
            id === "ran"
              ? {
                  kind: "accounting",
                  accounting: appendDisclosureRecord(undefined, named),
                }
              : { kind: "none" },
          );
        },
      }),
    );
    if (result.kind !== "ready") throw new Error("expected ready");
    expect(
      result.rows.map(({ label, partnerName }) => [label, partnerName]),
    ).toEqual([
      ["", "River\\u202ebend"],
      ["", undefined],
      ["", undefined],
      ["Riverbend quarterly", undefined],
    ]);
    expect(read).toEqual(["ran", "never", "fails"]);
  });

  test("a row names a signing identity this browser does not hold, and an unread list names none", async () => {
    const OWN = `${"S".repeat(42)}A`;
    const signing = record({
      exchangeFile: {
        ...record().exchangeFile,
        signing: { mode: "certificate" },
      },
      signingIdentity: { kind: "browser", fingerprint: OWN },
    });
    const line = async (listHeldIdentities: () => Promise<Set<string>>) => {
      const result = await loadSavedExchanges(
        deps({
          listExchanges: () => Promise.resolve([signing]),
          listHeldIdentities,
        }),
      );
      if (result.kind !== "ready") throw new Error("expected ready");
      return result.rows[0]?.signingIdentityLine;
    };
    expect(await line(() => Promise.resolve(new Set()))).toContain(
      "Its signing key is not in this browser",
    );
    expect(await line(() => Promise.resolve(new Set([OWN])))).toBeUndefined();
    expect(
      await line(() => Promise.reject(new Error("the store is gone"))),
    ).toBeUndefined();
  });

  test("loading -> empty: resolves ready with no rows when the store is empty", async () => {
    const result = await loadSavedExchanges(deps());
    expect(result).toEqual({ kind: "ready", rows: [] });
  });

  test("closes the probe connection on the success path so it is not leaked", async () => {
    let closed = false;
    await loadSavedExchanges(
      deps({
        openStore: () =>
          Promise.resolve({
            close: () => {
              closed = true;
            },
          }),
      }),
    );
    expect(closed).toBe(true);
  });

  test("does not resolve to a non-loading outcome before the reads settle", async () => {
    const records = deferred<Array<ManagedExchangeRecord>>();
    let settled: string | undefined;
    const pending = loadSavedExchanges(
      deps({ listExchanges: () => records.promise }),
    ).then((result) => {
      settled = result.kind;
    });

    // The open resolves immediately, but with the record read still pending the load
    // must not have resolved: the caller is still in its loading state, never a
    // premature empty or ready.
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBeUndefined();

    records.resolve([]);
    await pending;
    expect(settled).toBe("ready");
  });

  test("store cannot be opened at all -> unavailable (degrade to the quick path)", async () => {
    const result = await loadSavedExchanges(
      deps({ openStore: () => Promise.reject(new Error("storage blocked")) }),
    );
    expect(result).toEqual({ kind: "unavailable" });
  });

  test("an unopenable store never attempts the reads", async () => {
    let read = false;
    await loadSavedExchanges(
      deps({
        openStore: () => Promise.reject(new Error("no indexedDB")),
        listExchanges: () => {
          read = true;
          return Promise.resolve([]);
        },
      }),
    );
    expect(read).toBe(false);
  });

  test("store opens but the read fails -> failed, not unavailable", async () => {
    const result = await loadSavedExchanges(
      deps({
        listExchanges: () => Promise.reject(new Error("corrupt record")),
      }),
    );
    expect(result).toEqual({ kind: "failed" });
  });
});
