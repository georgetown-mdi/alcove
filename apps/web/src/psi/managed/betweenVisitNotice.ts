/**
 * What the installed app runtime tells the operator between visits, derived from
 * the run bookkeeping the next visit's surfaces read: the window's disposition,
 * the record's `lastRun` and `consecutiveMisses`, the local backup marker, and the
 * failure tier those resolve to. The moments docs/MANAGED_EXCHANGE.md lists
 * under "The between-visit notification" earn a notification and everything
 * else stays quiet.
 *
 * Pure, and a reader only: it writes nothing, keeps no status of its own, and can
 * report no state the next visit cannot. A moment with nothing to say returns
 * `undefined`, which is the whole of the "everything else stays quiet" rule.
 *
 * Each notice carries the {@link BetweenVisitNotice.tag} that decides whether it
 * fires. A tag naming one occurrence -- a run that just finished, a window that
 * just passed -- differs at every occurrence, so each fires once; a tag naming a
 * STANDING state -- repeated misses, a failure tier, an answer that holds the
 * schedule -- is the same string while that state stands, so the second window
 * that meets it says nothing further ({@link ./managedScheduleRuntime.ts} holds
 * the comparison).
 */

import { dateTimeLabel } from "../formatting";

import {
  COMPROMISE_ACKNOWLEDGE_LABEL,
  DOES_NOT_ADD_UP_OPTION,
} from "./managedFailureConfirmation";
import {
  RAN_ELSEWHERE_IMPORT_REMEDY,
  REPEATED_MISS_TITLE,
  repeatedMissCoordination,
} from "./managedFailureCopy";
import {
  managedFailureNotice,
  managedFailureNotified,
  managedFailureText,
} from "./managedFailureNotice";
import { partnerStorageReach, readManagedFailure } from "./managedFailureTiers";
import { deriveManagedBackupState } from "./managedBackupState";
import { meetingPointFromSecret } from "./managedMeetingPoint";
import { parseStoredInstant } from "./managedExchangeRecord";
import { standingCompromiseResponse } from "./managedRecordLastRun";

import type { ManagedExchangeRecord } from "./managedExchangeRecord";
import type { ManagedFailedTier } from "./managedFailureNotice";
import type { ManagedLocalState } from "./managedLocalStateShape";
import type { ManagedScheduleWindowDisposition } from "./managedSchedule";

/** Which moment a notice reports. Each maps to a state the next visit shows. */
export type BetweenVisitNoticeKind =
  "backup" | "missed" | "skipped" | "repeated-misses" | ManagedFailedTier;

/** One OS notification: what happened, what to do about it, and the tag that
 * decides whether it fires at all. */
export interface BetweenVisitNotice {
  /** The moment this notice reports. */
  kind: BetweenVisitNoticeKind;
  /** The notification's title: the state, named without the exchange's label so
   * a glance reads the same for every exchange. */
  title: string;
  /** The notification's body: which exchange, what happened, and the operator's
   * move. */
  body: string;
  /** The fire-once key, unique per record (see this module's header). It is also
   * the platform notification's own tag, which keeps one exchange's notice from
   * replacing another's on the operator's screen. */
  tag: string;
}

/** What one record's window leaves behind, as the runner reported it and the
 * store holds it afterwards. */
export interface BetweenVisitNoticeInput {
  /** The record as stored after the window's bookkeeping landed. */
  record: ManagedExchangeRecord;
  /** The record's local sibling state, which holds the backup marker. */
  local: ManagedLocalState | undefined;
  /** Fully-elapsed windows this wake's catch-up walk counted before any attempt. */
  caughtUpMisses: number;
  /** The window's disposition, absent where the wake neither occupied nor
   * skipped a window. */
  disposition?: ManagedScheduleWindowDisposition;
  /** The instant the notice is derived at, for the failure tiering's lapse check. */
  now: number;
}

/**
 * The notice one record's window earns, or `undefined` where it earns none.
 *
 * The order is the design's: a completed run's stale backup first, then the
 * failures that block every later window, then the window the operator's own
 * answer held back, then the misses -- so a window that did not run for a reason
 * the operator must answer says that rather than counting another quiet miss
 * beside it.
 *
 * The switch is exhaustive over `disposition` (including `undefined`, for a
 * wake that occupied no window) with a `default` narrowed to `never`: a new
 * disposition fails to compile here rather than falling through this surface
 * silently. `"desynced"` routes through the same failure path as `"failed"` --
 * no runtime call site constructs it today (a rotation desync surfaces as an
 * auth-kind `"failed"` run), but the type admits it, so this surface must too.
 */
export function betweenVisitNotice(
  input: BetweenVisitNoticeInput,
): BetweenVisitNotice | undefined {
  const { record, local, disposition, caughtUpMisses } = input;
  const name = exchangeName(record.label);
  switch (disposition) {
    case "succeeded": {
      if (deriveManagedBackupState(local?.backup).kind === "backed-up")
        return undefined;
      return {
        kind: "backup",
        title: "A scheduled run finished; back up this exchange",
        body:
          `${name} just ran, and its secret changed, so the backup you hold ` +
          `no longer restores it. Open this app and back up this exchange.`,
        tag: noticeTag(record.id, `backup:${record.lastRun?.at ?? ""}`),
      };
    }
    case "failed":
    case "desynced": {
      const notice = failureNotice(input, "failure", name);
      if (notice !== undefined) return notice;
      break;
    }
    case "skipped":
      return skippedNotice(record, name);
    case "missed":
    case "unattempted":
    case undefined:
      break;
    default: {
      const unreachable: never = disposition;
      return unreachable;
    }
  }
  if (disposition !== "missed" && caughtUpMisses === 0) return undefined;
  return failureNotice(input, "miss", name) ?? missNotice(record, name);
}

