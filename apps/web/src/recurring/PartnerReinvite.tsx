import { useEffect, useRef, useState } from "react";

import {
  Alert,
  Button,
  FileButton,
  Group,
  Stack,
  Text,
  Textarea,
} from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";

import {
  pastedInvitationSigning,
  takePartnerReinvite,
} from "@psi/managed/managedReinviteAcceptDriver";
import { holdsPartnerSigningPin } from "@psi/managed/managedReinviteAccept";
import { readInvitationFile } from "@exchange/invitationFile";
import { stopWaitingManagedWindowRun } from "@psi/managed/managedWindowRuns";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";

import styles from "@styles/app.module.css";

import {
  NO_PARTNER_REINVITE_VIEW,
  PARTNER_REINVITE_COMPROMISE_REASON,
  PARTNER_REINVITE_EXPIRED,
  PARTNER_REINVITE_IN_USE,
  PARTNER_REINVITE_OPEN_FILE_LABEL,
  PARTNER_REINVITE_RETAINED_FILES,
  PARTNER_REINVITE_SIGNING_CHANGE_CONFIRM,
  PARTNER_REINVITE_SIGNING_CHANGE_TEXT,
  PARTNER_REINVITE_SIGNING_CHANGE_TITLE,
  PARTNER_REINVITE_TEXT,
  PARTNER_REINVITE_TITLE,
  PARTNER_REINVITE_USED_BEFORE,
  partnerReinviteFileRead,
  partnerReinviteKeepsPinNote,
  partnerReinviteNewExchangeMessage,
  partnerReinviteSigningChangeRows,
  partnerReinviteStopLabel,
  partnerReinviteUnreadableParagraphs,
  partnerReinviteViewAfterCancel,
  partnerReinviteViewAfterEdit,
  partnerReinviteViewAtTakeStart,
  takePartnerReinviteInView,
} from "./partnerReinviteModel";
import { ManagedRunHolderNote } from "./ManagedRunHolderNote";
import { PARTNER_REINVITE_HELD_BY_RUN_TEXT } from "./managedRunHolder";

import type {
  PartnerReinviteNotice,
  PendingSigningChange,
} from "./partnerReinviteModel";
import type { ManagedRunHolder } from "./managedRunHolder";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

/**
 * Where an acceptor-side exchange that runs over SFTP takes its partner's
 * fresh invitation in place ({@link takePartnerReinvite}). The pasted text,
 * or the text of an invitation file opened into the field
 * ({@link readInvitationFile}), is component state until it is taken, found to be a new exchange, or found
 * to name another signing fingerprint for the partner, then cleared; after
 * a new exchange the extracted invitation stays in the view for its accept
 * link, and after a signing change it stays as the pending signing change
 * until the operator confirms it, cancels, edits the invitation field, or
 * another invitation gives another result, so a take that fails, or a stop of the run that holds the
 * lock, leaves it to confirm again. Only its secret, and a confirmed
 * fingerprint, reach the store, through the driver's write. The write
 * takes the exchange's run lock, so the control waits out a run, and a run of
 * this window still waiting for its partner can be stopped to use the
 * invitation at once. A compromise response withholds it. `onChanged` is told
 * once the stored exchange changed.
 */
export function PartnerReinvite({
  record,
  compromiseResponse,
  runInFlight,
  runHolder,
  onRunLockRefused,
  onRecheckRunLock,
  onChanged,
}: {
  record: RunnableManagedExchangeRecord;
  compromiseResponse: boolean;
  runInFlight: boolean;
  runHolder: ManagedRunHolder | undefined;
  onRunLockRefused: () => void;
  onRecheckRunLock: () => void;
  onChanged: () => void;
}) {
  const navigate = useNavigate();
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState(NO_PARTNER_REINVITE_VIEW);
  const [pasted, setPasted] = useState<
    { input: string; stated: string | undefined } | undefined
  >();
  useAppShellUpdateHold(input !== "", "edits");

  useEffect(() => {
    if (input.trim() === "") return;
    let live = true;
    void pastedInvitationSigning(input).then((signing) => {
      if (live && signing !== undefined)
        setPasted({ input, stated: signing.stated });
    });
    return () => {
      live = false;
    };
  }, [input]);
  const keptPinNote =
    pasted?.input === input
      ? partnerReinviteKeepsPinNote(
          pasted.stated,
          holdsPartnerSigningPin(record),
        )
      : undefined;

  const [fileError, setFileError] = useState<string>();
  const [readingFile, setReadingFile] = useState(false);
  const resetFileChoice = useRef<() => void>(null);
  const edit = (text: string) => {
    setInput(text);
    setView(partnerReinviteViewAfterEdit(view));
    setFileError(undefined);
  };
  const openFile = async (file: File) => {
    setFileError(undefined);
    setReadingFile(true);
    const read = partnerReinviteFileRead(await readInvitationFile(file));
    setReadingFile(false);
    if (read.kind === "refused") setFileError(read.message);
    else edit(read.contents);
  };

  const take = async (afterStop: boolean, confirmed?: PendingSigningChange) => {
    setView(partnerReinviteViewAtTakeStart(view));
    setBusy(true);
    const end = await takePartnerReinviteInView({
      take: (encoded, options) =>
        takePartnerReinvite(record.id, encoded, options),
      view,
      input,
      afterStop,
      confirmed,
    });
    if (end.clearInput) setInput("");
    setView(end.view);
    if (end.lockRefused) onRunLockRefused();
    if (end.changed) onChanged();
    setBusy(false);
  };

  const stopRunAndTake = () => {
    if (stopWaitingManagedWindowRun(record.id) !== "stopped") {
      onRecheckRunLock();
      return;
    }
    void take(true, view.pending);
  };

  return (
    <div className={styles.callout}>
      <h2 className={styles.eyebrow}>{PARTNER_REINVITE_TITLE}</h2>
      <p className={styles.small}>{PARTNER_REINVITE_TEXT}</p>
      <Stack gap="xs">
        <Textarea
          label="Invitation link or text"
          rows={2}
          autoComplete="off"
          value={input}
          onChange={(event) => edit(event.currentTarget.value)}
          disabled={busy || readingFile || compromiseResponse}
        />
        <div>
          <FileButton
            resetRef={resetFileChoice}
            disabled={busy || compromiseResponse}
            onChange={(file) => {
              resetFileChoice.current?.();
              if (file !== null) void openFile(file);
            }}
          >
            {(props) => (
              <Button {...props} variant="subtle" loading={readingFile}>
                {PARTNER_REINVITE_OPEN_FILE_LABEL}
              </Button>
            )}
          </FileButton>
          {fileError !== undefined && (
            <Text role="alert" c="error" size="sm">
              {fileError}
            </Text>
          )}
        </div>
        <SigningChangeAlert
          pending={view.pending}
          busy={busy}
          confirmBlocked={compromiseResponse || runInFlight}
          onConfirm={(change) => void take(false, change)}
          onCancel={() => setView(partnerReinviteViewAfterCancel())}
        />
        <NoticeAlert
          notice={view.notice}
          onAcceptAsNew={(encoded) =>
            void navigate({ to: "/accept", hash: encoded })
          }
        />
        <PartnerPinKeptNote note={keptPinNote} />
        <div>
          <Button
            variant="default"
            onClick={() => void take(false)}
            loading={busy}
            disabled={input.trim() === "" || compromiseResponse || runInFlight}
          >
            Use this invitation
          </Button>
        </div>
        {compromiseResponse ? (
          <p className={styles.small}>{PARTNER_REINVITE_COMPROMISE_REASON}</p>
        ) : (
          <ManagedRunHolderNote
            holder={runHolder}
            text={PARTNER_REINVITE_HELD_BY_RUN_TEXT}
            stopLabel={partnerReinviteStopLabel(view)}
            busy={busy}
            onStop={stopRunAndTake}
          />
        )}
      </Stack>
    </div>
  );
}

