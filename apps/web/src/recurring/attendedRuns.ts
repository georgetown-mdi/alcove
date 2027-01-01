/**
 * The runs of saved exchanges a person started in this window, and the files of
 * theirs that the working folder did not take. A module store rather than page
 * state, so both outlive the exchange's page: pages read it with
 * `useSyncExternalStore` ({@link heldRuns}). It is memory alone. Closing or
 * reloading the window drops it, so the browser asks first while a run is under
 * way or a file would be lost.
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

import { runFilesNote } from "./attendedFolderWriteModel";

import type {
  ParkedResultsFallback,
  RunFileKind,
  RunFilesNotDownloaded,
} from "@psi/parkedResults";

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
  /** Whether a page shows every file, so that one the folder took stays
   * available until {@link AttendedRun.leaveScreen}. */
  onScreen: boolean;
}

/** A run's handle on the store, from its start to its end. */
export interface AttendedRun {
  hold: (held: RunFilesToHold) => void;
  folderTook: (kinds: ReadonlyArray<RunFileKind>) => void;
  folderRefused: (
    kinds: ReadonlyArray<RunFileKind>,
    fallback: ParkedResultsFallback | undefined,
  ) => void;
  /** The person followed the link to a file. */
  downloaded: (kind: RunFileKind) => void;
  /** The page that showed every file of the run is gone. */
  leaveScreen: () => void;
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
const listeners = new Set<() => void>();
const NO_RUNS: ReadonlyArray<HeldRun> = [];
let snapshots = new Map<string, ReadonlyArray<HeldRun>>();
let nextKey = 1;

/** The note writes and clears of each exchange, one after another, so that a
 * note asked for before a clear is not stored after it. */
const noteWrites = new Map<string, Promise<void>>();

let disarmRunPrompt: (() => void) | undefined;
let disarmFilesPrompt: (() => void) | undefined;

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
  keepFiles(run, []);
}

/** Start a run of the exchange `id`: the browser asks before the window closes
 * until {@link AttendedRun.end}. */
export function beginAttendedRun(id: string): AttendedRun {
  const run: StoredRun = {
    id,
    key: nextKey++,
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
  changed(id);
  return {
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
    downloaded: (kind) => updateFiles(run, [kind], { downloaded: true }),
    leaveScreen: () => {
      run.onScreen = false;
      updateFiles(run, [], {});
    },
    end: () => {
      run.underWay = false;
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

/** Call `listener` each time what this window holds changes. */
export function subscribeHeldRuns(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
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

/** Drop every file of a removed exchange's runs. One still under way holds
 * nothing once it ends. */
export function dropRunsOfRemovedExchange(id: string): void {
  for (const run of runsOf(id)) drop(run);
  changed(id);
}

/** @internal */
export function resetAttendedRuns(): void {
  const ids = new Set([...runs].map((run) => run.id));
  for (const run of [...runs]) {
    drop(run);
    runs.delete(run);
  }
  for (const id of ids) changed(id);
}
