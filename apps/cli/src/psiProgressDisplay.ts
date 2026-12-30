// What the operator sees while the PSI phase masks or matches a whole set: a
// live line on the terminal stating the step in flight and about how long it
// has left (@alcove/exchange's stepProgressText), and one line per completed operation
// with its rate. Fed by the library's onPsiProgress reports
// (RunExchangeOptions), wired in protocol.ts.
//
// While this party waits on its partner, the live line states the partner's
// progress through its own operation instead (onPartnerProgress), or only that
// this party is waiting where the partner sends none (onPartnerWait). Before
// the PSI phase, it states that the partner is online while the WebRTC
// connection to it is still opening.
//
// The same step and time go to `onOwnProgress`, terminal or not, which the
// callers wire to the event stream (docs/spec/CLI_EVENTS.md, ownProgress).
//
// Every line is composed from fixed literals, an element count, a duration,
// the key numbers of a stage id the library composed and an integer from 0 to
// 100 that the library parsed from the partner's frame, so no partner-supplied
// text reaches the terminal through it and no display escape is needed on the
// way.

import logLibrary from "loglevel";

import {
  PARTNER_REACHED_TEXT,
  partnerProgressText,
  settledPartnerWait,
  shownStepProgress,
  shownStepProgressText,
  stepProgressText,
  WAITING_FOR_PARTNER_TEXT,
  withStepReport,
  type ShownStepProgress,
  type StepReports,
} from "@alcove/exchange/stepTimeLeft";
import { SINGLE_PASS_STAGE_IDS } from "@alcove/psi/singlePassLink";
import {
  type PsiOperation,
  type PsiProgress,
  type PsiProgressReporter,
} from "@alcove/psi/participant";
import { formatCount } from "@alcove/failure-causes/formatCount";

import { isProgressPercent } from "@alcove/cli-contract";

import { runBeforeEachLogLine } from "./util/logging";

// What a completion line calls its operation: the exchange's own stage ids,
// except for the count-only round, whose stage lines are numbered rather than
// named.
const OPERATION_LABELS: Record<PsiOperation, string> = {
  createServerSetup: SINGLE_PASS_STAGE_IDS.encryptingOwnData,
  createClientRequest: SINGLE_PASS_STAGE_IDS.encryptingOwnData,
  processClientRequest: SINGLE_PASS_STAGE_IDS.encryptingPartnerData,
  computeAssociationTable: SINGLE_PASS_STAGE_IDS.identifyingSharedValues,
  computeIntersectionCardinality: "counting shared values",
  countFirstRoundValues: "counting the values to send",
};

// What an operation's figures count: values, except for the first-round count,
// which walks this party's records.
function unitOf(operation: PsiOperation): Unit {
  return operation === "countFirstRoundValues" ? RECORDS : VALUES;
}

interface Unit {
  one: string;
  many: string;
}
const VALUES: Unit = { one: "value", many: "values" };
const RECORDS: Unit = { one: "record", many: "records" };

// How often the live line is redrawn, and the first moment it appears: an
// operation that settles faster than this draws nothing, so a small dataset's
// run is not a flicker of lines it cannot read.
const TICK_MS = 1000;

// An operation quicker than this reports no completion line. The exchange
// already logs the stage it belongs to, and a sub-second figure is noise in a
// log an unattended run leaves behind.
const MILESTONE_MIN_MS = 1000;

/**
 * The terminal's live line: `draw` replaces whatever it holds, `clear` empties
 * it. A display given none writes no live line at all -- the non-terminal case,
 * where only the completion lines are emitted.
 */
export interface PsiStatusLine {
  draw(text: string): void;
  clear(): void;
}

/** Takes the library's PSI progress reports and renders them. */
export interface PsiProgressDisplay {
  report(progress: PsiProgress): void;
  /**
   * The partner is online and the connection to it is still opening, drawn on
   * the live line until {@link connectionSettled}, after which a call draws
   * nothing.
   */
  partnerReached(): void;
  /** The connection to the partner opened, or the run stopped trying. */
  connectionSettled(): void;
  /**
   * The partner's progress figure, drawn on the live line while no operation
   * of this party's runs, or `undefined` to clear it.
   */
  partnerProgress(percent: number | undefined): void;
  /** Whether this party is waiting on a partner that sends no progress. */
  partnerWait(waiting: boolean): void;
  /** The exchange stage the run has entered, which numbers the linkage key. */
  stage(id: string): void;
  /** Drop the live line and stop redrawing it. Call when the PSI phase ends. */
  close(): void;
}

