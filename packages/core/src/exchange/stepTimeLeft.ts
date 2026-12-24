// What a person watching a long exchange is told about the step in flight:
// which step it is and about how long it has left. The CLI's live line and the
// web app's exchange screen both take their words from here.
import { PARTNER_SILENCE_BOUND_MS } from "@alcove/connection-settings/waitDefaults";

import type { PsiOperation, PsiProgress } from "../psi/participant.ts";
import type { PartnerWaitReporter } from "./stillWorking.ts";

/** What a party waiting on a partner that sends no progress is told. */
export const WAITING_FOR_PARTNER_TEXT = "Waiting for your partner";

/** What a waiting party is told of a partner `percent` through its crypto operation. */
export function partnerProgressText(percent: number): string {
  const progress = percent === 0 ? "has started" : `is ${percent}% done`;
  return `${WAITING_FOR_PARTNER_TEXT}: their current calculation ${progress}`;
}

// How long a wait, or the lack of one, lasts before the waiting line follows.
const PARTNER_WAIT_SETTLE_MS = 1000;

/**
 * Steadies a partner wait for display: `show` takes a change only once it has
 * held for a second, so short receives show nothing and short gaps between
 * waits do not break the line. `end` clears the line at once and leaves no
 * timer; call it as this party's own step starts and as the run ends.
 */
export function settledPartnerWait(show: PartnerWaitReporter): {
  report: PartnerWaitReporter;
  end: () => void;
} {
  let shown = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const set = (waiting: boolean): void => {
    shown = waiting;
    show(waiting);
  };
  return {
    report: (waiting) => {
      clearTimeout(timer);
      if (waiting !== shown)
        timer = setTimeout(set, PARTNER_WAIT_SETTLE_MS, waiting);
    },
    end: () => {
      clearTimeout(timer);
      if (shown) set(false);
    },
  };
}

const MINUTE_MS = 60_000;

/** One progress report of a step: when it came, and how many elements were done. */
interface StepReport {
  readonly atMs: number;
  readonly processed: number;
}

/**
 * The reports of one PSI operation, as its time left is worked out from them.
 * Times are milliseconds on any one clock the caller reads.
 */
export interface StepReports {
  readonly operation: PsiOperation;
  readonly elements: number;
  readonly startedAtMs: number;
  /** How long after the start the first report came, 0 before it has. */
  readonly firstReportAfterMs: number;
  /** The longest time between two reports, the wait for the first included. */
  readonly longestGapMs: number;
  /** How many reports have come. */
  readonly count: number;
  /** The latest report, and those at most `longestGapMs` before it. */
  readonly recent: ReadonlyArray<StepReport>;
}

/**
 * `step` with one more report taken at `atMs`: a `started` report opens a new
 * step, a `progress` one adds to it, and any other ends it.
 */
export function withStepReport(
  step: StepReports | undefined,
  progress: PsiProgress,
  atMs: number,
): StepReports | undefined {
  const { operation, elements, state, processed } = progress;
  if (state === "started")
    return {
      operation,
      elements,
      startedAtMs: atMs,
      firstReportAfterMs: 0,
      longestGapMs: 0,
      count: 0,
      recent: [],
    };
  if (state !== "progress") return undefined;
  if (step === undefined || processed === undefined) return step;
  const longestGapMs = Math.max(step.longestGapMs, atMs - lastReportAtMs(step));
  return {
    ...step,
    firstReportAfterMs:
      step.count === 0 ? atMs - step.startedAtMs : step.firstReportAfterMs,
    longestGapMs,
    count: step.count + 1,
    recent: [
      ...step.recent.filter((report) => atMs - report.atMs <= longestGapMs),
      { atMs, processed },
    ],
  };
}

function lastReportAtMs(step: StepReports): number {
  return step.recent.at(-1)?.atMs ?? step.startedAtMs;
}

/**
 * The time the step had left at its latest report, or `undefined` before two
 * reports have come, or before the step has run twice as long as its first
 * report took. Parallel workers report one after another, so until each has
 * had time to report the count done is too low. The rate is the best average
 * since the start that a recent report gives, because an average taken
 * mid-burst is too low.
 */
function timeLeftMs(step: StepReports, nowMs: number): number | undefined {
  if (step.count < 2) return undefined;
  if (nowMs - step.startedAtMs < 2 * step.firstReportAfterMs) return undefined;
  const processed = step.recent.at(-1)?.processed ?? 0;
  const perMs = Math.max(
    ...step.recent.map(
      (report) => report.processed / (report.atMs - step.startedAtMs),
    ),
  );
  if (!Number.isFinite(perMs) || perMs <= 0) return undefined;
  return Math.max(0, step.elements - processed) / perMs;
}

/**
 * `ms` in whole minutes under an hour and in tens of minutes from there, so
 * the figure does not move with each report.
 */
function timeLeftText(ms: number): string {
  const minutes = Math.round(ms / MINUTE_MS);
  if (minutes < 1) return "less than a minute left";
  if (minutes < 60) return `about ${minutes} min left`;
  const tens = Math.round(minutes / 10) * 10;
  const hours = Math.floor(tens / 60);
  const rest = tens % 60;
  return `about ${hours} h${rest === 0 ? "" : ` ${rest} min`} left`;
}

// Each party runs two operations a round, in this order for either role. The
// first-round count comes before the rounds, so it takes no number.
const STEP_OF_OPERATION: Record<PsiOperation, 1 | 2 | undefined> = {
  createServerSetup: 1,
  createClientRequest: 1,
  processClientRequest: 2,
  computeAssociationTable: 2,
  computeIntersectionCardinality: 2,
  countFirstRoundValues: undefined,
};

/** The stage id a run of one PSI round per linkage key reports, `stage N / K`. */
export const KEY_STAGE_ID = /^stage (\d+) \/ (\d+)$/;

function stepName(operation: PsiOperation, stageId: string | undefined) {
  const step = STEP_OF_OPERATION[operation];
  if (step === undefined) return "Counting the values to send";
  const [, key, keys] = KEY_STAGE_ID.exec(stageId ?? "") ?? [];
  return keys === undefined || keys === "1"
    ? `Step ${step} of 2`
    : `Key ${key} of ${keys}, step ${step} of 2`;
}

/**
 * The line shown while `step` runs under the stage `stageId`: its name and
 * about how long it has left, for this step alone. The time stays as the
 * latest report gave it. Once reports are overdue by the bound a silent
 * partner is held to, the line says only that the step is still working.
 */
export function stepProgressText(
  step: StepReports,
  stageId: string | undefined,
  nowMs: number,
): string {
  const name = stepName(step.operation, stageId);
  const leftMs = timeLeftMs(step, nowMs);
  if (leftMs === undefined)
    return STEP_OF_OPERATION[step.operation] === undefined
      ? name
      : `${name}, working`;
  const overdueMs = nowMs - lastReportAtMs(step) - step.longestGapMs;
  return overdueMs > PARTNER_SILENCE_BOUND_MS
    ? `${name}, still working`
    : `${name}, ${timeLeftText(leftMs)}`;
}
