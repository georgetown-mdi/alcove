import {
  CONFIRMING_PROTOCOL_STAGE_ID,
  describeExchangeStages,
} from "@alcove/exchange/exchange";
import {
  KEY_STAGE_ID,
  PARTNER_REACHED_TEXT,
  WAITING_FOR_PARTNER_TEXT,
  partnerProgressText,
  shownStepProgressText,
  stepProgressText,
  withStepReport,
} from "@alcove/exchange/stepTimeLeft";
import {
  SINGLE_PASS_END_MARKER,
  SINGLE_PASS_STAGE_IDS,
} from "@alcove/psi/singlePassLink";
import { ProcessState } from "@alcove/psi/participant";
import { isProgressPercent } from "@alcove/cli-contract";

import { WAITING_STAGE_ID } from "@psi/waitingStage";

import type {
  ShownStepProgress,
  StepReports,
} from "@alcove/exchange/stepTimeLeft";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import type { PsiProgress } from "@alcove/psi/participant";
import type { ResolvedMatching } from "@alcove/linkage-terms/linkageTermsPolicy";
import type { SinglePassStageId } from "@alcove/psi/singlePassLink";
import type { StageDefinition } from "@psi/exchangeLifecycle";

/**
 * The pure model behind the console's post-create flow: the run's stage tree and
 * visit history as the lifecycle reports them, and the view-model builders the
 * protocol timeline, the status panel, and the completion header render from.
 * No React, no I/O -- the tested boundary for "the timeline advances on stage
 * events". Stage ids and labels come from the same lifecycle boundary the current
 * exchange screen renders ({@link describeExchangeStages} plus the owner's
 * pre/done stages), so the Console engine's driver contract later fronts this
 * model unchanged.
 */

export const BEFORE_START_STAGE_ID = "before start";
/** The end marker single-pass linkage emits, so {@link runWithStage} skips it. */
export const DONE_STAGE_ID = SINGLE_PASS_END_MARKER;

/** The two run seats: the inviter (PSI responder that listens) and the acceptor
 * (PSI initiator that dials). The only thing the pure run model varies by role is
 * the waiting-stage label and the top-bar timeline the run drives. */
export type ExchangeSeat = "inviter" | "acceptor";

/** The waiting-stage label each seat shows: the inviter waits for the partner to
 * accept; the acceptor is the one dialing, so it is connecting to the partner. */
const WAITING_STAGE_LABEL: Record<ExchangeSeat, string> = {
  inviter: "Waiting for your partner",
  acceptor: "Connecting to your partner",
};

const GETTING_READY_LABEL = "Getting ready";
const CHECKING_SETTINGS_LABEL = "Checking settings match";
const MATCHING_LABEL = "Matching records";
const MATCHING_ROW_ID = "matching";
const STOPPING_LABEL = "Stopping";

/** What is happening while a stopped run saves its exchange record. */
export const FINISHING_RECORD_TEXT =
  "Closing the connection and saving the exchange record of what this run may " +
  "have sent to your partner. This can take some minutes.";

/** The label the run screen shows for a stage the library describes, so the
 * protocol names the library and the CLI event stream use stay out of the
 * browser's copy. */
function displayStage(stage: StageDefinition): StageDefinition {
  if (stage.id === CONFIRMING_PROTOCOL_STAGE_ID)
    return { ...stage, label: CHECKING_SETTINGS_LABEL };
  const key = KEY_STAGE_ID.exec(stage.id);
  if (key === null) return stage;
  return {
    ...stage,
    label: `Matching records (key ${key[1]} of ${key[2]})`,
  };
}

/** The pre-stages for a seat: the terminal-before-start stage every run opens
 * with, and the waiting stage whose label is the seat's. */
function preStagesFor(seat: ExchangeSeat): Array<StageDefinition> {
  return [
    {
      id: BEFORE_START_STAGE_ID,
      label: GETTING_READY_LABEL,
      state: ProcessState.BeforeStart,
    },
    {
      id: WAITING_STAGE_ID,
      label: WAITING_STAGE_LABEL[seat],
      state: ProcessState.Waiting,
    },
  ];
}

const preStages = preStagesFor("inviter");

const doneStage: StageDefinition = {
  id: DONE_STAGE_ID,
  label: "Done",
  state: ProcessState.Done,
};

/** The stage tree before the prepared exchange exists: the pre-stages, the
 * protocol-confirmation stage every exchange opens with, and the terminal done
 * stage. Replaced wholesale once `prepare` yields the real tree. The seat only
 * sets the waiting-stage label; it defaults to the inviter's. */
