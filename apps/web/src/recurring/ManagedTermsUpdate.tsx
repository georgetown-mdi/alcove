import { useId, useRef, useState } from "react";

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
import { isDisclosedToPartner } from "@alcove/core/config/metadata";
import { termsDeltaSections } from "@alcove/core/termsDeltaDisplay";

import {
  MAKE_TERMS_UPDATE_LABEL,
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
  managedMetadataLabelingRows,
  managedOfferedSentColumns,
  managedSentColumnsEditable,
  sentColumnChoiceOffered,
} from "@psi/managed/managedRecordTerms";
import { ColumnName } from "@components/ColumnName";
import { CopyRow } from "@exchange/RunSurface";
import { TermsChangeDelta } from "@components/TermsChangeDelta";
import { triggerBlobDownload } from "@components/blobDownload";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";
import { whenDiagnostic } from "@utils/diagnostics";

import styles from "@styles/app.module.css";

import {
  ACCEPT_TERMS_CHANGE_LABEL,
  DECLINE_TERMS_CHANGE_LABEL,
} from "./managedTermsChangeModel";
import {
  APPLY_TERMS_UPDATE_LABEL,
  APPLY_TERMS_UPDATE_TEXT,
  CHANGE_TERMS_TITLE,
  DOWNLOAD_TERMS_UPDATE_FILE_LABEL,
  MATCHING_COLUMN_NOTE,
  OPEN_TERMS_UPDATE_FILE_LABEL,
  READ_TERMS_UPDATE_LABEL,
  SAVE_SENT_COLUMNS_LABEL,
  SEND_TERMS_UPDATE_LABEL,
  SEND_TERMS_UPDATE_TEXT,
  SENT_COLUMNS_FAILURE_TEXT,
  SENT_COLUMNS_LABEL,
  SENT_COLUMNS_SAVED_TEXT,
  SENT_COLUMNS_TEXT,
  TERMS_UPDATE_COPY_HINT,
  TERMS_UPDATE_FILE_LABEL,
  TERMS_UPDATE_FILE_NOTE,
  TERMS_UPDATE_FILE_REFUSAL_TEXT,
  TERMS_UPDATE_INPUT_LABEL,
  TERMS_UPDATE_NOT_MADE_TEXT,
  TERMS_UPDATE_WITHHELD_TEXT,
  readTermsUpdateFile,
  sentColumnNote,
  termsUpdateAppliedText,
  termsUpdateFileContent,
  termsUpdateFileName,
  termsUpdateNotAppliedText,
  termsUpdateReadingText,
} from "./managedTermsUpdateModel";

import type { ManagedTermsUpdateReading } from "@psi/managed/managedTermsUpdate";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

/**
 * Changing a saved exchange's terms between runs: the columns this party
 * sends, the terms update that tells the partner, and applying the partner's.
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
  const storedKey = sentColumnsKey(storedSentColumns(record));
  const [savedKey, setSavedKey] = useState<string>();
  const [saveFailed, setSaveFailed] = useState(false);
  return (
    <div className={styles.callout}>
      <h2 className={styles.eyebrow}>{CHANGE_TERMS_TITLE}</h2>
      {managedSentColumnsEditable(record.exchangeFile) && (
        <SentColumnsEditor
          key={sentColumnChoicesKey(record)}
          record={record}
          saved={savedKey === storedKey}
          saveFailed={saveFailed}
          onSaved={(key) => {
            setSavedKey(key);
            onChanged();
          }}
          onSaveFailed={(error) => {
            setSaveFailed(true);
            if (error instanceof UsageError) onChanged();
          }}
          onSaveFailureCleared={() => setSaveFailed(false)}
        />
      )}
      {refusal !== null ? (
        <p className={styles.small}>{TERMS_UPDATE_WITHHELD_TEXT[refusal]}</p>
      ) : (
        <>
          <SendTermsUpdate record={record} />
          <ApplyTermsUpdate record={record} onApplied={onChanged} />
        </>
      )}
    </div>
  );
}

function sentColumnsKey(names: ReadonlyArray<string>): string {
  return JSON.stringify(names);
}

function storedSentColumns(
  record: RunnableManagedExchangeRecord,
): Array<string> {
  return managedOfferedSentColumns(record.exchangeFile)
    .filter(isDisclosedToPartner)
    .map((column) => column.name);
}

/** Each column's stored send choice, and whether it is offered. */
function sentColumnChoicesKey(record: RunnableManagedExchangeRecord): string {
  return JSON.stringify(
    managedMetadataLabelingRows(record.exchangeFile).map((column) => [
      column.name,
      sentColumnChoiceOffered(column),
      isDisclosedToPartner(column),
    ]),
  );
}

