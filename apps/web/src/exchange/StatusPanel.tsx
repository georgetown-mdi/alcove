import { useEffect, useState } from "react";

import styles from "@styles/app.module.css";

import {
  awaitingPartner,
  currentStageLabel,
  partnerProgressLabel,
  progressPercent,
  psiProgressLabel,
  stageIsKnown,
  timeOfDayLabel,
} from "./exchangeRun";

import type { ExchangeRun } from "./exchangeRun";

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

/**
 * The run's status panel: the live stage label, the protocol progress bar, and
 * the visited-stage history with completion times. Rendered through every
 * post-create phase from one stable mount, so the polite live region around
 * the stage label persists and each stage change (including the final "Done")
 * is announced -- a region replaced with its phase would announce nothing.
 * At completion (`done`) the panel drops its frame and history and keeps just
 * the label and the filled bar; while `halted` (the run failed) the spinner
 * stops showing the open stage as in flight and the adjacent alert states it.
 * A run that failed before the partner connected has no progress to show, and
 * no panel.
 */
export function StatusPanel({
  run,
  done,
  halted,
}: {
  run: ExchangeRun;
  done: boolean;
  halted: boolean;
}) {
  const percent = progressPercent(run);
  const lastVisit = run.visits[run.visits.length - 1];
  const progressClock = useProgressClock(run);
  const ownProgress = psiProgressLabel(run, progressClock);
  const partnerProgress = partnerProgressLabel(run);
  const live = !done && !halted;
  if (halted && awaitingPartner(run)) return null;
  // runExchange emits stage ids from the same prepared exchange the tree was built
  // from, or from the single-pass set the run model labels, so anything else is a
  // desync bug. This is a development-only signal, not a guarantee: a production
  // render degrades instead, taking the raw id as the label and holding the bar at
  // the last known stage.
  if (import.meta.env.DEV && !stageIsKnown(run, run.stageId))
    console.warn(`StatusPanel: unknown stageId "${run.stageId}"`);
  return (
    <section
      className={
        done
          ? `${styles.statusPanel} ${styles.statusPanelDone}`
          : styles.statusPanel
      }
      aria-label="Status"
    >
      {!done && <h2>Status</h2>}
      <p className={styles.stageLabel}>
        {!done && !halted && (
          <span className={styles.spinner} aria-hidden="true" />
        )}
        <span className={styles.mono} aria-live="polite" aria-atomic="true">
          {currentStageLabel(run)}
        </span>
      </p>
      {ownProgress !== undefined && live && (
        // Not a live region: this line's time left can change every minute for
        // hours, and announcing each change would talk over everything else a
        // screen reader is reading. It is read on demand like any other text.
        <p className={styles.psiProgress}>{ownProgress}</p>
      )}
      {live && (
        // Mounted for the whole live run, empty with no figure, because a
        // region mounted together with its text is often not announced. Its
        // text changes only when the partner's figure or the wait does.
        <p className={styles.psiProgress} role="status" aria-atomic="true">
          {partnerProgress ?? ""}
        </p>
      )}
      <div
        className={
          done
            ? `${styles.progress} ${styles.progressDone}`
            : halted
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
      {!done && (
        <ol className={styles.stageHistory}>
          {run.visits.map((visit) => (
            <li
              key={visit.id}
              className={
                visit === lastVisit && visit.completedAt === undefined
                  ? styles.historyNow
                  : undefined
              }
            >
              <span className={styles.tick} aria-hidden="true" />
              <span>
                {visit === lastVisit ? currentStageLabel(run) : visit.label}
                {visit.completedAt !== undefined && (
                  <>
                    {" - done "}
                    <span className={styles.mono}>
                      {timeOfDayLabel(visit.completedAt)}
                    </span>
                  </>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