/** The note before the take that the exchange keeps its partner pin for an
 * invitation naming no signing fingerprint, or nothing. */
export function PartnerPinKeptNote({ note }: { note: string | undefined }) {
  if (note === undefined) return null;
  return <p className={styles.small}>{note}</p>;
}

/** The confirmation of a signing change the invitation names, or nothing. */
export function SigningChangeAlert({
  pending,
  busy,
  confirmBlocked,
  onConfirm,
  onCancel,
}: {
  pending: PendingSigningChange | undefined;
  busy: boolean;
  confirmBlocked: boolean;
  onConfirm: (change: PendingSigningChange) => void;
  onCancel: () => void;
}) {
  if (pending === undefined) return null;
  return (
    <Alert color="warn" title={PARTNER_REINVITE_SIGNING_CHANGE_TITLE}>
      <p>{PARTNER_REINVITE_SIGNING_CHANGE_TEXT}</p>
      <dl className={styles.small}>
        {partnerReinviteSigningChangeRows(pending).map(({ label, value }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              <code>{value}</code>
            </dd>
          </div>
        ))}
      </dl>
      <Group mt="xs" gap="xs">
        <Button
          variant="default"
          loading={busy}
          disabled={confirmBlocked}
          onClick={() => onConfirm(pending)}
        >
          {PARTNER_REINVITE_SIGNING_CHANGE_CONFIRM}
        </Button>
        <Button variant="subtle" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </Group>
    </Alert>
  );
}

/** The alert for the last take, or nothing before one. */
export function NoticeAlert({
  notice,
  onAcceptAsNew,
}: {
  notice: PartnerReinviteNotice | undefined;
  onAcceptAsNew: (encoded: string) => void;
}) {
  if (notice === undefined) return null;
  switch (notice.kind) {
    case "taken":
      return (
        <Alert role="status" color="success" title="Invitation used">
          {notice.message}
        </Alert>
      );
    case "new-exchange":
      return (
        <Alert color="warn" title="This is a new exchange">
          <p>{partnerReinviteNewExchangeMessage(notice.reason)}</p>
          <Button
            mt="xs"
            variant="default"
            onClick={() => onAcceptAsNew(notice.encoded)}
          >
            Accept it as a new exchange
          </Button>
        </Alert>
      );
    case "expired":
      return (
        <Alert role="alert" color="error" title="The invitation has expired">
          {PARTNER_REINVITE_EXPIRED}
        </Alert>
      );
    case "retained-files":
      return (
        <Alert
          role="alert"
          color="error"
          title="This browser does not run this invitation"
        >
          {PARTNER_REINVITE_RETAINED_FILES}
        </Alert>
      );
    case "in-use":
      return (
        <Alert color="info" title="This invitation is already in use">
          {PARTNER_REINVITE_IN_USE}
        </Alert>
      );
    case "used-before":
      return (
        <Alert
          role="alert"
          color="error"
          title="The invitation was used before"
        >
          {PARTNER_REINVITE_USED_BEFORE}
        </Alert>
      );
    case "unreadable":
      return (
        <Alert role="alert" color="error" title="The invitation was not read">
          {partnerReinviteUnreadableParagraphs(notice).map(
            (paragraph, index) => (
              <p
                key={paragraph}
                className={index > 0 ? styles.small : undefined}
              >
                {paragraph}
              </p>
            ),
          )}
        </Alert>
      );
    case "failed":
      return (
        <Alert role="alert" color="error" title="The invitation was not used">
          {notice.message}
        </Alert>
      );
  }
}
