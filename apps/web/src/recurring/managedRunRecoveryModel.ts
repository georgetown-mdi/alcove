import {
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { CHANGE_SAVED_SERVER_REMEDY } from "@psi/managed/managedFailureCopy";
import { managedTermsUpdateRefusal } from "@psi/managed/managedTermsUpdate";

import { managedRunReinvites } from "./managedRunLaunchModel";

import type { LiveManagedRunFailure } from "./managedRunModel";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedReinvite } from "@psi/managed/managedReinvite";
import type { ManagedRunFailure } from "./managedRunLaunchModel";
import type { ManagedStandingConditionView } from "./managedStandingConditionModel";
import type { UnusableSettingKind } from "@alcove/exchange-file/unusableInvitation";

/**
 * The managed run surface's failure recovery: the confirmation gate a live failure
 * asks, the suspected-compromise answer, the standing condition's
 * clearance, and the re-invite mint. No rendering and no I/O -- the surface makes
 * each store write and reports its outcome here as an action.
 *
 * The confirmation grant names the failure it was given for by its run number, so
 * a later failure the operator has answered nothing about still gets its own gate.
 * The standing condition's clearance names the condition it cleared by its `since`,
 * for the same reason.
 */

/** Which control asked for the re-invite: the failure-path recovery near the top
 * of the page, or the detail section far below it. */
export type ManagedReinviteSite = "recovery" | "detail";

/** Why a mint failed. `saved-server-refused`: the coordination server the
 * exchange saved, which the re-invite names, fails the validation a run
 * applies.
 * `secret-changed`: the re-invite write's safety check found the secret it
 * was composed over replaced. */
export type ManagedReinviteFailureCause =
  "saved-server-refused" | "secret-changed" | "other";

/** A mint refused because every exchange under the saved terms would be: the
 * library's reasons, and whether the exchange can take a partner's terms
 * update. */
export interface ManagedReinviteTermsRefusal {
  cause: "terms-refused";
  reasons: ReadonlyArray<string>;
  takesTermsUpdate: boolean;
}

/** A mint refused for settings the invitation would hold, in the library's
 * sentences, and the kinds of those settings (`UnusableInvitationError`). */
interface ManagedReinviteUnusableSetting {
  cause: "unusable-setting";
  stated: string;
  kinds: ReadonlyArray<UnusableSettingKind>;
}

/** A failed mint: its cause, and what a refused one holds. */
export type ManagedReinviteFailure =
  | { cause: ManagedReinviteFailureCause }
  | ManagedReinviteTermsRefusal
  | ManagedReinviteUnusableSetting;

/** The failure of a mint refused over `record`'s terms at `now`. */
export function managedReinviteTermsRefusal(
  record: ManagedExchangeRecord,
  reasons: ReadonlyArray<string>,
  now: number,
): ManagedReinviteTermsRefusal {
  return {
    cause: "terms-refused",
    reasons,
    takesTermsUpdate: managedTermsUpdateRefusal(record, now) === null,
  };
}

/** The mint's last request. A mint a run's lock refused goes back to `idle`:
 * the run-in-flight reading states why. */
export type ManagedReinviteRequest =
  | { kind: "idle" }
  | { kind: "minting" }
  | { kind: "failed"; failure: ManagedReinviteFailure };

/** The alert a failed mint shows beside the control that asked for it. */
export interface ManagedReinviteFailureAlert {
  title: string;
  message: string;
}

/** A failed mint's alert, by a cause whose text is fixed. */
export const MANAGED_REINVITE_FAILURE_ALERTS: Readonly<
  Record<ManagedReinviteFailureCause, ManagedReinviteFailureAlert>
> = {
  "saved-server-refused": {
    title: "Could not create a fresh invitation",
    message:
      "The coordination server address this exchange saved cannot be used. " +
      `${CHANGE_SAVED_SERVER_REMEDY} Then try again.`,
  },
  "secret-changed": {
    title: "Could not create a fresh invitation",
    message:
      "This exchange's shared secret changed while the invitation was being " +
      "made, so nothing was saved and no invitation was made. Try again.",
  },
  other: {
    title: "Could not create a fresh invitation",
    message: "Nothing changed here; try again.",
  },
};

