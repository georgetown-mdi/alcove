import { useId, useLayoutEffect, useRef, useState } from "react";

import {
  Button,
  Checkbox,
  FileButton,
  Group,
  Stack,
  Text,
  Textarea,
} from "@mantine/core";

import { UsageError } from "@alcove/errors/errors";
import { isDisclosedToPartner } from "@alcove/linkage-terms/metadata";

import {
  MAKE_TERMS_UPDATE_LABEL,
  SENT_COLUMNS_LABEL,
  TERMS_UPDATE_COPY_LABEL,
} from "@psi/termsUpdateLabels";
import {
  ManagedTermsUpdateRefusedError,
  applyManagedTermsUpdate,
  makeManagedTermsUpdate,
  managedTermsUpdateRefusal,
  readManagedTermsUpdate,
  saveManagedSentColumns,
} from "@psi/managed/managedTermsUpdate";
import {
  managedMetadataForSending,
  managedSentColumnsEditable,
  newColumnChoiceOffered,
} from "@psi/managed/managedRecordTerms";
import { BusyButton } from "@components/BusyButton";
import { ColumnName } from "@components/ColumnName";
import { CopyRow } from "@exchange/RunSurface";
import { DATA_FILE_ACCEPT } from "@components/csvIntake";
import { triggerBlobDownload } from "@components/blobDownload";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";
import { whenDiagnostic } from "@utils/diagnostics";

import styles from "@styles/app.module.css";

import {
  ACCEPT_TERMS_CHANGE_LABEL,
  DECLINE_TERMS_CHANGE_LABEL,
  termsLead,
} from "./managedTermsChangeModel";
import {
  APPLY_TERMS_UPDATE_LABEL,
  APPLY_TERMS_UPDATE_TEXT,
  CHANGE_TERMS_TITLE,
  CHECK_FILE_FOR_NEW_COLUMNS_LABEL,
  DOWNLOAD_TERMS_UPDATE_FILE_LABEL,
  MATCHING_COLUMN_NOTE,
  NEW_COLUMNS_FILE_UNREADABLE_TEXT,
  NEW_COLUMN_NOTE,
  NO_DECLARED_COLUMNS_IN_FOLDER_TEXT,
  NO_DECLARED_COLUMNS_TEXT,
  NO_NEW_COLUMNS_TEXT,
  OPEN_TERMS_UPDATE_FILE_LABEL,
  OVERLONG_NEW_COLUMN_NOTE,
  READ_TERMS_UPDATE_LABEL,
  SAVE_SENT_COLUMNS_LABEL,
  SEND_TERMS_UPDATE_LABEL,
  SEND_TERMS_UPDATE_TEXT,
  SENT_COLUMNS_CHECK_TEXT,
  SENT_COLUMNS_FAILURE_TEXT,
  SENT_COLUMNS_REFUSED_TEXT,
  SENT_COLUMNS_SAVED_TEXT,
  SENT_COLUMNS_TEXT,
  TERMS_UPDATE_COPY_HINT,
  TERMS_UPDATE_FILE_LABEL,
  TERMS_UPDATE_FILE_NOTE,
  TERMS_UPDATE_FILE_REFUSAL_TEXT,
  TERMS_UPDATE_INPUT_LABEL,
  TERMS_UPDATE_MADE_TEXT,
  TERMS_UPDATE_NOT_MADE_TEXT,
  TERMS_UPDATE_WITHHELD_TEXT,
  UNDECLARED_MATCHING_COLUMN_NOTE,
  inputFileNewColumns,
  newColumnNameOverlong,
  readTermsUpdateFile,
  sentColumnNote,
  sentColumnsSummary,
  termsUpdateAppliedText,
  termsUpdateFileContent,
  termsUpdateFileName,
  termsUpdateNotAppliedText,
} from "./managedTermsUpdateModel";
import { SectionStatus, SettingsSection } from "./SettingsSection";
import { ManagedMatchingChange } from "./ManagedMatchingChange";
import { ManagedTermsReviewBody } from "./ManagedTermsReview";
import { managedTermsChangeSummary } from "./managedTermsSummaryRows";
import { useInputFileColumns } from "./useInputFileColumns";
import { useManagedTermsReview } from "./useManagedTermsReview";

import type { ColumnMetadata } from "@alcove/linkage-terms/metadata";
import type { InputFileColumns } from "./useInputFileColumns";
import type { ManagedInputSource } from "@psi/managed/managedInputHandle";
import type { ManagedTermsDecision } from "@psi/managed/managedTermsDecision";
import type { ManagedTermsUpdateReading } from "@psi/managed/managedTermsUpdate";
import type { RefObject } from "react";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

