import { beforeEach, describe, expect, test, vi } from "vitest";
import { ZodError } from "zod";

import {
  TERMS_UPDATE_NEWER_REMEDY,
  decodeTermsUpdate,
  encodeTermsUpdate,
  termsUpdateFor,
} from "@alcove/exchange-file/termsUpdate";
import {
  disclosedColumnNames,
  inferMetadata,
  termsStatingDeclaredPayloadSend,
} from "@alcove/linkage-terms/metadata";
import { PLACEHOLDER_IDENTITY } from "@alcove/linkage-terms/partyIdentityLabel";
import { UsageError } from "@alcove/errors/errors";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { matchedFieldColumns } from "@alcove/standardization/standardization";
import { validateCompatibility } from "@alcove/exchange/linkageTermsNegotiation";

import { assessManagedInputColumns } from "@psi/managed/managedInputGuard";
import { decideManagedTermsChange } from "@psi/managed/managedTermsDecision";
import { managedExchangeLockName } from "@psi/managed/managedExchangeLock";
import { prepareManagedRerunExchange } from "@psi/managed/managedPreparedExchange";
import { readManagedInputHeader } from "@psi/managed/managedInputHandle";

import {
  ManagedTermsUpdateNotAppliedError,
  ManagedTermsUpdateRefusedError,
  applyManagedTermsUpdate,
  makeManagedTermsUpdate,
  managedTermsUpdateRefusal,
  readManagedTermsUpdate,
} from "@psi/managed/managedTermsUpdate";
import {
  applyManagedExchangeSentColumns,
  applyManagedExchangeTermsChange,
  managedMetadataForSending,
  managedNewFileColumns,
  newColumnChoiceOffered,
} from "@psi/managed/managedRecordTerms";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  parseManagedExchangeRecord,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import { clearManagedExchangeTermsProposal } from "@psi/managed/managedLocalState";

import {
  IDENTIFIER_COLUMN_NOTE,
  MATCHING_COLUMN_MARK,
  NEWER_TERMS_UPDATE_TEXT,
  TERMS_UPDATE_APPLIED_TEXT,
  TERMS_UPDATE_FILE_REFUSAL_TEXT,
  TERMS_UPDATE_NOT_APPLIED_TEXT,
  readTermsUpdateFile,
  sentColumnNote,
  termsUpdateAppliedText,
  termsUpdateFileContent,
  termsUpdateFileName,
  termsUpdateNotAppliedText,
} from "@recurring/managedTermsUpdateModel";
import { MAX_TERMS_UPDATE_TEXT_LENGTH } from "@alcove/console-job-api/termsUpdate";
import { TERMS_UPDATE_FILE_NAME_PATTERN } from "@alcove/cli-contract";
import { termsLead } from "@recurring/managedTermsChangeModel";

import {
  CLI_TERMS_UPDATE,
  CLI_TERMS_UPDATE_LINKAGE_COLUMNS,
  CLI_TERMS_UPDATE_SECRET,
} from "../../utils/cliTermsUpdateFixture";

import type * as ManagedExchangeStore from "@psi/managed/managedExchangeStore";
import type * as ManagedRecordTermsModule from "@psi/managed/managedRecordTerms";
import type { ColumnMetadata, Metadata } from "@alcove/linkage-terms/metadata";
import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { FormatVersionPolicy } from "@alcove/document-schema/formatVersion";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ManagedInputSource } from "@psi/managed/managedInputHandle";
import type { ManagedTermsChangeWrite } from "@psi/managed/managedRecordTerms";
import type { ManagedTermsUpdateReading } from "@psi/managed/managedTermsUpdate";

/** The stored exchanges, by id, as the bytes the store would hold. */
const storedBytes = vi.hoisted(() => new Map<string, string>());
/** A write landing once, right after the apply's read: a rotation between
 * the read and the apply's own write. */
const afterNextRead = vi.hoisted(() => ({
  write: undefined as (() => void) | undefined,
}));

vi.mock("@psi/managed/managedExchangeStore", async (importOriginal) => {
  const records = await import("@psi/managed/managedExchangeRecord");
  const recordTerms = await import("@psi/managed/managedRecordTerms");
  const read = (id: string) => {
    const bytes = storedBytes.get(id);
    return bytes === undefined
      ? undefined
      : records.parseManagedExchangeRecord(JSON.parse(bytes));
  };
  const actual = await importOriginal<typeof ManagedExchangeStore>();
  return {
    ...actual,
    getManagedExchange: vi.fn((id: string) => {
      const stored = read(id);
      const landing = afterNextRead.write;
      afterNextRead.write = undefined;
      landing?.();
      return Promise.resolve(stored);
    }),
    persistManagedExchangeTermsChange: vi.fn(
      (
        id: string,
        write: ManagedTermsChangeWrite,
        expectedSharedSecret?: string,
        shown?: ExchangeSpec,
      ) => {
        const stored = read(id);
        if (stored === undefined) throw new Error(`no exchange ${id}`);
        if (
          expectedSharedSecret !== undefined &&
          stored.sharedSecret !== expectedSharedSecret
        )
          return Promise.reject(
            new actual.ManagedExchangeSecretChangedError(id),
          );
        const next = recordTerms.applyManagedExchangeTermsChange(stored, write);
        if (
          shown !== undefined &&
          !recordTerms.sameManagedTermsDocument(next.exchangeFile, shown)
        )
          return Promise.reject(
            new actual.ManagedExchangeTermsNotShownError(id),
          );
        storedBytes.set(id, JSON.stringify(next));
        return Promise.resolve(next);
      },
    ),
  };
});
vi.mock("@psi/managed/managedRecordTerms", async (importOriginal) => {
  const actual = await importOriginal<typeof ManagedRecordTermsModule>();
  return {
    ...actual,
    applyManagedExchangeTermsChange: vi.fn(
      actual.applyManagedExchangeTermsChange,
    ),
  };
});
vi.mock("@psi/managed/managedLocalState", () => ({
  clearManagedExchangeTermsProposal: vi.fn(() => Promise.resolve()),
}));

const CONNECTION = {
  channel: "webrtc",
  host: "signaling.example.org",
  port: 3000,
  path: "/api/",
} as const;

/** The linkage columns, plus `notes` sent and `county` held back. */
const OWN_METADATA: Metadata = [
  ...inferMetadata(CLI_TERMS_UPDATE_LINKAGE_COLUMNS, []),
  { name: "notes", type: "other", role: "payload", isPayload: true },
  { name: "county", type: "other", role: "ignored", isPayload: false },
];

