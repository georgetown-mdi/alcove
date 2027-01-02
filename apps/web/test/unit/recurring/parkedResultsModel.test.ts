import { describe, expect, test } from "vitest";

import { NO_MATCH_ADVICE } from "@alcove/exchange/noMatchAdvice";

import {
  CLEAR_PARKED_RESULTS_NOTE,
  NO_PARKED_RESULTS_NOTE,
  PARKED_RESULTS_RETENTION_NOTE,
  PARKED_RESULTS_SCHEDULE_NOTE,
  UNREADABLE_PARKED_RESULTS_NOTE,
  heldRunNote,
  keptFilesClause,
  parkedResultsRows,
  parkedRowPlaces,
  projectedResultSizeWarning,
  withoutNotesOfRuns,
} from "../../../src/recurring/parkedResultsModel.js";
import {
  MAX_PARKED_RESULT_BYTES,
  RESULT_BYTES_PER_PAIR,
} from "../../../src/psi/resultSizeProjection.js";
import {
  PARKED_RESULTS_RETENTION_DAYS,
  PARKED_RESULTS_VERSION,
} from "../../../src/psi/parkedResults.js";
import { dateTimeLabel } from "../../../src/psi/formatting.js";

import type {
  ParkedResults,
  ParkedResultsFallback,
} from "../../../src/psi/parkedResults.js";

const DAY_MS = 86_400_000;

/**
 * What the operator reads about results a scheduled run left here: the row per
 * run, and the two statements the app owes them -- one before they schedule, one
 * where they collect.
 */

const EARLIER = "2026-03-01T09:00:00.000Z";
const LATER = "2026-03-08T09:00:00.000Z";

function results(): ParkedResults {
  return {
    version: PARKED_RESULTS_VERSION,
    entries: [
      {
        kind: "results",
        runAt: EARLIER,
        fileName: "alcove-results-earlier.csv",
        csv: new Blob(["id\n1\n"], { type: "text/csv" }),
        matchedRecordCount: 42,
      },
      { kind: "storage-refused", runAt: LATER },
    ],
  };
}

