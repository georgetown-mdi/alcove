import { describe, expect, test } from "vitest";

import { CONFIRMING_PROTOCOL_STAGE_ID } from "@alcove/exchange/exchange";
import { ProcessState } from "@alcove/psi/participant";
import { SINGLE_PASS_STAGE_IDS } from "@alcove/psi/singlePassLink";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { minimalPreparedExchange } from "@alcove/exchange/testing/minimalExchange";

import {
  BEFORE_START_STAGE_ID,
  DONE_STAGE_ID,
  FINISHING_RECORD_TEXT,
  SCHEDULE_STEP_LABEL,
  acceptorTimelineSteps,
  awaitingPartner,
  currentStageLabel,
  initialRun,
  matchingKeyCount,
  partnerProgressLabel,
  progressPercent,
  psiProgressLabel,
  runWithCompletion,
  runWithFailure,
  runWithFinishingRecord,
  runWithOwnProgress,
  runWithPartnerProgress,
  runWithPartnerWait,
  runWithPsiProgress,
  runWithStage,
  runWithStages,
  stageHistoryRows,
  stageIsKnown,
  stagesFor,
  timeOfDayLabel,
  timelineSteps,
} from "@exchange/exchangeRun";
import { WAITING_STAGE_ID } from "@psi/waitingStage";

import type { PsiOperation, PsiProgress } from "@alcove/psi/participant";
import type { ExchangeRun } from "@exchange/exchangeRun";
import type { PreparedExchange } from "@alcove/exchange/exchange";

// stagesFor and describeExchangeStages beneath it read only the linkage terms
// off the prepared exchange, so a terms-only stand-in exercises the real
// stage-tree derivation without preparing a full exchange.
function preparedWith(
  linkageStrategy: "cascade" | "single-pass",
  keyCount: number,
): PreparedExchange {
  return minimalPreparedExchange({
    linkageTerms: {
      ...getDefaultLinkageTerms("Exchange-run fixture"),
      linkageStrategy,
      linkageKeys: Array.from({ length: keyCount }, (_, i) => ({
        name: `key ${i + 1}`,
        elements: [],
      })),
    },
  });
}

function states(run: ExchangeRun): Array<string> {
  return timelineSteps(run).map((step) => `${step.label}:${step.state}`);
}

describe("stage trees", () => {
  test("the full tree has pre-stages, protocol stages, and done", () => {
    const stages = stagesFor(preparedWith("cascade", 2));
    expect(stages.map((stage) => stage.id)).toEqual([
      BEFORE_START_STAGE_ID,
      WAITING_STAGE_ID,
      CONFIRMING_PROTOCOL_STAGE_ID,
      "stage 1 / 2",
      "stage 2 / 2",
      DONE_STAGE_ID,
    ]);
    expect(stages[1].label).toBe("Waiting for your partner");
    expect(stages[3].label).toBe("Matching records (key 1 of 2)");
  });

  test("a single-pass tree has no per-key stages", () => {
    const ids = stagesFor(preparedWith("single-pass", 3)).map(
      (stage) => stage.id,
    );
    expect(ids).toEqual([
      BEFORE_START_STAGE_ID,
      WAITING_STAGE_ID,
      CONFIRMING_PROTOCOL_STAGE_ID,
      DONE_STAGE_ID,
    ]);
  });
});

