import { Readable } from "node:stream";

import Papa from "papaparse";
import { describe, expect, test } from "vitest";

import {
  CSV_LINE_BYTE_CEILING,
  firstRowsOf,
  loadCSVColumnSample,
  loadCSVFile,
  loadCSVFirstRows,
  streamCSVRows,
} from "../src/file.ts";
import { ROW_END_SEARCH_CHARACTERS } from "../src/internal/csvTextSource.ts";
import { generatedCSV } from "../src/testing/generatedCSV.ts";

import type { CSVRow } from "../src/file.ts";
import type { GeneratedRowEnds } from "../src/testing/generatedCSV.ts";

type Source = Parameters<typeof loadCSVFile>[0];

/** A Node stream of `text`'s bytes, cut at each of `cuts`. */
function streamCutAt(text: string, cuts: ReadonlyArray<number>): Source {
  const bytes = Buffer.from(text, "utf8");
  const ends = [...cuts, bytes.length];
  return Readable.from(
    ends.map((end, i) => bytes.subarray(i === 0 ? 0 : ends[i - 1], end)),
  );
}

function streamOfPieces(text: string, pieceSize: number): Source {
  const cuts: Array<number> = [];
  for (let at = pieceSize; at < Buffer.byteLength(text); at += pieceSize)
    cuts.push(at);
  return streamCutAt(text, cuts);
}

/** A browser `File` whose byte stream yields `pieceSize` bytes at a time. */
function fileOfPieces(text: string, pieceSize: number): Source {
  const bytes = new TextEncoder().encode(text);
  const file = new File([bytes], "input.csv");
  Object.defineProperty(file, "stream", {
    value: () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (let at = 0; at < bytes.length; at += pieceSize)
            controller.enqueue(bytes.slice(at, at + pieceSize));
          controller.close();
        },
      }),
  });
  return file;
}

const sources: Array<[string, (text: string, pieceSize: number) => Source]> = [
  ["a Node stream", streamOfPieces],
  ["a File", fileOfPieces],
];

/** Checks that each of the four reads gives `columns` and `rows`, the column
 * sample the values of the last column that are not blank. */
async function expectEveryRead(
  sourceOf: () => Source,
  columns: Array<string>,
  rows: Array<Array<string>>,
  sanitizedColumnPositions: Array<number> = [],
): Promise<void> {
  const expected = { columns, rows };
  const { data, meta } = await loadCSVFile(sourceOf());
  expect(firstRowsOf(meta.fields ?? [], data, Infinity)).toEqual(expected);
  expect(meta.sanitizedColumnPositions).toEqual(sanitizedColumnPositions);

  const held: Array<CSVRow> = [];
  const streamed = await streamCSVRows(
    sourceOf(),
    (chunk) => void held.push(...chunk),
  );
  expect(firstRowsOf(streamed.columns, held, Infinity)).toEqual(expected);
  expect(streamed.sanitizedColumnPositions).toEqual(sanitizedColumnPositions);

  expect(await loadCSVFirstRows(sourceOf(), rows.length + 1)).toEqual(expected);

  const last = columns.length - 1;
  const sampled = await loadCSVColumnSample(
    sourceOf(),
    (names) => names[last],
    rows.length + 1,
  );
  expect(sampled).toEqual({
    columns,
    sanitizedColumnPositions,
    sampledColumn: columns[last],
    sample: rows.map((cells) => cells[last]).filter((cell) => cell.trim()),
  });
}

/** {@link expectEveryRead} on `text` in one piece and cut in two at every byte. */
async function expectEveryCut(
  text: string,
  ...expected: [Array<string>, Array<Array<string>>, Array<number>?]
): Promise<void> {
  for (let cut = 0; cut < Buffer.byteLength(text); cut++)
    await expectEveryRead(() => streamCutAt(text, [cut]), ...expected);
}

const mixedFiles: Array<[string, string, Array<string>, Array<string[]>]> = [
  [
    "one column, CRLF first",
    "id\r\n1\r\n2\n3\n",
    ["id"],
    [["1"], ["2"], ["3"]],
  ],
  ["one column, LF first", "id\n1\n2\r\n3\r\n", ["id"], [["1"], ["2"], ["3"]]],
  [
    "two columns, CRLF first",
    'id,note\r\n1,a\r\n\r\n2,b\n\n3,"c"\r\n4,"d"\n',
    ["id", "note"],
    [
      ["1", "a"],
      ["2", "b"],
      ["3", "c"],
      ["4", "d"],
    ],
  ],
  [
    "two columns, LF first",
    'id,note\n1,a\n\n2,b\r\n\r\n3,"c"\n4,"d"\r\n',
    ["id", "note"],
    [
      ["1", "a"],
      ["2", "b"],
      ["3", "c"],
      ["4", "d"],
    ],
  ],
];

