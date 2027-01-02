import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  SIGNED_RECEIPT_VERSION,
  parseDualSignedRecord,
  serializeDualSignedRecord,
  signReceiptContent,
} from "@alcove/records/signedReceipt";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  signingKeyHandleFromIdentity,
} from "@alcove/signing/signingIdentity";
import { getLogger, setDiagnosticSink } from "@alcove/untrusted-text/logger";
import { describeResolvedRunShape } from "@alcove/exchange/pairTableProjection";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { verifyDualSignedRecord } from "@alcove/records/signedReceiptVerification";

import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "../../../src/psi/managed/managedRecordBuild.js";
import { importManagedExchangeArtifact } from "../../../src/psi/managed/managedExchangeArtifact.js";

import {
  DISCLOSURE_NOT_FILED_WARNING,
  runManagedExchangeInBrowser,
} from "../../../src/psi/managed/managedRunDriver.js";
import {
  backUpUnattendedRun,
  browserScheduleTickSeams,
  droppableUnattendedNotice,
  startManagedScheduleRuntime,
} from "../../../src/psi/managed/managedScheduleRuntime.js";
import {
  getManagedExchange,
  listReadableManagedExchanges,
  markManagedBackupIfCurrent,
} from "../../../src/psi/managed/managedExchangeStore.js";
import { CLOSE_OUTCOME_WARNINGS } from "../../../src/psi/exchangeLifecycle.js";
import { exchangeRecordFiles } from "../../../src/psi/exchangeRecordFiles.js";
import { getManagedLocalState } from "../../../src/psi/managed/managedLocalState.js";
import { onScheduledRecordChange } from "../../../src/psi/managed/managedRecordChanges.js";
import { payloadReceiveTakenRunNotice } from "../../../src/psi/runWarnings.js";

import {
  parkRunResults,
  recordParkedResultsRefusal,
  recordResultsTooLarge,
  recordResultsWrittenToFolder,
  recordRunColumnNotes,
  recordRunFilesNotWritten,
  recordRunReceipt,
} from "../../../src/psi/parkedResultsStore.js";
import { MAX_PARKED_RESULT_BYTES } from "../../../src/psi/resultSizeProjection.js";

import {
  builtDisclosure,
  verifiedFromSavedFiles,
} from "../../utils/disclosureFixtures.js";

import type { BuiltExchangeRecord } from "@alcove/records/exchangeRecord";

import type {
  DualSignedRecord,
  ReceiptContent,
} from "@alcove/records/signedReceipt";

import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "../../../src/psi/managed/managedExchangeRecord.js";
import type {
  ManagedScheduleAttempt,
  ManagedScheduleTickSeams,
} from "../../../src/psi/managed/managedScheduleRunner.js";
import type { ManagedExchangeRunResult } from "../../../src/psi/managed/managedExchangeRun.js";
import type { ManagedRunDriverConfig } from "../../../src/psi/managed/managedRunDriver.js";
import type { RunOutputs } from "../../../src/psi/runOutputs.js";

const log = getLogger("managedScheduleRuntime");

/**
 * The browser half of the unattended runner: what it hands the run driver, what
 * it does with notices the driver raises, and the host loop that wakes the tick.
 * The driver itself is mocked (its own suite is managedRunDriver's), so this
 * asserts only the wiring choices that make a scheduled run the SAME run an
 * attended one is: the same entry point, the same fail-fast single-writer lock,
 * and the unattended read of the working folder.
 */

// The real module is kept for its notice constant (the sink's whole decision is
// which notice it was handed, so asserting against a copy of the text would
// assert nothing), with only the run replaced.
vi.mock(
  "../../../src/psi/managed/managedRunDriver.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    runManagedExchangeInBrowser: vi.fn(),
  }),
);
// The WASM engine the real driver module pulls in; never loaded for a run that
// is mocked.
vi.mock("@openmined/psi.js/psi_wasm_web", () => ({
  default: () => Promise.resolve({}),
}));
vi.mock("../../../src/psi/disclosureAccountingStore.js", () => ({
  readStoredDisclosureAccounting: () => Promise.resolve(undefined),
}));
// The parking store is IndexedDB, which this project has none of: its own suite
// is test/browser/managedExchangeStore.test.ts, and what is asserted here is
// which of its two writes a run reaches and with what.
vi.mock("../../../src/psi/parkedResultsStore.js", () => ({
  parkRunResults: vi.fn(),
  recordParkedResultsRefusal: vi.fn(),
  recordResultsTooLarge: vi.fn(),
  recordResultsWrittenToFolder: vi.fn(),
  recordRunColumnNotes: vi.fn(),
  recordRunReceipt: vi.fn(),
  recordRunFilesNotWritten: vi.fn(),
}));

// The record store is IndexedDB too. The backup a completed run takes reads the
// record afresh and stamps the marker through it; both are replaced here, and
// the rest of the module is kept for the reads the tick's own boundary names.
vi.mock(
  "../../../src/psi/managed/managedExchangeStore.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getManagedExchange: vi.fn(),
    markManagedBackupIfCurrent: vi.fn(),
  }),
);
// The backup marker a run reads before its rotation, to name the backup its own
// replaces, is IndexedDB as well.
vi.mock(
  "../../../src/psi/managed/managedLocalState.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getManagedLocalState: vi.fn(),
  }),
);

const mockedRun = vi.mocked(runManagedExchangeInBrowser);
const mockedRead = vi.mocked(getManagedExchange);
const mockedMark = vi.mocked(markManagedBackupIfCurrent);
const mockedLocalState = vi.mocked(getManagedLocalState);
const mockedPark = vi.mocked(parkRunResults);
const mockedRefusal = vi.mocked(recordParkedResultsRefusal);
const mockedWrittenNote = vi.mocked(recordResultsWrittenToFolder);
const mockedTooLarge = vi.mocked(recordResultsTooLarge);
const mockedReceipt = vi.mocked(recordRunReceipt);
const mockedColumnNotes = vi.mocked(recordRunColumnNotes);
const mockedRecordNote = vi.mocked(recordRunFilesNotWritten);

const RECORD = {
  id: "record-under-test",
  label: "Riverbend quarterly",
} as RunnableManagedExchangeRecord;

/** The granted working folder, as the results write reaches it: a permission state it
 * reports without prompting, and a write that either takes the bytes or throws.
 * A real directory handle needs a picker grant no unit project can summon, so
 * the handle is built to the two platform calls the delivery makes. */
function grantedFolder({
  permission = "granted",
  write,
}: {
  permission?: "granted" | "denied" | "prompt";
  write?: (fileName: string) => Promise<void>;
} = {}) {
  const written: Array<{ fileName: string; text: string }> = [];
  const handle = {
    name: "Riverbend results",
    queryPermission: () => Promise.resolve(permission),
    getFileHandle: (fileName: string, options?: { create?: boolean }) =>
      options?.create !== true &&
      !written.some((file) => file.fileName === fileName)
        ? Promise.reject(new DOMException("no such entry", "NotFoundError"))
        : Promise.resolve({
            createWritable: () =>
              Promise.resolve({
                write: async (blob: Blob) => {
                  if (write !== undefined) await write(fileName);
                  written.push({ fileName, text: await blob.text() });
                },
                close: () => Promise.resolve(),
                abort: () => Promise.resolve(),
              }),
          }),
    removeEntry: () => Promise.resolve(),
  };
  return {
    written,
    record: {
      id: RECORD.id,
      label: RECORD.label,
      workingDirectoryHandle: handle as unknown as FileSystemDirectoryHandle,
    } as RunnableManagedExchangeRecord,
  };
}

/** An attempt against `record` rather than the folderless one above. */
function attemptFor(record: RunnableManagedExchangeRecord) {
  return { ...attempt(), record };
}

const SOURCE = {
  kind: "folder" as const,
  directory: {} as FileSystemDirectoryHandle,
  attendance: "unattended" as const,
};

function attempt(
  onDataExchangeStart = () => undefined,
  onDefaultRelayEnrollment: ManagedScheduleAttempt["onDefaultRelayEnrollment"] = () =>
    undefined,
) {
  return {
    record: RECORD,
    source: SOURCE,
    peerWaitTimeoutMs: 42_000,
    onDataExchangeStart,
    onStoredSecret: () => undefined,
    onDefaultRelayEnrollment,
  };
}

/** The config the mocked driver was called with. */
function driverConfig(): ManagedRunDriverConfig {
  return mockedRun.mock.calls[0][0];
}

/** The instant the runs below stamp, which is also the instant their parked
 * results are held to their retention from. */
const RUN_AT = "2026-03-01T09:00:00.000Z";

/** The secret the runs below rotate to, which the store holds after them. */
const RUN_SECRET = generateSharedSecret();

/** A completed run as the driver reports one: the outputs it built and the
 * `succeeded` stamp it wrote. Defaults to a run whose agreed terms gave this
 * party no result table, which has nothing to park. */
function completedRun(
  outputs: RunOutputs = { kind: "withheld" },
): ManagedExchangeRunResult<RunOutputs> {
  return {
    exchange: outputs,
    lastRun: { at: RUN_AT, outcome: "succeeded" },
    lastRunSaved: true,
    rotatedSecret: RUN_SECRET,
  };
}

