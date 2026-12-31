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
 * just passed, a run that sent records for no result -- differs at every
 * occurrence, so each fires once; a tag naming a STANDING state -- repeated
 * misses from one cause, a hold, any other failure tier -- is the same string
 * while that state stands, so the second window that meets it says nothing further
 * ({@link ./managedScheduleRuntime.ts} holds the comparison).
 */

import { dateTimeLabel } from "../formatting";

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
import { runHoldRowLine, runHoldTitle } from "./managedRunHoldLine";
import { MANAGED_INPUT_FILE_NAME } from "./managedInputHandle";
import { deriveManagedBackupState } from "./managedBackupState";
import { managedScheduledRunHold } from "./managedRunHold";
import { meetingPointFromSecret } from "./managedMeetingPoint";
import { parseStoredInstant } from "./managedExchangeRecord";
import { unusablePartnerDataRun } from "./managedRecordLastRun";

import type { ManagedExchangeRecord } from "./managedExchangeRecord";
import type { ManagedFailedTier } from "./managedFailureNotice";
import type { ManagedLocalState } from "./managedLocalStateShape";
import type { ManagedRunHold } from "./managedRunHold";
import type { ManagedScheduleWindowDisposition } from "./managedSchedule";

/** Which moment a notice reports. Each maps to a state the next visit shows. */
export type BetweenVisitNoticeKind =
  | "succeeded"
  | "backup"
  | "missed"
  | "repeated-misses"
  | "setting-held"
  | ManagedFailedTier;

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
  /** Fully-elapsed windows this wake passed uncounted because a setting holds
   * the runs. */
  heldWindows?: number;
  /** The window's disposition, absent where the wake neither occupied nor
   * skipped a window. */
  disposition?: ManagedScheduleWindowDisposition;
  /** When the run that met a succeeded window ended, which `record.lastRun`
   * may not hold. */
  runAt?: string;
  /** Whether the window's success is a run the runner did not make. */
  metByAnotherRun?: boolean;
  /** The instant the notice is derived at, for the failure tiering's lapse check. */
  now: number;
}

/**
 * The notice one record's window earns, or `undefined` where it earns none.
 *
 * The order is the design's: a completed run first, by its stale backup where
 * it left one and by its success otherwise, then the failures that block every
 * later window, then the misses -- so a window that did not run for a reason the
 * operator must answer says that rather than counting another quiet miss beside
 * it. A wake that passed windows over a held record
 * counts no miss and reports the hold alone.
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
        return input.metByAnotherRun === true
          ? undefined
          : succeededNotice(input, name);
      return {
        kind: "backup",
        title: "A scheduled run finished; back up this exchange",
        body:
          `${name} just ran, and its secret changed, so the backup you hold ` +
          `no longer restores it. Open this app and back up this exchange.`,
        tag: noticeTag(record.id, `backup:${input.runAt ?? ""}`),
      };
    }
    case "failed":
    case "desynced": {
      const notice = failureNotice(input, "failure", name);
      if (notice !== undefined) return notice;
      break;
    }
    case "missed":
    case "unattempted":
    case undefined:
      break;
    default: {
      const unreachable: never = disposition;
      return unreachable;
    }
  }
  if ((input.heldWindows ?? 0) > 0) return heldNotice(record, name);
  if (disposition !== "missed" && caughtUpMisses === 0) return undefined;
  return failureNotice(input, "miss", name) ?? missNotice(input, name);
}

/** The notice a scheduled run that succeeded and was backed up earns: the
 * exchange's label, and nothing of what the run found, since the device may show
 * it on a locked screen. */
function succeededNotice(
  { record, runAt }: BetweenVisitNoticeInput,
  name: string,
): BetweenVisitNotice {
  return {
    kind: "succeeded",
    title: "A scheduled run finished",
    body: `${name} ran.`,
    tag: noticeTag(record.id, `succeeded:${runAt ?? ""}`),
  };
}

/** The notice a window earns while it waits for its missing input file, until
 * `closesAtMs`. */
export function inputMissingNotice(
  record: ManagedExchangeRecord,
  closesAtMs: number,
): BetweenVisitNotice {
  const closes = new Date(closesAtMs);
  return {
    kind: "input",
    title: "A scheduled run is waiting for its input file",
    body:
      `${exchangeName(record.label)}: ${MANAGED_INPUT_FILE_NAME} is missing ` +
      "from this exchange's folder. The run starts once the file is there, " +
      `before this window closes ${dateTimeLabel(closes)}.`,
    tag: noticeTag(record.id, `input-missing:${closes.toISOString()}`),
  };
}

/**
 * The notice a window passed over a held record earns: the hold as the
 * exchange's row in the list names it, or `undefined` where the setting has
 * been corrected since. The tag names the setting by its place, so the windows
 * passed under one hold say nothing further, and another hold left on the
 * exchange is announced.
 */