describe("the rows a returning operator reads", () => {
  test("put the most recent run first", () => {
    expect(parkedResultsRows(results()).map((row) => row.runAt)).toEqual([
      LATER,
      EARLIER,
    ]);
  });

  test("state the matched count of results that are there", () => {
    const row = parkedResultsRows(results())[1];
    expect(row.summary).toContain("42 matched records");
    expect(row.entry.kind).toBe("results");
    expect(row.summary).not.toContain(NO_MATCH_ADVICE);
  });

  test("say what to check where nothing matched, before the receipt", () => {
    const receipt = {
      kind: "kept",
      fileName: "alcove-receipt-a.json",
      receipt: new Blob(["{}"], { type: "application/json" }),
    } as const;
    const rows = parkedResultsRows({
      version: PARKED_RESULTS_VERSION,
      entries: [
        {
          kind: "written",
          runAt: EARLIER,
          fileName: "alcove-results-a.csv",
          directoryName: "Riverbend results",
          matchedRecordCount: 0,
          receipt,
        },
        {
          kind: "results",
          runAt: LATER,
          fileName: "alcove-results-b.csv",
          csv: new Blob(["id\n"], { type: "text/csv" }),
          matchedRecordCount: 0,
          receipt,
        },
      ],
    });
    for (const { summary } of rows)
      expect(summary).toContain(
        `${NO_MATCH_ADVICE} Its signed receipt is ready to download.`,
      );
  });

  test("state where a run's signed receipt went, after what became of its results", () => {
    const receipt = new Blob(["{}"], { type: "application/json" });
    const [written, kept, alone] = parkedResultsRows({
      version: PARKED_RESULTS_VERSION,
      entries: [
        {
          kind: "receipt",
          runAt: "2026-03-15T09:00:00.000Z",
          receipt: { kind: "kept", fileName: "alcove-receipt-c.json", receipt },
        },
        {
          kind: "results",
          runAt: LATER,
          fileName: "alcove-results-b.csv",
          csv: new Blob(["id\n1\n"], { type: "text/csv" }),
          receipt: { kind: "kept", fileName: "alcove-receipt-b.json", receipt },
        },
        {
          kind: "written",
          runAt: EARLIER,
          fileName: "alcove-results-a.csv",
          directoryName: "Riverbend results",
          receipt: {
            kind: "written",
            fileName: "alcove-receipt-a.json",
            directoryName: "Riverbend results",
          },
        },
      ],
    });
    expect(written.summary).toBe(
      "Results were written to alcove-results-a.csv in the folder you chose " +
        "(Riverbend results). Nothing of them is kept in this browser. Its " +
        "signed receipt was written to alcove-receipt-a.json in the folder " +
        "you chose (Riverbend results).",
    );
    expect(kept.summary).toBe(
      "Results ready to download. Its signed receipt is ready to download.",
    );
    expect(alone.summary).toBe(
      "This run left no results file for you. Its signed receipt is ready " +
        "to download.",
    );
  });

  test("say a run's record files are not all in the folder, and what to do", () => {
    const missing =
      "Its record and the record's keys were not both written to the folder " +
      "you chose, so you may be unable to check this " +
      "run later. The accounting of disclosures shows what the run disclosed.";
    const [stopped, noResults, bothFailed, resultsWritten] = parkedResultsRows({
      version: PARKED_RESULTS_VERSION,
      entries: [
        {
          kind: "written",
          runAt: EARLIER,
          fileName: "alcove-results-a.csv",
          directoryName: "Riverbend results",
          recordNotWritten: "write-failed",
        },
        {
          kind: "results",
          runAt: LATER,
          fileName: "alcove-results-b.csv",
          csv: new Blob(["id\n1\n"], { type: "text/csv" }),
          fallback: "ungranted",
          recordNotWritten: "ungranted",
        },
        {
          kind: "record-not-written",
          runAt: "2026-03-15T09:00:00.000Z",
          recordNotWritten: "ungranted",
        },
        {
          kind: "record-not-written",
          runAt: "2026-03-22T09:00:00.000Z",
          recordNotWritten: "write-failed",
          stopped: true,
        },
      ],
    });
    expect(resultsWritten.summary).toContain("alcove-results-a.csv");
    expect(resultsWritten.summary).toContain(
      `${missing} Check that the folder still exists and has room, or choose ` +
        "a different one.",
    );
    // The remedy is one the results already stated.
    expect(bothFailed.summary.endsWith(missing)).toBe(true);
    expect(bothFailed.summary.split("Choose the folder again")).toHaveLength(2);
    expect(noResults.summary).toBe(
      `This run left no results file for you. ${missing} Choose the folder ` +
        "again so later runs can write there.",
    );
    // A stopped run's record could not be checked whatever the folder took.
    expect(stopped.summary).toBe(
      "This run sent your columns and then stopped. Its record and the " +
        "record's keys were not both written to the folder you chose. The accounting of disclosures shows what the run disclosed. " +
        "Check that the folder still exists and has room, or choose a " +
        "different one.",
    );
  });

  test("say where the folder took a run's record whose results it refused", () => {
    const recordWritten = {
      fileName: "alcove-record-a.json",
      directoryName: "Riverbend results",
    };
    const where =
      "Its record was written to alcove-record-a.json in the folder you chose " +
      "(Riverbend results), with the record's keys.";
    const rows = parkedResultsRows({
      version: PARKED_RESULTS_VERSION,
      entries: [
        {
          kind: "results",
          runAt: "2026-03-01T09:00:00.000Z",
          fileName: "alcove-results-a.csv",
          csv: new Blob(["id\n1\n"], { type: "text/csv" }),
          fallback: "write-failed",
          recordWritten,
        },
        {
          kind: "storage-refused",
          runAt: "2026-03-08T09:00:00.000Z",
          recordWritten,
        },
        {
          kind: "too-large",
          runAt: "2026-03-15T09:00:00.000Z",
          resultBytes: 900_000_000,
          recordWritten,
        },
      ],
    });
    expect(rows).toHaveLength(3);
    for (const { summary } of rows) expect(summary).toContain(where);
  });

  test("say a run's record files are kept with its results, not that the run cannot be checked", () => {
    const file = { fileName: "alcove-record-a.json", content: "{}" };
    const kept = (
      fallback: ParkedResultsFallback,
      recordNotWritten: ParkedResultsFallback,
    ) =>
      parkedResultsRows({
        version: PARKED_RESULTS_VERSION,
        entries: [
          {
            kind: "results",
            runAt: LATER,
            fileName: "alcove-results-b.csv",
            csv: new Blob(["id\n1\n"], { type: "text/csv" }),
            fallback,
            recordNotWritten,
            recordFiles: { record: file, keys: file },
          },
        ],
      })[0].summary;
    expect(kept("ungranted", "ungranted")).toBe(
      "Results ready to download. The folder you chose could not be written " +
        "to without asking you, so the results were kept here. Choose the " +
        "folder again so later runs can write there. Its record and " +
        "the record's keys were not both written to the folder you chose, so they were kept here too.",
    );
    expect(kept("ungranted", "write-failed")).toContain(
      "so they were kept here too. The folder may hold a copy of the keys. " +
        "Check that the folder still exists",
    );
  });

  test("say where the results are and that the record files are here, for a folder that took only some", () => {
    const file = { fileName: "alcove-record-a.json", content: "{}" };
    const kept = (recordNotWritten: ParkedResultsFallback) =>
      parkedResultsRows({
        version: PARKED_RESULTS_VERSION,
        entries: [
          {
            kind: "written",
            runAt: LATER,
            fileName: "alcove-results-b.csv",
            directoryName: "Riverbend results",
            recordNotWritten,
            recordFiles: { record: file, keys: file },
          },
        ],
      })[0].summary;
    const where =
      "Results were written to alcove-results-b.csv in the folder you chose " +
      "(Riverbend results). Nothing of them is kept in this browser. Its " +
      "record and the record's keys were not both written to the folder you " +
      "chose, so both were kept in this browser, ready to download. ";
    expect(kept("write-failed")).toBe(
      where +
        "The folder may hold a copy of the keys. Check that the folder still " +
        "exists and has room, or choose a different one.",
    );
    expect(kept("ungranted")).toBe(
      where + "Choose the folder again so later runs can write there.",
    );
  });

  test("claim nothing of the accounting for a run whose record it refused", () => {
    const rows = parkedResultsRows({
      version: PARKED_RESULTS_VERSION,
      entries: [
        {
          kind: "record-not-written",
          runAt: "2026-03-01T09:00:00.000Z",
          recordNotWritten: "ungranted",
          stopped: true,
          disclosureNotFiled: true,
        },
        {
          kind: "storage-refused",
          runAt: "2026-03-08T09:00:00.000Z",
          recordNotWritten: "write-failed",
          disclosureNotFiled: true,
        },
        {
          kind: "too-large",
          runAt: "2026-03-15T09:00:00.000Z",
          resultBytes: 900_000_000,
          disclosureNotFiled: true,
        },
      ],
    });
    for (const { summary } of rows) {
      expect(summary).not.toContain("accounting");
      expect(summary).not.toContain("filed its disclosure");
    }
    expect(rows[1].summary).toContain("The run itself completed. ");
    expect(rows[0].summary).toContain("The run completed. ");
  });

  test("say what a run says of its columns, after the rest, escaped once", () => {
    const columnNotes = ['This run saved the columns it used: "a\\b\u202e".'];
    const [own, beside] = parkedResultsRows({
      version: PARKED_RESULTS_VERSION,
      entries: [
        { ...results().entries[0], columnNotes } as ParkedResults["entries"][0],
        { kind: "column-notes", runAt: LATER, columnNotes },
      ],
    });
    const shown = 'This run saved the columns it used: "a\\\\b\\u202e".';
    expect(own.summary).toBe(`This run left no results file for you. ${shown}`);
    expect(beside.summary).toMatch(/42 matched records/);
    expect(beside.summary.endsWith(` ${shown}`)).toBe(true);
  });

  test("say a run whose page was left is one the operator started", () => {
    const [completed, stopped] = parkedResultsRows({
      version: PARKED_RESULTS_VERSION,
      entries: [
        {
          kind: "record-not-written",
          runAt: EARLIER,
          recordNotWritten: "ungranted",
          stopped: true,
          attended: true,
        },
        {
          kind: "record-not-written",
          runAt: LATER,
          recordNotWritten: "ungranted",
          attended: true,
        },
      ],
    });
    expect(stopped.summary).toContain(
      "You started this run and left its page. It sent your columns and then " +
        "stopped. Its record",
    );
    expect(completed.summary).toContain(
      "You started this run and left its page before its files were written. " +
        "Its record",
    );
  });

  test("say which files of a run whose page was left were not kept, why, and what to do", () => {
    const summaries = parkedResultsRows({
      version: PARKED_RESULTS_VERSION,
      entries: [
        {
          kind: "files-not-kept",
          runAt: "2026-03-01T09:00:00.000Z",
          fallback: "ungranted",
          resultsNotKept: true,
          receiptNotKept: true,
          recordNotWritten: "ungranted",
        },
        {
          kind: "files-not-kept",
          runAt: "2026-03-08T09:00:00.000Z",
          fallback: "write-failed",
          receiptNotKept: true,
        },
        {
          kind: "files-not-kept",
          runAt: "2026-03-15T09:00:00.000Z",
          resultsNotKept: true,
        },
      ],
    })
      .map((row) => row.summary)
      .reverse();
    const completed = "The run completed, but ";
    const left =
      "You started this run and left its page before its files were written. " +
      completed;
    expect(summaries).toEqual([
      left +
        "its results and signed receipt were not kept: this browser did not " +
        "allow writing to the folder you chose. If you have no copy of the " +
        "results, run the exchange again with your partner. Choose the folder " +
        "again so later runs can write there. Its record and the record's " +
        "keys were not both written to the folder you chose, so you may be unable to check this run later. The accounting of " +
        "disclosures shows what the run disclosed.",
      left +
        "its signed receipt was not kept: writing to the folder you chose " +
        "failed. Check that the folder still exists and has room, or choose a " +
        "different one.",
      "You started this run and left its page before downloading its files. " +
        completed +
        "its files were not kept: this browser has no folder for this " +
        "exchange. If you have no copy of the results, run the exchange again " +
        "with your partner. Next time, keep the page open until you have " +
        "downloaded the files.",
    ]);
  });

  test("name the files of a run that were not downloaded, and where they are", () => {
    const summaries = parkedResultsRows({
      version: PARKED_RESULTS_VERSION,
      entries: [
        {
          kind: "files-not-downloaded",
          runAt: "2026-03-01T09:00:00.000Z",
          files: ["result", "record", "keys", "receipt"],
        },
        {
          kind: "files-not-downloaded",
          runAt: "2026-03-08T09:00:00.000Z",
          files: ["record", "keys"],
          fallback: "ungranted",
          stopped: true,
        },
        {
          kind: "files-not-downloaded",
          runAt: "2026-03-15T09:00:00.000Z",
          files: ["receipt"],
          fallback: "write-failed",
        },
      ],
    })
      .map((row) => row.summary)
      .reverse();
    const elsewhere =
      "They were kept only in the window that ran the exchange. If it is " +
      "closed, they are gone.";
    expect(summaries).toEqual([
      "Not downloaded: results, record, verification keys, and signed " +
        `receipt. ${elsewhere}`,
      "This run sent your columns and then stopped. Not downloaded: record " +
        `and verification keys. ${elsewhere} Choose the folder again so ` +
        "later runs can write there.",
      "Not downloaded: signed receipt. It was kept only in the window that " +
        "ran the exchange. If it is closed, the file is gone. Check that the " +
        "folder still exists and has room, or choose a different one.",
    ]);
  });

  test("leave out the note of a run whose files the page still offers", () => {
    const note = {
      kind: "files-not-downloaded",
      runAt: LATER,
      files: ["result"],
    } as const;
    const refused = { kind: "storage-refused", runAt: EARLIER } as const;
    const read = (...entries: ParkedResults["entries"]) =>
      ({
        kind: "parked",
        results: { version: PARKED_RESULTS_VERSION, entries },
      }) as const;
    expect(withoutNotesOfRuns(read(refused, note), [LATER])).toEqual(
      read(refused),
    );
    expect(withoutNotesOfRuns(read(refused, note), [EARLIER])).toEqual(
      read(refused, note),
    );
    expect(withoutNotesOfRuns(read(note), [LATER])).toEqual({ kind: "none" });
    expect(withoutNotesOfRuns({ kind: "unreadable" }, [LATER])).toEqual({
      kind: "unreadable",
    });
  });

  test("say beside the offered files why they are not in the folder", () => {
    expect(heldRunNote({ stopped: false, fallback: undefined })).toBe(
      undefined,
    );
    expect(heldRunNote({ stopped: true, fallback: "ungranted" })).toBe(
      "This run sent your columns and then stopped. Not written to your " +
        "folder. Choose the folder again so later runs can write there.",
    );
  });

  test("state a refusal as the run standing and the results gone, not a failed run", () => {
    const row = parkedResultsRows(results())[0];
    expect(row.summary).toContain("would not store");
    expect(row.summary).toContain("completed and filed its disclosure");
  });

  test("offer a refused run's receipt, or say it is gone with the results", () => {
    const receipt = new Blob(["{}"], { type: "application/json" });
    const [lost, kept] = parkedResultsRows({
      version: PARKED_RESULTS_VERSION,
      entries: [
        {
          kind: "storage-refused",
          runAt: EARLIER,
          receipt: { kind: "kept", fileName: "alcove-receipt-a.json", receipt },
        },
        { kind: "storage-refused", runAt: LATER, receiptNotKept: true },
      ],
    });
    expect(kept.summary).toBe(
      "This browser would not store this run's results, so they are gone. " +
        "The run itself completed and filed its disclosure. Its signed " +
        "receipt is ready to download.",
    );
    expect(lost.summary).toBe(
      "This browser would not store this run's results or its signed " +
        "receipt, so they are gone. The run itself completed and filed its " +
        "disclosure.",
    );
  });

  test("show each run's own removal date, the retention counted from its run", () => {
    const [refused, parked] = parkedResultsRows(results());
    // A week between the runs is a week between their removals: the retention is
    // per entry, not one date for the whole set.
    expect(parked.until).toBe(
      dateTimeLabel(
        new Date(Date.parse(EARLIER) + PARKED_RESULTS_RETENTION_DAYS * DAY_MS),
      ),
    );
    expect(refused.until).toBe(
      dateTimeLabel(
        new Date(Date.parse(LATER) + PARKED_RESULTS_RETENTION_DAYS * DAY_MS),
      ),
    );
  });

  test("count one matched record as one", () => {
    const rows = parkedResultsRows({
      version: PARKED_RESULTS_VERSION,
      entries: [
        {
          kind: "results",
          runAt: EARLIER,
          fileName: "alcove-results-earlier.csv",
          csv: new Blob(["id\n1\n"]),
          matchedRecordCount: 1,
        },
      ],
    });
    expect(rows[0].summary).toContain("1 matched record,");
  });
});

