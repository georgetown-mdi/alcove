import { describe, expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import {
  exchangeRecordWithoutTerms,
  parseExchangeRecord,
  serializeExchangeRecord,
} from "@alcove/records/exchangeRecord";
import { halvesSetAside, usableTerms } from "@alcove/records/agreedTerms";
import { runExchange } from "../src/exchange.ts";
import { ConnectionError } from "@alcove/errors/errors";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { exchangeRecordFromFailure } from "../src/failureRecords.ts";
import {
  bothOutput,
  firstNameTerms,
} from "@alcove/linkage-terms/testing/minimalTerms";
import { payloadPartBody } from "@alcove/psi/testing/matchedListPartFrames";
import { recordTermsContradictions } from "@alcove/records/recordTermsContradictions";
import { prepared, withSentNote } from "./preparedExchange.ts";
import { withHostilePayload } from "./hostilePayload.ts";

import type {
  ExchangeRecord,
  ReadExchangeRecord,
} from "@alcove/records/exchangeRecord";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { PreparedExchange } from "../src/exchange.ts";
import type { PreparedOptions } from "./preparedExchange.ts";

// Every record a run writes says the same as the terms it holds: both parties
// run over an in-process pipe, and the record each one keeps is read back from
// its own file text and compared
// (docs/spec/EXCHANGE_RECORD.md, The record's fields against its terms).

const psiLibrary = await PSI();

type Wrap = (conn: MessageConnection) => MessageConnection;

const unchanged: Wrap = (conn) => conn;

async function recordOf(
  conn: MessageConnection,
  role: "initiator" | "responder",
  party: PreparedExchange,
): Promise<ExchangeRecord | undefined> {
  try {
    const result = await runExchange(conn, role, party, { psiLibrary });
    return result.audit?.record;
  } catch (error) {
    return exchangeRecordFromFailure(error)?.record;
  } finally {
    await conn.close();
  }
}

/** The record each party of one run keeps, read back from its file text. */
async function recordsOf(
  initiator: PreparedExchange,
  responder: PreparedExchange,
  initiatorConn = unchanged,
  responderConn = unchanged,
) {
  const [a, b] = createMessagePipe();
  const records = await Promise.all([
    recordOf(initiatorConn(a), "initiator", initiator),
    recordOf(responderConn(b), "responder", responder),
  ]);
  return records.map((record) =>
    record === undefined
      ? undefined
      : parseExchangeRecord(JSON.parse(serializeExchangeRecord(record))),
  );
}

/** Asserts that `record` exists and contradicts nothing it holds. */
function expectNoContradiction(
  record: ReadExchangeRecord | undefined,
): ReadExchangeRecord {
  if (record === undefined) throw new Error("the run left no record");
  expect(record.agreedTerms).toBeDefined();
  expect(halvesSetAside(record.agreedTerms)).toEqual([]);
  expect(recordTermsContradictions(record)).toEqual([]);
  return record;
}

const columnNames = (columns: ReadonlyArray<{ name: string }>) =>
  columns.map(({ name }) => name);

const people = (names: string[]) =>
  names.map((name) => ({
    first_name: name,
    note: `note ${name}`,
    clinic: `clinic ${name}`,
  }));
const OURS = people(["Carol", "Elizabeth"]);
const THEIRS = people(["Carol", "Elizabeth", "Henry"]);
const STRANGERS = people(["Yolanda", "Zed"]);

const noteThenClinic: Metadata = [
  { name: "first_name", type: "first_name", role: "linkage", isPayload: false },
  { name: "note", type: "other", role: "payload", isPayload: true },
  { name: "clinic", type: "other", role: "payload", isPayload: true },
];
const sendingBoth: PreparedOptions = {
  metadata: noteThenClinic,
  columns: ["first_name", "note", "clinic"],
};
const AGREEMENT = {
  reference: 'MOU "7"',
  purpose: "Program evaluation",
  expirationDate: "2999-01-01",
};

describe("a completed run's record", () => {
  test("with columns both ways, described, in another order than the terms list them, under an agreement", async () => {
    const records = await recordsOf(
      prepared("Initiator Co", OURS, {
        ...sendingBoth,
        terms: {
          legalAgreement: AGREEMENT,
          payload: {
            send: [
              { name: "clinic", description: "Where seen" },
              { name: "note" },
            ],
            receive: [{ name: "note", description: "Their note" }],
          },
        },
      }),
      prepared("Responder Co", THEIRS, {
        ...withSentNote,
        terms: { legalAgreement: AGREEMENT },
      }),
    );
    const [ours, theirs] = records.map(expectNoContradiction);
    expect(columnNames(ours.governance.payloadSent)).toEqual([
      "note",
      "clinic",
    ]);
    expect(
      columnNames(usableTerms(ours.agreedTerms!.localTerms)!.payload!.send!),
    ).toEqual(["clinic", "note"]);
    expect(ours.governance.payloadSent[1].description).toBe("Where seen");
    expect(ours.governance.payloadReceived).toEqual([
      { name: "note", description: "Their note" },
    ]);
    expect(columnNames(theirs.governance.payloadReceived)).toEqual([
      "note",
      "clinic",
    ]);
    expect(ours.governance.legalAgreement).toEqual(AGREEMENT);
  });

  test("where nothing matched, so no column the terms list was sent", async () => {
    const records = await recordsOf(
      prepared("Initiator Co", OURS, sendingBoth),
      prepared("Responder Co", STRANGERS, withSentNote),
    );
    for (const record of records.map(expectNoContradiction)) {
      expect(record.resultSize).toBe(0);
      expect(record.governance.payloadSent).toEqual([]);
      expect(
        usableTerms(record.agreedTerms!.localTerms)?.payload?.send,
      ).not.toEqual([]);
    }
  });

  test.each(["initiator", "responder"] as const)(
    "where nothing matched and only the %s gets the result, so no size is stated and no column was sent",
    async (receiver) => {
      const party = (role: string, rows: typeof OURS) =>
        prepared(role, rows, {
          ...(role === receiver ? {} : withSentNote),
          terms: {
            output: {
              expectsOutput: role === receiver,
              shareWithPartner: role !== receiver,
            },
          },
        });
      const records = await recordsOf(
        party("initiator", OURS),
        party("responder", STRANGERS),
      );
      for (const record of records.map(expectNoContradiction)) {
        expect(record.resultSize).toBeUndefined();
        expect(record.governance.payloadSent).toEqual([]);
      }
    },
  );

  test("of a count of no match", async () => {
    const countOnly = { terms: { algorithm: "psi-c" as const } };
    const records = await recordsOf(
      prepared("Initiator Co", OURS, countOnly),
      prepared("Responder Co", STRANGERS, countOnly),
    );
    for (const record of records.map(expectNoContradiction)) {
      expect(record.resultSize).toBe(0);
      expect(record.governance.payloadSent).toEqual([]);
    }
  });

  test("where nothing matched and the partner sent its agreed column name with no rows", async () => {
    const [ours] = await recordsOf(
      prepared("Initiator Co", OURS, withSentNote),
      prepared("Responder Co", STRANGERS, withSentNote),
      unchanged,
      (conn) =>
        withHostilePayload(conn, {
          hasData: true,
          columns: ["note"],
          rowIndices: [],
          rows: [],
        }),
    );
    const record = expectNoContradiction(ours);
    expect(record.outcome).toBe("completed");
    expect(record.resultSize).toBe(0);
    expect(record.governance.payloadSent).toEqual([]);
    expect(columnNames(record.governance.payloadReceived)).toEqual(["note"]);
  });

  test("with a partner whose terms list no columns", async () => {
    const records = await recordsOf(
      prepared("Initiator Co", OURS, withSentNote),
      prepared("Responder Co", THEIRS),
    );
    const [ours, theirs] = records.map(expectNoContradiction);
    expect(ours.governance.payloadReceived).toEqual([]);
    expect(columnNames(theirs.governance.payloadReceived)).toEqual(["note"]);
  });

  test.each(["initiator", "responder"] as const)(
    "where only the %s gets the result",
    async (receiver) => {
      const output = (role: string) => ({
        expectsOutput: role === receiver,
        shareWithPartner: role !== receiver,
      });
      const records = await recordsOf(
        prepared("Initiator Co", OURS, {
          ...(receiver === "initiator" ? {} : withSentNote),
          terms: { output: output("initiator") },
        }),
        prepared("Responder Co", THEIRS, {
          ...(receiver === "responder" ? {} : withSentNote),
          terms: { output: output("responder") },
        }),
      );
      const [ours, theirs] = records.map(expectNoContradiction);
      const [holder, sender] =
        receiver === "initiator" ? [ours, theirs] : [theirs, ours];
      expect(columnNames(holder.governance.payloadReceived)).toEqual(["note"]);
      expect(columnNames(sender.governance.payloadSent)).toEqual(["note"]);
      expect(sender.resultSize).toBeUndefined();
    },
  );

  test.each([
    ["both parties", true, true],
    ["the initiator alone", true, false],
    ["the responder alone", false, true],
  ])(
    "of a count that reaches %s",
    async (_name, initiatorGets, responderGets) => {
      const terms = (gets: boolean, shares: boolean) => ({
        terms: {
          algorithm: "psi-c" as const,
          output: { expectsOutput: gets, shareWithPartner: shares },
        },
      });
      const records = await recordsOf(
        prepared("Initiator Co", OURS, terms(initiatorGets, responderGets)),
        prepared("Responder Co", THEIRS, terms(responderGets, initiatorGets)),
      );
      for (const record of records.map(expectNoContradiction))
        expect(record.governance.algorithm).toBe("psi-c");
    },
  );

  test.each(["initiator", "responder"] as const)(
    "where the %s gave no name",
    async (unnamed) => {
      const party = (role: string, rows: typeof OURS) =>
        prepared(role, rows, {
          ...withSentNote,
          ...(role === unnamed && {
            linkageTerms: { ...firstNameTerms, output: bothOutput },
          }),
        });
      const records = await recordsOf(
        party("initiator", OURS),
        party("responder", THEIRS),
      );
      const [ours, theirs] = records.map(expectNoContradiction);
      expect(
        unnamed === "initiator" ? ours.localIdentity : ours.partnerIdentity,
      ).toBeUndefined();
      expect(
        unnamed === "initiator" ? theirs.partnerIdentity : theirs.localIdentity,
      ).toBeUndefined();
    },
  );

  test("of an accepted invitation", async () => {
    const invited: LinkageTerms = {
      ...firstNameTerms,
      identity: "Inviter Co",
      output: bothOutput,
      legalAgreement: AGREEMENT,
      payload: { send: [{ name: "note", description: "Inviter's note" }] },
    };
    const records = await recordsOf(
      prepared("Inviter Co", OURS, { ...withSentNote, linkageTerms: invited }),
      prepared("Acceptor Co", THEIRS, {
        ...withSentNote,
        linkageTerms: deriveAcceptedLinkageTerms(invited, "Acceptor Co"),
      }),
    );
    const [inviter, acceptor] = records.map(expectNoContradiction);
    expect(inviter.partnerIdentity).toBe("Acceptor Co");
    expect(acceptor.partnerIdentity).toBe("Inviter Co");
  });
});

describe("the record of a run that ended early", () => {
  /** Cuts the connection at the first frame after this party's own payload. */
  const cutAfterPayloadSend: Wrap = (conn) => {
    let sent = false;
    const cut = () => {
      if (sent)
        throw new ConnectionError("the connection dropped", "transport");
    };
    return {
      send: async (data) => {
        cut();
        await conn.send(data);
        if (payloadPartBody(data) !== undefined) sent = true;
      },
      receive: (timeoutMs?: number) => {
        cut();
        return conn.receive(timeoutMs);
      },
      close: () => conn.close(),
    };
  };

  test("before the partner's columns came", async () => {
    const [ours] = await recordsOf(
      prepared("Initiator Co", OURS, sendingBoth),
      prepared("Responder Co", THEIRS, withSentNote),
      cutAfterPayloadSend,
    );
    const record = expectNoContradiction(ours);
    expect(record.outcome).toBe("receipt-swap-terminated");
    expect(record.resultSize).toBe(2);
    expect(record.governance.payloadReceived).toEqual([]);
    expect(columnNames(record.governance.payloadSent)).toEqual([
      "note",
      "clinic",
    ]);
  });

  test("where nothing matched, so no column was sent", async () => {
    const [ours] = await recordsOf(
      prepared("Initiator Co", OURS, sendingBoth),
      prepared("Responder Co", STRANGERS, withSentNote),
      cutAfterPayloadSend,
    );
    const record = expectNoContradiction(ours);
    expect(record.outcome).toBe("receipt-swap-terminated");
    expect(record.resultSize).toBe(0);
    expect(record.governance.payloadSent).toEqual([]);
  });

  test("because the partner sent a column its terms do not list", async () => {
    // The party receiving the unagreed column is the initiator, which sends
    // first and so is owed a record.
    const [ours] = await recordsOf(
      prepared("Initiator Co", OURS, withSentNote),
      prepared("Responder Co", THEIRS, withSentNote),
      unchanged,
      (conn) =>
        withHostilePayload(conn, {
          hasData: true,
          columns: ["unagreed"],
          rowIndices: [0, 1],
          rows: [["x"], ["y"]],
        }),
    );
    const record = expectNoContradiction(ours);
    expect(record.outcome).toBe("receipt-swap-terminated");
    expect(columnNames(record.governance.payloadReceived)).toEqual([
      "unagreed",
    ]);
  });
});

test("a version 1 record of the same run holds no terms and is not compared", async () => {
  const [ours] = await recordsOf(
    prepared("Initiator Co", OURS, withSentNote),
    prepared("Responder Co", THEIRS, withSentNote),
  );
  const versionOne = parseExchangeRecord({
    ...exchangeRecordWithoutTerms(expectNoContradiction(ours)),
    localIdentity: "Another Name",
  });
  expect(versionOne.agreedTerms).toBeUndefined();
  expect(recordTermsContradictions(versionOne)).toEqual([]);
});