function heldNotice(
  record: ManagedExchangeRecord,
  name: string,
): BetweenVisitNotice | undefined {
  const hold = managedScheduledRunHold(record);
  if (hold === undefined) return undefined;
  return {
    kind: "setting-held",
    title: runHoldTitle(hold),
    body: `${name} did not run in its last scheduled window. ${runHoldRowLine(hold)}`,
    tag: noticeTag(record.id, `setting-held:${heldPlace(hold)}`),
  };
}

/** The place in the record of the setting that holds the runs. */
function heldPlace(hold: ManagedRunHold): string {
  switch (hold.setting) {
    case "own-relay":
      return `${hold.setting}:${hold.kind}:${hold.problem.line ?? ""}`;
    case "exchange-file":
    case "invitation-relay": {
      const { position } = hold;
      const place =
        "pastLimit" in position
          ? "past-limit"
          : `${position.entry}.${position.url ?? ""}`;
      return `${hold.setting}:${hold.kind}:${place}`;
    }
    case "coordination-server":
      return `${hold.setting}:${hold.field}`;
    case "sftp-server-key":
      return hold.setting;
    case "sftp-connection":
      return `${hold.setting}:${hold.fields.join(",")}`;
    case "configuration":
      return `${hold.setting}:${hold.settings
        .map(({ path }) => path.join("."))
        .join(",")}`;
  }
}

/**
 * The notice a window earns from the failure tier its bookkeeping resolves to,
 * or `undefined` for a tier the next visit alone answers
 * ({@link managedFailureNotified}). The tier is read exactly as the next visit
 * reads it, and there the recurring exchanges list names its cause. The title
 * and the text come from the table a run's alert is composed from
 * ({@link managedFailureNotice}). A partner's failed save a run has succeeded
 * since is answered, so the windows missed after it are plain misses. So are
 * the windows missed over an unexplained failure that only the standing
 * condition holds: the notice's words describe the run that failed, and the
 * missed window met nobody. A missing input file was notified while its window
 * was open ({@link inputMissingNotice}). The tag names the standing state, so a
 * later window that meets it says nothing, or for unusable partner data the run,
 * so the next run that ends that way is notified too.
 */
function failureNotice(
  { record, local, now }: BetweenVisitNoticeInput,
  after: "failure" | "miss",
  name: string,
): BetweenVisitNotice | undefined {
  const { tier, standing } = readManagedFailure(record, local, now);
  if (tier === "none" || !managedFailureNotified(tier, after)) return undefined;
  if (tier === "input" && record.lastRun?.missingInput === true)
    return undefined;
  if (
    after === "miss" &&
    tier === "partner-storage" &&
    partnerStorageReach(record, now) === "succeeded-since"
  )
    return undefined;
  if (after === "miss" && tier === "unexplained" && standing) return undefined;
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

/** Whether the record holds no failure, or one the person only runs again after:
 * the next window is then all the exchange needs. A secret that was not saved is
 * not such a failure, since the next run may not heal it, and neither is
 * partner data an earlier run could not use ({@link unusablePartnerDataRun}). */
function needsNothingMore({
  record,
  local,
  now,
}: BetweenVisitNoticeInput): boolean {
  if (unusablePartnerDataRun(record) !== undefined) return false;
  const { tier } = readManagedFailure(record, local, now);
  if (tier === "none") return true;
  const text = managedFailureText(tier, record, local, now);
  return managedFailureNotice(tier, text).recovery === "retry";
}

/** How a missed window's notice opens. An attempt that found nobody says that
 * the partner did not arrive; a window no attempt was made in says so only of
 * this app, where the record does. */
function missLead(
  { record, disposition }: BetweenVisitNoticeInput,
  name: string,
): string {
  if (disposition === "missed")
    return `${name}: your partner did not arrive in this run window.`;
  if (record.lastRun?.appNotRunning === true)
    return (
      `${name}: this app was not running during the window that closed ` +
      `${dateTimeLabel(new Date(record.lastRun.at))}.`
    );
  return `${name} missed a scheduled run window.`;
}

/**
 * The notice a passed window earns: the coordination prompt once the consecutive
 * misses reach the escalation threshold, and the quiet informational line below
 * it. That line names the run the two parties can start by hand only where the
 * record holds nothing to act on first ({@link needsNothingMore}). The escalated
 * tag names the cause rather than the window, so the misses after it say
 * nothing further until the cause, and the steps with it, change.
 *
 * A wake that finds several windows elapsed reaches this once, with the count the
 * catch-up walk wrote, rather than once per window.
 */
function missNotice(
  input: BetweenVisitNoticeInput,
  name: string,
): BetweenVisitNotice | undefined {
  const { record } = input;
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
      tag: noticeTag(record.id, `repeated-misses:${coordination.cause}`),
    };
  const next = instantLabel(schedule.nextWindow);
  const step = needsNothingMore(input)
    ? "To run sooner, you and your partner can both choose Run exchange " +
      "before then."
    : "Open this app to see what this exchange needs.";
  return {
    kind: "missed",
    title: "A scheduled run did not happen",
    body:
      missLead(input, name) +
      (next === undefined ? "" : ` The next window opens ${next}.`) +
      ` ${step}` +
      (fromSecret ? ` ${RAN_ELSEWHERE_IMPORT_REMEDY}` : ""),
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