describe("the row shown for a run written to the granted folder", () => {
  function written(fallback?: "ungranted" | "write-failed"): ParkedResults {
    return {
      version: PARKED_RESULTS_VERSION,
      entries: [
        fallback === undefined
          ? {
              kind: "written",
              runAt: EARLIER,
              fileName: "alcove-results-earlier.csv",
              directoryName: "Riverbend results",
              matchedRecordCount: 42,
            }
          : {
              kind: "results",
              runAt: EARLIER,
              fileName: "alcove-results-earlier.csv",
              csv: new Blob(["id\n1\n"], { type: "text/csv" }),
              matchedRecordCount: 42,
              fallback,
            },
      ],
    };
  }

  test("says where the results went, and that none of them are kept here", () => {
    const row = parkedResultsRows(written())[0];
    expect(row.summary).toContain("42 matched records");
    expect(row.summary).toContain("alcove-results-earlier.csv");
    expect(row.summary).toContain("Riverbend results");
    expect(row.summary).toContain("Nothing of them is kept in this browser");
  });

  test("states a sentence where the run reported no count", () => {
    const row = parkedResultsRows({
      version: PARKED_RESULTS_VERSION,
      entries: [
        {
          kind: "written",
          runAt: EARLIER,
          fileName: "alcove-results-earlier.csv",
          directoryName: "Riverbend results",
        },
      ],
    })[0];
    expect(row.summary).toBe(
      "Results were written to alcove-results-earlier.csv in the folder you " +
        "chose (Riverbend results). Nothing of them is kept in this browser.",
    );
  });

  test("names why a granted folder did not take them, rather than reading as a plain success", () => {
    const ungranted = parkedResultsRows(written("ungranted"))[0].summary;
    expect(ungranted).toContain("ready to download");
    expect(ungranted).toContain("without asking you");
    expect(ungranted).toContain(
      "Choose the folder again so later runs can write there",
    );

    const failed = parkedResultsRows(written("write-failed"))[0].summary;
    expect(failed).toContain("Writing to the folder you chose failed");
    expect(failed).toContain("still exists");
  });

  test("says nothing about a folder for results kept here with no grant held", () => {
    const row = parkedResultsRows(results())[1];
    expect(row.summary).toBe("42 matched records, ready to download.");
  });
});