/** Agency A's terms as the command line's configuration stated them. */
async function agencyATerms(): Promise<LinkageTerms> {
  const { linkageTerms } = await decodeTermsUpdate(
    CLI_TERMS_UPDATE,
    CLI_TERMS_UPDATE_SECRET,
  );
  const { payload: _payload, ...written } = linkageTerms;
  return written;
}

function inviterRecord(
  linkageTerms: LinkageTerms,
  metadata: Metadata | null = OWN_METADATA,
): ManagedExchangeRecord {
  return buildManagedExchangeRecord({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: CONNECTION,
      linkageTerms,
      ...(metadata !== null ? { metadata } : {}),
    }),
    side: "inviter",
    sharedSecret: CLI_TERMS_UPDATE_SECRET,
  });
}

/** The write of the page's `changes`: each column by name, sent or not, and
 * the input file's columns the page listed as new. */
function changeSentColumns(
  record: ManagedExchangeRecord,
  changes: Record<string, boolean>,
  newColumns: ReadonlyArray<string> = [],
): ManagedExchangeRecord {
  return applyManagedExchangeSentColumns(
    record,
    new Map(Object.entries(changes)),
    newColumns,
  );
}

describe("choosing the columns a saved exchange sends", () => {
  test("sends the chosen columns and states them in the terms", async () => {
    const record = inviterRecord(await agencyATerms());
    const edited = changeSentColumns(record, { notes: false, county: true });

    const metadata = edited.exchangeFile.metadata ?? [];
    expect(disclosedColumnNames(metadata)).toEqual(["county"]);
    expect(edited.exchangeFile.linkageTerms.payload?.send).toEqual([
      { name: "county" },
    ]);
    expect(metadata.filter((column) => column.role === "linkage")).toEqual(
      OWN_METADATA.filter((column) => column.role === "linkage"),
    );
    expect(edited.sharedSecret).toBe(record.sharedSecret);
    expect(edited.exchangeFile.connection).toEqual(
      record.exchangeFile.connection,
    );
  });

  test("stops sending the record identifier and keeps it the identifier, and sends it again", async () => {
    const recordId: ColumnMetadata = {
      name: "record_id",
      type: "identifier",
      role: "identifier",
      isPayload: true,
    };
    const record = inviterRecord(await agencyATerms(), [
      ...OWN_METADATA,
      recordId,
    ]);
    expect(sentColumnNote(recordId)).toBe(IDENTIFIER_COLUMN_NOTE);
    expect(disclosedColumnNames(record.exchangeFile.metadata ?? [])).toEqual([
      "notes",
      "record_id",
    ]);

    const unsent = changeSentColumns(record, { record_id: false });
    const unsentMetadata = unsent.exchangeFile.metadata ?? [];
    expect(
      unsentMetadata.find((column) => column.name === "record_id"),
    ).toEqual({ ...recordId, isPayload: false });
    expect(disclosedColumnNames(unsentMetadata)).toEqual(["notes"]);
    expect(unsent.exchangeFile.linkageTerms.payload?.send).toEqual([
      { name: "notes" },
    ]);

    const resent = changeSentColumns(unsent, {
      notes: false,
      record_id: true,
    });
    expect(
      (resent.exchangeFile.metadata ?? []).find(
        (column) => column.name === "record_id",
      ),
    ).toEqual(recordId);
    expect(resent.exchangeFile.linkageTerms.payload?.send).toEqual([
      { name: "record_id" },
    ]);
  });

  /** A common ID stored as a run writes it, with the linkage role, and sent. */
  const memberId: ColumnMetadata = {
    name: "Medicaid ID",
    type: "common_id",
    role: "linkage",
    isPayload: true,
  };

  function memberIdOnPage(
    record: ManagedExchangeRecord,
  ): ColumnMetadata | undefined {
    return managedMetadataForSending(record.exchangeFile).find(
      (column) => column.name === memberId.name,
    );
  }

  test("stops sending a common ID that labels the rows, keeps its stored role, and sends it again", async () => {
    const record = inviterRecord(await agencyATerms(), [
      ...OWN_METADATA,
      memberId,
    ]);
    const shown = memberIdOnPage(record)!;
    expect(sentColumnNote(shown)).toBe(IDENTIFIER_COLUMN_NOTE);

    const unsent = changeSentColumns(record, { [memberId.name]: false });
    expect(unsent.exchangeFile.metadata).toEqual([
      ...OWN_METADATA,
      { ...memberId, isPayload: false },
    ]);
    expect(unsent.exchangeFile.linkageTerms.payload?.send).toEqual([
      { name: "notes" },
    ]);

    const resent = changeSentColumns(unsent, { [memberId.name]: true });
    expect(resent.exchangeFile.metadata).toEqual(record.exchangeFile.metadata);
    expect(resent.exchangeFile.linkageTerms.payload?.send).toEqual([
      { name: "notes" },
      { name: memberId.name },
    ]);
  });

  /** Agency A's terms with a linkage key on the common ID. */
  async function termsMatchingMemberId(): Promise<LinkageTerms> {
    const terms = await agencyATerms();
    return {
      ...terms,
      linkageFields: [
        ...terms.linkageFields,
        { name: "member_number", type: "common_id" },
      ],
      linkageKeys: [
        ...terms.linkageKeys,
        { name: "member number", elements: [{ field: "member_number" }] },
      ],
    };
  }

  test("stops sending a common ID a linkage key matches on, which still does, and sends it again", async () => {
    const terms = await termsMatchingMemberId();
    const columns = [...OWN_METADATA, memberId];
    const record = inviterRecord(
      termsStatingDeclaredPayloadSend(terms, columns),
      columns,
    );
    expect(memberIdOnPage(record)).toEqual(memberId);
    expect(sentColumnNote(memberId)).toBe(MATCHING_COLUMN_MARK);

    const unsent = changeSentColumns(record, { [memberId.name]: false });
    const { metadata, linkageTerms } = unsent.exchangeFile;
    expect(memberIdOnPage(unsent)).toEqual({ ...memberId, isPayload: false });
    expect(disclosedColumnNames(metadata!)).toEqual(["notes"]);
    expect(linkageTerms.payload?.send).toEqual([{ name: "notes" }]);
    expect(linkageTerms.linkageKeys).toEqual(terms.linkageKeys);
    expect(
      matchedFieldColumns(metadata!, linkageTerms, undefined).get(
        "member_number",
      ),
    ).toBe(memberId.name);

    const resent = changeSentColumns(unsent, { [memberId.name]: true });
    expect(resent.exchangeFile).toEqual(record.exchangeFile);
  });

  test("leaves a common ID as stored, matched on or not, where another column is changed", async () => {
    for (const terms of [await termsMatchingMemberId(), await agencyATerms()])
      expect(
        changeSentColumns(inviterRecord(terms, [...OWN_METADATA, memberId]), {
          notes: false,
        }).exchangeFile.metadata,
      ).toContainEqual(memberId);
  });

  describe("a column stored as one matched on that no key reads", () => {
    const phone = (isPayload: boolean): ColumnMetadata => ({
      name: "phone",
      type: "phone_number",
      role: "linkage",
      isPayload,
    });
    const recordWith = async (sent: boolean) =>
      inviterRecord(await agencyATerms(), [...OWN_METADATA, phone(sent)]);
    const shownIn = ({ exchangeFile }: ManagedExchangeRecord) =>
      managedMetadataForSending(exchangeFile).find(
        ({ name }) => name === "phone",
      )!;
    const sentBy = ({ exchangeFile }: ManagedExchangeRecord) => {
      const sent = disclosedColumnNames(exchangeFile.metadata ?? []);
      expect(exchangeFile.linkageTerms.payload?.send).toEqual(
        sent.map((name) => ({ name })),
      );
      return sent;
    };

    test("is offered as it is stored, sent or not, and stays so while it is not changed", async () => {
      for (const isSent of [false, true]) {
        const record = await recordWith(isSent);
        expect(shownIn(record).isPayload).toBe(isSent);
        const edited = changeSentColumns(record, { county: true });
        expect(edited.exchangeFile.metadata).toContainEqual(phone(isSent));
        expect(sentBy(edited)).toEqual(
          isSent ? ["notes", "county", "phone"] : ["notes", "county"],
        );
      }
    });

    test("is sent once ticked, and not once unticked", async () => {
      const ticked = changeSentColumns(await recordWith(false), {
        phone: true,
      });
      expect(ticked.exchangeFile.metadata).toContainEqual(phone(true));
      expect(sentBy(ticked)).toEqual(["notes", "phone"]);

      const unticked = changeSentColumns(await recordWith(true), {
        phone: false,
      });
      expect(unticked.exchangeFile.metadata).toContainEqual(phone(false));
      expect(sentBy(unticked)).toEqual(["notes"]);
      expect(shownIn(unticked).isPayload).toBe(false);
    });

    test("is sent or not as chosen while a key's condition alone reads it", () => {
      const metadata = [...OWN_METADATA, phone(false)];
      const terms = getDefaultLinkageTerms("Agency A", metadata);
      const linkageKeys = terms.linkageKeys.filter(({ elements }) =>
        elements.every(({ field }) => field !== "date_of_birth"),
      );
      expect(
        linkageKeys.some(
          ({ condition }) => condition?.missingField === "date_of_birth",
        ),
      ).toBe(true);
      const record = inviterRecord({ ...terms, linkageKeys }, metadata);
      const sending = changeSentColumns(record, { dob: true });
      expect(sentBy(sending)).toEqual(["dob", "notes"]);
      const not = changeSentColumns(sending, { dob: false });
      expect(sentBy(not)).toEqual(["notes"]);
      expect(not.exchangeFile.metadata).toEqual(metadata);
    });

    test("is sent by a run that still states its cleaning", async () => {
      const terms = await agencyATerms();
      const metadata = [...OWN_METADATA, phone(false)];
      const linkageFields = [
        ...terms.linkageFields,
        { name: "phone_number", type: "phone_number" as const },
      ];
      const stated = { ...terms, linkageFields };
      const record = inviterRecord(stated, metadata);
      record.exchangeFile.standardization = getDefaultStandardization(
        metadata,
        stated,
      );
      expect(
        record.exchangeFile.standardization.some(
          ({ input }) => input === "phone",
        ),
      ).toBe(true);
      const { exchangeFile } = changeSentColumns(record, { phone: true });
      const columns = metadata.map(({ name }) => name);
      const row = {
        ...Object.fromEntries(columns.map((name) => [name, "x"])),
        first_name: "Ada",
        last_name: "Lovelace",
        dob: "12/09/1966",
        ssn: "123456782",
        phone: "(202) 555-0143",
      };
      const prepared = prepareManagedRerunExchange(
        exchangeFile,
        [row],
        columns,
      );
      expect(disclosedColumnNames(prepared.metadata)).toEqual([
        "notes",
        "phone",
      ]);
    });
  });

  test("refuses a column the exchange does not declare", async () => {
    const record = inviterRecord(await agencyATerms());
    expect(() => changeSentColumns(record, { zip: true })).toThrow(UsageError);
  });

  test("offers no choice where the partner gets no result, or no columns are declared", async () => {
    const terms = await agencyATerms();
    expect(() =>
      changeSentColumns(
        inviterRecord({
          ...terms,
          output: { expectsOutput: true, shareWithPartner: false },
        }),
        { county: true },
      ),
    ).toThrow(UsageError);
    expect(() =>
      changeSentColumns(inviterRecord(terms, null), { county: true }),
    ).toThrow(UsageError);
  });
});

