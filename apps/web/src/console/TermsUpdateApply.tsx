import { useId } from "react";

import { Button, Textarea } from "@mantine/core";

import { BusyButton } from "@components/BusyButton";
import { TERMS_UPDATE_BROWSE_PURPOSE } from "@alcove/console-job-api/mountBrowsePurpose";
import { TermsChangeDelta } from "@components/TermsChangeDelta";
import styles from "@styles/app.module.css";

import {
  TERMS_APPLY_INPUT_LABEL,
  TERMS_APPLY_OFFER_TEXT,
  TERMS_PREVIEW_RETRY_LABEL,
  TERMS_UPDATE_FILE_CHOOSER_TEXT,
  TERMS_UPDATE_SOURCE_OR,
  termsApplyOffered,
  termsApplyStatusLine,
  termsApplyWarningNotice,
  termsApplyWithheldReason,
  termsPreviewAnnouncement,
  termsPreviewStatusLine,
  termsPreviewWarningNotice,
} from "./termsUpdateModel";
import { APPLY_TERMS_LABEL } from "./termsChangeRecoveryModel";
import { CliTermsSummary } from "./CliTermsSummary";
import { CliWarningAlert } from "./CliWarningAlert";
import { ReopenConfigurationButton } from "./ReopenConfigurationButton";
import { WorkingFolderFileChooser } from "./WorkingFolderFileChooser";

import type {
  ConsoleTermsApplyState,
  ShownTermsPreview,
} from "./termsUpdateModel";

/**
 * The review step's intake for a terms update the partner sent: a file the
 * operator chooses in the folder that holds `alcove.yaml`, or text they
 * paste beneath it. The console runs `alcove terms apply --dry-run` on the
 * update as it is, the step shows what it would change -- in the CLI's
 * sentences where it printed them -- and what the CLI warned of it, or the CLI's
 * reason where it refused, and Apply runs `alcove terms apply` on the text
 * that check read only once that list is shown. A polite status region says
 * the update is being checked and then leads the list.
 */
