import { describe, expect, test } from "vitest";
import { displayText } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  HELD_ID_RUN_NOTICE,
  appendSanitizedRunWarning,
} from "@psi/runWarnings";
import {
  MANAGED_RUN_INITIAL,
  MANAGED_RUN_SURFACE_INITIAL,
  managedRunCompletion,
  managedRunConnectingToPartner,
  managedRunInProgress,
  managedRunInputSource,
  managedRunLiveFailure,
  managedRunReducer,
  managedRunSurfaceReducer,
  managedSurfaceView,
} from "@recurring/managedRunSurfaceModel";
import { MANAGED_EXPORTS_INITIAL } from "@recurring/managedRunExportModel";
import { MANAGED_LOAD_INITIAL } from "@recurring/managedRunLoadModel";
import { MANAGED_RECOVERY_INITIAL } from "@recurring/managedRunRecoveryModel";
import { MANAGED_STORE_READS_INITIAL } from "@recurring/managedSurfaceReadsModel";
import { SFTP_RECONNECTING_RUN_NOTICE } from "@psi/transport/sftpReconnectNotice";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";
import { termsChangeTakenOnFailure } from "@recurring/managedRunLaunchModel";

import { managedRecordFixture } from "../../utils/managedRecordFixture";

import type {
  ManagedLoadState,
  ManagedRunnableLoad,
} from "@recurring/managedRunLoadModel";
import type {
  ManagedRunAction,
  ManagedRunInputChoices,
  ManagedRunState,
  ManagedRunSurfaceAction,
  ManagedRunSurfaceState,
  ManagedSurfaceViewInputs,
} from "@recurring/managedRunSurfaceModel";
import type { ManagedBackupMarker } from "@psi/managed/managedBackupState";
import type { ManagedReinvite } from "@psi/managed/managedReinvite";
import type { ResolvedMatching } from "@alcove/linkage-terms/linkageTermsPolicy";
import type { RunOutputs } from "@psi/runOutputs";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { TermsChange } from "@alcove/exchange/protocolSetup";

function runnableRecord(sharedSecret: string): RunnableManagedExchangeRecord {
  return runnableManagedExchangeOrRefuse(
    managedRecordFixture({ sharedSecret }),
  );
}

const RUNNABLE_LOAD: ManagedLoadState & ManagedRunnableLoad = {
  kind: "runnable",
  record: runnableRecord("loaded-secret"),
  localState: undefined,
  backupMarker: undefined,
  reads: 1,
};

const ROTATED = runnableRecord("fresh-secret");

const OUTPUTS: RunOutputs = {
  kind: "matched",
  resultsUrl: "blob:results",
  matchedRecordCount: 2,
};

const MATCHING: ResolvedMatching = {
  localDeduplicate: true,
  partnerDeduplicate: false,
  cardinality: "one-to-many",
};

const FINISHED_AT = new Date("2026-10-07T12:00:00Z");

function fold(
  actions: ReadonlyArray<ManagedRunAction>,
  from: ManagedRunState = MANAGED_RUN_INITIAL,
): ManagedRunState {
  return actions.reduce(managedRunReducer, from);
}

const completed: ManagedRunAction = {
  type: "run-completed",
  outputs: OUTPUTS,
  finishedAt: FINISHED_AT,
  unsavedReason: undefined,
};

const failedRun = (runNumber: number): ManagedRunAction => ({
  type: "run-failed",
  failure: { alert: termsChangeTakenOnFailure(), runNumber },
});

describe("a visit with no run", () => {
  test("is not running and shows neither outputs nor a failure", () => {
    expect(managedRunInProgress(MANAGED_RUN_INITIAL)).toBe(false);
    expect(managedRunCompletion(MANAGED_RUN_INITIAL)).toBeUndefined();
    expect(managedRunLiveFailure(MANAGED_RUN_INITIAL)).toBeUndefined();
    expect(MANAGED_RUN_INITIAL.warnings).toEqual([]);
    expect(MANAGED_RUN_INITIAL.matching).toBeUndefined();
    expect(MANAGED_RUN_INITIAL.termsChangeQuestion).toBeUndefined();
  });
});

describe("an information line", () => {
  test("is held apart from the warnings, until the next run starts", () => {
    const state = fold([
      { type: "run-started" },
      {
        type: "notice-raised",
        escapedNotice: displayText`the path`,
      },
    ]);
    expect(state.notices).toEqual(["the path"]);
    expect(state.warnings).toEqual([]);
    expect(fold([{ type: "run-started" }], state).notices).toEqual([]);
  });
});

