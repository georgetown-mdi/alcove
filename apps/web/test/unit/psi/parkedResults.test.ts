import { describe, expect, test } from "vitest";

import {
  PARKED_RESULTS_RETENTION_DAYS,
  PARKED_RESULTS_VERSION,
  appendParkedResults,
  parkedResultsExpiryMs,
  parseParkedResults,
  retainParkedResults,
  runReceiptFileName,
  runResultsFileName,
  withColumnNotes,
  withoutRunFilesNote,
} from "../../../src/psi/parkedResults.js";

import type {
  ParkedResults,
  ParkedRunResults,
} from "../../../src/psi/parkedResults.js";

/**
 * The shape, the retention rule, and the append of what a scheduled run leaves
 * for the operator's next visit. The IndexedDB half that applies these is
 * exercised against real Chromium in test/browser/managedExchangeStore.test.ts.
 */

const DAY_MS = 86_400_000;
const RUN_AT = "2026-03-01T09:00:00.000Z";
const LABEL = "Riverbend quarterly";

function parked(runAt = RUN_AT): ParkedRunResults {
  return {
    kind: "results",
    runAt,
    fileName: runResultsFileName(LABEL, runAt),
    csv: new Blob(["id,value\n1,a\n"], { type: "text/csv" }),
    matchedRecordCount: 1,
  };
}

const RECORD_FILES = {
  record: { fileName: "alcove-record-a.json", content: '{"a":1}\n' },
  keys: { fileName: "alcove-record-a.keys.json", content: '{"k":1}\n' },
};

/** The files an earlier version kept, which wrote the terms beside the record. */
const RECORD_FILES_WITH_TERMS_FILE = {
  ...RECORD_FILES,
  terms: { fileName: "alcove-record-a.terms.json", content: '{"t":1}\n' },
};

function results(...entries: ParkedResults["entries"]): ParkedResults {
  return { version: PARKED_RESULTS_VERSION, entries };
}

