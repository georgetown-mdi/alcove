import { ConnectionError } from "@alcove/errors/errors";
import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { createMessagePipe } from "@alcove/connection/messageConnection";
import { mappedElementSource } from "@alcove/psi/cascadeLink";

import {
  matchedListParts,
  receiveListParts,
} from "@alcove/psi/matchedListParts";
import { joinPayloadParts } from "../src/payloadExchange.ts";
import {
  payloadRowsSource,
  readPayloadPartBody,
} from "@alcove/psi/payloadRowParts";
import { plainPayload } from "./plainPayload.ts";

type MappedElementEntry = Parameters<typeof mappedElementSource>[0][number];

// Replays matched-list-part-vectors.json
// (generate-matched-list-part-vectors.mjs): the parts a list of matched
// records is cut into, byte for byte, in every word-list layout and as payload
// rows, and the part sequences a receiver refuses, with the refusal's whole
// message.

interface LayoutVector {
  name: string;
  tag: number;
  entries: number;
  columns: Array<Array<number>>;
  lists: Array<Array<number>>;
  partPayloadBytes: number;
  partsHex: Array<string>;
}

interface ListPartVectors {
  headerBytes: number;
  lists: Array<{
    name: string;
    entries: Array<MappedElementEntry>;
    partPayloadBytes: number;
    partsHex: Array<string>;
  }>;
  layouts: Array<LayoutVector>;
  refusals: Array<{
    name: string;
    partsHex: Array<string>;
    maxEntries: number;
    refusal: string;
  }>;
  payloads: Array<{
    name: string;
    columns: Array<string>;
    rowIndices: Array<number>;
    rows: Array<Array<string | null>>;
    partPayloadBytes: number;
    partsHex: Array<string>;
  }>;
  payloadRefusals: Array<{
    name: string;
    partsHex: Array<string>;
    refusal: string;
  }>;
}

const vectors = JSON.parse(
  readFileSync(
    new URL(
      "../../testkit/vectors/matched-list-part-vectors.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as ListPartVectors;

const fromHex = (hex: string): Uint8Array =>
  new Uint8Array(Buffer.from(hex, "hex"));
const toHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

async function receivedPayload(partsHex: Array<string>) {
  const [a, b] = createMessagePipe();
  for (const part of partsHex) await a.send(fromHex(part));
  const parts = await receiveListParts(
    b,
    "client",
    "payload",
    { entries: 16 },
    (body, part) => {
      const read = readPayloadPartBody(body, part);
      return { part: read, entries: read.rows.length };
    },
  );
  return plainPayload(joinPayloadParts(parts));
}

test.each(vectors.payloads.map((v) => [v.name, v] as const))(
  "%s",
  async (_name, vector) => {
    const { columns, rowIndices, rows } = vector;
    expect(
      [
        ...matchedListParts(
          payloadRowsSource({ columns, rowIndices, rows }),
          vector.partPayloadBytes,
        ),
      ].map(toHex),
    ).toEqual(vector.partsHex);
    expect(await receivedPayload(vector.partsHex)).toEqual({
      columns,
      rowIndices,
      rows,
    });
  },
);

test.each(vectors.payloadRefusals.map((v) => [v.name, v] as const))(
  "%s is refused",
  async (_name, vector) => {
    await expect(receivedPayload(vector.partsHex)).rejects.toThrow(
      new ConnectionError(
        `client protocol error: inbound payload ${vector.refusal}`,
        "protocol",
      ),
    );
  },
);
