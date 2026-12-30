import { Alert, Button, Group, Text } from "@mantine/core";

import { BusyButton } from "@components/BusyButton";
import { QuestionDialog } from "@components/QuestionDialog";
import { TermsChangeDelta } from "@components/TermsChangeDelta";
import { managedTermsProposalDelta } from "@psi/managed/managedTermsProposal";

import {
  ACCEPT_TERMS_CHANGE_LABEL,
  APPLY_TERMS_PROPOSAL_LABEL,
  DECLINE_TERMS_CHANGE_LABEL,
  TERMS_CHANGE_QUESTION_TITLE,
  termsChangeQuestionText,
  termsProposalText,
} from "./managedTermsChangeModel";

import type { ManagedTermsProposal } from "@psi/managed/managedLocalStateShape";
import type { MatchingKeyUnavailableReason } from "@alcove/linkage-terms/matchingKeyAvailability";
import type { TermsChange } from "@alcove/exchange/protocolSetup";

/**
 * The question an attended run asks at the terms exchange when the partner's
 * terms differ: the differences, and Accept or Decline. Closing the dialog any
 * other way declines, so the run never waits on a question nobody sees. The
 * partner's names arrive raw from this browser's own run and are escaped
 * where they are shown.
 */
export function TermsChangeQuestion({
  change,
  matchingKeyTurnedOff,
  onAnswer,
}: {
  change: TermsChange;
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
            {termsChangeQuestionText(change.continuable, matchingKeyTurnedOff)}
          </Text>
          <TermsChangeDelta delta={change.delta} escaped={false} />
        </>
      }
    >
      <Group mt="md">
        <Button onClick={() => onAnswer(true)}>
          {ACCEPT_TERMS_CHANGE_LABEL}
        </Button>
        <Button variant="default" onClick={() => onAnswer(false)}>
          {DECLINE_TERMS_CHANGE_LABEL}
        </Button>
      </Group>
    </QuestionDialog>
  );
}

/**
 * The partner's terms a scheduled run refused and kept, with Apply and
 * Decline, offered whether or not a run is in flight.
 */
export function TermsProposalPanel({
  proposal,
  matchingKeyTurnedOff,
  busy,
  failure,
  onApply,
  onDecline,
}: {
  proposal: ManagedTermsProposal;
  /** Why applying the proposal turns off the matched-key column, absent
   * where it does not. */
  matchingKeyTurnedOff: MatchingKeyUnavailableReason | undefined;
  busy: boolean;
  /** What went wrong with the last Apply or Decline, when one did not
   * complete. */
  failure: string | undefined;
  onApply: () => void;
  onDecline: () => void;
}) {
  return (
    <Alert color="warn" title={TERMS_CHANGE_QUESTION_TITLE} mb="md">
      <Text size="sm" mb="sm">
        {termsProposalText(matchingKeyTurnedOff)}
      </Text>
      <TermsChangeDelta
        delta={managedTermsProposalDelta(proposal)}
        escaped={false}
      />
      <Group mt="md">
        <BusyButton busy={busy} onClick={onApply}>
          {APPLY_TERMS_PROPOSAL_LABEL}
        </BusyButton>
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
