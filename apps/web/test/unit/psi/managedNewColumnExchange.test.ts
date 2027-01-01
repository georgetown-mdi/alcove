import { beforeEach, expect, test, vi } from "vitest";

import PSI from "@openmined/psi.js";

import { payloadRow, payloadRowCount } from "@alcove/exchange/payloadExchange";
import { TermsChangeRefusedError } from "@alcove/exchange/protocolSetup";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { runExchange } from "@alcove/exchange/exchange";

import {
  applyManagedExchangeSentColumns,
  applyManagedExchangeTermsChange,
} from "@psi/managed/managedRecordTerms";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import { managedTermsChangeHandler } from "@psi/managed/managedTermsProposal";
import { prepareManagedRerunExchange } from "@psi/managed/managedPreparedExchange";

import type * as ManagedExchangeStore from "@psi/managed/managedExchangeStore";
import type { CSVRow } from "@alcove/csv/file";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedTermsChangeWrite } from "@psi/managed/managedRecordTerms";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import type { TermsChange } from "@alcove/exchange/protocolSetup";

// A change under "Columns you send", run between the two saved exchanges over
// the library's own exchange: a column added to one agency's input file, whose
// values reach the partner only once the partner takes the changed terms on,
// and a matched column no longer sent.

/** The partner's stored exchange, which its take-on writes. */
const stored = vi.hoisted(() => ({
  partner: undefined as ManagedExchangeRecord | undefined,
}));

vi.mock("@psi/managed/managedExchangeStore", async (importOriginal) => ({
  ...(await importOriginal<typeof ManagedExchangeStore>()),
  persistManagedRunTermsChange: vi.fn(
    (_expected: unknown, write: ManagedTermsChangeWrite) => {
      stored.partner = applyManagedExchangeTermsChange(stored.partner!, write);
      return Promise.resolve(stored.partner);
    },
  ),
}));
vi.mock("@psi/managed/managedLocalState", () => ({
  recordManagedExchangeTermsProposal: vi.fn(() => Promise.resolve()),
  clearManagedExchangeTermsProposal: vi.fn(() => Promise.resolve()),
  getManagedLocalState: vi.fn(() => Promise.resolve(undefined)),
}));

const psiLibrary = await PSI();

const LINKAGE_COLUMNS = ["first_name", "last_name", "dob", "ssn"];
const CONNECTION = {
  channel: "webrtc",
  host: "signaling.example.org",
} as const;

const PEOPLE: Array<CSVRow> = [
  {
    first_name: "Ada",
    last_name: "Lovelace",
    dob: "1965-12-10",
    ssn: "123450001",
  },
  {
    first_name: "Grace",
    last_name: "Hopper",
    dob: "1966-12-09",
    ssn: "123450002",
  },
];
/** The sender's file, which has gained `phone_number` and `region`. */
const SENDER_COLUMNS = [...LINKAGE_COLUMNS, "notes", "phone_number", "region"];
const SENDER_ROWS = PEOPLE.map((person, index) => ({
  ...person,
  notes: `note-${index}`,
  phone_number: `555-010${index}`,
  region: `region-${index}`,
}));

const senderTerms = {
  ...getDefaultLinkageTerms("Agency A", inferMetadata(LINKAGE_COLUMNS, [])),
  payload: { send: [{ name: "notes" }] },
};

function senderRecord(): ManagedExchangeRecord {
  return buildManagedExchangeRecord({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: CONNECTION,
      linkageTerms: senderTerms,
      metadata: [
        ...inferMetadata(LINKAGE_COLUMNS, []),
        { name: "notes", type: "other", role: "payload", isPayload: true },
      ],
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
  });
}

function partnerRecord(): ManagedExchangeRecord {
  return buildManagedExchangeRecord({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: CONNECTION,
      linkageTerms: deriveAcceptedLinkageTerms(senderTerms, "Agency B"),
      metadata: inferMetadata(LINKAGE_COLUMNS, []),
      expectedPartnerDeduplicate: false,
    }),
    side: "acceptor",
    sharedSecret: generateSharedSecret(),
  });
}