describe("the row shown for a run too large to keep", () => {
  function tooLarge(
    matchedRecordCount?: number,
    fallback?: ParkedResultsFallback,
  ): ParkedResults {
    return {
      version: PARKED_RESULTS_VERSION,
      entries: [
        {
          kind: "too-large",
          runAt: EARLIER,
          resultBytes: 210 * 1024 ** 2,
          ...(matchedRecordCount !== undefined ? { matchedRecordCount } : {}),
          ...(fallback !== undefined ? { fallback } : {}),
        },
      ],
    };
  }

  test("names the size, that nothing was kept or cut down, and the folder", () => {
    const summary = parkedResultsRows(tooLarge(4_000_000))[0].summary;
    expect(summary).toContain("4,000,000 matched records");
    expect(summary).toContain("210.0 MB");
    expect(summary).toContain("200.0 MB this browser keeps");
    expect(summary).toContain("none were kept or cut down to fit");
    expect(summary).toContain("Choose a folder");
  });

  test("states no folder chosen yet where the run held no grant", () => {
    const summary = parkedResultsRows(tooLarge())[0].summary;
    expect(summary).toContain("No folder is chosen");
    expect(summary).toContain("Choose a folder");
  });

  test("states a grant the run could not use unattended, and asks for it again", () => {
    const summary = parkedResultsRows(tooLarge(undefined, "ungranted"))[0]
      .summary;
    expect(summary).toContain("could not be written to without asking you");
    expect(summary).toContain("Choose it again");
    expect(summary).not.toContain("No folder is chosen");
  });

  test("states a write that failed, and what to check about the folder", () => {
    const summary = parkedResultsRows(tooLarge(undefined, "write-failed"))[0]
      .summary;
    expect(summary).toContain("Writing to the folder you chose failed");
    expect(summary).toContain("exists and has room");
    expect(summary).not.toContain("Choose a folder");
  });

  test("states the run itself as standing, so it is not read as a failed run", () => {
    expect(parkedResultsRows(tooLarge())[0].summary).toContain(
      "The run completed and filed its disclosure",
    );
  });

  test("offers no download, the entry holding no part of the results", () => {
    expect(parkedResultsRows(tooLarge())[0].entry.kind).toBe("too-large");
  });
});

