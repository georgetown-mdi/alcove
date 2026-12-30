import { Readable } from "node:stream";

import { describe, expect, test } from "vitest";

import {
  loadCSVColumnSample,
  loadCSVFile,
  loadCSVFirstRows,
  streamCSVRows,
} from "../src/file.ts";
import {
  SPREADSHEET_FILE_MESSAGE,
  SPREADSHEET_OR_ZIP_FILE_MESSAGE,
  SpreadsheetFileError,
  isSpreadsheetFileName,
} from "../src/spreadsheetFile.ts";

const ZIP = [0x50, 0x4b, 0x03, 0x04];
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/** `signature` and then bytes a CSV parse would make rows of. */
function spreadsheetBytes(signature: ReadonlyArray<number>) {
  return new Uint8Array([
    ...signature,
    ...new TextEncoder().encode('\0\0a;b\n"c,d\n'),
  ]);
}

function stream(bytes: Uint8Array, pieceSize = bytes.length): Readable {
  const pieces: Array<Buffer> = [];
  for (let at = 0; at < bytes.length; at += pieceSize)
    pieces.push(Buffer.from(bytes.subarray(at, at + pieceSize)));
  return Readable.from(pieces, { objectMode: false });
}

const reads = {
  loadCSVFile: (source: never) => loadCSVFile(source),
  streamCSVRows: (source: never) => streamCSVRows(source, () => undefined),
  loadCSVFirstRows: (source: never) => loadCSVFirstRows(source, 3),
  loadCSVColumnSample: (source: never) =>
    loadCSVColumnSample(source, (columns) => columns[0], 3),
};

describe.each(Object.entries(reads))("%s", (_name, read) => {
  test.each([
    ["zip", ZIP, SPREADSHEET_OR_ZIP_FILE_MESSAGE],
    ["OLE", OLE, SPREADSHEET_FILE_MESSAGE],
  ])(
    "refuses a stream that starts as a %s file does",
    async (_, signature, message) => {
      for (const pieceSize of [1, 3, 64]) {
        const source = stream(spreadsheetBytes(signature), pieceSize);
        const refused = read(source as never);
        await expect(refused).rejects.toThrow(SpreadsheetFileError);
        await expect(refused).rejects.toThrow(message);
      }
    },
  );

  test("calls a zip a spreadsheet where the stream's path names one", async () => {
    const source = Object.assign(stream(spreadsheetBytes(ZIP)), {
      path: "/data/cohort.xlsx",
    });
    await expect(read(source as never)).rejects.toThrow(
      SPREADSHEET_FILE_MESSAGE,
    );
  });

  test("refuses a browser File by its bytes, under a .csv name", async () => {
    for (const [signature, message] of [
      [ZIP, SPREADSHEET_OR_ZIP_FILE_MESSAGE],
      [OLE, SPREADSHEET_FILE_MESSAGE],
    ] as const) {
      const file = new File([spreadsheetBytes(signature)], "data.csv");
      await expect(read(file as never)).rejects.toThrow(message);
    }
  });

  test("refuses a browser File with a spreadsheet's name", async () => {
    const file = new File(["id\tname\n1\ta\n"], "export.XLS");
    await expect(read(file as never)).rejects.toThrow(SpreadsheetFileError);
  });
});

describe("text that is not a spreadsheet", () => {
  test.each(["PK,name\n1,a\n", "PK\n", "P", "id\n1\n"])(
    "%j is read as a CSV",
    async (text) => {
      const bytes = new TextEncoder().encode(text);
      const result = await loadCSVFile(stream(bytes, 1) as never);
      expect(result.meta.fields?.[0]).toBe(text.split(/[,\n]/)[0]);
    },
  );
});

describe("isSpreadsheetFileName", () => {
  test.each([
    "a.xlsx",
    "a.xls",
    "a.xlsm",
    "a.xlsb",
    "a.ods",
    "a.numbers",
    "A.XLSX",
  ])("takes %s", (name) => {
    expect(isSpreadsheetFileName(name)).toBe(true);
  });

  test.each(["a.csv", "a.txt", "a.xlsx.csv", "xlsx", "a.json", "numbers.tsv"])(
    "leaves %s",
    (name) => {
      expect(isSpreadsheetFileName(name)).toBe(false);
    },
  );
});
