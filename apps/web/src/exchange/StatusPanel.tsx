import { useEffect, useRef, useState } from "react";

import { VisuallyHidden } from "@mantine/core";

import { DisclosureSection } from "@components/DisclosureSection";
import styles from "@styles/app.module.css";

import {
  awaitingPartner,
  currentStageLabel,
  matchingKeyNumber,
  partnerProgressLabel,
  progressPercent,
  psiProgressLabel,
  stageHistoryRows,
  stageIsKnown,
  timeOfDayLabel,
} from "./exchangeRun";
import { completionLine } from "./RunSurface";

import type { ExchangeRun } from "./exchangeRun";
import type { RunOutputs } from "@psi/runOutputs";

/** How often the progress line is checked against the clock, so that it stops
 * stating a time left once the operation's reports stop. */
const PSI_PROGRESS_TICK_MS = 1000;

/** The clock the progress line is read against: a fresh reading each second
 * while an operation runs, and no timer at all when none does. */
function useProgressClock(run: ExchangeRun): Date {
  const startedAtMs = run.psiOperation?.startedAtMs;
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (startedAtMs === undefined) return;
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), PSI_PROGRESS_TICK_MS);
    return () => clearInterval(timer);
  }, [startedAtMs]);
  return now;
}

/** While records are matched, a key is spoken this many keys after the last
 * one spoken. */
const SPOKEN_KEY_STEP = 10;

/** How long a spoken line stays in its hidden region: a screen reader reading
 * down the page would otherwise meet it beside the visible label. */
const SPOKEN_CLEAR_MS = 2000;

/** What the status region says of the run: each stage as it begins, the
 * matching stage again every {@link SPOKEN_KEY_STEP} keys, and at completion
 * the line the page's heading shows. Nothing on mount. */
function useSpokenProgress(
  run: ExchangeRun,
  outputs: RunOutputs | undefined,
  warnings: number,
): string {
  const [spoken, setSpoken] = useState("");
  const mounted = useRef(false);
  const spokenKey = useRef<number>(undefined);
  const clearTimer = useRef<number>(undefined);
  const label =
    outputs === undefined
      ? currentStageLabel(run)
      : completionLine(outputs, warnings);
  const key = outputs === undefined ? matchingKeyNumber(run) : undefined;
  useEffect(() => () => window.clearTimeout(clearTimer.current), []);
  useEffect(() => {
    const last = spokenKey.current;
    const passed =
      key !== undefined &&
      last !== undefined &&
      Math.floor(key / SPOKEN_KEY_STEP) === Math.floor(last / SPOKEN_KEY_STEP);
    if (passed) return;
    spokenKey.current = key;
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    setSpoken(label);
    window.clearTimeout(clearTimer.current);
    clearTimer.current = window.setTimeout(
      () => setSpoken(""),
      SPOKEN_CLEAR_MS,
    );
  }, [label, key]);
  return spoken;
}

/**
 * The run's status panel: the stage label, the protocol progress bar, and a
 * list of the stages entered with completion times ({@link stageHistoryRows}).
 * Rendered through every post-create phase from one stable mount, so its
 * hidden status region is on the page before each line it speaks
 * ({@link useSpokenProgress}) -- a region replaced with its phase would
 * announce nothing. The visible label is no live region: it changes with every
 * key.
 * Once the run has its `outputs` the region alone is left, since the page's
 * heading says the run is complete; while `halted` (the run failed) the label
 * and the stopped bar stay, the spinner and the list do not, and the adjacent
 * alert states the failure. A run that failed before the partner connected has
 * no progress to show, and no panel.
 *
 * `beside` is a run shown beside the person's own work: nothing of it is
 * spoken, since the panel around it speaks its end, and the list stands
 * collapsed.
 */
export function StatusPanel({
  run,
  outputs,
  halted,
  warnings = 0,
  beside = false,
}: {
  run: ExchangeRun;
  /** What the run produced; undefined until it completes. */
  outputs: RunOutputs | undefined;
  halted: boolean;
  /** How many warnings the run reported, which its completion line says. */
  warnings?: number;
  beside?: boolean;
}) {
  const spoken = useSpokenProgress(run, outputs, warnings);
  const shown = outputs === undefined && !(halted && awaitingPartner(run));
  return (
    <>
      {shown && <RunProgress run={run} halted={halted} beside={beside} />}
      {!beside && (
        <VisuallyHidden role="status" aria-live="polite" aria-atomic="true">
          {spoken}
        </VisuallyHidden>
      )}
    </>
  );
}

/** What {@link StatusPanel} shows of a run that has not completed. */
function RunProgress({
  run,
  halted,
  beside,
}: {
  run: ExchangeRun;
  halted: boolean;
  beside: boolean;
}) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const percent = progressPercent(run);
  const progressClock = useProgressClock(run);
  const ownProgress = psiProgressLabel(run, progressClock);
  const partnerProgress = partnerProgressLabel(run);
  // runExchange emits stage ids from the same prepared exchange the tree was built
  // from, or from the single-pass set the run model labels, so anything else is a
  // desync bug. This is a development-only signal, not a guarantee: a production
  // render degrades instead, taking the raw id as the label and holding the bar at
  // the last known stage.
  if (import.meta.env.DEV && !stageIsKnown(run, run.stageId))
    console.warn(`StatusPanel: unknown stageId "${run.stageId}"`);
  const rows = stageHistoryRows(run);
  const history = (
    <ol className={styles.stageHistory}>
      {rows.map((row, index) => {
        const open = index === rows.length - 1 && row.completedAt === undefined;
        return (
          <li key={row.id} className={open ? styles.historyNow : undefined}>
            <span className={styles.tick} aria-hidden="true" />
            <span>
              {open && awaitingPartner(run)
                ? currentStageLabel(run)
                : row.label}
              {row.completedAt !== undefined && (
                <>
                  {" - done "}
                  <span className={styles.mono}>
                    {timeOfDayLabel(row.completedAt)}
                  </span>
                </>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
  return (
    <section className={styles.statusPanel} aria-label="Status">
      <h2>Status</h2>
      <p className={styles.stageLabel}>
        {!halted && <span className={styles.spinner} aria-hidden="true" />}
        <span className={styles.mono}>{currentStageLabel(run)}</span>
      </p>
      {ownProgress !== undefined && !halted && (
        // Not a live region: this line's time left can change every minute for
        // hours, and announcing each change would talk over everything else a
        // screen reader is reading. It is read on demand like any other text.
        <p className={styles.psiProgress}>{ownProgress}</p>
      )}
      {!halted && (
        // Mounted for the whole live run, empty with no figure, because a
        // region mounted together with its text is often not announced. Its
        // text changes only when the partner's figure or the wait does.
        <p
          className={styles.psiProgress}
          {...(beside ? {} : { role: "status", "aria-atomic": true })}
        >
          {partnerProgress ?? ""}
        </p>
      )}
      <div
        className={
          halted
            ? `${styles.progress} ${styles.progressHalted}`
            : styles.progress
        }
        role="progressbar"
        aria-label="Exchange progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div className={styles.progressBar} style={{ width: `${percent}%` }} />
      </div>
      {!halted &&
        (beside ? (
          <DisclosureSection
            label="Stages so far"
            open={historyOpen}
            onToggle={setHistoryOpen}
          >
            {history}
          </DisclosureSection>
        ) : (
          history
        ))}
    </section>
  );
}