/** Connection settings edits the servers of a WebRTC exchange and nothing else
 * an invitation holds. */
function unusableSettingRemedy(
  kinds: ReadonlyArray<UnusableSettingKind>,
): string {
  if (!kinds.includes("webrtc")) return "Set up a new exchange.";
  const server =
    "Correct the server under Connection settings on this exchange's page.";
  return kinds.includes("transformStep")
    ? `${server} To correct a transform step, set up a new exchange.`
    : `${server} Then try again.`;
}

function reinviteFailureAlert(
  failure: ManagedReinviteFailure,
): ManagedReinviteFailureAlert {
  if (failure.cause === "unusable-setting")
    return {
      title: "Could not create a fresh invitation",
      message:
        sanitizeForDisplay(failure.stated, {
          maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
        }) +
        " Your partner's Alcove would refuse it. " +
        unusableSettingRemedy(failure.kinds),
    };
  if (failure.cause !== "terms-refused")
    return MANAGED_REINVITE_FAILURE_ALERTS[failure.cause];
  const remedy = failure.takesTermsUpdate
    ? "Apply a terms update from your partner that corrects this, or set up " +
      "a new exchange."
    : "Set up a new exchange.";
  return {
    title: "Could not create a fresh invitation",
    message:
      "Every exchange under these terms would be refused: " +
      `${failure.reasons.join("; ")}. ${remedy}`,
  };
}

/** The operator's suspected-compromise answer, by the write that turns
 * the schedule off for it; `"none"` where none was given, or where a run, the
 * partner's confirmation or the partner's new invitation has since dropped
 * it. */
export type ManagedCompromiseAnswer = "none" | "writing" | "written" | "failed";

/** What the answer did to this window's run of the exchange, as its stop
 * reported it; `undefined` where this window held none. */
export type ManagedCompromiseRun = "stopped" | "exchanging" | undefined;

/** The standing condition's clear request. */
export type ManagedStandingClear =
  { kind: "idle" } | { kind: "clearing" } | { kind: "failed" };

/** The failure recovery's whole state on the surface. */
export interface ManagedRecoveryState {
  /** The run number of the failure the operator confirmed as a real partner-side
   * failure at its gate. */
  confirmationGrantedFor: number | undefined;
  /** Given at either gate; it shows the advice and withholds nothing. */
  compromiseAnswer: ManagedCompromiseAnswer;
  /** Held in this page only, and dropped with the answer. */
  compromiseRun: ManagedCompromiseRun;
  /** Kept apart from the live failure's gate: both can show at once, and clearing
   * one must not move the other. */
  standing: {
    /** The `since` of the condition last cleared on this visit. */
    clearedSince: string | undefined;
    clear: ManagedStandingClear;
  };
  reinvite: {
    /** The site of the in-flight (or last) mint. */
    site: ManagedReinviteSite | undefined;
    request: ManagedReinviteRequest;
    /** The fresh invitation the operator forwards, once composed and its secret
     * persisted onto the record. */
    composed: ManagedReinvite | undefined;
  };
}

/** No recovery taken this visit. */
export const MANAGED_RECOVERY_INITIAL: ManagedRecoveryState = {
  confirmationGrantedFor: undefined,
  compromiseAnswer: "none",
  compromiseRun: undefined,
  standing: { clearedSince: undefined, clear: { kind: "idle" } },
  reinvite: { site: undefined, request: { kind: "idle" }, composed: undefined },
};

/** The recovery's events. `reinvite-composed` also lands on the record load; the
 * composed surface reducer routes it to both. */
