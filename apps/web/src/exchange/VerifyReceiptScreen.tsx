import { useEffect, useRef, useState } from "react";

import {
  Alert,
  Button,
  NativeSelect,
  Stack,
  Text,
  TextInput,
  VisuallyHidden,
} from "@mantine/core";
import {
  IconAlertCircle,
  IconCircleCheck,
  IconFileText,
  IconInfoCircle,
} from "@tabler/icons-react";
import { Dropzone } from "@mantine/dropzone";

import { alertRoleFor } from "@theme";

import {
  deriveOurIdColumn,
  reconstructCommittedData,
  reproductionMismatchCauses,
  toRetainedResult,
  verifyExchangeRecord,
} from "@alcove/core/records/recordVerification";
import { MAX_AGREED_TERMS_FILE_BYTES } from "@alcove/core/records/agreedTerms";
import { MAX_CSV_FILE_BYTES } from "@alcove/csv/file";
import { getLogger } from "@alcove/untrusted-text/logger";
import { resultCsvDelimiter } from "@alcove/csv/csvDelimiter";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  INITIAL_CSV_DELIMITER_CHOICE,
  resolveCsvDelimiter,
} from "@components/csvDelimiterChoice";
import {
  getManagedExchange,
  listManagedExchanges,
} from "@psi/managed/managedExchangeStore";
import { CsvDelimiterField } from "@components/CsvDelimiterField";
import { DisclosureSection } from "@components/DisclosureSection";
import { fileRejectionMessage } from "@components/csvIntake";
import { importLinkageTermsDocument } from "@psi/linkageTermsIO";
import { loadCSVFileOffMainThread } from "@psi/workers/csvParseController";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";
import { useDeferredAnnouncement } from "@components/useDeferredAnnouncement";
import { useRequestGeneration } from "@utils/requestGeneration";

import styles from "@styles/app.module.css";

import {
  OWN_CERTIFICATE_HINT,
  pageVerificationTerms,
  parseAgreedTermsDocument,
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
} from "./verifyReceiptModel";
import { WorkShell } from "./WorkShell";

import type {
  ExchangeRecord,
  VerificationKeys,
} from "@alcove/core/records/exchangeRecord";
import type {
  PastedTerms,
  SavedExchangePartnerValues,
  SignedRecordAnchors,
  SignedVerdictViewModel,
  VerdictRow,
  VerdictTone,
  VerdictViewModel,
} from "./verifyReceiptModel";
import type { AgreedTerms } from "@alcove/core/records/agreedTerms";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { DualSignedRecord } from "@alcove/core/records/signedReceipt";
import type { FileRejection } from "@mantine/dropzone";
import type { ReactNode } from "react";
import type { RecordVerificationReport } from "@alcove/core/records/recordVerification";
import type { StatusColour } from "@theme";

const log = getLogger("VerifyReceiptScreen");

/**
 * The console's "Verify an exchange record" surface: a read-only, browser-only
 * check of the artifacts an exchange leaves behind. The user loads the exchange
 * record and its keys, and optionally re-supplies their retained input, result, and
 * both parties' linkage terms to open the commitments and re-derive the
 * agreed-terms hash. When the exchange was signed, the signed receipt is
 * checked in the same run, anchored by the partner's pinned fingerprint and by this
 * party's own EXPORTED certificate -- no private signing key is accepted, required,
 * or used here. The verdicts are accurate -- a mismatch is stated as "altered or
 * the wrong file", never as tamper alone, and an unanchored certificate holds the
 * signed verdict short of verified (see {@link verifyReceiptModel}) -- and nothing
 * is uploaded.
 *
 * The pure parsing and the verdict copy live in {@link verifyReceiptModel}; this
 * component owns the file inputs, the re-run gating, and the designed alert
 * states. A file input is never cleared on error: a malformed or wrong file lands
 * on a focused alert with the input intact so the user can swap just that file.
 */

// A JSON receipt or keys file is tiny; cap the dropzone far below the CSV cap.
// The sensitive-JSON chokepoint bounds the body too, but the dropzone refuses a
// pathological file before it is ever read.
const MAX_JSON_FILE_BYTES = 2 * 1024 ** 2;

/** What each of this page's dropzones takes. The re-supplied input and result
 * CSVs share the app-wide browser-memory bound. */
const DROPZONE_KINDS = {
  json: {
    accept: ["application/json", "text/json"],
    maxSize: MAX_JSON_FILE_BYTES,
    noun: "json",
  },
  // The bound `alcove record verify` reads the same file under.
  terms: {
    accept: ["application/json", "text/json"],
    maxSize: MAX_AGREED_TERMS_FILE_BYTES,
    noun: "json",
  },
  csv: {
    accept: ["text/plain", "text/csv", "application/vnd.ms-excel"],
    maxSize: MAX_CSV_FILE_BYTES,
    noun: "csv",
  },
} as const;

// What a dropzone shows for the file it holds: its name, and nothing else. The
// impossible `text` member is the enforcement -- a document's own text is read,
// parsed, and dropped inside the handler, and this makes the shape that held
// it alongside the name unassignable to any slot on this page rather than
// merely unused. It does not stop a future author declaring a new member.
interface ChosenFile {
  name: string;
  text?: never;
}

