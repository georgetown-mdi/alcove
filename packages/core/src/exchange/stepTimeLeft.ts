// What a person watching a long exchange is told about the step in flight:
// which step it is and about how long it has left. The CLI's live line and the
// web app's exchange screen both take their words from here.
import { PARTNER_SILENCE_BOUND_MS } from "@alcove/connection-settings/waitDefaults";

import type { PsiOperation, PsiProgress } from "../psi/participant.ts";

/** What a party waiting on a partner that sends no progress is told. */
export const WAITING_FOR_PARTNER_TEXT = "Waiting for your partner";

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
      longestGapMs: 0,
      count: 0,
      recent: [],
    };
  if (state !== "progress") return undefined;
  if (step === undefined || processed === undefined) return step;
  const longestGapMs = Math.max(step.longestGapMs, atMs - lastReportAtMs(step));
  return {
    ...step,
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
 * reports have come: one gives no sign of how evenly they arrive. The rate is
 * the best average since the start that a recent report gives, because parallel
 * workers report in bursts and an average taken mid-burst is too low.
 */
function timeLeftMs(step: StepReports): number | undefined {
  if (step.count < 2) return undefined;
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
const KEY_STAGE_ID = /^stage (\d+) \/ (\d+)$/;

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
  const leftMs = timeLeftMs(step);
  if (leftMs === undefined) return `${name}, working`;
  const overdueMs = nowMs - lastReportAtMs(step) - step.longestGapMs;
  return overdueMs > PARTNER_SILENCE_BOUND_MS
    ? `${name}, still working`
    : `${name}, ${timeLeftText(leftMs)}`;
}