/** How the last save of the column choice ended. */
type SentColumnsSave = "saved" | "refused" | "failed";

/**
 * Changing a saved exchange's terms between runs: the columns this party
 * sends, what the exchange matches on, the terms update that tells the partner,
 * and applying the partner's.
 * Each control stays offered while a run is in flight. `onChanged` is told
 * once the stored exchange changed, so the page reads it again.
 */
export function ManagedTermsUpdate({
  record,
  onChanged,
}: {
  record: RunnableManagedExchangeRecord;
  onChanged: () => void;
}) {
  const refusal = managedTermsUpdateRefusal(record, Date.now());
  const [save, setSave] = useState<SentColumnsSave>();
  const columnsShown = managedSentColumnsEditable(record.exchangeFile);
  const inputFile = useInputFileColumns(record, columnsShown);
  const withheld = refusal !== null && (
    <p className={styles.small}>{TERMS_UPDATE_WITHHELD_TEXT[refusal]}</p>
  );
  // With no column to choose and no update to make or apply, only a refused
  // save leaves a line to open to.
  if (refusal !== null && !columnsShown && save !== "refused")
    return (
      <div className={styles.callout}>
        <h2 className={styles.eyebrow}>{CHANGE_TERMS_TITLE}</h2>
        {withheld}
      </div>
    );
  return (
    <div className={styles.callout}>
      <SettingsSection
        title={CHANGE_TERMS_TITLE}
        summary={
          columnsShown ? sentColumnsSummary(record.exchangeFile) : undefined
        }
        notices={withheld}
      >
        <SectionStatus>
          {save === "refused" && (
            <p className={styles.small}>
              {columnsShown
                ? `${SENT_COLUMNS_REFUSED_TEXT} ${SENT_COLUMNS_CHECK_TEXT}`
                : SENT_COLUMNS_REFUSED_TEXT}
            </p>
          )}
        </SectionStatus>
        {columnsShown && (
          <SentColumnsEditor
            record={record}
            inputFile={inputFile}
            lastSave={save}
            onSave={setSave}
            onChanged={onChanged}
          />
        )}
        {refusal === null && (
          <>
            <ManagedMatchingChange record={record} onChanged={onChanged} />
            <SendTermsUpdate record={record} />
            <ApplyTermsUpdate
              record={record}
              onApplied={() => {
                setSave(undefined);
                onChanged();
              }}
            />
          </>
        )}
      </SettingsSection>
    </div>
  );
}

/**
 * The column choice, held as the changes made to the stored one: a re-read
 * that changes the stored columns drops a choice they took on or that is not
 * offered any more, and leaves the Save button, its focus, and its status
 * region in place. The input file's columns
 * the exchange does not declare follow the declared ones, unticked. `lastSave`
 * is how the last save ended; `onSave` is told how one ended, or `undefined`
 * once a new choice or save replaces it.
 */