describe("the warning a projected result size raises", () => {
  /** A set of parked results whose newest entry holds the counts a run declared,
   * which is what a projection of the next run's result size is drawn from. */
  function declaring(local: number, partner: number): ParkedResults {
    return {
      version: PARKED_RESULTS_VERSION,
      entries: [
        {
          kind: "results",
          runAt: EARLIER,
          fileName: "alcove-results-earlier.csv",
          csv: new Blob(["id\n1\n"], { type: "text/csv" }),
          pairTableFactors: { local, partner },
        },
        { kind: "storage-refused", runAt: LATER },
      ],
    };
  }

  /** Two counts whose product projects a result past the bound. */
  const over = Math.ceil(
    Math.sqrt(MAX_PARKED_RESULT_BYTES / RESULT_BYTES_PER_PAIR) + 1,
  );

  test("names both declared counts, the pairs they project, and the bound", () => {
    const warning = projectedResultSizeWarning(declaring(12_000, 9_000), true);
    expect(warning).toContain("12,000 of your records");
    expect(warning).toContain("9,000 of your partner's");
    expect(warning).toContain("108,000,000 rows");
    expect(warning).toContain("at most 200.0 MB");
    expect(warning).toContain("nothing here");
  });

  test("states the figure as an upper bound, not what the run will match", () => {
    // The projection is the worst case: it reaches the bound while a narrower
    // result of the same pair count still fits, so the warning may not read as
    // a prediction of the next run.
    const warning = projectedResultSizeWarning(declaring(12_000, 9_000), true);
    expect(warning).toContain("could match up to");
    expect(warning).toContain("might leave nothing here");
  });

  test("says this browser holds the result only where the folder cannot take it", () => {
    expect(projectedResultSizeWarning(declaring(12_000, 9_000), true)).toBe(
      "A run on these terms could match up to 108,000,000 rows (12,000 of " +
        "your records against 9,000 of your partner's). If a run with nobody " +
        "present cannot write to your folder, its result is kept in this " +
        "browser instead, which keeps at most 200.0 MB, so that run might " +
        "leave nothing here.",
    );
  });

  test("is silent where no folder is granted, since no run happens with nobody present", () => {
    expect(
      projectedResultSizeWarning(declaring(over, over), false),
    ).toBeUndefined();
  });

  test("is silent where the projection is inside the bound", () => {
    expect(
      projectedResultSizeWarning(declaring(over - 2, over - 2), true),
    ).toBeUndefined();
  });

  test("is silent where no run left counts to project from", () => {
    expect(projectedResultSizeWarning(results(), true)).toBeUndefined();
    expect(projectedResultSizeWarning(undefined, true)).toBeUndefined();
  });

  test("reads the most recent run that declared counts, not the oldest", () => {
    const stale = declaring(over, over);
    const fresh: ParkedResults = {
      version: PARKED_RESULTS_VERSION,
      entries: [
        ...stale.entries,
        {
          kind: "too-large",
          runAt: "2026-03-15T09:00:00.000Z",
          resultBytes: 210 * 1024 ** 2,
          pairTableFactors: { local: 2, partner: 2 },
        },
      ],
    };
    expect(projectedResultSizeWarning(fresh, true)).toBeUndefined();
  });
});