/** A run that produced a result table, built through the runtime's own URL
 * boundary exactly as the outputs builder does. */
function matchedRun(config: ManagedRunDriverConfig, csv = "id,value\n1,a\n") {
  return completedRun({
    kind: "matched",
    resultsUrl: config.urls.create(new Blob([csv], { type: "text/csv" })),
    matchedRecordCount: 1,
  });
}

/** A run whose result file is `sizeBytes` long. The size is stated rather than
 * allocated: the delivery weighs `Blob.size` and hands the same object on, and a
 * real allocation past the bound would cost this suite a hundred megabytes to
 * assert an integer comparison. */
function sizedRun(config: ManagedRunDriverConfig, sizeBytes: number) {
  const blob = {
    size: sizeBytes,
    type: "text/csv",
    text: () => Promise.resolve("id,value\n1,a\n"),
  } as unknown as Blob;
  return completedRun({
    kind: "matched",
    resultsUrl: config.urls.create(blob),
    matchedRecordCount: 4_000_000,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    URL: {
      createObjectURL: vi.fn((blob: Blob) => `blob:${String(blob.size)}`),
      revokeObjectURL: vi.fn(),
    },
  });
  // The feature detection the delivery gates the stored grant on; Node has no
  // File System Access API of its own.
  vi.stubGlobal("FileSystemDirectoryHandle", class {});
  // The record as the store holds it after the run: folderless unless a case
  // says otherwise, so the backup step has nowhere to write.
  mockedRead.mockResolvedValue(RECORD);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("what a scheduled attempt hands the run driver", () => {
  test("is the same entry, lock discipline, and unattended handle read an attended run takes", async () => {
    mockedRun.mockResolvedValue(completedRun());
    const controller = new AbortController();
    const onDataExchangeStart = vi.fn();
    const onDefaultRelayEnrollment = vi.fn();

    const onStoredSecret = vi.fn();

    await browserScheduleTickSeams(controller.signal).runAttempt({
      ...attempt(onDataExchangeStart, onDefaultRelayEnrollment),
      onStoredSecret,
    });

    expect(mockedRun).toHaveBeenCalledTimes(1);
    const config = driverConfig();
    expect(config.record).toBe(RECORD);
    expect(config.source).toBe(SOURCE);
    expect(config.signal).toBe(controller.signal);
    expect(config).not.toHaveProperty("onPartnerReached");
    expect(config.peerWaitTimeoutMs).toBe(42_000);
    // Fail-fast, exactly as the attended surface: a run already in progress in
    // another tab is a window this runner defers to rather than queues behind.
    expect(config.options?.lock).toEqual({ ifAvailable: true });
    // The schedule's own retry is the only one a scheduled run has.
    expect(config).not.toHaveProperty("onServerRefusalWait");
    config.options?.onDataExchangeStart?.();
    expect(onDataExchangeStart).toHaveBeenCalledTimes(1);
    config.options?.onStoredSecret?.("next-secret");
    expect(onStoredSecret).toHaveBeenCalledExactlyOnceWith("next-secret");
    config.onDefaultRelayEnrollment?.({ cause: "relay-full" });
    expect(onDefaultRelayEnrollment).toHaveBeenCalledExactlyOnceWith({
      cause: "relay-full",
    });
  });

  test("tells the open pages of an attempt that settled, however it did", async () => {
    const changed = vi.fn();
    const stopListening = onScheduledRecordChange(changed);
    const seams = browserScheduleTickSeams(new AbortController().signal);

    mockedRun.mockResolvedValueOnce(completedRun());
    await seams.runAttempt(attempt());
    expect(changed).toHaveBeenCalledTimes(1);
    mockedRun.mockRejectedValueOnce(new Error("the channel dropped"));
    await expect(seams.runAttempt(attempt())).rejects.toThrow();
    expect(changed).toHaveBeenCalledTimes(2);

    stopListening();
    mockedRun.mockResolvedValueOnce(completedRun());
    await seams.runAttempt(attempt());
    expect(changed).toHaveBeenCalledTimes(2);
  });

  test("asks before the window unloads for as long as the attempt lasts, however it settles", async () => {
    const page = new EventTarget();
    Object.assign(window, {
      addEventListener: page.addEventListener.bind(page),
      removeEventListener: page.removeEventListener.bind(page),
    });
    const unloadIsAsked = () =>
      !page.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    const duringRun: Array<boolean> = [];
    const seams = browserScheduleTickSeams(new AbortController().signal);

    mockedRun.mockImplementationOnce(() => {
      duringRun.push(unloadIsAsked());
      return Promise.resolve(completedRun());
    });
    await seams.runAttempt(attempt());
    expect(unloadIsAsked()).toBe(false);

    mockedRun.mockImplementationOnce(() => {
      duringRun.push(unloadIsAsked());
      return Promise.reject(new Error("the channel dropped"));
    });
    await expect(seams.runAttempt(attempt())).rejects.toThrow();
    expect(unloadIsAsked()).toBe(false);

    expect(duringRun).toEqual([true, true]);
  });

  test("revokes the object URLs the run's outputs were built into, however it settles", async () => {
    const controller = new AbortController();
    const seams = browserScheduleTickSeams(controller.signal);
    const built = (config: ManagedRunDriverConfig) => {
      config.urls.create(new Blob(["results"]));
      config.urls.create(new Blob(["record"]));
    };

    mockedRun.mockImplementation((config) => {
      built(config);
      return Promise.resolve(completedRun());
    });
    await seams.runAttempt(attempt());
    expect(window.URL.revokeObjectURL).toHaveBeenCalledTimes(2);

    mockedRun.mockImplementation((config) => {
      built(config);
      return Promise.reject(new Error("the channel dropped"));
    });
    await expect(seams.runAttempt(attempt())).rejects.toThrow(
      "the channel dropped",
    );
    expect(window.URL.revokeObjectURL).toHaveBeenCalledTimes(4);
  });
});

describe("what a completed unattended run leaves for the next visit", () => {
  test("parks the results file, under the run's own instant", async () => {
    mockedRun.mockImplementation((config) =>
      Promise.resolve(matchedRun(config)),
    );

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );

    expect(mockedPark).toHaveBeenCalledTimes(1);
    const [id, parked] = mockedPark.mock.calls[0];
    expect(id).toBe(RECORD.id);
    expect(parked.kind).toBe("results");
    expect(parked.runAt).toBe(RUN_AT);
    expect(parked.matchedRecordCount).toBe(1);
    expect(parked.fileName).toContain("2026-03-01");
    // The bytes are the ones the run built, not a re-read of a revoked URL.
    expect(await parked.csv.text()).toBe("id,value\n1,a\n");
    expect(mockedRefusal).not.toHaveBeenCalled();
    // And the URL is still revoked: nobody is present to download one, and the
    // parked copy is what the next visit reads.
    expect(window.URL.revokeObjectURL).toHaveBeenCalledTimes(1);
  });

  test("parks nothing for a run that produced no result table", async () => {
    // A count-only run, or one whose agreed terms give this party no output: the
    // run's own bookkeeping already states what it did, and there is no file.
    mockedRun.mockResolvedValue(completedRun());
    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );
    expect(mockedPark).not.toHaveBeenCalled();
    expect(mockedRefusal).not.toHaveBeenCalled();
  });

  test("records the refused state when this browser will not store the results", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    mockedRun.mockImplementation((config) =>
      Promise.resolve(matchedRun(config)),
    );
    mockedPark.mockRejectedValue(new Error("the quota refused it"));

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );

    // A named state under the same run instant, so the operator meets it at the
    // next visit rather than finding nothing where results should be.
    expect(mockedRefusal).toHaveBeenCalledWith(RECORD.id, {
      kind: "storage-refused",
      runAt: RUN_AT,
    });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  test("never turns a completed run into a failed attempt, however the parking goes", async () => {
    // The run rotated its secret and filed its disclosure before this point, so
    // nothing the parking does may restate the attempt's outcome.
    const error = vi.spyOn(log, "error").mockImplementation(() => undefined);
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    mockedRun.mockImplementation((config) =>
      Promise.resolve(matchedRun(config)),
    );
    mockedPark.mockRejectedValue(new Error("the quota refused it"));
    mockedRefusal.mockRejectedValue(new Error("the store is gone"));

    await expect(
      browserScheduleTickSeams(new AbortController().signal).runAttempt(
        attempt(),
      ),
    ).resolves.toMatchObject({
      lastRun: { at: RUN_AT, outcome: "succeeded" },
    });

    expect(error).toHaveBeenCalled();
    error.mockRestore();
    warn.mockRestore();
  });

  test("parks nothing for a run that failed", async () => {
    mockedRun.mockRejectedValue(new Error("the channel dropped"));
    await expect(
      browserScheduleTickSeams(new AbortController().signal).runAttempt(
        attempt(),
      ),
    ).rejects.toThrow("the channel dropped");
    expect(mockedPark).not.toHaveBeenCalled();
    expect(mockedRefusal).not.toHaveBeenCalled();
  });
});

