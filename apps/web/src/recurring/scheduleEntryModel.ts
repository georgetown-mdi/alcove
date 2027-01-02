/**
 * The pure model behind schedule entry: what the operator types for an agreed run
 * cadence, what is wrong with it, what it resolves to, the problems the
 * max-token-age policy and the secret's expiry raise against it, the reading of
 * a partner's pasted copy of the schedule back into fields, and the copy for the
 * working-folder grant.
 *
 * Entry is where the host time zone is READ. {@link resolveLocalCadenceAnchor}
 * turns the operator's wall-clock cadence into the stored UTC anchor once, here;
 * {@link localCadenceFromAnchor} reads it back when the form re-opens on a stored
 * schedule. Nothing downstream reads the zone again -- every window afterwards is
 * fixed-millisecond arithmetic off the anchor (docs/spec/MANAGED_EXCHANGE_SCHEDULE.md,
 * "The schedule object").
 *
 * The bounds here are the record schema's, restated as field errors so an
 * out-of-range value fails at the field rather than at the store write. The
 * window-width FLOOR is the one bound entry adds beyond the schema's own
 * structural floor of one second: width is the design's only clock-skew
 * mitigation.
 *
 * `now` is injected rather than read, matching the clock discipline of the
 * managed modules.
 */

import {
  MAX_SCHEDULE_INTERVAL_DAYS,
  MAX_SCHEDULE_WINDOW_SECONDS,
} from "@psi/managed/managedExchangeRecord";
import {
  firstUnclosedManagedScheduleWindow,
  localCadenceFromAnchor,
  resolveLocalCadenceAnchor,
} from "@psi/managed/managedSchedule";

import { managedExchangeLapsed } from "@psi/managed/managedExpiry";

import { MANAGED_INPUT_FILE_NAME } from "@psi/managed/managedInputHandle";

import { dateTimeLabel } from "@psi/formatting";

import { RECORD_CONTENTS_NOTE } from "@exchange/recordContentsNote";

import {
  PARTNER_SCHEDULE_NEXT_WINDOW_LABEL,
  PARTNER_SCHEDULE_REPEATS_LABEL,
  PARTNER_SCHEDULE_WINDOW_LABEL,
} from "./scheduleSurfacingModel";

import type { ManagedExchangeSchedule } from "@psi/managed/managedExchangeRecord";

/** The unit the width field is entered in. */
const SECONDS_PER_HOUR = 3600;

/** The narrowest window entry accepts, in hours. The schema's structural floor is
 * one second; this is the UX-level floor width's clock-skew mitigation requires
 * (docs/spec/MANAGED_EXCHANGE_SCHEDULE.md, "Clock skew and the window width"). */
export const MIN_SCHEDULE_WINDOW_HOURS = 1;

/** The widest window entry accepts, in hours -- the record schema's own ceiling,
 * restated in the unit the field uses. */
export const MAX_SCHEDULE_WINDOW_HOURS =
  MAX_SCHEDULE_WINDOW_SECONDS / SECONDS_PER_HOUR;

/** Re-exported beside the width bounds so a caller reads every entry bound from
 * one module. */
export { MAX_SCHEDULE_INTERVAL_DAYS };

/** The cadence as the operator types it. The two instants are strings because a
 * date or time input reports a partial value while it is being edited, and an
 * invalid state has to be representable so it can block the save rather than be
 * coerced into a cadence nobody agreed on. */
export interface ScheduleEntryFields {
  /** The first agreed window's local calendar date, `YYYY-MM-DD`. */
  firstWindowDate: string;
  /** The first agreed window's local wall-clock time, `HH:MM` on a 24-hour
   * clock. */
  firstWindowTime: string;
  /** How often a window opens, in whole days; the string a cleared or partial
   * number input reports is held as typed. */
  intervalDays: number | string;
  /** How long each window stays open, in whole hours; likewise held as
   * typed. */
  windowHours: number | string;
}

/** The field errors an entry has, keyed by the field that shows each one.
 * Empty when every field is usable. */
