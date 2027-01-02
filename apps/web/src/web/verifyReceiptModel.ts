import {
  AGREED_TERMS_VERSION,
  halvesSetAside,
  parseAgreedTerms,
} from "@alcove/records/agreedTerms";
import {
  EXCHANGE_KEYS_MIGRATIONS,
  EXCHANGE_KEYS_VERSION,
  EXCHANGE_RECORD_MIGRATIONS,
  parseExchangeRecord,
  parseVerificationKeys,
} from "@alcove/records/exchangeRecord";
import {
  FormatMigrationError,
  readableFormatVersions,
} from "@alcove/document-schema/formatMigration";
import {
  SIGNED_RECEIPT_MIGRATIONS,
  SIGNED_RECEIPT_VERSION,
  readDualSignedRecord,
} from "@alcove/records/signedReceipt";
import {
  anchorsPhrase,
  decideSignedReceiptVerdict,
  signedRecordExpectations,
  verifyDualSignedRecord,
} from "@alcove/records/signedReceiptVerification";
import {
  recordAlterationIsTheOnlyExplanation,
  recordTermsDoNotGiveItsHash,
  recordedVersionMatches,
  recordedVersionReadable,
} from "@alcove/records/recordVerification";
import {
  recordedRunFacts,
  recordedRunSentences,
} from "@alcove/records/recordedRunFacts";
import { FINGERPRINT_REGEX } from "@alcove/signing/signing";
import { InternalConsistencyError } from "@alcove/errors/errors";
import { OWN_IDENTITY_UNMATCHED_SENTENCE } from "@alcove/records/receiptVerdictText";
import { parseSensitiveJson } from "@alcove/document-schema/sensitiveFile";
import { recordTermsContradictions } from "@alcove/records/recordTermsContradictions";
import { recordTermsSetAsideSentence } from "@alcove/records/recordTermsSetAsideText";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import type { AgreedTerms, AgreedTermsHalf } from "@alcove/records/agreedTerms";
import type {
  AgreedTermsDifference,
  VerificationTerms,
} from "@alcove/records/verificationTerms";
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
} from "@alcove/records/signedReceiptVerification";
import type {
  CommitmentName,
  ReadExchangeRecord,
  VerificationKeys,
} from "@alcove/records/exchangeRecord";
import type {
  CommitmentStatus,
  RecordVerificationReport,
  ResultSizeStatus,
  TermsHashStatus,
} from "@alcove/records/recordVerification";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { DualSignedRecord } from "@alcove/records/signedReceipt";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { RecordTermsContradiction } from "@alcove/records/recordTermsContradictions";

/**
 * The pure model behind the "Verify an exchange record" console: it turns each
 * supplied JSON document into either a named parse failure or a parsed artifact,
 * and each of the two verification reports -- the unsigned
 * {@link RecordVerificationReport} and the {@link DualSignedRecordVerificationReport}
 * -- into a plain-language verdict view-model. It is React-free and free of any I/O,
 * so the copy discipline the console requires -- the accurate ambiguity of a failed
 * verdict, the "supply your files" framing of an unopened commitment, the
 * wrong-keys signal distinct from tamper, and the anchoring sentences an unanchored
 * certificate does and does not support -- is tested here directly rather than
 * through the DOM.
 *
 * Both verdicts come from `@alcove/records` as-is. Neither the assignment of
 * anchoring values over the signed receipt's two certificate slots nor the
 * verdict decided over it -- the tier each row holds, the clauses an unanchored
 * slot supports, the remediation a run has earned -- is re-derived here: this
 * model supplies what the verifier holds and puts this page's words to the
 * decision `@alcove/records` returns, which is the same decision the CLI
 * renders.
 *
 * No private signing key is accepted, required, imported, or used on any path
 * here: each certificate slot is anchored by a fingerprint alone.
 *
 * Every embedded string has passed the display boundary before it reaches this
 * model's output: a malformed document's parse error through
 * {@link sanitizeErrorForDisplay} here, a certificate identity (free text its
 * holder chose) through {@link sanitizeForDisplay} here, the per-exchange
 * binder {@link signedVerdictViewModel} composes through
 * {@link sanitizeForDisplay} here, and a reconstruction warning as
 * `@alcove/records` composed it -- fixed copy, with the one supplied column
 * name escaped and capped where it was interpolated -- which this model passes
 * through without a second pass. Nothing here echoes an unsanitized byte of a
 * supplied file.
 */

// --- Input parse -------------------------------------------------------------

/** A parsed JSON document that is either the recognized artifact or a named
 * reason it is not. `kind: "ok"` holds the parsed value; every other kind is a
 * pre-verification outcome the page renders as a designed alert state. */
type RecordParseResult =
  | { kind: "ok"; record: ReadExchangeRecord }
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

// The parse label handed to parseSensitiveJson: it reports path-only, so this
// fixed string is all that ever reaches an error message -- never the file's
// bytes. The web app's JSON is non-secret here (a receipt holds no values), but
// the chokepoint is used regardless so a syntax error cannot echo source.
const RECORD_LABEL = "the record file";
const KEYS_LABEL = "the verification-keys file";
const SIGNED_RECORD_LABEL = "the signed receipt file";
const AGREED_TERMS_LABEL = "the agreed-terms file";

