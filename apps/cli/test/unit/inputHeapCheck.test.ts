import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";

import { suggestedHeapMiB } from "@alcove/cli-contract";
import { UsageError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { loadCSVFile } from "@alcove/csv/file";
import { SPREADSHEET_OR_ZIP_FILE_MESSAGE } from "@alcove/csv/spreadsheetFile";
import { generatedCSV } from "@alcove/csv/testing/generatedCSV";
import { getLogger } from "@alcove/untrusted-text/logger";

import {
  checkInputFiles,
  checkInputRecords,
  countCsvRecords,
  LEAST_EXCHANGE_HEAP_BYTES_PER_RECORD,
  LEAST_READ_HEAP_BYTES_PER_RECORD,
  MAIN_THREAD_HEAP_BYTES_PER_RECORD,
  mainThreadHeapNeedBytes,
  maxCsvRecords,
  ownInputShortfalls,
} from "../../src/inputHeapCheck";
import { loadInputRows } from "../../src/inputRows";
import {
  IMAGE_HEAP_LIMIT_MIB,
  inputMemoryNeedBytes,
  memoryWarning,
  psiRoundMemoryNeedBytes,
  type MemoryReadings,
} from "../../src/psiMemoryBudget";
import { openInputSource } from "../../src/util/dataIo";
import { renderFailureForOperator } from "../../src/util/exit";

// The main thread's heap limit as the check reads it, when a test sets one.
const heapLimit = vi.hoisted(() => ({
  bytes: undefined as number | undefined,
}));
vi.mock("node:v8", async (importActual) => {
  const actual = await importActual<typeof import("node:v8")>();
  const getHeapStatistics = (): ReturnType<typeof actual.getHeapStatistics> => {
    const statistics = actual.getHeapStatistics();
    return heapLimit.bytes === undefined
      ? statistics
      : { ...statistics, heap_size_limit: heapLimit.bytes };
  };
  return {
    ...actual,
    default: { ...actual, getHeapStatistics },
    getHeapStatistics,
  };
});

let scratch: string | undefined;
afterEach(() => {
  if (scratch !== undefined) fs.rmSync(scratch, { recursive: true });
  scratch = undefined;
});

let written = 0;
function writeCsv(body: string): string {
  scratch ??= fs.mkdtempSync(path.join(os.tmpdir(), "alcove-input-heap-"));
  const file = path.join(scratch, `input-${written++}.csv`);
  fs.writeFileSync(file, body);
  return file;
}

function rows(count: number): string {
  let body = "id,ssn\n";
  for (let i = 0; i < count; i++) body += `${i},123-45-${1000 + i}\n`;
  return body;
}

describe("counting records", () => {
  it("counts the lines after the header, with or without a final newline", async () => {
    expect(await maxCsvRecords(writeCsv(rows(3)))).toBe(3);
    expect(await maxCsvRecords(writeCsv(rows(3).trimEnd()))).toBe(3);
    expect(await maxCsvRecords(writeCsv("id,ssn\n"))).toBe(0);
    expect(await maxCsvRecords(writeCsv(""))).toBe(0);
  });

  it.each([
    ["LF", "\n"],
    ["CRLF", "\r\n"],
    ["bare CR", "\r"],
  ])(
    "never counts fewer records than the library CSV read parses, with %s line endings",
    async (_name, ending) => {
      const records = 5;
      for (const finalEnding of [true, false]) {
        let body = rows(records).replaceAll("\n", ending);
        if (!finalEnding) body = body.slice(0, -ending.length);
        const file = writeCsv(body);
        const parsed = await loadCSVFile(openInputSource(file));
        expect(parsed.data).toHaveLength(records);
        expect(await maxCsvRecords(file)).toBeGreaterThanOrEqual(
          parsed.data.length,
        );
      }
    },
  );

  it("never counts fewer records than the parser when its first chunk ends inside a CRLF", async () => {
    // Both reads take 64 KiB chunks.
    const header = "id\r\n";
    const pad = "x".repeat(64 * 1024 - header.length - 1);
    const file = writeCsv(`${header}${pad}\r\ny\r\n`);
    const parsed = await loadCSVFile(openInputSource(file));
    expect(parsed.data).toEqual([{ id: pad }, { id: "y" }]);
    expect(await maxCsvRecords(file)).toBeGreaterThanOrEqual(2);
  });

  it.each([
    ["mixed", undefined],
    ["\n", undefined],
    ["\r\n", undefined],
    ["\r", undefined],
    ["\r", "\n"],
    ["\r", "\r\n"],
  ] as const)(
    "never counts fewer records than the parser over generated files with rows ended by %j and the last by %j",
    async (rowEnds, lastEnd) => {
      for (let seed = 0; seed < 100; seed++) {
        const { text, rows: written } = generatedCSV(
          seed,
          rowEnds,
          (seed % 3) + 1,
          lastEnd,
        );
        const file = writeCsv(text);
        const parsed = await countCsvRecords(file);
        expect(parsed).toBe(written.length);
        expect(await maxCsvRecords(file)).toBeGreaterThanOrEqual(parsed);
      }
    },
  );

  // Each form, with how far the line count runs over the records the parser
  // reads.
  it.each([
    ["a line break inside a quoted field", 'id,note\n1,"a\nb"\n2,c\n', 2, 1],
    ["a trailing blank line", "id,note\n1,a\n2,b\n\n", 2, 1],
    ["rows ended by LF after rows ended by CRLF", "id\r\n1\r\n2\n3\n", 3, 0],
    ["a CR alone in a value", "id,note\n1,a\rb\n", 1, 0],
    ["rows ended by CR and the last by LF", "id\r1\r2\r3\n", 3, 0],
    ["rows ended by CR and the last by CRLF", "id\r1\r2\r3\r\n", 3, 1],
    ["a byte-order mark", "\ufeffid,note\n1,a\n2,b\n", 2, 0],
  ])(
    "counts %s at or over the records the parser reads, and then exactly",
    async (_name, body, records, over) => {
      const file = writeCsv(body);
      const parsed = await loadCSVFile(openInputSource(file));
      expect(parsed.data).toHaveLength(records);
      expect(await maxCsvRecords(file)).toBe(records + over);
      expect(await countCsvRecords(file)).toBe(records);
    },
  );

  it("counts a bare CR split across read chunks", async () => {
    const header = "id\r";
    const pad = "x".repeat(64 * 1024 - header.length - 1);
    const file = writeCsv(`${header}${pad}\ry\r`);
    expect(await maxCsvRecords(file)).toBe(2);
  });
});

const readingsOf = (changed: Partial<MemoryReadings>): MemoryReadings => ({
  engineHeapLimitBytes: 64e9,
  engineInWorker: true,
  mainThreadHeapLimitBytes: 64e9,
  hostBytes: 64e9,
  containerLimitBytes: undefined,
  ...changed,
});

const runNeedBytes = (records: number): number =>
  psiRoundMemoryNeedBytes(records) + inputMemoryNeedBytes(records);

let warn: MockInstance<(...message: unknown[]) => void>;
beforeEach(() => {
  warn = vi.spyOn(getLogger("input"), "warn").mockReturnValue(undefined);
});
afterEach(() => {
  warn.mockRestore();
});

describe("the check of this party's own records", () => {
  it.each([
    [
      "an exchange",
      "only warns",
      true,
      LEAST_EXCHANGE_HEAP_BYTES_PER_RECORD,
      1,
    ],
    [
      "a command that only reads, its rows on the heap",
      "gives no warning",
      false,
      LEAST_READ_HEAP_BYTES_PER_RECORD,
      0,
    ],
  ])(
    "for %s, stops an input whose least need is over the heap limit and %s at the limit",
    (_name, _atLimit, runsExchange, leastBytes, warnings) => {
      const readings = readingsOf({
        mainThreadHeapLimitBytes: 1_000 * leastBytes,
      });
      expect(() =>
        checkInputRecords(1_000, { runsExchange, readings }),
      ).not.toThrow();
      expect(warn).toHaveBeenCalledTimes(warnings);
      expect(() =>
        checkInputRecords(1_001, { runsExchange, readings }),
      ).toThrow(UsageError);
      expect(warn).toHaveBeenCalledTimes(warnings);
    },
  );

  const refusal = (runsExchange: boolean): unknown => {
    try {
      checkInputRecords(40_000_000, {
        runsExchange,
        readings: readingsOf({ mainThreadHeapLimitBytes: 1e8 }),
      });
    } catch (error) {
      return error;
    }
    throw new Error("expected a refusal");
  };
  const remedy =
    "Set NODE_OPTIONS=--max-old-space-size=" +
    `${suggestedHeapMiB(mainThreadHeapNeedBytes(40_000_000))} ` +
    "in the environment and run the command again.";

  it("states the least need, the limit and the setting, with its cause on an exchange", () => {
    const stopped = refusal(true);
    expect(failureCauseOf(stopped)).toMatchObject({
      kind: "memory-shortfall",
      check: "own-input",
      records: 40_000_000,
      needBytes: 40_000_000 * LEAST_EXCHANGE_HEAP_BYTES_PER_RECORD,
      heapLimitBytes: 1e8,
    });
    expect(renderFailureForOperator(stopped)).toBe(
      "The 40,000,000 CSV records this command reads need at least 0.32 GB " +
        "of heap, more than this process's limit of 0.10 GB, so it stopped." +
        `\n${remedy}`,
    );
  });

  it("states the same with no cause for a command that runs no exchange", () => {
    const stopped = refusal(false);
    expect(failureCauseOf(stopped)).toBeUndefined();
    expect((stopped as Error).message).toBe(
      "The 40,000,000 CSV records this command reads need at least 2.56 GB " +
        "of heap, more than this process's limit of 0.10 GB, so it stopped. " +
        remedy,
    );
  });

  it("warns once of the heap and the memory an input may need", () => {
    checkInputRecords(5_000_000, {
      runsExchange: true,
      readings: readingsOf({
        mainThreadHeapLimitBytes: 1.5e9,
        containerLimitBytes: 3e9,
      }),
    });
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(
        /^This run may run out of memory .* of memory, and this container's limit is 3\.00 GB; .* of heap, and this process's limit is 1\.50 GB\. If it does, .*, or split the input into smaller files\.$/,
      ),
    );
  });

  it("never stops a run for the machine's or the container's memory", () => {
    const readings = readingsOf({ hostBytes: 2, containerLimitBytes: 1 });
    expect(() =>
      checkInputRecords(10, { runsExchange: true, readings }),
    ).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("weighs what a run may need only for a command that runs an exchange", () => {
    const readings = readingsOf({ hostBytes: runNeedBytes(3) });
    expect(ownInputShortfalls(3, { runsExchange: true, readings })).toEqual([]);
    expect(
      ownInputShortfalls(4, { runsExchange: true, readings }),
    ).toMatchObject([{ needBytes: runNeedBytes(4), limitedBy: "host" }]);
    expect(
      ownInputShortfalls(4, {
        runsExchange: false,
        readings: readingsOf({ hostBytes: 1, mainThreadHeapLimitBytes: 1 }),
      }),
    ).toEqual([]);
  });

  it("names a larger heap than the images' limit for an input that needs more", () => {
    const records = Math.ceil(
      (IMAGE_HEAP_LIMIT_MIB * 2 ** 20 * 2) / MAIN_THREAD_HEAP_BYTES_PER_RECORD,
    );
    const needMiB = Math.ceil(mainThreadHeapNeedBytes(records) / 2 ** 20);
    checkInputRecords(records, {
      runsExchange: true,
      readings: readingsOf({
        mainThreadHeapLimitBytes:
          records * LEAST_EXCHANGE_HEAP_BYTES_PER_RECORD,
      }),
    });
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(
        `NODE_OPTIONS=--max-old-space-size=${needMiB} in`,
      ),
    );
  });

  // The least heap_size_limit each whole run completed under, to within the
  // steps tried: docs/spec/FILE_SYNC_MEMORY.md, "The main thread's heap".
  it.each([
    [1_000_000, 299_892_736],
    [2_000_000, 457_179_136],
  ])(
    "covers the heap limit a whole run over %i records completes under",
    (records, limitBytes) => {
      expect(mainThreadHeapNeedBytes(records)).toBeGreaterThanOrEqual(
        limitBytes,
      );
    },
  );

  it("admits every input of the per-set maximum under the images' heap limit", () => {
    expect(mainThreadHeapNeedBytes(2 ** 24)).toBeLessThanOrEqual(
      IMAGE_HEAP_LIMIT_MIB * 2 ** 20,
    );
  });
});

// Whole runs whose parties each share `cells` columns of `characters`
// characters a record in all, half the records matched:
// docs/spec/FILE_SYNC_MEMORY.md, "The columns a run shares".
describe("the columns a run shares", () => {
  const sharing = (records: number, cells: number, characters: number) => ({
    cells: records * cells,
    characterBytes: records * characters,
  });

  it.each([
    [250_000, 17, 200, 630_681_600],
    [250_000, 64, 320, 1_023_606_784],
    [250_000, 2, 1_005, 1_315_622_912],
    [500_000, 64, 320, 1_944_891_392],
    [1_000_000, 17, 200, 1_602_875_392],
    [1_000_000, 64, 320, 3_551_215_616],
    [1_000_000, 2, 1_005, 4_095_131_648],
    [2_000_000, 17, 200, 3_121_356_800],
  ])(
    "warns of %i records sharing %i columns of %i characters at the memory the run peaked at, and not at the need",
    (records, cells, characters, peakBytes) => {
      const sharedColumns = sharing(records, cells, characters);
      const at = (hostBytes: number) =>
        ownInputShortfalls(records, {
          runsExchange: true,
          readings: readingsOf({ hostBytes }),
          sharedColumns,
        });
      const [short] = at(peakBytes - 1);
      expect(short).toMatchObject({
        what: `your ${records.toLocaleString("en-US")} records and the columns you share need`,
        limitedBy: "host",
        countsSharedColumns: true,
      });
      expect(at(short.needBytes)).toEqual([]);
    },
  );

  // The largest heap_size_limit each run ran out of heap under, where one was
  // tried, and the least it completed under.
  it.each([
    [17, 200, 520_093_696, 562_036_736],
    [64, 320, 1_149_239_296, 1_254_096_896],
    [2, 1_005, undefined, 729_808_896],
  ])(
    "warns of 1,000,000 records sharing %i columns of %i characters under a heap the run ran out of",
    (cells, characters, ranOutBytes, completedBytes) => {
      const records = 1_000_000;
      const sharedColumns = sharing(records, cells, characters);
      const needBytes = mainThreadHeapNeedBytes(records, sharedColumns);
      expect(needBytes).toBeGreaterThanOrEqual(completedBytes);
      const at = (mainThreadHeapLimitBytes: number, shared = sharedColumns) =>
        ownInputShortfalls(records, {
          runsExchange: true,
          readings: readingsOf({ mainThreadHeapLimitBytes }),
          sharedColumns: shared,
        });
      expect(at(ranOutBytes ?? completedBytes - 1)).toMatchObject([
        { needBytes, limitedBy: "heap" },
      ]);
      expect(at(needBytes)).toEqual([]);
      // The records alone fit there.
      expect(at(ranOutBytes ?? completedBytes - 1, sharing(0, 0, 0))).toEqual(
        [],
      );
    },
  );

  it("names no shared columns where only a PSI worker's heap is short", () => {
    const records = 1_000_000;
    const shortfalls = ownInputShortfalls(records, {
      runsExchange: true,
      readings: readingsOf({
        engineInWorker: true,
        engineHeapLimitBytes: psiRoundMemoryNeedBytes(records) - 1,
      }),
      sharedColumns: sharing(records, 17, 200),
    });
    expect(shortfalls).toMatchObject([
      {
        what: "your 1,000,000 records need",
        needBytes: psiRoundMemoryNeedBytes(records),
        limitedBy: "heap",
      },
    ]);
    expect(memoryWarning(shortfalls)).not.toContain("columns");
  });
});

describe("the check of the input files before the read", () => {
  const tenRecords = {
    runsExchange: true,
    readings: readingsOf({
      mainThreadHeapLimitBytes: mainThreadHeapNeedBytes(10),
    }),
  };

  it("takes several files together", async () => {
    const first = writeCsv(rows(6));
    const second = writeCsv(rows(5));
    expect(await checkInputFiles([first], tenRecords)).toBe(true);
    expect(warn).not.toHaveBeenCalled();
    expect(await checkInputFiles([first, second], tenRecords)).toBe(true);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("your 11 records need"),
    );
  });

  it("counts several files' records under the delimiter given", async () => {
    const files = [1, 2].map(() =>
      writeCsv("id;note\n" + '1;"a\nb"\n'.repeat(5)),
    );
    expect(
      await checkInputFiles(files, { ...tenRecords, csvDelimiter: ";" }),
    ).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it("stops several files a command only reads where together they cannot fit", async () => {
    const files = [writeCsv(rows(6)), writeCsv(rows(5))];
    const checked = (records: number): Promise<boolean> =>
      checkInputFiles(files, {
        runsExchange: false,
        readings: readingsOf({
          mainThreadHeapLimitBytes: records * LEAST_READ_HEAP_BYTES_PER_RECORD,
        }),
      });
    expect(await checked(11)).toBe(true);
    await expect(checked(10)).rejects.toThrow("The 11 CSV records");
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ["opens no file too small to hold more records than fit", 1_000, 0],
    ["does not parse a file whose line count fits", 3, 1],
    ["parses a file whose line count does not fit", 2, 2],
  ])("%s", async (_name, fitting, opened) => {
    const file = writeCsv(rows(3));
    const read = vi.spyOn(fs, "createReadStream");
    try {
      await checkInputFiles([file], {
        runsExchange: true,
        readings: readingsOf({ hostBytes: runNeedBytes(fitting) }),
      });
      expect(read).toHaveBeenCalledTimes(opened);
    } finally {
      read.mockRestore();
    }
  });

  it("leaves stdin and a path it cannot stat to the read", async () => {
    const readings = readingsOf({ mainThreadHeapLimitBytes: 0 });
    for (const input of ["-", path.join(os.tmpdir(), "alcove-no-such.csv")])
      expect(
        await checkInputFiles([input], { runsExchange: true, readings }),
      ).toBe(false);
  });
});

describe("the CLI's input read", () => {
  // Each a file of four records whose line count is over four.
  const overcounted: Array<[string, string, string | undefined]> = [
    [
      "a line break inside a quoted field of every record",
      "id,note\n" + '1,"a\nb"\n'.repeat(4),
      undefined,
    ],
    [
      "trailing blank lines",
      "id,note\n" + "1,a\n".repeat(4) + "\n".repeat(4),
      undefined,
    ],
    [
      "quoted line breaks and another delimiter",
      "id;note\n" + '1;"a\nb"\n'.repeat(4),
      ";",
    ],
  ];

  it.each(overcounted)(
    "reads a file that fits by its records and not by its lines, with %s",
    async (_name, body, csvDelimiter) => {
      const file = writeCsv(body);
      expect(await maxCsvRecords(file)).toBe(8);
      const limit = vi
        .spyOn(process, "constrainedMemory")
        .mockReturnValue(runNeedBytes(4));
      try {
        const read = await loadInputRows(file, {
          csvDelimiter,
          runsExchange: true,
        });
        expect(read.rawRows).toHaveLength(4);
      } finally {
        limit.mockRestore();
      }
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it.each(overcounted)(
    "warns of a file too large by its records with their true count, with %s",
    async (_name, body, csvDelimiter) => {
      const file = writeCsv(body);
      const limit = vi
        .spyOn(process, "constrainedMemory")
        .mockReturnValue(runNeedBytes(3));
      try {
        const read = await loadInputRows(file, {
          csvDelimiter,
          runsExchange: true,
        });
        expect(read.rawRows).toHaveLength(4);
      } finally {
        limit.mockRestore();
      }
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining("your 4 records need"),
      );
    },
  );

  it("raises the read's own error for an input over the heap that it cannot parse", async () => {
    const file = writeCsv("id,note\n1,a\n2,b,c\n");
    const read = () => loadInputRows(file, { runsExchange: true });
    const fault: unknown = await read().catch((error: unknown) => error);
    heapLimit.bytes = 1;
    try {
      await expect(read()).rejects.toEqual(fault);
    } finally {
      heapLimit.bytes = undefined;
    }
    expect(fault).toBeInstanceOf(UsageError);
    expect((fault as Error).message).toContain(
      "CSV parse failed at data row 2",
    );
  });

  it("stops an exchange's input the heap can never hold before it holds the rows", async () => {
    const file = writeCsv("id\n" + "1\n".repeat(300_000));
    heapLimit.bytes = 300_000 * LEAST_EXCHANGE_HEAP_BYTES_PER_RECORD - 1;
    const read = vi.spyOn(fs, "createReadStream");
    try {
      await expect(loadInputRows(file, { runsExchange: true })).rejects.toThrow(
        "300,000 CSV records this command reads",
      );
      // The two counts alone opened the file.
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      read.mockRestore();
      heapLimit.bytes = undefined;
    }
  });

  it("weighs no heap for a command that runs no exchange, whose rows are held outside it", async () => {
    const file = writeCsv(rows(3));
    heapLimit.bytes = 1;
    const read = vi.spyOn(fs, "createReadStream");
    try {
      expect((await loadInputRows(file)).rawRows).toHaveLength(3);
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      read.mockRestore();
      heapLimit.bytes = undefined;
    }
  });

  it("reads with one warning an input the run's memory may not hold, and with none for a command that runs no exchange", async () => {
    const limit = vi.spyOn(process, "constrainedMemory").mockReturnValue(1);
    try {
      const file = writeCsv(rows(3));
      await expect(loadInputRows(file)).resolves.toMatchObject({
        columns: ["id", "ssn"],
      });
      expect(warn).not.toHaveBeenCalled();
      await expect(
        loadInputRows(file, { runsExchange: true }),
      ).resolves.toMatchObject({ columns: ["id", "ssn"] });
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      limit.mockRestore();
    }
  });

  const twoRecordsOfRun = 2 * MAIN_THREAD_HEAP_BYTES_PER_RECORD;
  it.each([
    ["an exchange", "warns once of", true, twoRecordsOfRun, undefined, 1],
    [
      "a command that only reads",
      "reads without a warning",
      false,
      twoRecordsOfRun,
      undefined,
      0,
    ],
    [
      "an exchange",
      "stops",
      true,
      LEAST_EXCHANGE_HEAP_BYTES_PER_RECORD,
      UsageError,
      0,
    ],
  ])(
    "for %s, %s records read from stdin, once they are read",
    async (_name, _outcome, runsExchange, heapLimitBytes, thrown, warnings) => {
      const stdin = vi
        .spyOn(process, "stdin", "get")
        .mockReturnValue(Readable.from([rows(3)]) as typeof process.stdin);
      heapLimit.bytes = heapLimitBytes;
      try {
        const outcome: unknown = await loadInputRows("-", {
          allowStdin: true,
          runsExchange,
        }).catch((error: unknown) => error);
        if (thrown === undefined)
          expect(outcome).toMatchObject({ columns: ["id", "ssn"] });
        else expect(outcome).toBeInstanceOf(thrown);
      } finally {
        heapLimit.bytes = undefined;
        stdin.mockRestore();
      }
      expect(warn).toHaveBeenCalledTimes(warnings);
    },
  );
});

describe("a spreadsheet as the input", () => {
  it.each([false, true])(
    "is refused as bad input, with runsExchange %s",
    async (runsExchange) => {
      const file = writeCsv("PK\u0003\u0004\u0014\u0000;\n");
      const refused = loadInputRows(file, { runsExchange });
      await expect(refused).rejects.toBeInstanceOf(UsageError);
      await expect(refused).rejects.toThrow(SPREADSHEET_OR_ZIP_FILE_MESSAGE);
    },
  );
});