describe("the timeline advances on stage events", () => {
  const at = (minute: number) => new Date(2026, 6, 8, 14, minute);

  function runToWaiting(): ExchangeRun {
    const seeded = runWithStages(
      initialRun(),
      stagesFor(preparedWith("cascade", 2)),
    );
    return runWithStage(seeded, WAITING_STAGE_ID, at(32));
  }

  test("before and while waiting, Share is the current step", () => {
    expect(states(initialRun())).toEqual([
      "Share:current",
      "Partner accepts:pending",
      "Check settings:pending",
      "Match records:pending",
      "Done:pending",
    ]);
    const waiting = runToWaiting();
    expect(states(waiting)[0]).toBe("Share:current");
    expect(awaitingPartner(waiting)).toBe(true);
    expect(currentStageLabel(waiting)).toBe("Waiting for your partner");
  });

  test("a protocol stage flips Share and Partner accepts to done at once", () => {
    const confirming = runWithStage(
      runToWaiting(),
      CONFIRMING_PROTOCOL_STAGE_ID,
      at(39),
    );
    expect(states(confirming)).toEqual([
      "Share:done",
      "Partner accepts:done",
      "Check settings:current",
      "Match records:pending",
      "Done:pending",
    ]);
    expect(awaitingPartner(confirming)).toBe(false);
  });

  test("the per-key stages sit under Match records", () => {
    const linking = runWithStage(
      runWithStage(runToWaiting(), CONFIRMING_PROTOCOL_STAGE_ID, at(39)),
      "stage 2 / 2",
      at(43),
    );
    expect(states(linking)[3]).toBe("Match records:current");
    expect(currentStageLabel(linking)).toBe("Matching records (key 2 of 2)");
  });

  test("completion finishes every step and pins the finish instant", () => {
    const done = runWithCompletion(
      runWithStage(runToWaiting(), CONFIRMING_PROTOCOL_STAGE_ID, at(39)),
      at(47),
    );
    expect(states(done)).toEqual([
      "Share:done",
      "Partner accepts:done",
      "Check settings:done",
      "Match records:done",
      "Done:done",
    ]);
    expect(done.finishedAt).toEqual(at(47));
    expect(progressPercent(done)).toBe(100);
    expect(currentStageLabel(done)).toBe("Done");
  });

  test("a run the console conducts ends on Schedule it, current once the run is done", () => {
    const scheduled = (run: ExchangeRun) =>
      timelineSteps(run, true).map((step) => `${step.label}:${step.state}`);
    expect(scheduled(runToWaiting()).at(-1)).toBe(
      `${SCHEDULE_STEP_LABEL}:pending`,
    );
    const done = runWithCompletion(
      runWithStage(runToWaiting(), CONFIRMING_PROTOCOL_STAGE_ID, at(39)),
      at(47),
    );
    expect(scheduled(done)).toEqual([
      "Share:done",
      "Partner accepts:done",
      "Check settings:done",
      "Match records:done",
      "Done:done",
      `${SCHEDULE_STEP_LABEL}:current`,
    ]);
  });

  test("the done stage id arriving as a stage event does not finish the run", () => {
    // `@alcove/psi`'s single-pass path emits the terminal stage id as an
    // ordinary stage event, with the payload exchange and the result still to
    // come, so the label, the timeline, the progress bar and the finish instant
    // all hang on the result event.
    const running = runWithStage(
      runToWaiting(),
      CONFIRMING_PROTOCOL_STAGE_ID,
      at(39),
    );
    const staged = runWithStage(running, DONE_STAGE_ID, at(44));
    expect(staged.finishedAt).toBeUndefined();
    expect(currentStageLabel(staged)).toBe("Checking settings match");
    expect(states(staged)[4]).toBe("Done:pending");
    expect(progressPercent(staged)).toBe(40);
    const completed = runWithCompletion(staged, at(47));
    expect(completed.finishedAt).toEqual(at(47));
    expect(currentStageLabel(completed)).toBe("Done");
    expect(progressPercent(completed)).toBe(100);
  });

  test("under single-pass, Match records completes without ever being current", () => {
    const seeded = runWithStages(
      initialRun(),
      stagesFor(preparedWith("single-pass", 3)),
    );
    const confirming = runWithStage(
      runWithStage(seeded, WAITING_STAGE_ID, at(32)),
      CONFIRMING_PROTOCOL_STAGE_ID,
      at(39),
    );
    expect(states(confirming)[3]).toBe("Match records:pending");
    expect(states(runWithCompletion(confirming, at(41)))[3]).toBe(
      "Match records:done",
    );
  });

  test("a wait before the exchange's own stages are known names the wait and leaves the bar empty", () => {
    const waiting = runWithStage(initialRun(), WAITING_STAGE_ID, new Date());
    expect(currentStageLabel(waiting)).toBe("Waiting for your partner");
    expect(progressPercent(waiting)).toBe(0);
    // The CLI's own list names no waiting stage, and arrives once it is over.
    const adopted = runWithStages(waiting, [
      {
        id: CONFIRMING_PROTOCOL_STAGE_ID,
        label: "Confirming protocol",
        state: ProcessState.Working,
      },
    ]);
    const confirming = runWithStage(
      adopted,
      CONFIRMING_PROTOCOL_STAGE_ID,
      new Date(),
    );
    expect(currentStageLabel(confirming)).toBe("Checking settings match");
    expect(confirming.visits.map(({ label }) => label)).toEqual([
      "Getting ready",
      "Waiting for your partner",
      "Checking settings match",
    ]);
  });

  test("progress tracks the stage's position through the tree", () => {
    const waiting = runToWaiting();
    expect(progressPercent(initialRun())).toBe(0);
    expect(progressPercent(waiting)).toBe(20);
    expect(progressPercent(runWithStage(waiting, "stage 2 / 2", at(43)))).toBe(
      80,
    );
  });
});

