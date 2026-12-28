// What the console says of a run that stopped because the two parties' linkage
// terms differ. The words both parties read come from the shared catalog; the
// step is the console's own controls, by the kind of run.

import {
  TERMS_DIFFER,
  TERMS_DIFFER_PLAN,
  TERMS_DIFFER_STOPPED,
} from "@alcove/failure-causes/termsDifference";

import { LINKAGE_STRATEGY_LABEL } from "@psi/linkageStrategyChoice";
import { MAKE_TERMS_UPDATE_LABEL } from "@psi/termsUpdateLabels";
import { unsentColumnsCopy } from "@exchange/unsentColumnsCopy";

import {
  moveOutOfWorkingFolderStep,
  upperFirst,
} from "./consoleInvitationModel";
import { APPLY_TERMS_LABEL } from "./termsChangeRecoveryModel";
import { DISCARD_AND_OPEN_THE_CONFIGURATION } from "./mountedConfiguration";
import { TERMS_APPLY_INPUT_LABEL } from "./termsUpdateModel";
import { consoleNewInvitationStep } from "./partnerCertificateRefusal";

import type { ExchangeSeat } from "@exchange/exchangeRun";
import type { FailureCause } from "@alcove/failure-causes/failureCause";
import type { RelayedTermsChange } from "@psi/jobClient/serverJobExchangeDriver";

/** Which run stopped, and where its alert stands. */
interface TermsDifferenceRun {
  readonly seat: ExchangeSeat;
  /** A run of the `alcove.yaml` the operator opened. */
  readonly opened: boolean;
  readonly quickExchange: boolean;
  /** The alert is the start page's account of a run it found, whose way on is
   * Discard. */
  readonly onStartPage: boolean;
}

/** The alert's copy, and which controls stand beneath it. */
interface TermsDifferenceContent {
  title: string;
  message: string;
  settingsCannotResolve?: true;
  invitationMayResolve?: true;
}

function openedConfigurationStep(
  proposalWritten: boolean,
  startOver: string,
): string {
  const makeYours = `choose ${MAKE_TERMS_UPDATE_LABEL} on the review step and send it to them`;
  return proposalWritten
    ? `To apply theirs, choose ${APPLY_TERMS_LABEL} below. To have your ` +
        `partner apply yours, ${startOver}, then ${makeYours}.`
    : `${upperFirst(startOver)}. To have your partner apply yours, ` +
        `${makeYours}. To apply theirs, ask them for a terms update and put ` +
        `it under "${TERMS_APPLY_INPUT_LABEL}" there.`;
}

const QUICK_EXCHANGE_STEP =
  "Start over, and both choose the same " +
  `${LINKAGE_STRATEGY_LABEL.toLowerCase()}. A quick exchange takes its other ` +
  "terms from each party's input file: a phone, email, street number, ZIP, " +
  "state, or county column in only one of the two files makes them differ, " +
  "and the party whose file has it removes that column. Or choose Create an " +
  "invitation on the start page, and agree on the terms through it.";

function foundRunStep(seat: ExchangeSeat): string {
  return seat === "acceptor"
    ? "Ask your partner for a new invitation with the terms you agree on, " +
        "then choose Discard and accept it."
    : "Choose Discard. If alcove.yaml is in your working folder, " +
        `${moveOutOfWorkingFolderStep()}. Then set the exchange up again ` +
        "with the terms you agree on.";
}

/**
 * The alert for a run the parties' terms stopped, from the event's facts and
 * the run's kind. Where the only difference is columns this party does not
 * send, and the run's columns are set on a step here, the copy names them and
 * that step; otherwise it is the plan both parties read, then how this run
 * does its part. The terms themselves are listed beneath it.
 */
export function consoleTermsDifferenceContent(
  { delta, proposalWritten, firstRun }: RelayedTermsChange,
  cause: FailureCause | undefined,
  { seat, opened, quickExchange, onStartPage }: TermsDifferenceRun,
): TermsDifferenceContent {
  const plan = `${TERMS_DIFFER_STOPPED} ${TERMS_DIFFER_PLAN}`;
  // No step follows: applying the partner's terms would leave the
  // configuration unable to load.
  if (
    cause?.kind === "terms-change-not-taken" &&
    cause.reason === "would-not-load"
  )
    return {
      title: TERMS_DIFFER,
      message: plan,
      settingsCannotResolve: true,
    };
  const startOver = onStartPage
    ? DISCARD_AND_OPEN_THE_CONFIGURATION
    : "start over";
  const askedFor = delta.sent?.removed ?? [];
  const setsColumnsHere = opened || (seat === "acceptor" && !onStartPage);
  // This party never refuses over the columns it sends, so where nothing else
  // differs and it gave no cause of its own, the partner stopped the run.
  if (
    cause === undefined &&
    askedFor.length > 0 &&
    delta.received === undefined &&
    delta.partnerDeduplicate === undefined &&
    delta.otherTerms.length === 0 &&
    setsColumnsHere
  )
    return {
      ...unsentColumnsCopy({
        columns: askedFor,
        sendsUnaskedColumns: (delta.sent?.added.length ?? 0) > 0,
        reachColumns: opened ? startOver : "choose Back to your columns",
        invitationMayBeSpent: firstRun === true,
      }),
      invitationMayResolve: true,
    };
  const columnsStep =
    askedFor.length > 0 && setsColumnsHere
      ? " To send the columns your partner asks for, set them to be sent " +
        "to your partner on the columns step."
      : "";
  const step = opened
    ? openedConfigurationStep(proposalWritten, startOver) +
      (firstRun === true && (delta.received?.removed.length ?? 0) > 0
        ? " To receive the columns your partner does not send, ask them to " +
          "send those columns."
        : "")
    : onStartPage
      ? foundRunStep(seat)
      : quickExchange
        ? QUICK_EXCHANGE_STEP
        : `${upperFirst(consoleNewInvitationStep(seat))}.`;
  return {
    title: TERMS_DIFFER,
    message: `${plan} ${step}${columnsStep}`,
    settingsCannotResolve: true,
  };
}
