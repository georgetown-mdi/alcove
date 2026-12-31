import { withdrawRunWarning } from "@psi/runWarnings";

import {
  MANAGED_EXPORTS_INITIAL,
  managedExportsReducer,
} from "./managedRunExportModel";
import {
  MANAGED_LOAD_INITIAL,
  managedLoadReducer,
} from "./managedRunLoadModel";
import {
  MANAGED_RECOVERY_INITIAL,
  managedRecoveryReducer,
} from "./managedRunRecoveryModel";
import {
  MANAGED_STORE_READS_INITIAL,
  managedStoreReadsReducer,
} from "./managedSurfaceReadsModel";

import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { MatchingKeyUnavailableReason } from "@alcove/linkage-terms/matchingKeyAvailability";
import type { ResolvedMatching } from "@alcove/linkage-terms/linkageTermsPolicy";
import type { TermsChange } from "@alcove/exchange/protocolSetup";

import type { ManagedInputSource } from "@psi/managed/managedInputHandle";
import type { RunOutputs } from "@psi/runOutputs";

import type {
  ManagedExportAction,
  ManagedExportsState,
} from "./managedRunExportModel";
import type {
  ManagedLoadAction,
  ManagedLoadState,
} from "./managedRunLoadModel";
import type {
  ManagedRecoveryAction,
  ManagedRecoveryState,
} from "./managedRunRecoveryModel";
import type {
  ManagedRunFailure,
  ManagedRunSettingsStop,
} from "./managedRunLaunchModel";
import type {
  ManagedStoreReadAction,
  ManagedStoreReads,
} from "./managedSurfaceReadsModel";
import type { AttendedFolderWrite } from "./attendedFolderWriteModel";
import type { ManagedBackupMarker } from "@psi/managed/managedBackupState";
import type { ManagedReinvite } from "@psi/managed/managedReinvite";
import type { ManagedTermsWeighed } from "@psi/managed/managedTermsDecision";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

/**
 * The attended re-run's state on the managed run surface and the events that move
 * it: whether a run is in progress, how the last one ended, and what the driver
 * reported along the way. No rendering and no I/O -- the surface runs the driver
 * and reports each outcome here as an action.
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
  /** Which of this visit's runs produced it, counting from one. */
  runNumber: number;
}

/** A terms change the partner proposed mid-run, asked in a dialog while the
 * partner's run waits at the terms exchange. `answer` resolves the driver's
 * question; the surface's abort answers no. */
export interface ManagedTermsChangeQuestion {
  change: TermsChange;
  /** What accepting them does, where the run stops for the change. */
  weighed: ManagedTermsWeighed | undefined;
  /** Whether the change is stored for this page, where the run only stops. */
  kept: boolean;
  /** Why accepting turns off the matched-key column, absent where it does
   * not. */
  matchingKeyTurnedOff: MatchingKeyUnavailableReason | undefined;
  answer: (accept: boolean) => void;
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

/** Where this visit's attended runs stand. `finishing` is a run whose outputs are
 * on screen while its folder write is still under way. */
export type ManagedRunPhase =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "finishing"; completion: ManagedRunCompletion }
  | { kind: "complete"; completion: ManagedRunCompletion }
  | { kind: "failed"; failure: LiveManagedRunFailure };

/** The attended run's whole state on the surface. */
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
  termsChangeQuestion: ManagedTermsChangeQuestion | undefined;
}

/** No run this visit. */
export const MANAGED_RUN_INITIAL: ManagedRunState = {
  phase: { kind: "idle" },
  warnings: [],
  notices: [],
  matching: undefined,
  partnerReached: false,
  partnerMet: false,
  termsChangeQuestion: undefined,
};

/** The events of an attended run, in the order a run reports them. */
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
  | { type: "partner-reached" }
  | { type: "data-exchange-started" }
  | { type: "matching-resolved"; matching: ResolvedMatching }
  | { type: "terms-change-asked"; question: ManagedTermsChangeQuestion }
  | { type: "terms-change-answered" }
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
      return {
        ...state,
        phase: { kind: "running" },
        warnings: [],
        notices: [],
        matching: undefined,
        partnerReached: false,
        partnerMet: false,
      };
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
    case "partner-reached":
      return state.partnerReached ? state : { ...state, partnerReached: true };
    case "data-exchange-started":
      return { ...state, partnerMet: true };
    case "matching-resolved":
      return { ...state, matching: action.matching };
    case "terms-change-asked":
      return { ...state, termsChangeQuestion: action.question };
    case "terms-change-answered":
      return { ...state, termsChangeQuestion: undefined };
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