describe("sending a column new in the input file", () => {
  const DECLARED = OWN_METADATA.map((column) => column.name);

  test("declares the ticked column as sent with its inferred type, and leaves the unticked one out", async () => {
    const record = inviterRecord(await agencyATerms());
    const edited = changeSentColumns(record, { phone_number: true }, [
      "phone_number",
      "region",
    ]);

    expect(edited.exchangeFile.metadata).toEqual([
      ...OWN_METADATA,
      {
        name: "phone_number",
        type: "phone_number",
        role: "payload",
        isPayload: true,
      },
    ]);
    expect(edited.exchangeFile.linkageTerms.payload?.send).toEqual([
      { name: "notes" },
      { name: "phone_number" },
    ]);
    expect(edited.exchangeFile.linkageTerms.linkageKeys).toEqual(
      record.exchangeFile.linkageTerms.linkageKeys,
    );
  });

  test("lists each undeclared name once, unsent, and no unnamed column", async () => {
    const { exchangeFile } = inviterRecord(await agencyATerms());
    expect(
      managedNewFileColumns(exchangeFile, [
        ...DECLARED,
        "region",
        "",
        "region",
      ]),
    ).toEqual([
      { name: "region", type: "other", role: "ignored", isPayload: false },
    ]);
    expect(managedNewFileColumns(exchangeFile, DECLARED)).toEqual([]);
  });

  test("lists a declared column's changed name as new, and sending it leaves the old one declared", async () => {
    const record = inviterRecord(await agencyATerms());
    const header = DECLARED.map((name) => (name === "notes" ? "Notes" : name));
    expect(
      managedNewFileColumns(record.exchangeFile, header).map(
        ({ name }) => name,
      ),
    ).toEqual(["Notes"]);

    const edited = changeSentColumns(record, { notes: false, Notes: true }, [
      "Notes",
    ]);
    expect(disclosedColumnNames(edited.exchangeFile.metadata ?? [])).toEqual([
      "Notes",
    ]);
    expect(edited.exchangeFile.metadata).toContainEqual({
      name: "notes",
      type: "other",
      role: "ignored",
      isPayload: false,
    });
  });

  test("offers no choice for an undeclared column the exchange cleans to match on", async () => {
    const terms = await agencyATerms();
    const record = inviterRecord(terms);
    const matching: ManagedExchangeRecord = {
      ...record,
      exchangeFile: {
        ...record.exchangeFile,
        standardization: [
          { output: terms.linkageFields[0].name, input: "given" },
        ],
      },
    };
    const [listed] = managedNewFileColumns(matching.exchangeFile, ["given"]);
    expect(newColumnChoiceOffered(listed)).toBe(false);
    expect(() =>
      changeSentColumns(matching, { given: true }, ["given"]),
    ).toThrow(UsageError);
  });
});