const MALFORMED_AGREED_TERMS_MESSAGE =
  "This is not a valid agreed-terms file. Check that you loaded the " +
  "alcove-record-<time>.terms.json file (both parties' linkage terms), not " +
  "the record or another document.";

const MALFORMED_RECORD_MESSAGE =
  "This is not a valid exchange record. Check that you loaded the " +
  "alcove-record-<time>.json file (the run's record), not the keys file " +
  "or another document.";

const MALFORMED_KEYS_MESSAGE =
  "This is not a valid verification-keys file. Check that you loaded the " +
  "alcove-record-<time>.keys.json file (the private keys), not the record " +
  "file or another document.";

const MALFORMED_SIGNED_RECORD_MESSAGE =
  "This is not a valid signed receipt. Check that you loaded the " +
  "alcove-receipt-<time>.json file (the receipt both parties signed), not the " +
  "exchange record or another document.";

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
  record: {
    what: "record",
    version: readableFormatVersions(EXCHANGE_RECORD_MIGRATIONS).join(" or "),
  },
  keys: { what: "verification-keys", version: EXCHANGE_KEYS_VERSION },
  "signed-record": {
    what: "signed receipt",
    version: `${SIGNED_RECEIPT_VERSION} or ${SIGNED_RECEIPT_MIGRATIONS.current}`,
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

/** Parse the agreed-terms file kept beside a version 1 record, with the same phased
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
 * anchoring check belongs to `@alcove/records`'s verification, which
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

const MALFORMED_PIN_MESSAGE =
  "That is not a certificate fingerprint: it is an unpadded base64url SHA-256 " +
  "digest, 43 characters. Copy the whole value.";

/**
 * Why a typed fingerprint cannot be used, or `undefined` when it is a
 * fingerprint (or is empty, which is simply not supplied). A malformed pin is
 * reported here rather than passed to the verification, where it would be
 * indistinguishable from a certificate that does not match.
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
  /** What the record states of a run that ended early or could not confirm the
   * partner; empty for any other run. */
  howTheExchangeEnded: ReadonlyArray<Displayable>;
  commitments: Array<VerdictRow>;
  /** The recorded result size's row, absent when the record has no result
   * size (only a both-output exchange records one, and that absence is not a
   * gap to show the reader). */
  resultSize?: VerdictRow;
  termsHash: VerdictRow;
  /** One row per half the run's own copy of the terms states differently from
   * the source the hash was checked with; empty when there is none. */
  agreedTermsCopy: Array<VerdictRow>;
  /** One row per thing the record's own fields state otherwise than the terms
   * it holds; empty when there is none. */
  recordAgainstTerms: Array<VerdictRow>;
  /** The record's own terms this version cannot read, absent where it read
   * them all. */
  recordTermsNotRead?: VerdictRow;
  /** Reconstruction caveats, each composed at the display boundary where it
   * was written. */
  warnings: Array<Displayable>;
  /** The standing caveat: the unsigned-record path does not check partner
   * receipt signatures. Fixed copy, mirrored from the CLI. */
  signatureNote: string;
}

