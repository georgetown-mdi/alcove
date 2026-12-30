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

import { UsageError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { loadCSVFile } from "@alcove/csv/file";
import { SPREADSHEET_OR_ZIP_FILE_MESSAGE } from "@alcove/csv/spreadsheetFile";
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
    // Both reads take 64 KiB chunks. The parser then takes CR as the line
    // ending and reads each LF as text, so the last LF is a record of its own.
    const header = "id\r\n";
    const pad = "x".repeat(64 * 1024 - header.length - 1);
    const file = writeCsv(`${header}${pad}\r\ny\r\n`);
    const parsed = await loadCSVFile(openInputSource(file));
    expect(parsed.data).toHaveLength(3);
    expect(await maxCsvRecords(file)).toBe(3);
  });

  // Each form, with how far the line count runs over the records the parser
  // reads.
  it.each([
    ["a line break inside a quoted field", 'id,note\n1,"a\nb"\n2,c\n', 2, 1],
    ["a trailing blank line", "id,note\n1,a\n2,b\n\n", 2, 1],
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
      "a command that only reads",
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
        readings: readingsOf({ mainThreadHeapLimitBytes: 1e9 }),
      });
    } catch (error) {
      return error;
    }
    throw new Error("expected a refusal");
  };
  const remedy =
    "Set NODE_OPTIONS=--max-old-space-size=" +
    `${Math.ceil((40_000_000 * MAIN_THREAD_HEAP_BYTES_PER_RECORD) / 2 ** 20)} ` +
    "in the environment and run the command again.";

  it("states the least need, the limit and the setting, with its cause on an exchange", () => {
    const stopped = refusal(true);
    expect(failureCauseOf(stopped)).toMatchObject({
      kind: "memory-shortfall",
      check: "own-input",
      records: 40_000_000,
      needBytes: 40_000_000 * LEAST_EXCHANGE_HEAP_BYTES_PER_RECORD,
      heapLimitBytes: 1e9,
    });
    expect(renderFailureForOperator(stopped)).toBe(
      "The 40,000,000 CSV records this command reads need at least 5.76 GB " +
        "of heap, more than this process's limit of 1.00 GB, so it stopped." +
        `\n${remedy}`,
    );
  });

  it("states the same with no cause for a command that runs no exchange", () => {
    const stopped = refusal(false);
    expect(failureCauseOf(stopped)).toBeUndefined();
    expect((stopped as Error).message).toBe(
      "The 40,000,000 CSV records this command reads need at least 2.56 GB " +
        "of heap, more than this process's limit of 1.00 GB, so it stopped. " +
        remedy,
    );
  });

  it("warns once of the heap and the memory an input may need", () => {
    checkInputRecords(5_000_000, {
      runsExchange: true,
      readings: readingsOf({
        mainThreadHeapLimitBytes: 4_395_630_592,
        containerLimitBytes: 4e9,
      }),
    });
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(
        /^This run may run out of memory .* of memory, and this container's limit is 4\.00 GB; .* of heap, and this process's limit is 4\.40 GB\. If it does, .*, or split the input into smaller files\.$/,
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

  // The most main-thread heap a full collection left in use in each party's
  // whole run: docs/spec/FILE_SYNC_MEMORY.md, "The main thread's heap".
  it.each([
    ["starter", 2_000_000, 1_809_353_048],
    ["joiner", 2_000_000, 1_816_748_184],
    ["starter", 4_000_000, 3_440_563_144],
    ["joiner", 4_000_000, 3_365_387_080],
  ])(
    "covers the heap the %s of a whole run over %i records keeps",
    (_party, records, liveBytes) => {
      expect(mainThreadHeapNeedBytes(records)).toBeGreaterThanOrEqual(
        liveBytes,
      );
    },
  );

  it("admits fewer records at the measured default heap than the largest input measured to be read and counted there", () => {
    // docs/spec/FILE_SYNC_MEMORY.md, "The main thread's heap": 6,500,000 records
    // were read and counted at a heap_size_limit of 4,395,630,592 bytes;
    // 6,750,000 were not.
    expect(
      Math.floor(4_395_630_592 / MAIN_THREAD_HEAP_BYTES_PER_RECORD),
    ).toBeLessThanOrEqual(6_500_000);
  });

  it("admits every input of the per-set maximum under the images' heap limit", () => {
    expect(mainThreadHeapNeedBytes(2 ** 24)).toBeLessThanOrEqual(
      IMAGE_HEAP_LIMIT_MIB * 2 ** 20,
    );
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
      heapLimit.bytes = 4 * LEAST_READ_HEAP_BYTES_PER_RECORD;
      try {
        const read = await loadInputRows(file, { csvDelimiter });
        expect(read.rawRows).toHaveLength(4);
      } finally {
        heapLimit.bytes = undefined;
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
    const fault: unknown = await loadInputRows(file).catch(
      (error: unknown) => error,
    );
    heapLimit.bytes = 1;
    try {
      await expect(loadInputRows(file)).rejects.toEqual(fault);
    } finally {
      heapLimit.bytes = undefined;
    }
    expect(fault).toBeInstanceOf(UsageError);
    expect((fault as Error).message).toContain(
      "CSV parse failed at data row 2",
    );
  });

  it.each([
    ["a command that runs an exchange", true, "CSV records this command reads"],
    ["a command that only reads", false, "300,000 CSV records"],
  ])(
    "for %s, stops an input the heap can never hold before it holds the rows",
    async (_name, runsExchange, sentence) => {
      const file = writeCsv("id\n" + "1\n".repeat(300_000));
      const leastBytes = runsExchange
        ? LEAST_EXCHANGE_HEAP_BYTES_PER_RECORD
        : LEAST_READ_HEAP_BYTES_PER_RECORD;
      heapLimit.bytes = 300_000 * leastBytes - 1;
      const read = vi.spyOn(fs, "createReadStream");
      try {
        const stopped: unknown = await loadInputRows(file, {
          runsExchange,
        }).catch((error: unknown) => error);
        expect((stopped as Error).message).toContain(sentence);
        // The two counts alone opened the file.
        expect(read).toHaveBeenCalledTimes(2);
      } finally {
        read.mockRestore();
        heapLimit.bytes = undefined;
      }
    },
  );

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
      "a command that only reads",
      "stops",
      false,
      LEAST_READ_HEAP_BYTES_PER_RECORD,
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
