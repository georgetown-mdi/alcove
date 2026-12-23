import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  failureCauseOf,
  getLogger,
  loadCSVFile,
  UsageError,
} from "@alcove/core";

import {
  checkInputFitsMainThreadHeap,
  checkInputFitsRunMemory,
  countCsvRecords,
  inputHeapShortfallMessage,
  inputHeapShortfallOverrideNotice,
  MAIN_THREAD_HEAP_BYTES_PER_RECORD,
  mainThreadHeapNeedBytes,
} from "../../src/inputHeapCheck";
import { loadInputRows } from "../../src/onlineBootstrap";
import {
  IMAGE_HEAP_LIMIT_MIB,
  inputMemoryNeedBytes,
  psiRoundMemoryNeedBytes,
  type MemoryReadings,
} from "../../src/psiMemoryBudget";
import { openInputSource } from "../../src/util/dataIo";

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
    expect(await countCsvRecords(writeCsv(rows(3)))).toBe(3);
    expect(await countCsvRecords(writeCsv(rows(3).trimEnd()))).toBe(3);
    expect(await countCsvRecords(writeCsv("id,ssn\n"))).toBe(0);
    expect(await countCsvRecords(writeCsv(""))).toBe(0);
  });

  it.each([
    ["LF", "\n"],
    ["CRLF", "\r\n"],
    ["bare CR", "\r"],
  ])(
    "never counts fewer records than the core CSV read parses, with %s line endings",
    async (_name, ending) => {
      const records = 5;
      for (const finalEnding of [true, false]) {
        let body = rows(records).replaceAll("\n", ending);
        if (!finalEnding) body = body.slice(0, -ending.length);
        const file = writeCsv(body);
        const parsed = await loadCSVFile(openInputSource(file));
        expect(parsed.data).toHaveLength(records);
        expect(await countCsvRecords(file)).toBeGreaterThanOrEqual(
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
    expect(await countCsvRecords(file)).toBe(3);
  });

  // Each form, with how far the line count runs over the records the parser
  // reads: never under, so a difference errs toward refusing.
  it.each([
    ["a line break inside a quoted field", 'id,note\n1,"a\nb"\n2,c\n', 2, 1],
    ["a trailing blank line", "id,note\n1,a\n2,b\n\n", 2, 1],
    ["a byte-order mark", "\ufeffid,note\n1,a\n2,b\n", 2, 0],
  ])(
    "counts %s at or over the records the parser reads",
    async (_name, body, records, over) => {
      const file = writeCsv(body);
      const parsed = await loadCSVFile(openInputSource(file));
      expect(parsed.data).toHaveLength(records);
      expect(await countCsvRecords(file)).toBe(records + over);
    },
  );

  it("counts a bare CR split across read chunks", async () => {
    const header = "id\r";
    const pad = "x".repeat(64 * 1024 - header.length - 1);
    const file = writeCsv(`${header}${pad}\ry\r`);
    expect(await countCsvRecords(file)).toBe(2);
  });
});

