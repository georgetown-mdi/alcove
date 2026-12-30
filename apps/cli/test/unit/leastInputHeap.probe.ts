// The heap the leanest input keeps, in bytes a record: one column, one character
// a record, one linkage key. For `verify` it is read after `record verify`'s
// read; for `exchange` after the CLI's read of the input, after the first-round
// count, and in the first cascade round, where the round's set is ready to be
// sent. `leastInputHeap.test.ts` runs each in a process of its own, so neither's
// rows are on the heap the other starts from, and reads the one JSON line it
// prints. The figures include what the stages compile and cache once, which the
// same heap holds.
//
// Usage: node --expose-gc --import tsx leastInputHeap.probe.ts verify|exchange <dir> <records>

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { getHeapStatistics } from "node:v8";

import { RoundSetLimitError } from "@alcove/errors/errors";
import { loadCSVFile } from "@alcove/csv/file";
import { assertFirstRoundWithinSetMaximum } from "@alcove/exchange/firstRoundCapacity";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { linkageRounds } from "@alcove/linkage-terms/linkageKeyCondition";
import { linkViaPSI } from "@alcove/psi/cascadeLink";
import { roundKeyIterable } from "@alcove/standardization/standardization";
import { summarizeDatasetConstraintViolations } from "@alcove/standardization/valueConstraints";

import { loadInputRows } from "../../src/inputRows";
import { openInputSource } from "../../src/util/dataIo";

import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import type { PSIParticipant } from "@alcove/psi/participant";

export interface LeastVerifyHeapResult {
  readonly records: number;
  readonly readBytesPerRecord: number;
}

export interface LeastExchangeHeapResult {
  readonly records: number;
  readonly readBytesPerRecord: number;
  readonly countedBytesPerRecord: number;
  readonly roundBytesPerRecord: number;
}

const collect = (globalThis as { gc?: () => void }).gc;

function heapInUse(): number {
  if (collect === undefined) throw new Error("run with --expose-gc");
  collect();
  collect();
  return getHeapStatistics().used_heap_size;
}

// A function of its own, so the text it builds is free before the baseline is
// read: held by the measuring function's frame, it lowers each figure by the
// 2 bytes a record it takes.
function writeInput(file: string, records: number): void {
  writeFileSync(file, "ssn\n" + "7\n".repeat(records));
}

async function measureVerify(
  file: string,
  records: number,
): Promise<LeastVerifyHeapResult> {
  const before = heapInUse();
  const { data } = await loadCSVFile(openInputSource(file));
  const read = heapInUse() - before;
  // Read after the measurement, so the rows are still held when it is taken.
  return { records: data.length, readBytesPerRecord: read / records };
}

// The heap in use as a cascade is about to send its first round's set.
async function firstRoundHeap(prepared: PreparedExchange): Promise<number> {
  const measured = new Error("measured");
  let inUse = 0;
  const participant = {
    id: "probe",
    config: { role: "starter" },
    identifyIntersection: () => {
      inUse = heapInUse();
      return Promise.reject(measured);
    },
  } as unknown as PSIParticipant;
  const rounds = linkageRounds(prepared.linkageTerms.linkageKeys);
  await linkViaPSI(
    { cardinality: "one-to-one" },
    participant,
    {} as MessageConnection,
    rounds.map((round) =>
      roundKeyIterable(round, prepared.dataset, prepared.rowCount, false),
    ),
    {
      partnerRecordCount: prepared.rowCount,
      keyWidths: rounds.map(() => 1),
    },
  ).catch((error: unknown) => {
    if (error !== measured) throw error;
  });
  return inUse;
}

async function measureExchange(
  file: string,
  records: number,
): Promise<LeastExchangeHeapResult> {
  const before = heapInUse();
  const { rawRows, columns } = await loadInputRows(file, {
    runsExchange: true,
  });
  const read = heapInUse() - before;
  const prepared = prepareForExchange(
    {
      linkageTerms: {
        version: "1.0.0",
        algorithm: "psi",
        output: { expectsOutput: true, shareWithPartner: true },
        linkageStrategy: "cascade",
        deduplicate: true,
        date: "2026-01-01",
        linkageFields: [{ name: "ssn", type: "ssn" }],
        linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
      },
      // The cleaning drops every cell, which a run takes only where allowed.
      allowedBlankColumns: ["ssn"],
    },
    undefined,
    rawRows,
    columns,
    [],
  );
  summarizeDatasetConstraintViolations(
    prepared.linkageTerms,
    prepared.dataset,
    prepared.rowCount,
  );
  // Under the protocol's maximum the check returns without reading a value. One
  // below the record count makes it count them, as a large input's run does.
  await assertFirstRoundWithinSetMaximum(prepared, {
    maxValues: records - 1,
  }).catch((error: unknown) => {
    if (!(error instanceof RoundSetLimitError)) throw error;
  });
  const counted = heapInUse() - before;
  const round = (await firstRoundHeap(prepared)) - before;
  // Read after the measurements, so the rows are still held when they are taken.
  if (rawRows.length !== prepared.rowCount)
    throw new Error("the prepare dropped records");
  return {
    records: prepared.rowCount,
    readBytesPerRecord: read / records,
    countedBytesPerRecord: counted / records,
    roundBytesPerRecord: round / records,
  };
}

async function main(): Promise<void> {
  const [stage, dir, count] = process.argv.slice(2);
  const records = Number(count);
  const file = join(dir, `input-${records}.csv`);
  writeInput(file, records);
  const measure = stage === "verify" ? measureVerify : measureExchange;
  process.stdout.write(`${JSON.stringify(await measure(file, records))}\n`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
