import { describe, expect, test } from "vitest";

import {
  MANAGED_LOAD_INITIAL,
  classifyManagedRecordRead,
  managedLoadFailed,
  managedLoadReducer,
} from "@recurring/managedRunLoadModel";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { managedRecordFixture } from "../../utils/managedRecordFixture";

import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type {
  ManagedLoadAction,
  ManagedLoadState,
} from "@recurring/managedRunLoadModel";
import type { ManagedBackupMarker } from "@psi/managed/managedBackupState";
import type { ManagedLocalState } from "@psi/managed/managedLocalState";

function runnableRecord(sharedSecret: string): RunnableManagedExchangeRecord {
  return runnableManagedExchangeOrRefuse(
    managedRecordFixture({ sharedSecret }),
  );
}

const RECORD = runnableRecord("loaded-secret");
const ROTATED = runnableRecord("fresh-secret");
const CONFIGURATION: ManagedExchangeRecord = {
  ...RECORD,
  sharedSecret: undefined,
  side: undefined,
};
const MARKER: ManagedBackupMarker = {
  backedUpAt: "2026-07-10T09:00:00.000Z",
};
const LOCAL: ManagedLocalState = { backup: MARKER };

function fold(
  actions: ReadonlyArray<ManagedLoadAction>,
  from: ManagedLoadState = MANAGED_LOAD_INITIAL,
): ManagedLoadState {
  return actions.reduce(managedLoadReducer, from);
}

const read = (
  record: ManagedExchangeRecord | undefined,
  localState?: ManagedLocalState,
): ManagedLoadAction => ({ type: "record-read", record, localState });

const runnable = fold([read(RECORD, LOCAL)]);
const configuration = fold([read(CONFIGURATION)]);
const heldRunnable = {
  kind: "runnable",
  record: RECORD,
  localState: LOCAL,
  backupMarker: MARKER,
} as const;

describe("a read of the store", () => {
  test("finds no record: missing", () => {
    expect(classifyManagedRecordRead(undefined, LOCAL)).toEqual({
      kind: "missing",
    });
  });

  test("finds a record holding no secret: a configuration", () => {
    expect(classifyManagedRecordRead(CONFIGURATION, LOCAL)).toEqual({
      kind: "configuration",
      configuration: CONFIGURATION,
    });
  });

  test("finds a runnable record: it, its local state and its backup marker", () => {
    expect(classifyManagedRecordRead(RECORD, LOCAL)).toEqual(heldRunnable);
    expect(classifyManagedRecordRead(RECORD, undefined)).toEqual({
      kind: "runnable",
      record: RECORD,
      localState: undefined,
      backupMarker: undefined,
    });
  });
});

describe("the first read", () => {
  test("is under way at the start, with nothing to run from", () => {
    expect(MANAGED_LOAD_INITIAL).toEqual({ kind: "loading", reads: 0 });
    expect(managedLoadFailed(MANAGED_LOAD_INITIAL)).toBe(false);
  });

  test("lands on what it found", () => {
    expect(runnable).toEqual({ ...heldRunnable, reads: 0 });
    expect(configuration).toEqual({
      kind: "configuration",
      configuration: CONFIGURATION,
      reads: 0,
    });
    expect(fold([read(undefined)])).toEqual({
      kind: "missing",
      reads: 0,
    });
  });

  test("that rejects lands on unloadable", () => {
    const state = fold([{ type: "record-read-failed" }]);
    expect(state).toEqual({
      kind: "unloadable",
      reads: 0,
    });
    expect(managedLoadFailed(state)).toBe(true);
  });
});

describe("a later read", () => {
  test("keeps what is on screen until it answers", () => {
    const requested = fold([{ type: "record-read-requested" }], runnable);
    expect(requested).toEqual({ ...runnable, reads: 1 });
  });

  test("of a runnable record replaces the record and what was read beside it", () => {
    const state = fold([read(ROTATED, undefined)], runnable);
    expect(state).toEqual({
      kind: "runnable",
      record: ROTATED,
      localState: undefined,
      backupMarker: undefined,
      reads: 0,
    });
  });

  test("that finds a failure replaces the record on screen", () => {
    expect(fold([read(undefined)], runnable)).toEqual({
      kind: "missing",
      reads: 0,
    });
    expect(fold([{ type: "record-read-failed" }], configuration)).toEqual({
      kind: "unloadable",
      reads: 0,
    });
  });

  test("leaves a failure on screen unless it finds another", () => {
    const missing = fold([read(undefined)], runnable);
    expect(fold([read(ROTATED)], missing)).toBe(missing);
    expect(fold([read(CONFIGURATION)], missing)).toBe(missing);
    expect(fold([{ type: "record-read-failed" }], missing)).toEqual({
      kind: "unloadable",
      reads: 0,
    });
  });

  test("of a configuration replaces a runnable record, and not the other way", () => {
    expect(fold([read(CONFIGURATION)], runnable)).toEqual(configuration);
    expect(fold([read(RECORD, LOCAL)], configuration)).toBe(configuration);
  });
});

