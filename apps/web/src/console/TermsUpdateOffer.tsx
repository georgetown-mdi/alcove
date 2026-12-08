import { Button } from "@mantine/core";

import { CopyRow } from "@exchange/RunSurface";
import styles from "@styles/app.module.css";

import {
  MAKE_TERMS_UPDATE_LABEL,
  REOPEN_CONFIGURATION_LABEL,
} from "./mountedConfiguration";
import {
  TERMS_UPDATE_COPY_LABEL,
  TERMS_UPDATE_NEXT_STEP,
  TERMS_UPDATE_OFFER_TEXT,
  termsUpdateStatusLine,
} from "./termsUpdateModel";

import type { ConsoleTermsUpdateState } from "./termsUpdateModel";

/**
 * The review step's offer to make a terms update from the opened
 * configuration (`termsUpdateOffered`): the action, then the update to copy
 * with the next step, or why none was made.
 */
export function TermsUpdateOffer({
  state,
  onMake,
  onReopen,
}: {
  state: ConsoleTermsUpdateState;
  onMake: () => void;
  /** Open the configuration again, offered where the file changed since it
   * was opened. */
  onReopen: () => void;
}) {
  const outcome = state.status === "done" ? state.outcome : undefined;
  const statusLine =
    outcome === undefined ? undefined : termsUpdateStatusLine(outcome);
  return (
    <>
      <div className={styles.workFoot}>
        <p className={styles.small}>{TERMS_UPDATE_OFFER_TEXT}</p>
        <Button
          variant="default"
          loading={state.status === "making"}
          onClick={onMake}
        >
          {MAKE_TERMS_UPDATE_LABEL}
        </Button>
        <p
          role="status"
          className={`${styles.statusLine} ${styles.statusLineDanger}`}
        >
          {statusLine ?? ""}
        </p>
        {outcome?.kind === "configuration-changed" && (
          <Button variant="default" onClick={onReopen}>
            {REOPEN_CONFIGURATION_LABEL}
          </Button>
        )}
      </div>
      {outcome?.kind === "made" && (
        <CopyRow
          label={TERMS_UPDATE_COPY_LABEL}
          hint={TERMS_UPDATE_NEXT_STEP}
          value={outcome.update}
        />
      )}
    </>
  );
}
