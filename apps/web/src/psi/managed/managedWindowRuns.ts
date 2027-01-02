/**
 * The runs of saved exchanges this app window holds the run+rotate lock for,
 * and the stop a re-invite or a relay enrollment offers, and the
 * suspected-compromise answer makes, while one of them waits for its partner
 * (docs/spec/MANAGED_EXCHANGE_CUSTODY.md, Single-owner invariant). A window
 * reaches only its own runs: a run another window or the installed app holds is
 * not listed here, and nothing signals across windows.
 *
 * The run decides whether a stop lands, not the page. A stop is honored only
 * before the run starts its key exchange, where a responder run writes its
 * rotation-in-flight marker, and the run checks for one inside the lock at
 * that point ({@link ManagedWindowRun.enterKeyExchange}), whatever its role.
 * Both the check and the stop are synchronous, so a stop asked before the
 * check ends the run and one asked after it is refused. The removal of an
 * exchange that said it stops the run is the one act that also cuts a run past
 * that point ({@link cutManagedWindowRun}).
 */

/** Raised by a run a stop ended before it started its key exchange, or a
 * scheduled run whose SFTP settings were edited before it signed in: nothing
 * was rotated, and the partner saw no key exchange. */
export class ManagedRunStoppedError extends Error {
  constructor(id: string) {
    super(
      `the run of managed exchange ${id} was stopped before it met its partner`,
    );
    this.name = "ManagedRunStoppedError";
  }
}

/** Where a run of this window stands: `"waiting"` before its key exchange
 * starts, when a stop is honored, and `"exchanging"` from then on, when none
 * is. */
export type ManagedWindowRunStage = "waiting" | "exchanging";

interface WindowRunState {
  stop: AbortController;
  stage: ManagedWindowRunStage;
  stopRequested: boolean;
}

const windowRuns = new Map<string, WindowRunState>();

/** The signal of the caller that started the run each controller belongs to. */
const callerSignals = new WeakMap<AbortController, AbortSignal>();

/** Note that `stop` is the controller of the run its caller started with
 * `signal`, so that the caller can tell the run from another one listed here. */
export function noteManagedRunCaller(
  stop: AbortController,
  signal: AbortSignal,
): void {
  callerSignals.set(stop, signal);
}

/** Whether this window's listed run of `id` is the one started with
 * `signal`. */
export function managedWindowRunStartedWith(
  id: string,
  signal: AbortSignal,
): boolean {
  const state = windowRuns.get(id);
  return state !== undefined && callerSignals.get(state.stop) === signal;
}

/** A run's entry in this window's list, from taking the lock to releasing it. */
export interface ManagedWindowRun {
  /**
   * Called immediately before the key exchange starts, ahead of a responder's
   * rotation-in-flight marker: throws {@link ManagedRunStoppedError} where a
   * stop was asked, and otherwise moves the run to `"exchanging"`, so no later
   * stop is honored.
   */
  enterKeyExchange: () => void;
  /** Drop the entry; called as the run releases the lock. */
  release: () => void;
}

/**
 * List a run of `id` this window holds the lock for. `stop` is the run's own
 * controller, aborted with a {@link ManagedRunStoppedError} when a stop is
 * honored.
 */
export function enterManagedWindowRun(
  id: string,
  stop: AbortController,
): ManagedWindowRun {
  const state: WindowRunState = {
    stop,
    stage: "waiting",
    stopRequested: false,
  };
  windowRuns.set(id, state);
  return {
    enterKeyExchange: () => {
      if (state.stopRequested) throw new ManagedRunStoppedError(id);
      state.stage = "exchanging";
    },
    release: () => {
      if (windowRuns.get(id) === state) windowRuns.delete(id);
    },
  };
}

/** Where this window's run of `id` stands, or `undefined` where this window
 * holds no run of it. */
export function managedWindowRunStage(
  id: string,
): ManagedWindowRunStage | undefined {
  return windowRuns.get(id)?.stage;
}

/**
 * Stop this window's run of `id` if it is still waiting for its partner.
 * Returns `"stopped"` where it was, the stage it stands at where it was not,
 * or `undefined` where this window holds no run of it. The run releases the
 * lock as it unwinds, so the operation that follows requests the lock queued
 * rather than `ifAvailable`, ahead of any later attempt.
 */
export function stopWaitingManagedWindowRun(
  id: string,
): "stopped" | "exchanging" | undefined {
  const state = windowRuns.get(id);
  if (state === undefined) return undefined;
  if (state.stage === "exchanging") return "exchanging";
  state.stopRequested = true;
  state.stop.abort(new ManagedRunStoppedError(id));
  return "stopped";
}

/** Cut this window's run of `id` at whatever stage it stands, as **Stop this
 * run** cuts one that is exchanging: the partner's run ends too. */
export function cutManagedWindowRun(id: string): void {
  windowRuns.get(id)?.stop.abort();
}
