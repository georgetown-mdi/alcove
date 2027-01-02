import {
  EXCHANGE_RECORD_VERSION,
  buildExchangeRecord,
  exchangeRecordWithoutTerms,
  parseExchangeRecord,
  parseVerificationKeys,
} from "@alcove/records/exchangeRecord";
import { verificationTerms } from "@alcove/records/verificationTerms";
import { verifyExchangeRecord } from "@alcove/records/recordVerification";

import type {
  BuiltExchangeRecord,
  CommittedPayload,
  ExchangeRecord,
  ExchangeRecordWithoutTerms,
  ReadExchangeRecord,
} from "@alcove/records/exchangeRecord";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { RecordVerificationReport } from "@alcove/records/recordVerification";

/**
 * Real exchange records for the accounting-of-disclosures suites, built through
 * @alcove/records's own {@link buildExchangeRecord} rather than hand-written object literals.
 * The accounting's contract is that every fact it shows is a field of the record
 * the run produced, so a fixture that invented the record could not test it: a
 * field `@alcove/records` stops deriving would keep passing against a literal.
 *
 * Shared by the Node unit suites and the browser suite, which need the same
 * records.
 */

/**
 * The exchange-record version `offset` ordinals from this build's -- a later
 * format at `1`, an earlier one at `-1` -- derived from `@alcove/records`'s own
 * constant so a fixture stays relative to wherever the literal stands rather
 * than pinning a version that stops being the neighbour when that moves.
 *
 * Throws when the constant holds no ordinal to count from. The split that tells
 * a stranded accounting from a stale page reads that same shape, so a fixture
 * quietly falling back to some other literal would leave the suites driving
 * neither direction.
 */
export function neighbouringRecordVersion(offset: number): string {
  const match = /^(.+)\/v(\d+)$/.exec(EXCHANGE_RECORD_VERSION);
  if (match === null)
    throw new Error(
      `EXCHANGE_RECORD_VERSION "${EXCHANGE_RECORD_VERSION}" carries no ordinal, so it has no neighbouring version`,
    );
  return `${match[1]}/v${Number(match[2]) + offset}`;
}

/** An exchange-record version no migration step leads from, so an entry at it is
 * refused. */
export const UNMIGRATED_RECORD_VERSION = "alcove-exchange-record/v0";

/** `record` as the accounting stores it: without its agreed terms. */
export const storedEntry = (
  record: ExchangeRecord,
): ExchangeRecordWithoutTerms => exchangeRecordWithoutTerms(record);

/** `record` as a read of the accounting gives it back. */
export const readEntry = (record: ExchangeRecord): ReadExchangeRecord =>
  parseExchangeRecord(storedEntry(record));

/** `record` as stored with partner's terms this build's terms schema refuses. */
export const withUnreadPartnerTerms = (record: ExchangeRecord): unknown => ({
  ...record,
  agreedTerms: {
    ...record.agreedTerms,
    partnerTerms: { ...record.agreedTerms?.partnerTerms, laterMember: "x" },
  },
});

/** The linkage terms both sides of the fixture exchange agree, holding the
 * governance fields an accounting reads: the agreement and its purpose, the
 * linkage fields the keys reference, and the payload data dictionary that
 * describes a disclosed column. */
const LOCAL_TERMS: LinkageTerms = {
  version: "1.0.0",
  identity: "County Health Dept",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  legalAgreement: {
    reference: "MOU-2025-0042",
    purpose: "Evaluate shared program enrollment",
    expirationDate: "2027-01-01",
  },
  linkageFields: [
    { name: "last_name", type: "last_name" },
    { name: "date_of_birth", type: "date_of_birth" },
  ],
  linkageKeys: [
    {
      name: "NAME_DOB",
      elements: [{ field: "last_name" }, { field: "date_of_birth" }],
    },
  ],
  payload: {
    send: [{ name: "dose", description: "Administered dose" }],
    receive: [{ name: "clinic" }],
  },
};

/** The payload this party committed as sent, and the one it committed as received:
 * the columns the accounting reports as the categories disclosed each way. */
const LOCAL_PAYLOAD_SENT: CommittedPayload = {
  columns: ["dose"],
  rows: [["10mg"]],
};
const PARTNER_PAYLOAD_RECEIVED: CommittedPayload = {
  columns: ["clinic"],
  rows: [["north"]],
};

/** How a fixture record differs from the standing one. */
export interface DisclosureRecordOverrides {
  /** The partner's self-asserted identity, as the record states it -- the hook a
   * suite uses to plant partner-controlled text -- or `null` for a partner that
   * supplied no name, whose record field is absent. Text the terms refuse stands
   * in the record's own field alone ({@link planted}). */
  partnerIdentity?: string | null;
  /** The agreement reference and purpose, or `null` for terms that name no
   * agreement at all. */
  legalAgreement?: LinkageTerms["legalAgreement"] | null;
  /** This party's contributed row count. */
  recordsExposed?: number;
  /** The intersection size, or `null` for the single-output case the record omits
   * it in. */
  resultSize?: number | null;
  /** The run instant, which is the entry's identity. */
  createdAt?: string;
  /** The self-facing retention/disposition pointer. */
  retentionDisposition?: string;
  /** The matching algorithm, so a suite can build a count-only disclosure. */
  algorithm?: LinkageTerms["algorithm"];
  /** The one column name the partner committed as received, as it reaches the
   * record byte-exactly -- the hook a suite uses to plant partner-controlled text
   * in a payload column name rather than in an identity. */
  partnerPayloadColumn?: string;
  /** How far the run got. Defaults to the completed run every other fixture
   * field describes; a suite asks for the record a terminated swap leaves. */
  outcome?: ExchangeRecord["outcome"];
  /** Whether the run observed that the partner's certificate is not the pinned
   * identity. Defaults to the false every run but the refused one records. */
  certificateMismatchObserved?: boolean;
}

