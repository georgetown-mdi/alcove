// The schema of the CLI's fd-3 event stream. The contract a supervisor reads,
// field by field: docs/spec/CLI_EVENTS.md.

import { FINGERPRINT_REGEX } from "@alcove/signing/signing";

import type { HandshakeSecretKind } from "@alcove/session/auth";
import type { ShownStepProgress } from "@alcove/exchange/stepTimeLeft";
import type { OlderVersionSide } from "@alcove/errors/errors";
import type { FailureCause } from "@alcove/failure-causes/failureCause";
import type { ImplementedKexSuite } from "@alcove/session/kex";
import type {
  PartnerDeduplicateChange,
  PayloadColumnsChange,
} from "@alcove/exchange/linkageTermsNegotiation";
import type { ResolvedMatching } from "@alcove/linkage-terms/linkageTermsPolicy";
import type { EntityClusterSummary } from "@alcove/psi/entityClosure";
import type { DisplaySpan } from "@alcove/untrusted-text/operatorSuppliedText";

import type { TermsSummaryOutput } from "./termsSummary.ts";
import type { WarningSource } from "./warningSources.ts";

/**
 * The fixed descriptor the event stream is written to, beside stdout and
 * stderr. See docs/spec/CLI_EVENTS.md#file-descriptor.
 */
export const EVENT_STREAM_FD = 3;

/**
 * The schema version on every line (`v`). Bump it on a breaking change to an
 * event's fields or the classification rules; an added field need not.
 */
export const EVENT_STREAM_VERSION = 1;

/**
 * The most shapes the `result` event's `entityClusters` field lists, keeping
 * the terminal event under a consumer's per-line bound (the console relay's is
 * 1 MiB). A wider distribution drops the field; a truncated list would
 * misstate how many shapes go unnamed.
 */
export const EVENT_RESULT_CLUSTER_SHAPES_MAX = 256;

/**
 * The closed set of event `type` values, none partner-derived. `result` and
 * `error` are the terminal events. See docs/spec/CLI_EVENTS.md#event-types.
 */
export const EVENT_TYPES = [
  "stages",
  "stage",
  "stageEnd",
  "warning",
  "metrics",
  "waitingForPartner",
  "partnerReached",
  "partnerProgress",
  "ownProgress",
  "finishingRecord",
  "result",
  "error",
] as const;

/** One {@link EVENT_TYPES} value; see that list. */
export type EventType = (typeof EVENT_TYPES)[number];

/** Whether `type` is one of {@link EVENT_TYPES}. */
export function isEventType(type: unknown): type is EventType {
  return (
    typeof type === "string" &&
    (EVENT_TYPES as ReadonlyArray<string>).includes(type)
  );
}

/**
 * The terminal-error categories, shared by the CLI's `error` event and the web
 * app's run lifecycle, so a UI can choose its alert from either. What each
 * category means, and the CLI's classification rules:
 * docs/spec/CLI_EVENTS.md#error-categories. The web app's rules sit on its
 * classifier in apps/web/src/psi/exchangeLifecycle.ts.
 */
export type ExchangeErrorCategory =
  "exchange" | "output" | "security" | "config";

/**
 * The phase a terminal error was raised in: `prepare` up to and including the
 * handshake, `run` the PSI exchange, `output` the local result write.
 */
export type ErrorPhase = "prepare" | "run" | "output";

/** One stage in the `stages` event. */
export interface EventStageDefinition {
  id: string;
  label: string;
}

interface EventBase {
  /** Schema version; see {@link EVENT_STREAM_VERSION}. */
  v: number;
  type: EventType;
}

/** The one-shot stage list. */
export interface StagesEvent extends EventBase {
  type: "stages";
  stages: EventStageDefinition[];
}

/** A stage transition. */
export interface StageEvent extends EventBase {
  type: "stage";
  id: string;
  label: string;
}