function initialStages(seat: ExchangeSeat = "inviter"): Array<StageDefinition> {
  return [
    ...preStagesFor(seat),
    {
      id: CONFIRMING_PROTOCOL_STAGE_ID,
      label: CHECKING_SETTINGS_LABEL,
      state: ProcessState.Working,
    },
    doneStage,
  ];
}

/** The full per-exchange stage tree, built once after prepare: the pre-stages,
 * the protocol stages the prepared exchange declares, and the done stage. The
 * seat only sets the waiting-stage label; it defaults to the inviter's. */
export function stagesFor(
  prepared: PreparedExchange,
  seat: ExchangeSeat = "inviter",
): Array<StageDefinition> {
  return [
    ...preStagesFor(seat),
    ...describeExchangeStages(prepared).map((stage) =>
      displayStage({ ...stage, state: ProcessState.Working }),
    ),
    doneStage,
  ];
}

/** One stage the run has entered: the visit closes (gains `completedAt`) when
 * the run moves on -- the status panel's history rows. */
interface StageVisit {
  id: string;
  label: string;
  completedAt?: Date;
}

/** The run's live state, advanced by the lifecycle's `onStages`/`onStage`/
 * result/error events through the `runWith*` builders below. */
export interface ExchangeRun {
  stages: Array<StageDefinition>;
  /** Set once {@link stages} is this exchange's own tree rather than the short
   * one every run starts with. */
  stagesAdopted?: true;
  stageId: string;
  visits: Array<StageVisit>;
  finishedAt?: Date;
  failed: boolean;
  /** What the two parties' agreed `deduplicate` values resolved to, set from the
   * in-browser driver's protocol-confirmation report, so the running screen
   * states the pair while the run is still going. Unset until that report; a
   * console-conducted run takes the pair off its terminal result instead, where
   * it reaches the completion panel through the run's outputs. */
  matching?: ResolvedMatching;
  /** The PSI crypto operation running right now, set from the in-browser
   * driver's progress reports. Unset whenever none is -- before the first
   * report, between two operations, and once the run ends -- which is what
   * leaves the status panel showing its stage label alone. A console-conducted
   * run sets {@link ownProgress} instead. */
  psiOperation?: StepReports;
  /** What the CLI last stated of this party's step on a console-conducted run.
   * Unset before the step has a time left, between two steps, and once the run
   * ends. */
  ownProgress?: ShownStepProgress;
  /** Set once a WebRTC run's partner is online with no connection to it
   * open. Read only until the first protocol stage begins. */
  partnerReached?: true;
  /** The partner's progress through its current crypto operation, an integer
   * from 0 to 100, while this party waits for it. Unset when the driver clears
   * it, at each stage change, and once the run ends. */
  partnerPercent?: number;
  /** Set while this party waits on a partner that sends no progress. */
  waitingForPartner?: true;
  /** Set while a stopped run closes its connection and writes its exchange
   * record, and unset once it ends. */
  finishingRecord?: true;
}

export function initialRun(seat: ExchangeSeat = "inviter"): ExchangeRun {
  return {
    stages: initialStages(seat),
    stageId: BEFORE_START_STAGE_ID,
    visits: [{ id: BEFORE_START_STAGE_ID, label: GETTING_READY_LABEL }],
    failed: false,
  };
}

/** Adopt the full stage tree the lifecycle emits after prepare. */
export function runWithStages(
  run: ExchangeRun,
  stages: Array<StageDefinition>,
): ExchangeRun {
  return { ...run, stages: stages.map(displayStage), stagesAdopted: true };
}

function closedVisits(visits: Array<StageVisit>, at: Date): Array<StageVisit> {
  return visits.map((visit, index) =>
    index === visits.length - 1 && visit.completedAt === undefined
      ? { ...visit, completedAt: at }
      : visit,
  );
}

/** The label for a stage event whose id holds no text of its own, so that its
 * history row states the run is under way rather than rendering empty. */
const UNNAMED_STAGE_LABEL = "Working";

/** The rows the status panel lists: one for each stage entered, and one for all
 * the matching keys together, done when the last of them is. */
export function stageHistoryRows(run: ExchangeRun): Array<StageVisit> {
  const isKey = (visit: StageVisit) => KEY_STAGE_ID.test(visit.id);
  const lastKey = run.visits.filter(isKey).at(-1);
  return run.visits
    .filter((visit) => !isKey(visit) || visit === lastKey)
    .map((visit) =>
      visit === lastKey
        ? { ...visit, id: MATCHING_ROW_ID, label: MATCHING_LABEL }
        : visit,
    );
}

