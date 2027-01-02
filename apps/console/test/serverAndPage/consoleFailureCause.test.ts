import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  CLEAR_LEFTOVER_FILES_STEP,
  COORDINATION_SERVER_CONNECTION_FAILED_REMEDY,
  KEPT_FILES_STEP,
  OLDER_KEY_FILE_NO_SHOW_REMEDY,
  SFTP_CONNECTIONS_REFUSED_REMEDY,
  SFTP_LOCK_FILE_NOT_CREATED_REMEDY,
  SFTP_SESSIONS_CUT_OFF_REMEDY,
  UNREAD_MESSAGES_OVER_LIMIT_REMEDY,
  failureCauseFromUntrusted,
  failureCauseSentence,
  markFailureCause,
  setOverLimitError,
  setOverLimitRemedy,
  turnCredentialNotMintedRemedy,
} from "@alcove/failure-causes/failureCause";
import {
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  DISPLAY_TRUNCATION_MARKER,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  ERROR_MESSAGE_CHAIN_FIELD,
  ERROR_NEXT_STEP_FIELD,
  ERROR_NEXT_STEP_SPANS_FIELD,
} from "@alcove/console-job-api/relayErrorChain";
import {
  PARTNER_REFUSED_EXIT_CODE,
  failureCauseStreamField,
} from "@alcove/cli-contract";
import {
  PROXY_VARIABLES,
  startConnectProxy,
} from "@alcove/testkit/connectProxy";
import {
  RELAY_ALERT_MAX_WORDS,
  relayStepFaults,
} from "@alcove/failure-causes/testing/relayStepRule";
import {
  errorWithPartnerCauseLinks,
  partnerOriginText,
} from "@alcove/untrusted-text/partnerOriginText";
import {
  keepFirstPartyLineBreaks,
  redactAndSanitizeForDisplay,
  sanitizeErrorForDisplay,
  sanitizeKeepingLineBreaks,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  proxyFailureSteps,
  useEnvironmentProxy,
} from "@alcove/connection-settings/environmentProxy";
import { KEX_HANDSHAKE_TIMEOUT_MESSAGE } from "@alcove/session/kex";
import { PeerAbortError } from "@alcove/errors/errors";
import { REPRESENTATIVE_FAILURE_CAUSES } from "@alcove/failure-causes/testing/failureCauseSamples";
import { quickExchangeStep } from "@alcove/failure-causes/termsDifference";

import {
  CONNECTION_TUNING_HEADING,
  IGNORE_FILES_OLDER_THAN_LABEL,
  PEER_TIMEOUT_LABEL,
} from "@console/connectionTuningModel";
import {
  EXCHANGE_FILES_HEADING,
  LOCKLESS_RENDEZVOUS_LABEL,
  RETAIN_FILES_LABEL,
  exchangeFilesOptions,
} from "@exchange/exchangeFilesModel";
import {
  GO_BACK_TO_EDITING,
  OPEN_CONFIGURATION_LABEL,
  REOPEN_CONFIGURATION_LABEL,
} from "@console/mountedConfiguration";
import {
  RELAY_PROXY_STEPS_CAP,
  validateAndSanitizeEvent,
} from "@jobs/cliDriver";
import {
  RUN_DIAGNOSTICS_HEADING,
  SWEEP_CONTROL_LABEL,
} from "@psi/runDiagnosticsModel";
import {
  RelayedSelfExplainingError,
  RelayedTerminalError,
  relayedTerminalErrorOf,
} from "@psi/jobClient/serverJobExchangeDriver";
import {
  failureFor,
  reattachedRunFailure,
  sanitizedFailureMessage,
} from "@exchange/runFailure";
import { consoleFailureForCause } from "@console/consoleFailureCause";
import { exchangeFilesFromOptions } from "@console/loadedConfig";

import type {
  FailureCause,
  FailureCauseKind,
  FailureCauseOfKind,
  NoDirectConnectionRelay,
} from "@alcove/failure-causes/failureCause";
import type { ConnectProxy } from "@alcove/testkit/connectProxy";
import type { ExchangeSeat } from "@exchange/exchangeRun";
import type { FailureContext } from "@exchange/runFailure";

// Every kind is a key, so a cause the catalog adds fails to compile here until
// it has samples, and the checks below run over its copy.
const SAMPLES: {
  readonly [K in FailureCauseKind]: ReadonlyArray<FailureCauseOfKind<K>>;
} = {
  "partner-never-arrived": [
    { kind: "partner-never-arrived", channel: "filedrop", waitedMs: 90_000 },
    { kind: "partner-never-arrived", channel: "sftp" },
    { kind: "partner-never-arrived" },
    {
      kind: "partner-never-arrived",
      channel: "filedrop",
      waitedMs: 90_000,
      sharedName: true,
    },
    {
      kind: "partner-never-arrived",
      channel: "filedrop",
      waitedMs: 90_000,
      ignoredHello: { ageMs: 7_200_000, windowMs: 90_000 },
    },
    {
      kind: "partner-never-arrived",
      channel: "sftp",
      waitedMs: 90_000,
      sharedName: true,
      ignoredHello: { ageMs: 7_200_000, windowMs: 90_000 },
    },
  ],
  "folder-missing": [
    { kind: "folder-missing", path: "/data/drop", code: "ENOENT" },
    { kind: "folder-missing", path: "/data/drop", code: "ENOTDIR" },
  ],
  "relay-registrar-unreachable": [
    {
      kind: "relay-registrar-unreachable",
      host: "relay.example.org",
      port: 8443,
      failure: "no-connection",
      code: "ECONNREFUSED",
    },
    {
      kind: "relay-registrar-unreachable",
      host: "relay.example.org",
      port: 8443,
      failure: "name-not-resolved",
      code: "ENOTFOUND",
    },
    {
      kind: "relay-registrar-unreachable",
      host: "relay.example.org",
      port: 8443,
      failure: "no-answer",
      timedOutMs: 15_000,
    },
  ],
  "relay-key-not-registered": [
    { kind: "relay-key-not-registered", failure: "other-key" },
    { kind: "relay-key-not-registered", failure: "request-refused" },
    { kind: "relay-key-not-registered", failure: "key-not-kept" },
    { kind: "relay-key-not-registered", failure: "not-confirmed" },
    {
      kind: "relay-key-not-registered",
      failure: "not-confirmed",
      nextRunRetries: true,
    },
  ],
  "partner-stopped-responding": [
    { kind: "partner-stopped-responding", silentMs: 120_000 },
  ],
  "set-over-limit": [
    {
      kind: "set-over-limit",
      stage: "before-contact",
      limit: "set-maximum",
      valueCount: 17_000_000,
      limitValues: 16_777_216,
      scope: "first-key",
    },
    {
      kind: "set-over-limit",
      stage: "after-terms",
      limit: "partner-ceiling",
      valueCount: 12,
      limitValues: 11,
      scope: "every-key",
    },
    {
      kind: "set-over-limit",
      stage: "in-round",
      limit: "set-maximum",
      valueCount: 16_777_217,
      limitValues: 16_777_216,
    },
    { kind: "set-over-limit", stage: "before-contact", limit: "uncounted" },
    { kind: "set-over-limit", stage: "after-terms", limit: "uncounted" },
  ],
  "single-pass-over-limit": [
    {
      kind: "single-pass-over-limit",
      limit: "frame",
      frame: "request",
      frameBytes: 70_001,
      limitBytes: 65_536,
    },
    {
      kind: "single-pass-over-limit",
      limit: "distinct-values",
      limitValues: 122_713_351,
    },
    {
      kind: "single-pass-over-limit",
      limit: "value-slots",
      local: { effectiveKeyCount: 2, recordCount: 2 },
      partner: { effectiveKeyCount: 2, recordCount: 5 },
      limitSlots: 6,
      cascadeFits: true,
    },
  ],
  "matches-over-limit": [{ kind: "matches-over-limit", list: "grouping" }],
  "shared-secret-unusable": [
    { kind: "shared-secret-unusable", problem: "malformed" },
    {
      kind: "shared-secret-unusable",
      problem: "expired",
      expires: "2026-07-08T19:32:00.000Z",
      stage: "before-handshake",
    },
  ],
  "key-file-unusable": [
    {
      kind: "key-file-unusable",
      path: "/data/.alcove.key",
      problem: "missing",
    },
    {
      kind: "key-file-unusable",
      path: "/data/.alcove.key",
      problem: "not-a-file",
    },
    {
      kind: "key-file-unusable",
      path: "/data/.alcove.key",
      problem: "unreadable",
      accessRefused: true,
    },
    {
      kind: "key-file-unusable",
      path: "/data/.alcove.key",
      problem: "unreadable",
    },
    {
      kind: "key-file-unusable",
      path: "/data/.alcove.key",
      problem: "malformed",
    },
    { kind: "key-file-unusable", path: "/data/.alcove.key", problem: "newer" },
  ],
  "partner-not-verified": [{ kind: "partner-not-verified" }],
  "partner-stopped-at-matching": [{ kind: "partner-stopped-at-matching" }],
  "partner-refused-certificate": [
    { kind: "partner-refused-certificate", certificate: "absent" },
    { kind: "partner-refused-certificate", certificate: "divergent" },
  ],
  "message-write-unconfirmed": [
    { kind: "message-write-unconfirmed", failure: "write-incomplete" },
    { kind: "message-write-unconfirmed", failure: "sequence-spent", seq: 4 },
  ],
  "shared-name-at-entry": [{ kind: "shared-name-at-entry" }],
  "other-run-files-at-entry": [
    { kind: "other-run-files-at-entry" },
    { kind: "other-run-files-at-entry", severalPartnerHellos: true },
    { kind: "other-run-files-at-entry", keptFiles: true },
  ],
  "key-exchange-timed-out": [
    { kind: "key-exchange-timed-out" },
    { kind: "key-exchange-timed-out", atInactivityLimit: true },
    { kind: "key-exchange-timed-out", unconfirmedHello: true },
  ],
  "inactivity-limit-reached": [
    {
      kind: "inactivity-limit-reached",
      wait: "message",
      waitedMs: 120_000,
      limit: "setting",
    },
    { kind: "inactivity-limit-reached", wait: "message", waitedMs: 30_000 },
    {
      kind: "inactivity-limit-reached",
      wait: "message",
      waitedMs: 120_000,
      limit: "setting",
      unconfirmedHello: true,
    },
    {
      kind: "inactivity-limit-reached",
      wait: "delivery",
      waitedMs: 28_800_000,
      limit: "record-counts",
    },
    {
      kind: "inactivity-limit-reached",
      wait: "file-operation",
      waitedMs: 3_600_000,
      limit: "setting",
    },
  ],
  "rename-refused": [{ kind: "rename-refused" }],
  "unread-messages-over-limit": [
    {
      kind: "unread-messages-over-limit",
      limit: "bytes",
      limitBytes: 1_879_048_192,
    },
    {
      kind: "unread-messages-over-limit",
      limit: "messages",
      limitMessages: 1_024,
    },
  ],
  "coordination-server-connection-failed": [
    { kind: "coordination-server-connection-failed", failure: "no-connection" },
    {
      kind: "coordination-server-connection-failed",
      failure: "server-error",
      waiting: true,
    },
    {
      kind: "coordination-server-connection-failed",
      failure: "no-confirmation",
      timedOutMs: 30_000,
    },
  ],
  "role-taken": [
    { kind: "role-taken", at: "coordination-server" },
    { kind: "role-taken", at: "relay", heldMs: 30_000 },
  ],
  "coordination-key-refused": [{ kind: "coordination-key-refused" }],
  "coordination-certificate-unverified": [
    { kind: "coordination-certificate-unverified", check: "failed" },
    { kind: "coordination-certificate-unverified", check: "skipped-proxy" },
  ],
  "partner-left-before-start": [
    { kind: "partner-left-before-start", at: "coordination-server" },
    { kind: "partner-left-before-start", at: "relay" },
  ],
  "partner-connection-closed": [{ kind: "partner-connection-closed" }],
  "no-direct-connection": [
    { kind: "no-direct-connection", relay: "none" },
    { kind: "no-direct-connection", relay: "turn" },
    { kind: "no-direct-connection", relay: "websocket" },
    { kind: "no-direct-connection", relay: "left-out" },
  ],
  "turn-key-refused": [
    { kind: "turn-key-refused", provider: "cloudflare", status: 401 },
    { kind: "turn-key-refused", provider: "cloudflare", status: 404 },
  ],
  "turn-credential-not-minted": [
    {
      kind: "turn-credential-not-minted",
      provider: "cloudflare",
      failure: "no-answer",
      timedOutMs: 15_000,
    },
    {
      kind: "turn-credential-not-minted",
      provider: "cloudflare",
      failure: "no-usable-server",
    },
  ],
  "relay-key-refused": [
    { kind: "relay-key-refused", state: "not-enrolled" },
    { kind: "relay-key-refused", state: "other-key" },
    { kind: "relay-key-refused", state: "other-key-after-rotation" },
    {
      kind: "relay-key-refused",
      state: "not-enrolled",
      relaySource: "invitation",
    },
    {
      kind: "relay-key-refused",
      state: "other-key",
      relaySource: "invitation",
    },
    {
      kind: "relay-key-refused",
      state: "other-key-after-rotation",
      relaySource: "invitation",
    },
  ],
  "relay-proof-expired": [
    { kind: "relay-proof-expired" },
    { kind: "relay-proof-expired", relayClock: "used" },
    { kind: "relay-proof-expired", relayClock: "unusable" },
  ],
  "relay-connection-failed": [
    { kind: "relay-connection-failed", failure: "no-connection" },
    { kind: "relay-connection-failed", failure: "full" },
    { kind: "relay-connection-failed", failure: "unexpected-message" },
    { kind: "relay-connection-failed", failure: "partner-dropped" },
    { kind: "relay-connection-failed", failure: "lost", closeCode: 1006 },
  ],
  "partner-channel-not-reliable": [{ kind: "partner-channel-not-reliable" }],
  "sftp-host-key-not-pinned": [{ kind: "sftp-host-key-not-pinned" }],
  "sftp-host-key-not-trusted": [{ kind: "sftp-host-key-not-trusted" }],
  "sftp-host-key-not-read": [{ kind: "sftp-host-key-not-read" }],
  "sftp-host-key-changed": [
    { kind: "sftp-host-key-changed", presented: `SHA256:${"A".repeat(43)}` },
  ],
  "sftp-server-not-ssh": [
    { kind: "sftp-server-not-ssh", answer: "closed-unanswered" },
    { kind: "sftp-server-not-ssh", answer: "non-ssh", shape: "http" },
  ],
  "sftp-connections-refused": [{ kind: "sftp-connections-refused" }],
  "sftp-sessions-cut-off": [{ kind: "sftp-sessions-cut-off" }],
  "sftp-server-unreachable": [
    {
      kind: "sftp-server-unreachable",
      host: "sftp.example.org",
      port: 22,
      failure: "no-connection",
      code: "ECONNREFUSED",
    },
    {
      kind: "sftp-server-unreachable",
      host: "sftp.example.org",
      port: 22,
      failure: "name-not-resolved",
      code: "ENOTFOUND",
    },
    {
      kind: "sftp-server-unreachable",
      host: "sftp.example.org",
      port: 22,
      failure: "no-answer",
      timedOutMs: 30_000,
    },
  ],
  "sftp-sign-in-refused": [
    { kind: "sftp-sign-in-refused", username: "ana", credential: "password" },
    { kind: "sftp-sign-in-refused", username: "ana", credential: "key" },
    {
      kind: "sftp-sign-in-refused",
      username: "ana",
      credential: "password-and-key",
    },
    { kind: "sftp-sign-in-refused", username: "ana" },
  ],
  "sftp-sign-in-unfinished": [
    {
      kind: "sftp-sign-in-unfinished",
      username: "ana",
      credential: "password",
    },
    {
      kind: "sftp-sign-in-unfinished",
      username: "ana",
      credential: "key",
      timedOutMs: 30_000,
    },
    { kind: "sftp-sign-in-unfinished", username: "ana" },
  ],
  "sftp-folder-missing": [
    { kind: "sftp-folder-missing", path: "/exchange/county" },
  ],
  "sftp-key-exchange-unsupported": [
    { kind: "sftp-key-exchange-unsupported", missing: ["X25519"] },
  ],
  "sftp-connect-timed-out": [
    { kind: "sftp-connect-timed-out", phase: "handshake", timedOutMs: 30_000 },
  ],
  "sftp-lock-file-not-created": [{ kind: "sftp-lock-file-not-created" }],
  "exchange-file-not-regular": [
    { kind: "exchange-file-not-regular", path: "/exchange/hello.json" },
  ],
  "file-handling-mismatch": [
    {
      kind: "file-handling-mismatch",
      setting: "retain-files",
      thisSideOn: true,
    },
    {
      kind: "file-handling-mismatch",
      setting: "lockless-rendezvous",
      thisSideOn: false,
    },
  ],
  "result-not-delivered": [
    { kind: "result-not-delivered", failure: "stalled", timedOutMs: 60_000 },
    { kind: "result-not-delivered", failure: "write-failed" },
  ],
  "result-file-not-written": [
    { kind: "result-file-not-written", path: "/work/results" },
  ],
  "terms-change-not-taken": [
    { kind: "terms-change-not-taken", reason: "unattended" },
    { kind: "terms-change-not-taken", reason: "not-continuable" },
  ],
  "payload-columns-declined": [
    { kind: "payload-columns-declined", configuration: "not-recorded" },
  ],
  "payload-columns-not-recorded": [{ kind: "payload-columns-not-recorded" }],
  "memory-shortfall": [
    {
      kind: "memory-shortfall",
      check: "own-input",
      records: 140_000_000,
      needBytes: 20_160_000_000,
      heapLimitBytes: 20_001_587_200,
      suggestedHeapMiB: 124_836,
    },
    {
      kind: "memory-shortfall",
      check: "partner-message",
      messageBytes: 52_428_800,
      needBytes: 3_000_000_000,
      availableBytes: 1_000_000_000,
    },
  ],
  "matching-column-blank": [
    { kind: "matching-column-blank", columns: [{ name: "ssn", type: "ssn" }] },
    {
      kind: "matching-column-blank",
      columns: [
        { name: "ssn", type: "ssn" },
        { name: "home phone", type: "phone_number" },
      ],
    },
  ],
  "final-message-unconfirmed": [
    { kind: "final-message-unconfirmed", ending: "wait-expired" },
  ],
};