/** The name of the list a saved exchange's page is opened from. */
const RECURRING_EXCHANGES_SCREEN = "Recurring exchanges";

/** The notice a window skipped under the operator's compromise response earns:
 * the answer, the date it was given where the record holds a readable one, and
 * the control on the exchange's page that clears it. */
function skippedNotice(
  record: ManagedExchangeRecord,
  name: string,
): BetweenVisitNotice {
  const response = standingCompromiseResponse(record);
  const answeredAt =
    response === undefined ? undefined : instantLabel(response.at);
  const answered =
    answeredAt === undefined
      ? `you answered "${DOES_NOT_ADD_UP_OPTION}"`
      : `on ${answeredAt} you answered "${DOES_NOT_ADD_UP_OPTION}"`;
  return {
    kind: "skipped",
    title: "Scheduled runs are on hold",
    body:
      `${name} skipped a scheduled run because ${answered} about a failed ` +
      `run. Once your partner confirms on a trusted channel, open it in ` +
      `${RECURRING_EXCHANGES_SCREEN} and choose ` +
      `"${COMPROMISE_ACKNOWLEDGE_LABEL}", or remove it.`,
    tag: noticeTag(record.id, "skipped"),
  };
}

/**
 * The notice a window earns from the failure tier its bookkeeping resolves to,
 * or `undefined` for a tier the next visit alone answers
 * ({@link managedFailureNotified}). The tier is read exactly as the next visit
 * reads it, and there the recurring exchanges list names its cause. The title
 * and the text come from the table a run's alert is composed from
 * ({@link managedFailureNotice}). A partner's failed save a run has succeeded
 * since is answered, so the windows missed after it are plain misses. The tag
 * names the standing state, so a later window that meets it says nothing.
 */
function failureNotice(
  { record, local, now }: BetweenVisitNoticeInput,
  after: "failure" | "miss",
  name: string,
): BetweenVisitNotice | undefined {
  const { tier } = readManagedFailure(record, local, now);
  if (tier === "none" || !managedFailureNotified(tier, after)) return undefined;
  if (
    after === "miss" &&
    tier === "partner-storage" &&
    partnerStorageReach(record, now) === "succeeded-since"
  )
    return undefined;
  const text = managedFailureText(tier, record, local, now);
  const { title, notification } = managedFailureNotice(tier, text);
  return {
    kind: tier,
    title,
    body: `${name}: ${notification}`,
    tag: noticeTag(
      record.id,
      text.tag === undefined ? tier : `${tier}:${text.tag}`,
    ),
  };
}

/**
 * The notice a passed window earns: the coordination prompt once the consecutive
 * misses reach the escalation threshold, and the quiet informational line below
 * it. The escalated tag names the standing state rather than the window, so the
 * misses after it say nothing further while that state stands.
 *
 * A wake that finds several windows elapsed reaches this once, with the count the
 * catch-up walk wrote, rather than once per window.
 */
function missNotice(
  record: ManagedExchangeRecord,
  name: string,
): BetweenVisitNotice | undefined {
  const schedule = record.schedule;
  if (schedule === undefined) return undefined;
  const fromSecret = meetingPointFromSecret(record);
  const coordination = repeatedMissCoordination(schedule, record);
  if (coordination !== undefined)
    return {
      kind: "repeated-misses",
      title: REPEATED_MISS_TITLE,
      body:
        `${name}: ${coordination.line}` +
        (fromSecret ? ` ${RAN_ELSEWHERE_IMPORT_REMEDY}` : ""),
      tag: noticeTag(record.id, "repeated-misses"),
    };
  const next = instantLabel(schedule.nextWindow);
  return {
    kind: "missed",
    title: "A scheduled run did not happen",
    body:
      `${name} missed a scheduled run window.` +
      (next === undefined ? "" : ` The next window opens ${next}.`) +
      (fromSecret
        ? ` ${RAN_ELSEWHERE_IMPORT_REMEDY} Otherwise no action is needed; `
        : " No action is needed; ") +
      `the next window runs as scheduled.`,
    tag: noticeTag(record.id, `missed:${schedule.nextWindow}`),
  };
}

/** How an exchange is named in a notice: its label, or a fixed stand-in where the
 * operator left it empty (the saved list names an unlabelled exchange the same
 * way). */
function exchangeName(label: string): string {
  return label.trim() === "" ? "An unnamed exchange" : label;
}

/** A stored instant phrased for display, or `undefined` where the stored value is
 * not one -- the sentence naming it is then left out rather than showing a
 * placeholder. */
function instantLabel(stored: string): string | undefined {
  const parsed = parseStoredInstant(stored);
  return Number.isNaN(parsed) ? undefined : dateTimeLabel(new Date(parsed));
}

/** The fire-once key for one record's notice. The record's id keeps two
 * exchanges in the same state apart, on the platform's own notification tag as
 * well as in the runtime's comparison. */
function noticeTag(id: string, state: string): string {
  return `${id}|${state}`;
}
