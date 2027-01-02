/**
 * The runs of saved exchanges a person started in this window: where each
 * stands, and the files of theirs that the working folder did not take. A
 * module store rather than page state, so both outlive the exchange's page: the
 * launcher (`./attendedRunLauncher.ts`) writes it, and pages read it with
 * `useSyncExternalStore` ({@link attendedRun}, {@link heldRuns},
 * {@link attendedRunsUnderWay}) and ask for a stop ({@link stopAttendedRun}). It
 * is memory alone. Closing or reloading the window drops it, so the browser asks
 * first while a run is under way or a file would be lost.
 *
 * Nothing of a file reaches browser storage. What is stored is a note that
 * names the files not downloaded, for a visit after the window is gone
 * (docs/spec/MANAGED_EXCHANGE_RUNS.md, "An attended run holds its files in its
 * window").
 */

import { getLogger } from "@alcove/untrusted-text/logger";

import {
  dropRunFilesNote,
  recordRunFilesNotWritten,
} from "@psi/parkedResultsStore";
import { armLeavePagePrompt } from "@utils/leavePagePrompt";
import { holdAppShellUpdateHere } from "@utils/appShellUpdateHold";

import {
  ManagedRunStoppedError,
  cutManagedWindowRun,
  managedWindowRunStartedWith,
  stopWaitingManagedWindowRun,
} from "@psi/managed/managedWindowRuns";

import {
  MANAGED_RUN_INITIAL,
  managedRunInProgress,
  managedRunReducer,
  managedRunStoppable,
} from "./managedRunModel";
import { runFilesNote } from "./attendedFolderWriteModel";

import type { ManagedRunAction, ManagedRunState } from "./managedRunModel";
import type {
  ParkedResultsFallback,
  RunFileKind,
  RunFilesNotDownloaded,
} from "@psi/parkedResults";
import type { ManagedLoadAction } from "./managedRunLoadModel";

const log = getLogger("attendedRuns");

/** One file of a run as its window holds it. The store owns `url`, and revokes
 * it when it lets the file go. */
export interface RunFile {
  kind: RunFileKind;
  fileName: string;
  url: string;
}

/** A file the window offers, and whether it was downloaded. */
export interface HeldRunFile extends RunFile {
  downloaded: boolean;
}

/** One run's files that have no place but this window. */
export interface HeldRun {
  /** Tells this run from every other run of the window. */
  key: number;
  /** The instant the run's files are stamped with. */
  runAt: string;
  /** Whether the run stopped after it sent, rather than completing. */
  stopped: boolean;
  /** Why the working folder did not take them, where one was held. */
  fallback: ParkedResultsFallback | undefined;
  files: ReadonlyArray<HeldRunFile>;
}

/** What a run hands the store once its files exist. */
export interface RunFilesToHold {
  runAt: string;
  stopped: boolean;
  files: ReadonlyArray<RunFile>;
  /** The files about to be offered to the working folder, each of which
   * {@link AttendedRun.folderTook} or {@link AttendedRun.folderRefused} then
   * answers. */
  toFolder: ReadonlyArray<RunFileKind>;
  /** Whether the completion screen shows every file, so that one the folder took
   * stays available until {@link leaveAttendedRun}. */
  onScreen: boolean;
}

/** The latest run of an exchange, as its page shows it. */
export interface ShownAttendedRun {
  /** {@link HeldRun.key} of the same run. */
  key: number;
  state: ManagedRunState;
}

/** What a run read or wrote of the exchange's record, for a page that is open. */
export type AttendedRunRecordRead = Extract<
  ManagedLoadAction,
  { type: "record-adopted" | "local-state-reloaded" | "record-read-requested" }
>;

/** A run's handle on the store, from its start to its end. */
export interface AttendedRun {
  key: number;
  /** Aborted by a stop, and by the exchange's removal while the run has not met
   * the partner. */
  signal: AbortSignal;
  /** Aborted once no question of the run's is to be asked: its exchange with the
   * partner is over, it was stopped, or the exchange was removed. */
  questionsWithdrawn: AbortSignal;
  /** Move the run's state. Nothing moves once the exchange was removed. */
  dispatch: (action: ManagedRunAction) => void;
  /** Hand the exchange's page, where one is open, what the run read of the
   * record. A page opened later reads the store itself. */
  recordRead: (read: AttendedRunRecordRead) => void;
  /** The exchange with the partner is over, completed or not. */
  exchangeEnded: () => void;
  hold: (held: RunFilesToHold) => void;
  folderTook: (kinds: ReadonlyArray<RunFileKind>) => void;
  folderRefused: (
    kinds: ReadonlyArray<RunFileKind>,
    fallback: ParkedResultsFallback | undefined,
  ) => void;
  /** The run is over, its folder writes included: a file the folder has not
   * answered for is in this window alone. */
  end: () => void;
}

