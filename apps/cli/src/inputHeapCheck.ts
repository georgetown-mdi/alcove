import fs from "node:fs";

import {
  MAIN_THREAD_HEAP_BYTES_PER_RECORD,
  suggestedHeapMiB,
} from "@alcove/cli-contract";
import { UsageError } from "@alcove/errors/errors";
import {
  failureCauseSentence,
  markFailureCause,
  type FailureCauseOfKind,
} from "@alcove/failure-causes/failureCause";
import { streamCSVRows } from "@alcove/csv/file";
import { formatCount } from "@alcove/failure-causes/formatCount";
import { getLogger } from "@alcove/untrusted-text/logger";

import { remedyForCause } from "./failureRemedy";
import {
  assessPsiMemory,
  memoryWarning,
  NO_SHARED_COLUMNS,
  readMemory,
  SHARED_CELL_HEAP_BYTES,
  SHARED_CHARACTER_BYTE_HEAP_BYTES,
  unstatedShortfalls,
  type MemoryReadings,
  type MemoryShortfall,
  type SharedColumnsSize,
} from "./psiMemoryBudget";
import { psiEngineRunsInWorker } from "./psiWorkerHost";
import { openInputSource } from "./util/dataIo";

export { MAIN_THREAD_HEAP_BYTES_PER_RECORD };

/**
 * The least main-thread heap an input record takes in an exchange, in bytes:
 * its place in one list of the matching. The rows and their cleaned values are
 * held outside the heap (docs/spec/FILE_SYNC_MEMORY.md, "The least an input
 * takes").
 */
export const LEAST_EXCHANGE_HEAP_BYTES_PER_RECORD = 8;

/**
 * The least main-thread heap a record takes in `alcove record verify`, which
 * holds its files' rows on the heap, in bytes: what a record with one blank or
 * single-character cell keeps after a full collection.
 */
export const LEAST_READ_HEAP_BYTES_PER_RECORD = 64;

/** The smallest a CSV record can be on disk: one character and a line terminator. */
const SMALLEST_RECORD_BYTES = 2;

const LF = 0x0a;
const CR = 0x0d;

/** The least heap the main thread takes to hold `records`, in bytes. */
function leastInputHeapBytes(records: number, runsExchange: boolean): number {
  return (
    records *
    (runsExchange
      ? LEAST_EXCHANGE_HEAP_BYTES_PER_RECORD
      : LEAST_READ_HEAP_BYTES_PER_RECORD)
  );
}

/**
 * The heap the main thread needs for a whole run over `records` records, with
 * what the columns this party shares add.
 */
export function mainThreadHeapNeedBytes(
  records: number,
  shared: SharedColumnsSize = NO_SHARED_COLUMNS,
): number {
  return (
    records * MAIN_THREAD_HEAP_BYTES_PER_RECORD +
    shared.cells * SHARED_CELL_HEAP_BYTES +
    shared.characterBytes * SHARED_CHARACTER_BYTE_HEAP_BYTES
  );
}

/**
 * The most records the CSV file at `path` can hold: its line count less the
 * header, counted without parsing. The parser takes one line ending from the
 * start of the file -- LF, CRLF, or CR -- and reads the others as text, so the
 * line count is the larger of the lines ended by an LF or a lone CR and the
 * lines ended by a CR. A line break in a quoted field and a blank line each add
 * a line, so the count can be over the parser's and is never below it.
 */
export async function maxCsvRecords(path: string): Promise<number> {
  let lfs = 0;
  let crs = 0;
  let loneCrs = 0;
  let previousEndedInCr = false;
  let lastByte: number | undefined;
  for await (const chunk of fs.createReadStream(path)) {
    const bytes = chunk as Buffer;
    if (bytes.length === 0) continue;
    if (previousEndedInCr && bytes[0] !== LF) loneCrs++;
    for (let at = bytes.indexOf(LF); at !== -1; at = bytes.indexOf(LF, at + 1))
      lfs++;
    for (
      let at = bytes.indexOf(CR);
      at !== -1;
      at = bytes.indexOf(CR, at + 1)
    ) {
      crs++;
      if (at + 1 < bytes.length && bytes[at + 1] !== LF) loneCrs++;
    }
    lastByte = bytes[bytes.length - 1];
    previousEndedInCr = lastByte === CR;
  }
  if (lastByte === undefined) return 0;
  if (previousEndedInCr) loneCrs++;
  const lines = Math.max(
    lfs + loneCrs + (lastByte === LF || lastByte === CR ? 0 : 1),
    crs + (lastByte === CR ? 0 : 1),
  );
  return Math.max(0, lines - 1);
}

/**
 * The records the CLI's read yields from the CSV file at `path`, counted by the
 * same parser one chunk at a time, so no row is kept; a quoted field that never
 * closes is held as text to the end of the file. Rejects with the error the
 * read itself raises where the file cannot be opened or parsed.
 */
export async function countCsvRecords(
  path: string,
  csvDelimiter?: string,
): Promise<number> {
  let records = 0;
  await streamCSVRows(
    openInputSource(path),
    (rows) => {
      records += rows.length;
    },
    undefined,
    csvDelimiter,
  );
  return records;
}