interface ScheduleEntryErrors {
  firstWindowDate?: string;
  firstWindowTime?: string;
  intervalDays?: string;
  windowHours?: string;
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^(\d{2}):(\d{2})$/;

/** The local calendar date a `YYYY-MM-DD` field names, or `undefined` for a value
 * that is not one. The calendar itself is checked by
 * {@link resolveLocalCadenceAnchor}, which owns the leap-year rule. */
function readDateFields(
  value: string,
): { year: number; month: number; day: number } | undefined {
  const match = DATE_PATTERN.exec(value);
  if (match === null) return undefined;
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

/** The local wall-clock time an `HH:MM` field names, or `undefined` for a value
 * that is not one. */
function readTimeFields(
  value: string,
): { hour: number; minute: number } | undefined {
  const match = TIME_PATTERN.exec(value);
  if (match === null) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return undefined;
  return { hour, minute };
}

/** Whether a number field holds a number inside `[low, high]`. */
function withinRange(
  value: number | string,
  low: number,
  high: number,
): boolean {
  return typeof value === "number" && value >= low && value <= high;
}

/** Whether a number field holds a whole number inside `[low, high]`. */
function withinWholeRange(
  value: number | string,
  low: number,
  high: number,
): boolean {
  return withinRange(value, low, high) && Number.isInteger(value);
}

/** The width a stored schedule shows in the width field: the hours it is,
 * exactly. A width that is not a whole number of hours -- which the schema admits
 * and entry does not -- therefore displays as the fraction it is rather than as a
 * round number the operator would read as their partner's agreed width. */
function storedWindowHours(schedule: ManagedExchangeSchedule): number {
  return schedule.windowSeconds / SECONDS_PER_HOUR;
}

/** The date and time fields a stored UTC anchor reads back as on the operator's
 * own clock.
 *
 * @throws {RangeError} if the anchor is not a usable UTC instant. */
function anchorEntryFields(anchor: string): {
  firstWindowDate: string;
  firstWindowTime: string;
} {
  const cadence = localCadenceFromAnchor(anchor);
  const pad = (value: number, width: number) =>
    String(value).padStart(width, "0");
  return {
    firstWindowDate: `${pad(cadence.year, 4)}-${pad(cadence.month, 2)}-${pad(cadence.day, 2)}`,
    firstWindowTime: `${pad(cadence.hour, 2)}:${pad(cadence.minute, 2)}`,
  };
}

/**
 * The stored width, when the width field still shows exactly it -- so a save
 * that edited another field holds the stored seconds through rather than
 * re-deriving them from the display value in hours. A stored width finer than
 * the field's unit would otherwise be rewritten to the hours it displays as.
 *
 * Also the exception {@link scheduleEntryErrors} reads: a held value is
 * inherited rather than entered, so entry's bounds do not apply to it.
 */
function carriedWindowSeconds(
  fields: ScheduleEntryFields,
  stored: ManagedExchangeSchedule | undefined,
): number | undefined {
  if (stored === undefined) return undefined;
  return fields.windowHours === storedWindowHours(stored)
    ? stored.windowSeconds
    : undefined;
}

/**
 * The stored anchor, when the date and time fields still show exactly the wall
 * clock it reads back as -- held through so an edit to another field does not
 * re-resolve a wall clock the operator's zone skips or repeats, which does not
 * round-trip (see {@link scheduleEntryUnchanged}).
 *
 * @throws {RangeError} if the stored anchor is not a usable UTC instant.
 */
function carriedAnchor(
  fields: ScheduleEntryFields,
  stored: ManagedExchangeSchedule | undefined,
): string | undefined {
  if (stored === undefined) return undefined;
  const shown = anchorEntryFields(stored.anchor);
  return shown.firstWindowDate === fields.firstWindowDate &&
    shown.firstWindowTime === fields.firstWindowTime
    ? stored.anchor
    : undefined;
}

/**
 * What is wrong with an entered cadence, field by field. An empty result means
 * every field is usable and {@link buildScheduleFromEntry} will resolve it.
 *
 * The date and time are checked together through the resolver the save uses, so
 * a date the calendar does not have fails here rather than at the write.
 *
 * `stored` is the schedule the form was typed over, where there is one. A width it
 * holds stands untouched while the operator leaves it alone, including one
 * below entry's floor; a width the operator CHANGES takes entry's bounds and the
 * whole-hour rule like any other entry.
 */
export function scheduleEntryErrors(
  fields: ScheduleEntryFields,
  stored?: ManagedExchangeSchedule,
): ScheduleEntryErrors {
  const errors: ScheduleEntryErrors = {};
  const date = readDateFields(fields.firstWindowDate);
  const time = readTimeFields(fields.firstWindowTime);
  if (date === undefined)
    errors.firstWindowDate = "Choose the date of the first agreed run window.";
  if (time === undefined)
    errors.firstWindowTime =
      "Enter the time of day the window opens, as HH:MM.";
  if (date !== undefined && time !== undefined)
    try {
      resolveLocalCadenceAnchor({ ...date, ...time });
    } catch {
      errors.firstWindowDate =
        "That is not a date on the calendar. Choose the date of the first agreed run window.";
    }
  if (!withinWholeRange(fields.intervalDays, 1, MAX_SCHEDULE_INTERVAL_DAYS))
    errors.intervalDays = `Enter a whole number of days, 1 through ${String(MAX_SCHEDULE_INTERVAL_DAYS)}.`;
  const widthUsable =
    carriedWindowSeconds(fields, stored) !== undefined ||
    (withinRange(
      fields.windowHours,
      MIN_SCHEDULE_WINDOW_HOURS,
      MAX_SCHEDULE_WINDOW_HOURS,
    ) &&
      Number.isInteger(fields.windowHours));
  if (!widthUsable)
    errors.windowHours = `Enter a whole number of hours, ${String(MIN_SCHEDULE_WINDOW_HOURS)} through ${String(MAX_SCHEDULE_WINDOW_HOURS)}. A window this wide is what absorbs the clock difference between your machine and your partner's.`;
  return errors;
}

/** Whether an entry is usable as it stands, against the schedule the form opened
 * on where there is one (see {@link scheduleEntryErrors}). */
export function scheduleEntryUsable(
  fields: ScheduleEntryFields,
  stored?: ManagedExchangeSchedule,
): boolean {
  return Object.keys(scheduleEntryErrors(fields, stored)).length === 0;
}

/**
 * Resolve an entered cadence into the schedule the record stores: the local wall
 * clock resolved to the UTC `anchor` once, the period and width as whole
 * integers, and fresh bookkeeping.
 *
 * `nextWindow` is the first window that has not closed at `now`, not the
 * anchor's own window -- a cadence anchored to a past date does not count the
 * elapsed windows as misses. The miss count starts at zero: an edited cadence is
 * a new lattice.
 *
 * `stored` is the schedule the form opened on, where there is one; its anchor
 * and width are held VERBATIM while the display fields are untouched (see
 * {@link carriedAnchor} and {@link carriedWindowSeconds}).
 *
 * @throws {RangeError} if any field is unusable (see
 *   {@link scheduleEntryErrors}), if the width does not resolve to the whole
 *   number of seconds the record stores, or if the resolved anchor falls outside
 *   the range a stored UTC instant allows.
 */
export function buildScheduleFromEntry(
  fields: ScheduleEntryFields,
  now: number,
  stored?: ManagedExchangeSchedule,
): ManagedExchangeSchedule {
  const date = readDateFields(fields.firstWindowDate);
  const time = readTimeFields(fields.firstWindowTime);
  if (
    date === undefined ||
    time === undefined ||
    typeof fields.intervalDays !== "number" ||
    typeof fields.windowHours !== "number"
  )
    throw new RangeError("managed schedule entry is not a usable cadence");
  const anchor =
    carriedAnchor(fields, stored) ??
    resolveLocalCadenceAnchor({ ...date, ...time });
  const windowSeconds =
    carriedWindowSeconds(fields, stored) ??
    fields.windowHours * SECONDS_PER_HOUR;
  // A width in hours that is not a whole number of seconds has no record to be
  // written to: the schema stores integer seconds, so it would show as a
  // validation failure at the store write rather than here.
  if (!Number.isInteger(windowSeconds))
    throw new RangeError(
      "managed schedule entry width is not a whole number of seconds",
    );
  const lattice: ManagedExchangeSchedule = {
    anchor,
    intervalDays: fields.intervalDays,
    windowSeconds,
    nextWindow: anchor,
    consecutiveMisses: 0,
  };
  return {
    ...lattice,
    nextWindow: new Date(
      firstUnclosedManagedScheduleWindow(lattice, now).opensAtMs,
    ).toISOString(),
  };
}

/**
 * The entry fields a stored schedule re-opens as: the UTC anchor read back on the
 * operator's own clock, and the period and width in the units the fields use.
 *
 * A width the schema admits but entry does not reads back as the EXACT hours it
 * is, fractional where its seconds are not a whole hour ({@link
 * scheduleEntryErrors}), and the save holds its seconds untouched
 * ({@link buildScheduleFromEntry}).
 *
 * The anchor is read back only to the minute; a stored anchor finer than that is
 * held rather than re-resolved.
 *
 * @throws {RangeError} if the stored anchor is not a usable UTC instant.
 */
export function scheduleEntryFieldsFrom(
  schedule: ManagedExchangeSchedule,
): ScheduleEntryFields {
  return {
    ...anchorEntryFields(schedule.anchor),
    intervalDays: schedule.intervalDays,
    windowHours: storedWindowHours(schedule),
  };
}

/**
 * Whether an entry still says exactly what a stored schedule does, so a save
 * that touched only the label or the max-age policy writes NO schedule at all.
 *
 * The planned window and consecutive-miss count belong to the runner, which
 * advances them under a page left open; such a save must neither rebuild the
 * cadence (resets both) nor write back the object the form opened on (rewinds
 * them) (docs/spec/MANAGED_EXCHANGE_SCHEDULE.md, the `anchor` row).
 */
export function scheduleEntryUnchanged(
  fields: ScheduleEntryFields,
  schedule: ManagedExchangeSchedule,
): boolean {
  const stored = scheduleEntryFieldsFrom(schedule);
  return (
    fields.firstWindowDate === stored.firstWindowDate &&
    fields.firstWindowTime === stored.firstWindowTime &&
    fields.intervalDays === stored.intervalDays &&
    fields.windowHours === stored.windowHours
  );
}

/** The schedule form as typed: the cadence, and whether the exchange runs on
 * one at all. */
export interface ScheduleFormValues extends ScheduleEntryFields {
  enabled: boolean;
}

/**
 * What a save of the schedule form does to `stored`, the schedule the record
 * holds as the save writes: the resolved cadence to write, `null` to drop it,
 * or `undefined` to leave it alone. `seed` is the schedule the form was typed
 * over.
 *
 * Only what the operator changed is written: a field still as `seed` shows it
 * takes `stored`'s value, and a schedule another window turned off stays off
 * unless this form turned one on. An unchanged cadence is omitted, since the
 * object also holds the bookkeeping the runner advances
 * ({@link scheduleEntryUnchanged}).
 */
export function scheduleFormEdit(
  { enabled, ...typed }: ScheduleFormValues,
  seed: ManagedExchangeSchedule | undefined,
  stored: ManagedExchangeSchedule | undefined,
  now: number,
): ManagedExchangeSchedule | null | undefined {
  if (!enabled)
    return seed === undefined || stored === undefined ? undefined : null;
  if (seed === undefined) return buildScheduleFromEntry(typed, now);
  if (stored === undefined) return undefined;
  const shown = scheduleEntryFieldsFrom(seed);
  const held = scheduleEntryFieldsFrom(stored);
  const pick = <TField extends keyof ScheduleEntryFields>(field: TField) =>
    typed[field] === shown[field] ? held[field] : typed[field];
  const entry: ScheduleEntryFields = {
    firstWindowDate: pick("firstWindowDate"),
    firstWindowTime: pick("firstWindowTime"),
    intervalDays: pick("intervalDays"),
    windowHours: pick("windowHours"),
  };
  return scheduleEntryUnchanged(entry, stored)
    ? undefined
    : buildScheduleFromEntry(entry, now, stored);
}

/** The cadence an entry form opens on when no schedule is stored: a weekly window
 * three hours wide, starting at the top of the hour after `now` on the operator's
 * own clock. Entry is opt-in; nothing is written until the operator saves. */
export function defaultScheduleEntryFields(now: number): ScheduleEntryFields {
  const start = new Date(now);
  start.setMinutes(0, 0, 0);
  start.setHours(start.getHours() + 1);
  return {
    ...scheduleEntryFieldsFrom({
      anchor: start.toISOString(),
      intervalDays: 7,
      windowSeconds: 3 * SECONDS_PER_HOUR,
      nextWindow: start.toISOString(),
      consecutiveMisses: 0,
    }),
  };
}

/** The longest text the partner-schedule fill reads. The copy it reads back is
 * a few hundred characters; anything far past that is not one. */
export const MAX_PARTNER_SCHEDULE_TEXT_LENGTH = 4000;

/** Why a pasted text filled nothing: it is not a schedule this app copied. */
export const PARTNER_SCHEDULE_NOT_A_SCHEDULE =
  'That text is not a schedule copied from this app. Paste the whole text your partner copied under "Copy this schedule for your partner".';

/** Why a pasted schedule filled nothing: its window opens on a second the time
 * field cannot hold. */
export const PARTNER_SCHEDULE_HAS_SECONDS =
  "That schedule's window opens at a time with seconds. Agree on a whole-minute time with your partner and enter it below.";

/** Why a pasted schedule filled nothing: its next few windows each fall in an
 * hour this device's clock shows twice, so no wall-clock time names them. */
export const PARTNER_SCHEDULE_REPEATED_HOUR =
  "That schedule's windows open in an hour your clock shows twice, so these fields cannot name them. Agree on a different time with your partner and enter it below.";

/** What a pasted partner schedule fills: the entry fields, or the one-line
 * reason it filled nothing. */
export type PartnerScheduleFill =
  | { kind: "filled"; fields: ScheduleEntryFields }
  | { kind: "refused"; message: string };

const PARTNER_NEXT_WINDOW_PATTERN =
  /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(:\d{2}|) UTC$/;
const PARTNER_REPEATS_PATTERN = /^every (day|[2-9] days|[1-9]\d{1,5} days)$/;
const PARTNER_WINDOW_PATTERN = /^([1-9]\d{0,5}) (hour|minute)(s?)$/;

/** How many later windows the fill tries when the pasted one falls in an hour
 * the local clock repeats. Such an hour comes at most a few times a year. */
const REPEATED_HOUR_STEPS = 3;

/** The value after `label` on the one line that starts with it, or `undefined`
 * where no line or more than one does. */
function partnerScheduleValue(
  lines: ReadonlyArray<string>,
  label: string,
): string | undefined {
  const matching = lines.filter((line) => line.startsWith(label));
  return matching.length === 1 ? matching[0].slice(label.length) : undefined;
}

/** The entry fields that name `opensAtMs` on this device's clock, or
 * `undefined` where the wall clock it reads as resolves to another instant
 * (the second pass through an hour the zone repeats).
 *
 * @throws {RangeError} if the instant is outside the stored range. */
function fieldsNamingInstant(
  opensAtMs: number,
): { firstWindowDate: string; firstWindowTime: string } | undefined {
  const fields = anchorEntryFields(new Date(opensAtMs).toISOString());
  const date = readDateFields(fields.firstWindowDate);
  const time = readTimeFields(fields.firstWindowTime);
  if (date === undefined || time === undefined) return undefined;
  return Date.parse(resolveLocalCadenceAnchor({ ...date, ...time })) ===
    opensAtMs
    ? fields
    : undefined;
}

/**
 * Read the text the "Copy this schedule for your partner" control produces
 * ({@link ./scheduleSurfacingModel.ts}, `partnerScheduleText`) back into entry
 * fields: the next window converted to this device's clock as the first one,
 * with the same repeat and length. Only that control's own lines are read, each
 * once; surrounding lines are ignored, so a schedule pasted out of a longer
 * message still fills.
 *
 * A window that opens in an hour this device's clock repeats is filled from the
 * first later window that does not, which is on the same schedule. Bounds the
 * fields check (the interval and width ceilings, the whole-hour width) are left
 * to {@link scheduleEntryErrors}, so a value outside them shows at its field.
 */
export function scheduleEntryFieldsFromPartnerText(
  text: string,
): PartnerScheduleFill {
  const refused = (message: string): PartnerScheduleFill => ({
    kind: "refused",
    message,
  });
  if (text.length > MAX_PARTNER_SCHEDULE_TEXT_LENGTH)
    return refused(PARTNER_SCHEDULE_NOT_A_SCHEDULE);
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const nextWindow = PARTNER_NEXT_WINDOW_PATTERN.exec(
    partnerScheduleValue(lines, PARTNER_SCHEDULE_NEXT_WINDOW_LABEL) ?? "",
  );
  const repeats = PARTNER_REPEATS_PATTERN.exec(
    partnerScheduleValue(lines, PARTNER_SCHEDULE_REPEATS_LABEL) ?? "",
  );
  const width = PARTNER_WINDOW_PATTERN.exec(
    partnerScheduleValue(lines, PARTNER_SCHEDULE_WINDOW_LABEL) ?? "",
  );
  if (nextWindow === null || repeats === null || width === null)
    return refused(PARTNER_SCHEDULE_NOT_A_SCHEDULE);
  const [, date, clock, seconds] = nextWindow;
  const [, count, unit, plural] = width;
  const opensAtMs = Date.parse(`${date}T${clock}:00.000Z`);
  if (
    Number.isNaN(opensAtMs) ||
    !new Date(opensAtMs).toISOString().startsWith(`${date}T${clock}:`) ||
    (Number(count) === 1) !== (plural === "")
  )
    return refused(PARTNER_SCHEDULE_NOT_A_SCHEDULE);
  if (seconds !== "") return refused(PARTNER_SCHEDULE_HAS_SECONDS);
  const intervalDays =
    repeats[1] === "day" ? 1 : Number.parseInt(repeats[1], 10);
  const windowHours = unit === "hour" ? Number(count) : Number(count) / 60;
  try {
    for (let step = 0; step <= REPEATED_HOUR_STEPS; step += 1) {
      const named = fieldsNamingInstant(
        opensAtMs + step * intervalDays * 86_400_000,
      );
      if (named !== undefined)
        return {
          kind: "filled",
          fields: { ...named, intervalDays, windowHours },
        };
    }
  } catch {
    return refused(PARTNER_SCHEDULE_NOT_A_SCHEDULE);
  }
  return refused(PARTNER_SCHEDULE_REPEATED_HOUR);
}

/**
 * The UTC instant an entered cadence resolves to, phrased for display, or
 * `undefined` while the cadence is not usable.
 *
 * Shown back because the resolution is not always the identity an operator
 * expects: a wall-clock time their zone skips or repeats across a daylight-saving
 * transition resolves to an instant naming a different wall clock (see
 * {@link resolveLocalCadenceAnchor}).
 */
export function resolvedFirstWindowLabel(
  fields: ScheduleEntryFields,
): string | undefined {
  const date = readDateFields(fields.firstWindowDate);
  const time = readTimeFields(fields.firstWindowTime);
  if (date === undefined || time === undefined) return undefined;
  try {
    return dateTimeLabel(
      new Date(resolveLocalCadenceAnchor({ ...date, ...time })),
    );
  } catch {
    return undefined;
  }
}

/**
 * The problem an entered cadence raises against an opted-in max-token-age policy,
 * or `undefined` when the two are compatible (including no policy set).
 *
 * A successful run restamps the bound to `tokenMaxAgeDays` past the run; a
 * cadence at or past the bound therefore expires the shared secret before the
 * next window could refresh it, and recovery is a re-invite. Raised rather
 * than refused: an operator who renews by hand is entitled to that cadence.
 */
export function cadenceAgainstTokenBound(
  intervalDays: number | string,
  tokenMaxAgeDays: number | undefined,
): string | undefined {
  if (tokenMaxAgeDays === undefined || typeof intervalDays !== "number")
    return undefined;
  if (intervalDays < tokenMaxAgeDays) return undefined;
  const bound =
    tokenMaxAgeDays === 1 ? "1 day" : `${String(tokenMaxAgeDays)} days`;
  const cadence =
    intervalDays === 1 ? "every day" : `every ${String(intervalDays)} days`;
  return `This exchange must run within ${bound}, but a run window opens only ${cadence}. Shorten the cadence under Run schedule, or raise the days of inactivity under Local settings.`;
}

/** The title over {@link cadenceAgainstTokenBound}'s message. */
export const SECRET_EXPIRES_BETWEEN_RUNS_TITLE =
  "The shared secret would expire between runs";

/**
 * The problem of a next window opening at or after the secret's expiry, or
 * `undefined` where there is none: no expiry, a secret already expired, or no
 * window still ahead.
 */
export function nextWindowPastExpiry(
  expires: string | undefined,
  upcoming: { opensAt: string; opensAtMs: number } | undefined,
  now: number,
): string | undefined {
  if (expires === undefined || upcoming === undefined) return undefined;
  if (managedExchangeLapsed({ expires }, now)) return undefined;
  const expiresAt = new Date(expires);
  if (upcoming.opensAtMs < expiresAt.getTime()) return undefined;
  return `The shared secret expires ${dateTimeLabel(expiresAt)}, and the next run window opens ${upcoming.opensAt}. Run this exchange before it expires, or change the schedule so that a window opens before then.`;
}

/** The title over {@link nextWindowPastExpiry}'s message. */
export const SECRET_EXPIRES_BEFORE_NEXT_RUN_TITLE =
  "The shared secret expires before the next run";

/**
 * The exchange's working folder, as the surfaces offer it: a folder this operator
 * granted, no grant yet, or a browser that cannot take one. Each run reads its
 * input from the folder, and writes its results and its record into it.
 */
export type WorkingFolderGrant =
  /** A folder is granted, named as the picker reported it. */
  | { kind: "granted"; name: string }
  /** No folder is granted, and this browser can take a grant. */
  | { kind: "none" }
  /** This browser offers no folder grant, so each run is attended and the
   * operator chooses its input file. */
  | { kind: "unsupported" };

/** The grant state the surfaces show, from the record's stored handle and
 * whether this runtime can follow or take one. Both halves decide it here, so
 * a surface does not spell the conjunction out itself. */
export function workingFolderGrant(
  handle: FileSystemDirectoryHandle | undefined,
  usable: boolean,
  supported: boolean,
): WorkingFolderGrant {
  if (handle !== undefined && usable)
    return { kind: "granted", name: handle.name };
  return supported ? { kind: "none" } : { kind: "unsupported" };
}

/** What the folder grant is for, stated above the button that takes it. It names
 * the one input file name and the gesture rule plainly, because the grant has
 * to be taken while the operator is here rather than when the run happens. */
export const WORKING_FOLDER_GRANT_NOTE =
  `Each run reads ${MANAGED_INPUT_FILE_NAME} from this folder, and runs ` +
  `with nobody present write their results there. Each run also leaves its ` +
  `record there, with the keys that check it. ${RECORD_CONTENTS_NOTE} Your ` +
  `browser lets you choose the folder only while you are on this page.`;

/** What the operator is told where this browser cannot take a folder grant at
 * all, so the choice is not presented as one they declined to make. */
export const WORKING_FOLDER_UNSUPPORTED_NOTE =
  "This browser cannot give a site a folder, so you choose the input file " +
  "each time you run this exchange, and no run can happen with nobody present.";

/** What the operator is told about a folder they have granted: what runs read
 * and write there, including the secret-bearing backup, and what ends the
 * site's access to it. */
export function workingFolderGrantedNote(name: string): string {
  return (
    `Runs read ${MANAGED_INPUT_FILE_NAME} from ${name} and write results ` +
    `there, each with the run's record and the keys that check it. ` +
    `${RECORD_CONTENTS_NOTE} This site can read and write every file in the ` +
    `folder. Each successful scheduled run also saves a backup there with the ` +
    `shared secret, so keep the folder readable only by you, holding nothing ` +
    `else. Removing this exchange ends this site's access to it.`
  );
}

/** The guidance the grant carries on which folder to choose, stated before the
 * request so the operator grants it knowing a secret-bearing backup lands
 * there and the site can reach everything in it. */
export const WORKING_FOLDER_SCOPE_NOTE =
  "Choose a folder only you can read that holds nothing else: this site can " +
  "read and write every file in it, and each successful scheduled run saves " +
  "a backup there with the shared secret.";
