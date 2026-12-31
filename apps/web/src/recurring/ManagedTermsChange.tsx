import { useMemo } from "react";

import { Alert, Button, Group, Text } from "@mantine/core";

import { BusyButton } from "@components/BusyButton";
import { QuestionDialog } from "@components/QuestionDialog";
import { TermsChangeDelta } from "@components/TermsChangeDelta";
import { managedTermsAcceptable } from "@psi/managed/managedTermsDecision";
import { managedTermsProposalDelta } from "@psi/managed/managedTermsProposal";
import { matchingKeyTurnedOffBy } from "@psi/managed/managedRecordTerms";

import {
  ACCEPT_TERMS_CHANGE_LABEL,
  APPLY_TERMS_PROPOSAL_LABEL,
  DECLINE_TERMS_CHANGE_LABEL,
  STOP_RUN_LABEL,
  TERMS_CHANGE_QUESTION_TITLE,
  termsLead,
} from "./managedTermsChangeModel";
import { ManagedNewTerms, ManagedTermsSummary } from "./ManagedTermsSummary";
import {
  termsNoColumnNotes,
  termsStopRunText,
} from "./managedTermsReviewModel";
import { ManagedTermsReviewBody } from "./ManagedTermsReview";
import { useManagedTermsReview } from "./useManagedTermsReview";

import type {
  ManagedTermsApplyWrite,
  ManagedTermsDecision,
  ManagedTermsWeighed,
} from "@psi/managed/managedTermsDecision";
import type { ManagedInputSource } from "@psi/managed/managedInputHandle";
import type { ManagedTermsProposal } from "@psi/managed/managedLocalStateShape";
import type { MatchingKeyUnavailableReason } from "@alcove/linkage-terms/matchingKeyAvailability";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { TermsChange } from "@alcove/exchange/protocolSetup";

/**
 * The question an attended run asks at the terms exchange when the partner's
 * terms differ: the differences, and Accept or Decline. Closing the dialog any
 * other way declines, so the run never waits on a question nobody sees. Where
 * `weighed` may not be accepted it asks nothing: it says why the run stops. The
 * partner's names arrive raw from this browser's own run and are escaped where
 * they are shown.
 */
export function TermsChangeQuestion({
  change,
  weighed,
  kept,
  matchingKeyTurnedOff,
  onAnswer,
}: {
  change: TermsChange;
  /** What accepting does, where the run stops for the change. */
  weighed: ManagedTermsWeighed | undefined;
  /** Whether the change is stored for this page, where the run only stops. */
  kept: boolean;
  /** Why accepting turns off the matched-key column, absent where it does
   * not. */
  matchingKeyTurnedOff: MatchingKeyUnavailableReason | undefined;
  onAnswer: (accept: boolean) => void;
}) {
  const offered = weighed === undefined || managedTermsAcceptable(weighed);
  const decision = weighed?.decision;
  const notes = decision === undefined ? [] : termsNoColumnNotes(decision);
  return (
    <QuestionDialog
      opened
      onClose={() => onAnswer(false)}
      title={TERMS_CHANGE_QUESTION_TITLE}
      size="lg"
      says={
        <>
          <Text size="sm" mb="sm">
            {termsLead(
              change.continuable ? "run" : "run-stops",
              offered,
              matchingKeyTurnedOff,
            )}
          </Text>
          {!offered && (
            <Text size="sm" mb="sm">
              {termsStopRunText(weighed, kept)}
            </Text>
          )}
          {notes.map((note) => (
            <Text key={note} size="sm" mb="sm">
              {note}
            </Text>
          ))}
          {decision === undefined ? (
            <TermsChangeDelta delta={change.delta} escaped={false} />
          ) : (
            <Text component="div" size="sm">
              <ManagedTermsSummary decision={decision} />
            </Text>
          )}
        </>
      }
    >
      {decision !== undefined && <ManagedNewTerms decision={decision} />}
      <Group mt="md">
        {offered && (
          <Button onClick={() => onAnswer(true)}>
            {ACCEPT_TERMS_CHANGE_LABEL}
          </Button>
        )}
        <Button variant="default" onClick={() => onAnswer(false)}>
          {offered ? DECLINE_TERMS_CHANGE_LABEL : STOP_RUN_LABEL}
        </Button>
      </Group>
    </QuestionDialog>
  );
}

/**
 * The partner's terms a run refused and kept, reviewed over the input file,
 * with Apply and Decline, offered whether or not a run is in flight.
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
  const { offered, source } = review;
  return (
    <Alert color="warn" title={TERMS_CHANGE_QUESTION_TITLE} mb="md">
      <Text size="sm" mb="sm">
        {termsLead(
          "kept",
          offered !== undefined,
          offered &&
            matchingKeyTurnedOffBy(record.exchangeFile, offered.exchangeFile),
        )}
      </Text>
      <ManagedTermsReviewBody
        delta={managedTermsProposalDelta(proposal)}
        review={review}
      />
      <Group mt="md">
        {offered !== undefined && (
          <BusyButton
            busy={busy}
            onClick={() =>
              void onApply(offered, source).then(() => review.reread())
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
