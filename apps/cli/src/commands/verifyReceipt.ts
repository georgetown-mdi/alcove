import type { Argv, Arguments } from "yargs";
import fs from "node:fs";

import { FINGERPRINT_REGEX } from "@alcove/signing/signing";
import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import { loadCSVFile } from "@alcove/csv/file";
import { termsAsTheRunStatedThem } from "@alcove/exchange/payloadExchange";
import { OWN_IDENTITY_UNMATCHED_SENTENCE } from "@alcove/records/receiptVerdictText";
import {
  halvesSetAside,
  MAX_AGREED_TERMS_FILE_BYTES,
  parseAgreedTerms,
} from "@alcove/records/agreedTerms";
import {
  EXCHANGE_KEYS_MIGRATIONS,
  EXCHANGE_RECORD_MIGRATIONS,
  parseExchangeRecord,
  parseVerificationKeys,
} from "@alcove/records/exchangeRecord";
import {
  deriveOurIdColumn,
  reconstructCommittedData,
  recordAlterationIsTheOnlyExplanation,
  recordedVersionReadable,
  recordTermsDoNotGiveItsHash,
  reproductionMismatchCauses,
  resuppliedFilesAreFromAnotherRun,
  toRetainedResult,
  verifyExchangeRecord,
} from "@alcove/records/recordVerification";
import {
  readDualSignedRecord,
  SIGNED_RECEIPT_MIGRATIONS,
} from "@alcove/records/signedReceipt";
import {
  anchorsPhrase,
  decideSignedReceiptVerdict,
  signedRecordExpectations,
  verifyDualSignedRecord,
} from "@alcove/records/signedReceiptVerification";
import { computeCertificateFingerprint } from "@alcove/signing/signingIdentity";
import { readableFormatVersions } from "@alcove/document-schema/formatMigration";
import { recordedRunSentences } from "@alcove/records/recordedRunFacts";
import { recordTermsSetAsideSentence } from "@alcove/records/recordTermsSetAsideText";
import { verificationTerms } from "@alcove/records/verificationTerms";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
  operatorUsageError,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { FormatMigrations } from "@alcove/document-schema/formatMigration";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { AgreedTerms, AgreedTermsHalf } from "@alcove/records/agreedTerms";
import type {
  ReadExchangeRecord,
  VerificationKeys,
} from "@alcove/records/exchangeRecord";
import type {
  CommitmentStatus,
  RecordVerificationReport,
  ResultSizeStatus,
  TermsHashStatus,
} from "@alcove/records/recordVerification";
import type { ReadDualSignedRecord } from "@alcove/records/signedReceipt";
import type {
  AnchoredCertificateStatus,
  AssertedIdentityStatus,
  CertificateBindingStatus,
  DualSignedRecordVerificationReport,
  LocalIdentityAnchor,
  LocalIdentitySource,
  ReceiptSignatureStatus,
  RunBindingStatus,
  SignatureAlgorithms,
  SignedReceiptVerdictGuidance,
  SignedReceiptVerdictParty,
  UnanchoredCertificateClause,
} from "@alcove/records/signedReceiptVerification";
import type { AgreedTermsDifference } from "@alcove/records/verificationTerms";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  RECEIPT_VERIFICATION_FAILED_EXIT_CODE,
  RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE,
} from "@alcove/cli-contract";
import { shownPath } from "@alcove/party-files/commandLine";
import { resolveConfigFilePath } from "@alcove/party-files/configFilePaths";
import { expandTilde } from "@alcove/party-files/fileUtils";
import { errnoClause } from "@alcove/party-files/ownPathError";
import {
  isMissing,
  missingFileMessage,
  somethingIsAt,
} from "../util/missingFile";
import { loadSigningCertificate } from "@alcove/party-files/signingIdentityFile";
import {
  anchoringWithLine,
  locateOwnSigningIdentity,
  namedIdentityFile,
  resolveNamedFile,
  warnOfSigningIdentityLocation,
} from "@alcove/party-files/signingIdentityLocation";

import {
  configLinkageSourceFrom,
  configPartnerFingerprint,
  configSigningFields,
  readConfigDocument,
  type ConfigLinkageSource,
} from "../config";
import { checkInputFiles, checkInputRecords } from "../inputHeapCheck";
import {
  addCsvDelimiterOption,
  addLoggingOptions,
  namedConfigFileFlag,
} from "../optionDefinitions";
import { agreedTermsPathFor, keysPathFor } from "../recordFile";
import { parseSensitiveJson } from "../sensitiveFile";
import {
  mayHoldSecret,
  openInputSource,
  unnamedFileMessage,
} from "../util/dataIo";
import {
  runOrExit,
  withCommandsToCopyBeneath,
  worseReceiptVerdictExitCode,
} from "../util/exit";
import { firstIssue } from "../util/firstIssue";
import { declarePositionals } from "../util/positionals";
import { csvDelimiterFlag, parseOrExit, singleValue } from "../util/flags";
import { configureLogging, logLevelFlag } from "../util/logging";

// Specified in docs/CLI.md, "Verifying a receipt", and
// docs/spec/SIGNED_RECEIPT.md.

export function builder(cmd: Argv): Argv {
  const beforeLogging = addCsvDelimiterOption(
    declarePositionals(cmd, {
      command: "record verify",
      usage: "<record> [input-file] [result-file] [options]",
      required: ["record"],
      optional: ["input-file", "result-file"],
    }),
  )
    .usage(
      "Usage: $0 record verify <record> [input-file] [result-file] [options]\n\n" +
        "Check a stored exchange record or signed receipt and, given the\n" +
        "input and result files the run used, open its commitments. Reads\n" +
        "only; writes nothing.",
    )
    .positional("record", {
      type: "string",
      describe:
        "the stored artifact to verify: an exchange record " +
        "(alcove-record-*.json) or a signed receipt " +
        "(alcove-receipt-*.json)",
    })
    .positional("input-file", {
      type: "string",
      describe:
        "the input CSV this party contributed (or - for stdin); needed to open " +
        "the sent-payload and pairing commitments",
    })
    .positional("result-file", {
      type: "string",
      describe:
        "the result file this party retained (a path, not - for stdin); " +
        "needed to open the received-payload and pairing commitments",
    })
    .option("keys", {
      type: "string",
      describe:
        "the verification-keys file (default: the record path with a " +
        ".keys.json suffix)",
    })
    .option("signed-record", {
      type: "string",
      describe:
        "the signed receipt for this exchange (alcove-receipt-*.json); " +
        "checks both parties' signatures and certificates alongside the record, " +
        "and that the two artifacts are from the same run",
    })
    .option("partner-fingerprint", {
      type: "string",
      describe:
        "the partner's certificate fingerprint, for checking a signed " +
        "receipt; overrides signing.partner_fingerprint in --config-file. " +
        "For a receipt signed with an earlier key, give that key's " +
        "fingerprint, from your own notes or from your partner. Repeat " +
        "it to give both signers' fingerprints when you were not a party to the " +
        "exchange: a verified verdict needs both certificates anchored",
    })
    .option("identity-file", {
      type: "string",
      describe:
        "path to your signing key file, whose certificate anchors your " +
        "own certificate in the signed receipt; overrides signing.identity_file " +
        "in --config-file and the key 'alcove signing fingerprint' " +
        "keeps for you. With none of them, your own certificate is left " +
        "unanchored",
    })
    .option("config-file", {
      type: "string",
      describe:
        "this party's exchange config, for its signing settings and its " +
        "linkage terms, used for the agreed-terms hash and compared with the " +
        "copy in the exchange record. Not auto-loaded.",
    });
  return addLoggingOptions(beforeLogging);
}

// --- File readers ------------------------------------------------------------

function readTextFile(pathValue: string, kind: string): string {
  try {
    return fs.readFileSync(expandTilde(pathValue), "utf8");
  } catch (err: unknown) {
    if (mayHoldSecret(pathValue))
      throw new UsageError(unnamedFileMessage(`${kind} file`, err));
    if (isMissing(err) && !somethingIsAt(expandTilde(pathValue)))
      throw operatorUsageError(missingFileMessage(pathValue));
    const message = messageWithOperatorText`${kind} file ${operatorSuppliedText(
      pathValue,
    )} could not be read${errnoClause(err)}`;
    throw operatorUsageError(message);
  }
}

// The receipt format's version family, taken from the literal this build reads
// so the two cannot drift apart. A file whose version is in it is a signed
// receipt of another format -- the case the remedy below speaks to.
const RECEIPT_VERSION_FAMILY = SIGNED_RECEIPT_MIGRATIONS.current.slice(
  0,
  SIGNED_RECEIPT_MIGRATIONS.current.lastIndexOf("/") + 1,
);

