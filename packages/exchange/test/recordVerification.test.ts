import { Readable } from "node:stream";

import { describe, expect, test } from "vitest";

import { buildExchangeRecord } from "@alcove/records/exchangeRecord";
import { buildOutputTable, preparePayload } from "../src/payloadExchange.ts";
import { loadCSVFile } from "@alcove/csv/file";
import {
  reconstructCommittedData,
  reproductionMismatchCauses,
  toRetainedResult,
  verifyExchangeRecord,
} from "@alcove/records/recordVerification";

import type {
  CommittedPayload,
  ExchangeRecordInputs,
} from "@alcove/records/exchangeRecord";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { PartnerPayload } from "../src/payloadExchange.ts";
import type { RetainedResult } from "@alcove/records/recordVerification";

import type { AssociationTable } from "@alcove/linkage-terms/associationTable";
import type { CSVRow } from "@alcove/csv/file";

// --- Fixtures ----------------------------------------------------------------

const termsA: LinkageTerms = {
  version: "1.0.0",
  identity: "Party A",
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
  payload: { send: [{ name: "dose" }], receive: [{ name: "status" }] },
};
const termsB: LinkageTerms = {
  ...termsA,
  identity: "Party B",
  payload: { send: [{ name: "status" }], receive: [{ name: "dose" }] },
};

// The received payload holds a genuine null cell, so the null-vs-empty
// re-supply guard below has something to distinguish.
const localPayloadSent: CommittedPayload = {
  columns: ["dose"],
  rows: [["10mg"], ["20mg"]],
};
const partnerPayloadReceived: CommittedPayload = {
  columns: ["status"],
  rows: [["active"], [null]],
};
const associationTable: AssociationTable = [
  [0, 2],
  [1, 0],
];

const baseInputs: ExchangeRecordInputs = {
  localTerms: termsA,
  partnerTerms: termsB,
  contributedLinkageFields: ["ssn"],
  outcome: "completed",
  certificateMismatchObserved: false,
  recordsExposed: 5,
  resultSize: 2,
  associationTable,
  localPayloadSent,
  partnerPayloadReceived,
  createdAt: "2026-01-02T03:04:05.000Z",
};

// --- The null-versus-empty reproduction edge ---------------------------------

// The retained artifacts behind the record `baseInputs` describes: three input
// rows whose matched pair is [0, 2], and the partner's payload in its own send
// order (ascending row index), whose second cell is the genuine null. Verifying
// from these is the operator's actual path -- write a result, keep the input, come
// back later -- so the edge is driven through the real writer and reader rather
// than asserted from a hand-built data set.
const retainedInputRows: CSVRow[] = [
  { pid: "P0", dose: "10mg" },
  { pid: "P1", dose: "15mg" },
  { pid: "P2", dose: "20mg" },
];
const retainedMetadata: Metadata = [
  { name: "pid", type: "ssn", role: "identifier", isPayload: false },
  { name: "dose", type: "first_name", role: "payload", isPayload: true },
];
const partnerPayloadAsSent: PartnerPayload = {
  columns: ["status"],
  rowIndices: [0, 1],
  rows: [["active"], [null]],
};

function csvStream(text: string): Readable {
  const stream = new Readable({ read() {} });
  stream.push(Buffer.from(text, "utf8"));
  stream.push(null);
  return stream;
}

// buildOutputTable emits already-escaped cells and every writer only joins them,
// so serializing that way and reading the bytes back through the shared reader is
// the round trip a holder's retained result makes.
async function retainedResultFor(
  partnerPayload: PartnerPayload,
  inputRows: CSVRow[] = retainedInputRows,
): Promise<RetainedResult> {
  const table = buildOutputTable(
    associationTable,
    inputRows,
    retainedMetadata,
    partnerPayload,
  );
  const csv = [table.headers, ...table.rows]
    .map((cells) => cells.join(",") + "\n")
    .join("");
  return toRetainedResult(await loadCSVFile(csvStream(csv)));
}

function reconstructFrom(
  record: Parameters<typeof reconstructCommittedData>[0]["record"],
  result: RetainedResult,
  inputRows: CSVRow[] = retainedInputRows,
) {
  return reconstructCommittedData({
    record,
    inputRows,
    result,
    ourIdColumn: "pid",
  });
}

