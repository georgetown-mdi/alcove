import { createContext, useContext, useState } from "react";

import { Text } from "@mantine/core";

import { BusyButton } from "@components/BusyButton";
import styles from "@styles/app.module.css";

import {
  FailureRecoveryButton,
  RECORD_NOT_OFFERED_CONFIRM,
  untakenRecordConfirm,
} from "@exchange/RunSurface";
import { useDiscardFolder } from "@exchange/discardFolder";
import { useJobExchangeRecordOffer } from "@exchange/useJobExchangeRecordOffer";

import { START_UNDER_WAY_HOLD } from "@psi/inviterModel";

import {
  REOPEN_CONFIGURATION_HINT,
  REOPEN_CONFIGURATION_LABEL,
  REOPEN_READS_FIRST,
  RUN_GOING_OR_FINISHED_HOLD,
} from "./mountedConfiguration";

import type { ComponentProps, ReactNode } from "react";
import type { BackToEditing } from "./useOpenedConfiguration";

/** The way back to the steps for a control named `label`, whether it is under
 * way, and the line saying why the file did not open where the run stayed. */
export function useBackToEditing(
  back: BackToEditing | undefined,
  label: string,
): { goBack: () => void; busy: boolean; notOpened: ReactNode } {
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  async function leaveForFile(): Promise<void> {
    setReason("");
    setBusy(true);
    const notOpened = await back?.(label);
    setBusy(false);
    setReason(notOpened ?? "");
  }
  return {
    goBack: () => void leaveForFile(),
    busy,
    notOpened: (
      <p
        role="status"
        className={`${styles.statusLine} ${styles.statusLineDanger} ${styles.wrapAnywhere}`}
      >
        {reason}
      </p>
    ),
  };
}

/**
 * The control that takes a stopped run back to the steps with `alcove.yaml`
 * opened again. It asks before it deletes a run that may hold a record; it then
 * reads the file, and says why where it does not open, with the run still
 * there.
 */
export function BackToEditingButton({
  back,
  ...recovery
}: { back: BackToEditing } & Pick<
  ComponentProps<typeof FailureRecoveryButton>,
  "heldReason" | "recordConfirm" | "folder"
>) {
  const { goBack, busy, notOpened } = useBackToEditing(
    back,
    REOPEN_CONFIGURATION_LABEL,
  );
  return (
    <div>
      <FailureRecoveryButton
        label={REOPEN_CONFIGURATION_LABEL}
        busy={busy}
        onAct={goBack}
        confirmNote={REOPEN_READS_FIRST}
        {...recovery}
      />
      <Text size="sm" mt="xs">
        {REOPEN_CONFIGURATION_HINT}
      </Text>
      {notOpened}
    </div>
  );
}

/** The run that holds the review step's terms, or undefined for none:
 * `held` where it is still going or has finished, except one re-attached to
 * that finished without its results, `discardedJob` the console job that
 * leaving it deletes, undefined where it stays there, and `readHeldReason`
 * why its controls are held while the file is read for it. */
export const RunBehindReviewContext = createContext<
  | {
      held: boolean;
      discardedJob: string | undefined;
      readHeldReason: string | undefined;
      backToEditing: BackToEditing;
    }
  | undefined
>(undefined);

/**
 * The review step's control that opens the configuration again. The steps
 * cannot take the file while a run holds their terms, so it then leaves that
 * run too, and asks before it deletes one that may hold a record.
 */
export function ReopenConfigurationButton({
  onReopen,
  held = false,
  loading = false,
}: {
  onReopen: () => void;
  held?: boolean;
  loading?: boolean;
}) {
  const run = useContext(RunBehindReviewContext);
  const job = run?.discardedJob;
  const recordOffer = useJobExchangeRecordOffer(job, true);
  const folder = useDiscardFolder(job, true);
  if (run === undefined)
    return (
      <BusyButton
        variant="default"
        disabled={held}
        busy={loading}
        onClick={onReopen}
      >
        {REOPEN_CONFIGURATION_LABEL}
      </BusyButton>
    );
  const startHold = held ? START_UNDER_WAY_HOLD : undefined;
  return (
    <BackToEditingButton
      back={run.backToEditing}
      heldReason={
        run.held
          ? RUN_GOING_OR_FINISHED_HOLD
          : (run.readHeldReason ?? startHold)
      }
      recordConfirm={
        untakenRecordConfirm(recordOffer) && RECORD_NOT_OFFERED_CONFIRM
      }
      folder={folder}
    />
  );
}