// The next step after an unrecognized version. A signed receipt of another
// format is not read, and the run it attests is still verifiable from its
// exchange record.
const OTHER_RECEIPT_FORMAT_REMEDY =
  "A signed receipt of another format is not read: verify that run from " +
  "its exchange record";
const OTHER_VERSION_REMEDY =
  "Check that it is the file you meant, or verify it with the version of " +
  "Alcove that wrote it";

function unrecognizedVersionRemedy(version: unknown): string {
  return typeof version === "string" &&
    !recordedVersionReadable({ version }, SIGNED_RECEIPT_MIGRATIONS) &&
    version.startsWith(RECEIPT_VERSION_FAMILY)
    ? OTHER_RECEIPT_FORMAT_REMEDY
    : OTHER_VERSION_REMEDY;
}

function recordedVersionValue(raw: unknown): unknown {
  return raw !== null && typeof raw === "object"
    ? (raw as Record<string, unknown>)["version"]
    : undefined;
}

function recognizedVersions(migrations: FormatMigrations<string>): string {
  return readableFormatVersions(migrations).join(" or ");
}

/** The refusal of a file whose version this build does not read. The version
 * is the file's own text and can be of any length, so it stands on a cause
 * link of its own, where the display cap cuts it and nothing else. */
function unrecognizedVersionError(
  raw: unknown,
  pathValue: string,
  kind: string,
  recognized: string,
): UsageError {
  const version = recordedVersionValue(raw);
  const message = messageWithOperatorText`${kind} file ${operatorSuppliedText(
    pathValue,
  )} has an unrecognized version; this build recognizes ${recognized}. ${unrecognizedVersionRemedy(
    version,
  )}`;
  const cause = new Error(
    typeof version === "string"
      ? `the version the file states: ${version}`
      : "the file states no version",
  );
  return keepOperatorSuppliedText(
    new UsageError(message.text, { cause }),
    message,
  );
}

// Reject an unrecognized version with a specific message BEFORE the schema
// parse -- so a future-format or hand-edited file is not mis-reported as a generic
// shape error. The version literal is also enforced by the schema; this only makes
// the failure clear. An earlier version the format's migrations read passes.
function assertRecognizedVersion(
  raw: unknown,
  migrations: FormatMigrations<string>,
  pathValue: string,
  kind: string,
): void {
  if (!recordedVersionReadable(raw, migrations))
    throw unrecognizedVersionError(
      raw,
      pathValue,
      kind,
      recognizedVersions(migrations),
    );
}

// parseSensitiveJson bounds the nesting and the number of members of each
// object and array before the parse, not the size of the file, and reports
// path-only on a syntax error (so no source bytes leak).
function readJsonFile(pathValue: string, kind: string): unknown {
  return parseSensitiveJson(
    readTextFile(pathValue, kind),
    messageWithOperatorText`${kind} file ${operatorSuppliedText(pathValue)}`,
  );
}

function parseRecord(raw: unknown, pathValue: string): ReadExchangeRecord {
  try {
    return parseExchangeRecord(raw);
  } catch (err) {
    const message = messageWithOperatorText`record file ${operatorSuppliedText(
      pathValue,
    )} is not a valid exchange record: ${firstIssue(err)}`;
    throw operatorUsageError(message);
  }
}

function parseSignedRecord(
  raw: unknown,
  pathValue: string,
): ReadDualSignedRecord {
  try {
    // The schema bounds every partner-controlled field (identity text, and each
    // base64url certificate/signature value), so an oversized hostile bundle is
    // refused here rather than at the first signature check. Carried partner
    // terms this build cannot read are set aside, not refused, and the result
    // says so.
    return readDualSignedRecord(raw);
  } catch (err) {
    const message = messageWithOperatorText`signed-record file ${operatorSuppliedText(
      pathValue,
    )} is not a valid signed receipt: ${firstIssue(err)}`;
    throw operatorUsageError(message);
  }
}

/** @internal exported for testing */
export function readExchangeRecordFile(pathValue: string): ReadExchangeRecord {
  const raw = readJsonFile(pathValue, "record");
  assertRecognizedVersion(raw, EXCHANGE_RECORD_MIGRATIONS, pathValue, "record");
  return parseRecord(raw, pathValue);
}

/** @internal exported for testing */
export function readSignedRecordFile(pathValue: string): ReadDualSignedRecord {
  const raw = readJsonFile(pathValue, "signed-record");
  assertRecognizedVersion(
    raw,
    SIGNED_RECEIPT_MIGRATIONS,
    pathValue,
    "signed-record",
  );
  return parseSignedRecord(raw, pathValue);
}

/** The artifact named by the positional, which accepts either of the two files an
 * exchange produces. @internal exported for testing */
export type VerifiableArtifact =
  | { kind: "record"; record: ReadExchangeRecord }
  | { kind: "signed"; signed: ReadDualSignedRecord };

/**
 * Read the positional artifact, dispatching on its format `version`: the
 * self-attested exchange record, or the signed receipt an auditor may hold on
 * its own. Any other version is refused with both recognized values named, rather
 * than parsed as whichever shape it happens to fit. @internal exported for testing
 */
export function readVerifiableArtifact(pathValue: string): VerifiableArtifact {
  const raw = readJsonFile(pathValue, "record");
  if (recordedVersionReadable(raw, EXCHANGE_RECORD_MIGRATIONS))
    return { kind: "record", record: parseRecord(raw, pathValue) };
  if (recordedVersionReadable(raw, SIGNED_RECEIPT_MIGRATIONS))
    return { kind: "signed", signed: parseSignedRecord(raw, pathValue) };
  throw unrecognizedVersionError(
    raw,
    pathValue,
    "record",
    `${recognizedVersions(EXCHANGE_RECORD_MIGRATIONS)} (an exchange record) ` +
      `and ${recognizedVersions(SIGNED_RECEIPT_MIGRATIONS)} (a signed receipt)`,
  );
}

/** @internal exported for testing */
export function readVerificationKeysFile(pathValue: string): VerificationKeys {
  const raw = readJsonFile(pathValue, "verification-keys");
  assertRecognizedVersion(
    raw,
    EXCHANGE_KEYS_MIGRATIONS,
    pathValue,
    "verification-keys",
  );
  try {
    return parseVerificationKeys(raw);
  } catch (err) {
    const message = messageWithOperatorText`verification-keys file ${operatorSuppliedText(
      pathValue,
    )} is not valid: ${firstIssue(err)}`;
    throw operatorUsageError(message);
  }
}

// --- Report formatting -------------------------------------------------------

const COMMITMENT_WORD: Record<CommitmentStatus, string> = {
  verified: "opened and matches",
  mismatch: "DOES NOT MATCH",
  "not-supplied":
    "not opened (pass the input and result files after the record to open it)",
  unopenable:
    "cannot be opened (the keys file holds no salt for it, which usually " +
    "means it is not this record's keys file; it shows no problem with the " +
    "record)",
};

// The recorded result size is the matched-pairs table's entry count and no
// commitment covers it, so the verdict recounts the opened table rather than
// opening anything. A mismatch is stated without the altered-or-wrong-file
// hedge the commitment lines include: a result that did not belong to this
// exchange fails the table's own line above and never reaches this one.
const RESULT_SIZE_WORD: Record<ResultSizeStatus, string> = {
  verified: "matches the matched-pairs table it counts",
  mismatch:
    "DOES NOT MATCH the matched-pairs table it counts, which opened and " +
    "holds a different number of pairs; the recorded figure is what " +
    "disagrees, not the data",
  "not-supplied":
    "not checked (re-supply the result file so its matched pairs can be " +
    "recounted)",
  unopenable:
    "not checked (no matched pairs to recount: where the record commits to a " +
    "table that did not open, the matched-pairs line above names the cause; a " +
    "table that opened but is not shaped as a pairing has no count to " +
    "recount; a count-only exchange records no such table at all)",
};

// A run that ended early wrote no result file, so neither line asks for one.
const ENDED_EARLY_COMMITMENT_WORD =
  "not opened (this run has no result file to open it with)";
const ENDED_EARLY_RESULT_SIZE_WORD =
  "not checked (this run has no result file to recount it from)";

/**
 * What this run supplied, so a "not checked" line names an input that is still
 * missing rather than one already on the command line, and the note explaining a
 * config that defines no terms sits next to the line it explains.
 * @internal exported for testing
 */