/**
 * A completed stage's wall-clock time. A stage a run aborts in gets none. See
 * docs/spec/CLI_EVENTS.md#stageend.
 */
export interface StageEndEvent extends EventBase {
  type: "stageEnd";
  /** An `id` from the `stages` event. */
  id: string;
  /** Whole milliseconds; never negative. */
  durationMs: number;
}

/** A non-fatal warning, classified by `source`. */
export interface WarningEvent extends EventBase {
  type: "warning";
  source: WarningSource;
  message: string;
  /**
   * `message` before its display escape, redacted and fitted, for a consumer
   * that escapes what it shows. Absent on `payloadReceiveTaken`, whose partner
   * text is in `columns`.
   */
  unescapedMessage?: string;
  /**
   * {@link unescapedMessage} in parts, each saying whether this party chose
   * its bytes, for a consumer that shows its own paths as typed. Present only
   * where one part is, on a source in `WARNING_SOURCES_WITH_OWN_TEXT`.
   */
  unescapedMessageSpans?: ReadonlyArray<DisplaySpan>;
  /** Lines the `--log-file` could not save; `logFileLoss` only. */
  lostLines?: number;
  /**
   * Which secret's enrollment the warning is about, on a run that enrolls both
   * its current and its previous secret; `invitationRelayEnrollment` only.
   */
  secretKind?: HandshakeSecretKind;
  /**
   * The partner's column names, redacted and fitted but not escaped;
   * `payloadReceiveTaken` only.
   */
  columns?: string[];
  /** Columns taken, more than `columns` lists where it was cut. */
  columnCount?: number;
  /**
   * `"notChecked"` where the partner certificate the run pinned had only its
   * ECDSA self-signature checked, since the run cannot verify ML-DSA-87;
   * absent otherwise. `partnerCertificatePinned` only.
   */
  mlDsa87SelfSignature?: typeof WARNING_EVENT_ML_DSA_87_NOT_CHECKED;
}

/** The one value of {@link WarningEvent.mlDsa87SelfSignature}. */
export const WARNING_EVENT_ML_DSA_87_NOT_CHECKED = "notChecked";

/**
 * This party's own counters for the run, emitted once just before the
 * terminal event. See docs/spec/CLI_EVENTS.md#metrics.
 */
export interface MetricsEvent extends EventBase {
  type: "metrics";
  /** This party's input record count. */
  recordsProcessed: number;
  /** Transport data-operation retries. */
  transportRetries: number;
  /** Connection re-establishment attempts. */
  reconnects: number;
}

/**
 * This party is where it meets its partner, and waits for it. See
 * docs/spec/CLI_EVENTS.md#waitingforpartner.
 */
export interface WaitingForPartnerEvent extends EventBase {
  type: "waitingForPartner";
}

/**
 * The partner is online, and no connection to it has opened yet. See
 * docs/spec/CLI_EVENTS.md#partnerreached.
 */
export interface PartnerReachedEvent extends EventBase {
  type: "partnerReached";
}

/**
 * The partner's progress through its current crypto operation while this
 * party waits for it. See docs/spec/CLI_EVENTS.md#partnerprogress.
 */
export interface PartnerProgressEvent extends EventBase {
  type: "partnerProgress";
  /**
   * An integer from 0 to 100; absent when the figure no longer applies, so a
   * supervisor clears what it shows.
   */
  percent?: number;
}

/**
 * Whether `value` is a {@link PartnerProgressEvent.percent}: an integer from 0
 * to 100. Every boundary the figure crosses drops any other value.
 */
export function isProgressPercent(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 100
  );
}

/**
 * This party's own step in flight and the time it has left, as the CLI's live
 * line states them. See docs/spec/CLI_EVENTS.md#ownprogress. An event with no
 * `step` clears what a supervisor shows, and holds no other field.
 */
export interface OwnProgressEvent
  extends EventBase, Partial<ShownStepProgress> {
  type: "ownProgress";
}