describe("reproductionMismatchCauses", () => {
  test("the result writes a committed null as an empty cell", async () => {
    // The assumption the whole caveat rests on: our matched rows [0, 2] pair
    // with partner rows [1, 0], so the first result row holds the partner's
    // null and the second its "active" -- and the null arrives as an empty
    // string.
    const result = await retainedResultFor(partnerPayloadAsSent);
    expect(result.rows.map((row) => row[2])).toEqual(["", "active"]);
  });

  test("a committed null reproduces as an empty string, and the note names it", async () => {
    const { record, keys } = await buildExchangeRecord(baseInputs);
    const result = await retainedResultFor(partnerPayloadAsSent);
    const { data, warnings } = reconstructFrom(record, result);
    const report = await verifyExchangeRecord(record, keys, {
      data,
      localTerms: termsA,
      partnerTerms: termsB,
    });
    // Nothing was modified, and everything reproducible reproduced: the
    // received payload alone mismatches, on the one cell the result could
    // not hold.
    expect(warnings).toEqual([]);
    expect(report.commitments.partnerPayloadReceived).toBe("mismatch");
    expect(report.commitments.localPayloadSent).toBe("verified");
    expect(report.commitments.associationTable).toBe("verified");
    const causes = reproductionMismatchCauses(report, data);
    expect(causes).toHaveLength(1);
    expect(causes[0]).toContain(
      "cannot distinguish a committed empty string from a committed null",
    );
    // The cause is named, not accepted: the verdict is still a failure.
    expect(report.outcome).toBe("failed");
  });

  test("an empty cell the sent payload committed reproduces from the input", async () => {
    // The exclusion that bounds the caveat to the received payload, driven on the
    // run that raises it: the retained input holds an empty payload cell at a
    // matched row, and the partner's second value was null. Both reach the
    // re-supply as an empty string, but the sent side reads its cell back from
    // the input the send side read it from, through the same reader, so
    // localPayloadSent opens and the note stands against the received payload
    // alone.
    const inputRows = (
      await loadCSVFile(csvStream("pid,dose\nP0,\nP1,15mg\nP2,20mg\n"))
    ).data;
    const sent = preparePayload(inputRows, retainedMetadata, associationTable);
    if (!sent.hasData) throw new Error("expected hasData:true");
    expect(sent.rows).toEqual([[""], ["20mg"]]);

    const { record, keys } = await buildExchangeRecord({
      ...baseInputs,
      localPayloadSent: { columns: sent.columns, rows: sent.rows },
    });
    const result = await retainedResultFor(partnerPayloadAsSent, inputRows);
    const { data, warnings } = reconstructFrom(record, result, inputRows);
    const report = await verifyExchangeRecord(record, keys, { data });
    expect(warnings).toEqual([]);
    expect(report.commitments.localPayloadSent).toBe("verified");
    expect(report.commitments.partnerPayloadReceived).toBe("mismatch");
    const causes = reproductionMismatchCauses(report, data);
    expect(causes).toHaveLength(1);
    expect(causes[0]).toContain("the re-supplied received payload has");
  });

  test("an empty string in that cell opens the commitment and earns no note", async () => {
    // The same exchange with an empty string where the null was: the result
    // cell is identical, but this time it reproduces what was committed. An
    // empty cell on its own must not raise the note, or every verified
    // result holding one would come with a caveat about a mismatch that did
    // not happen.
    const emptyRatherThanNull: PartnerPayload = {
      ...partnerPayloadAsSent,
      rows: [["active"], [""]],
    };
    const { record, keys } = await buildExchangeRecord({
      ...baseInputs,
      partnerPayloadReceived: {
        columns: ["status"],
        rows: [["active"], [""]],
      },
    });
    const result = await retainedResultFor(emptyRatherThanNull);
    const { data } = reconstructFrom(record, result);
    const report = await verifyExchangeRecord(record, keys, { data });
    expect(report.commitments.partnerPayloadReceived).toBe("verified");
    expect(reproductionMismatchCauses(report, data)).toEqual([]);
  });
});