describe("what a stored set of parked results admits", () => {
  test("round-trips a parked run and a refused one", () => {
    const value = results(parked(), {
      kind: "storage-refused",
      runAt: "2026-03-08T09:00:00.000Z",
    });
    expect(parseParkedResults(value)).toEqual(value);
  });

  test("round-trips a run written to the granted folder, holding no rows", () => {
    const value = results({
      kind: "written",
      runAt: RUN_AT,
      fileName: runResultsFileName(LABEL, RUN_AT),
      directoryName: "Riverbend results",
      matchedRecordCount: 1,
    });
    expect(parseParkedResults(value)).toEqual(value);
  });

  test("round-trips the reason a granted folder did not take a run's results", () => {
    for (const fallback of ["ungranted", "write-failed"] as const) {
      const value = results({ ...parked(), fallback });
      expect(parseParkedResults(value)).toEqual(value);
    }
    expect(() =>
      parseParkedResults({
        version: PARKED_RESULTS_VERSION,
        entries: [{ ...parked(), fallback: "elsewhere" }],
      }),
    ).toThrow();
  });

  test("round-trips a run's signed receipt, kept or written, beside results or on its own", () => {
    const kept = {
      kind: "kept" as const,
      fileName: runReceiptFileName(LABEL, RUN_AT),
      receipt: new Blob(["{}"], { type: "application/json" }),
    };
    const written = {
      kind: "written" as const,
      fileName: runReceiptFileName(LABEL, RUN_AT),
      directoryName: "Riverbend results",
    };
    for (const receipt of [kept, written]) {
      for (const value of [
        results({ ...parked(), receipt }),
        results({ kind: "receipt", runAt: RUN_AT, receipt }),
        results({
          kind: "too-large",
          runAt: RUN_AT,
          resultBytes: 1,
          receipt,
        }),
        results({
          kind: "written",
          runAt: RUN_AT,
          fileName: runResultsFileName(LABEL, RUN_AT),
          directoryName: "Riverbend results",
          receipt,
        }),
        results({ kind: "storage-refused", runAt: RUN_AT, receipt }),
      ])
        expect(parseParkedResults(value)).toEqual(value);
    }
    expect(() =>
      parseParkedResults(
        results({
          kind: "receipt",
          runAt: RUN_AT,
          receipt: { ...kept, receipt: "{}" },
        } as unknown as ParkedRunResults),
      ),
    ).toThrow();
    expect(() =>
      parseParkedResults(
        results({
          kind: "receipt",
          runAt: RUN_AT,
        } as unknown as ParkedRunResults),
      ),
    ).toThrow();
  });

  test("round-trips a refused run whose receipt was not kept either", () => {
    const value = results({
      kind: "storage-refused",
      runAt: RUN_AT,
      receiptNotKept: true,
    });
    expect(parseParkedResults(value)).toEqual(value);
    expect(() =>
      parseParkedResults(
        results({
          kind: "storage-refused",
          runAt: RUN_AT,
          receiptNotKept: false,
        } as unknown as ParkedRunResults),
      ),
    ).toThrow();
  });

  test("round-trips why the folder does not hold a run's record, on any shape of entry", () => {
    const entries: ParkedResults["entries"] = [
      {
        kind: "written",
        runAt: "2026-03-01T09:00:00.000Z",
        fileName: "alcove-results.csv",
        directoryName: "Riverbend results",
        recordNotWritten: "write-failed",
      },
      {
        kind: "storage-refused",
        runAt: "2026-03-02T09:00:00.000Z",
        recordNotWritten: "ungranted",
      },
      {
        kind: "record-not-written",
        runAt: "2026-03-03T09:00:00.000Z",
        recordNotWritten: "write-failed",
        disclosureNotFiled: true,
        stopped: true,
        attended: true,
      },
    ];
    expect(parseParkedResults(results(...entries))).toEqual(
      results(...entries),
    );
    expect(() =>
      parseParkedResults({
        version: PARKED_RESULTS_VERSION,
        entries: [
          { kind: "record-not-written", runAt: "2026-03-03T09:00:00.000Z" },
        ],
      }),
    ).toThrow();
  });

  test("round-trips where the folder took a run's record, only where it refused the results", () => {
    const recordWritten = {
      fileName: "alcove-record-a.json",
      directoryName: "Riverbend results",
    };
    const value = results(
      { ...parked(), recordWritten },
      { kind: "storage-refused", runAt: RUN_AT, recordWritten },
      { kind: "too-large", runAt: RUN_AT, resultBytes: 1, recordWritten },
    );
    expect(parseParkedResults(value)).toEqual(value);
    for (const entry of [
      { kind: "storage-refused", recordWritten: { fileName: "a" } },
      {
        kind: "storage-refused",
        recordWritten: { ...recordWritten, directoryName: "" },
      },
      {
        kind: "written",
        fileName: "alcove-results.csv",
        directoryName: "Riverbend results",
        recordWritten,
      },
    ])
      expect(() =>
        parseParkedResults(results({ ...entry, runAt: RUN_AT } as never)),
      ).toThrow();
  });

  test("round-trips a run's record files beside its results, an earlier version's terms file with them", () => {
    for (const recordFiles of [RECORD_FILES, RECORD_FILES_WITH_TERMS_FILE]) {
      const value = results({
        ...parked(),
        fallback: "ungranted",
        recordNotWritten: "ungranted",
        recordFiles,
      });
      expect(parseParkedResults(value)).toEqual(value);
    }
    const { keys: _keys, ...withoutKeys } = RECORD_FILES;
    for (const recordFiles of [
      withoutKeys,
      { ...RECORD_FILES, receipt: RECORD_FILES.record },
      { ...RECORD_FILES, keys: { fileName: "", content: "{}" } },
    ])
      expect(() =>
        parseParkedResults(results({ ...parked(), recordFiles } as never)),
      ).toThrow();
  });

  test("round-trips a run's record files beside the note of results in the folder", () => {
    const written = {
      kind: "written" as const,
      runAt: RUN_AT,
      fileName: "alcove-results.csv",
      directoryName: "Riverbend results",
      recordNotWritten: "write-failed" as const,
    };
    const value = results({ ...written, recordFiles: RECORD_FILES });
    expect(parseParkedResults(value)).toEqual(value);
    const { keys: _keys, ...withoutKeys } = RECORD_FILES;
    // No earlier version kept a terms file on this shape.
    for (const recordFiles of [withoutKeys, RECORD_FILES_WITH_TERMS_FILE])
      expect(() =>
        parseParkedResults(results({ ...written, recordFiles } as never)),
      ).toThrow();
  });

  test("rejects a run's record files on every entry of a run whose results are not kept", () => {
    const entries: ParkedResults["entries"] = [
      { kind: "storage-refused", runAt: RUN_AT },
      { kind: "too-large", runAt: RUN_AT, resultBytes: 1 },
      {
        kind: "receipt",
        runAt: RUN_AT,
        receipt: {
          kind: "written",
          fileName: "alcove-receipt.json",
          directoryName: "Riverbend results",
        },
      },
      {
        kind: "record-not-written",
        runAt: RUN_AT,
        recordNotWritten: "ungranted",
      },
      { kind: "files-not-kept", runAt: RUN_AT },
      { kind: "files-not-downloaded", runAt: RUN_AT, files: ["result"] },
    ];
    for (const entry of entries) {
      expect(parseParkedResults(results(entry))).toEqual(results(entry));
      expect(() =>
        parseParkedResults(
          results({ ...entry, recordFiles: RECORD_FILES } as never),
        ),
      ).toThrow();
    }
  });

  test("rejects a files-not-kept entry that holds any of the files", () => {
    const entry = {
      kind: "files-not-kept",
      runAt: RUN_AT,
      resultsNotKept: true,
    };
    const stored = (value: object) => ({
      version: PARKED_RESULTS_VERSION,
      entries: [value],
    });
    expect(parseParkedResults(stored(entry))).toEqual(stored(entry));
    for (const extra of [
      { csv: new Blob(["a"]) },
      { matchedRecordCount: 1 },
      { pairTableFactors: { local: 12_345, partner: 678 } },
      { directoryName: "Riverbend" },
    ])
      expect(() =>
        parseParkedResults(stored({ ...entry, ...extra })),
      ).toThrow();
  });

  test("rejects a files-not-downloaded entry that names no file, or holds more than names", () => {
    const entry = {
      kind: "files-not-downloaded",
      runAt: RUN_AT,
      files: ["result", "record", "keys", "receipt"],
      fallback: "write-failed",
      stopped: true,
    };
    const stored = (value: object) => ({
      version: PARKED_RESULTS_VERSION,
      entries: [value],
    });
    expect(parseParkedResults(stored(entry))).toEqual(stored(entry));
    for (const change of [
      { files: [] },
      { files: ["alcove-results.csv"] },
      { csv: new Blob(["a"]) },
      { fileName: "alcove-results.csv" },
      { matchedRecordCount: 1 },
      { pairTableFactors: { local: 12_345, partner: 678 } },
      { directoryName: "Riverbend" },
    ])
      expect(() =>
        parseParkedResults(stored({ ...entry, ...change })),
      ).toThrow();
  });

  test("rejects a written entry that names no folder to have written to", () => {
    expect(() =>
      parseParkedResults({
        version: PARKED_RESULTS_VERSION,
        entries: [
          {
            kind: "written",
            runAt: RUN_AT,
            fileName: runResultsFileName(LABEL, RUN_AT),
            directoryName: "",
          },
        ],
      }),
    ).toThrow();
  });

  test("round-trips a run whose results were larger than this browser keeps", () => {
    const value = results({
      kind: "too-large",
      runAt: RUN_AT,
      resultBytes: 210_000_000,
      matchedRecordCount: 4_000_000,
    });
    expect(parseParkedResults(value)).toEqual(value);
  });

  test("round-trips the folder outcome a result above the bound met", () => {
    for (const fallback of ["ungranted", "write-failed"] as const) {
      const value = results({
        kind: "too-large",
        runAt: RUN_AT,
        resultBytes: 210_000_000,
        fallback,
      });
      expect(parseParkedResults(value)).toEqual(value);
    }
    expect(() =>
      parseParkedResults(
        results({
          kind: "too-large",
          runAt: RUN_AT,
          resultBytes: 210_000_000,
          fallback: "elsewhere",
        } as never),
      ),
    ).toThrow();
  });

  test("round-trips the counts a run declared, on any shape of entry", () => {
    const pairTableFactors = { local: 12_000, partner: 9_000 };
    const value = results(
      { ...parked(), pairTableFactors },
      {
        kind: "too-large",
        runAt: "2026-03-08T09:00:00.000Z",
        resultBytes: 210_000_000,
        pairTableFactors,
      },
    );
    expect(parseParkedResults(value)).toEqual(value);
    expect(() =>
      parseParkedResults(
        results({
          ...parked(),
          pairTableFactors: { local: 12_000.5, partner: 9_000 },
        }),
      ),
    ).toThrow();
  });

  test("round-trips what a run says of its columns, on its entry or as one of its own", () => {
    const columnNotes = ['This run saved the columns it used: ... "dob".'];
    const value = results(
      { ...parked(), columnNotes },
      {
        kind: "column-notes",
        runAt: "2026-03-08T09:00:00.000Z",
        columnNotes,
      },
    );
    expect(parseParkedResults(value)).toEqual(value);
    for (const none of [[], [""]])
      expect(() =>
        parseParkedResults(
          results({ kind: "column-notes", runAt: RUN_AT, columnNotes: none }),
        ),
      ).toThrow();
  });

  test("rejects an unrecognized version rather than migrating it", () => {
    expect(() =>
      parseParkedResults({
        version: "alcove-parked-results/v3",
        entries: [],
      }),
    ).toThrow();
  });

  test("rejects an unknown key, in the envelope and in an entry", () => {
    expect(() =>
      parseParkedResults({ ...results(), retainedUntil: "whenever" }),
    ).toThrow();
    expect(() =>
      parseParkedResults(
        results({ ...parked(), partnerName: "Riverbend" } as never),
      ),
    ).toThrow();
  });

  test("rejects an entry whose results are not bytes this build can hand over", () => {
    // The stored CSV is a Blob and nothing else: a string would download as a
    // file of the word rather than the results, and there is no reading of it
    // that recovers the run.
    expect(() =>
      parseParkedResults(results({ ...parked(), csv: "id,value" } as never)),
    ).toThrow();
  });

  test("rejects a run instant that is not one, so nothing unplaceable is offered", () => {
    expect(() =>
      parseParkedResults(results({ ...parked(), runAt: "last Tuesday" })),
    ).toThrow();
  });
});