describe("a run that produces its outputs", () => {
  test("counts as running from its start until it settles, including the folder write", () => {
    const started = fold([{ type: "run-started" }]);
    expect(managedRunInProgress(started)).toBe(true);
    const finishing = fold([completed], started);
    expect(managedRunInProgress(finishing)).toBe(true);
    const writing = fold(
      [{ type: "folder-write-started", directoryName: "work" }],
      finishing,
    );
    expect(managedRunInProgress(writing)).toBe(true);
    expect(managedRunInProgress(fold([{ type: "run-settled" }], writing))).toBe(
      false,
    );
  });

  test("shows its outputs from the moment they arrive", () => {
    const state = fold([{ type: "run-started" }, completed]);
    expect(managedRunCompletion(state)).toEqual({
      outputs: OUTPUTS,
      finishedAt: FINISHED_AT,
      unsavedReason: undefined,
      folderWrite: undefined,
    });
  });

  test("keeps the same outputs and instant across the folder write and the settle", () => {
    const state = fold([
      { type: "run-started" },
      completed,
      { type: "folder-write-started", directoryName: "work" },
      {
        type: "folder-write-finished",
        write: {
          directoryName: "work",
          deliveries: {
            results: {
              kind: "written",
              fileName: "results.csv",
              directoryName: "work",
            },
          },
        },
      },
      { type: "run-settled" },
    ]);
    const completion = managedRunCompletion(state);
    expect(completion?.outputs).toBe(OUTPUTS);
    expect(completion?.finishedAt).toBe(FINISHED_AT);
  });

  test("states the reason the store refused its success stamp", () => {
    const state = fold([
      { type: "run-started" },
      { ...completed, unsavedReason: "the store is full" },
      { type: "run-settled" },
    ]);
    expect(managedRunCompletion(state)?.unsavedReason).toBe(
      "the store is full",
    );
  });

  test("reports the folder write under way, then how it turned out", () => {
    const writing = fold([
      { type: "run-started" },
      completed,
      { type: "folder-write-started", directoryName: "work" },
    ]);
    expect(managedRunCompletion(writing)?.folderWrite).toEqual({
      directoryName: "work",
    });
    const deliveries = {
      results: {
        kind: "written",
        fileName: "results.csv",
        directoryName: "work",
      },
    } as const;
    const written = fold(
      [
        {
          type: "folder-write-finished",
          write: { directoryName: "work", deliveries },
        },
      ],
      writing,
    );
    expect(managedRunCompletion(written)?.folderWrite).toEqual({
      directoryName: "work",
      deliveries,
    });
  });

  test("drops the folder note where the folder was gone at the write", () => {
    const state = fold([
      { type: "run-started" },
      completed,
      { type: "folder-write-started", directoryName: "work" },
      { type: "folder-write-skipped" },
    ]);
    expect(managedRunCompletion(state)?.folderWrite).toBeUndefined();
  });

  test("has no folder note where the write never started", () => {
    const state = fold([
      { type: "run-started" },
      completed,
      { type: "run-settled" },
    ]);
    expect(managedRunCompletion(state)?.folderWrite).toBeUndefined();
  });

  test("keeps its outputs on screen over a failure reported after them", () => {
    const finishing = fold([{ type: "run-started" }, completed]);
    const state = fold([failedRun(1), { type: "run-settled" }], finishing);
    expect(managedRunLiveFailure(state)).toBeUndefined();
    expect(managedRunCompletion(state)?.outputs).toBe(OUTPUTS);
    expect(managedRunInProgress(state)).toBe(false);
  });
});

describe("a partner that is reached", () => {
  const reached = fold([{ type: "run-started" }, { type: "partner-reached" }]);

  test("is being connected to until the data exchange starts", () => {
    expect(managedRunConnectingToPartner(fold([{ type: "run-started" }]))).toBe(
      false,
    );
    expect(managedRunConnectingToPartner(reached)).toBe(true);
    expect(fold([{ type: "partner-reached" }], reached)).toBe(reached);
    const exchanging = fold([{ type: "data-exchange-started" }], reached);
    expect(managedRunConnectingToPartner(exchanging)).toBe(false);
  });

  test("is not carried past the run's failure into the next one", () => {
    const failed = fold([failedRun(1), { type: "run-settled" }], reached);
    expect(managedRunConnectingToPartner(failed)).toBe(false);
    const restarted = fold([{ type: "run-started" }], failed);
    expect(managedRunConnectingToPartner(restarted)).toBe(false);
  });
});