describe("making a terms update from a saved exchange", () => {
  test("names and writes the update's file as alcove terms update does", () => {
    const name = termsUpdateFileName(new Date("2026-12-10T09:05:03.987Z"));
    expect(name).toBe("terms-update-20261210T090503Z.txt");
    expect(name).toMatch(TERMS_UPDATE_FILE_NAME_PATTERN);
    expect(termsUpdateFileContent("BODY.MAC")).toBe("BODY.MAC\n");
  });

  test("makes the update alcove terms update printed for the same terms and columns", async () => {
    const record = runnableManagedExchangeOrRefuse(
      changeSentColumns(inviterRecord(await agencyATerms()), { county: true }),
    );
    expect(await makeManagedTermsUpdate(record)).toBe(CLI_TERMS_UPDATE);
  });
});

describe("refusing a terms update", () => {
  const NOW = Date.parse("2026-09-29T00:00:00Z");

  async function runnableRecord(
    overrides: Partial<ManagedExchangeRecord> = {},
  ): Promise<RunnableManagedExchangeRecord> {
    return {
      ...runnableManagedExchangeOrRefuse(inviterRecord(await agencyATerms())),
      ...overrides,
    };
  }

  async function withIdentity(
    identity: string | undefined,
  ): Promise<RunnableManagedExchangeRecord> {
    const record = await runnableRecord();
    const { identity: _identity, ...terms } = record.exchangeFile.linkageTerms;
    return {
      ...record,
      exchangeFile: {
        ...record.exchangeFile,
        linkageTerms: identity === undefined ? terms : { ...terms, identity },
      },
    };
  }

  async function refusalOfMake(
    record: RunnableManagedExchangeRecord,
  ): Promise<string> {
    const error: unknown = await makeManagedTermsUpdate(record).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ManagedTermsUpdateRefusedError);
    return (error as ManagedTermsUpdateRefusedError).refusal;
  }

  test("refuses nothing for a named exchange with a live secret and no run", async () => {
    const record = await runnableRecord({
      expires: "2026-10-29T00:00:00.000Z",
    });
    expect(managedTermsUpdateRefusal(record, NOW)).toBeNull();
  });

  test("refuses once the secret has lapsed", async () => {
    const record = await runnableRecord({
      expires: "2026-09-01T00:00:00.000Z",
    });
    expect(managedTermsUpdateRefusal(record, NOW)).toBe("lapsed");
    expect(
      managedTermsUpdateRefusal(record, Date.parse("2026-08-29T00:00:00Z")),
    ).toBeNull();
  });

  test("refuses terms naming no identity, a blank one, or the placeholder", async () => {
    for (const identity of [undefined, " ", PLACEHOLDER_IDENTITY])
      expect(managedTermsUpdateRefusal(await withIdentity(identity), NOW)).toBe(
        "no-identity",
      );
  });

  test("make refuses under a lapsed secret at the time of the call", async () => {
    expect(
      await refusalOfMake(
        await runnableRecord({ expires: "2000-01-01T00:00:00.000Z" }),
      ),
    ).toBe("lapsed");
  });

  test("make refuses terms naming no identity, a blank one, or the placeholder", async () => {
    for (const identity of [undefined, " ", PLACEHOLDER_IDENTITY])
      expect(await refusalOfMake(await withIdentity(identity))).toBe(
        "no-identity",
      );
  });

  test("make is offered while a run holds the lock", async () => {
    const record = await runnableRecord();
    await navigator.locks.request(
      managedExchangeLockName(record.id),
      async () => {
        await expect(makeManagedTermsUpdate(record)).resolves.toEqual(
          expect.any(String),
        );
      },
    );
  });
});