describe("the visit history", () => {
  const at = (minute: number) => new Date(2026, 6, 8, 14, minute);

  test("advancing closes the open visit with its completion time", () => {
    const seeded = runWithStages(
      initialRun(),
      stagesFor(preparedWith("cascade", 2)),
    );
    const run = runWithStage(
      runWithStage(seeded, WAITING_STAGE_ID, at(32)),
      CONFIRMING_PROTOCOL_STAGE_ID,
      at(39),
    );
    expect(run.visits).toEqual([
      {
        id: BEFORE_START_STAGE_ID,
        label: "Getting ready",
        completedAt: at(32),
      },
      {
        id: WAITING_STAGE_ID,
        label: "Waiting for your partner",
        completedAt: at(39),
      },
      { id: CONFIRMING_PROTOCOL_STAGE_ID, label: "Checking settings match" },
    ]);
  });

  test("a re-emitted stage id does not duplicate a history row", () => {
    const waiting = runWithStage(initialRun(), WAITING_STAGE_ID, at(32));
    expect(runWithStage(waiting, WAITING_STAGE_ID, at(33))).toBe(waiting);
  });

  test("a single-pass run holds one done row, closed at completion", () => {
    const seeded = runWithStages(
      initialRun(),
      stagesFor(preparedWith("single-pass", 3)),
    );
    const confirming = runWithStage(
      runWithStage(seeded, WAITING_STAGE_ID, at(32)),
      CONFIRMING_PROTOCOL_STAGE_ID,
      at(39),
    );
    // The stage event `@alcove/psi`'s single-pass path emits at the end of
    // linkage.
    expect(runWithStage(confirming, DONE_STAGE_ID, at(44))).toBe(confirming);
    const completed = runWithCompletion(confirming, at(47));
    expect(completed.visits).toEqual([
      {
        id: BEFORE_START_STAGE_ID,
        label: "Getting ready",
        completedAt: at(32),
      },
      {
        id: WAITING_STAGE_ID,
        label: "Waiting for your partner",
        completedAt: at(39),
      },
      {
        id: CONFIRMING_PROTOCOL_STAGE_ID,
        label: "Checking settings match",
        completedAt: at(47),
      },
      { id: DONE_STAGE_ID, label: "Done", completedAt: at(47) },
    ]);
  });

  test("a cascade run holds one done row, closed at completion", () => {
    const seeded = runWithStages(
      initialRun(),
      stagesFor(preparedWith("cascade", 2)),
    );
    const linking = runWithStage(
      runWithStage(
        runWithStage(seeded, WAITING_STAGE_ID, at(32)),
        CONFIRMING_PROTOCOL_STAGE_ID,
        at(39),
      ),
      "stage 2 / 2",
      at(43),
    );
    const completed = runWithCompletion(linking, at(47));
    expect(completed.visits.map((visit) => visit.id)).toEqual([
      BEFORE_START_STAGE_ID,
      WAITING_STAGE_ID,
      CONFIRMING_PROTOCOL_STAGE_ID,
      "stage 2 / 2",
      DONE_STAGE_ID,
    ]);
    expect(
      completed.visits.every((visit) => visit.completedAt !== undefined),
    ).toBe(true);
  });

  test("the rows list all the matching keys as one, done when the last one is", () => {
    const keys = 30;
    let run = runWithStage(
      runWithStages(initialRun(), stagesFor(preparedWith("cascade", keys))),
      CONFIRMING_PROTOCOL_STAGE_ID,
      at(1),
    );
    expect(matchingKeyCount(run)).toBe(keys);
    for (let key = 1; key <= keys; key++)
      run = runWithStage(run, `stage ${key} / ${keys}`, at(1 + key));
    expect(stageHistoryRows(run).map(({ label }) => label)).toEqual([
      "Getting ready",
      "Checking settings match",
      "Matching records",
    ]);
    expect(stageHistoryRows(run).at(-1)?.completedAt).toBeUndefined();

    const completed = stageHistoryRows(runWithCompletion(run, at(40)));
    expect(
      completed.map(({ label, completedAt }) => [label, completedAt]),
    ).toEqual([
      ["Getting ready", at(1)],
      ["Checking settings match", at(2)],
      ["Matching records", at(40)],
      ["Done", at(40)],
    ]);
  });

  test("a single-pass run counts no keys and lists each of its stages", () => {
    const run = runWithStage(
      runWithStage(
        runWithStages(initialRun(), stagesFor(preparedWith("single-pass", 3))),
        SINGLE_PASS_STAGE_IDS.encryptingOwnData,
        at(1),
      ),
      SINGLE_PASS_STAGE_IDS.identifyingSharedValues,
      at(2),
    );
    expect(matchingKeyCount(run)).toBe(0);
    expect(stageHistoryRows(run)).toEqual(run.visits);
  });

  test("a stage id outside the tree is treated as mid-protocol with itself as label", () => {
    const run = runWithStage(initialRun(), "surprise stage", at(32));
    expect(currentStageLabel(run)).toBe("surprise stage");
    expect(states(run)[3]).toBe("Match records:current");
  });

  test("a stage id outside the tree holds the bar at the last known stage", () => {
    const seeded = runWithStages(
      initialRun(),
      stagesFor(preparedWith("cascade", 2)),
    );
    const waiting = runWithStage(seeded, WAITING_STAGE_ID, at(32));
    expect(progressPercent(waiting)).toBe(20);
    expect(
      progressPercent(runWithStage(waiting, "surprise stage", at(33))),
    ).toBe(20);
  });

  test("failure freezes the run where it stands", () => {
    const waiting = runWithStage(initialRun(), WAITING_STAGE_ID, at(32));
    const failed = runWithFailure(waiting);
    expect(failed.failed).toBe(true);
    expect(failed.stageId).toBe(WAITING_STAGE_ID);
    expect(states(failed)).toEqual(states(waiting));
  });

  test("completion times render as a time of day", () => {
    expect(timeOfDayLabel(at(43))).toBe("2:43 PM");
  });
});