export interface SuppliedVerificationInputs {
  /** The `--config-file` path, when one was named. */
  configFile?: string;
  /** Whether this party's terms were in hand: defined by that config, or
   * stated by the exchange record or the agreed-terms file. */
  localTerms: boolean;
  /** Whether the partner's terms were in hand: carried by the signed
   * receipt, or stated by the exchange record or the agreed-terms file. */
  partnerTerms: boolean;
  /** Whether the signed receipt carried partner terms this version could not
   * read and set aside, so that "not checked" names the cause. */
  carriedTermsSetAside?: boolean;
  /** Whether the signed receipt holds a copy of one party's terms that this
   * version read. */
  receiptHoldsTerms?: boolean;
  /** Whether the signed receipt's copy of the terms is this party's own half,
   * as in the partner's copy of the receipt. */
  receiptStatesLocalTerms?: boolean;
  /** The path this command reads the agreed-terms file from, for a version 1
   * record; absent for a record that states the terms itself. */
  agreedTermsFile?: string;
  /** Whether the exchange record states the agreed terms itself. */
  recordHoldsTerms?: boolean;
  /** The halves of the exchange record's own terms this version could not
   * read, where there are any: its hash then waits on the other sources of
   * those halves, and no agreed-terms file is read for it. */
  recordTermsSetAside?: readonly AgreedTermsHalf[];
  /** Whether this section includes the note explaining a config that defines no
   * `linkage_terms`. A run reporting both artifacts prints it once, under the
   * first agreed-terms line it explains. Defaults to including it. */
  noteConfigTerms?: boolean;
  /**
   * Whether the sources this run supplied name fewer than two parties -- the
   * second reason the identity check goes unperformed, since
   * `linkage_terms.identity` is optional.
   */
  unnamedParty?: boolean;
}

const NOTHING_SUPPLIED: SuppliedVerificationInputs = {
  localTerms: false,
  partnerTerms: false,
};

// The flag this party's half of the agreed terms is asked for with. A config
// that was named but defines no linkage_terms is not re-named as
// `--config-file` -- the operator passed one; what is missing is terms in it.
function localTermsFlag(supplied: SuppliedVerificationInputs): string {
  return supplied.configFile === undefined
    ? "--config-file"
    : "a --config-file that defines linkage_terms";
}

// The agreed-terms hash is reported as not checked only when a party's terms are
// missing, so there is always an input to name. An empty remediation would send
// the operator nowhere, so it is refused rather than rendered.
function refuseCompleteTerms(supplied: SuppliedVerificationInputs): void {
  if (supplied.localTerms && supplied.partnerTerms)
    throw new InternalConsistencyError(
      "the agreed-terms hash is reported as not checked while both parties' " +
        "terms were supplied",
    );
}

// What supplies the terms a record's hash is still waiting on: the agreed-terms
// file at the path this command reads it from, or the flags for the halves not
// in hand. Only a version 1 record waits: a later one states them. A signed
// receipt in hand without the partner's terms leaves the file as the one
// source.
function recordTermsRemediation(
  supplied: SuppliedVerificationInputs,
  signedRecordSupplied: boolean,
): string {
  refuseCompleteTerms(supplied);
  const place =
    supplied.agreedTermsFile === undefined
      ? "beside the record"
      : `as ${shownPath(supplied.agreedTermsFile)}`;
  const file = `save either party's agreed-terms file ${place}`;
  if (supplied.receiptStatesLocalTerms === true)
    return `${file}, or pass your own copy of the signed receipt with --signed-record`;
  if (signedRecordSupplied && !supplied.partnerTerms) return file;
  const yourTerms = supplied.localTerms
    ? ""
    : ` and your terms with ${localTermsFlag(supplied)}`;
  if (supplied.partnerTerms)
    return (
      `${file}, or pass your own copy of the signed receipt with ` +
      `--signed-record${yourTerms}`
    );
  return (
    `${file}, or, if the exchange signed a receipt, pass your own copy of ` +
    `it with --signed-record${yourTerms}`
  );
}

function setAsideTermsRemediation(
  supplied: SuppliedVerificationInputs,
  signedRecordSupplied: boolean,
): string {
  refuseCompleteTerms(supplied);
  const remedy = setAsideTermsRemedy(supplied, signedRecordSupplied);
  return (
    "this version cannot read all the terms in the exchange record" +
    (remedy === undefined ? "" : `; ${remedy}`)
  );
}

// What can still supply the halves an exchange record states and this version
// cannot read. A signed receipt in hand that supplied no partner's half leaves
// nothing to name, unless it is the partner's copy.
function setAsideTermsRemedy(
  supplied: SuppliedVerificationInputs,
  signedRecordSupplied: boolean,
): string | undefined {
  const yourTerms = `pass your terms with ${localTermsFlag(supplied)}`;
  if (supplied.partnerTerms) {
    if (supplied.receiptHoldsTerms !== true) return yourTerms;
    // Which party's terms the receipt holds depends on whose copy it is, and
    // with neither half read no other source gives the other party's.
    return supplied.recordTermsSetAside?.length === 1
      ? `${yourTerms}, or, if the signed receipt is your partner's copy, ` +
          "pass your own copy instead"
      : `${yourTerms} and your own copy of the signed receipt with ` +
          "--signed-record";
  }
  if (supplied.receiptStatesLocalTerms === true)
    return "pass your own copy of the signed receipt with --signed-record";
  if (signedRecordSupplied) return undefined;
  return supplied.localTerms
    ? "if the exchange signed a receipt, pass your own copy of it with " +
        "--signed-record"
    : `if the exchange signed a receipt, ${yourTerms} and your own copy of ` +
        "the receipt with --signed-record";
}

// What supplies the terms a signed receipt verified alone is still waiting on.
// The exchange record holds the hash outright; this party's configuration
// serves only beside this party's own copy of the receipt, and without the
// configuration nothing says whose copy is in hand.
function receiptTermsRemediation(supplied: SuppliedVerificationInputs): string {
  refuseCompleteTerms(supplied);
  if (supplied.receiptStatesLocalTerms === true)
    return "pass the exchange record, or your own copy of the signed receipt";
  return supplied.partnerTerms
    ? `pass the exchange record, or your terms with ` +
        `${localTermsFlag(supplied)} beside your own copy of the signed receipt`
    : "pass the exchange record";
}

// Why a receipt that holds a copy of terms supplied no partner's half: the copy
// was unreadable, or it states this party's terms. Stated only where the
// partner's terms are still missing, since the agreed-terms file takes the
// copy's place.
function receiptTermsCause(supplied: SuppliedVerificationInputs): string {
  if (supplied.partnerTerms) return "";
  if (supplied.receiptStatesLocalTerms === true)
    return "the signed receipt holds your terms, not your partner's; ";
  return supplied.carriedTermsSetAside === true
    ? "the copy of one party's terms in the signed receipt could not be " +
        "read, so it was not used; "
    : "";
}

function termsWord(
  status: TermsHashStatus,
  supplied: SuppliedVerificationInputs,
  signedRecordSupplied: boolean,
): string {
  if (status === "verified") return "re-derives and matches";
  if (status === "mismatch") return "DOES NOT MATCH";
  const remediation =
    supplied.recordTermsSetAside === undefined
      ? recordTermsRemediation(supplied, signedRecordSupplied)
      : setAsideTermsRemediation(supplied, signedRecordSupplied);
  return `not checked (${receiptTermsCause(supplied)}${remediation})`;
}

// The note a config defining no linkage_terms earns: it names a path the
// operator supplied, so this sink renders that path as they typed it.
function configTermsNote(
  supplied: SuppliedVerificationInputs,
): string | undefined {
  if (supplied.configFile === undefined || supplied.localTerms)
    return undefined;
  if (supplied.noteConfigTerms === false) return undefined;
  const configFile = shownPath(supplied.configFile);
  return (
    `  note: config file ${configFile} defines no linkage_terms, ` +
    "so it supplied no terms for this check"
  );
}

/** The exit code a verdict reports: 0 only when everything was checked. */
function verdictExitCode(
  verdict: "verified" | "incomplete" | "failed",
): number {
  switch (verdict) {
    case "failed":
      return RECEIPT_VERIFICATION_FAILED_EXIT_CODE;
    case "incomplete":
      return RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE;
    case "verified":
      return 0;
  }
}

/** The line naming a half the exchange record, or the agreed-terms file beside
 * a version 1 record, states differently from the source the terms hash was
 * checked with. */
