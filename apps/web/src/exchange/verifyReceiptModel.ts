import {
  AGREED_TERMS_VERSION,
  parseAgreedTerms,
} from "@alcove/core/records/agreedTerms";
import {
  EXCHANGE_KEYS_MIGRATIONS,
  EXCHANGE_KEYS_VERSION,
  EXCHANGE_RECORD_MIGRATIONS,
  EXCHANGE_RECORD_VERSION,
  parseExchangeRecord,
  parseVerificationKeys,
} from "@alcove/core/records/exchangeRecord";
import {
  SIGNED_RECEIPT_MIGRATIONS,
  SIGNED_RECEIPT_VERSION,
  readDualSignedRecord,
} from "@alcove/core/records/signedReceipt";
import {
  SIGNING_CERTIFICATE_V2_VERSION,
  SIGNING_CERTIFICATE_VERSION,
  SIGNING_IDENTITY_MIGRATIONS,
  computeCertificateFingerprint,
  parseCertificate,
} from "@alcove/core/records/signingIdentity";
import {
  anchorsPhrase,
  decideSignedReceiptVerdict,
  signedRecordExpectations,
  verifyDualSignedRecord,
} from "@alcove/core/records/signedReceiptVerification";
import {
  partnerCommandsInline,
  partnerCommandsSentence,
  partnerFingerprintCommands,
} from "@alcove/failure-causes/partnerCommands";
import {
  recordAlterationIsTheOnlyExplanation,
  recordedVersionMatches,
  recordedVersionReadable,
} from "@alcove/core/records/recordVerification";
import { FINGERPRINT_REGEX } from "@alcove/core/config/signing";
import { FormatMigrationError } from "@alcove/document-schema/formatMigration";
import { InternalConsistencyError } from "@alcove/errors/errors";
import { OWN_IDENTITY_UNMATCHED_SENTENCE } from "@alcove/core/receiptVerdictText";
import { parseSensitiveJson } from "@alcove/document-schema/sensitiveFile";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import { termsAsTheRunStatedThem } from "@alcove/core/payloadExchange";
import { verificationTerms } from "@alcove/core/records/verificationTerms";

import type {
  AgreedTermsFileDifference,
  VerificationTerms,
} from "@alcove/core/records/verificationTerms";
import type {
  AnchoredCertificateStatus,
  AssertedIdentityStatus,
  CertificateBindingStatus,
  DualSignedRecordVerificationReport,
  ReceiptSignatureStatus,
  RunBindingStatus,
  SignatureAlgorithms,
  SignedReceiptVerdictAnchor,
  SignedReceiptVerdictCheck,
  SignedReceiptVerdictGuidance,
  SignedReceiptVerdictHeadline,
  SignedReceiptVerdictParty,
  SignedReceiptVerdictRunBinding,
  SignedRecordExpectationSources,
  UnanchoredCertificateClause,
} from "@alcove/core/records/signedReceiptVerification";
import type {
  CommitmentName,
  ExchangeRecord,
  VerificationKeys,
} from "@alcove/core/records/exchangeRecord";
import type {
  CommitmentStatus,
  RecordVerificationReport,
  ResultSizeStatus,
  TermsHashStatus,
} from "@alcove/core/records/recordVerification";
import type { AgreedTerms } from "@alcove/core/records/agreedTerms";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { DualSignedRecord } from "@alcove/core/records/signedReceipt";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { PartnerPredecessor } from "@alcove/core/config/signing";
import type { SigningCertificate } from "@alcove/core/records/signingIdentity";

/**
 * The pure model behind the "Verify an exchange record" console: it turns each
 * supplied JSON document into either a named parse failure or a parsed artifact,
 * and each of core's two verification reports -- the unsigned
 * {@link RecordVerificationReport} and the {@link DualSignedRecordVerificationReport}
 * -- into a plain-language verdict view-model. It is React-free and free of any I/O,
 * so the copy discipline the console requires -- the accurate ambiguity of a failed
 * verdict, the "supply your files" framing of an unopened commitment, the
 * wrong-keys signal distinct from tamper, and the anchoring sentences an unanchored
 * certificate does and does not support -- is tested here directly rather than
 * through the DOM.
 *
 * Both verdicts come from `@alcove/core` as-is. Neither the assignment of
 * anchoring values over the signed receipt's two certificate slots nor the
 * verdict decided over it -- the tier each row holds, the clauses an unanchored
 * slot supports, the remediation a run has earned -- is re-derived here: this
 * model supplies what the verifier holds and puts this page's words to the
 * decision core returns, which is the same decision the CLI renders.
 *
 * No private signing key is accepted, required, imported, or used on any path
 * here. The verifier's own slot is anchored by the fingerprint of a dropped
 * EXPORTED certificate (the public half), and the signing identity file that
 * holds the private key is refused by {@link parseCertificateDocument} on its
 * version alone. A dropped document is read and parsed whichever it turns out to
 * be, so this is a narrower USE of the identity file, not a narrower read of it.
 *
 * Every embedded string has passed the display boundary before it reaches this
 * model's output: a malformed document's parse error through
 * {@link sanitizeErrorForDisplay} here, a certificate identity (free text its
 * holder chose) through {@link sanitizeForDisplay} here, the per-exchange
 * binder {@link signedVerdictViewModel} composes through
 * {@link sanitizeForDisplay} here, and a reconstruction warning as core
 * composed it -- fixed copy, with the one supplied column name escaped and
 * capped where it was interpolated -- which this model passes through
 * without a second pass. Nothing here echoes an unsanitized byte of a
 * supplied file.
 */

// --- Input parse -------------------------------------------------------------

/** A parsed JSON document that is either the recognized artifact or a named
 * reason it is not. `kind: "ok"` holds the parsed value; every other kind is a
 * pre-verification outcome the page renders as a designed alert state. */
type RecordParseResult =
  | { kind: "ok"; record: ExchangeRecord }
  | { kind: "malformed"; message: string }
  | { kind: "unrecognized-version"; message: string };

type KeysParseResult =
  | { kind: "ok"; keys: VerificationKeys }
  | { kind: "malformed"; message: string }
  | { kind: "unrecognized-version"; message: string };

/** A parsed signed receipt: the signed evidence bundle both parties hold,
 * separate from the unsigned record above. */
type SignedRecordParseResult =
  | {
      kind: "ok";
      record: DualSignedRecord;
      /** Whether the receipt carried partner terms this version could not
       * read, which {@link record} then reads without. */
      carriedTermsSetAside: boolean;
    }
  | { kind: "malformed"; message: string }
  | { kind: "unrecognized-version"; message: string };

/** A parsed agreed-terms file: both parties' linkage terms as the run that
 * wrote the record stated them. */
type AgreedTermsParseResult =
  | { kind: "ok"; agreedTerms: AgreedTerms }
  | { kind: "malformed"; message: string }
  | { kind: "unrecognized-version"; message: string };

/**
 * A parsed exported certificate, with the fingerprint recomputed from it -- the
 * anchor for the slot holding the verifier's own certificate. `signing-identity`
 * is the private-key-bearing identity file, refused as its own outcome rather
 * than mined for the certificate inside it.
 */
type CertificateParseResult =
  | { kind: "ok"; certificate: SigningCertificate; fingerprint: string }
  | { kind: "malformed"; message: string }
  | { kind: "unrecognized-version"; message: string }
  | { kind: "signing-identity"; message: string };

// The parse label handed to parseSensitiveJson: it reports path-only, so this
// fixed string is all that ever reaches an error message -- never the file's
// bytes. The web app's JSON is non-secret here (a receipt holds no values), but
// the chokepoint is used regardless so a syntax error cannot echo source.
const RECORD_LABEL = "the record file";
const KEYS_LABEL = "the verification-keys file";
const SIGNED_RECORD_LABEL = "the signed receipt file";
const CERTIFICATE_LABEL = "the certificate file";
const AGREED_TERMS_LABEL = "the agreed-terms file";

const MALFORMED_AGREED_TERMS_MESSAGE =
  "This is not a valid agreed-terms file. Check that you loaded the " +
  "alcove-record-<time>.terms.json file (both parties' linkage terms), not " +
  "the record or another document.";

const MALFORMED_RECORD_MESSAGE =
  "This is not a valid exchange record. Check that you loaded the " +
  "alcove-record-<time>.json file (the shareable record), not the keys file " +
  "or another document.";

const MALFORMED_KEYS_MESSAGE =
  "This is not a valid verification-keys file. Check that you loaded the " +
  "alcove-record-<time>.keys.json file (the private keys), not the record " +
  "file or another document.";

