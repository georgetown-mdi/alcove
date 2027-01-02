/**
 * The pure display derivation for a record's standing condition: the unanswered
 * evidence that this device's secret may no longer be the partnership's, kept
 * beside the run bookkeeping so a later no-show or a later success does not carry
 * it off (see docs/spec/MANAGED_EXCHANGE_RECORD.md, the `standingCondition` row).
 *
 * This is the condition's OWN surface, not a reading of the last run: it renders
 * wherever one stands, including on a record whose last run succeeded, and it
 * holds the clearance the operator reaches from a page where the condition has
 * gone unanswered. What clears a condition, and why a successful run clears
 * a failed save but not a failed handshake, is
 * docs/MANAGED_EXCHANGE.md, "A standing condition outlives the run that raised
 * it"; the two-outcome gate the unexplained tier routes through is the one the
 * live Tier-2 failure uses ({@link ../psi/managed/managedFailureConfirmation.ts}).
 *
 * No React and no store: the copy is composed from the record's own local fields,
 * so it is unit-testable in Node and the component stays thin over it.
 */

import {
  LATER_SUCCESS_CLEARS_ALERT,
  PARTNER_KEPT_SECRET_NEXT_RUN_REACHES,
  PARTNER_MAY_HAVE_SECRET_NEXT_RUN_MAY_REACH,
  PARTNER_SECRET_NOT_SAVED_PROBLEM,
  PARTNER_SECRET_NOT_SAVED_TITLE,
  RUN_SUCCEEDED_SINCE_SAME_SECRET,
  STORAGE_FAILURE_TITLE,
  partnerSecretNotSavedKeptRemedy,
  reinviteIfRunsKeepFailing,
} from "@psi/managed/managedFailureCopy";
import {
  managedStandingConditionTier,
  partnerStorageReach,
  storageReach,
} from "@psi/managed/managedFailureTiers";
import {
  raisedStandingCondition,
  standingConditionClearedBySuccess,
} from "@psi/managed/managedRecordLastRun";

import { dateTimeLabel } from "@psi/formatting";

import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedLocalState } from "@psi/managed/managedLocalStateShape";
import type { ManagedStandingTier } from "@psi/managed/managedFailureTiers";

/** How the operator clears a standing condition from the exchange's page.
 *
 * - `"confirmation"` -- through the two-outcome gate: a partner who confirms
 *   their identity and a real failure on their side clears it, and a suspected
 *   compromise does not, and turns the schedule off instead. The one
 *   tier where a failed-closed handshake has no benign explanation, so the
 *   operator's out-of-band work is what settles it.
 * - `"acknowledge"` -- with the short control below the copy. A tier whose
 *   explanation the record already holds gets no attack checklist
 *   (docs/MANAGED_EXCHANGE.md, "Telling a desync from an attack"), so
 *   acknowledging what it states is the whole of it. */
export type ManagedStandingClearance = "confirmation" | "acknowledge";

/** The standing condition as the exchange's page renders it. */
export interface ManagedStandingConditionView {
  /** The condition's own `since`, which tells it from one a later run raises. */
  since: string;
  /** The tier the condition resolves to. The page compares it against the state
   * a live run's own failure landed on: where the two are the same, that state
   * already carries this recovery, and a second copy of it beside the first would
   * offer the operator two of every control. */
  tier: ManagedStandingTier;
  /** The alert's title: the state, not a verdict on who caused it. */
  title: string;
  /** What stands, since when, and what resolves it. */
  message: string;
  /** How the operator clears it from this page. */
  clearance: ManagedStandingClearance;
  /** When the re-invite recovery beside it applies: `"if-runs-keep-failing"`
   * where the message names the next run as the step, `"none"` where a run
   * since then succeeded, and now where absent. */
  reinvite?: "if-runs-keep-failing" | "none";
}

/** The label on the acknowledge control. Short, and it states what the click
 * does rather than what the operator believes: the record keeps no account of
 * why a condition was cleared. */
export const STANDING_CONDITION_CLEAR_LABEL = "Clear this";

/** The line a tier no run clears ends on: the condition outlives the runs
 * after it, so an operator does not take a state nothing has answered as
 * resolved. */
const STANDS_UNTIL = "A later run, even a successful one, does not clear this.";

/**
 * The standing condition's view for a record, or `undefined` for a record holding
 * none. The instant is the condition's own `since` -- the run that raised it --
 * never the last run's, which may since be a no-show or a success.
 *
 * `local` supplies the import marker, which decides whether a restore since the
 * last success explains a failed-closed handshake. The tiering itself is the
 * record modules' ({@link managedStandingConditionTier}), so this surface and the
 * failure tiers cannot disagree about what a condition means. `now` decides
 * whether the record's previous secret would still be offered
 * ({@link partnerStorageReach}).
 */