/** Where a file is: offered to the folder, in it, or in this window alone. */
type FilePlace = "writing" | "folder" | "window";

interface StoredFile extends HeldRunFile {
  place: FilePlace;
}

interface StoredRun {
  readonly id: string;
  readonly key: number;
  readonly stop: AbortController;
  readonly questions: AbortController;
  /** Replaced, never changed in place, so that a page sees each change. */
  shown: ShownAttendedRun;
  runAt: string;
  stopped: boolean;
  fallback: ParkedResultsFallback | undefined;
  files: ReadonlyArray<StoredFile>;
  onScreen: boolean;
  underWay: boolean;
  /** Set once the exchange was removed: the run holds and notes nothing
   * afterwards. */
  dropped: boolean;
  /** The files the stored note names, as last written. */
  noted: string;
}

const runs = new Set<StoredRun>();
/** The run of each exchange its page shows: the latest, until the page has shown
 * how it ended and was left. */
const shownRuns = new Map<string, StoredRun>();
const listeners = new Set<() => void>();
const recordListeners = new Map<
  string,
  Set<(read: AttendedRunRecordRead) => void>
>();
const NO_RUNS: ReadonlyArray<HeldRun> = [];
let snapshots = new Map<string, ReadonlyArray<HeldRun>>();
let underWayIds: ReadonlyArray<string> = [];
let nextKey = 1;

/** The note writes and clears of each exchange, one after another, so that a
 * note asked for before a clear is not stored after it. */
const noteWrites = new Map<string, Promise<void>>();

let disarmRunPrompt: (() => void) | undefined;
let disarmFilesPrompt: (() => void) | undefined;
let releaseOutcomeHold: (() => void) | undefined;

function runsOf(id: string): Array<StoredRun> {
  return [...runs].filter((run) => run.id === id);
}

function missingFiles(run: StoredRun): ReadonlyArray<StoredFile> {
  return run.files.filter((file) => file.place === "window");
}

function heldRun(run: StoredRun): HeldRun {
  const { key, runAt, stopped, fallback } = run;
  return {
    key,
    runAt,
    stopped,
    fallback,
    files: missingFiles(run).map(({ kind, fileName, url, downloaded }) => ({
      kind,
      fileName,
      url,
      downloaded,
    })),
  };
}

function syncPrompts(): void {
  const underWay = [...runs].some((run) => run.underWay);
  if (underWay) disarmRunPrompt ??= armLeavePagePrompt("run");
  else {
    disarmRunPrompt?.();
    disarmRunPrompt = undefined;
  }
  const losing = [...runs].some((run) =>
    missingFiles(run).some((file) => !file.downloaded),
  );
  if (losing) disarmFilesPrompt ??= armLeavePagePrompt("results");
  else {
    disarmFilesPrompt?.();
    disarmFilesPrompt = undefined;
  }
  // How a run ended is nowhere but here until its page has shown it.
  const ended = [...shownRuns.values()].some(
    ({ shown }) =>
      shown.state.phase.kind !== "idle" && shown.state.phase.kind !== "running",
  );
  if (ended) releaseOutcomeHold ??= holdAppShellUpdateHere("results");
  else {
    releaseOutcomeHold?.();
    releaseOutcomeHold = undefined;
  }
}

function changed(id: string): void {
  const held = runsOf(id)
    .filter((run) => !run.onScreen)
    .map(heldRun)
    .filter((run) => run.files.length > 0);
  const next = new Map(snapshots);
  if (held.length > 0) next.set(id, held);
  else next.delete(id);
  snapshots = next;
  const underWay = [...runs]
    .filter((run) => run.underWay && !run.dropped)
    .map((run) => run.id);
  if (underWay.join() !== underWayIds.join()) underWayIds = underWay;
  syncPrompts();
  for (const listener of listeners) listener();
}

function inTurn(id: string, step: () => Promise<void>): Promise<void> {
  const turn = (noteWrites.get(id) ?? Promise.resolve()).then(step);
  noteWrites.set(
    id,
    turn.catch(() => undefined),
  );
  return turn;
}

function noteOf(run: StoredRun): RunFilesNotDownloaded | undefined {
  return runFilesNote({
    runAt: run.runAt,
    stopped: run.stopped,
    fallback: run.fallback,
    missing: missingFiles(run)
      .filter((file) => !file.downloaded)
      .map((file) => file.kind),
  });
}

/** Store the run's note as its files stand when the write is made. */
function syncNote(run: StoredRun): void {
  void inTurn(run.id, async () => {
    if (run.dropped) return;
    const note = noteOf(run);
    const named = note?.files.join() ?? "";
    if (named === run.noted) return;
    if (note === undefined) await dropRunFilesNote(run.id, run.runAt);
    else await recordRunFilesNotWritten(run.id, note);
    run.noted = named;
  }).catch((error: unknown) => {
    log.error(
      `managed exchange ${run.id}: this browser would not store the note of ` +
        `the run's files that are not downloaded:`,
      error,
    );
  });
}