const MALFORMED_SIGNED_RECORD_MESSAGE =
  "This is not a valid signed receipt. Check that you loaded the " +
  "alcove-receipt-<time>.json file (the receipt both parties signed), not the " +
  "exchange record or another document.";

// The commands that export a certificate on the command line. Whoever ran a
// side there may still run an earlier release, so each version's is named.
const EXPORT_CERTIFICATE_COMMANDS = partnerFingerprintCommands(
  "--export-certificate <path>",
);

const MALFORMED_CERTIFICATE_MESSAGE =
  "This is not a usable signing certificate. Check that you loaded the " +
  "certificate you saved from the web app or exported with " +
  `${partnerCommandsInline(EXPORT_CERTIFICATE_COMMANDS)}, and that it has ` +
  "not been edited since. Its own self-signature must verify.";

// The identity file is refused rather than mined for the certificate beside the
// key: the key is what makes the file worth protecting, and nothing this page
// does needs it. The message names the export that replaces it, so the refusal
// leaves the operator somewhere to go.
const SIGNING_IDENTITY_MESSAGE =
  "This is a signing key file, which holds your private signing key. " +
  "Nothing here needs it and this page never uses one: load your public " +
  "certificate instead, saved with Save certificate in the web app or " +
  `exported with ${partnerCommandsInline(EXPORT_CERTIFICATE_COMMANDS)}.`;

/** The hint beneath the page's control for this side's own certificate. */
export const OWN_CERTIFICATE_HINT =
  "The public certificate for your side of the exchange. If your side " +
  "signed in the web app, choose Save certificate beside its key under " +
  "Signing keys on the recurring exchanges page of the browser that " +
  "signed. Whoever ran your side with the command-line tool or the console " +
  "exports it and gives it to you. " +
  `${partnerCommandsSentence(EXPORT_CERTIFICATE_COMMANDS)} Not a signing ` +
  "key file: nothing here signs, so this page never imports or uses a " +
  "private key.";

/**
 * The message for a chosen file whose read failed -- moved, deleted, or its
 * permission withdrawn after it was chosen -- naming the file, escaped, and
 * the remedy.
 */
export function unreadableFileMessage(fileName: string): string {
  return (
    `Could not read the file "${sanitizeForDisplay(fileName)}". Check that it ` +
    `still exists and that you can open it, then choose it again.`
  );
}

const RECOGNIZED_VERSIONS = {
  record: { what: "record", version: EXCHANGE_RECORD_VERSION },
  keys: { what: "verification-keys", version: EXCHANGE_KEYS_VERSION },
  "signed-record": {
    what: "signed receipt",
    version: `${SIGNED_RECEIPT_VERSION} or ${SIGNED_RECEIPT_MIGRATIONS.current}`,
  },
  certificate: {
    what: "certificate",
    version: `${SIGNING_CERTIFICATE_VERSION} or ${SIGNING_CERTIFICATE_V2_VERSION}`,
  },
  "agreed-terms": { what: "agreed-terms", version: AGREED_TERMS_VERSION },
} as const;

function unrecognizedVersionMessage(
  kind: keyof typeof RECOGNIZED_VERSIONS,
): string {
  const { what, version } = RECOGNIZED_VERSIONS[kind];
  return (
    `This ${what} file is a version this build does not recognize. It may come ` +
    `from a newer or older Alcove, or have been edited. This build recognizes ` +
    `${version}.`
  );
}

/**
 * Parse the record document: through the bounded sensitive-JSON chokepoint (an
 * oversized or syntactically broken file is a `malformed` outcome, its error
 * sanitized), then a version pre-check (an unrecognized version is its own named
 * outcome, not a generic shape error), then the record schema (a wrong-shape file
 * is `malformed`). Mirrors the CLI's read-record semantics.
 */
export function parseRecordDocument(text: string): RecordParseResult {
  let raw: unknown;
  try {
    raw = parseSensitiveJson(text, RECORD_LABEL);
  } catch (error) {
    return {
      kind: "malformed",
      message: `${MALFORMED_RECORD_MESSAGE} ${sanitizeErrorForDisplay(error)}`,
    };
  }
  if (!recordedVersionReadable(raw, EXCHANGE_RECORD_MIGRATIONS))
    return {
      kind: "unrecognized-version",
      message: unrecognizedVersionMessage("record"),
    };
  try {
    return { kind: "ok", record: parseExchangeRecord(raw) };
  } catch (error) {
    if (error instanceof FormatMigrationError)
      return { kind: "malformed", message: sanitizeErrorForDisplay(error) };
    // The Zod error can quote a parsed value; do not forward it. The static
    // message locates the fault (wrong file / edited record) without an echo.
    return { kind: "malformed", message: MALFORMED_RECORD_MESSAGE };
  }
}

/** Parse the verification-keys document, with the same phased outcomes as
 * {@link parseRecordDocument}. */
export function parseKeysDocument(text: string): KeysParseResult {
  let raw: unknown;
  try {
    raw = parseSensitiveJson(text, KEYS_LABEL);
  } catch (error) {
    return {
      kind: "malformed",
      message: `${MALFORMED_KEYS_MESSAGE} ${sanitizeErrorForDisplay(error)}`,
    };
  }
  if (!recordedVersionReadable(raw, EXCHANGE_KEYS_MIGRATIONS))
    return {
      kind: "unrecognized-version",
      message: unrecognizedVersionMessage("keys"),
    };
  try {
    return { kind: "ok", keys: parseVerificationKeys(raw) };
  } catch (error) {
    if (error instanceof FormatMigrationError)
      return { kind: "malformed", message: sanitizeErrorForDisplay(error) };
    return { kind: "malformed", message: MALFORMED_KEYS_MESSAGE };
  }
}

/** Parse the agreed-terms file written beside the record, with the same phased
 * outcomes as {@link parseRecordDocument}. */
export function parseAgreedTermsDocument(text: string): AgreedTermsParseResult {
  let raw: unknown;
  try {
    raw = parseSensitiveJson(text, AGREED_TERMS_LABEL);
  } catch (error) {
    return {
      kind: "malformed",
      message: `${MALFORMED_AGREED_TERMS_MESSAGE} ${sanitizeErrorForDisplay(error)}`,
    };
  }
  if (!recordedVersionMatches(raw, AGREED_TERMS_VERSION))
    return {
      kind: "unrecognized-version",
      message: unrecognizedVersionMessage("agreed-terms"),
    };
  try {
    return { kind: "ok", agreedTerms: parseAgreedTerms(raw) };
  } catch {
    return { kind: "malformed", message: MALFORMED_AGREED_TERMS_MESSAGE };
  }
}

/** Parse the signed receipt document, with the same phased outcomes as
 * {@link parseRecordDocument}. Shape only: every signature, certificate, and
 * anchoring check belongs to core's verification, which
 * {@link verifySignedRecord} runs on the parsed record. */
export function parseSignedRecordDocument(
  text: string,
): SignedRecordParseResult {
  let raw: unknown;
  try {
    raw = parseSensitiveJson(text, SIGNED_RECORD_LABEL);
  } catch (error) {
    return {
      kind: "malformed",
      message: `${MALFORMED_SIGNED_RECORD_MESSAGE} ${sanitizeErrorForDisplay(error)}`,
    };
  }
  if (!recordedVersionReadable(raw, SIGNED_RECEIPT_MIGRATIONS))
    return {
      kind: "unrecognized-version",
      message: unrecognizedVersionMessage("signed-record"),
    };
  try {
    const { record, carriedTermsSetAside } = readDualSignedRecord(raw);
    return { kind: "ok", record, carriedTermsSetAside };
  } catch (error) {
    if (error instanceof FormatMigrationError)
      return { kind: "malformed", message: sanitizeErrorForDisplay(error) };
    return { kind: "malformed", message: MALFORMED_SIGNED_RECORD_MESSAGE };
  }
}

/**
 * Parse the verifier's own EXPORTED certificate -- the public half -- and
 * recompute its fingerprint, which is what anchors the slot holding it. The
 * private-key-bearing signing identity file is refused on its version alone: the
 * document is read and parsed to reach that version, but no key material is
 * imported, compared, or used on this path, and a document of any other version
 * is refused as well rather than searched for a certificate to use.
 *
 * The returned certificate is core's parsed shape, whose schema keeps only the
 * public coordinates: private key material in a supplied document does not
 * survive the parse into this model's output.
 */
