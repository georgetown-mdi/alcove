import { describe, expect, test } from "vitest";
import { displayText } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  HELD_ID_RUN_NOTICE,
  appendSanitizedRunWarning,
} from "@psi/runWarnings";
import {
  MANAGED_RUN_INITIAL,
  managedRunAwaitingPartner,
  managedRunCompletion,
  managedRunConnectingToPartner,
  managedRunInProgress,
  managedRunLiveFailure,
  managedRunReducer,
  managedRunStoppable,
} from "@recurring/managedRunModel";
import { SFTP_RECONNECTING_RUN_NOTICE } from "@psi/transport/sftpReconnectNotice";
import { termsChangeTakenOnFailure } from "@recurring/managedRunLaunchModel";

import type {
  ManagedRunAction,
  ManagedRunState,
} from "@recurring/managedRunModel";
import type { ResolvedMatching } from "@alcove/linkage-terms/linkageTermsPolicy";
import type { RunOutputs } from "@psi/runOutputs";
import type { ServerRefusalWait } from "@psi/transport/serverRefusalRetry";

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

describe("a wait for the partner", () => {
  const started = fold([{ type: "run-started" }]);

  test("lasts from the run's start until it hears of the partner", () => {
    expect(managedRunAwaitingPartner(MANAGED_RUN_INITIAL)).toBe(false);
    expect(managedRunAwaitingPartner(started)).toBe(true);
    for (const event of [
      { type: "partner-reached" },
      { type: "data-exchange-started" },
      { type: "exchange-ended" },
    ] as const)
      expect(managedRunAwaitingPartner(fold([event], started))).toBe(false);
  });

  test("is not what a run waiting for a server that refused it is doing", () => {
    const wait = { attempt: 2 } as unknown as ServerRefusalWait;
    const refused = fold([{ type: "server-refusal-wait", wait }], started);
    expect(managedRunAwaitingPartner(refused)).toBe(false);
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
});

describe("a stop", () => {
  test("is offered from the start of a run until its exchange is over", () => {
    expect(managedRunStoppable(MANAGED_RUN_INITIAL)).toBe(false);
    const exchanging = fold([
      { type: "run-started" },
      { type: "data-exchange-started" },
    ]);
    expect(managedRunStoppable(exchanging)).toBe(true);
    const ended = fold([{ type: "exchange-ended" }], exchanging);
    expect(managedRunStoppable(ended)).toBe(false);
    expect(managedRunInProgress(ended)).toBe(true);
  });
});

describe("the save of the sign-in a run was given", () => {
  test("that stored it leaves no reason, and is forgotten by the next run", () => {
    const saved = fold([
      { type: "run-started" },
      { type: "sign-in-save-settled", notSaved: undefined },
    ]);
    expect(saved.signInSaveSettled).toBe(true);
    expect(saved.signInNotSaved).toBeUndefined();
    expect(fold([{ type: "run-started" }], saved).signInSaveSettled).toBe(
      false,
    );
  });

  test("that did not is held past the run's end until it is shown, or the next run starts", () => {
    const ended = fold([
      { type: "run-started" },
      { type: "sign-in-save-settled", notSaved: "It was not saved." },
      failedRun(1),
      { type: "run-settled" },
    ]);
    expect(ended.signInNotSaved).toBe("It was not saved.");
    for (const action of [
      { type: "sign-in-not-saved-shown" },
      { type: "run-started" },
    ] satisfies ReadonlyArray<ManagedRunAction>)
      expect(fold([action], ended).signInNotSaved).toBeUndefined();
  });
});

describe("the wait before a server that refused the run is asked again", () => {
  test("is held until it is over, or the exchange is", () => {
    const wait: ServerRefusalWait = {
      refusal: {} as ServerRefusalWait["refusal"],
      retryAt: FINISHED_AT,
      retry: 1,
      stop: () => undefined,
    };
    const waiting = fold([
      { type: "run-started" },
      { type: "server-refusal-wait", wait },
    ]);
    expect(waiting.serverRefusalWait).toBe(wait);
    for (const action of [
      { type: "server-refusal-wait", wait: undefined },
      { type: "exchange-ended" },
    ] satisfies ReadonlyArray<ManagedRunAction>)
      expect(fold([action], waiting).serverRefusalWait).toBeUndefined();
  });
});
