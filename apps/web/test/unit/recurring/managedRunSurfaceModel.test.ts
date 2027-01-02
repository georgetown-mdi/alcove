import { describe, expect, test } from "vitest";

import {
  MANAGED_RUN_INITIAL,
  managedRunReducer,
} from "@recurring/managedRunModel";
import {
  MANAGED_RUN_SURFACE_INITIAL,
  managedRunInputSource,
  managedRunSurfaceReducer,
  managedSurfaceView,
} from "@recurring/managedRunSurfaceModel";
import { MANAGED_EXPORTS_INITIAL } from "@recurring/managedRunExportModel";
import { MANAGED_LOAD_INITIAL } from "@recurring/managedRunLoadModel";
import { MANAGED_RECOVERY_INITIAL } from "@recurring/managedRunRecoveryModel";
import { MANAGED_STORE_READS_INITIAL } from "@recurring/managedSurfaceReadsModel";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";
import { termsChangeTakenOnFailure } from "@recurring/managedRunLaunchModel";

import { managedRecordFixture } from "../../utils/managedRecordFixture";

import type {
  ManagedLoadState,
  ManagedRunnableLoad,
} from "@recurring/managedRunLoadModel";
import type {
  ManagedRunAction,
  ManagedRunState,
} from "@recurring/managedRunModel";
import type {
  ManagedRunInputChoices,
  ManagedRunSurfaceAction,
  ManagedRunSurfaceState,
  ManagedSurfaceViewInputs,
} from "@recurring/managedRunSurfaceModel";
import type { ManagedBackupMarker } from "@psi/managed/managedBackupState";
import type { ManagedReinvite } from "@psi/managed/managedReinvite";
import type { RunOutputs } from "@psi/runOutputs";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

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

const RAISED_AT = "2026-07-10T09:00:00.000Z";

