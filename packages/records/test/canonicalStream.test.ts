import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import {
  computeCommitment,
  type CommitmentName,
  type CommittedPayload,
} from "../src/exchangeRecord.ts";
import { buildReceiptContent } from "../src/signedReceipt.ts";
import {
  CanonicalArraySource,
  canonicalBytes,
  writeCanonicalBytes,
} from "@alcove/document-schema/canonical";
import {
  canonicalBytesPastStringCap,
  canonicalHmacSha256,
} from "@alcove/document-schema/canonicalHmac";
import {
  hkdfDerive,
  hmacSha256,
  toBase64Url,
} from "@alcove/crypto-primitives/crypto";

// The chunked encoder and the HMAC over it are held to the one-shot encoding:
// every chunk sequence and the buffer built from it must equal the bytes
// canonicalBytes returns, and every HMAC over that buffer must equal the HMAC
// over those bytes, so a record or receipt built either way verifies against
// the other.

type Vector =
  | { name: string; value: unknown; bytesHex: string; refuses?: undefined }
  | { name: string; value: unknown; refuses: true };

const { vectors } = JSON.parse(
  readFileSync(
    new URL("../../testkit/vectors/canonical-vectors.json", import.meta.url),
    {
      encoding: "utf8",
    },
  ),
) as { vectors: Vector[] };

const CHUNK_CODE_UNITS = 1 << 16;

/** The chunks writeCanonicalBytes writes for `value`, in order. */
function chunksOf(value: unknown): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  writeCanonicalBytes(value, (chunk) => {
    chunks.push(chunk);
  });
  return chunks;
}

