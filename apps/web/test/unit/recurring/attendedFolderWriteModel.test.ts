import { describe, expect, test } from "vitest";

import { PARKED_RESULTS_VERSION, parseParkedResults } from "@psi/parkedResults";
import {
  attendedFolderWriteNote,
  runFilesNote,
  stoppedRunRecordNote,
} from "@recurring/attendedFolderWriteModel";

/**
 * The line an attended run's surface shows about the files written into the
 * working folder: where they went, or that they did not land and what to do.
 */

const directoryName = "Riverbend exchange";
const RESULTS = {
  kind: "written",
  fileName: "alcove-results-riverbend-2026-03-01.csv",
  directoryName,
} as const;
const RECEIPT = {
  kind: "written",
  fileName: "alcove-receipt-riverbend-2026-03-01.json",
  directoryName,
} as const;
const RECORD = { kind: "written", directoryName } as const;
const FAILURES = [
  {
    delivery: { kind: "ungranted", state: "prompt" },
    cause: "this browser did not allow it",
    remedy: "choose the folder again",
  },
  {
    delivery: { kind: "write-failed", error: new Error("the disk is full") },
    cause: "the write failed",
    remedy: "check that the folder still exists and has room",
  },
] as const;

describe("the note beside a completed attended run's downloads", () => {
  test("names the results file, its folder, and the record files with it", () => {
    const note = attendedFolderWriteNote({
      directoryName,
      deliveries: { results: RESULTS, record: RECORD },
    });
    expect(note).toEqual({
      failed: false,
      message:
        "The results were also written to " +
        "alcove-results-riverbend-2026-03-01.csv in the folder you chose " +
        "(Riverbend exchange). The run's record and its keys " +
        "were written to that folder.",
    });
  });

  test("names the folder for a run that left a record and no results file", () => {
    const note = attendedFolderWriteNote({
      directoryName,
      deliveries: { record: RECORD },
    });
    expect(note).toEqual({
      failed: false,
      message:
        "The run's record and its keys were written to the folder you chose " +
        "(Riverbend exchange).",
    });
  });

  test("names the signed receipt between the results and the record", () => {
    const { message } = attendedFolderWriteNote({
      directoryName,
      deliveries: { results: RESULTS, receipt: RECEIPT, record: RECORD },
    });
    expect(message).toContain(
      "(Riverbend exchange). The signed receipt was also written to " +
        "alcove-receipt-riverbend-2026-03-01.json in that folder. The run's " +
        "record and its keys were written to that folder.",
    );
  });

  test("names the folder with the receipt of a run that left no results file", () => {
    const { message } = attendedFolderWriteNote({
      directoryName,
      deliveries: { receipt: RECEIPT, record: RECORD },
    });
    expect(message).toBe(
      "The signed receipt was also written to " +
        "alcove-receipt-riverbend-2026-03-01.json in the folder you chose " +
        "(Riverbend exchange). The run's record and its keys " +
        "were written to that folder.",
    );
  });

  test.each(FAILURES)(
    "reports a receipt that did not land: $cause",
    ({ delivery, cause, remedy }) => {
      const note = attendedFolderWriteNote({
        directoryName,
        deliveries: { results: RESULTS, receipt: delivery, record: RECORD },
      });
      expect(note.failed).toBe(true);
      expect(note.message).toContain(
        `The signed receipt was not written to that folder: ${cause}.`,
      );
      expect(note.message).toContain(remedy);
    },
  );

  test("says nothing of a record the run did not build", () => {
    const note = attendedFolderWriteNote({
      directoryName,
      deliveries: { results: RESULTS },
    });
    expect(note.failed).toBe(false);
    expect(note.message).not.toContain("record");
  });

  test("says the writes are under way before they settle", () => {
    const note = attendedFolderWriteNote({ directoryName });
    expect(note.failed).toBe(false);
    expect(note.message).toContain("Writing this run's files");
    expect(note.message).toContain(directoryName);
  });

  test.each(FAILURES)(
    "reports results that did not land: $cause",
    ({ delivery, cause, remedy }) => {
      const note = attendedFolderWriteNote({
        directoryName,
        deliveries: { results: delivery, record: RECORD },
      });
      expect(note.failed).toBe(true);
      expect(note.message).toContain(
        `The results were not written to the folder you chose (${directoryName}): ${cause}.`,
      );
      expect(note.message).toContain("record and its keys were written");
      expect(note.message).toContain("Download what is missing on this page");
      expect(note.message).toContain(remedy);
    },
  );

  test.each(FAILURES)(
    "reports record files that did not land beside results that did: $cause",
    ({ delivery, cause, remedy }) => {
      const note = attendedFolderWriteNote({
        directoryName,
        deliveries: { results: RESULTS, record: delivery },
      });
      expect(note.failed).toBe(true);
      expect(note.message).toContain(`also written to ${RESULTS.fileName}`);
      expect(note.message).toContain(
        `were not both written to that folder: ${cause}.`,
      );
      expect(note.message).toContain("Download what is missing on this page");
      expect(note.message).toContain(remedy);
    },
  );
});

describe("the note of a run's files that are not downloaded", () => {
  const RUN = {
    runAt: "2026-03-01T14:00:00.000Z",
    stopped: false,
    fallback: undefined,
  };

  test("is not left where no file is missing", () => {
    expect(runFilesNote({ ...RUN, missing: [] })).toBeUndefined();
  });

  test.each(FAILURES)(
    "names each missing file and the folder's outcome, and can be stored: $cause",
    ({ delivery }) => {
      const note = runFilesNote({
        ...RUN,
        stopped: true,
        fallback: delivery.kind,
        missing: ["receipt", "keys", "result", "record"],
      });
      expect(note).toEqual({
        kind: "files-not-downloaded",
        runAt: RUN.runAt,
        files: ["result", "record", "keys", "receipt"],
        fallback: delivery.kind,
        stopped: true,
      });
      const stored = { version: PARKED_RESULTS_VERSION, entries: [note] };
      expect(parseParkedResults(stored)).toEqual(stored);
    },
  );

  test("states no folder outcome where no folder was held", () => {
    expect(runFilesNote({ ...RUN, missing: ["result"] })).toEqual({
      kind: "files-not-downloaded",
      runAt: RUN.runAt,
      files: ["result"],
    });
  });
});

describe("the note for a stopped attended run's record", () => {
  test("says where the record files went", () => {
    expect(stoppedRunRecordNote(directoryName, RECORD, true)).toEqual({
      failed: false,
      message:
        "The run's record and its keys were written to the folder you chose " +
        "(Riverbend exchange).",
    });
  });

  test.each(FAILURES)(
    "points at the accounting rather than a download: $cause",
    ({ delivery, cause, remedy }) => {
      const note = stoppedRunRecordNote(directoryName, delivery, true);
      expect(note.failed).toBe(true);
      expect(note.message).toContain(cause);
      expect(note.message).toContain("accounting of disclosures");
      expect(note.message).not.toContain("Download");
      expect(note.message.toLowerCase()).toContain(remedy);

      const unfiled = stoppedRunRecordNote(directoryName, delivery, false);
      expect(unfiled.failed).toBe(true);
      expect(unfiled.message).toBe(
        note.message.replace(
          " The accounting of disclosures shows what the run disclosed.",
          "",
        ),
      );
      expect(unfiled.message).not.toContain("accounting");
    },
  );
});