export async function parseCertificateDocument(
  text: string,
): Promise<CertificateParseResult> {
  let raw: unknown;
  try {
    raw = parseSensitiveJson(text, CERTIFICATE_LABEL);
  } catch (error) {
    return {
      kind: "malformed",
      message: `${MALFORMED_CERTIFICATE_MESSAGE} ${sanitizeErrorForDisplay(error)}`,
    };
  }
  if (recordedVersionReadable(raw, SIGNING_IDENTITY_MIGRATIONS))
    return { kind: "signing-identity", message: SIGNING_IDENTITY_MESSAGE };
  if (
    !recordedVersionMatches(raw, SIGNING_CERTIFICATE_VERSION) &&
    !recordedVersionMatches(raw, SIGNING_CERTIFICATE_V2_VERSION)
  )
    return {
      kind: "unrecognized-version",
      message: unrecognizedVersionMessage("certificate"),
    };
  try {
    // parseCertificate self-verifies (key encoding and self-signature), so a
    // certificate that reaches the fingerprint below is internally consistent;
    // what it is NOT is trusted, which is the anchoring's job.
    const certificate = await parseCertificate(raw);
    return {
      kind: "ok",
      certificate,
      fingerprint: await computeCertificateFingerprint(certificate),
    };
  } catch {
    return { kind: "malformed", message: MALFORMED_CERTIFICATE_MESSAGE };
  }
}

const MALFORMED_PIN_MESSAGE =
  "That is not a certificate fingerprint: it is an unpadded base64url SHA-256 " +
  "digest, 43 characters. Copy the whole value.";

/**
 * Why a typed partner fingerprint cannot be used, or `undefined` when it is a
 * fingerprint (or is empty, which is simply not supplied). A malformed pin is
 * reported here rather than passed to the verification, where it would be
 * indistinguishable from a partner certificate that does not match.
 */
export function pinnedFingerprintProblem(value: string): string | undefined {
  const pin = value.trim();
  if (pin.length === 0) return undefined;
  if (!FINGERPRINT_REGEX.test(pin)) return MALFORMED_PIN_MESSAGE;
  return undefined;
}

// --- Verdict view-model ------------------------------------------------------

/** The visual tone of a verdict or a per-check row; maps to an alert color and
 * icon in the view. */
export type VerdictTone = "verified" | "failed" | "incomplete";

/** The headline for the verdict, accurate about what a failure can and cannot
 * distinguish (a commitment mismatch never asserts tamper alone) and never
 * reporting a not-checked artifact as verified. */
interface VerdictHeadline {
  tone: VerdictTone;
  title: string;
  detail: string;
}

/** One plain-language row: a commitment, the result size, or the terms hash, with
 * a status label and the tone that colors it. `explanation` holds the "supply
 * your files" framing for a not-opened commitment. */
export interface VerdictRow {
  label: string;
  status: string;
  tone: VerdictTone;
  explanation?: string;
}

/** The full verdict view-model the page renders. */
export interface VerdictViewModel {
  headline: VerdictHeadline;
  commitments: Array<VerdictRow>;
  /** The recorded result size's row, absent when the record has no result
   * size (only a both-output exchange records one, and that absence is not a
   * gap to show the reader). */
  resultSize?: VerdictRow;
  termsHash: VerdictRow;
  /** One row per half the loaded agreed-terms file states differently from
   * the source the hash was checked with; empty when there is none. */
  agreedTermsFile: Array<VerdictRow>;
  /** Reconstruction caveats, each composed at the display boundary where it
   * was written. */
  warnings: Array<Displayable>;
  /** The standing caveat: the unsigned-record path does not check partner
   * receipt signatures. Fixed copy, mirrored from the CLI. */
  signatureNote: string;
}

// The verbatim headline copy per outcome. The failed headline states the accurate
// ambiguity core's own type docs require (recordVerification.ts): a commitment
// mismatch means the record was altered OR the keys/input/result do not belong to
// this exchange -- cryptographically indistinguishable -- so it never asserts
// "tampered" alone. A failure holding no commitment mismatch at all takes
// RESULT_SIZE_ONLY_HEADLINE below, where there is nothing to be ambiguous about.
const HEADLINES: Record<RecordVerificationReport["outcome"], VerdictHeadline> =
  {
    verified: {
      tone: "verified",
      title: "Verified",
      detail:
        "Every commitment opened against the files you supplied, the result " +
        "size the record states matches its matched pairs where it states " +
        "one, and the agreed-terms hash matches. The exchange record agrees " +
        "with the files and terms you supplied.",
    },
    incomplete: {
      tone: "incomplete",
      title: "Incomplete",
      detail:
        "No check failed, but some could not run, so the exchange record is " +
        "not fully verified. The rows below say what is missing.",
    },
    failed: {
      tone: "failed",
      title: "Verification failed",
      detail:
        "A check below did not match. Either the exchange record was altered, " +
        "or a file you supplied (an input, a result, or linkage terms) is not " +
        "from this exchange. This check cannot tell which.",
    },
  };

// The failure where the recorded result size is the only element at fault:
// every commitment opened and the terms hash re-derived, so the two-causes
// ambiguity the generic failed headline states cannot apply -- a file that did
// not belong to this exchange fails the matched-pairs commitment first, and the
// number then reports not checked rather than at fault.
const RESULT_SIZE_ONLY_HEADLINE: VerdictHeadline = {
  tone: "failed",
  title: "Verification failed",
  detail:
    "The result size the exchange record states disagrees with the matched " +
    "pairs the record itself commits to, so the record was altered. The files " +
    "you supplied check out: every commitment opened and the agreed-terms hash " +
    "matches.",
};

function headlineFor(report: RecordVerificationReport): VerdictHeadline {
  return report.outcome === "failed" &&
    recordAlterationIsTheOnlyExplanation(report)
    ? RESULT_SIZE_ONLY_HEADLINE
    : HEADLINES[report.outcome];
}

// The per-commitment status label and tone. `unopenable` here is the missing-salt
// signal -- a wrong or drifted keys file -- stated distinctly from a mismatch and
// from a not-supplied commitment. Not a failure: it leaves the outcome incomplete.
const COMMITMENT_ROWS: Record<
  CommitmentStatus,
  { status: string; tone: VerdictTone; explanation?: string }
> = {
  verified: { status: "Opened and matches", tone: "verified" },
  mismatch: { status: "Does not match", tone: "failed" },
  "not-supplied": {
    status: "Not opened",
    tone: "incomplete",
    explanation:
      "Supply the input and result files you kept to open this commitment. " +
      "Until then it is not checked, which is not a failure.",
  },
  unopenable: {
    status: "Cannot be opened",
    tone: "incomplete",
    explanation:
      "The keys file holds no salt for this commitment, so it cannot be " +
      "opened. This usually means the keys file is not this record's. It " +
      "shows no problem with the record.",
  },
};

// The recorded result size counts the matched-pairs table, and no commitment
// covers it, so the row reports a recount of the table that did open. Its
// mismatch copy has no altered-or-wrong-file hedge: a file that did not
// belong to this exchange fails the table's own row instead, leaving this one
// not checked.
const RESULT_SIZE_ROWS: Record<
  ResultSizeStatus,
  { status: string; tone: VerdictTone; explanation?: string }
> = {
  verified: { status: "Matches the matched pairs", tone: "verified" },
  mismatch: {
    status: "Does not match",
    tone: "failed",
    explanation:
      "The matched-pairs table opened and holds a different number of pairs " +
      "than the record states. The recorded number is what disagrees, not the " +
      "files you supplied.",
  },
  "not-supplied": {
    status: "Not checked",
    tone: "incomplete",
    explanation:
      "Supply the result file you kept so its matched pairs can be " +
      "recounted. Until then the recorded number is not checked, which is not " +
      "a failure.",
  },
  unopenable: {
    status: "Not checked",
    tone: "incomplete",
    explanation:
      "No matched pairs stand behind the recorded number, so there is nothing " +
      "to recount it from. Where the record commits to a table that did not " +
      "open, its own row above names the cause; a table that opened but is not " +
      "shaped as a pairing has no count to recount; a count-only exchange " +
      "records no such table at all.",
  },
};

const TERMS_ROWS: Record<
  TermsHashStatus,
  { status: string; tone: VerdictTone }
> = {
  verified: { status: "Re-derives and matches", tone: "verified" },
  mismatch: { status: "Does not match", tone: "failed" },
  "not-checked": { status: "Not checked", tone: "incomplete" },
};

// What a not-checked agreed-terms hash is still waiting on. The partner's half
// comes from the signed receipt, so a reader who loaded one whose holder
// stripped that copy is told it is not there rather than pointed back at the
// file they already supplied.
const TERMS_NOT_CHECKED =
  "Load the agreed-terms file saved beside the record, or supply both " +
  "parties' linkage terms to check the agreed-terms hash. Paste yours; your " +
  "partner's are the copy a loaded signed receipt holds, or a document you " +
  "paste in its place.";

