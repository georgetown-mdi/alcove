import { beforeEach, expect, test, vi } from "vitest";

import PSI from "@openmined/psi.js";

import { TermsChangeRefusedError } from "@alcove/exchange/protocolSetup";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { runExchange } from "@alcove/exchange/exchange";

import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  managedKeysShown,
  managedMatchingOf,
  openManagedMatchingEdit,
  withManagedColumnsFound,
  withManagedKeyEnabled,
  withManagedKeyMoved,
  withManagedTypeAdded,
} from "@psi/managed/managedMatchingEdit";
import { applyManagedExchangeTermsChange } from "@psi/managed/managedRecordTerms";
import { decideManagedTermsChange } from "@psi/managed/managedTermsDecision";
import { managedDateReads } from "@psi/managed/managedTermsFieldChoices";
import { managedTermsChangeHandler } from "@psi/managed/managedTermsProposal";
import { prepareManagedRerunExchange } from "@psi/managed/managedPreparedExchange";
import { readManagedInputHeader } from "@psi/managed/managedInputHandle";

import type * as ManagedExchangeStore from "@psi/managed/managedExchangeStore";
import type {
  LinkageKey,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { CSVRow } from "@alcove/csv/file";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedMatchingEdit } from "@psi/managed/managedMatchingEdit";
import type { ManagedRunRecordExpectation } from "@psi/managed/managedExchangeStore";
import type { ManagedTermsChangeWrite } from "@psi/managed/managedRecordTerms";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { TermsChange } from "@alcove/exchange/protocolSetup";

// What a run does once one party has changed what its exchange matches on and
// its partner has not applied the change, which the exchange's page states.

const stored = vi.hoisted(() => ({
  records: new Map<string, ManagedExchangeRecord>(),
  proposals: [] as Array<string>,
}));

vi.mock("@psi/managed/managedExchangeStore", async (importOriginal) => ({
  ...(await importOriginal<typeof ManagedExchangeStore>()),
  persistManagedRunTermsChange: vi.fn(
    ({ id }: ManagedRunRecordExpectation, write: ManagedTermsChangeWrite) => {
      const next = applyManagedExchangeTermsChange(
        stored.records.get(id)!,
        write,
      );
      stored.records.set(id, next);
      return Promise.resolve(next);
    },
  ),
}));
vi.mock("@psi/managed/managedLocalState", () => ({
  recordManagedExchangeTermsProposal: vi.fn((id: string) => {
    stored.proposals.push(id);
    return Promise.resolve();
  }),
  clearManagedExchangeTermsProposal: vi.fn(() => Promise.resolve()),
  getManagedLocalState: vi.fn(() => Promise.resolve(undefined)),
}));

const psiLibrary = await PSI();

const COLUMNS = ["first_name", "last_name", "dob", "ssn"];
const FILE = [...COLUMNS, "ssn4", "phone_number"];
const ROWS: Array<CSVRow> = [
  {
    first_name: "Ada",
    last_name: "Lovelace",
    dob: "1965-12-10",
    ssn: "123450001",
    ssn4: "0001",
    phone_number: "2025550143",
  },
  {
    first_name: "Grace",
    last_name: "Hopper",
    dob: "1966-12-09",
    ssn: "123450002",
    ssn4: "0002",
    phone_number: "2025550144",
  },
];
const metadata = inferMetadata(COLUMNS, []);
const agreed = getDefaultLinkageTerms("Agency A", metadata);

function recordHolding(
  side: "inviter" | "acceptor",
  linkageTerms: LinkageTerms,
  expectedPartnerDeduplicate?: boolean,
): ManagedExchangeRecord {
  return buildManagedExchangeRecord({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms,
      metadata,
      ...(expectedPartnerDeduplicate !== undefined && {
        expectedPartnerDeduplicate,
      }),
    }),
    side,
    sharedSecret: generateSharedSecret(),
  });
}

type Edit = (edit: ManagedMatchingEdit) => ManagedMatchingEdit;

const file = new File(
  [FILE, ...ROWS.map((row) => FILE.map((name) => row[name]))].map(
    (cells) => `${cells.join(",")}\n`,
  ),
  "input.csv",
);