// The kinds the console states in copy outside its remedy map, and the kinds
// only a run the console never starts raises.
const KINDS_WITHOUT_CONSOLE_REMEDY: ReadonlyArray<FailureCauseKind> = [
  "partner-not-verified",
  "sftp-host-key-not-trusted",
  "sftp-host-key-not-read",
  "sftp-connect-timed-out",
  "result-not-delivered",
  "result-file-not-written",
  "terms-change-not-taken",
  "payload-columns-declined",
  "final-message-unconfirmed",
];

const hasConsoleRemedy = (cause: FailureCause): boolean =>
  !KINDS_WITHOUT_CONSOLE_REMEDY.includes(cause.kind);

/** A relayed failure as the job client builds it off the CLI's event. */
function relayed(
  message: string,
  fields: { failureCause?: FailureCause; exitCode?: number },
): RelayedTerminalError {
  const error = new RelayedSelfExplainingError(message);
  error.failureCause = fields.failureCause;
  error.exitCode = fields.exitCode;
  return error;
}

/**
 * The failure the seat raises for the CLI's terminal `error` event, through
 * the relay's validation and the seat's read of what the relay sent. `report`
 * and `nextStep` are the CLI's message without its step and the step, which
 * the CLI emits as `message` and `nextStep`.
 */
function relayedFromCli({
  report,
  nextStep,
  nextStepSpans,
  proxySteps,
  cause,
  exitCode,
  recoveryHint = nextStep !== undefined,
  internalFault = false,
  partnerMayHaveRestarted,
  sendNextStep = true,
}: {
  report: string;
  nextStep?: string;
  nextStepSpans?: unknown;
  proxySteps?: unknown;
  cause?: FailureCause;
  exitCode: number;
  recoveryHint?: boolean;
  internalFault?: boolean;
  partnerMayHaveRestarted?: unknown;
  sendNextStep?: boolean;
}): RelayedTerminalError {
  const event = validateAndSanitizeEvent({
    v: 1,
    type: "error",
    category: "exchange",
    message: nextStep === undefined ? report : `${report}\n${nextStep}`,
    ...(nextStep !== undefined && sendNextStep ? { nextStep } : {}),
    ...(nextStepSpans !== undefined ? { nextStepSpans } : {}),
    ...(proxySteps !== undefined ? { proxySteps } : {}),
    ...(recoveryHint ? { recoveryHint: true } : {}),
    ...(internalFault ? { internalFault: true } : {}),
    ...(partnerMayHaveRestarted !== undefined
      ? { partnerMayHaveRestarted }
      : {}),
    exitCode,
    ...(cause !== undefined ? { cause } : {}),
  });
  if (event === null) throw new Error("the relay refused the event");
  return relayedTerminalErrorOf(event);
}

const BOTH_SWEPT =
  "If your partner also cleared leftover files when starting, one of you " +
  "may have removed the other's files. Both of you turn off " +
  `"${SWEEP_CONTROL_LABEL}" before the next run.`;

/** The one command of the CLI's a remedy prints with its flag, for the
 * operator to run in the working folder. */
const REPLACE_RELAY_KEY_COMMAND = "alcove relay enroll --replace-relay-key";

const CLI_NO_SHOW_MESSAGE =
  "Your partner did not arrive in the shared folder within 90 seconds.\n" +
  "Check that you and your partner use the same folder and that it is " +
  "syncing, then run again; --peer-timeout sets how long to wait.";

