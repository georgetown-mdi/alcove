import { Button, Textarea } from "@mantine/core";

import { TermsChangeDelta } from "@components/TermsChangeDelta";
import styles from "@styles/app.module.css";

import {
  TERMS_APPLY_INPUT_LABEL,
  TERMS_APPLY_OFFER_TEXT,
  TERMS_PREVIEW_CHECKING_TEXT,
  TERMS_PREVIEW_LEAD,
  TERMS_PREVIEW_RETRY_LABEL,
  termsApplyOffered,
  termsApplyStatusLine,
  termsPreviewStatusLine,
} from "./termsUpdateModel";
import { APPLY_TERMS_LABEL } from "./termsChangeRecoveryModel";
import { REOPEN_CONFIGURATION_LABEL } from "./mountedConfiguration";

import type {
  ConsoleTermsApplyState,
  ShownTermsPreview,
} from "./termsUpdateModel";

/**
 * The review step's field for a terms update the partner sent: the pasted
 * text goes to the console's `alcove apply --dry-run` as it is, the step
 * shows what it would change -- as a run's terms change is shown, as text --
 * or the CLI's reason where it refused, and Apply runs `alcove apply` on the
 * same text only once that list is shown.
 */
export function TermsUpdateApply({
  state,
  preview,
  pasted,
  onPastedChange,
  onApply,
  onReopen,
  onPreviewAgain,
}: {
  state: ConsoleTermsApplyState;
  /** What the pasted text would change in the opened configuration. */
  preview: ShownTermsPreview;
  /** The field's text, held by the caller so a reopen keeps it. */
  pasted: string;
  onPastedChange: (pasted: string) => void;
  onApply: (update: string) => void;
  /** Open the configuration again, offered where the file changed since it
   * was opened. */
  onReopen: () => void;
  /** Ask again what the pasted text would change. */
  onPreviewAgain: () => void;
}) {
  const outcome = state.status === "done" ? state.outcome : undefined;
  const statusLine =
    outcome === undefined ? undefined : termsApplyStatusLine(outcome);
  const previewOutcome =
    preview.status === "done" ? preview.outcome : undefined;
  const previewLine =
    previewOutcome === undefined
      ? undefined
      : termsPreviewStatusLine(previewOutcome);
  const reopenOffered =
    outcome?.kind === "configuration-changed" ||
    previewOutcome?.kind === "configuration-changed";
  return (
    <div className={styles.workFoot}>
      <p className={styles.small}>{TERMS_APPLY_OFFER_TEXT}</p>
      <Textarea
        label={TERMS_APPLY_INPUT_LABEL}
        autosize
        minRows={2}
        maxRows={6}
        value={pasted}
        onChange={(event) => onPastedChange(event.currentTarget.value)}
      />
      {preview.status === "checking" && (
        <p className={styles.small}>{TERMS_PREVIEW_CHECKING_TEXT}</p>
      )}
      {previewOutcome?.kind === "preview" && (
        <div role="group" aria-label={TERMS_PREVIEW_LEAD}>
          <p className={styles.small}>{TERMS_PREVIEW_LEAD}</p>
          <TermsChangeDelta delta={previewOutcome.preview.delta} escaped />
          {previewOutcome.preview.stated.length > 0 && (
            <pre className={styles.handoffCode}>
              {previewOutcome.preview.stated.join("\n")}
            </pre>
          )}
        </div>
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
        previewOutcome.kind !== "refused" &&
        previewOutcome.kind !== "configuration-changed" && (
          <Button variant="default" onClick={onPreviewAgain}>
            {TERMS_PREVIEW_RETRY_LABEL}
          </Button>
        )}
      <Button
        variant="default"
        loading={state.status === "applying"}
        disabled={!termsApplyOffered(preview)}
        onClick={() => onApply(pasted)}
      >
        {APPLY_TERMS_LABEL}
      </Button>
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
      {reopenOffered && (
        <Button variant="default" onClick={onReopen}>
          {REOPEN_CONFIGURATION_LABEL}
        </Button>
      )}
    </div>
  );
}