/**
 * The step an {@link OwnProgressEvent} states, rebuilt from its known fields,
 * or `undefined` where it states none or a field is of the wrong form.
 */
export function ownProgressStep(
  fields: Readonly<Record<string, unknown>>,
): ShownStepProgress | undefined {
  const { step, key, keys, minutesLeft } = fields;
  if (step !== "count" && step !== "first" && step !== "second")
    return undefined;
  if (minutesLeft !== undefined && !isWholeNumberFrom(0, minutesLeft))
    return undefined;
  const time = minutesLeft === undefined ? {} : { minutesLeft };
  if (key === undefined && keys === undefined) return { step, ...time };
  if (!isWholeNumberFrom(1, key) || !isWholeNumberFrom(key, keys))
    return undefined;
  return { step, key, keys, ...time };
}

function isWholeNumberFrom(least: number, value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= least;
}

/**
 * A run that a signal stopped after it began to send is closing its connection
 * and writing its exchange record. See docs/spec/CLI_EVENTS.md#finishingrecord.
 */
export interface FinishingRecordEvent extends EventBase {
  type: "finishingRecord";
}

/** The success terminal event. See docs/spec/CLI_EVENTS.md#result. */
export interface ResultEvent extends EventBase {
  type: "result";
  /**
   * Whether this party received a matched result table: false when its terms
   * give it no output, and on a count-only exchange.
   */
  resultWritten: boolean;
  /**
   * A count-only (`psi-c`) exchange's intersection size, present exactly when
   * this party's terms gave it the count.
   */
  intersectionCount?: number;
  /** Matched rows; present exactly when {@link resultWritten} is true. */
  matchedRows?: number;
  /** The result file's absolute path as typed, control characters replaced;
   * absent for stdout. */
  resultPath?: string;
  /**
   * Whether {@link intersectionCount} is the partner's report rather than this
   * party's computation; present exactly when that count is.
   */
  countReportedByPartner?: boolean;
  /**
   * What the agreed `deduplicate` values resolved to for this party. No
   * partner free text.
   */
  matching: ResolvedMatching;
  /**
   * How the entity closure grouped this party's result. Present only on a
   * `many-to-many` run whose table this party receives, within
   * {@link EVENT_RESULT_CLUSTER_SHAPES_MAX} shapes. No partner free text.
   */
  entityClusters?: EntityClusterSummary;
  /**
   * The key-exchange suite the run's handshake completed on. Present on every
   * run that ran a key exchange. No partner free text.
   */
  keyExchangeSuite?: ImplementedKexSuite;
}

/** The failure terminal event. See docs/spec/CLI_EVENTS.md#error. */
export interface ErrorEvent extends EventBase {
  type: "error";
  category: ExchangeErrorCategory;
  /** Display-safe error text, as stderr receives it. */
  message: string;
  /**
   * The next step the CLI wrote beneath the report: present exactly when
   * {@link message} ends with a line break and this text, so the report
   * without the step is {@link message} before that break.
   */
  nextStep?: string;
  /**
   * {@link nextStep} in parts, for a consumer that escapes the step again. A
   * part is marked where no partner or server chose it and it is to be shown
   * as given: this party's paths, the command lines the step begins with, and
   * the example network path. Present only where one part is.
   */
  nextStepSpans?: ReadonlyArray<DisplaySpan>;
  /**
   * What to check about the network's proxy: the last lines of
   * {@link nextStep}, one entry each, for a supervisor that shows its own
   * copy in place of that step. Never emitted empty.
   */
  proxySteps?: string[];
  /**
   * `true` when {@link message} states its own next step, so a supervisor
   * shows it in place of its own copy. Never emitted `false`.
   */
  recoveryHint?: true;
  /**
   * `true` exactly when {@link exitCode} is `INTERNAL_FAULT_EXIT_CODE`; a
   * supervisor offers no retry. Never emitted `false`.
   */
  internalFault?: true;
  /**
   * `true` when a message in the SFTP exchange folder ended the run, which a
   * partner that starts again can cause, and the run can follow again with what
   * it has; a supervisor offers the retry. Never emitted `false`.
   */
  partnerMayHaveRestarted?: true;
  /**
   * The process exit code. Optional on the wire: absence means an older
   * emitter, never success.
   */
  exitCode: number;
  /**
   * How the partner's terms differ, when the run ended on a difference one of
   * the two parties did not take on. Partner-chosen text is escaped.
   */
  termsChange?: ErrorEventTermsChange;
  /**
   * The failure's cause from the failure-cause catalog, for a supervisor to
   * state with its own remedy. Absent when the catalog names none.
   */
  cause?: FailureCause;
  /**
   * On a refusal over a version mismatch, which party runs the older
   * version, as this party sees it. Absent on every other failure.
   */
  olderVersion?: OlderVersionSide;
  /**
   * On a refusal of a partner certificate other than the pinned one, the pin
   * and the presented certificate's fingerprint. Absent on every other
   * failure.
   */
  partnerCertificate?: ErrorEventPartnerCertificate;
}