/** What {@link createPsiProgressDisplay} renders through. */
export interface PsiProgressDisplayOptions {
  /** Takes one line per completed operation, for the run's diagnostics. */
  milestone: (line: string) => void;
  /** The terminal's live line, when this run has one. */
  statusLine?: PsiStatusLine;
  /**
   * Takes what the live line states of this party's own step, whether or not
   * the run has a line: at a redraw where the words change, once the step has a
   * time left, and `undefined` as a step it was given ends.
   */
  onOwnProgress?: (shown: ShownStepProgress | undefined) => void;
  /**
   * Installs `clearLine` to run immediately before each diagnostic log line
   * reaches its sink and returns the removal, as `runBeforeEachLogLine`
   * (./util/logging) does. Passed with a status line, a log line drops the live
   * row before writing and the next tick redraws it, so the two do not share a
   * row. A display with no status line installs nothing.
   */
  clearBeforeLogLine?: (clearLine: () => void) => () => void;
  /**
   * The clock the time left is worked out on. Defaults to `performance.now`,
   * the monotonic clock `@alcove/psi` measures `durationMs` on, so a clock
   * adjustment mid-operation cannot move the figure.
   */
  now?: () => number;
  /** Redraw interval. Defaults to {@link TICK_MS}. */
  tickMs?: number;
}

/**
 * `durationMs` as the largest two units that hold it -- `42s`, `1m 12s`,
 * `2h 05m` -- so a multi-minute operation's figure stays short enough for one
 * line.
 */
export function formatDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes === 0) return `${seconds}s`;
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  if (hours === 0) return `${minutes}m ${seconds}s`;
  return `${hours}h ${String(minutes).padStart(2, "0")}m`;
}

/** `count` with the unit the operator reads it in, singular where it is one. */
export function formatValues(count: number, unit: Unit = VALUES): string {
  return `${formatCount(Math.trunc(count))} ${count === 1 ? unit.one : unit.many}`;
}

// The measured throughput, or undefined where the figures do not support one:
// too short an operation to divide by, or a rate that rounds to nothing.
function formatRate(
  elements: number,
  durationMs: number,
  unit: Unit,
): string | undefined {
  if (durationMs <= 0) return undefined;
  const perSecond = Math.round(elements / (durationMs / 1000));
  if (perSecond < 1) return undefined;
  return `${formatCount(perSecond)} ${unit.many}/s`;
}

/**
 * The completion line for `progress`, or `undefined` where there is nothing to
 * report: an operation that failed rather than finished, one whose report holds
 * no duration, and one quick enough that its figures are noise.
 */
export function psiMilestoneText(progress: PsiProgress): string | undefined {
  const { operation, elements, state, durationMs } = progress;
  if (state !== "finished") return undefined;
  if (durationMs === undefined || durationMs < MILESTONE_MIN_MS)
    return undefined;
  const unit = unitOf(operation);
  const rate = formatRate(elements, durationMs, unit);
  return (
    `${OPERATION_LABELS[operation]}: ${formatValues(elements, unit)} in ` +
    `${formatDuration(durationMs)}${rate === undefined ? "" : ` (${rate})`}`
  );
}

/**
 * The display the PSI phase reports through: it redraws the live line while an
 * operation runs and emits one completion line per operation that finishes.
 * A failed operation clears the line and reports no figures -- it produced no
 * result, and the failure itself is reported by the run.
 */
