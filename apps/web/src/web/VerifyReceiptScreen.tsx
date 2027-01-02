import { useEffect, useRef, useState } from "react";

import {
  Alert,
  NativeSelect,
  Stack,
  Text,
  VisuallyHidden,
} from "@mantine/core";
import {
  IconAlertCircle,
  IconCircleCheck,
  IconFileText,
  IconInfoCircle,
} from "@tabler/icons-react";

import {
  MAX_AGREED_TERMS_FILE_BYTES,
  halvesSetAside,
} from "@alcove/records/agreedTerms";
import {
  deriveOurIdColumn,
  reconstructCommittedData,
  reproductionMismatchCauses,
  toRetainedResult,
  verifyExchangeRecord,
} from "@alcove/records/recordVerification";
import { MAX_CSV_FILE_BYTES } from "@alcove/csv/file";
import { getLogger } from "@alcove/untrusted-text/logger";
import { isSpreadsheetFileError } from "@alcove/csv/spreadsheetFile";
import { resultCsvDelimiter } from "@alcove/csv/csvDelimiter";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import { verificationTerms } from "@alcove/records/verificationTerms";

import {
  INITIAL_CSV_DELIMITER_CHOICE,
  resolveCsvDelimiter,
} from "@components/csvDelimiterChoice";
import {
  fingerprintStart,
  listSigningIdentities,
} from "@psi/signingIdentityStore";
import {
  getManagedExchange,
  listManagedExchanges,
} from "@psi/managed/managedExchangeStore";
import { BusyButton } from "@components/BusyButton";
import { CsvDelimiterField } from "@components/CsvDelimiterField";
import { DisclosureSection } from "@components/DisclosureSection";
import { FileDropzone } from "@components/FileDropzone";
import { FocusedAlert } from "@components/FocusedAlert";
import { PartyFingerprintFields } from "@components/PartyFingerprintFields";
import { SpokenReadyLine } from "@components/SpokenReadyLine";
import { fileRejectionMessage } from "@components/csvIntake";
import { loadCSVFileOffMainThread } from "@psi/workers/csvParseController";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";
import { useDeferredAnnouncement } from "@components/useDeferredAnnouncement";
import { useRequestGeneration } from "@utils/requestGeneration";

import styles from "@styles/app.module.css";

import { WorkShell } from "@exchange/WorkShell";

import {
  agreedTermsCopySource,
  pageSignedVerdict,
  parseAgreedTermsDocument,
  parseKeysDocument,
  parseRecordDocument,
  parseSignedRecordDocument,
  pinnedFingerprintProblem,
  readSavedExchangeForVerify,
  receiptTermsCauses,
  savedExchangePartnerValues,
  unreadableFileMessage,
  verdictViewModel,
} from "./verifyReceiptModel";

import type { ReactNode, Ref } from "react";
import type {
  ReadExchangeRecord,
  VerificationKeys,
} from "@alcove/records/exchangeRecord";
import type {
  SavedExchangePartnerValues,
  SignedRecordAnchors,
  SignedVerdictViewModel,
  VerdictRow,
  VerdictTone,
  VerdictViewModel,
} from "./verifyReceiptModel";
import type { AgreedTerms } from "@alcove/records/agreedTerms";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { DualSignedRecord } from "@alcove/records/signedReceipt";
import type { FileChoice } from "@components/FileDropzone";
import type { RecordVerificationReport } from "@alcove/records/recordVerification";
import type { StatusColour } from "@theme";

const log = getLogger("VerifyReceiptScreen");

/**
 * The console's "Verify an exchange record" surface: a read-only, browser-only
 * check of the artifacts an exchange leaves behind. The user loads the exchange
 * record and its keys, optionally their retained input and result to open the
 * commitments, and for a version 1 record the agreed-terms file its
 * agreed-terms hash is re-derived from.
 * When the exchange was signed, the signed receipt is
 * checked in the same run, anchored by one fingerprint for each party -- no private
 * signing key is accepted, required, or used here. The verdicts are accurate -- a
 * mismatch is stated as "altered or the wrong file", never as tamper alone, and an unanchored certificate holds the
 * signed verdict short of verified (see {@link verifyReceiptModel}) -- and nothing
 * is uploaded.
 *
 * The pure parsing and the verdict copy live in {@link verifyReceiptModel}; this
 * component owns the file inputs, the re-run gating, and the designed alert
 * states. A file input is never cleared on error: a malformed or wrong file lands
 * on a focused alert with the input intact so the user can swap just that file.
 */

