import fs from "node:fs";
import { getHeapStatistics } from "node:v8";

import {
  MAIN_THREAD_HEAP_BYTES_PER_RECORD,
  suggestedHeapMiB,
} from "@alcove/cli-contract";
import { UsageError } from "@alcove/errors/errors";
import { memoryShortfallFinding } from "@alcove/core/failureCause";
import { streamCSVRows } from "@alcove/core/file";
import { formatCount } from "@alcove/core/utils/formatCount";
import { getLogger } from "@alcove/untrusted-text/logger";

import {
  assessPsiMemory,
  ownRoundShortfallCause,
  ownRoundShortfallRefusal,
  psiMemoryStatement,
  readMemory,
  type MemoryReadings,
  type PsiMemoryAssessment,
} from "./psiMemoryBudget";
import { psiEngineRunsInWorker } from "./psiWorkerHost";
import { openInputSource } from "./util/dataIo";

export { MAIN_THREAD_HEAP_BYTES_PER_RECORD };

/** The smallest a CSV record can be on disk: one character and a line terminator. */
const SMALLEST_RECORD_BYTES = 2;

const LF = 0x0a;
const CR = 0x0d;

/** The heap the main thread needs to read and prepare `records` records. */
export function mainThreadHeapNeedBytes(records: number): number {
  return records * MAIN_THREAD_HEAP_BYTES_PER_RECORD;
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

/** The two counts the checks take of an input file, the quick one first. */
export interface CsvRecordCounts {
  /** {@link maxCsvRecords}: a file that fits by it is not counted again. */
  most: (path: string) => Promise<number>;
  /** {@link countCsvRecords}: the count a refusal is decided on and states. */
  exact: (path: string) => Promise<number>;
}

/**
 * The counts of files read under `csvDelimiter`, a comma when omitted. Each
 * count of a path is taken once, so checks sharing the result read a file once
 * for each.
 */
export function csvRecordCounts(csvDelimiter?: string): CsvRecordCounts {
  const once = (
    count: (path: string) => Promise<number>,
  ): ((path: string) => Promise<number>) => {
    const counted = new Map<string, Promise<number>>();
    return (path) => {
      const earlier = counted.get(path);
      if (earlier !== undefined) return earlier;
      const records = count(path);
      counted.set(path, records);
      return records;
    };
  };
  return {
    most: once(maxCsvRecords),
    exact: once((path) => countCsvRecords(path, csvDelimiter)),
  };
}

function gigabytes(bytes: number): string {
  return `${(bytes / 1e9).toFixed(2)} GB`;
}

interface InputHeapShortfall {
  records: number;
  fileBytes: number;
  /** The files counted together; more than one when the command holds them at once. */
  fileCount?: number;
  heapLimitBytes: number;
}

function inputHeapShortfallSentence(params: InputHeapShortfall): string {
  const needBytes = mainThreadHeapNeedBytes(params.records);
  const subject =
    params.fileCount === undefined || params.fileCount === 1
      ? "the CSV input holds"
      : `the ${params.fileCount} CSV files hold`;
  return (
    `${subject} ${formatCount(params.records)} records ` +
    `(${(params.fileBytes / 1e6).toFixed(1)} MB), and reading and preparing them needs ` +
    `about ${gigabytes(needBytes)} of heap, more than this process's limit ` +
    `of ${gigabytes(params.heapLimitBytes)}`
  );
}

/**
 * The refusal for an input the main thread's heap cannot hold. With
 * `offerOverride: false`, for a command with no `--allow-memory-shortfall`
 * flag, the refusal names a larger machine in its place.
 */
export function inputHeapShortfallMessage(
  params: InputHeapShortfall,
  { offerOverride = true }: { offerOverride?: boolean } = {},
): string {
  const needBytes = mainThreadHeapNeedBytes(params.records);
  const raiseHeap =
    `Set NODE_OPTIONS=--max-old-space-size=${suggestedHeapMiB(needBytes)} in the ` +
    `environment and run the command again`;
  if (!offerOverride)
    return (
      `${inputHeapShortfallSentence(params)}. ${raiseHeap}, or run it on a ` +
      `machine with more memory.`
    );
  return (
    `${inputHeapShortfallSentence(params)}. ${raiseHeap}, or pass ` +
    `--allow-memory-shortfall to run anyway; the run may then run out of ` +
    `heap while it reads the input and end with exit 134.`
  );
}

/** The notice for an input {@link inputHeapShortfallMessage} would refuse, read under the override. */
export function inputHeapShortfallOverrideNotice(
  params: InputHeapShortfall,
): string {
  return (
    `running with --allow-memory-shortfall: ${inputHeapShortfallSentence(params)}. ` +
    `The run may run out of heap while it reads the input and end with exit 134.`
  );
}

/**
 * Refuse, with a {@link UsageError}, CSV input files the main thread's heap
 * cannot read and prepare, or with `allowShortfall` log it and return. Several
 * files are checked against the heap together, for a command that holds them
 * at once. `offerOverride: false` is for a command with no override flag.
 * Reads nothing for stdin (`-`), and leaves a path it cannot stat or read to
 * the read that reports it. Files too small to hold more records than the heap
 * admits are not counted. The others are refused on `counts.exact`, taken only
 * when `counts.most` does not fit; a file that count cannot parse is rejected
 * with the read's own error.
 */
export async function checkInputFitsMainThreadHeap(
  inputs: string | readonly string[],
  {
    allowShortfall = false,
    offerOverride = true,
    heapLimitBytes = getHeapStatistics().heap_size_limit,
    counts = csvRecordCounts(),
  }: {
    allowShortfall?: boolean;
    offerOverride?: boolean;
    heapLimitBytes?: number;
    counts?: CsvRecordCounts;
  } = {},
): Promise<void> {
  const files: Array<{ path: string; bytes: number }> = [];
  for (const path of typeof inputs === "string" ? [inputs] : inputs) {
    if (path === "-") continue;
    try {
      const stat = fs.statSync(path);
      if (stat.isFile()) files.push({ path, bytes: stat.size });
    } catch {
      continue;
    }
  }
  const fileBytes = files.reduce((total, file) => total + file.bytes, 0);
  const fits = (records: number): boolean =>
    mainThreadHeapNeedBytes(records) <= heapLimitBytes;
  if (fits(Math.floor(fileBytes / SMALLEST_RECORD_BYTES))) return;
  let mostRecords = 0;
  try {
    for (const file of files) mostRecords += await counts.most(file.path);
  } catch {
    return;
  }
  if (fits(mostRecords)) return;
  let records = 0;
  for (const file of files) records += await counts.exact(file.path);
  if (fits(records)) return;
  const shortfall = {
    records,
    fileBytes,
    fileCount: files.length,
    heapLimitBytes,
  };
  if (allowShortfall) {
    getLogger("input").info(inputHeapShortfallOverrideNotice(shortfall));
    return;
  }
  throw new UsageError(inputHeapShortfallMessage(shortfall, { offerOverride }));
}

/**
 * Refuse, before its rows are held, the CSV input at `path` of a run whose
 * matching and input together need more memory than the process has, as
 * `checkPsiMemoryBudget` does, or with `allowShortfall` log it and return.
 * The counts are taken as {@link checkInputFitsMainThreadHeap} takes them.
 * Reads nothing for stdin (`-`), and leaves a path it cannot stat or read, and
 * a pipe, to the same check on the records read. A file too small to hold more
 * records than fit is not counted.
 */
export async function checkInputFitsRunMemory(
  path: string,
  {
    allowShortfall = false,
    readings = readMemory(psiEngineRunsInWorker()),
    counts = csvRecordCounts(),
  }: {
    allowShortfall?: boolean;
    readings?: MemoryReadings;
    counts?: CsvRecordCounts;
  } = {},
): Promise<void> {
  if (path === "-") return;
  const assess = (records: number): PsiMemoryAssessment =>
    assessPsiMemory(
      { roundElements: records, inputRecords: records },
      readings,
    );
  const fits = ({ needBytes, availableBytes }: PsiMemoryAssessment): boolean =>
    needBytes <= availableBytes;
  try {
    const stat = fs.statSync(path);
    if (!stat.isFile()) return;
    if (fits(assess(Math.floor(stat.size / SMALLEST_RECORD_BYTES)))) return;
    if (fits(assess(await counts.most(path)))) return;
  } catch {
    return;
  }
  const assessment = assess(await counts.exact(path));
  if (fits(assessment)) return;
  const log = getLogger("input");
  if (allowShortfall) {
    log.info(
      "running with --allow-memory-shortfall: " +
        `${memoryShortfallFinding(ownRoundShortfallCause(assessment))}. ` +
        "The run may run out of memory while it reads the input.",
    );
    return;
  }
  log.info(psiMemoryStatement(assessment));
  throw ownRoundShortfallRefusal(assessment);
}