export function createPsiProgressDisplay(
  options: PsiProgressDisplayOptions,
): PsiProgressDisplay {
  const now = options.now ?? ((): number => performance.now());
  const tickMs = options.tickMs ?? TICK_MS;
  const statusLine = options.statusLine;
  let running: StepReports | undefined;
  let stageId: string | undefined;
  let partnerPercent: number | undefined;
  let waiting = false;
  let reachedPartner = false;
  let connectionIsSettled = false;
  let ticker: ReturnType<typeof setInterval> | undefined;
  let drawn = false;
  let reportedText: string | undefined;
  let closed = false;

  const stopTicker = (): void => {
    if (ticker === undefined) return;
    clearInterval(ticker);
    ticker = undefined;
  };

  // Ticks while there is a line to draw, so the row a log line clears is put
  // back at the next tick, or a step of this party's to report.
  const startTickerIfNeeded = (): void => {
    if (ticker !== undefined) return;
    const draws =
      statusLine !== undefined &&
      (running !== undefined ||
        partnerPercent !== undefined ||
        waiting ||
        reachedPartner);
    const reports =
      options.onOwnProgress !== undefined && running !== undefined;
    if (!draws && !reports) return;
    ticker = setInterval(tick, tickMs);
    // An operation holds the process open on its own (the PSI worker is
    // ref'd while it runs), so the redraw timer must not: a report that
    // never settles leaves it the only thing keeping the process alive.
    ticker.unref();
  };

  const clearLine = (): void => {
    if (!drawn) return;
    drawn = false;
    statusLine?.clear();
  };

  let removeLogLineHook =
    statusLine === undefined
      ? undefined
      : options.clearBeforeLogLine?.(clearLine);

  const draw = (): void => {
    if (statusLine === undefined) return;
    if (running !== undefined) {
      drawn = true;
      statusLine.draw(stepProgressText(running, stageId, now()));
    } else if (partnerPercent !== undefined) {
      drawn = true;
      statusLine.draw(partnerProgressText(partnerPercent));
    } else if (waiting) {
      drawn = true;
      statusLine.draw(WAITING_FOR_PARTNER_TEXT);
    } else if (reachedPartner) {
      drawn = true;
      statusLine.draw(PARTNER_REACHED_TEXT);
    }
  };

  const reportOwnProgress = (shown: ShownStepProgress | undefined): void => {
    const text = shown === undefined ? undefined : shownStepProgressText(shown);
    if (text === reportedText) return;
    reportedText = text;
    options.onOwnProgress?.(shown);
  };

  const tick = (): void => {
    draw();
    if (running !== undefined)
      reportOwnProgress(shownStepProgress(running, stageId, now()));
  };

  const partnerWaitLine = settledPartnerWait((settled) => {
    waiting = settled;
    if (running !== undefined || partnerPercent !== undefined) return;
    if (waiting) {
      draw();
      startTickerIfNeeded();
      return;
    }
    stopTicker();
    clearLine();
  });

  return {
    report(progress: PsiProgress): void {
      if (closed) return;
      running = withStepReport(running, progress, now());
      if (progress.state === "started") {
        partnerWaitLine.end();
        stopTicker();
        clearLine();
        reportOwnProgress(undefined);
        startTickerIfNeeded();
        return;
      }
      // Shown at the next redraw rather than drawn here: an operation that
      // settles inside the first tick still draws nothing, which is what keeps
      // a short run from flickering a line it cannot read.
      if (progress.state === "progress") return;
      stopTicker();
      clearLine();
      reportOwnProgress(undefined);
      const line = psiMilestoneText(progress);
      if (line !== undefined) options.milestone(line);
      startTickerIfNeeded();
    },
    partnerReached(): void {
      if (closed || connectionIsSettled || reachedPartner) return;
      reachedPartner = true;
      draw();
      startTickerIfNeeded();
    },
    connectionSettled(): void {
      connectionIsSettled = true;
      if (!reachedPartner) return;
      reachedPartner = false;
      if (running !== undefined) return;
      stopTicker();
      clearLine();
    },
    partnerProgress(percent: number | undefined): void {
      if (closed) return;
      partnerPercent = isProgressPercent(percent) ? percent : undefined;
      if (running !== undefined) return;
      if (partnerPercent === undefined) {
        stopTicker();
        clearLine();
        return;
      }
      draw();
      startTickerIfNeeded();
    },
    partnerWait(partnerWaiting: boolean): void {
      if (closed) return;
      partnerWaitLine.report(partnerWaiting);
    },
    stage(id: string): void {
      stageId = id;
    },
    close(): void {
      closed = true;
      partnerWaitLine.end();
      running = undefined;
      partnerPercent = undefined;
      reachedPartner = false;
      stopTicker();
      clearLine();
      removeLogLineHook?.();
      removeLogLineHook = undefined;
    },
  };
}

