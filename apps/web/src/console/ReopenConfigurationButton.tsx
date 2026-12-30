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
  RUN_GOING_OR_FINISHED_HOLD,
} from "./mountedConfiguration";

import type { ComponentProps, ReactNode } from "react";
import type { BackToEditing } from "./useOpenedConfiguration";

/** The read that comes before leaving a stopped run, answering whether the file
 * opened, and the line saying why where it did not. */
export function useReadForEditing(back: BackToEditing | undefined): {
  read: () => Promise<boolean>;
  notOpened: ReactNode;
} {
  const [reason, setReason] = useState("");
  return {
    read: async () => {
      setReason("");
      const read = await back?.read();
      setReason(read?.notOpened ?? "");
      return read?.opened === true;
    },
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
 * opened again. It reads the file first and says why where it does not open,
 * with the run still there; it then asks before it deletes a run that may hold
 * a record.
 */
export function BackToEditingButton({
  back,
  ...recovery
}: { back: BackToEditing } & Pick<
  ComponentProps<typeof FailureRecoveryButton>,
  "heldReason" | "recordConfirm" | "folder"
>) {
  const { read, notOpened } = useReadForEditing(back);
  return (
    <div>
      <FailureRecoveryButton
        label={REOPEN_CONFIGURATION_LABEL}
        before={read}
        onAct={back.leave}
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
 * that finished without its results, and `discardedJob` the console job that
 * leaving it deletes, undefined where it stays there. */
export const RunBehindReviewContext = createContext<
  | {
      held: boolean;
      discardedJob: string | undefined;
      backToEditing: BackToEditing;
    }
  | undefined
>(undefined);

/**
 * The review step's control that opens the configuration again. The steps
 * cannot take the file while a run holds their terms, so it then leaves that
 * run first, and asks before it deletes one that may hold a record.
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
      heldReason={run.held ? RUN_GOING_OR_FINISHED_HOLD : startHold}
      recordConfirm={
        untakenRecordConfirm(recordOffer) && RECORD_NOT_OFFERED_CONFIRM
      }
      folder={folder}
    />
  );
}