export type ManagedRecoveryAction =
  | { type: "run-started" }
  | { type: "confirmation-granted"; runNumber: number | undefined }
  | {
      type: "compromise-answered";
      answer: "writing";
      run: ManagedCompromiseRun;
    }
  | { type: "compromise-answered"; answer: "written" | "failed" }
  | { type: "standing-clear-started" }
  | { type: "standing-cleared"; since: string }
  /** The store held another condition than the one shown, so nothing was
   * cleared. */
  | { type: "standing-clear-superseded" }
  | { type: "standing-clear-failed" }
  /** The partner's new invitation was taken on this page. */
  | { type: "invitation-taken" }
  | { type: "reinvite-started"; site: ManagedReinviteSite }
  | { type: "reinvite-composed"; reinvite: ManagedReinvite }
  /** The recheck before the mint, or the lock the mint takes, found a run; the
   * in-flight reading states it. */
  | { type: "reinvite-held-by-run" }
  | ({ type: "reinvite-failed" } & ManagedReinviteFailure);

/** The recovery's reducer. A run start drops the last run's grant, its composed
 * re-invite, a failed mint and the compromise answer; it keeps the standing
 * condition's clearance. A partner's confirmation, at either gate, and taking
 * the partner's new invitation drop the answer too. A schedule write that
 * succeeds after the answer was dropped does not bring it back; one that fails
 * does, since the schedule is still on. */
export function managedRecoveryReducer(
  state: ManagedRecoveryState,
  action: ManagedRecoveryAction,
): ManagedRecoveryState {
  switch (action.type) {
    case "run-started":
      return {
        ...state,
        confirmationGrantedFor: undefined,
        compromiseAnswer: "none",
        compromiseRun: undefined,
        reinvite: {
          ...state.reinvite,
          composed: undefined,
          request:
            state.reinvite.request.kind === "failed"
              ? { kind: "idle" }
              : state.reinvite.request,
        },
      };
    case "confirmation-granted":
      return {
        ...state,
        confirmationGrantedFor: action.runNumber,
        compromiseAnswer: "none",
        compromiseRun: undefined,
      };
    case "compromise-answered":
      if (action.answer === "writing")
        return {
          ...state,
          compromiseAnswer: "writing",
          compromiseRun: action.run ?? state.compromiseRun,
        };
      return action.answer === "written" && state.compromiseAnswer === "none"
        ? state
        : { ...state, compromiseAnswer: action.answer };
    case "invitation-taken":
      return { ...state, compromiseAnswer: "none", compromiseRun: undefined };
    case "standing-clear-started":
      return {
        ...state,
        standing: { ...state.standing, clear: { kind: "clearing" } },
      };
    case "standing-cleared":
      return {
        ...state,
        compromiseAnswer: "none",
        compromiseRun: undefined,
        standing: { clearedSince: action.since, clear: { kind: "idle" } },
      };
    case "standing-clear-superseded":
      return {
        ...state,
        standing: { ...state.standing, clear: { kind: "idle" } },
      };
    case "standing-clear-failed":
      return {
        ...state,
        standing: { ...state.standing, clear: { kind: "failed" } },
      };
    case "reinvite-started":
      return {
        ...state,
        reinvite: {
          ...state.reinvite,
          site: action.site,
          request: { kind: "minting" },
        },
      };
    case "reinvite-composed":
      return {
        ...state,
        reinvite: {
          ...state.reinvite,
          request: { kind: "idle" },
          composed: action.reinvite,
        },
      };
    case "reinvite-held-by-run":
      return {
        ...state,
        reinvite: { ...state.reinvite, request: { kind: "idle" } },
      };
    case "reinvite-failed": {
      const { type: _type, ...failure } = action;
      return {
        ...state,
        reinvite: { ...state.reinvite, request: { kind: "failed", failure } },
      };
    }
  }
}

/** Whether the operator confirmed the live failure at its gate. A grant given
 * for an earlier failure does not carry to a later one. */
export function managedConfirmationGranted(
  recovery: ManagedRecoveryState,
  liveFailure: LiveManagedRunFailure | undefined,
): boolean {
  return (
    liveFailure !== undefined &&
    recovery.confirmationGrantedFor === liveFailure.runNumber
  );
}

/** Whether a mint is in flight. */
export function managedReinviteInFlight(
  recovery: ManagedRecoveryState,
): boolean {
  return recovery.reinvite.request.kind === "minting";
}

