import { useMemo } from "react";

import { Alert, Button, Group, Text } from "@mantine/core";

import { BusyButton } from "@components/BusyButton";
import { QuestionDialog } from "@components/QuestionDialog";
import { TermsChangeDelta } from "@components/TermsChangeDelta";
import { managedTermsProposalDelta } from "@psi/managed/managedTermsProposal";
import { matchingKeyTurnedOffBy } from "@psi/managed/managedRecordTerms";

import {
  ACCEPT_TERMS_CHANGE_LABEL,
  APPLY_TERMS_PROPOSAL_LABEL,
  DECLINE_TERMS_CHANGE_LABEL,
  STOP_RUN_LABEL,
  TERMS_CHANGE_QUESTION_TITLE,
  termsChangeQuestionText,
  termsProposalText,
} from "./managedTermsChangeModel";
import { ManagedTermsReviewBody } from "./ManagedTermsReview";
import { termsShortfallText } from "./managedTermsReviewModel";
import { useManagedTermsReview } from "./useManagedTermsReview";

import type {
  ManagedTermsApplyWrite,
  ManagedTermsDecision,
  ManagedTermsShortfall,
} from "@psi/managed/managedTermsDecision";
import type { ManagedInputSource } from "@psi/managed/managedInputHandle";
import type { ManagedTermsProposal } from "@psi/managed/managedLocalStateShape";
import type { MatchingKeyUnavailableReason } from "@alcove/linkage-terms/matchingKeyAvailability";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { TermsChange } from "@alcove/exchange/protocolSetup";

/**
 * The question an attended run asks at the terms exchange when the partner's
 * terms differ: the differences, and Accept or Decline. Closing the dialog any
 * other way declines, so the run never waits on a question nobody sees. With a
 * `shortfall` it asks nothing: it says why the run stops. The partner's names arrive raw from this browser's own run and are escaped
 * where they are shown.
 */
export function TermsChangeQuestion({
  change,
  shortfall,
  matchingKeyTurnedOff,
  onAnswer,
}: {
  change: TermsChange;
  /** Why the exchange cannot run under the partner's terms, absent where it
   * can. */
  shortfall: ManagedTermsShortfall | undefined;
  /** Why accepting turns off the matched-key column, absent where it does
   * not. */
  matchingKeyTurnedOff: MatchingKeyUnavailableReason | undefined;
  onAnswer: (accept: boolean) => void;
}) {
  return (
    <QuestionDialog
      opened
      onClose={() => onAnswer(false)}
      title={TERMS_CHANGE_QUESTION_TITLE}
      size="lg"
      says={
        <>
          <Text size="sm" mb="sm">
            {shortfall === undefined
              ? termsChangeQuestionText(
                  change.continuable,
                  matchingKeyTurnedOff,
                )
              : termsShortfallText(shortfall, change.partnerTerms)}
          </Text>
          <TermsChangeDelta delta={change.delta} escaped={false} />
        </>
      }
    >
      <Group mt="md">
        {shortfall === undefined && (
          <Button onClick={() => onAnswer(true)}>
            {ACCEPT_TERMS_CHANGE_LABEL}
          </Button>
        )}
        <Button variant="default" onClick={() => onAnswer(false)}>
          {shortfall === undefined
            ? DECLINE_TERMS_CHANGE_LABEL
            : STOP_RUN_LABEL}
        </Button>
      </Group>
    </QuestionDialog>
  );
}

/**
 * The partner's terms a run refused and kept, reviewed over the input file,
 * with Apply and Decline, offered whether or not a run is in flight. Mount one
 * for each proposal, since it holds the column choices made for one.
 */
export function TermsProposalPanel({
  record,
  proposal,
  busy,
  failure,
  onApply,
  onDecline,
}: {
  record: RunnableManagedExchangeRecord;
  proposal: ManagedTermsProposal;
  busy: boolean;
  /** What went wrong with the last Apply or Decline, when one did not
   * complete. */
  failure: string | undefined;
  /** Applies the proposal as `decision` shows it, over the input file `source`
   * names. */
  onApply: (
    decision: ManagedTermsDecision,
    source: ManagedInputSource | undefined,
  ) => Promise<void>;
  onDecline: () => void;
}) {
  const { partnerTerms } = proposal;
  const write = useMemo(
    (): ManagedTermsApplyWrite => ({ scope: "apply", partnerTerms }),
    [partnerTerms],
  );
  const review = useManagedTermsReview(record, write);
  const { decision, source } = review;
  return (
    <Alert color="warn" title={TERMS_CHANGE_QUESTION_TITLE} mb="md">
      <Text size="sm" mb="sm">
        {termsProposalText(
          decision === undefined
            ? undefined
            : matchingKeyTurnedOffBy(
                record.exchangeFile,
                decision.exchangeFile,
              ),
        )}
      </Text>
      <ManagedTermsReviewBody
        record={record}
        delta={managedTermsProposalDelta(proposal)}
        review={review}
      />
      <Group mt="md">
        {decision?.acceptable === true && (
          <BusyButton
            busy={busy}
            onClick={() =>
              void onApply(decision, source).then(() => review.reread())
            }
          >
            {APPLY_TERMS_PROPOSAL_LABEL}
          </BusyButton>
        )}
        <BusyButton variant="default" disabled={busy} onClick={onDecline}>
          {DECLINE_TERMS_CHANGE_LABEL}
        </BusyButton>
      </Group>
      {failure !== undefined && (
        <Text size="sm" mt="xs" role="status">
          {failure}
        </Text>
      )}
    </Alert>
  );
}