/** The sender's exchange with `phone_number` ticked and `region` left. */
function senderSendingPhone(): ManagedExchangeRecord {
  return applyManagedExchangeSentColumns(
    senderRecord(),
    new Map([["phone_number", true]]),
    ["phone_number", "region"],
  );
}

/** Run the sender's exchange against the stored partner's, whose operator
 * answers a terms change with `decide`. `sent` holds every frame either
 * party sent. */
async function runAgainstPartner(
  sender: ManagedExchangeRecord,
  decide: (change: TermsChange) => Promise<boolean>,
) {
  const partner = stored.partner!;
  const sent: Array<unknown> = [];
  const [senderEnd, partnerEnd] = createMessagePipe();
  const recording = (connection: MessageConnection): MessageConnection => ({
    send: (message: unknown) => {
      sent.push(message);
      return connection.send(message);
    },
    receive: (timeoutMs?: number) => connection.receive(timeoutMs),
    close: () => connection.close(),
    setInboundFrameCap: connection.setInboundFrameCap?.bind(connection),
  });
  const prepared: Record<"sender" | "partner", PreparedExchange> = {
    sender: prepareManagedRerunExchange(
      sender.exchangeFile,
      SENDER_ROWS,
      SENDER_COLUMNS,
    ),
    partner: prepareManagedRerunExchange(
      partner.exchangeFile,
      PEOPLE,
      LINKAGE_COLUMNS,
    ),
  };
  const [senderOutcome, partnerOutcome] = await Promise.allSettled([
    runExchange(recording(senderEnd), "initiator", prepared.sender, {
      psiLibrary,
    }),
    runExchange(recording(partnerEnd), "responder", prepared.partner, {
      psiLibrary,
      onTermsChange: managedTermsChangeHandler(
        {
          id: partner.id,
          linkageTerms: partner.exchangeFile.linkageTerms,
        },
        decide,
      ),
    }),
  ]);
  return { prepared, sent, senderOutcome, partnerOutcome };
}

const isTermsOrDecisionFrame = (message: unknown): boolean =>
  typeof message === "object" &&
  message !== null &&
  ("linkageTerms" in message || "decision" in message);

beforeEach(() => {
  stored.partner = partnerRecord();
});

test("a new column's values are in the partner's result once the partner accepts the change", async () => {
  const decide = vi.fn((_change: TermsChange) => Promise.resolve(true));
  const { prepared, senderOutcome, partnerOutcome } = await runAgainstPartner(
    senderSendingPhone(),
    decide,
  );

  expect(decide).toHaveBeenCalledTimes(1);
  expect(decide.mock.calls[0][0].delta.received).toEqual({
    added: ["phone_number"],
    removed: [],
  });
  expect(senderOutcome.status).toBe("fulfilled");
  if (partnerOutcome.status !== "fulfilled") throw partnerOutcome.reason;
  const { partnerPayload } = partnerOutcome.value;
  expect(partnerPayload.columns).toEqual(["notes", "phone_number"]);
  expect(
    Array.from({ length: payloadRowCount(partnerPayload.rows) }, (_, index) =>
      payloadRow(partnerPayload.rows, index),
    ).sort(),
  ).toEqual([
    ["note-0", "555-0100"],
    ["note-1", "555-0101"],
  ]);
  expect(prepared.sender.undeclaredColumns).toEqual(["region"]);
  expect(
    stored.partner?.exchangeFile.linkageTerms.payload?.receive?.map(
      ({ name }) => name,
    ),
  ).toEqual(["notes", "phone_number"]);

  // The next run states no change, so the partner is not asked again.
  const next = await runAgainstPartner(senderSendingPhone(), decide);
  expect(next.partnerOutcome.status).toBe("fulfilled");
  expect(decide).toHaveBeenCalledTimes(1);
});

test("a partner that declines the change ends the run with nothing sent", async () => {
  const before = stored.partner;
  const { sent, senderOutcome, partnerOutcome } = await runAgainstPartner(
    senderSendingPhone(),
    () => Promise.resolve(false),
  );

  expect(senderOutcome.status).toBe("rejected");
  if (partnerOutcome.status !== "rejected")
    throw new Error("the partner's run went on after a decline");
  expect(partnerOutcome.reason).toBeInstanceOf(TermsChangeRefusedError);
  expect(sent.length).toBeGreaterThan(0);
  expect(sent.every(isTermsOrDecisionFrame)).toBe(true);
  expect(stored.partner).toBe(before);
});