export function managedStandingConditionView(
  record: ManagedExchangeRecord,
  local: ManagedLocalState | undefined,
  now: number,
): ManagedStandingConditionView | undefined {
  const condition = raisedStandingCondition(record);
  if (condition === undefined) return undefined;
  const { since } = condition;
  const when = dateTimeLabel(new Date(since));
  const tier = managedStandingConditionTier(condition, local);
  switch (tier) {
    case "storage":
      return storageView(record, since, when);
    case "partner-storage":
      return partnerStorageView(record, since, when, now);
    case "imported":
      return {
        since,
        tier,
        title: "This exchange was restored from a backup or key file",
        message:
          `A run on ${when} could not verify your partner; this restored ` +
          "copy may have an older secret. " +
          `Re-invite your partner. ${STANDS_UNTIL}`,
        clearance: "acknowledge",
      };
    default:
      return {
        since,
        tier,
        title: "A run failed and has not been explained",
        message:
          `A run on ${when} could not verify your partner: an ordinary ` +
          "problem on their side, or a sign someone is interfering. Confirm " +
          `with your partner before you re-invite. ${STANDS_UNTIL}`,
        clearance: "confirmation",
      };
  }
}

/** The storage condition's view, by what its failed save recorded and the
 * runs since ({@link storageReach}). The copy says a run clears it only where
 * one does ({@link standingConditionClearedBySuccess}). */
function storageView(
  record: ManagedExchangeRecord,
  since: string,
  when: string,
): ManagedStandingConditionView {
  const clearedByRun = standingConditionClearedBySuccess(record);
  const failed = `A run on ${when} changed this exchange's secret and could not save the change`;
  const base = {
    since,
    tier: "storage" as const,
    title: STORAGE_FAILURE_TITLE,
    clearance: "acknowledge" as const,
  };
  const reach = storageReach(record);
  switch (reach) {
    case "succeeded-since":
      return {
        ...base,
        message: `${failed}. ${RUN_SUCCEEDED_SINCE_SAME_SECRET}`,
        reinvite: "none",
      };
    case "next-run-heals":
    case "next-run-may-heal":
      return {
        ...base,
        message:
          `${failed}. ` +
          (reach === "next-run-heals"
            ? PARTNER_KEPT_SECRET_NEXT_RUN_REACHES
            : PARTNER_MAY_HAVE_SECRET_NEXT_RUN_MAY_REACH) +
          " " +
          `${reinviteIfRunsKeepFailing(record.side)} ` +
          (clearedByRun
            ? LATER_SUCCESS_CLEARS_ALERT
            : "Once a later run succeeds, you are both on the new secret " +
              "and you can clear this."),
        reinvite: "if-runs-keep-failing",
      };
    case "reinvite":
      return {
        ...base,
        message:
          `${failed}, so your partner may hold a secret this device does ` +
          "not. Re-invite your partner to reconnect." +
          (clearedByRun ? "" : ` ${STANDS_UNTIL}`),
      };
  }
}

/** The partner-storage condition's view, by what the record can still do
 * ({@link partnerStorageReach}). The copy says a run clears it only where one
 * does ({@link standingConditionClearedBySuccess}). */
function partnerStorageView(
  record: ManagedExchangeRecord,
  since: string,
  when: string,
  now: number,
): ManagedStandingConditionView {
  const clearedByRun = standingConditionClearedBySuccess(record);
  const stopped = `A run on ${when} stopped because ${PARTNER_SECRET_NOT_SAVED_PROBLEM}.`;
  const base = {
    since,
    tier: "partner-storage" as const,
    title: PARTNER_SECRET_NOT_SAVED_TITLE,
    clearance: "acknowledge" as const,
  };
  switch (partnerStorageReach(record, now)) {
    case "succeeded-since":
      return {
        ...base,
        message: `${stopped} ${RUN_SUCCEEDED_SINCE_SAME_SECRET}`,
        reinvite: "none",
      };
    case "kept":
      return {
        ...base,
        message:
          `${stopped} ${partnerSecretNotSavedKeptRemedy(record.side)} ` +
          (clearedByRun ? LATER_SUCCESS_CLEARS_ALERT : STANDS_UNTIL),
        reinvite: "if-runs-keep-failing",
      };
    case "not-kept":
      return {
        ...base,
        message:
          `${stopped} Scheduled runs keep running but cannot reach your ` +
          "partner, and running the exchange again cannot either. Re-invite " +
          "your partner to reconnect." +
          (clearedByRun ? "" : ` ${STANDS_UNTIL}`),
      };
    case "not-kept-after-success":
      return {
        ...base,
        message:
          `${stopped} Re-invite your partner to reconnect.` +
          (clearedByRun ? "" : ` ${STANDS_UNTIL}`),
      };
  }
}