/** Keep `files` of the run's, and let go of the rest and their URLs. */
function keepFiles(run: StoredRun, files: ReadonlyArray<StoredFile>): void {
  const kept = new Set(files.map((file) => file.url));
  for (const { url } of run.files)
    if (!kept.has(url)) window.URL.revokeObjectURL(url);
  run.files = files;
  if (files.length === 0 && !run.underWay) runs.delete(run);
}

/** What the run still needs to hold: every file while a page shows them all,
 * and otherwise none the folder took. */
function trimmed(
  run: StoredRun,
  files: ReadonlyArray<StoredFile>,
): ReadonlyArray<StoredFile> {
  return run.onScreen ? files : files.filter((file) => file.place !== "folder");
}

function updateFiles(
  run: StoredRun,
  kinds: ReadonlyArray<RunFileKind>,
  change: Partial<Pick<StoredFile, "place" | "downloaded">>,
): void {
  if (run.dropped) return;
  keepFiles(
    run,
    trimmed(
      run,
      run.files.map((file) =>
        kinds.includes(file.kind) ? { ...file, ...change } : file,
      ),
    ),
  );
  syncNote(run);
  changed(run.id);
}

function drop(run: StoredRun): void {
  run.dropped = true;
  run.questions.abort();
  if (shownRuns.get(run.id) === run) shownRuns.delete(run.id);
  keepFiles(run, []);
}

function dispatch(run: StoredRun, action: ManagedRunAction): void {
  if (run.dropped) return;
  const state = managedRunReducer(run.shown.state, action);
  if (state === run.shown.state) return;
  run.shown = { key: run.key, state };
  changed(run.id);
}

/** Start a run of the exchange `id`, which its page then shows: the browser asks
 * before the window closes until {@link AttendedRun.end}. */
export function beginAttendedRun(id: string): AttendedRun {
  const key = nextKey++;
  const run: StoredRun = {
    id,
    key,
    stop: new AbortController(),
    questions: new AbortController(),
    shown: {
      key,
      state: managedRunReducer(MANAGED_RUN_INITIAL, { type: "run-started" }),
    },
    runAt: "",
    stopped: false,
    fallback: undefined,
    files: [],
    onScreen: false,
    underWay: true,
    dropped: false,
    noted: "",
  };
  runs.add(run);
  shownRuns.set(id, run);
  changed(id);
  return {
    key,
    signal: run.stop.signal,
    questionsWithdrawn: run.questions.signal,
    dispatch: (action) => dispatch(run, action),
    recordRead: (read) => {
      if (run.dropped) return;
      for (const listener of recordListeners.get(id) ?? []) listener(read);
    },
    exchangeEnded: () => {
      run.questions.abort();
      dispatch(run, { type: "exchange-ended" });
    },
    hold: ({ runAt, stopped, files, toFolder, onScreen }) => {
      if (run.dropped) {
        for (const { url } of files) window.URL.revokeObjectURL(url);
        return;
      }
      run.runAt = runAt;
      run.stopped = stopped;
      run.onScreen = onScreen;
      run.files = files.map((file) => ({
        ...file,
        downloaded: false,
        place: toFolder.includes(file.kind) ? "writing" : "window",
      }));
      syncNote(run);
      changed(id);
    },
    folderTook: (kinds) => updateFiles(run, kinds, { place: "folder" }),
    folderRefused: (kinds, fallback) => {
      // The results are written last, and their cause is the one stated.
      run.fallback = fallback;
      updateFiles(run, kinds, { place: "window" });
    },
    end: () => {
      run.underWay = false;
      dispatch(run, { type: "run-settled" });
      if (run.files.length === 0) runs.delete(run);
      updateFiles(
        run,
        run.files
          .filter((file) => file.place === "writing")
          .map((file) => file.kind),
        { place: "window" },
      );
      changed(id);
    },
  };
}