describe("a run that fails", () => {
  test("shows the failure with its run number once settled, and is no longer running", () => {
    const state = fold([
      { type: "run-started" },
      failedRun(1),
      { type: "run-settled" },
    ]);
    expect(managedRunLiveFailure(state)).toEqual({
      alert: termsChangeTakenOnFailure(),
      runNumber: 1,
    });
    expect(managedRunInProgress(state)).toBe(false);
    expect(managedRunCompletion(state)).toBeUndefined();
  });

  test("a later run clears the failure at its start and numbers its own", () => {
    const first = fold([
      { type: "run-started" },
      failedRun(1),
      { type: "run-settled" },
    ]);
    const restarted = fold([{ type: "run-started" }], first);
    expect(managedRunLiveFailure(restarted)).toBeUndefined();
    const second = fold([failedRun(2), { type: "run-settled" }], restarted);
    expect(managedRunLiveFailure(second)?.runNumber).toBe(2);
  });

  test("a run the hand-off refused settles with no failure on screen", () => {
    const state = fold([{ type: "run-started" }, { type: "run-settled" }]);
    expect(managedRunLiveFailure(state)).toBeUndefined();
    expect(managedRunInProgress(state)).toBe(false);
    expect(managedRunCompletion(state)).toBeUndefined();
  });
});

describe("clearing the failure", () => {
  test("a composed re-invite or a settled terms proposal takes the failure down", () => {
    const failed = fold([
      { type: "run-started" },
      failedRun(1),
      { type: "run-settled" },
    ]);
    const cleared = fold([{ type: "failure-cleared" }], failed);
    expect(managedRunLiveFailure(cleared)).toBeUndefined();
    expect(managedRunInProgress(cleared)).toBe(false);
  });

  test("changes nothing where no failure stands", () => {
    for (const state of [
      MANAGED_RUN_INITIAL,
      fold([{ type: "run-started" }]),
      fold([{ type: "run-started" }, completed]),
    ])
      expect(managedRunReducer(state, { type: "failure-cleared" })).toBe(state);
  });
});

describe("what the driver reports along the way", () => {
  test("notices accumulate in arrival order and stand beside a failure", () => {
    const state = fold([
      { type: "run-started" },
      { type: "warning-raised", escapedWarning: displayText`first` },
      { type: "warning-raised", escapedWarning: displayText`second` },
      failedRun(1),
      { type: "run-settled" },
    ]);
    expect(state.warnings).toEqual(["first", "second"]);
  });

  test("a withdrawn line that asks nothing goes, and the rest stay", () => {
    const [reconnecting] = appendSanitizedRunWarning(
      [],
      SFTP_RECONNECTING_RUN_NOTICE,
    );
    const state = fold([
      { type: "run-started" },
      { type: "notice-raised", escapedNotice: displayText`first` },
      { type: "notice-raised", escapedNotice: reconnecting },
      { type: "warning-withdrawn", message: SFTP_RECONNECTING_RUN_NOTICE },
    ]);
    expect(state.notices).toEqual(["first"]);
  });

  test("a withdrawn notice goes, and the rest stay", () => {
    const [held] = appendSanitizedRunWarning([], HELD_ID_RUN_NOTICE);
    const state = fold([
      { type: "run-started" },
      { type: "warning-raised", escapedWarning: displayText`first` },
      { type: "warning-raised", escapedWarning: held },
      { type: "warning-withdrawn", message: HELD_ID_RUN_NOTICE },
    ]);
    expect(state.warnings).toEqual(["first"]);
  });

  test("notices stand beside the outputs of a run that produced them", () => {
    const state = fold([
      { type: "run-started" },
      completed,
      { type: "warning-raised", escapedWarning: displayText`late` },
      { type: "run-settled" },
    ]);
    expect(state.warnings).toEqual(["late"]);
  });

  test("a notice holds the seat's single escape of the driver's message", () => {
    const message = '<b>&amp; "x" \\ \u0007';
    const [escapedWarning] = appendSanitizedRunWarning([], message);
    const state = fold([
      { type: "run-started" },
      { type: "warning-raised", escapedWarning },
    ]);
    expect(state.warnings).toEqual(['<b>&amp; "x" \\\\ \\x07']);
    expect(state.warnings[0]).not.toBe(message);
    const [escapedTwice] = appendSanitizedRunWarning([], state.warnings[0]);
    expect(escapedTwice).not.toBe(state.warnings[0]);
  });

  test("the partner is met once the data exchange starts, until the next run", () => {
    expect(fold([{ type: "run-started" }]).partnerMet).toBe(false);
    const met = fold([
      { type: "run-started" },
      { type: "data-exchange-started" },
    ]);
    expect(met.partnerMet).toBe(true);
    expect(fold([{ type: "run-started" }], met).partnerMet).toBe(false);
  });

  test("a new run starts with no notices and no resolved matching", () => {
    const state = fold([
      { type: "run-started" },
      { type: "warning-raised", escapedWarning: displayText`first` },
      { type: "matching-resolved", matching: MATCHING },
      failedRun(1),
      { type: "run-settled" },
      { type: "run-started" },
    ]);
    expect(state.warnings).toEqual([]);
    expect(state.matching).toBeUndefined();
  });

  test("the resolved matching is held once reported", () => {
    const state = fold([
      { type: "run-started" },
      { type: "matching-resolved", matching: MATCHING },
    ]);
    expect(state.matching).toBe(MATCHING);
  });

  test("a terms change is asked until its answer, and a run start leaves it to its answer", () => {
    const question = {
      change: {} as TermsChange,
      weighed: undefined,
      kept: false,
      matchingKeyTurnedOff: undefined,
      answer: () => undefined,
    };
    const asked = fold([
      { type: "run-started" },
      { type: "terms-change-asked", question },
    ]);
    expect(asked.termsChangeQuestion).toBe(question);
    expect(fold([{ type: "run-started" }], asked).termsChangeQuestion).toBe(
      question,
    );
    expect(
      fold([{ type: "terms-change-answered" }], asked).termsChangeQuestion,
    ).toBeUndefined();
  });
});