// Best-effort write of the live line: a wedged or closed stderr drops it rather
// than throwing back into the exchange the line only annotates.
function writeStatus(text: string): void {
  try {
    process.stderr.write(text);
  } catch {
    // Dropped; the completion lines still go through the logger.
  }
}

/** The first clause of a live line, up to its comma or colon. */
const FIRST_CLAUSE = /^[^,:]*[,:] /;

// The text a draw puts on the row, one column short of the terminal's width: a
// line filling the last column wraps onto a second row, which the carriage
// return of the next draw no longer reaches. Too long a text loses its first
// clauses before it is cut, since the time left or the partner's figure is
// last. A terminal reporting no width takes the text as composed.
function fitToTerminalWidth(text: string): string {
  const columns: number | undefined = process.stderr.columns;
  if (!columns) return text;
  const room = Math.max(0, columns - 1);
  let fitted = text;
  while (fitted.length > room && FIRST_CLAUSE.test(fitted))
    fitted = fitted.replace(FIRST_CLAUSE, "");
  return fitted.slice(0, room);
}

/**
 * The live line for a run whose terminal takes one, or `undefined` when it does
 * not. Every condition has to hold: stderr is a terminal (a pipe or a file
 * takes the completion lines only, never a redraw), `--log-file` was not given
 * (the run's diagnostics go to the file, so a redraw on the terminal would be
 * the only thing there), `TERM` is not `dumb` (a terminal that takes no cursor
 * escapes, and the opt-out for an operator reading through one), and the run is
 * at the default verbosity and log level -- a quieter run asked for less than
 * this, and a `-v` or `--log-level debug` run gets the debug stream, whose
 * lines a redrawn line would land on top of.
 *
 * `\r` returns to the column the line starts in and the erase-to-end-of-line
 * escape drops what the previous, possibly longer, draw left there.
 */
export function terminalPsiStatusLine(params: {
  verbosity: number;
  logFile: string | undefined;
}): PsiStatusLine | undefined {
  if (process.stderr.isTTY !== true) return undefined;
  if (params.logFile !== undefined) return undefined;
  if (process.env.TERM === "dumb") return undefined;
  if (params.verbosity > 0) return undefined;
  if (logLibrary.getLevel() !== logLibrary.levels.INFO) return undefined;
  return {
    draw: (text: string) => writeStatus(`\r${fitToTerminalWidth(text)}\x1b[K`),
    clear: () => writeStatus("\r\x1b[K"),
  };
}

/**
 * Run the first-round check (`assertFirstRoundWithinSetMaximum`) with a
 * display of its own for the count it takes: a line logged as the count
 * starts, so a run with no live line still shows the count is under way, then
 * the live line and completion line {@link createPsiProgressDisplay} draws. A
 * check that does not count logs nothing.
 */
export async function withFirstRoundCountDisplay(
  params: {
    verbosity: number;
    logFile: string | undefined;
    log: { info: (line: string) => void };
    onOwnProgress: PsiProgressDisplayOptions["onOwnProgress"];
  },
  check: (onProgress: PsiProgressReporter) => Promise<void>,
): Promise<void> {
  const display = createPsiProgressDisplay({
    statusLine: terminalPsiStatusLine(params),
    clearBeforeLogLine: runBeforeEachLogLine,
    milestone: (line) => params.log.info(line),
    onOwnProgress: params.onOwnProgress,
  });
  let announced = false;
  try {
    await check((progress) => {
      if (progress.state === "started" && !announced) {
        announced = true;
        params.log.info(
          "Counting the values the first linkage key sends from " +
            `${formatValues(progress.elements, RECORDS)}, to check they fit ` +
            "the first round's bound.",
        );
      }
      display.report(progress);
    });
  } finally {
    display.close();
  }
}
