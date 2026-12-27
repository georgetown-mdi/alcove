import { useState } from "react";

import { Button, Group, Text } from "@mantine/core";

import { TermsChangeDelta } from "@components/TermsChangeDelta";
import { applyJobTermsProposal } from "@psi/jobClient/termsProposalClient";
import styles from "@styles/app.module.css";

import {
  APPLY_TERMS_LABEL,
  REVIEW_APPLIED_TERMS_LABEL,
  TERMS_APPLIED_ELSEWHERE_TEXT,
  TERMS_APPLIED_TEXT,
  TERMS_APPLIED_WARNED_TEXT,
  termsApplyOutcomeMessage,
} from "./termsChangeRecoveryModel";
import { CliWarningAlert } from "./CliWarningAlert";
import { WorkingFolderCommandLines } from "./WorkingFolderCommandLines";
import { termsApplyWarningNotice } from "./termsUpdateModel";

import type { RelayedTermsChange } from "@psi/jobClient/serverJobExchangeDriver";
import type { TermsApplyOutcomeMessage } from "./termsChangeRecoveryModel";
import type { TermsProposalApplyFailure } from "@psi/jobClient/termsProposalClient";

/** Why an apply wrote nothing, announced, and the command it names after the
 * announced sentence, so the region reads the sentence alone. */
function ApplyFailure({ outcome }: { outcome: TermsApplyOutcomeMessage }) {
  return (
    <>
      <Text size="sm" mt="xs" role="status">
        {outcome.message}
      </Text>
      {outcome.command !== undefined && (
        <WorkingFolderCommandLines
          command={outcome.command}
          ariaLabel="terms apply command"
        />
      )}
    </>
  );
}

type ApplyState =
  | { status: "idle" }
  | { status: "applying" }
  | { status: "applied"; warningNotice: string | undefined }
  | { status: "failed"; outcome: TermsProposalApplyFailure };

/**
 * The run step's account of a partner terms change a console run stopped on:
 * the change, and -- for a run of the opened configuration that wrote it as a
 * proposal -- the control that applies it to the mounted `alcove.yaml`
 * through the console's `alcove terms apply` (the console writes nothing
 * itself), then, where the page can, the one that reopens the updated
 * configuration for the next run.
 */
export function TermsChangeRecovery({
  termsChange,
  jobId,
  canApply,
  inWorkingFolder = false,
  onApplied,
  onReviewApplied,
}: {
  termsChange: RelayedTermsChange;
  jobId: string | undefined;
  /** Whether this run's proposal is one the console can apply: a run of the
   * opened configuration that wrote one. */
  canApply: boolean;
  /** Whether the run used the working folder's own alcove.yaml, so its
   * proposal is beside that file rather than in the run's folder. */
  inWorkingFolder?: boolean;
  onApplied?: () => void;
  /** Reopen the updated configuration; undefined on a page that cannot. */
  onReviewApplied?: () => void;
}) {
  const [state, setState] = useState<ApplyState>({ status: "idle" });
  const offersApply =
    canApply && termsChange.proposalWritten && jobId !== undefined;

  async function apply(): Promise<void> {
    if (jobId === undefined) return;
    setState({ status: "applying" });
    const outcome = await applyJobTermsProposal(jobId);
    if (outcome.kind === "applied") {
      setState({
        status: "applied",
        warningNotice: termsApplyWarningNotice(outcome),
      });
      onApplied?.();
    } else setState({ status: "failed", outcome: outcome.kind });
  }

  return (
    <>
      <TermsChangeDelta delta={termsChange.delta} escaped />
      {offersApply && state.status !== "applied" && (
        <Group mt="sm">
          <Button
            className={styles.wrapLabel}
            loading={state.status === "applying"}
            onClick={() => void apply()}
          >
            {APPLY_TERMS_LABEL}
          </Button>
        </Group>
      )}
      {state.status === "failed" && jobId !== undefined && (
        <ApplyFailure
          outcome={termsApplyOutcomeMessage(
            state.outcome,
            inWorkingFolder ? { inWorkingFolder: true } : { jobId },
          )}
        />
      )}
      {state.status === "applied" && (
        <>
          <Text size="sm" mt="xs" role="status">
            {onReviewApplied === undefined
              ? TERMS_APPLIED_ELSEWHERE_TEXT
              : state.warningNotice === undefined
                ? TERMS_APPLIED_TEXT
                : TERMS_APPLIED_WARNED_TEXT}
          </Text>
          {state.warningNotice !== undefined && (
            <CliWarningAlert notice={state.warningNotice} />
          )}
          {onReviewApplied !== undefined && (
            <Group mt="sm">
              <Button className={styles.wrapLabel} onClick={onReviewApplied}>
                {REVIEW_APPLIED_TERMS_LABEL}
              </Button>
            </Group>
          )}
        </>
      )}
    </>
  );
}