// A receipt or keys file is small; cap the dropzone far below the CSV cap.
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
  // A record holds both parties' full terms, which the exchange puts no byte
  // bound on.
  record: {
    accept: ["application/json", "text/json"],
    maxSize: MAX_CSV_FILE_BYTES,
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

// What the page keeps of a file it has read: the dropzone's choice of it, which
// has its name and nothing of its content. The impossible `text` member is the
// enforcement -- a document's own text is read, parsed, and dropped inside the
// handler, and this makes the shape that held it alongside the name
// unassignable to any slot on this page rather than merely unused. It does not
// stop a future author declaring a new member.
interface ChosenFile extends FileChoice {
  text?: never;
}

interface ParsedRecordState {
  file: ChosenFile;
  /** The labels of the files this one cleared. */
  cleared: ReadonlyArray<string>;
  record?: ReadExchangeRecord;
  alert?: string;
}

interface ParsedKeysState {
  file: ChosenFile;
  /** The labels of the files this one cleared. */
  cleared: ReadonlyArray<string>;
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

const AGREED_TERMS_LABEL = "Agreed terms";
const INPUT_CSV_LABEL = "Your input CSV";
const RESULT_CSV_LABEL = "Your result CSV";
// Verifying needs each file as the run had it, so no conversion is offered.
const NOT_A_CSV_TEXT =
  "Your input CSV or your result CSV is not a CSV file. Choose each one " +
  "exactly as the run used or wrote it.";
const SIGNED_RECEIPT_LABEL = "Signed receipt";

const RECORD_REFUSED_TITLE = "This record could not be used";
const KEYS_REFUSED_TITLE = "These keys could not be used";
const AGREED_TERMS_REFUSED_TITLE = "These agreed terms could not be used";
const SIGNED_RECEIPT_REFUSED_TITLE = "This signed receipt could not be used";

const TERMS_FILE_UNUSED_NOTE =
  "This file is not used: the exchange record you loaded holds the agreed " +
  "terms itself, and they are checked from there.";

const TERMS_FILE_UNUSED_UNREAD_NOTE =
  "This file is not used: such a file is used only with an exchange record " +
  "that holds no terms, and the one you loaded holds terms this version " +
  "cannot read.";

const ONE_CSV_NOTICE =
  "Supply both the input and the result to open the commitments, or neither.";

/** What is spoken of the files a new exchange's record or keys cleared, by the
 * labels of their dropzones; undefined where it cleared none, and once the page
 * holds a file in one of those dropzones again. */
function clearedSentence(
  cleared: ReadonlyArray<string> = [],
  held: ReadonlyArray<string>,
): string | undefined {
  if (cleared.length === 0 || cleared.some((label) => held.includes(label)))
    return undefined;
  const listed = new Intl.ListFormat("en-US").format(cleared);
  return `Other files on this page were cleared: ${listed}. Choose them again if you need them.`;
}

/** What a slot's dropzone speaks after the name of the file chosen: why the
 * page cannot use it, under the title `refusedTitle`, and what it cleared. */
function saidAfterName(
  refusedTitle: string,
  slot: { alert?: string; cleared?: ReadonlyArray<string> } | undefined,
  held: ReadonlyArray<string> = [],
): string | undefined {
  const said = [
    slot?.alert === undefined ? undefined : `${refusedTitle}. ${slot.alert}`,
    clearedSentence(slot?.cleared, held),
  ].filter((sentence) => sentence !== undefined);
  return said.length === 0 ? undefined : said.join(" ");
}

/** Shown at both call sites the one-CSV state reaches: the re-supply section
 * that owns the two inputs, and the work foot, where it says why a run that
 * would otherwise skip the reconstruction in silence is held back instead. The
 * screen announces it once, in a polite region of its own. */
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
function VerifyFileInput({
  kind,
  label,
  hint,
  chosenName,
  readFrom,
  alsoSaid,
  onFile,
}: {
  kind: keyof typeof DROPZONE_KINDS;
  label: string;
  hint: string;
  /** The name of the file the dropzone holds, the one thing it shows of it. */
  chosenName: string | undefined;
  /** Where the page reads the file before it names it: the choice the name was
   * read from. */
  readFrom?: FileChoice | undefined;
  /** What the choice of this file led to, spoken after its name. */
  alsoSaid?: string | undefined;
  onFile: (file: File, choice: FileChoice) => void;
}) {
  const { accept, maxSize, noun } = DROPZONE_KINDS[kind];
  const maxMb = maxSize / 1024 ** 2;
  const [refusal, setRefusal] = useState<string>();
  return (
    <div>
      <Text size="sm" fw={600}>
        {label}
      </Text>
      <Text size="xs" c="dimmed" mb={4}>
        {hint}
      </Text>
      <FileDropzone
        label={label}
        chosenName={chosenName}
        readFrom={readFrom}
        prompt="Drag the file here, or select to browse"
        maxMb={maxMb}
        onFile={(file, choice) => {
          setRefusal(undefined);
          onFile(file, choice);
        }}
        alsoSaid={alsoSaid}
        refusal={refusal}
        onReject={(rejections) =>
          setRefusal(fileRejectionMessage(rejections, { maxMb, noun, log }))
        }
        accept={[...accept]}
        maxSize={maxSize}
      />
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

/** Why the page cannot use a file, shown beside its dropzone, whose status
 * region speaks it once the file dialog has closed ({@link saidAfterName}). */
function ParseAlert({ title, message }: { title: string; message: string }) {
  return (
    <Alert
      role="presentation"
      color="error"
      title={title}
      icon={<IconAlertCircle aria-hidden />}
      mt="xs"
    >
      {/* sanitizeErrorForDisplay separates a cause chain with newlines; pre-line
          preserves them (its documented rendering contract). */}
      <span style={{ whiteSpace: "pre-line" }}>{message}</span>
    </Alert>
  );
}

/** A saved exchange whose partner values a verification can read: one that
 * pins its partner. */
interface SavedExchangeChoice {
  id: string;
  label: string;
}

/** A signing key this browser holds, as the page offers its fingerprint. */
interface HeldSigningKey {
  fingerprint: string;
  name: string;
}

type HeldSigningKeys =
  { kind: "read"; keys: Array<HeldSigningKey> } | { kind: "unreadable" };

async function readHeldSigningKeys(): Promise<HeldSigningKeys> {
  try {
    const entries = await listSigningIdentities();
    return {
      kind: "read",
      keys: entries.flatMap((entry) =>
        entry.kind === "usable"
          ? [
              {
                fingerprint: entry.identity.fingerprint,
                name: sanitizeForDisplay(entry.identity.name),
              },
            ]
          : [],
      ),
    };
  } catch (error) {
    log.warn(
      "the signing keys could not be read:",
      error instanceof Error ? error.name : typeof error,
    );
    return { kind: "unreadable" };
  }
}

/** The key the page fills in without asking: the only one held. */
function keyToFillIn(
  keys: ReadonlyArray<HeldSigningKey>,
): HeldSigningKey | undefined {
  return keys.length === 1 ? keys[0] : undefined;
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

/** The line under the box for this side's fingerprint. */
function ownFingerprintDescription(held: HeldSigningKey | undefined): string {
  return held === undefined
    ? "Find it under Signing keys on the recurring exchanges page, or run alcove signing fingerprint --identity-file FILE on your signing key file."
    : `This is the fingerprint of ${held.name}, a signing key in this browser. Replace it if another key signed this receipt, or if you are neither party.`;
}

/** The choice among the signing keys this browser holds, shown where the page
 * fills none in itself ({@link keyToFillIn}). */
function HeldKeyChoice({
  held,
  chosen,
  onChoose,
}: {
  held: HeldSigningKeys | undefined;
  chosen: HeldSigningKey | undefined;
  onChoose: (fingerprint: string) => void;
}) {
  if (held?.kind === "unreadable")
    return (
      <Text size="xs" c="dimmed">
        Your signing keys in this browser could not be read, so your fingerprint
        is not filled in. Enter it instead.
      </Text>
    );
  if (
    held === undefined ||
    held.keys.length === 0 ||
    keyToFillIn(held.keys) !== undefined
  )
    return null;
  return (
    <NativeSelect
      label="Signing key in this browser"
      description="Choose the key that signed for you to fill in your fingerprint."
      value={chosen?.fingerprint ?? ""}
      data={[
        { value: "", label: "None" },
        ...held.keys.map(({ fingerprint, name }) => ({
          value: fingerprint,
          label: `${name} (${fingerprintStart(fingerprint)})`,
        })),
      ]}
      onChange={(event) => onChoose(event.currentTarget.value)}
    />
  );
}

/** The choice of a saved exchange whose partner fingerprint is used where
 * none is entered. */
function SavedExchangeChoice({
  saved,
  chosenId,
  onChoose,
}: {
  saved: SavedExchangeChoices | undefined;
  chosenId: string;
  onChoose: (id: string) => void;
}) {
  if (saved?.kind === "unreadable")
    return (
      <Text size="xs" c="dimmed">
        Your saved exchanges could not be read, so none can be chosen here.
        Enter your partner&apos;s fingerprint instead.
      </Text>
    );
  if (saved === undefined || saved.choices.length === 0) return null;
  return (
    <NativeSelect
      label="Saved exchange"
      description="Choose the saved exchange this receipt is from to check it against the partner fingerprint that exchange holds. A fingerprint you enter below is used instead."
      value={chosenId}
      data={[
        { value: "", label: "None" },
        ...saved.choices.map(({ id, label }) => ({ value: id, label })),
      ]}
      onChange={(event) => onChoose(event.currentTarget.value)}
    />
  );
}

export function VerifyReceiptScreen() {
  const [record, setRecord] = useState<ParsedRecordState>();
  const [keys, setKeys] = useState<ParsedKeysState>();
  const [agreedTerms, setAgreedTerms] = useState<ParsedAgreedTermsState>();

  // Re-supply (optional): the retained input and result files.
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

  // The signed leg (optional): the signed receipt, and the two anchoring
  // values, one fingerprint for each party.
  const [signedOpen, setSignedOpen] = useState(false);
  const [signedRecord, setSignedRecord] = useState<ParsedSignedRecordState>();
  const [ownFingerprint, setOwnFingerprint] = useState("");
  const [heldKeys, setHeldKeys] = useState<HeldSigningKeys>();
  const [pinnedFingerprint, setPinnedFingerprint] = useState("");
  // The saved exchange whose pin anchors the partner's
  // certificate where no fingerprint is typed; "" for none.
  const [savedExchanges, setSavedExchanges] = useState<SavedExchangeChoices>();
  const [savedExchangeId, setSavedExchangeId] = useState("");

  const [verdict, setVerdict] = useState<VerdictViewModel>();
  const [signedVerdict, setSignedVerdict] = useState<SignedVerdictViewModel>();
  const [verifyError, setVerifyError] = useState<string>();
  const [verifying, setVerifying] = useState(false);
  const heldKeyChoices = heldKeys?.kind === "read" ? heldKeys.keys : [];
  const heldOwnKey = heldKeyChoices.find(
    (key) => key.fingerprint === ownFingerprint.trim(),
  );
  // The loaded files and the verdicts are held only in this page.
  useAppShellUpdateHold(
    [
      record,
      keys,
      agreedTerms,
      inputCsv,
      resultCsv,
      signedRecord,
      verdict,
      signedVerdict,
    ].some((held) => held !== undefined) ||
      (ownFingerprint !== "" && heldOwnKey === undefined) ||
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

  const headingRef = useRef<HTMLHeadingElement>(null);
  // What the focus goes to once a run settles: the fault's alert, or the
  // first verdict's title.
  const outcomeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (
      verdict !== undefined ||
      signedVerdict !== undefined ||
      verifyError !== undefined
    )
      outcomeRef.current?.focus();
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

  // The labels of the files the page holds beside the record and its keys. The
  // ref is for a read that settles after they changed.
  const held = [
    ...(agreedTerms !== undefined ? [AGREED_TERMS_LABEL] : []),
    ...(inputCsv !== undefined ? [INPUT_CSV_LABEL] : []),
    ...(resultCsv !== undefined ? [RESULT_CSV_LABEL] : []),
    ...(signedRecord !== undefined ? [SIGNED_RECEIPT_LABEL] : []),
  ];
  const heldForExchange = useRef<ReadonlyArray<string>>([]);
  useEffect(() => {
    heldForExchange.current = held;
  });

  // A newly loaded record or keys file starts a possibly different exchange, so
  // every input belonging to the previous one is cleared: the re-supplied files
  // and the agreed-terms file (which open that record's commitments and
  // re-derive its hash), and the signed receipt -- its verification consults values that repeat across
  // every run of the same partnership and are reported rather than compared,
  // so a stale receipt would otherwise be consumed beside the wrong record
  // without saying so. The two anchoring values stay: the operator reuses them
  // across a partner's exchanges, and one belonging elsewhere reaches neither
  // certificate in the record, which the verdict reports as an unmatched
  // anchor.
  //
  // Gives back the labels of the files it cleared.
  function clearExchangeScopedInputs(): ReadonlyArray<string> {
    const cleared = heldForExchange.current;
    signedRecordReads.invalidate();
    agreedTermsReads.invalidate();
    setAgreedTerms(undefined);
    setInputCsv(undefined);
    setResultCsv(undefined);
    setSignedRecord(undefined);
    return cleared;
  }

  // Where keyToFillIn gives no key the operator chooses, since nothing outside
  // the receipt says which key signed it.
  useEffect(() => {
    let current = true;
    void readHeldSigningKeys().then((read) => {
      if (!current) return;
      setHeldKeys(read);
      const only = read.kind === "read" ? keyToFillIn(read.keys) : undefined;
      if (only === undefined) return;
      invalidateVerdicts();
      setOwnFingerprint((typed) => (typed === "" ? only.fingerprint : typed));
    });
    return () => {
      current = false;
    };
  }, []);

  async function onRecordFile(file: File, choice: FileChoice) {
    const read = recordReads.next();
    invalidateVerdicts();
    const parsed = await readAndParse(file, parseRecordDocument);
    if (!recordReads.isCurrent(read)) return;
    const cleared = clearExchangeScopedInputs();
    const chosen = { file: choice, cleared };
    if (parsed.kind === "ok") setRecord({ ...chosen, record: parsed.record });
    else setRecord({ ...chosen, alert: parsed.message });
    invalidateVerdicts();
  }

  async function onKeysFile(file: File, choice: FileChoice) {
    const read = keysReads.next();
    invalidateVerdicts();
    const parsed = await readAndParse(file, parseKeysDocument);
    if (!keysReads.isCurrent(read)) return;
    const cleared = clearExchangeScopedInputs();
    const chosen = { file: choice, cleared };
    if (parsed.kind === "ok") setKeys({ ...chosen, keys: parsed.keys });
    else setKeys({ ...chosen, alert: parsed.message });
    invalidateVerdicts();
  }

  async function onAgreedTermsFile(file: File, choice: FileChoice) {
    const read = agreedTermsReads.next();
    invalidateVerdicts();
    const parsed = await readAndParse(file, parseAgreedTermsDocument);
    if (!agreedTermsReads.isCurrent(read)) return;
    const chosen = { file: choice };
    if (parsed.kind === "ok")
      setAgreedTerms({ ...chosen, agreedTerms: parsed.agreedTerms });
    else setAgreedTerms({ ...chosen, alert: parsed.message });
    invalidateVerdicts();
  }

  async function onSignedRecordFile(file: File, choice: FileChoice) {
    const read = signedRecordReads.next();
    invalidateVerdicts();
    const parsed = await readAndParse(file, parseSignedRecordDocument);
    if (!signedRecordReads.isCurrent(read)) return;
    const chosen = { file: choice };
    if (parsed.kind === "ok")
      setSignedRecord({
        ...chosen,
        record: parsed.record,
        carriedTermsSetAside: parsed.carriedTermsSetAside,
      });
    else setSignedRecord({ ...chosen, alert: parsed.message });
    invalidateVerdicts();
  }

  function onOwnFingerprint(value: string) {
    invalidateVerdicts();
    setOwnFingerprint(value);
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

  const ownProblem = pinnedFingerprintProblem(ownFingerprint);
  const pinProblem = pinnedFingerprintProblem(pinnedFingerprint);
  const recordReady = record?.record !== undefined && keys?.keys !== undefined;
  const signedReady = signedRecord?.record !== undefined;
  // A malformed fingerprint gates the run rather than reaching the verification, where
  // it would be reported as a certificate that does not match.
  // A delimiter the rule refuses gates the run rather than reading the files by
  // a delimiter nobody chose, which would report every commitment as unopened.
  const delimiterResolution = resolveCsvDelimiter(delimiterChoice);
  const csvDelimiter = delimiterResolution.ok
    ? delimiterResolution.delimiter
    : undefined;
  const inputProblem =
    ownProblem ??
    pinProblem ??
    (delimiterResolution.ok ? undefined : delimiterResolution.refusal);
  const canVerify =
    (recordReady || signedReady) && inputProblem === undefined && !verifying;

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
      const terms = await verificationTerms({
        receipt: signedRecord?.record,
        record: parsedRecord,
        agreedTermsFile: agreedTerms?.agreedTerms,
      });
      let recordReport: RecordVerificationReport | undefined;
      let recordWarnings: Array<Displayable> = [];
      if (parsedRecord !== undefined && keys?.keys !== undefined) {
        let data: Awaited<ReturnType<typeof reconstructCommittedData>>["data"] =
          {};
        if (inputCsv !== undefined && resultCsv !== undefined) {
          const inputParse = await loadCSVFileOffMainThread(
            inputCsv,
            csvDelimiter !== undefined ? { delimiter: csvDelimiter } : {},
          );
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
          recordWarnings = [...reconstructed.warnings];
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
          ownFingerprint,
        };
        signedView = await pageSignedVerdict({
          receipt: signedRecord.record,
          carriedTermsSetAside: signedRecord.carriedTermsSetAside === true,
          anchors,
          record: parsedRecord,
          recordReport,
          terms,
          agreedTermsFile: agreedTerms?.agreedTerms,
        });
      }
      // An input changed while this run was reading files and computing, so its
      // result describes inputs the page no longer holds: the edit already
      // withdrew the verdicts, and this run adds none back.
      if (!verdictGeneration.isCurrent(token)) return;
      // Both verdicts are set once both legs have run: the record verdict's
      // standing note points at the signed panel on the strength of the verdict
      // rendered beside it, never of the input supplied to produce it.
      if (recordReport !== undefined) {
        const causes = receiptTermsCauses(signedRecord);
        setVerdict(
          verdictViewModel(
            recordReport,
            recordWarnings,
            signedView !== undefined,
            causes.receiptHoldsNoPartnerTerms,
            causes.receiptTermsSetAside,
            agreedTermsCopySource(parsedRecord),
          ),
        );
      }
      if (signedView !== undefined) setSignedVerdict(signedView);
    } catch (error) {
      // The verify path is fail-safe in `@alcove/records` (every check yields a
      // status), so a throw here is an unexpected fault -- show it sanitized,
      // never raw, and only while it is still this run's inputs that faulted.
      if (verdictGeneration.isCurrent(token)) {
        setVerdict(undefined);
        setSignedVerdict(undefined);
        setVerifyError(
          isSpreadsheetFileError(error)
            ? NOT_A_CSV_TEXT
            : sanitizeErrorForDisplay(error),
        );
      }
    } finally {
      setVerifying(false);
    }
  }

  const termsFileUnused =
    agreedTerms?.agreedTerms !== undefined &&
    record?.record?.agreedTerms !== undefined;
  const termsFileUnusedNote =
    halvesSetAside(record?.record?.agreedTerms).length === 0
      ? TERMS_FILE_UNUSED_NOTE
      : TERMS_FILE_UNUSED_UNREAD_NOTE;
  const bothCsvSupplied = inputCsv !== undefined && resultCsv !== undefined;
  const oneCsvSupplied = (inputCsv !== undefined) !== (resultCsv !== undefined);
  // Every Verify button starts the same run, and only the record leg reads the
  // re-supplied CSVs, so a half-supplied pair blocks a run exactly when that leg
  // is the one that would run. A signed-record-only run never reads them.
  const oneCsvStarvesRun = recordReady && oneCsvSupplied;
  const readyLine = recordReady
    ? "Ready to verify."
    : "Ready to verify the signed receipt.";
  const oneCsvAnnouncement = useDeferredAnnouncement(
    oneCsvSupplied ? ONE_CSV_NOTICE : "",
  );
  // The focus speaks one verdict, the record's where there is one. The region
  // is empty while a run is under way, so that an unchanged verdict is spoken
  // again: at once, since a run can end before the deferred text is.
  const deferredSignedVerdict = useDeferredAnnouncement(
    !verifying && verdict !== undefined && signedVerdict !== undefined
      ? signedVerdict.headline.title
      : "",
  );
  const signedVerdictAnnouncement = verifying ? "" : deferredSignedVerdict;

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
      <VisuallyHidden
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="signed-verdict-announcement"
      >
        {signedVerdictAnnouncement}
      </VisuallyHidden>
      <p className={`${styles.small} ${styles.sub}`}>
        Check that an exchange record you kept matches the input and result
        files you kept, that the number of matches it states is the number it
        holds, and that the agreed terms give the agreed-terms hash it states.
        If both parties signed the exchange, check their signatures too. This is
        read-only and runs entirely in your browser. Nothing is uploaded.
      </p>

      <Stack gap="lg" mt="md">
        <VerifyFileInput
          kind="record"
          label="Exchange record"
          hint="The run's record: alcove-record-<time>.json"
          chosenName={record?.file.name}
          readFrom={record?.file}
          alsoSaid={saidAfterName(RECORD_REFUSED_TITLE, record, held)}
          onFile={(file, choice) => void onRecordFile(file, choice)}
        />
        {record?.alert !== undefined && (
          <ParseAlert title={RECORD_REFUSED_TITLE} message={record.alert} />
        )}

        <VerifyFileInput
          kind="json"
          label="Verification keys"
          hint="The private keys: alcove-record-<time>.keys.json"
          chosenName={keys?.file.name}
          readFrom={keys?.file}
          alsoSaid={saidAfterName(KEYS_REFUSED_TITLE, keys, held)}
          onFile={(file, choice) => void onKeysFile(file, choice)}
        />
        {keys?.alert !== undefined && (
          <ParseAlert title={KEYS_REFUSED_TITLE} message={keys.alert} />
        )}

        <VerifyFileInput
          kind="terms"
          label={AGREED_TERMS_LABEL}
          hint="Only for an exchange record an earlier version of Alcove wrote, which does not hold the terms. Your copy or your partner's: alcove-record-<time>.terms.json"
          chosenName={agreedTerms?.file.name}
          readFrom={agreedTerms?.file}
          alsoSaid={
            termsFileUnused
              ? termsFileUnusedNote
              : saidAfterName(AGREED_TERMS_REFUSED_TITLE, agreedTerms)
          }
          onFile={(file, choice) => void onAgreedTermsFile(file, choice)}
        />
        {agreedTerms?.alert !== undefined && (
          <ParseAlert
            title={AGREED_TERMS_REFUSED_TITLE}
            message={agreedTerms.alert}
          />
        )}
        {termsFileUnused && (
          <p className={styles.small}>{termsFileUnusedNote}</p>
        )}
      </Stack>

      <div className={styles.workFoot}>
        <BusyButton
          busy={verifying}
          disabled={!canVerify || oneCsvStarvesRun}
          onClick={() => void runVerify()}
        >
          Verify
        </BusyButton>
        <SpokenReadyLine
          line={
            (recordReady || signedReady) &&
            inputProblem === undefined &&
            !oneCsvStarvesRun
              ? readyLine
              : undefined
          }
        />
        <p className={styles.statusLine}>
          {!recordReady && !signedReady
            ? "Load the exchange record and its keys, or a signed receipt, to verify."
            : (inputProblem ?? readyLine)}
        </p>
        {oneCsvStarvesRun && <OneCsvNotice />}
      </div>

      <div data-testid="verdict">
        {verifyError !== undefined && (
          <FocusedAlert
            ref={outcomeRef}
            color="error"
            title="Verification could not run"
            icon={<IconAlertCircle aria-hidden />}
            mt="md"
          >
            <span style={{ whiteSpace: "pre-line" }}>{verifyError}</span>
          </FocusedAlert>
        )}
        {verdict !== undefined && (
          <Stack gap="sm" mt="md">
            <VerdictHeadline
              headline={verdict.headline}
              focusRef={outcomeRef}
            />
            <div className={styles.stateInset}>
              <HowTheExchangeEnded sentences={verdict.howTheExchangeEnded} />
              <h2 className={styles.stateLabel}>What was checked</h2>
              <Stack gap="xs">
                {verdict.commitments.map((row) => (
                  <VerdictCheckRow key={row.label} row={row} />
                ))}
                {verdict.resultSize !== undefined && (
                  <VerdictCheckRow row={verdict.resultSize} />
                )}
                <VerdictCheckRow row={verdict.termsHash} />
                {verdict.agreedTermsCopy.map((row) => (
                  <VerdictCheckRow key={row.explanation} row={row} />
                ))}
                {verdict.recordTermsNotRead !== undefined && (
                  <VerdictCheckRow row={verdict.recordTermsNotRead} />
                )}
                {verdict.recordAgainstTerms.map((row) => (
                  <VerdictCheckRow key={row.label} row={row} />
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
            <VerdictHeadline
              headline={signedVerdict.headline}
              focusRef={verdict === undefined ? outcomeRef : undefined}
            />
            <div className={styles.stateInset}>
              <HowTheExchangeEnded
                sentences={signedVerdict.howTheExchangeEnded}
              />
              <h2 className={styles.stateLabel}>
                What the signatures and certificates show
              </h2>
              <Stack gap="md">
                {signedVerdict.parties.map((party) => (
                  <SignedPartySection key={party.label} party={party} />
                ))}
                <VerdictCheckRow row={signedVerdict.termsHash} />
                {signedVerdict.agreedTermsCopy.map((row) => (
                  <VerdictCheckRow key={row.explanation} row={row} />
                ))}
                {signedVerdict.recordTermsNotRead !== undefined && (
                  <VerdictCheckRow row={signedVerdict.recordTermsNotRead} />
                )}
                {signedVerdict.recordAgainstTerms.map((row) => (
                  <VerdictCheckRow key={row.label} row={row} />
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
              Re-supply the input and result you kept to open the commitments.
              Supply them together, or neither.
            </Text>
            <VerifyFileInput
              kind="csv"
              label={INPUT_CSV_LABEL}
              hint="The input file you contributed to this exchange"
              chosenName={inputCsv?.name}
              onFile={(file) => onCsvFile(file, setInputCsv)}
            />
            <VerifyFileInput
              kind="csv"
              label={RESULT_CSV_LABEL}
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
            <div>
              <BusyButton
                busy={verifying}
                onClick={() => void runVerify()}
                disabled={!canVerify || oneCsvStarvesRun}
              >
                Verify with these files
              </BusyButton>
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
              the receipt. Enter one fingerprint for each party.
            </Text>
            <VerifyFileInput
              kind="json"
              label={SIGNED_RECEIPT_LABEL}
              hint="The receipt both parties signed: alcove-receipt-<time>.json"
              chosenName={signedRecord?.file.name}
              readFrom={signedRecord?.file}
              alsoSaid={saidAfterName(
                SIGNED_RECEIPT_REFUSED_TITLE,
                signedRecord,
              )}
              onFile={(file, choice) => void onSignedRecordFile(file, choice)}
            />
            {signedRecord?.alert !== undefined && (
              <ParseAlert
                title={SIGNED_RECEIPT_REFUSED_TITLE}
                message={signedRecord.alert}
              />
            )}
            <PartyFingerprintFields
              own={{
                value: ownFingerprint,
                onChange: onOwnFingerprint,
                description: ownFingerprintDescription(heldOwnKey),
                problem: ownProblem,
              }}
              partner={{
                value: pinnedFingerprint,
                onChange: onPinnedFingerprint,
                description:
                  "If your side pinned your partner's fingerprint, a signed run's results show it as Your partner's fingerprint, and alcove.yaml holds it as signing.partner_fingerprint.",
                problem: pinProblem,
              }}
              beforeOwn={
                <HeldKeyChoice
                  held={heldKeys}
                  chosen={heldOwnKey}
                  onChoose={onOwnFingerprint}
                />
              }
              beforePartner={
                <SavedExchangeChoice
                  saved={savedExchanges}
                  chosenId={savedExchangeId}
                  onChoose={onSavedExchange}
                />
              }
            />
            <div>
              <BusyButton
                busy={verifying}
                onClick={() => void runVerify()}
                disabled={!canVerify || oneCsvStarvesRun}
              >
                Verify with signed receipt
              </BusyButton>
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

/**
 * A verdict's headline. Its title is spoken because it is focused, or by the
 * signed verdict's own region where the focus goes to the record's, so the box
 * is no live region.
 */
function VerdictHeadline({
  headline: { tone, title, detail },
  focusRef,
}: {
  headline: VerdictViewModel["headline"];
  focusRef: Ref<HTMLSpanElement> | undefined;
}) {
  const spokenTitle = (
    <span ref={focusRef} tabIndex={-1}>
      {title}
    </span>
  );
  return (
    <Alert
      color={TONE_COLOR[tone]}
      role="none"
      icon={toneIcon(tone)}
      title={spokenTitle}
    >
      {detail}
    </Alert>
  );
}

/** The facts a record states of its run, where it states any. */
function HowTheExchangeEnded({
  sentences,
}: {
  sentences: VerdictViewModel["howTheExchangeEnded"];
}) {
  if (sentences.length === 0) return null;
  return (
    <>
      <h2 className={styles.stateLabel}>How the exchange ended</h2>
      <Stack gap="xs" mb="md">
        {sentences.map((sentence) => (
          <Text key={sentence} size="sm">
            {sentence}
          </Text>
        ))}
      </Stack>
    </>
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
