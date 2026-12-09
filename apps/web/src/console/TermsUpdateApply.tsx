import { Button, Textarea } from "@mantine/core";

import styles from "@styles/app.module.css";

import {
  TERMS_APPLY_INPUT_LABEL,
  TERMS_APPLY_OFFER_TEXT,
  termsApplyStatusLine,
} from "./termsUpdateModel";
import { APPLY_TERMS_LABEL } from "./termsChangeRecoveryModel";
import { REOPEN_CONFIGURATION_LABEL } from "./mountedConfiguration";

import type { ConsoleTermsApplyState } from "./termsUpdateModel";

/**
 * The review step's field for a terms update the partner sent: the pasted
 * text goes to the console's `alcove apply` as it is, and the step shows the
 * outcome, the CLI's own reason where it refused.
 */
export function TermsUpdateApply({
  state,
  pasted,
  onPastedChange,
  onApply,
  onReopen,
}: {
  state: ConsoleTermsApplyState;
  /** The field's text, held by the caller so a reopen keeps it. */
  pasted: string;
  onPastedChange: (pasted: string) => void;
  onApply: (update: string) => void;
  /** Open the configuration again, offered where the file changed since it
   * was opened. */
  onReopen: () => void;
}) {
  const outcome = state.status === "done" ? state.outcome : undefined;
  const statusLine =
    outcome === undefined ? undefined : termsApplyStatusLine(outcome);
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
      <Button
        variant="default"
        loading={state.status === "applying"}
        disabled={pasted.trim() === ""}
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
      {outcome?.kind === "configuration-changed" && (
        <Button variant="default" onClick={onReopen}>
          {REOPEN_CONFIGURATION_LABEL}
        </Button>
      )}
    </div>
  );
}