/** The `error` event's {@link ErrorEvent.partnerCertificate}. */
export interface ErrorEventPartnerCertificate {
  pinned: string;
  presented: string;
}

/**
 * Whether `value` is an {@link ErrorEvent.partnerCertificate}: exactly the two
 * fields, each a fingerprint in `@alcove/signing`'s canonical form, and not
 * equal.
 */
export function isErrorEventPartnerCertificate(
  value: unknown,
): value is ErrorEventPartnerCertificate {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const keys = Object.keys(value);
  if (
    keys.length !== 2 ||
    !keys.includes("pinned") ||
    !keys.includes("presented")
  )
    return false;
  const { pinned, presented } = value as Record<string, unknown>;
  return (
    typeof pinned === "string" &&
    typeof presented === "string" &&
    FINGERPRINT_REGEX.test(pinned) &&
    FINGERPRINT_REGEX.test(presented) &&
    pinned !== presented
  );
}

// Keyed by the type, so a side the library adds fails to compile here.
const OLDER_VERSION_SIDES: Readonly<Record<OlderVersionSide, true>> = {
  "this-party": true,
  partner: true,
  unknown: true,
};

/** Whether `value` is an {@link ErrorEvent.olderVersion} value. */
export function isOlderVersionSide(value: unknown): value is OlderVersionSide {
  return typeof value === "string" && Object.hasOwn(OLDER_VERSION_SIDES, value);
}

/** One direction's changed payload columns, as the `error` event states them. */
export type ErrorEventColumnsChange = PayloadColumnsChange;

/** The `error` event's {@link ErrorEvent.termsChange}. */
export interface ErrorEventTermsChange {
  proposalWritten: boolean;
  /**
   * Whether the run is the first one between the two parties: true where they
   * have completed no key exchange under this shared secret, or have none, and
   * false where they have. Absent where the run cannot tell, and from an
   * earlier release.
   */
  firstRun?: boolean;
  received?: ErrorEventColumnsChange;
  sent?: ErrorEventColumnsChange;
  partnerDeduplicate?: PartnerDeduplicateChange;
  /**
   * Present, and true, where the partner's `deduplicate` is on and this party
   * holds it to no value. Absent from an earlier release.
   */
  partnerDeduplicateOn?: true;
  otherTerms: string[];
  /**
   * The same change in sentences, as the run showed it. Absent where the run
   * stopped before it showed one, and from an earlier release.
   */
  summary?: TermsSummaryOutput;
}

export type StreamEvent =
  | StagesEvent
  | StageEvent
  | StageEndEvent
  | WarningEvent
  | MetricsEvent
  | WaitingForPartnerEvent
  | PartnerReachedEvent
  | PartnerProgressEvent
  | OwnProgressEvent
  | FinishingRecordEvent
  | ResultEvent
  | ErrorEvent;
