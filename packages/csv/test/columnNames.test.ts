import { Readable } from "node:stream";

import { expect, test } from "vitest";

import {
  loadCSVColumnSample,
  loadCSVFile,
  loadCSVFirstRows,
  readRowColumn,
  streamCSVRows,
} from "../src/file.ts";
import { PackedCSVRows, rowCell } from "../src/packedRows.ts";

import type { CSVRow } from "../src/file.ts";

const names = ["ssn", "__proto__", "__parsed_extra", "constructor"];
const cells = [
  ["111", "a", "b", "c"],
  ["222", "", "d", ""],
  ["333", "e", "", "f"],
];
const text = [names, ...cells].map((row) => row.join(",") + "\n").join("");
const source = () => Readable.from([Buffer.from(text)]);

const cellsOf = (rows: Iterable<CSVRow>) =>
  Array.from(rows, (row) => names.map((name) => readRowColumn(row, name)));

test("loadCSVFile gives the cells of a column whatever its name is", async () => {
  const { data, meta } = await loadCSVFile(source());
  expect(meta.fields).toEqual(names);
  expect(cellsOf(data)).toEqual(cells);
  for (const row of data) {
    expect(Object.keys(row)).toEqual(names);
    expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
  }
});

test("the rows keep those cells when they are copied to another thread", async () => {
  const { data } = await loadCSVFile(source());
  expect(cellsOf(structuredClone(data))).toEqual(cells);
});

test("streamCSVRows and PackedCSVRows give the same cells", async () => {
  const streamed: Array<CSVRow> = [];
  const packed = new PackedCSVRows();
  await streamCSVRows(source(), (rows, columns) => {
    streamed.push(...rows);
    packed.append(rows, columns);
  });
  expect(cellsOf(streamed)).toEqual(cells);
  expect(cellsOf(packed)).toEqual(cells);
  for (const [index, row] of cells.entries())
    expect(names.map((name) => rowCell(packed, index, name))).toEqual(row);
});

test("the first rows and the column sample give the same cells", async () => {
  expect(await loadCSVFirstRows(source(), 5)).toEqual({
    columns: names,
    rows: cells,
  });
  for (const [at, name] of names.entries()) {
    const { sample } = await loadCSVColumnSample(source(), () => name, 10);
    expect(sample).toEqual(
      cells.map((row) => row[at]).filter((cell) => cell !== ""),
    );
  }
});
