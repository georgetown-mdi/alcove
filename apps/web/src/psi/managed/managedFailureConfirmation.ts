/**
 * The pure composition of the Tier-2 (unexplained handshake failure) out-of-band
 * confirmation: the forwardable, pre-filled message the operator sends the partner,
 * and the two-outcome gate the partner's reply feeds (see
 * docs/notes/managed-exchange-design.md, "Telling a desync from an attack").
 * Without a grace window the tool cannot cryptographically distinguish a desync
 * from an attack, so the operator -- not the tool -- makes the call out-of-band;
 * this module structures the confirmation so the operator sends a precise message
 * rather than synthesizing prose under stress, and routes the reply through a
 * two-outcome gate rather than a free-form judgment.
 *
 * The message is PLAIN TEXT the operator copies -- no auto-sending -- and it
 * interpolates only THIS record's own local fields (the label and the failure time),
 * never a partner-influenced value: an active impersonator must not be able to steer
 * the message the operator forwards. The three asks are fixed and follow the doc
 * exactly: confirm identity on the out-of-band channel (not just reply), report what
 * the partner's own tool observed and when (a real failure on their side, not
 * inferred from this side's failure alone), and whether they ran from more than one
 * place (an accidental self-fork is indistinguishable from an attack at the other
 * party). The secret-farming caveat is why "did you also see a failure" is not enough:
 * the confirmation must VERIFY a real partner-side failure, never rubber-stamp the
 * benign reading, so an adversary who provokes failures cannot farm an operator who
 * re-invites on autopilot.
 *
 * Pure and platform-free: the copy is composed from record fields, and the gate is a
 * two-value routing decision. The host component renders the message for copying and
 * calls {@link routeConfirmationReply} with the operator's chosen outcome.
 */

import { dateTimeLabel } from "../formatting";

import {
  raisedStandingCondition,
  standingConditionFrom,
} from "./managedRecordLastRun";

import type { ManagedExchangeRecord } from "./managedExchangeRecord";

/** The two answers to whether the partner confirmed the failure on their side --
 * the two-outcome gate, not a free-form judgment. `"confirmed-partner-failure"`
 * is yes; `"suspected-compromise"` is no or not sure (an unconfirmed identity, no
 * partner-side failure, or a reported second run-place). */
type ConfirmationOutcome = "confirmed-partner-failure" | "suspected-compromise";

/** Where the gate routes each outcome: a confirmed partner-side failure proceeds to
 * fast re-invite; a suspected compromise is routed to the fixed compromise
 * response (turn the schedule off, stop a run waiting for the partner, and show
 * the advice), NOT a quiet re-invite. */
type ConfirmationRoute = "reinvite" | "compromise-response";

/** The composed confirmation the Tier-2 surface renders: the forwardable message the
 * operator copies, the gate's question with the line above it, and its two
 * answers. */
interface ManagedFailureConfirmation {
  /** The pre-filled out-of-band message the operator forwards to the partner, plain
   * text, interpolating only this record's own local fields. */
  message: string;
  /** The line shown above the question: to wait for the reply, and the replies
   * the question does not ask about that are still a no. */
  answerGuidance: string;
  /** The question the two gate options answer. It asks about a failure on the
   * partner's own side, not about a reply. */
  question: string;
  /** The label for the yes answer, which routes to fast re-invite. This option
   * is the one that clears the condition and re-invites on the channel the
   * message went out on. */
  confirmedOption: string;
  /** The label for the suspected-compromise gate option, which routes to the
   * compromise response. */
  suspectedCompromiseOption: string;
}

/**
 * Compose the forwardable confirmation message from a record's own local fields. The
 * partnership label (or a neutral fallback when unlabeled) and the failure times --
 * the standing condition's instant where one stands, the last run's otherwise, and a
 * later run that failed the same way beside it -- are this record's own local values
 * -- never partner-influenced -- so an impersonator cannot steer the message. The
 * three asks are fixed and follow the doc's framing exactly; the message names no
 * benign cause and offers the partner no leading "you also saw a failure, right?" --
 * it asks the partner to report what their tool observed, so a real partner-side
 * failure is established rather than assumed.
 */
