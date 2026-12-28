// The heap the leanest input keeps, in bytes a record, after the CLI's read and
// after the first-round count: one column, one character a record, one linkage
// key. `leastInputHeap.test.ts` runs it in a process of its own and reads the
// one JSON line it prints. The figures include what the stages compile and cache
// once, which the same heap holds.
//
// Usage: node --expose-gc --import tsx leastInputHeap.probe.ts <dir> <records>

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { getHeapStatistics } from "node:v8";

import { RoundSetLimitError } from "@alcove/errors/errors";
import { assertFirstRoundWithinSetMaximum } from "@alcove/core/exchange/firstRoundCapacity";
import { prepareForExchange } from "@alcove/core/exchange";
import { summarizeDatasetConstraintViolations } from "@alcove/standardization/valueConstraints";

import { loadInputRows } from "../../src/inputRows";

export interface LeastInputHeapResult {
  readonly records: number;
  readonly readBytesPerRecord: number;
  readonly exchangeBytesPerRecord: number;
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

async function measure(
  dir: string,
  records: number,
): Promise<LeastInputHeapResult> {
  const file = join(dir, `input-${records}.csv`);
  writeInput(file, records);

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
  // Read after the measurements, so the rows are still held when they are taken.
  if (rawRows.length !== prepared.rowCount)
    throw new Error("the prepare dropped records");
  return {
    records: prepared.rowCount,
    readBytesPerRecord: read / records,
    exchangeBytesPerRecord: counted / records,
  };
}

async function main(): Promise<void> {
  const [dir, records] = process.argv.slice(2);
  process.stdout.write(
    `${JSON.stringify(await measure(dir, Number(records)))}\n`,
  );
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