describe("the acceptor timeline and labels", () => {
  const at = (minute: number) => new Date(2026, 6, 8, 14, minute);

  function acceptorStates(run: ExchangeRun): Array<string> {
    return acceptorTimelineSteps(run).map(
      (step) => `${step.label}:${step.state}`,
    );
  }

  function acceptorToWaiting(): ExchangeRun {
    const seeded = runWithStages(
      initialRun("acceptor"),
      stagesFor(preparedWith("cascade", 2), "acceptor"),
    );
    return runWithStage(seeded, WAITING_STAGE_ID, at(32));
  }

  test("the acceptor's waiting stage is labelled 'Connecting to your partner'", () => {
    const stages = stagesFor(preparedWith("cascade", 2), "acceptor");
    expect(stages[1].label).toBe("Connecting to your partner");
    // The initial-run tree (before prepare) has the same acceptor label.
    expect(currentStageLabel(acceptorToWaiting())).toBe(
      "Connecting to your partner",
    );
  });

  test("the acceptor rail is four steps: Connect, Check settings, Match records, Done", () => {
    expect(
      acceptorTimelineSteps(initialRun("acceptor")).map((step) => step.label),
    ).toEqual(["Connect", "Check settings", "Match records", "Done"]);
  });

  test("Connect stays current through before-start and the connecting wait", () => {
    expect(acceptorStates(initialRun("acceptor"))).toEqual([
      "Connect:current",
      "Check settings:pending",
      "Match records:pending",
      "Done:pending",
    ]);
    expect(acceptorStates(acceptorToWaiting())[0]).toBe("Connect:current");
  });

  test("a protocol stage flips Connect to done and Check settings to current", () => {
    const confirming = runWithStage(
      acceptorToWaiting(),
      CONFIRMING_PROTOCOL_STAGE_ID,
      at(39),
    );
    expect(acceptorStates(confirming)).toEqual([
      "Connect:done",
      "Check settings:current",
      "Match records:pending",
      "Done:pending",
    ]);
  });

  test("the per-key stages sit under Match records", () => {
    const linking = runWithStage(
      runWithStage(acceptorToWaiting(), CONFIRMING_PROTOCOL_STAGE_ID, at(39)),
      "stage 2 / 2",
      at(43),
    );
    expect(acceptorStates(linking)[2]).toBe("Match records:current");
    expect(currentStageLabel(linking)).toBe("Matching records (key 2 of 2)");
  });

  test("completion finishes every acceptor step", () => {
    const done = runWithCompletion(
      runWithStage(acceptorToWaiting(), CONFIRMING_PROTOCOL_STAGE_ID, at(39)),
      at(47),
    );
    expect(acceptorStates(done)).toEqual([
      "Connect:done",
      "Check settings:done",
      "Match records:done",
      "Done:done",
    ]);
    expect(currentStageLabel(done)).toBe("Done");
  });

  test("the inviter's waiting label is unchanged by the acceptor parameterization", () => {
    expect(stagesFor(preparedWith("cascade", 2))[1].label).toBe(
      "Waiting for your partner",
    );
    expect(
      currentStageLabel(runWithStage(initialRun(), WAITING_STAGE_ID, at(32))),
    ).toBe("Waiting for your partner");
  });
});