/** Why a loaded agreed-terms file fails a verdict: a half it states
 * differently from another source, or, as `record-hash`, terms that do not give
 * the agreed-terms hash in the loaded exchange record. */
type AgreedTermsFileFailure =
  AgreedTermsFileDifference | { source: "record-hash" };

function agreedTermsFileExplanation(failure: AgreedTermsFileFailure): string {
  if (failure.source === "record-hash")
    return (
      "Its terms do not give the agreed-terms hash in the exchange record " +
      "you loaded."
    );
  const whose =
    failure.half === "localTerms" ? "your terms" : "your partner's terms";
  const source =
    failure.source === "receipt"
      ? "the copy in the signed receipt"
      : "the terms you pasted";
  return `Its copy of ${whose} differs from ${source}.`;
}

/** One failed row per way the agreed-terms file fails, the same in the record
 * verdict and the signed verdict. */
function agreedTermsFileRows(
  failures: ReadonlyArray<AgreedTermsFileFailure>,
): Array<VerdictRow> {
  return failures.map((failure) => ({
    label: "The agreed-terms file",
    status: "Does not match",
    tone: "failed",
    explanation: agreedTermsFileExplanation(failure),
  }));
}

const TERMS_NOT_CHECKED_RECEIPT_WITHOUT_TERMS =
  "The signed receipt you loaded holds no copy of your partner's linkage " +
  "terms. Load the agreed-terms file saved beside the record, or paste both " +
  "parties' terms to check the agreed-terms hash.";

const TERMS_NOT_CHECKED_RECEIPT_TERMS_SET_ASIDE =
  "The copy of your partner's terms in the signed receipt you loaded could " +
  "not be read, so it was not used. Load the agreed-terms file saved beside " +
  "the record, or paste both parties' terms to check the agreed-terms hash.";

// The readable name of each commitment, in the record's committed order. Fixed
// strings owned by this page, never a value from a supplied file.
const COMMITMENT_LABELS: Record<CommitmentName, string> = {
  localPayloadSent: "The payload you sent",
  partnerPayloadReceived: "The payload you received",
  associationTable: "The matched-pairs table",
};

const COMMITMENT_ORDER: ReadonlyArray<CommitmentName> = [
  "localPayloadSent",
  "partnerPayloadReceived",
  "associationTable",
];

const SIGNATURE_NOTE =
  "Your partner's signatures are not checked here. Only your side wrote the " +
  "exchange record, so it shows nothing about your partner. To check their " +
  "signatures, load the signed receipt below if your exchange wrote one.";

// The record is self-attested either way, so this section says nothing about the
// partner; what changes when a signed receipt was verified in the same run is
// where the evidence against the partner is, not whether this section holds it.
// The note names the document the reader supplied rather than "this exchange's
// receipt": whether the two artifacts are one run is the signed verdict's pairing
// row, which may equally report that they are not, so this sentence must not
// presume the answer.
const SIGNATURE_NOTE_WITH_SIGNED_RECORD =
  "Your partner's signatures are checked below, against the signed receipt " +
  "you loaded.";

/**
 * Which cause the record verdict's not-checked terms row names for a loaded
 * receipt: neither once the partner's terms were supplied for the run, since a
 * supplied document takes the receipt's copy's place and the hash is checked
 * against it.
 */
export function receiptTermsCauses(
  receipt:
    { record?: DualSignedRecord; carriedTermsSetAside?: boolean } | undefined,
  partnerTermsSupplied: boolean,
): { receiptHoldsNoPartnerTerms: boolean; receiptTermsSetAside: boolean } {
  const setAside = receipt?.carriedTermsSetAside === true;
  return {
    receiptHoldsNoPartnerTerms:
      !partnerTermsSupplied &&
      receipt?.record !== undefined &&
      receipt.record.partnerTerms === undefined &&
      !setAside,
    receiptTermsSetAside: !partnerTermsSupplied && setAside,
  };
}

/**
 * Build the verdict view-model from a {@link RecordVerificationReport} and any
 * reconstruction warnings. A warning arrives already at the display boundary
 * -- core composes it as first-party copy and escapes the one supplied column
 * name it interpolates -- so it is rendered whole rather than charged to the
 * per-value cap, which would cut the sentence. Only the commitments the report
 * holds are shown; the mandatory pair is always present in a parsed record, and
 * the association table appears only when the record holds it. The result-size
 * row follows the same rule -- shown only where the record records a size.
 *
 * Pass `signedRecordVerified` when the same run also verified a signed
 * receipt, so the standing caveat points at that verdict rather than telling the
 * reader signatures went unchecked beside a verdict that checked them. Pass
 * `receiptHoldsNoPartnerTerms` when a signed receipt is loaded whose
 * unsigned envelope holds no terms, so a not-checked agreed-terms hash names
 * that rather than the copy a receipt usually supplies, and
 * `receiptTermsSetAside` when the envelope held terms this version could not
 * read, which it names as the cause instead.
 */
export function verdictViewModel(
  report: RecordVerificationReport,
  warnings: ReadonlyArray<Displayable>,
  signedRecordVerified = false,
  receiptHoldsNoPartnerTerms = false,
  receiptTermsSetAside = false,
): VerdictViewModel {
  const commitments: Array<VerdictRow> = [];
  for (const name of COMMITMENT_ORDER) {
    const status = report.commitments[name];
    if (status === undefined) continue;
    const row = COMMITMENT_ROWS[status];
    commitments.push({
      label: COMMITMENT_LABELS[name],
      status: row.status,
      tone: row.tone,
      explanation: row.explanation,
    });
  }
  const termsRow = TERMS_ROWS[report.termsHash];
  const termsExplanation =
    report.termsHash !== "not-checked"
      ? undefined
      : receiptTermsSetAside
        ? TERMS_NOT_CHECKED_RECEIPT_TERMS_SET_ASIDE
        : receiptHoldsNoPartnerTerms
          ? TERMS_NOT_CHECKED_RECEIPT_WITHOUT_TERMS
          : TERMS_NOT_CHECKED;
  const sizeRow =
    report.resultSize === undefined
      ? undefined
      : RESULT_SIZE_ROWS[report.resultSize];
  return {
    headline: headlineFor(report),
    commitments,
    ...(sizeRow !== undefined
      ? {
          resultSize: {
            label: "The recorded result size",
            status: sizeRow.status,
            tone: sizeRow.tone,
            explanation: sizeRow.explanation,
          },
        }
      : {}),
    termsHash: {
      label: "The agreed-terms hash",
      status: termsRow.status,
      tone: termsRow.tone,
      explanation: termsExplanation,
    },
    agreedTermsFile: agreedTermsFileRows(
      report.agreedTermsFileDifferences ?? [],
    ),
    warnings: [...warnings],
    signatureNote: signedRecordVerified
      ? SIGNATURE_NOTE_WITH_SIGNED_RECORD
      : SIGNATURE_NOTE,
  };
}

// --- Signed-record verification ----------------------------------------------

/**
 * The partner's values a saved exchange holds for verifying its stored
 * receipts: the pin its runs check, and the replaced fingerprint kept beside
 * it where a verified succession moved the pin.
 */
export interface SavedExchangePartnerValues {
  pin: string;
  partnerPredecessor?: PartnerPredecessor;
}

/**
 * The partner values `record`'s signing block holds, read as `alcove record
 * verify --config-file` reads `signing.partner_fingerprint` and
 * `signing.partner_predecessor`; `undefined` where it pins no partner, since
 * the replaced fingerprint is compared only beside a pin.
 */
export function savedExchangePartnerValues(
  record: ManagedExchangeRecord,
): SavedExchangePartnerValues | undefined {
  const signing = record.exchangeFile.signing;
  if (signing?.partnerFingerprint === undefined) return undefined;
  return {
    pin: signing.partnerFingerprint,
    ...(signing.partnerPredecessor !== undefined && {
      partnerPredecessor: signing.partnerPredecessor,
    }),
  };
}

export const SAVED_EXCHANGE_UNREADABLE_MESSAGE =
  "The saved exchange you chose could not be read, or no longer holds your " +
  "partner's fingerprint. Choose it again, or enter your partner's " +
  "fingerprint.";

/** Either the partner values the chosen saved exchange holds, or the message
 * that stops the run: the exchange could not be read, is gone, or no longer
 * pins a partner. */
export type SavedExchangeRead =
  | { kind: "read"; values: SavedExchangePartnerValues }
  | { kind: "stop"; message: string };

