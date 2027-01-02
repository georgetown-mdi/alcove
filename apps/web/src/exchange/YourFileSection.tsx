import { useEffect, useRef } from "react";

import { Alert, Button, TextInput, VisuallyHidden } from "@mantine/core";
import { IconAlertCircle, IconInfoCircle } from "@tabler/icons-react";

import {
  fileDialogWaitMs,
  fileNamedWaitMs,
} from "@components/useDeferredAnnouncement";
import { FocusedAlert } from "@components/FocusedAlert";
import { SpokenReadyLine } from "@components/SpokenReadyLine";
import { focusIsOnCsvDelimiter } from "@components/CsvDelimiterField";

import styles from "@styles/app.module.css";

import { HeldReasonLine } from "./HeldReasonLine";
import { useNarrowViewport } from "./narrowViewport";

import type { AcquiredCsv } from "@psi/inviterEditor";
import type { FileChoice } from "@components/FileDropzone";
import type { ReactNode } from "react";

import type { FileStepView } from "./inviterScreenModel";

/** Where the Customize controls are, as each layout shows them. */
const CUSTOMIZE_WIDE = "use the Customize list in the This exchange panel";
const CUSTOMIZE_NARROW = "open Customize at the top of this page";

const READY_LINE = "Ready to continue.";

/** How long the notice about a file waits for the focus: until the file dialog
 * has closed and, for a file that is kept, its name has been spoken. The wait
 * is counted from `readAt`, so none is left for a section shown later. */
function noticeWaitMs(
  choice: FileChoice | undefined,
  kept: boolean,
  readAt: number = performance.now(),
): number {
  if (choice === undefined || (!kept && choice.dropped)) return 0;
  const waitAtRead = kept
    ? fileNamedWaitMs(choice.chosenAt, readAt)
    : fileDialogWaitMs(choice.chosenAt, readAt);
  return Math.max(0, readAt + waitAtRead - performance.now());
}

/**
 * Step 1 of the inviter spine: the inviter's name and file. Presentational --
 * the host owns the parse, the draft and what the step says of them
 * (`fileStepView`).
 *
 * Each app passes in its own intake -- the browser's dropzone or the console's
 * working-folder picker -- with its delimiter control, and the line on where the
 * file is read.
 */
export function YourFileSection({
  name,
  onNameChange,
  intake,
  assuranceLine,
  acquired,
  usesDefaults,
  view: { alert, held, notice, subject },
  fileChoice,
  fileReadAt,
  onContinue,
}: {
  name: string;
  onNameChange: (name: string) => void;
  /** The app's file intake, with its delimiter control. */
  intake: ReactNode;
  /** Where the file is read. */
  assuranceLine: string;
  acquired: AcquiredCsv | undefined;
  /** Whether the terms start from built-in keys: not where a kept alcove.yaml
   * states them, nor where the file builds none. */
  usesDefaults: boolean;
  view: FileStepView;
  /** The choice, with a drop zone, of the file the alert is about. Left out
   * where the file was not just chosen with one. */
  fileChoice?: FileChoice | undefined;
  /** When the read of that file ended, on the `performance.now()` clock. Left
   * out, it ended as the section was shown. */
  fileReadAt?: number | undefined;
  onContinue: () => void;
}) {
  const narrow = useNarrowViewport();
  const nameRef = useRef<HTMLInputElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const focusWaitMs = noticeWaitMs(
    fileChoice,
    acquired !== undefined,
    fileReadAt,
  );
  // The alert takes the focus once for each read, not again where one returns
  // after a later read is cancelled. VoiceOver speaks of the closing file dialog
  // over a notice focused as it closes.
  const alerted = alert !== undefined;
  const focusedFor = useRef<object>(undefined);
  useEffect(() => {
    if (!alerted || focusedFor.current === subject) return;
    focusedFor.current = subject;
    const takeFocus = () => {
      if (
        !focusIsOnCsvDelimiter() &&
        document.activeElement !== nameRef.current
      )
        alertRef.current?.focus();
    };
    if (focusWaitMs === 0) {
      takeFocus();
      return;
    }
    const timer = setTimeout(takeFocus, focusWaitMs);
    return () => clearTimeout(timer);
  }, [alerted, subject]);

  const ready = held === undefined;
  return (
    <>
      <p className={`${styles.eyebrow} ${styles.stepEyebrow}`}>Step 1 of 3</p>
      <h1 tabIndex={-1}>Your file</h1>
      <TextInput
        ref={nameRef}
        withAsterisk
        required
        label="Your name or agency"
        description="Your partner sees this name"
        value={name}
        maxLength={200}
        onChange={(event) => onNameChange(event.currentTarget.value)}
      />
      {intake}
      <p className={`${styles.small} ${styles.sub}`}>{assuranceLine}</p>
      {alert !== undefined && (
        <FocusedAlert
          color="error"
          title={alert.title}
          icon={<IconAlertCircle />}
          mt="md"
          ref={alertRef}
          focusWaitMs={focusWaitMs}
        >
          {/* sanitizeErrorForDisplay separates a cause chain with newlines;
              pre-line preserves them (its documented rendering contract). */}
          <span style={{ whiteSpace: "pre-line" }}>{alert.message}</span>
        </FocusedAlert>
      )}
      {notice !== undefined && (
        <Alert
          color="info"
          title={notice.title}
          icon={<IconInfoCircle aria-hidden />}
          mt="md"
        >
          <span style={{ whiteSpace: "pre-line" }}>{notice.message}</span>
        </Alert>
      )}
      {acquired !== undefined && usesDefaults && (
        <VisuallyHidden component="div">
          <p>Using defaults</p>
          <p>
            To change the data cleaning steps or matching keys, or to attach an
            agreement, {narrow ? CUSTOMIZE_NARROW : CUSTOMIZE_WIDE} before you
            create the invitation.
          </p>
        </VisuallyHidden>
      )}
      <div className={styles.workFoot}>
        <Button disabled={!ready} onClick={onContinue}>
          Continue to matching &amp; sharing
        </Button>
        <SpokenReadyLine line={ready ? READY_LINE : undefined} />
        {held !== undefined && <HeldReasonLine reason={held} />}
      </div>
    </>
  );
}