describe("single-pass stage labels", () => {
  const at = (minute: number) => new Date(2026, 6, 8, 14, minute);

  function singlePassConfirming(): ExchangeRun {
    const seeded = runWithStages(
      initialRun(),
      stagesFor(preparedWith("single-pass", 3)),
    );
    return runWithStage(
      runWithStage(seeded, WAITING_STAGE_ID, at(32)),
      CONFIRMING_PROTOCOL_STAGE_ID,
      at(39),
    );
  }

  function labelOf(stageId: string): string {
    return currentStageLabel(
      runWithStage(singlePassConfirming(), stageId, at(41)),
    );
  }

  test("each encryption stage has its own display label", () => {
    expect(labelOf(SINGLE_PASS_STAGE_IDS.encryptingOwnData)).toBe(
      "Encrypting your data",
    );
    expect(labelOf(SINGLE_PASS_STAGE_IDS.encryptingPartnerData)).toBe(
      "Encrypting your partner's data",
    );
  });

  test("the matching stage has its own display label", () => {
    expect(labelOf(SINGLE_PASS_STAGE_IDS.identifyingSharedValues)).toBe(
      "Finding matches",
    );
  });

  test("the history rows hold the labels, not the raw ids", () => {
    const encrypting = runWithStage(
      singlePassConfirming(),
      SINGLE_PASS_STAGE_IDS.encryptingOwnData,
      at(41),
    );
    const matching = runWithStage(
      encrypting,
      SINGLE_PASS_STAGE_IDS.identifyingSharedValues,
      at(44),
    );
    expect(matching.visits.slice(3)).toEqual([
      {
        id: SINGLE_PASS_STAGE_IDS.encryptingOwnData,
        label: "Encrypting your data",
        completedAt: at(44),
      },
      {
        id: SINGLE_PASS_STAGE_IDS.identifyingSharedValues,
        label: "Finding matches",
      },
    ]);
  });

  test("the cascade's per-key and confirmation labels are unchanged", () => {
    const seeded = runWithStages(
      initialRun(),
      stagesFor(preparedWith("cascade", 2)),
    );
    const confirming = runWithStage(
      seeded,
      CONFIRMING_PROTOCOL_STAGE_ID,
      at(39),
    );
    expect(currentStageLabel(confirming)).toBe("Checking settings match");
    expect(
      currentStageLabel(runWithStage(confirming, "stage 1 / 2", at(41))),
    ).toBe("Matching records (key 1 of 2)");
  });

  test("an unlabelled stage id renders the id, and an empty one a readable label", () => {
    expect(labelOf("surprise stage")).toBe("surprise stage");
    expect(labelOf("   ")).toBe("Working");
  });

  test("only a stage neither the tree nor the labels name is unknown", () => {
    const run = singlePassConfirming();
    expect(stageIsKnown(run, CONFIRMING_PROTOCOL_STAGE_ID)).toBe(true);
    expect(stageIsKnown(run, SINGLE_PASS_STAGE_IDS.encryptingPartnerData)).toBe(
      true,
    );
    expect(stageIsKnown(run, "surprise stage")).toBe(false);
  });
});