/** The mint's failed alert at `site`, or `undefined` where none shows: it shows
 * only at the site that asked for it, so the two sites on screen do not both
 * show it. */
export function managedReinviteFailureAt(
  recovery: ManagedRecoveryState,
  site: ManagedReinviteSite,
): ManagedReinviteFailureAlert | undefined {
  const { request } = recovery.reinvite;
  return request.kind === "failed" && recovery.reinvite.site === site
    ? reinviteFailureAlert(request.failure)
    : undefined;
}

/** Whether a clearance on this visit left nothing standing: `view` is absent, or
 * is the condition that was cleared. One a later run stored is not settled. */
export function managedStandingConditionSettled(
  recovery: ManagedRecoveryState,
  view: ManagedStandingConditionView | undefined,
): boolean {
  const { clearedSince } = recovery.standing;
  return (
    clearedSince !== undefined &&
    (view === undefined || view.since === clearedSince)
  );
}

/**
 * Whether the standing condition's section shows. A composed re-invite replaces
 * it. A live failure on the tier the condition resolves to already shows that
 * tier's recovery, so the section steps aside for it; once settled
 * ({@link managedStandingConditionSettled}) it keeps its place.
 */
export function managedStandingConditionShown(
  recovery: ManagedRecoveryState,
  view: ManagedStandingConditionView | undefined,
  failure: ManagedRunFailure | undefined,
): boolean {
  return (
    recovery.reinvite.composed === undefined &&
    (managedStandingConditionSettled(recovery, view) ||
      (view !== undefined && view.tier !== failure?.kind))
  );
}

/** Whether the page asks the two-outcome question, at the live failure or at the
 * standing condition, and it has no answer. Either answer lets the page offer a
 * fresh invitation: the partner's confirmation, or the suspected compromise, which
 * withholds nothing. `confirmed` is {@link managedConfirmationGranted}. */
export function managedGateUnanswered(
  recovery: ManagedRecoveryState,
  view: ManagedStandingConditionView | undefined,
  failure: ManagedRunFailure | undefined,
  confirmed: boolean,
): boolean {
  const failureAsks = failure?.recovery === "confirm" && !confirmed;
  const conditionAsks =
    managedStandingConditionShown(recovery, view, failure) &&
    !managedStandingConditionSettled(recovery, view) &&
    view?.clearance === "confirmation";
  return recovery.compromiseAnswer === "none" && (failureAsks || conditionAsks);
}

/** Whether the page stands on a secret that had expired when it was opened
 * (`openedExpired`), with no run and no fresh invitation under way. It then
 * offers no run, whatever a live failure says. */
export function managedPageOnExpiredSecret(
  recovery: ManagedRecoveryState,
  openedExpired: boolean,
  runUnderWay: boolean,
): boolean {
  return (
    openedExpired && !runUnderWay && recovery.reinvite.composed === undefined
  );
}

/** The one part of the page that offers a fresh invitation: the notice of an
 * expired secret, the live failure, or the standing condition's section. */
export type ManagedReinvitePlace = "expired-notice" | "failure" | "standing";

/**
 * Where the page offers a fresh invitation above the closed settings, or
 * `undefined` while the two-outcome question has no answer. `onExpiredSecret`
 * is {@link managedPageOnExpiredSecret}, `gateUnanswered`
 * {@link managedGateUnanswered} and `confirmed`
 * {@link managedConfirmationGranted}. A place named here offers it only where
 * its own state has the re-invite as a recovery.
 */
export function managedReinvitePlace({
  onExpiredSecret,
  gateUnanswered,
  failure,
  confirmed,
}: {
  onExpiredSecret: boolean;
  gateUnanswered: boolean;
  failure: ManagedRunFailure | undefined;
  confirmed: boolean;
}): ManagedReinvitePlace | undefined {
  if (gateUnanswered) return undefined;
  if (onExpiredSecret) return "expired-notice";
  return confirmed || (failure !== undefined && managedRunReinvites(failure))
    ? "failure"
    : "standing";
}