describe("the run's input", () => {
  const folder = { name: "work" } as FileSystemDirectoryHandle;
  const file = new File(["a,b\n"], "input.csv");
  const loaded: ManagedRunInputChoices = {
    recordLoaded: true,
    usableFolder: undefined,
    folderGrantable: true,
    chosenFile: undefined,
  };

  test("there is none before the record loads", () => {
    expect(
      managedRunInputSource({
        ...loaded,
        recordLoaded: false,
        usableFolder: folder,
        folderGrantable: false,
        chosenFile: file,
      }),
    ).toBeUndefined();
  });

  test("a usable folder is read, attended", () => {
    expect(managedRunInputSource({ ...loaded, usableFolder: folder })).toEqual({
      kind: "folder",
      directory: folder,
      attendance: "attended",
    });
  });

  test("a usable folder outranks a chosen file", () => {
    expect(
      managedRunInputSource({
        ...loaded,
        usableFolder: folder,
        folderGrantable: false,
        chosenFile: file,
      }),
    ).toEqual({ kind: "folder", directory: folder, attendance: "attended" });
  });

  test("a browser that can grant a folder asks for one rather than taking a file", () => {
    expect(
      managedRunInputSource({ ...loaded, chosenFile: file }),
    ).toBeUndefined();
  });

  test("a browser that cannot grant a folder runs from the chosen file, once chosen", () => {
    expect(
      managedRunInputSource({
        ...loaded,
        folderGrantable: false,
        chosenFile: file,
      }),
    ).toEqual({ kind: "file", file });
    expect(
      managedRunInputSource({ ...loaded, folderGrantable: false }),
    ).toBeUndefined();
  });
});

describe("the surface's view", () => {
  const base: ManagedSurfaceViewInputs = {
    load: RUNNABLE_LOAD,
    run: MANAGED_RUN_INITIAL,
  };
  const finished = fold([{ type: "run-started" }, completed]);

  test("is the run controls for a loaded record with nothing else under way", () => {
    expect(managedSurfaceView(base)).toBe("run");
  });

  test("is loading until a record or a configuration loads", () => {
    expect(managedSurfaceView({ ...base, load: MANAGED_LOAD_INITIAL })).toBe(
      "loading",
    );
  });

  test("a load failure outranks everything", () => {
    for (const load of [
      { kind: "missing", reads: 0 },
      { kind: "unloadable", reads: 0 },
    ] satisfies ReadonlyArray<ManagedLoadState>)
      expect(
        managedSurfaceView({
          ...base,
          load,
          run: finished,
        }),
      ).toBe(load.kind);
  });

  test("a configuration has its own view, whatever the run holds", () => {
    expect(
      managedSurfaceView({
        ...base,
        load: {
          kind: "configuration",
          configuration: RUNNABLE_LOAD.record,
          reads: 0,
        },
        run: finished,
      }),
    ).toBe("configuration");
  });

  test("a run's outputs show their own view, from the moment they arrive", () => {
    expect(managedSurfaceView({ ...base, run: finished })).toBe("complete");
  });

  test("a failed or running run stays on the run controls", () => {
    expect(
      managedSurfaceView({ ...base, run: fold([{ type: "run-started" }]) }),
    ).toBe("run");
    expect(
      managedSurfaceView({
        ...base,
        run: fold([{ type: "run-started" }, failedRun(1)]),
      }),
    ).toBe("run");
  });
});

const REINVITE: ManagedReinvite = {
  encoded: "encoded-invitation",
  deepLink: "https://example.org/accept#encoded-invitation",
  sharedSecret: "fresh-secret",
  tokenExpires: "2026-10-08T12:00:00.000Z",
  rotation: {
    sharedSecret: "fresh-secret",
    expires: null,
    signalingServer: { host: "signaling.example.org" },
  },
};