/**
 * Reads the chosen saved exchange through `load` and decides whether a
 * verification can go on. A rejected read is passed to `onFault` and stops the
 * run the same way a missing exchange does.
 */
export async function readSavedExchangeForVerify(
  load: () => Promise<ManagedExchangeRecord | undefined>,
  onFault: (error: unknown) => void,
): Promise<SavedExchangeRead> {
  let values: SavedExchangePartnerValues | undefined;
  try {
    const record = await load();
    values =
      record === undefined ? undefined : savedExchangePartnerValues(record);
  } catch (error) {
    onFault(error);
  }
  return values === undefined
    ? { kind: "stop", message: SAVED_EXCHANGE_UNREADABLE_MESSAGE }
    : { kind: "read", values };
}

/**
 * What the verifier holds outside the signed receipt, one value per slot:
 * the partner's certificate reached by a fingerprint pinned out-of-band, the
 * verifier's own by the certificate it exported. Each is optional, and a record
 * checked with neither is checked for internal consistency only.
 */
export interface SignedRecordAnchors {
  /** The partner's certificate fingerprint, as the verifier pinned it
   * out-of-band. Must satisfy {@link pinnedFingerprintProblem}; empty or
   * whitespace-only is not supplied. */
  pinnedFingerprint?: string;
  /** The partner values of the saved exchange the operator chose, read only
   * where no fingerprint is typed: a typed one takes precedence and leaves
   * both unread, as `--partner-fingerprint` leaves the configuration's. */
  savedExchange?: SavedExchangePartnerValues;
  /** The fingerprint of the verifier's own exported certificate, recomputed
   * from it by {@link parseCertificateDocument} rather than restated. */
  ownCertificateFingerprint?: string;
}

/** Where the partner's anchoring values of a verification come from: a
 * fingerprint typed on this page, or a saved exchange's signing block. */
export type PartnerAnchorSource = "entered" | "saved-exchange";

/** Which source {@link verifySignedRecord} reads the partner's values from
 * for `anchors`, the one the verdict's words name. */
export function partnerAnchorSource(
  anchors: Pick<SignedRecordAnchors, "pinnedFingerprint" | "savedExchange">,
): PartnerAnchorSource {
  const typed = anchors.pinnedFingerprint?.trim() ?? "";
  return typed.length === 0 && anchors.savedExchange !== undefined
    ? "saved-exchange"
    : "entered";
}

/**
 * Verify a parsed signed receipt against what the verifier holds outside it.
 * The verdict is core's: this assembles the anchoring values and the expected
 * identities/terms hash and returns
 * {@link verifyDualSignedRecord}'s report unmodified, so which slot an anchoring
 * value reaches is decided in one place rather than re-derived per surface.
 *
 * The partner's values are a typed fingerprint, or, with none typed, the
 * chosen saved exchange's pin with its replaced fingerprint: core compares the
 * replaced one only beside that one pin, as an alternative to it.
 *
 * The verifier's own certificate is supplied as a `named` anchor: the operator
 * chose that file for this run, which asserts the record is one they signed, so
 * a certificate matching neither slot fails the verification rather than
 * quietly leaving a slot unanchored.
 */
export async function verifySignedRecord(
  record: DualSignedRecord,
  anchors: SignedRecordAnchors,
  expectations: SignedRecordExpectationSources,
): Promise<DualSignedRecordVerificationReport> {
  const saved =
    partnerAnchorSource(anchors) === "saved-exchange"
      ? anchors.savedExchange
      : undefined;
  // Trimmed to the value the surface validated, so a fingerprint pasted with
  // surrounding whitespace is the pin it looks like rather than one that
  // matches nothing.
  const pin = saved?.pin ?? anchors.pinnedFingerprint?.trim() ?? "";
  // A malformed pin matches no certificate, which would be reported as a
  // partner whose certificate does not match -- a confusing diagnosis of the
  // record rather than of the value. The surface rejects one before it can be
  // verified with; this refuses to render that confusion if it ever does not.
  if (pinnedFingerprintProblem(pin) !== undefined)
    throw new Error(
      "a pinned fingerprint that is not a fingerprint reached the signed-record " +
        "verification, where it would be reported as a certificate that does " +
        "not match",
    );
  return await verifyDualSignedRecord(record, {
    pinnedFingerprints: pin.length === 0 ? [] : [pin],
    ...(saved?.partnerPredecessor !== undefined && {
      partnerPredecessor: saved.partnerPredecessor,
    }),
    localIdentity:
      anchors.ownCertificateFingerprint === undefined
        ? undefined
        : { fingerprint: anchors.ownCertificateFingerprint, source: "named" },
    ...(await signedRecordExpectations(expectations)),
  });
}

// --- Signed-record verdict view-model ----------------------------------------

/** One party's slot in the signed verdict: who the record says they are, the
 * fingerprint recomputed from their certificate, and the per-check rows. */
interface SignedPartyViewModel {
  /** The handshake role whose slot this is. */
  label: string;
  /** The identity the certificate holds -- free text its holder chose,
   * sanitized for display here. */
  identity: string;
  /** The fingerprint recomputed from the record, or a stated stand-in for a
   * certificate whose canonical bytes cannot be produced. */
  fingerprint: string;
  /** The signature algorithms the certificate calls for. */
  signatureAlgorithms: string;
  rows: Array<VerdictRow>;
}

/** The signed verdict view-model the page renders. */
export interface SignedVerdictViewModel {
  headline: VerdictHeadline;
  parties: Array<SignedPartyViewModel>;
  termsHash: VerdictRow;
  /** One row per half the loaded agreed-terms file states differently from
   * the source the hash was checked with, as the record verdict shows them, or
   * one row when its terms do not give the hash in a record loaded without its
   * keys; empty when there is none. */
  agreedTermsFile: Array<VerdictRow>;
  /** Whether this receipt is the run whose exchange record was loaded beside it. */
  runBinding: VerdictRow;
  /** What to do about a slot nothing outside the record anchors, and what an
   * anchoring value that reached neither certificate means. Empty when neither
   * applies. */
  guidance: Array<SignedGuidanceLine>;
  /** The standing note that the run identifier is reported, not
   * recomputed. */
  binderNote: string;
}

const SIGNED_ROLE_LABELS: Record<SignedReceiptVerdictParty["role"], string> = {
  initiator: "Initiator",
  responder: "Responder",
};

// core reports no fingerprint for a certificate whose canonical bytes cannot be
// produced (an identity string the canonical encoder refuses); that certificate is
// reported with a failed binding, and this stands in for the absent value rather
// than rendering nothing where a fingerprint belongs.
const UNCOMPUTABLE_FINGERPRINT = "could not be computed";

/**
 * The label and any explanation one decided row holds. The tone is absent by
 * design: core's verdict grades every row, so a table here cannot colour two
 * rows reporting the same status differently from the CLI's.
 */
interface RowCopy {
  status: string;
  explanation?: string;
}

const SIGNED_FAILED_HEADLINE: VerdictHeadline = {
  tone: "failed",
  title: "Signed receipt verification failed",
  detail:
    "A check below did not match. Either the signed receipt was altered, or " +
    "it is not from the exchange or the partner you are checking it against. " +
    "This check cannot tell which.",
};

const SIGNED_AGREED_TERMS_FILE_FAILED_HEADLINE: VerdictHeadline = {
  ...SIGNED_FAILED_HEADLINE,
  detail:
    "A check below did not match. Either the signed receipt was altered, or " +
    "it or the agreed-terms file you loaded is not from the exchange or the " +
    "partner you are checking it against. This check cannot tell which.",
};

const CERTIFICATE_BINDING_COPY: Record<CertificateBindingStatus, RowCopy> = {
  verified: {
    status: "Self-signature verifies",
    explanation: "The certificate binds this identity to this key.",
  },
  failed: {
    status: "Self-signature does not verify",
    explanation:
      "The certificate does not bind this identity to this key, so nothing it " +
      "states can be attributed to that identity.",
  },
  "ml-dsa-87-not-checked": {
    status: "ECDSA self-signature verifies, ML-DSA-87 not checked",
    explanation:
      "This browser cannot verify ML-DSA-87, so the certificate's ML-DSA-87 " +
      "self-signature was not checked.",
  },
};

const RECEIPT_SIGNATURE_COPY: Record<ReceiptSignatureStatus, RowCopy> = {
  verified: {
    status: "Verifies over this receipt's content",
    explanation:
      "The signature is bound to this party's role and to the certificate " +
      "above it.",
  },
  failed: { status: "Does not verify" },
  "ml-dsa-87-not-checked": {
    status: "ECDSA signature verifies, ML-DSA-87 not checked",
    explanation:
      "This browser cannot verify ML-DSA-87, so this party's ML-DSA-87 " +
      "signature over the receipt was not checked.",
  },
};

