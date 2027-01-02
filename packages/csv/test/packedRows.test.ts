import { Readable } from "node:stream";

import { expect, test } from "vitest";

import { loadCSVFile, streamCSVRows } from "../src/file.ts";
import {
  columnCells,
  columnCharacterBytes,
  PackedCSVRows,
  rowCell,
} from "../src/packedRows.ts";

async function readBothWays(text: string) {
  const whole = await loadCSVFile(Readable.from([text]));
  const packed = new PackedCSVRows();
  await streamCSVRows(Readable.from([text]), (rows, columns) =>
    packed.append(rows, columns),
  );
  return { whole: whole.data, packed };
}

test("holds the rows a whole read of the file gives", async () => {
  const long = "\u4e2d,".repeat(20_000);
  const { whole, packed } = await readBothWays(
    "id,name,note,7,toString,__proto__\n" +
      "1,Ann,,a,b,c\n" +
      '2,"Lee, \u4e2d","line one\r\nline ""two""",,,\n' +
      "3,,\u00e9\u0000z,\ud83d\ude00,,\n" +
      `4,"${long}",,,,`,
  );
  expect(whole).toHaveLength(4);
  expect(whole[3].name).toBe(long);
  expect([...packed]).toStrictEqual(whole);
});

test("holds the rows of a file read in several chunks", async () => {
  const lines = Array.from({ length: 30_000 }, (_, i) => `${i},name ${i * 7}`);
  const { whole, packed } = await readBothWays(
    ["id,name", ...lines].join("\n"),
  );
  expect(packed).toHaveLength(30_000);
  expect([...packed]).toStrictEqual(whole);
});

// The header's names are made unique wherever the header is.
test("holds the rows of a header that repeats a name after a blank line", async () => {
  const { whole, packed } = await readBothWays("\nid,id,name\n1,2,Ann\n3,,Lee");
  expect(whole).toStrictEqual([
    { id: "1", id_1: "2", name: "Ann" },
    { id: "3", id_1: "", name: "Lee" },
  ]);
  expect([...packed]).toStrictEqual(whole);
});

test("reads one cell, and one column, as from a list of rows", () => {
  const columns = ["id", "name"];
  const list = [{ id: "1", name: "" }, { id: "2" }, { id: "\ud800" }];
  const packed = new PackedCSVRows();
  packed.append(list.slice(0, 1), columns);
  packed.append(list.slice(1), columns);
  expect(packed).toHaveLength(3);
  expect([...packed]).toStrictEqual(list);
  for (const rows of [list, packed]) {
    expect([...columnCells(rows, "id")]).toStrictEqual(["1", "2", "\ud800"]);
    expect([...columnCells(rows, "name")]).toStrictEqual([
      "",
      undefined,
      undefined,
    ]);
    expect(rowCell(rows, 1, "id")).toBe("2");
    for (const index of [-1, 3])
      expect(rowCell(rows, index, "id")).toBeUndefined();
    for (const column of ["other", "toString"])
      expect(rowCell(rows, 0, column)).toBeUndefined();
  }
});

test("counts a column's characters the same packed and as a list", async () => {
  const { whole, packed } = await readBothWays(
    "id,note\n1,ab\u4e2d\n2,\n3,\u00e9clair\n",
  );
  for (const rows of [whole, packed]) {
    expect(columnCharacterBytes(rows, "id")).toBe(3);
    expect(columnCharacterBytes(rows, "note")).toBe(12);
    expect(columnCharacterBytes(rows, "other")).toBe(0);
  }
});