function foldSurface(
  actions: ReadonlyArray<ManagedRunSurfaceAction>,
  from: ManagedRunSurfaceState = MANAGED_RUN_SURFACE_INITIAL,
): ManagedRunSurfaceState {
  return actions.reduce(managedRunSurfaceReducer, from);
}

const failedVisit = foldSurface([
  { type: "run-started" },
  failedRun(1),
  { type: "run-settled" },
]);

describe("the surface's reducer", () => {
  test("starts with no run and no recovery", () => {
    expect(MANAGED_RUN_SURFACE_INITIAL.run).toBe(MANAGED_RUN_INITIAL);
    expect(MANAGED_RUN_SURFACE_INITIAL.recovery).toBe(MANAGED_RECOVERY_INITIAL);
  });

  test("a run start begins the run and resets the last run's recovery", () => {
    const recovered = foldSurface(
      [
        { type: "confirmation-granted", runNumber: 1 },
        { type: "reinvite-started", site: "recovery" },
        { type: "reinvite-composed", reinvite: REINVITE, record: ROTATED },
      ],
      failedVisit,
    );
    const restarted = foldSurface([{ type: "run-started" }], recovered);
    expect(managedRunInProgress(restarted.run)).toBe(true);
    expect(restarted.recovery.confirmationGrantedFor).toBeUndefined();
    expect(restarted.recovery.reinvite.composed).toBeUndefined();
  });

  test("a composed re-invite takes the failure down and keeps the invitation", () => {
    const composed = foldSurface(
      [
        { type: "reinvite-started", site: "recovery" },
        { type: "reinvite-composed", reinvite: REINVITE, record: ROTATED },
      ],
      failedVisit,
    );
    expect(managedRunLiveFailure(composed.run)).toBeUndefined();
    expect(managedRunInProgress(composed.run)).toBe(false);
    expect(composed.recovery.reinvite.composed).toBe(REINVITE);
  });

  test("a composed re-invite during a run leaves the run in progress", () => {
    const composed = foldSurface([
      { type: "reinvite-started", site: "detail" },
      { type: "run-started" },
      { type: "reinvite-composed", reinvite: REINVITE, record: ROTATED },
    ]);
    expect(managedRunInProgress(composed.run)).toBe(true);
    expect(composed.recovery.reinvite.composed).toBe(REINVITE);
  });

  test("a recovery event leaves the run as it was", () => {
    for (const action of [
      { type: "confirmation-granted", runNumber: 1 },
      { type: "compromise-answered", answer: "writing", run: undefined },
      { type: "standing-clear-started" },
      { type: "standing-cleared", record: ROTATED },
      { type: "reinvite-failed", cause: "other" },
    ] satisfies ReadonlyArray<ManagedRunSurfaceAction>)
      expect(managedRunSurfaceReducer(failedVisit, action).run).toBe(
        failedVisit.run,
      );
  });

  test("a run event leaves the recovery as it was", () => {
    const recovered = foldSurface(
      [{ type: "confirmation-granted", runNumber: 1 }],
      failedVisit,
    );
    for (const action of [
      { type: "warning-raised", escapedWarning: displayText`notice` },
      { type: "failure-cleared" },
      failedRun(1),
      { type: "run-settled" },
    ] satisfies ReadonlyArray<ManagedRunSurfaceAction>)
      expect(managedRunSurfaceReducer(recovered, action).recovery).toBe(
        recovered.recovery,
      );
  });

  test("a run event that changes nothing returns the same state", () => {
    expect(
      managedRunSurfaceReducer(MANAGED_RUN_SURFACE_INITIAL, {
        type: "failure-cleared",
      }),
    ).toBe(MANAGED_RUN_SURFACE_INITIAL);
  });
});