describe("PSI progress", () => {
  const startedAt = new Date(2026, 6, 8, 14, 30, 0);
  const secondsLater = (seconds: number) =>
    new Date(startedAt.getTime() + seconds * 1000);

  function started(operation: PsiOperation, elements: number): PsiProgress {
    return { operation, elements, state: "started" };
  }

  function running(
    stageId: string,
    operation: PsiOperation,
    elements: number,
  ): ExchangeRun {
    const seeded = runWithStages(
      initialRun(),
      stagesFor(preparedWith("single-pass", 3)),
    );
    return runWithPsiProgress(
      runWithStage(seeded, stageId, startedAt),
      started(operation, elements),
      startedAt,
    );
  }

  test("no line before the first report", () => {
    expect(psiProgressLabel(initialRun(), startedAt)).toBeUndefined();
  });

  function progressed(processed: number): PsiProgress {
    return {
      operation: "createServerSetup",
      elements: 10_000,
      state: "progress",
      processed,
    };
  }

  test("the line says the step is working until its reports support a time left", () => {
    const opened = running(
      SINGLE_PASS_STAGE_IDS.encryptingOwnData,
      "createServerSetup",
      10_000,
    );
    expect(psiProgressLabel(opened, secondsLater(4))).toBe(
      "Step 1 of 2, working",
    );
    const reported = runWithPsiProgress(
      runWithPsiProgress(opened, progressed(1000), secondsLater(600)),
      progressed(2000),
      secondsLater(1200),
    );
    expect(psiProgressLabel(reported, secondsLater(1200))).toBe(
      "Step 1 of 2, about 1 h 20 min left",
    );
    // The reports stop.
    expect(psiProgressLabel(reported, secondsLater(1800))).toBe(
      "Step 1 of 2, about 1 h 20 min left",
    );
    expect(psiProgressLabel(reported, secondsLater(7200))).toBe(
      "Step 1 of 2, still working",
    );
    // The next operation starts with none of those reports.
    const next = runWithPsiProgress(
      reported,
      started("processClientRequest", 990),
      secondsLater(7200),
    );
    expect(psiProgressLabel(next, secondsLater(7202))).toBe(
      "Step 2 of 2, working",
    );
  });

  test("a run over several linkage keys names the key", () => {
    const seeded = runWithStages(
      initialRun(),
      stagesFor(preparedWith("cascade", 3)),
    );
    const run = runWithPsiProgress(
      runWithStage(seeded, "stage 2 / 3", startedAt),
      started("processClientRequest", 40),
      startedAt,
    );
    expect(psiProgressLabel(run, secondsLater(9))).toBe(
      "Key 2 of 3, step 2 of 2, working",
    );
  });

  test("a settled report closes the line", () => {
    const run = running(
      SINGLE_PASS_STAGE_IDS.encryptingOwnData,
      "createServerSetup",
      1204,
    );
    for (const state of ["finished", "failed"] as const) {
      const settled = runWithPsiProgress(
        run,
        {
          operation: "createServerSetup",
          elements: 1204,
          state,
          durationMs: 4,
        },
        secondsLater(4),
      );
      expect(psiProgressLabel(settled, secondsLater(5))).toBeUndefined();
    }
  });

  test("a settle report with no line open leaves the run untouched", () => {
    const run = initialRun();
    expect(
      runWithPsiProgress(
        run,
        {
          operation: "createServerSetup",
          elements: 1204,
          state: "finished",
          durationMs: 4,
        },
        startedAt,
      ),
    ).toBe(run);
  });

  test("completion and failure both close the line", () => {
    const run = running(
      SINGLE_PASS_STAGE_IDS.encryptingOwnData,
      "createServerSetup",
      1204,
    );
    expect(
      psiProgressLabel(
        runWithCompletion(run, secondsLater(6)),
        secondsLater(7),
      ),
    ).toBeUndefined();
    expect(
      psiProgressLabel(runWithFailure(run), secondsLater(7)),
    ).toBeUndefined();
  });

  test("a mid-operation count with no line open leaves the run untouched", () => {
    const run = initialRun();
    expect(
      runWithPsiProgress(
        run,
        {
          operation: "createServerSetup",
          elements: 1204,
          state: "progress",
          processed: 400,
        },
        startedAt,
      ),
    ).toBe(run);
  });
});