describe("what the operator is told about keeping results here", () => {
  const days = `${String(PARKED_RESULTS_RETENTION_DAYS)} days`;

  test("the schedule-entry statement states keeping results here as what happens when the folder cannot take them", () => {
    // The folder is where a scheduled run writes; this statement is what
    // happens whenever the granted folder cannot be written to.
    expect(PARKED_RESULTS_SCHEDULE_NOTE).toContain(
      "When your folder does not take a scheduled run's results, or its " +
        "record and keys, this browser keeps those files",
    );
  });

  test("the schedule-entry statement names the content and the reach", () => {
    // Every existing statement about what a managed exchange keeps at rest says
    // "never a row value". This one is the exception, so it has to say what it
    // is rather than leaning on that.
    expect(PARKED_RESULTS_SCHEDULE_NOTE).toContain("matched rows");
    expect(PARKED_RESULTS_SCHEDULE_NOTE).toContain("unencrypted");
    expect(PARKED_RESULTS_SCHEDULE_NOTE).toContain("any script on this site");
    expect(PARKED_RESULTS_SCHEDULE_NOTE).toContain("disk");
  });

  test("the collection statement names the retention the store enforces and the clear", () => {
    // The clear control stands beside this statement, so it names the clear as
    // the removal the operator can take now.
    expect(PARKED_RESULTS_RETENTION_NOTE).toContain(days);
    expect(PARKED_RESULTS_RETENTION_NOTE).toContain("Clear them");
  });

  test("the schedule note states the retention, since the section holding results is not shown at that decision", () => {
    // The section names the results unencrypted on its own, since it stands
    // with the schedule off too.
    expect(PARKED_RESULTS_SCHEDULE_NOTE).toContain(days);
    expect(PARKED_RESULTS_RETENTION_NOTE).toContain("unencrypted");
  });

  test("both statements name the record files kept here", () => {
    expect(PARKED_RESULTS_SCHEDULE_NOTE).toContain("both parties' full terms");
    expect(PARKED_RESULTS_RETENTION_NOTE).toContain("record files kept here");
  });

  test("the unreadable statement says what is stored is unknown, not that results are", () => {
    expect(UNREADABLE_PARKED_RESULTS_NOTE).toContain(
      "this browser cannot read",
    );
    expect(UNREADABLE_PARKED_RESULTS_NOTE).toContain(
      "whether any results are in it",
    );
    expect(UNREADABLE_PARKED_RESULTS_NOTE).not.toContain("Results are stored");
  });

  test("the unreadable statement says later runs can leave nothing while it is here", () => {
    expect(UNREADABLE_PARKED_RESULTS_NOTE).toContain(
      "cannot leave its results, and no run can note here that its files were lost",
    );
    expect(UNREADABLE_PARKED_RESULTS_NOTE).toContain(
      "complete and file their disclosures",
    );
  });

  test("the unreadable statement names the clear, which is offered in that state", () => {
    // The clear control renders directly below this statement and removes the
    // value without reading it, so the statement may not send the operator to
    // the exchange delete as the only way out.
    expect(UNREADABLE_PARKED_RESULTS_NOTE).toContain(
      "Clearing what is kept here removes it",
    );
    expect(UNREADABLE_PARKED_RESULTS_NOTE).toContain("removing the exchange");
    expect(UNREADABLE_PARKED_RESULTS_NOTE).not.toContain("only way");
  });

  test("the clear statement names everything that goes and what stays", () => {
    expect(CLEAR_PARKED_RESULTS_NOTE).toContain(
      "everything earlier runs left here",
    );
    expect(CLEAR_PARKED_RESULTS_NOTE).toContain(
      "results, signed receipts, and record files kept in this browser",
    );
    expect(CLEAR_PARKED_RESULTS_NOTE).toContain("Files in your folder");
    expect(CLEAR_PARKED_RESULTS_NOTE).toContain("accounting of disclosures");
    expect(CLEAR_PARKED_RESULTS_NOTE).toContain("cannot be undone");
  });

  test("the empty state says nothing was left, not that nothing is known", () => {
    expect(NO_PARKED_RESULTS_NOTE).toContain(
      "No scheduled run has left results here",
    );
  });
});