// The verbatim headline copy per outcome. The failed headline states the accurate
// ambiguity the report's own type docs require (recordVerification.ts): a commitment
// mismatch means the record was altered OR the keys/input/result do not belong to
// this exchange -- cryptographically indistinguishable -- so it never asserts
// "tampered" alone. The failures that the record alone explains take
// RESULT_SIZE_ONLY_HEADLINE, RECORD_TERMS_HEADLINE and
// RECORD_CONTRADICTS_ITSELF_HEADLINE below.
const HEADLINES: Record<RecordVerificationReport["outcome"], VerdictHeadline> =
  {
    verified: {
      tone: "verified",
      title: "Verified",
      detail:
        "Every commitment opened against the files you supplied, the result " +
        "size the record states matches its matched pairs where it states " +
        "one, and the agreed-terms hash matches.",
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
        "or one of the files it was checked with is not from this exchange. " +
        "This check cannot tell which.",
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

// The failure where the record's own terms do not give its own hash: both come
// from the record, so no file the reader chose can be the cause.
const RECORD_TERMS_HEADLINE: VerdictHeadline = {
  tone: "failed",
  title: "Verification failed",
  detail:
    "The terms the exchange record holds do not give the agreed-terms hash it " +
    "states, so the record was altered.",
};

// The failure where the record contradicts itself (recordTermsContradictions):
// both sides come from the record here too.
const RECORD_CONTRADICTS_ITSELF_HEADLINE: VerdictHeadline = {
  tone: "failed",
  title: "Verification failed",
  detail:
    "The exchange record contradicts itself, so it was altered. This check " +
    "cannot tell which part of it was changed.",
};

function headlineFor(
  report: RecordVerificationReport,
  recordHoldsTerms: boolean,
): VerdictHeadline {
  if (recordAlterationIsTheOnlyExplanation(report))
    return RESULT_SIZE_ONLY_HEADLINE;
  if (recordTermsDoNotGiveItsHash(recordHoldsTerms, report))
    return RECORD_TERMS_HEADLINE;
  return report.recordTermsContradictions !== undefined
    ? RECORD_CONTRADICTS_ITSELF_HEADLINE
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

// A run that ended early wrote no result file, so neither row asks for one.
const ENDED_EARLY_COMMITMENT_EXPLANATION =
  "This run has no result file to open this commitment with. It is not " +
  "checked, which is not a failure.";
const ENDED_EARLY_RESULT_SIZE_EXPLANATION =
  "This run has no result file to recount the matched pairs from. The " +
  "recorded number is not checked, which is not a failure.";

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

// The file this page checks the agreed-terms hash with, whichever party's run
// wrote the copy the reader has.
const LOAD_AGREED_TERMS_FILE =
  "Load the agreed-terms file from this exchange, your copy or your partner's";

// What a not-checked agreed-terms hash is still waiting on. The command line
// serves a reader without that file, from the partner's terms in a signed
// receipt and this party's configuration, so a reader whose loaded receipt
// holds no readable copy is told so rather than sent there.
const TERMS_NOT_CHECKED =
  `${LOAD_AGREED_TERMS_FILE}, to check the agreed-terms hash. With neither ` +
  "copy, if the exchange signed a receipt, alcove record verify can check " +
  "it from your own copy of the signed receipt (--signed-record) and your " +
  "configuration (--config-file).";

/** The document a run's own copy of the agreed terms is read from: the
 * exchange record, or the file beside a version 1 record. */
type AgreedTermsCopySource = "record" | "file";

/** Where {@link verificationTerms} reads the run's own copy from: a loaded
 * record that holds the terms is read in place of a loaded file. */
export function agreedTermsCopySource(
  record: Pick<ReadExchangeRecord, "agreedTerms"> | undefined,
): AgreedTermsCopySource {
  return record?.agreedTerms === undefined ? "file" : "record";
}

/** Why the run's own copy of the agreed terms fails a verdict: a half it states
 * differently from another source, or, as `record-hash`, terms that do not give
 * the agreed-terms hash in the loaded exchange record. */
type AgreedTermsCopyFailure =
  | AgreedTermsDifference
  | {
      source: "record-hash";
      /** Set where the signed receipt supplied a half this version could not
       * read in the record. */
      withReceiptHalf?: true;
    };

function agreedTermsCopyExplanation(
  failure: AgreedTermsCopyFailure,
  source: AgreedTermsCopySource,
): string {
  if (failure.source === "record-hash" && failure.withReceiptHalf === true)
    return (
      "The terms this version can read in the record, taken with the copy in " +
      "the signed receipt, do not give the agreed-terms hash the record states."
    );
  if (failure.source === "record-hash")
    return source === "record"
      ? "The terms the record holds do not give the agreed-terms hash the " +
          "record states."
      : "Its terms do not give the agreed-terms hash in the exchange record " +
          "you loaded.";
  if (failure.source === "named")
    throw new InternalConsistencyError(
      "the agreed terms are reported as differing from terms the reader " +
        "named, which this page never takes",
    );
  return (
    "Its copy of one party's terms differs from the copy in the signed " +
    "receipt."
  );
}

/** One failed row per way the run's own copy fails, the same in the record
 * verdict and the signed verdict. */
function agreedTermsCopyRows(
  failures: ReadonlyArray<AgreedTermsCopyFailure>,
  source: AgreedTermsCopySource,
): Array<VerdictRow> {
  return failures.map((failure) => ({
    label:
      source === "record"
        ? "The terms in the exchange record"
        : "The agreed-terms file",
    status: "Does not match",
    tone: "failed",
    explanation: agreedTermsCopyExplanation(failure, source),
  }));
}

/** The row for a record whose own terms this version cannot all read, the same
 * in the record verdict and the signed verdict. */
function recordTermsNotReadRow(
  halves: ReadonlyArray<AgreedTermsHalf> | undefined,
): { recordTermsNotRead?: VerdictRow } {
  const explanation = recordTermsSetAsideSentence(halves);
  return explanation === undefined
    ? {}
    : {
        recordTermsNotRead: {
          label: "The terms in the exchange record",
          status: "Not checked",
          tone: "incomplete",
          explanation,
        },
      };
}

/** One failed row per contradiction, the same in the record verdict and the
 * signed verdict. */
function recordAgainstTermsRows(
  contradictions: ReadonlyArray<RecordTermsContradiction>,
): Array<VerdictRow> {
  return contradictions.map(({ subject, explanation }) => ({
    label: `The ${subject}`,
    status: "Does not match",
    tone: "failed",
    explanation,
  }));
}

const RECEIPT_WITHOUT_TERMS =
  "The signed receipt you loaded holds no copy of either party's linkage " +
  "terms.";

const RECEIPT_TERMS_NOT_READ =
  "The copy of one party's terms in the signed receipt you loaded could " +
  "not be read, so it was not used.";

/** What the page has of a signed receipt beside the record: none, one whose
 * terms it read, or why one supplied no terms. */
type LoadedReceiptTerms = "no-receipt" | "read" | "none-held" | "not-read";

const CHECK_WITH_CONFIGURATION =
  "alcove record verify can check the agreed-terms hash with your " +
  "configuration (--config-file).";

/** Why the hash is not checked where `halves` of the record's own terms could
 * not be read, and what can still supply them. A receipt that supplied no
 * terms leaves no source of the partner's half to name, and a receipt whose
 * terms were read left the hash unchecked because it states the party whose
 * half the record already gave, or because neither half was read. */
function termsNotCheckedRecordTermsNotRead(
  halves: ReadonlyArray<AgreedTermsHalf>,
  receipt: LoadedReceiptTerms,
): string {
  const neitherRead = halves.length === 2;
  const partnerNotRead = halves.includes("partnerTerms");
  const next: Record<LoadedReceiptTerms, Array<string>> = {
    "no-receipt": neitherRead
      ? [
          "If the exchange signed a receipt, alcove record verify can check " +
            "the agreed-terms hash with your own copy of it (--signed-record) " +
            "and your configuration (--config-file).",
        ]
      : partnerNotRead
        ? [
            "If the exchange signed a receipt, load your own copy of it to " +
              "check the agreed-terms hash.",
          ]
        : [CHECK_WITH_CONFIGURATION],
    read: neitherRead
      ? [
          "The signed receipt you loaded holds one party's linkage terms, not " +
            "both. alcove record verify can check the agreed-terms hash with " +
            "your own copy of the receipt (--signed-record) and your " +
            "configuration (--config-file).",
        ]
      : [
          "The signed receipt you loaded holds one party's linkage terms, but " +
            "not the ones that could not be read. If it is your partner's " +
            "copy, load your own copy instead. If it is your own copy, alcove " +
            "record verify can check the agreed-terms hash with it " +
            "(--signed-record) and your configuration (--config-file).",
        ],
    "none-held": [
      RECEIPT_WITHOUT_TERMS,
      ...(partnerNotRead ? [] : [CHECK_WITH_CONFIGURATION]),
    ],
    "not-read": [
      RECEIPT_TERMS_NOT_READ,
      ...(partnerNotRead ? [] : [CHECK_WITH_CONFIGURATION]),
    ],
  };
  return [
    "This version cannot read all the terms in the exchange record.",
    ...next[receipt],
  ].join(" ");
}

const TERMS_NOT_CHECKED_RECEIPT_WITHOUT_TERMS =
  `${RECEIPT_WITHOUT_TERMS} ${LOAD_AGREED_TERMS_FILE}, to check the ` +
  "agreed-terms hash.";

const TERMS_NOT_CHECKED_RECEIPT_TERMS_SET_ASIDE =
  `${RECEIPT_TERMS_NOT_READ} ${LOAD_AGREED_TERMS_FILE}, to check the ` +
  "agreed-terms hash.";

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

/** Which cause the record verdict's not-checked terms row names for a loaded
 * receipt. */
export function receiptTermsCauses(
  receipt:
    { record?: DualSignedRecord; carriedTermsSetAside?: boolean } | undefined,
): { receiptHoldsNoPartnerTerms: boolean; receiptTermsSetAside: boolean } {
  const setAside = receipt?.carriedTermsSetAside === true;
  return {
    receiptHoldsNoPartnerTerms:
      receipt?.record !== undefined &&
      receipt.record.partnerTerms === undefined &&
      !setAside,
    receiptTermsSetAside: setAside,
  };
}

/**
 * Build the verdict view-model from a {@link RecordVerificationReport} and any
 * reconstruction warnings. A warning arrives already at the display boundary
 * -- `@alcove/records` composes it as first-party copy and escapes the one
 * supplied column name it interpolates -- so it is rendered whole rather than
 * charged to the per-value cap, which would cut the sentence. Only the
 * commitments the report holds are shown; the mandatory pair is always present
 * in a parsed record, and the association table appears only when the record
 * holds it. The result-size row follows the same rule -- shown only where the
 * record records a size.
 *
 * Pass `signedRecordVerified` when the same run also verified a signed
 * receipt, so the standing caveat points at that verdict rather than telling the
 * reader signatures went unchecked beside a verdict that checked them. Pass
 * `receiptHoldsNoPartnerTerms` when a signed receipt is loaded whose
 * unsigned envelope holds no terms, so a not-checked agreed-terms hash names
 * that rather than the copy a receipt usually supplies, and
 * `receiptTermsSetAside` when the envelope held terms this version could not
 * read, which it names as the cause instead. `copySource` names the document
 * whose terms a failed row is about ({@link agreedTermsCopySource}).
 */
export function verdictViewModel(
  report: RecordVerificationReport,
  warnings: ReadonlyArray<Displayable>,
  signedRecordVerified = false,
  receiptHoldsNoPartnerTerms = false,
  receiptTermsSetAside = false,
  copySource: AgreedTermsCopySource = "file",
): VerdictViewModel {
  const endedEarly = report.endedEarly === true;
  const commitments: Array<VerdictRow> = [];
  for (const name of COMMITMENT_ORDER) {
    const status = report.commitments[name];
    if (status === undefined) continue;
    const row = COMMITMENT_ROWS[status];
    commitments.push({
      label: COMMITMENT_LABELS[name],
      status: row.status,
      tone: row.tone,
      explanation:
        endedEarly && status === "not-supplied"
          ? ENDED_EARLY_COMMITMENT_EXPLANATION
          : row.explanation,
    });
  }
  const termsRow = TERMS_ROWS[report.termsHash];
  const termsExplanation =
    report.termsHash !== "not-checked"
      ? undefined
      : report.recordTermsSetAside !== undefined
        ? termsNotCheckedRecordTermsNotRead(
            report.recordTermsSetAside,
            receiptTermsSetAside
              ? "not-read"
              : receiptHoldsNoPartnerTerms
                ? "none-held"
                : signedRecordVerified
                  ? "read"
                  : "no-receipt",
          )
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
    headline: headlineFor(report, copySource === "record"),
    howTheExchangeEnded: recordedRunSentences(report),
    commitments,
    ...(sizeRow !== undefined
      ? {
          resultSize: {
            label: "The recorded result size",
            status: sizeRow.status,
            tone: sizeRow.tone,
            explanation:
              endedEarly && report.resultSize === "not-supplied"
                ? ENDED_EARLY_RESULT_SIZE_EXPLANATION
                : sizeRow.explanation,
          },
        }
      : {}),
    termsHash: {
      label: "The agreed-terms hash",
      status: termsRow.status,
      tone: termsRow.tone,
      explanation: termsExplanation,
    },
    agreedTermsCopy: agreedTermsCopyRows(
      report.agreedTermsDifferences ?? [],
      copySource,
    ),
    recordAgainstTerms: recordAgainstTermsRows(
      report.recordTermsContradictions ?? [],
    ),
    ...recordTermsNotReadRow(report.recordTermsSetAside),
    warnings: [...warnings],
    signatureNote: signedRecordVerified
      ? SIGNATURE_NOTE_WITH_SIGNED_RECORD
      : SIGNATURE_NOTE,
  };
}

// --- Signed-record verification ----------------------------------------------

/** The partner's fingerprint a saved exchange holds: the pin its runs check. */
export interface SavedExchangePartnerValues {
  pin: string;
}

/**
 * The partner values `record`'s signing block holds, read as `alcove record
 * verify --config-file` reads `signing.partner_fingerprint`; `undefined` where
 * it pins no partner.
 */
export function savedExchangePartnerValues(
  record: ManagedExchangeRecord,
): SavedExchangePartnerValues | undefined {
  const pin = record.exchangeFile.signing?.partnerFingerprint;
  return pin === undefined ? undefined : { pin };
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
 * What the verifier holds outside the signed receipt, one fingerprint per
 * slot. Each is optional, and a record checked with neither is checked for
 * internal consistency only.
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
  /** The fingerprint under Your fingerprint: the verifier's own, or, where
   * the verifier is neither party, one party's. Empty is not supplied, as for
   * {@link pinnedFingerprint}. */
  ownFingerprint?: string;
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
 * The verdict is `@alcove/records`'s: this assembles the anchoring values and
 * the expected identities/terms hash and returns
 * {@link verifyDualSignedRecord}'s report unmodified, so which slot an anchoring
 * value reaches is decided in one place rather than re-derived per surface.
 *
 * The partner's values are a typed fingerprint, or, with none typed, the
 * chosen saved exchange's pin.
 *
 * The own fingerprint is supplied as a `named` anchor, never as a second pin:
 * one matching neither certificate then fails the verification and is reported
 * apart from the partner's.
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
  const own = anchors.ownFingerprint?.trim() ?? "";
  // A malformed fingerprint matches no certificate, which would be reported as
  // a party whose certificate does not match -- a confusing diagnosis of the
  // record rather than of the value. The surface rejects one before it can be
  // verified with; this refuses to render that confusion if it ever does not.
  if (
    pinnedFingerprintProblem(pin) !== undefined ||
    pinnedFingerprintProblem(own) !== undefined
  )
    throw new Error(
      "a pinned fingerprint that is not a fingerprint reached the signed-record " +
        "verification, where it would be reported as a certificate that does " +
        "not match",
    );
  return await verifyDualSignedRecord(record, {
    pinnedFingerprints: pin.length === 0 ? [] : [pin],
    localIdentity:
      own.length === 0 ? undefined : { fingerprint: own, source: "named" },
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
  /** What a record loaded without its keys states of its run, as the record
   * verdict shows it; empty when there is nothing. */
  howTheExchangeEnded: ReadonlyArray<Displayable>;
  parties: Array<SignedPartyViewModel>;
  termsHash: VerdictRow;
  /** One row per half the run's own copy of the terms states differently from
   * the source the hash was checked with, as the record verdict shows them, or
   * one row when its terms do not give the hash in a record loaded without its
   * keys; empty when there is none. */
  agreedTermsCopy: Array<VerdictRow>;
  /** One row per thing a record loaded without its keys states otherwise than
   * the terms it holds, as the record verdict shows them; empty when there is
   * none. */
  recordAgainstTerms: Array<VerdictRow>;
  /** The terms this version cannot read in a record loaded without its keys,
   * as the record verdict shows them. */
  recordTermsNotRead?: VerdictRow;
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

// `@alcove/records` reports no fingerprint for a certificate whose canonical
// bytes cannot be produced (an identity string the canonical encoder refuses);
// that certificate is reported with a failed binding, and this stands in for
// the absent value rather than rendering nothing where a fingerprint belongs.
const UNCOMPUTABLE_FINGERPRINT = "could not be computed";

/**
 * The label and any explanation one decided row holds. The tone is absent by
 * design: the library's verdict grades every row, so a table here cannot colour
 * two rows reporting the same status differently from the CLI's.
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

const SIGNED_RECORD_TERMS_FAILED_HEADLINE: VerdictHeadline = {
  ...SIGNED_FAILED_HEADLINE,
  detail:
    "A check below did not match. Either the signed receipt or the exchange " +
    "record you loaded was altered, or one of them is not from the exchange " +
    "or the partner you are checking them against. This check cannot tell " +
    "which.",
};

// Both sides come from the record, so the receipt is not what is in question.
const SIGNED_RECORD_CONTRADICTS_ITSELF_HEADLINE: VerdictHeadline = {
  ...SIGNED_FAILED_HEADLINE,
  detail:
    "The exchange record you loaded contradicts itself, so it was altered. " +
    "This check cannot tell which part of it was changed. The signed " +
    "receipt's own checks are below.",
};

// The receipt's own checks passed, and this is the one verdict the page shows
// for the record beside it.
const SIGNED_RECORD_TERMS_NOT_READ_HEADLINE: VerdictHeadline = {
  tone: "incomplete",
  title: "Signed receipt incomplete",
  detail:
    "Every check of the signed receipt passed, but this version cannot read " +
    "all the terms in the exchange record you loaded, so that record is not " +
    "fully checked.",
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
// pair of names, which a loaded document can itself be short of.
const EXPECTATIONS_REMEDIATION =
  "Load the exchange record for this exchange to supply it.";

const ASSERTED_IDENTITY_COPY: Record<AssertedIdentityStatus, RowCopy> = {
  verified: { status: "Matches an identity expected for this exchange" },
  mismatch: {
    status: "Does not match an identity expected for this exchange",
  },
  // Two states reach this row, and the copy has to hold for both: nothing was
  // loaded to state who the exchange was between, or something was and it names
  // fewer than two parties -- `linkage_terms.identity` is optional, so a loaded
  // record or terms document legitimately holds none (see @alcove/records's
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
  // names what the loaded receipt holds of the terms, which the status alone
  // does not say. See signedTermsNotCheckedExplanation.
  "not-checked": { status: "Not checked" },
};

/**
 * Which terms a verification run held, as @alcove/records's `verificationTerms` resolved
 * them. This party's own come only from the run's own copy, which states both
 * halves, so a run short of terms holds the partner's half or neither.
 */
export interface SignedVerdictTermsSupplied {
  /** Whether the partner's terms were resolved, off the receipt or the run's
   * own copy. */
  partnerTerms: boolean;
  /** Whether the loaded receipt carried partner terms this version could not
   * read and set aside. */
  carriedTermsSetAside?: boolean;
  /** Whether an agreed-terms file is loaded and no exchange record is, so the
   * receipt's agreed-terms hash is checked against terms the file states and a
   * mismatch can be the file's. */
  agreedTermsFileChecked?: boolean;
}

// What a not-checked agreed-terms hash is still waiting on. Only a receipt
// holding terms leaves the command line a hash to check with this party's
// configuration, and only where it is this party's own copy, which this page
// cannot tell.
function signedTermsNotCheckedExplanation(
  supplied: SignedVerdictTermsSupplied,
): string {
  const load =
    "Load this exchange's record, your copy or your partner's, to check the " +
    "agreed-terms hash.";
  if (supplied.partnerTerms)
    return (
      "The signed receipt you loaded holds one party's linkage terms, not " +
      `both. ${load} Without it, alcove record verify can check it from ` +
      "your own copy of the receipt and your configuration (--config-file)."
    );
  const cause =
    supplied.carriedTermsSetAside === true
      ? RECEIPT_TERMS_NOT_READ
      : RECEIPT_WITHOUT_TERMS;
  return `${cause} ${load}`;
}

// What pairing this receipt to one run says. Only the exchange record supplies the
// pairing: terms belong to a partnership and repeat across every run of it.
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

const LOCAL_IDENTITY_ANCHOR_COPY: RowCopy = {
  status: "Matches the value under Your fingerprint",
  explanation:
    "Certificates are public, so this says only whose certificate this is. " +
    "The receipt signature below is what shows its holder signed, since " +
    "only that certificate's private key could have produced it.",
};

const PARTNER_PIN_ANCHOR_COPY: Record<PartnerAnchorSource, RowCopy> = {
  entered: {
    status: "Matches the value under Your partner's fingerprint",
    explanation:
      "That fingerprint ties this certificate to a party you know, provided " +
      "it came from its owner and not from this receipt.",
  },
  "saved-exchange": {
    status: "Matches your partner's fingerprint in the saved exchange",
    explanation:
      "The saved exchange you chose holds this fingerprint for your " +
      "partner, from outside this receipt, so it ties this certificate to " +
      "them.",
  },
};

// What an unanchored certificate says, one clause per finding the verdict
// states. Which of them a run supports is `@alcove/records`'s decision: a check
// that did not run, or one that ran and matched this very certificate, is not
// narrated here as a check this certificate failed.
const UNANCHORED_CLAUSE_COPY: Record<
  PartnerAnchorSource,
  Record<UnanchoredCertificateClause, string>
> = {
  entered: {
    "no-pinned-value-matches":
      "the value under Your partner's fingerprint does not match it",
    "not-your-own-certificate":
      "the value under Your fingerprint does not match it",
  },
  "saved-exchange": {
    "no-pinned-value-matches":
      "no fingerprint the saved exchange holds for your partner matches it",
    "not-your-own-certificate":
      "the value under Your fingerprint does not match it",
  },
};

// This page's words for each anchoring source, for the sentence `anchorsPhrase`
// assembles them into.
const ANCHOR_SOURCE_PHRASES: Record<
  PartnerAnchorSource,
  Record<AnchoredCertificateStatus, string>
> = {
  entered: {
    "partner-pin": "the value under Your partner's fingerprint",
    "local-identity": "the value under Your fingerprint",
  },
  "saved-exchange": {
    "partner-pin": "your partner's fingerprint in the saved exchange",
    "local-identity": "the value under Your fingerprint",
  },
};

function verdictRow<TStatus extends string>(
  label: string,
  check: SignedReceiptVerdictCheck<TStatus>,
  copy: Record<TStatus, RowCopy>,
): VerdictRow {
  return { label, tone: check.tone, ...copy[check.status] };
}

function anchorRow(
  anchor: SignedReceiptVerdictAnchor,
  source: PartnerAnchorSource,
): VerdictRow {
  const label = "What anchors this certificate";
  if (anchor.status !== "unanchored")
    return {
      label,
      tone: anchor.tone,
      ...(anchor.status === "partner-pin"
        ? PARTNER_PIN_ANCHOR_COPY[source]
        : LOCAL_IDENTITY_ANCHOR_COPY),
    };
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
      `${anchorsPhrase(headline.anchoredSlots, ANCHOR_SOURCE_PHRASES[source])}.`,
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
const PINNED_FINGERPRINT_UNMATCHED_LEAD: Record<PartnerAnchorSource, string> = {
  entered: "The value under Your partner's fingerprint",
  "saved-exchange": "Your partner's fingerprint in the saved exchange",
};

function guidanceLine(
  guidance: SignedReceiptVerdictGuidance,
  source: PartnerAnchorSource,
): SignedGuidanceLine {
  switch (guidance.kind) {
    case "pinned-fingerprint-unmatched":
      return {
        sentence:
          `${PINNED_FINGERPRINT_UNMATCHED_LEAD[source]} matches neither ` +
          "certificate in this signed receipt, so this receipt is not from " +
          "that party, or that party signed it with an earlier key. To check " +
          "it against an earlier key, enter that key's fingerprint under " +
          "Your partner's fingerprint, from your own notes or from that " +
          "party, not from this receipt.",
        unmatched: true,
      };
    case "named-local-identity-unmatched":
      return {
        sentence:
          "The value under Your fingerprint matches neither certificate in " +
          "this signed receipt, so the key it belongs to did not sign it. If " +
          "you signed it with another key, such as one you replaced, enter " +
          "that key's fingerprint, from your own notes and not from this " +
          "receipt.",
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
          "each party's fingerprint, from its owner and not from this report.",
        unmatched: false,
      };
    case "certificate-unanchored":
      return {
        sentence:
          `To confirm who holds the ${guidance.role}'s certificate, enter that ` +
          "party's fingerprint, from its owner and not from this report. Until " +
          "then the verdict stays short of verified.",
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
 * Build the signed verdict view-model over `@alcove/records`'s decided verdict:
 * which tier every row holds, which sentences an unanchored slot supports, and
 * what remediation the run has earned are decided there and rendered here, so
 * this page and the CLI cannot reach different verdicts on one receipt. What
 * this model owns is the words.
 *
 * `termsSupplied` states which terms the run held, so a not-checked agreed-terms
 * hash names what it is short of. The default stands for a run that held none.
 *
 * `copyFailures` are the ways the run's own copy of the terms, read from
 * `copySource`, fails ({@link pageSignedVerdict}); any one fails the verdict,
 * whatever the receipt's own checks say.
 *
 * `partnerSource` is where the verification read the partner's values
 * ({@link partnerAnchorSource}), so each sentence names the value the
 * operator gave: a typed fingerprint, or the saved exchange's.
 */
export function signedVerdictViewModel(
  report: DualSignedRecordVerificationReport,
  termsSupplied: SignedVerdictTermsSupplied = { partnerTerms: false },
  copyFailures: ReadonlyArray<AgreedTermsCopyFailure> = [],
  partnerSource: PartnerAnchorSource = "entered",
  copySource: AgreedTermsCopySource = "file",
  contradictions: ReadonlyArray<RecordTermsContradiction> = [],
  howTheExchangeEnded: ReadonlyArray<Displayable> = [],
  recordTermsSetAside: ReadonlyArray<AgreedTermsHalf> = [],
): SignedVerdictViewModel {
  const verdict = decideSignedReceiptVerdict(report);
  const termsRow = verdictRow(
    "The agreed-terms hash",
    verdict.termsHash,
    SIGNED_TERMS_COPY,
  );
  return {
    headline:
      contradictions.length > 0 &&
      copyFailures.length === 0 &&
      verdict.headline.tone !== "failed"
        ? SIGNED_RECORD_CONTRADICTS_ITSELF_HEADLINE
        : contradictions.length > 0 ||
            (copyFailures.length > 0 && copySource === "record")
          ? SIGNED_RECORD_TERMS_FAILED_HEADLINE
          : copyFailures.length > 0 ||
              (termsSupplied.agreedTermsFileChecked === true &&
                verdict.termsHash.status === "mismatch")
            ? SIGNED_AGREED_TERMS_FILE_FAILED_HEADLINE
            : recordTermsSetAside.length > 0 &&
                verdict.headline.tone === "verified"
              ? SIGNED_RECORD_TERMS_NOT_READ_HEADLINE
              : signedHeadline(verdict.headline, partnerSource),
    howTheExchangeEnded,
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
    agreedTermsCopy: agreedTermsCopyRows(copyFailures, copySource),
    recordAgainstTerms: recordAgainstTermsRows(contradictions),
    ...recordTermsNotReadRow(recordTermsSetAside),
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

/**
 * The signed verdict one verification on this page shows for a loaded receipt.
 * With no record verdict beside it, whether no record is loaded or its keys
 * are not, this verdict is the one that compares a loaded record's fields with
 * the terms it holds, and that checks the run's own copy of the terms:
 * a record's own hash is then compared with those terms here, apart from the
 * receipt's hash, so each mismatch is reported against its own document.
 */
export async function pageSignedVerdict(sources: {
  receipt: DualSignedRecord;
  carriedTermsSetAside: boolean;
  anchors: SignedRecordAnchors;
  record?: ReadExchangeRecord;
  recordReport?: RecordVerificationReport;
  terms: VerificationTerms;
  agreedTermsFile?: AgreedTerms;
}): Promise<SignedVerdictViewModel> {
  const { agreedTermsFile, anchors, record, recordReport, terms } = sources;
  const { localTerms, partnerTerms } = terms;
  const copy = record?.agreedTerms ?? agreedTermsFile;
  const report = await verifySignedRecord(sources.receipt, anchors, {
    record,
    localTerms,
    partnerTerms,
  });
  const copyFailures: Array<AgreedTermsCopyFailure> =
    recordReport === undefined ? [...terms.agreedTermsDifferences] : [];
  if (
    copy !== undefined &&
    record !== undefined &&
    recordReport === undefined &&
    copyFailures.length === 0
  ) {
    // Without a record, `@alcove/records` answers with the hash of the terms
    // themselves, or one no record has where the canonical encoding refuses
    // them.
    const { expectedTermsHash } = await signedRecordExpectations({
      localTerms,
      partnerTerms,
    });
    if (
      expectedTermsHash !== undefined &&
      expectedTermsHash !== record.termsHash
    )
      copyFailures.push({
        source: "record-hash",
        ...(halvesSetAside(record.agreedTerms).length > 0
          ? { withReceiptHalf: true }
          : {}),
      });
  }
  const recordOnItsOwn = recordReport === undefined ? record : undefined;
  return signedVerdictViewModel(
    report,
    {
      partnerTerms: partnerTerms !== undefined,
      carriedTermsSetAside: sources.carriedTermsSetAside,
      agreedTermsFileChecked:
        agreedTermsFile !== undefined && record === undefined,
    },
    copyFailures,
    partnerAnchorSource(anchors),
    agreedTermsCopySource(record),
    recordOnItsOwn === undefined
      ? []
      : recordTermsContradictions(recordOnItsOwn),
    recordOnItsOwn === undefined
      ? []
      : recordedRunSentences(recordedRunFacts(recordOnItsOwn)),
    halvesSetAside(recordOnItsOwn?.agreedTerms),
  );
}