function concatenated(parts: Uint8Array[]): Uint8Array {
  const joined = new Uint8Array(
    parts.reduce((total, part) => total + part.length, 0),
  );
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

const toHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

const NUMBERS = [
  0,
  -0,
  1,
  -1,
  0.1,
  -1.5,
  2.5e-10,
  1e-7,
  123456789.125,
  5e-324,
  4503599627370495.5,
  Number.MAX_SAFE_INTEGER,
  Number.MIN_SAFE_INTEGER,
];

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

const SHAPES: Array<{ name: string; value: unknown }> = [
  { name: "a top-level string", value: "a\u0000\u{1f600}" },
  { name: "a top-level number", value: -0 },
  { name: "a top-level null", value: null },
  { name: "a top-level boolean", value: false },
  { name: "an empty array", value: [] },
  { name: "an empty object", value: {} },
  { name: "nested empty containers", value: [[], {}, [[]], { a: [] }] },
  {
    name: "deep nesting",
    value: { a: [{ b: [{ c: [[[{ d: null }]]] }] }] },
  },
  { name: "numbers in their edge forms", value: NUMBERS },
  {
    name: "keys whose UTF-16 and code-point orders differ",
    value: {
      "": 1,
      "\u{1f600}": 2,
      "￿": 3,
      é: 4,
      a: 5,
      B: 6,
      "": 7,
      "\u0000": 8,
      aa: 9,
      "a\u0000": 10,
    },
  },
  {
    name: "a null-prototype object",
    value: Object.assign(Object.create(null) as object, { z: 1, a: [2] }),
  },
  { name: "escaped characters", value: ['"\\/\b\f\n\r\t\u0001 '] },
  {
    name: "a committed-payload shape",
    value: { domain: "d", data: payloadOf(3, (row) => `é${row}`) },
  },
];

describe("writeCanonicalBytes: the chunks concatenate to canonicalBytes", () => {
  test.each(SHAPES)("$name", ({ value }) => {
    expect(toHex(concatenated(chunksOf(value)))).toBe(
      toHex(canonicalBytes(value)),
    );
  });
});

describe("writeCanonicalBytes: content longer than one chunk", () => {
  const multibytePayload = payloadOf(
    20_000,
    (row) => `${"é中\u{1f600}".repeat(row % 5)}${row}`,
  );
  const flatNumbers = Array.from({ length: 100_000 }, (_unused, at) => at);
  const manyMembers = Object.fromEntries(
    Array.from({ length: 20_000 }, (_unused, at) => [`k${at}`, [at, "é"]]),
  );

  test.each([
    { name: "a payload of multi-byte cells", value: multibytePayload },
    { name: "a flat array of numbers", value: flatNumbers },
    { name: "an object of many members", value: manyMembers },
    {
      name: "an association-table shape",
      value: { domain: "d", data: [flatNumbers, flatNumbers] },
    },
  ])("$name splits into several chunks of whole characters", ({ value }) => {
    const chunks = chunksOf(value);
    expect(chunks.length).toBeGreaterThan(2);
    const strictDecoder = new TextDecoder("utf-8", { fatal: true });
    for (const chunk of chunks)
      expect(() => strictDecoder.decode(chunk)).not.toThrow();
    for (const chunk of chunks.slice(0, -1))
      expect(chunk.length).toBeGreaterThanOrEqual(CHUNK_CODE_UNITS);
    expect(toHex(concatenated(chunks))).toBe(toHex(canonicalBytes(value)));
  });
});

describe("canonicalBytesPastStringCap equals canonicalBytes", () => {
  // 2-, 3- and 4-byte UTF-8 (the last a surrogate pair in UTF-16).
  const WIDE = ["\u00e9", "\u4e2d", "\u{1f600}"];

  test("each width of character across several buffer growths", () => {
    // Rows whose widths differ, so the growth points land at varying
    // offsets within the characters' encodings.
    const value = payloadOf(30_000, (row) =>
      WIDE[row % 3].repeat(1 + (row % 11)),
    );
    const bytes = canonicalBytesPastStringCap(value);
    expect(bytes.length).toBeGreaterThan(8 * CHUNK_CODE_UNITS);
    expect(toHex(bytes)).toBe(toHex(canonicalBytes(value)));
  });

  test.each([
    ...vectors.filter((vector) => !vector.refuses),
    ...SHAPES.map(({ name, value }) => ({ name, value, bytesHex: undefined })),
  ])("$name", ({ value }) => {
    expect(toHex(canonicalBytesPastStringCap(value))).toBe(
      toHex(canonicalBytes(value)),
    );
  });
});

describe("canonicalHmacSha256 equals the WebCrypto HMAC over canonicalBytes", () => {
  const keys = [1, 16, 32, 63, 64, 65, 200].map((length) =>
    Uint8Array.from({ length }, (_unused, at) => (at * 31 + length) & 0xff),
  );
  const values = [
    ...SHAPES.map(({ value }) => value),
    payloadOf(20_000, (row) => `\u00e9${row}\u{1f600}\u4e2d`),
    [
      "a".repeat(CHUNK_CODE_UNITS - 2),
      "\u{1f600}",
      "\u4e2d".repeat(CHUNK_CODE_UNITS),
      "\u00e9",
    ],
    vectors.filter((vector) => !vector.refuses).map((vector) => vector.value),
  ];

  test.each(keys.map((key) => ({ length: key.length, key })))(
    "under a key of $length bytes",
    async ({ key }) => {
      for (const value of values)
        expect(await canonicalHmacSha256(key, value)).toEqual(
          await hmacSha256(key, canonicalBytes(value)),
        );
    },
  );
});

describe("the record commitments and receipt payload MACs keep their values", () => {
  // The constructions as docs/spec/EXCHANGE_RECORD.md states them, computed
  // over the one-shot encoding: HMAC-SHA-256(salt, canonical {domain, data})
  // for a commitment; HMAC-SHA-256 under an HKDF key per direction over the
  // canonical committed payload for a receipt.
  const salt = Uint8Array.from({ length: 32 }, (_unused, at) => at + 1);
  const payload = payloadOf(5_000, (row) => `名前${row}`);
  const domains: Record<CommitmentName, string> = {
    associationTable: "alcove-commit-association-table/v2",
    localPayloadSent: "alcove-commit-payload-sent/v2",
    partnerPayloadReceived: "alcove-commit-payload-received/v2",
  };
  const associationTable = [
    Array.from({ length: 5_000 }, (_unused, at) => at),
    Array.from({ length: 5_000 }, (_unused, at) => at >> 3),
  ];

  test.each(Object.entries(domains) as Array<[CommitmentName, string]>)(
    "the %s commitment",
    async (name, domain) => {
      const data = name === "associationTable" ? associationTable : payload;
      expect(await computeCommitment(name, salt, data)).toEqual(
        await hmacSha256(salt, canonicalBytes({ domain, data })),
      );
    },
  );

  test("both directional payload MACs", async () => {
    const sessionKey = Uint8Array.from(
      { length: 32 },
      (_unused, at) => 255 - at,
    );
    const received = payloadOf(40, (row) => `r${row}`);
    const content = await buildReceiptContent(
      "initiator",
      "dGVybXM",
      payload,
      received,
      "YmluZGVy",
      sessionKey,
    );
    const label = "alcove-signed-receipt-payload-v2";
    const expectedMac = async (direction: string, data: CommittedPayload) =>
      toBase64Url(
        await hmacSha256(
          await hkdfDerive(sessionKey, `${label}:${direction}`, 32),
          canonicalBytes(data),
        ),
      );
    expect(content.initiatorToResponderPayload).toBe(
      await expectedMac("initiator-to-responder", payload),
    );
    expect(content.responderToInitiatorPayload).toBe(
      await expectedMac("responder-to-initiator", received),
    );
  });
});

describe("an array source encodes as the array it stands for", () => {
  // Rows received in payload parts reach the commitment and the receipt MAC
  // as a CanonicalArraySource, so each must give the bytes of the plain rows.
  const plain = payloadOf(3_000, (row) =>
    row % 5 === 0 ? "" : `名前${row}\u{1f600}`,
  );
  const sourceOf = (rows: ReadonlyArray<unknown>) =>
    new CanonicalArraySource(rows.length, (index) => rows[index]);

  test("the chunked encoding of a source equals the plain encoding", () => {
    expect(
      concatenated(
        chunksOf({ columns: plain.columns, rows: sourceOf(plain.rows) }),
      ),
    ).toEqual(canonicalBytes(plain));
    expect(concatenated(chunksOf(sourceOf([])))).toEqual(canonicalBytes([]));
  });
});