describe("the retention the surface states", () => {
  const runAtMs = Date.parse(RUN_AT);

  test("is counted from the run itself", () => {
    expect(parkedResultsExpiryMs(parked())).toBe(
      runAtMs + PARKED_RESULTS_RETENTION_DAYS * DAY_MS,
    );
  });

  test("keeps an entry up to it and drops it past it, on every application", () => {
    const value = results(parked());
    const expiry = runAtMs + PARKED_RESULTS_RETENTION_DAYS * DAY_MS;
    expect(retainParkedResults(value, expiry - 1).entries).toHaveLength(1);
    expect(retainParkedResults(value, expiry).entries).toHaveLength(0);
    expect(retainParkedResults(value, expiry + DAY_MS).entries).toHaveLength(0);
  });

  test("takes a run's record files with its results, or with the note of them", () => {
    const expiry = runAtMs + PARKED_RESULTS_RETENTION_DAYS * DAY_MS;
    for (const value of [
      results({ ...parked(), recordFiles: RECORD_FILES }),
      results({
        kind: "written",
        runAt: RUN_AT,
        fileName: "alcove-results.csv",
        directoryName: "Riverbend results",
        recordFiles: RECORD_FILES,
      }),
    ]) {
      expect(retainParkedResults(value, expiry - 1)).toEqual(value);
      expect(retainParkedResults(value, expiry).entries).toEqual([]);
    }
  });

  test("holds the refused state exactly as long as results themselves", () => {
    // The state is what the operator meets in place of the results, so it goes
    // when they would have: leaving it longer would report a run as unstored
    // after every other run had aged out.
    const refusal = results({ kind: "storage-refused", runAt: RUN_AT });
    const expiry = runAtMs + PARKED_RESULTS_RETENTION_DAYS * DAY_MS;
    expect(retainParkedResults(refusal, expiry - 1).entries).toHaveLength(1);
    expect(retainParkedResults(refusal, expiry).entries).toHaveLength(0);
  });

  test("holds the too-large state exactly as long, without re-deriving the rule", () => {
    const tooLarge = results({
      kind: "too-large",
      runAt: RUN_AT,
      resultBytes: 210_000_000,
    });
    const expiry = runAtMs + PARKED_RESULTS_RETENTION_DAYS * DAY_MS;
    expect(retainParkedResults(tooLarge, expiry - 1).entries).toHaveLength(1);
    expect(retainParkedResults(tooLarge, expiry).entries).toHaveLength(0);
  });

  test("drops an entry whose run instant can be held to no retention at all", () => {
    // A bare-offset instant is read differently on every machine, so the schema
    // admits only a UTC designator; a value that slipped past it is content at
    // rest nothing bounds, which is the one outcome the rule exists to prevent.
    const undatable = results({
      ...parked(),
      runAt: "2026-03-01T09:00:00.000+05:00",
    });
    expect(retainParkedResults(undatable, Date.parse(RUN_AT)).entries).toEqual(
      [],
    );
  });

  test("returns the same set untouched when nothing has aged out", () => {
    const value = results(parked());
    expect(retainParkedResults(value, runAtMs + DAY_MS)).toBe(value);
  });
});