const OUTPUTS: RunOutputs = {
  kind: "matched",
  resultsUrl: "blob:results",
  matchedRecordCount: 2,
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

/** A visit that granted a confirmation and has everything else as it started. */
const grantedVisit = foldSurface([
  { type: "confirmation-granted", runNumber: 1 },
]);

describe("the surface's reducer", () => {
  test("starts with no recovery", () => {
    expect(MANAGED_RUN_SURFACE_INITIAL.recovery).toBe(MANAGED_RECOVERY_INITIAL);
  });

  test("a run start resets the last run's recovery", () => {
    const recovered = foldSurface(
      [
        { type: "reinvite-started", site: "recovery" },
        { type: "reinvite-composed", reinvite: REINVITE, record: ROTATED },
      ],
      grantedVisit,
    );
    const restarted = foldSurface([{ type: "run-started" }], recovered);
    expect(restarted.recovery.confirmationGrantedFor).toBeUndefined();
    expect(restarted.recovery.reinvite.composed).toBeUndefined();
  });

  test("a composed re-invite keeps the invitation", () => {
    const composed = foldSurface(
      [
        { type: "reinvite-started", site: "recovery" },
        { type: "reinvite-composed", reinvite: REINVITE, record: ROTATED },
      ],
      grantedVisit,
    );
    expect(composed.recovery.reinvite.composed).toBe(REINVITE);
  });
});

describe("the surface's reducer and the record load", () => {
  const loadedVisit: ManagedRunSurfaceState = {
    ...MANAGED_RUN_SURFACE_INITIAL,
    load: RUNNABLE_LOAD,
  };

  test("starts with the first read under way", () => {
    expect(MANAGED_RUN_SURFACE_INITIAL.load).toBe(MANAGED_LOAD_INITIAL);
    expect(
      managedSurfaceView({
        ...MANAGED_RUN_SURFACE_INITIAL,
        run: MANAGED_RUN_INITIAL,
      }),
    ).toBe("loading");
  });

  test("a composed re-invite adopts the rotated record", () => {
    const composed = foldSurface(
      [
        { type: "reinvite-started", site: "recovery" },
        { type: "reinvite-composed", reinvite: REINVITE, record: ROTATED },
      ],
      loadedVisit,
    );
    expect(composed.load).toEqual({ ...RUNNABLE_LOAD, record: ROTATED });
  });

  test("a standing clear adopts the record it wrote", () => {
    const cleared = foldSurface(
      [
        { type: "standing-clear-started" },
        { type: "standing-cleared", since: RAISED_AT, record: ROTATED },
      ],
      { ...grantedVisit, load: RUNNABLE_LOAD },
    );
    expect(cleared.load).toEqual({ ...RUNNABLE_LOAD, record: ROTATED });
    expect(cleared.recovery.standing.clearedSince).toBe(RAISED_AT);
  });

  test("a load event leaves the recovery as it was", () => {
    for (const action of [
      { type: "record-read-requested" },
      { type: "record-adopted", record: ROTATED },
      { type: "local-state-reloaded", localState: undefined },
      { type: "record-read-failed" },
    ] satisfies ReadonlyArray<ManagedRunSurfaceAction>) {
      const next = managedRunSurfaceReducer(grantedVisit, action);
      expect(next.recovery).toBe(grantedVisit.recovery);
    }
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
    expect(managedSurfaceView({ ...exported, run: MANAGED_RUN_INITIAL })).toBe(
      "run",
    );
  });

  test("an export event leaves the load and the recovery as they were", () => {
    for (const action of [
      { type: "export-started" },
      { type: "export-finished" },
      { type: "export-failed" },
    ] satisfies ReadonlyArray<ManagedRunSurfaceAction>) {
      const next = managedRunSurfaceReducer(grantedVisit, action);
      expect(next.load).toBe(grantedVisit.load);
      expect(next.recovery).toBe(grantedVisit.recovery);
    }
  });
});

describe("the surface's reducer and the store reads", () => {
  test("starts with every read under way", () => {
    expect(MANAGED_RUN_SURFACE_INITIAL.reads).toBe(MANAGED_STORE_READS_INITIAL);
  });

  test("a read lands on the reads alone", () => {
    const read = managedRunSurfaceReducer(grantedVisit, {
      type: "accounting-read",
      read: { kind: "unavailable" },
    });
    expect(read.reads.accounting.read).toEqual({ kind: "unavailable" });
    expect(read.load).toBe(grantedVisit.load);
    expect(read.exports).toBe(grantedVisit.exports);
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

  test("a failed answer keeps its text and leaves the load alone", () => {
    const failed = foldSurface(
      [
        { type: "terms-proposal-started" },
        { type: "terms-proposal-failed", failure: "The store refused it." },
      ],
      grantedVisit,
    );
    expect(failed.termsProposal).toEqual({
      kind: "failed",
      failure: "The store refused it.",
    });
    expect(failed.load).toBe(grantedVisit.load);
  });

  test("a settled answer reads the record again in one step", () => {
    const settled = foldSurface(
      [{ type: "terms-proposal-started" }, { type: "terms-proposal-settled" }],
      { ...grantedVisit, load: RUNNABLE_LOAD },
    );
    expect(settled.termsProposal).toEqual({ kind: "idle" });
    expect(settled.load).toEqual({
      ...RUNNABLE_LOAD,
      reads: RUNNABLE_LOAD.reads + 1,
    });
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
  "run-started": { action: { type: "run-started" }, owns: ["recovery"] },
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
    action: { type: "standing-cleared", since: RAISED_AT, record: ROTATED },
    owns: ["load", "recovery"],
  },
  "standing-clear-superseded": {
    action: { type: "standing-clear-superseded" },
    owns: ["recovery"],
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
    owns: ["load", "recovery"],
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
    owns: ["load", "termsProposal"],
  },
};

describe("the surface's reducer slices", () => {
  const everySliceHeld: ManagedRunSurfaceState = {
    load: RUNNABLE_LOAD,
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
