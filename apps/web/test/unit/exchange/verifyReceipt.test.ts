import { describe, expect, test } from "vitest";

import {
  DEFAULT_MAX_DISPLAY_LENGTH,
  DISPLAY_TRUNCATION_MARKER,
  firstPartyNote,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  EXCHANGE_RECORD_VERSION,
  buildExchangeRecord,
  serializeExchangeRecord,
  serializeVerificationKeys,
} from "@alcove/core/records/exchangeRecord";
import {
  SIGNED_RECEIPT_VERSION,
  serializeDualSignedRecord,
  signReceiptContent,
} from "@alcove/core/records/signedReceipt";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  serializeCertificate,
  serializeSigningIdentity,
  signingKeyHandleFromIdentity,
} from "@alcove/core/records/signingIdentity";
import {
  deriveOurIdColumn,
  reconstructCommittedData,
  reproductionMismatchCauses,
  toRetainedResult,
  verifyExchangeRecord,
} from "@alcove/core/records/recordVerification";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  OWN_CERTIFICATE_HINT,
  SAVED_EXCHANGE_UNREADABLE_MESSAGE,
  parseCertificateDocument,
  parseKeysDocument,
  parseRecordDocument,
  parseSignedRecordDocument,
  partnerAnchorSource,
  pinnedFingerprintProblem,
  readSavedExchangeForVerify,
  receiptTermsCauses,
  savedExchangePartnerValues,
  signedVerdictViewModel,
  unreadableFileMessage,
  verdictViewModel,
  verifySignedRecord,
} from "@exchange/verifyReceiptModel";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import { applyManagedExchangeReplacedFingerprintRemoval } from "@psi/managed/managedRecordPartnerCertificate";

import type {
  CommittedPayload,
  ExchangeRecord,
  VerificationKeys,
} from "@alcove/core/records/exchangeRecord";
import type {
  DualSignedRecord,
  ReceiptContent,
} from "@alcove/core/records/signedReceipt";
import type {
  DualSignedRecordVerificationReport,
  SignedReceiptPartyReport,
} from "@alcove/core/records/signedReceiptVerification";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { RecordVerificationReport } from "@alcove/core/records/recordVerification";
import type { SigningIdentity } from "@alcove/core/records/signingIdentity";

import type { AssociationTable } from "@alcove/core/psi/associationTable";
import type { CanonicalValue } from "@alcove/document-schema/canonical";

type ExchangeRecordInputs = Parameters<typeof buildExchangeRecord>[0];

// A small exchange keyed on an identifier column: two parties, one shared
// payload column each way, and an association table. The re-supply files below
// reproduce exactly these committed bytes.
/** Each fixture party's own name, held apart from the terms: `identity` is
 * optional there, so reading it back would type as possibly absent where these
 * bind a certificate to a party this suite knows is named. */
const LOCAL_IDENTITY = "Party A";
const PARTNER_IDENTITY = "Party B";

const LOCAL_TERMS: LinkageTerms = {
  version: "1.0.0",
  identity: LOCAL_IDENTITY,
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};
const PARTNER_TERMS: LinkageTerms = {
  ...LOCAL_TERMS,
  identity: PARTNER_IDENTITY,
};

const localPayloadSent: CommittedPayload = {
  columns: ["dose"],
  rows: [["10mg"], ["20mg"]],
};
const partnerPayloadReceived: CommittedPayload = {
  columns: ["clinic"],
  rows: [["north"], ["south"]],
};
// This party matched its rows 0 and 1 to the partner's rows 1 and 0.
const associationTable: AssociationTable = [
  [0, 1],
  [1, 0],
];

// The run binder the record fixture and the signed receipt fixture below both
// hold, so the two artifacts pair as one run. One constant, so a fixture cannot
// drift into an accidental cross-run pair.
const RECEIPT_BINDER = "YmluZGVy";

const baseInputs: ExchangeRecordInputs = {
  outcome: "completed",
  certificateMismatchObserved: false,
  localTerms: LOCAL_TERMS,
  partnerTerms: PARTNER_TERMS,
  contributedLinkageFields: ["ssn"],
  recordsExposed: 2,
  localPayloadSent,
  partnerPayloadReceived,
  associationTable,
  createdAt: "2026-01-02T03:04:05.000Z",
  receiptBinder: RECEIPT_BINDER,
};

// The retained input (keyed on `pid`, an identifier column) and result (its
// first column the identifier, then the partner index, then the received payload
// value) whose parsed forms reconstruct the committed data byte-exactly.

async function fixtures(): Promise<{
  record: ExchangeRecord;
  keys: VerificationKeys;
}> {
  return buildExchangeRecord(baseInputs);
}

// Parse a CSV the same way the browser page will: this test does not spin up the
// worker, so it uses core's own header-keyed shape directly.
function parseInputCsv(): Array<Record<string, string>> {
  return [
    { pid: "P0", dose: "10mg" },
    { pid: "P1", dose: "20mg" },
  ];
}
function parseResultCsv(): {
  meta: { fields: Array<string> };
  data: Array<Record<string, string>>;
} {
  return {
    meta: { fields: ["pid", "partner_row", "clinic"] },
    data: [
      { pid: "P0", partner_row: "1", clinic: "south" },
      { pid: "P1", partner_row: "0", clinic: "north" },
    ],
  };
}

function reconstructForFixture(record: ExchangeRecord) {
  const inputRows = parseInputCsv();
  const resultParse = parseResultCsv();
  const result = toRetainedResult(resultParse);
  const ourIdColumn = deriveOurIdColumn(
    result.headers,
    new Set(resultParse.meta.fields.length > 0 ? ["pid", "dose"] : []),
  );
  return reconstructCommittedData({ record, inputRows, result, ourIdColumn });
}

describe("parseRecordDocument", () => {
  test("a valid record parses to the ok outcome", async () => {
    const { record } = await fixtures();
    const parsed = parseRecordDocument(serializeExchangeRecord(record));
    expect(parsed.kind).toBe("ok");
    if (parsed.kind === "ok")
      expect(parsed.record.version).toBe(record.version);
  });

  test("a syntactically broken document is malformed, sanitized", () => {
    const parsed = parseRecordDocument("{ not json");
    expect(parsed.kind).toBe("malformed");
  });

  test("an unrecognized version is its own named outcome", async () => {
    // The version a record written before the run binder holds: refused as its
    // own outcome, naming the version this build recognizes, rather than treated as a
    // record whose absent binder leaves a receipt unpaired.
    const { record } = await fixtures();
    const bumped = JSON.stringify({
      ...record,
      version: "alcove-exchange-record/v0",
    });
    const parsed = parseRecordDocument(bumped);
    expect(parsed.kind).toBe("unrecognized-version");
    if (parsed.kind === "unrecognized-version") {
      expect(parsed.message).toContain("does not recognize");
      expect(parsed.message).toContain(EXCHANGE_RECORD_VERSION);
    }
  });

  test("a right-version wrong-shape document is malformed", async () => {
    const { record } = await fixtures();
    const broken = JSON.stringify({
      version: record.version,
      commitments: "not an object",
    });
    const parsed = parseRecordDocument(broken);
    expect(parsed.kind).toBe("malformed");
  });

  test("an error-bearing malformed input never echoes control bytes", () => {
    // A crafted syntax error holding an ANSI/control sequence must be
    // neutralized at the display boundary, not shown raw.
    const esc = String.fromCharCode(0x1b);
    const bel = String.fromCharCode(0x07);
    const parsed = parseRecordDocument(`{"x": ${esc}[31m${bel}`);
    expect(parsed.kind).toBe("malformed");
    if (parsed.kind === "malformed") {
      expect(parsed.message).not.toContain(esc);
      expect(parsed.message).not.toContain(bel);
    }
  });
});

describe("parseKeysDocument", () => {
  test("a valid keys file parses to the ok outcome", async () => {
    const { keys } = await fixtures();
    const parsed = parseKeysDocument(serializeVerificationKeys(keys));
    expect(parsed.kind).toBe("ok");
  });

  test("an unrecognized keys version is its own named outcome", async () => {
    const { keys } = await fixtures();
    const bumped = JSON.stringify({
      ...keys,
      version: "alcove-exchange-keys/v3",
    });
    const parsed = parseKeysDocument(bumped);
    expect(parsed.kind).toBe("unrecognized-version");
  });

  test("a right-version wrong-shape keys file is malformed", async () => {
    const { keys } = await fixtures();
    const broken = JSON.stringify({ version: keys.version, salts: 5 });
    const parsed = parseKeysDocument(broken);
    expect(parsed.kind).toBe("malformed");
  });
});

describe("verdictViewModel: verified", () => {
  test("a record, keys, data, and both terms verify with the verified headline", async () => {
    const { record, keys } = await fixtures();
    const reconstructed = reconstructForFixture(record);
    const report = await verifyExchangeRecord(record, keys, {
      data: reconstructed.data,
      localTerms: LOCAL_TERMS,
      partnerTerms: PARTNER_TERMS,
    });
    expect(report.outcome).toBe("verified");
    const view = verdictViewModel(report, reconstructed.warnings);
    expect(view.headline.title).toBe("Verified");
    expect(view.headline.tone).toBe("verified");
    expect(view.commitments.every((row) => row.tone === "verified")).toBe(true);
    expect(view.termsHash.status).toBe("Re-derives and matches");
    expect(view.warnings).toEqual([]);
  });
});