describe("a console run that failed on a catalog cause", () => {
  test.each(
    Object.values(SAMPLES)
      .flat()
      .filter(hasConsoleRemedy)
      .map((cause) => [JSON.stringify(cause), cause] as const),
  )("%s shows the catalog's sentence and the console's remedy", (_, cause) => {
    const failure = failureFor(
      "exchange",
      relayed("the CLI's text", { failureCause: cause, exitCode: 69 }),
      { channel: "filedrop" },
    );
    expect(failure.message.startsWith(`${failureCauseSentence(cause)} `)).toBe(
      true,
    );
    // The certificate and memory remedies' flags are docker run's and Node's,
    // not the CLI's.
    if (
      cause.kind !== "coordination-certificate-unverified" &&
      cause.kind !== "memory-shortfall"
    )
      expect(
        failure.message.replace(REPLACE_RELAY_KEY_COMMAND, ""),
      ).not.toContain("--");
    expect(failure.message).not.toContain("the CLI's text");
    expect(failure.reportedCause).toBeUndefined();
    expect(failure.title).not.toBe("Exchange failed");
    expect(failure.retry).toBe(
      cause.kind === "partner-stopped-at-matching" ||
        (cause.kind === "partner-refused-certificate" &&
          cause.certificate === "absent") ||
        cause.kind === "shared-secret-unusable" ||
        cause.kind === "message-write-unconfirmed" ||
        cause.kind === "coordination-key-refused" ||
        cause.kind === "partner-channel-not-reliable" ||
        cause.kind === "sftp-host-key-changed" ||
        cause.kind === "sftp-host-key-not-pinned" ||
        cause.kind === "sftp-sign-in-refused" ||
        cause.kind === "sftp-sign-in-unfinished" ||
        cause.kind === "sftp-folder-missing" ||
        (cause.kind === "coordination-certificate-unverified" &&
          cause.check === "failed")
        ? "withheld"
        : "offered",
    );
  });

  test.each(SAMPLES["result-not-delivered"])(
    "an undelivered result ($failure) takes no console remedy and shows the CLI's report",
    (cause) => {
      expect(consoleFailureForCause(cause)).toBeUndefined();
      const failure = failureFor(
        "exchange",
        relayed("the CLI's text", { failureCause: cause, exitCode: 73 }),
        { channel: "filedrop" },
      );
      expect(failure.message).toBe(
        "The exchange stopped. Its report below states the cause and what " +
          "to do next.",
      );
      expect(failure.reportedCause).toContain("the CLI's text");
    },
  );

  test("a results file not written says once not to run the exchange again, with the folder in the report", () => {
    const [cause] = SAMPLES["result-file-not-written"];
    const report = `${failureCauseSentence(cause)}\ncaused by: EACCES`;
    const failure = failureFor(
      "output",
      relayedFromCli({
        report,
        // As the command-line tool states it (apps/cli/src/failureRemedy.ts).
        nextStep:
          "The linkage completed and your partner has their part, so do not " +
          "run this exchange again: a second run would send your data for an " +
          "exchange that already happened. Make /work/results a folder this " +
          "run's account can write to, with free disk space, before your next " +
          "exchange. This run's results were not kept. If you need them, " +
          "agree on a new exchange with your partner, which sends your data " +
          "again.",
        cause,
        exitCode: 73,
      }),
      { channel: "filedrop" },
    );
    expect(failure.title).toBe("Results unavailable");
    expect(failure.message).toContain("do not run this exchange again");
    expect(failure.reportedCause).toContain("/work/results");
    expect(failure.reportedCause).toContain("EACCES");
    expect(failure.reportedCause).not.toMatch(/again|agree on/);
  });

  // The event as the command-line tool writes it on Windows, to the page.
  test("a Windows path of this party's own is shown as typed", () => {
    const folder = "C:\\work\\results";
    const lost = {
      kind: "result-file-not-written",
      path: folder,
    } as const;
    const failure = failureFor(
      "output",
      relayedFromCli({
        report: `${failureCauseSentence(lost)}\ncaused by: ENOSPC`,
        cause: failureCauseStreamField(lost),
        exitCode: 73,
      }),
      { channel: "filedrop" },
    );
    expect(failure.reportedCause).toBe(
      `${failureCauseSentence(lost)}\ncaused by: ENOSPC`,
    );

    const missing = {
      kind: "key-file-unusable",
      path: "C:\\work\\.alcove.key",
      problem: "missing",
    } as const;
    expect(
      failureFor(
        "exchange",
        relayedFromCli({
          report: failureCauseSentence(missing),
          cause: failureCauseStreamField(missing),
          exitCode: 64,
        }),
        { channel: "filedrop" },
      ).message,
    ).toContain(failureCauseSentence(missing));
  });

  // The system's own error behind the cause names the same folder.
  test("a Windows path of this party's own is shown as typed in the system's error too", () => {
    const folder = "C:\\work\\results";
    const lost = { kind: "result-file-not-written", path: folder } as const;
    const link = `ENOSPC, open '${folder}\\out.csv'`;
    expect(
      failureFor(
        "output",
        relayedFromCli({
          report: `${failureCauseSentence(lost)}\ncaused by: ${link}`,
          cause: failureCauseStreamField(lost),
          exitCode: 73,
        }),
        { channel: "filedrop" },
      ).reportedCause,
    ).toBe(`${failureCauseSentence(lost)}\ncaused by: ${link}`);
  });

  test("a cause a server or a partner has a part in leaves the chain escaped", () => {
    const cause = {
      kind: "sftp-sign-in-refused",
      username: "COUNTY\\ana",
    } as const;
    const event = validateAndSanitizeEvent({
      v: 1,
      type: "error",
      category: "exchange",
      message: `${failureCauseSentence(cause)}\ncaused by: denied COUNTY\\ana`,
      cause: failureCauseStreamField(cause),
      exitCode: 69,
    });
    expect(event?.[ERROR_MESSAGE_CHAIN_FIELD]).toEqual([
      sanitizeForDisplay(failureCauseSentence(cause)),
      "denied COUNTY\\\\ana",
    ]);
    // The page states the cause itself, with the username as typed.
    expect(
      failureFor("exchange", relayedTerminalErrorOf(event!), {
        channel: "sftp",
      }).message,
    ).toContain(failureCauseSentence(cause));
  });

  test("any other lost write keeps the command-line tool's next step in the report", () => {
    const failure = failureFor(
      "output",
      relayedFromCli({
        report: "the write stopped",
        nextStep: "Report this to the maintainers.",
        exitCode: 73,
      }),
      { channel: "filedrop" },
    );
    expect(failure.reportedCause).toContain("Report this to the maintainers.");
  });

  test.each(SAMPLES["terms-change-not-taken"])(
    "a terms change not taken ($reason) takes no console remedy and keeps the console's terms account",
    (cause) => {
      expect(consoleFailureForCause(cause)).toBeUndefined();
      const error = relayed("the CLI's text", {
        failureCause: cause,
        exitCode: 64,
      });
      error.termsChange = {
        proposalWritten: true,
        delta: {
          received: { added: ["county"], removed: [] },
          sent: undefined,
          partnerDeduplicate: undefined,
          otherTerms: [],
        },
      };
      const failure = failureFor("config", error);
      expect(failure.title).toBe(
        "Your partner's linkage terms and yours differ",
      );
      expect(failure.termsChange).toBe(error.termsChange);
    },
  );

  test("a quick exchange's step on what differs reaches the page line by line", () => {
    const error = relayedFromCli({
      report: "the CLI's text",
      nextStep: quickExchangeStep({
        strategy: true,
        ownColumns: [{ label: "phone number", header: "Cell" }],
        partnerColumns: ["email address"],
        other: false,
      }),
      exitCode: 76,
    });
    error.termsChange = {
      proposalWritten: false,
      delta: {
        received: undefined,
        sent: undefined,
        partnerDeduplicate: undefined,
        otherTerms: ["the terms"],
      },
    };
    expect(failureFor("exchange", error, { quickExchange: true }).message).toBe(
      "The exchange stopped before any linkage key or payload was sent. Agree " +
        "with your partner on one option, and both choose it under " +
        '"How keys are tried". Alcove found no phone number column in your ' +
        'partner\'s file. Remove the column "Cell" from your file. Alcove ' +
        "found an email address column in your partner's file and none in " +
        "yours. Ask your partner to remove it from their file. Then choose " +
        "Start over, and you both run the exchange again.",
    );
  });

  test("declined payload columns take no console remedy", () => {
    for (const cause of SAMPLES["payload-columns-declined"])
      expect(consoleFailureForCause(cause)).toBeUndefined();
  });

  const OPENED = { openedConfiguration: { keyStoreNamed: false } };
  const AFTER_EDIT_ON_A_CREATED_RUN = `choose "${REOPEN_CONFIGURATION_LABEL}".`;
  // The start page, which shows a run found again, has no such button.
  const AFTER_EDIT_ELSEWHERE =
    "discard this run on the start page, choose Create an invitation there, " +
    `and choose "${OPEN_CONFIGURATION_LABEL}".`;
  const TO_CHANGE_THE_CONNECTION =
    `To change the connection, ${AFTER_EDIT_ON_A_CREATED_RUN.slice(0, -1)}, ` +
    'then choose "Edit connection" on the Review & create step.';
  const EDIT_THE_OPENED_CONNECTION =
    'To change the connection, choose "Edit connection" on the Review & ' +
    "create step.";

  // A run of the opened alcove.yaml reads the file again on Try again. A run of
  // an invitation, over a file already in the working folder too, is refused
  // once its alcove.yaml changes. `kept` is unset where that file and one the
  // console composed take the same step.
  test.each<{
    cause: FailureCause;
    opened: string;
    kept?: string;
    created: string;
  }>([
    {
      cause: SAMPLES["coordination-key-refused"][0],
      opened:
        "Set connection.server.key in your working folder's alcove.yaml to " +
        "the API key this coordination server takes, then start over.",
      kept:
        "Set connection.server.key in your working folder's alcove.yaml to " +
        "the API key this coordination server takes, then " +
        AFTER_EDIT_ON_A_CREATED_RUN,
      created:
        "Start over, move alcove.yaml and .alcove.key out of your working " +
        "folder, set a coordination server this console can use, such as the " +
        "one the public Alcove web app names, then create a fresh invitation.",
    },
    {
      cause: SAMPLES["folder-missing"][0],
      opened:
        "Create the folder (in a container, mount it), or correct its path " +
        "in your working folder's alcove.yaml, then try again.",
      kept:
        "Create the folder (in a container, mount it), then try again. If " +
        "its path is wrong, correct it in your working folder's alcove.yaml, then " +
        AFTER_EDIT_ON_A_CREATED_RUN,
      created:
        "Check that the shared folder is in place, and mounted if the console " +
        "runs in a container, then try again.",
    },
    {
      cause: SAMPLES["folder-missing"][1],
      opened:
        "Correct the path in your working folder's alcove.yaml so it names a " +
        "folder, then try again.",
      kept:
        "Correct the path in your working folder's alcove.yaml so it names a " +
        `folder, then ${AFTER_EDIT_ON_A_CREATED_RUN}`,
      created:
        "Check that the shared folder is a folder rather than a file, then " +
        "try again.",
    },
    {
      cause: SAMPLES["sftp-folder-missing"][0],
      opened:
        "Ask your partner or the server's administrator which folder to use. " +
        "Correct it in the SFTP connection or have it created, then run the " +
        "exchange again.",
      kept:
        "Ask your partner or the server's administrator which folder to use. " +
        "Correct it under connection.server in your working folder's " +
        "alcove.yaml or have it created, then " +
        AFTER_EDIT_ON_A_CREATED_RUN,
      created:
        "Ask your partner or the server's administrator which folder to use. " +
        "Have it created if it is missing, then " +
        `${AFTER_EDIT_ON_A_CREATED_RUN} ${EDIT_THE_OPENED_CONNECTION}`,
    },
    {
      cause: SAMPLES["sftp-sign-in-refused"][0],
      opened:
        "Check the username and password in the SFTP connection, then run " +
        "the exchange again. Running it again unchanged is refused the same " +
        "way.",
      kept:
        "Check the username under connection.server in your working folder's " +
        "alcove.yaml and the file the password is read from. Once they are " +
        "correct, " +
        `${AFTER_EDIT_ON_A_CREATED_RUN} Running the exchange again unchanged ` +
        "is refused the same way.",
      created:
        "Check the username and password in the SFTP connection. " +
        `${TO_CHANGE_THE_CONNECTION} Running the exchange again unchanged is ` +
        "refused the same way.",
    },
    {
      cause: {
        kind: "sftp-sign-in-unfinished",
        username: "ana",
        credential: "password",
      },
      opened:
        "Check the username and password in the SFTP connection before you " +
        "run the exchange again: a server can refuse a wrong one this way, " +
        "and repeats can lock the account. If they are correct and it stops " +
        "here again, ask the server's administrator why.",
      kept:
        "Check the username under connection.server in your working folder's " +
        "alcove.yaml and the file the password is read from before you run " +
        "the exchange again: a server can refuse a wrong one this way, and " +
        "repeats can lock the " +
        `account. Once they are correct, ${AFTER_EDIT_ON_A_CREATED_RUN} If ` +
        "it stops here again, ask the server's administrator why.",
      created:
        "Check the username and password in the SFTP connection before you " +
        "run the exchange again: a server can refuse a wrong one this way, " +
        "and repeats can lock the account. To run it again, " +
        `${AFTER_EDIT_ON_A_CREATED_RUN} ${EDIT_THE_OPENED_CONNECTION} If ` +
        "they are correct and it stops here again, ask the server's " +
        "administrator why.",
    },
    {
      cause: SAMPLES["sftp-host-key-changed"][0],
      opened:
        "Confirm the new fingerprint with whoever runs the server before you " +
        "accept it. If the server's administrator confirms the key was " +
        "changed, enter the new fingerprint in the SFTP connection, then run " +
        "the exchange again.",
      kept:
        "Confirm the new fingerprint with whoever runs the server before you " +
        "accept it. If the server's administrator confirms the key was " +
        "changed, set host_key_fingerprint under connection.server in your " +
        "working folder's alcove.yaml to the new fingerprint, then " +
        AFTER_EDIT_ON_A_CREATED_RUN,
      created:
        "Confirm the new fingerprint with whoever runs the server before you " +
        "accept it. If the server's administrator confirms the key was " +
        `changed, ${AFTER_EDIT_ON_A_CREATED_RUN.slice(0, -1)}, then choose ` +
        '"Edit connection" on the Review & create step and enter the new ' +
        "fingerprint.",
    },
    {
      cause: {
        kind: "sftp-server-unreachable",
        host: "sftp.example.org",
        port: 22,
        failure: "name-not-resolved",
        code: "ENOTFOUND",
      },
      opened:
        "Check the spelling of the host name in the SFTP connection, and " +
        "that this computer can look it up, then try again.",
      kept:
        "Check the spelling of the host name under connection.server in " +
        "your working folder's alcove.yaml, and that this computer can look " +
        "it up, then try again. If you correct alcove.yaml, " +
        AFTER_EDIT_ON_A_CREATED_RUN,
      created:
        "Check the spelling of the host name in the SFTP connection, and " +
        "that this computer can look it up, then try again. " +
        TO_CHANGE_THE_CONNECTION,
    },
    {
      cause: {
        kind: "sftp-server-unreachable",
        host: "sftp.example.org",
        port: 22,
        failure: "no-connection",
        code: "ECONNREFUSED",
      },
      opened:
        "Check the host and port in the SFTP connection, and that this " +
        "computer's network lets it connect there, then try again.",
      kept:
        "Check the host and port under connection.server in your working " +
        "folder's alcove.yaml, and that this computer's network lets it " +
        "connect there, then try again. If you correct alcove.yaml, " +
        AFTER_EDIT_ON_A_CREATED_RUN,
      created:
        "Check the host and port in the SFTP connection, and that this " +
        "computer's network lets it connect there, then try again. " +
        TO_CHANGE_THE_CONNECTION,
    },
    {
      cause: SAMPLES["turn-key-refused"][0],
      opened:
        "Check that the api_token in your working folder's alcove.yaml, or " +
        "the file it names, holds the API token of the TURN key set as " +
        "key_id there, then try again.",
      created:
        "Check that the api_token in your working folder's alcove.yaml, or " +
        "the file it names, holds the API token of the TURN key set as " +
        `key_id there, then ${AFTER_EDIT_ON_A_CREATED_RUN}`,
    },
    {
      cause: SAMPLES["turn-key-refused"][1],
      opened:
        "Check that the key_id in your working folder's alcove.yaml is the " +
        "id of a TURN key in your Cloudflare account, then try again.",
      created:
        "Check that the key_id in your working folder's alcove.yaml is the " +
        "id of a TURN key in your Cloudflare account, then " +
        AFTER_EDIT_ON_A_CREATED_RUN,
    },
    {
      cause: SAMPLES["relay-key-not-registered"][1],
      opened:
        'Choose "Start over", go to the Review & create step, and check the ' +
        "relay registrar. Once it is corrected and saved to alcove.yaml, " +
        "run alcove relay enroll --replace-relay-key in the working folder, " +
        "enter the relay-owner token when asked, then choose " +
        '"Start exchange".',
      created:
        "Check connection.relay_registrar in your working folder's " +
        "alcove.yaml. Once it is corrected, run alcove relay enroll " +
        "--replace-relay-key in the working folder, enter the relay-owner " +
        `token when asked, then ${AFTER_EDIT_ON_A_CREATED_RUN}`,
    },
    {
      cause: SAMPLES["payload-columns-not-recorded"][0],
      opened:
        "Make your working folder's alcove.yaml writable, or list the " +
        "columns you expect under linkage_terms.payload.receive in that " +
        "file yourself, then try again.",
      created:
        "Make your working folder's alcove.yaml writable, then try again.",
    },
  ])(
    "$cause.kind sends a run of an opened or kept alcove.yaml to that file, and a run the console set up to a step it can take",
    ({ cause, opened, kept, created }) => {
      const messageOf = (context: FailureContext) =>
        failureFor(
          "exchange",
          relayed("the CLI's text", { failureCause: cause, exitCode: 69 }),
          context,
        ).message;
      const sentence = failureCauseSentence(cause);
      expect(messageOf(OPENED)).toBe(`${sentence} ${opened}`);
      expect(messageOf({ keptConfiguration: true })).toBe(
        `${sentence} ${kept ?? created}`,
      );
      expect(messageOf({})).toBe(`${sentence} ${created}`);
    },
  );

  // The CLI keeps the connection of an alcove.yaml already in the folder,
  // whether the invitation was made or accepted over it.
  test.each([
    "sftp-folder-missing",
    "sftp-host-key-changed",
    "sftp-server-unreachable",
    "sftp-sign-in-refused",
    "sftp-sign-in-unfinished",
  ] as const)(
    "%s over a kept alcove.yaml names that file's connection in either seat",
    (kind) => {
      for (const cause of SAMPLES[kind]) {
        const messageOf = (context: FailureContext) =>
          consoleFailureForCause(cause, context)?.message;
        const kept = messageOf({ keptConfiguration: true, seat: "inviter" });
        const elsewhere = kept?.replace(
          AFTER_EDIT_ON_A_CREATED_RUN.slice(0, -1),
          AFTER_EDIT_ELSEWHERE.slice(0, -1),
        );
        expect(messageOf({ keptConfiguration: true, seat: "acceptor" })).toBe(
          kept,
        );
        for (const seat of ["inviter", "acceptor"] as const)
          expect(
            messageOf({ keptConfiguration: true, seat, onStartPage: true }),
          ).toBe(elsewhere);
        expect(kept).toContain(
          "under connection.server in your working folder's alcove.yaml",
        );
        expect(kept).toContain(AFTER_EDIT_ON_A_CREATED_RUN.slice(0, -1));
        expect(kept).not.toContain("in the SFTP connection");
        expect(messageOf({})).not.toContain("connection.server");
      }
    },
  );

  test.each(["sftp-sign-in-refused", "sftp-sign-in-unfinished"] as const)(
    "%s over a kept alcove.yaml asks for the file the secret is read from, never the secret there",
    (kind) => {
      const username =
        "Check the username under connection.server in your working folder's " +
        "alcove.yaml and ";
      for (const [credential, rest] of [
        ["password", "the file the password is read from"],
        ["key", "the file the private key is read from"],
        [
          "password-and-key",
          "the files the password and private key are read from",
        ],
        [undefined, "that a password or private key file is named there"],
      ] as const)
        expect(
          consoleFailureForCause(
            {
              kind,
              username: "ana",
              ...(credential === undefined ? {} : { credential }),
            },
            { keptConfiguration: true },
          )?.message,
        ).toContain(username + rest);
    },
  );

  // These are not offered Try again, and a new invitation is refused over the
  // files the first one left.
  test.each([
    "sftp-folder-missing",
    "sftp-host-key-changed",
    "sftp-sign-in-refused",
    "sftp-sign-in-unfinished",
  ] as const)(
    "%s leads the run of an invitation created here back through its own files",
    (kind) => {
      for (const failureCause of SAMPLES[kind]) {
        const failure = failureFor(
          "exchange",
          relayed("the CLI's text", { failureCause, exitCode: 69 }),
          { channel: "sftp", seat: "inviter" },
        );
        expect(failure.retry).toBe("withheld");
        expect(failure.message).not.toMatch(/try again/i);
        expect(failure.message).toContain(
          AFTER_EDIT_ON_A_CREATED_RUN.slice(0, -1),
        );
        expect(failure.message).toContain('choose "Edit connection"');
        for (const context of [
          { seat: "acceptor" },
          OPENED,
          { quickExchange: true },
        ] as const)
          expect(
            consoleFailureForCause(failureCause, context)?.message,
          ).not.toMatch(/discard this run|Go back to editing/);
      }
    },
  );

  test("no stop of the run a busy create re-attached to names the button, which its alert does not have", () => {
    for (const failureCause of Object.values(SAMPLES).flat()) {
      const failure = reattachedRunFailure(
        "exchange",
        relayed("the CLI's text", { failureCause, exitCode: 69 }),
      );
      expect(failure.message).not.toMatch(/Go back to editing/i);
      expect(failure.opensFilesAgain).toBeUndefined();
    }
  });

  test("a stop opens its files again wherever its remedy does, with the button on a run's own screen and from the start page elsewhere", () => {
    const named = { button: new Set<string>(), startPage: new Set<string>() };
    for (const context of [
      { seat: "inviter" },
      { seat: "inviter", keptConfiguration: true },
      { seat: "inviter", ...OPENED },
      { seat: "acceptor" },
      { seat: "acceptor", keptConfiguration: true },
      { seat: "inviter", onStartPage: true },
      { seat: "inviter", keptConfiguration: true, onStartPage: true },
      { seat: "acceptor", keptConfiguration: true, onStartPage: true },
      { quickExchange: true },
    ] satisfies Array<FailureContext>)
      for (const failureCause of Object.values(SAMPLES).flat()) {
        const failure = failureFor(
          "exchange",
          relayed("the CLI's text", { failureCause, exitCode: 69 }),
          { ...context, channel: "sftp" },
        );
        const namesButton = /choose "Go back to editing"/i.test(
          failure.message,
        );
        const namesStartPage = /discard this run on the start page/i.test(
          failure.message,
        );
        const hasButton = "seat" in context && !("onStartPage" in context);
        if (hasButton) expect(namesStartPage).toBe(false);
        else expect(namesButton).toBe(false);
        // Beside a retry, the pages without the button offer no control.
        const opensFiles =
          namesButton || (namesStartPage && failure.retry === "withheld");
        if (opensFiles)
          named[namesButton ? "button" : "startPage"].add(failureCause.kind);
        expect({
          context,
          kind: failureCause.kind,
          offered: failure.opensFilesAgain === true,
        }).toEqual({ context, kind: failureCause.kind, offered: opensFiles });
      }
    expect([...named.button].sort()).toEqual([
      "coordination-key-refused",
      "file-handling-mismatch",
      "folder-missing",
      "matching-column-blank",
      "no-direct-connection",
      "relay-key-not-registered",
      "sftp-folder-missing",
      "sftp-host-key-changed",
      "sftp-host-key-not-pinned",
      "sftp-server-not-ssh",
      "sftp-server-unreachable",
      "sftp-sign-in-refused",
      "sftp-sign-in-unfinished",
      "turn-key-refused",
    ]);
    expect([...named.startPage].sort()).toEqual([
      "coordination-key-refused",
      "sftp-folder-missing",
      "sftp-host-key-changed",
      "sftp-sign-in-refused",
      "sftp-sign-in-unfinished",
    ]);
  });

  test("a server that could not be reached offers the way back to a connection set on this screen", () => {
    const causes = [
      ...SAMPLES["sftp-server-unreachable"],
      ...SAMPLES["sftp-server-not-ssh"].filter(
        ({ answer }) => answer !== "closed-unanswered",
      ),
    ];
    expect(causes.length).toBeGreaterThan(1);
    for (const cause of causes) {
      const offered = (context: FailureContext) =>
        consoleFailureForCause(cause, context)?.connectionMayResolve === true;
      expect(offered({ seat: "acceptor" })).toBe(true);
      expect(offered(OPENED)).toBe(true);
      expect(offered({ quickExchange: true })).toBe(true);
      // A new invitation is refused over the files the first one left.
      expect(offered({ seat: "inviter" })).toBe(false);
      expect(offered({ keptConfiguration: true, seat: "acceptor" })).toBe(
        false,
      );
    }
  });

  test("an SFTP server's unsaved key points at the console's own control that reads it", () => {
    const [cause] = SAMPLES["sftp-host-key-not-pinned"];
    for (const context of [OPENED, { keptConfiguration: true as const }, {}])
      expect(consoleFailureForCause(cause, context)?.message).toBe(
        `${failureCauseSentence(cause)} Choose "Go back to editing". On the ` +
          "Review & create step, " +
          'choose "Edit connection", then "Read fingerprint from server". ' +
          "Confirm the fingerprint with the server's " +
          "administrator before you use it, then start the exchange.",
      );
  });

  test("a run set up here over an SFTP server's unsaved key is not tried again, since that refuses the edited file", () => {
    const [cause] = SAMPLES["sftp-host-key-not-pinned"];
    const retryOf = (context: FailureContext) =>
      failureFor(
        "exchange",
        relayed("the CLI's text", { failureCause: cause, exitCode: 69 }),
        { channel: "sftp", ...context },
      ).retry;
    expect(retryOf({ seat: "inviter" })).toBe("withheld");
    expect(retryOf({ seat: "inviter", keptConfiguration: true })).toBe(
      "withheld",
    );
    expect(retryOf(OPENED)).toBe("offered");
  });

  test("a WebRTC no-show names an older key file only for an opened alcove.yaml that uses one", () => {
    const messageOf = (
      channel: "webrtc" | "sftp",
      context: FailureContext,
    ): string => {
      const failureCause = {
        kind: "partner-never-arrived",
        channel,
        waitedMs: 90_000,
      } as const;
      return failureFor(
        "exchange",
        relayed("the CLI's text", { failureCause, exitCode: 69 }),
        context,
      ).message;
    };
    const plain = messageOf("webrtc", {});
    expect(plain).not.toContain("key file");
    expect(messageOf("webrtc", OPENED)).toBe(
      `${plain} ${OLDER_KEY_FILE_NO_SHOW_REMEDY}`,
    );
    expect(
      messageOf("webrtc", { openedConfiguration: { keyStoreNamed: true } }),
    ).toBe(plain);
    expect(messageOf("sftp", OPENED)).toBe(messageOf("sftp", {}));
  });

  test("a wait that reached its limit names the tuning control only where it set the wait", () => {
    const control = `"How long your partner may go quiet" under Connection tuning`;
    const remedyOf = (cause: FailureCause) =>
      consoleFailureForCause(cause)?.message.slice(
        failureCauseSentence(cause).length + 1,
      );
    expect(SAMPLES["inactivity-limit-reached"].map(remedyOf)).toEqual([
      "Ask your partner to check their run for an error. If they are still " +
        `working on a large dataset, set ${control} to a longer wait, then ` +
        "try again.",
      "Ask your partner whether their run stopped, then try again.",
      "Try again, and remove the hello file found at start from the shared " +
        "folder only if this happens again.",
      `If your partner or the server is only slow, set ${control} to a ` +
        "longer wait, then try again.",
      `If your partner or the server is only slow, set ${control} to a ` +
        "longer wait, then try again.",
    ]);
    expect(
      remedyOf({
        kind: "inactivity-limit-reached",
        wait: "delivery",
        waitedMs: 60_000,
        limit: "setting-under-record-counts",
      }),
    ).toContain(`clear ${control}, or set it to a longer wait`);
  });

  test("a limit left at its default is told that a value set also applies during matching", () => {
    for (const wait of ["message", "delivery", "file-operation"] as const) {
      const cause = {
        kind: "inactivity-limit-reached",
        wait,
        waitedMs: 3_600_000,
        limit: "setting",
      } as const;
      const clause =
        "to a longer wait, then try again. The value applies during matching " +
        "too, so set it at least as long as matching takes.";
      expect(
        consoleFailureForCause({ ...cause, replacesMatchingWait: true })
          ?.message,
      ).toContain(clause);
      expect(consoleFailureForCause(cause)?.message).not.toContain("matching");
    }
  });

  test("a key exchange the inactivity limit ended blames no large dataset", () => {
    expect(
      consoleFailureForCause({
        kind: "key-exchange-timed-out",
        atInactivityLimit: true,
      })?.message,
    ).toBe(
      "Your partner did not answer in time during the key exchange. Ask your " +
        "partner whether their run stopped. If your partner or the server is " +
        'only slow, set "How long your partner may go quiet" under Connection ' +
        "tuning to a longer wait, then try again.",
    );
  });

  test("a file operation that got no answer is titled by it", () => {
    expect(
      consoleFailureForCause({
        kind: "inactivity-limit-reached",
        wait: "file-operation",
        waitedMs: 60_000,
      })?.title,
    ).toBe("A file operation got no answer");
  });

  test("a refused rename names the exchange-files control by its label", () => {
    expect(consoleFailureForCause({ kind: "rename-refused" })?.message).toMatch(
      /turn on "Write files without renaming them" under "How files are handled", then try again\.$/,
    );
  });

  test("a memory shortfall names the console's heap limit or host", () => {
    expect(
      SAMPLES["memory-shortfall"].map((cause) => consoleFailureForCause(cause)),
    ).toEqual(
      [
        "Start the console again with " +
          "NODE_OPTIONS=--max-old-space-size=124836 set in its environment " +
          "(in a container, add it with --env to your docker run command), " +
          "then try again.",
        "Run the console on a computer with more memory or, in a container, " +
          "with a larger docker run --memory.",
      ].map((remedy, index) => ({
        title: "This device does not have enough memory for this exchange",
        message: `${failureCauseSentence(SAMPLES["memory-shortfall"][index])} ${remedy}`,
      })),
    );
  });

  test("a blank matching column names the checkbox where the run's columns are in reach", () => {
    const [one, two] = SAMPLES["matching-column-blank"];
    const message = (
      cause: FailureCause,
      context?: Parameters<typeof consoleFailureForCause>[1],
    ) => consoleFailureForCause(cause, context)?.message;
    const elsewhere = (
      cause: FailureCause,
      these: string,
      each: string,
      reopen = AFTER_EDIT_ON_A_CREATED_RUN.slice(0, -1),
    ) =>
      `${failureCauseSentence(cause)} Correct the input file, then try again. ` +
      `If ${these} may be blank, ${reopen}, then tick "May be blank" beside ` +
      `${each} on the Matching & sharing step.`;
    expect(consoleFailureForCause(one)).toEqual({
      title: "A column used for matching is blank",
      message: elsewhere(one, "this column", "it"),
      opensFilesAgain: true,
    });
    expect(consoleFailureForCause(two, { keptConfiguration: true })).toEqual({
      title: "Columns used for matching are blank",
      message: elsewhere(two, "these columns", "each of them"),
      opensFilesAgain: true,
    });
    expect(
      message(one, {
        keptConfiguration: true,
        seat: "acceptor",
        columnsShown: true,
      }),
    ).toBe(elsewhere(one, "this column", "it"));
    expect(
      message(one, {
        keptConfiguration: true,
        seat: "acceptor",
        onStartPage: true,
      }),
    ).toBe(
      elsewhere(one, "this column", "it", AFTER_EDIT_ELSEWHERE.slice(0, -1)),
    );

    expect(
      consoleFailureForCause(one, {
        openedConfiguration: { keyStoreNamed: false },
        columnsShown: true,
      }),
    ).toEqual({
      title: "A column used for matching is blank",
      message:
        `${failureCauseSentence(one)} Correct the input file, then try again. ` +
        'If this column may be blank, start over, then tick "May be blank" ' +
        "beside it on the Matching & sharing step.",
      freshInvitationBesideRetry: true,
    });
    expect(message(two, { seat: "acceptor", columnsShown: true })).toBe(
      `${failureCauseSentence(two)} Choose a corrected file, or tick ` +
        '"May be blank" beside each column.',
    );
    expect(message(one, { quickExchange: true, columnsShown: true })).toBe(
      `${failureCauseSentence(one)} Correct the input file, or tick ` +
        '"May be blank" below, then try again.',
    );
    expect(message(two, { quickExchange: true })).toBe(
      `${failureCauseSentence(two)} Correct the input file, then run the ` +
        "quick exchange again. If these columns may be blank, tick " +
        '"May be blank" where that run stops.',
    );
  });

  test("a column of last fours names the last-four column on a quick exchange alone", () => {
    const cause = {
      kind: "matching-column-blank",
      columns: [{ name: "ssn", type: "ssn", lastFourOnly: true }],
    } as const;
    const step =
      " If your partner's file also holds only the last four digits, you can " +
      "both name the column ssn4 instead.";
    expect(
      consoleFailureForCause(cause, {
        quickExchange: true,
        columnsShown: true,
      }),
    ).toEqual({
      title: "A column used for matching holds only the last four digits",
      message:
        'Column "ssn" holds only the last four digits of a Social Security ' +
        "number, so the keys that need the full number would find nothing, " +
        "and nothing was sent to your partner. Correct the input file, or " +
        `tick "May be blank" below, then try again.${step}`,
    });
    for (const context of [
      {},
      { keptConfiguration: true },
      { seat: "acceptor", columnsShown: true },
      { openedConfiguration: { keyStoreNamed: false }, columnsShown: true },
    ] as const) {
      const message = consoleFailureForCause(cause, context)?.message;
      expect(message).toContain('tick "May be blank"');
      expect(message).not.toMatch(/ssn4|column's type/);
    }
  });

  test("a relayed blank column keeps that it holds the last four digits", () => {
    const relayedOver = (
      columns: Array<{
        name: string;
        type: "ssn";
        lastFourOnly?: true;
        other?: number;
      }>,
    ) =>
      failureFor(
        "exchange",
        relayedFromCli({
          report: "A column is blank.",
          cause: { kind: "matching-column-blank", columns },
          exitCode: 64,
        }),
        { quickExchange: true, inputColumns: ["ssn"] },
      );
    const marked = relayedOver([
      { name: "ssn", type: "ssn", lastFourOnly: true },
    ]);
    expect(marked.blankColumns).toEqual([
      { name: "ssn", type: "ssn", lastFourOnly: true },
    ]);
    expect(marked.message).toContain("holds only the last four digits");
    // An event without the member, and one with a member unknown here.
    const unmarked = relayedOver([{ name: "ssn", type: "ssn", other: 1 }]);
    expect(unmarked.blankColumns).toEqual([{ name: "ssn", type: "ssn" }]);
    expect(unmarked.message).toContain("produces no Social Security number");
  });

  test("a relayed blank column is named as the input file has it", () => {
    const relayedOver = (names: Array<string>) =>
      relayedFromCli({
        report: "A column is blank.",
        cause: {
          kind: "matching-column-blank",
          columns: names.map((name) => ({
            name: redactAndSanitizeForDisplay(name),
            type: "ssn",
          })),
        },
        exitCode: 64,
      });
    const odd = ["back\\slash", "S\u00f6zial\u200bnummer", '"ssn", last'];
    const failure = failureFor("exchange", relayedOver(odd), {
      quickExchange: true,
      inputColumns: ["dob", ...odd],
    });
    expect(failure.blankColumns).toEqual(
      odd.map((name) => ({ name, type: "ssn" })),
    );
    expect(failure.retry).toBe("offered");
    expect(failure.message).toContain("back\\slash");
    expect(failure.message).not.toContain("back\\\\slash");

    // The acceptor's columns step holds the checkbox, so its alert leads there.
    expect(
      failureFor("exchange", relayedOver(["ssn"]), {
        seat: "acceptor",
        inputColumns: ["ssn"],
      }),
    ).toMatchObject({ category: "config", retry: "withheld" });

    const unknown = failureFor("exchange", relayedOver(["ssn", "gone"]), {
      quickExchange: true,
      inputColumns: ["ssn"],
    });
    expect(unknown.blankColumns).toBeUndefined();
    expect(unknown.message).toContain("where that run stops");
  });

  test("a last message the partner did not confirm takes no console remedy", () => {
    for (const cause of SAMPLES["final-message-unconfirmed"])
      expect(consoleFailureForCause(cause)).toBeUndefined();
  });

  test("an unusable shared secret asks for a new invitation without naming a command", () => {
    const [malformed, expired] = SAMPLES["shared-secret-unusable"];
    const step =
      "Ask your partner for a new invitation, or start over, move alcove.yaml " +
      "and .alcove.key out of your working folder, and create one " +
      "for your partner to accept.";
    const shown = (cause: FailureCause) =>
      failureFor(
        "exchange",
        relayed("the CLI's text", { failureCause: cause, exitCode: 69 }),
      );
    expect(shown(malformed)).toMatchObject({
      title: "This invitation's shared secret is not valid",
      message: `${failureCauseSentence(malformed)} ${step}`,
    });
    expect(shown(expired)).toMatchObject({
      title: "This invitation can no longer be used",
      message: `${failureCauseSentence(expired)} ${step}`,
    });
    expect(shown(expired).message).not.toContain("alcove invite");
  });

  test("a key file fault names the fault, and the way on that fits the run", () => {
    const lost = (problem: string) =>
      problem === "malformed"
        ? " If you cannot repair it"
        : " If you no longer have that key file";
    const createdLost =
      ": Ask your partner for a new invitation, or start over, move " +
      "alcove.yaml and .alcove.key out of your working folder, and create " +
      "one for your partner to accept.";
    const NEW_INVITATION_FROM_THE_FILE =
      "make a new invitation for your partner to accept: start over, choose " +
      '"Close this configuration" on the first step, then "Create ' +
      'invitation" on the Review & create step. It uses the settings in ' +
      "your alcove.yaml.";
    const openedLost = (problem: string) =>
      problem === "missing"
        ? `, ${NEW_INVITATION_FROM_THE_FILE}`
        : ", move .alcove.key out of your working folder and " +
          NEW_INVITATION_FROM_THE_FILE;
    const expected = {
      missing: [
        "Your working folder has no .alcove.key",
        "Put this exchange's .alcove.key, not an older copy, back beside " +
          "alcove.yaml, then try again.",
      ],
      "not-a-file": [
        "The .alcove.key in your working folder is not a file",
        "Put this exchange's key file, not an older copy, in its place, then " +
          "try again.",
      ],
      malformed: [
        "The .alcove.key in your working folder is not a usable key file",
        "Repair it, then try again. Do not put an older copy in its place.",
      ],
      refused: [
        "The .alcove.key in your working folder cannot be read",
        "Give the account the console runs as permission to read it, then " +
          "try again.",
      ],
      unreadable: [
        "The .alcove.key in your working folder cannot be read",
        "Check that the disk or share holding your working folder is " +
          "available, then try again.",
      ],
      newer: [
        "The .alcove.key in your folder was written by a newer version of " +
          "Alcove",
        "Update Alcove, then open the configuration again.",
      ],
    } as const;
    for (const cause of SAMPLES["key-file-unusable"]) {
      const refused =
        cause.problem === "unreadable" && cause.accessRefused === true;
      const [title, step] = expected[refused ? "refused" : cause.problem];
      const replaceable =
        cause.problem !== "unreadable" && cause.problem !== "newer";
      const sentence = failureCauseSentence(cause);
      expect(consoleFailureForCause(cause)).toEqual({
        title,
        message: `${sentence} ${step}${replaceable ? lost(cause.problem) + createdLost : ""}`,
        ...(replaceable ? { freshInvitationBesideRetry: true } : {}),
      });
      expect(consoleFailureForCause(cause, OPENED)).toEqual({
        title,
        message: `${sentence} ${step}${replaceable ? lost(cause.problem) + openedLost(cause.problem) : ""}`,
        ...(replaceable ? { freshInvitationBesideRetry: true } : {}),
      });
    }
  });

  test.each(["inviter", "acceptor"] as const)(
    "a refused coordination key in the %s's seat is config with no retry, so the fresh invitation is the way on",
    (seat) => {
      const failure = failureFor(
        "exchange",
        relayed("the CLI's text", {
          failureCause: SAMPLES["coordination-key-refused"][0],
          exitCode: 69,
        }),
        { seat },
      );
      expect(failure).toMatchObject({
        category: "config",
        settingsCannotResolve: true,
        retry: "withheld",
      });
    },
  );

  test("a refused coordination key has the acceptor ask for an invitation that names a usable server", () => {
    const [cause] = SAMPLES["coordination-key-refused"];
    expect(consoleFailureForCause(cause, { seat: "acceptor" })?.message).toBe(
      `${failureCauseSentence(cause)} Ask your partner for an invitation ` +
        "that names a coordination server this console can use, such as the " +
        "one the public Alcove web app names. Before you accept it, move " +
        "alcove.yaml and .alcove.key out of your working folder.",
    );
  });

  const GO_BACK = `then ${AFTER_EDIT_ON_A_CREATED_RUN} `;
  const BLOCKED = "your networks blocked a direct connection";
  const NOT_CONNECTED =
    "neither a direct connection nor this side's relay connected you. ";
  const LEFT_OUT = `${BLOCKED}, and this side's allowed relays left out its relay. `;
  // `opened` is unset where a run of an opened alcove.yaml takes the same
  // advice, with Try again in place of opening the file.
  test.each<{
    seat: ExchangeSeat;
    relay: NoDirectConnectionRelay;
    message: string;
    opened?: string;
  }>([
    {
      seat: "inviter",
      relay: "none",
      message:
        `${BLOCKED}. A relay usually gets round this. Ask your partner to ` +
        "turn one on, then try again. If they cannot, set " +
        `connection.turn in your working folder's alcove.yaml, ${GO_BACK}` +
        "They need no new invitation.",
      opened:
        `${BLOCKED}. A relay usually gets round this. Ask your partner to ` +
        'turn one on, then try again. If they cannot, choose "Start over", ' +
        'go to the Review & create step, and choose "Set a relay". They ' +
        "need no new invitation.",
    },
    {
      seat: "inviter",
      relay: "left-out",
      message:
        `${LEFT_OUT}Ask your partner to use a relay, then try again. If ` +
        "they cannot, add your relay's host to " +
        `connection.allowed_relays in alcove.yaml, ${GO_BACK}They need no ` +
        "new invitation.",
    },
    ...(["turn", "websocket"] as const).map((relay) => ({
      seat: "inviter" as const,
      relay,
      message:
        `${NOT_CONNECTED}Choose "Check relays". If it fails, correct ` +
        `connection.${relay === "turn" ? "turn" : "websocket_relay"} in ` +
        `alcove.yaml, ${GO_BACK}Otherwise, ask your partner to use a ` +
        "relay, then try again.",
      opened:
        `${NOT_CONNECTED}Choose "Check relays". If it fails, choose "Start ` +
        'over", go to the Review & create step, and correct the relay. ' +
        "Otherwise, ask your partner to use a relay, then try again.",
    })),
    {
      seat: "acceptor",
      relay: "none",
      message:
        `${BLOCKED}. A relay usually gets round this. Set connection.turn in ` +
        `your working folder's alcove.yaml, ${GO_BACK}Start when your ` +
        "partner does. If they send a new invitation, accept it instead; it " +
        "uses this relay.",
    },
    {
      seat: "acceptor",
      relay: "left-out",
      message:
        `${LEFT_OUT}Add your relay's host to connection.allowed_relays in ` +
        `alcove.yaml, ${GO_BACK}Start when your partner does. If they send a ` +
        "new invitation, accept it instead; it uses this relay.",
    },
    ...(["turn", "websocket"] as const).map((relay) => ({
      seat: "acceptor" as const,
      relay,
      message:
        `${NOT_CONNECTED}Run alcove relay check in your working folder. If ` +
        `it fails, correct connection.${relay === "turn" ? "turn" : "websocket_relay"} ` +
        `in alcove.yaml, ${GO_BACK}Otherwise, ask your partner to use a ` +
        "relay, then try again or accept their new invitation.",
    })),
  ])(
    "no direct connection with relay $relay on the $seat seat reads as expected, agrees with the partner's, and shows the CLI's detail beside it",
    ({ seat, relay, message, opened }) => {
      const cause = { kind: "no-direct-connection", relay } as const;
      const detail =
        "the data channel did not open within 30s after the exchange " +
        "partner's session description arrived\ncaused by: local " +
        "candidates gathered: no relay candidate gathered; 1 (host)";
      const online = "You and your partner were both online, but ";
      const shown = `${online}${message}`;
      // Try again reads an opened alcove.yaml again, so that run discards and
      // opens nothing.
      for (const [configuration, expected] of [
        [{}, shown],
        [{ keptConfiguration: true as const }, shown],
        [
          OPENED,
          opened === undefined
            ? shown.replace(GO_BACK, "then try again. ")
            : `${online}${opened}`,
        ],
      ] as const) {
        const failure = failureFor(
          "exchange",
          relayedFromCli({
            report: `${failureCauseSentence(cause)}\ncaused by: ${detail}`,
            nextStep: "Set connection.turn in your configuration.",
            cause,
            exitCode: 69,
          }),
          { channel: "webrtc", seat, ...configuration },
        );
        expect(failure).toMatchObject({
          title: "Your networks did not allow a direct connection",
          message: expected,
          retry: "offered",
          reportedCause: detail,
        });
        expect(failure.opensFilesAgain).toBe(
          configuration !== OPENED ? true : undefined,
        );
        expect(failure.freshInvitationBesideRetry).toBe(
          configuration === OPENED && opened !== undefined ? true : undefined,
        );
        const step = failure.message.slice(
          failureCauseSentence(cause).length + 1,
        );
        expect(
          relayStepFaults(seat === "inviter" ? "inviting" : "accepting", step),
        ).toEqual([]);
        expect(failure.message.split(" ").length).toBeLessThanOrEqual(
          RELAY_ALERT_MAX_WORDS,
        );
      }
    },
  );

  test("a partner channel that can lose messages, read off the CLI's exit-76 event, withholds the retry", () => {
    const cause = SAMPLES["partner-channel-not-reliable"][0];
    const failure = failureFor(
      "exchange",
      relayedFromCli({
        report: failureCauseSentence(cause),
        nextStep: "Ask your partner to connect with Alcove.",
        cause,
        exitCode: PARTNER_REFUSED_EXIT_CODE,
      }),
      { channel: "webrtc" },
    );
    expect(failure).toMatchObject({
      title: "Your partner's data channel was refused",
      message:
        "Your partner opened a data channel that can lose or reorder " +
        "messages, so this run refused it before anything was sent. Ask " +
        "your partner to connect with the Alcove web app or command-line " +
        "application, then run the exchange again.",
      category: "config",
      settingsCannotResolve: true,
      retry: "withheld",
    });
  });

  test.each(["inviter", "acceptor"] as const)(
    "a changed SFTP host key names the server's key and never the partner, for the %s",
    (seat) => {
      const [cause] = SAMPLES["sftp-host-key-changed"];
      const failure = failureFor(
        "security",
        relayedFromCli({
          report:
            "SFTP host-key verification failed: the server presented another " +
            `key.\ncaused by: pinned fingerprint: SHA256:${"B".repeat(43)}`,
          nextStep: "The CLI's own step.",
          cause,
          exitCode: 77,
        }),
        { channel: "sftp", seat },
      );
      expect(failure).toMatchObject({
        title: "The SFTP server's key does not match",
        message:
          `The SFTP server presented a host key with fingerprint ${cause.presented}, ` +
          "which is not the one this exchange expects, so this run ended " +
          "without connecting to that server again. " +
          "Confirm the new fingerprint with whoever runs the server " +
          "before you accept it. If the server's administrator confirms the " +
          "key was changed, " +
          (seat === "acceptor"
            ? "enter the new fingerprint in the SFTP connection, then run the " +
              "exchange again."
            : `choose "${REOPEN_CONFIGURATION_LABEL}", then choose ` +
              '"Edit connection" ' +
              "on the Review & create step and enter the new fingerprint."),
        // Not the security category, whose action on the accepting side is a
        // fresh invitation.
        category: "config",
        retry: "withheld",
        reportedCause: `pinned fingerprint: SHA256:${"B".repeat(43)}`,
      });
      expect(failure.settingsCannotResolve).toBeUndefined();
    },
  );

  test("a failed partner check, read off its cause, keeps the partner-check copy and withholds the CLI's report", () => {
    const failure = failureFor(
      "security",
      relayedFromCli({
        report: "key exchange authentication failed",
        cause: { kind: "partner-not-verified" },
        exitCode: 77,
      }),
    );
    expect(failure.title).toBe("Could not verify your partner");
    expect(failure.message).toContain("holds this invitation's secret");
    expect(failure.reportedCause).toBeUndefined();
  });

  const KEY_EXCHANGE_ENDED =
    "The run ended before the two sides had verified each other. This can " +
    "happen when your partner starts their run again. None of your data was " +
    "sent.";
  const MESSAGE_REFUSED =
    "The run read a message in the folder that it could not accept. This can " +
    "happen when your partner starts their run again.";
  const RUN_AGAIN = "Try again. If that run ends the same way,";
  const NOT_VERIFIED: FailureCause = { kind: "partner-not-verified" };

  test.each([
    [
      "inviter",
      NOT_VERIFIED,
      {},
      `${KEY_EXCHANGE_ENDED} ${RUN_AGAIN} start over, move alcove.yaml and ` +
        ".alcove.key out of your working folder, and create a fresh invitation.",
    ],
    [
      "acceptor",
      undefined,
      {},
      `${MESSAGE_REFUSED} ${RUN_AGAIN} ask your partner for a new invitation.`,
    ],
    [
      "inviter",
      undefined,
      OPENED,
      `${MESSAGE_REFUSED} ${RUN_AGAIN} make a new invitation for your partner`,
    ],
  ] as const)(
    "a run a message in the folder ended says to try again (%s)",
    (seat, cause, context, message) => {
      const failure = failureFor(
        "security",
        relayedFromCli({
          report: "the exchange failed",
          cause,
          exitCode: cause === undefined ? 69 : 77,
          partnerMayHaveRestarted: true,
        }),
        { channel: "sftp", seat, ...context },
      );
      expect(failure).toMatchObject({
        category: "exchange",
        retry: "offered",
        title: "A message in the folder ended this run",
      });
      expect(failure.message).toContain(message);
      expect(failure.freshInvitationBesideRetry === true).toBe(
        seat === "inviter",
      );
    },
  );

  test("only the literal marker offers that retry", () => {
    for (const partnerMayHaveRestarted of [undefined, false, "true", 1, {}])
      expect(
        failureFor(
          "security",
          relayedFromCli({
            report: "key exchange authentication failed",
            cause: NOT_VERIFIED,
            exitCode: 77,
            partnerMayHaveRestarted,
          }),
        ),
      ).toMatchObject({
        category: "security",
        retry: "withheld",
        title: "Could not verify your partner",
      });
  });

  test("a security failure with no cause the console knows shows the CLI's report and does not name the partner", () => {
    const failure = failureFor(
      "security",
      relayedFromCli({
        report: "a message failed its integrity check",
        exitCode: 69,
      }),
    );
    expect(failure).toMatchObject({
      title: "The exchange stopped on a security check",
      message:
        "The run stopped on a security check. The report below says which " +
        "one. If there is something for you to do, the report says that too.",
      category: "security",
      retry: "withheld",
      stepOutsideApp: true,
      offersStartPage: true,
      reportedCause: "a message failed its integrity check",
    });
  });

  test("a partner stop at matching keeps the partner-refusal disposition", () => {
    const failure = failureFor(
      "exchange",
      relayed("the CLI's text", {
        failureCause: SAMPLES["partner-stopped-at-matching"][0],
        exitCode: 69,
      }),
    );
    expect(failure).toMatchObject({
      title: "Matching could not start",
      message:
        "Matching could not start because your partner's run stopped. Make " +
        "sure you both run the current version of Alcove, then run the " +
        "exchange again.",
      category: "config",
      settingsCannotResolve: true,
      retry: "withheld",
    });
  });

  test.each([
    [
      "inviter",
      SAMPLES["partner-refused-certificate"][0],
      "Your partner signs receipts",
      "To sign too, start over, choose 'Signed receipt both parties and an " +
        "auditor can check' under 'What this exchange produces', and run the " +
        "exchange again. Or ask your partner to stop signing receipts for " +
        "this exchange, then start over and run the exchange again.",
    ],
    [
      "acceptor",
      SAMPLES["partner-refused-certificate"][0],
      "Your partner signs receipts",
      "To sign too, ask your partner for a new invitation, choose Start over " +
        "with a fresh invitation, and choose 'Signed receipt both parties and " +
        "an auditor can check' under 'What this exchange produces' when you " +
        "accept it. Or ask your partner to stop signing receipts for this " +
        "exchange, then ask your partner for a new invitation and choose " +
        "Start over with a fresh invitation.",
    ],
    [
      "inviter",
      SAMPLES["partner-refused-certificate"][1],
      "Your partner has a different fingerprint for you",
      "If you still have the key they pinned, start over, copy its " +
        "file into your secrets folder and choose it under 'Where your " +
        "signing key is kept', and run the exchange again. If you " +
        "changed signing keys, their run stopped too and shows them the " +
        "fingerprint you presented: check it with them (it is under 'Your " +
        "fingerprint'), and once they trust it on their side, choose Try " +
        "again.",
    ],
    [
      "acceptor",
      SAMPLES["partner-refused-certificate"][1],
      "Your partner has a different fingerprint for you",
      "If you still have the key they pinned, ask your partner for a " +
        "new invitation, choose Start over with a fresh invitation, and copy " +
        "its file into your secrets folder and choose it under 'Where your " +
        "signing key is kept' when you accept it. If you changed signing keys, their run stopped too and shows them the " +
        "fingerprint you presented: check it with them (it is under 'Your " +
        "fingerprint'), and once they trust it on their side, choose Try " +
        "again.",
    ],
  ] as const)(
    "a partner's refusal of this side's certificate names the %s's way back (%#)",
    (seat, cause, title, remedy) => {
      // The CLI's exit 76 for a partner stop, through the relay: the cause
      // decides the copy ahead of the generic partner refusal.
      const failure = failureFor(
        "exchange",
        relayedFromCli({
          report: failureCauseSentence(cause),
          nextStep: "Set signing.mode, then run again.",
          cause,
          exitCode: PARTNER_REFUSED_EXIT_CODE,
        }),
        { seat },
      );
      // A partner holding another fingerprint for this side trusts the
      // presented one on their side, and this run is then tried again.
      expect(failure).toMatchObject(
        cause.certificate === "absent"
          ? {
              title,
              message: `${failureCauseSentence(cause)} ${remedy}`,
              category: "config",
              settingsCannotResolve: true,
              retry: "withheld",
            }
          : {
              title,
              message: `${failureCauseSentence(cause)} ${remedy}`,
              category: "exchange",
              retry: "offered",
            },
      );
      if (cause.certificate !== "absent")
        expect(failure.settingsCannotResolve).toBeUndefined();
    },
  );

  const FOLDER_CHECK =
    "Check that neither side, nor any other exchange, is using this folder.";
  const SWEEP_STEP =
    `${FOLDER_CHECK} Then turn on "${SWEEP_CONTROL_LABEL}" under ` +
    `"${RUN_DIAGNOSTICS_HEADING}", and run again before your partner starts.`;

  test("a file of this side's name at entry names the sweep control, then the name control", () => {
    const failure = failureFor(
      "exchange",
      relayed("the CLI's text", {
        failureCause: SAMPLES["shared-name-at-entry"][0],
        exitCode: 64,
      }),
      { channel: "filedrop" },
    );
    expect(failure.title).toBe(
      "Files from an earlier run may be in the folder",
    );
    expect(failure.message).toBe(
      "The exchange directory holds a hello file with this side's name, so " +
        `this run takes it for its own leftover. ${SWEEP_STEP} If this ` +
        "happens again, both sides may have set the same name: change " +
        '"Name for this side" under "How files are handled" so they differ.',
    );
    expect(failure.sharedName).toBe(true);
  });

  test("another run's files at entry name the sweep control, and no command line flag", () => {
    const messages = SAMPLES["other-run-files-at-entry"].map((failureCause) => {
      const failure = failureFor(
        "exchange",
        relayedFromCli({
          report:
            `${failureCauseSentence(failureCause)}\n` +
            "caused by: 1 unexpected protocol file(s) in /x: a-b-lock.json",
          nextStep: "Then run one side, once, with --sweep-exchange-files.",
          cause: failureCause,
          exitCode: 64,
        }),
        { channel: "filedrop" },
      );
      expect(failure.title).toBe("Files from another run are in the way");
      expect(failure.reportedCause).toBe(
        "1 unexpected protocol file(s) in /x: a-b-lock.json",
      );
      expect(failure.connectionMayResolve).toBe(true);
      expect(failure.retry).toBe("offered");
      return failure.message;
    });
    expect(messages).toEqual([
      `The exchange directory holds files from another run. ${SWEEP_STEP}`,
      "A shared folder serves one partner, but several partner hello files " +
        `are present. ${SWEEP_STEP}`,
      `The exchange directory holds files from another run. ${KEPT_FILES_STEP}`,
    ]);
  });

  test.each([
    ["the run deletes its files", {}],
    ["the run used a kept alcove.yaml", { keptConfiguration: true }],
    ["the start page shows it", { onStartPage: true }],
  ] as const)(
    "files an exchange kept are neither swept nor deleted where %s",
    (_, context) => {
      for (const kind of [
        "shared-name-at-entry",
        "other-run-files-at-entry",
      ] as const) {
        const { message } = failureFor(
          "exchange",
          relayed("the CLI's text", {
            failureCause: { kind, keptFiles: true },
            exitCode: 64,
          }),
          { channel: "sftp", ...context },
        );
        expect(message).toContain(KEPT_FILES_STEP);
        expect(message).not.toMatch(/delete the listed files/);
        expect(message).not.toContain(SWEEP_CONTROL_LABEL);
      }
    },
  );

  test.each([
    ["the run keeps its files", { retainFiles: true }],
    ["the run used a kept alcove.yaml", { keptConfiguration: true }],
    ["the start page shows it", { onStartPage: true }],
  ] as const)("only the removal is offered where %s", (_, context) => {
    for (const kind of [
      "shared-name-at-entry",
      "other-run-files-at-entry",
    ] as const) {
      const { message } = failureFor(
        "exchange",
        relayed("the CLI's text", { failureCause: { kind }, exitCode: 64 }),
        { channel: "sftp", ...context },
      );
      expect(message).toContain(
        `${FOLDER_CHECK} Then delete the listed files and run again.`,
      );
      expect(message).not.toContain(SWEEP_CONTROL_LABEL);
    }
  });

  // The CLI writes its remedy beneath the chain and states it in its own
  // field, so the relay splits the chain from the report alone.
  test.each([
    [
      "an unconfirmed write",
      { kind: "message-write-unconfirmed", failure: "rename-unconfirmed" },
      "the file may or may not have reached the partner. Destination: " +
        "/x/a-1.json",
      "Re-run the exchange in a clean directory; both parties must start " +
        "the new exchange fresh.",
    ],
    [
      "payload columns not recorded",
      { kind: "payload-columns-not-recorded" },
      "/work/alcove.yaml (EACCES)",
      "Make the configuration file writable and run again, or list the " +
        "columns you expect under linkage_terms.payload.receive yourself.",
    ],
    [
      "a refused rename",
      { kind: "rename-refused" },
      'the rename failed with "no such file"',
      "If the server does not allow renames, run again with " +
        "--write-without-renaming (or set write_without_renaming: true in " +
        "the connection options).",
    ],
    [
      "a stalled file operation",
      {
        kind: "inactivity-limit-reached",
        wait: "file-operation",
        waitedMs: 3_600_000,
        limit: "setting",
      },
      "stalled operation: list",
      "If the partner or server is only slow, run again with a longer " +
        "--inactivity-timeout.",
    ],
    [
      "a message the partner did not take",
      {
        kind: "inactivity-limit-reached",
        wait: "delivery",
        waitedMs: 3_600_000,
        limit: "setting",
      },
      "timed out waiting for message from site-a to be consumed",
      "If the partner or server is only slow, run again with a longer " +
        "--inactivity-timeout.",
    ],
    [
      "an unconfirmed hello",
      { kind: "key-exchange-timed-out", unconfirmedHello: true },
      "hello file found at start: b-hello-48.json",
      "Run again, and remove the hello file found at start only if this " +
        "happens again.",
    ],
    [
      "a file of this side's name at entry",
      { kind: "shared-name-at-entry" },
      "1 unexpected protocol file(s) in /x: site-hello-0.json",
      `${CLEAR_LEFTOVER_FILES_STEP} If this happens again, both ` +
        "parties may have set the same peer_id: set a different peer_id on " +
        "one side, changing its text rather than only fields such as %Y or %K.",
    ],
  ] as const)(
    "%s, relayed as the CLI reports it, keeps the chain and shows no escaped break",
    (_, cause, link, cliRemedy) => {
      const failure = failureFor(
        "exchange",
        relayedFromCli({
          report: `${failureCauseSentence(cause)}\ncaused by: ${link}`,
          nextStep: cliRemedy,
          cause,
          exitCode: 64,
        }),
      );
      expect(failure.reportedCause).toBe(link);
      expect(`${failure.message}\n${failure.reportedCause}`).not.toContain(
        "x0a",
      );
    },
  );

  const SHARED_NAME_REMEDY =
    "The likely cause is that both parties set the same peer_id: set a " +
    "different peer_id on one side.";

  function sharedNameReport(names: ReadonlyArray<string>): {
    relayedLink: string;
    reportedCause: string | undefined;
  } {
    const cause = { kind: "shared-name-at-entry" } as const;
    const link = `${names.length + 1} unexpected protocol file(s) in /x: ${names.join(", ")}, and 1 more`;
    const error = relayedFromCli({
      report: sanitizeErrorForDisplay(
        new Error(failureCauseSentence(cause), { cause: new Error(link) }),
      ),
      nextStep: SHARED_NAME_REMEDY,
      cause,
      exitCode: 64,
    });
    const failure = failureFor("exchange", error);
    return {
      relayedLink: error.message.split("\ncaused by: ")[1],
      reportedCause: failure.reportedCause,
    };
  }

  test.each([
    ["a newline", "site-a\nINJECTED.json"],
    ["a literal backslash then x0a", "site-a\\x0aINJECTED.json"],
    ["a backslash before a newline", "site-a\\\nINJECTED.json"],
  ])(
    "a file name holding %s keeps every name and the count in the report",
    (_, name) => {
      const { reportedCause } = sharedNameReport([name, "site-b.json"]);
      expect(reportedCause).toContain("site-b.json, and 1 more");
      expect(reportedCause).not.toContain(SHARED_NAME_REMEDY);
      // eslint-disable-next-line no-control-regex
      expect(reportedCause).not.toMatch(/[\x00-\x1f\x7f]/);
    },
  );

  test("a file name holding an escape byte shows as the relay sent it", () => {
    const { relayedLink, reportedCause } = sharedNameReport([
      "site-\x1b[31m.json",
    ]);
    expect(relayedLink).toContain("\\x1b");
    expect(reportedCause).toBe(relayedLink);
    // eslint-disable-next-line no-control-regex
    expect(reportedCause).not.toMatch(/[\x00-\x1f\x7f]/);
  });

  // The CLI's suite drives the same causes (runEndingRemedy.test.ts) and holds
  // its message to the catalog's sentence first, so the two state the cause
  // alike.
  test.each(
    Object.values(REPRESENTATIVE_FAILURE_CAUSES).filter(hasConsoleRemedy),
  )(
    "the representative $kind, read off the CLI's event, leads with the catalog's sentence",
    (cause) => {
      const streamed = failureCauseFromUntrusted(
        JSON.parse(JSON.stringify(failureCauseStreamField(cause))),
      );
      expect(streamed).toEqual(cause);
      const failure = failureFor(
        "exchange",
        relayed("the CLI's text", { failureCause: streamed, exitCode: 69 }),
        { channel: "filedrop" },
      );
      expect(
        failure.message.startsWith(`${failureCauseSentence(cause)} `),
      ).toBe(true);
    },
  );

  test("messages past the inbound queue's bound state the CLI's sentence and step, with the retry", () => {
    const cause = SAMPLES["unread-messages-over-limit"][0];
    const sentence =
      "Messages from your partner arrived faster than this device read " +
      "them, and the unread messages went over the limit of 1,879,048,192 " +
      "bytes.";
    const failure = failureFor(
      "exchange",
      relayedFromCli({
        report: sentence,
        nextStep: UNREAD_MESSAGES_OVER_LIMIT_REMEDY,
        cause,
        exitCode: 69,
      }),
      { channel: "webrtc" },
    );
    expect(failure).toMatchObject({
      category: "exchange",
      title: "This device could not keep up with your partner",
      message: `${sentence} ${UNREAD_MESSAGES_OVER_LIMIT_REMEDY}`,
      retry: "offered",
    });
    expect(failure.settingsCannotResolve).toBeUndefined();
  });

  test("a failed connection to the coordination server reads as the CLI's sentence and step, with the retry", () => {
    const cause = SAMPLES["coordination-server-connection-failed"][0];
    const sentence = "Could not connect to the coordination server.";
    const failure = failureFor(
      "exchange",
      relayedFromCli({
        report: sentence,
        nextStep: COORDINATION_SERVER_CONNECTION_FAILED_REMEDY,
        cause,
        exitCode: 69,
      }),
      { channel: "webrtc" },
    );
    expect(failure).toMatchObject({
      category: "exchange",
      title: "The connection to the coordination server failed",
      message: `${sentence} ${COORDINATION_SERVER_CONNECTION_FAILED_REMEDY}`,
      retry: "offered",
    });
  });

  test("a relay that is full reads as the CLI's sentence and step, with the retry", () => {
    const cause = SAMPLES["relay-connection-failed"][1];
    const sentence =
      "The WebSocket relay is serving as many exchanges as it allows.";
    const step = "Wait a few minutes, then run the exchange again.";
    const failure = failureFor(
      "exchange",
      relayedFromCli({ report: sentence, nextStep: step, cause, exitCode: 69 }),
      { channel: "webrtc" },
    );
    expect(failure).toMatchObject({
      category: "exchange",
      title: "The connection to the WebSocket relay failed",
      message: `${sentence} ${step}`,
      retry: "offered",
    });
  });

  test.each([
    [
      "own",
      "Ask whoever runs the relay if this exchange's WebSocket relay url is " +
        "right, then try again.",
    ],
    [
      "invitation",
      "The relay came from your partner's invitation. Ask them to check it " +
        "or to send a new invitation.",
    ],
    [
      undefined,
      "Run the exchange again; if it fails the same way, ask whoever runs " +
        "the relay to check it.",
    ],
  ] as const)(
    "a relay that took no message shows the relay's copy, not a partner refusal, with the step for its source (%s)",
    (relaySource, step) => {
      for (const [failure, sentence] of [
        [
          "unexpected-message",
          "The WebSocket relay sent a message this side does not take at " +
            "that point.",
        ],
        [
          "refused-message",
          "The WebSocket relay refused a message this side sent.",
        ],
      ] as const)
        for (const seat of ["inviter", "acceptor"] as const) {
          const shown = failureFor(
            "exchange",
            relayed("the CLI's text", {
              failureCause: {
                kind: "relay-connection-failed",
                failure,
                ...(relaySource !== undefined && { relaySource }),
              },
              exitCode: PARTNER_REFUSED_EXIT_CODE,
            }),
            { seat, channel: "webrtc" },
          );
          expect(shown).toMatchObject({
            title: "The connection to the WebSocket relay failed",
            message: `${sentence} ${step}`,
          });
        }
    },
  );

  test("a relay key refused after a cut rotation names no step that replaces the key", () => {
    const failure = failureFor(
      "exchange",
      relayed("the CLI's text", {
        failureCause: SAMPLES["relay-key-refused"][2],
        exitCode: 69,
      }),
      { channel: "webrtc" },
    );
    expect(failure.title).toBe(
      "The WebSocket relay refused this exchange's key",
    );
    expect(failure.message).toContain("Leave the relay's key in place.");
    expect(failure.message).not.toMatch(/replacing|enroll/i);
    expect(failure.message.slice(failure.message.indexOf("Leave"))).not.toMatch(
      /\bsince\b|\bstill\b/,
    );
  });

  test("a refused key at a relay the partner's invitation named asks for the partner's step", () => {
    const shown = (cause: FailureCause) =>
      failureFor(
        "exchange",
        relayed("the CLI's text", { failureCause: cause, exitCode: 69 }),
        { channel: "webrtc", seat: "acceptor" },
      ).message;
    const [, , afterRotation, notEnrolled, otherKey, invitedAfterRotation] =
      SAMPLES["relay-key-refused"];
    expect(shown(notEnrolled)).toBe(
      "The WebSocket relay holds no key for this exchange. The relay came " +
        "from your partner's invitation. Ask your partner to enroll the " +
        "exchange at its registrar, or to send a new invitation, then try " +
        "again.",
    );
    expect(shown(otherKey)).toContain(
      "Ask your partner to have the key it holds for this exchange replaced",
    );
    expect(shown(invitedAfterRotation)).toBe(shown(afterRotation));
  });

  test("the coordination-server and WebSocket relay causes name no setting from the CLI's configuration", () => {
    for (const kind of [
      "coordination-server-connection-failed",
      "role-taken",
      "coordination-key-refused",
      "partner-left-before-start",
      "partner-connection-closed",
      "relay-key-refused",
      "relay-proof-expired",
      "relay-connection-failed",
    ] as const)
      for (const cause of SAMPLES[kind]) {
        const failure = failureFor(
          "exchange",
          relayed("the CLI's text", { failureCause: cause, exitCode: 69 }),
          { channel: "webrtc" },
        );
        expect(
          failure.message.replace(REPLACE_RELAY_KEY_COMMAND, ""),
        ).not.toMatch(/connection\.|NODE_[A-Z_]+|--[a-z]/);
      }
  });

  test("a relay that holds another key names the command that replaces it", () => {
    expect(
      failureFor(
        "exchange",
        relayed("the CLI's text", {
          failureCause: SAMPLES["relay-key-refused"][1],
          exitCode: 69,
        }),
        { channel: "webrtc" },
      ).message,
    ).toContain(`running ${REPLACE_RELAY_KEY_COMMAND} in the working folder`);
  });

  test.each([
    [
      0,
      "Check that the api_token in your working folder's alcove.yaml, or " +
        "the file it names, holds the API token of the TURN key set as " +
        "key_id there, then try again.",
    ],
    [
      1,
      "Check that the key_id in your working folder's alcove.yaml is the " +
        "id of a TURN key in your Cloudflare account, then try again.",
    ],
  ] as const)(
    "a refused TURN key (sample %i), read off the CLI's exit-64 event, names the working folder's alcove.yaml and no CLI setting, with the retry",
    (index, remedy) => {
      const cause = SAMPLES["turn-key-refused"][index];
      const sentence = failureCauseSentence(cause);
      const failure = failureFor(
        "exchange",
        relayedFromCli({
          report: sentence,
          nextStep: "Check that the turn entry's api_token holds the token.",
          cause,
          exitCode: 64,
        }),
        { channel: "webrtc", ...OPENED },
      );
      expect(failure).toMatchObject({
        category: "exchange",
        title: "Cloudflare refused this exchange's TURN key",
        message: `${sentence} ${remedy}`,
        retry: "offered",
      });
      expect(failure.message).not.toMatch(/turn entry/);
    },
  );

  test("a TURN credential the provider did not issue reads the same in the CLI and the console", () => {
    const cause = SAMPLES["turn-credential-not-minted"][0];
    const sentence =
      "Cloudflare did not issue a TURN credential for this run: it did not " +
      "answer within 15 seconds.";
    const step =
      "Check that this device can reach Cloudflare over HTTPS, then run " +
      "the exchange again.";
    expect(failureCauseSentence(cause)).toBe(sentence);
    expect(turnCredentialNotMintedRemedy(cause)).toBe(step);
    const failure = failureFor(
      "exchange",
      relayedFromCli({ report: sentence, nextStep: step, cause, exitCode: 69 }),
      { channel: "webrtc" },
    );
    expect(failure).toMatchObject({
      category: "exchange",
      title: "Cloudflare did not issue a TURN credential for this run",
      message: `${sentence} ${step}`,
      retry: "offered",
    });
  });

  test("a lock file the SFTP server could not create reads the same in the CLI, the console and the web app", () => {
    const cause = SAMPLES["sftp-lock-file-not-created"][0];
    const sentence = failureCauseSentence(cause);
    const consoleFailure = failureFor(
      "exchange",
      relayedFromCli({
        report: sentence,
        nextStep: SFTP_LOCK_FILE_NOT_CREATED_REMEDY,
        cause,
        exitCode: 69,
      }),
      { channel: "sftp" },
    );
    const webFailure = failureFor(
      "exchange",
      markFailureCause(new Error(sentence), cause),
      { channel: "sftp" },
    );
    for (const failure of [consoleFailure, webFailure])
      expect(failure).toMatchObject({
        category: "exchange",
        title: "The SFTP server could not create the lock file",
        message: `${sentence} ${SFTP_LOCK_FILE_NOT_CREATED_REMEDY}`,
        retry: "offered",
      });
  });

  test("an SFTP server that keeps ending the connection reads the same in the CLI, the console and the web app", () => {
    const cause = SAMPLES["sftp-sessions-cut-off"][0];
    const sentence = failureCauseSentence(cause);
    for (const error of [
      relayedFromCli({
        report: sentence,
        nextStep: SFTP_SESSIONS_CUT_OFF_REMEDY,
        cause,
        exitCode: 69,
      }),
      markFailureCause(new Error(sentence), cause),
    ])
      expect(failureFor("exchange", error, { channel: "sftp" })).toMatchObject({
        category: "exchange",
        title: "The SFTP server keeps ending the connection",
        message: `${sentence} ${SFTP_SESSIONS_CUT_OFF_REMEDY}`,
        retry: "offered",
      });
  });

  test("an SFTP server refusing connections reads the same in the CLI, the console and the web app", () => {
    const cause = SAMPLES["sftp-connections-refused"][0];
    const sentence = failureCauseSentence(cause);
    const consoleFailure = failureFor(
      "exchange",
      relayedFromCli({
        report: sentence,
        nextStep: SFTP_CONNECTIONS_REFUSED_REMEDY,
        cause,
        exitCode: 69,
      }),
      { channel: "sftp" },
    );
    expect(consoleFailure).toMatchObject({
      category: "exchange",
      title: "The SFTP server is refusing connections",
      message: `${sentence} ${SFTP_CONNECTIONS_REFUSED_REMEDY}`,
      retry: "offered",
    });
    const webFailure = failureFor(
      "exchange",
      markFailureCause(new Error(sentence), cause),
      { channel: "sftp" },
    );
    expect(webFailure).toMatchObject({
      category: "exchange",
      title: consoleFailure.title,
      message:
        `${consoleFailure.message} The refused address is the SFTP relay's, ` +
        "which this page connects through.",
      retry: "offered",
    });
  });

  test("the SFTP causes the console has a control for name no CLI flag or configuration path", () => {
    for (const kind of [
      "sftp-host-key-not-pinned",
      "sftp-server-not-ssh",
      "sftp-connections-refused",
      "sftp-key-exchange-unsupported",
      "sftp-lock-file-not-created",
      "exchange-file-not-regular",
      "file-handling-mismatch",
    ] as const)
      for (const cause of SAMPLES[kind]) {
        const failure = failureFor(
          "exchange",
          relayed("the CLI's text", { failureCause: cause, exitCode: 69 }),
          { channel: "sftp" },
        );
        expect(failure.message).not.toMatch(
          /connection\.|retain_files|lockless_rendezvous|--[a-z]/,
        );
      }
  });

  describe("a side that keeps the files and one that deletes them", () => {
    const KEEP = `"${RETAIN_FILES_LABEL}" under "${EXCHANGE_FILES_HEADING}"`;
    const YOU_USE_ONE =
      "Your partner may use two folders while you use one. Ask them to change back to one and not keep the files, or ";
    const YOU_USE_TWO =
      "Your partner may use one folder while you use two. Ask them to use two as well, or ";
    const KEEP_BOTH = `Ask your partner to keep them too, or turn off ${KEEP}. Then try again.`;
    const BOTH_CONTROLS = `${KEEP}, and "${LOCKLESS_RENDEZVOUS_LABEL}" with it unless your partner uses that`;
    const KEEP_BOTH_OPENED = `Ask your partner to keep them too, or turn off ${BOTH_CONTROLS}. Then try again.`;
    const FILE = "change your working folder's alcove.yaml: ";
    const OPENED_FILE = { openedConfiguration: { keyStoreNamed: false } };
    const KEPT = { keptConfiguration: true } as const;
    const TO_ONE =
      "set path in place of inbound_path and outbound_path, and remove retain_files and lockless_rendezvous. Then ";
    const TO_TWO =
      "set retain_files, lockless_rendezvous, and timestamp_in_filename to true and, if they use two, set inbound_path and outbound_path in place of path. Then ";

    test.each([
      [
        "sftp",
        "two",
        {},
        `${YOU_USE_TWO}choose Use one folder in the SFTP connection and turn off ${KEEP}. Then try again.`,
      ],
      ["sftp", "one, kept", {}, KEEP_BOTH],
      [
        "sftp",
        "one",
        {},
        `${YOU_USE_ONE}choose Use separate folders in the SFTP connection. If they use one, turn on ${KEEP} instead. Then try again.`,
      ],
      [
        "filedrop",
        "two",
        {},
        `${YOU_USE_TWO}start the console again without its outbound folder (the /rendezvous-out mount, or JOB_RENDEZVOUS_OUTBOUND_DIR) and turn off ${KEEP}. Then run the exchange again.`,
      ],
      ["filedrop", "one, kept", {}, KEEP_BOTH],
      [
        "filedrop",
        "one",
        {},
        `${YOU_USE_ONE}start the console again with the folder they write to at /rendezvous and yours at /rendezvous-out (or in JOB_RENDEZVOUS_DIR and JOB_RENDEZVOUS_OUTBOUND_DIR) and turn on ${KEEP}. If they use one, turn that on alone. Then run the exchange again.`,
      ],
      [
        "sftp",
        "two",
        OPENED_FILE,
        `${YOU_USE_TWO}choose Use one folder in the SFTP connection and turn off ${BOTH_CONTROLS}. Then try again.`,
      ],
      ["sftp", "one, kept", OPENED_FILE, KEEP_BOTH_OPENED],
      [
        "filedrop",
        "two",
        OPENED_FILE,
        `${YOU_USE_TWO}${FILE}${TO_ONE}try again.`,
      ],
      ["filedrop", "one, kept", OPENED_FILE, KEEP_BOTH_OPENED],
      [
        "filedrop",
        "one",
        OPENED_FILE,
        `${YOU_USE_ONE}${FILE}${TO_TWO}try again.`,
      ],
      [
        "sftp",
        "two",
        KEPT,
        `${YOU_USE_TWO}${FILE}${TO_ONE}${GO_BACK_TO_EDITING}.`,
      ],
      [
        "sftp",
        "one, kept",
        KEPT,
        `Ask your partner to keep them too, or remove retain_files from your working folder's alcove.yaml, and lockless_rendezvous with it unless your partner sets that. Then ${GO_BACK_TO_EDITING}.`,
      ],
      [
        "filedrop",
        "one",
        KEPT,
        `${YOU_USE_ONE}${FILE}${TO_TWO}${GO_BACK_TO_EDITING}.`,
      ],
    ] as const)(
      "over %s, with this side's folders %s (%j), names what this console has",
      (channel, layout, context, remedy) => {
        const cause = {
          kind: "file-handling-mismatch",
          setting: "retain-files",
          thisSideOn: layout !== "one",
          channel,
          ...(layout === "two" ? { separateFolders: true as const } : {}),
        } as const;
        const failure = failureFor(
          "exchange",
          relayed("the CLI's text", { failureCause: cause, exitCode: 64 }),
          { channel, ...context },
        );
        expect(failure.message).toBe(
          `${failureCauseSentence(cause)} ${remedy}`,
        );
        expect(failure.opensFilesAgain ?? false).toBe(
          remedy.includes(GO_BACK_TO_EDITING),
        );
        if (channel === "filedrop")
          expect(failure.message).not.toContain("SFTP");
      },
    );
  });

  test("turning off both controls, and not the first alone, leaves an opened file's run on default file handling", () => {
    const opened = exchangeFilesFromOptions({
      retainFiles: true,
      locklessRendezvous: true,
    });
    expect(exchangeFilesOptions({ ...opened, retainFiles: false })).toEqual({
      locklessRendezvous: true,
    });
    expect(
      exchangeFilesOptions({
        ...opened,
        retainFiles: false,
        locklessRendezvous: "off",
      }),
    ).toEqual({ locklessRendezvous: false });
  });

  test("a mismatch over the lockless rendezvous names its control", () => {
    const cause = {
      kind: "file-handling-mismatch",
      setting: "lockless-rendezvous",
      thisSideOn: false,
    } as const;
    expect(
      failureFor(
        "exchange",
        relayed("the CLI's text", { failureCause: cause, exitCode: 64 }),
        { channel: "sftp" },
      ).message,
    ).toBe(
      `${failureCauseSentence(cause)} Set "${LOCKLESS_RENDEZVOUS_LABEL}" under "${EXCHANGE_FILES_HEADING}" the way your partner's run sets it, then try again.`,
    );
  });

  test("a failed certificate check takes the security category with no retry and a step outside the app, ending without a run-again wording", () => {
    const cause = SAMPLES["coordination-certificate-unverified"][0];
    expect(cause.check).toBe("failed");
    const failure = failureFor(
      "security",
      relayed("the CLI's text", { failureCause: cause, exitCode: 77 }),
      { channel: "webrtc" },
    );
    expect(failure).toMatchObject({
      category: "security",
      title: "The coordination server's certificate was not trusted",
      retry: "withheld",
      stepOutsideApp: true,
    });
    expect(failure.message.startsWith(failureCauseSentence(cause))).toBe(true);
    expect(failure.message).not.toMatch(/try again|run again/i);
  });

  test("a certificate check skipped for a proxy takes the exchange category with the retry and no step outside the app", () => {
    const cause = SAMPLES["coordination-certificate-unverified"][1];
    expect(cause.check).toBe("skipped-proxy");
    const failure = failureFor(
      "exchange",
      relayed("the CLI's text", { failureCause: cause, exitCode: 69 }),
      { channel: "webrtc" },
    );
    expect(failure).toMatchObject({
      category: "exchange",
      title: "The connection to the coordination server failed",
      retry: "offered",
    });
    expect(failure.stepOutsideApp).toBeUndefined();
    expect(failure.message.startsWith(failureCauseSentence(cause))).toBe(true);
    expect(failure.message).toMatch(/then try again\.$/);
  });

  const CERTIFICATE_AUTHORITY_FLAGS =
    "-v /path/to/ca.pem:/etc/alcove/ca.pem:ro " +
    "--env NODE_EXTRA_CA_CERTS=/etc/alcove/ca.pem";

  test.each([
    [
      0,
      "security",
      77,
      "If this network intercepts TLS, start the console again with " +
        "NODE_EXTRA_CA_CERTS set to the path of its certificate authority's " +
        `file (in a container, add ${CERTIFICATE_AUTHORITY_FLAGS} to your ` +
        "docker run command); otherwise ask whoever runs the " +
        "coordination server to check that its certificate is current and " +
        "issued for its address.",
    ],
    [
      1,
      "exchange",
      69,
      "If a proxy on this network intercepts TLS, start the console again " +
        "with NODE_EXTRA_CA_CERTS set to the path of its certificate " +
        `authority's file (in a container, add ${CERTIFICATE_AUTHORITY_FLAGS} ` +
        "to your docker run command); otherwise check that this computer can " +
        "reach the coordination server, then try again.",
    ],
  ] as const)(
    "a certificate cause (sample %i) names the variable, and the docker run flags that set it on a container",
    (index, category, exitCode, remedy) => {
      const cause = SAMPLES["coordination-certificate-unverified"][index];
      const failure = failureFor(
        category,
        relayed("the CLI's text", { failureCause: cause, exitCode }),
        { channel: "webrtc" },
      );
      expect(failure.message).toBe(`${failureCauseSentence(cause)} ${remedy}`);
    },
  );

  test("a partner that never arrived names the console's wait control, not the flag", () => {
    const failure = failureFor(
      "exchange",
      relayed(CLI_NO_SHOW_MESSAGE, {
        failureCause: SAMPLES["partner-never-arrived"][0],
        exitCode: 69,
      }),
      { channel: "filedrop" },
    );
    expect(failure.title).toBe("Your partner did not arrive");
    expect(failure.message).toBe(
      "Your partner did not arrive in the shared folder within 90 seconds. " +
        "Check that you and your partner use the same shared folder and " +
        "that it is syncing: one of you may use one folder and the other " +
        "two. Then try again. " +
        `"${PEER_TIMEOUT_LABEL}" under ${CONNECTION_TUNING_HEADING} sets ` +
        "how long to wait.",
    );
    expect(failure.message).not.toContain("--peer-timeout");
  });

  test("a file with this side's name names the console's name control and offers the way back", () => {
    for (const thisSideNamed of [false, true]) {
      const failure = failureFor(
        "exchange",
        relayed("the CLI's text naming peer_id", {
          failureCause: SAMPLES["partner-never-arrived"][3],
          exitCode: 69,
        }),
        {
          channel: "filedrop",
          seat: "inviter",
          singleColumnInput: false,
          thisSideNamed,
        },
      );
      expect(failure.title).toBe("Both sides may be using the same name");
      expect(failure.message).toBe(
        "Your partner did not arrive in the shared folder within 90 seconds, " +
          "and a file with this side's name appeared in it. The likely cause " +
          'is that both sides set the same name: change "Name for this side" ' +
          'under "How files are handled" so the two names differ, then run ' +
          "again.",
      );
      expect(failure.message).not.toContain("peer_id");
      expect(failure.message).not.toContain(PEER_TIMEOUT_LABEL);
      expect(failure.sharedName).toBe(true);
      expect(failure.retry).toBe("offered");
    }
  });

  test("an ignored partner hello states its age and names the window and wait controls", () => {
    const IGNORED_HELLO_REMEDY =
      "If the file this run ignored was your partner's current one, raise " +
      `"${IGNORE_FILES_OLDER_THAN_LABEL}" under ${CONNECTION_TUNING_HEADING}, ` +
      `or give both sides the same "${PEER_TIMEOUT_LABEL}".`;
    const [, , , , ignored, both] = SAMPLES["partner-never-arrived"];
    for (const thisSideNamed of [false, true]) {
      const failure = failureFor(
        "exchange",
        relayed("the CLI's text naming ignore_files_older_than_ms", {
          failureCause: ignored,
          exitCode: 69,
        }),
        {
          channel: "filedrop",
          seat: "inviter",
          singleColumnInput: false,
          thisSideNamed,
        },
      );
      expect(failure.title).toBe(
        "Your partner's hello file may have been ignored",
      );
      expect(failure.message).toBe(
        "Your partner did not arrive in the shared folder within 90 seconds; " +
          "at start-up, this run ignored a partner hello file nobody had " +
          "answered for 2 hours, past the limit of 90 seconds. Check that " +
          "you and your partner use the same shared folder and that it is " +
          "syncing: one of you may use one folder and the other two. Then try " +
          `again. ${IGNORED_HELLO_REMEDY}`,
      );
      expect(failure.message).not.toContain("ignore_files_older_than_ms");
      expect(failure.sharedName).toBeUndefined();
      expect(failure.retry).toBe("offered");
    }
    const shared = failureFor(
      "exchange",
      relayed("the CLI's text", { failureCause: both, exitCode: 69 }),
      { channel: "sftp" },
    );
    expect(shared.title).toBe("Both sides may be using the same name");
    expect(shared.message).toContain(
      "nobody had answered for 2 hours, past the limit of 90 seconds. The " +
        "likely cause is that both sides set the same name",
    );
    expect(shared.message.endsWith(` ${IGNORED_HELLO_REMEDY}`)).toBe(true);
    expect(shared.sharedName).toBe(true);
    const plain = failureFor(
      "exchange",
      relayed("the CLI's text", {
        failureCause: SAMPLES["partner-never-arrived"][0],
        exitCode: 69,
      }),
      { channel: "filedrop" },
    );
    expect(plain.message).not.toContain(IGNORE_FILES_OLDER_THAN_LABEL);
    expect(plain.message).not.toContain("ignored");
  });

  test("a plain no-show gains the names clause only when this side set a name", () => {
    const CLAUSE =
      'If both sides set a name under "How files are handled", check that ' +
      "the names differ.";
    const noShow = (
      cause: FailureCauseOfKind<"partner-never-arrived">,
      thisSideNamed: boolean,
    ) =>
      failureFor(
        "exchange",
        relayed("the CLI's text", { failureCause: cause, exitCode: 69 }),
        {
          channel: cause.channel,
          seat: "inviter",
          singleColumnInput: false,
          thisSideNamed,
        },
      );
    const [filedrop, sftp] = SAMPLES["partner-never-arrived"];
    expect(noShow(filedrop, true).message).toBe(
      "Your partner did not arrive in the shared folder within 90 seconds. " +
        "Check that you and your partner use the same shared folder and " +
        "that it is syncing: one of you may use one folder and the other " +
        `two. Then try again. ${CLAUSE} ` +
        `"${PEER_TIMEOUT_LABEL}" under ${CONNECTION_TUNING_HEADING} sets ` +
        "how long to wait.",
    );
    expect(noShow(sftp, true).message).toContain(CLAUSE);
    expect(noShow(filedrop, false).message).not.toContain(CLAUSE);
    expect(noShow(sftp, false).message).not.toContain(CLAUSE);
    expect(
      noShow({ kind: "partner-never-arrived", channel: "webrtc" }, true)
        .message,
    ).not.toContain(CLAUSE);
    for (const thisSideNamed of [false, true]) {
      expect(noShow(filedrop, thisSideNamed).title).toBe(
        "Your partner did not arrive",
      );
      expect(noShow(filedrop, thisSideNamed).sharedName).toBeUndefined();
    }
  });

  test("a no-show after a delete-mode sweep leads with the both-swept line", () => {
    const noShow = (
      cause: FailureCauseOfKind<"partner-never-arrived">,
      sweep: { sweepExchangeFiles?: boolean; retainFiles?: boolean },
    ) =>
      failureFor(
        "exchange",
        relayed("the CLI's text", { failureCause: cause, exitCode: 69 }),
        { channel: cause.channel, ...sweep },
      );
    const [filedrop, sftp] = SAMPLES["partner-never-arrived"];
    const plain = noShow(filedrop, {});
    const swept = noShow(filedrop, { sweepExchangeFiles: true });
    expect(swept.title).toBe("Your partner did not arrive");
    expect(swept.message).toBe(
      "Your partner did not arrive in the shared folder within 90 seconds. " +
        `${BOTH_SWEPT} ` +
        "Check that you and your partner use the same shared folder and " +
        "that it is syncing: one of you may use one folder and the other " +
        "two. Then try again. " +
        `"${PEER_TIMEOUT_LABEL}" under ${CONNECTION_TUNING_HEADING} sets ` +
        "how long to wait.",
    );
    expect(swept.message).not.toContain("--sweep-exchange-files");
    expect(noShow(sftp, { sweepExchangeFiles: true }).message).toContain(
      BOTH_SWEPT,
    );
    for (const unchanged of [
      noShow(filedrop, { sweepExchangeFiles: false }),
      noShow(filedrop, { sweepExchangeFiles: true, retainFiles: true }),
    ]) {
      expect(unchanged.title).toBe(plain.title);
      expect(unchanged.message).toBe(plain.message);
    }
    expect(
      noShow(
        { kind: "partner-never-arrived", channel: "webrtc" },
        { sweepExchangeFiles: true },
      ).message,
    ).not.toContain(BOTH_SWEPT);
  });

  test("the first entrant's handshake timeout after a delete-mode sweep shows the both-swept line, then the channel's step", () => {
    // The CLI's report for this failure, as apps/cli's protocol.test.ts pins
    // it: the key-exchange cause, the step apart from the report, exit 69.
    const handshakeReport =
      `${KEX_HANDSHAKE_TIMEOUT_MESSAGE}\ncaused by: No message arrived ` +
      "from your partner within 30 seconds, so they appear to have gone " +
      "silent.";
    const handshakeTimeout = () =>
      relayedFromCli({
        report: handshakeReport,
        nextStep: "Run again with a longer --inactivity-timeout.",
        cause: { kind: "key-exchange-timed-out" },
        exitCode: 69,
      });
    const timedOut = (context: FailureContext) =>
      failureFor("exchange", handshakeTimeout(), context);
    const swept = timedOut({ channel: "filedrop", sweepExchangeFiles: true });
    expect(swept.title).toBe("Your partner did not answer");
    expect(swept.message).toBe(
      `Your partner did not answer in time. ${BOTH_SWEPT} ` +
        "Otherwise, check that the shared folder is in place and syncing, then try again.",
    );
    expect(swept.reportedCause).toBeUndefined();
    const sweptSftp = timedOut({ channel: "sftp", sweepExchangeFiles: true });
    expect(sweptSftp.title).toBe("Your partner did not answer");
    expect(sweptSftp.message).toBe(
      `Your partner did not answer in time. ${BOTH_SWEPT} ` +
        "Otherwise this is usually a temporary connection problem rather " +
        "than an issue with your data, so try again.",
    );
    expect(sweptSftp.reportedCause).toBeUndefined();
    // The partner had reached the shared location, and the wait setting does
    // not bound the key exchange.
    for (const { message } of [swept, sweptSftp]) {
      expect(message).not.toContain("--inactivity-timeout");
      expect(message).not.toContain("use the same");
      expect(message).not.toContain(PEER_TIMEOUT_LABEL);
    }
    const plain = {
      filedrop: timedOut({ channel: "filedrop" }),
      sftp: timedOut({ channel: "sftp" }),
      webrtc: timedOut({ channel: "webrtc" }),
    };
    expect(plain.filedrop.title).toBe("Your partner did not answer");
    expect(plain.filedrop.message).toBe(
      "Your partner did not answer in time during the key exchange. Ask your " +
        "partner whether their run stopped, then try again.",
    );
    expect(plain.filedrop.message).not.toContain(BOTH_SWEPT);
    expect(plain.sftp.message).not.toContain(BOTH_SWEPT);
    expect(plain.filedrop.reportedCause).toBeUndefined();
    for (const context of [
      { channel: "filedrop", sweepExchangeFiles: false },
      { channel: "filedrop", sweepExchangeFiles: true, retainFiles: true },
      { channel: "sftp", sweepExchangeFiles: false },
      { channel: "sftp", sweepExchangeFiles: true, retainFiles: true },
      { channel: "webrtc", sweepExchangeFiles: true },
    ] satisfies Array<FailureContext & { channel: keyof typeof plain }>) {
      expect(timedOut(context)).toEqual(plain[context.channel]);
    }
    // The cause is what is recognized, not the report's text: the same report
    // without it, or another cause beside it, takes other copy.
    for (const error of [
      relayedFromCli({ report: handshakeReport, exitCode: 69 }),
      relayedFromCli({
        report: handshakeReport,
        cause: { kind: "partner-stopped-responding", silentMs: 30_000 },
        exitCode: 69,
      }),
    ])
      expect(
        failureFor("exchange", error, {
          channel: "filedrop",
          sweepExchangeFiles: true,
        }).message,
      ).not.toContain(BOTH_SWEPT);
  });

  test("an unreachable relay registrar names the port to open, not a setting", () => {
    const failure = failureFor(
      "exchange",
      relayed("the CLI's text", {
        failureCause: SAMPLES["relay-registrar-unreachable"][0],
        exitCode: 69,
      }),
    );
    expect(failure.title).toBe("The relay registrar could not be reached");
    expect(failure.message).toBe(
      "The relay registrar at relay.example.org port 8443 could not be " +
        "reached (ECONNREFUSED). This device needs outbound access to " +
        "relay.example.org on TCP port 8443: if this network allows only " +
        "some ports out, have that port opened or run from a network that " +
        "allows it.",
    );
    expect(failure.message).not.toContain(CONNECTION_TUNING_HEADING);
  });

  test("a relay key the registrar did not register names the command in the working folder and shows the registrar's answer", () => {
    const shown = (cause: FailureCause) =>
      failureFor(
        "exchange",
        relayed(
          "the CLI's text\ncaused by: HTTP 409: the proof does not verify",
          { failureCause: cause, exitCode: 77 },
        ),
      );
    const [otherKey, requestRefused, keyNotKept, notConfirmed] =
      SAMPLES["relay-key-not-registered"];
    const refused = shown(otherKey);
    expect(refused.title).toBe(
      "The relay registrar did not confirm this exchange's relay key",
    );
    expect(refused.message).toBe(
      "The relay registrar does not hold the key that signed this " +
        "exchange's relay key registration. Until the registrar holds this " +
        "exchange's current key, the relay refuses your runs: run alcove " +
        "relay enroll --replace-relay-key in the working folder, enter the " +
        "relay-owner token when asked, then try again.",
    );
    expect(refused.reportedCause).toBe("HTTP 409: the proof does not verify");
    for (const cause of [keyNotKept, requestRefused])
      expect(shown(cause).message).toContain(
        `run ${REPLACE_RELAY_KEY_COMMAND} in the working folder`,
      );
    expect(shown(notConfirmed).message).toContain(
      "Try again once the registrar answers.",
    );
  });

  test("a registrar name that does not resolve and a registrar that does not answer take the catalog's remedy as is", () => {
    const resolved = failureFor(
      "exchange",
      relayed("the CLI's text", {
        failureCause: SAMPLES["relay-registrar-unreachable"][1],
        exitCode: 69,
      }),
    );
    expect(resolved.message).toContain(
      "Check the registrar address this exchange is configured with and " +
        "that this device's DNS resolves relay.example.org, then run again.",
    );
    const silent = failureFor(
      "exchange",
      relayed("the CLI's text", {
        failureCause: SAMPLES["relay-registrar-unreachable"][2],
        exitCode: 69,
      }),
    );
    expect(silent.message).toContain(
      "The registrar did not complete the request: ask whoever runs the " +
        "relay to check that its registrar is running and reachable from " +
        "this network, then run again.",
    );
  });

  test("a failure this browser raised keeps its own copy whatever it holds", () => {
    // Only a relayed failure takes the console's remedy.
    const failure = failureFor("exchange", new PeerAbortError());
    expect(failure.title).toBe("Exchange failed");
  });

  test("a single-pass or matched-list refusal takes a title naming the limit and the catalog's remedy", () => {
    const [frame, distinct, slots] = SAMPLES["single-pass-over-limit"];
    const tooLargeFrame = failureFor(
      "exchange",
      relayed("the CLI's text", { failureCause: frame, exitCode: 64 }),
    );
    expect(tooLargeFrame.title).toBe(
      "This exchange is too large to try all keys at once",
    );
    expect(tooLargeFrame.message).toBe(
      "With all keys tried at once, the request came to 70,001 bytes, above the 65,536 bytes " +
        "one encrypted message can hold, so the exchange stopped and your " +
        "partner was told. Reduce the record count or split the dataset into " +
        "smaller batches, or agree on new terms with fewer linkage keys with " +
        "your partner.",
    );
    expect(
      failureFor(
        "exchange",
        relayed("the CLI's text", { failureCause: distinct, exitCode: 64 }),
      ).title,
    ).toBe("Your file is too large to send");
    expect(
      failureFor(
        "exchange",
        relayed("the CLI's text", { failureCause: slots, exitCode: 64 }),
      ).message,
    ).toContain(
      "Ask your partner to reduce their record count or split their dataset. " +
        "The two of you can also agree on new terms that try one key at " +
        "a time.",
    );
    const matches = failureFor(
      "exchange",
      relayed("the CLI's text", {
        failureCause: SAMPLES["matches-over-limit"][0],
        exitCode: 64,
      }),
    );
    expect(matches.title).toBe(
      "This exchange found more matches than it can send",
    );
    expect(matches.message).toMatch(
      /told your partner\. This usually means many records on both sides share a key value\./,
    );
  });

  test("a set too large to send takes the browser's title for it and the catalog's remedy", () => {
    const [overMaximum, overCeiling] = SAMPLES["set-over-limit"];
    const tooLarge = failureFor(
      "exchange",
      relayed("the CLI's text", { failureCause: overMaximum, exitCode: 64 }),
    );
    expect(tooLarge.title).toBe("Your file is too large to send");
    expect(tooLarge.message).toBe(
      "Too large to send: the first linkage key gives you at least " +
        "17,000,000 values to send, over the 16,777,216 one PSI set can " +
        "hold, so nothing was sent. Split the input into smaller files and " +
        "run one exchange for each.",
    );
    const forPartner = failureFor(
      "exchange",
      relayed("the CLI's text", { failureCause: overCeiling, exitCode: 64 }),
    );
    expect(forPartner.title).toBe(
      "Your file is too large for your partner to receive",
    );
    expect(forPartner.message).toMatch(
      /, or ask your partner to run the exchange with the command-line application\.$/,
    );
  });

  test("an uncounted set keeps the CLI's report, which states why the count failed", () => {
    const report =
      "Alcove could not count the values the first linkage key gives you " +
      "to send, so it cannot confirm one PSI set can hold them, and nothing " +
      "was sent.\ncaused by: Map maximum size exceeded";
    const failure = failureFor(
      "exchange",
      relayed(report, {
        failureCause: {
          kind: "set-over-limit",
          stage: "before-contact",
          limit: "uncounted",
        },
        exitCode: 64,
      }),
    );
    expect(failure.title).toBe(
      "The values built from your file could not be counted",
    );
    expect(failure.reportedCause).toContain("Map maximum size exceeded");
  });

  test.each(
    SAMPLES["set-over-limit"].map(
      (cause) => [JSON.stringify(cause), cause] as const,
    ),
  )(
    "%s, relayed as the CLI reports it, shows the catalog's sentence and the remedy once",
    (_, cause) => {
      const countFailure =
        cause.limit === "uncounted"
          ? { cause: new RangeError("Map maximum size exceeded") }
          : undefined;
      const err = setOverLimitError(cause, countFailure);
      const failure = failureFor(
        "exchange",
        relayedFromCli({
          report: sanitizeErrorForDisplay(err),
          nextStep: setOverLimitRemedy(cause),
          cause,
          exitCode: 64,
        }),
      );
      const shown = `${failure.message}\n${failure.reportedCause ?? ""}`;
      const times = (part: string): number => shown.split(part).length - 1;
      expect(times(failureCauseSentence(cause))).toBe(1);
      expect(times(setOverLimitRemedy(cause))).toBe(1);
      expect(shown).not.toContain("\\x0a");
      expect(failure.reportedCause).toBe(
        countFailure === undefined ? undefined : "Map maximum size exceeded",
      );
    },
  );

  test.each([1_000, 1_100])(
    "an uncounted set whose count failure runs to %i characters shows no cut remedy in the report",
    (length) => {
      const cause = {
        kind: "set-over-limit",
        stage: "after-terms",
        limit: "uncounted",
      } as const;
      const countFailure = "Map maximum size exceeded "
        .repeat(64)
        .slice(0, length);
      const err = setOverLimitError(cause, {
        cause: new RangeError(countFailure),
      });
      const failure = failureFor(
        "exchange",
        relayedFromCli({
          report: sanitizeErrorForDisplay(err),
          nextStep: setOverLimitRemedy(cause),
          cause,
          exitCode: 64,
        }),
      );
      expect(failure.reportedCause).toContain("Map maximum size exceeded");
      expect(failure.reportedCause).not.toContain("x0a");
      expect(failure.reportedCause).not.toContain("Split");
      const shown = `${failure.message}\n${failure.reportedCause ?? ""}`;
      const times = (part: string): number => shown.split(part).length - 1;
      expect(times(failureCauseSentence(cause))).toBe(1);
      expect(times(setOverLimitRemedy(cause))).toBe(1);
    },
  );

  test("an uncounted set whose count failure spans lines shows it whole", () => {
    const cause = {
      kind: "set-over-limit",
      stage: "before-contact",
      limit: "uncounted",
    } as const;
    const lines = [
      "Map maximum size exceeded",
      "while counting the second linkage key",
    ];
    const err = setOverLimitError(cause, {
      cause: keepFirstPartyLineBreaks(new RangeError(lines.join("\n")), lines),
    });
    const report = sanitizeErrorForDisplay(err);
    expect(report).toContain(lines.join("\n"));
    const failure = failureFor(
      "exchange",
      relayedFromCli({
        report,
        nextStep: setOverLimitRemedy(cause),
        cause,
        exitCode: 64,
      }),
    );
    expect(failure.reportedCause).toBe(lines.join("\n"));
    expect(failure.reportedCause).not.toContain("x0a");
    expect(failure.reportedCause).not.toContain(setOverLimitRemedy(cause));
  });

  test("a partner's value holding a line break opens no line of the report", () => {
    const cause = {
      kind: "set-over-limit",
      stage: "before-contact",
      limit: "uncounted",
    } as const;
    const err = setOverLimitError(cause, {
      cause: errorWithPartnerCauseLinks(
        "Map maximum size exceeded",
        "partner value: ",
        partnerOriginText("email\nINJECTED line"),
      ),
    });
    const failure = failureFor(
      "exchange",
      relayedFromCli({
        report: sanitizeErrorForDisplay(err),
        nextStep: setOverLimitRemedy(cause),
        cause,
        exitCode: 64,
      }),
    );
    const shown = failure.reportedCause?.split("\n") ?? [];
    expect(shown).toContain("Map maximum size exceeded");
    const partnerLine = shown.find((line) => line.includes("INJECTED line"));
    // Control-replaced by the library before the CLI placed its breaks.
    expect(partnerLine).toBe(
      "caused by: partner value: email<0a>INJECTED line",
    );
    expect(shown.some((line) => line.startsWith("INJECTED"))).toBe(false);
  });

  test("an uncounted set whose report holds no chain shows no report", () => {
    const cause = {
      kind: "set-over-limit",
      stage: "before-contact",
      limit: "uncounted",
    } as const;
    const failure = failureFor(
      "exchange",
      relayedFromCli({
        report: failureCauseSentence(cause),
        nextStep: setOverLimitRemedy(cause),
        cause,
        exitCode: 64,
      }),
    );
    expect(failure.reportedCause).toBeUndefined();
  });
});

describe("the CLI's next step, relayed in its own field", () => {
  const report = "the exchange stopped\ncaused by: the partner refused";

  test("crosses apart from the report, which the relay splits alone", () => {
    const error = relayedFromCli({
      report,
      nextStep: "Contact your partner before running again.",
      exitCode: 69,
    });
    expect(error.message).toBe(report);
    expect(error.nextStep).toBe("Contact your partner before running again.");
  });

  test("absent, leaves the whole message as the report", () => {
    const error = relayedFromCli({
      report,
      nextStep: "Contact your partner before running again.",
      exitCode: 69,
      sendNextStep: false,
    });
    expect(error.nextStep).toBeUndefined();
    expect(error.message).toBe(
      "the exchange stopped\ncaused by: the partner refused\nContact " +
        "your partner before running again.",
    );
  });

  test("keeps a line break inside the step", () => {
    const termsStep =
      "Agree on the linkage terms with your partner, then run again.\n" +
      'Your file\'s column "email" (email) is matched on.';
    const failure = failureFor(
      "exchange",
      relayedFromCli({ report, nextStep: termsStep, exitCode: 69 }),
      { channel: "filedrop" },
    );
    expect(failure.reportedCause).toBe(`${report}\n${termsStep}`);
    expect(failure.reportedCause).not.toContain("x0a");
  });

  test("leaves the partner refusal's report without the step, which the console's copy states", () => {
    const partnerStep =
      "Contact your partner before running again: the partner or the agreed " +
      "terms refused this exchange, and retrying unchanged will fail the " +
      "same way.";
    const failure = failureFor(
      "exchange",
      relayedFromCli({
        report: "the peer authentically signaled that it aborted the exchange",
        nextStep: partnerStep,
        exitCode: PARTNER_REFUSED_EXIT_CODE,
      }),
      { channel: "filedrop" },
    );
    expect(failure.title).toBe("Your partner refused this exchange");
    expect(failure.reportedCause).toBe(
      "the peer authentically signaled that it aborted the exchange",
    );
    expect(failure.message).not.toContain("x0a");
  });

  test("follows an internal fault's report on a line of its own", () => {
    const faultStep =
      "This is a fault in Alcove itself: report it with this message. " +
      "Retrying will not help.";
    const failure = failureFor(
      "exchange",
      relayedFromCli({
        report,
        nextStep: faultStep,
        exitCode: 70,
        internalFault: true,
      }),
      { channel: "sftp" },
    );
    expect(failure.title).toBe("Exchange failed");
    expect(failure.message).toBe(
      "The exchange stopped. Its report below states the cause and what to " +
        "do next.",
    );
    expect(failure.reportedCause).toBe(`${report}\n${faultStep}`);
    expect(failure.retry).toBe("withheld");
  });

  test("follows a self-explaining report on a line of its own", () => {
    const termsStep =
      "Agree on the linkage terms with your partner, then run the same " +
      "command again.";
    const failure = failureFor(
      "exchange",
      relayedFromCli({ report, nextStep: termsStep, exitCode: 69 }),
      { channel: "filedrop" },
    );
    expect(failure.reportedCause).toBe(`${report}\n${termsStep}`);
    expect(failure.reportedCause).not.toContain("x0a");
  });

  test("reaches the page whole for unsent columns at a long configuration path", () => {
    const configPath = `/work/${"d".repeat(182)}/alcove.yaml`;
    expect(configPath).toHaveLength(200);
    const columns = Array.from({ length: 10 }, (_, i) => `column_${i}`);
    const step = [
      "Your partner asked for columns that your configuration does not send.",
      "If you agreed to send them, add the lines in " +
        `${configPath.replace(/\.yaml$/, ".proposed-columns.yaml")} to ` +
        `${configPath}, each part where its note says. Your input file must ` +
        "have them too. If you decided not to send them, ask your partner " +
        "to go on without them. Either way, ask your partner to start their " +
        "side again, then run the exchange again. An invitation made in the " +
        "web app for a single exchange cannot run again: ask for a new one " +
        "and accept it.",
      "Agree on the linkage terms with your partner: to have them take on " +
        "yours, make an update with alcove terms update and send it to them, " +
        "or change your configuration to match theirs, then run the same " +
        "command again. Your partner applies the update. They run the " +
        "command for their version of Alcove:",
      '  alcove terms apply "@<file>"',
      '  alcove apply "@<file>"         (Alcove 0.9.0-beta.1)',
      "The columns:",
      ...columns.map((name) => `  - ${name}`),
    ].join("\n");
    const error = relayedFromCli({
      report,
      nextStep: step,
      exitCode: PARTNER_REFUSED_EXIT_CODE,
    });
    expect(error.nextStep).toBe(step);
    expect(sanitizedFailureMessage(error)).toBe(`${report}\n${step}`);
    expect(failureFor("output", error).message).toBe(step);
  });

  test("is dropped where the message does not end with it", () => {
    const event = validateAndSanitizeEvent({
      v: 1,
      type: "error",
      category: "exchange",
      message: report,
      nextStep: "a step the message does not state",
      exitCode: 69,
    });
    expect(event?.nextStep).toBeUndefined();
    const error = relayedTerminalErrorOf(event!);
    expect(error.message).toBe(report);
    expect(error.nextStep).toBeUndefined();
  });
});

describe("this party's own path in the CLI's next step", () => {
  const report = "your partner refused the linkage terms";
  const OWN = "C:\\work\\alcove.yaml";
  // The CLI escapes a partner's column name where it composes the step.
  const PARTNER_AS_SENT = "a\\\\b\\u202e";
  const PARTNER_AS_SHOWN = "a\\\\\\\\\\\\\\\\b\\\\\\\\u202e";
  const spans = [
    { text: "Set is_payload in ", operatorSupplied: false },
    { text: OWN, operatorSupplied: true },
    { text: `.\nThe column:\n  - ${PARTNER_AS_SENT}`, operatorSupplied: false },
  ];
  const nextStep = spans.map(({ text }) => text).join("");
  const shownWith = (ownPath: string): string =>
    `Set is_payload in ${ownPath}.\nThe column:\n  - ${PARTNER_AS_SHOWN}`;
  const AS_ESCAPED = shownWith("C:\\\\\\\\work\\\\\\\\alcove.yaml");

  const sent = (step: string, nextStepSpans?: unknown) =>
    relayedFromCli({
      report,
      nextStep: step,
      nextStepSpans,
      exitCode: PARTNER_REFUSED_EXIT_CODE,
    });

  test("is shown as typed beside a partner's name, which keeps the full escape", () => {
    const error = sent(nextStep, spans);
    expect(sanitizedFailureMessage(error)).toBe(`${report}\n${shownWith(OWN)}`);
    expect(failureFor("output", error).message).toBe(shownWith(OWN));
  });

  test("is escaped as any other text where an older command line marks none", () => {
    expect(sanitizedFailureMessage(sent(nextStep))).toBe(
      `${report}\n${AS_ESCAPED}`,
    );
  });

  test.each([
    ["no list", OWN],
    ["a list of strings", [OWN]],
    ["a null part", [null, ...spans]],
    ["a part with no mark", [{ text: nextStep }]],
    [
      "a mark that is not a boolean",
      [{ text: nextStep, operatorSupplied: "true" }],
    ],
    ["parts of another text", [{ text: OWN, operatorSupplied: true }]],
    ["parts that stop short of the step", spans.slice(0, 2)],
    ["no part of this party's own", [{ ...spans[0], text: nextStep }]],
  ])("is escaped as any other text where the field holds %s", (_, field) => {
    const error = sent(nextStep, field);
    expect(error.nextStep).toBeTypeOf("string");
    expect(sanitizedFailureMessage(error)).toBe(`${report}\n${AS_ESCAPED}`);
  });

  test("has its control characters, line separators and lone surrogates replaced", () => {
    const hostile = "C:\\a\u001b[2J\nb\u0085\u2028\u2029\ud800c";
    const shown = sanitizedFailureMessage(
      sent(`Open ${hostile}`, [
        { text: "Open ", operatorSupplied: false },
        { text: hostile, operatorSupplied: true },
      ]),
    );
    expect(shown).toBe(
      `${report}\nOpen C:\\a<1b>[2J<0a>b<85><2028><2029><d800>c`,
    );
  });

  test("is escaped whole where it holds a bidi control, which could reorder the partner's name", () => {
    const hostile = "C:\\a\u202eb";
    const step = `Open ${hostile}`;
    const error = sent(step, [
      { text: "Open ", operatorSupplied: false },
      { text: hostile, operatorSupplied: true },
    ]);
    expect(sanitizedFailureMessage(error)).toBe(
      sanitizedFailureMessage(sent(step)),
    );
    expect(sanitizedFailureMessage(error)).toBe(
      `${report}\nOpen C:\\\\\\\\a\\\\u202eb`,
    );
  });

  test("does not cross on its own where the message does not end with the step", () => {
    const event = validateAndSanitizeEvent({
      v: 1,
      type: "error",
      category: "exchange",
      message: report,
      nextStep,
      nextStepSpans: spans,
      exitCode: 69,
    });
    expect(event).not.toHaveProperty(ERROR_NEXT_STEP_FIELD);
    expect(event).not.toHaveProperty(ERROR_NEXT_STEP_SPANS_FIELD);
  });

  test("is shown escaped where the console server is older than the page", () => {
    // Such a server escapes the parts as it does any field it does not know.
    const error = relayedTerminalErrorOf({
      v: 1,
      type: "error",
      [ERROR_MESSAGE_CHAIN_FIELD]: [report],
      [ERROR_NEXT_STEP_FIELD]: sanitizeKeepingLineBreaks(
        nextStep,
        WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
      ),
      [ERROR_NEXT_STEP_SPANS_FIELD]: spans.map((span) => ({
        ...span,
        text: sanitizeForDisplay(span.text),
      })),
      recoveryHint: true,
      exitCode: 76,
    });
    expect(sanitizedFailureMessage(error)).toBe(`${report}\n${AS_ESCAPED}`);
  });

  test("is cut with a marker at the step's budget, with no text after the cut", () => {
    const long = "C:\\".padEnd(WARNING_MESSAGE_MAX_DISPLAY_LENGTH, "d");
    const error = sent(`${long}\nafter`, [
      { text: long, operatorSupplied: true },
      { text: "\nafter", operatorSupplied: false },
    ]);
    expect(sanitizedFailureMessage(error)).toBe(
      `${report}\n${long}${DISPLAY_TRUNCATION_MARKER}`,
    );
  });
});

describe("the CLI's steps about the proxy", () => {
  const CLI_REMEDY = "Run again with a longer --peer-timeout.";
  let proxy: ConnectProxy;
  let undo: () => void;
  let steps: Array<string>;

  // A connection that really failed at a proxy whose address holds a password.
  beforeEach(async () => {
    proxy = await startConnectProxy({ refuse: true });
    for (const name of PROXY_VARIABLES) vi.stubEnv(name, undefined);
    vi.stubEnv("HTTP_PROXY", `http://proxyuser:pr0xy-secret@${proxy.address}`);
    undo = useEnvironmentProxy();
    const socket = new WebSocket("ws://peers.invalid/");
    await new Promise((resolve) => socket.addEventListener("error", resolve));
    steps = proxyFailureSteps();
    expect(steps).toEqual([expect.stringContaining(proxy.address)]);
  });

  afterEach(async () => {
    undo();
    vi.unstubAllEnvs();
    await proxy.close();
  });

  const behindProxy = (cause?: FailureCause, proxySteps: unknown = steps) =>
    relayedFromCli({
      report:
        cause === undefined ? "read ECONNRESET" : failureCauseSentence(cause),
      nextStep: [CLI_REMEDY, ...steps].join("\n"),
      proxySteps,
      cause,
      exitCode: 69,
    });

  test("stand once beneath the console's remedy for every cause it words, with no password", () => {
    for (const cause of Object.values(SAMPLES)
      .flat()
      .filter(hasConsoleRemedy)) {
      const [plain, behind] = [[], steps].map((proxySteps) =>
        failureFor("exchange", behindProxy(cause, proxySteps), {
          channel: "webrtc",
        }),
      );
      expect(behind, cause.kind).toEqual({
        ...plain,
        message: `${plain.message}\n${steps[0]}`,
      });
      expect(plain.message).not.toContain(proxy.address);
      expect(behind.message).not.toContain("--peer-timeout");
      expect(JSON.stringify(behind)).not.toMatch(/pr0xy-secret|proxyuser/);
    }
  });

  test("stand beneath a swept run's handshake timeout", () => {
    const { message } = failureFor(
      "exchange",
      behindProxy({ kind: "key-exchange-timed-out" }),
      { channel: "filedrop", sweepExchangeFiles: true },
    );
    expect(message).toContain(BOTH_SWEPT);
    expect(message.endsWith(`then try again.\n${steps[0]}`)).toBe(true);
  });

  test("are shown once where the page shows the CLI's own next step", () => {
    for (const error of [
      behindProxy(),
      behindProxy(SAMPLES["result-not-delivered"][0]),
    ]) {
      const shown = JSON.stringify(
        failureFor("exchange", error, { channel: "webrtc" }),
      );
      expect(shown.split(steps[0])).toHaveLength(2);
    }
  });

  test("are ignored where the value is not a list of texts, and the event still arrives", () => {
    const cause = SAMPLES["coordination-server-connection-failed"][0];
    const plain = failureFor("exchange", behindProxy(cause, []));
    for (const wrong of [
      steps[0],
      7,
      null,
      {},
      { 0: steps[0], length: 1 },
      [steps[0], 7],
      [[steps[0]]],
      [""],
    ]) {
      expect(failureFor("exchange", behindProxy(cause, wrong))).toEqual(plain);
      // The page's own read, for a console server that relayed the value.
      const read = relayedTerminalErrorOf({
        v: 1,
        type: "error",
        message: "the exchange failed",
        proxySteps: wrong,
      });
      if (wrong !== null && !Array.isArray(wrong))
        expect(read.proxySteps).toEqual([]);
    }
  });

  test("keep a bounded number, each bounded and with no raw control character", () => {
    const hostile = `\u001b[31m\u202eproxy\nforged line ${"x".repeat(5_000)}`;
    const error = behindProxy(
      SAMPLES["coordination-server-connection-failed"][0],
      Array.from({ length: RELAY_PROXY_STEPS_CAP + 5 }, () => hostile),
    );
    const relayedStep = sanitizeForDisplay(hostile, {
      maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
    });
    expect(error.proxySteps).toEqual(
      Array.from({ length: RELAY_PROXY_STEPS_CAP }, () => relayedStep),
    );
    const { message } = failureFor("exchange", error);
    expect(message.split("\n")).toHaveLength(1 + RELAY_PROXY_STEPS_CAP);
    expect(message).toMatch(/^[\x20-\x7e\n]*$/);
  });
});

describe("a console run the partner refused", () => {
  test("is flagged as the partner's refusal, with no retry and no settings fix", () => {
    const report =
      "the peer authentically signaled that it aborted the exchange";
    for (const seat of ["inviter", "acceptor"] as const) {
      const failure = failureFor(
        "exchange",
        relayed(report, { exitCode: PARTNER_REFUSED_EXIT_CODE }),
        { channel: "filedrop", seat },
      );
      expect(failure.title).toBe("Your partner refused this exchange");
      expect(failure.category).toBe("config");
      expect(failure.settingsCannotResolve).toBe(true);
      expect(failure.retry).toBe("withheld");
      expect(failure.reportedCause).toBe(report);
    }
  });

  test("keeps the trust-check copy for a refused partner receipt", () => {
    const failure = failureFor(
      "security",
      relayed("the partner's receipt did not verify", {
        exitCode: PARTNER_REFUSED_EXIT_CODE,
      }),
    );
    expect(failure.category).toBe("security");
    expect(failure.settingsCannotResolve).toBeUndefined();
  });

  test("a run that exited otherwise is not flagged", () => {
    const failure = failureFor(
      "exchange",
      relayed("the server went away", { exitCode: 69 }),
    );
    expect(failure.settingsCannotResolve).toBeUndefined();
    expect(failure.retry).toBe("offered");
  });
});

describe("the file-drop fallback", () => {
  test("names no cause for a failure it cannot classify", () => {
    const failure = failureFor(
      "exchange",
      new RelayedTerminalError("read ECONNRESET"),
      { channel: "filedrop" },
    );
    expect(failure.message).toBe(
      "The exchange stopped before it finished. The reason is below.",
    );
    expect(failure.reportedCause).toBe("read ECONNRESET");
    expect(failure.retry).toBe("offered");
  });
});

describe("a cancelled run", () => {
  test.each<{ run: string; context: FailureContext; names: boolean }>([
    { run: "an invitation created here", context: {}, names: true },
    {
      run: "an invitation accepted here",
      context: { seat: "acceptor" },
      names: true,
    },
    {
      run: "the opened configuration",
      context: { openedConfiguration: { keyStoreNamed: false } },
      names: false,
    },
    {
      run: "a quick exchange",
      context: { quickExchange: true },
      names: false,
    },
  ])(
    "of $run names the way back after a restart only where Try again has none: $names",
    ({ context, names }) => {
      const error = new RelayedTerminalError("the exchange was cancelled");
      error.cancelled = true;
      const { title, message } = failureFor("exchange", error, context);
      expect(title).toBe("Exchange cancelled");
      const step =
        "If the console has restarted since, choose Create an invitation on " +
        `the start page, then "${OPEN_CONFIGURATION_LABEL}", to run the same ` +
        "exchange.";
      if (names) expect(message).toContain(step);
      else
        expect(message).toBe(
          "This exchange was cancelled before it finished. Run it again when " +
            "you are ready.",
        );
    },
  );

  test("tells the inviter alone that an unused invitation still works", () => {
    const error = new RelayedTerminalError("the exchange was cancelled");
    error.cancelled = true;
    const messageFor = (seat: "inviter" | "acceptor") =>
      failureFor("exchange", error, { seat }).message;
    expect(messageFor("inviter")).toBe(
      `${messageFor("acceptor")} An invitation your partner has not used yet ` +
        "still works until it expires.",
    );
    expect(messageFor("acceptor")).toMatch(/to run the same exchange\.$/);
  });
});