describe("where a completed unattended run's results go", () => {
  // Each case states its own store outcome rather than inheriting the failure a
  // preceding case installed.
  beforeEach(() => {
    mockedPark.mockResolvedValue(undefined);
    mockedRefusal.mockResolvedValue(undefined);
    mockedWrittenNote.mockResolvedValue(undefined);
    mockedTooLarge.mockResolvedValue(undefined);
  });

  test("into the folder the operator granted, with nothing kept in this browser", async () => {
    const folder = grantedFolder();
    mockedRun.mockImplementation((config) =>
      Promise.resolve(matchedRun(config)),
    );

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attemptFor(folder.record),
    );

    // The results are in the folder, under the run's own instant so a later run
    // does not overwrite them.
    expect(folder.written).toHaveLength(1);
    expect(folder.written[0].fileName).toContain("2026-03-01");
    expect(folder.written[0].text).toBe("id,value\n1,a\n");
    // And the next visit is told where they went, without a second copy of the
    // rows at rest here.
    expect(mockedPark).not.toHaveBeenCalled();
    expect(mockedRefusal).not.toHaveBeenCalled();
    expect(mockedWrittenNote).toHaveBeenCalledTimes(1);
    const [id, note] = mockedWrittenNote.mock.calls[0];
    expect(id).toBe(RECORD.id);
    expect(note).toMatchObject({
      kind: "written",
      runAt: RUN_AT,
      directoryName: "Riverbend results",
      matchedRecordCount: 1,
    });
  });

  test("into this browser when the grant is not one a run with nobody present may use", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    // A grant the platform will not honour unattended, or one the operator
    // revoked: the run may query but never prompt, so the results are kept here.
    const folder = grantedFolder({ permission: "prompt" });
    mockedRun.mockImplementation((config) =>
      Promise.resolve(matchedRun(config)),
    );

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attemptFor(folder.record),
    );

    expect(folder.written).toHaveLength(0);
    expect(mockedWrittenNote).not.toHaveBeenCalled();
    expect(mockedPark).toHaveBeenCalledTimes(1);
    const [, parked] = mockedPark.mock.calls[0];
    // Named rather than reported as a plain success: the operator is owed which
    // of the two happened.
    expect(parked.fallback).toBe("ungranted");
    expect(await parked.csv.text()).toBe("id,value\n1,a\n");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  test("into this browser when the write to the granted folder throws", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const folder = grantedFolder({
      write: () => Promise.reject(new Error("the disk is full")),
    });
    mockedRun.mockImplementation((config) =>
      Promise.resolve(matchedRun(config)),
    );

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attemptFor(folder.record),
    );

    expect(folder.written).toHaveLength(0);
    expect(mockedWrittenNote).not.toHaveBeenCalled();
    expect(mockedPark).toHaveBeenCalledTimes(1);
    expect(mockedPark.mock.calls[0][1].fallback).toBe("write-failed");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  test("into this browser with no reason stated where no folder was granted", async () => {
    // The plain parking case: nothing failed, so the row says nothing about a
    // folder.
    mockedRun.mockImplementation((config) =>
      Promise.resolve(matchedRun(config)),
    );

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );

    expect(mockedWrittenNote).not.toHaveBeenCalled();
    expect(mockedPark.mock.calls[0][1].fallback).toBeUndefined();
  });

  test("never turns a completed run into a failed attempt when the written note is refused", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const folder = grantedFolder();
    mockedRun.mockImplementation((config) =>
      Promise.resolve(matchedRun(config)),
    );
    mockedWrittenNote.mockRejectedValue(new Error("the store is gone"));

    await expect(
      browserScheduleTickSeams(new AbortController().signal).runAttempt(
        attemptFor(folder.record),
      ),
    ).resolves.toMatchObject({
      lastRun: { at: RUN_AT, outcome: "succeeded" },
    });

    // The results are in the folder, so the lost note parks no second copy.
    expect(folder.written).toHaveLength(1);
    expect(mockedPark).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("the exchange record of a scheduled run", () => {
  const STAMP = "2026-03-01T08-59-58-000Z";
  const RECORD_FILES = [
    `alcove-record-${STAMP}.keys.json`,
    `alcove-record-${STAMP}.json`,
  ];
  let audit: BuiltExchangeRecord;
  let filed: boolean;

  beforeEach(async () => {
    filed = true;
    for (const store of [
      mockedPark,
      mockedRefusal,
      mockedWrittenNote,
      mockedReceipt,
      mockedRecordNote,
    ])
      store.mockResolvedValue(undefined);
    audit = await builtDisclosure({ createdAt: "2026-03-01T08:59:58.000Z" });
  });

  /** The driver reporting its record, then settling as `settle` does. */
  function disclosing(
    settle: (
      config: ManagedRunDriverConfig,
    ) => Promise<ManagedExchangeRunResult<RunOutputs>>,
  ) {
    mockedRun.mockImplementation((config) => {
      config.onDisclosureRecord?.(audit, filed);
      return settle(config);
    });
  }

  function runAttempt(record: RunnableManagedExchangeRecord) {
    return browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attemptFor(record),
    );
  }

  const recordFilesRefused = (fileName: string) =>
    fileName.startsWith("alcove-record-")
      ? Promise.reject(new Error("the disk is full"))
      : Promise.resolve();

  test("goes in the folder with its keys, stamped as the results are, and verifies from the two", async () => {
    const folder = grantedFolder();
    disclosing((config) => Promise.resolve(matchedRun(config)));

    await runAttempt(folder.record);

    expect(folder.written.map((file) => file.fileName)).toEqual([
      ...RECORD_FILES,
      `alcove-results-Riverbend-quarterly-${STAMP}.csv`,
    ]);
    const [keys, saved] = folder.written;
    expect(await verifiedFromSavedFiles(saved.text, keys.text)).toMatchObject({
      outcome: "verified",
      termsHash: "verified",
    });
    expect(mockedWrittenNote.mock.calls[0][1]).not.toHaveProperty(
      "recordNotWritten",
    );
    expect(mockedRecordNote).not.toHaveBeenCalled();
  });

  test("goes in the folder for a run with no results file, leaving no entry", async () => {
    const folder = grantedFolder();
    disclosing(() => Promise.resolve(completedRun()));

    await runAttempt(folder.record);

    expect(folder.written.map((file) => file.fileName)).toEqual(RECORD_FILES);
    expect(mockedRecordNote).not.toHaveBeenCalled();
  });

  test("goes in the folder for a run that stopped after it sent, which still fails", async () => {
    const folder = grantedFolder();
    disclosing(() => Promise.reject(new Error("the channel dropped")));

    await expect(runAttempt(folder.record)).rejects.toThrow(
      "the channel dropped",
    );

    expect(folder.written.map((file) => file.fileName)).toEqual(RECORD_FILES);
    expect(mockedRecordNote).not.toHaveBeenCalled();
  });

  test("costs the run neither its results nor its outcome where the folder refuses it, and the entry says so", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const folder = grantedFolder({ write: recordFilesRefused });
    disclosing((config) => Promise.resolve(matchedRun(config)));

    await expect(runAttempt(folder.record)).resolves.toMatchObject({
      lastRun: { at: RUN_AT, outcome: "succeeded" },
    });

    expect(folder.written.map((file) => file.fileName)).toEqual([
      `alcove-results-Riverbend-quarterly-${STAMP}.csv`,
    ]);
    expect(mockedWrittenNote.mock.calls[0][1]).toMatchObject({
      kind: "written",
      runAt: RUN_AT,
      recordNotWritten: "write-failed",
    });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  test("is kept in this browser with the results where the folder took neither", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    disclosing((config) => Promise.resolve(matchedRun(config)));

    await runAttempt(grantedFolder({ permission: "prompt" }).record);

    expect(mockedPark).toHaveBeenCalledTimes(1);
    const [, kept] = mockedPark.mock.calls[0];
    expect(kept).toMatchObject({
      fallback: "ungranted",
      recordNotWritten: "ungranted",
      recordFiles: exchangeRecordFiles(audit),
    });
    const { keys, record } = kept.recordFiles ?? {};
    expect([keys, record].map((file) => file?.fileName)).toEqual(RECORD_FILES);

    // A folder that took the keys and then failed: the two stay together.
    const partial = grantedFolder({
      write: (fileName) =>
        fileName === RECORD_FILES[0]
          ? Promise.resolve()
          : Promise.reject(new Error("the disk is full")),
    });
    await runAttempt(partial.record);
    expect(partial.written).toHaveLength(1);
    expect(mockedPark.mock.calls[1][1].recordFiles).toEqual(
      exchangeRecordFiles(audit),
    );
    warn.mockRestore();
  });

  test("is kept whole with the note of results the folder took, whichever of its files the folder refused", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    disclosing((config) => Promise.resolve(matchedRun(config)));

    for (const refused of [RECORD_FILES, [RECORD_FILES[1]]]) {
      mockedWrittenNote.mockClear();
      const folder = grantedFolder({
        write: (fileName) =>
          refused.includes(fileName)
            ? Promise.reject(new Error("the disk is full"))
            : Promise.resolve(),
      });
      await runAttempt(folder.record);

      expect(folder.written.map((file) => file.fileName)).toEqual([
        ...RECORD_FILES.filter((fileName) => !refused.includes(fileName)),
        `alcove-results-Riverbend-quarterly-${STAMP}.csv`,
      ]);
      expect(mockedWrittenNote).toHaveBeenCalledTimes(1);
      const [, note] = mockedWrittenNote.mock.calls[0];
      expect(note).toMatchObject({
        kind: "written",
        recordNotWritten: "write-failed",
        recordFiles: exchangeRecordFiles(audit),
      });
      expect(note).not.toHaveProperty("csv");
    }
    expect(mockedPark).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  test("does not cost the note of where the results are where this browser would not store the two together", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    disclosing((config) => Promise.resolve(matchedRun(config)));
    mockedWrittenNote.mockRejectedValueOnce(new Error("quota exceeded"));

    await runAttempt(grantedFolder({ write: recordFilesRefused }).record);

    expect(mockedWrittenNote).toHaveBeenCalledTimes(2);
    const [[, together], [, alone]] = mockedWrittenNote.mock.calls;
    const { recordFiles, ...note } = together;
    expect(recordFiles).toBeDefined();
    expect(alone).toEqual(note);
    expect(mockedPark).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  test("is not kept where the results are too large to keep", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    mockedTooLarge.mockResolvedValue(undefined);
    disclosing((config) =>
      Promise.resolve(sizedRun(config, MAX_PARKED_RESULT_BYTES + 1)),
    );

    await runAttempt(grantedFolder({ permission: "prompt" }).record);

    expect(mockedPark).not.toHaveBeenCalled();
    expect(mockedTooLarge).toHaveBeenCalledTimes(1);
    expect(mockedTooLarge.mock.calls[0][1]).not.toHaveProperty("recordFiles");
    warn.mockRestore();
  });

  test("is not kept in this browser where the folder took it, or none is held", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    disclosing((config) => Promise.resolve(matchedRun(config)));
    const resultsRefused = grantedFolder({
      write: (fileName) =>
        fileName.startsWith("alcove-results-")
          ? Promise.reject(new Error("the disk is full"))
          : Promise.resolve(),
    });

    await runAttempt(resultsRefused.record);
    await runAttempt(grantedFolder().record);
    await runAttempt(RECORD);

    expect(mockedPark).toHaveBeenCalledTimes(2);
    for (const [, kept] of mockedPark.mock.calls)
      expect(kept).not.toHaveProperty("recordFiles");
    expect(mockedPark.mock.calls[0][1].recordWritten).toEqual(IN_FOLDER);
    expect(mockedPark.mock.calls[1][1]).not.toHaveProperty("recordWritten");
    expect(mockedWrittenNote).toHaveBeenCalledTimes(1);
    for (const field of ["recordFiles", "recordWritten"])
      expect(mockedWrittenNote.mock.calls[0][1]).not.toHaveProperty(field);
    warn.mockRestore();
  });

  const IN_FOLDER = {
    fileName: RECORD_FILES[1],
    directoryName: "Riverbend results",
  };

  test("is said to be in the folder where no copy of the results could be kept", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    mockedTooLarge.mockResolvedValue(undefined);
    const resultsRefused = () =>
      grantedFolder({
        write: (fileName) =>
          fileName.startsWith("alcove-results-")
            ? Promise.reject(new Error("the disk is full"))
            : Promise.resolve(),
      }).record;
    disclosing((config) =>
      Promise.resolve(sizedRun(config, MAX_PARKED_RESULT_BYTES + 1)),
    );
    await runAttempt(resultsRefused());
    expect(mockedTooLarge.mock.calls.at(-1)?.[1]).toMatchObject({
      recordWritten: IN_FOLDER,
    });

    disclosing((config) => Promise.resolve(matchedRun(config)));
    mockedPark.mockRejectedValue(new Error("quota exceeded"));
    await runAttempt(resultsRefused());
    expect(mockedRefusal.mock.calls[0][1]).toEqual({
      kind: "storage-refused",
      runAt: RUN_AT,
      recordWritten: IN_FOLDER,
    });
    warn.mockRestore();
  });

  test("does not cost the results where this browser would not store the two together", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    disclosing((config) => Promise.resolve(matchedRun(config)));
    mockedPark.mockRejectedValueOnce(new Error("quota exceeded"));

    await runAttempt(grantedFolder({ permission: "prompt" }).record);

    expect(mockedPark).toHaveBeenCalledTimes(2);
    const [[, together], [, alone]] = mockedPark.mock.calls;
    const { recordFiles, ...results } = together;
    expect(recordFiles).toBeDefined();
    expect(alone).toEqual(results);
    expect(alone.recordNotWritten).toBe("ungranted");
    expect(mockedRefusal).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  test("is in no backup the run writes while this browser keeps it", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const folder = grantedFolder({
      write: (fileName) =>
        fileName.startsWith("alcove-backup-")
          ? Promise.resolve()
          : Promise.reject(new Error("the disk is full")),
    });
    mockedRead.mockResolvedValue({
      ...buildManagedExchangeRecord({
        label: RECORD.label,
        exchangeFile: composeManagedExchangeFile({
          connection: { channel: "webrtc", host: "signaling.example.org" },
          linkageTerms: getDefaultLinkageTerms("County Health Dept"),
        }),
        side: "inviter",
        sharedSecret: RUN_SECRET,
      }),
      id: RECORD.id,
      workingDirectoryHandle: folder.record.workingDirectoryHandle,
    });
    mockedMark.mockResolvedValue("marked");
    disclosing((config) => Promise.resolve(matchedRun(config)));

    await runAttempt(folder.record);

    expect(mockedPark.mock.calls[0][1].recordFiles).toBeDefined();
    expect(folder.written).toHaveLength(1);
    const [backup] = folder.written;
    expect(backup.fileName).toContain("alcove-backup-");
    for (const secret of Object.values(audit.keys.salts))
      expect(backup.text).not.toContain(secret);
    expect(backup.text).not.toContain("alcove-record-");
    warn.mockRestore();
  });

  test("is stated on the entry of results kept in this browser, and on the refused state", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const folder = grantedFolder({ permission: "prompt" });
    disclosing((config) => Promise.resolve(matchedRun(config)));
    mockedPark.mockRejectedValue(new Error("quota exceeded"));

    await runAttempt(folder.record);

    expect(mockedPark).toHaveBeenCalledTimes(2);
    expect(mockedPark.mock.calls[1][1]).toMatchObject({
      fallback: "ungranted",
      recordNotWritten: "ungranted",
    });
    expect(mockedRefusal.mock.calls[0][1]).toEqual({
      kind: "storage-refused",
      runAt: RUN_AT,
      recordNotWritten: "ungranted",
    });
    warn.mockRestore();
  });

  test("leaves an entry of its own where the run left nothing else", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const folder = grantedFolder({ write: recordFilesRefused });
    disclosing(() => Promise.resolve(completedRun()));
    await runAttempt(folder.record);
    expect(mockedRecordNote).toHaveBeenLastCalledWith(RECORD.id, {
      kind: "record-not-written",
      runAt: RUN_AT,
      recordNotWritten: "write-failed",
    });

    // The exchange completed, so a failure after it is not a stopped run.
    disclosing(() => Promise.reject(new Error("the outputs failed")));
    await expect(runAttempt(folder.record)).rejects.toThrow(
      "the outputs failed",
    );
    expect(mockedRecordNote).toHaveBeenLastCalledWith(RECORD.id, {
      kind: "record-not-written",
      runAt: audit.record.createdAt,
      recordNotWritten: "write-failed",
    });

    audit = await builtDisclosure({
      createdAt: "2026-03-01T08:59:58.000Z",
      outcome: "receipt-swap-terminated",
    });
    disclosing(() => Promise.reject(new Error("the channel dropped")));
    await expect(runAttempt(folder.record)).rejects.toThrow(
      "the channel dropped",
    );
    expect(mockedRecordNote).toHaveBeenLastCalledWith(RECORD.id, {
      kind: "record-not-written",
      runAt: audit.record.createdAt,
      recordNotWritten: "write-failed",
      stopped: true,
    });
    expect(mockedPark).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  test("is still stated where this browser would not store the run's receipt entry", async () => {
    const quiet = (["warn", "error"] as const).map((level) =>
      vi.spyOn(log, level).mockImplementation(() => undefined),
    );
    mockedReceipt.mockRejectedValue(new Error("quota exceeded"));
    const receiptOnly = (config: ManagedRunDriverConfig) => {
      const run = completedRun();
      return Promise.resolve({
        ...run,
        exchange: {
          ...run.exchange,
          receipt: {
            receiptUrl: config.urls.create(new Blob(["{}\n"])),
          },
        } as RunOutputs,
      });
    };

    disclosing(receiptOnly);
    await runAttempt(grantedFolder({ write: recordFilesRefused }).record);
    expect(mockedReceipt).toHaveBeenCalledTimes(1);
    expect(mockedRecordNote.mock.calls).toEqual([
      [
        RECORD.id,
        {
          kind: "record-not-written",
          runAt: RUN_AT,
          recordNotWritten: "write-failed",
        },
      ],
    ]);

    filed = false;
    await runAttempt(grantedFolder({ write: recordFilesRefused }).record);
    expect(mockedRecordNote.mock.calls[1][1]).toMatchObject({
      disclosureNotFiled: true,
    });

    // Nothing to say of a record the folder took.
    await runAttempt(grantedFolder().record);
    expect(mockedReceipt).toHaveBeenCalledTimes(3);
    expect(mockedRecordNote).toHaveBeenCalledTimes(2);
    for (const spy of quiet) spy.mockRestore();
  });

  test("says on every entry that the accounting refused the record", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    filed = false;
    const refusing = grantedFolder({ write: recordFilesRefused });
    disclosing(() => Promise.reject(new Error("the channel dropped")));
    await expect(runAttempt(refusing.record)).rejects.toThrow(
      "the channel dropped",
    );
    expect(mockedRecordNote.mock.calls[0][1]).toMatchObject({
      recordNotWritten: "write-failed",
      disclosureNotFiled: true,
    });

    disclosing((config) => Promise.resolve(matchedRun(config)));
    await runAttempt(grantedFolder().record);
    expect(mockedWrittenNote.mock.calls[0][1]).toMatchObject({
      disclosureNotFiled: true,
    });
    expect(mockedWrittenNote.mock.calls[0][1]).not.toHaveProperty(
      "recordNotWritten",
    );
    warn.mockRestore();
  });

  test("puts the verification keys in their own file and nowhere else", async () => {
    const logged = (["info", "warn", "error"] as const).map((level) =>
      vi.spyOn(log, level).mockImplementation(() => undefined),
    );
    const secrets = Object.values(audit.keys.salts);
    expect(secrets.length).toBeGreaterThan(0);
    const folder = grantedFolder({
      write: (fileName) =>
        fileName === RECORD_FILES[2]
          ? Promise.reject(new Error("the disk is full"))
          : Promise.resolve(),
    });
    disclosing((config) => Promise.resolve(matchedRun(config)));
    await runAttempt(folder.record);
    disclosing(() => Promise.reject(new Error("the channel dropped")));
    await expect(
      runAttempt(grantedFolder({ write: recordFilesRefused }).record),
    ).rejects.toThrow("the channel dropped");

    const elsewhere = [
      ...folder.written.filter((file) => file.fileName !== RECORD_FILES[0]),
      ...[
        mockedPark,
        mockedRefusal,
        mockedWrittenNote,
        mockedReceipt,
        mockedRecordNote,
        ...logged,
      ].flatMap((sink) => sink.mock.calls as Array<Array<unknown>>),
    ];
    const seen = elsewhere
      .flat()
      .map((value) => (value instanceof Error ? String(value) : value));
    expect(mockedRecordNote).toHaveBeenCalled();
    for (const secret of secrets)
      expect(JSON.stringify(seen)).not.toContain(secret);
    for (const spy of logged) spy.mockRestore();
  });

  test("reports the run's own failure where the note is refused too", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const error = vi.spyOn(log, "error").mockImplementation(() => undefined);
    const folder = grantedFolder({ write: recordFilesRefused });
    disclosing(() => Promise.reject(new Error("the channel dropped")));
    mockedRecordNote.mockRejectedValue(new Error("the store is gone"));

    await expect(runAttempt(folder.record)).rejects.toThrow(
      "the channel dropped",
    );
    expect(error).toHaveBeenCalled();
    warn.mockRestore();
    error.mockRestore();
  });
});

