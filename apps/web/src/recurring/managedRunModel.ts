import { withdrawRunWarning } from "@psi/runWarnings";

import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { ResolvedMatching } from "@alcove/linkage-terms/linkageTermsPolicy";
import type { RunOutputs } from "@psi/runOutputs";
import type { ServerRefusalWait } from "@psi/transport/serverRefusalRetry";

import type {
  ManagedRunFailure,
  ManagedRunSettingsStop,
} from "./managedRunLaunchModel";
import type { AttendedFolderWrite } from "./attendedFolderWriteModel";

/**
 * The state of one run a person started and the events that move it: whether it
 * is in progress, how it ended, and what the driver reported along the way. No
 * rendering and no I/O: the launcher (`./attendedRunLauncher.ts`) runs the
 * driver and reports each outcome here, and the window's store
 * (`./attendedRuns.ts`) holds the state for whichever page reads it.
 *
 * A finished run's outputs show while its results are still being written to the
 * working folder, and the run counts as in progress until that write ends, so the
 * unload prompt and the in-flight reading cover the whole run.
 */

/** The classified failure on screen, with the number of the run that produced it.
 * Each tier's copy is a shared constant, so two runs failing the same way yield the
 * same alert object; the run number is what tells one failure from another, and it
 * is what a confirmation the operator gave at a gate is granted for. */
export interface LiveManagedRunFailure {
  /** The classified failure the surface renders. */
  alert: ManagedRunFailure;
  /** What the run met, where the settings saved since decide the step. */
  settingsStop?: ManagedRunSettingsStop;
  /** Which of this window's runs produced it. */
  runNumber: number;
}

/** What a run that produced its outputs leaves on the completion surface. */
export interface ManagedRunCompletion {
  outputs: RunOutputs;
  finishedAt: Date;
  /** Why the store refused the run's success stamp, where it did. */
  unsavedReason: string | undefined;
  /** The copies of the run's files written into the working folder, absent where
   * the record holds no folder grant or the run left no file. */
  folderWrite: AttendedFolderWrite | undefined;
}

/** Where a run stands. `finishing` is a run whose outputs are on screen while its
 * folder write is still under way. */
export type ManagedRunPhase =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "finishing"; completion: ManagedRunCompletion }
  | { kind: "complete"; completion: ManagedRunCompletion }
  | { kind: "failed"; failure: LiveManagedRunFailure };

/** A run's whole state. */
export interface ManagedRunState {
  phase: ManagedRunPhase;
  /** The run's non-fatal warnings, in arrival order. Shown while the run goes on,
   * then beside its outputs or its failure. */
  warnings: ReadonlyArray<Displayable>;
  /** The run's lines that ask nothing of the operator, shown as information
   * wherever {@link warnings} are. */
  notices: ReadonlyArray<Displayable>;
  /** What the agreed `deduplicate` values resolved to, reported once the terms
   * are agreed on, so the running copy can state the pair. */
  matching: ResolvedMatching | undefined;
  /** Whether the partner was online with no connection to it open. Shown until
   * {@link partnerMet} ({@link managedRunConnectingToPartner}). */
  partnerReached: boolean;
  /** Whether the run has met the partner and started the data exchange. */
  partnerMet: boolean;
  /** Whether the exchange with the partner is over, so that only this side's own
   * closing steps are left and no stop is offered
   * ({@link managedRunStoppable}). */
  exchangeEnded: boolean;
  /** The wait before an SFTP run connects again to a server that refused it. */
  serverRefusalWait: ServerRefusalWait | undefined;
  /** Whether the save of the sign-in the run was given has ended, whichever
   * way, so that what this browser holds is to be read again. */
  signInSaveSettled: boolean;
  /** Why this browser did not save the sign-in the run was given and the
   * server accepted, until the exchange's page has shown it. */
  signInNotSaved: string | undefined;
}

/** No run. */
export const MANAGED_RUN_INITIAL: ManagedRunState = {
  phase: { kind: "idle" },
  warnings: [],
  notices: [],
  matching: undefined,
  partnerReached: false,
  partnerMet: false,
  exchangeEnded: false,
  serverRefusalWait: undefined,
  signInSaveSettled: false,
  signInNotSaved: undefined,
};

/** The events of a run, in the order a run reports them. */
export type ManagedRunAction =
  | { type: "run-started" }
  /** Escaped by `appendSanitizedRunWarning` at the `onWarning` call, the one
   * display boundary every driver `onWarning` slot folds through. */
  | { type: "warning-raised"; escapedWarning: Displayable }
  /** A raised warning or notice that no longer describes the run, as it was
   * composed. */
  | { type: "warning-withdrawn"; message: string }
  /** Escaped as a warning is, at the `onNotice` call. */
  | { type: "notice-raised"; escapedNotice: Displayable }
  | { type: "server-refusal-wait"; wait: ServerRefusalWait | undefined }
  | { type: "sign-in-save-settled"; notSaved: string | undefined }
  | { type: "sign-in-not-saved-shown" }
  | { type: "partner-reached" }
  | { type: "data-exchange-started" }
  | { type: "matching-resolved"; matching: ResolvedMatching }
  | { type: "exchange-ended" }
  | {
      type: "run-completed";
      outputs: RunOutputs;
      finishedAt: Date;
      unsavedReason: string | undefined;
    }
  | { type: "folder-write-started"; directoryName: string }
  | { type: "folder-write-finished"; write: Required<AttendedFolderWrite> }
  | { type: "folder-write-skipped" }
  | { type: "run-failed"; failure: LiveManagedRunFailure }
  | { type: "run-settled" }
  | { type: "failure-cleared" };

