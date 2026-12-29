import { createContext, useContext } from "react";

import { BusyButton } from "@components/BusyButton";

import {
  FailureRecoveryButton,
  RECORD_NOT_OFFERED_CONFIRM,
  untakenRecordConfirm,
} from "@exchange/RunSurface";
import { useDiscardFolder } from "@exchange/discardFolder";
import { useJobExchangeRecordOffer } from "@exchange/useJobExchangeRecordOffer";

import { START_UNDER_WAY_HOLD } from "@psi/inviterModel";

import {
  REOPEN_CONFIGURATION_LABEL,
  RUN_GOING_OR_FINISHED_HOLD,
} from "./mountedConfiguration";

/** The run that holds the review step's terms, or undefined for none:
 * `held` where it is still going or has finished, except one re-attached to
 * that finished without its results, and `discardedJob` the console job that
 * leaving it deletes, undefined where it stays there. */
export const RunBehindReviewContext = createContext<
  | {
      held: boolean;
      discardedJob: string | undefined;
      leaveAndReopen: () => void;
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
  if (run === undefined || (!run.held && job === undefined))
    return (
      <BusyButton
        variant="default"
        disabled={held}
        busy={loading}
        onClick={run?.leaveAndReopen ?? onReopen}
      >
        {REOPEN_CONFIGURATION_LABEL}
      </BusyButton>
    );
  const startHold = held ? START_UNDER_WAY_HOLD : undefined;
  return (
    <FailureRecoveryButton
      label={REOPEN_CONFIGURATION_LABEL}
      onAct={run.leaveAndReopen}
      heldReason={run.held ? RUN_GOING_OR_FINISHED_HOLD : startHold}
      recordConfirm={
        untakenRecordConfirm(recordOffer) && RECORD_NOT_OFFERED_CONFIRM
      }
      folder={folder}
    />
  );
}