/** Call `listener` each time a run of this window or what it holds changes. */
export function subscribeAttendedRuns(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Call `listener` with what a run of `id` reads of the record. */
export function onAttendedRunRecordRead(
  id: string,
  listener: (read: AttendedRunRecordRead) => void,
): () => void {
  const ofId = recordListeners.get(id) ?? new Set();
  recordListeners.set(id, ofId.add(listener));
  return () => {
    ofId.delete(listener);
    if (ofId.size === 0) recordListeners.delete(id);
  };
}

/** The run of `id` its page shows, or `undefined` where there is none. The same
 * object until its state changes. */
export function attendedRun(id: string): ShownAttendedRun | undefined {
  return shownRuns.get(id)?.shown;
}

/** The exchanges this window runs at the moment. The same array until one starts
 * or ends. */
export function attendedRunsUnderWay(): ReadonlyArray<string> {
  return underWayIds;
}

/** Take down the failure of the run `id`'s page shows, which a recovery
 * answered. */
export function clearAttendedRunFailure(id: string): void {
  const run = shownRuns.get(id);
  if (run !== undefined) dispatch(run, { type: "failure-cleared" });
}

/** The exchange's page took over saying why the sign-in its run was given was
 * not saved. */
export function noteSignInNotSavedShown(id: string): void {
  const run = shownRuns.get(id);
  if (run !== undefined) dispatch(run, { type: "sign-in-not-saved-shown" });
}

/**
 * The page that showed the run `key` no longer does. Where the run has ended its
 * outcome was seen and is forgotten, and the files the folder did not take are
 * offered with those of earlier runs. A run in progress is left as it is, for the
 * page's next visit.
 */
export function leaveAttendedRun(key: number): void {
  for (const run of shownRuns.values()) {
    if (run.key !== key || managedRunInProgress(run.shown.state)) continue;
    shownRuns.delete(run.id);
    run.onScreen = false;
    keepFiles(run, trimmed(run, run.files));
    changed(run.id);
  }
}

/**
 * Stop the run of `id` in progress, unless its exchange with the partner is over.
 * One that waits for its partner ends as a re-invite's stop ends it and records
 * nothing; one past that point is cut, which ends the partner's run too.
 */
export function stopAttendedRun(id: string): void {
  const run = shownRuns.get(id);
  if (run === undefined || !managedRunStoppable(run.shown.state)) return;
  run.questions.abort();
  const waiting = stopWaitingManagedWindowRun(id);
  if (waiting === "exchanging") run.stop.abort();
  // The run has not taken the lock, so this window does not list it.
  else if (waiting === undefined)
    run.stop.abort(new ManagedRunStoppedError(id));
}

/** The runs of `id` whose files this window holds and no completion screen
 * shows, oldest first. The same array until one changes. */
export function heldRuns(id: string): ReadonlyArray<HeldRun> {
  return snapshots.get(id) ?? NO_RUNS;
}

/** What {@link heldRuns} is where there is no window. */
export function heldRunsOnServer(): ReadonlyArray<HeldRun> {
  return NO_RUNS;
}

/** The person followed the link to a file of the held run `key`. */
export function noteHeldFileDownloaded(key: number, kind: RunFileKind): void {
  for (const run of runs)
    if (run.key === key) updateFiles(run, [kind], { downloaded: true });
}

/**
 * Clear what this browser stores of the runs of `id` with `clearStored`, and
 * drop the files the window offered of them when asked. Rejects, dropping
 * nothing, where `clearStored` does. A file still being written to the folder is
 * kept.
 */
export async function clearHeldRuns(
  id: string,
  clearStored: () => Promise<void>,
): Promise<void> {
  const asked = runsOf(id).map((run) => ({
    run,
    kinds: missingFiles(run).map((file) => file.kind),
  }));
  await inTurn(id, async () => {
    await clearStored();
    for (const { run, kinds } of asked) {
      // The stored entry is gone, so a write queued behind this one stores anew.
      run.noted = "";
      keepFiles(
        run,
        run.files.filter((file) => !kinds.includes(file.kind)),
      );
    }
    changed(id);
  });
}

/**
 * Stop a removed exchange's run that still waits for its partner, one a schedule
 * started in this window included, and drop every run's files. A run past that
 * point goes on, and holds nothing once it ends, unless the removal said it
 * stops the run (`saidItStops`): the run has met its partner since, and is cut.
 * The run listed is left only where it is one the person started whose exchange
 * is over; any other is cut until it releases the lock, beside an earlier run
 * still writing its files too.
 */
export function dropRunsOfRemovedExchange(
  id: string,
  saidItStops: boolean,
): void {
  const listed = stopWaitingManagedWindowRun(id);
  if (
    saidItStops &&
    listed === "exchanging" &&
    !runsOf(id).some(
      (run) =>
        !managedRunStoppable(run.shown.state) &&
        managedWindowRunStartedWith(id, run.stop.signal),
    )
  )
    cutManagedWindowRun(id);
  for (const run of runsOf(id)) {
    if (listed === undefined && managedRunStoppable(run.shown.state))
      run.stop.abort(new ManagedRunStoppedError(id));
    drop(run);
  }
  changed(id);
}

/** @internal */
export function resetAttendedRuns(): void {
  const ids = new Set([...runs, ...shownRuns.values()].map((run) => run.id));
  for (const run of [...runs, ...shownRuns.values()]) {
    if (managedRunStoppable(run.shown.state)) run.stop.abort();
    drop(run);
    runs.delete(run);
  }
  for (const id of ids) changed(id);
}