export function TermsUpdateApply({
  state,
  heldReason,
  starting = false,
  writeUnconfirmed = false,
  preview,
  chosenFile,
  onChooseFile,
  onRefreshFiles,
  filesListedAgain,
  pasted,
  onPastedChange,
  onApply,
  onReopen,
  onPreviewAgain,
}: {
  state: ConsoleTermsApplyState;
  /** Why no update can be applied, where the opened configuration or a start
   * holds it. */
  heldReason?: string | undefined;
  /** Whether a start is under way, which holds the reopen too. */
  starting?: boolean;
  /** Whether a write of the file is not confirmed, so that an applied update
   * waits for the operator to open the file. */
  writeUnconfirmed?: boolean;
  /** What the update given would change in the opened configuration. */
  preview: ShownTermsPreview;
  /** The name of the file chosen, if any. */
  chosenFile: string | undefined;
  onChooseFile: (name: string) => void;
  /** Called when the operator refreshes the list of files. */
  onRefreshFiles?: () => void;
  /** A count whose change lists the folder's files again. */
  filesListedAgain?: number;
  /** The field's text, held by the caller so a reopen keeps it. */
  pasted: string;
  onPastedChange: (pasted: string) => void;
  onApply: () => void;
  /** Open the configuration again, offered where the file changed since it
   * was opened, or the steps do not show the applied terms. */
  onReopen: () => void;
  /** Ask again what the update given would change. */
  onPreviewAgain: () => void;
}) {
  const leadId = useId();
  const announcementId = useId();
  const withheldReasonId = useId();
  const outcome = state.status === "done" ? state.outcome : undefined;
  const statusLine =
    outcome === undefined
      ? undefined
      : termsApplyStatusLine(outcome, writeUnconfirmed);
  const warningNotice =
    outcome === undefined ? undefined : termsApplyWarningNotice(outcome);
  const previewOutcome =
    preview.status === "done" ? preview.outcome : undefined;
  const previewLine =
    previewOutcome === undefined
      ? undefined
      : termsPreviewStatusLine(previewOutcome);
  const previewWarning =
    previewOutcome === undefined
      ? undefined
      : termsPreviewWarningNotice(previewOutcome);
  const reopenOffered =
    outcome?.kind === "configuration-changed" ||
    (outcome?.kind === "applied" && outcome.stepsBehindFile === true) ||
    previewOutcome?.kind === "configuration-changed";
  const withheldReason =
    state.status === "applying"
      ? undefined
      : (heldReason ?? termsApplyWithheldReason(preview));
  return (
    <div className={styles.workFoot}>
      <p id={leadId} className={styles.small}>
        {TERMS_APPLY_OFFER_TEXT}
      </p>
      <WorkingFolderFileChooser
        purpose={TERMS_UPDATE_BROWSE_PURPOSE}
        text={TERMS_UPDATE_FILE_CHOOSER_TEXT}
        chosen={chosenFile}
        onChoose={onChooseFile}
        {...(onRefreshFiles !== undefined ? { onRefresh: onRefreshFiles } : {})}
        describedBy={leadId}
        {...(filesListedAgain !== undefined
          ? { listedAgain: filesListedAgain }
          : {})}
      />
      <p className={styles.small}>{TERMS_UPDATE_SOURCE_OR}</p>
      <Textarea
        label={TERMS_APPLY_INPUT_LABEL}
        description={TERMS_APPLY_OFFER_TEXT}
        classNames={{ description: styles.visuallyHidden }}
        autosize
        minRows={2}
        maxRows={6}
        value={pasted}
        onChange={(event) => onPastedChange(event.currentTarget.value)}
      />
      <p
        id={announcementId}
        role="status"
        aria-live="polite"
        className={styles.small}
      >
        {termsPreviewAnnouncement(preview)}
      </p>
      {previewOutcome?.kind === "preview" && (
        <div role="group" aria-labelledby={announcementId}>
          {previewOutcome.preview.summary !== undefined ? (
            <CliTermsSummary summary={previewOutcome.preview.summary} />
          ) : (
            <>
              <TermsChangeDelta delta={previewOutcome.preview.delta} escaped />
              {previewOutcome.preview.stated.length > 0 && (
                <pre className={styles.handoffCode}>
                  {previewOutcome.preview.stated.join("\n")}
                </pre>
              )}
            </>
          )}
        </div>
      )}
      {previewWarning !== undefined && (
        <CliWarningAlert notice={previewWarning} />
      )}
      {previewLine !== undefined && (
        <p
          role="alert"
          className={`${styles.statusLine} ${styles.statusLineDanger}`}
        >
          {previewLine}
        </p>
      )}
      {previewOutcome !== undefined &&
        previewOutcome.kind !== "preview" &&
        previewOutcome.kind !== "configuration-changed" && (
          <Button variant="default" onClick={onPreviewAgain}>
            {TERMS_PREVIEW_RETRY_LABEL}
          </Button>
        )}
      <BusyButton
        variant="default"
        busy={state.status === "applying"}
        disabled={heldReason !== undefined || !termsApplyOffered(preview)}
        {...(withheldReason !== undefined
          ? { "aria-describedby": withheldReasonId }
          : {})}
        onClick={onApply}
      >
        {APPLY_TERMS_LABEL}
      </BusyButton>
      {withheldReason !== undefined && (
        <p id={withheldReasonId} className={styles.small}>
          {withheldReason}
        </p>
      )}
      <p
        role="status"
        className={
          outcome?.kind === "applied"
            ? `${styles.statusLine} ${styles.statusLineOk}`
            : `${styles.statusLine} ${styles.statusLineDanger}`
        }
      >
        {statusLine ?? ""}
      </p>
      {warningNotice !== undefined && (
        <CliWarningAlert notice={warningNotice} />
      )}
      {reopenOffered && (
        <ReopenConfigurationButton held={starting} onReopen={onReopen} />
      )}
    </div>
  );
}