const SIGNATURE_ALGORITHMS_COPY: Record<SignatureAlgorithms, string> = {
  "ecdsa-p256": "ECDSA P-256 alone",
  "ecdsa-p256-and-ml-dsa-87": "ECDSA P-256 and ML-DSA-87",
};

// Where the two identities come from. The asserted-identity row is waiting on a
// pair of names, which either document can be short of even when both are
// loaded, so it offers both routes; the agreed-terms row below names the one
// document it is actually short of instead.
const EXPECTATIONS_REMEDIATION =
  "Load the exchange record for this exchange, or paste both parties' linkage " +
  "terms, to supply it.";

const ASSERTED_IDENTITY_COPY: Record<AssertedIdentityStatus, RowCopy> = {
  verified: { status: "Matches an identity expected for this exchange" },
  mismatch: {
    status: "Does not match an identity expected for this exchange",
  },
  // Two states reach this row, and the copy has to hold for both: nothing was
  // loaded to state who the exchange was between, or something was and it names
  // fewer than two parties -- `linkage_terms.identity` is optional, so a loaded
  // record or terms document legitimately holds none (see core's
  // `signedRecordExpectations`). Naming only the first would send an operator
  // who already loaded their files back after them.
  "not-checked": {
    status: "Not checked",
    explanation:
      "This verdict holds no pair of names to check the two certificates " +
      "against. " +
      EXPECTATIONS_REMEDIATION +
      " If you already have, this exchange named fewer than two parties: a " +
      "party may run unnamed, and an unnamed one gives its certificate no name " +
      "to be checked against.",
  },
};

const SIGNED_TERMS_COPY: Record<TermsHashStatus, RowCopy> = {
  verified: { status: "Matches the terms this exchange agreed on" },
  mismatch: { status: "Does not match the terms this exchange agreed on" },
  // The not-checked explanation is composed per run rather than fixed here: it
  // names the terms document the run is short of, which the status alone does
  // not say. See signedTermsNotCheckedExplanation.
  "not-checked": { status: "Not checked" },
};

/**
 * Which of the two terms documents a verification run held. The partner's half
 * counts as held when the loaded receipt's unsigned envelope supplied it, since
 * that is the document the hash was re-derived from (core's
 * `verificationTerms`).
 */
export interface SignedVerdictTermsSupplied {
  /** Whether this party's own linkage terms were pasted. */
  localTerms: boolean;
  /** Whether the partner's terms were resolved, pasted or off the receipt. */
  partnerTerms: boolean;
  /** Whether the loaded receipt carried partner terms this version could not
   * read and set aside. */
  carriedTermsSetAside?: boolean;
  /** Whether an agreed-terms file is loaded and no exchange record is, so the
   * receipt's agreed-terms hash is checked against terms the file states and a
   * mismatch can be the file's. */
  agreedTermsFileChecked?: boolean;
}

// What a not-checked agreed-terms hash is still waiting on, which is whichever
// terms document the run is short of. A receipt holding the partner's copy
// supplies that half on its own, so telling such a reader to paste both parties'
// terms would send them after a document the file in front of them already
// holds.
function signedTermsNotCheckedExplanation(
  supplied: SignedVerdictTermsSupplied,
): string {
  if (supplied.partnerTerms && !supplied.localTerms)
    return (
      "Paste your own linkage terms to check the agreed-terms hash. Your " +
      "partner's are supplied already, from the signed receipt you loaded " +
      "or from the document you pasted. Loading this exchange's record " +
      "supplies the hash instead."
    );
  const missing = supplied.localTerms
    ? "Paste your partner's terms"
    : "Paste both parties' terms";
  const cause =
    supplied.carriedTermsSetAside === true
      ? "The copy of your partner's terms in the signed receipt you loaded " +
        "could not be read, so it was not used."
      : "The signed receipt you loaded holds no copy of your partner's " +
        "linkage terms.";
  return (
    `${cause} ${missing} to check the agreed-terms hash, or load this ` +
    "exchange's record."
  );
}

// What pairing this receipt to one run says. Only the exchange record supplies the
// pairing, so a remediation here names it alone -- unlike the rows above, which
// offer linkage terms as the other route: terms belong to a partnership and
// repeat across every run of it.
const RUN_BINDING_COPY: Record<RunBindingStatus, RowCopy> = {
  verified: {
    status: "This receipt and this exchange record are from the same run",
    explanation:
      "Both hold the same run identifier, which differs for every run of a " +
      "partnership.",
  },
  mismatch: {
    status: "Does not match",
    explanation:
      "The receipt and the exchange record you loaded hold different run " +
      "identifiers, so they are from different runs.",
  },
  unpaired: {
    status: "The exchange record holds no run identifier",
    explanation:
      "The exchange record you loaded is of a run that produced no signed " +
      "receipt, so this receipt is not from it. Load the record written " +
      "alongside this receipt.",
  },
  "not-checked": {
    status: "Not checked",
    explanation:
      "Load the exchange record for this run to pair the receipt to it. " +
      "Without it, this receipt could be from any run of this partnership " +
      "under these terms.",
  },
};

// Where to look when the record in hand contradicts the pairing, on the runs the
// verdict says have earned it: the two artifacts of one exchange are written
// together, so the likely cause is two files from different runs.
const PAIR_BY_STAMP =
  "An exchange writes both files together, under one timestamp by default, " +
  "so pair them by that timestamp.";

/** The anchors a verification reaches when its partner values are the ones
 * typed on this page: a typed fingerprint leaves a saved exchange's replaced
 * fingerprint unread (docs/spec/SIGNED_RECEIPT.md, "Anchoring a stored
 * receipt with it"). */
type EnteredAnchoredStatus = Exclude<
  AnchoredCertificateStatus,
  "partner-predecessor"
>;

/** `status` of a verification whose partner values were typed, refused where
 * core reports the replaced fingerprint as the anchor, which no typed value
 * supplies. */
function enteredAnchoredStatus(
  status: AnchoredCertificateStatus,
): EnteredAnchoredStatus {
  if (status === "partner-predecessor")
    throw new InternalConsistencyError(
      "a certificate is reported as anchored by the partner's replaced " +
        "fingerprint, which a typed partner fingerprint never supplies",
    );
  return status;
}

const LOCAL_IDENTITY_ANCHOR_COPY: RowCopy = {
  status: "Is the certificate you supplied as your own",
  explanation:
    "Certificates are public, so this says only whose certificate this is. " +
    "The receipt signature below is what shows its holder signed, since " +
    "only that certificate's private key could have produced it.",
};

const PARTNER_PIN_ANCHOR_COPY: Record<PartnerAnchorSource, RowCopy> = {
  entered: {
    status: "Matches the fingerprint you entered",
    explanation:
      "The fingerprint you entered ties this certificate to a party you " +
      "know, and it came from outside this receipt.",
  },
  "saved-exchange": {
    status: "Matches your partner's fingerprint in the saved exchange",
    explanation:
      "The saved exchange you chose holds this fingerprint for your " +
      "partner, from outside this receipt, so it ties this certificate to " +
      "them.",
  },
};

/** The anchor row of a certificate the saved exchange's replaced fingerprint
 * anchors: the partner's replaced certificate, P-256 alone, with the date the
 * saved exchange records, presented as its own record and never as when the
 * receipt was signed. */
function replacedCertificateCopy(replacedOn: string): RowCopy {
  return {
    status: "Matches your partner's replaced fingerprint",
    explanation:
      "This is your partner's replaced certificate, which signs with ECDSA " +
      "P-256 alone. The saved exchange kept its fingerprint when your " +
      "partner's certificate changed, and records it as replaced on " +
      `${sanitizeForDisplay(replacedOn)}. That date is the saved exchange's ` +
      "own record, not evidence of when this receipt was signed. What this " +
      "certificate's signature shows is only as strong as P-256.",
  };
}

// What an unanchored certificate says, one clause per finding the verdict
// states. Which of them a run supports is core's decision: a check that did
// not run, or one that ran and matched this very certificate, is not narrated
// here as a check this certificate failed.
const UNANCHORED_CLAUSE_COPY: Record<
  PartnerAnchorSource,
  Record<UnanchoredCertificateClause, string>