describe("the main thread's heap check", () => {
  // A heap that admits exactly ten records.
  const tenRecordHeap = mainThreadHeapNeedBytes(10);

  it("admits an input at the records the heap holds", async () => {
    await expect(
      checkInputFitsMainThreadHeap(writeCsv(rows(10)), {
        heapLimitBytes: tenRecordHeap,
      }),
    ).resolves.toBeUndefined();
  });

  it("refuses an input one record over, as a usage error naming the input's size, the limit and the NODE_OPTIONS line", async () => {
    const file = writeCsv(rows(11));
    const outcome = await checkInputFitsMainThreadHeap(file, {
      heapLimitBytes: tenRecordHeap,
    }).catch((error: unknown) => error);
    expect(outcome).toBeInstanceOf(UsageError);
    expect((outcome as Error).message).toBe(
      inputHeapShortfallMessage({
        records: 11,
        fileBytes: fs.statSync(file).size,
        heapLimitBytes: tenRecordHeap,
      }),
    );
  });

  it("checks several files against the heap together", async () => {
    const first = writeCsv(rows(6));
    const second = writeCsv(rows(5));
    await expect(
      checkInputFitsMainThreadHeap([first, second], {
        heapLimitBytes: tenRecordHeap,
      }),
    ).rejects.toThrow("the 2 CSV files hold 11 records");
    await expect(
      checkInputFitsMainThreadHeap([first, second], {
        heapLimitBytes: mainThreadHeapNeedBytes(11),
      }),
    ).resolves.toBeUndefined();
  });

  it("logs and admits an input one record over under --allow-memory-shortfall", async () => {
    const file = writeCsv(rows(11));
    const info = vi.spyOn(getLogger("input"), "info");
    try {
      await expect(
        checkInputFitsMainThreadHeap(file, {
          heapLimitBytes: tenRecordHeap,
          allowShortfall: true,
        }),
      ).resolves.toBeUndefined();
      expect(info).toHaveBeenCalledWith(
        inputHeapShortfallOverrideNotice({
          records: 11,
          fileBytes: fs.statSync(file).size,
          heapLimitBytes: tenRecordHeap,
        }),
      );
    } finally {
      info.mockRestore();
    }
  });

  it("does not read stdin or a path it cannot stat", async () => {
    await expect(
      checkInputFitsMainThreadHeap("-", { heapLimitBytes: 0 }),
    ).resolves.toBeUndefined();
    await expect(
      checkInputFitsMainThreadHeap(path.join(os.tmpdir(), "no-such.csv"), {
        heapLimitBytes: 0,
      }),
    ).resolves.toBeUndefined();
  });

  it("states the records, the file's size, the need, the limit and the setting", () => {
    expect(
      inputHeapShortfallMessage({
        records: 7_000_000,
        fileBytes: 256_609_852,
        heapLimitBytes: 4_395_630_592,
      }),
    ).toBe(
      `the CSV input holds 7,000,000 records (256.6 MB), and reading and ` +
        `preparing them needs about ` +
        `${((7_000_000 * MAIN_THREAD_HEAP_BYTES_PER_RECORD) / 1e9).toFixed(2)} GB ` +
        `of heap, more than this process's limit of 4.40 GB. Set ` +
        `NODE_OPTIONS=--max-old-space-size=${IMAGE_HEAP_LIMIT_MIB} in the ` +
        `environment and run the command again, or pass ` +
        `--allow-memory-shortfall to run anyway; the run may then run out of ` +
        `heap while it reads the input and end with exit 134.`,
    );
  });

  it("suggests more than the images' limit for an input that needs more", () => {
    const records = Math.ceil(
      (IMAGE_HEAP_LIMIT_MIB * 2 ** 20 * 2) / MAIN_THREAD_HEAP_BYTES_PER_RECORD,
    );
    const needMiB = Math.ceil(mainThreadHeapNeedBytes(records) / 2 ** 20);
    expect(
      inputHeapShortfallMessage({
        records,
        fileBytes: 1,
        heapLimitBytes: 1,
      }),
    ).toContain(`NODE_OPTIONS=--max-old-space-size=${needMiB} in`);
  });

  it("admits fewer records at the measured default heap than the largest input measured to complete there", () => {
    // docs/spec/FILE_SYNC_MEMORY.md, "The main thread's heap": 6,500,000 records
    // completed at a heap_size_limit of 4,395,630,592 bytes; 6,750,000 did not.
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

describe("the run's memory check before the read", () => {
  const needBytes = (records: number): number =>
    psiRoundMemoryNeedBytes(records) + inputMemoryNeedBytes(records);
  const hostOf = (hostBytes: number): MemoryReadings => ({
    engineHeapLimitBytes: 20e9,
    engineInWorker: true,
    mainThreadHeapLimitBytes: 20e9,
    hostBytes,
    containerLimitBytes: undefined,
  });

  it("admits an input whose matching and records together fit, and refuses one record more", async () => {
    const readings = hostOf(needBytes(3));
    await expect(
      checkInputFitsRunMemory(writeCsv(rows(3)), { readings }),
    ).resolves.toBeUndefined();
    const refusal: unknown = await checkInputFitsRunMemory(writeCsv(rows(4)), {
      readings,
    }).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(UsageError);
    expect(failureCauseOf(refusal)).toEqual({
      kind: "memory-shortfall",
      check: "own-round",
      records: 4,
      needBytes: needBytes(4),
      inputBytes: inputMemoryNeedBytes(4),
      availableBytes: needBytes(3),
      limitedBy: "host",
    });
  });

  it("does not count a file too small to hold more records than fit", async () => {
    const countRecords = vi.fn(countCsvRecords);
    await checkInputFitsRunMemory(writeCsv(rows(3)), {
      readings: hostOf(needBytes(1_000)),
      countRecords,
    });
    expect(countRecords).not.toHaveBeenCalled();
  });

  it("leaves stdin and a path it cannot stat to the read", async () => {
    const readings = hostOf(1);
    for (const input of ["-", path.join(os.tmpdir(), "alcove-no-such.csv")])
      await expect(
        checkInputFitsRunMemory(input, { readings }),
      ).resolves.toBeUndefined();
  });
});

describe("the CLI's input read", () => {
  it("refuses 4,000,000 records in a 2 GB container before it parses them, for a command that runs an exchange", async () => {
    const file = writeCsv("id\n" + "1\n".repeat(4_000_000));
    const limit = vi.spyOn(process, "constrainedMemory").mockReturnValue(2e9);
    const read = vi.spyOn(fs, "createReadStream");
    try {
      const refusal: unknown = await loadInputRows(file, {
        runsExchange: true,
      }).catch((error: unknown) => error);
      expect(failureCauseOf(refusal)).toMatchObject({
        check: "own-round",
        records: 4_000_000,
        availableBytes: 2e9,
        limitedBy: "container",
      });
      // The count alone opened the file.
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      read.mockRestore();
      limit.mockRestore();
    }
  });

  it("reads an input the run's memory cannot hold under --allow-memory-shortfall, and for a command that runs no exchange", async () => {
    const limit = vi.spyOn(process, "constrainedMemory").mockReturnValue(1);
    const info = vi.spyOn(getLogger("input"), "info");
    try {
      const file = writeCsv(rows(3));
      await expect(loadInputRows(file)).resolves.toMatchObject({
        columns: ["id", "ssn"],
      });
      expect(info).not.toHaveBeenCalled();
      await expect(
        loadInputRows(file, { runsExchange: true, allowMemoryShortfall: true }),
      ).resolves.toMatchObject({ columns: ["id", "ssn"] });
      expect(info).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(
          /^running with --allow-memory-shortfall: this run needs about .* to match its 3 records/,
        ),
      );
    } finally {
      info.mockRestore();
      limit.mockRestore();
    }
  });

  it("refuses before it parses an input the heap cannot hold", async () => {
    heapLimit.bytes = mainThreadHeapNeedBytes(2);
    try {
      await expect(loadInputRows(writeCsv(rows(3)))).rejects.toThrow(
        /the CSV input holds 3 records/,
      );
    } finally {
      heapLimit.bytes = undefined;
    }
    await expect(loadInputRows(writeCsv(rows(3)))).resolves.toMatchObject({
      columns: ["id", "ssn"],
    });
  });

  it("reads an input the heap cannot hold under --allow-memory-shortfall", async () => {
    heapLimit.bytes = mainThreadHeapNeedBytes(2);
    const info = vi.spyOn(getLogger("input"), "info");
    try {
      await expect(
        loadInputRows(writeCsv(rows(3)), { allowMemoryShortfall: true }),
      ).resolves.toMatchObject({ columns: ["id", "ssn"] });
      expect(info).toHaveBeenCalledWith(
        expect.stringMatching(
          /^running with --allow-memory-shortfall: the CSV input holds 3 records/,
        ),
      );
    } finally {
      info.mockRestore();
      heapLimit.bytes = undefined;
    }
  });
});