describe("the runs that have a file to download", () => {
  const runAt = (day: number) =>
    `2026-03-${String(day).padStart(2, "0")}T09:00:00.000Z`;
  const receipt = {
    kind: "kept",
    fileName: "alcove-receipt.json",
    receipt: new Blob(["{}"], { type: "application/json" }),
  } as const;
  const file = { fileName: "alcove-record.json", content: "{}" };
  const written = {
    kind: "written",
    fileName: "alcove-results.csv",
    directoryName: "Riverbend results",
  } as const;
  const withNone: ParkedResults["entries"] = [
    { ...written, runAt: runAt(1) },
    { kind: "storage-refused", runAt: runAt(2) },
    { kind: "too-large", runAt: runAt(3), resultBytes: 900_000_000 },
    {
      kind: "record-not-written",
      runAt: runAt(4),
      recordNotWritten: "ungranted",
    },
    { kind: "files-not-kept", runAt: runAt(5), resultsNotKept: true },
    { kind: "files-not-downloaded", runAt: runAt(6), files: ["result"] },
  ];
  const withOne: ParkedResults["entries"] = [
    { kind: "receipt", runAt: runAt(7), receipt },
    {
      ...written,
      runAt: runAt(8),
      recordNotWritten: "write-failed",
      recordFiles: { record: file, keys: file },
    },
    { kind: "storage-refused", runAt: runAt(9), receipt },
    {
      kind: "too-large",
      runAt: runAt(10),
      resultBytes: 900_000_000,
      receipt,
    },
  ];
  const read = (entries: ParkedResults["entries"]) =>
    ({
      kind: "parked",
      results: { version: PARKED_RESULTS_VERSION, entries },
    }) as const;

  test("are shown at the top of the page, and every other run below", () => {
    const { kept, earlier } = parkedRowPlaces(
      read([...withNone, ...results().entries.slice(0, 1), ...withOne]),
    );
    expect(kept.map((row) => row.runAt)).toEqual([
      ...withOne.map((entry) => entry.runAt).reverse(),
      EARLIER,
    ]);
    expect(earlier.map((row) => row.entry)).toEqual([...withNone].reverse());
  });

  test("are the ones the list speaks of, as results where they are", () => {
    expect(keptFilesClause(read(withNone))).toBeUndefined();
    for (const entry of withOne)
      expect(keptFilesClause(read([entry]))).toBe(
        "files from a run are kept on the exchange's page",
      );
    expect(
      keptFilesClause(read([...withOne, ...results().entries.slice(0, 1)])),
    ).toBe("results are kept on the exchange's page");
    for (const kind of ["none", "unavailable", "unreadable"] as const)
      expect(keptFilesClause({ kind })).toBeUndefined();
  });
});