/** Display labels for the stage events single-pass linkage emits mid-run. A
 * single-pass stage tree enumerates the protocol-confirmation step alone --
 * which encrypt and match stages a party emits follows the role the handshake
 * resolves -- so those rows take their label from here instead of the tree. */
const SINGLE_PASS_STAGE_LABELS = new Map<string, string>(
  Object.entries({
    [SINGLE_PASS_STAGE_IDS.encryptingOwnData]: "Encrypting your data",
    [SINGLE_PASS_STAGE_IDS.encryptingPartnerData]:
      "Encrypting your partner's data",
    [SINGLE_PASS_STAGE_IDS.identifyingSharedValues]: "Finding matches",
  } satisfies Record<SinglePassStageId, string>),
);

/** The label a stage event shows in the status panel and the run history: the
 * stage tree's, then the single-pass label, then the id itself. */
function stageLabel(run: ExchangeRun, stageId: string): string {
  return (
    run.stages.find((stage) => stage.id === stageId)?.label ??
    SINGLE_PASS_STAGE_LABELS.get(stageId) ??
    (stageId.trim() === "" ? UNNAMED_STAGE_LABEL : stageId)
  );
}

/** Whether the stage tree or the single-pass labels name this stage id -- what
 * the status panel's development-only desync warning reports on. */
export function stageIsKnown(run: ExchangeRun, stageId: string): boolean {
  return (
    run.stages.some((stage) => stage.id === stageId) ||
    SINGLE_PASS_STAGE_LABELS.has(stageId)
  );
}

/** Advance to a stage: the open visit closes at `at` and the new stage's visit
 * opens. A repeat of the current stage is a no-op, so a re-emitted stage id
 * cannot duplicate a history row. The terminal done stage belongs to
 * {@link runWithCompletion} alone: single-pass linkage emits `done` as its last
 * stage event with the payload exchange and the result still to come, so the
 * run holds its open stage until the result lands. */
export function runWithStage(
  run: ExchangeRun,
  stageId: string,
  at: Date,
): ExchangeRun {
  if (stageId === run.stageId || stageId === DONE_STAGE_ID) return run;
  return {
    ...withoutPartnerPercent(run),
    stageId,
    visits: [
      ...closedVisits(run.visits, at),
      { id: stageId, label: stageLabel(run, stageId) },
    ],
  };
}

/** Complete the run on the lifecycle's result: the open visit closes, the
 * terminal done stage is entered as its own already-closed visit so the status
 * label's live region announces the final "Done", and the finish instant is
 * recorded for the completion header. */
export function runWithCompletion(run: ExchangeRun, at: Date): ExchangeRun {
  return {
    ...withNothingUnderWay(run),
    stageId: DONE_STAGE_ID,
    visits: [
      ...closedVisits(run.visits, at),
      { id: DONE_STAGE_ID, label: "Done", completedAt: at },
    ],
    finishedAt: at,
  };
}

/** Record what the agreed `deduplicate` values resolved to, reported once at
 * protocol confirmation and read by the running screen. */
export function runWithMatching(
  run: ExchangeRun,
  matching: ResolvedMatching,
): ExchangeRun {
  return { ...run, matching };
}

/** Take one PSI progress report: a `started` report opens the live line on that
 * operation, a `progress` one updates its time left, and a `finished` or
 * `failed` one closes it. Returns the run unchanged where nothing moves, so a
 * settle report with no line open, or a mid-operation count arriving after the
 * line closed, costs no re-render. */
export function runWithPsiProgress(
  run: ExchangeRun,
  progress: PsiProgress,
  at: Date,
): ExchangeRun {
  const running = withStepReport(run.psiOperation, progress, at.getTime());
  if (running === run.psiOperation) return run;
  return running === undefined
    ? withoutPsiOperation(run)
    : { ...run, psiOperation: running };
}

function withoutPsiOperation(run: ExchangeRun): ExchangeRun {
  const { psiOperation: _closed, ...rest } = run;
  return rest;
}

/** Take what the CLI states of this party's own step, or its clear. */
export function runWithOwnProgress(
  run: ExchangeRun,
  shown: ShownStepProgress | undefined,
): ExchangeRun {
  return shown === undefined
    ? withoutOwnProgress(run)
    : { ...run, ownProgress: shown };
}