describe("verdictViewModel: tampered record (ambiguity)", () => {
  test("an altered commitment fails with the altered-or-wrong-file headline, never tamper alone", async () => {
    const { record, keys } = await fixtures();
    const reconstructed = reconstructForFixture(record);
    // Alter a commitment so it no longer opens against the re-supplied data.
    const original = record.commitments.localPayloadSent;
    const altered = (original[0] === "A" ? "B" : "A") + original.slice(1);
    const tampered: ExchangeRecord = {
      ...record,
      commitments: {
        ...record.commitments,
        localPayloadSent: altered,
      },
    };
    const report = await verifyExchangeRecord(tampered, keys, {
      data: reconstructed.data,
      localTerms: LOCAL_TERMS,
      partnerTerms: PARTNER_TERMS,
    });
    expect(report.outcome).toBe("failed");
    const view = verdictViewModel(report, reconstructed.warnings);
    expect(view.headline.title).toBe("Verification failed");
    // The board criterion: the failed headline states the ambiguity, and never
    // asserts tamper on its own.
    expect(view.headline.detail).toContain("the exchange record was altered");
    expect(view.headline.detail).toContain("is not from this exchange");
    expect(view.headline.detail.toLowerCase()).not.toContain("tampered");
    const sent = view.commitments.find(
      (row) => row.label === "The payload you sent",
    );
    expect(sent?.status).toBe("Does not match");
    expect(sent?.tone).toBe("failed");
  });
});

describe("verdictViewModel: wrong keys (missing salt is distinct from tamper)", () => {
  test("a keys file missing a salt yields incomplete, cannot-be-opened, wrong-or-drifted copy", async () => {
    const { record, keys } = await fixtures();
    const reconstructed = reconstructForFixture(record);
    // Drop the salt for a present commitment: the distinct wrong-keys signal.
    // The association-table salt is optional in the schema, so a keys file
    // missing it still parses (the mandatory salts are schema-required), which
    // is the file-borne form of a drifted keys file.
    const wrongKeys: VerificationKeys = {
      ...keys,
      salts: { ...keys.salts, associationTable: undefined },
    };
    const report = await verifyExchangeRecord(record, wrongKeys, {
      data: reconstructed.data,
      localTerms: LOCAL_TERMS,
      partnerTerms: PARTNER_TERMS,
    });
    // Distinct from failed: nothing mismatched, but a commitment is unopenable.
    expect(report.outcome).toBe("incomplete");
    const view = verdictViewModel(report, reconstructed.warnings);
    expect(view.headline.title).toBe("Incomplete");
    const table = view.commitments.find(
      (row) => row.label === "The matched-pairs table",
    );
    expect(table?.status).toBe("Cannot be opened");
    expect(table?.tone).toBe("incomplete");
    expect(table?.explanation).toContain("the keys file is not this record's");
  });
});

describe("verdictViewModel: no re-supply", () => {
  test("without data or terms, the incomplete with per-row supply-your-files copy", async () => {
    const { record, keys } = await fixtures();
    const report = await verifyExchangeRecord(record, keys, {});
    expect(report.outcome).toBe("incomplete");
    const view = verdictViewModel(report, []);
    expect(view.headline.title).toBe("Incomplete");
    // Every commitment is not-opened, framed as "supply your files", not failure.
    for (const row of view.commitments) {
      expect(row.status).toBe("Not opened");
      expect(row.tone).toBe("incomplete");
      expect(row.explanation).toContain(
        "Supply the input and result files you kept",
      );
    }
    expect(view.termsHash.status).toBe("Not checked");
    expect(view.termsHash.explanation).toContain(
      "Load the agreed-terms file from this exchange, your copy or your " +
        "partner's",
    );
    // The unsigned-record caveat is always stated.
    expect(view.signatureNote).toContain(
      "Your partner's signatures are not checked",
    );
  });

  test("with no receipt loaded, the not-checked terms row names the command that reads one", async () => {
    const { record, keys } = await fixtures();
    const report = await verifyExchangeRecord(record, keys, {});
    const view = verdictViewModel(report, [], false, false);
    expect(view.termsHash.explanation).toContain(
      "With neither copy, if the exchange signed a receipt, alcove record " +
        "verify can check it from the signed receipt (--signed-record) and " +
        "your configuration (--config-file)",
    );
  });

  test("with a receipt whose carried terms were set aside, the row names the cause", async () => {
    const { record, keys } = await fixtures();
    const report = await verifyExchangeRecord(record, keys, {});
    const view = verdictViewModel(report, [], false, false, true);
    expect(view.termsHash.explanation).toBe(
      "The copy of your partner's terms in the signed receipt you loaded " +
        "could not be read, so it was not used. Load the agreed-terms file " +
        "from this exchange, your copy or your partner's, to check the " +
        "agreed-terms hash.",
    );
  });

  test("with a receipt whose terms were stripped, the row says so", async () => {
    // The reader supplied the only file that could hold the partner's half and it
    // holds none, so pointing them back at it would send them nowhere.
    const { record, keys } = await fixtures();
    const report = await verifyExchangeRecord(record, keys, {});
    const view = verdictViewModel(report, [], false, true);
    expect(view.termsHash.explanation).toContain(
      "holds no copy of your partner's linkage terms",
    );
  });

  describe("the receipt cause beside the partner's terms", () => {
    async function receiptWithUnreadableTerms() {
      const { record, keys } = await fixtures();
      const { signed } = await signedFixture(record);
      const document = {
        ...JSON.parse(serializeDualSignedRecord(signed)),
        partnerTerms: { ...signed.partnerTerms, linkageFields: [] },
      };
      const parsed = parseSignedRecordDocument(JSON.stringify(document));
      if (parsed.kind !== "ok") throw new Error("the receipt did not parse");
      const report = await verifyExchangeRecord(record, keys, {});
      return { parsed, report, signed };
    }

    test("is named while the hash is not checked", async () => {
      const { parsed, report } = await receiptWithUnreadableTerms();
      const causes = receiptTermsCauses(parsed);
      const view = verdictViewModel(
        report,
        [],
        true,
        causes.receiptHoldsNoPartnerTerms,
        causes.receiptTermsSetAside,
      );
      expect(view.termsHash.explanation).toContain(
        "could not be read, so it was not used",
      );
    });

    test("is not named once the hash is checked", async () => {
      const { record, keys } = await fixtures();
      const { parsed, signed } = await receiptWithUnreadableTerms();
      const report = await verifyExchangeRecord(record, keys, {
        localTerms: LOCAL_TERMS,
        partnerTerms: PARTNER_TERMS,
      });
      for (const receipt of [
        parsed,
        { record: { ...signed, partnerTerms: undefined } },
      ]) {
        const causes = receiptTermsCauses(receipt);
        const view = verdictViewModel(
          report,
          [],
          true,
          causes.receiptHoldsNoPartnerTerms,
          causes.receiptTermsSetAside,
        );
        expect(view.termsHash.tone).toBe("verified");
        expect(view.termsHash.explanation).toBeUndefined();
      }
    });
  });
});

// Copy longer than the per-value cap whose last sentence is the one an operator
// acts on, so a cut is visible in what it loses rather than in a length alone.
const LONG_SENTENCES = "the same sentence again. ".repeat(12);

// A received payload holding an empty cell: the shape reproductionMismatchCauses
// raises its note on, since the result writes a committed null and a committed
// empty string alike.
const EMPTY_CELL_PAYLOAD = {
  columns: ["value"],
  rows: [[""]],
} as unknown as CanonicalValue;