describe("adding a run's entry", () => {
  test("starts a set where there is none, and keeps run order", () => {
    const first = appendParkedResults(undefined, parked());
    const second = appendParkedResults(
      first,
      parked("2026-03-08T09:00:00.000Z"),
    );
    expect(second.entries.map((entry) => entry.runAt)).toEqual([
      RUN_AT,
      "2026-03-08T09:00:00.000Z",
    ]);
  });

  test("replaces the entry for a run already recorded, so one run leaves one row", () => {
    const parkedRun = appendParkedResults(undefined, parked());
    const refused = appendParkedResults(parkedRun, {
      kind: "storage-refused",
      runAt: RUN_AT,
    });
    expect(refused.entries).toEqual([
      { kind: "storage-refused", runAt: RUN_AT },
    ]);
  });

  test("keeps the run's place where a later run is already recorded", () => {
    const later = parked("2026-03-08T09:00:00.000Z");
    const both = appendParkedResults(
      appendParkedResults(undefined, parked()),
      later,
    );
    const refused = { kind: "storage-refused", runAt: RUN_AT } as const;
    expect(appendParkedResults(both, refused).entries).toEqual([
      refused,
      later,
    ]);
  });
});

describe("adding what a run says of its columns", () => {
  const columnNotes = ["This run saved the columns it used."];

  test("goes on the entry the run left, whatever it holds", () => {
    const later = parked("2026-03-08T09:00:00.000Z");
    expect(
      withColumnNotes(results(parked(), later), RUN_AT, columnNotes).entries,
    ).toEqual([{ ...parked(), columnNotes }, later]);
  });

  test("is an entry of its own where the run left none", () => {
    const entry = { kind: "column-notes", runAt: RUN_AT, columnNotes } as const;
    const later = parked("2026-03-08T09:00:00.000Z");
    expect(withColumnNotes(undefined, RUN_AT, columnNotes).entries).toEqual([
      entry,
    ]);
    expect(
      withColumnNotes(results(later), RUN_AT, columnNotes).entries,
    ).toEqual([later, entry]);
  });
});