function withoutOwnProgress(run: ExchangeRun): ExchangeRun {
  if (run.ownProgress === undefined) return run;
  const { ownProgress: _cleared, ...rest } = run;
  return rest;
}

/** Take that the partner is online with no connection to it open yet. */
export function runWithPartnerReached(run: ExchangeRun): ExchangeRun {
  return run.partnerReached === true ? run : { ...run, partnerReached: true };
}

/** Take the partner's progress figure, or its clear. A value that is not an
 * integer from 0 to 100 clears the figure, so nothing else reaches the
 * screen. Returns the run unchanged where nothing moves. */
export function runWithPartnerProgress(
  run: ExchangeRun,
  percent: number | undefined,
): ExchangeRun {
  if (!isProgressPercent(percent)) return withoutPartnerPercent(run);
  return run.partnerPercent === percent
    ? run
    : { ...run, partnerPercent: percent };
}

function withoutPartnerPercent(run: ExchangeRun): ExchangeRun {
  if (run.partnerPercent === undefined) return run;
  const { partnerPercent: _cleared, ...rest } = run;
  return rest;
}

/** Take whether this party is waiting on a partner that sends no progress. */
export function runWithPartnerWait(
  run: ExchangeRun,
  waiting: boolean,
): ExchangeRun {
  return waiting
    ? { ...run, waitingForPartner: true }
    : withoutPartnerWait(run);
}

function withoutPartnerWait(run: ExchangeRun): ExchangeRun {
  if (run.waitingForPartner === undefined) return run;
  const { waitingForPartner: _ended, ...rest } = run;
  return rest;
}

/** The run with no line of its own or its partner's showing. */
function withoutProgressLines(run: ExchangeRun): ExchangeRun {
  return withoutPartnerWait(
    withoutPartnerPercent(withoutOwnProgress(withoutPsiOperation(run))),
  );
}

/** Take that the stopped run is saving its exchange record, which ends every
 * step it had under way. */
export function runWithFinishingRecord(run: ExchangeRun): ExchangeRun {
  return { ...withoutProgressLines(run), finishingRecord: true };
}

/** The run as it ends, with nothing of it under way. */
function withNothingUnderWay(run: ExchangeRun): ExchangeRun {
  const { finishingRecord: _ended, ...rest } = withoutProgressLines(run);
  return rest;
}

/** Mark the run failed: the timeline and history freeze where they stand, the
 * status panel stops presenting the open stage as in flight, and the live PSI
 * line and the partner's figure close -- a run that failed inside an
 * operation, or was cut short of the report settling it, has none running. */
export function runWithFailure(run: ExchangeRun): ExchangeRun {
  return {
    ...withNothingUnderWay(run),
    failed: true,
  };
}

/** One step of the five-step protocol timeline the top bar shows after create. */
interface TimelineStep {
  label: string;
  state: "done" | "current" | "pending";
}

const TIMELINE_LABELS = [
  "Share",
  "Partner accepts",
  "Check settings",
  "Match records",
  "Done",
] as const;

/** The step a console run's timeline ends on. */
export const SCHEDULE_STEP_LABEL = "Schedule it";

/**
 * The top bar's protocol timeline, derived from the run's stage: Share while the
 * exchange waits for the partner, Check settings during the protocol
 * handshake, Match records through the per-key rounds, everything done at
 * completion. "Partner accepts" is a moment rather than a duration, so it is
 * never current -- it flips to done the instant a protocol stage begins.
 * A run the console conducts (`schedules`) ends on Schedule it, current once
 * the run is done: the scheduled job that runs the folder unattended.
 */
export function timelineSteps(
  run: ExchangeRun,
  schedules = false,
): Array<TimelineStep> {
  const current =
    run.stageId === DONE_STAGE_ID
      ? TIMELINE_LABELS.length
      : preStages.some((stage) => stage.id === run.stageId)
        ? 0
        : run.stageId === CONFIRMING_PROTOCOL_STAGE_ID
          ? 2
          : 3;
  const labels: ReadonlyArray<string> = schedules
    ? [...TIMELINE_LABELS, SCHEDULE_STEP_LABEL]
    : TIMELINE_LABELS;
  return labels.map((label, index) => ({
    label,
    state: index < current ? "done" : index === current ? "current" : "pending",
  }));
}

const ACCEPTOR_TIMELINE_LABELS = [
  "Connect",
  "Check settings",
  "Match records",
  "Done",
] as const;