describe("a result larger than this browser keeps", () => {
  beforeEach(() => {
    mockedPark.mockResolvedValue(undefined);
    mockedRefusal.mockResolvedValue(undefined);
    mockedWrittenNote.mockResolvedValue(undefined);
    mockedTooLarge.mockResolvedValue(undefined);
  });

  test("parks nothing, cuts nothing down, and records the state in their place", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    mockedRun.mockImplementation((config) =>
      Promise.resolve(sizedRun(config, MAX_PARKED_RESULT_BYTES + 1)),
    );

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );

    expect(mockedPark).not.toHaveBeenCalled();
    expect(mockedRefusal).not.toHaveBeenCalled();
    expect(mockedTooLarge).toHaveBeenCalledTimes(1);
    const [id, tooLarge] = mockedTooLarge.mock.calls[0];
    expect(id).toBe(RECORD.id);
    expect(tooLarge).toMatchObject({
      kind: "too-large",
      runAt: RUN_AT,
      resultBytes: MAX_PARKED_RESULT_BYTES + 1,
      matchedRecordCount: 4_000_000,
    });
    expect(tooLarge.fallback).toBeUndefined();
    expect(warn.mock.calls.at(-1)?.[0]).toContain(
      "choose a working folder to keep a result this size",
    );
    warn.mockRestore();
  });

  test("names the grant it could not use with nobody present, on the state and in the log", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const folder = grantedFolder({ permission: "prompt" });
    mockedRun.mockImplementation((config) =>
      Promise.resolve(sizedRun(config, MAX_PARKED_RESULT_BYTES + 1)),
    );

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attemptFor(folder.record),
    );

    expect(mockedTooLarge.mock.calls[0][1].fallback).toBe("ungranted");
    expect(warn.mock.calls.at(-1)?.[0]).toContain("choose it again");
    warn.mockRestore();
  });

  test("names the write that failed, on the state and in the log", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const folder = grantedFolder({
      write: () => Promise.reject(new Error("the disk is full")),
    });
    mockedRun.mockImplementation((config) =>
      Promise.resolve(sizedRun(config, MAX_PARKED_RESULT_BYTES + 1)),
    );

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attemptFor(folder.record),
    );

    expect(mockedTooLarge.mock.calls[0][1].fallback).toBe("write-failed");
    expect(warn.mock.calls.at(-1)?.[0]).toContain("still exists and has room");
    warn.mockRestore();
  });

  test("still parks a result at the bound itself", async () => {
    mockedRun.mockImplementation((config) =>
      Promise.resolve(sizedRun(config, MAX_PARKED_RESULT_BYTES)),
    );

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );

    expect(mockedPark).toHaveBeenCalledTimes(1);
    expect(mockedTooLarge).not.toHaveBeenCalled();
  });

  test("goes to the granted folder, which the bound does not apply to", async () => {
    const folder = grantedFolder();
    mockedRun.mockImplementation((config) =>
      Promise.resolve(sizedRun(config, MAX_PARKED_RESULT_BYTES + 1)),
    );

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attemptFor(folder.record),
    );

    expect(folder.written).toHaveLength(1);
    expect(mockedTooLarge).not.toHaveBeenCalled();
    expect(mockedPark).not.toHaveBeenCalled();
  });

  test("never turns a completed run into a failed attempt when the state cannot be recorded", async () => {
    const error = vi.spyOn(log, "error").mockImplementation(() => undefined);
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    mockedRun.mockImplementation((config) =>
      Promise.resolve(sizedRun(config, MAX_PARKED_RESULT_BYTES + 1)),
    );
    mockedTooLarge.mockRejectedValue(new Error("the store is gone"));

    await expect(
      browserScheduleTickSeams(new AbortController().signal).runAttempt(
        attempt(),
      ),
    ).resolves.toMatchObject({
      lastRun: { at: RUN_AT, outcome: "succeeded" },
    });

    expect(error).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/the run itself completed:$/),
      expect.any(Error),
    );
    error.mockRestore();
    warn.mockRestore();
  });
});

