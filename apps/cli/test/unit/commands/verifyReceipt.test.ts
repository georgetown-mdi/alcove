import fs from "node:fs";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, test, vi } from "vitest";
import type { Argv } from "yargs";
import YAML from "yaml";

import PSI from "@openmined/psi.js";

import { createMessagePipe } from "@alcove/connection/messageConnection";
import { UsageError } from "@alcove/errors/errors";
import { prepareForExchange, runExchange } from "@alcove/exchange/exchange";
import { buildOutputTable } from "@alcove/exchange/payloadExchange";
import {
  MAX_AGREED_TERMS_FILE_BYTES,
  AGREED_TERMS_VERSION,
} from "@alcove/records/agreedTerms";
import {
  EXCHANGE_RECORD_VERSION,
  serializeExchangeRecord,
  serializeVerificationKeys,
  buildExchangeRecord,
  exchangeRecordWithoutTerms,
} from "@alcove/records/exchangeRecord";
import { RUNTIME_ML_DSA_87_SUPPORT } from "@alcove/signing/mlDsa87";
import {
  serializeDualSignedRecord,
  SIGNED_RECEIPT_V2_VERSION,
  SIGNED_RECEIPT_VERSION,
  signReceiptBlock,
  signReceiptContent,
} from "@alcove/records/signedReceipt";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  signingKeyHandleFromIdentity,
  serializeSigningIdentity,
  SIGNING_IDENTITY_VERSION,
} from "@alcove/signing/signingIdentity";
import {
  DEFAULT_MAX_DISPLAY_LENGTH,
  DISPLAY_TRUNCATION_MARKER,
  firstPartyNote,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { AgreedTerms, AgreedTermsFile } from "@alcove/records/agreedTerms";
import type { RecordVerificationReport } from "@alcove/records/recordVerification";
import type {
  DualSignedRecord,
  ReceiptContent,
} from "@alcove/records/signedReceipt";
import type {
  DualSignedRecordVerificationReport,
  SignedReceiptPartyReport,
} from "@alcove/records/signedReceiptVerification";
import type {
  CommittedPayload,
  ExchangeRecord,
  ExchangeRecordInputs,
} from "@alcove/records/exchangeRecord";

import {
  RECEIPT_VERIFICATION_FAILED_EXIT_CODE,
  RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE,
} from "@alcove/cli-contract";

import {
  builder,
  formatSignedRecordReport,
  formatVerificationReport,
  handler,
  pinnedFingerprintFrom,
  readVerificationConfig,
  readExchangeRecordFile,
  readSignedRecordFile,
  readVerifiableArtifact,
  readVerificationKeysFile,
  RESULT_FROM_ANOTHER_RUN_HEADLINE,
  SEND_SET_UNKNOWN_WARNING,
} from "../../../src/commands/verifyReceipt";
import { readInviteConfigSource } from "../../../src/config/loaders";
import { loadInputRows } from "../../../src/inputRows";
import { worseReceiptVerdictExitCode } from "../../../src/util/exit";
import {
  LEAST_READ_HEAP_BYTES_PER_RECORD,
  mainThreadHeapNeedBytes,
} from "../../../src/inputHeapCheck";
import {
  argv,
  captureStdio,
  snapshotDiagnosticSinkAndLevel,
} from "../../loggingTestSupport";
import { captureProcessExit, runToExit } from "../../exitCapture";
import { pathAsShellWord } from "../../platformPaths";
import {
  withConfigHome,
  withSigningEnvironment,
} from "../../signingEnvironment";

// The main thread's heap limit as the heap check reads it, when a test sets one.
const heapLimit = vi.hoisted(() => ({
  bytes: undefined as number | undefined,
}));
vi.mock("node:v8", async (importActual) => {
  const actual = await importActual<typeof import("node:v8")>();
  const getHeapStatistics = (): ReturnType<typeof actual.getHeapStatistics> => {
    const statistics = actual.getHeapStatistics();
    return heapLimit.bytes === undefined
      ? statistics
      : { ...statistics, heap_size_limit: heapLimit.bytes };
  };
  return {
    ...actual,
    default: { ...actual, getHeapStatistics },
    getHeapStatistics,
  };
});

/** A signing key file v0.9.0-beta.2 wrote, stating the certificate it replaced. */
const UPGRADED_KEY_FILE = fileURLToPath(
  new URL(
    "../../../../../packages/testkit/shipped/v0.9.0-beta.2/upgraded.signing-key.json",
    import.meta.url,
  ),
);

const tempDirectories: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), "record verify-"));
  tempDirectories.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of tempDirectories.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** Rewrite the identity file at `identityPath` as one in a format older than
 * any this build reads. */
function writeOlderFormatIdentity(identityPath: string): void {
  const identity = JSON.parse(readFileSync(identityPath, "utf8")) as object;
  const older = SIGNING_IDENTITY_VERSION.replace(/\d+$/, (number) =>
    String(Number(number) - 1),
  );
  writeFileSync(identityPath, JSON.stringify({ ...identity, version: older }), {
    mode: 0o600,
  });
}

// The handler installs a diagnostic sink and applies --log-level across every
// logger; both are restored between tests.
snapshotDiagnosticSinkAndLevel();

const localPayloadSent: CommittedPayload = {
  columns: ["dose"],
  rows: [["10mg"]],
};
// The run binder both the record fixture and the signed receipt fixture
// below hold, so the two artifacts pair as one run. One constant, so a fixture
// cannot drift into an accidental cross-run pair.
const RECEIPT_BINDER = "YmluZGVy";
const baseInputs: ExchangeRecordInputs = {
  outcome: "completed",
  certificateMismatchObserved: false,
  contributedLinkageFields: ["ssn"],
  localTerms: {
    version: "1.0.0",
    identity: "Party A",
    date: "2025-01-01",
    algorithm: "psi",
    linkageStrategy: "cascade",
    output: { expectsOutput: true, shareWithPartner: true },
    deduplicate: false,
    linkageFields: [{ name: "ssn", type: "ssn" }],
    linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
    payload: { send: [{ name: "dose" }], receive: [{ name: "status" }] },
  },
  partnerTerms: {
    version: "1.0.0",
    identity: "Party B",
    date: "2025-01-01",
    algorithm: "psi",
    linkageStrategy: "cascade",
    output: { expectsOutput: true, shareWithPartner: true },
    deduplicate: false,
    linkageFields: [{ name: "ssn", type: "ssn" }],
    linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
    payload: { send: [{ name: "status" }], receive: [{ name: "dose" }] },
  },
  recordsExposed: 1,
  localPayloadSent,
  partnerPayloadReceived: { columns: [], rows: [] },
  createdAt: "2026-01-02T03:04:05.000Z",
  receiptBinder: RECEIPT_BINDER,
};

const receiptContent: ReceiptContent = {
  termsHash: "dGVybXNIYXNo",
  initiatorToResponderPayload: "aTJyUGF5bG9hZA",
  responderToInitiatorPayload: "cjJpUGF5bG9hZA",
  binder: RECEIPT_BINDER,
};

/** A signed receipt between Party A (initiator) and Party B (responder),
 * written to `receipt.json` in `dir`, alongside Party A's signing identity file
 * (`identity.json`) -- what the initiator holds to anchor its own slot. Fixed
 * keys keep the fixture reproducible. */
async function writeSignedRecord(
  dir: string,
  content: ReceiptContent = receiptContent,
  partnerTerms: LinkageTerms | undefined = baseInputs.partnerTerms,
): Promise<string> {
  const a = await generateSigningIdentity("Party A", {
    privateKey: {
      kty: "EC",
      crv: "P-256",
      x: "TGM247iz3ncbYTocehc0g0zWnBpPX_7LJAxjvA3bFXQ",
      y: "9olsXRTKROADd5HCMAMzJZpxuQHlJYV10QfluKxItCQ",
      d: "ERITFBUWFxgZGhscHR4fICEiIyQlJicoKSorLC0uLzA",
    },
  });
  const b = await generateSigningIdentity("Party B", {
    privateKey: {
      kty: "EC",
      crv: "P-256",
      x: "UUL0inyAyvR1RKQo_FfScqbGeK1ek__Lo2ZmqZY55R0",
      y: "0b22-1mBRFZ6Jlfo_zYZ-6oM0qBAwZqyKvkQxwWnV7o",
      d: "ZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXp7fH1-f4CBgoM",
    },
  });
  const record: DualSignedRecord = {
    version: SIGNED_RECEIPT_VERSION,
    content,
    initiator: {
      certificate: a.certificate,
      signature: await signReceiptContent(
        await signingKeyHandleFromIdentity(a),
        content,
        "initiator",
      ),
    },
    responder: {
      certificate: b.certificate,
      signature: await signReceiptContent(
        await signingKeyHandleFromIdentity(b),
        content,
        "responder",
      ),
    },
    partnerTerms,
  };
  const path = join(dir, "receipt.json");
  writeFileSync(path, serializeDualSignedRecord(record));
  writeFileSync(join(dir, "identity.json"), serializeSigningIdentity(a));
  return path;
}

const FAILED_HEADLINE =
  "VERIFICATION FAILED: a check below did not match. Either the exchange " +
  "record was altered, or one of the files it was checked with is not from " +
  "this exchange; this check cannot tell which.";

/** What the operator is shown of the error `read` throws. */
function refusalOf(read: () => unknown): string {
  try {
    read();
  } catch (error) {
    expect(error).toBeInstanceOf(UsageError);
    return sanitizeErrorForDisplay(error);
  }
  throw new Error("the file was read");
}

const ALTERED_TERMS_HEADLINE =
  "VERIFICATION FAILED: the terms the exchange record holds do not give the " +
  "agreed-terms hash it states, so the record was altered.";

describe("formatVerificationReport", () => {
  const report = (
    outcome: RecordVerificationReport["outcome"],
  ): RecordVerificationReport => ({
    outcome,
    termsHash: outcome === "verified" ? "verified" : "not-checked",
    commitments: {
      localPayloadSent: outcome === "failed" ? "mismatch" : "verified",
      partnerPayloadReceived: "verified",
    },
  });

  test("verified reports a clean pass and exit 0", () => {
    const { lines, exitCode } = formatVerificationReport(
      report("verified"),
      [],
    );
    expect(lines[0]).toMatch(/^VERIFIED/);
    expect(lines.join("\n")).toContain(
      "agreed-terms hash: re-derives and matches",
    );
    expect(lines.join("\n")).toContain("partner signatures: not checked");
    expect(exitCode).toBe(0);
  });

  test("incomplete exits its own code, not the failure code, and is labelled distinctly", () => {
    const { lines, exitCode } = formatVerificationReport(
      report("incomplete"),
      [],
    );
    expect(lines[0]).toMatch(/^INCOMPLETE/);
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });

  test("failed exits 65 and does not assert tamper", () => {
    const { lines, exitCode } = formatVerificationReport(report("failed"), []);
    expect(lines[0]).toMatch(/^VERIFICATION FAILED/);
    // The message allows for a file from another exchange, not only tampering.
    expect(lines[0]).toBe(FAILED_HEADLINE);
    expect(lines.join("\n")).toContain(
      "commitment localPayloadSent: DOES NOT MATCH",
    );
    expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
  });

  test("warnings are reported as notes", () => {
    const { lines } = formatVerificationReport(report("incomplete"), [
      firstPartyNote("a duplicate identifier value"),
    ]);
    expect(lines.join("\n")).toContain("note: a duplicate identifier value");
  });

  test("a note longer than the per-value cap reaches the terminal whole", () => {
    const note = firstPartyNote("x".repeat(DEFAULT_MAX_DISPLAY_LENGTH + 200));
    const { lines } = formatVerificationReport(report("incomplete"), [note]);
    expect(lines.join("\n")).toContain(`note: ${note}`);
    expect(lines.join("\n")).not.toContain(DISPLAY_TRUNCATION_MARKER);
  });

  test("a warning with control bytes is sanitized before display", () => {
    // A reconstruction warning interpolates a column name drawn from the
    // supplied files; a crafted name holding an ANSI/control sequence must be
    // neutralized at the display boundary, not echoed to the terminal raw.
    const esc = String.fromCharCode(0x1b);
    const bel = String.fromCharCode(0x07);
    const { lines } = formatVerificationReport(report("incomplete"), [
      firstPartyNote(
        'the identifier column "a' +
          esc +
          "[31m" +
          bel +
          '" has duplicate values',
      ),
    ]);
    const out = lines.join("\n");
    // The raw ESC and BEL bytes are replaced with visible escapes, never emitted.
    expect(out).not.toContain(esc);
    expect(out).not.toContain(bel);
    expect(out).toContain("note:");
  });
});

describe("formatVerificationReport: the recorded result size", () => {
  const sized = (
    resultSize: RecordVerificationReport["resultSize"],
  ): RecordVerificationReport => ({
    outcome: resultSize === "mismatch" ? "failed" : "incomplete",
    termsHash: "not-checked",
    commitments: {
      localPayloadSent: "verified",
      partnerPayloadReceived: "verified",
      associationTable: resultSize === "verified" ? "verified" : "not-supplied",
    },
    ...(resultSize !== undefined ? { resultSize } : {}),
  });

  test("a record stating no size gets no line at all", () => {
    const { lines } = formatVerificationReport(sized(undefined), []);
    expect(lines.join("\n")).not.toContain("result size:");
  });

  test("a matching size is reported against the table it counts", () => {
    const { lines } = formatVerificationReport(sized("verified"), []);
    expect(lines.join("\n")).toContain(
      "result size: matches the matched-pairs table it counts",
    );
  });

  test("a mismatching size names the recorded figure as the fault", () => {
    const { lines, exitCode } = formatVerificationReport(sized("mismatch"), []);
    const out = lines.join("\n");
    // Its own line, distinct from every commitment line: the figure is what
    // disagrees, and the operator is not sent looking at their own files.
    expect(out).toContain("result size: DOES NOT MATCH");
    expect(out).toContain(
      "the recorded figure is what disagrees, not the data",
    );
    expect(out).not.toContain("commitment associationTable: DOES NOT MATCH");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
  });

  test("an unchecked size names what would let it be recounted", () => {
    const { lines, exitCode } = formatVerificationReport(
      sized("not-supplied"),
      [],
    );
    expect(lines.join("\n")).toContain(
      "result size: not checked (re-supply the result file",
    );
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });

  test("a size with no pairing behind it is not checked, never verified", () => {
    const { lines, exitCode } = formatVerificationReport(
      sized("unopenable"),
      [],
    );
    const out = lines.join("\n");
    expect(out).toContain("result size: not checked (no matched pairs to");
    // Each way a figure ends up with no pair count behind it is named, so the
    // line is not treated as the one cause the matched-pairs line above explains.
    expect(out).toContain("the matched-pairs line above names the cause");
    expect(out).toContain("is not shaped as a pairing has no count");
    expect(out).toContain("count-only exchange records no such table at all");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });

  // The recorded figure alone at fault is the one failure the record's own
  // artifacts settle: a re-supplied file that did not belong to this exchange
  // fails the pairing's commitment first, so the headline states what happened
  // instead of offering the operator two causes to choose between.
  const onlyTheSizeFailed: RecordVerificationReport = {
    outcome: "failed",
    termsHash: "verified",
    commitments: {
      localPayloadSent: "verified",
      partnerPayloadReceived: "verified",
      associationTable: "verified",
    },
    resultSize: "mismatch",
  };

  test("a result-size-only failure names the record, dropping the hedge", () => {
    const { lines, exitCode } = formatVerificationReport(onlyTheSizeFailed, []);
    expect(lines[0]).toMatch(/^VERIFICATION FAILED/);
    expect(lines[0]).toContain("the record was altered");
    expect(lines[0]).toContain("The files you supplied check out");
    expect(lines[0]).not.toContain("Either the exchange record was altered");
    expect(lines[0]).not.toContain("is not from this exchange");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
  });

  test("a commitment failing alongside the size keeps the two-cause headline", () => {
    const { lines } = formatVerificationReport(
      {
        ...onlyTheSizeFailed,
        commitments: {
          ...onlyTheSizeFailed.commitments,
          partnerPayloadReceived: "mismatch",
        },
      },
      [],
    );
    expect(lines[0]).toContain("Either the exchange record was altered");
    expect(lines[0]).toContain("is not from this exchange");
  });

  test("an unchecked terms hash keeps the two-cause headline", () => {
    // The headline asserts the rest of the record checked out, so it is not
    // reached while any element is merely unchecked rather than verified.
    const { lines } = formatVerificationReport(
      { ...onlyTheSizeFailed, termsHash: "not-checked" },
      [],
    );
    expect(lines[0]).toContain("Either the exchange record was altered");
  });
});

describe("formatVerificationReport: a result file from another run", () => {
  // What a later run's result checked against an earlier record yields: the
  // agreed terms re-derive, and the commitments the files reproduce do not.
  const laterRunResult: RecordVerificationReport = {
    outcome: "failed",
    termsHash: "verified",
    commitments: {
      localPayloadSent: "mismatch",
      partnerPayloadReceived: "verified",
      associationTable: "mismatch",
    },
    resultSize: "unopenable",
  };

  test("leads with the result not belonging to this run, and exits 65", () => {
    const { lines, exitCode } = formatVerificationReport(laterRunResult, []);
    expect(lines[0]).toBe(RESULT_FROM_ANOTHER_RUN_HEADLINE);
    expect(lines[0]).toContain("is not from this exchange record's run");
    expect(lines[0]).not.toContain("Either the exchange record was altered");
    expect(lines.join("\n")).toContain(
      "commitment associationTable: DOES NOT MATCH",
    );
    expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
  });

  test("a received payload that does not reproduce is the same case", () => {
    const { lines } = formatVerificationReport(
      {
        outcome: "failed",
        termsHash: "verified",
        commitments: {
          localPayloadSent: "verified",
          partnerPayloadReceived: "mismatch",
        },
      },
      [],
    );
    expect(lines[0]).toBe(RESULT_FROM_ANOTHER_RUN_HEADLINE);
  });

  test("a failed signature check withholds it for the two-cause headline", () => {
    const { lines } = formatVerificationReport(
      laterRunResult,
      [],
      true,
      undefined,
      true,
    );
    expect(lines[0]).not.toBe(RESULT_FROM_ANOTHER_RUN_HEADLINE);
    expect(lines[0]).toContain("Either the exchange record was altered");
  });

  test.each<[string, Partial<RecordVerificationReport>]>([
    ["the terms hash was not checked", { termsHash: "not-checked" }],
    ["the terms hash does not match", { termsHash: "mismatch" }],
    [
      "only the sent payload, which the input reproduces, failed",
      {
        commitments: {
          localPayloadSent: "mismatch",
          partnerPayloadReceived: "verified",
          associationTable: "verified",
        },
        resultSize: "verified",
      },
    ],
    [
      "a commitment could not be opened",
      {
        commitments: {
          localPayloadSent: "unopenable",
          partnerPayloadReceived: "verified",
          associationTable: "mismatch",
        },
      },
    ],
  ])("keeps the two-cause headline when %s", (_case, overrides) => {
    const { lines, exitCode } = formatVerificationReport(
      { ...laterRunResult, ...overrides },
      [],
    );
    expect(lines[0]).toContain("Either the exchange record was altered");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
  });
});