describe("the surface's reducer and the record load", () => {
  const loadedVisit: ManagedRunSurfaceState = {
    ...MANAGED_RUN_SURFACE_INITIAL,
    load: RUNNABLE_LOAD,
  };

  test("starts with the first read under way", () => {
    expect(MANAGED_RUN_SURFACE_INITIAL.load).toBe(MANAGED_LOAD_INITIAL);
    expect(managedSurfaceView(MANAGED_RUN_SURFACE_INITIAL)).toBe("loading");
  });

  test("a composed re-invite adopts the rotated record", () => {
    const composed = foldSurface(
      [
        { type: "run-started" },
        failedRun(1),
        { type: "run-settled" },
        { type: "reinvite-started", site: "recovery" },
        { type: "reinvite-composed", reinvite: REINVITE, record: ROTATED },
      ],
      loadedVisit,
    );
    expect(composed.load).toEqual({ ...RUNNABLE_LOAD, record: ROTATED });
    expect(managedRunLiveFailure(composed.run)).toBeUndefined();
  });

  test("a standing clear adopts the record it wrote and leaves the run alone", () => {
    const cleared = foldSurface(
      [
        { type: "standing-clear-started" },
        { type: "standing-cleared", record: ROTATED },
      ],
      { ...failedVisit, load: RUNNABLE_LOAD },
    );
    expect(cleared.load).toEqual({ ...RUNNABLE_LOAD, record: ROTATED });
    expect(cleared.run).toBe(failedVisit.run);
    expect(cleared.recovery.standing.settled).toBe(true);
  });

  test("a load event leaves the run and the recovery as they were", () => {
    for (const action of [
      { type: "record-read-requested" },
      { type: "record-adopted", record: ROTATED },
      { type: "local-state-reloaded", localState: undefined },
      { type: "record-read-failed" },
    ] satisfies ReadonlyArray<ManagedRunSurfaceAction>) {
      const next = managedRunSurfaceReducer(failedVisit, action);
      expect(next.run).toBe(failedVisit.run);
      expect(next.recovery).toBe(failedVisit.recovery);
    }
  });

  test("a refresh waits for no run and is dropped during one", () => {
    const refresh: ManagedRunSurfaceAction = {
      type: "record-refreshed",
      refresh: 1,
      record: ROTATED,
      localState: undefined,
    };
    expect(managedRunSurfaceReducer(loadedVisit, refresh).load).toMatchObject({
      record: ROTATED,
    });
    const running = foldSurface([{ type: "run-started" }], loadedVisit);
    expect(managedRunSurfaceReducer(running, refresh)).toBe(running);
  });

  test("a load event that changes nothing returns the same state", () => {
    expect(
      managedRunSurfaceReducer(MANAGED_RUN_SURFACE_INITIAL, {
        type: "record-adopted",
        record: ROTATED,
      }),
    ).toBe(MANAGED_RUN_SURFACE_INITIAL);
  });
});

const MARKER: ManagedBackupMarker = {
  backedUpAt: FINISHED_AT.toISOString(),
  savedAs: { kind: "downloaded", fileName: "riverbend.alcove" },
};

describe("the surface's reducer and the exports", () => {
  const loadedVisit: ManagedRunSurfaceState = {
    ...MANAGED_RUN_SURFACE_INITIAL,
    load: RUNNABLE_LOAD,
  };

  test("starts with no export", () => {
    expect(MANAGED_RUN_SURFACE_INITIAL.exports).toBe(MANAGED_EXPORTS_INITIAL);
  });

  test("a backup export marks the loaded record and ends the export", () => {
    const exported = foldSurface(
      [{ type: "export-started" }, { type: "backup-exported", marker: MARKER }],
      loadedVisit,
    );
    expect(exported.load).toEqual({ ...RUNNABLE_LOAD, backupMarker: MARKER });
    expect(exported.exports.export).toEqual({ kind: "idle" });
  });

  test("a backup export leaves the surface on the run controls", () => {
    const exported = foldSurface(
      [{ type: "export-started" }, { type: "backup-exported", marker: MARKER }],
      loadedVisit,
    );
    expect(managedSurfaceView(exported)).toBe("run");
  });

  test("an export event leaves the load, the run and the recovery as they were", () => {
    for (const action of [
      { type: "export-started" },
      { type: "export-finished" },
      { type: "export-failed" },
    ] satisfies ReadonlyArray<ManagedRunSurfaceAction>) {
      const next = managedRunSurfaceReducer(failedVisit, action);
      expect(next.load).toBe(failedVisit.load);
      expect(next.run).toBe(failedVisit.run);
      expect(next.recovery).toBe(failedVisit.recovery);
    }
  });
});

describe("the surface's reducer and the store reads", () => {
  test("starts with every read under way", () => {
    expect(MANAGED_RUN_SURFACE_INITIAL.reads).toBe(MANAGED_STORE_READS_INITIAL);
  });

  test("a read lands on the reads alone", () => {
    const read = managedRunSurfaceReducer(failedVisit, {
      type: "accounting-read",
      read: { kind: "unavailable" },
    });
    expect(read.reads.accounting.read).toEqual({ kind: "unavailable" });
    expect(read.load).toBe(failedVisit.load);
    expect(read.run).toBe(failedVisit.run);
    expect(read.exports).toBe(failedVisit.exports);
  });

  test("a flag already found returns the same state", () => {
    const flagged = managedRunSurfaceReducer(MANAGED_RUN_SURFACE_INITIAL, {
      type: "unrecorded-run-flagged",
      id: "abc",
    });
    expect(
      managedRunSurfaceReducer(flagged, {
        type: "unrecorded-run-flagged",
        id: "abc",
      }),
    ).toBe(flagged);
  });
});