interface ParsedRecordState {
  file: ChosenFile;
  record?: ExchangeRecord;
  alert?: string;
}

interface ParsedKeysState {
  file: ChosenFile;
  keys?: VerificationKeys;
  alert?: string;
}

interface ParsedAgreedTermsState {
  file: ChosenFile;
  agreedTerms?: AgreedTerms;
  alert?: string;
}

interface ParsedSignedRecordState {
  file: ChosenFile;
  record?: DualSignedRecord;
  carriedTermsSetAside?: boolean;
  alert?: string;
}

// Only the fingerprint recomputed from the certificate is retained: it is the
// whole of what anchors the verifier's own slot, so neither the parsed
// certificate nor the document it came from is held past the parse. The file
// dropped here can be a signing identity file, which holds a private key
// beside the certificate and is refused -- keeping only the name means a
// refused one leaves no key material in component state.
interface ParsedCertificateState {
  file: ChosenFile;
  fingerprint?: string;
  alert?: string;
}

const ONE_CSV_NOTICE =
  "Supply both the input and the result to open the commitments, or neither.";

/** Shown at both call sites the one-CSV state reaches: the re-supply section
 * that owns the two inputs, and the work foot, where it says why a run that
 * would otherwise skip the reconstruction in silence is held back instead. The
 * screen's one polite region announces it once. */
function OneCsvNotice() {
  return (
    <Text c="dimmed" size="sm">
      {ONE_CSV_NOTICE}
    </Text>
  );
}

// An incomplete verdict is information: it checks a record, runs nothing, and
// its copy says it is not a failure.
const TONE_COLOR: Record<VerdictTone, StatusColour> = {
  verified: "success",
  failed: "error",
  incomplete: "info",
};

function toneIcon(tone: VerdictTone): ReactNode {
  if (tone === "verified") return <IconCircleCheck aria-hidden />;
  if (tone === "failed") return <IconAlertCircle aria-hidden />;
  return <IconInfoCircle aria-hidden />;
}

/** Reads a chosen file and parses its text, or returns the message the page
 * shows when the read rejects, in the shape the parse outcomes share. */
async function readAndParse<T>(
  file: File,
  parse: (content: string) => T | Promise<T>,
): Promise<T | { kind: "unreadable"; message: string }> {
  let content: string;
  try {
    content = await file.text();
  } catch (error) {
    log.warn(
      "a chosen file could not be read:",
      error instanceof Error ? error.name : typeof error,
    );
    return { kind: "unreadable", message: unreadableFileMessage(file.name) };
  }
  return parse(content);
}

/** A labelled dropzone for one .json or CSV input with a filename-convention
 * hint. Kept local rather than the inviter's YourFileSection, which holds a
 * name field and terms callout this page does not want. */
function FileDropzone({
  kind,
  label,
  hint,
  chosenName,
  onFile,
}: {
  kind: keyof typeof DROPZONE_KINDS;
  label: string;
  hint: string;
  /** The name of the file the dropzone holds, the one thing it shows of it. */
  chosenName: string | undefined;
  onFile: (file: File) => void;
}) {
  const { accept, maxSize, noun } = DROPZONE_KINDS[kind];
  const maxMb = maxSize / 1024 ** 2;
  const [rejectionMessage, setRejectionMessage] = useState<string>();
  function handleReject(rejections: Array<FileRejection>) {
    setRejectionMessage(fileRejectionMessage(rejections, { maxMb, noun, log }));
  }
  return (
    <div>
      <Text size="sm" fw={600}>
        {label}
      </Text>
      <Text size="xs" c="dimmed" mb={4}>
        {hint}
      </Text>
      <Dropzone
        className={styles.dropzone}
        onDrop={(files) => {
          setRejectionMessage(undefined);
          const file = files.at(0);
          if (file !== undefined) onFile(file);
        }}
        onReject={handleReject}
        accept={[...accept]}
        maxSize={maxSize}
        multiple={false}
        aria-label={label}
      >
        <p>
          <strong>Drag the file here, or select to browse</strong>
        </p>
        <p className={styles.dropzoneMax}>(Max file size: {maxMb} MB)</p>
      </Dropzone>
      {rejectionMessage !== undefined && (
        <Text role="alert" c="error" size="sm" mt="xs">
          {rejectionMessage}
        </Text>
      )}
      {chosenName !== undefined && (
        <div className={styles.fileCard}>
          <IconFileText aria-hidden />
          <div className={`${styles.fileName} ${styles.mono}`}>
            {chosenName}
          </div>
        </div>
      )}
    </div>
  );
}

/** A dashed inset for a designed parse-failure alert, focused when it appears so
 * the failure is announced without clearing the input. */
function ParseAlert({ title, message }: { title: string; message: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, [message]);
  return (
    <Alert
      role="alert"
      color="error"
      title={title}
      icon={<IconAlertCircle aria-hidden />}
      ref={ref}
      tabIndex={-1}
      mt="xs"
    >
      {/* sanitizeErrorForDisplay separates a cause chain with newlines; pre-line
          preserves them (its documented rendering contract). */}
      <span style={{ whiteSpace: "pre-line" }}>{message}</span>
    </Alert>
  );
}