describe("the events of a runnable record", () => {
  const others: ReadonlyArray<ManagedLoadState> = [
    MANAGED_LOAD_INITIAL,
    configuration,
    fold([read(undefined)], runnable),
  ];

  test("an adopted write replaces the record and keeps what was read beside it", () => {
    expect(
      fold([{ type: "record-adopted", record: ROTATED }], runnable),
    ).toEqual({ ...runnable, record: ROTATED });
  });

  test("a failed run's reload replaces the local state alone", () => {
    const reloaded: ManagedLocalState = { imported: { importedAt: "x" } };
    expect(
      fold([{ type: "local-state-reloaded", localState: reloaded }], runnable),
    ).toEqual({ ...runnable, localState: reloaded });
  });

  test("a backup replaces the backup marker alone", () => {
    const marker: ManagedBackupMarker = {
      backedUpAt: "2026-07-20T09:00:00.000Z",
    };
    expect(fold([{ type: "backup-marked", marker }], runnable)).toEqual({
      ...runnable,
      backupMarker: marker,
    });
  });

  test("change nothing on any other page", () => {
    for (const state of others)
      for (const action of [
        { type: "record-adopted", record: ROTATED },
        { type: "local-state-reloaded", localState: undefined },
        { type: "backup-marked", marker: MARKER },
      ] satisfies ReadonlyArray<ManagedLoadAction>)
        expect(managedLoadReducer(state, action)).toBe(state);
  });
});

describe("a refresh of the page", () => {
  const NEWER = runnableRecord("newer-secret");
  const started = (refresh: number): ManagedLoadAction => ({
    type: "record-refresh-started",
    refresh,
  });
  const refreshed = (
    refresh: number,
    record: RunnableManagedExchangeRecord,
    localState?: ManagedLocalState,
  ): ManagedLoadAction => ({
    type: "record-refreshed",
    refresh,
    record,
    localState,
  });
  /** The record a page shows, once `actions` have reached it. */
  const shown = (
    actions: ReadonlyArray<ManagedLoadAction>,
    from: ManagedLoadState = runnable,
  ) => {
    const state = fold(actions, from);
    return state.kind === "runnable" ? state.record : state.kind;
  };

  test("replaces the record and what was read beside it", () => {
    expect(fold([started(1), refreshed(1, ROTATED)], runnable)).toMatchObject({
      record: ROTATED,
      localState: undefined,
      backupMarker: undefined,
    });
  });

  test("keeps the record on screen where the store holds the same one", () => {
    expect(shown([started(1), refreshed(1, { ...RECORD }, LOCAL)])).toBe(
      RECORD,
    );
  });

  test("lands on no page but a record's own", () => {
    for (const state of [configuration, fold([read(undefined)], runnable)])
      expect(managedLoadReducer(state, refreshed(1, RECORD))).toBe(state);
  });

  test("shows the newer of two that overlap, whichever lands first", () => {
    const both = [started(1), started(2)];
    const older = refreshed(1, ROTATED);
    const newer = refreshed(2, NEWER);
    expect(shown([...both, older, newer])).toBe(NEWER);
    expect(shown([...both, newer, older])).toBe(NEWER);
  });

  test.each<[string, ManagedLoadAction]>([
    ["an adopted write", { type: "record-adopted", record: NEWER }],
    ["a backup", { type: "backup-marked", marker: MARKER }],
    [
      "a reloaded local state",
      { type: "local-state-reloaded", localState: LOCAL },
    ],
    ["a requested read", { type: "record-read-requested" }],
  ])("started before %s does not undo it, and one after lands", (_, change) => {
    const changed = fold([started(1), started(2), change], runnable);
    for (const refresh of [1, 2])
      expect(managedLoadReducer(changed, refreshed(refresh, ROTATED))).toBe(
        changed,
      );
    expect(shown([started(3), refreshed(3, ROTATED)], changed)).toBe(ROTATED);
  });

  test("is not undone by a read asked for before it started", () => {
    const newer = [started(1), refreshed(1, NEWER)];
    expect(shown([...newer, read(RECORD)], MANAGED_LOAD_INITIAL)).toBe(NEWER);
    const requested = fold([{ type: "record-read-requested" }], runnable);
    expect(shown([...newer, read(ROTATED)], requested)).toBe(NEWER);
    expect(shown([...newer, { type: "record-read-failed" }], requested)).toBe(
      NEWER,
    );
    expect(
      shown([...newer, { type: "record-read-requested" }, read(ROTATED)]),
    ).toBe(ROTATED);
  });
});

describe("an edited configuration", () => {
  test("replaces the configuration on its own page", () => {
    const edited = { ...CONFIGURATION, label: "Renamed" };
    expect(
      fold(
        [{ type: "configuration-edited", configuration: edited }],
        configuration,
      ),
    ).toEqual({ ...configuration, configuration: edited });
  });

  test("changes nothing elsewhere", () => {
    expect(
      managedLoadReducer(runnable, {
        type: "configuration-edited",
        configuration: CONFIGURATION,
      }),
    ).toBe(runnable);
  });
});
