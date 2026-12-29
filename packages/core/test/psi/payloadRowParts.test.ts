import { afterEach, describe, expect, test, vi } from "vitest";

import { ConnectionError } from "@alcove/errors/errors";
import { joinPayloadParts } from "../../src/payloadExchange.ts";
import {
  MATCHED_LIST_PART_HEADER_BYTES,
  matchedListParts,
  type ListPartContext,
} from "@alcove/psi/matchedListParts";
import {
  payloadRowsSource,
  readPayloadPartBody,
  type PayloadRowsToSend,
} from "@alcove/psi/payloadRowParts";

import { plainPayload } from "../utils/plainPayload.ts";

// The body of a payload part: its exact bytes, the payloads that round-trip
// through it, and every body a receiver refuses before it allocates anything
// for the part's rows (docs/spec/LINKAGE_MESSAGES.md, "The payload part body").

function context(remainingEntries: number): ListPartContext {
  return {
    remainingEntries,
    refuse: (detail) => new ConnectionError(detail, "protocol"),
  };
}

// The bodies of the parts `payload` is sent in, each at most `bodyBytes` long.
function sentBodies(
  payload: PayloadRowsToSend,
  bodyBytes = 1 << 20,
): Array<Uint8Array> {
  return [...matchedListParts(payloadRowsSource(payload), bodyBytes)].map(
    (part) => part.subarray(MATCHED_LIST_PART_HEADER_BYTES),
  );
}

function roundTrip(payload: PayloadRowsToSend, bodyBytes?: number) {
  let remaining = payload.rows.length;
  const parts = sentBodies(payload, bodyBytes).map((body) => {
    const part = readPayloadPartBody(body, context(remaining));
    remaining -= part.rows.length;
    return part;
  });
  return { parts, received: plainPayload(joinPayloadParts(parts)) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a payload round-trips", () => {
  test.each([
    ["empty values", [[""], [""]]],
    ["null values", [[null], [null]]],
    ["multi-byte UTF-8", [["é"], ["€"], ["😀"], ["日本語"]]],
    ["a leading byte-order mark", [["\ufeffx"]]],
    ["a NUL and line breaks", [["a\u0000b\r\nc"]]],
  ] as Array<[string, Array<Array<string | null>>]>)("%s", (_name, rows) => {
    const payload = {
      columns: ["c"],
      rowIndices: rows.map((_, i) => i),
      rows,
    };
    expect(roundTrip(payload).received).toStrictEqual(payload);
  });

  test("a payload past one part's bytes, cut into parts and joined", () => {
    const payload = {
      columns: ["note", "code"],
      rowIndices: Array.from({ length: 50 }, (_, i) => 0xffff_ffff - i),
      rows: Array.from({ length: 50 }, (_, i) => [
        `note ${i} ${"é".repeat(i % 5)}`,
        i % 3 === 0 ? null : String(i),
      ]),
    };
    const { parts, received } = roundTrip(payload, 200);
    expect(parts.length).toBeGreaterThan(2);
    expect(received).toStrictEqual(payload);
  });
});
