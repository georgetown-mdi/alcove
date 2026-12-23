import { Readable } from "node:stream";

import { expect, test } from "vitest";

import { CsvLineByteCeilingError, loadCSVColumnSample } from "@alcove/csv/file";

import { inferDateInputFormatFromSource } from "../src/inferDateInputFormat.ts";
import { inferDateFormat, columnValues } from "../src/utils/date.ts";
import type { CSVRow } from "@alcove/csv/file";

/** A readable emitting `content` then EOF, standing in for a CSV file/stream. */
function streamOf(content: string): Readable {
  const s = new Readable({ read() {} });
  if (content.length > 0) s.push(Buffer.from(content, "utf8"));
  s.push(null);
  return s;
}

/** Pick the `dob` column when present, the selector init uses in spirit. */
const pickDob = (columns: string[]): string | undefined =>
  columns.find((c) => c === "dob");

test("loadCSVColumnSample: the bounded sample reproduces a full-scan date format", async () => {
  // The divergence guard: feeding the bounded sample to inferDateFormat must
  // match feeding the whole column. The sample cap equals inferDateFormat's own
  // scan cap, so the two see the same prefix and infer the same format.
  const allRows: Array<Record<string, string>> = Array.from(
    { length: 5000 },
    (_v, i) => ({ dob: `1990-01-${String((i % 28) + 1).padStart(2, "0")}` }),
  );
  const csv = "dob\n" + allRows.map((r) => r.dob).join("\n") + "\n";
  const { sample } = await loadCSVColumnSample(streamOf(csv), pickDob, 1000);
  const fromSample = inferDateFormat(sample);
  const fromFull = inferDateFormat(columnValues(allRows, "dob"));
  expect(fromSample).toBe("YYYY-MM-DD");
  expect(fromSample).toBe(fromFull);
});

test("columnValues: a short row omitting a prototype-member column yields the empty-string absent marker, not the inherited function", () => {
  // The column is named exactly an Object.prototype member and the row omits it:
  // a bare row[column] would yield the INHERITED function, which inferDateFormat
  // (expecting a string) would then trip over. The own-property read yields the
  // "" absent marker instead. Test one present row and one short row so the
  // present value still flows through.
  const rows: CSVRow[] = [{ toString: "1990-01-01" }, { other: "x" }];
  const values = [...columnValues(rows, "toString")];
  expect(values).toEqual(["1990-01-01", ""]);
  for (const value of values) expect(typeof value).toBe("string");
});

test("columnValues: a present prototype-member column yields its real value", () => {
  const rows = [{ constructor: "1990-01-01" }, { constructor: "1990-01-02" }];
  expect([...columnValues(rows, "constructor")]).toEqual([
    "1990-01-01",
    "1990-01-02",
  ]);
});

test("loadCSVColumnSample and inferDateInputFormatFromSource refuse a terminator-free File over the ceiling", async () => {
  const ceiling = 1024;
  const file = new File(["x".repeat(4 * 1024 * 1024)], "huge.csv");
  await expect(
    loadCSVColumnSample(file, pickDob, 1000, ceiling),
  ).rejects.toBeInstanceOf(CsvLineByteCeilingError);
  await expect(
    inferDateInputFormatFromSource(file, ceiling),
  ).rejects.toBeInstanceOf(CsvLineByteCeilingError);
});
