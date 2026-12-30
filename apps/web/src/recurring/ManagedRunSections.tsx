import { useState } from "react";

import { Alert, Button } from "@mantine/core";
import { Link } from "@tanstack/react-router";

import { COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { dateLabel } from "@psi/formatting";
import { deriveManagedBackupState } from "@psi/managed/managedBackupState";

import { BusyButton } from "@components/BusyButton";
import styles from "@styles/app.module.css";
import { useHashTarget } from "@components/useHashTarget";

import {
  COMMAND_LINE_LEAVES_ACCOUNTING_NOTE,
  RUN_IN_FLIGHT_EXPORT_NOTE,
  runElsewhereNotice,
} from "./managedCronExportModel";
import {
  WORKING_FOLDER_GRANT_NOTE,
  WORKING_FOLDER_SCOPE_NOTE,
} from "./scheduleEntryModel";
import { MANAGED_BACKUP_SECTION_ID } from "./managedSectionIds";
import { attendedFolderWriteNote } from "./attendedFolderWriteModel";

import type {
  ManagedBackupLocation,
  ManagedBackupMarker,
} from "@psi/managed/managedBackupState";
import type { AttendedFolderWrite } from "./attendedFolderWriteModel";
import type { BackupMissingDisclosureNote } from "./disclosureAccountingModel";

/** Where the latest backup is, appended to the backed-up line; empty where the
 * marker stands for an imported file. */
function backupLocationClause(
  savedAs: ManagedBackupLocation | undefined,
): string {
  if (savedAs === undefined) return "";
  if (savedAs.kind === "downloaded")
    return `, downloaded as ${savedAs.fileName}`;
  return savedAs.folderName === undefined
    ? `, written to the folder as ${savedAs.fileName}`
    : `, written to the folder ${savedAs.folderName} as ${savedAs.fileName}`;
}

/** What the panel says where the exchange has a signing key. */
export const BACKUP_LEAVES_SIGNING_KEY_NOTE =
  "The signing key is not in this file. To run the exchange on another " +
  "device, load the key there from its own file.";

interface BackupPanelProps {
  marker: ManagedBackupMarker | undefined;
  busy: boolean;
  failed: boolean;
  /** Whether a run of this exchange is in flight in any context. The download
   * stays offered, with a note, as the command-line export's does: the run
   * replaces the secret the file holds ({@link RUN_IN_FLIGHT_EXPORT_NOTE}). */
  runInFlight: boolean;
  /** Whether this copy has a schedule on, which the notice beside the download
   * names. */
  scheduleOn: boolean;
  /** Whether the exchange signs its receipts with a signing key this browser
   * keeps, which the backup leaves out. */
  signsReceipts: boolean;
  /** Why no backup of this exchange can be made, shown in place of the
   * download; absent where one can. */
  refusal?: string;
  /** What no backup holds, where a run's disclosure is not in the accounting. */
  missingDisclosure: BackupMissingDisclosureNote | undefined;
  onBackUp: () => void;
}

/** Why no backup can be made, in place of a control that downloads one. */
export function BackupRefusedAlert({ refusal }: { refusal: string }) {
  return (
    <Alert color="warn" title="No backup can be made" mb="sm">
      {redactAndSanitizeForDisplay(refusal, {
        maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
      })}
    </Alert>
  );
}

/** What a reader of the backup learns from the accounting in it. */
const BACKUP_HOLDS_ACCOUNTING_NOTE =
  "It also contains the accounting of disclosures, which shows whoever reads " +
  "the file your partner's name and the categories, counts, and dates of what " +
  "you disclosed.";

/** What the latest backup does not hold, where the accounting of disclosures was
 * too large for the file. */
export function BackupLeftOutAccountingAlert() {
  return (
    <Alert
      role="alert"
      color="warn"
      title="The latest backup does not contain the accounting of disclosures"
      mb="sm"
    >
      The accounting was too large for a backup file. The backup still restores
      the exchange. If this exchange&apos;s page lists the disclosures, export
      them there as CSV to keep a copy.
    </Alert>
  );
}

/** That a backup does not hold a disclosure missing from the accounting, or
 * nothing where `note` is absent. */
export function BackupMissingDisclosureAlert({
  note,
}: {
  note: BackupMissingDisclosureNote | undefined;
}) {
  if (note === undefined) return null;
  return (
    <Alert color="warn" title={note.title} mb="sm">
      {note.message}
    </Alert>
  );
}

/** The pre-run backup panel: the derived backup state ("backed up as of <date>" or
 * the actionable "Back up this exchange") and the download of the artifact this
 * browser restores from, which leaves this exchange runnable here. The state is
 * named against the command-line export below, whose two files bring back no secret
 * (its `alcove.yaml` imports as a configuration only), so the state this panel shows
 * is about the restorable file alone.
 * The custody guidance matches the CLI key file's: the file is a plaintext credential
 * to keep under owner-only custody. */
export function BackupPanel({
  marker,
  busy,
  failed,
  runInFlight,
  scheduleOn,
  signsReceipts,
  refusal,
  missingDisclosure,
  onBackUp,
}: BackupPanelProps) {
  const state = deriveManagedBackupState(marker);
  const accountingLeftOut = marker?.accountingLeftOut === true;
  const sectionRef = useHashTarget<HTMLDivElement>(MANAGED_BACKUP_SECTION_ID);
  return (
    <div
      className={styles.callout}
      id={MANAGED_BACKUP_SECTION_ID}
      tabIndex={-1}
      ref={sectionRef}
    >
      {/* A live region present from the first render, so the line a download
          puts here is announced: the download has no other feedback. */}
      <div role="status">
        {state.kind === "backed-up" ? (
          <p className={`${styles.small} ${styles.statusLineOk}`}>
            Backed up as of {dateLabel(new Date(state.backedUpAt))}
            {backupLocationClause(state.savedAs)}.
          </p>
        ) : (
          <p className={styles.calloutLead}>Back up this exchange.</p>
        )}
      </div>
      <p className={styles.small}>
        This browser restores the exchange from this file. It contains the
        shared secret in plain text, so keep it where only you can read it and
        never send it unencrypted.
        {!accountingLeftOut && ` ${BACKUP_HOLDS_ACCOUNTING_NOTE}`}
      </p>
      {signsReceipts && (
        <p className={styles.small}>{BACKUP_LEAVES_SIGNING_KEY_NOTE}</p>
      )}
      <p className={styles.small}>{runElsewhereNotice(scheduleOn)}</p>
      <p className={styles.small}>{COMMAND_LINE_LEAVES_ACCOUNTING_NOTE}</p>
      {failed && (
        <Alert
          role="alert"
          color="error"
          title="Could not save the backup"
          mb="sm"
        >
          Nothing changed here; try again.
        </Alert>
      )}
      {accountingLeftOut && <BackupLeftOutAccountingAlert />}
      <BackupMissingDisclosureAlert note={missingDisclosure} />
      {refusal === undefined ? (
        <BusyButton mt="sm" variant="default" onClick={onBackUp} busy={busy}>
          Download a backup
        </BusyButton>
      ) : (
        <BackupRefusedAlert refusal={refusal} />
      )}
      {refusal === undefined && runInFlight && (
        <p className={styles.small}>{RUN_IN_FLIGHT_EXPORT_NOTE}</p>
      )}
    </div>
  );
}

interface FolderWriteNoteProps {
  write: AttendedFolderWrite;
}

/** What became of the copies of a completed run's files written into the
 * working folder, directly under the result download they do not replace. */
export function FolderWriteNote({ write }: FolderWriteNoteProps) {
  const note = attendedFolderWriteNote(write);
  return note.failed ? (
    <Alert color="warn" title="Not written to your folder" mb="sm">
      {note.message}
    </Alert>
  ) : (
    <p className={styles.small} role="status">
      {note.message}
    </p>
  );
}

/** The link back to the saved-exchanges list, shown at completion and on a
 * terminal (non-retryable) failure. */
export function SavedExchangesFoot() {
  return (
    <div className={styles.workFoot}>
      <Button
        component={Link}
        to="/saved"
        activeOptions={{ exact: true }}
        variant="default"
      >
        Back to recurring exchanges
      </Button>
    </div>
  );
}

interface WorkingFolderPromptProps {
  onGrant: () => Promise<void>;
}

/** Where a browser that can grant a folder holds none for this exchange: the one
 * prompt standing in for the run's input, since each run reads its input from
 * that folder. The click reaches the picker with no awaited work in front of it,
 * since a browser hands a site a folder only under the operator's gesture. */
export function WorkingFolderPrompt({ onGrant }: WorkingFolderPromptProps) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  function choose() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    void onGrant()
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  }

  return (
    <div className={styles.callout}>
      <h2 className={styles.calloutLead}>
        Choose this exchange&apos;s folder.
      </h2>
      <p className={styles.small}>{WORKING_FOLDER_GRANT_NOTE}</p>
      <p className={`${styles.small} ${styles.sub}`}>
        {WORKING_FOLDER_SCOPE_NOTE}
      </p>
      {failed && (
        <Alert color="warn" title="That folder was not set" mt="sm" mb="sm">
          Nothing changed. Try choosing the folder again.
        </Alert>
      )}
      <BusyButton mt="sm" variant="default" busy={busy} onClick={choose}>
        Choose folder
      </BusyButton>
    </div>
  );
}