/** What the checks of this party's own input decide on. */
export interface InputMemoryOptions {
  /** Whether the command runs an exchange over the records. Where it does
   * not, it holds their rows on the main thread's heap. */
  runsExchange: boolean;
  readings?: MemoryReadings;
}

/**
 * What a run over an input of `records` may need over what this process has: the
 * heap the main thread takes to hold it, and the memory matching it takes, each
 * with what `sharedColumns` add once the caller knows them. A need for heap
 * within a larger one is left out. Empty where not
 * `runsExchange`: what a read alone takes a record varies too much with the
 * record's shape to warn on (docs/spec/FILE_SYNC_MEMORY.md, "The main
 * thread's heap").
 */
export function ownInputShortfalls(
  records: number,
  {
    runsExchange,
    readings = readMemory(psiEngineRunsInWorker()),
    sharedColumns = NO_SHARED_COLUMNS,
  }: InputMemoryOptions & { sharedColumns?: SharedColumnsSize },
): MemoryShortfall[] {
  if (!runsExchange) return [];
  const needs: Array<Omit<MemoryShortfall, "what" | "split">> = [
    {
      needBytes: mainThreadHeapNeedBytes(records, sharedColumns),
      countsSharedColumns: sharedColumns.cells > 0,
      availableBytes: readings.mainThreadHeapLimitBytes,
      limitedBy: "heap",
    },
    assessPsiMemory(
      { roundElements: records, inputRecords: records, sharedColumns },
      readings,
    ),
  ];
  return needs
    .filter(({ needBytes, availableBytes }) => needBytes > availableBytes)
    .map((need) => ({
      ...need,
      what:
        `your ${formatCount(records)} records ` +
        `${need.countsSharedColumns ? "and the columns you share " : ""}need`,
      split: "split the input into smaller files",
    }))
    .sort((a, b) => b.needBytes - a.needBytes)
    .reduce<MemoryShortfall[]>(
      (stated, next) => [...stated, ...unstatedShortfalls([next], stated)],
      [],
    );
}

/**
 * Stop, with a {@link UsageError}, a command whose `records` need more heap at
 * the least than this process's limit, and warn on stderr about a run that may
 * run out of memory, for its records alone. `reportRunMemory` gives the
 * machine-interface stream its warning once the run has one, with the columns
 * the run shares counted too, so it can state a larger need or be the only one.
 */
export function checkInputRecords(
  records: number,
  options: InputMemoryOptions,
): void {
  const { runsExchange, readings = readMemory(psiEngineRunsInWorker()) } =
    options;
  const leastBytes = leastInputHeapBytes(records, runsExchange);
  if (leastBytes > readings.mainThreadHeapLimitBytes) {
    const cause: FailureCauseOfKind<"memory-shortfall"> = {
      kind: "memory-shortfall",
      check: "own-input",
      records,
      needBytes: leastBytes,
      heapLimitBytes: readings.mainThreadHeapLimitBytes,
      suggestedHeapMiB: suggestedHeapMiB(mainThreadHeapNeedBytes(records)),
    };
    const sentence = failureCauseSentence(cause);
    // Only a run's failure is reported by its cause: an accept opens its event
    // stream on one.
    throw runsExchange
      ? markFailureCause(new UsageError(sentence), cause)
      : new UsageError(`${sentence} ${remedyForCause(cause)}`);
  }
  const shortfalls = ownInputShortfalls(records, { runsExchange, readings });
  if (shortfalls.length > 0) getLogger("input").warn(memoryWarning(shortfalls));
}

/**
 * {@link checkInputRecords} on the CSV files at `inputs`, taken together,
 * before their rows are held. Stdin (`-`) is never counted. Returns whether it
 * checked the other paths: a pipe, and a path it cannot stat or read, are left
 * to the read. Files that fit by their size, or by their line count, are not
 * parsed; the others are decided on {@link countCsvRecords}, and a file it
 * cannot parse is rejected with the read's own error.
 */
export async function checkInputFiles(
  inputs: readonly string[],
  { csvDelimiter, ...options }: InputMemoryOptions & { csvDelimiter?: string },
): Promise<boolean> {
  const { runsExchange, readings = readMemory(psiEngineRunsInWorker()) } =
    options;
  const fits = (records: number): boolean =>
    leastInputHeapBytes(records, runsExchange) <=
      readings.mainThreadHeapLimitBytes &&
    ownInputShortfalls(records, { runsExchange, readings }).length === 0;
  const files = inputs.filter((path) => path !== "-");
  if (files.length === 0) return false;
  try {
    const stats = files.map((path) => fs.statSync(path));
    if (!stats.every((stat) => stat.isFile())) return false;
    const bytes = stats.reduce((total, stat) => total + stat.size, 0);
    if (fits(Math.floor(bytes / SMALLEST_RECORD_BYTES))) return true;
    let most = 0;
    for (const path of files) most += await maxCsvRecords(path);
    if (fits(most)) return true;
  } catch {
    return false;
  }
  let records = 0;
  for (const path of files)
    records += await countCsvRecords(path, csvDelimiter);
  checkInputRecords(records, options);
  return true;
}