describe("this party's own progress on a console run", () => {
  const at = new Date(2026, 6, 8, 14, 30, 0);
  const shown = runWithOwnProgress(initialRun(), {
    step: "first",
    key: 2,
    keys: 3,
    minutesLeft: 40,
  });

  test("nothing shows before the CLI states a time, then the CLI's own words", () => {
    expect(psiProgressLabel(initialRun(), at)).toBeUndefined();
    expect(psiProgressLabel(shown, at)).toBe(
      "Key 2 of 3, step 1 of 2, about 40 min left",
    );
    expect(
      psiProgressLabel(runWithOwnProgress(shown, { step: "second" }), at),
    ).toBe("Step 2 of 2, still working");
  });

  test("a clear, completion and failure each take the line off", () => {
    for (const ended of [
      runWithOwnProgress(shown, undefined),
      runWithCompletion(shown, at),
      runWithFailure(shown),
    ])
      expect(psiProgressLabel(ended, at)).toBeUndefined();
    const run = initialRun();
    expect(runWithOwnProgress(run, undefined)).toBe(run);
  });

  test("the partner's line waits while this party's own shows", () => {
    const both = runWithPartnerProgress(shown, 40);
    expect(partnerProgressLabel(both)).toBeUndefined();
    expect(partnerProgressLabel(runWithOwnProgress(both, undefined))).toBe(
      "Waiting for your partner: their current calculation is 40% done",
    );
  });
});