/** What a page reads of the input file for `record`. */
const headerOf = ({ exchangeFile }: ManagedExchangeRecord) =>
  readManagedInputHeader({ kind: "file", file }, exchangeFile, (header) =>
    managedDateReads(exchangeFile, exchangeFile.linkageTerms, header),
  );

/** The inviter's exchange after `change` was made and saved on its page. */
async function changedBy(change: Edit): Promise<ManagedExchangeRecord> {
  const record = recordHolding("inviter", agreed);
  const { exchangeFile } = record;
  const header = await headerOf(record);
  const edit = withManagedColumnsFound(
    change(openManagedMatchingEdit(agreed)),
    exchangeFile,
    header,
  );
  const decision = decideManagedTermsChange(
    record,
    {
      scope: "own",
      before: exchangeFile,
      matching: managedMatchingOf(edit, agreed),
      choices: edit.choices,
    },
    header,
  );
  expect(decision.acceptable).toBe(true);
  return applyManagedExchangeTermsChange(record, decision.write);
}

const turnedOff =
  (off: (key: LinkageKey, index: number) => boolean): Edit =>
  (edit) =>
    managedKeysShown(edit).reduce(
      (next, { key }, index) =>
        off(key, index) ? withManagedKeyEnabled(next, index, false) : next,
      edit,
    );
const keyDropped = turnedOff((_key, index) => index === 0);

type Decide = (change: TermsChange) => Promise<boolean>;

let changer: ManagedExchangeRecord;
let partner: ManagedExchangeRecord;

beforeEach(async () => {
  changer = await changedBy(keyDropped);
  partner = recordHolding(
    "acceptor",
    deriveAcceptedLinkageTerms(agreed, "Agency B"),
  );
  stored.records = new Map([
    [changer.id, changer],
    [partner.id, partner],
  ]);
  stored.proposals = [];
});

/** Run the two stored exchanges, the changer in `role`; a side with no answer
 * runs on its schedule. */
async function run(
  role: "initiator" | "responder",
  answers: { changer?: Decide; partner?: Decide },
) {
  const sent: Array<unknown> = [];
  const [changerEnd, partnerEnd] = createMessagePipe();
  const recording = (connection: MessageConnection): MessageConnection => ({
    send: (message: unknown) => {
      sent.push(message);
      return connection.send(message);
    },
    receive: (timeoutMs?: number) => connection.receive(timeoutMs),
    close: () => connection.close(),
    setInboundFrameCap: connection.setInboundFrameCap?.bind(connection),
  });
  const side = async (
    id: string,
    connection: MessageConnection,
    as: "initiator" | "responder",
    answer: Decide | undefined,
  ) => {
    const record = stored.records.get(id)!;
    const { exchangeFile } = record;
    const header = await headerOf(record);
    return runExchange(
      recording(connection),
      as,
      prepareManagedRerunExchange(exchangeFile, ROWS, FILE),
      {
        psiLibrary,
        onTermsChange: managedTermsChangeHandler(
          { id, linkageTerms: exchangeFile.linkageTerms },
          answer,
          undefined,
          undefined,
          () => ({ record, header }),
        ),
      },
    );
  };
  const [ofChanger, ofPartner] = await Promise.allSettled([
    side(changer.id, changerEnd, role, answers.changer),
    side(
      partner.id,
      partnerEnd,
      role === "initiator" ? "responder" : "initiator",
      answers.partner,
    ),
  ]);
  return { sent, ofChanger, ofPartner };
}

const holdsTermsOrRefusalOnly = (message: unknown): boolean =>
  typeof message === "object" &&
  message !== null &&
  ("linkageTerms" in message || "decision" in message);

test.each(["initiator", "responder"] as const)(
  "on a schedule, a stopped run changes no stored exchange, and the side the terms reach first keeps them (changer as %s)",
  async (role) => {
    const { sent, ofChanger, ofPartner } = await run(role, {});

    expect([ofChanger.status, ofPartner.status]).toEqual([
      "rejected",
      "rejected",
    ]);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every(holdsTermsOrRefusalOnly)).toBe(true);
    expect(stored.records.get(changer.id)).toBe(changer);
    expect(stored.records.get(partner.id)).toBe(partner);
    // The side the other's terms reach first keeps them to be answered later.
    expect(stored.proposals).toEqual([
      role === "initiator" ? partner.id : changer.id,
    ]);
  },
);