/**
 * The acceptor's top-bar timeline. Unlike the inviter's, it opens at Connect and
 * has no Share or Partner-accepts step -- the acceptor dials, so its timeline never
 * shows a stage it cannot act on. Connect stays current through the pre-stages
 * (before-start and the "Connecting to your partner" wait); a protocol stage
 * flips it to Check settings; the per-key rounds sit under Match records; and
 * everything is done at completion.
 */
export function acceptorTimelineSteps(run: ExchangeRun): Array<TimelineStep> {
  const current =
    run.stageId === DONE_STAGE_ID
      ? ACCEPTOR_TIMELINE_LABELS.length
      : preStages.some((stage) => stage.id === run.stageId)
        ? 0
        : run.stageId === CONFIRMING_PROTOCOL_STAGE_ID
          ? 1
          : 2;
  return ACCEPTOR_TIMELINE_LABELS.map((label, index) => ({
    label,
    state: index < current ? "done" : index === current ? "current" : "pending",
  }));
}

/** The status panel's progress, as the current stage's position through the
 * stage tree (0 before start, 100 at done). A stage id outside the tree
 * asserts nothing new: the bar holds at the last stage the tree knows rather
 * than regressing to zero. A wait before the exchange's own tree is known, as
 * on a run the console conducts, is no part of the way through it. */
export function progressPercent(run: ExchangeRun): number {
  if (run.stageId === DONE_STAGE_ID) return 100;
  if (run.stages.length < 2) return 0;
  if (run.stagesAdopted !== true && awaitingPartner(run)) return 0;
  for (let visit = run.visits.length - 1; visit >= 0; visit--) {
    const index = run.stages.findIndex(
      (stage) => stage.id === run.visits[visit].id,
    );
    if (index > 0) return Math.round((index / (run.stages.length - 1)) * 100);
  }
  return 0;
}

/** The status panel's current stage label: the open visit's, which tracked the
 * stage tree when the visit was recorded, or that the partner is online while
 * no connection to them has opened, or that a stopped run is ending. */
export function currentStageLabel(run: ExchangeRun): string {
  if (run.finishingRecord === true) return STOPPING_LABEL;
  if (run.partnerReached === true && awaitingPartner(run))
    return PARTNER_REACHED_TEXT;
  return run.visits[run.visits.length - 1].label;
}

/** The number of the matching key the run is on; undefined outside the stage
 * that matches records key by key. */
export function matchingKeyNumber(run: ExchangeRun): number | undefined {
  const key = KEY_STAGE_ID.exec(run.stageId);
  return key === null ? undefined : Number(key[1]);
}

/** How many keys this exchange matches on, one after another; 0 before its own
 * stages are known, and for one that matches on all of them at once. */
export function matchingKeyCount(run: ExchangeRun): number {
  return run.stages.filter((stage) => KEY_STAGE_ID.test(stage.id)).length;
}

/** The status panel's live PSI line as of `now`: the step running and about
 * how long it has left. Undefined when no operation is running, and on a
 * console-conducted run until the step has a time left, which leaves the stage
 * label on its own. */
export function psiProgressLabel(
  run: ExchangeRun,
  now: Date,
): string | undefined {
  if (run.psiOperation !== undefined)
    return stepProgressText(run.psiOperation, run.stageId, now.getTime());
  return run.ownProgress === undefined
    ? undefined
    : shownStepProgressText(run.ownProgress);
}

/** The status panel's line while this party waits on its partner, the
 * partner's progress where it sends any, else only that this party is waiting,
 * or while a stopped run saves its record. Undefined while this party's own
 * operation has the line, and when it is not waiting. */
export function partnerProgressLabel(run: ExchangeRun): string | undefined {
  if (run.finishingRecord === true) return FINISHING_RECORD_TEXT;
  if (run.psiOperation !== undefined || run.ownProgress !== undefined)
    return undefined;
  const percent = run.partnerPercent;
  if (!isProgressPercent(percent))
    return run.waitingForPartner ? WAITING_FOR_PARTNER_TEXT : undefined;
  return partnerProgressText(percent);
}

/** A history row's completion time, e.g. `2:43 PM`. */
export function timeOfDayLabel(at: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
}

/** Whether the run still waits for the partner -- the share phase, during
 * which the copy artifacts are the operator's task. Over the moment a
 * protocol stage begins. */
export function awaitingPartner(run: ExchangeRun): boolean {
  return (
    run.stageId === BEFORE_START_STAGE_ID || run.stageId === WAITING_STAGE_ID
  );
}