describe("a stopped run that is saving its record", () => {
  const at = new Date(2026, 6, 8, 14, 30, 0);
  const staged = runWithStage(initialRun(), "stage 1 / 2", at);
  const busy = runWithPartnerProgress(
    runWithOwnProgress(staged, { step: "second", minutesLeft: 5 }),
    40,
  );
  const finishing = runWithFinishingRecord(busy);

  test("says so in place of its stage, its own step and its partner's", () => {
    expect(currentStageLabel(finishing)).toBe("Stopping");
    expect(partnerProgressLabel(finishing)).toBe(FINISHING_RECORD_TEXT);
    expect(psiProgressLabel(finishing, at)).toBeUndefined();
  });

  test("stops saying so once the run ends, however it ends", () => {
    const failed = runWithFailure(finishing);
    expect(currentStageLabel(failed)).toBe(currentStageLabel(staged));
    expect(partnerProgressLabel(failed)).toBeUndefined();
    const done = runWithCompletion(finishing, at);
    expect(currentStageLabel(done)).toBe("Done");
    expect(partnerProgressLabel(done)).toBeUndefined();
  });
});

describe("the partner's progress", () => {
  const at = new Date(2026, 6, 8, 14, 30, 0);
  const waiting = (): ExchangeRun =>
    runWithStage(
      runWithStages(initialRun(), stagesFor(preparedWith("single-pass", 3))),
      SINGLE_PASS_STAGE_IDS.encryptingPartnerData,
      at,
    );

  test("a figure is stated, and a clear removes it", () => {
    const shown = runWithPartnerProgress(waiting(), 40);
    expect(partnerProgressLabel(shown)).toBe(
      "Waiting for your partner: their current calculation is 40% done",
    );
    expect(
      partnerProgressLabel(runWithPartnerProgress(shown, undefined)),
    ).toBeUndefined();
  });

  test("a wait on a partner that sends no progress is stated with no time, until it ends", () => {
    const run = runWithPartnerWait(waiting(), true);
    expect(partnerProgressLabel(run)).toBe("Waiting for your partner");
    for (const ended of [
      runWithPartnerWait(run, false),
      runWithCompletion(run, at),
      runWithFailure(run),
      runWithPsiProgress(
        run,
        { operation: "createServerSetup", elements: 10, state: "started" },
        at,
      ),
    ])
      expect(partnerProgressLabel(ended)).toBeUndefined();
    expect(partnerProgressLabel(runWithPartnerProgress(run, 40))).toBe(
      "Waiting for your partner: their current calculation is 40% done",
    );
  });

  test("a figure of 0 reads as a calculation that has started", () => {
    expect(partnerProgressLabel(runWithPartnerProgress(waiting(), 0))).toBe(
      "Waiting for your partner: their current calculation has started",
    );
  });

  test("an unchanged figure, or a clear with none shown, leaves the run untouched", () => {
    const shown = runWithPartnerProgress(waiting(), 40);
    expect(runWithPartnerProgress(shown, 40)).toBe(shown);
    const run = waiting();
    expect(runWithPartnerProgress(run, undefined)).toBe(run);
  });

  test.each([101, -1, 4.5, Number.NaN, "42" as unknown as number])(
    "a figure of %s clears the figure rather than being stated",
    (percent) => {
      const run = runWithPartnerProgress(
        runWithPartnerProgress(waiting(), 40),
        percent,
      );
      expect(run.partnerPercent).toBeUndefined();
      expect(partnerProgressLabel(run)).toBeUndefined();
      expect(
        partnerProgressLabel({ ...waiting(), partnerPercent: percent }),
      ).toBeUndefined();
    },
  );

  test("this party's own operation, a stage change, completion and failure each take the figure off", () => {
    const shown = runWithPartnerProgress(waiting(), 40);
    const running = runWithPsiProgress(
      shown,
      { operation: "createServerSetup", elements: 10, state: "started" },
      at,
    );
    expect(partnerProgressLabel(running)).toBeUndefined();
    expect(
      runWithStage(shown, SINGLE_PASS_STAGE_IDS.identifyingSharedValues, at)
        .partnerPercent,
    ).toBeUndefined();
    expect(runWithCompletion(shown, at).partnerPercent).toBeUndefined();
    expect(runWithFailure(shown).partnerPercent).toBeUndefined();
  });
});
