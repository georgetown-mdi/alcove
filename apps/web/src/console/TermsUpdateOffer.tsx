import { Button } from "@mantine/core";

import {
  MAKE_TERMS_UPDATE_LABEL,
  TERMS_UPDATE_COPY_LABEL,
} from "@psi/termsUpdateLabels";
import { CopyRow } from "@exchange/RunSurface";
import styles from "@styles/app.module.css";

import {
  TERMS_UPDATE_OFFER_TEXT,
  termsUpdateFileLine,
  termsUpdateNextStep,
  termsUpdateStatusLine,
  termsUpdateWarningNotice,
} from "./termsUpdateModel";
import { CliWarningAlert } from "./CliWarningAlert";
import { REOPEN_CONFIGURATION_LABEL } from "./mountedConfiguration";

import type { ConsoleTermsUpdateState } from "./termsUpdateModel";

/**
 * The review step's offer to make a terms update from the opened
 * configuration (`termsUpdateOffered`): the action, then the file the update
 * was saved to or why it was not, the update to copy with the next step, and
 * any warning the command gave; or why none was made.
 */
export function TermsUpdateOffer({
  state,
  held = false,
  starting = false,
  fileTermsNote,
  onMake,
  onReopen,
}: {
  state: ConsoleTermsUpdateState;
  /** Whether no update can be made until the configuration is opened again. */
  held?: boolean;
  /** Whether a start is under way, which holds both actions. */
  starting?: boolean;
  /** Said beside the action where the steps may not hold the file's terms
   * (`termsUpdateFileTermsNote`). */
  fileTermsNote?: string | undefined;
  onMake: () => void;
  /** Open the configuration again, offered where the file changed since it
   * was opened. */
  onReopen: () => void;
}) {
  const outcome = state.status === "done" ? state.outcome : undefined;
  const fileLine =
    outcome === undefined ? undefined : termsUpdateFileLine(outcome);
  const statusLine =
    outcome === undefined
      ? undefined
      : (termsUpdateStatusLine(outcome) ?? fileLine?.message);
  const warningNotice =
    outcome === undefined ? undefined : termsUpdateWarningNotice(outcome);
  return (
    <>
      <div className={styles.workFoot}>
        <p className={styles.small}>{TERMS_UPDATE_OFFER_TEXT}</p>
        {fileTermsNote !== undefined && (
          <p className={styles.small}>{fileTermsNote}</p>
        )}
        <Button
          variant="default"
          disabled={held || starting}
          loading={state.status === "making"}
          onClick={onMake}
        >
          {MAKE_TERMS_UPDATE_LABEL}
        </Button>
        <p
          role="status"
          className={
            fileLine?.written === true
              ? `${styles.statusLine} ${styles.statusLineOk}`
              : `${styles.statusLine} ${styles.statusLineDanger}`
          }
        >
          {statusLine ?? ""}
        </p>
        {outcome?.kind === "configuration-changed" && (
          <Button variant="default" disabled={starting} onClick={onReopen}>
            {REOPEN_CONFIGURATION_LABEL}
          </Button>
        )}
      </div>
      {outcome?.kind === "made" && (
        <CopyRow
          label={TERMS_UPDATE_COPY_LABEL}
          hint={termsUpdateNextStep(outcome.file)}
          value={outcome.update}
        />
      )}
      {warningNotice !== undefined && (
        <CliWarningAlert notice={warningNotice} />
      )}
    </>
  );
}