describe.each(sources)(
  "CRLF and LF in one file, from %s",
  (_name, sourceOf) => {
    test.each(mixedFiles)("%s", async (_shape, text, columns, rows) => {
      for (let pieceSize = 1; pieceSize <= text.length; pieceSize++)
        await expectEveryRead(() => sourceOf(text, pieceSize), columns, rows);
    });
  },
);

test("joined exports keep every record, whichever row end comes first", async () => {
  const lines = (from: number, end: string): string =>
    Array.from({ length: 1000 }, (_, i) => `${from + i}${end}`).join("");
  for (const [first, second] of [
    ["\r\n", "\n"],
    ["\n", "\r\n"],
  ]) {
    const text = `ssn${first}${lines(100_000_000, first)}${lines(200_000_000, second)}`;
    const { data } = await loadCSVFile(streamCutAt(text, []));
    expect(data).toHaveLength(2000);
    expect(data.every((row) => /^\d{9}$/.test(row["ssn"] ?? ""))).toBe(true);
  }
});

describe("generated files, cut in two at each position and into small pieces", () => {
  const kinds: Array<[GeneratedRowEnds, string | undefined]> = [
    ["mixed", undefined],
    ["\n", undefined],
    ["\r\n", undefined],
    ["\r", undefined],
    ["\r", "\n"],
    ["\r", "\r\n"],
  ];

  test.each(kinds)(
    "give the cells they were written from, with rows ended by %j and the last by %j",
    async (rowEnds, lastEnd) => {
      for (let seed = 0; seed < 60; seed++) {
        const { text, columns, rows } = generatedCSV(
          seed,
          rowEnds,
          (seed % 3) + 1,
          lastEnd,
        );
        await expectEveryCut(text, columns, rows);
        for (const pieceSize of [1, 2, 3, 7])
          await expectEveryRead(
            () => streamOfPieces(text, pieceSize),
            columns,
            rows,
          );
      }
    },
    60_000,
  );

  test.each(kinds)(
    "give the same cells below a blank first line, with rows ended by %j and the last by %j",
    async (rowEnds, lastEnd) => {
      const end = rowEnds === "mixed" ? "\r\n" : rowEnds;
      for (let seed = 400; seed < 420; seed++) {
        const count = (seed % 3) + 1;
        const generated = generatedCSV(seed, rowEnds, count, lastEnd);
        const written = ["i\u202ed", "id", "no\u0007te"].slice(0, count);
        const text = generated.text.replace(
          generated.columns.join(","),
          `${end}${written.join(",")}`,
        );
        await expectEveryCut(
          text,
          ["id", "id_1", "note"].slice(0, count),
          generated.rows,
          [1, 3].slice(0, count === 3 ? 2 : 1),
        );
      }
    },
    60_000,
  );

  test.each(["\n", "\r\n", "\r"] as const)(
    "give the rows PapaParse gives when told the one row end, %j",
    async (newline) => {
      for (let seed = 100; seed < 300; seed++) {
        const { text } = generatedCSV(seed, newline, (seed % 3) + 1);
        const parsed = Papa.parse<CSVRow>(text, {
          header: true,
          skipEmptyLines: true,
          delimiter: ",",
          newline,
        });
        expect(parsed.errors).toEqual([]);
        const { data, meta } = await loadCSVFile(streamOfPieces(text, 5));
        expect(data).toEqual(parsed.data);
        expect(meta.fields).toEqual(parsed.meta.fields);
      }
    },
  );
});

test("a CR alone stays in its value beside LF or CRLF row ends", async () => {
  const text = 'no\rte,x\r\na\rb,1\n"c\r","d\r"\r\ne,f\r\r\ni,j\ng,h\r';
  for (let pieceSize = 1; pieceSize <= text.length; pieceSize++) {
    const { data, meta } = await loadCSVFile(streamOfPieces(text, pieceSize));
    expect(meta.fields).toEqual(["note", "x"]);
    expect(meta.sanitizedColumnPositions).toEqual([1]);
    expect(data).toEqual([
      { note: "a\rb", x: "1" },
      { note: "c\r", x: "d\r" },
      { note: "e", x: "f\r" },
      { note: "i", x: "j" },
      { note: "g", x: "h\r" },
    ]);
  }
});