test("a partner that declines over a column it asks for runs again once the column is sent", async () => {
  const decline = vi.fn((_change: TermsChange) => Promise.resolve(false));
  const sender = senderRecord();
  const withoutNotes = applyManagedExchangeSentColumns(
    sender,
    new Map([["notes", false]]),
    ["notes", "phone_number", "region"],
  );
  const stopped = await runAgainstPartner(withoutNotes, decline);
  expect(decline.mock.calls[0][0].delta.received).toEqual({
    added: [],
    removed: ["notes"],
  });
  expect(stopped.partnerOutcome.status).toBe("rejected");

  const again = await runAgainstPartner(sender, decline);
  expect(decline).toHaveBeenCalledTimes(1);
  if (again.partnerOutcome.status !== "fulfilled")
    throw again.partnerOutcome.reason;
  expect(again.partnerOutcome.value.partnerPayload.columns).toEqual(["notes"]);
});

test("a new column left unticked runs without asking the partner, and is not sent", async () => {
  const decide = vi.fn(() => Promise.resolve(true));
  const { prepared, partnerOutcome } = await runAgainstPartner(
    senderRecord(),
    decide,
  );

  expect(decide).not.toHaveBeenCalled();
  expect(prepared.sender.undeclaredColumns).toEqual(["phone_number", "region"]);
  if (partnerOutcome.status !== "fulfilled") throw partnerOutcome.reason;
  expect(partnerOutcome.value.partnerPayload.columns).toEqual(["notes"]);
});

/** `record` with the matched column `dob` sent, or not, as its page saves it. */
const sendingDob = (record: ManagedExchangeRecord, sent: boolean) =>
  applyManagedExchangeSentColumns(record, new Map([["dob", sent]]));

/** Whether any frame sent holds a date of birth as the file writes it. */
const holdsDob = (sent: ReadonlyArray<unknown>): boolean => {
  const frames = sent
    .map((frame) =>
      frame instanceof Uint8Array
        ? new TextDecoder("latin1").decode(frame)
        : JSON.stringify(frame),
    )
    .join("\n");
  return PEOPLE.some(({ dob }) => frames.includes(String(dob)));
};

test("a matched column unticked is not sent and still matches, and ticked again is sent as before", async () => {
  const decide = vi.fn((_change: TermsChange) => Promise.resolve(true));
  const sending = sendingDob(senderRecord(), true);
  const before = await runAgainstPartner(sending, decide);
  if (before.partnerOutcome.status !== "fulfilled")
    throw before.partnerOutcome.reason;
  expect(before.partnerOutcome.value.partnerPayload.columns).toEqual([
    "dob",
    "notes",
  ]);
  expect(holdsDob(before.sent)).toBe(true);

  // With every key left reading the column, a match is a match on it.
  const unticked = sendingDob(sending, false);
  const onDob = (record: ManagedExchangeRecord): ManagedExchangeRecord => ({
    ...record,
    exchangeFile: {
      ...record.exchangeFile,
      linkageTerms: {
        ...record.exchangeFile.linkageTerms,
        linkageKeys: record.exchangeFile.linkageTerms.linkageKeys.filter(
          ({ elements }) =>
            elements.some(({ field }) => field === "date_of_birth"),
        ),
      },
    },
  });
  stored.partner = onDob(stored.partner!);
  const after = await runAgainstPartner(onDob(unticked), decide);
  expect(decide.mock.lastCall?.[0].delta.received).toEqual({
    added: [],
    removed: ["dob"],
  });
  if (after.partnerOutcome.status !== "fulfilled")
    throw after.partnerOutcome.reason;
  const { partnerPayload, associationTable } = after.partnerOutcome.value;
  expect(partnerPayload.columns).toEqual(["notes"]);
  expect(holdsDob(after.sent)).toBe(false);
  expect(associationTable?.[0]).toHaveLength(PEOPLE.length);

  const again = sendingDob(unticked, true);
  expect(again.exchangeFile).toEqual(sending.exchangeFile);
});
