import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import {
  AuthenticationError,
  ConnectionError,
  InternalConsistencyError,
  OperatorConfigError,
  PeerAbortError,
  UsageError,
  markStatesItsOwnNextStep,
  ProtocolRefusalError,
  StandardizationTermsError,
  ReceiptVerificationError,
} from "@alcove/errors/errors";
import { isImplementedKexSuite } from "@alcove/session/kex";

import { SIGNING_CERTIFICATE_VERSION } from "@alcove/signing/signingIdentity";
import {
  DISPLAY_TRUNCATION_MARKER,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  renderedDisplayCost,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { assertLocalCertificateAuthorizesAgreedIdentity } from "@alcove/exchange/signingChecks";
import {
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  EVENT_RESULT_CLUSTER_SHAPES_MAX,
  EVENT_STREAM_FD,
  EVENT_STREAM_VERSION,
  PERSISTENCE_LOSS_EXIT_CODE,
  WARNING_SOURCES,
  isWarningSourceWithOwnText,
  ownProgressStep,
  type ErrorPhase,
  type StreamEvent,
} from "@alcove/cli-contract";

import {
  assertEventStreamFdOpen,
  buildErrorEvent,
  buildFinishingRecordEvent,
  buildMetricsEvent,
  buildResultEvent,
  buildOwnProgressEvent,
  buildStageEndEvent,
  buildPartnerProgressEvent,
  buildPartnerReachedEvent,
  buildStageEvent,
  buildStagesEvent,
  buildWaitingForPartnerEvent,
  buildWarningEvent,
  classifyTerminalError,
  openEventStream,
  reportPersistenceLoss,
} from "../../src/eventStream";
import { markPartnerMayHaveRestarted } from "../../src/failureRemedy";
import {
  INTERNAL_FAULT_NEXT_STEP,
  PARTNER_REFUSED_NEXT_STEP,
  exitCodeForError,
  renderFailureForOperator,
} from "../../src/util/exit";
import { openEventStreamWithFdWired } from "../eventStreamTestSupport";

afterEach(() => {
  vi.restoreAllMocks();
});

// --- Schema validator (a small hand validator, matching the CLI idiom of
// asserting shapes directly rather than pulling zod into a test). It checks the
// closed vocabulary of each event type and that the version field is a positive
// integer, so a drift in the emitted shape fails a test rather than silently
// changing the wire contract.

const CATEGORIES = new Set(["exchange", "output", "security", "config"]);
const WARNING_SOURCE_VALUES = new Set<string>(WARNING_SOURCES);
const CARDINALITIES = new Set([
  "one-to-one",
  "one-to-many",
  "many-to-one",
  "many-to-many",
]);

/** A resolved matching for a result event under test; the pair the two parties
 * presented and the label it gives this side. */
const ONE_TO_ONE = {
  localDeduplicate: false,
  partnerDeduplicate: false,
  cardinality: "one-to-one",
} as const;

/** A result table written to a file, for a result event under test. */
const TABLE = { matchedRows: 3, resultPath: "/data/matched.csv" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True when `event` is a well-formed {@link StreamEvent} of its declared type. */
function validateEvent(event: unknown): event is StreamEvent {
  if (!isRecord(event)) return false;
  // Every line has a positive-integer version field, observable on its own.
  if (typeof event.v !== "number" || !Number.isInteger(event.v) || event.v < 1)
    return false;
  switch (event.type) {
    case "stages":
      return (
        Array.isArray(event.stages) &&
        event.stages.every(
          (s) =>
            isRecord(s) &&
            typeof s.id === "string" &&
            typeof s.label === "string",
        )
      );
    case "stage":
      return typeof event.id === "string" && typeof event.label === "string";
    case "stageEnd":
      return (
        typeof event.id === "string" &&
        typeof event.durationMs === "number" &&
        Number.isInteger(event.durationMs) &&
        event.durationMs >= 0
      );
    case "warning":
      return (
        typeof event.message === "string" &&
        typeof event.source === "string" &&
        WARNING_SOURCE_VALUES.has(event.source)
      );
    case "metrics":
      return (
        ["recordsProcessed", "transportRetries", "reconnects"] as const
      ).every(
        (k) =>
          typeof event[k] === "number" &&
          Number.isInteger(event[k] as number) &&
          (event[k] as number) >= 0,
      );
    case "waitingForPartner":
    case "partnerReached":
    case "finishingRecord":
      return Object.keys(event).length === 2;
    case "partnerProgress":
      return (
        event.percent === undefined ||
        (typeof event.percent === "number" &&
          Number.isInteger(event.percent) &&
          event.percent >= 0 &&
          event.percent <= 100)
      );
    case "ownProgress":
      return event.step === undefined || ownProgressStep(event) !== undefined;
    case "result":
      return (
        typeof event.resultWritten === "boolean" &&
        // The resolved matching is present on every result: both values are
        // booleans and the label is one of the four this build defines.
        isRecord(event.matching) &&
        typeof event.matching.localDeduplicate === "boolean" &&
        typeof event.matching.partnerDeduplicate === "boolean" &&
        CARDINALITIES.has(event.matching.cardinality as string) &&
        // The count-only fields are optional and paired: a present count is a
        // non-negative integer like every other numeric field of this stream,
        // and its provenance flag travels with it or not at all.
        (event.intersectionCount === undefined
          ? event.countReportedByPartner === undefined
          : typeof event.intersectionCount === "number" &&
            Number.isInteger(event.intersectionCount) &&
            event.intersectionCount >= 0 &&
            typeof event.countReportedByPartner === "boolean") &&
        // The table delivery is present exactly on a written result: a
        // non-negative row count, and a path only when one was written to.
        (event.resultWritten
          ? typeof event.matchedRows === "number" &&
            Number.isInteger(event.matchedRows) &&
            event.matchedRows >= 0 &&
            (event.resultPath === undefined ||
              typeof event.resultPath === "string")
          : event.matchedRows === undefined &&
            event.resultPath === undefined) &&
        (event.keyExchangeSuite === undefined ||
          isImplementedKexSuite(event.keyExchangeSuite))
      );
    case "error":
      return (
        typeof event.message === "string" &&
        typeof event.category === "string" &&
        CATEGORIES.has(event.category) &&
        // Every error event this build emits states the process exit code.
        typeof event.exitCode === "number" &&
        Number.isInteger(event.exitCode) &&
        event.exitCode > 0
      );
    default:
      return false;
  }
}

// The repo's hostile-value strings: an ANSI/control ESC sequence and a
// right-to-left override (RLO), mirroring packages/untrusted-text's sanitize tests.
const ESC_INJECTION = "\x1b[31mEVIL\x1b[0m";
const RLO_INJECTION = "user\u202eEVIL";

// --- Schema conformance: every event type validates, version present ---------

test("every event type validates against the schema and has a version", () => {
  const events: StreamEvent[] = [
    buildStagesEvent([
      { id: "confirming protocol", label: "Confirming protocol" },
    ]),
    buildStageEvent("stage 1 / 2", "Linking key 1 / 2"),
    buildStageEndEvent("stage 1 / 2", 1234),
    buildWarningEvent("termsExchange", "a terms warning"),
    buildMetricsEvent(1000, 2, 1),
    buildResultEvent(ONE_TO_ONE, undefined, undefined, TABLE),
    buildResultEvent(ONE_TO_ONE, undefined, undefined, {
      matchedRows: 0,
    }),
    buildResultEvent(ONE_TO_ONE),
    buildResultEvent(ONE_TO_ONE, {
      intersectionCount: 7,
      reportedByPartner: false,
    }),
    buildResultEvent(ONE_TO_ONE, {
      intersectionCount: 7,
      reportedByPartner: true,
    }),
    buildErrorEvent(new Error("boom"), "run"),
  ];
  for (const event of events) {
    expect(validateEvent(event)).toBe(true);
    expect(event.v).toBe(EVENT_STREAM_VERSION);
  }
});

// --- Stage timing and operational counters -----------------------------------

test("a metrics event has the operational counters verbatim", () => {
  const event = buildMetricsEvent(4200, 3, 2);
  expect(validateEvent(event)).toBe(true);
  expect(event.recordsProcessed).toBe(4200);
  expect(event.transportRetries).toBe(3);
  expect(event.reconnects).toBe(2);
  expect(event.v).toBe(EVENT_STREAM_VERSION);
});

test("metrics counters and stage durations are clamped to non-negative integers", () => {
  // The values are this party's own integers, but the builder floors any
  // malformed input so a schema-invalid numeric field can never be emitted.
  const metrics = buildMetricsEvent(-5, Number.NaN, 1.9);
  expect(metrics.recordsProcessed).toBe(0);
  expect(metrics.transportRetries).toBe(0);
  expect(metrics.reconnects).toBe(1);
  expect(validateEvent(metrics)).toBe(true);

  const stageEnd = buildStageEndEvent("stage 1 / 1", -7);
  expect(stageEnd.durationMs).toBe(0);
  expect(validateEvent(stageEnd)).toBe(true);
});

// --- The terminal result event's count-only field ----------------------------

test("the result event has a count-only run's count, and omits the field otherwise", () => {
  // The field's PRESENCE is the discriminant between the two resultWritten:false
  // outcomes, so a zero count must be emitted as a present zero rather than
  // collapsing into the withheld shape a missing field means.
  const counted = buildResultEvent(ONE_TO_ONE, {
    intersectionCount: 0,
    reportedByPartner: false,
  });
  expect(validateEvent(counted)).toBe(true);
  expect(counted.resultWritten).toBe(false);
  expect("intersectionCount" in counted).toBe(true);
  expect(counted.intersectionCount).toBe(0);
  expect(counted.countReportedByPartner).toBe(false);

  const withheld = buildResultEvent(ONE_TO_ONE);
  expect(validateEvent(withheld)).toBe(true);
  expect("intersectionCount" in withheld).toBe(false);
  expect("countReportedByPartner" in withheld).toBe(false);

  const written = buildResultEvent(ONE_TO_ONE, undefined, undefined, {
    matchedRows: 2,
  });
  expect("intersectionCount" in written).toBe(false);

  // Serialized, the absence is a field a consumer never sees rather than a null.
  expect(JSON.parse(JSON.stringify(withheld))).toEqual({
    v: EVENT_STREAM_VERSION,
    type: "result",
    resultWritten: false,
    matching: ONE_TO_ONE,
  });
});

test("the result event states what the agreed deduplicate pair resolved to", () => {
  // The human log states the same three at info level, which a supervisor
  // reading fd 3 alone -- or a run at a quieter level -- never sees, so the
  // terminal event is where a machine consumer reads them. Present on every
  // result, whatever this party received.
  const matching = {
    localDeduplicate: false,
    partnerDeduplicate: true,
    cardinality: "one-to-many",
  } as const;
  for (const event of [
    buildResultEvent(matching, undefined, undefined, TABLE),
    buildResultEvent(matching),
    buildResultEvent(matching, {
      intersectionCount: 3,
      reportedByPartner: false,
    }),
  ]) {
    expect(validateEvent(event)).toBe(true);
    expect(event.matching).toEqual(matching);
  }
});

// --- The terminal result event's entity-cluster summary ----------------------

/**
 * A two-cluster summary, the shape `@alcove/psi` composes for a `many-to-many`
 * run.
 */
const CLUSTER_SUMMARY = {
  clusterCount: 2,
  localRows: 3,
  partnerRows: 3,
  shapes: [
    { localRows: 2, partnerRows: 2, distinctValues: 2, clusters: 1 },
    { localRows: 1, partnerRows: 1, distinctValues: 1, clusters: 1 },
  ],
};

/** A summary whose distribution holds `shapes` distinct entries, standing in
 * for a run whose clusters take many different shapes. */
function summaryOfWidth(shapes: number) {
  return {
    clusterCount: shapes,
    localRows: shapes,
    partnerRows: shapes,
    shapes: Array.from({ length: shapes }, (_unused, index) => ({
      localRows: index + 1,
      partnerRows: 1,
      distinctValues: 1,
      clusters: 1,
    })),
  };
}

test("the result event has the cluster summary, and omits the field otherwise", () => {
  // A many-to-many run is the one that composes a summary, and it is the only
  // route a console seat or a supervisor reading fd 3 has to it: neither sees
  // the info line the CLI states the same figures on.
  const grouped = buildResultEvent(
    ONE_TO_ONE,
    undefined,
    CLUSTER_SUMMARY,
    TABLE,
  );
  expect(validateEvent(grouped)).toBe(true);
  expect(grouped.entityClusters).toEqual(CLUSTER_SUMMARY);

  // Every other cardinality leaves `@alcove/psi` composing none, which the
  // event omits entirely rather than stating as a null a consumer has to read
  // past.
  const ungrouped = buildResultEvent(ONE_TO_ONE, undefined, undefined, TABLE);
  expect("entityClusters" in ungrouped).toBe(false);
  expect(JSON.parse(JSON.stringify(ungrouped))).toEqual({
    v: EVENT_STREAM_VERSION,
    type: "result",
    resultWritten: true,
    matchedRows: 3,
    resultPath: "/data/matched.csv",
    matching: ONE_TO_ONE,
  });
});

test.each([3, 4] as const)(
  "the result event names key-exchange suite %i, and omits the field otherwise",
  (suite) => {
    const keyed = buildResultEvent(
      ONE_TO_ONE,
      undefined,
      undefined,
      TABLE,
      suite,
    );
    expect(validateEvent(keyed)).toBe(true);
    expect(keyed.keyExchangeSuite).toBe(suite);

    const unkeyed = buildResultEvent(ONE_TO_ONE, undefined, undefined, TABLE);
    expect("keyExchangeSuite" in unkeyed).toBe(false);
  },
);

test("the cluster summary is copied field by field and floored", () => {
  // The copy is what keeps a caller's object from widening the emitted line
  // past this stream's closed contract, and the floor is the one every numeric
  // field of this stream takes.
  const widened = buildResultEvent(
    ONE_TO_ONE,
    undefined,
    {
      ...CLUSTER_SUMMARY,
      clusterCount: -1,
      shapes: [
        {
          localRows: 2.7,
          partnerRows: 2,
          distinctValues: 2,
          clusters: 1,
          extra: 9,
        },
      ],
      extra: "not on the contract",
    } as never,
    TABLE,
  );
  expect(widened.entityClusters).toEqual({
    clusterCount: 0,
    localRows: 3,
    partnerRows: 3,
    shapes: [{ localRows: 2, partnerRows: 2, distinctValues: 2, clusters: 1 }],
  });
});

test("a distribution wider than the cap drops the field, keeping the terminal event", () => {
  // The shape list is the one variable-length field of this stream, so a
  // distribution of any width would push the terminal event past a consumer's
  // per-line bound, costing the run the outcome the event reports. The field
  // drops instead, and every other field of the event still lands.
  const atCap = buildResultEvent(
    ONE_TO_ONE,
    undefined,
    summaryOfWidth(EVENT_RESULT_CLUSTER_SHAPES_MAX),
    TABLE,
  );
  expect(atCap.entityClusters?.shapes).toHaveLength(
    EVENT_RESULT_CLUSTER_SHAPES_MAX,
  );

  const overCap = buildResultEvent(
    ONE_TO_ONE,
    undefined,
    summaryOfWidth(EVENT_RESULT_CLUSTER_SHAPES_MAX + 1),
    TABLE,
  );
  expect(validateEvent(overCap)).toBe(true);
  expect("entityClusters" in overCap).toBe(false);
  expect(overCap.resultWritten).toBe(true);
  expect(overCap.matching).toEqual(ONE_TO_ONE);
});

// --- The terminal result event's table delivery ------------------------------

test("a written result states its row count and path, and stdout omits the path", () => {
  // A supervisor reading fd 3 alone learns how many records matched and where
  // the result is, without parsing the outcome line on stderr.
  const toFile = buildResultEvent(ONE_TO_ONE, undefined, undefined, TABLE);
  expect(validateEvent(toFile)).toBe(true);
  expect(toFile.matchedRows).toBe(3);
  expect(toFile.resultPath).toBe("/data/matched.csv");

  const toStdout = buildResultEvent(ONE_TO_ONE, undefined, undefined, {
    matchedRows: 0,
  });
  expect(validateEvent(toStdout)).toBe(true);
  expect(toStdout.matchedRows).toBe(0);
  expect("resultPath" in toStdout).toBe(false);

  const withheld = buildResultEvent(ONE_TO_ONE);
  expect("matchedRows" in withheld).toBe(false);
  expect("resultPath" in withheld).toBe(false);
});

test("the result path keeps no control character and the row count is floored", () => {
  const event = buildResultEvent(ONE_TO_ONE, undefined, undefined, {
    matchedRows: -2.5,
    resultPath: `/data/${ESC_INJECTION}.csv`,
  });
  expect(event.matchedRows).toBe(0);
  expect(event.resultPath).not.toContain("\x1b");
  expect(event.resultPath).toContain("/data/");
  expect(event.resultPath).toContain("<1b>");
});

test("a deep result path is not cut at the per-value display default", () => {
  const deep = "/" + "d".repeat(1000) + "/matched.csv";
  const event = buildResultEvent(ONE_TO_ONE, undefined, undefined, {
    matchedRows: 1,
    resultPath: deep,
  });
  expect(event.resultPath).toBe(deep);
});

test("a malformed count is floored like every other numeric field", () => {
  // The count is the one numeric field a partner can influence (the count-report
  // leg), so the builder floors it rather than trusting the value it is handed.
  const floored = (intersectionCount: number) =>
    buildResultEvent(ONE_TO_ONE, {
      intersectionCount,
      reportedByPartner: false,
    }).intersectionCount;
  expect(floored(-3)).toBe(0);
  expect(floored(Number.NaN)).toBe(0);
  expect(floored(4.7)).toBe(4);
});

test("a stageEnd event pairs an id with a whole-millisecond duration", () => {
  const event = buildStageEndEvent("stage 2 / 2", 512);
  expect(validateEvent(event)).toBe(true);
  expect(event.id).toBe("stage 2 / 2");
  expect(event.durationMs).toBe(512);
});

test("a waitingForPartner, a partnerReached and a finishingRecord event have no field of their own", () => {
  const waiting = buildWaitingForPartnerEvent();
  expect(validateEvent(waiting)).toBe(true);
  expect(waiting).toStrictEqual({ v: 1, type: "waitingForPartner" });
  const reached = buildPartnerReachedEvent();
  expect(validateEvent(reached)).toBe(true);
  expect(reached).toStrictEqual({ v: 1, type: "partnerReached" });
  const finishing = buildFinishingRecordEvent();
  expect(validateEvent(finishing)).toBe(true);
  expect(finishing).toStrictEqual({ v: 1, type: "finishingRecord" });
});

test("a partnerProgress event states the partner's figure, and none to clear it", () => {
  const event = buildPartnerProgressEvent(40);
  expect(validateEvent(event)).toBe(true);
  expect(event).toStrictEqual({ v: 1, type: "partnerProgress", percent: 40 });
  expect(buildPartnerProgressEvent(undefined)).toStrictEqual({
    v: 1,
    type: "partnerProgress",
  });
});

test.each([101, -1, 4.5, Number.NaN, "42" as unknown as number])(
  "a partnerProgress event drops a figure of %s",
  (percent) => {
    const event = buildPartnerProgressEvent(percent);
    expect(validateEvent(event)).toBe(true);
    expect(event).toStrictEqual({ v: 1, type: "partnerProgress" });
  },
);

test("an ownProgress event states the step and its time as data, and nothing to clear them", () => {
  const event = buildOwnProgressEvent({
    step: "second",
    key: 2,
    keys: 3,
    minutesLeft: 40,
  });
  expect(validateEvent(event)).toBe(true);
  expect(event).toStrictEqual({
    v: 1,
    type: "ownProgress",
    step: "second",
    key: 2,
    keys: 3,
    minutesLeft: 40,
  });
  expect(buildOwnProgressEvent(undefined)).toStrictEqual({
    v: 1,
    type: "ownProgress",
  });
});

test("sanitizes a hostile stageEnd id (partner-authored linkage-key name)", () => {
  const event = buildStageEndEvent(RLO_INJECTION, 10);
  expect(event.id).not.toContain("\u202e");
  expect(event.id).toContain("\\u202e");
});

// --- Terminal-error classification for each of the four categories -----------

test("classifies a PREPARE-phase OperatorConfigError as config", () => {
  const err = new OperatorConfigError("bad standardization");
  expect(classifyTerminalError(err, "prepare")).toBe("config");
  // The subclass the CLI actually throws is also config.
  expect(
    classifyTerminalError(new StandardizationTermsError("x"), "prepare"),
  ).toBe("config");
  expect(buildErrorEvent(err, "prepare").category).toBe("config");
});

test("classifies a mid-RUN OperatorConfigError as config, agreeing with its exit code", () => {
  // The class contract is that a member's message is composed solely of this
  // party's own content, whatever phase raises it, so the type alone states the
  // rule. What the category has to agree with is the exit code: the library's
  // local certificate/terms refusal is raised from the run phase and exits 64,
  // the do-not-retry code, so reporting it under the retryable `exchange`
  // bucket would have the two signals disagree on a fault every retry
  // reproduces.
  let refusal: unknown;
  try {
    assertLocalCertificateAuthorizesAgreedIdentity(
      {
        version: SIGNING_CERTIFICATE_VERSION,
        algorithm: "ecdsa-p256-sha256",
        identity: "Bound Party",
        publicKey: { kty: "EC", crv: "P-256", x: "eA", y: "eQ" },
      },
      "Agreed Party",
    );
  } catch (thrown) {
    refusal = thrown;
  }
  expect(refusal).toBeInstanceOf(OperatorConfigError);
  expect(classifyTerminalError(refusal, "run")).toBe("config");
  expect(buildErrorEvent(refusal, "run").category).toBe("config");
  expect(exitCodeForError(refusal)).toBe(64);
  // The output phase still wins over the type: the exchange succeeded there, and
  // only local result generation failed.
  expect(classifyTerminalError(refusal, "output")).toBe("output");
});

test("classifies a security-kind ConnectionError as security in any phase", () => {
  const err = new ConnectionError("wrong secret", "security");
  for (const phase of ["prepare", "run"] as ErrorPhase[])
    expect(classifyTerminalError(err, phase)).toBe("security");
  expect(buildErrorEvent(err, "run").category).toBe("security");
});

test("classifies a security failure behind transport wraps as the exit code does", () => {
  const wrappedAuth = new ConnectionError(
    "the message send failed",
    "transport",
    {
      cause: new AuthenticationError("key exchange authentication failed"),
    },
  );
  expect(classifyTerminalError(wrappedAuth, "run")).toBe("security");
  expect(buildErrorEvent(wrappedAuth, "run").exitCode).toBe(77);
  const wrappedReceipt = new ConnectionError(
    "the message poll failed",
    "transport",
    {
      cause: new ReceiptVerificationError("partner certificate is not trusted"),
    },
  );
  expect(classifyTerminalError(wrappedReceipt, "run")).toBe("security");
  const abortOverSecurity = new PeerAbortError({
    cause: new ConnectionError("integrity check failed", "security"),
  });
  expect(classifyTerminalError(abortOverSecurity, "run")).toBe("exchange");
});

test("marks a terminal error that states its own next step", () => {
  // Two security failures the exit code cannot tell apart: a wrong secret,
  // whose message is non-oracular by design, and a refusal naming what to do.
  // The marker is what lets a supervisor show the second and keep its fixed
  // copy for the first.
  const nonOracular = new ConnectionError("wrong secret", "security");
  expect(buildErrorEvent(nonOracular, "run").recoveryHint).toBeUndefined();
  const selfExplaining = markStatesItsOwnNextStep(
    new ConnectionError(
      "the partner's certificate is not the pinned one; " +
        "confirm the fingerprint out-of-band",
      "security",
    ),
  );
  expect(buildErrorEvent(selfExplaining, "run").recoveryHint).toBe(true);
});

test("the marker survives a wrap, since the wrapped message still states it", () => {
  const wrapped = new Error("the exchange stopped", {
    cause: markStatesItsOwnNextStep(new Error("re-share an identity")),
  });
  expect(buildErrorEvent(wrapped, "run").recoveryHint).toBe(true);
});

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

test("an internal fault with a bare message gets one next step, marked", () => {
  // The raise site states only the failed condition, so the CLI adds its one
  // fixed step and marks the message as holding it: a consumer shows the
  // message and adds no advisory, and the step appears exactly once.
  const bare = new InternalConsistencyError("runKex: psk must be 32 bytes");
  const wrapped = new ConnectionError("send failed", "transport", {
    cause: bare,
  });
  for (const err of [bare, wrapped]) {
    const event = buildErrorEvent(err, "run");
    expect(exitCodeForError(err)).toBe(70);
    expect(event.recoveryHint).toBe(true);
    expect(event.message).toContain("runKex: psk must be 32 bytes");
    expect(occurrences(event.message, INTERNAL_FAULT_NEXT_STEP)).toBe(1);
    expect(event.message.endsWith(INTERNAL_FAULT_NEXT_STEP)).toBe(true);
    expect(event.message).toBe(renderFailureForOperator(err));
  }
});

test("an internal fault whose message states its step gets no second one", () => {
  const selfExplaining = markStatesItsOwnNextStep(
    new InternalConsistencyError(
      "server: the reply outgrew the cap. The exchange cannot proceed; " +
        "report it with this message.",
    ),
  );
  const event = buildErrorEvent(selfExplaining, "run");
  expect(event.recoveryHint).toBe(true);
  expect(event.message).not.toContain(INTERNAL_FAULT_NEXT_STEP);
  expect(occurrences(event.message, "report it")).toBe(1);
});

test.each([
  {
    failure: "a bare internal fault",
    err: new InternalConsistencyError("runKex: psk must be 32 bytes"),
  },
  {
    failure: "an internal fault behind a transport wrap",
    err: new ConnectionError("send failed", "transport", {
      cause: new InternalConsistencyError("runKex: psk must be 32 bytes"),
    }),
  },
  {
    failure: "an internal fault that states its own step",
    err: markStatesItsOwnNextStep(
      new InternalConsistencyError("the reply outgrew the cap; report it."),
    ),
  },
])("$failure exits 70 and is marked an internal fault", ({ err }) => {
  expect(exitCodeForError(err)).toBe(70);
  expect(buildErrorEvent(err, "run").internalFault).toBe(true);
  expect(buildErrorEvent(err, "run").exitCode).toBe(70);
});

test("only a marked failure, through its cause chain, says that the partner may have started again", () => {
  const refused = new ConnectionError("the message was refused", "security");
  expect("partnerMayHaveRestarted" in buildErrorEvent(refused, "run")).toBe(
    false,
  );
  markPartnerMayHaveRestarted(refused);
  expect(
    buildErrorEvent(new Error("the run failed", { cause: refused }), "run")
      .partnerMayHaveRestarted,
  ).toBe(true);
});

test.each([
  {
    failure: "a transport failure",
    err: new ConnectionError("the server went away", "transport"),
    code: 69,
  },
  { failure: "a partner abort", err: new PeerAbortError(), code: 76 },
  {
    failure: "a terms refusal",
    err: new ProtocolRefusalError("the partner runs protocol version 3"),
    code: 76,
  },
  {
    failure: "an authentication failure",
    err: new AuthenticationError("the peer failed to prove"),
    code: 77,
  },
  { failure: "a usage fault", err: new UsageError("bad flag"), code: 64 },
  { failure: "a plain error", err: new Error("boom"), code: 69 },
])("$failure is not marked an internal fault", ({ err, code }) => {
  expect(exitCodeForError(err)).toBe(code);
  expect("internalFault" in buildErrorEvent(err, "run")).toBe(false);
  expect(buildErrorEvent(err, "run").exitCode).toBe(code);
});

test("a partner refusal with a bare message gets one next step, marked", () => {
  const bare = new ProtocolRefusalError(
    "the partner runs protocol version 3; this party runs 4",
  );
  const wrapped = new ConnectionError("receive failed", "transport", {
    cause: bare,
  });
  for (const err of [bare, wrapped]) {
    const event = buildErrorEvent(err, "run");
    expect(exitCodeForError(err)).toBe(76);
    expect(event.recoveryHint).toBe(true);
    expect(occurrences(event.message, PARTNER_REFUSED_NEXT_STEP)).toBe(1);
    expect(event.message.endsWith(PARTNER_REFUSED_NEXT_STEP)).toBe(true);
    expect(event.message).not.toContain(INTERNAL_FAULT_NEXT_STEP);
    expect(event.message).toBe(renderFailureForOperator(err));
  }
});

test.each([
  {
    refusal: "a protocol-kind connection error",
    err: new ConnectionError("the partner sent an oversized frame", "protocol"),
  },
  {
    refusal: "a refused partner receipt",
    err: new ReceiptVerificationError("the partner's receipt signature"),
  },
])("$refusal gets the partner-refusal step", ({ err }) => {
  const event = buildErrorEvent(err, "run");
  expect(exitCodeForError(err)).toBe(76);
  expect(occurrences(event.message, PARTNER_REFUSED_NEXT_STEP)).toBe(1);
  expect(event.message.endsWith(PARTNER_REFUSED_NEXT_STEP)).toBe(true);
});

test("a security-kind connection error gets no fixed step", () => {
  const security = new ConnectionError("the peer failed to prove", "security");
  const message = buildErrorEvent(security, "run").message;
  expect(message).not.toContain(PARTNER_REFUSED_NEXT_STEP);
  expect(message).not.toContain(INTERNAL_FAULT_NEXT_STEP);
});

test("a partner refusal whose message states its step gets no second one", () => {
  const event = buildErrorEvent(new PeerAbortError(), "run");
  expect(event.recoveryHint).toBe(true);
  expect(event.message).not.toContain(PARTNER_REFUSED_NEXT_STEP);
});

test("a transport failure gets no fixed step", () => {
  const transport = new ConnectionError("the server went away", "transport");
  expect(exitCodeForError(transport)).toBe(69);
  expect(buildErrorEvent(transport, "run").message).not.toContain(
    PARTNER_REFUSED_NEXT_STEP,
  );
  expect(buildErrorEvent(transport, "run").recoveryHint).toBeUndefined();
});

test("a failure other than an internal fault gets no internal-fault step", () => {
  const plain = new Error("the server went away");
  expect(buildErrorEvent(plain, "run").message).not.toContain(
    INTERNAL_FAULT_NEXT_STEP,
  );
  expect(buildErrorEvent(plain, "run").recoveryHint).toBeUndefined();
});

test("classifies an output-phase failure as output", () => {
  // The output phase is decided by where the failure landed, not the error type:
  // even a plain transport-looking error in the output stage is `output`.
  expect(classifyTerminalError(new Error("disk full"), "output")).toBe(
    "output",
  );
  expect(
    classifyTerminalError(
      new ConnectionError("late drop", "transport"),
      "output",
    ),
  ).toBe("output");
  expect(buildErrorEvent(new Error("disk full"), "output").category).toBe(
    "output",
  );
});

test("classifies every other failure as exchange", () => {
  // A prepare-phase plain UsageError is NOT config: it can embed partner text, so
  // it stays exchange (message swallowed by the generic alert, per the web rule).
  expect(classifyTerminalError(new UsageError("payload send"), "prepare")).toBe(
    "exchange",
  );
  // A transport ConnectionError in the run phase is a retryable exchange fault.
  expect(
    classifyTerminalError(
      new ConnectionError("peer silent", "transport"),
      "run",
    ),
  ).toBe("exchange");
  // A non-security ConnectionError kind stays exchange.
  expect(
    classifyTerminalError(new ConnectionError("bad frame", "usage"), "run"),
  ).toBe("exchange");
});

test("classifies a run-phase InternalConsistencyError as exchange", () => {
  // The class the single-pass send-time reply-cap safety check raises (pinned
  // as what a triggered safety check throws in the library's link.test.ts). The
  // four categories have no internal-fault member, so it lands in the default
  // bucket beside the retryable transport faults; the exit code (70, pinned in
  // cli.test.ts) is where a supervisor sees the difference -- the mirror of a
  // `security` failure, which only the category shows.
  const backstop = new InternalConsistencyError(
    "single-pass built a reply of 10 byte(s), above the 8 byte(s) both parties " +
      "derive from their declared sizes",
  );
  expect(classifyTerminalError(backstop, "run")).toBe("exchange");
  expect(buildErrorEvent(backstop, "run").category).toBe("exchange");
});

// --- Hostile-value sanitization (ESC / RLO injection) ------------------------

test("sanitizes a hostile stage label (partner-authored linkage-key name)", () => {
  const event = buildStagesEvent([{ id: "stage 1 / 1", label: RLO_INJECTION }]);
  const label = event.stages[0].label;
  expect(label).not.toContain("\u202e");
  expect(label).toContain("\\u202e");
});

test("sanitizes a hostile stage-transition label and id", () => {
  const event = buildStageEvent(ESC_INJECTION, ESC_INJECTION);
  expect(event.id).not.toContain("\x1b");
  expect(event.label).not.toContain("\x1b");
  expect(event.label).toContain("\\x1b");
});

test("sanitizes a hostile warning message", () => {
  const event = buildWarningEvent("termsExchange", RLO_INJECTION);
  expect(event.message).not.toContain("\u202e");
  expect(event.message).toContain("\\u202e");
});

test("holds a warning's text before its escape beside the escaped message", () => {
  // A consumer that escapes what it shows -- the console seat -- reads the
  // unescaped field, so the text takes that one pass rather than this one too.
  const partnerValue = "a\\b caf\u00e9";
  const event = buildWarningEvent("termsExchange", partnerValue);
  expect(event.unescapedMessage).toBe(partnerValue);
  expect(event.message).toBe("a\\\\b caf\\xe9");
});

test("fits a warning's unescaped text to what one escape of it renders to", () => {
  const flooded = "\u202e".repeat(WARNING_MESSAGE_MAX_DISPLAY_LENGTH);
  const event = buildWarningEvent("termsExchange", flooded);
  const unescaped = event.unescapedMessage ?? "";
  expect(unescaped.endsWith(DISPLAY_TRUNCATION_MARKER)).toBe(true);
  expect(renderedDisplayCost(unescaped)).toBeLessThanOrEqual(
    WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  );
});

for (const source of WARNING_SOURCES.filter(
  (value) => value !== "payloadReceiveTaken",
))
  test(`a ${source} warning reaches fd 3 with its text unescaped beside the escaped message`, () => {
    const cap = captureFd3Writes();
    const emitter = openEventStreamWithFdWired();
    const text = "the partner named a\\b caf\u00e9";
    if (source === "logFileLoss") emitter.logFileLoss(text, 2);
    else if (source === "invitationRelayEnrollment")
      emitter.invitationRelayEnrollment(text, undefined);
    else emitter.warning(source, text);
    const [line] = cap.lines();
    expect(line).toMatch(/^[\x20-\x7e]*$/);
    const event = JSON.parse(line) as Record<string, unknown>;
    expect(event.source).toBe(source);
    expect(event.unescapedMessage).toBe(text);
    expect(event.message).toBe("the partner named a\\\\b caf\\xe9");
  });

test("an invitationRelayEnrollment warning holds secretKind only where the run names one", () => {
  const cap = captureFd3Writes();
  const emitter = openEventStreamWithFdWired();
  emitter.invitationRelayEnrollment("refused", "previous");
  emitter.invitationRelayEnrollment("refused", undefined);
  const [named, unnamed] = cap
    .lines()
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(named).toMatchObject({
    type: "warning",
    source: "invitationRelayEnrollment",
    message: "refused",
    secretKind: "previous",
  });
  expect(unnamed).toMatchObject({
    type: "warning",
    source: "invitationRelayEnrollment",
  });
  expect(unnamed).not.toHaveProperty("secretKind");
});

test("a payloadReceiveTaken warning holds its partner text in columns alone", () => {
  const cap = captureFd3Writes();
  openEventStreamWithFdWired().payloadReceiveTaken(
    'the notice: "caf\\xe9"' as Displayable,
    ["caf\u00e9"],
    1,
  );
  const event = JSON.parse(cap.lines()[0]) as Record<string, unknown>;
  expect(event.columns).toEqual(["caf\u00e9"]);
  expect(event).not.toHaveProperty("unescapedMessage");
});

test("redacts private-key material held in a warning message", () => {
  // The fd-3 stream is a persisted machine sink like --log-file, and its error
  // event is already redacted, so the warning is the one text field that would
  // otherwise hold key material in the clear. Driven with a raw block rather
  // than a live warning source, since both live sources redact per fragment
  // where they compose -- this pins the safety check, not their composition.
  const body = "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAAB";
  const event = buildWarningEvent(
    "termsExchange",
    `key file rejected: -----BEGIN OPENSSH PRIVATE KEY-----\n${body}\n` +
      `-----END OPENSSH PRIVATE KEY-----`,
  );
  expect(event.message).toContain("[redacted private key]");
  expect(event.message).not.toContain(body);
  expect(event.unescapedMessage).toContain("[redacted private key]");
  expect(event.unescapedMessage).not.toContain(body);
});

test("sanitizes hostile error text through the display boundary", () => {
  const event = buildErrorEvent(new Error(ESC_INJECTION), "run");
  expect(event.message).not.toContain("\x1b");
  expect(event.message).toContain("\\x1b");
});

test("no raw ESC or newline survives serialization of a hostile event", () => {
  // A serialized line must not contain a raw control byte or an embedded newline
  // (which would spoof a second NDJSON line). The escaped forms may appear.
  const line = JSON.stringify(
    buildWarningEvent("termsExchange", "a\x1b[31m\nb"),
  );
  expect(line).not.toContain("\x1b");
  // The sanitizer escaped the newline to a visible \x0a before serialization, so
  // no raw 0x0a survives to spoof a second NDJSON line.
  expect(line.includes("\n")).toBe(false);
});

test("every event is written to fd 3 as a printable-ASCII line", () => {
  // Two fields hold text no escape has touched -- a warning's unescaped text
  // and a fill warning's column names -- and bare JSON.stringify passes DEL,
  // the C1 range, and U+2028 through, so the writer encodes each line with
  // the printable-ASCII encoder behind the --json stdout lines
  // (apps/cli/src/util/jsonLine.ts). Held here over the bytes the writer
  // flushed, for every event the emitter writes, rather than in prose.
  const PRINTABLE_ASCII_ONLY = /^[\x20-\x7e]*$/;
  const hostile =
    `${ESC_INJECTION}\n${RLO_INJECTION}` +
    `${String.fromCharCode(0x7f)}${String.fromCharCode(0x9b)} \u2028 \u{1f600}`;
  const cap = captureFd3Writes();
  const emitter = openEventStreamWithFdWired();
  emitter.stages([{ id: hostile, label: hostile }]);
  emitter.stage(hostile, hostile);
  emitter.stageEnd(hostile, 1234);
  emitter.warning("termsExchange", hostile);
  emitter.payloadReceiveTaken(hostile as Displayable, [hostile], 1);
  emitter.logFileLoss(hostile, 3);
  emitter.invitationRelayEnrollment(hostile, "current");
  emitter.metrics(1000, 2, 1);
  emitter.result(ONE_TO_ONE, {
    intersectionCount: 7,
    reportedByPartner: true,
  });
  const failing = openEventStreamWithFdWired();
  failing.error(new Error(hostile), "run");

  const lines = cap.lines();
  expect(lines).toHaveLength(10);
  for (const line of lines) expect(PRINTABLE_ASCII_ONLY.test(line)).toBe(true);
  // The encoding is of the text alone: each unescaped field parses back to
  // the bytes it was given.
  const warning = JSON.parse(lines[3]) as Record<string, unknown>;
  expect(warning.unescapedMessage).toBe(hostile);
  const taken = JSON.parse(lines[4]) as Record<string, unknown>;
  expect(taken.columns).toEqual([hostile]);
});

// --- fail-closed missing-fd path ---------------------------------------------

test("assertEventStreamFdOpen throws a UsageError when fd 3 is not open", () => {
  const spy = vi.spyOn(fs, "fstatSync").mockImplementation(((fd: number) => {
    // Model an unopened descriptor: fstat raises EBADF.
    throw Object.assign(new Error("EBADF: bad file descriptor, fstat"), {
      code: "EBADF",
    });
    void fd;
  }) as typeof fs.fstatSync);
  expect(() => assertEventStreamFdOpen()).toThrow(UsageError);
  expect(() => assertEventStreamFdOpen()).toThrow(
    /file descriptor 3 is not open/,
  );
  expect(spy).toHaveBeenCalledWith(EVENT_STREAM_FD);
});

// Answer fd 3 from a real descriptor opened with `flags`, so the preflight's
// stat and its zero-length write reach the operating system, not a model of it.
function withFd3OpenedAs(flags: "r" | "w", body: () => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-fd3-"));
  const file = path.join(dir, "events");
  fs.writeFileSync(file, "");
  const fd = fs.openSync(file, flags);
  const realFstatSync = fs.fstatSync;
  const realWriteSync = fs.writeSync;
  vi.spyOn(fs, "fstatSync").mockImplementation(((
    target: number,
    ...rest: unknown[]
  ) =>
    (realFstatSync as (...a: unknown[]) => fs.Stats)(
      target === EVENT_STREAM_FD ? fd : target,
      ...rest,
    )) as typeof fs.fstatSync);
  vi.spyOn(fs, "writeSync").mockImplementation(((
    target: number,
    ...rest: unknown[]
  ) =>
    (realWriteSync as (...a: unknown[]) => number)(
      target === EVENT_STREAM_FD ? fd : target,
      ...rest,
    )) as typeof fs.writeSync);
  try {
    body();
    expect(fs.readFileSync(file, "utf8")).toBe("");
  } finally {
    fs.closeSync(fd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("assertEventStreamFdOpen refuses an fd 3 open only for reading", () => {
  // fstat succeeds on it, so without the write probe every event would be
  // dropped on its first write with nothing said.
  withFd3OpenedAs("r", () => {
    expect(() => assertEventStreamFdOpen()).toThrow(UsageError);
    expect(() => assertEventStreamFdOpen()).toThrow(
      /file descriptor 3 is not open for writing/,
    );
  });
});

// A supervisor that leaves fd 3 closed hands it to the runtime's event loop,
// which passes fstat; the zero-length write then fails with ENXIO on macOS and
// EINVAL on Linux.
test.each(["ENXIO", "EINVAL"])(
  "assertEventStreamFdOpen refuses an fd 3 whose write fails with %s",
  (code) => {
    vi.spyOn(fs, "fstatSync").mockReturnValue({} as fs.Stats);
    vi.spyOn(fs, "writeSync").mockImplementation(() => {
      throw Object.assign(new Error(`${code}: write`), { code });
    });
    expect(() => assertEventStreamFdOpen()).toThrow(UsageError);
    expect(() => assertEventStreamFdOpen()).toThrow(
      /file descriptor 3 is not open for writing; from a shell, add 3>events\.ndjson /,
    );
  },
);

test("assertEventStreamFdOpen accepts a writable fd 3 and writes nothing to it", () => {
  withFd3OpenedAs("w", () => {
    expect(() => assertEventStreamFdOpen()).not.toThrow();
  });
});

test("openEventStream builds no emitter, and never stats fd 3, when the flag is off", () => {
  const spy = vi.spyOn(fs, "fstatSync");
  expect(openEventStream(undefined)).toBeUndefined();
  expect(openEventStream(false)).toBeUndefined();
  expect(spy).not.toHaveBeenCalled();
});

test("openEventStream takes the fail-closed preflight before it hands back an emitter", () => {
  // Preflight and construction are fused so a second opener cannot acquire a
  // writer that skipped the check: an unwired fd 3 yields the usage error, never
  // an emitter that would drop every event it is later given.
  vi.spyOn(fs, "fstatSync").mockImplementation(((fd: number) => {
    throw Object.assign(new Error("EBADF: bad file descriptor, fstat"), {
      code: "EBADF",
    });
    void fd;
  }) as typeof fs.fstatSync);
  expect(() => openEventStream(true)).toThrow(UsageError);

  vi.mocked(fs.fstatSync).mockReturnValue({} as fs.Stats);
  vi.spyOn(fs, "writeSync").mockReturnValue(0);
  expect(openEventStream(true)).toBeDefined();
});

// --- persistence loss on a completed run --------------------------------------

test("reportPersistenceLoss warns on the stream and sets the persistence-loss exit code", () => {
  // Both machine channels at once: a supervisor reading fd 3 gets the warning, a
  // supervisor reading only exit status gets 73 (EX_CANTCREAT) -- the literal the
  // exit-code contract in docs/WHEN_A_RUN_FAILS.md publishes, and not the 69 that
  // says the exchange did not happen and may be retried.
  const cap = captureFd3Writes();
  const exitCodeBefore = process.exitCode;
  try {
    reportPersistenceLoss(
      "the record was not written",
      openEventStreamWithFdWired(),
    );
    expect(process.exitCode).toBe(73);
    expect(process.exitCode).toBe(PERSISTENCE_LOSS_EXIT_CODE);
  } finally {
    process.exitCode = exitCodeBefore;
  }
  const lines = cap.lines();
  expect(lines).toHaveLength(1);
  const event = JSON.parse(lines[0]) as StreamEvent;
  expect(event.type).toBe("warning");
  // The source travels with the exit code: this function is the only writer of
  // either, so a supervisor reads the loss off the event without the code and
  // off the code without the stream.
  expect((event as { source: string }).source).toBe("persistenceLoss");
  expect((event as { message: string }).message).toBe(
    "the record was not written",
  );
});

test("each warning source is a distinct value", () => {
  // A new source that reused an existing value would leave a supervisor unable
  // to tell the two notices apart, which is what the field exists for.
  expect(new Set(WARNING_SOURCES).size).toBe(WARNING_SOURCES.length);
});

test("reportPersistenceLoss still moves the exit code with no stream open", () => {
  // The default run: --event-stream is off, so there is no emitter and nothing
  // reaches fd 3 -- but the loss must still be visible to a bare supervisor.
  const writeSync = vi.spyOn(fs, "writeSync");
  const exitCodeBefore = process.exitCode;
  try {
    reportPersistenceLoss("the configuration was not written", undefined);
    expect(process.exitCode).toBe(PERSISTENCE_LOSS_EXIT_CODE);
  } finally {
    process.exitCode = exitCodeBefore;
  }
  expect(writeSync).not.toHaveBeenCalled();
});

// --- NDJSON writer framing ----------------------------------------------------

// Capture every buffer the writer flushes to fd 3, reassembling the bytes so a
// short write (a partial writeSync return) is exercised too.
function captureFd3Writes(): { lines: () => string[]; short?: boolean } {
  const chunks: Buffer[] = [];
  vi.spyOn(fs, "writeSync").mockImplementation(((
    fd: number,
    buffer: Buffer,
    offset: number,
    length: number,
  ) => {
    expect(fd).toBe(EVENT_STREAM_FD);
    const slice = buffer.subarray(offset, offset + length);
    chunks.push(Buffer.from(slice));
    return length;
  }) as unknown as typeof fs.writeSync);
  return {
    lines: () =>
      Buffer.concat(chunks)
        .toString("utf8")
        .split("\n")
        .filter((l) => l.length > 0),
  };
}

test("emits one NDJSON object per line to fd 3, each a valid event", () => {
  const cap = captureFd3Writes();
  const emitter = openEventStreamWithFdWired();
  emitter.stages([{ id: "confirming protocol", label: "Confirming protocol" }]);
  emitter.stage("stage 1 / 1", "Linking key 1 / 1");
  emitter.stageEnd("stage 1 / 1", 42);
  emitter.warning("termsExchange", "a warning");
  emitter.metrics(500, 1, 2);
  emitter.result(ONE_TO_ONE, undefined, undefined, TABLE);

  const lines = cap.lines();
  expect(lines).toHaveLength(6);
  for (const line of lines) {
    const parsed: unknown = JSON.parse(line);
    expect(validateEvent(parsed)).toBe(true);
    // The version is readable from any single line on its own.
    expect((parsed as { v: number }).v).toBe(EVENT_STREAM_VERSION);
  }
  expect(lines.map((l) => (JSON.parse(l) as StreamEvent).type)).toEqual([
    "stages",
    "stage",
    "stageEnd",
    "warning",
    "metrics",
    "result",
  ]);
});

test("drains a short write so a long line is never truncated", () => {
  const chunks: Buffer[] = [];
  // Return 1 byte per call to force the drain loop over many iterations.
  vi.spyOn(fs, "writeSync").mockImplementation(((
    _fd: number,
    buffer: Buffer,
    offset: number,
  ) => {
    chunks.push(Buffer.from(buffer.subarray(offset, offset + 1)));
    return 1;
  }) as unknown as typeof fs.writeSync);

  const message = "x".repeat(200);
  openEventStreamWithFdWired().warning("termsExchange", message);
  const written = Buffer.concat(chunks).toString("utf8");
  expect(written.endsWith("\n")).toBe(true);
  expect(JSON.parse(written.trimEnd())).toEqual(
    buildWarningEvent("termsExchange", message),
  );
});

test("a broken pipe stops the writer without throwing into the exchange", () => {
  // One emitter, so one writer: the broken flag has to survive between the two
  // emissions below for the retry to be suppressed. Opened before the pipe
  // breaks, as a supervisor's read end closes only after the run starts.
  const emitter = openEventStreamWithFdWired();
  let calls = 0;
  vi.spyOn(fs, "writeSync").mockImplementation((() => {
    calls += 1;
    throw Object.assign(new Error("EPIPE: broken pipe, write"), {
      code: "EPIPE",
    });
  }) as unknown as typeof fs.writeSync);

  expect(() =>
    emitter.result(ONE_TO_ONE, undefined, undefined, TABLE),
  ).not.toThrow();
  // A later emit does not retry the write once the stream is marked broken.
  emitter.warning("termsExchange", "raised after the broken write");
  expect(calls).toBe(1);
});

test("no event is written after the terminal event", () => {
  // A consumer may stop reading at the terminal event, so the stream ends
  // there. The transport teardown runs after it, and anything that or a later
  // site raises would land where nobody is bound to look; the writer refuses
  // it and the run states it on the operator log instead.
  const cap = captureFd3Writes();
  const emitter = openEventStreamWithFdWired();
  emitter.warning("termsExchange", "raised before the outcome");
  emitter.result(ONE_TO_ONE, undefined, undefined, TABLE);
  emitter.warning("termsExchange", "raised while the transport closed");
  emitter.metrics(1, 0, 0);
  emitter.error(new Error("a fault raised during teardown"), "output");

  expect(cap.lines().map((l) => (JSON.parse(l) as StreamEvent).type)).toEqual([
    "warning",
    "result",
  ]);
});

test("a terminal error closes the stream as a terminal result does", () => {
  const cap = captureFd3Writes();
  const emitter = openEventStreamWithFdWired();
  emitter.error(new Error("the exchange failed"), "run");
  emitter.warning("termsExchange", "raised while the transport closed");

  expect(cap.lines().map((l) => (JSON.parse(l) as StreamEvent).type)).toEqual([
    "error",
  ]);
});

describe("a warning that marks this side's own path", () => {
  const OWN = "C:\\work\\results";
  const marked = messageWithOperatorText`the output folder ${operatorSuppliedText(
    OWN,
  )} is inside ${"C:\\share"}`;

  test("shows the path as typed, escapes the rest, and states the parts", () => {
    const event = buildWarningEvent("runFilesInSharedFolder", marked);
    expect(event.message).toBe(
      `the output folder ${OWN} is inside C:\\\\share`,
    );
    expect(event.unescapedMessage).toBe(marked.text);
    expect(event.unescapedMessageSpans).toEqual([
      { text: "the output folder ", operatorSupplied: false },
      { text: OWN, operatorSupplied: true },
      { text: " is inside ", operatorSupplied: false },
      { text: "C:\\share", operatorSupplied: false },
    ]);
  });

  test("states no parts where nothing in the message is marked", () => {
    expect(
      buildWarningEvent("runFilesInSharedFolder", marked.text),
    ).not.toHaveProperty("unescapedMessageSpans");
  });

  test("states no parts of a text the cut shortened", () => {
    const long = messageWithOperatorText`${marked}${"x".repeat(WARNING_MESSAGE_MAX_DISPLAY_LENGTH)}`;
    const event = buildWarningEvent("runFilesInSharedFolder", long);
    expect(event).not.toHaveProperty("unescapedMessageSpans");
    expect(event.unescapedMessage).toContain(DISPLAY_TRUNCATION_MARKER);
  });

  test.each(
    WARNING_SOURCES.filter((source) => !isWarningSourceWithOwnText(source)),
  )("ignores the mark on %s", (source) => {
    const event = buildWarningEvent(source, marked);
    expect(event).not.toHaveProperty("unescapedMessageSpans");
    expect(event.message).toContain("C:\\\\work\\\\results");
  });
});

test("a Windows result path is stated as typed", () => {
  const resultPath = "C:\\work\\results\\alcove-results.csv";
  expect(
    buildResultEvent(ONE_TO_ONE, undefined, undefined, {
      matchedRows: 1,
      resultPath,
    }).resultPath,
  ).toBe(resultPath);
});
