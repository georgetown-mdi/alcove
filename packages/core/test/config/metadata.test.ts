import { expect, test } from "vitest";

import {
  inferredRecordIdentifierStatement,
  inferMetadata,
} from "@alcove/linkage-terms/metadata";

import { buildOutputTable } from "../../src/payloadExchange.ts";

import type { Metadata } from "@alcove/linkage-terms/metadata";

// --- inferredRecordIdentifierStatement ---------------------------------------

const NO_IDENTIFIER_STATEMENT =
  "none found; the result's your_row column identifies your rows by their " +
  "position in the file, counting from 0";

/** The first header and first-column cells of the result for `metadata`, with
 * rows 1 and 2 of `rows` matched. */
function resultFirstColumn(
  metadata: Metadata,
  rows: Array<Record<string, string>>,
): Array<string> {
  const { headers, rows: out } = buildOutputTable(
    [
      [1, 2],
      [0, 1],
    ],
    rows,
    metadata,
    { columns: [], rowIndices: [], rows: [] },
  );
  return [headers[0], ...out.map((row) => row[0])];
}

test.each([
  [["ssn", "record_id", "dob"], "record_id"],
  [["ssn", "case_id", "id"], "case_id"],
  [["Identifier", "ssn"], "Identifier"],
])(
  "inferredRecordIdentifierStatement names the first id column of %j",
  (columns, expected) => {
    const metadata = inferMetadata(columns, [], { mode: "direct" });
    expect(inferredRecordIdentifierStatement(metadata)).toBe(
      `${expected}, the first id column in your file`,
    );
    const rows = [0, 1, 2].map((index) =>
      Object.fromEntries(columns.map((name) => [name, `${name}-${index}`])),
    );
    expect(resultFirstColumn(metadata, rows)).toEqual([
      expected,
      `${expected}-1`,
      `${expected}-2`,
    ]);
  },
);

test("inferredRecordIdentifierStatement says a record number ahead of the identifier was passed over", () => {
  const columns = ["case_number", "client_id", "ssn"];
  const metadata = inferMetadata(columns, [], { mode: "direct" });
  expect(inferredRecordIdentifierStatement(metadata)).toBe(
    "client_id, the first id column in your file that is not a record number",
  );
  const rows = [0, 1, 2].map((index) =>
    Object.fromEntries(columns.map((name) => [name, `${name}-${index}`])),
  );
  expect(resultFirstColumn(metadata, rows)).toEqual([
    "client_id",
    "client_id-1",
    "client_id-2",
  ]);
  expect(
    inferredRecordIdentifierStatement(
      inferMetadata(["case_number", "visit_no"], [], { mode: "direct" }),
    ),
  ).toBe("case_number, the first id column in your file");
});

test("inferredRecordIdentifierStatement with no id column says the result numbers rows from 0", () => {
  const columns = ["ssn", "dob", "notes"];
  const metadata = inferMetadata(columns, [], { mode: "direct" });
  expect(inferredRecordIdentifierStatement(metadata)).toBe(
    NO_IDENTIFIER_STATEMENT,
  );
  const rows = [0, 1, 2].map((index) =>
    Object.fromEntries(columns.map((name) => [name, `${name}-${index}`])),
  );
  expect(resultFirstColumn(metadata, rows)).toEqual(["your_row", "1", "2"]);
});