/** The linkage-terms re-supply idiom, paste-based, mirroring TermsImportExport:
 * a textarea whose Import validates through importLinkageTermsDocument and
 * reports a value-free error inline. */
function TermsInput({
  label,
  description,
  terms,
  onTerms,
}: {
  label: string;
  description: string;
  terms: PastedTerms | undefined;
  onTerms: (terms: PastedTerms | undefined) => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  function handleImport() {
    const result = importLinkageTermsDocument(text);
    if (!result.success) {
      setError(result.error);
      onTerms(undefined);
      return;
    }
    setError(undefined);
    onTerms(
      result.metadata === undefined
        ? { terms: result.terms }
        : { terms: result.terms, metadata: result.metadata },
    );
  }
  return (
    <Stack gap="xs">
      <Text size="sm" fw={600}>
        {label}
      </Text>
      <Text size="xs" c="dimmed">
        {description}
      </Text>
      <textarea
        aria-label={label}
        value={text}
        onChange={(event) => {
          setText(event.currentTarget.value);
          setError(undefined);
          // The parse belongs to the text it was made from: editing the buffer
          // withdraws it, so neither the "Loaded." badge nor a verdict computed
          // from it can describe a document that was never imported.
          if (terms !== undefined) onTerms(undefined);
        }}
        rows={4}
        style={{ fontFamily: "monospace", width: "100%" }}
        placeholder="{ ... }"
      />
      {error !== undefined && (
        <Text role="alert" c="error" size="sm">
          {error}
        </Text>
      )}
      {terms !== undefined && error === undefined && (
        <Text size="xs" c="success">
          Loaded.
        </Text>
      )}
      <div>
        <Button size="xs" onClick={handleImport} disabled={text.trim() === ""}>
          Load these terms
        </Button>
      </div>
    </Stack>
  );
}

/** A saved exchange whose partner values a verification can read: one that
 * pins its partner. */
interface SavedExchangeChoice {
  id: string;
  label: string;
}

type SavedExchangeChoices =
  | { kind: "read"; choices: Array<SavedExchangeChoice> }
  | { kind: "unreadable" };

async function readSavedExchangeChoices(): Promise<SavedExchangeChoices> {
  try {
    const records = await listManagedExchanges();
    return {
      kind: "read",
      choices: records
        .filter((record) => savedExchangePartnerValues(record) !== undefined)
        .map((record) => ({
          id: record.id,
          label: record.label === "" ? "(unnamed exchange)" : record.label,
        })),
    };
  } catch (error) {
    log.warn(
      "the saved exchanges could not be read:",
      error instanceof Error ? error.name : typeof error,
    );
    return { kind: "unreadable" };
  }
}

function logSavedExchangeFault(error: unknown): void {
  log.warn(
    "the chosen saved exchange could not be read:",
    error instanceof Error ? error.name : typeof error,
  );
}

export function VerifyReceiptScreen() {
  const [record, setRecord] = useState<ParsedRecordState>();
  const [keys, setKeys] = useState<ParsedKeysState>();
  const [agreedTerms, setAgreedTerms] = useState<ParsedAgreedTermsState>();

  // Re-supply (optional): the retained input and result files, and both parties'
  // linkage terms.
  const [resupplyOpen, setResupplyOpen] = useState(false);
  // The original File, never its contents: unlike the JSON record and keys
  // (parsed and dropped on load), a re-supplied CSV is only parsed at verify
  // time and the run can repeat, so the File itself is held rather than read
  // to text now and rewrapped into a fresh File at each run.
  const [inputCsv, setInputCsv] = useState<File>();
  const [resultCsv, setResultCsv] = useState<File>();
  // The delimiter both re-supplied files are read by: when a character is
  // named, one choice covers the pair, since the result was written with the
  // input's own delimiter. Under Detect, the input is read by detection and
  // the result is comma-separated, since that is what it was written with.
  const [delimiterChoice, setDelimiterChoice] = useState(
    INITIAL_CSV_DELIMITER_CHOICE,
  );
  const [localTerms, setLocalTerms] = useState<PastedTerms>();
  const [partnerTerms, setPartnerTerms] = useState<PastedTerms>();

  // The signed leg (optional): the signed receipt, and the two anchoring
  // values -- the partner's pinned fingerprint, typed, and this party's own
  // exported certificate (never its signing identity, which holds the key).
  const [signedOpen, setSignedOpen] = useState(false);
  const [signedRecord, setSignedRecord] = useState<ParsedSignedRecordState>();
  const [pinnedFingerprint, setPinnedFingerprint] = useState("");
  // The saved exchange whose pin and replaced fingerprint anchor the partner's
  // certificate where no fingerprint is typed; "" for none.
  const [savedExchanges, setSavedExchanges] = useState<SavedExchangeChoices>();
  const [savedExchangeId, setSavedExchangeId] = useState("");
  const [certificate, setCertificate] = useState<ParsedCertificateState>();

  const [verdict, setVerdict] = useState<VerdictViewModel>();
  const [signedVerdict, setSignedVerdict] = useState<SignedVerdictViewModel>();
  const [verifyError, setVerifyError] = useState<string>();
  const [verifying, setVerifying] = useState(false);
  // The loaded files, the pasted terms and the verdicts are held only in this
  // page.
  useAppShellUpdateHold(
    [
      record,
      keys,
      agreedTerms,
      inputCsv,
      resultCsv,
      localTerms,
      partnerTerms,
      signedRecord,
      certificate,
      verdict,
      signedVerdict,
    ].some((held) => held !== undefined) ||
      pinnedFingerprint !== "" ||
      savedExchangeId !== "",
    "file",
  );

  useEffect(() => {
    let current = true;
    void readSavedExchangeChoices().then((read) => {
      if (current) setSavedExchanges(read);
    });
    return () => {
      current = false;
    };
  }, []);

  // Which exchange the loaded inputs belong to: bumped when the record or keys
  // change, and used as the terms inputs' key so their paste buffers are the
  // previous exchange's no more than the parsed terms are.
  const [exchangeGeneration, setExchangeGeneration] = useState(0);
  // Which set of inputs a verdict may be written from: superseded by every
  // input event, and checked by a run to decide whether its own inputs still
  // stand.
  const verdictGeneration = useRequestGeneration();
  // Which read of each JSON slot is the live one, so a file chosen after
  // another wins whichever read settles first.
  const recordReads = useRequestGeneration();
  const keysReads = useRequestGeneration();
  const agreedTermsReads = useRequestGeneration();
  const signedRecordReads = useRequestGeneration();
  const certificateReads = useRequestGeneration();

  const headingRef = useRef<HTMLHeadingElement>(null);
  const verdictRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (
      verdict !== undefined ||
      signedVerdict !== undefined ||
      verifyError !== undefined
    )
      verdictRef.current?.focus();
  }, [verdict, signedVerdict, verifyError]);

  // Every input event withdraws both verdicts and any fault alert, so nothing
  // rendered is derived from an input the page no longer holds. Both verdicts
  // go on any edit, since the record verdict's standing note points at the
  // signed panel beside it and must not outlive it. The bump also supersedes
  // any run already in flight -- including one captured between a handler's
  // first bump and its awaited parse, since the handlers bump again after
  // their state writes land.
  function invalidateVerdicts() {
    verdictGeneration.invalidate();
    setVerdict(undefined);
    setSignedVerdict(undefined);
    setVerifyError(undefined);
  }

  // A newly loaded record or keys file starts a possibly different exchange, so
  // every input belonging to the previous one is cleared: the re-supplied files,
  // the agreed-terms file and pasted terms (which open that record's
  // commitments and re-derive its hash), and the
  // signed receipt -- its verification consults values that repeat across
  // every run of the same partnership and are reported rather than compared,
  // so a stale receipt would otherwise be consumed beside the wrong record
  // without saying so. The two anchoring values stay: the operator reuses them
  // across a partner's exchanges, and one belonging elsewhere reaches neither
  // certificate in the record, which the verdict reports as an unmatched
  // anchor.
  function clearExchangeScopedInputs() {
    signedRecordReads.invalidate();
    agreedTermsReads.invalidate();
    setAgreedTerms(undefined);
    setInputCsv(undefined);
    setResultCsv(undefined);
    setLocalTerms(undefined);
    setPartnerTerms(undefined);
    setSignedRecord(undefined);
    setExchangeGeneration((generation) => generation + 1);
  }

  async function onRecordFile(file: File) {
    const read = recordReads.next();
    invalidateVerdicts();
    const parsed = await readAndParse(file, parseRecordDocument);
    if (!recordReads.isCurrent(read)) return;
    clearExchangeScopedInputs();
    const chosen = { name: file.name };
    if (parsed.kind === "ok")
      setRecord({ file: chosen, record: parsed.record });
    else setRecord({ file: chosen, alert: parsed.message });
    invalidateVerdicts();
  }

  async function onKeysFile(file: File) {
    const read = keysReads.next();
    invalidateVerdicts();
    const parsed = await readAndParse(file, parseKeysDocument);
    if (!keysReads.isCurrent(read)) return;
    clearExchangeScopedInputs();
    const chosen = { name: file.name };
    if (parsed.kind === "ok") setKeys({ file: chosen, keys: parsed.keys });
    else setKeys({ file: chosen, alert: parsed.message });
    invalidateVerdicts();
  }

  async function onAgreedTermsFile(file: File) {
    const read = agreedTermsReads.next();
    invalidateVerdicts();
    const parsed = await readAndParse(file, parseAgreedTermsDocument);
    if (!agreedTermsReads.isCurrent(read)) return;
    const chosen = { name: file.name };
    if (parsed.kind === "ok")
      setAgreedTerms({ file: chosen, agreedTerms: parsed.agreedTerms });
    else setAgreedTerms({ file: chosen, alert: parsed.message });
    invalidateVerdicts();
  }

  async function onSignedRecordFile(file: File) {
    const read = signedRecordReads.next();
    invalidateVerdicts();
    const parsed = await readAndParse(file, parseSignedRecordDocument);
    if (!signedRecordReads.isCurrent(read)) return;
    const chosen = { name: file.name };
    if (parsed.kind === "ok")
      setSignedRecord({
        file: chosen,
        record: parsed.record,
        carriedTermsSetAside: parsed.carriedTermsSetAside,
      });
    else setSignedRecord({ file: chosen, alert: parsed.message });
    invalidateVerdicts();
  }

  async function onCertificateFile(file: File) {
    const read = certificateReads.next();
    invalidateVerdicts();
    const parsed = await readAndParse(file, parseCertificateDocument);
    if (!certificateReads.isCurrent(read)) return;
    const chosen = { name: file.name };
    if (parsed.kind === "ok")
      setCertificate({ file: chosen, fingerprint: parsed.fingerprint });
    else setCertificate({ file: chosen, alert: parsed.message });
    invalidateVerdicts();
  }

  function onPinnedFingerprint(value: string) {
    invalidateVerdicts();
    setPinnedFingerprint(value);
  }

  function onSavedExchange(id: string) {
    invalidateVerdicts();
    setSavedExchangeId(id);
  }

  function onCsvFile(file: File, set: (value: File) => void): void {
    invalidateVerdicts();
    set(file);
  }

  function onLocalTerms(terms: PastedTerms | undefined) {
    invalidateVerdicts();
    setLocalTerms(terms);
  }

  function onPartnerTerms(terms: PastedTerms | undefined) {
    invalidateVerdicts();
    setPartnerTerms(terms);
  }

  const pinProblem = pinnedFingerprintProblem(pinnedFingerprint);
  const recordReady = record?.record !== undefined && keys?.keys !== undefined;
  const signedReady = signedRecord?.record !== undefined;
  // A malformed pin gates the run rather than reaching the verification, where
  // it would be reported as a partner certificate that does not match.
  // A delimiter the rule refuses gates the run rather than reading the files by
  // a delimiter nobody chose, which would report every commitment as unopened.
  const delimiterResolution = resolveCsvDelimiter(delimiterChoice);
  const csvDelimiter = delimiterResolution.ok
    ? delimiterResolution.delimiter
    : undefined;
  const canVerify =
    (recordReady || signedReady) &&
    pinProblem === undefined &&
    delimiterResolution.ok &&
    !verifying;

  async function runVerify() {
    if (!recordReady && !signedReady) return;
    setVerifying(true);
    // The inputs this run reads are the ones loaded now; nothing on the page is
    // disabled while it runs, and it writes its verdicts several awaits later.
    const token = verdictGeneration.next();
    setVerifyError(undefined);
    try {
      // Read at the verification rather than from the list, so a pin moved
      // since the page opened is the one used. A typed fingerprint leaves the
      // saved exchange unread, as --partner-fingerprint leaves the
      // configuration's signing block.
      let savedExchange: SavedExchangePartnerValues | undefined;
      if (
        signedRecord?.record !== undefined &&
        pinnedFingerprint.trim() === "" &&
        savedExchangeId !== ""
      ) {
        const saved = await readSavedExchangeForVerify(
          () => getManagedExchange(savedExchangeId),
          logSavedExchangeFault,
        );
        if (saved.kind === "stop") {
          if (verdictGeneration.isCurrent(token)) {
            setVerdict(undefined);
            setSignedVerdict(undefined);
            setVerifyError(saved.message);
          }
          return;
        }
        savedExchange = saved.values;
      }
      const parsedRecord = record?.record;
      const inputReadBy =
        csvDelimiter !== undefined ? { delimiter: csvDelimiter } : {};
      const inputParse =
        inputCsv === undefined
          ? undefined
          : await loadCSVFileOffMainThread(inputCsv, inputReadBy);
      const { terms, notes } = pageVerificationTerms({
        local: localTerms,
        partner: partnerTerms,
        ...(inputParse !== undefined
          ? {
              inputHeader: {
                columns: inputParse.meta.fields ?? [],
                sanitizedColumnPositions:
                  inputParse.meta.sanitizedColumnPositions,
              },
            }
          : {}),
        receipt: signedRecord?.record,
        agreedTermsFile: agreedTerms?.agreedTerms,
      });
      const localTermsForRun = terms.localTerms;
      const partnerTermsForRun = terms.partnerTerms;
      let recordReport: RecordVerificationReport | undefined;
      let recordWarnings: Array<Displayable> = notes;
      if (parsedRecord !== undefined && keys?.keys !== undefined) {
        let data: Awaited<ReturnType<typeof reconstructCommittedData>>["data"] =
          {};
        if (inputParse !== undefined && resultCsv !== undefined) {
          const resultParse = await loadCSVFileOffMainThread(resultCsv, {
            delimiter: resultCsvDelimiter(csvDelimiter),
          });
          const result = toRetainedResult(resultParse);
          const ourIdColumn = deriveOurIdColumn(
            result.headers,
            new Set(inputParse.meta.fields ?? []),
          );
          const reconstructed = reconstructCommittedData({
            record: parsedRecord,
            inputRows: inputParse.data,
            result,
            ourIdColumn,
          });
          data = reconstructed.data;
          recordWarnings = [...recordWarnings, ...reconstructed.warnings];
        }
        recordReport = await verifyExchangeRecord(parsedRecord, keys.keys, {
          data,
          ...terms,
        });
        // A reproduction limitation is named only once the verdict shows it
        // could be the cause, so it joins the notes after the report, not
        // before it.
        recordWarnings = [
          ...recordWarnings,
          ...reproductionMismatchCauses(recordReport, data),
        ];
      }
      let signedView: SignedVerdictViewModel | undefined;
      if (signedRecord?.record !== undefined) {
        const anchors: SignedRecordAnchors = {
          pinnedFingerprint,
          ...(savedExchange !== undefined && { savedExchange }),
          ownCertificateFingerprint: certificate?.fingerprint,
        };
        const report = await verifySignedRecord(signedRecord.record, anchors, {
          record: parsedRecord,
          localTerms: localTermsForRun,
          partnerTerms: partnerTermsForRun,
        });
        // With no record verdict to name them, an agreed-terms file's
        // differences fail this verdict instead.
        signedView = signedVerdictViewModel(
          report,
          {
            localTerms: localTermsForRun !== undefined,
            partnerTerms: partnerTermsForRun !== undefined,
            carriedTermsSetAside: signedRecord.carriedTermsSetAside === true,
          },
          recordReport === undefined ? terms.agreedTermsFileDifferences : [],
          partnerAnchorSource(anchors),
        );
      }
      // An input changed while this run was reading files and computing, so its
      // result describes inputs the page no longer holds: the edit already
      // withdrew the verdicts, and this run adds none back.
      if (!verdictGeneration.isCurrent(token)) return;
      // Both verdicts are set once both legs have run: the record verdict's
      // standing note points at the signed panel on the strength of the verdict
      // rendered beside it, never of the input supplied to produce it.
      if (recordReport !== undefined) {
        const causes = receiptTermsCauses(
          signedRecord,
          partnerTermsForRun !== undefined,
        );
        setVerdict(
          verdictViewModel(
            recordReport,
            recordWarnings,
            signedView !== undefined,
            causes.receiptHoldsNoPartnerTerms,
            causes.receiptTermsSetAside,
          ),
        );
      }
      if (signedView !== undefined) setSignedVerdict(signedView);
    } catch (error) {
      // The verify path is fail-safe in core (every check yields a status), so a
      // throw here is an unexpected fault -- show it sanitized, never raw,
      // and only while it is still this run's inputs that faulted.
      if (verdictGeneration.isCurrent(token))
        setVerifyError(sanitizeErrorForDisplay(error));
    } finally {
      setVerifying(false);
    }
  }

  const bothCsvSupplied = inputCsv !== undefined && resultCsv !== undefined;
  const oneCsvSupplied = (inputCsv !== undefined) !== (resultCsv !== undefined);
  // Every Verify button starts the same run, and only the record leg reads the
  // re-supplied CSVs, so a half-supplied pair blocks a run exactly when that leg
  // is the one that would run. A signed-record-only run never reads them.
  const oneCsvStarvesRun = recordReady && oneCsvSupplied;
  const oneCsvAnnouncement = useDeferredAnnouncement(
    oneCsvSupplied ? ONE_CSV_NOTICE : "",
  );

  return (
    <WorkShell>
      <h1 tabIndex={-1} ref={headingRef}>
        Verify an exchange record
      </h1>
      <VisuallyHidden
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="one-csv-announcement"
      >
        {oneCsvAnnouncement}
      </VisuallyHidden>
      <p className={`${styles.small} ${styles.sub}`}>
        Check that an exchange record you kept agrees with the exchange it
        describes: it matches the input and result files you kept, the number of
        matches it states is the number it holds, and the terms it records are
        the ones you and your partner agreed to. If both parties signed the
        exchange, check their signatures too. This is read-only and runs
        entirely in your browser. Nothing is uploaded.
      </p>

      <Stack gap="lg" mt="md">
        <FileDropzone
          kind="json"
          label="Exchange record"
          hint="The shareable record: alcove-record-<time>.json"
          chosenName={record?.file.name}
          onFile={(file) => void onRecordFile(file)}
        />
        {record?.alert !== undefined && (
          <ParseAlert
            title="This record could not be used"
            message={record.alert}
          />
        )}

        <FileDropzone
          kind="json"
          label="Verification keys"
          hint="The private keys: alcove-record-<time>.keys.json"
          chosenName={keys?.file.name}
          onFile={(file) => void onKeysFile(file)}
        />
        {keys?.alert !== undefined && (
          <ParseAlert
            title="These keys could not be used"
            message={keys.alert}
          />
        )}

        <FileDropzone
          kind="terms"
          label="Agreed terms"
          hint="Optional. Both parties' linkage terms: alcove-record-<time>.terms.json"
          chosenName={agreedTerms?.file.name}
          onFile={(file) => void onAgreedTermsFile(file)}
        />
        {agreedTerms?.alert !== undefined && (
          <ParseAlert
            title="These agreed terms could not be used"
            message={agreedTerms.alert}
          />
        )}
      </Stack>

      <div className={styles.workFoot}>
        <Button
          disabled={!canVerify || oneCsvStarvesRun}
          onClick={() => void runVerify()}
        >
          Verify
        </Button>
        <p className={styles.statusLine}>
          {recordReady
            ? "Ready to verify."
            : signedReady
              ? "Ready to verify the signed receipt."
              : "Load the exchange record and its keys, or a signed receipt, to verify."}
        </p>
        {oneCsvStarvesRun && <OneCsvNotice />}
      </div>

      {/* The verdict and any verify-time fault share one stable focus target. */}
      <div ref={verdictRef} tabIndex={-1} data-testid="verdict">
        {verifyError !== undefined && (
          <Alert
            role="alert"
            color="error"
            title="Verification could not run"
            icon={<IconAlertCircle aria-hidden />}
            mt="md"
          >
            <span style={{ whiteSpace: "pre-line" }}>{verifyError}</span>
          </Alert>
        )}
        {verdict !== undefined && (
          <Stack gap="sm" mt="md">
            <Alert
              color={TONE_COLOR[verdict.headline.tone]}
              role={alertRoleFor(TONE_COLOR[verdict.headline.tone])}
              icon={toneIcon(verdict.headline.tone)}
              title={verdict.headline.title}
            >
              {verdict.headline.detail}
            </Alert>
            <div className={styles.stateInset}>
              <p className={styles.stateLabel}>What was checked</p>
              <Stack gap="xs">
                {verdict.commitments.map((row) => (
                  <VerdictCheckRow key={row.label} row={row} />
                ))}
                {verdict.resultSize !== undefined && (
                  <VerdictCheckRow row={verdict.resultSize} />
                )}
                <VerdictCheckRow row={verdict.termsHash} />
                {verdict.agreedTermsFile.map((row) => (
                  <VerdictCheckRow key={row.explanation} row={row} />
                ))}
              </Stack>
              {verdict.warnings.length > 0 && (
                <Stack gap={4} mt="sm">
                  {verdict.warnings.map((warning, index) => (
                    <Text key={index} size="xs" c="dimmed">
                      Note: {warning}
                    </Text>
                  ))}
                </Stack>
              )}
              <Text size="xs" c="dimmed" mt="sm">
                {verdict.signatureNote}
              </Text>
            </div>
          </Stack>
        )}
        {signedVerdict !== undefined && (
          <Stack gap="sm" mt="md">
            <Alert
              color={TONE_COLOR[signedVerdict.headline.tone]}
              role={alertRoleFor(TONE_COLOR[signedVerdict.headline.tone])}
              icon={toneIcon(signedVerdict.headline.tone)}
              title={signedVerdict.headline.title}
            >
              {signedVerdict.headline.detail}
            </Alert>
            <div className={styles.stateInset}>
              <p className={styles.stateLabel}>
                What the signatures and certificates show
              </p>
              <Stack gap="md">
                {signedVerdict.parties.map((party) => (
                  <SignedPartySection key={party.label} party={party} />
                ))}
                <VerdictCheckRow row={signedVerdict.termsHash} />
                {signedVerdict.agreedTermsFile.map((row) => (
                  <VerdictCheckRow key={row.explanation} row={row} />
                ))}
                <VerdictCheckRow row={signedVerdict.runBinding} />
              </Stack>
              {signedVerdict.guidance.length > 0 && (
                <Stack gap={4} mt="sm">
                  {signedVerdict.guidance.map((line) => (
                    <Text
                      key={line.sentence}
                      size="xs"
                      c={line.unmatched ? "warn" : "dimmed"}
                    >
                      {line.sentence}
                    </Text>
                  ))}
                </Stack>
              )}
              <Text size="xs" c="dimmed" mt="sm">
                {signedVerdict.binderNote}
              </Text>
            </div>
          </Stack>
        )}
      </div>

      <div style={{ marginTop: "2rem" }}>
        <DisclosureSection
          label="Re-supply your files to open the commitments"
          open={resupplyOpen}
          onToggle={setResupplyOpen}
          headingOrder={2}
          summary="Optional"
        >
          <Stack gap="lg" mt="sm">
            <Text size="sm" c="dimmed">
              Without your retained files, the record is checked for structure
              and version only, and each commitment is reported as not opened.
              Re-supply the input and result you kept to open the commitments,
              and both parties&apos; linkage terms to check the agreed-terms
              hash. Supply the input and result together, or neither.
            </Text>
            <FileDropzone
              kind="csv"
              label="Your input CSV"
              hint="The input file you contributed to this exchange"
              chosenName={inputCsv?.name}
              onFile={(file) => onCsvFile(file, setInputCsv)}
            />
            <FileDropzone
              kind="csv"
              label="Your result CSV"
              hint="The result file you retained from this exchange"
              chosenName={resultCsv?.name}
              onFile={(file) => onCsvFile(file, setResultCsv)}
            />
            <CsvDelimiterField
              choice={delimiterChoice}
              onChange={(choice) => {
                invalidateVerdicts();
                setDelimiterChoice(choice);
              }}
            />
            {oneCsvSupplied && <OneCsvNotice />}
            {/* Keyed by the exchange: a new record or keys file remounts these,
                dropping the pasted text with the terms parsed from it. */}
            <TermsInput
              key={`local-terms-${exchangeGeneration}`}
              label="Your linkage terms"
              description="Paste your exchange config or exported linkage-terms document. Its linkage_terms are read, and a config's metadata block names the payload columns you sent, as your exchange stated them; with no metadata block, those are read from your input CSV's header."
              terms={localTerms}
              onTerms={onLocalTerms}
            />
            <TermsInput
              key={`partner-terms-${exchangeGeneration}`}
              label="Your partner's linkage terms"
              description="Paste your partner's config or exported terms, read the same way, except that their payload columns come from their metadata block alone; without one, a stated payload.send is taken as written. A loaded receipt holds them already; what you paste here is used in its place."
              terms={partnerTerms}
              onTerms={onPartnerTerms}
            />
            <div>
              <Button
                onClick={() => void runVerify()}
                disabled={!canVerify || oneCsvStarvesRun}
              >
                Verify with these files
              </Button>
              {bothCsvSupplied && (
                <Text size="xs" c="dimmed" mt={4}>
                  Re-running updates the verdict above.
                </Text>
              )}
            </div>
          </Stack>
        </DisclosureSection>
      </div>

      <div style={{ marginTop: "2rem" }}>
        <DisclosureSection
          label="Check the partner's signatures with the signed receipt"
          open={signedOpen}
          onToggle={setSignedOpen}
          headingOrder={2}
          summary="Optional"
        >
          <Stack gap="lg" mt="sm">
            <Text size="sm" c="dimmed">
              A signed receipt is evidence that your partner agreed to the same
              terms as you: both parties signed the same statement of them. It
              does not show which records were sent, how many, or when. Only an
              exchange both parties chose to sign writes one. Signatures alone
              prove only that the holders of the two certificates inside it
              signed, and anyone can make two certificates of their own. So each
              certificate must be tied to a party you know by something outside
              the receipt. Enter your partner&apos;s fingerprint and load your
              own exported certificate for your side.
            </Text>
            <FileDropzone
              kind="json"
              label="Signed receipt"
              hint="The receipt both parties signed: alcove-receipt-<time>.json"
              chosenName={signedRecord?.file.name}
              onFile={(file) => void onSignedRecordFile(file)}
            />
            {signedRecord?.alert !== undefined && (
              <ParseAlert
                title="This signed receipt could not be used"
                message={signedRecord.alert}
              />
            )}
            {savedExchanges?.kind === "read" &&
              savedExchanges.choices.length > 0 && (
                <NativeSelect
                  label="Saved exchange"
                  description="Choose the saved exchange this receipt is from to check it against the partner fingerprint that exchange holds. A fingerprint you enter below is used instead."
                  value={savedExchangeId}
                  data={[
                    { value: "", label: "None" },
                    ...savedExchanges.choices.map((choice) => ({
                      value: choice.id,
                      label: choice.label,
                    })),
                  ]}
                  onChange={(event) =>
                    onSavedExchange(event.currentTarget.value)
                  }
                />
              )}
            {savedExchanges?.kind === "unreadable" && (
              <Text size="xs" c="dimmed">
                Your saved exchanges could not be read, so none can be chosen
                here. Enter your partner&apos;s fingerprint instead.
              </Text>
            )}
            <TextInput
              label="Your partner's certificate fingerprint"
              description="The fingerprint your side's exchange holds for your partner: a signed run's results show it as Your partner's fingerprint, and alcove.yaml holds it as signing.partner_fingerprint. It anchors their certificate. Without it, nothing outside the receipt confirms whose certificate it is."
              classNames={{ input: styles.mono }}
              value={pinnedFingerprint}
              error={pinProblem}
              errorProps={{ role: "alert" }}
              onChange={(event) =>
                onPinnedFingerprint(event.currentTarget.value)
              }
            />
            <FileDropzone
              kind="json"
              label="Your exported certificate"
              hint={OWN_CERTIFICATE_HINT}
              chosenName={certificate?.file.name}
              onFile={(file) => void onCertificateFile(file)}
            />
            {certificate?.alert !== undefined && (
              <ParseAlert
                title="This certificate could not be used"
                message={certificate.alert}
              />
            )}
            <div>
              <Button
                onClick={() => void runVerify()}
                disabled={!canVerify || oneCsvStarvesRun}
              >
                Verify with signed receipt
              </Button>
              {signedReady && (
                <Text size="xs" c="dimmed" mt={4}>
                  Re-running updates the verdict above.
                </Text>
              )}
            </div>
          </Stack>
        </DisclosureSection>
      </div>
    </WorkShell>
  );
}

/** One party's slot in the signed verdict: who the record says they are, the
 * fingerprint recomputed from their certificate, and the per-check rows. */
function SignedPartySection({
  party,
}: {
  party: SignedVerdictViewModel["parties"][number];
}) {
  return (
    <div>
      <Text size="sm" fw={600}>
        {party.label}: {party.identity}
      </Text>
      <Text size="xs" c="dimmed">
        Certificate fingerprint{" "}
        <span className={styles.mono}>{party.fingerprint}</span>
      </Text>
      <Text size="xs" c="dimmed">
        Signs with {party.signatureAlgorithms}
      </Text>
      <Stack gap="xs" mt={4}>
        {party.rows.map((row) => (
          <VerdictCheckRow key={row.label} row={row} />
        ))}
      </Stack>
    </div>
  );
}

function VerdictCheckRow({ row }: { row: VerdictRow }) {
  return (
    <div>
      <Text size="sm">
        <Text span fw={600}>
          {row.label}:
        </Text>{" "}
        <Text span c={TONE_COLOR[row.tone]}>
          {row.status}
        </Text>
      </Text>
      {row.explanation !== undefined && (
        <Text size="xs" c="dimmed">
          {row.explanation}
        </Text>
      )}
    </div>
  );
}
