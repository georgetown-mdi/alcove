import { Readable } from "node:stream";

import { expect, test } from "vitest";

import {
  CSV_DELIMITER_DETECT,
  csvDelimiterRefusal,
  DEFAULT_CSV_DELIMITER,
  resultCsvDelimiter,
} from "@alcove/csv/csvDelimiter";
import { loadCSVFile } from "@alcove/csv/file";
import { buildOutputTable } from "../src/payloadExchange.ts";
import { safeParseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";

import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { AssociationTable } from "@alcove/linkage-terms/associationTable";

/** A readable emitting `content` then EOF, standing in for a CSV file. */
function streamOf(content: string): Readable {
  const s = new Readable({ read() {} });
  if (content.length > 0) s.push(Buffer.from(content, "utf8"));
  s.push(null);
  return s;
}

// The four an operator's source system exports, plus one outside that set to
// hold the rule to "any single printable ASCII character" rather than a list.
const ACCEPTED = [",", "\t", "|", ";", "^"];

// --- Writing and the round trip ----------------------------------------------

const metadata: Metadata = [
  { name: "pid", type: "ssn", role: "identifier", isPayload: false },
];
const associationTable: AssociationTable = [[0], [0]];

test("a value holding the chosen delimiter survives a write-then-read round trip", async () => {
  for (const delimiter of ACCEPTED) {
    // Each cell holds the delimiter itself, a double quote, and a line break --
    // everything the write must quote for the file to read back.
    const held = `a${delimiter}b "q" c\nd`;
    const { headers, rows } = buildOutputTable(
      associationTable,
      [{ pid: held }],
      metadata,
      { columns: ["note"], rowIndices: [0], rows: [[held]] },
      undefined,
      [],
      delimiter,
    );
    const file =
      headers.join(delimiter) + "\n" + rows[0].join(delimiter) + "\n";
    const readBack = await loadCSVFile(streamOf(file), undefined, delimiter);
    expect(readBack.meta.fields).toEqual(["pid", "partner_row", "note"]);
    expect(readBack.data).toEqual([
      { pid: held, partner_row: "0", note: held },
    ]);
  }
});

test("buildOutputTable quotes against the chosen delimiter, not against the comma", () => {
  const { rows } = buildOutputTable(
    associationTable,
    [{ pid: "a|b" }],
    metadata,
    { columns: ["note"], rowIndices: [0], rows: [["x,y"]] },
    undefined,
    [],
    "|",
  );
  // The pipe is the delimiter, so the cell holding it is quoted; the comma is
  // an ordinary character under this delimiter and is left bare.
  expect(rows[0][0]).toBe('"a|b"');
  expect(rows[0][2]).toBe("x,y");
});

test("buildOutputTable refuses a delimiter that is not a single character", () => {
  // The escaping holds against one character only, so a caller that handed the
  // party's choice over unresolved -- the reserved word above all -- is stopped
  // rather than quoting every cell against a string no join splits back on.
  for (const unresolved of [CSV_DELIMITER_DETECT, "::"])
    expect(() =>
      buildOutputTable(
        associationTable,
        [{ pid: "a" }],
        metadata,
        { columns: ["note"], rowIndices: [0], rows: [["x"]] },
        undefined,
        [],
        unresolved,
      ),
    ).toThrow(/^result delimiter is not a single accepted character/);
});

// --- The configuration field --------------------------------------------------

const baseSpec = {
  connection: {
    channel: "filedrop",
    path: "/tmp/alcove",
  },
  linkage_terms: {
    version: "1.0.0",
    date: "2025-01-01",
    algorithm: "psi",
    output: { expects_output: true, share_with_partner: true },
    deduplicate: false,
    linkage_fields: [{ name: "ssn", type: "ssn" }],
    linkage_keys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
  },
};

test("csv_delimiter takes an accepted character and the tab spellings", () => {
  for (const delimiter of ACCEPTED) {
    const parsed = safeParseExchangeSpec({
      ...baseSpec,
      csv_delimiter: delimiter,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.csvDelimiter).toBe(delimiter);
  }
  for (const spelling of ["tab", "\\t"]) {
    const parsed = safeParseExchangeSpec({
      ...baseSpec,
      csv_delimiter: spelling,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.csvDelimiter).toBe("\t");
  }
});

test("csv_delimiter refuses a value outside the accepted set, in the shared words", () => {
  for (const value of ["::", "", '"', "\n", "\u00a7"]) {
    const parsed = safeParseExchangeSpec({
      ...baseSpec,
      csv_delimiter: value,
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success)
      expect(parsed.error.issues[0].message).toBe(csvDelimiterRefusal(value));
  }
});

test("csv_delimiter takes the detect choice as a value of its own", () => {
  for (const spelling of ["detect", "DETECT"]) {
    const parsed = safeParseExchangeSpec({
      ...baseSpec,
      csv_delimiter: spelling,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success)
      expect(parsed.data.csvDelimiter).toBe(CSV_DELIMITER_DETECT);
  }
});

test("an absent csv_delimiter leaves the spec with none, which reads and writes a comma", () => {
  const parsed = safeParseExchangeSpec(baseSpec);
  expect(parsed.success).toBe(true);
  if (parsed.success) expect(parsed.data.csvDelimiter).toBeUndefined();
  expect(resultCsvDelimiter(undefined)).toBe(DEFAULT_CSV_DELIMITER);
});