test("attended, the partner can accept the change at the run, which stops, and the next run completes", async () => {
  const accept = vi.fn<Decide>(() => Promise.resolve(true));
  const stopped = await run("initiator", { partner: accept });

  expect(accept).toHaveBeenCalledTimes(1);
  expect(stopped.ofChanger.status).toBe("rejected");
  expect(stopped.ofPartner.status).toBe("rejected");
  expect(stopped.sent.every(holdsTermsOrRefusalOnly)).toBe(true);
  expect(
    stored.records.get(partner.id)!.exchangeFile.linkageTerms.linkageKeys,
  ).toEqual(changer.exchangeFile.linkageTerms.linkageKeys);

  const next = await run("initiator", { partner: accept });
  expect(accept).toHaveBeenCalledTimes(1);
  expect(next.ofChanger.status).toBe("fulfilled");
  expect(next.ofPartner.status).toBe("fulfilled");
});

test("attended, the changer can be asked to take the partner's old terms, and declining keeps the change", async () => {
  const decline = vi.fn<Decide>(() => Promise.resolve(false));
  const { sent, ofChanger, ofPartner } = await run("responder", {
    changer: decline,
  });

  expect(decline).toHaveBeenCalledTimes(1);
  expect(decline.mock.calls[0][0].partnerTerms.linkageKeys).toEqual(
    agreed.linkageKeys,
  );
  if (ofChanger.status !== "rejected")
    throw new Error("the changer's run went on after a decline");
  expect(ofChanger.reason).toBeInstanceOf(TermsChangeRefusedError);
  expect(ofPartner.status).toBe("rejected");
  expect(sent.every(holdsTermsOrRefusalOnly)).toBe(true);
  expect(stored.records.get(changer.id)).toBe(changer);
});

const DUPLICATES_ALONE = "duplicate matching alone";

/** Every kind of change to the terms the page makes. */
const EDITS: Array<[string, Edit]> = [
  ["a linkage key turned off", keyDropped],
  [
    "the linkage keys in another order",
    (edit) => withManagedKeyMoved(edit, 0, 1),
  ],
  [
    "a field added",
    (edit) => withManagedTypeAdded(edit, agreed, "phone_number"),
  ],
  [
    "a field no longer read",
    turnedOff(({ elements }) => elements.some(({ field }) => field === "ssn4")),
  ],
  [
    "the strategy alone",
    (edit) => ({
      ...edit,
      linkageStrategy:
        agreed.linkageStrategy === "cascade" ? "single-pass" : "cascade",
    }),
  ],
  [DUPLICATES_ALONE, (edit) => ({ ...edit, deduplicate: !agreed.deduplicate })],
];

test.each(
  EDITS.flatMap(([name, change]) =>
    (["initiator", "responder"] as const).flatMap((role) =>
      [true, false].map((held) => [name, role, held, change] as const),
    ),
  ),
)(
  "until the partner applies %s, a run on a schedule stops with nothing sent, but for duplicate matching the partner holds no value of (changer as %s, held: %s)",
  async (name, role, held, change) => {
    changer = await changedBy(change);
    partner = recordHolding(
      "acceptor",
      deriveAcceptedLinkageTerms(agreed, "Agency B"),
      held ? agreed.deduplicate : undefined,
    );
    stored.records = new Map([
      [changer.id, changer],
      [partner.id, partner],
    ]);
    const goesOn = name === DUPLICATES_ALONE && !held;

    const { sent, ofChanger, ofPartner } = await run(role, {});
    const ending = goesOn ? "fulfilled" : "rejected";
    expect([ofChanger.status, ofPartner.status]).toEqual([ending, ending]);
    expect(sent.every(holdsTermsOrRefusalOnly)).toBe(!goesOn);
  },
);
