import { describe, expect, test } from "vitest";

import { ConnectionError } from "@alcove/errors/errors";
import {
  joinPayloadParts,
  toCommittedPayload,
} from "../src/payloadExchange.ts";
import {
  MATCHED_LIST_PART_HEADER_BYTES,
  matchedListParts,
} from "@alcove/psi/matchedListParts";
import {
  payloadRowsSource,
  readPayloadPartBody,
} from "@alcove/psi/payloadRowParts";
import {
  computeCommitment,
  type CommittedPayload,
} from "@alcove/records/exchangeRecord";
import { buildReceiptContent } from "@alcove/records/signedReceipt";
import { CanonicalArraySource } from "@alcove/document-schema/canonical";

function payloadOf(rowCount: number, cell: (row: number) => string | null) {
  return {
    columns: ["id", "name", "note"],
    rows: Array.from({ length: rowCount }, (_unused, row) => [
      String(row),
      cell(row),
      row % 7 === 0 ? null : "x",
    ]),
  } satisfies CommittedPayload;
}

describe("an array source encodes as the array it stands for", () => {
  // Rows received in payload parts reach the commitment and the receipt MAC
  // as a CanonicalArraySource, so each must give the bytes of the plain rows.
  const plain = payloadOf(3_000, (row) =>
    row % 5 === 0 ? "" : `名前${row}\u{1f600}`,
  );

  test("received rows give the commitment and MAC of the plain rows", async () => {
    const sent = {
      columns: plain.columns,
      rowIndices: plain.rows.map((_row, index) => index),
      rows: plain.rows,
    };
    let remaining = sent.rows.length;
    const parts = [...matchedListParts(payloadRowsSource(sent), 4_096)].map(
      (frame) => {
        const part = readPayloadPartBody(
          frame.subarray(MATCHED_LIST_PART_HEADER_BYTES),
          {
            remainingEntries: remaining,
            refuse: (detail) => new ConnectionError(detail, "protocol"),
          },
        );
        remaining -= part.rows.length;
        return part;
      },
    );
    expect(parts.length).toBeGreaterThan(1);
    const received = toCommittedPayload(joinPayloadParts(parts));
    expect(received.rows).toBeInstanceOf(CanonicalArraySource);

    const salt = new Uint8Array(32).fill(7);
    expect(
      await computeCommitment("partnerPayloadReceived", salt, received),
    ).toEqual(await computeCommitment("partnerPayloadReceived", salt, plain));

    const sessionKey = new Uint8Array(32).fill(9);
    const receipt = (data: CommittedPayload) =>
      buildReceiptContent(
        "initiator",
        "dGVybXM",
        plain,
        data,
        "YmluZGVy",
        sessionKey,
      );
    expect(await receipt(received)).toEqual(await receipt(plain));
  });
});
