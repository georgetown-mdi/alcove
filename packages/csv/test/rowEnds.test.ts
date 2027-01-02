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

/** What each of the four reads gives for the same file. */
async function everyRead(
  sourceOf: () => Source,
  rowCount: number,
): Promise<Array<{ columns: Array<string>; rows: Array<Array<string>> }>> {
  const whole = await loadCSVFile(sourceOf());
  const columns = whole.meta.fields ?? [];
  const streamed: Array<CSVRow> = [];
  const { columns: streamedColumns } = await streamCSVRows(
    sourceOf(),
    (rows) => void streamed.push(...rows),
  );
  return [
    firstRowsOf(columns, whole.data, Infinity),
    firstRowsOf(streamedColumns, streamed, Infinity),
    await loadCSVFirstRows(sourceOf(), rowCount),
  ];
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
      for (let pieceSize = 1; pieceSize <= text.length; pieceSize++) {
        const source = (): Source => sourceOf(text, pieceSize);
        for (const read of await everyRead(source, rows.length))
          expect(read).toEqual({ columns, rows });
        const column = columns.length - 1;
        const sampled = await loadCSVColumnSample(
          source(),
          (names) => names[column],
          rows.length,
        );
        expect(sampled.columns).toEqual(columns);
        expect(sampled.sanitizedColumnPositions).toEqual([]);
        expect(sampled.sample).toEqual(rows.map((cells) => cells[column]));
      }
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
  test.each(["mixed", "\n", "\r\n", "\r"] as const)(
    "give the cells they were written from, with rows ended by %j",
    async (rowEnds) => {
      for (let seed = 0; seed < 60; seed++) {
        const { text, columns, rows } = generatedCSV(
          seed,
          rowEnds,
          (seed % 3) + 1,
        );
        const expected = { columns, rows };
        const size = Buffer.byteLength(text);
        for (let cut = 0; cut <= size; cut++) {
          const { meta, data } = await loadCSVFile(streamCutAt(text, [cut]));
          expect(firstRowsOf(meta.fields ?? [], data, Infinity)).toEqual(
            expected,
          );
        }
        for (const pieceSize of [1, 2, 3, 7, size])
          for (const read of await everyRead(
            () => streamOfPieces(text, pieceSize),
            rows.length + 1,
          ))
            expect(read).toEqual(expected);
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
  const text = 'no\rte,x\r\na\rb,1\n"c\r","d\r"\r\ne,f\r\r\ng,h\r';
  for (let pieceSize = 1; pieceSize <= text.length; pieceSize++) {
    const { data, meta } = await loadCSVFile(streamOfPieces(text, pieceSize));
    expect(meta.fields).toEqual(["note", "x"]);
    expect(meta.sanitizedColumnPositions).toEqual([1]);
    expect(data).toEqual([
      { note: "a\rb", x: "1" },
      { note: "c\r", x: "d\r" },
      { note: "e", x: "f\r" },
      { note: "g", x: "h\r" },
    ]);
  }
});

test("a file longer than the row end search reads by CR alone", async () => {
  const row = '123456789,"line one\nline two"\r';
  const count = Math.ceil((ROW_END_SEARCH_CHARACTERS * 1.5) / row.length);
  const text = `id,note\r${row.repeat(count)}`;
  for (const pieceSize of [64 * 1024, text.length]) {
    const { data } = await loadCSVFile(streamOfPieces(text, pieceSize));
    expect(data).toHaveLength(count);
    expect(data.at(-1)).toEqual({
      id: "123456789",
      note: "line one\nline two",
    });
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