function SentColumnsEditor({
  record,
  inputFile,
  lastSave,
  onSave,
  onChanged,
}: {
  record: RunnableManagedExchangeRecord;
  inputFile: InputFileColumns;
  lastSave: SentColumnsSave | undefined;
  onSave: (save: SentColumnsSave | undefined) => void;
  onChanged: () => void;
}) {
  const { newColumns, noneDeclared } = inputFileNewColumns(
    record.exchangeFile,
    inputFile.columns,
  );
  const isNew = new Set(newColumns.map((column) => column.name));
  const storedColumns = managedMetadataForSending(record.exchangeFile);
  const columns = [...storedColumns, ...newColumns];
  const choiceOffered = (column: ColumnMetadata): boolean =>
    !isNew.has(column.name) || newColumnChoiceOffered(column);
  const listed = new Set(columns.map((column) => column.name));
  const [chosen, setChanges] = useState<ReadonlyMap<string, boolean>>(
    new Map(),
  );
  const stored = JSON.stringify(storedColumns);
  const [choiceOver, setChoiceOver] = useState(stored);
  if (choiceOver !== stored) {
    setChoiceOver(stored);
    const held = new Map(columns.map((column) => [column.name, column]));
    setChanges(
      new Map(
        [...chosen].filter(([name, sent]) => {
          const column = held.get(name);
          return (
            column === undefined ||
            (choiceOffered(column) && isDisclosedToPartner(column) !== sent)
          );
        }),
      ),
    );
  }
  // A choice for a column the file no longer lists is kept, and not saved.
  const changes = new Map([...chosen].filter(([name]) => listed.has(name)));
  const [busy, setBusy] = useState(false);
  const unchanged = changes.size === 0;
  useAppShellUpdateHold(!unchanged, "edits");

  function toggle(column: ColumnMetadata, sent: boolean): void {
    const next = new Map(chosen);
    if (sent === isDisclosedToPartner(column)) next.delete(column.name);
    else next.set(column.name, sent);
    setChanges(next);
    onSave(undefined);
  }

  async function save(): Promise<void> {
    setBusy(true);
    onSave(undefined);
    try {
      await saveManagedSentColumns(record.id, changes, [...isNew]);
      onSave("saved");
      onChanged();
    } catch (error) {
      whenDiagnostic(() => console.error(error));
      const refused = error instanceof UsageError;
      onSave(refused ? "refused" : "failed");
      if (refused) onChanged();
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className={styles.fieldset}>
      <legend>{SENT_COLUMNS_LABEL}</legend>
      <p className={styles.small}>{SENT_COLUMNS_TEXT}</p>
      {storedColumns.some(({ role }) => role === "linkage") && (
        <p className={styles.small}>{MATCHING_COLUMN_NOTE}</p>
      )}
      <Stack gap="xs" mt="xs">
        {columns.map((column) =>
          choiceOffered(column) ? (
            <Checkbox
              key={column.name}
              label={<ColumnName name={column.name} />}
              description={
                !isNew.has(column.name)
                  ? sentColumnNote(column)
                  : newColumnNameOverlong(column)
                    ? OVERLONG_NEW_COLUMN_NOTE
                    : NEW_COLUMN_NOTE
              }
              disabled={isNew.has(column.name) && newColumnNameOverlong(column)}
              checked={changes.get(column.name) ?? isDisclosedToPartner(column)}
              onChange={(event) => toggle(column, event.currentTarget.checked)}
            />
          ) : (
            <Checkbox
              key={column.name}
              label={<ColumnName name={column.name} />}
              description={UNDECLARED_MATCHING_COLUMN_NOTE}
              checked={isDisclosedToPartner(column)}
              disabled
              readOnly
            />
          ),
        )}
      </Stack>
      {inputFile.choose !== undefined ? (
        <NewColumnsFile
          choose={inputFile.choose}
          status={
            inputFile.chosenRefusal ??
            (inputFile.chosenUnreadable
              ? NEW_COLUMNS_FILE_UNREADABLE_TEXT
              : noneDeclared
                ? NO_DECLARED_COLUMNS_TEXT
                : inputFile.chosenHadNoNewColumns
                  ? NO_NEW_COLUMNS_TEXT
                  : undefined)
          }
        />
      ) : (
        <SectionStatus>
          {noneDeclared && (
            <p className={styles.small}>{NO_DECLARED_COLUMNS_IN_FOLDER_TEXT}</p>
          )}
        </SectionStatus>
      )}
      <BusyButton
        mt="sm"
        variant="default"
        busy={busy}
        disabled={unchanged}
        onClick={() => void save()}
      >
        {SAVE_SENT_COLUMNS_LABEL}
      </BusyButton>
      <SectionStatus>
        {(lastSave === "saved" || lastSave === "failed") && (
          <p className={styles.small}>
            {lastSave === "saved"
              ? SENT_COLUMNS_SAVED_TEXT
              : SENT_COLUMNS_FAILURE_TEXT}
          </p>
        )}
      </SectionStatus>
    </fieldset>
  );
}

/** The file control that lists a chosen file's new columns, and what the
 * last file chosen came to where it listed none. */
function NewColumnsFile({
  choose,
  status,
}: {
  choose: (file: File) => Promise<void>;
  status: string | undefined;
}) {
  const [reading, setReading] = useState(false);
  const resetFileChoice = useRef<() => void>(null);
  return (
    <div>
      <FileButton
        accept={DATA_FILE_ACCEPT}
        resetRef={resetFileChoice}
        disabled={reading}
        onChange={(file) => {
          resetFileChoice.current?.();
          if (file === null) return;
          setReading(true);
          void choose(file).finally(() => setReading(false));
        }}
      >
        {(props) => (
          <BusyButton {...props} mt="sm" variant="subtle" busy={reading}>
            {CHECK_FILE_FOR_NEW_COLUMNS_LABEL}
          </BusyButton>
        )}
      </FileButton>
      <SectionStatus>
        {!reading && status !== undefined && (
          <p className={styles.small}>{status}</p>
        )}
      </SectionStatus>
    </div>
  );
}

function SendTermsUpdate({
  record,
}: {
  record: RunnableManagedExchangeRecord;
}) {
  const [made, setMade] = useState<{
    record: RunnableManagedExchangeRecord;
    update: string;
    at: Date;
  }>();
  const [failed, setFailed] = useState<{
    record: RunnableManagedExchangeRecord;
    message: string;
  }>();

  async function make(): Promise<void> {
    setMade(undefined);
    setFailed(undefined);
    try {
      setMade({
        record,
        update: await makeManagedTermsUpdate(record),
        at: new Date(),
      });
    } catch (error) {
      whenDiagnostic(() => console.error(error));
      setFailed({
        record,
        message:
          error instanceof ManagedTermsUpdateRefusedError
            ? TERMS_UPDATE_WITHHELD_TEXT[error.refusal]
            : TERMS_UPDATE_NOT_MADE_TEXT,
      });
    }
  }

  return (
    <div>
      <h3>{SEND_TERMS_UPDATE_LABEL}</h3>
      <p className={styles.small}>{SEND_TERMS_UPDATE_TEXT}</p>
      <Button variant="default" onClick={() => void make()}>
        {MAKE_TERMS_UPDATE_LABEL}
      </Button>
      <SectionStatus>
        {failed?.record === record && (
          <p className={styles.small}>{failed.message}</p>
        )}
        {made?.record === record && (
          <p className={styles.small}>{TERMS_UPDATE_MADE_TEXT}</p>
        )}
      </SectionStatus>
      {made?.record === record && (
        <>
          <CopyRow
            label={TERMS_UPDATE_COPY_LABEL}
            hint={TERMS_UPDATE_COPY_HINT}
            value={made.update}
          />
          <TermsUpdateFileDownload update={made.update} at={made.at} />
        </>
      )}
    </div>
  );
}

/** A made update as a file, beside its copy text: a labelled action that
 * saves `update`, made at `at`, under the name `alcove terms update` gives
 * one. */
function TermsUpdateFileDownload({ update, at }: { update: string; at: Date }) {
  const noteId = useId();
  return (
    <div className={styles.copyRow}>
      <span className={styles.copyLabel}>{TERMS_UPDATE_FILE_LABEL}</span>
      <div>
        <Button
          variant="default"
          aria-describedby={noteId}
          onClick={() =>
            triggerBlobDownload(
              termsUpdateFileName(at),
              termsUpdateFileContent(update),
              "text/plain",
            )
          }
        >
          {DOWNLOAD_TERMS_UPDATE_FILE_LABEL}
        </Button>
        <Text id={noteId} size="sm" mt={4}>
          {TERMS_UPDATE_FILE_NOTE}
        </Text>
      </div>
    </div>
  );
}

/**
 * The partner's terms update: pasted or opened from a file, whose text then
 * goes to the box and the same check, against this exchange, its change shown,
 * and saved on Accept. A checked update's text takes the focus from the button
 * it replaces, and the section's heading takes it from Accept and Decline;
 * a status region says every other outcome. A reading, and what a read or an
 * Accept reports, stand only while the text they were for is the text in the
 * box.
 * The partner's column names and terms values arrive raw and are escaped
 * where they are shown.
 */
function ApplyTermsUpdate({
  record,
  onApplied,
}: {
  record: RunnableManagedExchangeRecord;
  onApplied: () => void;
}) {
  const [pasted, setPasted] = useState("");
  useAppShellUpdateHold(pasted !== "", "edits");
  const [reading, setReading] = useState<{
    record: RunnableManagedExchangeRecord;
    pasted: string;
    update: ManagedTermsUpdateReading;
  }>();
  const [busy, setBusy] = useState(false);
  const [reported, setReported] = useState<{
    pasted: string;
    message: string;
  }>();
  const shown =
    reading?.record === record && reading.pasted === pasted
      ? reading.update
      : undefined;
  const status = reported?.pasted === pasted ? reported.message : undefined;

  const resetFileChoice = useRef<() => void>(null);
  const leadRef = useRef<HTMLHeadingElement>(null);
  const readingRef = useRef<HTMLParagraphElement>(null);
  const isShown = shown !== undefined;
  const wasShown = useRef(isShown);
  // A layout effect, so the focus does not rest on the heading above a removed
  // button first. Focus the person has moved elsewhere stays there.
  useLayoutEffect(() => {
    if (wasShown.current === isShown) return;
    wasShown.current = isShown;
    if (document.activeElement !== document.body) return;
    (isShown ? readingRef : leadRef).current?.focus();
  }, [isShown]);

  async function check(text: string): Promise<void> {
    setBusy(true);
    setReading(undefined);
    setReported(undefined);
    try {
      setReading({
        record,
        pasted: text,
        update: await readManagedTermsUpdate(record, text),
      });
    } catch (error) {
      whenDiagnostic(() => console.error(error));
      setReported({ pasted: text, message: termsUpdateNotAppliedText(error) });
    } finally {
      setBusy(false);
    }
  }

  async function openFile(file: File): Promise<void> {
    resetFileChoice.current?.();
    setBusy(true);
    setReading(undefined);
    setReported(undefined);
    const fileRead = await readTermsUpdateFile(file);
    if (fileRead.kind !== "text") {
      setReported({
        pasted,
        message: TERMS_UPDATE_FILE_REFUSAL_TEXT[fileRead.kind],
      });
      setBusy(false);
      return;
    }
    setPasted(fileRead.contents);
    await check(fileRead.contents);
  }

  async function accept(
    update: ManagedTermsUpdateReading,
    decision: ManagedTermsDecision,
    source: ManagedInputSource | undefined,
  ): Promise<void> {
    const text = pasted;
    setBusy(true);
    setReported(undefined);
    try {
      await applyManagedTermsUpdate(record.id, update, decision, source);
      setReading(undefined);
      setPasted("");
      setReported({ pasted: "", message: termsUpdateAppliedText(update) });
      onApplied();
    } catch (error) {
      whenDiagnostic(() => console.error(error));
      setReported({ pasted: text, message: termsUpdateNotAppliedText(error) });
    } finally {
      setBusy(false);
    }
  }

  function decline(): void {
    setReading(undefined);
    setPasted("");
    setReported(undefined);
  }

  return (
    <div>
      <h3 ref={leadRef} tabIndex={-1}>
        {APPLY_TERMS_UPDATE_LABEL}
      </h3>
      <p className={styles.small}>{APPLY_TERMS_UPDATE_TEXT}</p>
      <Textarea
        label={TERMS_UPDATE_INPUT_LABEL}
        autosize
        minRows={2}
        maxRows={6}
        value={pasted}
        onChange={(event) => setPasted(event.currentTarget.value)}
      />
      {shown === undefined ? (
        <Group mt="sm">
          <BusyButton
            variant="default"
            busy={busy}
            disabled={pasted.trim() === ""}
            onClick={() => void check(pasted)}
          >
            {READ_TERMS_UPDATE_LABEL}
          </BusyButton>
          <FileButton
            resetRef={resetFileChoice}
            disabled={busy}
            onChange={(file) => {
              if (file !== null) void openFile(file);
            }}
          >
            {(props) => (
              <Button {...props} variant="subtle">
                {OPEN_TERMS_UPDATE_FILE_LABEL}
              </Button>
            )}
          </FileButton>
        </Group>
      ) : (
        <TermsUpdateReview
          key={shown.encoded}
          record={record}
          update={shown}
          busy={busy}
          leadRef={readingRef}
          onAccept={(decision, source) => accept(shown, decision, source)}
          onDecline={decline}
        />
      )}
      <SectionStatus>
        {status !== undefined && <p className={styles.small}>{status}</p>}
      </SectionStatus>
    </div>
  );
}

/** A checked update under review, with Accept where it can be accepted, and
 * Decline. */
function TermsUpdateReview({
  record,
  update,
  busy,
  leadRef,
  onAccept,
  onDecline,
}: {
  record: RunnableManagedExchangeRecord;
  update: ManagedTermsUpdateReading;
  busy: boolean;
  /** The text above the change, which takes the focus once it is shown. */
  leadRef: RefObject<HTMLParagraphElement | null>;
  /** Settles once the answer is saved or refused. */
  onAccept: (
    decision: ManagedTermsDecision,
    source: ManagedInputSource | undefined,
  ) => Promise<void>;
  onDecline: () => void;
}) {
  const review = useManagedTermsReview(record, update.decision.write);
  const { offered, source } = review;
  return (
    <div>
      <p className={styles.small} ref={leadRef} tabIndex={-1}>
        {termsLead(
          managedTermsChangeSummary(update.decision).differs
            ? "update"
            : "update-unchanged",
          offered !== undefined,
          update.matchingKeyTurnedOff,
        )}
      </p>
      <ManagedTermsReviewBody delta={update.delta} review={review} />
      <Group mt="sm">
        {offered !== undefined && (
          <BusyButton
            busy={busy}
            onClick={() =>
              void onAccept(offered, source).then(() => review.reread())
            }
          >
            {ACCEPT_TERMS_CHANGE_LABEL}
          </BusyButton>
        )}
        <BusyButton variant="default" disabled={busy} onClick={onDecline}>
          {DECLINE_TERMS_CHANGE_LABEL}
        </BusyButton>
      </Group>
    </div>
  );
}