> = {
  entered: {
    "no-pinned-value-matches": "no fingerprint you entered matches it",
    "not-your-own-certificate":
      "it is not the certificate you supplied as your own",
  },
  "saved-exchange": {
    "no-pinned-value-matches":
      "no fingerprint the saved exchange holds for your partner matches it",
    "not-your-own-certificate":
      "it is not the certificate you supplied as your own",
  },
};

// This page's words for each anchoring source, for the sentence `anchorsPhrase`
// assembles them into.
const ENTERED_ANCHOR_SOURCE_PHRASES: Record<EnteredAnchoredStatus, string> = {
  "partner-pin": "a fingerprint you entered",
  "local-identity": "the certificate you supplied as your own",
};
const SAVED_EXCHANGE_ANCHOR_SOURCE_PHRASES: Record<
  AnchoredCertificateStatus,
  string
> = {
  "partner-pin": "your partner's fingerprint in the saved exchange",
  "partner-predecessor": "your partner's replaced fingerprint",
  "local-identity": "the certificate you supplied as your own",
};

function verdictRow<TStatus extends string>(
  label: string,
  check: SignedReceiptVerdictCheck<TStatus>,
  copy: Record<TStatus, RowCopy>,
): VerdictRow {
  return { label, tone: check.tone, ...copy[check.status] };
}

function anchoredCopy(
  anchor: SignedReceiptVerdictAnchor,
  source: PartnerAnchorSource,
): RowCopy {
  if (anchor.status === "partner-predecessor") {
    if (source === "entered") enteredAnchoredStatus(anchor.status);
    return replacedCertificateCopy(anchor.replacedOn);
  }
  if (anchor.status === "partner-pin") return PARTNER_PIN_ANCHOR_COPY[source];
  return LOCAL_IDENTITY_ANCHOR_COPY;
}

function anchorRow(
  anchor: SignedReceiptVerdictAnchor,
  source: PartnerAnchorSource,
): VerdictRow {
  const label = "What anchors this certificate";
  if (anchor.status !== "unanchored")
    return { label, tone: anchor.tone, ...anchoredCopy(anchor, source) };
  const supported =
    anchor.unanchoredClauses.length === 0
      ? ""
      : ` (${anchor.unanchoredClauses
          .map((clause) => UNANCHORED_CLAUSE_COPY[source][clause])
          .join(", and ")})`;
  return {
    label,
    status: "Not anchored",
    tone: anchor.tone,
    explanation:
      `Nothing you supplied confirms whose certificate this is${supported}. ` +
      "Whoever put this receipt together could have made this certificate, " +
      "so the verdict cannot speak for it.",
  };
}

function signedPartyViewModel(
  party: SignedReceiptVerdictParty,
  source: PartnerAnchorSource,
): SignedPartyViewModel {
  return {
    label: SIGNED_ROLE_LABELS[party.role],
    identity: sanitizeForDisplay(party.identity),
    fingerprint: party.fingerprint ?? UNCOMPUTABLE_FINGERPRINT,
    signatureAlgorithms: SIGNATURE_ALGORITHMS_COPY[party.signatureAlgorithms],
    rows: [
      anchorRow(party.certificateAnchor, source),
      verdictRow(
        "Certificate identity binding",
        party.certificateBinding,
        CERTIFICATE_BINDING_COPY,
      ),
      verdictRow("Receipt signature", party.signature, RECEIPT_SIGNATURE_COPY),
      verdictRow(
        "Asserted identity",
        party.assertedIdentity,
        ASSERTED_IDENTITY_COPY,
      ),
    ],
  };
}

function anchorsSentence(
  anchoredSlots: Extract<
    SignedReceiptVerdictHeadline,
    { tone: "verified" }
  >["anchoredSlots"],
  source: PartnerAnchorSource,
): string {
  if (source === "saved-exchange")
    return anchorsPhrase(anchoredSlots, SAVED_EXCHANGE_ANCHOR_SOURCE_PHRASES);
  return anchorsPhrase(
    anchoredSlots.map((slot) => ({
      role: slot.role,
      anchor: enteredAnchoredStatus(slot.anchor),
    })),
    ENTERED_ANCHOR_SOURCE_PHRASES,
  );
}

function signedHeadline(
  headline: SignedReceiptVerdictHeadline,
  source: PartnerAnchorSource,
): VerdictHeadline {
  if (headline.tone === "failed") return SIGNED_FAILED_HEADLINE;
  if (headline.tone === "incomplete")
    return {
      tone: "incomplete",
      title: "Signed receipt incomplete",
      detail:
        "No check failed, but some could not run, so the signed receipt is " +
        "not fully verified." +
        // The receipt holds two certificates and a verdict speaks for both, so
        // the headline names the certificate nothing outside the receipt
        // confirms rather than leaving the reader to find it in the rows.
        headline.unanchoredRoles
          .map(
            (role) =>
              ` Nothing you supplied confirms who holds the ${role}'s certificate.`,
          )
          .join(""),
    };
  return {
    tone: "verified",
    title: "Signed receipt verified",
    detail:
      "Every check below passed. Both signatures verify, and something " +
      "outside the receipt anchors each certificate: " +
      `${anchorsSentence(headline.anchoredSlots, source)}.`,
  };
}

function runBindingRow(runBinding: SignedReceiptVerdictRunBinding): VerdictRow {
  const row = verdictRow(
    "The receipt-record pairing",
    runBinding,
    RUN_BINDING_COPY,
  );
  if (!runBinding.pairByStamp) return row;
  return { ...row, explanation: `${row.explanation} ${PAIR_BY_STAMP}` };
}

/** One line of the signed verdict's guidance. `unmatched` marks a finding
 * that the receipt is not tied to a party the operator named, which the page
 * shows as a warning; the other lines say how to anchor a certificate and repeat
 * the incomplete headline, so they are information. */
export interface SignedGuidanceLine {
  sentence: string;
  unmatched: boolean;
}

// What to do about a certificate nothing outside the receipt vouches for, and what
// a supplied anchor that reached neither certificate means, in this page's
// vocabulary. Which of them a run has earned, and in what order, is the verdict's
// decision.
function pinnedFingerprintUnmatchedSentence(
  replacedFingerprintCompared: boolean,
  source: PartnerAnchorSource,
): string {
  if (source === "entered")
    return (
      "The fingerprint you entered matches neither certificate in this " +
      "signed receipt, so this receipt is not from that party."
    );
  return replacedFingerprintCompared
    ? "Neither your partner's fingerprint in the saved exchange nor their " +
        "replaced fingerprint matches a certificate in this signed receipt, " +
        "so this receipt is not from that party."
    : "Your partner's fingerprint in the saved exchange matches neither " +
        "certificate in this signed receipt, so this receipt is not from " +
        "that party.";
}

function guidanceLine(
  guidance: SignedReceiptVerdictGuidance,
  source: PartnerAnchorSource,
): SignedGuidanceLine {
  switch (guidance.kind) {
    case "pinned-fingerprint-unmatched":
      return {
        sentence: pinnedFingerprintUnmatchedSentence(
          guidance.replacedFingerprintCompared,
          source,
        ),
        unmatched: true,
      };
    case "named-local-identity-unmatched":
      return {
        sentence:
          "The certificate you supplied as your own matches neither certificate " +
          "in this signed receipt, so it is not a receipt you signed.",
        unmatched: true,
      };
    case "resolved-local-identity-unmatched":
      return {
        sentence:
          "The certificate taken as your own matches neither certificate in " +
          "this signed receipt, so it anchors neither. " +
          `${OWN_IDENTITY_UNMATCHED_SENTENCE}.`,
        unmatched: true,
      };
    case "no-certificate-anchored":
      return {
        sentence:
          "Nothing you supplied confirms whose certificates these are. Enter " +
          "your partner's certificate fingerprint, and load your own exported " +
          "certificate if one of these is yours.",
        unmatched: false,
      };
    case "certificate-unanchored":
      return {
        sentence:
          `To confirm who holds the ${guidance.role}'s certificate, enter that ` +
          "party's certificate fingerprint, or load your own exported certificate if " +
          "that certificate is yours. Until then the verdict stays short of " +
          "verified.",
        unmatched: false,
      };
    case "ml-dsa-87-not-checked":
      return {
        sentence:
          "This browser cannot verify ML-DSA-87, so the ML-DSA-87 signatures " +
          "were not checked. To check them, verify the receipt where " +
          "ML-DSA-87 is verified: in Chromium, or with alcove record verify " +
          "from the standard Alcove image, not the -fips one.",
        unmatched: false,
      };
  }
}