// The notes beside the verdict are Alcove's own sentences, and the operator
// acts on the second half of one -- what to set, what to re-supply. The
// per-value cap is sized for a single untrusted fragment, so the note slot is
// exempt from it while anything a supplied file chose keeps it.
describe("verdictViewModel: what the note slot caps", () => {
  test("a reconstruction warning's column name reaches the page escaped", async () => {
    const { record, keys } = await fixtures();
    const esc = String.fromCharCode(0x1b);
    const report = await verifyExchangeRecord(record, keys, {});
    const view = verdictViewModel(report, [
      firstPartyNote(
        `the identifier column "a${sanitizeForDisplay(`${esc}[31m`)}" has ` +
          "duplicate values",
      ),
    ]);
    expect(view.warnings).toHaveLength(1);
    expect(view.warnings[0]).not.toContain(esc);
  });

  test("a first-party note longer than the cap renders whole", async () => {
    const { record, keys } = await fixtures();
    const report = await verifyExchangeRecord(record, keys, {});
    const note = firstPartyNote(
      `${LONG_SENTENCES}Set the delimiter and verify again.`,
    );
    expect(note.length).toBeGreaterThan(DEFAULT_MAX_DISPLAY_LENGTH);
    const view = verdictViewModel(report, [note]);
    expect(view.warnings[0]).toBe(note);
    expect(view.warnings[0]).toContain("Set the delimiter and verify again.");
    expect(view.warnings[0]).not.toContain(DISPLAY_TRUNCATION_MARKER);
  });

  test("an untrusted string of that length is cut at the cap", async () => {
    const { record, keys } = await fixtures();
    const report = await verifyExchangeRecord(record, keys, {});
    const columnName = `${LONG_SENTENCES}Set the delimiter and verify again.`;
    expect(columnName.length).toBeGreaterThan(DEFAULT_MAX_DISPLAY_LENGTH);
    const view = verdictViewModel(report, [
      firstPartyNote(
        `the identifier column "${sanitizeForDisplay(columnName)}" has ` +
          "duplicate values",
      ),
    ]);
    expect(view.warnings[0]).toContain(DISPLAY_TRUNCATION_MARKER);
    expect(view.warnings[0]).not.toContain(
      "Set the delimiter and verify again.",
    );
    // The note's own sentence survives the fragment's cut: the cap sits on the
    // bytes the supplied file chose, not on the copy explaining them.
    expect(view.warnings[0]).toContain('" has duplicate values');
  });

  test("the reproduction-limitation note renders whole", async () => {
    const { record, keys } = await fixtures();
    const report = await verifyExchangeRecord(record, keys, {});
    const mismatched: RecordVerificationReport = {
      ...report,
      outcome: "failed",
      commitments: {
        ...report.commitments,
        partnerPayloadReceived: "mismatch",
      },
    };
    const causes = reproductionMismatchCauses(mismatched, {
      partnerPayloadReceived: EMPTY_CELL_PAYLOAD,
    });
    expect(causes).toHaveLength(1);
    expect(causes[0].length).toBeGreaterThan(DEFAULT_MAX_DISPLAY_LENGTH);
    const view = verdictViewModel(mismatched, causes);
    expect(view.warnings[0]).toBe(causes[0]);
    expect(view.warnings[0]).toContain(
      "not a confirmation that nothing else differs.",
    );
    expect(view.warnings[0]).not.toContain(DISPLAY_TRUNCATION_MARKER);
  });
});

// The result size is the one disclosure figure no commitment covers, so the page
// has to show what verification recounted about it -- and show nothing where the
// record states no figure at all.
describe("verdictViewModel: the recorded result size", () => {
  // The fixture exchange's two pairs, recorded: a both-output exchange states
  // the figure, and this one's pairing reconstructs from the re-supply files.
  const SIZED_INPUTS: ExchangeRecordInputs = { ...baseInputs, resultSize: 2 };

  test("a record stating no size shows no row for it", async () => {
    const { record, keys } = await fixtures();
    const reconstructed = reconstructForFixture(record);
    const report = await verifyExchangeRecord(record, keys, {
      data: reconstructed.data,
      localTerms: LOCAL_TERMS,
      partnerTerms: PARTNER_TERMS,
    });
    const view = verdictViewModel(report, reconstructed.warnings);
    expect(view.resultSize).toBeUndefined();
    expect(view.headline.title).toBe("Verified");
  });

  test("a matching size is its own verified row", async () => {
    const { record, keys } = await buildExchangeRecord(SIZED_INPUTS);
    const reconstructed = reconstructForFixture(record);
    const report = await verifyExchangeRecord(record, keys, {
      data: reconstructed.data,
      localTerms: LOCAL_TERMS,
      partnerTerms: PARTNER_TERMS,
    });
    const view = verdictViewModel(report, reconstructed.warnings);
    expect(view.resultSize?.label).toBe("The recorded result size");
    expect(view.resultSize?.status).toBe("Matches the matched pairs");
    expect(view.resultSize?.tone).toBe("verified");
    expect(view.headline.title).toBe("Verified");
    // The verified headline enumerates what was checked, so it names the
    // recount beside the openings and the terms hash.
    expect(view.headline.detail).toContain(
      "the result size the record states matches its matched pairs",
    );
  });

  test("an altered size fails on its own row, not on the pairing's", async () => {
    const { record, keys } = await buildExchangeRecord(SIZED_INPUTS);
    const reconstructed = reconstructForFixture(record);
    const report = await verifyExchangeRecord(
      { ...record, resultSize: 9 },
      keys,
      {
        data: reconstructed.data,
        localTerms: LOCAL_TERMS,
        partnerTerms: PARTNER_TERMS,
      },
    );
    const view = verdictViewModel(report, reconstructed.warnings);
    expect(view.headline.title).toBe("Verification failed");
    expect(view.resultSize?.status).toBe("Does not match");
    expect(view.resultSize?.tone).toBe("failed");
    // The reader is told the record's figure disagrees, not that the files they
    // supplied might be the wrong ones -- the pairing's own row passed.
    expect(view.resultSize?.explanation).toContain(
      "not the files you supplied",
    );
    const table = view.commitments.find(
      (row) => row.label === "The matched-pairs table",
    );
    expect(table?.status).toBe("Opened and matches");
    // Nothing else is at fault, so the headline states what happened rather
    // than offering the reader two causes it cannot choose between.
    expect(view.headline.detail).toContain("so the record was altered");
    expect(view.headline.detail).toContain("The files you supplied check out");
    expect(view.headline.detail).not.toContain("This check cannot tell which");
  });

  test("a commitment failing alongside the size keeps the two-cause headline", async () => {
    const { record, keys } = await buildExchangeRecord(SIZED_INPUTS);
    const reconstructed = reconstructForFixture(record);
    const report = await verifyExchangeRecord(
      { ...record, resultSize: 9 },
      keys,
      {
        data: {
          ...reconstructed.data,
          partnerPayloadReceived: {
            columns: ["clinic"],
            rows: [["north"], ["east"]],
          },
        },
        localTerms: LOCAL_TERMS,
        partnerTerms: PARTNER_TERMS,
      },
    );
    const view = verdictViewModel(report, reconstructed.warnings);
    expect(view.headline.title).toBe("Verification failed");
    expect(view.headline.detail).toContain(
      "the exchange record was altered, or one of the files",
    );
    expect(view.headline.detail).toContain("This check cannot tell which");
  });

  test("an unchecked terms hash keeps the two-cause headline", async () => {
    // The unhedged headline asserts the rest of the record checked out, so it
    // is not reached while an element is merely unchecked rather than verified:
    // supplying no terms leaves the agreed-terms hash open beside the figure.
    const { record, keys } = await buildExchangeRecord(SIZED_INPUTS);
    const reconstructed = reconstructForFixture(record);
    const report = await verifyExchangeRecord(
      { ...record, resultSize: 9 },
      keys,
      { data: reconstructed.data },
    );
    expect(report.termsHash).toBe("not-checked");
    expect(report.resultSize).toBe("mismatch");
    const view = verdictViewModel(report, reconstructed.warnings);
    expect(view.headline.title).toBe("Verification failed");
    expect(view.headline.detail).toContain(
      "the exchange record was altered, or one of the files",
    );
    expect(view.headline.detail).toContain("This check cannot tell which");
  });

  test("a pairing that opened but is not a pairing has no count to recount", async () => {
    // The fifth state behind a not-checked figure: the committed value opened,
    // so no row above it names a cause, and it is not shaped as a pairing, so
    // there is no pair count to compare. Reaching it takes a hand-built record.
    const notAPairing = [
      [0, 1],
      [1, 0],
      [9, 9],
    ] as unknown as AssociationTable;
    const { record, keys } = await buildExchangeRecord({
      ...SIZED_INPUTS,
      associationTable: notAPairing,
    });
    const data: Record<string, CanonicalValue> = {
      localPayloadSent,
      partnerPayloadReceived,
      associationTable: notAPairing,
    };
    const report = await verifyExchangeRecord(record, keys, {
      data,
      localTerms: LOCAL_TERMS,
      partnerTerms: PARTNER_TERMS,
    });
    const view = verdictViewModel(report, []);
    expect(view.headline.title).toBe("Incomplete");
    expect(view.resultSize?.status).toBe("Not checked");
    expect(view.resultSize?.explanation).toContain(
      "is not shaped as a pairing has no count to recount",
    );
    const table = view.commitments.find(
      (row) => row.label === "The matched-pairs table",
    );
    expect(table?.status).toBe("Opened and matches");
  });

  test("with no files re-supplied the size row is not checked, never verified", async () => {
    const { record, keys } = await buildExchangeRecord(SIZED_INPUTS);
    const report = await verifyExchangeRecord(record, keys, {});
    const view = verdictViewModel(report, []);
    expect(view.headline.title).toBe("Incomplete");
    expect(view.resultSize?.status).toBe("Not checked");
    expect(view.resultSize?.tone).toBe("incomplete");
    expect(view.resultSize?.explanation).toContain(
      "Supply the result file you kept",
    );
  });
});

// --- The signed leg ----------------------------------------------------------

// A signed receipt over the same exchange the fixtures above describe: the
// receipt content holds that record's agreed-terms hash and each certificate
// holds the identity the record names, so a run supplying the record reaches
// every check rather than stalling on an expectation it cannot state. Keys are
// generated per fixture: nothing asserted here turns on a particular key.
async function signedFixture(record: ExchangeRecord): Promise<{
  us: SigningIdentity;
  partner: SigningIdentity;
  signed: DualSignedRecord;
  ourFingerprint: string;
  partnerFingerprint: string;
}> {
  const us = await generateSigningIdentity(LOCAL_IDENTITY);
  const partner = await generateSigningIdentity(PARTNER_IDENTITY);
  const content: ReceiptContent = {
    termsHash: record.termsHash,
    initiatorToResponderPayload: "aTJyUGF5bG9hZA",
    responderToInitiatorPayload: "cjJpUGF5bG9hZA",
    binder: RECEIPT_BINDER,
  };
  return {
    us,
    partner,
    signed: {
      version: SIGNED_RECEIPT_VERSION,
      content,
      // We hold the initiator's slot; the partner holds the responder's.
      initiator: {
        certificate: us.certificate,
        signature: await signReceiptContent(
          await signingKeyHandleFromIdentity(us),
          content,
          "initiator",
        ),
      },
      responder: {
        certificate: partner.certificate,
        signature: await signReceiptContent(
          await signingKeyHandleFromIdentity(partner),
          content,
          "responder",
        ),
      },
    },
    ourFingerprint: await computeCertificateFingerprint(us.certificate),
    partnerFingerprint: await computeCertificateFingerprint(
      partner.certificate,
    ),
  };
}

describe("parseSignedRecordDocument", () => {
  test("a valid signed receipt parses to the ok outcome", async () => {
    const { record } = await fixtures();
    const { signed } = await signedFixture(record);
    const parsed = parseSignedRecordDocument(serializeDualSignedRecord(signed));
    expect(parsed.kind).toBe("ok");
    if (parsed.kind === "ok")
      expect(parsed.record.content.binder).toBe(signed.content.binder);
  });

  test("carried terms this version cannot read are set aside, the receipt still read", async () => {
    const { record } = await fixtures();
    const { signed } = await signedFixture(record);
    const document = {
      ...JSON.parse(serializeDualSignedRecord(signed)),
      partnerTerms: { ...signed.partnerTerms, linkageFields: [] },
    };
    const parsed = parseSignedRecordDocument(JSON.stringify(document));
    expect(parsed.kind).toBe("ok");
    if (parsed.kind === "ok") {
      expect(parsed.carriedTermsSetAside).toBe(true);
      expect(parsed.record.partnerTerms).toBeUndefined();
      expect(parsed.record.content).toEqual(signed.content);
    }
    const readable = parseSignedRecordDocument(
      serializeDualSignedRecord(signed),
    );
    expect(readable).toMatchObject({
      kind: "ok",
      carriedTermsSetAside: false,
    });
  });

  test("a receipt whose signed content does not parse is malformed beside unreadable carried terms", async () => {
    const { record } = await fixtures();
    const { signed } = await signedFixture(record);
    const document = {
      ...JSON.parse(serializeDualSignedRecord(signed)),
      content: { ...signed.content, binder: "not base64url!" },
      partnerTerms: { linkageFields: [] },
    };
    expect(parseSignedRecordDocument(JSON.stringify(document)).kind).toBe(
      "malformed",
    );
  });

  test("the exchange record loaded here is an unrecognized version, not a shape error", async () => {
    const { record } = await fixtures();
    const parsed = parseSignedRecordDocument(serializeExchangeRecord(record));
    expect(parsed.kind).toBe("unrecognized-version");
    if (parsed.kind === "unrecognized-version")
      expect(parsed.message).toContain("does not recognize");
  });

  test("a right-version wrong-shape document is malformed", () => {
    const parsed = parseSignedRecordDocument(
      JSON.stringify({ version: SIGNED_RECEIPT_VERSION, content: "nope" }),
    );
    expect(parsed.kind).toBe("malformed");
    if (parsed.kind === "malformed")
      expect(parsed.message).toContain("alcove-receipt-<time>.json");
  });

  test("an error-bearing malformed input never echoes control bytes", () => {
    const esc = String.fromCharCode(0x1b);
    const bel = String.fromCharCode(0x07);
    const parsed = parseSignedRecordDocument(`{"x": ${esc}[31m${bel}`);
    expect(parsed.kind).toBe("malformed");
    if (parsed.kind === "malformed") {
      expect(parsed.message).not.toContain(esc);
      expect(parsed.message).not.toContain(bel);
    }
  });
});

describe("parseCertificateDocument", () => {
  test("an exported certificate parses, with the fingerprint recomputed from it", async () => {
    const identity = await generateSigningIdentity("Party A");
    const parsed = await parseCertificateDocument(
      serializeCertificate(identity.certificate),
    );
    expect(parsed.kind).toBe("ok");
    if (parsed.kind === "ok")
      expect(parsed.fingerprint).toBe(
        await computeCertificateFingerprint(identity.certificate),
      );
  });

  test("a signing identity file is refused, and points at the certificate export", async () => {
    // The private-key-bearing file is refused on its version alone rather than
    // mined for the certificate beside the key: no private key is accepted,
    // required, imported, or used on any path this page runs.
    const identity = await generateSigningIdentity("Party A");
    const parsed = await parseCertificateDocument(
      serializeSigningIdentity(identity),
    );
    expect(parsed.kind).toBe("signing-identity");
    if (parsed.kind === "signing-identity") {
      expect(parsed.message).toContain("private signing key");
      expect(parsed.message).toContain(
        "'alcove signing fingerprint --export-certificate <path>', " +
          "'alcove identity fingerprint --export-certificate <path>' on " +
          "Alcove 0.9.0-beta.2, or 'alcove fingerprint " +
          "--export-certificate <path>' on Alcove 0.9.0-beta.1.",
      );
      expect(parsed.message).not.toContain(identity.privateKey.d);
    }
  });

  test("a certificate that does not parse names the export in each version's words", async () => {
    const parsed = await parseCertificateDocument("{ not json");
    expect(parsed.kind).toBe("malformed");
    if (parsed.kind === "malformed")
      expect(parsed.message).toContain(
        "exported with 'alcove signing fingerprint --export-certificate " +
          "<path>', 'alcove identity fingerprint --export-certificate <path>' " +
          "on Alcove 0.9.0-beta.2, or 'alcove fingerprint " +
          "--export-certificate <path>' on " +
          "Alcove 0.9.0-beta.1, and that it has not been edited since.",
      );
  });

  test("the certificate hint names the export command in each version's words, each whole", () => {
    expect(OWN_CERTIFICATE_HINT).toContain(
      "They run the command for their version of Alcove: 'alcove signing " +
        "fingerprint --export-certificate <path>', 'alcove identity " +
        "fingerprint --export-certificate <path>' on Alcove 0.9.0-beta.2, " +
        "or 'alcove fingerprint " +
        "--export-certificate <path>' on Alcove 0.9.0-beta.1.",
    );
  });

  test("a v2 certificate parses, and a v2 identity file is refused as an identity file", async () => {
    const dual = await generateSigningIdentity("Party A", { format: "v2" });
    const parsed = await parseCertificateDocument(
      serializeCertificate(dual.certificate),
    );
    expect(parsed.kind).toBe("ok");
    if (parsed.kind === "ok")
      expect(parsed.fingerprint).toBe(
        await computeCertificateFingerprint(dual.certificate),
      );
    const identityFile = await parseCertificateDocument(
      serializeSigningIdentity(dual),
    );
    expect(identityFile.kind).toBe("signing-identity");
  });

  test("private key material in a supplied document does not survive the parse", async () => {
    // The certificate schema keeps only the public coordinates, so a document
    // holding a private scalar beside them yields a certificate that does not:
    // the model-level half of "no private key is used here", pinned as a check
    // rather than asserted in prose.
    const identity = await generateSigningIdentity("Party A");
    const parsed = await parseCertificateDocument(
      JSON.stringify({
        ...identity.certificate,
        publicKey: {
          ...identity.certificate.publicKey,
          d: identity.privateKey.d,
        },
      }),
    );
    expect(parsed.kind).toBe("ok");
    if (parsed.kind === "ok") {
      expect(JSON.stringify(parsed.certificate)).not.toContain(
        identity.privateKey.d,
      );
      expect(parsed.certificate.publicKey).not.toHaveProperty("d");
    }
  });

  test("a document that is not a certificate at all is an unrecognized version", async () => {
    const { record } = await fixtures();
    const parsed = await parseCertificateDocument(
      serializeExchangeRecord(record),
    );
    expect(parsed.kind).toBe("unrecognized-version");
    if (parsed.kind === "unrecognized-version")
      expect(parsed.message).toContain("alcove-signing-cert/v1");
  });

  test("a certificate whose self-signature does not verify is malformed", async () => {
    // An edited identity: the body no longer matches the signature over it, so
    // the certificate binds nothing and is refused before it can anchor a slot.
    const identity = await generateSigningIdentity("Party A");
    const parsed = await parseCertificateDocument(
      JSON.stringify({ ...identity.certificate, identity: "Party Z" }),
    );
    expect(parsed.kind).toBe("malformed");
    if (parsed.kind === "malformed")
      expect(parsed.message).toContain("self-signature must verify");
  });

  test("a syntactically broken document never echoes control bytes", async () => {
    const esc = String.fromCharCode(0x1b);
    const parsed = await parseCertificateDocument(`{"x": ${esc}[31m`);
    expect(parsed.kind).toBe("malformed");
    if (parsed.kind === "malformed") expect(parsed.message).not.toContain(esc);
  });
});

describe("unreadableFileMessage", () => {
  test("names the file and says to choose it again", () => {
    const message = unreadableFileMessage("alcove-record-1.json");
    expect(message).toContain('"alcove-record-1.json"');
    expect(message).toMatch(/could not read/i);
    expect(message).toContain("choose it again");
  });

  test("escapes control bytes in the file name", () => {
    const esc = String.fromCharCode(0x1b);
    const message = unreadableFileMessage(`a${esc}[31m.json`);
    expect(message).not.toContain(esc);
    expect(message).toContain(sanitizeForDisplay(`a${esc}[31m.json`));
  });
});

describe("pinnedFingerprintProblem", () => {
  test("an empty value is simply not supplied", () => {
    expect(pinnedFingerprintProblem("")).toBeUndefined();
    expect(pinnedFingerprintProblem("   ")).toBeUndefined();
  });

  test("a fingerprint is accepted", async () => {
    const identity = await generateSigningIdentity("Party A");
    const fingerprint = await computeCertificateFingerprint(
      identity.certificate,
    );
    expect(pinnedFingerprintProblem(fingerprint)).toBeUndefined();
    expect(pinnedFingerprintProblem(` ${fingerprint} `)).toBeUndefined();
  });

  test("a malformed pin is its own error, not a certificate that does not match", () => {
    const problem = pinnedFingerprintProblem("not-a-fingerprint");
    expect(problem).toContain("43 characters");
    expect(problem).toContain("Copy the whole value.");
  });
});

describe("verifySignedRecord: both certificates anchored", () => {
  test("a fingerprint for each party reaches the verified verdict, naming both anchors", async () => {
    const { record } = await fixtures();
    const { signed, ourFingerprint, partnerFingerprint } =
      await signedFixture(record);
    const report = await verifySignedRecord(
      signed,
      {
        pinnedFingerprint: partnerFingerprint,
        ownFingerprint: ourFingerprint,
      },
      { record },
    );
    expect(report.outcome).toBe("verified");

    const view = signedVerdictViewModel(report);
    expect(view.headline.title).toBe("Signed receipt verified");
    // The verdict speaks for both slots, so it states what anchored each.
    expect(view.headline.detail).toContain(
      "the initiator's by the value under Your fingerprint",
    );
    expect(view.headline.detail).toContain(
      "the responder's by the value under Your partner's fingerprint",
    );
    expect(view.guidance).toEqual([]);
    for (const party of view.parties)
      for (const row of party.rows) expect(row.tone).toBe("verified");
    expect(view.termsHash.status).toBe(
      "Matches the terms this exchange agreed on",
    );
    // The record loaded beside the receipt holds the same run's binder, so the
    // pairing is part of what this verdict rests on.
    expect(view.runBinding.status).toBe(
      "This receipt and this exchange record are from the same run",
    );
    // The binder is reported, never recomputed: only the two parties held the
    // session key it derives from.
    expect(view.binderNote).toContain("cannot be recomputed here");
    for (const party of view.parties)
      expect(party.signatureAlgorithms).toBe("ECDSA P-256 alone");
  });

  test("ML-DSA-87 signatures this browser did not check hold the verdict at incomplete and name the remedy", async () => {
    const { record } = await fixtures();
    const { signed, ourFingerprint, partnerFingerprint } =
      await signedFixture(record);
    const verified = await verifySignedRecord(
      signed,
      {
        pinnedFingerprint: partnerFingerprint,
        ownFingerprint: ourFingerprint,
      },
      { record },
    );
    const view = signedVerdictViewModel({
      ...verified,
      outcome: "incomplete",
      responder: {
        ...verified.responder,
        signatureAlgorithms: "ecdsa-p256-and-ml-dsa-87",
        certificateBinding: "ml-dsa-87-not-checked",
        signature: "ml-dsa-87-not-checked",
      },
    });
    expect(view.headline.title).toBe("Signed receipt incomplete");
    const responder = view.parties[1];
    expect(responder.signatureAlgorithms).toBe("ECDSA P-256 and ML-DSA-87");
    expect(responder.rows.map((row) => row.status)).toEqual(
      expect.arrayContaining([
        "ECDSA self-signature verifies, ML-DSA-87 not checked",
        "ECDSA signature verifies, ML-DSA-87 not checked",
      ]),
    );
    expect(view.guidance).toEqual([
      {
        sentence: expect.stringContaining(
          "verify the receipt where ML-DSA-87 is verified",
        ),
        unmatched: false,
      },
    ]);
  });

  test("both parties' linkage terms stand in for the record, but pair nothing", async () => {
    // The auditor's route to the identities and the agreed-terms hash: no exchange
    // record, the terms an agreed-terms file states instead. Terms belong to a partnership
    // and repeat across every run of it, so they supply no pairing -- which holds
    // the verdict short of verified without failing it.
    const { record } = await fixtures();
    const { signed, ourFingerprint, partnerFingerprint } =
      await signedFixture(record);
    const report = await verifySignedRecord(
      signed,
      {
        pinnedFingerprint: partnerFingerprint,
        ownFingerprint: ourFingerprint,
      },
      { localTerms: LOCAL_TERMS, partnerTerms: PARTNER_TERMS },
    );
    expect(report.termsHash).toBe("verified");
    expect(report.runBinding).toBe("not-checked");
    expect(report.outcome).toBe("incomplete");
    const view = signedVerdictViewModel(report);
    expect(view.runBinding.status).toBe("Not checked");
    expect(view.runBinding.explanation).toContain(
      "Load the exchange record for this run",
    );
    // Nothing was supplied to pair against, so there is no pairing to advise on.
    expect(view.runBinding.explanation).not.toContain(
      "pair them by that timestamp",
    );
  });

  test("a record from another run of this partnership fails the pairing", async () => {
    // Both artifacts are genuine and the agreed terms are the same, so the run
    // binder is the only thing that separates them.
    const { record } = await fixtures();
    const { signed, ourFingerprint, partnerFingerprint } =
      await signedFixture(record);
    const report = await verifySignedRecord(
      signed,
      {
        pinnedFingerprint: partnerFingerprint,
        ownFingerprint: ourFingerprint,
      },
      { record: { ...record, receiptBinder: "b3RoZXJSdW5CaW5kZXI" } },
    );
    expect(report.runBinding).toBe("mismatch");
    expect(report.outcome).toBe("failed");
    const view = signedVerdictViewModel(report);
    expect(view.runBinding.status).toBe("Does not match");
    expect(view.runBinding.tone).toBe("failed");
    expect(view.runBinding.explanation).toContain("from different runs");
    // A pairing the record contradicts is answered by finding the record written
    // beside this receipt, so the verdict earns the stamp advice.
    expect(view.runBinding.explanation).toContain(
      "pair them by that timestamp",
    );
    // Distinguishable from the other failure classes: every signature, identity,
    // and anchor row still shows as verified.
    for (const party of view.parties)
      for (const row of party.rows) expect(row.tone).toBe("verified");
    expect(view.termsHash.tone).toBe("verified");
  });

  test("a record of an exchange that produced no receipt is reported as unpaired", async () => {
    const { record } = await fixtures();
    const { signed, ourFingerprint, partnerFingerprint } =
      await signedFixture(record);
    const report = await verifySignedRecord(
      signed,
      {
        pinnedFingerprint: partnerFingerprint,
        ownFingerprint: ourFingerprint,
      },
      { record: { ...record, receiptBinder: undefined } },
    );
    expect(report.runBinding).toBe("unpaired");
    expect(report.outcome).toBe("failed");
    const view = signedVerdictViewModel(report);
    expect(view.runBinding.status).toBe(
      "The exchange record holds no run identifier",
    );
    expect(view.runBinding.explanation).toContain("no signed receipt");
    // Earned here as much as by a cross-run pairing: both are answered by the
    // record written beside this receipt.
    expect(view.runBinding.explanation).toContain(
      "pair them by that timestamp",
    );
  });
});

describe("verifySignedRecord: a verifier who is neither party", () => {
  test("two right fingerprints verify the receipt, whichever box each is in", async () => {
    const { record } = await fixtures();
    const { signed, ourFingerprint, partnerFingerprint } =
      await signedFixture(record);
    for (const [ownFingerprint, pinnedFingerprint] of [
      [ourFingerprint, partnerFingerprint],
      [partnerFingerprint, ourFingerprint],
    ]) {
      const report = await verifySignedRecord(
        signed,
        { ownFingerprint, pinnedFingerprint },
        { record },
      );
      expect(report.outcome).toBe("verified");
      const view = signedVerdictViewModel(report);
      expect(view.headline.title).toBe("Signed receipt verified");
      expect(view.guidance).toEqual([]);
    }
  });

  test.each(["ownFingerprint", "pinnedFingerprint"] as const)(
    "a wrong %s fails, and a missing one is incomplete",
    async (box) => {
      const { record } = await fixtures();
      const { signed, ourFingerprint, partnerFingerprint } =
        await signedFixture(record);
      const right = {
        ownFingerprint: ourFingerprint,
        pinnedFingerprint: partnerFingerprint,
      };
      const wrong = signedVerdictViewModel(
        await verifySignedRecord(
          signed,
          { ...right, [box]: await successorFingerprint() },
          { record },
        ),
      );
      expect(wrong.headline.tone).toBe("failed");
      expect(wrong.guidance[0]?.unmatched).toBe(true);
      expect(wrong.guidance[0]?.sentence).toMatch(
        box === "ownFingerprint"
          ? /^The value under Your fingerprint matches neither/
          : /^The value under Your partner's fingerprint matches neither/,
      );

      const missing = signedVerdictViewModel(
        await verifySignedRecord(signed, { ...right, [box]: "" }, { record }),
      );
      expect(missing.headline.tone).toBe("incomplete");
      expect(missing.guidance).toEqual([
        {
          sentence: expect.stringContaining(
            "from its owner and not from this report",
          ) as string,
          unmatched: false,
        },
      ]);
    },
  );

  test("one fingerprint in both boxes anchors one certificate, never both", async () => {
    const { record } = await fixtures();
    const { signed, partnerFingerprint } = await signedFixture(record);
    const report = await verifySignedRecord(
      signed,
      {
        ownFingerprint: partnerFingerprint,
        pinnedFingerprint: partnerFingerprint,
      },
      { record },
    );
    expect(report.outcome).toBe("incomplete");
    expect(report.initiator.certificateAnchor).toBe("unanchored");
  });
});

describe("verifySignedRecord: one certificate anchored", () => {
  test("a pinned partner alone is incomplete, and the wording names the unanchored slot", async () => {
    const { record } = await fixtures();
    const { signed, partnerFingerprint } = await signedFixture(record);
    const report = await verifySignedRecord(
      signed,
      { pinnedFingerprint: partnerFingerprint },
      { record },
    );
    expect(report.outcome).toBe("incomplete");

    const view = signedVerdictViewModel(report);
    expect(view.headline.title).toBe("Signed receipt incomplete");
    expect(view.headline.detail).toContain(
      "Nothing you supplied confirms who holds the initiator's certificate.",
    );
    expect(view.headline.detail).not.toContain("responder's certificate");

    const [initiator, responder] = view.parties;
    const anchorRow = initiator.rows[0];
    expect(anchorRow.label).toBe("What anchors this certificate");
    expect(anchorRow.status).toBe("Not anchored");
    expect(anchorRow.tone).toBe("incomplete");
    // A pin was supplied and matched the other certificate, so the report does
    // support saying no pinned value matches this one -- and says nothing about
    // an own-certificate check that never ran.
    expect(anchorRow.explanation).toContain(
      "the value under Your partner's fingerprint does not match it",
    );
    expect(anchorRow.explanation).not.toContain(
      "the value under Your fingerprint",
    );
    expect(responder.rows[0].status).toBe(
      "Matches the value under Your partner's fingerprint",
    );

    expect(view.guidance).toHaveLength(1);
    expect(view.guidance[0]?.sentence).toContain(
      "To confirm who holds the initiator's certificate",
    );
    expect(view.guidance[0]?.sentence).toContain(
      "the verdict stays short of verified",
    );
    // It repeats the incomplete headline, so it shows as information.
    expect(view.guidance[0]?.unmatched).toBe(false);
  });
});

describe("verifySignedRecord: neither certificate anchored", () => {
  test("signatures alone are incomplete, and no unanchored slot is narrated as a check it failed", async () => {
    const { record } = await fixtures();
    const { signed } = await signedFixture(record);
    const report = await verifySignedRecord(signed, {}, { record });
    expect(report.outcome).toBe("incomplete");

    const view = signedVerdictViewModel(report);
    expect(view.headline.title).toBe("Signed receipt incomplete");
    expect(view.headline.detail).toContain(
      "Nothing you supplied confirms who holds the initiator's certificate.",
    );
    expect(view.headline.detail).toContain(
      "Nothing you supplied confirms who holds the responder's certificate.",
    );
    for (const party of view.parties) {
      const anchorRow = party.rows[0];
      expect(anchorRow.status).toBe("Not anchored");
      // Nothing was supplied, so neither clause is supported: an unanchored
      // slot must not read as a check this certificate was put to and failed.
      expect(anchorRow.explanation).not.toContain("pinned");
      expect(anchorRow.explanation).not.toContain("your own");
      expect(anchorRow.explanation).toContain(
        "could have made this certificate",
      );
      // Everything the record can attest to itself still passes.
      expect(party.rows[1].tone).toBe("verified");
      expect(party.rows[2].tone).toBe("verified");
    }
    expect(view.guidance).toEqual([
      {
        sentence: expect.stringContaining(
          "Nothing you supplied confirms whose certificates these are.",
        ) as string,
        unmatched: false,
      },
    ]);
  });
});

describe("verifySignedRecord: an anchoring value matching neither certificate", () => {
  test("a pinned fingerprint that reaches neither certificate fails, attributed to the pin", async () => {
    const { record } = await fixtures();
    const { signed, ourFingerprint } = await signedFixture(record);
    const stranger = await generateSigningIdentity("Party Z");
    const report = await verifySignedRecord(
      signed,
      {
        pinnedFingerprint: await computeCertificateFingerprint(
          stranger.certificate,
        ),
        ownFingerprint: ourFingerprint,
      },
      { record },
    );
    expect(report.outcome).toBe("failed");

    const view = signedVerdictViewModel(report);
    expect(view.headline.title).toBe("Signed receipt verification failed");
    // A finding that the receipt is not tied to the pinned party, so a warning.
    expect(view.guidance[0]).toEqual({
      sentence:
        "The value under Your partner's fingerprint matches neither " +
        "certificate in this signed receipt, so this receipt is not from " +
        "that party.",
      unmatched: true,
    });
  });

  test("a rotated own certificate fails without recasting the correctly anchored partner slot", async () => {
    const { record } = await fixtures();
    const { signed, partnerFingerprint } = await signedFixture(record);
    // The same party, re-keyed since the exchange: the certificate it holds
    // today is neither certificate in this record.
    const rotated = await generateSigningIdentity(LOCAL_IDENTITY);
    const report = await verifySignedRecord(
      signed,
      {
        pinnedFingerprint: partnerFingerprint,
        ownFingerprint: await computeCertificateFingerprint(
          rotated.certificate,
        ),
      },
      { record },
    );
    expect(report.outcome).toBe("failed");
    // The pin still anchored the partner: what failed is the claim that this
    // record is one we signed, and it is attributed there.
    expect(report.responder.certificateAnchor).toBe("partner-pin");

    const view = signedVerdictViewModel(report);
    expect(view.parties[1]?.rows[0]?.status).toBe(
      "Matches the value under Your partner's fingerprint",
    );
    expect(view.guidance).toEqual([
      {
        sentence:
          "The value under Your fingerprint matches neither certificate in " +
          "this signed receipt, so the key it belongs to did not sign it. If " +
          "the page filled it in and another key signed, enter that key's " +
          "fingerprint.",
        unmatched: true,
      },
    ]);
  });

  test("a pin that is not a fingerprint is refused rather than verified with", async () => {
    // core compares a malformed pin as a non-match, which would be reported as
    // a partner certificate that does not match -- a diagnosis of the record
    // for a fault in the typed value. The surface gates it; this refuses it.
    const { record } = await fixtures();
    const { signed } = await signedFixture(record);
    for (const anchors of [
      { pinnedFingerprint: "nope" },
      { ownFingerprint: "nope" },
    ])
      await expect(
        verifySignedRecord(signed, anchors, { record }),
      ).rejects.toThrow(/not a fingerprint/);
  });
});

describe("verifySignedRecord: what the record cannot attest to itself", () => {
  test("without the record or both terms, the identities and terms hash are not checked", async () => {
    const { record } = await fixtures();
    const { signed, ourFingerprint, partnerFingerprint } =
      await signedFixture(record);
    const report = await verifySignedRecord(
      signed,
      {
        pinnedFingerprint: partnerFingerprint,
        ownFingerprint: ourFingerprint,
      },
      {},
    );
    // Both slots anchored, both signatures good -- and still not verified: the
    // record states who it is between only through the certificates in it.
    expect(report.outcome).toBe("incomplete");

    const view = signedVerdictViewModel(report);
    expect(view.termsHash.status).toBe("Not checked");
    expect(view.termsHash.explanation).toContain(
      "holds no copy of your partner's linkage terms",
    );
    for (const party of view.parties) {
      expect(party.rows[3]?.status).toBe("Not checked");
      expect(party.rows[3]?.explanation).toContain(
        "or its agreed-terms file, to supply it",
      );
    }
    expect(view.guidance).toEqual([]);
  });

  test("a pair naming only one party leaves BOTH identity checks unperformed", async () => {
    // `linkage_terms.identity` is optional, and this screen takes whatever files
    // the operator loads -- an unnamed run's record, or terms with the field left
    // out. A half-supplied pair must not half-check: identities are matched onto
    // the two certificates as a bijection, so anchoring one name would leave the
    // other's check reading as performed against a name nobody supplied. Neither
    // source reaches a verdict on identity at all.
    const { identity: _unnamedTerms, ...unnamedPartnerTerms } = PARTNER_TERMS;
    // Built over the half-named pair, so the record, its terms hash, and the
    // terms below all agree: identity is then the only thing left unchecked.
    const { record } = await buildExchangeRecord({
      ...baseInputs,
      partnerTerms: unnamedPartnerTerms,
    });
    expect(record.partnerIdentity).toBeUndefined();
    expect(record.localIdentity).toBe(LOCAL_IDENTITY);
    const { signed, ourFingerprint, partnerFingerprint } =
      await signedFixture(record);
    for (const sources of [
      { record },
      { localTerms: LOCAL_TERMS, partnerTerms: unnamedPartnerTerms },
    ]) {
      const report = await verifySignedRecord(
        signed,
        {
          pinnedFingerprint: partnerFingerprint,
          ownFingerprint: ourFingerprint,
        },
        sources,
      );
      expect(report.initiator.assertedIdentity).toBe("not-checked");
      expect(report.responder.assertedIdentity).toBe("not-checked");
      // Neither a spurious pass nor a spurious failure: an unperformed check
      // holds the verdict short of verified and accuses nobody.
      expect(report.outcome).toBe("incomplete");
      const view = signedVerdictViewModel(report);
      for (const party of view.parties) {
        expect(party.rows[3]?.status).toBe("Not checked");
        // The row names this cause too: the operator here loaded exactly what
        // the remediation asks for, so a sentence naming only the missing-input
        // cause would send them back after files they already have.
        expect(party.rows[3]?.explanation).toContain(
          "named fewer than two parties",
        );
      }
    }
  });

  test("an altered receipt content fails the signature it no longer matches", async () => {
    const { record } = await fixtures();
    const { signed, ourFingerprint, partnerFingerprint } =
      await signedFixture(record);
    const altered: DualSignedRecord = {
      ...signed,
      content: { ...signed.content, binder: "YmluZGVyMg" },
    };
    const report = await verifySignedRecord(
      altered,
      {
        pinnedFingerprint: partnerFingerprint,
        ownFingerprint: ourFingerprint,
      },
      { record },
    );
    expect(report.outcome).toBe("failed");

    const view = signedVerdictViewModel(report);
    // The failed headline states the ambiguity: an altered record and the wrong
    // exchange or partner cannot be told apart here.
    expect(view.headline.detail).toContain("was altered");
    expect(view.headline.detail).toContain(
      "not from the exchange or the partner you are checking it against",
    );
    for (const party of view.parties) {
      expect(party.rows[2]?.status).toBe("Does not verify");
      expect(party.rows[2]?.tone).toBe("failed");
    }
  });
});

// A hand-built report, for the states a signable record cannot be made to
// produce on demand: a certificate whose canonical bytes do not encode, and a
// verified verdict that leaves a slot unanchored.
function signedParty(
  role: SignedReceiptPartyReport["role"],
  overrides: Partial<SignedReceiptPartyReport> = {},
): SignedReceiptPartyReport {
  return {
    role,
    identity: role === "initiator" ? "Party A" : "Party B",
    fingerprint:
      role === "initiator" ? "Zm9vZmluZ2VycHJpbnQ" : "YmFyZmluZ2VycHJpbnQ",
    certificateBinding: "verified",
    signature: "verified",
    signatureAlgorithms: "ecdsa-p256",
    certificateAnchor: role === "initiator" ? "local-identity" : "partner-pin",
    assertedIdentity: "verified",
    ...overrides,
  };
}

function signedReport(
  overrides: Partial<DualSignedRecordVerificationReport> = {},
): DualSignedRecordVerificationReport {
  return {
    outcome: "verified",
    initiator: signedParty("initiator"),
    responder: signedParty("responder"),
    pinnedFingerprints: "matched",
    pinnedMatchedRoles: [],
    localIdentity: "matched",
    termsHash: "verified",
    runBinding: "verified",
    binder: "YmluZGVy",
    ...overrides,
  };
}

describe("signedVerdictViewModel: over a report built by hand", () => {
  test("a certificate with no computable fingerprint says so rather than showing a blank", () => {
    const view = signedVerdictViewModel(
      signedReport({
        outcome: "failed",
        initiator: signedParty("initiator", {
          fingerprint: "",
          certificateBinding: "failed",
        }),
      }),
    );
    expect(view.parties[0]?.fingerprint).toBe("could not be computed");
  });

  test("a verified verdict with an unanchored slot is refused rather than phrased", () => {
    // The sentence would claim both certificates were anchored when one was not.
    // The verdict decides that once for every surface and refuses the report, so
    // the page renders no overstatement rather than each page guarding its own.
    expect(() =>
      signedVerdictViewModel(
        signedReport({
          responder: signedParty("responder", {
            certificateAnchor: "unanchored",
          }),
        }),
      ),
    ).toThrow(/unanchored/);
  });

  test("a slot anchored by the partner's replaced fingerprint is refused under a typed fingerprint, which never supplies one", () => {
    const report = signedReport({
      responder: signedParty("responder", {
        certificateAnchor: "partner-predecessor",
      }),
      partnerPredecessor: {
        replacedOn: "2026-12-01",
        matchedRoles: ["responder"],
      },
    });
    expect(() => signedVerdictViewModel(report)).toThrow(
      /typed partner fingerprint never supplies/,
    );
    expect(
      signedVerdictViewModel(report, undefined, [], "saved-exchange").parties[1]
        ?.rows[0]?.status,
    ).toBe("Matches your partner's replaced fingerprint");
  });

  test("a not-checked agreed-terms hash names the terms the loaded receipt lacks", () => {
    const report = signedReport({
      outcome: "incomplete",
      termsHash: "not-checked",
    });
    // With the partner's half in the receipt, the command line can check the
    // hash from this party's configuration; without it, it cannot.
    const ownTermsMissing = signedVerdictViewModel(report, {
      partnerTerms: true,
    });
    expect(ownTermsMissing.termsHash.explanation).toBe(
      "The signed receipt you loaded holds your partner's linkage terms but " +
        "not yours. Load the agreed-terms file from this exchange, your copy " +
        "or your partner's, or this exchange's record, to check the " +
        "agreed-terms hash. With neither, alcove record verify can check it " +
        "from the receipt and your configuration (--config-file).",
    );

    const neitherSupplied = signedVerdictViewModel(report, {
      partnerTerms: false,
    });
    expect(neitherSupplied.termsHash.explanation).toBe(
      "The signed receipt you loaded holds no copy of your partner's linkage " +
        "terms. Load the agreed-terms file from this exchange, your copy or " +
        "your partner's, or this exchange's record, to check the " +
        "agreed-terms hash.",
    );
  });

  test("a not-checked agreed-terms hash names a set-aside carried copy as the cause", () => {
    const report = signedReport({
      outcome: "incomplete",
      termsHash: "not-checked",
    });
    const view = signedVerdictViewModel(report, {
      partnerTerms: false,
      carriedTermsSetAside: true,
    });
    expect(view.termsHash.status).toBe("Not checked");
    expect(view.termsHash.explanation).toBe(
      "The copy of your partner's terms in the signed receipt you loaded " +
        "could not be read, so it was not used. Load the agreed-terms file " +
        "from this exchange, your copy or your partner's, or this exchange's " +
        "record, to check the agreed-terms hash.",
    );
    expect(view.termsHash.explanation).not.toContain("holds no copy");
  });

  test("a checked agreed-terms hash states no remediation", () => {
    const view = signedVerdictViewModel(signedReport(), {
      partnerTerms: true,
    });
    expect(view.termsHash.status).toBe(
      "Matches the terms this exchange agreed on",
    );
    expect(view.termsHash.explanation).toBeUndefined();
  });

  test("the identity a certificate holds is escaped at this display sink", () => {
    const esc = String.fromCharCode(0x1b);
    const view = signedVerdictViewModel(
      signedReport({
        initiator: signedParty("initiator", { identity: `Party A${esc}[31m` }),
      }),
    );
    expect(view.parties[0]?.identity).not.toContain(esc);
  });
});

describe("verdictViewModel: the unsigned record's standing caveat", () => {
  test("a run that also verified a signed receipt points at that verdict", async () => {
    const { record, keys } = await fixtures();
    const report = await verifyExchangeRecord(record, keys, {});
    // The note names the loaded document: whether the two artifacts are one run
    // is the signed verdict's pairing row, which may equally report that they are
    // not, so this sentence may not presume the answer.
    expect(verdictViewModel(report, [], true).signatureNote).toBe(
      "Your partner's signatures are checked below, against the signed " +
        "receipt you loaded.",
    );
    // Unchanged for the record-only run: the default is today's copy.
    expect(verdictViewModel(report, []).signatureNote).toContain(
      "Your partner's signatures are not checked",
    );
  });
});

// --- A saved exchange's partner values ----------------------------------------

const REPLACED_ON = "2026-12-01";

/** A saved exchange whose signing block holds `signing`, the one part of the
 * record {@link savedExchangePartnerValues} reads. */
function savedExchangeWith(
  signing: Record<string, unknown> | undefined,
): ManagedExchangeRecord {
  return {
    exchangeFile: signing === undefined ? {} : { signing },
  } as unknown as ManagedExchangeRecord;
}

/** The fingerprint of a fresh certificate of the partner's name: the one a
 * succession moved the pin to, which signed nothing in these receipts. */
async function successorFingerprint(): Promise<string> {
  const successor = await generateSigningIdentity(PARTNER_IDENTITY);
  return computeCertificateFingerprint(successor.certificate);
}

describe("savedExchangePartnerValues", () => {
  test("reads the pin and the replaced fingerprint beside it", () => {
    const pin = "P".repeat(43);
    const replaced = { fingerprint: "R".repeat(43), replacedOn: REPLACED_ON };
    expect(
      savedExchangePartnerValues(
        savedExchangeWith({
          mode: "certificate",
          partnerFingerprint: pin,
          partnerPredecessor: replaced,
        }),
      ),
    ).toEqual({ pin, partnerPredecessor: replaced });
  });

  test("an exchange pinning no partner offers nothing to anchor with", () => {
    expect(savedExchangePartnerValues(savedExchangeWith(undefined))).toBe(
      undefined,
    );
    expect(
      savedExchangePartnerValues(
        savedExchangeWith({
          mode: "none",
          partnerPredecessor: {
            fingerprint: "R".repeat(43),
            replacedOn: REPLACED_ON,
          },
        }),
      ),
    ).toBe(undefined);
  });
});

describe("readSavedExchangeForVerify", () => {
  const pin = "P".repeat(43);

  test("returns the values a saved exchange holds", async () => {
    const read = await readSavedExchangeForVerify(
      () => Promise.resolve(savedExchangeWith({ partnerFingerprint: pin })),
      () => undefined,
    );
    expect(read).toEqual({ kind: "read", values: { pin } });
  });

  test("a gone exchange, one pinning no partner, and a failed read each stop with the message", async () => {
    const faults: Array<unknown> = [];
    const reads = [
      await readSavedExchangeForVerify(
        () => Promise.resolve(undefined),
        (error) => faults.push(error),
      ),
      await readSavedExchangeForVerify(
        () => Promise.resolve(savedExchangeWith(undefined)),
        (error) => faults.push(error),
      ),
      await readSavedExchangeForVerify(
        () => Promise.reject(new Error("storage unavailable")),
        (error) => faults.push(error),
      ),
    ];
    for (const read of reads)
      expect(read).toEqual({
        kind: "stop",
        message: SAVED_EXCHANGE_UNREADABLE_MESSAGE,
      });
    expect(faults).toHaveLength(1);
  });
});

describe("verifySignedRecord: from a saved exchange", () => {
  test("a receipt signed under the replaced certificate is anchored by the replaced fingerprint, named as P-256 alone with its date", async () => {
    const { record } = await fixtures();
    const { signed, ourFingerprint, partnerFingerprint } =
      await signedFixture(record);
    const anchors = {
      pinnedFingerprint: "",
      savedExchange: {
        pin: await successorFingerprint(),
        partnerPredecessor: {
          fingerprint: partnerFingerprint,
          replacedOn: REPLACED_ON,
        },
      },
      ownFingerprint: ourFingerprint,
    };
    expect(partnerAnchorSource(anchors)).toBe("saved-exchange");
    const report = await verifySignedRecord(signed, anchors, { record });
    expect(report.outcome).toBe("verified");
    expect(report.responder.certificateAnchor).toBe("partner-predecessor");

    const view = signedVerdictViewModel(
      report,
      undefined,
      [],
      partnerAnchorSource(anchors),
    );
    expect(view.headline.title).toBe("Signed receipt verified");
    expect(view.headline.detail).toContain(
      "the responder's by your partner's replaced fingerprint",
    );
    const anchorRow = view.parties[1].rows[0];
    expect(anchorRow.status).toBe(
      "Matches your partner's replaced fingerprint",
    );
    expect(anchorRow.explanation).toContain(
      "your partner's replaced certificate, which signs with ECDSA P-256 alone",
    );
    expect(anchorRow.explanation).toContain(
      `records it as replaced on ${REPLACED_ON}`,
    );
    expect(anchorRow.explanation).toContain(
      "not evidence of when this receipt was signed",
    );
    expect(anchorRow.explanation).toContain("only as strong as P-256");
  });

  test("a receipt under the current pin is anchored by the pin, the replaced fingerprint unused", async () => {
    const { record } = await fixtures();
    const { signed, ourFingerprint, partnerFingerprint } =
      await signedFixture(record);
    const anchors = {
      savedExchange: {
        pin: partnerFingerprint,
        partnerPredecessor: {
          fingerprint: await successorFingerprint(),
          replacedOn: REPLACED_ON,
        },
      },
      ownFingerprint: ourFingerprint,
    };
    const report = await verifySignedRecord(signed, anchors, { record });
    expect(report.outcome).toBe("verified");
    expect(report.responder.certificateAnchor).toBe("partner-pin");
    expect(report.partnerPredecessor?.matchedRoles).toEqual([]);

    const view = signedVerdictViewModel(
      report,
      undefined,
      [],
      partnerAnchorSource(anchors),
    );
    expect(view.parties[1]?.rows[0]?.status).toBe(
      "Matches your partner's fingerprint in the saved exchange",
    );
    expect(view.headline.detail).toContain(
      "the responder's by your partner's fingerprint in the saved exchange",
    );
  });

  test("a typed fingerprint anchors on its own value and leaves the replaced one unread", async () => {
    const { record } = await fixtures();
    const { signed, ourFingerprint, partnerFingerprint } =
      await signedFixture(record);
    const successor = await successorFingerprint();
    // The saved exchange would anchor the receipt by its replaced
    // fingerprint; the typed successor's fingerprint matches neither
    // certificate, so a verdict reached through the replaced one would show.
    const anchors = {
      pinnedFingerprint: successor,
      savedExchange: {
        pin: successor,
        partnerPredecessor: {
          fingerprint: partnerFingerprint,
          replacedOn: REPLACED_ON,
        },
      },
      ownFingerprint: ourFingerprint,
    };
    expect(partnerAnchorSource(anchors)).toBe("entered");
    const report = await verifySignedRecord(signed, anchors, { record });
    expect(report.partnerPredecessor).toBeUndefined();
    expect(report.responder.certificateAnchor).toBe("unanchored");
    expect(report.outcome).toBe("failed");

    const view = signedVerdictViewModel(
      report,
      undefined,
      [],
      partnerAnchorSource(anchors),
    );
    expect(view.guidance[0]).toEqual({
      sentence:
        "The value under Your partner's fingerprint matches neither " +
        "certificate in this signed receipt, so this receipt is not from " +
        "that party.",
      unmatched: true,
    });
  });

  test("a typed fingerprint matching the partner anchors by the pin, not the replaced fingerprint", async () => {
    const { record } = await fixtures();
    const { signed, ourFingerprint, partnerFingerprint } =
      await signedFixture(record);
    const report = await verifySignedRecord(
      signed,
      {
        pinnedFingerprint: partnerFingerprint,
        savedExchange: {
          pin: await successorFingerprint(),
          partnerPredecessor: {
            fingerprint: partnerFingerprint,
            replacedOn: REPLACED_ON,
          },
        },
        ownFingerprint: ourFingerprint,
      },
      { record },
    );
    expect(report.partnerPredecessor).toBeUndefined();
    expect(report.responder.certificateAnchor).toBe("partner-pin");
    expect(signedVerdictViewModel(report).parties[1]?.rows[0]?.status).toBe(
      "Matches the value under Your partner's fingerprint",
    );
  });

  test("once the replaced fingerprint is removed, a receipt only it anchored is no longer verified", async () => {
    const { record } = await fixtures();
    const { signed, ourFingerprint, partnerFingerprint } =
      await signedFixture(record);
    const replaced = {
      fingerprint: partnerFingerprint,
      replacedOn: REPLACED_ON,
    };
    const saved = buildManagedExchangeRecord({
      label: "",
      exchangeFile: {
        ...composeManagedExchangeFile({
          connection: { channel: "webrtc", host: "signaling.example.org" },
          linkageTerms: getDefaultLinkageTerms(LOCAL_IDENTITY),
        }),
        signing: {
          mode: "certificate",
          partnerFingerprint: await successorFingerprint(),
          partnerPredecessor: replaced,
        },
      },
      side: "inviter",
      sharedSecret: generateSharedSecret(),
      signingIdentity: { kind: "browser", fingerprint: ourFingerprint },
    });
    const anchorsFrom = (from: ManagedExchangeRecord) => {
      const values = savedExchangePartnerValues(from);
      if (values === undefined) throw new Error("the saved exchange pins none");
      return {
        savedExchange: values,
        ownFingerprint: ourFingerprint,
      };
    };
    const before = await verifySignedRecord(signed, anchorsFrom(saved), {
      record,
    });
    expect(before.outcome).toBe("verified");
    expect(before.responder.certificateAnchor).toBe("partner-predecessor");

    const removed = applyManagedExchangeReplacedFingerprintRemoval(
      saved,
      replaced,
    );
    const after = await verifySignedRecord(signed, anchorsFrom(removed), {
      record,
    });

    expect(after.outcome).toBe("failed");
    expect(after.responder.certificateAnchor).toBe("unanchored");
    expect(after.partnerPredecessor).toBeUndefined();
  });

  test("neither the pin nor the replaced fingerprint matching fails, naming both", async () => {
    const { record } = await fixtures();
    const { signed, ourFingerprint } = await signedFixture(record);
    const anchors = {
      savedExchange: {
        pin: await successorFingerprint(),
        partnerPredecessor: {
          fingerprint: await successorFingerprint(),
          replacedOn: REPLACED_ON,
        },
      },
      ownFingerprint: ourFingerprint,
    };
    const report = await verifySignedRecord(signed, anchors, { record });
    expect(report.outcome).toBe("failed");

    const view = signedVerdictViewModel(
      report,
      undefined,
      [],
      partnerAnchorSource(anchors),
    );
    expect(view.guidance[0]).toEqual({
      sentence:
        "Neither your partner's fingerprint in the saved exchange nor their " +
        "replaced fingerprint matches a certificate in this signed receipt, " +
        "so this receipt is not from that party.",
      unmatched: true,
    });
    expect(view.parties[1]?.rows[0]?.explanation).toContain(
      "no fingerprint the saved exchange holds for your partner matches it",
    );
  });
});