describe("the counts a run declared", () => {
  beforeEach(() => {
    mockedPark.mockResolvedValue(undefined);
    mockedWrittenNote.mockResolvedValue(undefined);
    mockedTooLarge.mockResolvedValue(undefined);
  });

  test("are kept beside what the run left, so the next visit can project the next result", async () => {
    mockedRun.mockImplementation((config) => {
      config.onPairTableFactors?.({ local: 12_000, partner: 9_000 });
      return Promise.resolve(matchedRun(config));
    });

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );

    expect(mockedPark.mock.calls[0][1].pairTableFactors).toEqual({
      local: 12_000,
      partner: 9_000,
    });
  });

  test("reach the note of a folder write and the too-large state alike", async () => {
    const folder = grantedFolder();
    mockedRun.mockImplementation((config) => {
      config.onPairTableFactors?.({ local: 12_000, partner: 9_000 });
      return Promise.resolve(matchedRun(config));
    });
    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attemptFor(folder.record),
    );
    expect(mockedWrittenNote.mock.calls[0][1].pairTableFactors).toEqual({
      local: 12_000,
      partner: 9_000,
    });

    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    mockedRun.mockImplementation((config) => {
      config.onPairTableFactors?.({ local: 12_000, partner: 9_000 });
      return Promise.resolve(sizedRun(config, MAX_PARKED_RESULT_BYTES + 1));
    });
    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );
    expect(mockedTooLarge.mock.calls[0][1].pairTableFactors).toEqual({
      local: 12_000,
      partner: 9_000,
    });
    warn.mockRestore();
  });

  test("are absent from an entry for a run that declared none", async () => {
    // Under every cardinality but many-to-many a single record count bounds the
    // pair table, there is no product to project, and the driver reports nothing.
    mockedRun.mockImplementation((config) =>
      Promise.resolve(matchedRun(config)),
    );
    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );
    expect(mockedPark.mock.calls[0][1].pairTableFactors).toBeUndefined();
  });
});

