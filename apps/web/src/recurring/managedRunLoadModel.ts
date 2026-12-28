import { runnableManagedExchange } from "@psi/managed/managedExchangeRecord";

import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type { ManagedBackupMarker } from "@psi/managed/managedBackupState";
import type { ManagedLocalState } from "@psi/managed/managedLocalState";

/**
 * The managed run surface's record load. A load failure stays on screen; a read
 * landing under it replaces it only with another failure.
 */

/** A record this browser can run, with what the load read beside it. */
export interface ManagedRunnableLoad {
  kind: "runnable";
  record: RunnableManagedExchangeRecord;
  /** The local sibling state as the load read it: the import marker is what tells
   * a restored copy's stale secret from a handshake nothing on this device
   * explains. */
  localState: ManagedLocalState | undefined;
  backupMarker: ManagedBackupMarker | undefined;
}

/** A record holding no secret: a configuration imported from the command line,
 * which edits and exports here and runs there. It is not a runnable record, so no
 * run control can be reached with it. */
export interface ManagedConfigurationLoad {
  kind: "configuration";
  configuration: ManagedExchangeRecord;
}

/** A load the surface shows a record from. */
export type ManagedLoadedRecord =
  ManagedRunnableLoad | ManagedConfigurationLoad;

/**
 * A load the surface cannot run from, each with its own page: `missing` (the store
 * holds no record -- deleted or cleared) and `unloadable` (the read rejects: a stored
 * record this app version can no longer load, whose recovery is re-invite -- see
 * docs/spec/MANAGED_EXCHANGE_RECORD.md, "Versioning").
 */
export type ManagedLoadFailure = { kind: "missing" } | { kind: "unloadable" };

/** Which of the page's refreshes may still land. Refreshes are numbered from 1 in
 * the order they start. */
export interface ManagedRefreshOrder {
  /** The latest refresh started. */
  started: number;
  /** The latest refresh that can no longer land: it has landed, or a later one
   * has, or the page took a change after it started. */
  settled: number;
  /** Whether a refresh has landed since the surface last asked for a read, which
   * makes what that read finds the older. */
  landed: boolean;
}

/** The record load's whole state. `reads` counts the reads asked for; the surface
 * reads the store again each time it moves. `refresh` is absent until the first
 * refresh starts. */
export type ManagedLoadState = {
  reads: number;
  refresh?: ManagedRefreshOrder;
} & ({ kind: "loading" } | ManagedLoadedRecord | ManagedLoadFailure);

/** The first read under way. */
export const MANAGED_LOAD_INITIAL: ManagedLoadState = {
  kind: "loading",
  reads: 0,
};

/** The record load's events. */
export type ManagedLoadAction =
  | {
      type: "record-read";
      record: ManagedExchangeRecord | undefined;
      localState: ManagedLocalState | undefined;
    }
  | { type: "record-read-failed" }
  /** Read the store again, keeping what is on screen until the read answers. */
  | { type: "record-read-requested" }
  /** A store write returned the record it wrote, holding the secret it read. */
  | { type: "record-adopted"; record: RunnableManagedExchangeRecord }
  /** A refresh is about to read the store. */
  | { type: "record-refresh-started"; refresh: number }
  /** What that refresh read, dropped where a later one has landed or the page
   * has taken a change since it started. */
  | {
      type: "record-refreshed";
      refresh: number;
      record: RunnableManagedExchangeRecord;
      localState: ManagedLocalState | undefined;
    }
  | { type: "configuration-edited"; configuration: ManagedExchangeRecord }
  /** A failed run's reload of the local sibling state. */
  | { type: "local-state-reloaded"; localState: ManagedLocalState | undefined }
  | { type: "backup-marked"; marker: ManagedBackupMarker };

/** What one read of the store found, before it lands on the state. */
export type ManagedRecordRead = ManagedLoadedRecord | { kind: "missing" };

/** Classify a read of the record and its local sibling state: the record's shape
 * decides between a runnable record and a configuration. */