describe("the surface's reducer and a terms proposal", () => {
  test("starts with no answer under way", () => {
    expect(MANAGED_RUN_SURFACE_INITIAL.termsProposal).toEqual({ kind: "idle" });
  });

  test("an answer under way drops the last one's failure", () => {
    const retried = foldSurface([
      { type: "terms-proposal-started" },
      { type: "terms-proposal-failed", failure: "The store refused it." },
      { type: "terms-proposal-started" },
    ]);
    expect(retried.termsProposal).toEqual({ kind: "busy" });
  });

  test("a failed answer keeps its text and leaves the run and the load alone", () => {
    const failed = foldSurface(
      [
        { type: "terms-proposal-started" },
        { type: "terms-proposal-failed", failure: "The store refused it." },
      ],
      failedVisit,
    );
    expect(failed.termsProposal).toEqual({
      kind: "failed",
      failure: "The store refused it.",
    });
    expect(failed.run).toBe(failedVisit.run);
    expect(failed.load).toBe(failedVisit.load);
  });

  test("a settled answer clears the run failure and reads the record again in one step", () => {
    const settled = foldSurface(
      [{ type: "terms-proposal-started" }, { type: "terms-proposal-settled" }],
      { ...failedVisit, load: RUNNABLE_LOAD },
    );
    expect(settled.termsProposal).toEqual({ kind: "idle" });
    expect(managedRunLiveFailure(settled.run)).toBeUndefined();
    expect(settled.load).toEqual({
      ...RUNNABLE_LOAD,
      reads: RUNNABLE_LOAD.reads + 1,
    });
  });

  test("a settled answer during a run leaves the run in progress", () => {
    const settled = foldSurface([
      { type: "run-started" },
      { type: "terms-proposal-settled" },
    ]);
    expect(managedRunInProgress(settled.run)).toBe(true);
  });
});

type SurfaceActionType = ManagedRunSurfaceAction["type"];
type SurfaceSlice = keyof ManagedRunSurfaceState;