function agreedTermsDifferenceLine(
  difference: AgreedTermsDifference,
  agreedTermsFile: string | undefined,
): string {
  const copy =
    agreedTermsFile === undefined
      ? "exchange record"
      : `agreed-terms file ${shownPath(agreedTermsFile)}`;
  return difference.source === "receipt"
    ? `  ${copy}: its copy of one party's terms DOES NOT MATCH the copy in ` +
        "the signed receipt"
    : `  ${copy}: its copy of your terms DOES NOT MATCH the terms in ` +
        "--config-file";
}

/** The headline of a failure that re-supplied files from another run of the
 * exchange explain ({@link resuppliedFilesAreFromAnotherRun}). */
export const RESULT_FROM_ANOTHER_RUN_HEADLINE =
  "VERIFICATION FAILED: the result file is not from this exchange record's " +
  "run. Most often, a later run overwrote it. The agreed terms match the " +
  "record; only the checks against your input and result files failed. " +
  "Supply the input and result files from this record's run; if these are " +
  "them, the record was altered. An exchange given an output folder writes " +
  "each run's result there as alcove-results-<time>.csv, under the same " +
  "timestamp as its record.";

/** The headline where files were supplied for a run the record says ended
 * early: such a run wrote no result file, so the one supplied is from another
 * run or the record was altered. */
const ENDED_EARLY_FILES_HEADLINE =
  "VERIFICATION FAILED: the exchange record says its run ended early, so it " +
  "has no result file. Either the result file is from another run, or the " +
  "record was altered. The agreed terms match the record; only the checks " +
  "against your input and result files failed. If the result file is from " +
  "another run, check the record again without those files.";

/** The headline where the record contradicts itself
 * ({@link recordTermsContradictions}). */
const RECORD_CONTRADICTS_ITSELF_HEADLINE =
  "VERIFICATION FAILED: the exchange record contradicts itself, so it was " +
  "altered. This check cannot tell which part of it was changed.";

/** Render the unsigned record's verification report to output lines and an exit
 * code (0 only when the verdict is verified). `signatureFailed` marks a run
 * whose signed receipt failed a signature check: that failure governs, so
 * the headline blaming a later run's files is withheld.
 * @internal exported for testing */
export function formatVerificationReport(
  report: RecordVerificationReport,
  warnings: Displayable[],
  signedRecordSupplied = false,
  supplied: SuppliedVerificationInputs = NOTHING_SUPPLIED,
  signatureFailed = false,
): { lines: string[]; exitCode: number } {
  const lines: string[] = [];
  if (report.outcome === "failed")
    lines.push(
      recordAlterationIsTheOnlyExplanation(report)
        ? "VERIFICATION FAILED: the result size the exchange record states " +
            "disagrees with the matched pairs the record itself commits to, " +
            "so the record was altered. The files you supplied check out."
        : !signatureFailed && resuppliedFilesAreFromAnotherRun(report)
          ? report.endedEarly === true
            ? ENDED_EARLY_FILES_HEADLINE
            : RESULT_FROM_ANOTHER_RUN_HEADLINE
          : recordTermsDoNotGiveItsHash(
                supplied.recordHoldsTerms === true,
                report,
              )
            ? "VERIFICATION FAILED: the terms the exchange record holds do " +
              "not give the agreed-terms hash it states, so the record was " +
              "altered."
            : report.recordTermsContradictions !== undefined
              ? RECORD_CONTRADICTS_ITSELF_HEADLINE
              : "VERIFICATION FAILED: a check below did not match. Either the " +
                "exchange record was altered, or one of the files it was " +
                "checked with is not from this exchange; this check cannot " +
                "tell which.",
    );
  else if (report.outcome === "incomplete")
    lines.push(
      "INCOMPLETE: no check failed, but some could not run, so the exchange " +
        "record is not fully verified. The lines below say what is missing.",
    );
  else lines.push("VERIFIED: every check below passed.");

  for (const sentence of recordedRunSentences(report))
    lines.push(`  how the exchange ended: ${sentence}`);
  for (const [name, status] of Object.entries(report.commitments) as Array<
    [string, CommitmentStatus]
  >)
    lines.push(
      `  commitment ${name}: ${
        report.endedEarly === true && status === "not-supplied"
          ? ENDED_EARLY_COMMITMENT_WORD
          : COMMITMENT_WORD[status]
      }`,
    );
  // Omitted when the record has no result size: only a both-output exchange
  // records one, and a line reporting the absence would be treated as a gap.
  if (report.resultSize !== undefined)
    lines.push(
      `  result size: ${
        report.endedEarly === true && report.resultSize === "not-supplied"
          ? ENDED_EARLY_RESULT_SIZE_WORD
          : RESULT_SIZE_WORD[report.resultSize]
      }`,
    );
  lines.push(
    `  agreed-terms hash: ${termsWord(report.termsHash, supplied, signedRecordSupplied)}`,
  );
  // Directly under the line it explains: a config supplying no terms is why that
  // line reads "not checked", and the two are unreadable apart.
  const configNote = configTermsNote(supplied);
  if (configNote !== undefined) lines.push(configNote);
  const setAside = recordTermsSetAsideSentence(report.recordTermsSetAside);
  if (setAside !== undefined)
    lines.push(`  terms in the exchange record: not checked. ${setAside}`);
  for (const difference of report.agreedTermsDifferences ?? [])
    lines.push(agreedTermsDifferenceLine(difference, supplied.agreedTermsFile));
  // Each explanation was escaped and cut value by value where it was composed.
  for (const { subject, explanation } of report.recordTermsContradictions ?? [])
    lines.push(`  ${subject}: DOES NOT MATCH. ${explanation}`);
  // Each note crossed the display boundary where it was composed, escaping the
  // one column name it draws from the supplied files and leaving its own
  // sentence whole; re-sanitizing here would cut the sentence at the per-value
  // cap and double every backslash the escaped column name holds.
  for (const warning of warnings) lines.push(`  note: ${warning}`);
  // The record is self-attested, so this section says nothing about the partner.
  // Name where the evidence against the partner is, or was not supplied.
  lines.push(
    signedRecordSupplied
      ? "  partner signatures: checked below, against the signed receipt."
      : "  partner signatures: not checked. Only this party wrote the exchange " +
          "record, so it shows nothing about your partner. Pass the exchange's " +
          "signed receipt (alcove-receipt-*.json) with --signed-record to " +
          "check them.",
  );
  return { lines, exitCode: verdictExitCode(report.outcome) };
}

const CERTIFICATE_BINDING_WORD: Record<CertificateBindingStatus, string> = {
  verified: "self-signature verifies (this identity is bound to this key)",
  failed:
    "SELF-SIGNATURE DOES NOT VERIFY (the certificate does not bind this " +
    "identity to this key)",
  "ml-dsa-87-not-checked":
    "ECDSA self-signature verifies; the ML-DSA-87 self-signature was not " +
    "checked (this run cannot verify ML-DSA-87)",
};
const RECEIPT_SIGNATURE_WORD: Record<ReceiptSignatureStatus, string> = {
  verified: "verifies over this receipt's content, bound to this party",
  failed: "DOES NOT VERIFY",
  "ml-dsa-87-not-checked":
    "the ECDSA signature verifies over this receipt's content, bound to this " +
    "party; the ML-DSA-87 signature was not checked (this run cannot verify " +
    "ML-DSA-87)",
};
const SIGNATURE_ALGORITHMS_WORD: Record<SignatureAlgorithms, string> = {
  "ecdsa-p256": "ECDSA P-256 alone",
  "ecdsa-p256-and-ml-dsa-87": "ECDSA P-256 and ML-DSA-87",
};
const ANCHORED_CERTIFICATE_WORD: Record<AnchoredCertificateStatus, string> = {
  "partner-pin": "matches a fingerprint you supplied",
  "local-identity": "is your own signing key's certificate",
};

// What an unanchored certificate says, one clause per finding the verdict
// states. Which of them a run supports is the library's decision: a check that
// did not run, or one that ran and matched this very certificate, is not
// narrated here as a check this certificate failed.
const UNANCHORED_CLAUSE_WORD: Record<UnanchoredCertificateClause, string> = {
  "no-pinned-value-matches": "no fingerprint you supplied matches it",
  "not-your-own-certificate": "it is not your own certificate",
};

function unanchoredCertificateWord(
  clauses: readonly UnanchoredCertificateClause[],
): string {
  const supported =
    clauses.length === 0
      ? ""
      : ` (${clauses
          .map((clause) => UNANCHORED_CLAUSE_WORD[clause])
          .join(", and ")})`;
  return `not anchored - nothing you supplied confirms whose certificate this is${supported}`;
}