test.each([
  [
    "a final LF",
    "a,b\r1,2\r3,4\n",
    ["a", "b"],
    [
      ["1", "2"],
      ["3", "4"],
    ],
  ],
  [
    "a final CRLF",
    "a,b\r1,2\r3,4\r\n",
    ["a", "b"],
    [
      ["1", "2"],
      ["3", "4"],
    ],
  ],
  ["one column and a final LF", "id\r1\r2\r3\n", ["id"], [["1"], ["2"], ["3"]]],
  ["one record and a final LF", "id\r1\n", ["id"], [["1"]]],
  ["one record and a final CRLF", "id\r1\r\n", ["id"], [["1"]]],
  [
    "one column and a final CRLF",
    "id\r1\r2\r3\r\n",
    ["id"],
    [["1"], ["2"], ["3"]],
  ],
  [
    "a space before a final LF",
    'a,b\r1,2\r3,"4" \n',
    ["a", "b"],
    [
      ["1", "2"],
      ["3", "4"],
    ],
  ],
  [
    "an LF in a value",
    "a,b\r1\n1,2\r3,4\n4\r5,6\r7,8\n",
    ["a", "b"],
    [
      ["1\n1", "2"],
      ["3", "4\n4"],
      ["5", "6"],
      ["7", "8"],
    ],
  ],
  [
    "a quoted value that ends in LF",
    'a,b\r1,2\r3,"4\n"',
    ["a", "b"],
    [
      ["1", "2"],
      ["3", "4\n"],
    ],
  ],
  [
    "line breaks in quotes past its CRs",
    'a,b\r1,"\n\n""\r\n\n"\r3,4\n',
    ["a", "b"],
    [
      ["1", '\n\n"\r\n\n'],
      ["3", "4"],
    ],
  ],
])(
  "a file of bare CRs with %s reads every row",
  async (_shape, text, columns, rows) => {
    await expectEveryCut(text, columns, rows);
  },
);

test.each([
  [
    "a name",
    "a\rb,c\n1,2\n3,4\n",
    ["ab", "c"],
    [
      ["1", "2"],
      ["3", "4"],
    ],
  ],
  [
    "a name, one fewer than the LFs",
    "a\rb\r,c\n1,2\n3,4\n",
    ["ab", "c"],
    [
      ["1", "2"],
      ["3", "4"],
    ],
  ],
  [
    "a name, and in quotes",
    'a\rb,c\n"\r\r\r",2\n',
    ["ab", "c"],
    [["\r\r\r", "2"]],
  ],
])(
  "a file of LFs with a CR in %s reads by LF",
  async (_where, text, columns, rows) => {
    await expectEveryCut(text, columns, rows, [1]);
  },
);

test("bare CRs that outnumber the LFs after a first LF are text", async () => {
  const rows = [["1\r\r\r", "2"]];
  await expectEveryCut("a,b\n1\r\r\r,2\r\n", ["a", "b"], rows);
});

test("a CRLF across the end of the row end search is one LF", async () => {
  // One bare CR against two row ends; a CRLF read as a CR would make the CRs
  // the more.
  const pad = "x".repeat(ROW_END_SEARCH_CHARACTERS - 5);
  const text = `a\rb\n${pad}\r\n1\n`;
  for (const cut of [1, 2, 3].map((at) => ROW_END_SEARCH_CHARACTERS - 2 + at)) {
    const { data, meta } = await loadCSVFile(streamCutAt(text, [cut]));
    expect(meta.fields).toEqual(["ab"]);
    expect(data).toHaveLength(2);
  }
});

test("a delimiter is detected in a file of bare CRs that ends in CRLF", async () => {
  const text = "a;b\r1;2\r\n3;4\r5;6\r7;8\r\n";
  const { data } = await loadCSVFile(
    streamCutAt(text, []),
    CSV_LINE_BYTE_CEILING,
    "detect",
  );
  expect(data).toEqual([
    { a: "1", b: "2" },
    { a: "\n3", b: "4" },
    { a: "5", b: "6" },
    { a: "7", b: "8" },
  ]);
});

test("a file longer than the row end search reads by CR alone", async () => {
  const row = '123456789,"line one\nline two"\r';
  const count = Math.ceil((ROW_END_SEARCH_CHARACTERS * 1.5) / row.length);
  const text = `id,note\r${row.repeat(count)}1,x\ny\r2,z\n`;
  for (const pieceSize of [64 * 1024, text.length]) {
    const { data } = await loadCSVFile(streamOfPieces(text, pieceSize));
    expect(data).toHaveLength(count + 2);
    expect(data.slice(-3)).toEqual([
      { id: "123456789", note: "line one\nline two" },
      { id: "1", note: "x\ny" },
      { id: "2", note: "z" },
    ]);
  }
});

test("a detected delimiter does not depend on blank CRLF lines", async () => {
  const text = "a;b\r\n\r\n1;2\r\n\n\r\n3;4\n";
  const { data } = await loadCSVFile(
    streamCutAt(text, []),
    CSV_LINE_BYTE_CEILING,
    "detect",
  );
  expect(data).toEqual([
    { a: "1", b: "2" },
    { a: "3", b: "4" },
  ]);
});
