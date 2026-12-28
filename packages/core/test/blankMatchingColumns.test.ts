import { expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import { createMessagePipe } from "@alcove/connection/messageConnection";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { CSVRow } from "@alcove/csv/file";
import { LinkageTermsUnsatisfiableError } from "@alcove/errors/errors";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import { prepareForExchange, runExchange } from "../src/exchange.ts";
import type { ExchangeResult, PreparedExchange } from "../src/exchange.ts";
import { bothOutput } from "./utils/support.ts";

const psiLibrary = await PSI();

// The name the setting holds, found nowhere else in the exchange.
const MARKED = "Client phone 4711";

const terms = (identity: string): LinkageTerms => ({
  version: "1.0.0",
  identity,
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: bothOutput,
  deduplicate: false,
  linkageFields: [
    { name: "phone", type: "phone_number" },
    { name: "last_name", type: "last_name" },
  ],
  linkageKeys: [
    { name: "phone", elements: [{ field: "phone" }] },
    { name: "last name", elements: [{ field: "last_name" }] },
  ],
});

const prepare = (
  identity: string,
  rows: Array<CSVRow>,
  phoneColumn: string,
  allowedBlankColumns?: Array<string>,
): PreparedExchange =>
  prepareForExchange(
    {
      linkageTerms: terms(identity),
      metadata: [
        {
          name: phoneColumn,
          type: "phone_number",
          role: "linkage",
          isPayload: false,
        },
        {
          name: "last",
          type: "last_name",
          role: "linkage",
          isPayload: false,
        },
      ],
      ...(allowedBlankColumns !== undefined && { allowedBlankColumns }),
    },
    identity,
    rows,
    [phoneColumn, "last"],
  );

const blankPhone: Array<CSVRow> = ["Rivera", "Okafor", "Lindqvist"].map(
  (last) => ({ [MARKED]: "", last }),
);

test("prepare answers which matching columns are blank and does not refuse them itself", () => {
  const unmarked = prepare("Agency A", blankPhone, MARKED);
  expect(unmarked.blankMatchingColumns?.()).toEqual([
    { name: MARKED, types: ["phone_number"] },
  ]);
  const marked = prepare("Agency A", blankPhone, MARKED, [MARKED]);
  expect(marked.blankMatchingColumns?.()).toEqual([]);
});

test("a column the input lacks keeps its own refusal", () => {
  expect(() =>
    prepareForExchange(
      { linkageTerms: terms("Agency A") },
      "Agency A",
      [{ last_name: "Rivera" }],
      ["last_name"],
    ),
  ).toThrow(LinkageTermsUnsatisfiableError);
});

function recordingSends(
  connection: MessageConnection,
  sent: Array<unknown>,
): MessageConnection {
  return {
    send: (data) => {
      sent.push(structuredClone(data));
      return connection.send(data);
    },
    receive: (timeoutMs?: number) => connection.receive(timeoutMs),
    close: () => connection.close(),
  };
}

const asText = (value: unknown): string =>
  JSON.stringify(value, (_key, held: unknown) =>
    ArrayBuffer.isView(held)
      ? Buffer.from(held.buffer, held.byteOffset, held.byteLength).toString(
          "latin1",
        )
      : held,
  );

/** One exchange of `mine` with a partner whose phone column is filled. */
async function exchangeWithPartner(
  mine: PreparedExchange,
): Promise<{ sent: Array<unknown>; results: Array<ExchangeResult> }> {
  const partner = prepare(
    "Agency B",
    [
      { phone: "415-555-2671", last: "Rivera" },
      { phone: "415-555-2672", last: "Haddad" },
    ],
    "phone",
  );
  const [ours, theirs] = createMessagePipe();
  const sent: Array<unknown> = [];
  const results = await Promise.all([
    runExchange(recordingSends(ours, sent), "initiator", mine, { psiLibrary }),
    runExchange(theirs, "responder", partner, { psiLibrary }),
  ]);
  return { sent, results };
}

test("a marked run goes ahead, and the mark is in no frame it sends and in neither party's record", async () => {
  const unmarked = await exchangeWithPartner(
    prepare("Agency A", blankPhone, MARKED),
  );
  const marked = await exchangeWithPartner(
    prepare("Agency A", blankPhone, MARKED, [MARKED]),
  );

  for (const { audit, associationTable } of marked.results) {
    expect(associationTable?.[0]).toHaveLength(1);
    expect(audit).toBeDefined();
    expect(asText(audit)).not.toMatch(/4711|blank/i);
  }
  // The search finds what a frame does hold.
  expect(asText(marked.sent)).toContain("Agency A");
  expect(asText(marked.sent)).not.toMatch(/4711|blank/i);
  // The terms frame, the one frame sent before any key, is the same with the
  // mark and without, and as many frames follow it.
  expect(marked.sent[0]).toEqual(unmarked.sent[0]);
  expect(marked.sent).toHaveLength(unmarked.sent.length);
});