// This command's words for each anchoring source, for the sentence
// `anchorsPhrase` assembles them into.
const ANCHOR_SOURCE_PHRASE: Record<AnchoredCertificateStatus, string> = {
  "partner-pin": "a fingerprint you supplied",
  "local-identity": "your own signing key",
};
const ASSERTED_IDENTITY_WORD: Record<AssertedIdentityStatus, string> = {
  verified: "matches an identity expected for this exchange",
  mismatch: "DOES NOT MATCH an identity expected for this exchange",
  "not-checked": "not checked (no expected identities)",
};

function signedTermsWord(
  status: TermsHashStatus,
  supplied: SuppliedVerificationInputs,
): string {
  if (status === "verified") return "matches the terms this exchange agreed on";
  if (status === "mismatch")
    return "DOES NOT MATCH the terms this exchange agreed on";
  return `not checked (${receiptTermsCause(supplied)}${receiptTermsRemediation(supplied)})`;
}

// What pairing this receipt to one run says. The `not-checked` remediation names
// the one invocation that supplies the pairing: the exchange record has to be the
// positional, since --signed-record is refused beside a signed-receipt positional.
const RUN_BINDING_WORD: Record<RunBindingStatus, string> = {
  verified: "this receipt and this exchange record are from the same run",
  mismatch:
    "DOES NOT MATCH: the receipt and the exchange record hold different run " +
    "identifiers, so they are from different runs",
  unpaired:
    "the exchange record holds no run identifier, so its run produced no " +
    "signed receipt and this receipt is not from it",
  "not-checked":
    "not checked (name this exchange's record as <record> and pass this " +
    "file with --signed-record). Without the record, this receipt could be " +
    "from any run of this partnership under these terms",
};

// Why the identity check went unperformed where the sources ARE in hand: the pair
// it needs is two names, and `linkage_terms.identity` is optional. Stated as the
// state of this exchange rather than as an input to pass, because there is none --
// a party that ran unnamed cannot be named after the fact, and the certificate
// beside it is checked by everything else in this section regardless.
const UNNAMED_PARTY_IDENTITIES =
  "not checked (this exchange names fewer than two parties: a certificate is " +
  "checked against the name its holder used in the agreed terms, and an " +
  "unnamed party gives it none)";

function assertedIdentityWord(
  status: AssertedIdentityStatus,
  supplied: SuppliedVerificationInputs,
): string {
  if (status !== "not-checked") return ASSERTED_IDENTITY_WORD[status];
  if (supplied.unnamedParty === true) return UNNAMED_PARTY_IDENTITIES;
  return (
    "not checked (no expected identities; " +
    `${receiptTermsRemediation(supplied)})`
  );
}

function signedPartyLines(
  party: SignedReceiptVerdictParty,
  supplied: SuppliedVerificationInputs,
): string[] {
  const anchor = party.certificateAnchor;
  const anchorWord =
    anchor.status === "unanchored"
      ? unanchoredCertificateWord(anchor.unanchoredClauses)
      : ANCHORED_CERTIFICATE_WORD[anchor.status];
  // A certificate whose canonical bytes cannot be produced has no fingerprint to
  // print, so the line says so rather than leaving a blank where one belongs.
  const fingerprintWord =
    party.fingerprint === null
      ? "certificate fingerprint could not be computed"
      : `certificate fingerprint ${party.fingerprint}`;
  return [
    // The identity is free text the certificate's holder chose, so it is escaped
    // at this display sink; the fingerprint beside it is recomputed by the
    // verifier rather than held by the record.
    `  ${party.role}: ${sanitizeForDisplay(party.identity)}`,
    `    ${fingerprintWord}: ${anchorWord}`,
    `    signs with: ${SIGNATURE_ALGORITHMS_WORD[party.signatureAlgorithms]}`,
    `    certificate identity binding: ` +
      CERTIFICATE_BINDING_WORD[party.certificateBinding.status],
    `    receipt signature: ${RECEIPT_SIGNATURE_WORD[party.signature.status]}`,
    `    asserted identity: ` +
      assertedIdentityWord(party.assertedIdentity.status, supplied),
  ];
}

// What to do about a certificate nothing outside the receipt vouches for, and what
// a supplied anchor that reached neither certificate means, in this command's
// vocabulary. Which of them a run has earned, and in what order, is the verdict's
// decision.
function guidanceLine(guidance: SignedReceiptVerdictGuidance): string {
  switch (guidance.kind) {
    case "pinned-fingerprint-unmatched":
      return (
        "  a fingerprint you supplied matches NEITHER certificate in this " +
        "signed receipt, so this receipt is not from that party, or that " +
        "party signed it with an earlier key. To check it against an earlier " +
        "key, pass that key's fingerprint with --partner-fingerprint, from " +
        "your own notes or from that party, not from this receipt."
      );
    case "named-local-identity-unmatched":
      return (
        "  the signing key you named matches NEITHER certificate in this " +
        "signed receipt, so it is not a receipt you signed with that key. " +
        "If you signed it with an earlier key, leave out --identity-file and " +
        "pass that key's fingerprint, from your own notes, and your " +
        "partner's, each with --partner-fingerprint."
      );
    case "resolved-local-identity-unmatched":
      return (
        "  note: your own signing key matches neither certificate in " +
        `this signed receipt, so it anchors neither. ${OWN_IDENTITY_UNMATCHED_SENTENCE}. ` +
        "To check a receipt you signed with an earlier key, pass that key's " +
        "fingerprint, from your own notes, and your partner's, each with " +
        "--partner-fingerprint."
      );
    case "no-certificate-anchored":
      return (
        "  nothing you supplied confirms whose certificates these are. Pass " +
        "your partner's fingerprint with --partner-fingerprint, or a " +
        "--config-file that sets signing.partner_fingerprint."
      );
    case "certificate-unanchored":
      return (
        `  to confirm who holds the ${guidance.role}'s certificate, pass that ` +
        "party's fingerprint with --partner-fingerprint (repeatable), or name " +
        "your own signing key with --identity-file if that certificate " +
        "is yours. A fingerprint read from this receipt confirms nothing. " +
        "Until then the verdict stays short of VERIFIED."
      );
    case "ml-dsa-87-not-checked":
      return (
        "  this run cannot verify ML-DSA-87, so the ML-DSA-87 signatures were " +
        "not checked. To check them, verify the receipt where ML-DSA-87 is " +
        "verified: with alcove record verify from the standard Alcove " +
        "image, not the -fips one, or in the web app in Chromium."
      );
  }
}

/** Render the signed receipt's verification report to output lines and an exit
 * code (0 only when the verdict is verified). @internal exported for testing */
export function formatSignedRecordReport(
  report: DualSignedRecordVerificationReport,
  supplied: SuppliedVerificationInputs = NOTHING_SUPPLIED,
): { lines: string[]; exitCode: number } {
  const verdict = decideSignedReceiptVerdict(report);
  const headline = verdict.headline;
  const lines: string[] = [];
  if (headline.tone === "failed")
    lines.push(
      "SIGNED RECEIPT VERIFICATION FAILED: a check below did not match. " +
        "Either the signed receipt was altered, or it is not from the " +
        "exchange or the partner you are checking it against.",
    );
  else if (headline.tone === "incomplete")
    // The receipt holds two certificates and a verdict speaks for both, so the
    // headline names the certificate nothing outside the receipt confirms
    // rather than speaking past it.
    lines.push(
      "SIGNED RECEIPT INCOMPLETE: no check failed, but some could not run, " +
        "so the signed receipt is not fully verified." +
        headline.unanchoredRoles
          .map(
            (role) =>
              ` Nothing you supplied confirms who holds the ${role}'s certificate.`,
          )
          .join(""),
    );
  else
    lines.push(
      "SIGNED RECEIPT VERIFIED: every check below passed. Both signatures " +
        "verify, and something outside the receipt anchors each certificate: " +
        `${anchorsPhrase(headline.anchoredSlots, ANCHOR_SOURCE_PHRASE)}.`,
    );

  for (const party of verdict.parties)
    lines.push(...signedPartyLines(party, supplied));
  lines.push(
    `  agreed-terms hash: ${signedTermsWord(verdict.termsHash.status, supplied)}`,
  );
  const configNote = configTermsNote(supplied);
  if (configNote !== undefined) lines.push(configNote);
  lines.push(
    `  receipt-record pairing: ${RUN_BINDING_WORD[verdict.runBinding.status]}.`,
  );
  // Where to look when the record in hand contradicts the pairing: the two
  // artifacts of one exchange are written together, so the likely cause is two
  // files from different runs rather than an altered artifact.
  if (verdict.runBinding.pairByStamp)
    lines.push(
      "  note: an exchange writes its record and its receipt together, under one " +
        "timestamp by default (alcove-record-<time>.json and " +
        "alcove-receipt-<time>.json), so pair them by that timestamp.",
    );
  // The binder is never RECOMPUTED: deriving it needs the exchange's session key,
  // which only the two parties ever held and neither retains. What an offline
  // verifier can check is the pairing line above -- that the binder is the value
  // the run's own record holds. A binder substituted into both artifacts is
  // detectable only during the live exchange, where each party derives it
  // independently.
  lines.push(
    `  run identifier ${sanitizeForDisplay(verdict.binder)}: both signatures ` +
      "cover it. It cannot be recomputed here, because that needs the " +
      "exchange's session key, which only the two parties held.",
  );
  lines.push(...verdict.guidance.map(guidanceLine));
  return { lines, exitCode: verdictExitCode(headline.tone) };
}