/**
 * Build the signed verdict view-model over core's decided verdict: which tier
 * every row holds, which sentences an unanchored slot supports, and what
 * remediation the run has earned are decided there and rendered here, so this
 * page and the CLI cannot reach different verdicts on one receipt. What this
 * model owns is the words.
 *
 * `termsSupplied` states which of the two terms documents the run held, so a
 * not-checked agreed-terms hash names the one it is short of rather than both.
 * The default stands for a run that held neither.
 *
 * `agreedTermsFileFailures` are the ways a loaded agreed-terms file fails
 * ({@link pageSignedVerdict}); any one fails the verdict, whatever the
 * receipt's own checks say.
 *
 * `partnerSource` is where the verification read the partner's values
 * ({@link partnerAnchorSource}), so each sentence names the value the
 * operator gave: a typed fingerprint, or the saved exchange's.
 */
export function signedVerdictViewModel(
  report: DualSignedRecordVerificationReport,
  termsSupplied: SignedVerdictTermsSupplied = {
    localTerms: false,
    partnerTerms: false,
  },
  agreedTermsFileFailures: ReadonlyArray<AgreedTermsFileFailure> = [],
  partnerSource: PartnerAnchorSource = "entered",
): SignedVerdictViewModel {
  const verdict = decideSignedReceiptVerdict(report);
  const termsRow = verdictRow(
    "The agreed-terms hash",
    verdict.termsHash,
    SIGNED_TERMS_COPY,
  );
  return {
    headline:
      agreedTermsFileFailures.length > 0 ||
      (termsSupplied.agreedTermsFileChecked === true &&
        verdict.termsHash.status === "mismatch")
        ? SIGNED_AGREED_TERMS_FILE_FAILED_HEADLINE
        : signedHeadline(verdict.headline, partnerSource),
    parties: verdict.parties.map((party) =>
      signedPartyViewModel(party, partnerSource),
    ),
    termsHash:
      verdict.termsHash.status === "not-checked"
        ? {
            ...termsRow,
            explanation: signedTermsNotCheckedExplanation(termsSupplied),
          }
        : termsRow,
    agreedTermsFile: agreedTermsFileRows(agreedTermsFileFailures),
    runBinding: runBindingRow(verdict.runBinding),
    guidance: verdict.guidance.map((line) => guidanceLine(line, partnerSource)),
    // Never recomputed: deriving the binder needs the exchange session key.
    // What is checked against it is the pairing row above: that it is the
    // value the run's own record holds.
    binderNote:
      `The run identifier ${sanitizeForDisplay(verdict.binder)} is covered by ` +
      "both signatures. It cannot be recomputed here, because that needs the " +
      "exchange's session key, which only the two parties held.",
  };
}

/** What the record verdict notes when this party's payload send set cannot be
 * stated, so the agreed-terms hash is recomputed without it. */
export const SEND_SET_UNKNOWN_NOTE =
  "Your linkage terms leave payload.send unset and came with no metadata " +
  "block, so the payload columns you stated at the exchange are not known " +
  "and the agreed-terms hash will not match. Re-supply your input CSV, or " +
  "paste the configuration with the metadata block the exchange ran with.";

/** What the record verdict notes when the partner's payload send set cannot
 * be stated from its pasted terms. */
export const PARTNER_SEND_SET_UNKNOWN_NOTE =
  "Your partner's linkage terms leave payload.send unset and came with no " +
  "metadata block, so the payload columns your partner stated at the " +
  "exchange are not known and the agreed-terms hash will not match. Paste " +
  "your partner's configuration with the metadata block its exchange ran with.";

/** Pasted linkage terms, with the metadata block of the configuration they
 * came from where it held one. */
export interface PastedTerms {
  terms: LinkageTerms;
  metadata?: Metadata;
}

/** Both parties' pasted terms as their runs stated them at the exchange, and
 * the notes for each whose unset send set cannot be stated. */
export interface StatedTermsForVerification {
  localTerms?: LinkageTerms;
  partnerTerms?: LinkageTerms;
  notes: Array<Displayable>;
}

/**
 * Each party's pasted terms as its run stated them, which the agreed-terms
 * hash covers: an unset `payload.send` stands for the columns the pasted
 * configuration's metadata discloses, or, for this party's own terms with no
 * metadata block, the columns inferred from its re-supplied input's header.
 */
export function statedTermsForVerification(
  local: PastedTerms | undefined,
  partner: PastedTerms | undefined,
  inputHeader?: {
    columns: Array<string>;
    sanitizedColumnPositions: ReadonlyArray<number>;
  },
): StatedTermsForVerification {
  const localStated =
    local === undefined
      ? undefined
      : termsAsTheRunStatedThem(local.terms, {
          ...(local.metadata !== undefined ? { metadata: local.metadata } : {}),
          ...(inputHeader !== undefined ? { inputHeader } : {}),
        });
  const partnerStated =
    partner === undefined
      ? undefined
      : termsAsTheRunStatedThem(
          partner.terms,
          partner.metadata !== undefined ? { metadata: partner.metadata } : {},
        );
  const notes: Array<Displayable> = [];
  if (localStated?.sendSetUnknown === true)
    notes.push(sanitizeForDisplay(SEND_SET_UNKNOWN_NOTE));
  if (partnerStated?.sendSetUnknown === true)
    notes.push(sanitizeForDisplay(PARTNER_SEND_SET_UNKNOWN_NOTE));
  return {
    ...(localStated !== undefined ? { localTerms: localStated.terms } : {}),
    ...(partnerStated !== undefined
      ? { partnerTerms: partnerStated.terms }
      : {}),
    notes,
  };
}

/**
 * The agreed terms one verification on this page checks the hash with: the
 * pasted terms as their runs stated them, then the signed receipt's copy of
 * the partner's, then the loaded agreed-terms file, resolved by core's
 * `verificationTerms` exactly as `alcove record verify` resolves its own
 * sources, with the file compared against each half another source supplied.
 */
export function pageVerificationTerms(sources: {
  local?: PastedTerms;
  partner?: PastedTerms;
  inputHeader?: {
    columns: Array<string>;
    sanitizedColumnPositions: ReadonlyArray<number>;
  };
  receipt?: DualSignedRecord;
  agreedTermsFile?: AgreedTerms;
}): { terms: VerificationTerms; notes: Array<Displayable> } {
  const stated = statedTermsForVerification(
    sources.local,
    sources.partner,
    sources.inputHeader,
  );
  return {
    terms: verificationTerms({
      namedLocalTerms: stated.localTerms,
      namedPartnerTerms: stated.partnerTerms,
      receipt: sources.receipt,
      agreedTermsFile: sources.agreedTermsFile,
    }),
    notes: stated.notes,
  };
}

/**
 * The signed verdict one verification on this page shows for a loaded receipt.
 * With no record verdict beside it, whether no record is loaded or its keys
 * are not, this verdict is the one that checks a loaded agreed-terms file: a
 * record's own hash is then compared with the file's terms here, apart from the
 * receipt's hash, so each mismatch is reported against its own document.
 */
export async function pageSignedVerdict(sources: {
  receipt: DualSignedRecord;
  carriedTermsSetAside: boolean;
  anchors: SignedRecordAnchors;
  record?: ExchangeRecord;
  recordReport?: RecordVerificationReport;
  terms: VerificationTerms;
  agreedTermsFile?: AgreedTerms;
}): Promise<SignedVerdictViewModel> {
  const { agreedTermsFile, anchors, record, recordReport, terms } = sources;
  const { localTerms, partnerTerms } = terms;
  const report = await verifySignedRecord(sources.receipt, anchors, {
    record,
    localTerms,
    partnerTerms,
  });
  const agreedTermsFileFailures: Array<AgreedTermsFileFailure> =
    recordReport === undefined ? [...terms.agreedTermsFileDifferences] : [];
  if (
    agreedTermsFile !== undefined &&
    record !== undefined &&
    recordReport === undefined &&
    agreedTermsFileFailures.length === 0
  ) {
    // Without a record, core answers with the hash of the terms themselves, or
    // one no record has where the canonical encoding refuses them.
    const { expectedTermsHash } = await signedRecordExpectations({
      localTerms,
      partnerTerms,
    });
    if (
      expectedTermsHash !== undefined &&
      expectedTermsHash !== record.termsHash
    )
      agreedTermsFileFailures.push({ source: "record-hash" });
  }
  return signedVerdictViewModel(
    report,
    {
      localTerms: localTerms !== undefined,
      partnerTerms: partnerTerms !== undefined,
      carriedTermsSetAside: sources.carriedTermsSetAside,
      agreedTermsFileChecked:
        agreedTermsFile !== undefined && record === undefined,
    },
    agreedTermsFileFailures,
    partnerAnchorSource(anchors),
  );
}
