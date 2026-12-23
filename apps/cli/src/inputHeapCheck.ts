import fs from "node:fs";
import { getHeapStatistics } from "node:v8";

import {
  formatCount,
  getLogger,
  memoryShortfallFinding,
  UsageError,
} from "@alcove/core";

import {
  assessPsiMemory,
  IMAGE_HEAP_LIMIT_MIB,
  ownRoundShortfallCause,
  ownRoundShortfallRefusal,
  psiMemoryStatement,
  readMemory,
  type MemoryReadings,
  type PsiMemoryAssessment,
} from "./psiMemoryBudget";
import { psiEngineRunsInWorker } from "./psiWorkerHost";

/** Main-thread heap an input record takes, in bytes, through the first-round count. */
export const MAIN_THREAD_HEAP_BYTES_PER_RECORD = 760;

/** The smallest a CSV record can be on disk: one character and a line terminator. */
const SMALLEST_RECORD_BYTES = 2;

const LF = 0x0a;
const CR = 0x0d;

/** The heap the main thread needs to read and prepare `records` records. */
export function mainThreadHeapNeedBytes(records: number): number {
  return records * MAIN_THREAD_HEAP_BYTES_PER_RECORD;
}

/**
 * The records in the CSV file at `path`: its line count less the header,
 * counted without parsing. The parser takes one line ending from the start of
 * the file -- LF, CRLF, or CR -- and reads the others as text, so the line
 * count is the larger of the lines ended by an LF or a lone CR and the lines
 * ended by a CR. A quoted field holding a line break adds a line, so the count
 * is never below the parser's.
 */
export async function countCsvRecords(path: string): Promise<number> {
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
 * The `--max-old-space-size` value, in MiB, to tell the operator: the one the
 * container images set, or more when the input needs more.
 */
function suggestedHeapMiB(needBytes: number): number {
  return Math.max(IMAGE_HEAP_LIMIT_MIB, Math.ceil(needBytes / 2 ** 20));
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
 * admits are not counted; `countRecords` counts the others.
 */
export async function checkInputFitsMainThreadHeap(
  inputs: string | readonly string[],
  {
    allowShortfall = false,
    offerOverride = true,
    heapLimitBytes = getHeapStatistics().heap_size_limit,
    countRecords = countCsvRecords,
  }: {
    allowShortfall?: boolean;
    offerOverride?: boolean;
    heapLimitBytes?: number;
    countRecords?: (path: string) => Promise<number>;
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
  const mostRecords = Math.floor(fileBytes / SMALLEST_RECORD_BYTES);
  if (mainThreadHeapNeedBytes(mostRecords) <= heapLimitBytes) return;
  let records = 0;
  try {
    for (const file of files) records += await countRecords(file.path);
  } catch {
    return;
  }
  if (mainThreadHeapNeedBytes(records) <= heapLimitBytes) return;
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
 * Refuse, before it is read, the CSV input at `path` of a run whose matching
 * and input together need more memory than the process has, as
 * `checkPsiMemoryBudget` does, or with `allowShortfall` log it and return.
 * The need is taken from the counted records, never fewer than the read
 * parses, so an input holding line breaks inside quoted fields can be refused
 * though its records would fit. Reads nothing for stdin (`-`), and leaves a
 * path it cannot stat or read, and a pipe, to the same check on the records
 * read. A file too small to hold more records than fit is not counted.
 */
export async function checkInputFitsRunMemory(
  path: string,
  {
    allowShortfall = false,
    readings = readMemory(psiEngineRunsInWorker()),
    countRecords = countCsvRecords,
  }: {
    allowShortfall?: boolean;
    readings?: MemoryReadings;
    countRecords?: (path: string) => Promise<number>;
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
  let records: number;
  try {
    const stat = fs.statSync(path);
    if (!stat.isFile()) return;
    if (fits(assess(Math.floor(stat.size / SMALLEST_RECORD_BYTES)))) return;
    records = await countRecords(path);
  } catch {
    return;
  }
  const assessment = assess(records);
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