// --- Handler -----------------------------------------------------------------

/**
 * What the config named by `--config-file` supplies this verification, read
 * and parsed once: this party's linkage terms and the `csv_delimiter` its
 * files were read and written by, and the `signing` block.
 * @internal exported for testing
 */
export interface VerificationConfig {
  /**
   * The linkage source, absent where the config defines no `linkage_terms`:
   * such a config is accepted rather than refused, since the signing block
   * alone serves a signed receipt.
   */
  source: ConfigLinkageSource | undefined;
  signing: ConfigSigningBlock;
}

/**
 * Read the config `--config-file` names. A path that does not exist is a usage
 * error, so a typo'd `--config-file` does not silently verify unanchored (this
 * command never auto-loads a config).
 * @internal exported for testing
 */
export function readVerificationConfig(
  configFile: string | undefined,
): VerificationConfig | undefined {
  if (configFile === undefined) return undefined;
  const target = expandTilde(configFile);
  const raw = readConfigDocument(target, { whenMissing: "absent" });
  if (raw === undefined) {
    const message = messageWithOperatorText`config file ${operatorSuppliedText(
      configFile,
    )} does not exist`;
    throw operatorUsageError(message);
  }
  // Refuses a document that is not a mapping, so `raw` is one below.
  const terms = configLinkageSourceFrom(raw, target);
  const written = (raw as Record<string, unknown>)["signing"];
  const signing: unknown = written === undefined ? {} : written;
  return {
    source: terms.status === "loaded" ? terms.source : undefined,
    signing: { configFile, fields: signing },
  };
}

/** What the command says when this party's payload send set cannot be
 * stated, so the agreed-terms hash is recomputed without it. */
export const SEND_SET_UNKNOWN_WARNING =
  "the configuration leaves payload.send unset and has no metadata block, so " +
  "the payload columns this party stated at the exchange are not known here " +
  "and the agreed-terms hash will not match; pass the exchange's input and " +
  "result files after the record, or add the metadata block the exchange " +
  "ran with";

/**
 * This party's terms as its run stated them at the terms exchange, which the
 * agreed-terms hash covers: an unset `payload.send` stands for the columns the
 * configuration's metadata discloses, or, with no metadata block, the columns
 * the run inferred from the input header. With neither, the terms are used as
 * written and the command says the hash cannot match.
 */
function localTermsAsTheRunStatedThem(
  source: ConfigLinkageSource,
  inputMeta:
    | { fields?: Array<string>; sanitizedColumnPositions: Array<number> }
    | undefined,
  log: { warn: (message: string) => void },
): LinkageTerms {
  const stated = termsAsTheRunStatedThem(source.linkageTerms, {
    ...(source.metadata !== undefined ? { metadata: source.metadata } : {}),
    ...(inputMeta !== undefined
      ? {
          inputHeader: {
            columns: inputMeta.fields ?? [],
            sanitizedColumnPositions: inputMeta.sanitizedColumnPositions,
          },
        }
      : {}),
  });
  if (stated.sendSetUnknown) log.warn(SEND_SET_UNKNOWN_WARNING);
  return stated.terms;
}

/**
 * The agreed-terms file an earlier version wrote beside a version 1 record,
 * read when present. The operator did not name it on this command line, so an
 * absent file is no source at all, and an unreadable or invalid one is reported
 * and left out rather than refused: the terms hash then waits on the other
 * sources of the same terms.
 */