export function classifyManagedRecordRead(
  record: ManagedExchangeRecord | undefined,
  localState: ManagedLocalState | undefined,
): ManagedRecordRead {
  if (record === undefined) return { kind: "missing" };
  if (!runnableManagedExchange(record))
    return { kind: "configuration", configuration: record };
  return {
    kind: "runnable",
    record,
    localState,
    backupMarker: localState?.backup,
  };
}

/** Whether the load ended on a page the surface cannot run from. */
export function managedLoadFailed(
  state: ManagedLoadState,
): state is ManagedLoadState & ManagedLoadFailure {
  return state.kind === "missing" || state.kind === "unloadable";
}

function readLanded(
  state: ManagedLoadState,
  read: ManagedRecordRead | { kind: "unloadable" },
): ManagedLoadState {
  if (state.refresh?.landed === true) return state;
  const { reads, refresh } = state;
  const counts = { reads, ...(refresh !== undefined ? { refresh } : {}) };
  if (read.kind === "runnable" || read.kind === "configuration") {
    // A configuration keeps its own surface over a later runnable read.
    if (
      managedLoadFailed(state) ||
      (state.kind === "configuration" && read.kind === "runnable")
    )
      return state;
    return { ...read, ...counts };
  }
  return { kind: read.kind, ...counts };
}

/** Rule out every refresh already started: what they read is older than the
 * change the page takes here. */
function overtakeRefreshes<TState extends ManagedLoadState>(
  state: TState,
): TState {
  const { refresh } = state;
  return refresh === undefined || refresh.settled === refresh.started
    ? state
    : { ...state, refresh: { ...refresh, settled: refresh.started } };
}

function refreshLanded(
  state: ManagedLoadState,
  action: Extract<ManagedLoadAction, { type: "record-refreshed" }>,
): ManagedLoadState {
  if (action.refresh <= (state.refresh?.settled ?? 0)) return state;
  if (state.kind !== "runnable" && state.kind !== "loading") return state;
  return {
    kind: "runnable",
    reads: state.reads,
    refresh: {
      started: Math.max(action.refresh, state.refresh?.started ?? 0),
      settled: action.refresh,
      landed: true,
    },
    // The record on screen is kept where the store holds the same one: what
    // a control made from it stands only while it does.
    record:
      state.kind === "runnable" && sameRecord(state.record, action.record)
        ? state.record
        : action.record,
    localState: action.localState,
    backupMarker: action.localState?.backup,
  };
}

/** Whether two readings of the record hold the same values. A folder handle
 * has no value to compare but its name. */
function sameRecord(
  left: ManagedExchangeRecord,
  right: ManagedExchangeRecord,
): boolean {
  return (
    JSON.stringify(left) === JSON.stringify(right) &&
    left.workingDirectoryHandle?.name === right.workingDirectoryHandle?.name
  );
}

/** The record load's reducer. */
export function managedLoadReducer(
  state: ManagedLoadState,
  action: ManagedLoadAction,
): ManagedLoadState {
  switch (action.type) {
    case "record-read":
      return readLanded(
        state,
        classifyManagedRecordRead(action.record, action.localState),
      );
    case "record-read-failed":
      return readLanded(state, { kind: "unloadable" });
    case "record-read-requested": {
      const { refresh, ...rest } = overtakeRefreshes(state);
      return {
        ...rest,
        reads: state.reads + 1,
        ...(refresh !== undefined
          ? { refresh: { ...refresh, landed: false } }
          : {}),
      };
    }
    // A write that lands after the record left the runnable state has no record
    // on screen to update.
    case "record-adopted":
      return state.kind === "runnable"
        ? { ...overtakeRefreshes(state), record: action.record }
        : state;
    case "record-refresh-started":
      return {
        ...state,
        refresh: {
          settled: 0,
          landed: false,
          ...state.refresh,
          started: action.refresh,
        },
      };
    case "record-refreshed":
      return refreshLanded(state, action);
    case "configuration-edited":
      return state.kind === "configuration"
        ? { ...state, configuration: action.configuration }
        : state;
    case "local-state-reloaded":
      return state.kind === "runnable"
        ? { ...overtakeRefreshes(state), localState: action.localState }
        : state;
    case "backup-marked":
      return state.kind === "runnable"
        ? { ...overtakeRefreshes(state), backupMarker: action.marker }
        : state;
  }
}