/** The partner's terms: the local ones relabelled, or -- for an explicit `null`
 * -- holding no identity key at all, the shape a partner that supplied no name
 * sends. Built by omission rather than by an explicit undefined, which the
 * canonical encoding the record hashes its terms through rejects. */
function partnerTermsFor(
  localTerms: LinkageTerms,
  {
    partnerIdentity,
    partnerPayloadColumn = PARTNER_PAYLOAD_RECEIVED.columns[0],
  }: DisclosureRecordOverrides,
): LinkageTerms {
  const { identity: _local, payload, ...shared } = localTerms;
  const unnamed: LinkageTerms = {
    ...shared,
    ...(payload !== undefined && {
      payload: { send: [{ name: allowedText(partnerPayloadColumn) }] },
    }),
  };
  if (partnerIdentity === null) return unnamed;
  return {
    ...unnamed,
    identity: allowedText(partnerIdentity ?? "Riverbend Schools"),
  };
}

/** What stands in the terms for text they refuse. */
const REFUSED_TEXT = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu;
const allowedText = (text: string): string => text.replace(REFUSED_TEXT, "?");

/** `record` with each planted text in the record's own fields, whose reader
 * admits what the terms refuse. */
function planted(
  record: ExchangeRecord,
  { partnerIdentity, legalAgreement }: DisclosureRecordOverrides,
): ExchangeRecord {
  return {
    ...record,
    ...(typeof partnerIdentity === "string" && { partnerIdentity }),
    ...(legalAgreement !== undefined &&
      legalAgreement !== null &&
      record.governance.legalAgreement !== undefined && {
        governance: {
          ...record.governance,
          legalAgreement: {
            ...record.governance.legalAgreement,
            reference: legalAgreement.reference,
            ...(legalAgreement.purpose !== undefined && {
              purpose: legalAgreement.purpose,
            }),
          },
        },
      }),
  };
}

/** Build one run's self-attested exchange record. */
export async function disclosureRecord(
  overrides: DisclosureRecordOverrides = {},
): Promise<ExchangeRecord> {
  return (await builtDisclosure(overrides)).record;
}

/** One matched pair: this party's row 0 to the partner's row 0. */
const ASSOCIATION_TABLE: [Array<number>, Array<number>] = [[0], [0]];

/** Verify a record {@link builtDisclosure} built from the saved text of the
 * record and its keys and no other file, against the rows it committed to. */
export async function verifiedFromSavedFiles(
  recordText: string,
  keysText: string,
): Promise<RecordVerificationReport> {
  const record = parseExchangeRecord(JSON.parse(recordText));
  return verifyExchangeRecord(
    record,
    parseVerificationKeys(JSON.parse(keysText)),
    {
      data: {
        localPayloadSent: LOCAL_PAYLOAD_SENT,
        partnerPayloadReceived: PARTNER_PAYLOAD_RECEIVED,
        associationTable: ASSOCIATION_TABLE,
      },
      ...(await verificationTerms({ record })),
    },
  );
}

/** Build one run's record with its verification keys, as the run that built it
 * holds them. */
export async function builtDisclosure(
  overrides: DisclosureRecordOverrides = {},
): Promise<BuiltExchangeRecord> {
  const stated =
    overrides.legalAgreement === null
      ? undefined
      : (overrides.legalAgreement ?? LOCAL_TERMS.legalAgreement);
  const agreement = stated && {
    ...stated,
    reference: allowedText(stated.reference),
    ...(stated.purpose !== undefined && {
      purpose: allowedText(stated.purpose),
    }),
  };
  // The agreement key is omitted rather than set to undefined: the canonical
  // encoding the record hashes its terms through rejects an explicit undefined.
  // A count-only exchange declares no payload.
  const { legalAgreement: _declared, payload, ...bareTerms } = LOCAL_TERMS;
  const algorithm = overrides.algorithm ?? LOCAL_TERMS.algorithm;
  const localTerms: LinkageTerms = {
    ...bareTerms,
    algorithm,
    ...(algorithm === "psi" ? { payload } : {}),
    ...(agreement !== undefined ? { legalAgreement: agreement } : {}),
  };
  const built = await buildExchangeRecord({
    localTerms,
    contributedLinkageFields: localTerms.linkageFields.map(
      (field) => field.name,
    ),
    outcome: overrides.outcome ?? "completed",
    certificateMismatchObserved: overrides.certificateMismatchObserved ?? false,
    partnerTerms: partnerTermsFor(localTerms, overrides),
    recordsExposed: overrides.recordsExposed ?? 2,
    ...(overrides.resultSize === null
      ? {}
      : { resultSize: overrides.resultSize ?? 1 }),
    ...(overrides.retentionDisposition !== undefined
      ? { retentionDisposition: overrides.retentionDisposition }
      : {}),
    localPayloadSent: LOCAL_PAYLOAD_SENT,
    partnerPayloadReceived:
      overrides.partnerPayloadColumn === undefined
        ? PARTNER_PAYLOAD_RECEIVED
        : { columns: [overrides.partnerPayloadColumn], rows: [["north"]] },
    associationTable: ASSOCIATION_TABLE,
    createdAt: overrides.createdAt ?? "2026-07-01T09:00:00.000Z",
  });
  return { ...built, record: planted(built.record, overrides) };
}
