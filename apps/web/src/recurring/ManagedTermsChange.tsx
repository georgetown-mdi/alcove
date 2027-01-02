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
  ManagedTermsChanged,
  ManagedTermsDecision,
  ManagedTermsWeighed,
} from "@psi/managed/managedTermsDecision";
import type { ManagedInputSource } from "@psi/managed/managedInputHandle";
import type { ManagedTermsProposal } from "@psi/managed/managedLocalStateShape";
import type { MatchingKeyUnavailableReason } from "@alcove/linkage-terms/matchingKeyAvailability";
import type { ReactNode } from "react";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { TermsChange } from "@alcove/exchange/protocolSetup";

/**
 * The question an attended run asks at the terms exchange when the partner's
 * terms differ: what they change, in the sentences the exchange's page reviews
 * them in, and Accept or Decline. The run's own list of differences stands in
 * where the exchange cannot take the terms. Escape and the Close
 * button decline. It shows over whichever page is open
 * (`askAboutTermsChange`), and `about` says which exchange it is for. Where
 * `weighed` may not be accepted it asks nothing: it says why the run stops. The
 * partner's names arrive raw from this browser's own run and are escaped where
 * they are shown.
 */
export function TermsChangeQuestion({
  about,
  change,
  weighed,
  continuesAs,
  kept,
  matchingKeyTurnedOff,
  onAnswer,
}: {
  about: ReactNode;
  change: TermsChange;
  /** What accepting does, where the run stops for the change. */
  weighed: ManagedTermsWeighed | undefined;
  /** What the change does to the exchange, where the run continues under it. */
  continuesAs: ManagedTermsChanged | undefined;
  /** Whether the change is stored for this page, where the run only stops. */
  kept: boolean;
  /** Why accepting turns off the matched-key column, absent where it does
   * not. */
  matchingKeyTurnedOff: MatchingKeyUnavailableReason | undefined;
  onAnswer: (accept: boolean) => void;
}) {
  const offered = weighed === undefined || managedTermsAcceptable(weighed);
  const decision = weighed?.decision;
  const changed = decision ?? continuesAs;
  const notes =
    decision === undefined ? [] : termsNoColumnNotes(decision, false);
  return (
    <QuestionDialog
      opened
      onClose={() => onAnswer(false)}
      title={TERMS_CHANGE_QUESTION_TITLE}
      size="lg"
      overPages
      says={
        <>
          {about}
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
          {changed === undefined ? (
            <TermsChangeDelta delta={change.delta} escaped={false} />
          ) : (
            <Text component="div" size="sm">
              <ManagedTermsSummary decision={changed} />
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
 * with Accept and Decline, offered whether or not a run is in flight.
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
  /** What went wrong with the last Accept or Decline, when one did not
   * complete. */
  failure: string | undefined;
  /** Takes the proposal on as `decision` shows it, over the input file `source`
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
            {ACCEPT_TERMS_CHANGE_LABEL}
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
