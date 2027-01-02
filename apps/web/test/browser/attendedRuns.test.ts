/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  beginAttendedRun,
  clearHeldRuns,
  dropRunsOfRemovedExchange,
  heldRuns,
  leaveAttendedRun,
  noteHeldFileDownloaded,
  resetAttendedRuns,
  subscribeAttendedRuns,
} from "@recurring/attendedRuns";
import {
  clearManagedExchanges,
  createManagedExchange,
  deleteManagedExchange,
} from "@psi/managed/managedExchangeStore";
import { clearParkedResults, readParkedResults } from "@psi/parkedResultsStore";
import {
  enterManagedWindowRun,
  noteManagedRunCaller,
} from "@psi/managed/managedWindowRuns";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";

import { flushPendingUpdates } from "./renderApp";

import type { RunFile, RunFilesToHold } from "@recurring/attendedRuns";
import type { RunFileKind } from "@psi/parkedResults";

/**
 * The files this window holds of the runs a person started, against Chromium's
 * own object URLs, `beforeunload` and IndexedDB: what each step of a run offers,
 * asks before, and notes for a later visit.
 */

const NONE = { kind: "none" };

let id: string;

beforeEach(async () => {
  await clearManagedExchanges();
  ({ id } = await createManagedExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
  }));
});

afterEach(async () => {
  vi.restoreAllMocks();
  resetAttendedRuns();
  await flushPendingUpdates();
  await clearManagedExchanges();
});

function runFile(kind: RunFileKind): RunFile {
  return {
    kind,
    fileName: `alcove-${kind}`,
    url: URL.createObjectURL(new Blob([kind])),
  };
}

/** A completed run's files, left to this window alone. */
function completed(overrides: Partial<RunFilesToHold> = {}): RunFilesToHold {
  return {
    runAt: new Date().toISOString(),
    stopped: false,
    files: [runFile("result")],
    toFolder: [],
    onScreen: false,
    ...overrides,
  };
}

/** The kinds this window offers, run by run. */
function offered(): Array<Array<RunFileKind>> {
  return heldRuns(id).map((run) => run.files.map((file) => file.kind));
}