const ROUTING: {
  [T in SurfaceActionType]: {
    action: Extract<ManagedRunSurfaceAction, { type: T }>;
    owns: ReadonlyArray<SurfaceSlice>;
  };
} = {
  "run-started": { action: { type: "run-started" }, owns: ["run", "recovery"] },
  "warning-raised": {
    action: { type: "warning-raised", escapedWarning: displayText`notice` },
    owns: ["run"],
  },
  "warning-withdrawn": {
    action: { type: "warning-withdrawn", message: "notice" },
    owns: ["run"],
  },
  "notice-raised": {
    action: { type: "notice-raised", escapedNotice: displayText`notice` },
    owns: ["run"],
  },
  "partner-reached": { action: { type: "partner-reached" }, owns: ["run"] },
  "data-exchange-started": {
    action: { type: "data-exchange-started" },
    owns: ["run"],
  },
  "matching-resolved": {
    action: { type: "matching-resolved", matching: MATCHING },
    owns: ["run"],
  },
  "terms-change-asked": {
    action: {
      type: "terms-change-asked",
      question: {
        change: {} as TermsChange,
        weighed: undefined,
        kept: false,
        matchingKeyTurnedOff: undefined,
        answer: () => undefined,
      },
    },
    owns: ["run"],
  },
  "terms-change-answered": {
    action: { type: "terms-change-answered" },
    owns: ["run"],
  },
  "run-completed": {
    action: {
      type: "run-completed",
      outputs: OUTPUTS,
      finishedAt: FINISHED_AT,
      unsavedReason: undefined,
    },
    owns: ["run"],
  },
  "folder-write-started": {
    action: { type: "folder-write-started", directoryName: "work" },
    owns: ["run"],
  },
  "folder-write-finished": {
    action: {
      type: "folder-write-finished",
      write: {
        directoryName: "work",
        deliveries: {
          results: {
            kind: "written",
            fileName: "results.csv",
            directoryName: "work",
          },
        },
      },
    },
    owns: ["run"],
  },
  "folder-write-skipped": {
    action: { type: "folder-write-skipped" },
    owns: ["run"],
  },
  "run-failed": {
    action: {
      type: "run-failed",
      failure: { alert: termsChangeTakenOnFailure(), runNumber: 2 },
    },
    owns: ["run"],
  },
  "run-settled": { action: { type: "run-settled" }, owns: ["run"] },
  "failure-cleared": { action: { type: "failure-cleared" }, owns: ["run"] },
  "confirmation-granted": {
    action: { type: "confirmation-granted", runNumber: 2 },
    owns: ["recovery"],
  },
  "compromise-answered": {
    action: { type: "compromise-answered", answer: "writing", run: undefined },
    owns: ["recovery"],
  },
  "standing-clear-started": {
    action: { type: "standing-clear-started" },
    owns: ["recovery"],
  },
  "standing-cleared": {
    action: { type: "standing-cleared", record: ROTATED },
    owns: ["load", "recovery"],
  },
  "standing-clear-failed": {
    action: { type: "standing-clear-failed" },
    owns: ["recovery"],
  },
  "invitation-taken": {
    action: { type: "invitation-taken" },
    owns: ["recovery"],
  },
  "reinvite-started": {
    action: { type: "reinvite-started", site: "recovery" },
    owns: ["recovery"],
  },
  "reinvite-composed": {
    action: { type: "reinvite-composed", reinvite: REINVITE, record: ROTATED },
    owns: ["load", "run", "recovery"],
  },
  "reinvite-held-by-run": {
    action: { type: "reinvite-held-by-run" },
    owns: ["recovery"],
  },
  "reinvite-failed": {
    action: { type: "reinvite-failed", cause: "other" },
    owns: ["recovery"],
  },
  "record-read": {
    action: { type: "record-read", record: undefined, localState: undefined },
    owns: ["load"],
  },
  "record-read-failed": {
    action: { type: "record-read-failed" },
    owns: ["load"],
  },
  "record-read-requested": {
    action: { type: "record-read-requested" },
    owns: ["load"],
  },
  "record-adopted": {
    action: { type: "record-adopted", record: ROTATED },
    owns: ["load"],
  },
  "record-refresh-started": {
    action: { type: "record-refresh-started", refresh: 1 },
    owns: ["load"],
  },
  "record-refreshed": {
    action: {
      type: "record-refreshed",
      refresh: 1,
      record: ROTATED,
      localState: undefined,
    },
    owns: ["load"],
  },
  "configuration-edited": {
    action: { type: "configuration-edited", configuration: ROTATED },
    owns: ["load"],
  },
  "local-state-reloaded": {
    action: { type: "local-state-reloaded", localState: undefined },
    owns: ["load"],
  },
  "backup-marked": {
    action: { type: "backup-marked", marker: MARKER },
    owns: ["load"],
  },
  "accounting-read": {
    action: { type: "accounting-read", read: { kind: "unavailable" } },
    owns: ["reads"],
  },
  "unfiled-disclosures-read": {
    action: {
      type: "unfiled-disclosures-read",
      read: { kind: "unavailable" },
    },
    owns: ["reads"],
  },
  "parked-results-read": {
    action: { type: "parked-results-read", read: { kind: "unavailable" } },
    owns: ["reads"],
  },
  "unrecorded-run-flagged": {
    action: { type: "unrecorded-run-flagged", id: "abc" },
    owns: ["reads"],
  },
  "accounting-read-requested": {
    action: { type: "accounting-read-requested" },
    owns: ["reads"],
  },
  "parked-results-read-requested": {
    action: { type: "parked-results-read-requested" },
    owns: ["reads"],
  },
  "export-started": { action: { type: "export-started" }, owns: ["exports"] },
  "export-finished": {
    action: { type: "export-finished" },
    owns: ["exports"],
  },
  "export-failed": { action: { type: "export-failed" }, owns: ["exports"] },
  "backup-exported": {
    action: { type: "backup-exported", marker: MARKER },
    owns: ["load", "exports"],
  },
  "terms-proposal-started": {
    action: { type: "terms-proposal-started" },
    owns: ["termsProposal"],
  },
  "terms-proposal-failed": {
    action: { type: "terms-proposal-failed", failure: "refused" },
    owns: ["termsProposal"],
  },
  "terms-proposal-settled": {
    action: { type: "terms-proposal-settled" },
    owns: ["load", "run", "termsProposal"],
  },
};

describe("the surface's reducer slices", () => {
  const everySliceHeld: ManagedRunSurfaceState = {
    load: RUNNABLE_LOAD,
    run: failedVisit.run,
    recovery: foldSurface([{ type: "confirmation-granted", runNumber: 1 }])
      .recovery,
    reads: foldSurface([
      { type: "accounting-read", read: { kind: "unavailable" } },
    ]).reads,
    exports: { export: { kind: "failed" }, accountingLeftOut: true },
    termsProposal: { kind: "busy" },
  };
  const slices = Object.keys(everySliceHeld) as ReadonlyArray<SurfaceSlice>;

  test.each(Object.entries(ROUTING))(
    "%s leaves the slices it does not own as they were",
    (_type, { action, owns }) => {
      const next = managedRunSurfaceReducer(everySliceHeld, action);
      for (const slice of slices)
        if (!owns.includes(slice))
          expect(next[slice]).toBe(everySliceHeld[slice]);
    },
  );
});