/** The answer to the partner's proposed terms change. A failure includes the
 * text the panel shows. */
export type ManagedTermsProposalRequest =
  { kind: "idle" } | { kind: "busy" } | { kind: "failed"; failure: string };

/** The terms proposal's events. Settling it also clears the run failure and reads
 * the record again; the composed surface reducer routes it to all three. */
export type ManagedTermsProposalAction =
  | { type: "terms-proposal-started" }
  | { type: "terms-proposal-failed"; failure: string }
  | { type: "terms-proposal-settled" };

/** The surface's state: the record load, the attended run, the failure recovery,
 * the store reads beside the record, the backup exports, and the answer to
 * a terms proposal. */
export interface ManagedRunSurfaceState {
  load: ManagedLoadState;
  run: ManagedRunState;
  recovery: ManagedRecoveryState;
  reads: ManagedStoreReads;
  exports: ManagedExportsState;
  termsProposal: ManagedTermsProposalRequest;
}

/** Every read under way, and nothing else under way this visit. */
export const MANAGED_RUN_SURFACE_INITIAL: ManagedRunSurfaceState = {
  load: MANAGED_LOAD_INITIAL,
  run: MANAGED_RUN_INITIAL,
  recovery: MANAGED_RECOVERY_INITIAL,
  reads: MANAGED_STORE_READS_INITIAL,
  exports: MANAGED_EXPORTS_INITIAL,
  termsProposal: { kind: "idle" },
};

/** A recovery write that returns the record it wrote, adopted with its outcome. */
export type ManagedRecordWriteAction =
  | { type: "standing-cleared"; record: RunnableManagedExchangeRecord }
  | {
      type: "reinvite-composed";
      reinvite: ManagedReinvite;
      record: RunnableManagedExchangeRecord;
    };

/** An export that marked the record backed up, the marker landing on the loaded
 * record with the export's outcome. */
export type ManagedBackupExportAction = {
  type: "backup-exported";
  marker: ManagedBackupMarker;
};

/** Every event the surface reports. */
export type ManagedRunSurfaceAction =
  | ManagedRunAction
  | Exclude<ManagedRecoveryAction, { type: ManagedRecordWriteAction["type"] }>
  | ManagedRecordWriteAction
  | ManagedLoadAction
  | ManagedStoreReadAction
  | Exclude<ManagedExportAction, { type: ManagedBackupExportAction["type"] }>
  | ManagedBackupExportAction
  | ManagedTermsProposalAction;

function withRun(
  state: ManagedRunSurfaceState,
  run: ManagedRunState,
): ManagedRunSurfaceState {
  return run === state.run ? state : { ...state, run };
}

function withLoad(
  state: ManagedRunSurfaceState,
  load: ManagedLoadState,
): ManagedRunSurfaceState {
  return load === state.load ? state : { ...state, load };
}

function withExports(
  state: ManagedRunSurfaceState,
  exports: ManagedExportsState,
): ManagedRunSurfaceState {
  return exports === state.exports ? state : { ...state, exports };
}

function withReads(
  state: ManagedRunSurfaceState,
  reads: ManagedStoreReads,
): ManagedRunSurfaceState {
  return reads === state.reads ? state : { ...state, reads };
}

function adopted(
  load: ManagedLoadState,
  record: RunnableManagedExchangeRecord,
): ManagedLoadState {
  return managedLoadReducer(load, { type: "record-adopted", record });
}

/** The surface's reducer. A run start moves both the run and the recovery; a
 * composed re-invite adopts the rotated record and replaces the failure it
 * recovers from; a standing clear adopts the record it wrote; an export that
 * marked the record backed up
 * lands the marker with its outcome; a settled terms proposal clears the failure
 * and reads the record again. */