function unloadWouldBeConfirmed(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

async function revoked(url: string): Promise<boolean> {
  return fetch(url).then(
    () => false,
    () => true,
  );
}

/** What the stored notes name, run by run. */
async function noted(): Promise<Array<ReadonlyArray<RunFileKind>>> {
  const read = await readParkedResults(id);
  return read.kind !== "parked"
    ? []
    : read.results.entries.map((entry) =>
        entry.kind === "files-not-downloaded" ? entry.files : [],
      );
}

describe("closing the window", () => {
  test("is asked about while a run is under way, and then only for a file that would be lost", () => {
    expect(unloadWouldBeConfirmed()).toBe(false);
    const run = beginAttendedRun(id);
    expect(unloadWouldBeConfirmed()).toBe(true);

    run.hold(completed({ toFolder: ["result"] }));
    run.folderTook(["result"]);
    expect(unloadWouldBeConfirmed()).toBe(true);
    run.end();
    expect(unloadWouldBeConfirmed()).toBe(false);

    const other = beginAttendedRun(id);
    other.hold(completed());
    other.end();
    expect(unloadWouldBeConfirmed()).toBe(true);
    noteHeldFileDownloaded(other.key, "result");
    expect(unloadWouldBeConfirmed()).toBe(false);
  });
});

describe("the files of a run", () => {
  test("are offered and noted as the folder refuses each, without the ones it took", async () => {
    const run = beginAttendedRun(id);
    const files = (["result", "record", "keys"] as const).map(runFile);
    run.hold(completed({ files, toFolder: ["result", "record", "keys"] }));
    expect(offered()).toEqual([]);

    run.folderRefused(["record", "keys"], "ungranted");
    expect(offered()).toEqual([["record", "keys"]]);
    await expect.poll(noted).toEqual([["record", "keys"]]);

    run.folderTook(["result"]);
    run.end();
    expect(offered()).toEqual([["record", "keys"]]);
    expect(await revoked(files[0].url)).toBe(true);
    expect(await revoked(files[1].url)).toBe(false);
  });

  test("the folder never answered for are offered once the run is over", () => {
    const run = beginAttendedRun(id);
    run.hold(completed({ toFolder: ["result"] }));
    run.end();
    expect(offered()).toEqual([["result"]]);
  });

  test("stay with the completion screen until it is left, the ones in the folder with them", async () => {
    const run = beginAttendedRun(id);
    const files = (["result", "receipt"] as const).map(runFile);
    run.hold(completed({ files, toFolder: ["result"], onScreen: true }));
    run.folderTook(["result"]);
    run.end();
    expect(offered()).toEqual([]);
    expect(await revoked(files[0].url)).toBe(false);
    await expect.poll(noted).toEqual([["receipt"]]);

    leaveAttendedRun(run.key);
    expect(offered()).toEqual([["receipt"]]);
    expect(await revoked(files[0].url)).toBe(true);
  });

  test("stay offered once downloaded, and the note goes", async () => {
    const run = beginAttendedRun(id);
    run.hold(completed({ files: [runFile("record"), runFile("keys")] }));
    run.end();
    await expect.poll(noted).toEqual([["record", "keys"]]);

    const [{ key }] = heldRuns(id);
    noteHeldFileDownloaded(key, "record");
    await expect.poll(noted).toEqual([["keys"]]);
    noteHeldFileDownloaded(key, "keys");

    await expect.poll(() => readParkedResults(id)).toEqual(NONE);
    expect(offered()).toEqual([["record", "keys"]]);
    expect(unloadWouldBeConfirmed()).toBe(false);
  });

  test("are not replaced by a second run's", async () => {
    const first = beginAttendedRun(id);
    first.hold(completed({ runAt: new Date(Date.now() - 1000).toISOString() }));
    first.end();
    const second = beginAttendedRun(id);
    second.hold(completed({ files: [runFile("record"), runFile("keys")] }));
    second.end();

    expect(offered()).toEqual([["result"], ["record", "keys"]]);
    await expect.poll(noted).toEqual([["result"], ["record", "keys"]]);
  });

  test("are told to a page that reads them, which sees the same list until one changes", () => {
    const heard = vi.fn();
    const stop = subscribeAttendedRuns(heard);
    const run = beginAttendedRun(id);
    run.hold(completed());
    run.end();
    const held = heldRuns(id);
    expect(heldRuns(id)).toBe(held);
    heard.mockClear();

    noteHeldFileDownloaded(run.key, "result");

    expect(heard).toHaveBeenCalled();
    expect(heldRuns(id)).not.toBe(held);
    stop();
  });
});

describe("clearing what runs left", () => {
  test("drops the files and their URLs, and a later download puts nothing back", async () => {
    const run = beginAttendedRun(id);
    const files = [runFile("result"), runFile("receipt")];
    run.hold(completed({ files }));
    run.end();

    await clearHeldRuns(id, () => clearParkedResults(id));
    noteHeldFileDownloaded(run.key, "receipt");
    await flushPendingUpdates();

    expect(offered()).toEqual([]);
    expect(await readParkedResults(id)).toEqual(NONE);
    expect(unloadWouldBeConfirmed()).toBe(false);
    for (const { url } of files) expect(await revoked(url)).toBe(true);
  });

  test("keeps a file still being written, and notes it where the folder refuses it before the clear is done", async () => {
    const run = beginAttendedRun(id);
    const file = runFile("result");
    run.hold(completed({ files: [file], toFolder: ["result"] }));

    const cleared = clearHeldRuns(id, () => clearParkedResults(id));
    run.folderRefused(["result"], "write-failed");
    await cleared;
    run.end();

    expect(offered()).toEqual([["result"]]);
    await expect.poll(noted).toEqual([["result"]]);
    expect(await revoked(file.url)).toBe(false);
  });

  test.each([
    { answer: "takes", left: [] },
    { answer: "refuses", left: [["result"]] },
  ])(
    "drops the offered files of a run still writing its results, which the folder then $answer",
    async ({ answer, left }) => {
      const run = beginAttendedRun(id);
      const files = (["result", "record", "keys"] as const).map(runFile);
      run.hold(completed({ files, toFolder: ["result", "record", "keys"] }));
      run.folderRefused(["record", "keys"], "write-failed");
      await expect.poll(noted).toEqual([["record", "keys"]]);

      await clearHeldRuns(id, () => clearParkedResults(id));

      expect(offered()).toEqual([]);
      expect(await readParkedResults(id)).toEqual(NONE);
      expect(await revoked(files[0].url)).toBe(false);
      expect(await revoked(files[1].url)).toBe(true);
      expect(await revoked(files[2].url)).toBe(true);

      if (answer === "takes") run.folderTook(["result"]);
      else run.folderRefused(["result"], "write-failed");
      run.end();
      await flushPendingUpdates();

      expect(offered()).toEqual(left);
      await expect.poll(noted).toEqual(left);
      expect(unloadWouldBeConfirmed()).toBe(left.length > 0);
    },
  );

  test("drops an older run's files beside a run still writing", async () => {
    const older = beginAttendedRun(id);
    const old = runFile("result");
    older.hold(
      completed({
        runAt: new Date(Date.now() - 1000).toISOString(),
        files: [old],
      }),
    );
    older.end();
    const writing = beginAttendedRun(id);
    writing.hold(
      completed({ files: [runFile("record")], toFolder: ["record"] }),
    );

    await clearHeldRuns(id, () => clearParkedResults(id));
    writing.folderRefused(["record"], "write-failed");
    writing.end();

    expect(offered()).toEqual([["record"]]);
    await expect.poll(noted).toEqual([["record"]]);
    expect(await revoked(old.url)).toBe(true);
  });

  test("drops the files of a run whose folder writes are answered before it ends", async () => {
    const run = beginAttendedRun(id);
    const file = runFile("record");
    run.hold(completed({ files: [file], toFolder: ["record"] }));
    run.folderRefused(["record"], "write-failed");

    await clearHeldRuns(id, () => clearParkedResults(id));
    run.end();
    await flushPendingUpdates();

    expect(offered()).toEqual([]);
    expect(await revoked(file.url)).toBe(true);
    expect(await readParkedResults(id)).toEqual(NONE);
  });

  test("drops nothing where the store refuses it", async () => {
    const run = beginAttendedRun(id);
    run.hold(completed());
    run.end();

    await expect(
      clearHeldRuns(id, () => Promise.reject(new Error("refused"))),
    ).rejects.toThrow("refused");

    expect(offered()).toEqual([["result"]]);
    expect(await revoked(heldRuns(id)[0].files[0].url)).toBe(false);
  });

  test("leaves a run that has no files yet to hold its own", async () => {
    const run = beginAttendedRun(id);
    await clearHeldRuns(id, () => clearParkedResults(id));
    run.hold(completed());
    run.end();
    expect(offered()).toEqual([["result"]]);
  });
});

describe("removing the exchange", () => {
  test("drops its files, and a run still under way holds nothing afterwards", async () => {
    const before = beginAttendedRun(id);
    const old = runFile("result");
    before.hold(completed({ files: [old] }));
    before.end();
    const underWay = beginAttendedRun(id);

    await deleteManagedExchange(id);
    dropRunsOfRemovedExchange(id, false);
    const late = runFile("result");
    underWay.hold(completed({ files: [late] }));
    underWay.folderRefused(["result"], "write-failed");
    underWay.end();
    await flushPendingUpdates();

    expect(offered()).toEqual([]);
    expect(await revoked(old.url)).toBe(true);
    expect(await revoked(late.url)).toBe(true);
    expect(await readParkedResults(id)).toEqual(NONE);
    expect(unloadWouldBeConfirmed()).toBe(false);
  });

  test("drops a run still writing to the folder, and offers nothing it then refuses", async () => {
    const run = beginAttendedRun(id);
    const files = [runFile("result"), runFile("receipt")];
    run.hold(completed({ files, toFolder: ["result"] }));

    await deleteManagedExchange(id);
    dropRunsOfRemovedExchange(id, false);
    run.folderRefused(["result"], "write-failed");
    run.end();
    await flushPendingUpdates();

    expect(offered()).toEqual([]);
    expect(await readParkedResults(id)).toEqual(NONE);
    expect(unloadWouldBeConfirmed()).toBe(false);
    for (const { url } of files) expect(await revoked(url)).toBe(true);
  });

  test("leaves another exchange's files", () => {
    const run = beginAttendedRun(id);
    run.hold(completed());
    run.end();
    dropRunsOfRemovedExchange("another-exchange", true);
    expect(offered()).toEqual([["result"]]);
  });

  test.each([
    ["a run it said it stops, which met its partner since", true, true],
    ["a run it said goes on", false, false],
  ])("of %s: cut %s", (_name, saidItStops, cut) => {
    const stop = new AbortController();
    const listed = enterManagedWindowRun(id, stop);
    listed.enterKeyExchange();
    dropRunsOfRemovedExchange(id, saidItStops);
    expect(stop.signal.aborted).toBe(cut);
    listed.release();
  });

  test("leaves a run whose exchange with the partner is over to finish", () => {
    const run = beginAttendedRun(id);
    const stop = new AbortController();
    noteManagedRunCaller(stop, run.signal);
    const listed = enterManagedWindowRun(id, stop);
    listed.enterKeyExchange();
    run.exchangeEnded();
    dropRunsOfRemovedExchange(id, true);
    expect(stop.signal.aborted).toBe(false);
    listed.release();
    run.end();
  });

  test("cuts a scheduled run while an earlier run of the person's still writes its files", () => {
    const earlier = beginAttendedRun(id);
    const own = new AbortController();
    noteManagedRunCaller(own, earlier.signal);
    const ownListed = enterManagedWindowRun(id, own);
    ownListed.enterKeyExchange();
    earlier.exchangeEnded();
    ownListed.release();
    const scheduled = new AbortController();
    const listed = enterManagedWindowRun(id, scheduled);
    listed.enterKeyExchange();

    dropRunsOfRemovedExchange(id, true);

    expect(scheduled.signal.aborted).toBe(true);
    expect(earlier.signal.aborted).toBe(false);
    expect(own.signal.aborted).toBe(false);
    listed.release();
    earlier.end();
  });
});