describe("formatSignedRecordReport", () => {
  const party = (
    role: SignedReceiptPartyReport["role"],
    overrides: Partial<SignedReceiptPartyReport> = {},
  ): SignedReceiptPartyReport => ({
    role,
    identity: `Party ${role === "initiator" ? "A" : "B"}`,
    fingerprint:
      role === "initiator" ? "Zm9vZmluZ2VycHJpbnQ" : "YmFyZmluZ2VycHJpbnQ",
    certificateBinding: "verified",
    signature: "verified",
    signatureAlgorithms: "ecdsa-p256",
    certificateAnchor: role === "responder" ? "partner-pin" : "local-identity",
    assertedIdentity: "verified",
    ...overrides,
  });
  const report = (
    overrides: Partial<DualSignedRecordVerificationReport> = {},
  ): DualSignedRecordVerificationReport => ({
    outcome: "verified",
    initiator: party("initiator"),
    responder: party("responder"),
    pinnedFingerprints: "matched",
    pinnedMatchedRoles: [],
    localIdentity: "matched",
    termsHash: "verified",
    runBinding: "verified",
    binder: "YmluZGVy",
    ...overrides,
  });

  test("a verified record names both parties and exits 0", () => {
    const { lines, exitCode } = formatSignedRecordReport(report());
    const out = lines.join("\n");
    expect(lines[0]).toMatch(/^SIGNED RECEIPT VERIFIED/);
    expect(out).toContain("initiator: Party A");
    expect(out).toContain("responder: Party B");
    expect(out).toContain("matches a fingerprint you supplied");
    expect(exitCode).toBe(0);
  });

  test("a verified record states what anchored each certificate", () => {
    // A verified verdict speaks for both slots, so it says what tied each of
    // them to a party known outside the record rather than naming one and
    // leaving the reader to weigh the other.
    const { lines } = formatSignedRecordReport(report());
    expect(lines[0]).toBe(
      "SIGNED RECEIPT VERIFIED: every check below passed. Both signatures " +
        "verify, and something outside the receipt anchors each certificate: " +
        "the initiator's by your own signing key, and the responder's by " +
        "a fingerprint you supplied.",
    );
    const out = lines.join("\n");
    expect(out).toContain("is your own signing key's certificate");
    expect(out).not.toContain("not anchored");
  });

  test("one anchored certificate is graded incomplete and names the unanchored slot", () => {
    // The slot nothing outside the record reaches is the one a reader must weigh,
    // so the verdict names it in the headline and says what would anchor it.
    const { lines, exitCode } = formatSignedRecordReport(
      report({
        outcome: "incomplete",
        initiator: party("initiator", { certificateAnchor: "unanchored" }),
        localIdentity: "not-supplied",
      }),
    );
    expect(lines[0]).toBe(
      "SIGNED RECEIPT INCOMPLETE: no check failed, but some could not run, " +
        "so the signed receipt is not fully verified. Nothing you supplied " +
        "confirms who holds the initiator's certificate.",
    );
    const out = lines.join("\n");
    // No signing identity was supplied, so nothing was compared against this
    // certificate to rule out its being the operator's own: the line says what
    // the run did check, and no more.
    expect(out).toContain(
      "not anchored - nothing you supplied confirms whose certificate this " +
        "is (no fingerprint you supplied matches it)",
    );
    expect(out).not.toContain("your own certificate");
    expect(out).toContain(
      "to confirm who holds the initiator's certificate, pass that party's " +
        "fingerprint",
    );
    expect(out).toContain("--identity-file");
    // Short of verified is not a failure: the incomplete code, not 65.
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });

  test("an unanchored slot a pinned value does match is not reported as matching none", () => {
    // Both slots hold one certificate, so the pin that anchored the responder's
    // slot matches the initiator's certificate too: what leaves that slot
    // unanchored is each value claiming a single slot, not a pin that missed.
    const { lines } = formatSignedRecordReport(
      report({
        outcome: "incomplete",
        initiator: party("initiator", {
          certificateAnchor: "unanchored",
          fingerprint: "YmFyZmluZ2VycHJpbnQ",
        }),
        pinnedMatchedRoles: ["initiator", "responder"],
        localIdentity: "not-supplied",
      }),
    );
    const out = lines.join("\n");
    expect(out).toContain(
      "not anchored - nothing you supplied confirms whose certificate this is",
    );
    expect(out).not.toContain("no fingerprint you supplied matches it");
  });

  test("an unanchored slot names your own identity only once one was compared", () => {
    // The identity was resolved and reached neither certificate, so this slot's
    // certificate is not the operator's -- a clause the report supports here and
    // withholds when no identity was ever compared.
    const { lines } = formatSignedRecordReport(
      report({
        outcome: "incomplete",
        initiator: party("initiator", { certificateAnchor: "unanchored" }),
        localIdentity: "unmatched",
        localIdentitySource: "resolved",
      }),
      { localTerms: true, partnerTerms: true },
    );
    expect(lines.join("\n")).toContain(
      "not anchored - nothing you supplied confirms whose certificate this " +
        "is (no fingerprint you supplied matches it, and it is not your own " +
        "certificate)",
    );
  });

  test("a certificate with no computable fingerprint says so rather than leaving a blank", () => {
    // The verdict reports no fingerprint for a certificate whose canonical bytes
    // cannot be produced, so the line states that instead of printing a label
    // with nothing after it where a fingerprint belongs.
    const { lines } = formatSignedRecordReport(
      report({
        outcome: "failed",
        initiator: party("initiator", {
          fingerprint: "",
          certificateBinding: "failed",
        }),
      }),
    );
    const out = lines.join("\n");
    expect(out).toContain("certificate fingerprint could not be computed:");
    expect(out).not.toContain("certificate fingerprint :");
  });

  test("a failed outcome has no note asserting the signatures verified", () => {
    const failed = report();
    failed.outcome = "failed";
    failed.responder.signature = "failed";
    const anchoredOut = formatSignedRecordReport(failed).lines.join("\n");
    expect(anchoredOut).not.toContain("signatures verify against");
    expect(anchoredOut).not.toContain("shows that the pinned party signed it");

    failed.initiator.certificateAnchor = "unanchored";
    failed.responder.certificateAnchor = "unanchored";
    failed.pinnedFingerprints = "not-supplied";
    failed.localIdentity = "not-supplied";
    const unanchoredOut = formatSignedRecordReport(failed).lines.join("\n");
    expect(unanchoredOut).not.toContain("signatures verify against");
    expect(unanchoredOut).toContain("whose certificates these are");
  });

  test("a pinned value reaching neither certificate is named as the failure", () => {
    const { lines, exitCode } = formatSignedRecordReport(
      report({
        outcome: "failed",
        initiator: party("initiator", { certificateAnchor: "unanchored" }),
        responder: party("responder", { certificateAnchor: "unanchored" }),
        pinnedFingerprints: "unmatched",
        pinnedMatchedRoles: [],
        localIdentity: "not-supplied",
      }),
    );
    expect(lines.join("\n")).toContain(
      "a fingerprint you supplied matches NEITHER certificate in this signed " +
        "receipt, so this receipt is not from that party, or that party " +
        "signed it with an earlier key.",
    );
    // A pinned value that reached nothing is not the same as none supplied, and
    // the line answering it is not followed by advice to supply one.
    expect(lines.join("\n")).not.toContain("whose certificates these are");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
  });

  test("a named signing identity reaching neither certificate is named as the failure", () => {
    const { lines } = formatSignedRecordReport(
      report({
        outcome: "failed",
        initiator: party("initiator", { certificateAnchor: "unanchored" }),
        localIdentity: "unmatched",
        localIdentitySource: "named",
      }),
      { localTerms: true, partnerTerms: true },
    );
    expect(lines.join("\n")).toContain(
      "the signing key you named matches NEITHER certificate",
    );
  });

  test("a signing identity found rather than named is a note, not a failure line", () => {
    const { lines, exitCode } = formatSignedRecordReport(
      report({
        outcome: "incomplete",
        initiator: party("initiator", { certificateAnchor: "unanchored" }),
        localIdentity: "unmatched",
        localIdentitySource: "resolved",
      }),
      { localTerms: true, partnerTerms: true },
    );
    const out = lines.join("\n");
    expect(out).toContain(
      "note: your own signing key matches neither certificate in this " +
        "signed receipt, so it anchors neither. You were not a party to this " +
        "exchange, or you have made a new signing key since.",
    );
    expect(out).not.toContain("NEITHER certificate");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });

  test("the binder is reported as covered but never recomputed", () => {
    const { lines } = formatSignedRecordReport(report());
    expect(lines.join("\n")).toContain(
      "run identifier YmluZGVy: both signatures cover it. It cannot be " +
        "recomputed here",
    );
  });

  test("a paired receipt and record are reported as the same run", () => {
    const { lines, exitCode } = formatSignedRecordReport(report());
    expect(lines.join("\n")).toContain(
      "receipt-record pairing: this receipt and this exchange record are " +
        "from the same run",
    );
    expect(exitCode).toBe(0);
  });

  test("a cross-run pairing failure names itself, not a signature or an anchor", () => {
    // The distinguishing requirement: an operator reading this must not confuse it
    // with a bad signature, a wrong identity, or a certificate nothing anchors.
    const { lines, exitCode } = formatSignedRecordReport(
      report({ outcome: "failed", runBinding: "mismatch" }),
    );
    const out = lines.join("\n");
    expect(out).toContain(
      "receipt-record pairing: DOES NOT MATCH: the receipt and the exchange " +
        "record hold different run identifiers",
    );
    expect(out).toContain("so they are from different runs");
    // The checks that did pass are still reported as passing.
    expect(out).toContain("receipt signature: verifies over this receipt's");
    expect(out).toContain("asserted identity: matches an identity expected");
    expect(out).toContain("matches a fingerprint you supplied");
    // And the operator is told how to pair them.
    expect(out).toContain("so pair them by that timestamp");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
  });

  test("a record of an unsigned run says so rather than reporting a mismatch", () => {
    const { lines, exitCode } = formatSignedRecordReport(
      report({ outcome: "failed", runBinding: "unpaired" }),
    );
    const out = lines.join("\n");
    expect(out).toContain(
      "receipt-record pairing: the exchange record holds no run identifier",
    );
    expect(out).toContain("produced no signed receipt");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
  });

  test("a receipt verified with no record names the invocation that pairs it", () => {
    const { lines, exitCode } = formatSignedRecordReport(
      report({ outcome: "incomplete", runBinding: "not-checked" }),
    );
    const out = lines.join("\n");
    expect(out).toContain("receipt-record pairing: not checked");
    expect(out).toContain(
      "name this exchange's record as <record> and pass this file with " +
        "--signed-record",
    );
    // Short of verified, but not a failure: the holder of one artifact is not
    // accused of anything.
    expect(lines[0]).toMatch(/^SIGNED RECEIPT INCOMPLETE/);
    expect(out).not.toContain("so pair them by that timestamp");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });

  test("a run anchoring neither certificate is incomplete and says trust is not established", () => {
    const { lines, exitCode } = formatSignedRecordReport(
      report({
        outcome: "incomplete",
        initiator: party("initiator", { certificateAnchor: "unanchored" }),
        responder: party("responder", { certificateAnchor: "unanchored" }),
        pinnedFingerprints: "not-supplied",
        pinnedMatchedRoles: [],
        localIdentity: "not-supplied",
        termsHash: "not-checked",
      }),
    );
    expect(lines[0]).toMatch(/^SIGNED RECEIPT INCOMPLETE/);
    expect(lines.join("\n")).toContain(
      "nothing you supplied confirms whose certificates these are. Pass your " +
        "partner's fingerprint with --partner-fingerprint",
    );
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });

  test("each failure class is named distinctly and exits 65", () => {
    const { lines, exitCode } = formatSignedRecordReport(
      report({
        outcome: "failed",
        initiator: party("initiator", {
          signature: "failed",
          certificateBinding: "failed",
        }),
        responder: party("responder", {
          certificateAnchor: "unanchored",
          assertedIdentity: "mismatch",
        }),
        pinnedFingerprints: "unmatched",
        pinnedMatchedRoles: [],
        termsHash: "mismatch",
      }),
    );
    const out = lines.join("\n");
    expect(lines[0]).toMatch(/^SIGNED RECEIPT VERIFICATION FAILED/);
    expect(out).toContain("receipt signature: DOES NOT VERIFY");
    expect(out).toContain("SELF-SIGNATURE DOES NOT VERIFY");
    expect(out).toContain("matches NEITHER certificate in this signed receipt");
    expect(out).toContain(
      "asserted identity: DOES NOT MATCH an identity expected",
    );
    expect(out).toContain("agreed-terms hash: DOES NOT MATCH");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
  });

  test("a verified verdict over an unanchored certificate is refused, not phrased", () => {
    // The verifier reaches `verified` only once both certificates are anchored,
    // so the headline's "anchored by ..." clause always has a source to name for
    // each slot. Were that to stop holding, the sentence would claim an anchor
    // that does not exist: the report fails loudly here instead of overstating
    // the evidence.
    expect(() =>
      formatSignedRecordReport(
        report({
          initiator: party("initiator", { certificateAnchor: "unanchored" }),
        }),
      ),
    ).toThrow(/leaves the initiator's certificate unanchored/);
  });

  test("a not-checked line names an input still missing, not one already passed", () => {
    // A config was named and defines no linkage_terms, so directing the operator
    // at --config-file would send them back to the file they already passed.
    const { lines } = formatSignedRecordReport(
      report({ outcome: "incomplete", termsHash: "not-checked" }),
      {
        configFile: "/tmp/alcove.yaml",
        localTerms: false,
        partnerTerms: true,
      },
    );
    const out = lines.join("\n");
    expect(out).toContain(
      "agreed-terms hash: not checked (pass the exchange record, or your terms " +
        "with a --config-file that defines linkage_terms beside your own " +
        "copy of the signed receipt)",
    );
    expect(out).not.toContain("or --config-file and");
    // The note explaining that config sits with the line it explains.
    const termsAt = lines.findIndex((line) =>
      line.includes("agreed-terms hash:"),
    );
    expect(lines[termsAt + 1]).toContain(
      "defines no linkage_terms, so it supplied no terms for this check",
    );
  });

  test("record-held text with control bytes is sanitized before display", () => {
    // The identity and the binder both come out of the record verbatim -- the
    // identity free text chosen by whoever minted the certificate, the binder a
    // value only the two parties could derive -- and an auditor may be handed
    // that record by anyone: both are neutralized at this display boundary
    // rather than echoed to the terminal raw.
    const esc = String.fromCharCode(0x1b);
    const { lines } = formatSignedRecordReport(
      report({
        initiator: party("initiator", { identity: `A${esc}[31m` }),
        binder: `YmluZGVy${esc}[2J`,
      }),
    );
    const out = lines.join("\n");
    expect(out).not.toContain(esc);
    expect(out).toContain("initiator: A");
    expect(out).toContain("run identifier YmluZGVy");
  });

  test("each party states the algorithms it signs with", () => {
    const out = formatSignedRecordReport(
      report({
        initiator: party("initiator", {
          signatureAlgorithms: "ecdsa-p256-and-ml-dsa-87",
        }),
      }),
    ).lines.join("\n");
    expect(out).toContain("signs with: ECDSA P-256 and ML-DSA-87");
    expect(out).toContain("signs with: ECDSA P-256 alone");
  });

  test("ML-DSA-87 signatures not checked hold the verdict at incomplete and name the remedy", () => {
    const { lines, exitCode } = formatSignedRecordReport(
      report({
        outcome: "incomplete",
        initiator: party("initiator", {
          signatureAlgorithms: "ecdsa-p256-and-ml-dsa-87",
          certificateBinding: "ml-dsa-87-not-checked",
          signature: "ml-dsa-87-not-checked",
        }),
      }),
    );
    const out = lines.join("\n");
    expect(lines[0]).toMatch(/^SIGNED RECEIPT INCOMPLETE/);
    expect(out).toContain(
      "ECDSA self-signature verifies; the ML-DSA-87 self-signature was not " +
        "checked",
    );
    expect(out).toContain("the ML-DSA-87 signature was not checked");
    expect(out).toContain(
      "verify the receipt where ML-DSA-87 is verified: with alcove " +
        "record verify from the standard Alcove image, not the -fips one",
    );
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });
});

describe("builder", () => {
  // The builder only chains, so a recorder standing in for yargs collects each
  // option's help text without the parser.
  function optionDescriptions(): Record<string, string> {
    const described: Record<string, string> = {};
    const recorder = {
      usage: () => recorder,
      parserConfiguration: () => recorder,
      middleware: () => recorder,
      demandCommand: () => recorder,
      demandOption: () => recorder,
      positional: () => recorder,
      option: (name: string, config: { describe: string }) => {
        described[name] = config.describe;
        return recorder;
      },
    };
    builder(recorder as unknown as Argv);
    return described;
  }

  test("the anchoring options' help states what a verified verdict takes", () => {
    // The spec rule is that a verified verdict means both certificates were
    // anchored; help that promised less would send an operator looking for the
    // verdict their one pin cannot reach.
    const described = optionDescriptions();
    expect(described["partner-fingerprint"]).toContain(
      "a verified verdict needs both certificates anchored",
    );
    expect(described["partner-fingerprint"]).toContain("Repeat it");
    expect(described["identity-file"]).toContain(
      "anchors your own certificate in the signed receipt",
    );
  });
});

describe("reading a signed receipt", () => {
  test("reads a signed receipt back", async () => {
    const path = await writeSignedRecord(tmp());
    expect(readSignedRecordFile(path).record.version).toBe(
      SIGNED_RECEIPT_V2_VERSION,
    );
  });

  test("rejects an unrecognized signed-record version with a clear error", async () => {
    const dir = tmp();
    const path = await writeSignedRecord(dir);
    const bumped = {
      ...JSON.parse(readFileSync(path, "utf8")),
      version: "alcove-signed-receipt/v10",
    };
    const bumpedPath = join(dir, "bumped.json");
    writeFileSync(bumpedPath, JSON.stringify(bumped, null, 2));
    expect(() => readSignedRecordFile(bumpedPath)).toThrow(UsageError);
    expect(() => readSignedRecordFile(bumpedPath)).toThrow(
      /unrecognized version/,
    );
  });

  test("the positional dispatches on the artifact's version", async () => {
    const dir = tmp();
    const { record } = await buildExchangeRecord(baseInputs);
    const recordPath = join(dir, "rec.json");
    writeFileSync(recordPath, serializeExchangeRecord(record));
    expect(readVerifiableArtifact(recordPath).kind).toBe("record");
    expect(readVerifiableArtifact(await writeSignedRecord(dir)).kind).toBe(
      "signed",
    );
  });

  test("a version that is neither artifact is rejected naming both", async () => {
    const dir = tmp();
    const path = join(dir, "other.json");
    writeFileSync(path, JSON.stringify({ version: "something-else/v1" }));
    expect(() => readVerifiableArtifact(path)).toThrow(UsageError);
    expect(() => readVerifiableArtifact(path)).toThrow(
      `recognizes ${EXCHANGE_RECORD_VERSION} or alcove-exchange-record/v1 (an exchange record) and ` +
        `${SIGNED_RECEIPT_V2_VERSION} or ${SIGNED_RECEIPT_VERSION} (a signed receipt)`,
    );
    // A version of neither family earns no receipt-format remedy: nothing says
    // the file is a receipt at all.
    expect(() => readVerifiableArtifact(path)).not.toThrow(
      /from its exchange record/,
    );
  });
});

describe("the config's signing block", () => {
  const writeConfig = (dir: string, body: string): string => {
    const path = join(dir, "alcove.yaml");
    writeFileSync(path, body);
    return path;
  };
  const pinIn = (configFile: string | undefined) =>
    pinnedFingerprintFrom(readVerificationConfig(configFile)?.signing);

  test("reads signing.partner_fingerprint", async () => {
    const identity = await generateSigningIdentity("Party B");
    const fingerprint = await computeCertificateFingerprint(
      identity.certificate,
    );
    const path = writeConfig(
      tmp(),
      `signing:\n  mode: certificate\n  partner_fingerprint: ${fingerprint}\n`,
    );
    expect(pinIn(path)).toBe(fingerprint);
  });

  test("no signing block and no config named each yield no pin", () => {
    const dir = tmp();
    expect(pinIn(writeConfig(dir, "linkage_terms:\n"))).toBeUndefined();
    expect(pinIn(undefined)).toBeUndefined();
  });

  test("a config path named on the command line must exist", () => {
    // Mapping the missing file to "no pin" would verify a typo'd path unpinned
    // and report the fingerprint trust as merely not established.
    const path = join(tmp(), "absent.yaml");
    expect(() => pinIn(path)).toThrow(UsageError);
    expect(() => pinIn(path)).toThrow(/absent\.yaml does not exist/);
  });

  test("a malformed pin is a usage error, not a silent mismatch later", () => {
    // A pin that cannot be a fingerprint would otherwise be indistinguishable
    // from a partner whose certificate does not match.
    const path = writeConfig(
      tmp(),
      "signing:\n  mode: certificate\n  partner_fingerprint: too-short\n",
    );
    expect(() => pinIn(path)).toThrow(UsageError);
    expect(() => pinIn(path)).toThrow(/not a certificate fingerprint/);
  });
});

describe("readExchangeRecordFile / readVerificationKeysFile", () => {
  test("read a valid record and keys back", async () => {
    const dir = tmp();
    const { record, keys } = await buildExchangeRecord(baseInputs);
    const recPath = join(dir, "rec.json");
    const keysPath = join(dir, "rec.keys.json");
    writeFileSync(recPath, serializeExchangeRecord(record));
    writeFileSync(keysPath, serializeVerificationKeys(keys));
    expect(readExchangeRecordFile(recPath).version).toBe(record.version);
    expect(readVerificationKeysFile(keysPath).version).toBe(keys.version);
  });

  test("reject an unrecognized record version with a clear error", async () => {
    // The version a record written before the run binder has: refused here,
    // naming the version this build recognizes, rather than treated as a record
    // whose absent binder leaves a receipt unpaired.
    const dir = tmp();
    const { record } = await buildExchangeRecord(baseInputs);
    const bumped = { ...record, version: "alcove-exchange-record/v0" };
    const recPath = join(dir, "rec.json");
    writeFileSync(recPath, JSON.stringify(bumped, null, 2));
    expect(() => readExchangeRecordFile(recPath)).toThrow(UsageError);
    expect(() => readExchangeRecordFile(recPath)).toThrow(
      `unrecognized version; this build recognizes ${EXCHANGE_RECORD_VERSION}`,
    );
    expect(refusalOf(() => readExchangeRecordFile(recPath))).toContain(
      "the version the file states: alcove-exchange-record/v0",
    );
  });

  test("reject a record at a later version than this build's, naming the version", async () => {
    // Refused on its version rather than reported as a terms mismatch.
    const dir = tmp();
    const { record } = await buildExchangeRecord(baseInputs);
    const later = { ...record, version: "alcove-exchange-record/v9" };
    const recPath = join(dir, "rec.json");
    writeFileSync(recPath, JSON.stringify(later, null, 2));
    expect(() => readExchangeRecordFile(recPath)).toThrow(
      `unrecognized version; this build recognizes ${EXCHANGE_RECORD_VERSION}`,
    );
    expect(refusalOf(() => readExchangeRecordFile(recPath))).toContain(
      "the version the file states: alcove-exchange-record/v9",
    );
  });

  test("reject an unrecognized keys version with a clear error", async () => {
    const dir = tmp();
    const { keys } = await buildExchangeRecord(baseInputs);
    const bumped = { ...keys, version: "alcove-exchange-keys/v3" };
    const keysPath = join(dir, "rec.keys.json");
    writeFileSync(keysPath, JSON.stringify(bumped, null, 2));
    expect(() => readVerificationKeysFile(keysPath)).toThrow(
      /unrecognized version/,
    );
  });

  test.each<[string, (path: string) => unknown, string]>([
    [
      "the record positional",
      readVerifiableArtifact,
      "alcove-exchange-record/v2 or alcove-exchange-record/v1 (an exchange " +
        "record) and alcove-signed-receipt/v2 or alcove-signed-receipt/v1 (a " +
        "signed receipt)",
    ],
    [
      "an exchange record",
      readExchangeRecordFile,
      "alcove-exchange-record/v2 or alcove-exchange-record/v1",
    ],
    [
      "--signed-record",
      readSignedRecordFile,
      "alcove-signed-receipt/v2 or alcove-signed-receipt/v1",
    ],
    ["the keys file", readVerificationKeysFile, "alcove-exchange-keys/v1"],
  ])(
    "%s: the versions read and the next step are shown whatever version the file states",
    (_place, read, recognized) => {
      const remedy =
        "Check that it is the file you meant, or verify it with the version " +
        "of Alcove that wrote it";
      const receiptRemedy =
        "A signed receipt of another format is not read: verify that run " +
        "from its exchange record";
      const path = join(tmp(), "file.json");
      const esc = String.fromCharCode(0x1b);
      for (const [version, nextStep] of [
        ["x", remedy],
        [`${esc}[31m${"v".repeat(2000)}`, remedy],
        [`alcove-signed-receipt/${"9".repeat(2000)}`, receiptRemedy],
        [undefined, remedy],
        [7, remedy],
      ] as const) {
        writeFileSync(path, JSON.stringify({ version }));
        const shown = refusalOf(() => read(path));
        expect(shown).toContain(
          `file ${path} has an unrecognized version; this build recognizes ${recognized}. ${nextStep}`,
        );
        expect(shown).not.toContain(esc);
        expect(shown).toContain(
          typeof version === "string"
            ? `the version the file states: ${version.startsWith(esc) ? "\\x1b[31m" : version.slice(0, 20)}`
            : "the file states no version",
        );
        if (typeof version === "string" && version.length > 2000)
          expect(shown).toContain(DISPLAY_TRUNCATION_MARKER);
      }
    },
  );
});

test("a readable signed receipt passed as the keys file is not called one of another format", async () => {
  const path = await writeSignedRecord(tmp());
  const refused = refusalOf(() => readVerificationKeysFile(path));
  expect(refused).toContain("Check that it is the file you meant");
  expect(refused).not.toContain("signed receipt of another format");
});

describe("handler", () => {
  // Drive the command as yargs would: process.exit is stubbed so a usage error
  // does not end the worker, the verdict is read off console.log, and the error
  // line off the stderr sink the handler's logging installs.
  async function runVerify(options: Record<string, unknown>): Promise<{
    stdout: string;
    stderr: string;
    exits: unknown[];
    exitCode: typeof process.exitCode;
  }> {
    const { stderrWrites, restore } = captureStdio();
    const stdoutLines: string[] = [];
    const logSpy = vi
      .spyOn(console, "log")
      .mockImplementation((...args: unknown[]) => {
        stdoutLines.push(args.map((arg) => String(arg)).join(" "));
      });
    const exit = captureProcessExit();
    const previousExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      await runToExit(() =>
        handler(argv({ "log-level": "error", ...options })),
      );
      // Collected before the finally block restores the spies, which clears the
      // calls they recorded.
      return {
        stdout: stdoutLines.join("\n"),
        stderr: stderrWrites.join(""),
        exits: exit.mock.calls.map((call) => call[0]),
        exitCode: process.exitCode,
      };
    } finally {
      process.exitCode = previousExitCode;
      exit.mockRestore();
      logSpy.mockRestore();
      restore();
    }
  }

  /** Both artifacts of one exchange -- the record with its keys file beside it,
   * and the signed receipt holding that exchange's agreed-terms hash -- plus
   * the responder's fingerprint (the pin a verifier holds for its partner), the
   * initiator's (what an auditor holding both would pin), and the path to the
   * initiator's own signing identity, which anchors its own slot. */
  async function exchangeArtifacts(
    recordOverrides: Partial<ExchangeRecordInputs> = {},
  ): Promise<{
    recordPath: string;
    signedPath: string;
    identityPath: string;
    pin: string;
    ownFingerprint: string;
  }> {
    const dir = tmp();
    const { record, keys } = await buildExchangeRecord({
      ...baseInputs,
      ...recordOverrides,
    });
    const recordPath = join(dir, "rec.json");
    writeFileSync(recordPath, serializeExchangeRecord(record));
    writeFileSync(join(dir, "rec.keys.json"), serializeVerificationKeys(keys));
    const signedPath = await writeSignedRecord(dir, {
      ...receiptContent,
      termsHash: record.termsHash,
    });
    const signed = readSignedRecordFile(signedPath).record;
    const [pin, ownFingerprint] = await Promise.all([
      computeCertificateFingerprint(signed.responder.certificate),
      computeCertificateFingerprint(signed.initiator.certificate),
    ]);
    return {
      recordPath,
      signedPath,
      identityPath: join(dir, "identity.json"),
      pin,
      ownFingerprint,
    };
  }

  /** {@link exchangeArtifacts} with the record as version 1 states it, which
   * holds no terms. */
  async function versionOneArtifacts(
    recordOverrides: Partial<ExchangeRecordInputs> = {},
  ): ReturnType<typeof exchangeArtifacts> {
    const artifacts = await exchangeArtifacts(recordOverrides);
    const record = readExchangeRecordFile(artifacts.recordPath);
    writeFileSync(
      artifacts.recordPath,
      JSON.stringify(exchangeRecordWithoutTerms(record)),
    );
    return artifacts;
  }

  /** A YAML document in its own directory, for the file --config-file names. */
  const writeYaml = (body: string, name = "alcove.yaml"): string => {
    const path = join(tmp(), name);
    writeFileSync(path, body);
    return path;
  };

  const writeAgreedTerms = (
    recordPath: string,
    overrides: Partial<AgreedTermsFile> = {},
  ): void =>
    writeFileSync(
      recordPath.replace(/\.json$/, ".terms.json"),
      JSON.stringify({
        version: AGREED_TERMS_VERSION,
        localTerms: baseInputs.localTerms,
        partnerTerms: baseInputs.partnerTerms,
        ...overrides,
      }),
    );

  /** The remedy naming where a record's agreed-terms file goes. */
  const saveTermsFile = (recordPath: string): string =>
    "save either party's agreed-terms file as " +
    recordPath.replace(/\.json$/, ".terms.json");

  test("a signed receipt positional refuses --signed-record", async () => {
    const { signedPath } = await exchangeArtifacts();
    const { stdout, stderr, exits } = await runVerify({
      record: signedPath,
      "signed-record": signedPath,
    });
    expect(exits).toEqual([64]);
    expect(stderr).toContain("already a signed receipt");
    expect(stdout).toBe("");
  });

  test("a received and a sent column verify whatever their names are", async () => {
    const names = ["first_name", "__proto__", "__parsed_extra"];
    const dir = tmp();
    const prepareFile = async (identity: string, file: string) => {
      const path = join(dir, file);
      writeFileSync(
        path,
        `${names.join(",")}\nCarol,${identity} note,${identity} extra\n`,
      );
      const { rawRows } = await loadInputRows(path);
      const prepared = prepareForExchange(
        {
          linkageTerms: {
            version: "1.0.0",
            identity,
            date: "2026-01-01",
            algorithm: "psi",
            linkageStrategy: "cascade",
            output: { expectsOutput: true, shareWithPartner: true },
            deduplicate: false,
            linkageFields: [{ name: "first_name", type: "first_name" }],
            linkageKeys: [
              { name: "First name", elements: [{ field: "first_name" }] },
            ],
          },
          metadata: [
            {
              name: "first_name",
              type: "first_name",
              role: "linkage",
              isPayload: false,
            },
            ...names.slice(1).map((name) => ({
              name,
              type: "other" as const,
              role: "payload" as const,
              isPayload: true,
            })),
          ],
        },
        identity,
        rawRows,
        names,
      );
      return { path, prepared };
    };
    const ours = await prepareFile("Party A", "ours.csv");
    const theirs = await prepareFile("Party B", "theirs.csv");
    const psiLibrary = await PSI();
    const [connA, connB] = createMessagePipe();
    const [result] = await Promise.all([
      runExchange(connA, "initiator", ours.prepared, { psiLibrary }),
      runExchange(connB, "responder", theirs.prepared, { psiLibrary }),
    ]);

    const table = buildOutputTable(
      result.associationTable!,
      ours.prepared.rawRows,
      ours.prepared.metadata,
      result.partnerPayload,
    );
    const resultFile = join(dir, "result.csv");
    writeFileSync(
      resultFile,
      [table.headers, ...table.rows]
        .map((cells) => cells.join(",") + "\n")
        .join(""),
    );
    expect(readFileSync(resultFile, "utf8")).toContain(
      "Party B note,Party B extra",
    );
    const { record, keys } = result.audit!;
    expect(record.governance.payloadSent.map(({ name }) => name)).toEqual(
      names.slice(1),
    );
    const recordPath = join(dir, "rec.json");
    writeFileSync(recordPath, serializeExchangeRecord(record));
    writeFileSync(join(dir, "rec.keys.json"), serializeVerificationKeys(keys));

    const { stdout, exits, exitCode } = await runVerify({
      record: recordPath,
      "input-file": ours.path,
      "result-file": resultFile,
    });
    expect(stdout).toContain(
      "commitment partnerPayloadReceived: opened and matches",
    );
    expect(stdout).toContain("commitment localPayloadSent: opened and matches");
    expect(exits).toEqual([]);
    expect(exitCode ?? 0).toBe(0);
  });

  describe("the heap gate", () => {
    const csvRows = (count: number): string => {
      let body = "id\n";
      for (let i = 0; i < count; i++) body += `${i}\n`;
      return body;
    };

    async function verifyOverHeapOf(
      records: number,
      heapLimitBytes: number,
      resultRecords = 1,
    ): Promise<Awaited<ReturnType<typeof runVerify>>> {
      const { recordPath } = await exchangeArtifacts();
      const dir = tmp();
      const inputFile = join(dir, "input.csv");
      const resultFile = join(dir, "result.csv");
      writeFileSync(inputFile, csvRows(records));
      writeFileSync(resultFile, csvRows(resultRecords));
      heapLimit.bytes = heapLimitBytes;
      try {
        return await runVerify({
          record: recordPath,
          "input-file": inputFile,
          "result-file": resultFile,
          "log-level": "warn",
        });
      } finally {
        heapLimit.bytes = undefined;
      }
    }

    test("refuses files the heap can never hold with exit 64, naming the remedy", async () => {
      const { stdout, stderr, exits } = await verifyOverHeapOf(
        3,
        6 * LEAST_READ_HEAP_BYTES_PER_RECORD - 1,
        3,
      );
      expect(exits).toEqual([64]);
      expect(stderr).toContain("The 6 CSV records this command reads need");
      expect(stderr).toMatch(
        /Set NODE_OPTIONS=--max-old-space-size=\d+ in the environment and run the command again\./,
      );
      expect(stdout).toBe("");
    });

    test("gives no memory warning for files a whole run over could not fit, and verifies them", async () => {
      const { stderr, exits } = await verifyOverHeapOf(
        3,
        mainThreadHeapNeedBytes(5),
        3,
      );
      expect(exits).not.toContain(64);
      expect(stderr).not.toContain("run out of memory");
    });

    test("counts records under the delimiter given, not the lines of a quoted field", async () => {
      const { recordPath } = await exchangeArtifacts();
      const dir = tmp();
      const inputFile = join(dir, "input.csv");
      const resultFile = join(dir, "result.csv");
      writeFileSync(inputFile, "id|note\n" + '1|"a\nb"\n'.repeat(3));
      writeFileSync(resultFile, "id|note\n" + '1|"a\nb"\n');
      const verify = (heapRecords: number): ReturnType<typeof runVerify> => {
        heapLimit.bytes = heapRecords * LEAST_READ_HEAP_BYTES_PER_RECORD;
        return runVerify({
          record: recordPath,
          "input-file": inputFile,
          "result-file": resultFile,
          "log-level": "warn",
          "csv-delimiter": "|",
        });
      };
      try {
        expect((await verify(4)).exits).not.toContain(64);
        expect((await verify(3)).stderr).toContain("The 4 CSV records");
      } finally {
        heapLimit.bytes = undefined;
      }
    });

    test("reads an input and result file the heap holds together", async () => {
      const { exits } = await verifyOverHeapOf(
        3,
        6 * LEAST_READ_HEAP_BYTES_PER_RECORD,
        3,
      );
      expect(exits).not.toContain(64);
    });

    test.each([
      ["a result file it cannot read", false],
      ["a regular result file", true],
    ])(
      "refuses an input on stdin the heap can never hold, with %s named",
      async (_label, resultExists) => {
        const { recordPath } = await exchangeArtifacts();
        const resultFile = join(tmp(), "result.csv");
        if (resultExists) writeFileSync(resultFile, csvRows(1));
        const stdin = vi
          .spyOn(process, "stdin", "get")
          .mockReturnValue(Readable.from([csvRows(3)]) as typeof process.stdin);
        heapLimit.bytes = 3 * LEAST_READ_HEAP_BYTES_PER_RECORD - 1;
        try {
          const { stderr, exits } = await runVerify({
            record: recordPath,
            "input-file": "-",
            "result-file": resultFile,
          });
          expect(exits).toEqual([64]);
          expect(stderr).toContain("The 3 CSV records this command reads need");
        } finally {
          heapLimit.bytes = undefined;
          stdin.mockRestore();
        }
      },
    );
  });

  const exchangeRecordOnlyOptions: Array<[string, Record<string, unknown>]> = [
    [
      "an input and result file",
      { "input-file": "input.csv", "result-file": "result.csv" },
    ],
    ["--keys", { keys: "rec.keys.json" }],
  ];
  test.each(exchangeRecordOnlyOptions)(
    "a signed receipt positional refuses %s, which apply to the exchange record",
    async (_label, extra) => {
      const { signedPath } = await exchangeArtifacts();
      const { stdout, stderr, exits } = await runVerify({
        record: signedPath,
        ...extra,
      });
      expect(exits).toEqual([64]);
      expect(stderr).toContain("which commits to no data");
      expect(stdout).toBe("");
    },
  );

  test("--partner-fingerprint with no signed receipt named is refused", async () => {
    const { recordPath, pin } = await exchangeArtifacts();
    const { stdout, stderr, exits } = await runVerify({
      record: recordPath,
      "partner-fingerprint": pin,
    });
    expect(exits).toEqual([64]);
    expect(stderr).toContain("no signed receipt was named");
    // The record on its own would have verified and printed a verdict, so an
    // empty stdout is what shows the pin was refused rather than ignored.
    expect(stdout).toBe("");
  });

  test("a --config-file that does not exist is refused, not verified unpinned", async () => {
    const { signedPath } = await exchangeArtifacts();
    const { stdout, stderr, exits } = await runVerify({
      record: signedPath,
      "config-file": join(tmp(), "typo.yaml"),
    });
    expect(exits).toEqual([64]);
    expect(stderr).toContain("does not exist");
    // The run would otherwise have printed an INCOMPLETE verdict reporting the
    // fingerprint trust as not established, which is treated as an auditor's run
    // rather than as a mistyped path.
    expect(stdout).toBe("");
  });

  test("a --config-file that does not exist is refused on a record-only run", async () => {
    // Nothing reads the config's pin on this run -- no signed receipt was
    // named -- so the terms half is what has to catch the typo; mapping it to "no
    // terms supplied" would report the agreed-terms hash as merely not checked.
    const { recordPath } = await exchangeArtifacts();
    const { stdout, stderr, exits } = await runVerify({
      record: recordPath,
      "config-file": join(tmp(), "typo.yaml"),
    });
    expect(exits).toEqual([64]);
    expect(stderr).toContain("does not exist");
    expect(stdout).toBe("");
  });

  test("a --config-file holding only the pin is accepted for it", async () => {
    // The signed verdict directs the operator to "--config-file with
    // signing.partner_fingerprint set", so a config holding exactly that must
    // verify; refusing it for the linkage_terms this run does not need would
    // contradict the command's own guidance.
    const { recordPath, signedPath, identityPath, pin } =
      await exchangeArtifacts();
    const { stdout, stderr, exits, exitCode } = await runVerify({
      record: recordPath,
      "signed-record": signedPath,
      "config-file": writeYaml(
        `signing:\n  mode: certificate\n  partner_fingerprint: ${pin}\n` +
          `  identity_file: ${identityPath}\n`,
      ),
    });
    expect(exits).toEqual([]);
    expect(stderr).not.toContain("invitation");
    expect(stdout).toContain("SIGNED RECEIPT VERIFIED");
    expect(stdout).toContain("matches a fingerprint you supplied");
    // The same config names this party's signing identity, so its own slot is
    // anchored without a second value on the command line.
    expect(stdout).toContain("is your own signing key's certificate");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });

  describe("an identity file named with a .. through a missing folder", () => {
    const throughMissing = (identityPath: string): string =>
      `${dirname(identityPath)}${sep}gone${sep}..${sep}${basename(identityPath)}`;

    test("--identity-file anchors where the named path resolves", async () => {
      const { signedPath, identityPath, pin } = await exchangeArtifacts();
      const named = throughMissing(identityPath);
      const { stdout, exits } = await runVerify({
        record: signedPath,
        "partner-fingerprint": pin,
        "identity-file": named,
      });
      expect(exits).toEqual([]);
      expect(stdout).toContain("is your own signing key's certificate");
      expect(fs.existsSync(join(dirname(identityPath), "gone"))).toBe(false);
    });

    test("--identity-file that resolves to nothing names the resolved path", async () => {
      const { signedPath, pin } = await exchangeArtifacts();
      const folder = tmp();
      const { stderr, exits } = await runVerify({
        record: signedPath,
        "partner-fingerprint": pin,
        "identity-file": `${folder}${sep}gone${sep}..${sep}absent.json`,
      });
      expect(exits).toEqual([64]);
      expect(stderr).toContain(
        `which resolves to ${join(fs.realpathSync(folder), "absent.json")}`,
      );
    });

    test("the configuration's identity_file anchors where the named path resolves", async () => {
      const { recordPath, signedPath, identityPath, pin } =
        await exchangeArtifacts();
      const { stdout, exits } = await runVerify({
        record: recordPath,
        "signed-record": signedPath,
        "config-file": writeYaml(
          `signing:\n  mode: certificate\n  partner_fingerprint: ${pin}\n` +
            `  identity_file: ${JSON.stringify(throughMissing(identityPath))}\n`,
        ),
      });
      expect(exits).toEqual([]);
      expect(stdout).toContain("is your own signing key's certificate");
    });
  });

  test("a configured identity file that does not exist warns instead of vanishing", async () => {
    // signing.identity_file was written by the operator, so a typo'd path must
    // not treated as "no identity configured"; the named-file arm is a usage error
    // and this configured arm degrades with a diagnostic.
    const { recordPath, signedPath, pin } = await exchangeArtifacts();
    const missing = join(tmp(), "no-such-identity.json");
    const { stdout, stderr, exits, exitCode } = await runVerify({
      record: recordPath,
      "signed-record": signedPath,
      "log-level": "warn",
      "config-file": writeYaml(
        `signing:\n  mode: certificate\n  partner_fingerprint: ${pin}\n` +
          `  identity_file: ${missing}\n`,
      ),
    });
    expect(exits).toEqual([]);
    expect(stderr).toContain("does not exist, so it anchors no certificate");
    expect(stdout).toContain("SIGNED RECEIPT INCOMPLETE");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });

  test("a configured relative identity file the working directory holds another file at warns and anchors the configuration folder's file", async () => {
    const { recordPath, signedPath, identityPath, pin } =
      await exchangeArtifacts();
    const configFile = writeYaml(
      `signing:\n  mode: certificate\n  partner_fingerprint: ${pin}\n` +
        `  identity_file: id.json\n`,
    );
    copyFileSync(identityPath, join(configFile, "..", "id.json"));
    const elsewhere = tmp();
    writeFileSync(join(elsewhere, "id.json"), "{}");
    const cwd = process.cwd();
    try {
      process.chdir(elsewhere);
      const { stdout, stderr, exits, exitCode } = await runVerify({
        record: recordPath,
        "signed-record": signedPath,
        "log-level": "warn",
        "config-file": configFile,
      });
      expect(exits).toEqual([]);
      expect(
        stderr.split(
          `signing.identity_file in ${configFile} is written id.json, so ` +
            `this run reads ${join(configFile, "..", "id.json")}, beside ` +
            "the configuration.",
        ),
      ).toHaveLength(2);
      expect(stderr).not.toContain("anchors no certificate");
      expect(stdout).toContain("is your own signing key's certificate");
      expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
    } finally {
      process.chdir(cwd);
    }
  });

  test("a configured identity file that cannot be read leaves the verdict incomplete", async () => {
    const { recordPath, signedPath, pin } = await exchangeArtifacts();
    const unreadable = join(tmp(), "identity.json");
    writeFileSync(unreadable, "not an identity");
    const { stdout, stderr, exits, exitCode } = await runVerify({
      record: recordPath,
      "signed-record": signedPath,
      "log-level": "warn",
      "config-file": writeYaml(
        `signing:\n  mode: certificate\n  partner_fingerprint: ${pin}\n` +
          `  identity_file: ${unreadable}\n`,
      ),
    });
    expect(exits).toEqual([]);
    expect(stderr).toContain("could not be read, so it anchors no certificate");
    const warning = stderr
      .split("\n")
      .find((line) => line.includes("so it anchors no certificate"));
    expect(warning?.split(unreadable)).toHaveLength(2);
    expect(
      stderr
        .split("\n")
        .some((line) => line.startsWith("  alcove signing fingerprint ")),
    ).toBe(false);
    expect(stdout).toContain("SIGNED RECEIPT INCOMPLETE");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });

  test("a configured identity file in an older format warns with the replacement command beneath", async () => {
    const { recordPath, signedPath, identityPath, pin } =
      await exchangeArtifacts();
    writeOlderFormatIdentity(identityPath);
    const { stderr, exits } = await runVerify({
      record: recordPath,
      "signed-record": signedPath,
      "log-level": "warn",
      "config-file": writeYaml(
        `signing:\n  mode: certificate\n  partner_fingerprint: ${pin}\n` +
          `  identity_file: ${identityPath}\n`,
      ),
    });
    expect(exits).toEqual([]);
    const lines = stderr.split("\n");
    const warning = lines.findIndex((line) =>
      line.includes("so it anchors no certificate"),
    );
    expect(warning).toBeGreaterThanOrEqual(0);
    expect(lines[warning + 1]).toBe(
      `  alcove signing fingerprint --identity-file=${pathAsShellWord(identityPath)} --force --identity=NAME`,
    );
  });

  describe("a first run that filled an unset payload.receive", () => {
    // The terms each party stated at the exchange: this party's unset send set
    // stated from its metadata, and both receive lists unset.
    const wireLocalTerms = (send: string[]): LinkageTerms => ({
      ...baseInputs.localTerms,
      payload: { send: send.map((name) => ({ name })) },
    });
    const wirePartnerTerms: LinkageTerms = {
      ...baseInputs.partnerTerms,
      payload: { send: [{ name: "status" }] },
    };
    // This party's configuration as the fill left it: receive written, send
    // still unset.
    const postFillTerms = {
      ...baseInputs.localTerms,
      payload: { receive: [{ name: "status" }] },
    };
    const metadata = [
      { name: "ssn", type: "ssn", role: "linkage", is_payload: false },
      { name: "dose", type: "other", role: "payload", is_payload: true },
    ];

    async function firstRunRecord(
      localSend: string[],
    ): Promise<{ dir: string; path: string; signedPath: string }> {
      const dir = tmp();
      const { record, keys } = await buildExchangeRecord({
        ...baseInputs,
        localTerms: wireLocalTerms(localSend),
        partnerTerms: wirePartnerTerms,
      });
      const path = join(dir, "rec.json");
      writeFileSync(path, serializeExchangeRecord(record));
      writeFileSync(
        join(dir, "rec.keys.json"),
        serializeVerificationKeys(keys),
      );
      const signedPath = await writeSignedRecord(
        dir,
        { ...receiptContent, termsHash: record.termsHash },
        wirePartnerTerms,
      );
      return { dir, path, signedPath };
    }

    test("verifies against the post-fill configuration and its metadata", async () => {
      const { path, signedPath } = await firstRunRecord(["dose"]);
      const { stdout, exits } = await runVerify({
        record: path,
        "signed-record": signedPath,
        "config-file": writeYaml(
          YAML.stringify({ linkage_terms: postFillTerms, metadata }),
        ),
      });
      expect(exits).toEqual([]);
      expect(stdout).toContain("agreed-terms hash: re-derives and matches");
    });

    test("with no metadata block, states the send set from the input file's header", async () => {
      // Metadata inferred from the header declares only the columns it
      // recognizes, none of them payload, so the run stated an empty send set.
      const { dir, path, signedPath } = await firstRunRecord([]);
      const inputPath = join(dir, "input.csv");
      writeFileSync(inputPath, "ssn,dose\n123-45-6789,10mg\n");
      const resultPath = join(dir, "result.csv");
      writeFileSync(resultPath, "ssn,partner_row,status\n");
      const { stdout, exits } = await runVerify({
        record: path,
        "signed-record": signedPath,
        "config-file": writeYaml(
          YAML.stringify({ linkage_terms: postFillTerms }),
        ),
        "input-file": inputPath,
        "result-file": resultPath,
      });
      expect(exits).toEqual([]);
      expect(stdout).toContain("agreed-terms hash: re-derives and matches");
    });

    test("with neither a metadata block nor an input file, says what the hash needs", async () => {
      const { path, signedPath } = await firstRunRecord(["dose"]);
      const { stdout, stderr, exits } = await runVerify({
        record: path,
        "signed-record": signedPath,
        "log-level": "warn",
        "config-file": writeYaml(
          YAML.stringify({ linkage_terms: postFillTerms }),
        ),
      });
      expect(exits).toEqual([]);
      expect(stderr).toContain(SEND_SET_UNKNOWN_WARNING);
      expect(stdout).not.toContain("agreed-terms hash: re-derives and matches");
    });
  });

  test("a --config-file defining no linkage_terms says so beside the line it explains", async () => {
    // The terms half of that config supplied nothing, and the agreed-terms line
    // otherwise would be treated as though no config had been named at all.
    const { recordPath } = await versionOneArtifacts();
    const configPath = writeYaml("signing:\n  mode: certificate\n");
    const { stdout, exits } = await runVerify({
      record: recordPath,
      "config-file": configPath,
    });
    expect(exits).toEqual([]);
    const lines = stdout.split("\n");
    const termsAt = lines.findIndex((line) =>
      line.includes("agreed-terms hash: not checked"),
    );
    expect(termsAt).toBeGreaterThan(-1);
    // The config path is the operator's own, so the note shows it as typed.
    expect(lines[termsAt + 1]).toBe(
      `  note: config file ${configPath} defines no ` +
        "linkage_terms, so it " +
        "supplied no terms for this check",
    );
    // The remediation names what is missing rather than the config already
    // passed on this command line.
    expect(lines[termsAt]).toContain(
      "or, if the exchange signed a receipt, pass your own copy of it with " +
        "--signed-record and your terms with a --config-file that defines " +
        "linkage_terms",
    );
  });

  test("an exchange-record positional verifies the record alone", async () => {
    const { recordPath } = await exchangeArtifacts();
    const { stdout, exits, exitCode } = await runVerify({ record: recordPath });
    expect(exits).toEqual([]);
    expect(stdout).toMatch(/^INCOMPLETE/);
    expect(stdout).toContain("commitment localPayloadSent:");
    expect(stdout).toContain("partner signatures: not checked");
    expect(stdout).not.toContain("SIGNED RECEIPT");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });

  describe("the record of a run that ended early", () => {
    const ENDED_EARLY =
      "  how the exchange ended: The run ended before it finished, during or " +
      "after sending the data of the party that wrote this record, so it has " +
      "no result file.";
    const NOT_PINNED =
      "  how the exchange ended: The partner presented a certificate other " +
      "than the one pinned for them, so this run did not confirm who they " +
      "are, or who received the data.";
    const endedEarly: Partial<ExchangeRecordInputs> = {
      outcome: "receipt-swap-terminated",
      resultSize: 1,
      associationTable: [[0], [0]],
    };

    test.each([
      [false, [ENDED_EARLY]],
      [true, [ENDED_EARLY, NOT_PINNED]],
    ])(
      "says how it ended and asks for no result file (certificate mismatch %s)",
      async (certificateMismatchObserved, sentences) => {
        const { recordPath } = await exchangeArtifacts({
          ...endedEarly,
          certificateMismatchObserved,
        });
        const { stdout, exits, exitCode } = await runVerify({
          record: recordPath,
        });
        expect(exits).toEqual([]);
        const lines = stdout.split("\n");
        expect(lines[0]).toMatch(/^INCOMPLETE/);
        expect(
          lines.filter((line) => line.includes("how the exchange ended")),
        ).toEqual(sentences);
        expect(lines).toContain(
          "  commitment localPayloadSent: not opened (this run has no result " +
            "file to open it with)",
        );
        expect(lines).toContain(
          "  result size: not checked (this run has no result file to recount " +
            "it from)",
        );
        expect(stdout).not.toContain("pass the input and result files");
        expect(stdout).not.toContain("re-supply the result file");
        expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
      },
    );

    test("a completed run's report says nothing of how it ended", async () => {
      const { recordPath } = await exchangeArtifacts();
      const { stdout } = await runVerify({ record: recordPath });
      expect(stdout).not.toContain("how the exchange ended");
      expect(stdout).toContain("pass the input and result files");
    });

    test("files supplied for it fail, naming another run and an altered record", async () => {
      const { recordPath } = await exchangeArtifacts(endedEarly);
      const inputPath = join(tmp(), "input.csv");
      writeFileSync(inputPath, "pid,dose\nP0,10mg\nP1,20mg\n");
      const resultPath = join(tmp(), "result.csv");
      writeFileSync(resultPath, "pid,partner_row,status\nP1,0,x\n");
      const { stdout, exitCode } = await runVerify({
        record: recordPath,
        "input-file": inputPath,
        "result-file": resultPath,
      });
      expect(stdout.split("\n")[0]).toBe(
        "VERIFICATION FAILED: the exchange record says its run ended early, " +
          "so it has no result file. Either the result file is from another " +
          "run, or the record was altered. The agreed terms match the record; " +
          "only the checks against your input and result files failed. If the " +
          "result file is from another run, check the record again without " +
          "those files.",
      );
      expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
    });
  });

  describe("the agreed terms in the record", () => {
    test("re-derive the hash with nothing else supplied", async () => {
      const { recordPath } = await exchangeArtifacts();
      const { stdout, stderr, exits } = await runVerify({
        record: recordPath,
        "log-level": "info",
      });
      expect(exits).toEqual([]);
      expect(stdout).toContain("agreed-terms hash: re-derives and matches");
      expect(stderr).not.toContain("agreed-terms file");
    });

    test("a terms file beside such a record is said not to be read", async () => {
      const { recordPath } = await exchangeArtifacts();
      // Not a terms file at all, so nothing but the statement can come of it.
      const termsPath = recordPath.replace(/\.json$/, ".terms.json");
      writeFileSync(termsPath, "x");
      const { stdout, stderr } = await runVerify({
        record: recordPath,
        "log-level": "info",
      });
      expect(stdout).toContain("agreed-terms hash: re-derives and matches");
      expect(stderr).toContain(
        `the agreed-terms file ${termsPath} was not read: the exchange ` +
          "record holds the agreed terms itself, and they are checked from " +
          "there",
      );
    });

    test.each([
      ["localTerms", "your terms DOES NOT MATCH the terms in --config-file"],
      [
        "partnerTerms",
        "one party's terms DOES NOT MATCH the copy in the signed receipt",
      ],
    ])("a record whose %s were changed fails", async (half, line) => {
      const { recordPath, signedPath } = await exchangeArtifacts();
      const record = JSON.parse(readFileSync(recordPath, "utf8")) as {
        agreedTerms: Record<string, object>;
      };
      record.agreedTerms[half] = {
        ...record.agreedTerms[half],
        date: "2020-02-02",
      };
      writeFileSync(recordPath, JSON.stringify(record));
      const alone = await runVerify({ record: recordPath });
      expect(alone.stdout).toContain("agreed-terms hash: DOES NOT MATCH");
      expect(alone.stdout.split("\n")[0]).toBe(ALTERED_TERMS_HEADLINE);
      expect(alone.exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);

      const besideOthers = await runVerify({
        record: recordPath,
        "signed-record": signedPath,
        "config-file": writeYaml(
          YAML.stringify({ linkage_terms: baseInputs.localTerms }),
        ),
      });
      expect(besideOthers.stdout).toContain(
        `  exchange record: its copy of ${line}`,
      );
      expect(besideOthers.stdout.split("\n")[0]).toBe(FAILED_HEADLINE);
      expect(besideOthers.exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
    });
  });

  describe("terms in the record that this version cannot read", () => {
    type Half = keyof AgreedTerms;
    const NEXT =
      "Another version of Alcove may have written them, or they were " +
      "changed. Check the record with the version of Alcove that wrote it.";
    const LINES: Record<Half, string> = {
      localTerms:
        "  terms in the exchange record: not checked. This version of Alcove " +
        "cannot read the terms of the party that wrote the record, so that " +
        "party's name, the agreement and the columns the record states were " +
        `not compared with them. ${NEXT}`,
      partnerTerms:
        "  terms in the exchange record: not checked. This version of Alcove " +
        "cannot read the partner's terms in the record, so the partner's " +
        "name and the columns the record states were not compared with them. " +
        NEXT,
    };

    /** The artifacts of a run with `halves` of the record in a form this
     * build's terms schema refuses, and `edit` applied. */
    const unreadArtifacts = async (
      halves: readonly Half[],
      edit: (record: ExchangeRecord) => void = () => {},
      recordOverrides: Partial<ExchangeRecordInputs> = {},
    ): ReturnType<typeof exchangeArtifacts> => {
      const artifacts = await exchangeArtifacts(recordOverrides);
      const record = JSON.parse(
        readFileSync(artifacts.recordPath, "utf8"),
      ) as ExchangeRecord;
      for (const half of halves)
        Object.assign(record.agreedTerms![half], { laterMember: "x" });
      edit(record);
      writeFileSync(artifacts.recordPath, JSON.stringify(record));
      return artifacts;
    };
    const ownConfig = () =>
      writeYaml(YAML.stringify({ linkage_terms: baseInputs.localTerms }));

    test.each<[Half, string]>([
      ["localTerms", "pass your terms with --config-file"],
      [
        "partnerTerms",
        "if the exchange signed a receipt, pass your own copy of it with " +
          "--signed-record",
      ],
    ])(
      "%s: the record is checked short of them, and the report says so",
      async (half, remedy) => {
        const { recordPath } = await unreadArtifacts([half]);
        const { stdout, exits, exitCode } = await runVerify({
          record: recordPath,
        });
        expect(exits).toEqual([]);
        const lines = stdout.split("\n");
        expect(lines[0]).toMatch(/^INCOMPLETE/);
        expect(lines).toContain(LINES[half]);
        expect(stdout).toContain(
          "agreed-terms hash: not checked (this version cannot read all the " +
            `terms in the exchange record; ${remedy})`,
        );
        expect(stdout).not.toContain("laterMember");
        expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
      },
    );

    test.each<[readonly Half[]]>([
      [["localTerms"]],
      [["partnerTerms"]],
      [["localTerms", "partnerTerms"]],
    ])(
      "%j: with the terms from --config-file and the receipt, the hash is checked and the record is still incomplete",
      async (halves) => {
        const { recordPath, signedPath, pin, ownFingerprint } =
          await unreadArtifacts(halves);
        const { stdout, exitCode } = await runVerify({
          record: recordPath,
          "signed-record": signedPath,
          "config-file": ownConfig(),
          "partner-fingerprint": [pin, ownFingerprint],
        });
        expect(stdout).toContain("agreed-terms hash: re-derives and matches");
        expect(stdout.split("\n")[0]).toMatch(/^INCOMPLETE/);
        expect(stdout).toContain("terms in the exchange record: not checked.");
        expect(stdout).not.toContain("DOES NOT MATCH");
        expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
      },
    );

    test("a configuration whose receive list the run filled in does not fail the run's record", async () => {
      const { recordPath } = await unreadArtifacts(
        ["partnerTerms"],
        undefined,
        {
          localTerms: {
            ...baseInputs.localTerms,
            payload: { send: [{ name: "dose" }] },
          },
        },
      );
      const { stdout, exits, exitCode } = await runVerify({
        record: recordPath,
        "config-file": ownConfig(),
      });
      expect(exits).toEqual([]);
      expect(stdout.split("\n")[0]).toMatch(/^INCOMPLETE/);
      expect(stdout).toContain("agreed-terms hash: not checked");
      expect(stdout).not.toContain("DOES NOT MATCH");
      expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
    });

    test.each<[string, Half, (record: ExchangeRecord) => void]>([
      ["name", "partnerTerms", (record) => (record.localIdentity = "Party C")],
      [
        "partner's name",
        "localTerms",
        (record) => (record.partnerIdentity = "Party C"),
      ],
    ])(
      "a changed %s fails against the half that was read",
      async (_name, half, edit) => {
        const { recordPath } = await unreadArtifacts([half], edit);
        const { stdout, exitCode } = await runVerify({ record: recordPath });
        expect(stdout).toContain('The record says "Party C"');
        expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
      },
    );

    test("with neither half read, the remedy names both sources", async () => {
      const { recordPath } = await unreadArtifacts([
        "localTerms",
        "partnerTerms",
      ]);
      const { stdout } = await runVerify({ record: recordPath });
      expect(stdout).toContain(
        "terms in the exchange record; if the exchange signed a receipt, " +
          "pass your terms with --config-file and your own copy of the " +
          "receipt with --signed-record)",
      );
    });

    test.each<[string, readonly Half[], "own" | "partner's" | "empty", string]>(
      [
        [
          "the partner's copy of the receipt",
          ["partnerTerms"],
          "partner's",
          "; pass your terms with --config-file, or, if the signed receipt is " +
            "your partner's copy, pass your own copy instead",
        ],
        [
          "this party's copy of the receipt",
          ["localTerms"],
          "own",
          "; pass your terms with --config-file, or, if the signed receipt is " +
            "your partner's copy, pass your own copy instead",
        ],
        [
          "this party's copy of the receipt",
          ["localTerms", "partnerTerms"],
          "own",
          "; pass your terms with --config-file and your own copy of the " +
            "signed receipt with --signed-record",
        ],
        [
          "the partner's copy of the receipt",
          ["localTerms", "partnerTerms"],
          "partner's",
          "; pass your terms with --config-file and your own copy of the " +
            "signed receipt with --signed-record",
        ],
        [
          "a receipt holding no terms",
          ["localTerms"],
          "empty",
          "; pass your terms with --config-file",
        ],
        ["a receipt holding no terms", ["partnerTerms"], "empty", ""],
        [
          "a receipt holding no terms",
          ["localTerms", "partnerTerms"],
          "empty",
          "",
        ],
      ],
    )(
      "beside %s, %j unread: only a remedy that can still help is named",
      async (_receipt, halves, holds, remedy) => {
        const { recordPath, signedPath } = await unreadArtifacts(halves);
        const { partnerTerms: _terms, ...receipt } = JSON.parse(
          readFileSync(signedPath, "utf8"),
        );
        const partnerTerms = {
          own: baseInputs.partnerTerms,
          "partner's": baseInputs.localTerms,
          empty: undefined,
        }[holds];
        writeFileSync(signedPath, JSON.stringify({ ...receipt, partnerTerms }));
        const { stdout } = await runVerify({
          record: recordPath,
          "signed-record": signedPath,
        });
        expect(stdout).toContain(
          "agreed-terms hash: not checked (this version cannot read all the " +
            `terms in the exchange record${remedy})`,
        );
      },
    );

    test("a changed configuration is named as what the readable half differs from", async () => {
      const { recordPath } = await unreadArtifacts(["partnerTerms"]);
      const { stdout, exitCode } = await runVerify({
        record: recordPath,
        "config-file": writeYaml(
          YAML.stringify({
            linkage_terms: { ...baseInputs.localTerms, date: "2020-02-02" },
          }),
        ),
      });
      expect(stdout).toContain(
        "  exchange record: its copy of your terms DOES NOT MATCH the terms in " +
          "--config-file",
      );
      expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
    });

    test("a changed hash fails beside the sources of the terms, with the two-cause headline", async () => {
      const { recordPath, signedPath } = await unreadArtifacts(
        ["partnerTerms"],
        (record) => (record.termsHash = "b3RoZXItaGFzaA"),
      );
      const { stdout, exitCode } = await runVerify({
        record: recordPath,
        "signed-record": signedPath,
        "config-file": ownConfig(),
      });
      expect(stdout).toContain("agreed-terms hash: DOES NOT MATCH");
      expect(stdout.split("\n")[0]).toBe(FAILED_HEADLINE);
      expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
    });

    test("a terms file beside it is not read, and the reason given holds", async () => {
      const { recordPath } = await unreadArtifacts(["partnerTerms"]);
      writeAgreedTerms(recordPath);
      const { stdout, stderr } = await runVerify({
        record: recordPath,
        "log-level": "info",
      });
      expect(stdout).toContain("agreed-terms hash: not checked");
      expect(stderr).toContain(
        "rec.terms.json was not read: such a file is used only with an " +
          "exchange record that holds no terms, and this one holds terms " +
          "this version cannot read",
      );
      expect(stderr).not.toContain("they are checked from there");
    });

    test.each<[string, (record: ExchangeRecord) => void]>([
      ["no terms", (record) => delete record.agreedTerms],
      [
        "one half",
        (record) =>
          delete (record.agreedTerms as Partial<AgreedTerms>).partnerTerms,
      ],
      [
        "a member beside the halves",
        (record) => Object.assign(record.agreedTerms!, { padding: "x" }),
      ],
    ])("a record holding %s is refused", async (_name, edit) => {
      const { recordPath } = await unreadArtifacts([], edit);
      const { stdout, exits } = await runVerify({ record: recordPath });
      expect(stdout).toBe("");
      expect(exits).toEqual([64]);
    });
  });

  describe("the agreed-terms file beside a version 1 record", () => {
    test("re-derives the agreed-terms hash with no terms named", async () => {
      const { recordPath } = await versionOneArtifacts();
      writeAgreedTerms(recordPath);
      const { stdout, exits } = await runVerify({ record: recordPath });
      expect(exits).toEqual([]);
      expect(stdout).toContain("agreed-terms hash: re-derives and matches");
    });

    test("the configuration and the receipt's copy win, half by half", async () => {
      const { recordPath, signedPath } = await versionOneArtifacts();
      const otherParty: LinkageTerms = {
        ...baseInputs.partnerTerms,
        identity: "Party C",
      };
      writeAgreedTerms(recordPath, {
        localTerms: otherParty,
        partnerTerms: otherParty,
      });
      const fromFileAlone = await runVerify({ record: recordPath });
      expect(fromFileAlone.stdout).toContain(
        "agreed-terms hash: DOES NOT MATCH",
      );

      const named = await runVerify({
        record: recordPath,
        "signed-record": signedPath,
        "config-file": writeYaml(
          YAML.stringify({ linkage_terms: baseInputs.localTerms }),
        ),
      });
      expect(named.stdout).toContain(
        "agreed-terms hash: re-derives and matches",
      );
      const termsPath = recordPath.replace(/\.json$/, ".terms.json");
      expect(named.stdout).toContain(
        `agreed-terms file ${termsPath}: its copy of your terms DOES NOT ` +
          "MATCH the terms in --config-file",
      );
      expect(named.stdout).toContain(
        `agreed-terms file ${termsPath}: its copy of one party's terms ` +
          "DOES NOT MATCH the copy in the signed receipt",
      );
      expect(named.exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);

      const partnerOnly = await runVerify({
        record: recordPath,
        "signed-record": signedPath,
      });
      expect(partnerOnly.stdout).toContain("agreed-terms hash: DOES NOT MATCH");
    });

    test("terms that do not give the record's hash keep the two-cause headline", async () => {
      const { recordPath } = await versionOneArtifacts();
      writeAgreedTerms(recordPath, {
        partnerTerms: { ...baseInputs.partnerTerms, date: "2020-02-02" },
      });
      const { stdout, exitCode } = await runVerify({ record: recordPath });
      expect(stdout).toContain("agreed-terms hash: DOES NOT MATCH");
      expect(stdout.split("\n")[0]).toBe(FAILED_HEADLINE);
      expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
    });

    test("an invalid file is reported and supplies no terms", async () => {
      const { recordPath } = await versionOneArtifacts();
      writeFileSync(
        recordPath.replace(/\.json$/, ".terms.json"),
        JSON.stringify({ version: "alcove-agreed-terms-file/v0" }),
      );
      const { stdout, stderr, exits, exitCode } = await runVerify({
        record: recordPath,
        "log-level": "warn",
      });
      expect(exits).toEqual([]);
      expect(stderr).toContain("rec.terms.json is not valid");
      expect(stdout).toContain(
        `agreed-terms hash: not checked (${saveTermsFile(recordPath)}, or, ` +
          "if the exchange signed a receipt, pass your own copy of it with " +
          "--signed-record and your terms with --config-file)",
      );
      expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
    });

    test.each<[string, (terms: Record<string, unknown>) => unknown]>([
      ["a member beyond the three", (terms) => ({ ...terms, padding: "x" })],
      [
        "a key the terms schema does not read",
        (terms) => ({
          ...terms,
          localTerms: {
            ...(terms["localTerms"] as object),
            "note\u001b[31m": "x",
          },
        }),
      ],
    ])("a file holding %s is refused, not trimmed", async (_name, alter) => {
      const { recordPath } = await versionOneArtifacts();
      const termsPath = recordPath.replace(/\.json$/, ".terms.json");
      writeAgreedTerms(recordPath);
      writeFileSync(
        termsPath,
        JSON.stringify(
          alter(JSON.parse(readFileSync(termsPath, "utf8")) as never),
        ),
      );
      const { stdout, stderr, exits, exitCode } = await runVerify({
        record: recordPath,
        "log-level": "warn",
      });
      expect(exits).toEqual([]);
      expect(stderr).toContain("rec.terms.json is not valid");
      expect(stderr).not.toContain("\u001b");
      expect(stdout).toContain(
        `agreed-terms hash: not checked (${saveTermsFile(recordPath)}, or, ` +
          "if the exchange signed a receipt, pass your own copy of it with " +
          "--signed-record and your terms with --config-file)",
      );
      expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
    });

    test("a file over the size bound is not read and supplies no terms", async () => {
      const { recordPath } = await versionOneArtifacts();
      writeFileSync(
        recordPath.replace(/\.json$/, ".terms.json"),
        " ".repeat(MAX_AGREED_TERMS_FILE_BYTES + 1),
      );
      const { stdout, stderr, exits, exitCode } = await runVerify({
        record: recordPath,
        "log-level": "warn",
      });
      expect(exits).toEqual([]);
      expect(stderr).toContain(
        `rec.terms.json is larger than ${MAX_AGREED_TERMS_FILE_BYTES} bytes`,
      );
      expect(stdout).toContain(
        `agreed-terms hash: not checked (${saveTermsFile(recordPath)}, or, ` +
          "if the exchange signed a receipt, pass your own copy of it with " +
          "--signed-record and your terms with --config-file)",
      );
      expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
    });

    test("a directory at the file's path is not read and supplies no terms", async () => {
      const { recordPath } = await versionOneArtifacts();
      fs.mkdirSync(recordPath.replace(/\.json$/, ".terms.json"));
      const { stdout, stderr, exits, exitCode } = await runVerify({
        record: recordPath,
        "log-level": "warn",
      });
      expect(exits).toEqual([]);
      expect(stderr).toContain("is not a regular file");
      expect(stdout).toContain(
        `agreed-terms hash: not checked (${saveTermsFile(recordPath)}, or, ` +
          "if the exchange signed a receipt, pass your own copy of it with " +
          "--signed-record and your terms with --config-file)",
      );
      expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
    });

    test("a failed signature withholds the another-run headline", async () => {
      const { recordPath, signedPath, identityPath, pin } =
        await versionOneArtifacts({
          associationTable: [[0], [0]],
          partnerPayloadReceived: { columns: ["status"], rows: [["active"]] },
        });
      writeAgreedTerms(recordPath);
      const dir = tmp();
      const inputPath = join(dir, "input.csv");
      writeFileSync(inputPath, "pid,dose\nP0,10mg\n");
      const resultPath = join(dir, "result.csv");
      writeFileSync(resultPath, "pid,partner_row,status\nP0,0,inactive\n");
      const args = {
        record: recordPath,
        "input-file": inputPath,
        "result-file": resultPath,
        "signed-record": signedPath,
        "partner-fingerprint": pin,
        "identity-file": identityPath,
      };
      const intact = await runVerify(args);
      expect(intact.stdout).toContain("is not from this exchange record's run");

      const signed = JSON.parse(readFileSync(signedPath, "utf8")) as {
        initiator: { signature: string };
      };
      signed.initiator.signature = signed.initiator.signature.replace(
        /^./,
        (c) => (c === "A" ? "B" : "A"),
      );
      writeFileSync(signedPath, JSON.stringify(signed));
      const { stdout, exits } = await runVerify(args);
      expect(exits).toEqual([]);
      expect(stdout).toContain("receipt signature: DOES NOT VERIFY");
      expect(stdout).not.toContain("is not from this exchange record's run");
    });

    test("a signed receipt's carried partner terms come before the file's, which must match them", async () => {
      const { recordPath, signedPath } = await versionOneArtifacts();
      writeAgreedTerms(recordPath, {
        partnerTerms: { ...baseInputs.partnerTerms, identity: "Party C" },
      });
      const { stdout, exits, exitCode } = await runVerify({
        record: recordPath,
        "signed-record": signedPath,
      });
      expect(exits).toEqual([]);
      expect(stdout).toContain("agreed-terms hash: re-derives and matches");
      expect(stdout).not.toContain("agreed-terms hash: DOES NOT MATCH");
      expect(stdout).toContain(
        `agreed-terms file ${recordPath.replace(/\.json$/, ".terms.json")}: ` +
          "its copy of one party's terms DOES NOT MATCH the copy in the " +
          "signed receipt",
      );
      expect(stdout).not.toContain("its copy of your terms");
      expect(stdout.split("\n")[0]).toBe(FAILED_HEADLINE);
      expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
    });

    test("a file matching the signed receipt adds no line and fails nothing", async () => {
      const { recordPath, signedPath } = await versionOneArtifacts();
      writeAgreedTerms(recordPath);
      const { stdout, exits } = await runVerify({
        record: recordPath,
        "signed-record": signedPath,
      });
      expect(exits).toEqual([]);
      expect(stdout).toContain("agreed-terms hash: re-derives and matches");
      expect(stdout).not.toContain("its copy of");
      expect(stdout).not.toContain("VERIFICATION FAILED");
    });

    describe.each([
      ["beside a signed receipt", { receipt: true, config: false }],
      ["with --config-file", { receipt: false, config: true }],
      ["with both", { receipt: true, config: true }],
      ["with neither", { receipt: false, config: false }],
    ])("either party's file, %s", (_name, sources) => {
      const verifyWith = async (
        artifacts: Awaited<ReturnType<typeof exchangeArtifacts>>,
        terms: Pick<AgreedTermsFile, "localTerms" | "partnerTerms">,
      ) => {
        writeAgreedTerms(artifacts.recordPath, terms);
        return runVerify({
          record: artifacts.recordPath,
          ...(sources.receipt
            ? {
                "signed-record": artifacts.signedPath,
                "partner-fingerprint": artifacts.pin,
                "identity-file": artifacts.identityPath,
              }
            : {}),
          ...(sources.config
            ? {
                "config-file": writeYaml(
                  YAML.stringify({ linkage_terms: baseInputs.localTerms }),
                ),
              }
            : {}),
        });
      };
      const { localTerms, partnerTerms } = baseInputs;

      test("gives the same report", async () => {
        const artifacts = await versionOneArtifacts();
        const own = await verifyWith(artifacts, { localTerms, partnerTerms });
        const partners = await verifyWith(artifacts, {
          localTerms: partnerTerms,
          partnerTerms: localTerms,
        });
        expect(own.exits).toEqual([]);
        expect(own.stdout).toContain(
          "agreed-terms hash: re-derives and matches",
        );
        expect(own.stdout).not.toContain("DOES NOT MATCH");
        expect(own.exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
        expect(partners).toEqual(own);
      });

      test.each<[string, LinkageTerms, LinkageTerms]>([
        [
          "with this party's half changed",
          { ...localTerms, date: "2020-02-02" },
          partnerTerms,
        ],
        [
          "with the partner's half changed",
          localTerms,
          { ...partnerTerms, date: "2020-02-02" },
        ],
        [
          "from another exchange",
          { ...localTerms, date: "2020-02-02" },
          { ...partnerTerms, date: "2020-02-02" },
        ],
        ["naming this party twice", localTerms, localTerms],
        ["naming the partner twice", partnerTerms, partnerTerms],
      ])("fails %s", async (_change, ours, theirs) => {
        const artifacts = await versionOneArtifacts();
        for (const terms of [
          { localTerms: ours, partnerTerms: theirs },
          { localTerms: theirs, partnerTerms: ours },
        ]) {
          const { stdout, exits, exitCode } = await verifyWith(
            artifacts,
            terms,
          );
          expect(exits).toEqual([]);
          expect(stdout).toMatch(/^VERIFICATION FAILED/);
          expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
        }
      });
    });

    describe("the partner's copy of the signed receipt, with --config-file", () => {
      // The run stated the send set its metadata disclosed.
      const localTerms: LinkageTerms = {
        ...baseInputs.localTerms,
        payload: { send: [{ name: "dose" }] },
      };
      const { partnerTerms } = baseInputs;
      const changed = (terms: LinkageTerms): LinkageTerms => ({
        ...terms,
        date: "2020-02-02",
      });

      const partnersArtifacts = async (carried: LinkageTerms = localTerms) => {
        const artifacts = await versionOneArtifacts({
          associationTable: [[0], [0]],
          resultSize: 1,
          partnerPayloadReceived: { columns: ["status"], rows: [["active"]] },
          localTerms,
        });
        writeFileSync(
          artifacts.signedPath,
          serializeDualSignedRecord({
            ...readSignedRecordFile(artifacts.signedPath).record,
            partnerTerms: carried,
          }),
        );
        return artifacts;
      };

      const verifyWith = async (
        artifacts: Awaited<ReturnType<typeof exchangeArtifacts>>,
        configTerms: LinkageTerms = localTerms,
      ) => {
        const dir = tmp();
        const inputPath = join(dir, "input.csv");
        writeFileSync(inputPath, "pid,dose\nP0,10mg\n");
        const resultPath = join(dir, "result.csv");
        writeFileSync(resultPath, "pid,partner_row,status\nP0,0,active\n");
        return runVerify({
          record: artifacts.recordPath,
          "input-file": inputPath,
          "result-file": resultPath,
          "signed-record": artifacts.signedPath,
          "partner-fingerprint": artifacts.pin,
          "identity-file": artifacts.identityPath,
          "config-file": writeYaml(
            YAML.stringify({
              linkage_terms: configTerms,
              metadata: [
                {
                  name: "pid",
                  type: "other",
                  role: "identifier",
                  is_payload: false,
                },
                {
                  name: "dose",
                  type: "other",
                  role: "payload",
                  is_payload: true,
                },
              ],
            }),
          ),
        });
      };

      test.each([
        ["your terms file", { localTerms, partnerTerms }],
        [
          "the partner's terms file",
          { localTerms: partnerTerms, partnerTerms: localTerms },
        ],
      ])("verifies a good exchange with %s", async (_name, terms) => {
        const artifacts = await partnersArtifacts();
        writeAgreedTerms(artifacts.recordPath, terms);
        const { stdout, exits, exitCode } = await verifyWith(artifacts);
        expect(exits).toEqual([]);
        expect(stdout).toMatch(/^VERIFIED/);
        expect(stdout).toContain("SIGNED RECEIPT VERIFIED");
        expect(stdout).not.toContain("DOES NOT MATCH");
        expect(exitCode).toBe(0);
      });

      test("with no terms file, says what would supply the partner's half", async () => {
        const artifacts = await partnersArtifacts();
        const { stdout, exits, exitCode } = await verifyWith(artifacts);
        expect(exits).toEqual([]);
        expect(stdout).toMatch(/^INCOMPLETE/);
        expect(stdout).toContain(
          "agreed-terms hash: not checked (the signed receipt holds your " +
            "terms, not your partner's; " +
            `${saveTermsFile(artifacts.recordPath)}, or pass your own copy ` +
            "of the signed receipt with --signed-record)",
        );
        expect(stdout).not.toContain("DOES NOT MATCH");
        expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
      });

      test("without a configuration, offers one only beside your own copy", async () => {
        const { recordPath, signedPath } = await partnersArtifacts();
        const beside = await runVerify({
          record: recordPath,
          "signed-record": signedPath,
        });
        expect(beside.stdout).toContain(
          `agreed-terms hash: not checked (${saveTermsFile(recordPath)}, or ` +
            "pass your own copy of the signed receipt with --signed-record " +
            "and your terms with --config-file)",
        );
        const alone = await runVerify({ record: signedPath });
        expect(alone.stdout).toContain(
          "agreed-terms hash: not checked (pass the exchange record, or your " +
            "terms with --config-file beside your own copy of the signed " +
            "receipt)",
        );
      });

      test("without a configuration, a terms file that differs is not said to state either party's half", async () => {
        const { recordPath, signedPath } = await partnersArtifacts();
        writeAgreedTerms(recordPath, {
          localTerms: changed(localTerms),
          partnerTerms,
        });
        const { stdout, exitCode } = await runVerify({
          record: recordPath,
          "signed-record": signedPath,
        });
        expect(stdout).toContain(
          `agreed-terms file ${recordPath.replace(/\.json$/, ".terms.json")}: ` +
            "its copy of one party's terms DOES NOT MATCH the copy in the " +
            "signed receipt",
        );
        expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
      });

      test("verified alone, says what would supply the partner's half", async () => {
        const { signedPath, pin, identityPath } = await partnersArtifacts();
        const { stdout, exits, exitCode } = await runVerify({
          record: signedPath,
          "partner-fingerprint": pin,
          "identity-file": identityPath,
          "config-file": writeYaml(
            YAML.stringify({ linkage_terms: localTerms }),
          ),
        });
        expect(exits).toEqual([]);
        expect(stdout).toContain(
          "agreed-terms hash: not checked (the signed receipt holds your " +
            "terms, not your partner's; pass the exchange record, or your " +
            "own copy of the signed receipt)",
        );
        expect(stdout).not.toContain("DOES NOT MATCH");
        expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
      });

      test.each<
        [
          string,
          {
            config?: LinkageTerms;
            carried?: LinkageTerms;
            file?: Pick<AgreedTermsFile, "localTerms" | "partnerTerms">;
          },
        ]
      >([
        ["a configuration changed since", { config: changed(localTerms) }],
        [
          "a configuration changed since, beside a terms file",
          {
            config: changed(localTerms),
            file: { localTerms, partnerTerms },
          },
        ],
        ["an altered copy of the terms", { carried: changed(localTerms) }],
        [
          "an altered copy of the terms, beside a terms file",
          {
            carried: changed(localTerms),
            file: { localTerms, partnerTerms },
          },
        ],
        [
          "a terms file with your half changed",
          { file: { localTerms: changed(localTerms), partnerTerms } },
        ],
        [
          "a terms file with the partner's half changed",
          { file: { localTerms, partnerTerms: changed(partnerTerms) } },
        ],
        [
          "a terms file naming you twice",
          { file: { localTerms, partnerTerms: localTerms } },
        ],
        [
          "a terms file naming the partner twice",
          { file: { localTerms: partnerTerms, partnerTerms } },
        ],
      ])("fails %s", async (_name, { config, carried, file }) => {
        const artifacts = await partnersArtifacts(carried);
        if (file !== undefined) writeAgreedTerms(artifacts.recordPath, file);
        const { stdout, exits, exitCode } = await verifyWith(artifacts, config);
        expect(exits).toEqual([]);
        expect(stdout).toMatch(/^VERIFICATION FAILED/);
        expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
      });

      test("fails a receipt from another exchange", async () => {
        const artifacts = await partnersArtifacts();
        writeAgreedTerms(artifacts.recordPath, { localTerms, partnerTerms });
        const other = await writeSignedRecord(
          tmp(),
          { ...receiptContent, binder: "b3RoZXI" },
          localTerms,
        );
        const { stdout, exits, exitCode } = await verifyWith({
          ...artifacts,
          signedPath: other,
        });
        expect(exits).toEqual([]);
        expect(stdout).toContain("SIGNED RECEIPT VERIFICATION FAILED");
        expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
      });
    });

    test("a record without its keys file gets no verdict beside a receipt", async () => {
      const { recordPath, signedPath, identityPath, pin } =
        await versionOneArtifacts();
      writeAgreedTerms(recordPath, {
        localTerms: { ...baseInputs.localTerms, date: "2020-02-02" },
      });
      fs.rmSync(recordPath.replace(/\.json$/, ".keys.json"));
      const { stdout, stderr, exits } = await runVerify({
        record: recordPath,
        "signed-record": signedPath,
        "partner-fingerprint": pin,
        "identity-file": identityPath,
      });
      expect(exits).toEqual([64]);
      expect(stderr).toContain("rec.keys.json");
      expect(stdout).toBe("");
    });

    test("a record with none names the files that complete the check", async () => {
      const { recordPath } = await versionOneArtifacts();
      const { stdout, stderr } = await runVerify({
        record: recordPath,
        "log-level": "warn",
      });
      expect(stderr).not.toContain("terms.json");
      expect(stdout).toContain(
        `agreed-terms hash: not checked (${saveTermsFile(recordPath)}, or, ` +
          "if the exchange signed a receipt, pass your own copy of it with " +
          "--signed-record and your terms with --config-file)",
      );
    });
  });

  describe("a record edited apart from the terms it holds", () => {
    const CONTRADICTION_HEADLINE =
      "VERIFICATION FAILED: the exchange record contradicts itself, so it was " +
      "altered. This check cannot tell which part of it was changed.";

    /** Rewrites the record file with `edit` applied to its JSON. */
    const editRecord = (
      recordPath: string,
      edit: (record: ExchangeRecord) => void,
    ): void => {
      const record = JSON.parse(
        readFileSync(recordPath, "utf8"),
      ) as ExchangeRecord;
      edit(record);
      writeFileSync(recordPath, JSON.stringify(record));
    };

    test.each<[string, (record: ExchangeRecord) => void, string]>([
      [
        "your name",
        (record) => (record.localIdentity = "Party C"),
        '  name of the party that wrote the record: DOES NOT MATCH. The record says "Party C"; its terms say "Party A".',
      ],
      [
        "the partner's name",
        (record) => (record.partnerIdentity = "Party C\u001b[31m"),
        '  partner\'s name: DOES NOT MATCH. The record says "Party C\\x1b[31m"; its terms say "Party B".',
      ],
      [
        "the agreement",
        (record) => (record.governance.legalAgreement = { reference: "MOU-8" }),
        '  agreement\'s reference: DOES NOT MATCH. The record says "MOU-8"; its terms state none.',
      ],
      [
        "the columns sent",
        (record) => (record.governance.payloadSent = [{ name: "weight" }]),
        '  columns sent: DOES NOT MATCH. The record lists "weight", which its terms do not. Its terms list "dose", which the record does not.',
      ],
      [
        "the columns received",
        (record) => (record.governance.payloadReceived = [{ name: "income" }]),
        '  columns received: DOES NOT MATCH. The record lists "income", which its terms do not. Its terms list "status", which the record does not.',
      ],
    ])("fails on %s, and names it", async (_name, edit, line) => {
      const { recordPath } = await exchangeArtifacts();
      const intact = await runVerify({ record: recordPath });
      expect(intact.stdout).not.toContain("DOES NOT MATCH");
      expect(intact.exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);

      editRecord(recordPath, edit);
      const { stdout, exits, exitCode } = await runVerify({
        record: recordPath,
      });
      expect(exits).toEqual([]);
      const lines = stdout.split("\n");
      expect(lines[0]).toBe(CONTRADICTION_HEADLINE);
      expect(lines).toContain(line);
      expect(stdout).toContain("agreed-terms hash: re-derives and matches");
      expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
    });

    test("blames no terms where only the result size was changed to 0", async () => {
      const { recordPath } = await exchangeArtifacts({ resultSize: 1 });
      editRecord(recordPath, (record) => (record.resultSize = 0));
      const { stdout, exitCode } = await runVerify({ record: recordPath });
      const lines = stdout.split("\n");
      expect(lines[0]).toBe(CONTRADICTION_HEADLINE);
      expect(lines).toContain(
        '  columns sent: DOES NOT MATCH. The record lists "dose", but counts no match, and a run with no match sends no columns.',
      );
      expect(stdout).not.toContain("its terms");
      expect(stdout).not.toContain("the terms it holds");
      expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
    });

    test("a version 1 record is not compared with the file beside it", async () => {
      const { recordPath } = await versionOneArtifacts();
      writeAgreedTerms(recordPath);
      editRecord(recordPath, (record) => (record.localIdentity = "Party C"));
      const { stdout, exitCode } = await runVerify({ record: recordPath });
      expect(stdout).not.toContain("DOES NOT MATCH");
      expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
    });
  });

  test("a received null the result wrote as an empty cell is named as the cause", async () => {
    // The operator's own re-supply path, end to end: the partner's one value was
    // null when it was committed, the result file wrote it as an empty cell, and
    // nothing in the retained files distinguishes that from a committed empty
    // string. The received-payload commitment therefore cannot reproduce -- and
    // the verdict names the reason instead of leaving a bare mismatch treated as
    // tampering.
    const dir = tmp();
    const { record, keys } = await buildExchangeRecord({
      ...baseInputs,
      associationTable: [[0], [0]],
      partnerPayloadReceived: { columns: ["status"], rows: [[null]] },
    });
    const recordPath = join(dir, "rec.json");
    writeFileSync(recordPath, serializeExchangeRecord(record));
    writeFileSync(join(dir, "rec.keys.json"), serializeVerificationKeys(keys));
    const inputPath = join(dir, "input.csv");
    writeFileSync(inputPath, "pid,dose\nP0,10mg\n");
    const resultPath = join(dir, "result.csv");
    writeFileSync(resultPath, "pid,partner_row,status\nP0,0,\n");

    const { stdout, exits, exitCode } = await runVerify({
      record: recordPath,
      "input-file": inputPath,
      "result-file": resultPath,
    });
    expect(exits).toEqual([]);
    expect(stdout).toContain(
      "commitment partnerPayloadReceived: DOES NOT MATCH",
    );
    expect(stdout).toContain(
      "note: the re-supplied received payload has empty cells",
    );
    expect(stdout).toContain(
      "cannot distinguish a committed empty string from a committed null",
    );
    // The commitments the result does reproduce still open, and the verdict is
    // still a failure: the note is a cause to check, not an exoneration.
    expect(stdout).toContain("commitment localPayloadSent: opened and matches");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
  });

  test("a mismatch with no empty cells earns no note", async () => {
    // The same re-supply shape as the null-reproduction case above, but the
    // committed and re-supplied values differ without either being empty: the
    // null explanation is impossible there, so the note must not appear beside
    // a mismatch it does not explain.
    const dir = tmp();
    const { record, keys } = await buildExchangeRecord({
      ...baseInputs,
      associationTable: [[0], [0]],
      partnerPayloadReceived: { columns: ["status"], rows: [["active"]] },
    });
    const recordPath = join(dir, "rec.json");
    writeFileSync(recordPath, serializeExchangeRecord(record));
    writeFileSync(join(dir, "rec.keys.json"), serializeVerificationKeys(keys));
    const inputPath = join(dir, "input.csv");
    writeFileSync(inputPath, "pid,dose\nP0,10mg\n");
    const resultPath = join(dir, "result.csv");
    writeFileSync(resultPath, "pid,partner_row,status\nP0,0,inactive\n");

    const { stdout, exits, exitCode } = await runVerify({
      record: recordPath,
      "input-file": inputPath,
      "result-file": resultPath,
    });
    expect(exits).toEqual([]);
    expect(stdout).toContain("VERIFICATION FAILED");
    expect(stdout).toContain(
      "commitment partnerPayloadReceived: DOES NOT MATCH",
    );
    expect(stdout).not.toContain(
      "cannot distinguish a committed empty string from a committed null",
    );
    expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
  });

  test("a failing record report and a passing signed report still roll up to the failure code", async () => {
    // A record verdict that already failed must survive a signed-record
    // verdict that passes after it, not be overwritten back to 0.
    const { recordPath, signedPath, identityPath, pin } =
      await exchangeArtifacts({
        associationTable: [[0], [0]],
        partnerPayloadReceived: { columns: ["status"], rows: [["active"]] },
      });
    const dir = tmp();
    const inputPath = join(dir, "input.csv");
    writeFileSync(inputPath, "pid,dose\nP0,10mg\n");
    const resultPath = join(dir, "result.csv");
    writeFileSync(resultPath, "pid,partner_row,status\nP0,0,inactive\n");

    const { stdout, exits, exitCode } = await runVerify({
      record: recordPath,
      "input-file": inputPath,
      "result-file": resultPath,
      "signed-record": signedPath,
      "identity-file": identityPath,
      "partner-fingerprint": pin,
    });
    expect(exits).toEqual([]);
    expect(stdout).toContain("VERIFICATION FAILED");
    expect(stdout).toContain("SIGNED RECEIPT VERIFIED");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
  });

  test("a failing record report and an incomplete signed report roll up to the failure code", async () => {
    // The incomplete code is the larger number, so a numeric maximum would
    // report the lesser verdict; the failure must win.
    const { recordPath, signedPath, identityPath } = await exchangeArtifacts({
      associationTable: [[0], [0]],
      partnerPayloadReceived: { columns: ["status"], rows: [["active"]] },
    });
    const dir = tmp();
    const inputPath = join(dir, "input.csv");
    writeFileSync(inputPath, "pid,dose\nP0,10mg\n");
    const resultPath = join(dir, "result.csv");
    writeFileSync(resultPath, "pid,partner_row,status\nP0,0,inactive\n");

    const { stdout, exits, exitCode } = await runVerify({
      record: recordPath,
      "input-file": inputPath,
      "result-file": resultPath,
      "signed-record": signedPath,
      "identity-file": identityPath,
    });
    expect(exits).toEqual([]);
    expect(stdout).toContain("VERIFICATION FAILED");
    expect(stdout).toContain("SIGNED RECEIPT INCOMPLETE");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
  });

  test("the verdict rollup ranks failed over incomplete over verified, in either order", () => {
    const failed = RECEIPT_VERIFICATION_FAILED_EXIT_CODE;
    const incomplete = RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE;
    const cases: Array<[number, number, number]> = [
      [0, 0, 0],
      [0, incomplete, incomplete],
      [incomplete, 0, incomplete],
      [incomplete, failed, failed],
      [failed, incomplete, failed],
      [failed, 0, failed],
    ];
    for (const [a, b, worse] of cases)
      expect(worseReceiptVerdictExitCode(a, b), `${a}, ${b}`).toBe(worse);
  });

  test("a signed receipt positional verifies the signatures alone", async () => {
    const { signedPath, identityPath, pin } = await exchangeArtifacts();
    const { stdout, exits, exitCode } = await runVerify({
      record: signedPath,
      "partner-fingerprint": pin,
      "identity-file": identityPath,
    });
    expect(exits).toEqual([]);
    expect(stdout).toMatch(/^SIGNED RECEIPT/);
    expect(stdout).toContain("matches a fingerprint you supplied");
    // No exchange record was named, so no commitment is opened or reported.
    expect(stdout).not.toContain("commitment");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });

  test("a verifier who is neither party anchors both certificates with the two fingerprints", async () => {
    const { recordPath, signedPath, pin, ownFingerprint } =
      await exchangeArtifacts();
    const run = (fingerprints: string[]) =>
      runVerify({
        record: recordPath,
        "signed-record": signedPath,
        "partner-fingerprint": fingerprints,
      });
    const wrong = `${"D".repeat(42)}A`;

    const both = await run([ownFingerprint, pin]);
    expect(both.exits).toEqual([]);
    expect(both.stdout).toContain("SIGNED RECEIPT VERIFIED");

    for (const pair of [
      [wrong, pin],
      [ownFingerprint, wrong],
    ]) {
      const { stdout, exitCode } = await run(pair);
      expect(stdout).toContain("SIGNED RECEIPT VERIFICATION FAILED");
      expect(stdout).toContain(
        "a fingerprint you supplied matches NEITHER certificate",
      );
      expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
    }

    for (const alone of [ownFingerprint, pin]) {
      const { stdout, exitCode } = await run([alone]);
      expect(stdout).toContain("SIGNED RECEIPT INCOMPLETE");
      expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
    }
  });

  test("the terms the receipt holds are enough for both verdicts", async () => {
    // The run's own artifacts, this party's retained files, and its config,
    // which is all an operator keeps: the receipt supplies the partner's half of
    // the agreed terms, so the record and the receipt both grade verified with
    // no terms document kept beside them.
    const { recordPath, signedPath, identityPath, pin } =
      await exchangeArtifacts({
        associationTable: [[0], [0]],
        resultSize: 1,
        partnerPayloadReceived: { columns: ["status"], rows: [["active"]] },
        // The run stated the send set its metadata disclosed.
        localTerms: {
          ...baseInputs.localTerms,
          payload: { send: [{ name: "dose" }] },
        },
      });
    const dir = tmp();
    const inputPath = join(dir, "input.csv");
    writeFileSync(inputPath, "pid,dose\nP0,10mg\n");
    const resultPath = join(dir, "result.csv");
    writeFileSync(resultPath, "pid,partner_row,status\nP0,0,active\n");
    const { stdout, exits, exitCode } = await runVerify({
      record: recordPath,
      "input-file": inputPath,
      "result-file": resultPath,
      "signed-record": signedPath,
      "identity-file": identityPath,
      "partner-fingerprint": pin,
      "config-file": writeYaml(
        YAML.stringify({
          linkage_terms: baseInputs.localTerms,
          metadata: [
            {
              name: "pid",
              type: "other",
              role: "identifier",
              is_payload: false,
            },
            { name: "dose", type: "other", role: "payload", is_payload: true },
          ],
        }),
      ),
    });
    expect(exits).toEqual([]);
    expect(stdout).toContain("agreed-terms hash: re-derives and matches");
    expect(stdout).toContain(
      "agreed-terms hash: matches the terms this exchange agreed on",
    );
    expect(stdout).toMatch(/^VERIFIED/);
    expect(stdout).toContain("SIGNED RECEIPT VERIFIED");
    expect(stdout).not.toContain("INCOMPLETE");
    expect(exitCode).toBe(0);
  });

  test("a result file an earlier version headed with row_id opens every commitment", async () => {
    const { recordPath } = await exchangeArtifacts({
      associationTable: [[0], [0]],
      resultSize: 1,
      partnerPayloadReceived: { columns: ["status"], rows: [["active"]] },
    });
    const dir = tmp();
    const inputPath = join(dir, "input.csv");
    writeFileSync(inputPath, "pid,dose\nP0,10mg\n");
    const resultPath = join(dir, "result.csv");
    writeFileSync(resultPath, "pid,row_id,status\nP0,0,active\n");
    const { stdout, exits } = await runVerify({
      record: recordPath,
      "input-file": inputPath,
      "result-file": resultPath,
      "config-file": writeYaml(
        YAML.stringify({ linkage_terms: baseInputs.localTerms }),
      ),
    });
    expect(exits).toEqual([]);
    for (const commitment of [
      "localPayloadSent",
      "partnerPayloadReceived",
      "associationTable",
    ])
      expect(stdout).toContain(`commitment ${commitment}: opened and matches`);
  });

  // --- the delimiter the retained files are re-read by ------------------------
  // The files a verification re-reads are the ones an exchange wrote, so the
  // configuration that ran it names how to read them back.

  /** An exchange record whose commitments the retained files below reproduce,
   *  with those two files written with `delimiter`. */
  async function retainedRun(delimiter: string): Promise<{
    recordPath: string;
    inputPath: string;
    resultPath: string;
  }> {
    const { recordPath } = await exchangeArtifacts({
      associationTable: [[0], [0]],
      resultSize: 1,
      partnerPayloadReceived: { columns: ["status"], rows: [["active"]] },
    });
    const dir = tmp();
    const inputPath = join(dir, "input.csv");
    writeFileSync(inputPath, `pid${delimiter}dose\nP0${delimiter}10mg\n`);
    const resultPath = join(dir, "result.csv");
    writeFileSync(
      resultPath,
      `pid${delimiter}partner_row${delimiter}status\n` +
        `P0${delimiter}0${delimiter}active\n`,
    );
    return { recordPath, inputPath, resultPath };
  }

  test("the configuration's csv_delimiter re-reads the files an exchange wrote", async () => {
    const { recordPath, inputPath, resultPath } = await retainedRun("|");
    const shared = {
      record: recordPath,
      "input-file": inputPath,
      "result-file": resultPath,
    };
    const configured = await runVerify({
      ...shared,
      "config-file": writeYaml(
        YAML.stringify({
          linkage_terms: baseInputs.localTerms,
          csv_delimiter: "|",
        }),
      ),
    });
    expect(configured.exits).toEqual([]);
    expect(configured.stdout).toContain(
      "commitment localPayloadSent: opened and matches",
    );
    // The discriminating case: the same files under a configuration that names
    // commas are re-read as one column apiece and reproduce nothing. Left to
    // PapaParse's own detection both runs would read the pipes and pass, so
    // this is what shows the configured value reached the read.
    const commas = await runVerify({
      ...shared,
      "config-file": writeYaml(
        YAML.stringify({
          linkage_terms: baseInputs.localTerms,
          csv_delimiter: ",",
        }),
        "commas.yaml",
      ),
    });
    expect(commas.stdout).not.toContain(
      "commitment localPayloadSent: opened and matches",
    );
  });

  test("--csv-delimiter re-reads the files whatever the configuration names", async () => {
    // The paths are named on this command line and need not be the files that
    // configuration's own exchange wrote, so the flag governs over its value.
    const { recordPath, inputPath, resultPath } = await retainedRun("|");
    const { stdout, exits } = await runVerify({
      record: recordPath,
      "input-file": inputPath,
      "result-file": resultPath,
      "csv-delimiter": "|",
      "config-file": writeYaml(
        YAML.stringify({
          linkage_terms: baseInputs.localTerms,
          csv_delimiter: ",",
        }),
      ),
    });
    expect(exits).toEqual([]);
    expect(stdout).toContain("commitment localPayloadSent: opened and matches");
  });

  test("a receipt whose copy of the partner's terms is not this run's fails", async () => {
    // The receipt is verified on its own, so the agreed-terms hash is re-derived
    // from the configuration and the receipt's copy rather than read off an
    // exchange record, and neither signature covers that copy.
    const { signedPath, pin, ownFingerprint } = await exchangeArtifacts();
    const shared = {
      record: signedPath,
      "partner-fingerprint": [pin, ownFingerprint],
      "config-file": writeYaml(
        YAML.stringify({ linkage_terms: baseInputs.localTerms }),
      ),
    };
    const carried = await runVerify(shared);
    expect(carried.stdout).toContain(
      "agreed-terms hash: matches the terms this exchange agreed on",
    );
    writeFileSync(
      signedPath,
      JSON.stringify({
        ...readSignedRecordFile(signedPath).record,
        partnerTerms: { ...baseInputs.partnerTerms, date: "2025-02-02" },
      }),
    );
    const altered = await runVerify(shared);
    expect(altered.exits).toEqual([]);
    expect(altered.stdout).toContain(
      "agreed-terms hash: DOES NOT MATCH the terms this exchange agreed on",
    );
    expect(altered.exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
  });

  test("a receipt whose embedded terms were stripped leaves the hash to the exchange record", async () => {
    // The envelope is unsigned, so a holder may drop it: every signature check
    // is unchanged and the line names the input that supplies the hash instead.
    const { signedPath, pin, ownFingerprint } = await exchangeArtifacts();
    const { partnerTerms: _dropped, ...stripped } =
      readSignedRecordFile(signedPath).record;
    writeFileSync(signedPath, JSON.stringify(stripped, null, 2) + "\n");
    const { stdout, exits, exitCode } = await runVerify({
      record: signedPath,
      "partner-fingerprint": [pin, ownFingerprint],
      "config-file": writeYaml(
        YAML.stringify({ linkage_terms: baseInputs.localTerms }),
      ),
    });
    expect(exits).toEqual([]);
    expect(stdout).toContain("receipt signature: verifies over this receipt's");
    expect(stdout).toContain(
      "agreed-terms hash: not checked (pass the exchange record)",
    );
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });

  describe("a receipt whose carried terms this version cannot read", () => {
    // The carried copy is outside both signatures, so a copy a later build's
    // terms schema refuses is set aside and the signatures are verified.
    async function receiptWithUnreadableTerms(): Promise<{
      recordPath: string;
      signedPath: string;
      pin: string;
      ownFingerprint: string;
    }> {
      const { recordPath, signedPath, pin, ownFingerprint } =
        await versionOneArtifacts();
      const record = readSignedRecordFile(signedPath).record;
      writeFileSync(
        signedPath,
        JSON.stringify(
          {
            ...record,
            partnerTerms: { ...record.partnerTerms, linkageFields: [] },
          },
          null,
          2,
        ) + "\n",
      );
      return { recordPath, signedPath, pin, ownFingerprint };
    }

    test("reads the receipt, setting the carried terms aside", async () => {
      const { signedPath } = await receiptWithUnreadableTerms();
      const read = readSignedRecordFile(signedPath);
      expect(read.carriedTermsSetAside).toBe(true);
      expect(read.record.partnerTerms).toBeUndefined();
    });

    test("verifies the signatures and names the cause of the unchecked terms hash", async () => {
      const { signedPath, pin, ownFingerprint } =
        await receiptWithUnreadableTerms();
      const { stdout, exits, exitCode } = await runVerify({
        record: signedPath,
        "partner-fingerprint": [pin, ownFingerprint],
        "config-file": writeYaml(
          YAML.stringify({ linkage_terms: baseInputs.localTerms }),
        ),
      });
      expect(exits).toEqual([]);
      expect(stdout).toContain(
        "receipt signature: verifies over this receipt's",
      );
      expect(stdout).toContain(
        "agreed-terms hash: not checked (the copy of one party's terms in " +
          "the signed receipt could not be read, so it was not used; pass " +
          "the exchange record)",
      );
      expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
    });

    test("leaves a record's terms hash to the agreed-terms file", async () => {
      const { recordPath, signedPath } = await receiptWithUnreadableTerms();
      const args = {
        record: recordPath,
        "signed-record": signedPath,
        "config-file": writeYaml(
          YAML.stringify({ linkage_terms: baseInputs.localTerms }),
        ),
      };
      const without = await runVerify(args);
      expect(without.stdout).toContain(
        "agreed-terms hash: not checked (the copy of one party's terms in " +
          "the signed receipt could not be read, so it was not used; save " +
          "either party's agreed-terms file as " +
          `${recordPath.replace(/\.json$/, ".terms.json")})`,
      );
      writeAgreedTerms(recordPath);
      const { stdout, exits } = await runVerify(args);
      expect(exits).toEqual([]);
      expect(stdout).toContain("agreed-terms hash: re-derives and matches");
      expect(stdout).not.toContain("could not be read, so it was not used");
    });

    test("still refuses a receipt whose signed content does not parse", async () => {
      const { signedPath } = await receiptWithUnreadableTerms();
      const record = readSignedRecordFile(signedPath).record;
      writeFileSync(
        signedPath,
        JSON.stringify({
          ...record,
          content: { ...record.content, binder: "not base64url!" },
          partnerTerms: { linkageFields: [] },
        }),
      );
      const { exits, stderr } = await runVerify({ record: signedPath });
      expect(exits).toEqual([64]);
      expect(stderr).toContain("is not a valid signed receipt");
    });
  });

  test("a signed receipt of another format is refused naming the remedy", async () => {
    // A format this build does not read is refused, and the refusal leaves
    // the operator somewhere to go: the run's exchange record.
    const { recordPath, signedPath } = await exchangeArtifacts();
    const other = {
      ...readSignedRecordFile(signedPath).record,
      version: "alcove-signed-receipt/v3",
    };
    writeFileSync(signedPath, JSON.stringify(other, null, 2) + "\n");
    const { stdout, stderr, exits } = await runVerify({
      record: recordPath,
      "signed-record": signedPath,
    });
    expect(exits).toEqual([64]);
    expect(stderr).toContain(
      "the version the file states: alcove-signed-receipt/v3",
    );
    expect(stderr).toContain("verify that run from its exchange record");
    expect(stdout).toBe("");
  });

  test("an exchange record with --signed-record verifies both artifacts", async () => {
    const { recordPath, signedPath, identityPath, pin } =
      await exchangeArtifacts();
    const { stdout, exits, exitCode } = await runVerify({
      record: recordPath,
      "signed-record": signedPath,
      "partner-fingerprint": pin,
      "identity-file": identityPath,
    });
    expect(exits).toEqual([]);
    expect(stdout).toContain(
      "partner signatures: checked below, against the signed receipt",
    );
    // Naming the exchange record is what supplies the identities, the
    // agreed-terms hash, and the run binder the signature checks are anchored to,
    // so the signed half reaches verified rather than incomplete.
    expect(stdout).toContain("SIGNED RECEIPT VERIFIED");
    expect(stdout).toContain(
      "receipt-record pairing: this receipt and this exchange record are " +
        "from the same run",
    );
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });

  test("a pair naming only one party leaves BOTH identity checks unperformed", async () => {
    // `linkage_terms.identity` is optional, and this command reads whatever files
    // it is handed -- a record of an unnamed run, or terms with the field left
    // out. A half-supplied pair is the shape that must not half-check: expected
    // identities are unordered and matched onto the two certificates as a
    // bijection, so anchoring one name would leave the other certificate's check
    // treated as performed against a name nobody supplied. The verdict says the
    // check was not performed, and names what would supply it, on both sources.
    const { identity: _unnamed, ...unnamedPartnerTerms } =
      baseInputs.partnerTerms;
    // Built over the half-named pair so the record, its terms hash, and the terms
    // documents below all agree: identity is the only thing left unchecked.
    const { recordPath, signedPath, identityPath, pin } =
      await exchangeArtifacts({ partnerTerms: unnamedPartnerTerms });
    writeFileSync(
      signedPath,
      JSON.stringify({
        ...readSignedRecordFile(signedPath).record,
        partnerTerms: unnamedPartnerTerms,
      }),
    );
    const recordSourced = await runVerify({
      record: recordPath,
      "signed-record": signedPath,
      "partner-fingerprint": pin,
      "identity-file": identityPath,
    });
    const termsSourced = await runVerify({
      record: signedPath,
      "partner-fingerprint": pin,
      "identity-file": identityPath,
      "config-file": writeYaml(
        YAML.stringify({ linkage_terms: baseInputs.localTerms }),
      ),
    });
    for (const { stdout, exits, exitCode } of [recordSourced, termsSourced]) {
      expect(exits).toEqual([]);
      const identityLines = stdout
        .split("\n")
        .filter((line) => line.includes("asserted identity:"));
      expect(identityLines).toHaveLength(2);
      for (const line of identityLines) {
        // The cause is the exchange's own state, not an input still to pass:
        // both sources here were supplied, so directing the operator at the
        // record or the terms would send them after what they already gave.
        expect(line).toContain("names fewer than two parties");
        expect(line).not.toContain("pass the exchange record");
      }
      // Unchecked, never a verdict: neither party is reported as matching or as
      // contradicting a name that was never supplied.
      expect(stdout).not.toContain("asserted identity: matches");
      expect(stdout).not.toContain("asserted identity: DOES NOT MATCH");
      // Short of verified, and nobody is accused: an unperformed check is not a
      // failure.
      expect(stdout).toContain("SIGNED RECEIPT INCOMPLETE");
      expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
    }

    // The other cause of an unperformed identity check, so the two are told
    // apart rather than collapsed into one message: with neither the record nor
    // both terms in hand there IS an input to pass, and the line names it.
    const { stdout: unsourced } = await runVerify({
      record: signedPath,
      "partner-fingerprint": pin,
      "identity-file": identityPath,
    });
    expect(unsourced).toContain(
      "asserted identity: not checked (no expected identities; pass the " +
        "exchange record, or your terms with --config-file beside your own " +
        "copy of the signed receipt)",
    );
  });

  test("a record from another run of this partnership fails the pairing", async () => {
    // Both artifacts are genuine and the agreed terms are the same, so the run
    // binder is the only thing that separates them -- the failure the pairing
    // exists to catch, and the one an operator holding a recurring exchange's
    // artifacts can actually make.
    const { recordPath, signedPath, identityPath, pin } =
      await exchangeArtifacts({ receiptBinder: "b3RoZXJSdW5CaW5kZXI" });
    const { stdout, exits, exitCode } = await runVerify({
      record: recordPath,
      "signed-record": signedPath,
      "partner-fingerprint": pin,
      "identity-file": identityPath,
    });
    expect(exits).toEqual([]);
    expect(stdout).toContain("SIGNED RECEIPT VERIFICATION FAILED");
    expect(stdout).toContain(
      "receipt-record pairing: DOES NOT MATCH: the receipt and the exchange " +
        "record hold different run identifiers",
    );
    // Distinguishable from the other failure classes: every signature, identity,
    // and anchor in this record still checks out.
    expect(stdout).toContain("receipt signature: verifies over this receipt's");
    expect(stdout).toContain("asserted identity: matches an identity expected");
    expect(stdout).toContain("agreed-terms hash: matches the terms");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
  });

  test("a record of an exchange that produced no receipt is reported as unpaired", async () => {
    const { recordPath, signedPath, identityPath, pin } =
      await exchangeArtifacts({ receiptBinder: undefined });
    const { stdout, exits, exitCode } = await runVerify({
      record: recordPath,
      "signed-record": signedPath,
      "partner-fingerprint": pin,
      "identity-file": identityPath,
    });
    expect(exits).toEqual([]);
    expect(stdout).toContain(
      "receipt-record pairing: the exchange record holds no run identifier",
    );
    expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
  });

  test("a signed receipt verified alone leaves the pairing unchecked", async () => {
    // The third party handed one artifact: the pairing is reported as not checked
    // rather than failed, and that alone holds the verdict short of verified.
    const { signedPath, pin, ownFingerprint } = await exchangeArtifacts();
    const { stdout, exits, exitCode } = await runVerify({
      record: signedPath,
      "partner-fingerprint": [pin, ownFingerprint],
    });
    expect(exits).toEqual([]);
    expect(stdout).toContain("receipt-record pairing: not checked");
    expect(stdout).toContain("SIGNED RECEIPT INCOMPLETE");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });

  test("the partner's pin alone leaves this party's own slot unanchored", async () => {
    // The pin is evidence about the partner and reaches only the partner's
    // certificate; without something anchoring this party's own slot the verdict
    // is graded, not verified, and names the slot it could not reach.
    const { recordPath, signedPath, pin } = await exchangeArtifacts();
    const { stdout, exits, exitCode } = await runVerify({
      record: recordPath,
      "signed-record": signedPath,
      "partner-fingerprint": pin,
    });
    expect(exits).toEqual([]);
    expect(stdout).toContain("SIGNED RECEIPT INCOMPLETE");
    expect(stdout).toContain(
      "Nothing you supplied confirms who holds the initiator's certificate.",
    );
    expect(stdout).not.toContain("SIGNED RECEIPT VERIFIED");
    // Short of verified, not contradicted: the incomplete code, not 65.
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });

  test("a verifier that was party to neither exchange pins both signers", async () => {
    const { signedPath, pin, ownFingerprint } = await exchangeArtifacts();
    const { stdout, exits, exitCode } = await runVerify({
      record: signedPath,
      "partner-fingerprint": [pin, ownFingerprint],
    });
    expect(exits).toEqual([]);
    expect(stdout).toContain("SIGNED RECEIPT INCOMPLETE");
    // No exchange record and no terms, so the identities and the agreed-terms
    // hash stay unchecked; what both pins settle is the anchoring.
    expect(stdout).not.toContain("Nothing you supplied confirms who holds");
    expect(stdout).not.toContain("whose certificates these are");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });

  test("a third pinned value is refused rather than quietly dropped", async () => {
    const { signedPath, pin, ownFingerprint } = await exchangeArtifacts();
    const { stderr, exits } = await runVerify({
      record: signedPath,
      "partner-fingerprint": [pin, ownFingerprint, pin],
    });
    expect(exits).toEqual([64]);
    expect(stderr).toContain("may be given at most twice");
  });

  test("a --identity-file that is not one of the certificates fails the run", async () => {
    // Naming it asserts this is a receipt this party signed, so a value matching
    // neither certificate contradicts the run.
    const { signedPath, pin } = await exchangeArtifacts();
    const outsiderPath = join(tmp(), "outsider.json");
    writeFileSync(
      outsiderPath,
      serializeSigningIdentity(
        await generateSigningIdentity("Party C", {
          privateKey: {
            kty: "EC",
            crv: "P-256",
            x: "HxQBRr-xslH4T03b4NTNz9d6_ZhKlSDjV5QCH4MSu54",
            y: "7JlaCLH6dwTfPcwLUKlmUmP7dxH5X5-KRJxQluR8iSs",
            d: "ISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-P0A",
          },
        }),
      ),
    );
    const { stdout, exits, exitCode } = await runVerify({
      record: signedPath,
      "partner-fingerprint": pin,
      "identity-file": outsiderPath,
    });
    expect(exits).toEqual([]);
    expect(stdout).toContain("SIGNED RECEIPT VERIFICATION FAILED");
    expect(stdout).toContain(
      "the signing key you named matches NEITHER certificate",
    );
    expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
  });

  test("a --identity-file that does not exist is refused, not verified unanchored", async () => {
    const { signedPath, pin } = await exchangeArtifacts();
    const { stderr, exits } = await runVerify({
      record: signedPath,
      "partner-fingerprint": pin,
      "identity-file": join(tmp(), "absent.json"),
    });
    expect(exits).toEqual([64]);
    expect(stderr).toContain("does not exist");
  });

  test("--identity-file with no signed receipt named is refused", async () => {
    const { recordPath, identityPath } = await exchangeArtifacts();
    const { stderr, exits } = await runVerify({
      record: recordPath,
      "identity-file": identityPath,
    });
    expect(exits).toEqual([64]);
    expect(stderr).toContain("no signed receipt was named");
  });

  test("an identity file whose private key no longer matches still anchors the slot", async () => {
    // This command signs nothing, so the anchor comes from the certificate half
    // alone and the private key beside it is never imported: a file the signing
    // path refuses as inconsistent still says whose certificate holds the slot.
    const { signedPath, identityPath, pin } = await exchangeArtifacts();
    const stored = JSON.parse(readFileSync(identityPath, "utf8")) as Record<
      string,
      unknown
    >;
    const other = await generateSigningIdentity("Party A");
    writeFileSync(
      identityPath,
      JSON.stringify({ ...stored, privateKey: other.privateKey }),
    );
    const { stdout, exits, exitCode } = await runVerify({
      record: signedPath,
      "partner-fingerprint": pin,
      "identity-file": identityPath,
    });
    expect(exits).toEqual([]);
    expect(stdout).toContain("is your own signing key's certificate");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });

  test.skipIf(process.platform === "win32")(
    "an identity file readable by other users is still reported",
    async () => {
      // Taking only the certificate half does not make the file safe to leave
      // world-readable: the private key is still in it, and the warning names it.
      const { signedPath, identityPath, pin } = await exchangeArtifacts();
      fs.chmodSync(identityPath, 0o644);
      const { stderr, exits } = await runVerify({
        record: signedPath,
        "log-level": "warn",
        "partner-fingerprint": pin,
        "identity-file": identityPath,
      });
      expect(exits).toEqual([]);
      expect(stderr).toContain("restrict to 0600");
      expect(stderr).toContain("signing private key");
    },
  );

  test("with no identity path named, the own slot is unanchored and the verdict incomplete", async () => {
    // No --identity-file and no config, and no identity at the default
    // location, so nothing anchors this party's slot. The verdict grades INCOMPLETE and
    // names the slot; it is not a refusal, since a verification run reaches a
    // verdict without an identity of its own.
    const { signedPath, pin } = await exchangeArtifacts();
    const { stdout, stderr, exits, exitCode } = await runVerify({
      record: signedPath,
      "log-level": "warn",
      "partner-fingerprint": pin,
    });
    expect(exits).toEqual([]);
    expect(stdout).toContain("SIGNED RECEIPT INCOMPLETE");
    expect(stdout).toContain(
      "Nothing you supplied confirms who holds the initiator's certificate",
    );
    expect(stdout).toContain("name your own signing key with");
    expect(stderr).toBe("");
    expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
  });

  test("with no identity path named, no signing identity file but the one at the default location is read", async () => {
    // A run naming no identity looks only where `alcove signing fingerprint` would
    // have put one: a read anywhere else would open a file holding a private
    // key that the operator never named.
    const { signedPath, identityPath, pin } = await exchangeArtifacts();
    const configHome = tmp();
    const defaultPath = join(
      configHome,
      "alcove",
      "alcove-signing-identity.json",
    );
    const readFile = vi.spyOn(fs, "readFileSync");
    try {
      const { stdout, exits } = await withConfigHome(configHome, () =>
        runVerify({ record: signedPath, "partner-fingerprint": pin }),
      );
      expect(exits).toEqual([]);
      expect(stdout).toContain("SIGNED RECEIPT INCOMPLETE");
      const opened = readFile.mock.calls.map(([target]) => String(target));
      expect(opened).not.toContain(identityPath);
      for (const candidate of opened.filter((p) =>
        /signing-identity|\.alcove/.test(p),
      ))
        expect(candidate).toBe(defaultPath);
    } finally {
      readFile.mockRestore();
    }
  });

  test("an identity at the default location anchors the own slot with no path named", async () => {
    const { signedPath, identityPath, pin } = await exchangeArtifacts();
    const configHome = tmp();
    mkdirSync(join(configHome, "alcove"), { mode: 0o700 });
    writeFileSync(
      join(configHome, "alcove", "alcove-signing-identity.json"),
      readFileSync(identityPath, "utf8"),
      { mode: 0o600 },
    );
    const { stdout, exits } = await withConfigHome(configHome, () =>
      runVerify({ record: signedPath, "partner-fingerprint": pin }),
    );
    expect(exits).toEqual([]);
    expect(stdout).toContain("is your own signing key's certificate");
  });

  describe("an identity beside the configuration at the default location", () => {
    /** A configuration in its own folder, with the signed receipt and, where
     * `withIdentity`, this party's identity beside it. */
    async function besideConfiguration(withIdentity: boolean) {
      const { signedPath, identityPath, pin } = await exchangeArtifacts();
      const configPath = writeYaml(
        `signing:\n  mode: certificate\n  partner_fingerprint: ${pin}\n`,
      );
      const beside = join(dirname(configPath), ".alcove-signing-identity.json");
      if (withIdentity)
        writeFileSync(beside, readFileSync(identityPath, "utf8"), {
          mode: 0o600,
        });
      return { signedPath, configPath, beside };
    }

    test("in the image with nothing mounted, it draws no warning about the unmounted folder, and still anchors", async () => {
      const { signedPath, configPath } = await besideConfiguration(true);
      const unmounted = join(tmp(), "run-signing");
      const { stdout, stderr, exits } = await withSigningEnvironment(
        { ALCOVE_SIGNING_DIR: unmounted },
        () =>
          runVerify({
            record: signedPath,
            "log-level": "warn",
            "config-file": configPath,
          }),
      );
      expect(exits).toEqual([]);
      expect(stdout).toContain("is your own signing key's certificate");
      expect(stderr).not.toContain("Nothing is mounted");
      expect(stderr).not.toContain("beside your configuration");
    });

    test("in the image with nothing mounted, it names the identity file it anchors with, and warns of nothing", async () => {
      const { signedPath, configPath, beside } =
        await besideConfiguration(true);
      const unmounted = join(tmp(), "run-signing");
      const { stdout, stderr, exits } = await withSigningEnvironment(
        { ALCOVE_SIGNING_DIR: unmounted },
        () =>
          runVerify({
            record: signedPath,
            "log-level": "info",
            "config-file": configPath,
          }),
      );
      expect(exits).toEqual([]);
      expect(stdout).toContain("is your own signing key's certificate");
      expect(stderr).toContain(
        `checking this party's certificate against ${beside} (beside your configuration)`,
      );
      expect(stderr).not.toContain("Nothing is mounted");
      expect(stderr).not.toContain("not in your signing folder");
    });

    test("a default-location identity in an older format warns with the replacement command beneath", async () => {
      const { signedPath, configPath, beside } =
        await besideConfiguration(true);
      writeOlderFormatIdentity(beside);
      const { stderr, exits } = await withSigningEnvironment(
        { ALCOVE_SIGNING_DIR: join(tmp(), "run-signing") },
        () =>
          runVerify({
            record: signedPath,
            "log-level": "warn",
            "config-file": configPath,
          }),
      );
      expect(exits).toEqual([]);
      const lines = stderr.split("\n");
      const warning = lines.findIndex((line) =>
        line.includes("could not be read, so it anchors no certificate"),
      );
      expect(warning).toBeGreaterThanOrEqual(0);
      expect(lines[warning + 1]).toBe(
        `  alcove signing fingerprint --identity-file=${pathAsShellWord(beside)} --force --identity=NAME`,
      );
    });

    test("on a host with the signing folder present, it warns naming both and still anchors", async () => {
      const { signedPath, configPath, beside } =
        await besideConfiguration(true);
      const configHome = tmp();
      const folder = join(configHome, "alcove");
      mkdirSync(folder, { mode: 0o700 });
      const { stdout, stderr, exits } = await withConfigHome(configHome, () =>
        runVerify({
          record: signedPath,
          "log-level": "warn",
          "config-file": configPath,
        }),
      );
      expect(exits).toEqual([]);
      expect(stdout).toContain("is your own signing key's certificate");
      expect(stderr).toContain(
        `Your signing key is beside your configuration, at ${beside}, ` +
          `not in your signing folder, ${folder}.`,
      );
    });

    test("with no identity there, it gives no location warning", async () => {
      const { signedPath, configPath } = await besideConfiguration(false);
      const unmounted = join(tmp(), "run-signing");
      const { stdout, stderr, exits } = await withSigningEnvironment(
        { ALCOVE_SIGNING_DIR: unmounted },
        () =>
          runVerify({
            record: signedPath,
            "log-level": "info",
            "config-file": configPath,
          }),
      );
      expect(exits).toEqual([]);
      expect(stdout).toContain("SIGNED RECEIPT INCOMPLETE");
      expect(stderr).not.toContain("checking this party's certificate");
      expect(stderr).not.toContain("Nothing is mounted");
      expect(stderr).not.toContain("beside your configuration");
    });
  });

  test.skipIf(process.platform === "win32")(
    "an identity on a read-only directory anchors the slot and is not written",
    async () => {
      // The custody shape a credentials mount has: the file is read and nothing
      // beside it is written, so the whole directory can be mounted read-only.
      const { signedPath, identityPath, pin } = await exchangeArtifacts();
      const readOnlyDir = tmp();
      const mounted = join(readOnlyDir, "alcove-signing-identity.json");
      writeFileSync(mounted, readFileSync(identityPath, "utf8"), {
        mode: 0o600,
      });
      fs.chmodSync(mounted, 0o600);
      const before = fs.readdirSync(readOnlyDir).sort();
      fs.chmodSync(readOnlyDir, 0o500);
      try {
        const { stdout, exits, exitCode } = await runVerify({
          record: signedPath,
          "partner-fingerprint": pin,
          "identity-file": mounted,
        });
        expect(exits).toEqual([]);
        expect(stdout).toContain("is your own signing key's certificate");
        expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
        expect(fs.readdirSync(readOnlyDir).sort()).toEqual(before);
        expect(fs.readFileSync(mounted, "utf8")).toBe(
          readFileSync(identityPath, "utf8"),
        );
      } finally {
        fs.chmodSync(readOnlyDir, 0o700);
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "a world-readable identity named by the config is still reported",
    async () => {
      // The config's identity_file is a path the operator wrote but did not pass
      // on this command line, and reading it is still a read of a private key, so
      // the permission nudge fires on that route too.
      const { signedPath, identityPath, pin } = await exchangeArtifacts();
      fs.chmodSync(identityPath, 0o644);
      const configPath = writeYaml(
        `signing:\n  mode: certificate\n  partner_fingerprint: ${pin}\n` +
          `  identity_file: ${identityPath}\n`,
      );
      const { stdout, stderr, exits, exitCode } = await runVerify({
        record: signedPath,
        "log-level": "warn",
        "config-file": configPath,
      });
      expect(exits).toEqual([]);
      expect(stdout).toContain("is your own signing key's certificate");
      expect(stderr).toContain(identityPath);
      expect(stderr).toContain("restrict to 0600");
      expect(stderr).toContain("signing private key");
      expect(exitCode).toBe(RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE);
    },
  );

  describe("a receipt signed with an earlier key", () => {
    /** The fingerprint of the partner's new key, which signed no receipt here. */
    const currentPin = `${"D".repeat(42)}A`;

    test("of the partner: the new fingerprint refuses it, and the earlier one given by hand verifies it", async () => {
      const { recordPath, signedPath, identityPath, pin } =
        await exchangeArtifacts();
      const run = {
        record: recordPath,
        "signed-record": signedPath,
        "config-file": writeYaml(
          `signing:\n  mode: certificate\n  partner_fingerprint: ${currentPin}\n` +
            `  identity_file: ${identityPath}\n  partner_predecessor:\n` +
            `    fingerprint: ${pin}\n    replaced_on: 2026-12-18\n`,
        ),
      };
      const refused = await runVerify(run);
      expect(refused.exits).toEqual([]);
      expect(refused.stdout).toContain("SIGNED RECEIPT VERIFICATION FAILED");
      expect(refused.stdout).toContain(
        "pass that key's fingerprint with --partner-fingerprint, from your " +
          "own notes or from that party, not from this receipt.",
      );
      expect(refused.exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);

      const verified = await runVerify({ ...run, "partner-fingerprint": pin });
      expect(verified.exits).toEqual([]);
      expect(verified.stdout).toContain("SIGNED RECEIPT VERIFIED");
    });

    test("of the verifier's own: the new key does not anchor it, and the earlier fingerprint given by hand does", async () => {
      const { recordPath, signedPath, pin, ownFingerprint } =
        await exchangeArtifacts();
      // The file v0.9.0-beta.2 wrote states its earlier certificate, which no
      // longer anchors anything.
      const identityPath = join(tmp(), "identity.json");
      fs.copyFileSync(UPGRADED_KEY_FILE, identityPath);
      const run = {
        record: recordPath,
        "signed-record": signedPath,
        "config-file": writeYaml(
          `signing:\n  mode: certificate\n  partner_fingerprint: ${pin}\n` +
            `  identity_file: ${identityPath}\n`,
        ),
      };
      const unanchored = await runVerify(run);
      expect(unanchored.exits).toEqual([]);
      expect(unanchored.stdout).toContain("SIGNED RECEIPT INCOMPLETE");
      expect(unanchored.stdout).toContain(
        "To check a receipt you signed with an earlier key, pass that key's " +
          "fingerprint, from your own notes, and your partner's, each with " +
          "--partner-fingerprint.",
      );

      const verified = await runVerify({
        ...run,
        "partner-fingerprint": [ownFingerprint, pin],
      });
      expect(verified.exits).toEqual([]);
      expect(verified.stdout).toContain("SIGNED RECEIPT VERIFIED");

      const named = await runVerify({
        ...run,
        "partner-fingerprint": [ownFingerprint, pin],
        "identity-file": identityPath,
      });
      expect(named.stdout).toContain("SIGNED RECEIPT VERIFICATION FAILED");
      expect(named.stdout).toContain(
        "If you signed it with an earlier key, leave out --identity-file",
      );
      expect(named.exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
    });
  });

  describe("the partner's pin in --config-file, written in a form the signing loader refuses", () => {
    const goodPin = `${"D".repeat(42)}A`;
    test.each([
      ["a null value", "  partner_fingerprint:\n"],
      [
        "both spellings, the snake_case one valid",
        `  partner_fingerprint: ${goodPin}\n  partnerFingerprint: garbage\n`,
      ],
      [
        "both spellings, the camelCase one valid",
        `  partnerFingerprint: ${goodPin}\n  partner_fingerprint: garbage\n`,
      ],
    ])(
      "%s is refused with exit 64, no verdict and the loader's message",
      async (_case, pinLines) => {
        const { recordPath, signedPath, identityPath } =
          await exchangeArtifacts();
        const configPath = writeYaml(
          "signing:\n  mode: certificate\n" +
            `  identity_file: ${identityPath}\n${pinLines}`,
        );
        let loaderMessage: string | undefined;
        try {
          readInviteConfigSource(configPath)?.signing();
        } catch (err) {
          loaderMessage = (err as Error).message;
        }
        expect(loaderMessage).toContain("has an invalid signing block");
        const { stdout, stderr, exits } = await runVerify({
          record: recordPath,
          "signed-record": signedPath,
          "config-file": configPath,
        });
        expect(exits).toEqual([64]);
        expect(stderr).toContain(loaderMessage);
        expect(stdout).toBe("");
      },
    );

    test("a string that is not a fingerprint keeps its own refusal", async () => {
      const { recordPath, signedPath, identityPath } =
        await exchangeArtifacts();
      const { stdout, stderr, exits } = await runVerify({
        record: recordPath,
        "signed-record": signedPath,
        "config-file": writeYaml(
          "signing:\n  mode: certificate\n" +
            `  identity_file: ${identityPath}\n  partner_fingerprint: too-short\n`,
        ),
      });
      expect(exits).toEqual([64]);
      expect(stderr).toContain("not a certificate fingerprint");
      expect(stdout).toBe("");
    });
  });

  describe("a partner certificate whose ML-DSA-87 self-signature does not verify", () => {
    // Measured for the wording of the pin notices: a run that cannot verify
    // ML-DSA-87 pins such a certificate and writes the receipt as received,
    // and record verify, on a runtime that verifies ML-DSA-87, checks it.
    test("fails the receipt where this runtime verifies ML-DSA-87", async () => {
      expect(await RUNTIME_ML_DSA_87_SUPPORT.verifies()).toBe(true);
      const dir = tmp();
      const own = await generateSigningIdentity("Party A");
      const partner = await generateSigningIdentity("Party B", {
        format: "v2",
      });
      const other = await generateSigningIdentity("Party B", {
        format: "v2",
      });
      const responder = await signReceiptBlock(
        await signingKeyHandleFromIdentity(partner),
        receiptContent,
        "responder",
      );
      const record: DualSignedRecord = {
        version: SIGNED_RECEIPT_V2_VERSION,
        content: receiptContent,
        initiator: await signReceiptBlock(
          await signingKeyHandleFromIdentity(own),
          receiptContent,
          "initiator",
        ),
        responder: {
          ...responder,
          certificate: {
            ...partner.certificate,
            mlDsaSignature: (other.certificate as { mlDsaSignature: string })
              .mlDsaSignature,
          } as typeof partner.certificate,
        },
      };
      const signedPath = join(dir, "receipt.json");
      writeFileSync(signedPath, serializeDualSignedRecord(record));
      const identityPath = join(dir, "identity.json");
      writeFileSync(identityPath, serializeSigningIdentity(own));

      const { stdout, exits, exitCode } = await runVerify({
        record: signedPath,
        "partner-fingerprint": await computeCertificateFingerprint(
          partner.certificate,
        ),
        "identity-file": identityPath,
      });
      expect(exits).toEqual([]);
      expect(stdout).toContain("SELF-SIGNATURE DOES NOT VERIFY");
      expect(exitCode).toBe(RECEIPT_VERIFICATION_FAILED_EXIT_CODE);
    });
  });

  describe("a signing block in --config-file that is not a mapping", () => {
    test.each([
      ["a list", "signing:\n  - partner_fingerprint: garbage\n"],
      ["a string", "signing: certificate\n"],
      ["a number", "signing: 5\n"],
      ["empty", "signing:\n"],
    ])(
      "%s is refused with exit 64, no verdict and the loader's message",
      async (_case, yaml) => {
        const { recordPath, signedPath } = await exchangeArtifacts();
        const configPath = writeYaml(yaml);
        let loaderMessage: string | undefined;
        try {
          readInviteConfigSource(configPath)?.signing();
        } catch (err) {
          loaderMessage = (err as Error).message;
        }
        expect(loaderMessage).toContain("has an invalid signing block");
        const { stdout, stderr, exits } = await runVerify({
          record: recordPath,
          "signed-record": signedPath,
          "config-file": configPath,
        });
        expect(exits).toEqual([64]);
        expect(stderr).toContain(loaderMessage);
        expect(stdout).toBe("");
      },
    );

    test("a run that reads no signing key refuses nothing", async () => {
      const { recordPath, signedPath, identityPath, pin } =
        await exchangeArtifacts();
      const { stdout, exits } = await runVerify({
        record: recordPath,
        "signed-record": signedPath,
        "config-file": writeYaml("signing:\n  - not-a-mapping\n"),
        "partner-fingerprint": pin,
        "identity-file": identityPath,
      });
      expect(exits).toEqual([]);
      expect(stdout).toContain("SIGNED RECEIPT VERIFIED");
    });

    test("a mapping block is read as before", async () => {
      const { recordPath, signedPath, identityPath, pin } =
        await exchangeArtifacts();
      const { stdout, exits } = await runVerify({
        record: recordPath,
        "signed-record": signedPath,
        "config-file": writeYaml(
          `signing:\n  mode: certificate\n  partner_fingerprint: ${pin}\n` +
            `  identity_file: ${identityPath}\n`,
        ),
      });
      expect(exits).toEqual([]);
      expect(stdout).toContain("SIGNED RECEIPT VERIFIED");
    });
  });

  test("the config is read once per invocation", async () => {
    // A secret-bearing document, so the run parses it once for its
    // linkage-terms half and for both fields of its signing block.
    const { recordPath, signedPath, identityPath, pin } =
      await exchangeArtifacts();
    const configPath = writeYaml(
      `signing:\n  mode: certificate\n  partner_fingerprint: ${pin}\n` +
        `  identity_file: ${identityPath}\n`,
    );
    const readFile = vi.spyOn(fs, "readFileSync");
    try {
      const { stdout, exits } = await runVerify({
        record: recordPath,
        "signed-record": signedPath,
        "config-file": configPath,
      });
      expect(exits).toEqual([]);
      expect(stdout).toContain("SIGNED RECEIPT VERIFIED");
      expect(
        readFile.mock.calls.filter(([target]) => target === configPath),
      ).toHaveLength(1);
    } finally {
      readFile.mockRestore();
    }
  });
});