describe("the signed receipt of a scheduled run of an exchange that signs", () => {
  beforeEach(() => {
    mockedPark.mockResolvedValue(undefined);
    mockedWrittenNote.mockResolvedValue(undefined);
    mockedTooLarge.mockResolvedValue(undefined);
    mockedReceipt.mockResolvedValue(undefined);
  });

  /** A receipt this browser's identity signed as the initiator and its
   * partner as the responder, with both certificate fingerprints. */
  async function signedReceipt() {
    const own = await generateSigningIdentity("Riverbend County");
    const partner = await generateSigningIdentity("State Education Agency");
    const content: ReceiptContent = {
      termsHash: "dGVybXNIYXNo",
      initiatorToResponderPayload: "aTJyUGF5bG9hZA",
      responderToInitiatorPayload: "cjJpUGF5bG9hZA",
      binder: "YmluZGVy",
    };
    const record: DualSignedRecord = {
      version: SIGNED_RECEIPT_VERSION,
      content,
      initiator: {
        certificate: own.certificate,
        signature: await signReceiptContent(
          await signingKeyHandleFromIdentity(own),
          content,
          "initiator",
        ),
      },
      responder: {
        certificate: partner.certificate,
        signature: await signReceiptContent(
          await signingKeyHandleFromIdentity(partner),
          content,
          "responder",
        ),
      },
    };
    return {
      record,
      ownFingerprint: await computeCertificateFingerprint(own.certificate),
      partnerFingerprint: await computeCertificateFingerprint(
        partner.certificate,
      ),
    };
  }

  /** A completed signed run whose outputs, the receipt among them, are built
   * through the runtime's own URL boundary as the outputs builder builds them. */
  function signedRun(
    config: ManagedRunDriverConfig,
    receipt: Awaited<ReturnType<typeof signedReceipt>>,
    matched: boolean,
  ) {
    const receiptOutputs = {
      receipt: {
        receiptUrl: config.urls.create(
          new Blob([serializeDualSignedRecord(receipt.record)], {
            type: "application/json",
          }),
        ),
        receiptFileName: "alcove-receipt-2026-03-01.json",
        ownFingerprint: receipt.ownFingerprint,
        partnerFingerprint: receipt.partnerFingerprint,
      },
    };
    return completedRun(
      matched
        ? {
            kind: "matched",
            resultsUrl: config.urls.create(
              new Blob(["id,value\n1,a\n"], { type: "text/csv" }),
            ),
            matchedRecordCount: 1,
            ...receiptOutputs,
          }
        : { kind: "withheld", ...receiptOutputs },
    );
  }

  /** Whether `text` is a receipt both parties' signatures verify, against
   * the fingerprints the run reported. */
  async function verifies(
    text: string,
    receipt: Awaited<ReturnType<typeof signedReceipt>>,
  ): Promise<string> {
    const report = await verifyDualSignedRecord(
      parseDualSignedRecord(JSON.parse(text)),
      {
        pinnedFingerprints: [
          receipt.ownFingerprint,
          receipt.partnerFingerprint,
        ],
        expectedTermsHash: receipt.record.content.termsHash,
        recordReceiptBinder: receipt.record.content.binder,
        expectedIdentities: [
          receipt.record.initiator.certificate.identity,
          receipt.record.responder.certificate.identity,
        ],
      },
    );
    return report.outcome;
  }

  test("is written into the granted folder beside the results, and verifies", async () => {
    const receipt = await signedReceipt();
    const folder = grantedFolder();
    mockedRun.mockImplementation((config) =>
      Promise.resolve(signedRun(config, receipt, true)),
    );

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attemptFor(folder.record),
    );

    const names = folder.written.map(({ fileName }) => fileName);
    expect(names).toEqual([
      "alcove-receipt-Riverbend-quarterly-2026-03-01T09-00-00-000Z.json",
      "alcove-results-Riverbend-quarterly-2026-03-01T09-00-00-000Z.csv",
    ]);
    expect(await verifies(folder.written[0].text, receipt)).toBe("verified");
    expect(mockedWrittenNote.mock.calls[0][1].receipt).toEqual({
      kind: "written",
      fileName: names[0],
      directoryName: "Riverbend results",
    });
    expect(mockedPark).not.toHaveBeenCalled();
    expect(mockedReceipt).not.toHaveBeenCalled();
  });

  test("is kept in this browser with the results where no folder was granted, and verifies", async () => {
    const receipt = await signedReceipt();
    mockedRun.mockImplementation((config) =>
      Promise.resolve(signedRun(config, receipt, true)),
    );

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );

    const [, parked] = mockedPark.mock.calls[0];
    expect(parked.kind).toBe("results");
    const kept = parked.receipt;
    if (kept?.kind !== "kept") throw new Error("the receipt was not kept");
    expect(kept.fileName).toBe(
      "alcove-receipt-Riverbend-quarterly-2026-03-01T09-00-00-000Z.json",
    );
    expect(await verifies(await kept.receipt.text(), receipt)).toBe("verified");
  });

  test("is kept on the refused state when this browser will not store the results", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const receipt = await signedReceipt();
    mockedRun.mockImplementation((config) =>
      Promise.resolve(signedRun(config, receipt, true)),
    );
    mockedPark.mockRejectedValue(new Error("the quota refused it"));
    mockedRefusal.mockResolvedValue(undefined);

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );

    expect(mockedRefusal).toHaveBeenCalledTimes(1);
    const [id, refused] = mockedRefusal.mock.calls[0];
    expect(id).toBe(RECORD.id);
    expect(refused.kind).toBe("storage-refused");
    expect(refused.runAt).toBe(RUN_AT);
    expect(refused.receiptNotKept).toBeUndefined();
    const kept = refused.receipt;
    if (kept?.kind !== "kept") throw new Error("the receipt was not kept");
    expect(kept.fileName).toBe(
      "alcove-receipt-Riverbend-quarterly-2026-03-01T09-00-00-000Z.json",
    );
    expect(await verifies(await kept.receipt.text(), receipt)).toBe("verified");
    warn.mockRestore();
  });

  test("is recorded as not kept when this browser will not store it either", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const receipt = await signedReceipt();
    mockedRun.mockImplementation((config) =>
      Promise.resolve(signedRun(config, receipt, true)),
    );
    mockedPark.mockRejectedValue(new Error("the quota refused it"));
    mockedRefusal
      .mockRejectedValueOnce(new Error("the quota refused the receipt"))
      .mockResolvedValue(undefined);

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );

    expect(mockedRefusal).toHaveBeenCalledTimes(2);
    expect(mockedRefusal.mock.calls[1]).toEqual([
      RECORD.id,
      { kind: "storage-refused", runAt: RUN_AT, receiptNotKept: true },
    ]);
    warn.mockRestore();
  });

  test("is kept beside a result too large to keep", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const receipt = await signedReceipt();
    mockedRun.mockImplementation((config) => {
      const run = sizedRun(config, MAX_PARKED_RESULT_BYTES + 1);
      const signed = signedRun(config, receipt, false);
      return Promise.resolve({
        ...run,
        exchange: { ...run.exchange, receipt: signed.exchange.receipt },
      });
    });

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );

    expect(mockedTooLarge.mock.calls[0][1].receipt?.kind).toBe("kept");
    warn.mockRestore();
  });

  test("of a run with no results file is filed on its own", async () => {
    const receipt = await signedReceipt();
    const folder = grantedFolder();
    mockedRun.mockImplementation((config) =>
      Promise.resolve(signedRun(config, receipt, false)),
    );

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attemptFor(folder.record),
    );

    expect(folder.written).toHaveLength(1);
    expect(await verifies(folder.written[0].text, receipt)).toBe("verified");
    expect(mockedReceipt).toHaveBeenCalledWith(RECORD.id, {
      kind: "receipt",
      runAt: RUN_AT,
      receipt: {
        kind: "written",
        fileName: folder.written[0].fileName,
        directoryName: "Riverbend results",
      },
    });
  });

  test("never turns a completed run into a failed attempt when it cannot be filed", async () => {
    const error = vi.spyOn(log, "error").mockImplementation(() => undefined);
    const receipt = await signedReceipt();
    mockedRun.mockImplementation((config) =>
      Promise.resolve(signedRun(config, receipt, false)),
    );
    mockedReceipt.mockRejectedValue(new Error("the store is gone"));

    await expect(
      browserScheduleTickSeams(new AbortController().signal).runAttempt(
        attempt(),
      ),
    ).resolves.toMatchObject({
      lastRun: { at: RUN_AT, outcome: "succeeded" },
    });
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("the backup a completed unattended run takes", () => {
  /** A granted folder holding `holding`, nothing by default, with a write
   * that takes the bytes or refuses them with `failWrite`. */
  function emptyGrantedFolder(
    failWrite?: Error,
    holding: Record<string, string> = {},
  ) {
    const files = new Map(Object.entries(holding));
    const handle = {
      name: "Riverbend exchange",
      queryPermission: () => Promise.resolve("granted"),
      requestPermission: vi.fn(() => Promise.resolve("granted")),
      getFileHandle: (fileName: string, lookup?: { create?: boolean }) => {
        if (lookup?.create !== true && !files.has(fileName))
          return Promise.reject(
            new DOMException("no such entry", "NotFoundError"),
          );
        return Promise.resolve({
          createWritable: () =>
            Promise.resolve({
              write: async (blob: Blob) => {
                if (failWrite !== undefined) throw failWrite;
                files.set(fileName, await blob.text());
              },
              close: () => Promise.resolve(),
              abort: () => Promise.resolve(),
            }),
        });
      },
      removeEntry: (fileName: string) => {
        files.delete(fileName);
        return Promise.resolve();
      },
    };
    return { files, handle };
  }

  /** The record the store holds after the rotation: runnable, holding `handle`
   * as its working folder. */
  function storedAfterRun(handle: unknown): ManagedExchangeRecord {
    return {
      ...buildManagedExchangeRecord({
        label: "Riverbend quarterly",
        exchangeFile: composeManagedExchangeFile({
          connection: { channel: "webrtc", host: "signaling.example.org" },
          linkageTerms: getDefaultLinkageTerms("County Health Dept"),
        }),
        side: "inviter",
        sharedSecret: RUN_SECRET,
      }),
      id: RECORD.id,
      workingDirectoryHandle: handle as FileSystemDirectoryHandle,
    };
  }

  test("lands in the granted folder and stamps the marker, with no prompt", async () => {
    const folder = emptyGrantedFolder();
    const stored = storedAfterRun(folder.handle);
    mockedRead.mockResolvedValue(stored);
    mockedMark.mockResolvedValue("marked");
    mockedRun.mockResolvedValue(completedRun());

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );

    const [fileName] = [...folder.files.keys()];
    expect(fileName).toMatch(
      /^alcove-backup-Riverbend-quarterly-\d{4}-\d{2}-\d{2}T\d{6}Z\.json$/,
    );
    expect(
      importManagedExchangeArtifact(folder.files.get(fileName) ?? "").record
        .sharedSecret,
    ).toBe(stored.sharedSecret);
    expect(mockedMark).toHaveBeenCalledWith(
      stored.id,
      stored.sharedSecret,
      expect.any(String),
      expect.objectContaining({
        savedAs: expect.objectContaining({ kind: "folder" }),
      }),
    );
    expect(folder.handle.requestPermission).not.toHaveBeenCalled();
  });

  test("replaces the backup the marker named before the run, and keeps every other file", async () => {
    const previous =
      "alcove-backup-Riverbend-quarterly-2026-07-07T120000Z.json";
    const folder = emptyGrantedFolder(undefined, {
      [previous]: "the previous run's backup",
      "alcove-backup-Riverbend-quarterly-2026-07-01T090000Z.json":
        "a download kept here",
    });
    mockedLocalState.mockResolvedValue({
      backup: {
        backedUpAt: "2026-07-07T12:00:00.000Z",
        savedAs: {
          kind: "folder",
          folderName: "Riverbend exchange",
          fileName: previous,
        },
      },
    });
    mockedRead.mockResolvedValue(storedAfterRun(folder.handle));
    mockedMark.mockResolvedValue("marked");
    mockedRun.mockResolvedValue(completedRun());

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );

    const names = [...folder.files.keys()];
    expect(names).toHaveLength(2);
    expect(names).not.toContain(previous);
    expect(names).toContain(
      "alcove-backup-Riverbend-quarterly-2026-07-01T090000Z.json",
    );
    expect(mockedLocalState.mock.invocationCallOrder[0]).toBeLessThan(
      mockedRun.mock.invocationCallOrder[0],
    );
  });

  test("a write that fails leaves the run's outcome and its results as they were, and the marker unstamped", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const results = grantedFolder();
    const backupFolder = emptyGrantedFolder(new Error("the disk is full"));
    mockedRead.mockResolvedValue(storedAfterRun(backupFolder.handle));
    mockedWrittenNote.mockResolvedValue(undefined);
    mockedRun.mockImplementation((config) =>
      Promise.resolve(matchedRun(config)),
    );

    await expect(
      browserScheduleTickSeams(new AbortController().signal).runAttempt(
        attemptFor(results.record),
      ),
    ).resolves.toMatchObject({
      lastRun: { at: RUN_AT, outcome: "succeeded" },
    });

    expect(results.written).toHaveLength(1);
    expect(mockedWrittenNote).toHaveBeenCalledTimes(1);
    expect(backupFolder.files.size).toBe(0);
    expect(mockedMark).not.toHaveBeenCalled();
    expect(
      warn.mock.calls.some((call) =>
        String(call[0]).includes("the write failed"),
      ),
    ).toBe(true);
    warn.mockRestore();
  });

  test("an exchange holding no folder grant takes no backup and logs nothing", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    mockedRun.mockResolvedValue(completedRun());

    expect(await backUpUnattendedRun(RECORD.id)).toEqual({ kind: "no-folder" });
    expect(mockedMark).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("the notices an unattended run can raise", () => {
  test("are not one thing: the close outcome is droppable, the unfiled disclosure is not", () => {
    const closeOutcomes = Object.values(CLOSE_OUTCOME_WARNINGS).filter(
      (warning): warning is string => warning !== undefined,
    );
    expect(closeOutcomes.length).toBeGreaterThan(0);
    for (const warning of closeOutcomes)
      expect(droppableUnattendedNotice(warning)).toBe(true);
    expect(droppableUnattendedNotice(DISCLOSURE_NOT_FILED_WARNING)).toBe(false);
    // Dropping is a positive match, so a notice this policy has never seen
    // reaches the log rather than being swallowed.
    expect(droppableUnattendedNotice("a notice added later")).toBe(false);
  });

  test("reach the diagnostic log only for the one that is not droppable", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const closeOutcome = Object.values(CLOSE_OUTCOME_WARNINGS).find(
      (warning): warning is string => warning !== undefined,
    );
    mockedRun.mockImplementation((config) => {
      config.onWarning?.(closeOutcome as string);
      config.onWarning?.(DISCLOSURE_NOT_FILED_WARNING);
      return Promise.resolve(completedRun());
    });

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][1])).toContain(
      "could not be saved to this exchange's accounting",
    );
    warn.mockRestore();
  });

  test("both notices holding the run's resolved shape reach the diagnostic log", async () => {
    // The unattended seat is the one where a widening of the match goes
    // unnoticed: nobody is watching, and the terms it resolves from are a
    // standing record, not something authored this morning. The pre-round
    // notices must leave a line behind rather than being swallowed by the drop
    // policy above, which does not name them. Asserted with the strings the
    // library actually composes, since the sink's whole decision is which
    // notice it was handed.
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const { cardinalityNotice, pairTableAdvisory } = describeResolvedRunShape({
      cardinality: "many-to-many",
      localDeduplicate: true,
      partnerDeduplicate: true,
      localRecordCount: 3163,
      localDeclaredRecordCount: 3163,
      partnerRecordCount: 3164,
      localExpectsOutput: true,
      partnerAssociationTableWithheld: false,
    });
    mockedRun.mockImplementation((config) => {
      config.onWarning?.(cardinalityNotice!);
      config.onWarning?.(pairTableAdvisory!);
      return Promise.resolve(completedRun());
    });

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );

    // Verbatim: the display boundary the sink folds them through escapes what
    // needs it, and first-party ASCII prose needs none.
    expect(warn.mock.calls.map((call) => String(call[1]))).toEqual([
      cardinalityNotice,
      pairTableAdvisory,
    ]);
    warn.mockRestore();
  });

  test("an information line reaches the diagnostic log as information, never as a warning", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const info = vi.spyOn(log, "info").mockImplementation(() => undefined);
    mockedRun.mockImplementation((config) => {
      config.onNotice?.("the path");
      return Promise.resolve(completedRun());
    });

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );

    expect(warn).not.toHaveBeenCalled();
    expect(info.mock.calls.map((call) => String(call[1]))).toContain(
      "the path",
    );
    warn.mockRestore();
    info.mockRestore();
  });

  test("the receive-list fill notice reaches the diagnostic log as information, with the partner's column names escaped once", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const info = vi.spyOn(log, "info").mockImplementation(() => undefined);
    mockedRun.mockImplementation((config) => {
      config.onNotice?.(
        payloadReceiveTakenRunNotice(
          ["back\\slash", "bell\u0007", "zip\u202e"],
          "finished",
        ),
      );
      return Promise.resolve(completedRun());
    });

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );

    expect(warn).not.toHaveBeenCalled();
    const told = info.mock.calls.filter(([, notice]) => notice !== undefined);
    expect(told).toHaveLength(1);
    const logged = String(told[0][1]);
    expect(logged).toContain('"back\\\\slash", "bell\\x07", "zip\\u202e"');
    expect(logged).not.toContain("back\\\\\\slash");
    for (const raw of ["\u0007", "\u202e"]) expect(logged).not.toContain(raw);
    warn.mockRestore();
    info.mockRestore();
  });
});

