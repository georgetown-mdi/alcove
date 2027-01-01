import { useEffect, useId, useRef, useState } from "react";

import { Group, Text } from "@mantine/core";

import { AnswerInPlace } from "@components/AnswerInPlace";
import { BusyButton } from "@components/BusyButton";
import { StatusRegion } from "@components/StatusRegion";
import { TermsChangeDelta } from "@components/TermsChangeDelta";
import { applyJobTermsProposal } from "@psi/jobClient/termsProposalClient";
import { readJobRendezvous } from "@psi/jobClient/workInputClient";
import styles from "@styles/app.module.css";
import { withTimeout } from "@alcove/connection-settings/promise";

import {
  APPLY_TERMS_LABEL,
  ON_WINDOWS_ANSWER_TIMEOUT_MS,
  REVIEW_APPLIED_TERMS_LABEL,
  TERMS_APPLIED_ELSEWHERE_TEXT,
  TERMS_APPLIED_TEXT,
  TERMS_APPLIED_WARNED_TEXT,
  termsApplyOutcomeMessage,
  termsApplyUnconfirmed,
} from "./termsChangeRecoveryModel";
import { CliTermsSummary } from "./CliTermsSummary";
import { CliWarningAlert } from "./CliWarningAlert";
import { ConfigurationRewriteButton } from "./ConfigurationRewriteButton";
import { OneOffCommandLines } from "./OneOffCommandLines";
import { termsApplyWarningNotice } from "./termsUpdateModel";
import { useBackToEditing } from "./ReopenConfigurationButton";

import type { BackToEditing } from "./useOpenedConfiguration";
import type { ConfigurationRewrites } from "./ConfigurationRewriteButton";
import type { RelayedTermsChange } from "@psi/jobClient/serverJobExchangeDriver";
import type { TermsApplyOutcomeMessage } from "./termsChangeRecoveryModel";

/** Why an apply wrote nothing, announced, and the command it names after the
 * announced sentence, so the region reads the sentence alone. */
function ApplyFailure({
  outcome,
}: {
  outcome: TermsApplyOutcomeMessage | undefined;
}) {
  return (
    <>
      <StatusRegion>
        {outcome !== undefined && (
          <Text size="sm" mt="xs">
            {outcome.message}
          </Text>
        )}
      </StatusRegion>
      {outcome?.command !== undefined && (
        <OneOffCommandLines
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
  | { status: "failed"; outcome: TermsApplyOutcomeMessage };

/**
 * The run step's account of the difference in terms a console run stopped on:
 * the difference, in the command line's sentences where it printed them, and --
 * for a run of the opened configuration that wrote it as a proposal -- the control that applies it to the mounted `alcove.yaml`
 * through the console's `alcove terms apply` (the console writes nothing
 * itself), then, where the page can, the one that reopens the updated
 * configuration for the next run.
 */
export function TermsChangeRecovery({
  termsChange,
  jobId,
  canApply,
  rewrites,
  onApplied,
  onUnconfirmed,
  reviewApplied,
  reviewHeldReason,
}: {
  termsChange: RelayedTermsChange;
  jobId: string | undefined;
  /** Whether this run's proposal is one the console can apply: a run of the
   * opened configuration that wrote one. */
  canApply: boolean;
  /** How a page that holds the opened configuration makes the apply. */
  rewrites?: ConfigurationRewrites;
  onApplied?: () => void;
  /** Told of an apply the console did not confirm, so the page reads
   * alcove.yaml only once the operator opens it. */
  onUnconfirmed?: () => void;
  /** The way back to the steps with the updated configuration; undefined on a
   * page without one, which offers Discard in place of Start over. */
  reviewApplied?: BackToEditing;
  /** Why it cannot be reopened yet. */
  reviewHeldReason?: string | undefined;
}) {
  const reviewHeldReasonId = useId();
  const { goBack, busy, notOpened } = useBackToEditing(
    reviewApplied,
    REVIEW_APPLIED_TERMS_LABEL,
  );
  const [state, setState] = useState<ApplyState>({ status: "idle" });
  const offersApply =
    canApply && termsChange.proposalWritten && jobId !== undefined;
  const onWindowsAnswer = useRef(Promise.resolve(false));

  // Asked before an apply fails, since a console that did not answer the apply
  // may not answer this either.
  useEffect(() => {
    if (!offersApply) return;
    onWindowsAnswer.current = readJobRendezvous().then(
      (rendezvous) => rendezvous?.onWindows === true,
    );
  }, [offersApply]);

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
      return;
    }
    if (termsApplyUnconfirmed(outcome.kind)) onUnconfirmed?.();
    const wayBack = reviewApplied === undefined ? "discard" : "start over";
    let message = termsApplyOutcomeMessage(outcome.kind, false, wayBack);
    // Settled before the failure shows, so that the announced sentence and its
    // command do not change once shown.
    if (message.command !== undefined) {
      const onWindows = await withTimeout(
        onWindowsAnswer.current,
        ON_WINDOWS_ANSWER_TIMEOUT_MS,
        "no answer on whether the console runs on Windows",
      ).catch(() => false);
      message = termsApplyOutcomeMessage(outcome.kind, onWindows, wayBack);
    }
    setState({ status: "failed", outcome: message });
  }

  return (
    <>
      {termsChange.summary === undefined ? (
        <TermsChangeDelta delta={termsChange.delta} escaped />
      ) : (
        <CliTermsSummary summary={termsChange.summary} />
      )}
      {offersApply && state.status !== "applied" && (
        <ConfigurationRewriteButton
          label={APPLY_TERMS_LABEL}
          loading={state.status === "applying"}
          rewrites={rewrites}
          write={apply}
        />
      )}
      {offersApply && state.status !== "applied" && (
        <ApplyFailure
          outcome={state.status === "failed" ? state.outcome : undefined}
        />
      )}
      {state.status === "applied" && (
        <>
          <AnswerInPlace>
            <Text size="sm" mt="xs">
              {reviewApplied === undefined
                ? TERMS_APPLIED_ELSEWHERE_TEXT
                : state.warningNotice === undefined
                  ? TERMS_APPLIED_TEXT
                  : TERMS_APPLIED_WARNED_TEXT}
            </Text>
          </AnswerInPlace>
          {state.warningNotice !== undefined && (
            <CliWarningAlert notice={state.warningNotice} />
          )}
          {reviewApplied !== undefined && (
            <>
              <Group mt="sm">
                <BusyButton
                  className={styles.wrapLabel}
                  busy={busy}
                  disabled={reviewHeldReason !== undefined}
                  aria-describedby={
                    reviewHeldReason === undefined
                      ? undefined
                      : reviewHeldReasonId
                  }
                  onClick={goBack}
                >
                  {REVIEW_APPLIED_TERMS_LABEL}
                </BusyButton>
              </Group>
              {notOpened}
              {reviewHeldReason !== undefined && (
                <Text size="sm" mt="xs" id={reviewHeldReasonId}>
                  {reviewHeldReason}
                </Text>
              )}
            </>
          )}
        </>
      )}
    </>
  );
}
