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
import { managedRunCompletion } from "./managedRunModel";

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
  ManagedStoreReadAction,
  ManagedStoreReads,
} from "./managedSurfaceReadsModel";
import type { ManagedBackupMarker } from "@psi/managed/managedBackupState";
import type { ManagedInputSource } from "@psi/managed/managedInputHandle";
import type { ManagedReinvite } from "@psi/managed/managedReinvite";
import type { ManagedRunState } from "./managedRunModel";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

/** The answer to the partner's proposed terms change. A failure includes the
 * text the panel shows. */
export type ManagedTermsProposalRequest =
  { kind: "idle" } | { kind: "busy" } | { kind: "failed"; failure: string };

/** The terms proposal's events. Settling it also reads the record again; the
 * composed surface reducer routes it to both. */
export type ManagedTermsProposalAction =
  | { type: "terms-proposal-started" }
  | { type: "terms-proposal-failed"; failure: string }
  | { type: "terms-proposal-settled" };

/** The surface's own state, which goes with the page: the record load, the
 * failure recovery, the store reads beside the record, the backup exports, and
 * the answer to a terms proposal. The run is the window's
 * (`./attendedRuns.ts`). */
export interface ManagedRunSurfaceState {
  load: ManagedLoadState;
  recovery: ManagedRecoveryState;
  reads: ManagedStoreReads;
  exports: ManagedExportsState;
  termsProposal: ManagedTermsProposalRequest;
}

/** Every read under way, and nothing else under way this visit. */
export const MANAGED_RUN_SURFACE_INITIAL: ManagedRunSurfaceState = {
  load: MANAGED_LOAD_INITIAL,
  recovery: MANAGED_RECOVERY_INITIAL,
  reads: MANAGED_STORE_READS_INITIAL,
  exports: MANAGED_EXPORTS_INITIAL,
  termsProposal: { kind: "idle" },
};

/** A recovery write that returns the record it wrote, adopted with its outcome. */
export type ManagedRecordWriteAction =
  | {
      type: "standing-cleared";
      since: string;
      record: RunnableManagedExchangeRecord;
    }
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
  | Exclude<ManagedRecoveryAction, { type: ManagedRecordWriteAction["type"] }>
  | ManagedRecordWriteAction
  | ManagedLoadAction
  | ManagedStoreReadAction
  | Exclude<ManagedExportAction, { type: ManagedBackupExportAction["type"] }>
  | ManagedBackupExportAction
  | ManagedTermsProposalAction;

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

/** The surface's reducer. A composed re-invite adopts the rotated record; a
 * standing clear adopts the record it wrote; an export that marked the record
 * backed up lands the marker with its outcome; a settled terms proposal reads
 * the record again. */
export function managedRunSurfaceReducer(
  state: ManagedRunSurfaceState,
  action: ManagedRunSurfaceAction,
): ManagedRunSurfaceState {
  switch (action.type) {
    case "reinvite-composed":
      return {
        ...state,
        load: adopted(state.load, action.record),
        recovery: managedRecoveryReducer(state.recovery, action),
      };
    case "standing-cleared":
      return {
        ...state,
        load: adopted(state.load, action.record),
        recovery: managedRecoveryReducer(state.recovery, action),
      };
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
    case "record-read":
    case "record-read-failed":
    case "record-read-requested":
    case "record-refresh-started":
    case "record-refreshed":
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
export interface ManagedSurfaceViewInputs {
  load: ManagedLoadState;
  run: ManagedRunState;
}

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