function agreedTermsBesideRecord(
  recordPath: string,
  log: { warn: (message: string) => void },
): AgreedTerms | undefined {
  const termsPath = agreedTermsPathFor(recordPath);
  const termsFileDisplay = shownPath(termsPath);
  let text: string;
  let fd: number | undefined;
  try {
    fd = fs.openSync(expandTilde(termsPath), "r");
    if (!fs.fstatSync(fd).isFile()) {
      log.warn(
        `the agreed-terms file ${termsFileDisplay} is not a regular file, ` +
          `so it is not read and supplies no terms`,
      );
      return undefined;
    }
    const buffer = Buffer.allocUnsafe(MAX_AGREED_TERMS_FILE_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = fs.readSync(
        fd,
        buffer,
        length,
        buffer.length - length,
        null,
      );
      if (read === 0) break;
      length += read;
    }
    if (length > MAX_AGREED_TERMS_FILE_BYTES) {
      log.warn(
        `the agreed-terms file ${termsFileDisplay} is larger than ` +
          `${MAX_AGREED_TERMS_FILE_BYTES} bytes, so it is not read and ` +
          `supplies no terms`,
      );
      return undefined;
    }
    text = buffer.toString("utf8", 0, length);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    log.warn(
      `the agreed-terms file ${termsFileDisplay} could not be read, so it ` +
        `supplies no terms: ${sanitizeErrorForDisplay(err)}`,
    );
    return undefined;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  try {
    return parseAgreedTerms(
      parseSensitiveJson(
        text,
        messageWithOperatorText`agreed-terms file ${operatorSuppliedText(termsPath)}`,
      ),
    );
  } catch (err) {
    log.warn(
      `the agreed-terms file ${termsFileDisplay} is not valid, so it ` +
        `supplies no terms: ${sanitizeForDisplay(firstIssue(err))}`,
    );
    return undefined;
  }
}

/** Says that a file at the agreed-terms path of a record that states the terms
 * itself is not read, also where this version cannot read them all. */
function noteUnreadTermsFile(
  recordPath: string,
  termsRead: boolean,
  log: { info: (message: string) => void },
): void {
  const termsPath = agreedTermsPathFor(recordPath);
  if (!fs.existsSync(expandTilde(termsPath))) return;
  log.info(
    `the agreed-terms file ${shownPath(termsPath)} was not read: ` +
      (termsRead
        ? "the exchange record holds the agreed terms itself, and they are " +
          "checked from there"
        : "such a file is used only with an exchange record that holds no " +
          "terms, and this one holds terms this version cannot read"),
  );
}

/**
 * The `signing` block of an exchange config, so a party re-verifying its own
 * exchange gets the pin and the identity it already configured, shared by the
 * two fields this command takes from it. It holds the config path as the
 * operator wrote it, for the messages that name it.
 * @internal exported for testing
 */
export interface ConfigSigningBlock {
  configFile: string;
  /** The block as written, any shape: each reader refuses one that is not a
   * mapping. */
  fields: unknown;
}

/** What {@link pinnedFingerprintFrom} states behind the config path. */
const MALFORMED_PARTNER_PIN_REMEDY =
  " has a signing.partner_fingerprint that is not a certificate fingerprint " +
  "(an unpadded base64url SHA-256 digest, 43 characters); copy the whole " +
  "value";

/**
 * `signing.partner_fingerprint` from the config's signing block, refused when
 * malformed as `alcove exchange` refuses it. A string that is not a fingerprint
 * is a usage error naming the config: a pin that cannot be a fingerprint would
 * otherwise be indistinguishable from a partner whose certificate does not
 * match.
 * @internal exported for testing
 */
export function pinnedFingerprintFrom(
  signing: ConfigSigningBlock | undefined,
): string | undefined {
  if (signing === undefined) return undefined;
  return configPartnerFingerprint(signing.configFile, signing.fields, () => {
    const message = messageWithOperatorText`config file ${operatorSuppliedText(
      signing.configFile,
    )}${MALFORMED_PARTNER_PIN_REMEDY}`;
    return operatorUsageError(message);
  });
}

/**
 * `signing.identity_file` from the config's signing block, so the party that ran
 * the exchange anchors its own slot from the same config the exchange used. A
 * non-string value leaves the slot unanchored rather than being refused: unlike
 * the pin, nothing about this run turns on it, and the identity that is found is
 * reported by what it anchors. A block that is not a mapping is refused. A
 * relative path resolves against the config's folder.
 */
function signingIdentityPathFrom(
  signing: ConfigSigningBlock | undefined,
): { identityPath: string; asWritten: string } | undefined {
  if (signing === undefined) return undefined;
  const fields = configSigningFields(signing.configFile, signing.fields);
  const identityFile = fields["identity_file"] ?? fields["identityFile"];
  if (typeof identityFile !== "string") return undefined;
  return {
    identityPath: resolveConfigFilePath(
      signing.configFile,
      "signing.identity_file",
      identityFile,
    ),
    asWritten: identityFile,
  };
}

/**
 * The fingerprints pinned out-of-band for the signed-record check: every
 * `--partner-fingerprint` value, or (when none are given) the config's
 * `signing.partner_fingerprint`. The flag takes precedence and leaves the
 * config value unread, so a third-party verifier without the config can still
 * supply it directly; repeat it to pin both signers. A third value cannot
 * anchor anything (the record holds two certificates) and is refused rather
 * than dropped.
 */
function resolvePinnedFingerprints(
  flagValues: string[],
  signing: ConfigSigningBlock | undefined,
): string[] {
  if (flagValues.length === 0) {
    const configured = pinnedFingerprintFrom(signing);
    return configured === undefined ? [] : [configured];
  }
  if (flagValues.length > 2)
    throw new UsageError(
      "--partner-fingerprint may be given at most twice: a signed receipt " +
        "has two certificates, so a third value has none left to anchor",
    );
  for (const value of flagValues)
    if (!FINGERPRINT_REGEX.test(value))
      throw new UsageError(
        "--partner-fingerprint must be a certificate fingerprint (an unpadded " +
          "base64url SHA-256 digest, 43 characters); copy the whole value",
      );
  return flagValues;
}

/**
 * The certificate fingerprint of the signing identity stored at `identityPath`,
 * as an anchor for the slot holding that certificate. Only the public half of
 * the file is used: the anchor says whose certificate occupies a slot, which
 * the public half states on its own, and what refuses a slot its holder did not
 * sign is the receipt signature there. This command is read-only and signs
 * nothing, so the private key stored beside the certificate is neither imported
 * nor compared against it.
 */
async function identityAnchorAt(
  identityPath: string,
  source: LocalIdentitySource,
  asWritten?: string,
): Promise<LocalIdentityAnchor | undefined> {
  const own = await loadSigningCertificate(identityPath, asWritten);
  if (own === undefined) return undefined;
  return { fingerprint: await computeCertificateFingerprint(own), source };
}

/**
 * This party's own anchor from the identity file `--identity-file` names. The
 * operator pointed this run at that file, so an absent or unreadable one is a
 * usage error, and the anchor it yields asserts the record is one this party
 * signed.
 */
async function namedLocalIdentity(
  identityFileArg: string,
): Promise<LocalIdentityAnchor> {
  const identityPath = resolveNamedFile(expandTilde(identityFileArg));
  const named = await identityAnchorAt(identityPath, "named");
  if (named === undefined) {
    const message = messageWithOperatorText`signing key file ${namedIdentityFile(
      identityFileArg,
      identityPath,
    )} does not exist`;
    throw operatorUsageError(message);
  }
  return named;
}

/**
 * This party's own anchor from the config's `signing.identity_file` -- a file
 * the operator did not name on THIS command line. Such a file belongs to another
 * exchange or another partner as easily as to this one, so an unreadable or
 * absent one degrades to a logged warning and leaves the slot unanchored, where
 * the same file named with `--identity-file` would be a usage error.
 * `asWritten` is the path as the configuration writes it.
 */
async function foundLocalIdentity(
  identityPath: string,
  asWritten: string,
  log: { warn: (message: string) => void },
): Promise<LocalIdentityAnchor | undefined> {
  const target = resolveNamedFile(expandTilde(identityPath));
  let resolved: LocalIdentityAnchor | undefined;
  try {
    resolved = await identityAnchorAt(target, "resolved", asWritten);
  } catch (err) {
    // The error names the path, as written and as tried.
    log.warn(
      withCommandsToCopyBeneath(
        "the configuration's signing key could not be read, so it " +
          `anchors no certificate in this record: ${sanitizeErrorForDisplay(err)}`,
        err,
      ),
    );
    return undefined;
  }
  if (resolved === undefined) {
    // The path is the operator's own, so it renders as they typed it.
    const identityFileDisplay = shownPath(target);
    const asWrittenDisplay =
      asWritten === target ? "" : ` '${shownPath(asWritten)}'`;
    log.warn(
      `the signing key at ${identityFileDisplay}, named by the ` +
        `configuration's signing.identity_file${asWrittenDisplay}, does not ` +
        `exist, so it ` +
        `anchors no certificate in this record`,
    );
  }
  return resolved;
}

/**
 * This party's own anchor from the signing identity at the default location,
 * beside `configFile` where a configuration was given. Nothing there leaves
 * the slot unanchored, as a verification run needs no identity to reach a
 * verdict; an unreadable file is warned of, as {@link foundLocalIdentity}
 * warns. An identity found there is warned of where it is, as every run that
 * uses a default location warns.
 */
async function defaultLocalIdentity(
  configFile: string | undefined,
  log: { warn: (message: string) => void; info: (message: string) => void },
): Promise<LocalIdentityAnchor | undefined> {
  const location = locateOwnSigningIdentity({ configFile });
  if (location.kind === "unavailable") return undefined;
  try {
    const anchor = await identityAnchorAt(location.path, "resolved");
    if (anchor !== undefined) {
      log.info(anchoringWithLine(location));
      warnOfSigningIdentityLocation(location, log);
    }
    return anchor;
  } catch (err) {
    log.warn(
      withCommandsToCopyBeneath(
        "your signing key at the default location could not be read, " +
          "so it anchors no certificate in this record: " +
          sanitizeErrorForDisplay(err),
        err,
      ),
    );
    return undefined;
  }
}

/**
 * This party's own anchor from the identity file the operator chose:
 * `--identity-file` first, then the config's `signing.identity_file`, then
 * the default location ({@link defaultLocalIdentity}).
 */
async function chosenLocalIdentity(
  identityFileArg: string | undefined,
  signing: ConfigSigningBlock | undefined,
  log: { warn: (message: string) => void; info: (message: string) => void },
): Promise<LocalIdentityAnchor | undefined> {
  if (identityFileArg !== undefined)
    return await namedLocalIdentity(identityFileArg);
  const configured = signingIdentityPathFrom(signing);
  if (configured === undefined)
    return await defaultLocalIdentity(signing?.configFile, log);
  return await foundLocalIdentity(
    configured.identityPath,
    configured.asWritten,
    log,
  );
}

/** What the --signed-record refusal states behind the record path. */
const SIGNED_RECORD_FLAG_REMEDY =
  " is already a signed receipt, so --signed-record has nothing to add; " +
  "name the exchange record instead to verify both";

/** What the commitment-flag refusal states behind the record path. */
const COMMITMENT_FLAGS_REMEDY =
  " is a signed receipt, which commits to no data: an input file, a " +
  "result file, and --keys apply to the exchange record, which must be " +
  "named as the positional to be verified";

export async function handler(argv: Arguments): Promise<void> {
  const logLevel = parseOrExit(() => logLevelFlag(argv));
  const { log, close: closeLogging } = parseOrExit(() =>
    configureLogging({
      logLevel,
      logFile: singleValue(argv, "log-file") as string | undefined,
      name: "receipt-verify",
    }),
  );

  try {
    await runOrExit(log, async () => {
      const recordPath = singleValue(argv, "record") as string | undefined;
      if (recordPath === undefined || recordPath.length === 0)
        throw new UsageError("a record file to verify is required");
      const inputFile = singleValue(argv, "input-file") as string | undefined;
      // Both CSVs this command re-reads are the party's own files, written and
      // read by one delimiter, so one flag governs both. Read here, ahead of any
      // file, so a value outside the accepted set stops the command at once; what
      // it resolves against the configuration's own csv_delimiter is settled
      // below, once that file has been read.
      const csvDelimiterArg = csvDelimiterFlag(argv);
      const resultFile = singleValue(argv, "result-file") as string | undefined;
      const keysArg = singleValue(argv, "keys") as string | undefined;
      const configFile = namedConfigFileFlag(argv);
      const signedRecordArg = singleValue(argv, "signed-record") as
        string | undefined;
      const identityFileArg = singleValue(argv, "identity-file") as
        string | undefined;
      // Repeatable, one pinned value per signer, so it is read as a list rather
      // than through singleValue, which refuses a repeat.
      const partnerFingerprintArgs = ((): string[] => {
        const value = argv["partner-fingerprint"];
        if (value === undefined) return [];
        return (Array.isArray(value) ? value : [value]).map(String);
      })();

      if ((inputFile === undefined) !== (resultFile === undefined))
        throw new UsageError(
          "supply both an input file and a result file to open the commitments, " +
            "or neither (a structure-only check)",
        );

      const artifact = readVerifiableArtifact(recordPath);
      // A signed receipt holds no commitments and no terms, so the options
      // that only apply to an exchange record are refused rather than ignored.
      if (artifact.kind === "signed") {
        if (signedRecordArg !== undefined) {
          const message = messageWithOperatorText`${operatorSuppliedText(
            recordPath,
          )}${SIGNED_RECORD_FLAG_REMEDY}`;
          throw operatorUsageError(message);
        }
        if (inputFile !== undefined || keysArg !== undefined) {
          const message = messageWithOperatorText`${operatorSuppliedText(
            recordPath,
          )}${COMMITMENT_FLAGS_REMEDY}`;
          throw operatorUsageError(message);
        }
      }

      const localConfig = readVerificationConfig(configFile);
      const localSource = localConfig?.source;
      // The flag governs this verification and the configuration's csv_delimiter
      // a verification given none, the precedence every command reading a CSV
      // applies: the files being verified are the ones that configuration's own
      // exchange wrote, and the paths named here need not be those files.
      // Nothing later reads by this value, so a difference is not reported.
      const csvDelimiter = csvDelimiterArg ?? localSource?.csvDelimiter;
      const filesChecked = await checkInputFiles(
        [inputFile, resultFile].filter((file) => file !== undefined),
        { runsExchange: false, csvDelimiter },
      );
      const inputParse =
        inputFile === undefined
          ? undefined
          : await loadCSVFile(
              openInputSource(inputFile, { allowStdin: true }),
              undefined,
              csvDelimiter,
            );
      // checkInputFiles leaves stdin out of what it counts, whatever it returns.
      if (inputParse !== undefined && (inputFile === "-" || !filesChecked))
        checkInputRecords(inputParse.data.length, { runsExchange: false });
      const exchangeRecord =
        artifact.kind === "record" ? artifact.record : undefined;
      // A version 1 record holds only the terms' hash; its run wrote the
      // terms beside it.
      const waitsOnTermsFile =
        exchangeRecord !== undefined &&
        exchangeRecord.agreedTerms === undefined;
      const recordTermsSetAside = halvesSetAside(exchangeRecord?.agreedTerms);
      if (exchangeRecord !== undefined && !waitsOnTermsFile)
        noteUnreadTermsFile(recordPath, recordTermsSetAside.length === 0, log);
      const agreedTermsFile = waitsOnTermsFile
        ? agreedTermsBesideRecord(recordPath, log)
        : undefined;
      const namedLocalTerms =
        localSource === undefined
          ? undefined
          : localTermsAsTheRunStatedThem(localSource, inputParse?.meta, log);
      const signedRead =
        artifact.kind === "signed"
          ? artifact.signed
          : signedRecordArg !== undefined
            ? readSignedRecordFile(signedRecordArg)
            : undefined;
      const signedRecord = signedRead?.record;
      const terms = await verificationTerms({
        namedLocalTerms,
        receipt: signedRecord,
        record: exchangeRecord,
        agreedTermsFile,
      });
      const { localTerms, partnerTerms } = terms;

      if (signedRecord === undefined && partnerFingerprintArgs.length > 0)
        throw new UsageError(
          "--partner-fingerprint checks a certificate in a signed receipt, " +
            "and no signed receipt was named; pass --signed-record, or name " +
            "the signed receipt as the artifact to verify",
        );
      if (signedRecord === undefined && identityFileArg !== undefined)
        throw new UsageError(
          "--identity-file anchors your own certificate in a signed receipt, " +
            "and no signed receipt was named; pass --signed-record, or name " +
            "the signed receipt as the artifact to verify",
        );

      const supplied: SuppliedVerificationInputs = {
        configFile,
        localTerms: localTerms !== undefined,
        partnerTerms: partnerTerms !== undefined,
        carriedTermsSetAside: signedRead?.carriedTermsSetAside === true,
        receiptHoldsTerms: signedRecord?.partnerTerms !== undefined,
        receiptStatesLocalTerms: terms.receiptStatesLocalTerms === true,
        recordHoldsTerms: exchangeRecord?.agreedTerms !== undefined,
        ...(waitsOnTermsFile
          ? { agreedTermsFile: agreedTermsPathFor(recordPath) }
          : {}),
        ...(recordTermsSetAside.length > 0 ? { recordTermsSetAside } : {}),
      };
      const lines: string[] = [];
      let exitCode = 0;
      let recordVerification:
        | { report: RecordVerificationReport; warnings: Displayable[] }
        | undefined;

      if (artifact.kind === "record") {
        const record = artifact.record;
        const keysPath = keysArg ?? keysPathFor(recordPath);
        const keys = readVerificationKeysFile(keysPath);

        const warnings: Displayable[] = [];
        let data: Awaited<ReturnType<typeof reconstructCommittedData>>["data"] =
          {};
        if (inputParse !== undefined && resultFile !== undefined) {
          const resultParse = await loadCSVFile(
            openInputSource(resultFile),
            undefined,
            csvDelimiter,
          );
          const result = toRetainedResult(resultParse);
          const ourIdColumn = deriveOurIdColumn(
            result.headers,
            new Set(inputParse.meta.fields ?? []),
          );
          const reconstructed = reconstructCommittedData({
            record,
            inputRows: inputParse.data,
            result,
            ourIdColumn,
          });
          data = reconstructed.data;
          warnings.push(...reconstructed.warnings);
        }

        const report = await verifyExchangeRecord(record, keys, {
          data,
          ...terms,
        });
        // A reproduction limitation is named only once the verdict shows it could
        // be the cause, so it joins the notes after the report, not before it.
        warnings.push(...reproductionMismatchCauses(report, data));
        recordVerification = { report, warnings };
      }

      let signedRendered: { lines: string[]; exitCode: number } | undefined;
      let signatureFailed = false;
      if (signedRecord !== undefined) {
        const signing = localConfig?.signing;
        const expectations = await signedRecordExpectations({
          record: exchangeRecord,
          localTerms,
          partnerTerms,
        });
        const report = await verifyDualSignedRecord(signedRecord, {
          pinnedFingerprints: resolvePinnedFingerprints(
            partnerFingerprintArgs,
            signing,
          ),
          ...expectations,
          localIdentity: await chosenLocalIdentity(
            identityFileArg,
            signing,
            log,
          ),
        });
        signatureFailed =
          report.initiator.signature === "failed" ||
          report.responder.signature === "failed";
        signedRendered = formatSignedRecordReport(report, {
          ...supplied,
          // The note explaining a config that defines no terms belongs beside
          // the first agreed-terms line it explains, and a combined run has
          // already printed that line above.
          noteConfigTerms: artifact.kind !== "record",
          // A source WAS in hand -- both branches of signedRecordExpectations
          // supply the hash -- and still yielded no identity pair, which is a
          // party that named itself none rather than an input the operator has
          // yet to pass.
          unnamedParty:
            expectations.expectedTermsHash !== undefined &&
            expectations.expectedIdentities === undefined,
        });
      }

      // Rendered once the signature outcome is known, which decides its headline.
      if (recordVerification !== undefined) {
        const rendered = formatVerificationReport(
          recordVerification.report,
          recordVerification.warnings,
          signedRecord !== undefined,
          supplied,
          signatureFailed,
        );
        lines.push(...rendered.lines);
        exitCode = worseReceiptVerdictExitCode(exitCode, rendered.exitCode);
      }
      if (signedRendered !== undefined) {
        lines.push(...signedRendered.lines);
        exitCode = worseReceiptVerdictExitCode(
          exitCode,
          signedRendered.exitCode,
        );
      }

      // The verdict is the command's result, so it goes to stdout; the log level
      // still governs any diagnostics the readers above emit.
      for (const line of lines) console.log(line);
      process.exitCode = exitCode;
    });
  } finally {
    closeLogging();
  }
}