describe("removing the note of files that were not downloaded", () => {
  const note = {
    kind: "files-not-downloaded",
    runAt: RUN_AT,
    files: ["result"],
  } as const;

  test("leaves nothing where it was the only entry", () => {
    expect(
      withoutRunFilesNote(appendParkedResults(undefined, note), RUN_AT),
    ).toBeUndefined();
  });

  test("leaves every other run's entry, and another entry of the run's", () => {
    const later = { ...note, runAt: "2026-03-08T09:00:00.000Z" };
    const both = appendParkedResults(
      appendParkedResults(undefined, note),
      later,
    );
    expect(withoutRunFilesNote(both, RUN_AT)?.entries).toEqual([later]);
    const kept = appendParkedResults(undefined, parked());
    expect(withoutRunFilesNote(kept, RUN_AT)).toEqual(kept);
  });
});

describe("the name a run's results file takes", () => {
  test("holds the label and the run, so neither two runs nor two exchanges collide", () => {
    expect(runResultsFileName(LABEL, RUN_AT)).toBe(
      "alcove-results-Riverbend-quarterly-2026-03-01T09-00-00-000Z.csv",
    );
    expect(runResultsFileName(LABEL, "2026-03-08T09:00:00.000Z")).not.toBe(
      runResultsFileName(LABEL, RUN_AT),
    );
    expect(runResultsFileName("Northside pilot", RUN_AT)).not.toBe(
      runResultsFileName(LABEL, RUN_AT),
    );
  });

  test("reduces the label to ASCII letters and digits, so no label reaches the folder as typed", () => {
    // A path separator, a traversal segment, and a leading dot all reduce: the
    // name is written into a folder the operator granted.
    expect(runResultsFileName("../etc/passwd", RUN_AT)).toBe(
      "alcove-results-etc-passwd-2026-03-01T09-00-00-000Z.csv",
    );
    expect(runResultsFileName("Riverbend / Q3 (2026)", RUN_AT)).toBe(
      "alcove-results-Riverbend-Q3-2026-2026-03-01T09-00-00-000Z.csv",
    );
  });

  test("omits the label where it reduces to nothing, rather than standing a hyphen in for it", () => {
    for (const label of ["", "   ", "......", "月次"])
      expect(runResultsFileName(label, RUN_AT)).toBe(
        "alcove-results-2026-03-01T09-00-00-000Z.csv",
      );
  });

  test("truncates a long label, keeping the run stamp whole", () => {
    const name = runResultsFileName("R".repeat(120), RUN_AT);
    expect(name).toBe(
      `alcove-results-${"R".repeat(40)}-2026-03-01T09-00-00-000Z.csv`,
    );
  });

  test("names the run's signed receipt the same way, so the two sort together", () => {
    expect(runReceiptFileName(LABEL, RUN_AT)).toBe(
      "alcove-receipt-Riverbend-quarterly-2026-03-01T09-00-00-000Z.json",
    );
    expect(runReceiptFileName("../etc/passwd", RUN_AT)).toBe(
      "alcove-receipt-etc-passwd-2026-03-01T09-00-00-000Z.json",
    );
    expect(runReceiptFileName("", RUN_AT)).toBe(
      "alcove-receipt-2026-03-01T09-00-00-000Z.json",
    );
  });
});