describe("what a scheduled run says of the columns it saved", () => {
  const attemptRun = () =>
    browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );

  test("is kept for the next visit, once the results are", async () => {
    mockedRun.mockImplementation((config) => {
      config.onColumnsNote?.("the columns saved");
      config.onColumnsNote?.("the cleaning not saved");
      return Promise.resolve(matchedRun(config));
    });
    await attemptRun();
    expect(mockedColumnNotes.mock.calls).toEqual([
      [RECORD.id, RUN_AT, ["the columns saved", "the cleaning not saved"]],
    ]);
    expect(mockedPark.mock.invocationCallOrder[0]).toBeLessThan(
      mockedColumnNotes.mock.invocationCallOrder[0],
    );
  });

  test("is nothing for a run that says nothing of them", async () => {
    mockedRun.mockImplementation((config) =>
      Promise.resolve(matchedRun(config)),
    );
    await attemptRun();
    expect(mockedColumnNotes).not.toHaveBeenCalled();
  });

  test("that this browser would not store does not fail the run, and is logged", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    mockedColumnNotes.mockRejectedValueOnce(new Error("the disk is full"));
    mockedRun.mockImplementation((config) => {
      config.onColumnsNote?.("the columns saved");
      return Promise.resolve(completedRun());
    });
    await expect(attemptRun()).resolves.toBeDefined();
    expect(String(warn.mock.calls[0]?.[0])).toContain(
      "would not store the note of the columns",
    );
    warn.mockRestore();
  });
});

