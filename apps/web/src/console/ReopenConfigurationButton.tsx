import { createContext, useContext } from "react";

import { Button } from "@mantine/core";

import {
  FailureRecoveryButton,
  RECORD_NOT_OFFERED_CONFIRM,
  untakenRecordConfirm,
} from "@exchange/RunSurface";
import { useDiscardFolder } from "@exchange/discardFolder";
import { useJobExchangeRecordOffer } from "@exchange/useJobExchangeRecordOffer";

import {
  REOPEN_CONFIGURATION_LABEL,
  RUN_NOT_STOPPED_HOLD,
  START_UNDER_WAY_HOLD,
} from "./mountedConfiguration";

/** The run that holds the review step's terms, or undefined for none:
 * `stopped` where it is known to have stopped unfinished, and `jobId` the
 * console job that leaving it deletes. */
export const RunBehindReviewContext = createContext<
  | { stopped: boolean; jobId: string | undefined; leaveAndReopen: () => void }
  | undefined
>(undefined);

/**
 * The review step's control that opens the configuration again. The steps
 * cannot take the file while a run holds their terms, so it then leaves that
 * run first, as the share step's does, and only where the run has stopped.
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
  const stopped = run?.stopped === true;
  const recordOffer = useJobExchangeRecordOffer(run?.jobId, stopped);
  const folder = useDiscardFolder(run?.jobId, stopped);
  if (run === undefined)
    return (
      <Button
        variant="default"
        disabled={held}
        loading={loading}
        onClick={onReopen}
      >
        {REOPEN_CONFIGURATION_LABEL}
      </Button>
    );
  const startHold = held ? START_UNDER_WAY_HOLD : undefined;
  return (
    <FailureRecoveryButton
      label={REOPEN_CONFIGURATION_LABEL}
      onAct={run.leaveAndReopen}
      heldReason={stopped ? startHold : RUN_NOT_STOPPED_HOLD}
      recordConfirm={
        untakenRecordConfirm(recordOffer) && RECORD_NOT_OFFERED_CONFIRM
      }
      folder={folder}
    />
  );
}