export function managedRunSurfaceReducer(
  state: ManagedRunSurfaceState,
  action: ManagedRunSurfaceAction,
): ManagedRunSurfaceState {
  switch (action.type) {
    case "run-started":
      return {
        ...state,
        run: managedRunReducer(state.run, action),
        recovery: managedRecoveryReducer(state.recovery, action),
      };
    case "reinvite-composed":
      return {
        ...state,
        load: adopted(state.load, action.record),
        run: managedRunReducer(state.run, { type: "failure-cleared" }),
        recovery: managedRecoveryReducer(state.recovery, action),
      };
    case "standing-cleared":
      return {
        ...state,
        load: adopted(state.load, action.record),
        recovery: managedRecoveryReducer(state.recovery, action),
      };
    case "warning-raised":
    case "warning-withdrawn":
    case "notice-raised":
    case "partner-reached":
    case "data-exchange-started":
    case "matching-resolved":
    case "terms-change-asked":
    case "terms-change-answered":
    case "run-completed":
    case "folder-write-started":
    case "folder-write-finished":
    case "folder-write-skipped":
    case "run-failed":
    case "run-settled":
    case "failure-cleared":
      return withRun(state, managedRunReducer(state.run, action));
    case "backup-exported":
      return {
        ...state,
        load: managedLoadReducer(state.load, {
          type: "backup-marked",
          marker: action.marker,
        }),
        exports: managedExportsReducer(state.exports, action),
      };
    case "terms-proposal-settled":
      return {
        ...state,
        load: managedLoadReducer(state.load, {
          type: "record-read-requested",
        }),
        run: managedRunReducer(state.run, { type: "failure-cleared" }),
        termsProposal: { kind: "idle" },
      };
    case "terms-proposal-started":
      return { ...state, termsProposal: { kind: "busy" } };
    case "terms-proposal-failed":
      return {
        ...state,
        termsProposal: { kind: "failed", failure: action.failure },
      };
    case "export-started":
    case "export-finished":
    case "export-failed":
      return withExports(state, managedExportsReducer(state.exports, action));
    case "accounting-read":
    case "unfiled-disclosures-read":
    case "parked-results-read":
    case "unrecorded-run-flagged":
    case "accounting-read-requested":
    case "parked-results-read-requested":
      return withReads(state, managedStoreReadsReducer(state.reads, action));
    // A run in progress here holds the record it was launched with.
    case "record-refreshed":
      return managedRunInProgress(state.run)
        ? state
        : withLoad(state, managedLoadReducer(state.load, action));
    case "record-read":
    case "record-read-failed":
    case "record-read-requested":
    case "record-refresh-started":
    case "record-adopted":
    case "configuration-edited":
    case "local-state-reloaded":
    case "backup-marked":
      return withLoad(state, managedLoadReducer(state.load, action));
    default:
      return {
        ...state,
        recovery: managedRecoveryReducer(state.recovery, action),
      };
  }
}

/** Whether a run is in progress: connecting, exchanging, or writing its results
 * into the working folder. */
export function managedRunInProgress(state: ManagedRunState): boolean {
  return state.phase.kind === "running" || state.phase.kind === "finishing";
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

/** The failure the last run left on screen, until a run starts or a recovery
 * clears it. */
export function managedRunLiveFailure(
  state: ManagedRunState,
): LiveManagedRunFailure | undefined {
  return state.phase.kind === "failed" ? state.phase.failure : undefined;
}

/** What {@link managedRunInputSource} chooses from. */
export interface ManagedRunInputChoices {
  recordLoaded: boolean;
  /** The record's working folder where this browser can use it, else undefined. */
  usableFolder: FileSystemDirectoryHandle | undefined;
  folderGrantable: boolean;
  chosenFile: File | undefined;
}

/**
 * Where the next run reads its input: the record's usable working folder, or the
 * operator's chosen file on a browser that cannot grant a folder. `undefined` --
 * and the Run control disabled -- while neither is available.
 */
export function managedRunInputSource(
  choices: ManagedRunInputChoices,
): ManagedInputSource | undefined {
  if (!choices.recordLoaded) return undefined;
  if (choices.usableFolder !== undefined)
    return {
      kind: "folder",
      directory: choices.usableFolder,
      attendance: "attended",
    };
  if (!choices.folderGrantable && choices.chosenFile !== undefined)
    return { kind: "file", file: choices.chosenFile };
  return undefined;
}

/** Which of the surface's views the main column shows: the load's own page short
 * of a runnable record, else one of the runnable record's views. */
export type ManagedSurfaceView =
  Exclude<ManagedLoadState["kind"], "runnable"> | "complete" | "run";

/** What {@link managedSurfaceView} chooses from. */
export type ManagedSurfaceViewInputs = Pick<
  ManagedRunSurfaceState,
  "load" | "run"
>;

/** The view the main column shows, the first that applies in this order: the
 * load's own page short of a runnable record, a finished run, then the run
 * controls. */
export function managedSurfaceView(
  inputs: ManagedSurfaceViewInputs,
): ManagedSurfaceView {
  if (inputs.load.kind !== "runnable") return inputs.load.kind;
  if (managedRunCompletion(inputs.run) !== undefined) return "complete";
  return "run";
}