describe("applying a partner's terms update", () => {
  /** Agency A's terms before the update: it sent `notes`. */
  async function agencyATermsBefore(): Promise<LinkageTerms> {
    return {
      ...(await agencyATerms()),
      payload: { send: [{ name: "notes" }] },
    };
  }

  /** Agency B, which accepted Agency A's invitation and receives `notes`. */
  async function agencyBRecord(
    sharedSecret = CLI_TERMS_UPDATE_SECRET,
    overrides: Partial<ManagedExchangeRecord> = {},
  ): Promise<RunnableManagedExchangeRecord> {
    const record = runnableManagedExchangeOrRefuse({
      ...buildManagedExchangeRecord({
        label: "Riverbend quarterly",
        exchangeFile: composeManagedExchangeFile({
          connection: CONNECTION,
          linkageTerms: deriveAcceptedLinkageTerms(
            await agencyATermsBefore(),
            "Agency B",
          ),
          metadata: inferMetadata(CLI_TERMS_UPDATE_LINKAGE_COLUMNS, []),
          expectedPartnerDeduplicate: false,
        }),
        side: "acceptor",
        sharedSecret,
      }),
      ...overrides,
    });
    storedBytes.set(record.id, JSON.stringify(record));
    return record;
  }

  function storedRecord(id: string): ManagedExchangeRecord {
    return parseManagedExchangeRecord(
      JSON.parse(storedBytes.get(id) as string),
    );
  }

  async function refusalOf(work: Promise<unknown>): Promise<string> {
    const error: unknown = await work.then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ManagedTermsUpdateNotAppliedError);
    return (error as ManagedTermsUpdateNotAppliedError).refusal;
  }

  /** A reading as a page would hold it, for an update read nowhere. */
  function unreadUpdate(encoded: string): ManagedTermsUpdateReading {
    return {
      encoded,
      partnerTerms: OWN_TERMS,
      delta: {
        received: undefined,
        sent: undefined,
        partnerDeduplicate: undefined,
        otherTerms: [],
      },
      decision: {
        write: { scope: "apply", partnerTerms: OWN_TERMS },
        exchangeFile: inviterRecord(OWN_TERMS).exchangeFile,
        before: inviterRecord(OWN_TERMS).exchangeFile,
        inputNeeded: false,
        datesUnread: false,
        missing: [],
        missingSent: [],
        withoutColumn: [],
        acceptable: true,
      },
    };
  }

  let OWN_TERMS: LinkageTerms;

  beforeEach(async () => {
    storedBytes.clear();
    vi.mocked(clearManagedExchangeTermsProposal).mockClear();
    OWN_TERMS = await agencyATerms();
  });

  test("shows and applies an update alcove terms update printed, and the next run agrees", async () => {
    const record = await agencyBRecord();

    const reading = await readManagedTermsUpdate(
      record,
      `${CLI_TERMS_UPDATE.slice(0, 80)}\n  ${CLI_TERMS_UPDATE.slice(80)}\n`,
    );
    expect(reading.encoded).toBe(CLI_TERMS_UPDATE);
    expect(reading.partnerTerms.identity).toBe("Agency A");
    expect(reading.delta).toEqual({
      received: { added: ["county"], removed: [] },
      sent: undefined,
      partnerDeduplicate: undefined,
      otherTerms: [],
    });

    const applied = await applyManagedTermsUpdate(record.id, reading);
    expect(storedRecord(record.id)).toEqual(applied);
    expect(
      applied.exchangeFile.linkageTerms.payload?.receive?.map(
        ({ name }) => name,
      ),
    ).toEqual(["notes", "county"]);
    expect(applied.exchangeFile.linkageTerms.identity).toBe("Agency B");
    expect(applied.sharedSecret).toBe(record.sharedSecret);
    expect(clearManagedExchangeTermsProposal).toHaveBeenCalledWith(record.id);

    expect(
      validateCompatibility(
        applied.exchangeFile.linkageTerms,
        reading.partnerTerms,
      ).errors,
    ).toEqual([]);
    const again = await readManagedTermsUpdate(
      runnableManagedExchangeOrRefuse(applied),
      CLI_TERMS_UPDATE,
    );
    expect(again.delta).toEqual({
      received: undefined,
      sent: undefined,
      partnerDeduplicate: undefined,
      otherTerms: [],
    });
  });

  test("takes an update from a file, wrapped or not, as the same update pasted", async () => {
    const record = await agencyBRecord();
    const pasted = await readManagedTermsUpdate(record, CLI_TERMS_UPDATE);
    const wrappedLines = CLI_TERMS_UPDATE.match(/.{1,76}/g) ?? [];

    for (const contents of [
      termsUpdateFileContent(CLI_TERMS_UPDATE),
      `${wrappedLines.join("\n")}\n`,
      `${wrappedLines.join("\r\n  ")}\r\n`,
    ]) {
      const read = await readTermsUpdateFile(
        new File([contents], "terms-update.txt"),
      );
      expect(read).toEqual({ kind: "text", contents });
      expect(
        await readManagedTermsUpdate(
          record,
          (read as { contents: string }).contents,
        ),
      ).toEqual(pasted);
    }
  });

  test("answers a file's text as it answers a paste of it", async () => {
    const record = await agencyBRecord();
    const tampered = `${CLI_TERMS_UPDATE.slice(0, -2)}AA\n`;
    const read = await readTermsUpdateFile(new File([tampered], "update.txt"));
    const { contents } = read as { contents: string };

    expect(await refusalOf(readManagedTermsUpdate(record, contents))).toBe(
      await refusalOf(readManagedTermsUpdate(record, tampered)),
    );
  });

  test("refuses a file that cannot be read, naming that nothing was changed", async () => {
    const unreadable = new Blob(["x"]);
    vi.spyOn(unreadable, "text").mockRejectedValue(new Error("disk gone"));

    const read = await readTermsUpdateFile(unreadable);
    expect(read).toEqual({ kind: "file-unreadable" });
    expect(TERMS_UPDATE_FILE_REFUSAL_TEXT["file-unreadable"]).toContain(
      "Nothing was changed.",
    );
  });

  test("refuses a file past the bound a paste is read under, without reading it", async () => {
    const sized = (size: number): Blob =>
      Object.defineProperty(new Blob(["x"]), "size", { value: size });
    const oversized = sized(MAX_TERMS_UPDATE_TEXT_LENGTH + 1);
    const text = vi.spyOn(oversized, "text");
    expect(await readTermsUpdateFile(oversized)).toEqual({
      kind: "file-too-large",
    });
    expect(text).not.toHaveBeenCalled();

    expect(
      await readTermsUpdateFile(sized(MAX_TERMS_UPDATE_TEXT_LENGTH)),
    ).toEqual({ kind: "text", contents: "x" });
    expect(TERMS_UPDATE_FILE_REFUSAL_TEXT["file-too-large"]).toContain(
      "Nothing was changed.",
    );
  });

  test("applies an update made without metadata as alcove terms apply does", async () => {
    const record = await agencyBRecord();
    const madeWithoutMetadata = termsUpdateFor(
      {
        ...OWN_TERMS,
        payload: { send: [{ name: "notes" }, { name: "county" }] },
      },
      undefined,
    );
    const encoded = await encodeTermsUpdate(
      madeWithoutMetadata,
      CLI_TERMS_UPDATE_SECRET,
    );
    const update = await decodeTermsUpdate(encoded, CLI_TERMS_UPDATE_SECRET);

    const applied = await applyManagedTermsUpdate(
      record.id,
      await readManagedTermsUpdate(record, encoded),
    );
    expect(applied.exchangeFile.linkageTerms).toEqual(
      deriveAcceptedLinkageTerms(
        update.linkageTerms,
        "Agency B",
        record.exchangeFile.linkageTerms.deduplicate,
      ),
    );
    expect(applied.exchangeFile.expectedPartnerDeduplicate).toBe(
      update.linkageTerms.deduplicate,
    );
  });

  /** An update from Agency A stating `terms`, under the exchange's secret. */
  async function updateStating(terms: LinkageTerms): Promise<string> {
    return encodeTermsUpdate(
      termsUpdateFor(terms, undefined),
      CLI_TERMS_UPDATE_SECRET,
    );
  }

  /** Agency B's stored exchange, with its document's own blocks replaced. */
  async function agencyBRecordHolding(
    own: Pick<ExchangeSpec, "metadata" | "standardization">,
  ): Promise<RunnableManagedExchangeRecord> {
    const agencyB = await agencyBRecord();
    const record = runnableManagedExchangeOrRefuse({
      ...agencyB,
      exchangeFile: { ...agencyB.exchangeFile, ...own },
    });
    storedBytes.set(record.id, JSON.stringify(record));
    return record;
  }

  /** Agency B cleans its own first names before matching on them. */
  const FIRST_NAME_STANDARDIZATION = [
    { output: "first_name", input: "first_name" },
  ];

  test.each<{
    rule: string;
    own: () => Pick<ExchangeSpec, "metadata" | "standardization">;
    partnerTerms: () => LinkageTerms;
    cause: RegExp;
  }>([
    {
      rule: "count-only transmitting a column",
      own: () => ({
        metadata: [
          ...inferMetadata(CLI_TERMS_UPDATE_LINKAGE_COLUMNS, []),
          { name: "county", type: "other", role: "payload", isPayload: true },
        ],
      }),
      partnerTerms: () => ({
        ...OWN_TERMS,
        algorithm: "psi-c",
        linkageKeys: OWN_TERMS.linkageKeys.slice(0, 1),
        output: { expectsOutput: false, shareWithPartner: false },
      }),
      cause: /count-only/,
    },
  ])(
    "refuses at Check an update a run would refuse ($rule), naming the rule, and writes nothing",
    async ({ own, partnerTerms, cause }) => {
      const record = await agencyBRecordHolding(own());
      const before = storedBytes.get(record.id);
      const update = await updateStating(partnerTerms());

      const error: unknown = await readManagedTermsUpdate(record, update).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(ManagedTermsUpdateNotAppliedError);
      const refused = error as ManagedTermsUpdateNotAppliedError;
      expect(refused.refusal).toBe("not-runnable");
      expect(refused.cause).toBeInstanceOf(UsageError);
      const rule = (refused.cause as UsageError).message;
      expect(rule).toMatch(cause);
      expect(termsUpdateNotAppliedText(error)).toBe(
        `${TERMS_UPDATE_NOT_APPLIED_TEXT["not-runnable"]} The rule the terms ` +
          `break: ${rule}`,
      );
      expect(
        await refusalOf(
          applyManagedTermsUpdate(record.id, unreadUpdate(update)),
        ),
      ).toBe("not-runnable");
      expect(storedBytes.get(record.id)).toBe(before);
    },
  );

  test("refuses at Check and at Accept an update whose element transform does not compile, naming the rule, and writes nothing", async () => {
    const record = await agencyBRecord();
    const before = storedBytes.get(record.id);
    const [first, ...rest] = OWN_TERMS.linkageKeys;
    const [element, ...others] = first.elements;
    const update = await updateStating({
      ...OWN_TERMS,
      linkageKeys: [
        {
          ...first,
          elements: [
            { ...element, transform: [{ function: "pad_left", params: {} }] },
            ...others,
          ],
        },
        ...rest,
      ],
    });

    const error: unknown = await readManagedTermsUpdate(record, update).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ManagedTermsUpdateNotAppliedError);
    const refused = error as ManagedTermsUpdateNotAppliedError;
    expect(refused.refusal).toBe("not-runnable");
    expect(refused.cause).toBeInstanceOf(UsageError);
    const rule = (refused.cause as UsageError).message;
    expect(rule).toMatch(/pad_left/);
    expect(termsUpdateNotAppliedText(error)).toBe(
      `${TERMS_UPDATE_NOT_APPLIED_TEXT["not-runnable"]} The rule the terms ` +
        `break: ${rule}`,
    );
    expect(
      await refusalOf(applyManagedTermsUpdate(record.id, unreadUpdate(update))),
    ).toBe("not-runnable");
    expect(storedBytes.get(record.id)).toBe(before);
  });

  test("applies an update a run holding this party's own standardization accepts", async () => {
    const record = await agencyBRecordHolding({
      standardization: FIRST_NAME_STANDARDIZATION,
    });
    const applied = await applyManagedTermsUpdate(
      record.id,
      await readManagedTermsUpdate(record, CLI_TERMS_UPDATE),
    );
    expect(storedRecord(record.id)).toEqual(applied);
    expect(applied.exchangeFile.standardization).toEqual(
      FIRST_NAME_STANDARDIZATION,
    );
    expect(applied.exchangeFile.linkageTerms.identity).toBe("Agency B");
  });

  /** Agency B's stored exchange, its result file naming the matched key. */
  async function agencyBRecordNamingTheKey(): Promise<RunnableManagedExchangeRecord> {
    const agencyB = await agencyBRecord();
    const record = runnableManagedExchangeOrRefuse({
      ...agencyB,
      exchangeFile: { ...agencyB.exchangeFile, includeMatchingKey: true },
    });
    storedBytes.set(record.id, JSON.stringify(record));
    return record;
  }

  test("applies single-pass terms to an exchange naming the matched key, turns the key off, and says so", async () => {
    const record = await agencyBRecordNamingTheKey();
    const update = await updateStating({
      ...OWN_TERMS,
      linkageStrategy: "single-pass",
    });

    const reading = await readManagedTermsUpdate(record, update);
    expect(reading.matchingKeyTurnedOff).toBe("single-pass");
    expect(termsLead("update", true, reading.matchingKeyTurnedOff)).toBe(
      `${termsLead("update", true)} ` +
        "This change also turns off the setting to show which matching key " +
        "made each match, because the new terms try all keys " +
        "at once, where the party that sends its records first is " +
        "not told which key matched.",
    );

    const applied = await applyManagedTermsUpdate(record.id, reading);
    expect(applied.exchangeFile.linkageTerms.linkageStrategy).toBe(
      "single-pass",
    );
    expect(storedRecord(record.id).exchangeFile).not.toHaveProperty(
      "includeMatchingKey",
    );
    expect(termsUpdateAppliedText(reading)).toBe(
      `${TERMS_UPDATE_APPLIED_TEXT} The setting to show which matching key ` +
        "made each match was turned off, because the new terms try " +
        "all keys at once, where the party that sends its " +
        "records first is not told which key matched.",
    );
  });

  test("keeps the matched key on terms that still admit it", async () => {
    const record = await agencyBRecordNamingTheKey();

    const reading = await readManagedTermsUpdate(record, CLI_TERMS_UPDATE);
    expect(reading).not.toHaveProperty("matchingKeyTurnedOff");
    expect(termsUpdateAppliedText(reading)).toBe(TERMS_UPDATE_APPLIED_TEXT);

    await applyManagedTermsUpdate(record.id, reading);
    expect(storedRecord(record.id).exchangeFile.includeMatchingKey).toBe(true);
  });

  test("refuses as changed where the matched key was turned on after the update was read", async () => {
    const record = await agencyBRecord();
    const reading = await readManagedTermsUpdate(
      record,
      await updateStating({ ...OWN_TERMS, linkageStrategy: "single-pass" }),
    );
    expect(reading).not.toHaveProperty("matchingKeyTurnedOff");
    storedBytes.set(
      record.id,
      JSON.stringify({
        ...record,
        exchangeFile: { ...record.exchangeFile, includeMatchingKey: true },
      }),
    );
    expect(await refusalOf(applyManagedTermsUpdate(record.id, reading))).toBe(
      "changed",
    );
  });

  test("refuses as not applicable where the record cannot hold the terms", async () => {
    const record = await agencyBRecord();
    vi.mocked(applyManagedExchangeTermsChange).mockImplementationOnce(() => {
      throw new ZodError([]);
    });
    expect(
      await refusalOf(readManagedTermsUpdate(record, CLI_TERMS_UPDATE)),
    ).toBe("not-applicable");
  });

  test("passes an unexpected error from the apply write through", async () => {
    const record = await agencyBRecord();
    const defect = new TypeError("a defect in the apply write");
    vi.mocked(applyManagedExchangeTermsChange).mockImplementationOnce(() => {
      throw defect;
    });
    await expect(readManagedTermsUpdate(record, CLI_TERMS_UPDATE)).rejects.toBe(
      defect,
    );
  });

  const tampered = `${CLI_TERMS_UPDATE.slice(0, -2)}${
    CLI_TERMS_UPDATE.endsWith("AA") ? "BB" : "AA"
  }`;

  test.each([
    ["format", "not a terms update"],
    ["format", CLI_TERMS_UPDATE.slice(0, 200)],
    ["authentication", tampered],
  ])(
    "refuses a malformed update (%s) and leaves the record byte-identical",
    async (refusal, pasted) => {
      const record = await agencyBRecord();
      const before = storedBytes.get(record.id);
      expect(await refusalOf(readManagedTermsUpdate(record, pasted))).toBe(
        refusal,
      );
      expect(
        await refusalOf(
          applyManagedTermsUpdate(record.id, unreadUpdate(pasted)),
        ),
      ).toBe(refusal);
      expect(storedBytes.get(record.id)).toBe(before);
    },
  );

  test("a malformed update asks for the whole update again", async () => {
    const record = await agencyBRecord();
    const error: unknown = await readManagedTermsUpdate(
      record,
      "not a terms update",
    ).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(termsUpdateNotAppliedText(error)).toBe(
      TERMS_UPDATE_NOT_APPLIED_TEXT.format,
    );
  });

  test("an update a newer Alcove made says so and gives the update remedy, and writes nothing", async () => {
    const record = await agencyBRecord();
    const before = storedBytes.get(record.id);
    const identityAtVersion3: FormatVersionPolicy = {
      current: 3,
      features: [
        {
          path: ["linkageTerms", "identity"],
          name: "linkageTerms.identity",
          version: 3,
          oldDefault: "an identity no update states",
        },
      ],
    };
    const update = await encodeTermsUpdate(
      termsUpdateFor(OWN_TERMS, undefined),
      CLI_TERMS_UPDATE_SECRET,
      identityAtVersion3,
    );

    const error: unknown = await readManagedTermsUpdate(record, update).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ManagedTermsUpdateNotAppliedError);
    expect((error as ManagedTermsUpdateNotAppliedError).refusal).toBe("format");
    expect(termsUpdateNotAppliedText(error)).toBe(NEWER_TERMS_UPDATE_TEXT);
    expect(NEWER_TERMS_UPDATE_TEXT).toMatch(/newer version of Alcove/);
    expect(NEWER_TERMS_UPDATE_TEXT).toContain(TERMS_UPDATE_NEWER_REMEDY);
    expect(storedBytes.get(record.id)).toBe(before);
  });

  test("refuses an update for a different exchange and leaves the record byte-identical", async () => {
    const record = await agencyBRecord(generateSharedSecret());
    const before = storedBytes.get(record.id);
    expect(
      await refusalOf(readManagedTermsUpdate(record, CLI_TERMS_UPDATE)),
    ).toBe("partnership");
    expect(
      await refusalOf(
        applyManagedTermsUpdate(record.id, unreadUpdate(CLI_TERMS_UPDATE)),
      ),
    ).toBe("partnership");
    expect(storedBytes.get(record.id)).toBe(before);
  });

  test("refuses an update made from this exchange's own terms", async () => {
    const own = runnableManagedExchangeOrRefuse(
      changeSentColumns(inviterRecord(OWN_TERMS), { county: true }),
    );
    storedBytes.set(own.id, JSON.stringify(own));
    const before = storedBytes.get(own.id);
    expect(
      await refusalOf(
        readManagedTermsUpdate(own, await makeManagedTermsUpdate(own)),
      ),
    ).toBe("own-terms");
    expect(
      await refusalOf(
        applyManagedTermsUpdate(own.id, unreadUpdate(CLI_TERMS_UPDATE)),
      ),
    ).toBe("own-terms");
    expect(storedBytes.get(own.id)).toBe(before);
  });

  test("refuses under a lapsed secret", async () => {
    const record = await agencyBRecord(CLI_TERMS_UPDATE_SECRET, {
      expires: "2000-01-01T00:00:00.000Z",
    });
    const before = storedBytes.get(record.id);
    expect(
      await refusalOf(readManagedTermsUpdate(record, CLI_TERMS_UPDATE)),
    ).toBe("lapsed");
    expect(
      await refusalOf(
        applyManagedTermsUpdate(record.id, unreadUpdate(CLI_TERMS_UPDATE)),
      ),
    ).toBe("lapsed");
    expect(storedBytes.get(record.id)).toBe(before);
  });

  test("reads and applies while a run holds the lock", async () => {
    const record = await agencyBRecord();
    await navigator.locks.request(
      managedExchangeLockName(record.id),
      async () => {
        const reading = await readManagedTermsUpdate(record, CLI_TERMS_UPDATE);
        const applied = await applyManagedTermsUpdate(record.id, reading);
        expect(storedRecord(record.id)).toEqual(applied);
        expect(
          applied.exchangeFile.linkageTerms.payload?.receive?.map(
            ({ name }) => name,
          ),
        ).toEqual(["notes", "county"]);
      },
    );
  });

  test("refuses as partnership, writing nothing, where a rotation lands between the apply's read and its write", async () => {
    const record = await agencyBRecord();
    const reading = await readManagedTermsUpdate(record, CLI_TERMS_UPDATE);
    let rotated: string | undefined;
    afterNextRead.write = () => {
      const next = {
        ...storedRecord(record.id),
        sharedSecret: generateSharedSecret(),
      };
      storedBytes.set(record.id, JSON.stringify(next));
      rotated = storedBytes.get(record.id);
    };
    expect(await refusalOf(applyManagedTermsUpdate(record.id, reading))).toBe(
      "partnership",
    );
    expect(rotated).toBeDefined();
    expect(storedBytes.get(record.id)).toBe(rotated);
    expect(clearManagedExchangeTermsProposal).not.toHaveBeenCalledWith(
      record.id,
    );
  });

  /** The partner's terms with a phone number added, and a key on it. */
  const termsAddingPhone = (): LinkageTerms => ({
    ...OWN_TERMS,
    linkageFields: [
      ...OWN_TERMS.linkageFields,
      { name: "phone_number", type: "phone_number" },
    ],
    linkageKeys: [
      ...OWN_TERMS.linkageKeys,
      { name: "phone", elements: [{ field: "phone_number" }] },
    ],
  });

  const inputFile = (...columns: Array<string>): ManagedInputSource => ({
    kind: "file",
    file: new File([`${columns.join(",")}\n`], "input.csv"),
  });

  async function decidedOver(
    record: RunnableManagedExchangeRecord,
    reading: ManagedTermsUpdateReading,
    source: ManagedInputSource,
  ) {
    return decideManagedTermsChange(
      record,
      reading.decision.write,
      await readManagedInputHeader(source, record.exchangeFile),
    );
  }

  const WITH_PHONE = [...CLI_TERMS_UPDATE_LINKAGE_COLUMNS, "phone_number"];

  /** Agency B's exchange, whose own columns hold a phone number and which
   * states its cleaning. */
  async function recordWithPhone(): Promise<RunnableManagedExchangeRecord> {
    const { exchangeFile } = await agencyBRecord();
    const metadata = inferMetadata(WITH_PHONE, []);
    return agencyBRecord(CLI_TERMS_UPDATE_SECRET, {
      exchangeFile: {
        ...exchangeFile,
        metadata,
        standardization: getDefaultStandardization(
          metadata,
          exchangeFile.linkageTerms,
        ),
      },
    });
  }

  test("refuses an update that adds a field the file has no column for, and the exchange still runs on its old terms", async () => {
    const columns = CLI_TERMS_UPDATE_LINKAGE_COLUMNS;
    const record = await agencyBRecord();
    const before = storedBytes.get(record.id);
    const reading = await readManagedTermsUpdate(
      record,
      await updateStating(termsAddingPhone()),
    );
    const source = inputFile(...columns);
    for (const decision of [
      reading.decision,
      await decidedOver(record, reading, source),
    ])
      expect(
        await refusalOf(
          applyManagedTermsUpdate(record.id, reading, decision, source),
        ),
      ).toBe("columns");
    expect(storedBytes.get(record.id)).toBe(before);
    expect(clearManagedExchangeTermsProposal).not.toHaveBeenCalled();
    expect(
      assessManagedInputColumns(storedRecord(record.id).exchangeFile, columns),
    ).toBeUndefined();
  });

  test("applies an update that adds a field the file has a column for by its name, and stores that column", async () => {
    const record = await agencyBRecord();
    const reading = await readManagedTermsUpdate(
      record,
      await updateStating(termsAddingPhone()),
    );
    const source = inputFile(...WITH_PHONE);
    await applyManagedTermsUpdate(
      record.id,
      reading,
      await decidedOver(record, reading, source),
      source,
    );
    expect(
      storedRecord(record.id).exchangeFile.metadata?.filter(
        ({ role }) => role === "linkage",
      ),
    ).toEqual(inferMetadata(WITH_PHONE, []));
  });

  test("applies an update that adds a field the exchange has a column for, cleaned, and the next run's file check passes", async () => {
    const record = await recordWithPhone();
    const reading = await readManagedTermsUpdate(
      record,
      await updateStating(termsAddingPhone()),
    );
    const source = inputFile(...WITH_PHONE);
    const decision = await decidedOver(record, reading, source);
    const applied = await applyManagedTermsUpdate(
      record.id,
      reading,
      decision,
      source,
    );
    expect(storedRecord(record.id)).toEqual(applied);
    expect(applied.exchangeFile.metadata).toEqual(record.exchangeFile.metadata);
    expect(applied.exchangeFile.standardization).toContainEqual(
      expect.objectContaining({
        output: "phone_number",
        input: "phone_number",
        steps: expect.any(Array),
      }),
    );
    expect(
      assessManagedInputColumns(applied.exchangeFile, WITH_PHONE),
    ).toBeUndefined();
  });

  test("refuses where the input file changed or cannot be read at Accept, and writes nothing", async () => {
    const record = await recordWithPhone();
    const before = storedBytes.get(record.id);
    const reading = await readManagedTermsUpdate(
      record,
      await updateStating(termsAddingPhone()),
    );
    const decision = await decidedOver(
      record,
      reading,
      inputFile(...WITH_PHONE),
    );
    expect(decision.acceptable).toBe(true);
    const unreadable = new File(["x"], "input.csv");
    vi.spyOn(unreadable, "slice").mockImplementation(() => {
      throw new Error("disk gone");
    });
    for (const source of [
      inputFile(...CLI_TERMS_UPDATE_LINKAGE_COLUMNS),
      inputFile(...WITH_PHONE, "extra"),
      { kind: "file", file: unreadable } as const,
      undefined,
    ])
      expect(
        await refusalOf(
          applyManagedTermsUpdate(record.id, reading, decision, source),
        ),
      ).toBe("input-changed");
    expect(storedBytes.get(record.id)).toBe(before);
  });

  test("refuses as changed where this party's own columns changed after the review", async () => {
    const record = await agencyBRecord();
    const reading = await readManagedTermsUpdate(record, CLI_TERMS_UPDATE);
    storedBytes.set(
      record.id,
      JSON.stringify({
        ...record,
        exchangeFile: {
          ...record.exchangeFile,
          standardization: FIRST_NAME_STANDARDIZATION,
        },
      }),
    );
    const before = storedBytes.get(record.id);
    expect(await refusalOf(applyManagedTermsUpdate(record.id, reading))).toBe(
      "changed",
    );
    expect(storedBytes.get(record.id)).toBe(before);
  });

  test("refuses where the stored exchange changed after the update was read", async () => {
    const record = await agencyBRecord();
    const reading = await readManagedTermsUpdate(record, CLI_TERMS_UPDATE);
    const changed = applyManagedExchangeTermsChange(record, {
      scope: "apply",
      partnerTerms: reading.partnerTerms,
    });
    storedBytes.set(record.id, JSON.stringify(changed));
    const before = storedBytes.get(record.id);
    expect(await refusalOf(applyManagedTermsUpdate(record.id, reading))).toBe(
      "changed",
    );
    expect(storedBytes.get(record.id)).toBe(before);
  });
});