describe("the logged line of the columns a first run took", () => {
  afterEach(() => setDiagnosticSink(undefined));

  test.each([
    [
      'a name holding `", "` reads as one name',
      ['program", "county', "zip"],
      'Your partner sent: "program"", ""county", "zip". This exchange',
    ],
    [
      "a private-key marker in one name leaves the names after it",
      ["-----BEGIN PRIVATE KEY-----MIIEvQ", "program", "county"],
      'Your partner sent: "[redacted private key]", "program", "county". ' +
        "This exchange",
    ],
  ])("%s", async (_case, columns, expected) => {
    const lines: Array<string> = [];
    log.setLevel("info", false);
    setDiagnosticSink((method, _prefix, args) => {
      lines.push([method, ...args].join(" "));
    });
    mockedRun.mockImplementation((config) => {
      config.onNotice?.(payloadReceiveTakenRunNotice(columns, "finished"));
      return Promise.resolve(completedRun());
    });

    await browserScheduleTickSeams(new AbortController().signal).runAttempt(
      attempt(),
    );

    const told = lines.filter((line) => line.includes("Your partner sent"));
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/^info /);
    expect(told[0]).toContain(expected);
    expect(told[0]).toMatch(/unless you accept the change\.$/);
  });
});

describe("the store read a wake takes", () => {
  test("is the per-entry one, never the strict list a single bad record fails", () => {
    // The strict read rejects the whole list on one unparseable entry. Nobody is
    // present at a wake to meet the read-failed recovery surface that rejection
    // routes to, so taking it here would stop every scheduled exchange in the
    // store for as long as that entry sat in it.
    expect(
      browserScheduleTickSeams(new AbortController().signal).listRecords,
    ).toBe(listReadableManagedExchanges);
  });
});

describe("the host that wakes the tick", () => {
  /** The record the paused tick below is occupying a window for. */
  const OCCUPIED = "record-occupying-its-window";

  /** A tick that resolves when the test releases it, so a second wake can be
   * driven while the first is still running. It keeps the real tick's side of
   * the contract -- the record it is running is entered in the registry the host
   * hands it, and removed when it settles -- so what this suite drives is the
   * host's half. The registry's own per-record guard is the real tick's, in
   * test/unit/psi/managedScheduleRunner.test.ts. */
  function pausedTick() {
    const registries: Array<Set<string>> = [];
    const calls: Array<() => void> = [];
    const tick = vi.fn(
      (_seams: ManagedScheduleTickSeams, inFlight: Set<string>) => {
        registries.push(inFlight);
        inFlight.add(OCCUPIED);
        return new Promise<[]>((resolve) => {
          calls.push(() => {
            inFlight.delete(OCCUPIED);
            resolve([]);
          });
        });
      },
    );
    return {
      tick,
      registries,
      release: () => calls.forEach((done) => done()),
    };
  }

  const seams = {} as ManagedScheduleTickSeams;

  test("wakes once immediately, then on the interval", async () => {
    vi.useFakeTimers();
    const tick = vi.fn(() => Promise.resolve([]));

    startManagedScheduleRuntime({
      signal: new AbortController().signal,
      intervalMs: 1000,
      tick,
      seams,
    });

    // The first wake is immediate: a launch owes the catch-up rule to every
    // record whose windows elapsed while this runtime was not running.
    await vi.advanceTimersByTimeAsync(0);
    expect(tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(tick).toHaveBeenCalledTimes(3);
  });

  test("hands every wake the one registry of unwritten windows", async () => {
    vi.useFakeTimers();
    const handed: Array<unknown> = [];
    startManagedScheduleRuntime({
      signal: new AbortController().signal,
      intervalMs: 1000,
      tick: (_seams, _inFlight, _onSettled, unwritten) => {
        handed.push(unwritten);
        return Promise.resolve([]);
      },
      seams,
    });

    await vi.advanceTimersByTimeAsync(2000);

    expect(handed).toHaveLength(3);
    expect(handed[0]).toBeInstanceOf(Map);
    expect(new Set(handed).size).toBe(1);
  });

  test("keeps waking while a window is occupied, on one registry the guard spans", async () => {
    vi.useFakeTimers();
    const { tick, registries, release } = pausedTick();

    startManagedScheduleRuntime({
      signal: new AbortController().signal,
      intervalMs: 1000,
      tick,
      seams,
    });

    await vi.advanceTimersByTimeAsync(5000);

    // Occupying a window can take the width of that window. What is held back
    // is the occupied RECORD, not the wake, so an exchange whose window opens
    // meanwhile is picked up at the next wake rather than after the occupancy
    // ends.
    expect(tick).toHaveBeenCalledTimes(6);
    // One registry, handed to every wake: that identity is what holds the
    // per-record guard across them.
    expect(new Set(registries).size).toBe(1);
    expect([...registries[registries.length - 1]]).toEqual([OCCUPIED]);

    release();
    await vi.advanceTimersByTimeAsync(0);
    // And it empties as the occupancy settles, so the record is available to
    // the wake after that -- which still comes on the interval.
    expect([...registries[0]]).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(tick).toHaveBeenCalledTimes(7);
  });

  test("stops waking once the runtime is torn down", async () => {
    vi.useFakeTimers();
    const tick = vi.fn(() => Promise.resolve([]));
    const controller = new AbortController();

    startManagedScheduleRuntime({
      signal: controller.signal,
      intervalMs: 1000,
      tick,
      seams,
    });
    await vi.advanceTimersByTimeAsync(1000);
    controller.abort();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(tick).toHaveBeenCalledTimes(2);
  });

  test("starts nothing at all on a signal that has already aborted", async () => {
    vi.useFakeTimers();
    const tick = vi.fn(() => Promise.resolve([]));
    const controller = new AbortController();
    controller.abort();

    startManagedScheduleRuntime({
      signal: controller.signal,
      intervalMs: 1000,
      tick,
      seams,
    });

    // An abort listener attached to an already-aborted signal never fires, so
    // an interval created ahead of it would survive with nothing left to clear
    // it -- for the life of the page, in a runtime that was told to stop.
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(tick).not.toHaveBeenCalled();
  });

  test("warns about a stored entry the read could not parse, naming its recovery", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const tick = vi.fn(() =>
      Promise.resolve([
        {
          id: "legacy-out-of-bounds",
          caughtUpMisses: 0,
          attempts: 0,
          skipped: "unreadable" as const,
        },
      ]),
    );

    startManagedScheduleRuntime({
      signal: new AbortController().signal,
      intervalMs: 1000,
      tick,
      seams,
    });
    await vi.advanceTimersByTimeAsync(0);

    // A skip that stands until an operator acts, so it is a warning rather than
    // the triage-level debug line the transient skips take.
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain("legacy-out-of-bounds");
    expect(line).toContain("saved exchanges list");
    warn.mockRestore();
  });

  test("reports a tick that threw rather than leaving it unhandled", async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(log, "error").mockImplementation(() => undefined);
    const tick = vi.fn(() => Promise.reject(new Error("the store is gone")));

    startManagedScheduleRuntime({
      signal: new AbortController().signal,
      intervalMs: 1000,
      tick,
      seams,
    });
    await vi.advanceTimersByTimeAsync(1000);

    expect(error).toHaveBeenCalled();
    // A failed tick does not wedge the host: the next interval wakes it again.
    expect(tick).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });
});