/**
 * The column choice, seeded from the stored set: the caller keys it on
 * {@link sentColumnChoicesKey}, so a re-read that changes the choices starts
 * them again. `saved` states the stored set is the one this page last saved.
 * The caller holds `saveFailed`, so the message stays beside the choices a
 * refused save reads again.
 */
function SentColumnsEditor({
  record,
  saved,
  saveFailed,
  onSaved,
  onSaveFailed,
  onSaveFailureCleared,
}: {
  record: RunnableManagedExchangeRecord;
  saved: boolean;
  saveFailed: boolean;
  onSaved: (key: string) => void;
  onSaveFailed: (error: unknown) => void;
  onSaveFailureCleared: () => void;
}) {
  const columns = managedMetadataLabelingRows(record.exchangeFile);
  const stored = storedSentColumns(record);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set(stored));
  const [busy, setBusy] = useState(false);
  const unchanged =
    chosen.size === stored.length && stored.every((name) => chosen.has(name));
  useAppShellUpdateHold(!unchanged, "edits");
  const savedStatus = saved && unchanged ? SENT_COLUMNS_SAVED_TEXT : undefined;
  const shownStatus = saveFailed ? SENT_COLUMNS_FAILURE_TEXT : savedStatus;

  function toggle(name: string, sent: boolean): void {
    const next = new Set(chosen);
    if (sent) next.add(name);
    else next.delete(name);
    setChosen(next);
    onSaveFailureCleared();
  }

  async function save(): Promise<void> {
    setBusy(true);
    onSaveFailureCleared();
    const sent = columns
      .filter((column) => chosen.has(column.name))
      .map((column) => column.name);
    try {
      await saveManagedSentColumns(record.id, {
        offered: columns
          .filter(sentColumnChoiceOffered)
          .map((column) => column.name),
        sent,
      });
      onSaved(sentColumnsKey(sent));
    } catch (error) {
      whenDiagnostic(() => console.error(error));
      onSaveFailed(error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className={styles.fieldset}>
      <legend>{SENT_COLUMNS_LABEL}</legend>
      <p className={styles.small}>{SENT_COLUMNS_TEXT}</p>
      <Stack gap="xs" mt="xs">
        {columns.map((column) =>
          sentColumnChoiceOffered(column) ? (
            <Checkbox
              key={column.name}
              label={<ColumnName name={column.name} />}
              description={sentColumnNote(column)}
              checked={chosen.has(column.name)}
              onChange={(event) =>
                toggle(column.name, event.currentTarget.checked)
              }
            />
          ) : (
            <Checkbox
              key={column.name}
              label={<ColumnName name={column.name} />}
              description={MATCHING_COLUMN_NOTE}
              checked={isDisclosedToPartner(column)}
              disabled
              readOnly
            />
          ),
        )}
      </Stack>
      <Button
        mt="sm"
        variant="default"
        loading={busy}
        disabled={unchanged}
        onClick={() => void save()}
      >
        {SAVE_SENT_COLUMNS_LABEL}
      </Button>
      {shownStatus !== undefined && (
        <p className={styles.small} role="status">
          {shownStatus}
        </p>
      )}
    </fieldset>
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
      <p className={styles.calloutLead}>{SEND_TERMS_UPDATE_LABEL}</p>
      <p className={styles.small}>{SEND_TERMS_UPDATE_TEXT}</p>
      <Button variant="default" onClick={() => void make()}>
        {MAKE_TERMS_UPDATE_LABEL}
      </Button>
      {failed?.record === record && (
        <p className={styles.small}>{failed.message}</p>
      )}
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
 * and saved on Accept. A reading, and what a read or an Accept reports, stand
 * only while the text they were for is the text in the box.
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

  async function accept(update: ManagedTermsUpdateReading): Promise<void> {
    const text = pasted;
    setBusy(true);
    setReported(undefined);
    try {
      await applyManagedTermsUpdate(record.id, update);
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
      <p className={styles.calloutLead}>{APPLY_TERMS_UPDATE_LABEL}</p>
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
          <Button
            variant="default"
            loading={busy}
            disabled={pasted.trim() === ""}
            onClick={() => void check(pasted)}
          >
            {READ_TERMS_UPDATE_LABEL}
          </Button>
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
        <div>
          <p className={styles.small}>
            {termsUpdateReadingText(
              shown,
              termsDeltaSections(shown.delta).length !== 0,
            )}
          </p>
          <TermsChangeDelta delta={shown.delta} escaped={false} />
          <Group mt="sm">
            <Button loading={busy} onClick={() => void accept(shown)}>
              {ACCEPT_TERMS_CHANGE_LABEL}
            </Button>
            <Button variant="default" disabled={busy} onClick={decline}>
              {DECLINE_TERMS_CHANGE_LABEL}
            </Button>
          </Group>
        </div>
      )}
      {status !== undefined && (
        <p className={styles.small} role="status">
          {status}
        </p>
      )}
    </div>
  );
}