export function composeConfirmationMessage(
  record: ManagedExchangeRecord,
): string {
  const partnership =
    record.label === "" ? "our recurring data exchange" : `"${record.label}"`;
  // The standing condition's instant first: where one stands, the handshake the
  // operator is asking about is the one that raised it, and `lastRun` may since
  // hold a no-show or a success that is not what they are confirming.
  const at = raisedStandingCondition(record)?.since ?? record.lastRun?.at;
  const when = at !== undefined ? dateTimeLabel(new Date(at)) : undefined;
  const recurrence = laterFailureOfSameKind(record);
  const again =
    recurrence !== undefined ? dateTimeLabel(new Date(recurrence)) : undefined;
  let failedLine = `A run of ${partnership} failed to authenticate on my side`;
  if (when !== undefined) failedLine += ` on ${when}`;
  if (again !== undefined) failedLine += `, and again on ${again}`;
  failedLine += ".";
  return [
    failedLine,
    "",
    "Before I re-establish the connection, I need to confirm this was an ordinary",
    "problem on your side and not someone impersonating one of us. Please reply on",
    "this channel and:",
    "",
    "1. Confirm it is really you - say something only you and I would know, not just",
    "   reply to this message.",
    "2. Tell me what your own Alcove reported, and when. I need to know a real",
    "   failure happened on your side, not just that mine failed.",
    "3. Tell me whether you have run this exchange from more than one place - a second",
    "   browser or profile, another device, or a restored backup. That can cause this",
    "   without anyone attacking us, and it is the only way we can tell.",
    "",
    "Once you confirm all three, I will send a fresh invitation to reconnect.",
  ].join("\n");
}

/** The instant of a later run that failed the same way the standing condition was
 * raised over, or `undefined` where there is none. First raise wins, so an unanswered
 * condition keeps the first occasion's instant while `lastRun` holds the failure the
 * operator just watched; the message names both, so the partner checks their logs for
 * that occasion too. The failure class is read off the entry the same way a condition
 * is raised from it ({@link standingConditionFrom}). */
function laterFailureOfSameKind(
  record: ManagedExchangeRecord,
): string | undefined {
  const condition = raisedStandingCondition(record);
  const lastRun = record.lastRun;
  if (condition === undefined || lastRun === undefined) return undefined;
  const recent = standingConditionFrom(lastRun);
  if (recent === undefined || recent.kind !== condition.kind) return undefined;
  return Date.parse(recent.since) > Date.parse(condition.since)
    ? recent.since
    : undefined;
}

/**
 * Compose the full Tier-2 confirmation for a record: the forwardable message, and
 * the gate's question, the line above it, and its answers. Those are fixed copy;
 * the message is the record's own (see {@link composeConfirmationMessage}).
 */
export function composeManagedFailureConfirmation(
  record: ManagedExchangeRecord,
): ManagedFailureConfirmation {
  return {
    message: composeConfirmationMessage(record),
    answerGuidance:
      "Wait for your partner's reply. If you can't tell that it is really " +
      "them, or they ran this exchange from more than one place, answer no.",
    question: "Did your partner confirm that it failed on their side too?",
    confirmedOption: "Yes, they confirmed it",
    suspectedCompromiseOption: "No, or I'm not sure",
  };
}

/**
 * Route the partner's reply through the two-outcome gate: a confirmed real
 * partner-side failure proceeds to fast re-invite; a suspected compromise is
 * routed to the compromise response. There is no third "maybe" outcome: an
 * unconfirmed reply always routes as compromise.
 */
export function routeConfirmationReply(
  outcome: ConfirmationOutcome,
): ConfirmationRoute {
  return outcome === "confirmed-partner-failure"
    ? "reinvite"
    : "compromise-response";
}

/** The compromise-response copy the suspected-compromise leg shows: it names
 * the fixed compromise response -- treat the exchange's secret as exposed, stop
 * running the exchange, do not re-invite the way the last invitation went -- and
 * points at the operator's usual security process. It invents no new security
 * guidance; it states the doc's framing for a suspected compromise and stops.
 * Owner-reviewed copy. */
export const COMPROMISE_RESPONSE_TITLE = "Treat this as a possible compromise";

export const COMPROMISE_RESPONSE_MESSAGE =
  "Treat this exchange's secret as exposed. Stop running this exchange and " +
  "follow your organization's process for a suspected compromise. Do not send " +
  "a new invitation the way you sent the last one: it could reach whoever is " +
  "interfering.";

/** What the advice adds where the answer stopped this window's run. */
export const COMPROMISE_RUN_STOPPED_NOTE =
  "The run that was waiting for your partner was stopped, and nothing was " +
  "exchanged.";

/** What the advice adds while a run no stop reaches is still under way. */
export const COMPROMISE_RUN_GOES_ON_NOTE =
  "A run in this window has already met your partner, so it was not stopped " +
  "and goes on.";

/** What the page states of an exchange with no schedule, once the operator
 * gives the suspected-compromise answer and while an unexplained failure
 * stands. */
export const SCHEDULE_OFF_NOTE =
  "This exchange's schedule is off. Scheduled runs start only if you turn it " +
  "on under Local settings.";

/** The heading over an answer whose schedule change this device could not save. */
export const SCHEDULE_STILL_ON_TITLE = "The schedule is still on";

/** What to do where the answer could not turn the schedule off. */
export const SCHEDULE_STILL_ON_REASON =
  "This device could not save the change, so scheduled runs still start. Turn " +
  "the schedule off under Local settings. If that does not save either, remove " +
  "the exchange.";