function withFolderWrite(
  state: ManagedRunState,
  folderWrite: AttendedFolderWrite | undefined,
): ManagedRunState {
  const { phase } = state;
  if (phase.kind !== "finishing" && phase.kind !== "complete") return state;
  return {
    ...state,
    phase: { ...phase, completion: { ...phase.completion, folderWrite } },
  };
}

/** An event that does not apply to the current phase returns `state` itself: a
 * failure once outputs are on screen, a folder-write event outside a completion,
 * a settle or a clear with nothing to end. */
export function managedRunReducer(
  state: ManagedRunState,
  action: ManagedRunAction,
): ManagedRunState {
  switch (action.type) {
    case "run-started":
      return { ...MANAGED_RUN_INITIAL, phase: { kind: "running" } };
    case "warning-raised":
      return { ...state, warnings: [...state.warnings, action.escapedWarning] };
    case "notice-raised":
      return { ...state, notices: [...state.notices, action.escapedNotice] };
    case "warning-withdrawn":
      return {
        ...state,
        warnings: withdrawRunWarning(state.warnings, action.message),
        notices: withdrawRunWarning(state.notices, action.message),
      };
    case "server-refusal-wait":
      return { ...state, serverRefusalWait: action.wait };
    case "sign-in-save-settled":
      return {
        ...state,
        signInSaveSettled: true,
        signInNotSaved: action.notSaved,
      };
    case "sign-in-not-saved-shown":
      return state.signInNotSaved === undefined
        ? state
        : { ...state, signInNotSaved: undefined };
    case "partner-reached":
      return state.partnerReached ? state : { ...state, partnerReached: true };
    case "data-exchange-started":
      return { ...state, partnerMet: true };
    case "matching-resolved":
      return { ...state, matching: action.matching };
    case "exchange-ended":
      return state.exchangeEnded
        ? state
        : { ...state, exchangeEnded: true, serverRefusalWait: undefined };
    case "run-completed":
      return {
        ...state,
        phase: {
          kind: "finishing",
          completion: {
            outputs: action.outputs,
            finishedAt: action.finishedAt,
            unsavedReason: action.unsavedReason,
            folderWrite: undefined,
          },
        },
      };
    case "folder-write-started":
      return withFolderWrite(state, { directoryName: action.directoryName });
    case "folder-write-finished":
      return withFolderWrite(state, action.write);
    case "folder-write-skipped":
      return withFolderWrite(state, undefined);
    case "run-failed":
      // Outputs on screen stay there: the completion surface renders no failure.
      if (managedRunCompletion(state) !== undefined) return state;
      return { ...state, phase: { kind: "failed", failure: action.failure } };
    case "run-settled":
      if (state.phase.kind === "running")
        return { ...state, phase: { kind: "idle" } };
      if (state.phase.kind === "finishing")
        return { ...state, phase: { ...state.phase, kind: "complete" } };
      return state;
    case "failure-cleared":
      return state.phase.kind === "failed"
        ? { ...state, phase: { kind: "idle" } }
        : state;
  }
}

/** Whether a run is in progress: connecting, exchanging, or writing its results
 * into the working folder. */
export function managedRunInProgress(state: ManagedRunState): boolean {
  return state.phase.kind === "running" || state.phase.kind === "finishing";
}

/** Whether a stop still ends something of the run: until its exchange with the
 * partner is over. */
export function managedRunStoppable(state: ManagedRunState): boolean {
  return state.phase.kind === "running" && !state.exchangeEnded;
}

/** Whether the run has reported nothing of the partner yet and is not waiting to
 * connect to the server again. The key exchange is not reported, so this stays
 * true during it. */
export function managedRunAwaitingPartner(state: ManagedRunState): boolean {
  return (
    state.phase.kind === "running" &&
    !state.partnerReached &&
    !state.partnerMet &&
    !state.exchangeEnded &&
    state.serverRefusalWait === undefined
  );
}

/** Whether the run has reached the partner and is still connecting to it. */
export function managedRunConnectingToPartner(state: ManagedRunState): boolean {
  return (
    state.phase.kind === "running" && state.partnerReached && !state.partnerMet
  );
}

/** The finished run's completion, from the moment its outputs arrive. */
export function managedRunCompletion(
  state: ManagedRunState,
): ManagedRunCompletion | undefined {
  return state.phase.kind === "finishing" || state.phase.kind === "complete"
    ? state.phase.completion
    : undefined;
}

/** The failure the run left on screen, until a recovery clears it. */
export function managedRunLiveFailure(
  state: ManagedRunState,
): LiveManagedRunFailure | undefined {
  return state.phase.kind === "failed" ? state.phase.failure : undefined;
}
