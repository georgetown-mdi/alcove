import yargs from "yargs";
import { describe, expect, test } from "vitest";
import { authenticateConnection } from "@alcove/session/auth";
import {
  ConnectionError,
  markStatesItsOwnNextStep,
  OperatorConfigError,
  PeerAbortError,
  ProtocolRefusalError,
  UsageError,
} from "@alcove/errors/errors";
import { NEW_SHARED_SECRET_STEP } from "@alcove/failure-causes/checkProblem";
import {
  COORDINATION_SERVER_CONNECTION_FAILED_REMEDY,
  failureCauseError,
  failureCauseSentence,
  markFailureCause,
  OLDER_KEY_FILE_NO_SHOW_REMEDY,
  setOverLimitError,
  SFTP_HOST_KEY_NOT_TRUSTED_REMEDY,
  SFTP_CONNECTIONS_REFUSED_REMEDY,
  SFTP_LOCK_FILE_NOT_CREATED_REMEDY,
  SFTP_SESSIONS_CUT_OFF_REMEDY,
  type FailureCause,
  type FailureCauseKind,
  type FailureCauseOfKind,
  type NoDirectConnectionRelay,
  type RelaySource,
} from "@alcove/failure-causes/failureCause";
import {
  relayStepFaults,
  type RelayStepReader,
} from "@alcove/failure-causes/testing/relayStepRule";
import {
  PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
  PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
} from "@alcove/connection/partnerAbortFrame";
import {
  PARTNER_REFUSED_EXIT_CODE,
  UNAVAILABLE_EXIT_CODE,
} from "@alcove/cli-contract";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { resolvePartnerCertificateOrAbort } from "@alcove/exchange/signingChecks";
import { signingKeyArgument } from "@alcove/party-files/signingIdentityLocation";
import { withCommandsToCopy } from "@alcove/errors/commandsToCopy";
import { localTimeText } from "@alcove/failure-causes/localTime";

import { builder as acceptOptions } from "../../src/commands/accept";
import { builder as exchangeOptions } from "../../src/commands/exchange";
import { builder as inviteOptions } from "../../src/commands/invite";
import { builder as quickExchangeOptions } from "../../src/commands/zeroSetup";
import {
  FILE_URL_SOURCE,
  markFolderSource,
} from "../../src/connection/folderSources";
import { PEER_ANSWER_READ_MAX_BYTES } from "../../src/connection/sftpPeerIdentification";
import { buildErrorEvent } from "../../src/eventStream";
import {
  newSetupRemedy,
  VAULT_RE_INVITE_EMPTY_CLAUSE,
} from "../../src/keyStoreWords";
import {
  CLI_FAILURE_REMEDIES,
  configAppearedLateStep,
  failureRemedy,
  FILE_HANDLING_OPTIONS,
  keyFileNotSavedRemedy,
  keyFileSavedConfigNotWrittenRemedy,
  keyFileStateStep,
  markExchangeCompleted,
  markHostKeyTrustForRunOnly,
  markInactivityLimitRun,
  markKeyFileSavedConfigNotWritten,
  markRemedyContext,
  markSigningKey,
  markTermsApplyCommand,
  PARTNER_SIGNS_NO_CONFIGURATION_STEP,
  RELAY_REENROLLMENT_STEP,
  remedyForCause,
  type ArrivalWait,
  type InvitationWaitEnd,
  type OnlineSetupState,
  type RemedyContext,
  type RunEnding,
} from "../../src/failureRemedy";
import type { KeyStoreKind } from "../../src/keyStore";
import { pathAsShellWord } from "../platformPaths";
import {
  exitCodeForError,
  nextStepBeneathFailure,
  PARTNER_REFUSED_NEXT_STEP,
  renderFailureForOperator,
  UNUSABLE_PARTNER_DATA_NEXT_STEP,
  withExitCode,
} from "../../src/util/exit";
import { CONFIGURED_TERMS_PLAN } from "../../src/termsRefusalRemedy";
import { inboundFrameMemoryCheck } from "../../src/psiMemoryBudget";
const MEMORY_SHORTFALLS = [
  {
    kind: "memory-shortfall",
    check: "own-input",
    records: 40_000_000,
    needBytes: 5_760_000_000,
    heapLimitBytes: 4_395_630_592,
    suggestedHeapMiB: 35_668,
  },
  {
    kind: "memory-shortfall",
    check: "partner-message",
    messageBytes: 52_428_800,
    needBytes: 3_000_000_000,
    availableBytes: 1_000_000_000,
  },
] as const satisfies ReadonlyArray<FailureCauseOfKind<"memory-shortfall">>;

const BLANK_COLUMNS = [
  { kind: "matching-column-blank", columns: [{ name: "ssn", type: "ssn" }] },
  {
    kind: "matching-column-blank",
    columns: [
      { name: "ssn", type: "ssn" },
      { name: "home phone", type: "phone_number" },
    ],
  },
] as const satisfies ReadonlyArray<FailureCauseOfKind<"matching-column-blank">>;

// Keyed on every kind, so a cause the catalog adds fails to compile here until
// it has samples, as CLI_FAILURE_REMEDIES fails until it has a remedy.
const SAMPLES: {
  readonly [K in FailureCauseKind]: ReadonlyArray<FailureCauseOfKind<K>>;
} = {
  "partner-never-arrived": [
    { kind: "partner-never-arrived", channel: "filedrop" },
    { kind: "partner-never-arrived", channel: "sftp" },
    { kind: "partner-never-arrived", channel: "webrtc", waitedMs: 600_000 },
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
      code: "ECONNRESET",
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
      stage: "after-terms",
      limit: "partner-ceiling",
      valueCount: 12,
      limitValues: 11,
      scope: "first-key",
    },
    { kind: "set-over-limit", stage: "before-contact", limit: "uncounted" },
  ],
  "single-pass-over-limit": [
    {
      kind: "single-pass-over-limit",
      limit: "value-slots",
      local: { effectiveKeyCount: 2, recordCount: 5 },
      partner: { effectiveKeyCount: 2, recordCount: 2 },
      limitSlots: 6,
      cascadeFits: true,
    },
    {
      kind: "single-pass-over-limit",
      limit: "frame",
      frame: "reply",
      frameBytes: 70_000,
      limitBytes: 65_536,
    },
  ],
  "matches-over-limit": [{ kind: "matches-over-limit", list: "grouping" }],
  "shared-secret-unusable": [
    { kind: "shared-secret-unusable", problem: "malformed" },
    {
      kind: "shared-secret-unusable",
      problem: "expired",
      expires: "2026-07-08T19:32:00.000Z",
      stage: "before-next-saved",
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
    { kind: "message-write-unconfirmed", failure: "rename-unconfirmed" },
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
      failure: "closed",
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
    { kind: "role-taken", at: "coordination-server", heldMs: 30_000 },
    { kind: "role-taken", at: "relay" },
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
      failure: "refused",
      status: 503,
    },
    {
      kind: "turn-credential-not-minted",
      provider: "cloudflare",
      failure: "no-answer",
      timedOutMs: 15_000,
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
    ...(
      [
        "no-connection",
        "full",
        "proof-not-checked",
        "hello-timed-out",
        "refused-message",
        "unexpected-message",
        "shut-down",
        "idle",
        "partner-stopped-receiving",
        "partner-dropped",
        "partner-not-started",
      ] as const
    ).map((failure) => ({ kind: "relay-connection-failed" as const, failure })),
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
    { kind: "sftp-server-not-ssh", answer: "non-ssh", shape: "tls-alert" },
    { kind: "sftp-server-not-ssh", answer: "non-ssh", shape: "unrecognized" },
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
    { kind: "exchange-file-not-regular", path: "/data/drop/hello.json" },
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
    {
      kind: "terms-change-not-taken",
      reason: "would-not-load",
      invalidTerm: "include_own_columns",
    },
    { kind: "terms-change-not-taken", reason: "declined" },
  ],
  "payload-columns-declined": [
    { kind: "payload-columns-declined", configuration: "none" },
    { kind: "payload-columns-declined", configuration: "not-written" },
    { kind: "payload-columns-declined", configuration: "not-recorded" },
  ],
  "payload-columns-not-recorded": [{ kind: "payload-columns-not-recorded" }],
  "memory-shortfall": MEMORY_SHORTFALLS,
  "matching-column-blank": BLANK_COLUMNS,
  "final-message-unconfirmed": [
    { kind: "final-message-unconfirmed", ending: "wait-expired" },
    { kind: "final-message-unconfirmed", ending: "link-lost" },
  ],
};

// The kinds this CLI never raises, and the failed partner check, whose step
// the key-file state line states.
const KINDS_WITHOUT_REMEDY: ReadonlyArray<FailureCauseKind> = [
  "partner-not-verified",
  "sftp-connect-timed-out",
];

const ARRIVAL_WAITS: ArrivalWait[] = ["exchange", "online-invitation"];

const cases = Object.values(SAMPLES)
  .flat()
  .filter((cause: FailureCause) => !KINDS_WITHOUT_REMEDY.includes(cause.kind))
  .flatMap((cause: FailureCause) =>
    ARRIVAL_WAITS.map((arrivalWait) => ({ cause, arrivalWait })),
  );

test("every catalog kind has a CLI remedy, or is bound to none", () => {
  expect(Object.keys(CLI_FAILURE_REMEDIES).sort()).toEqual(
    Object.keys(SAMPLES).sort(),
  );
  expect(
    Object.entries(CLI_FAILURE_REMEDIES)
      .filter(([, remedy]) => remedy === undefined)
      .map(([kind]) => kind),
  ).toEqual(KINDS_WITHOUT_REMEDY);
});

test.each(cases)(
  "the remedy for $cause.kind ($arrivalWait) is plain ASCII, ends with a period and names at most one flag",
  ({ cause, arrivalWait }) => {
    const remedy = remedyForCause(cause, { arrivalWait });
    expect(remedy).toMatch(/^[A-Z][\x20-\x7e]*\.$/);
    // Docker's memory flag and the V8 heap flag are no flag of Alcove's, and
    // a flag in a command the step names whole is no flag of this run's.
    const alcoveFlags = remedy
      ?.replace(
        /docker run --memory|=--max-old-space-size=\d+|alcove exchange --invitation/g,
        "",
      )
      .match(/--[a-z-]+/g);
    expect((alcoveFlags ?? []).length).toBeLessThanOrEqual(1);
  },
);

const FILE_SYNC_RUN = {
  fileSync: true,
  atDefault: false,
  setInConfiguration: false,
} as const;
const PEER_SILENCE =
  "The peer completed the rendezvous but has sent nothing since. The likely " +
  "cause is on the peer's side: its process may have exited, or its exchange " +
  "directory may have become unwritable (for example a read-only or full " +
  "filesystem, or revoked permissions). A peer that cannot write its next " +
  "message also cannot record why, so this side cannot name the cause. Check " +
  "the peer's own logs for the underlying error";
const RAISE_LIMIT =
  "run again with a longer --inactivity-timeout, or raise " +
  "inactivity_timeout_ms under connection.options in the configuration.";

test("a key-exchange timeout names the inactivity limit only where that limit ended the wait", () => {
  const remedy = (facts: object, inactivityRun?: typeof FILE_SYNC_RUN) =>
    remedyForCause(
      { kind: "key-exchange-timed-out", ...facts },
      { arrivalWait: "exchange", inactivityRun },
    );
  expect(remedy({}, FILE_SYNC_RUN)).toBe(`${PEER_SILENCE}, then run again.`);
  expect(remedy({})).toBe(
    "Ask your partner whether their run stopped, then run again.",
  );
  expect(remedy({ atInactivityLimit: true }, FILE_SYNC_RUN)).toBe(
    `${PEER_SILENCE}. If the partner or server is only slow, ${RAISE_LIMIT}`,
  );
  expect(remedy({ unconfirmedHello: true }, FILE_SYNC_RUN)).toBe(
    "Run again, and remove the hello file found at start only if this " +
      "happens again.",
  );
});

test.each([
  ["message", FILE_SYNC_RUN, `${PEER_SILENCE}. If the peer is instead `],
  ["message", undefined, "If the partner or server is only slow, "],
  ["delivery", FILE_SYNC_RUN, "If the partner or server is only slow, "],
  ["file-operation", FILE_SYNC_RUN, "If the partner or server is only slow, "],
] as const)(
  "a %s wait that reached its limit states the failure, then the step beneath it",
  (wait, run, start) => {
    const cause = {
      kind: "inactivity-limit-reached",
      wait,
      waitedMs: 120_000,
      limit: "setting",
    } as const;
    const failure = failureCauseError(cause);
    if (run !== undefined) markInactivityLimitRun(failure, run);
    const remedy = failureRemedy(failure);
    expect(remedy?.startsWith(start)).toBe(true);
    expect(remedy?.endsWith(RAISE_LIMIT)).toBe(true);
    expect(renderFailureForOperator(failure)).toBe(
      `${failureCauseSentence(cause)}\n${remedy}`,
    );
  },
);

test("a refused rename names the flag and the setting that write without renaming", () => {
  expect(remedyForCause({ kind: "rename-refused" })).toBe(
    "If the server does not allow renames, run again with " +
      "--write-without-renaming (or set write_without_renaming: true in the " +
      "connection options).",
  );
});

test("messages past the inbound queue's bound state the catalog's sentence and the less-busy step, and exit 69 rather than as a partner refusal", async () => {
  const [sender, receiver] = createMessagePipe({ byteCapacity: 10 });
  for (let frame = 0; frame < 3; frame++) await sender.send(new Uint8Array(4));
  await receiver.receive();
  await receiver.receive();
  const overflow: unknown = await receiver.receive().catch((e: unknown) => e);
  const expected =
    "Messages from your partner arrived faster than this device read " +
    "them, and the unread messages went over the limit of 10 bytes.\n" +
    "Run the exchange again when this device is less busy, or on a faster " +
    "device.";
  expect(renderFailureForOperator(overflow)).toBe(expected);
  expect(exitCodeForError(overflow)).toBe(UNAVAILABLE_EXIT_CODE);
  const event = buildErrorEvent(overflow, "run");
  expect(event).toMatchObject({
    category: "exchange",
    message: expected,
    nextStep:
      "Run the exchange again when this device is less busy, or on a " +
      "faster device.",
    recoveryHint: true,
    exitCode: UNAVAILABLE_EXIT_CODE,
    cause: {
      kind: "unread-messages-over-limit",
      limit: "bytes",
      limitBytes: 10,
    },
  });
});

test("messages past the inbound queue's bound during the key exchange exit 76 with the partner-refusal step, and after it exit 69", async () => {
  const secret = { sharedSecret: "A".repeat(43) };
  const [flooded, flooder] = createMessagePipe({ capacity: 1 });
  await flooder.send("one");
  await flooder.send("two");
  const during: unknown = await authenticateConnection(
    flooded,
    secret,
    "initiator",
    true,
    { history: [] },
  ).catch((e: unknown) => e);
  expect(exitCodeForError(during)).toBe(PARTNER_REFUSED_EXIT_CODE);
  expect(nextStepBeneathFailure(during)).toBe(PARTNER_REFUSED_NEXT_STEP);
  expect(buildErrorEvent(during, "run")).toMatchObject({
    category: "exchange",
    nextStep: PARTNER_REFUSED_NEXT_STEP,
    exitCode: PARTNER_REFUSED_EXIT_CODE,
  });
  expect(buildErrorEvent(during, "run")).not.toHaveProperty("cause");

  const [initiator, responder] = createMessagePipe({ capacity: 1 });
  await Promise.all([
    authenticateConnection(initiator, secret, "initiator", true, {
      history: [],
    }),
    authenticateConnection(responder, secret, "responder", true, {
      history: [],
    }),
  ]);
  await responder.send("one");
  await responder.send("two");
  await initiator.receive();
  const after: unknown = await initiator.receive().catch((e: unknown) => e);
  expect(exitCodeForError(after)).toBe(UNAVAILABLE_EXIT_CODE);
});

function rendered(cause: FailureCause, arrivalWait?: ArrivalWait): string {
  const err = markFailureCause(new Error(failureCauseSentence(cause)), cause);
  if (arrivalWait !== undefined) markRemedyContext(err, { arrivalWait });
  return renderFailureForOperator(err);
}

test("a file-drop no-show on alcove exchange names --peer-timeout only", () => {
  expect(rendered(SAMPLES["partner-never-arrived"][0])).toBe(
    "Your partner did not arrive in the shared folder in the time this run " +
      "waited.\n" +
      "Check that you and your partner use the same folder and that it is " +
      "syncing: you may use one folder while your partner uses two, or the " +
      "reverse. Then run " +
      "again; --peer-timeout sets how long to wait.",
  );
});

test("a set-size refusal states the catalog's sentence with the remedy beneath, after the count's own failure", () => {
  const err = setOverLimitError(
    { kind: "set-over-limit", stage: "before-contact", limit: "uncounted" },
    { cause: new RangeError("Map maximum size exceeded") },
  );
  expect(renderFailureForOperator(err)).toBe(
    "Alcove could not count the values the first linkage key gives you to " +
      "send, so it cannot confirm one PSI set can hold them, and nothing was " +
      "sent.\ncaused by: Map maximum size exceeded\n" +
      "Split the input into smaller files and run one exchange for each.",
  );
});

test("a single-pass refusal and a matched-list refusal state the catalog's sentence with the remedy beneath", () => {
  expect(rendered(SAMPLES["single-pass-over-limit"][0])).toBe(
    "This dataset is too large to try all keys at once: you declared 2 " +
      "effective linkage keys across 5 records, which is 10 value slots, " +
      "above the limit of 6 value slots per party in an exchange " +
      "with a browser.\nReduce the record count or split the dataset into " +
      "smaller batches, or agree on new terms with fewer linkage keys with " +
      "your partner. The two of you can also agree on new terms that try " +
      "one key at a time (linkage_strategy: cascade). That finds the same " +
      "matches in more round " +
      "trips, so it is slower over a shared folder or SFTP.",
  );
  expect(rendered(SAMPLES["matches-over-limit"][0])).toBe(
    "This exchange found more matches than it can send, so it stopped and " +
      "told your partner.\nThis usually means many records on both sides " +
      "share a key value. Use a more distinctive key or split the data into " +
      "smaller batches.",
  );
});

test("an unusable shared secret states the catalog's sentence with the new-invitation step beneath", () => {
  const remedy =
    "Ask your partner for a new invitation, or create one with 'alcove " +
    "invite' and have your partner accept it.";
  expect(rendered(SAMPLES["shared-secret-unusable"][0])).toBe(
    "The key file's sharedSecret is not a base64url-encoded 32-byte value " +
      `(43 base64url characters).\n${remedy}`,
  );
  expect(rendered(SAMPLES["shared-secret-unusable"][1])).toBe(
    `The shared secret expired ${localTimeText("2026-07-08T19:32:00.000Z")}, ` +
      `before the next one was saved.\n${remedy}`,
  );
});

test("a key file fault states what alcove check states for it, with its step beneath", () => {
  const elsewhere = "If your key file is elsewhere, name it with --key-file; ";
  const steps = SAMPLES["key-file-unusable"].map((cause) => {
    const [sentence, step, ...rest] = rendered(cause).split("\n");
    expect(sentence).toBe(failureCauseSentence(cause));
    expect(rest).toEqual([]);
    return step ?? "";
  });
  const [missing, notAFile, refused, unreadable, malformed, newer] = steps;
  expect(missing).toContain(elsewhere);
  expect(missing).toContain("run alcove exchange --invitation with it");
  expect(notAFile).toContain(
    `${elsewhere}otherwise move what is at that path aside and make`,
  );
  expect(malformed).toContain(
    `${elsewhere}otherwise repair the key file (do not put an older copy in ` +
      "its place). If you cannot, move it aside and make",
  );
  expect(refused).toContain("/data/.alcove.key");
  expect(unreadable).toContain("/data");
  expect(unreadable).not.toBe(refused);
  expect(newer).toBe("Run the newer version of Alcove that wrote it.");
  for (const step of [missing, notAFile, malformed])
    expect(step?.endsWith(NEW_SHARED_SECRET_STEP)).toBe(true);
});

test("a key file fault whose message states its own step takes no second one", () => {
  const [cause] = SAMPLES["key-file-unusable"];
  if (cause === undefined) throw new Error("no sample");
  const err = markStatesItsOwnNextStep(
    markFailureCause(new Error("Fix it."), cause),
  );
  expect(failureRemedy(err)).toBeUndefined();
});

test("a partner stop at matching and an unconfirmed write state the catalog's remedy beneath", () => {
  expect(rendered(SAMPLES["partner-stopped-at-matching"][0])).toBe(
    "Matching could not start because your partner's run stopped.\nMake " +
      "sure you both run the current version of Alcove, then run the " +
      "exchange again.",
  );
  expect(rendered(SAMPLES["message-write-unconfirmed"][1])).toBe(
    "Cannot send: sequence number 4 was spent on a write the transport could " +
      "not confirm, so the partner may already hold a message under it.\n" +
      "Re-run the exchange in a clean directory; both parties must start the " +
      "new exchange fresh.",
  );
});

test.each([
  [
    PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
    SAMPLES["partner-refused-certificate"][0],
    "Your partner stopped the exchange because they sign receipts and this " +
      "exchange does not.\n" +
      "To sign too, turn signed receipts on with 'alcove config set " +
      "signing.mode=certificate', which makes your signing key if you have " +
      "none, then run again. Or ask your partner to " +
      "stop signing receipts for this exchange, then run again.",
  ],
  [
    PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
    SAMPLES["partner-refused-certificate"][1],
    "Your partner stopped the exchange because they have a different " +
      "signing fingerprint on file for you.\n" +
      "If your partner pinned another of your signing keys, set " +
      "signing.identity_file to it and run again. If you changed signing " +
      "keys, their run stopped too and shows them your new fingerprint: " +
      "check it with them ('alcove signing fingerprint' prints it), ask them to trust " +
      "it on their side, then run again.",
  ],
])(
  "a partner's refusal of this party's certificate (%s) states the remedy, not the generic partner step",
  (reason, cause, expected) => {
    // Built as the abort read builds it: the partner abort marks its own
    // next step, so only the catalog remedy follows it.
    const err = markFailureCause(
      new PeerAbortError(undefined, reason, failureCauseSentence(cause)),
      cause,
    );
    expect(renderFailureForOperator(err)).toBe(expected);
  },
);

/** The partner's abort over this party not signing, as the library's abort read
 * raises it. */
function partnerSignsAbort(): PeerAbortError {
  const cause = SAMPLES["partner-refused-certificate"][0];
  return markFailureCause(
    new PeerAbortError(
      undefined,
      PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
      failureCauseSentence(cause),
    ),
    cause,
  );
}

test("a partner's stop over this party not signing, on an online setup that kept nothing, names the two signing choices above the step for the saved key file", () => {
  const err = markKeyFileSavedConfigNotWritten(
    markRemedyContext(partnerSignsAbort(), {
      keyStoreKind: "file",
      noConfiguration: true,
    }),
    {
      keyPath: "/k/.alcove.key",
      configPath: "/k/alcove.yaml",
      state: "configuration-not-written",
      writeFailed: false,
    },
  );
  const step = nextStepBeneathFailure(err);
  expect(step).toBe(
    "To go on, ask your partner to stop signing receipts for this " +
      "exchange, then set up the exchange again.\n" +
      "The key file /k/.alcove.key was saved, but the run stopped before it " +
      "wrote the configuration /k/alcove.yaml. Delete /k/.alcove.key before " +
      "you start again. Ask your partner for a new invitation, or create one " +
      "with 'alcove invite' and have your partner accept it.",
  );
  expect(step).not.toContain("Nothing from this run was kept");
  expect(step).not.toContain("fingerprint");
  expect(PARTNER_SIGNS_NO_CONFIGURATION_STEP).not.toMatch(
    /fingerprint|sign too/,
  );
});

/** This party's own refusal of a partner that presented no certificate, as
 * the terms exchange raises it. */
async function partnerUnsignedRefusal(): Promise<unknown> {
  const [conn] = createMessagePipe();
  return resolvePartnerCertificateOrAbort(conn, {
    partnerCertificate: undefined,
    partnerCertificateMalformed: false,
    pinnedFingerprint: undefined,
    partnerAgreedIdentity: "Agency A",
  }).then(
    () => {
      throw new Error("expected the resolution to refuse");
    },
    (reason: unknown) => reason,
  );
}

test("an acceptance into a kept configuration stopped by a partner that does not sign keeps the setup and names alcove exchange, not another accept", async () => {
  const err = markKeyFileSavedConfigNotWritten(
    (await partnerUnsignedRefusal()) as Error,
    {
      keyPath: "/k/.alcove.key",
      configPath: "/k/alcove.yaml",
      state: "configuration-kept",
    },
  );
  expect(renderFailureForOperator(err)).toBe(
    "your partner does not sign receipts, and this exchange does " +
      "(signing.mode: certificate), so the run stopped before any of your " +
      "data was sent. Ask your partner to sign receipts " +
      '(signing.mode "certificate" with a signing key of their own on ' +
      "the command line, or 'Sign a receipt' turned on under 'Signed " +
      'receipt\' in the web app), or set signing.mode to "none" to run ' +
      "without a receipt.\n" +
      "The key file /k/.alcove.key was saved and the configuration " +
      "/k/alcove.yaml kept before the run stopped. Ask your partner to sign " +
      'receipts, or set signing.mode to "none" in /k/alcove.yaml. Then run ' +
      "'alcove exchange' again. If your partner starts over, accept their " +
      "new invitation with 'alcove accept'.",
  );
});

test("the kept-setup step for a partner that does not sign names a key held in Vault as saved there", async () => {
  const err = markKeyFileSavedConfigNotWritten(
    (await partnerUnsignedRefusal()) as Error,
    {
      keyPath: VAULT_SECRET,
      keyStoreKind: "vault",
      configPath: "/k/alcove.yaml",
      state: "configuration-kept",
    },
  );
  expect(nextStepBeneathFailure(err)).toContain(
    `The rotated key was saved in ${VAULT_SECRET} and the configuration /k/alcove.yaml kept before the run stopped.`,
  );
});

const FOLDER_CHECK =
  "Check that neither side, nor any other exchange, is using this folder.";
const SWEEP_STEP =
  `${FOLDER_CHECK} If your partner's run is still waiting, ask them to stop ` +
  "it, or wait for it to end, usually in about 1 hour. Then run one side, " +
  "once, with --sweep-exchange-files before the other starts.";
const DELETE_STEP = `${FOLDER_CHECK} Then delete the listed files.`;
const KEPT_STEP =
  "An earlier exchange kept some of these files, and they may be a record of " +
  "it. Agree with your partner on an empty folder that you both change to, or " +
  "move these files away once you both agree that nobody needs them there. " +
  "Then run again. If you changed from two folders to one, your partner has " +
  "to change too.";

test("another run's files at entry name the sweep flag, and none where files are kept", () => {
  const steps = SAMPLES["other-run-files-at-entry"].map((cause) =>
    [false, true].map((retainFiles) => {
      const err = markFailureCause(
        new Error(failureCauseSentence(cause)),
        cause,
      );
      markRemedyContext(err, { retainFiles });
      return nextStepBeneathFailure(err);
    }),
  );
  expect(steps).toEqual([
    [SWEEP_STEP, DELETE_STEP],
    [SWEEP_STEP, undefined],
    [KEPT_STEP, KEPT_STEP],
  ]);
  expect(KEPT_STEP).not.toMatch(/--[a-z]/);
});

test.each([
  ["names the sweep flag", false, {}, SWEEP_STEP],
  ["names no sweep where files are kept", true, {}, DELETE_STEP],
  [
    "beside files an exchange kept names an empty folder",
    false,
    { keptFiles: true },
    KEPT_STEP,
  ],
] as const)(
  "a file of this side's name at entry %s, ahead of a shared peer_id",
  (_, retainFiles, facts, step) => {
    const cause = { ...SAMPLES["shared-name-at-entry"][0], ...facts };
    const err = markFailureCause(new Error(failureCauseSentence(cause)), cause);
    markRemedyContext(err, { retainFiles });
    expect(renderFailureForOperator(err)).toBe(
      "The exchange directory holds a hello file with this side's name, so " +
        "this run takes it for its own leftover.\n" +
        `${step} ` +
        "If this happens again, both parties may have set the same peer_id: " +
        "set a different peer_id on one side, changing its text rather than " +
        "only fields such as %Y or %K.",
    );
  },
);

test("a WebRTC no-show from a key file names an older copy of the key file among its causes", () => {
  const [, , webrtc] = SAMPLES["partner-never-arrived"];
  const err = markFailureCause(
    new Error(failureCauseSentence(webrtc!)),
    webrtc!,
  );
  markRemedyContext(err, { arrivalWait: "exchange", fromKeyFile: true });
  expect(renderFailureForOperator(err)).toContain(
    "Check that your partner has started their side, then run again; " +
      "--peer-timeout sets how long to wait. " +
      OLDER_KEY_FILE_NO_SHOW_REMEDY,
  );
  expect(OLDER_KEY_FILE_NO_SHOW_REMEDY).toContain("restored from a backup");
  // A run with no key file of its own, and the file-sync channels, where two
  // copies meet in the key exchange, do not name it.
  expect(rendered(webrtc!, "exchange")).not.toContain(
    OLDER_KEY_FILE_NO_SHOW_REMEDY,
  );
  for (const fileSync of SAMPLES["partner-never-arrived"].slice(0, 2)) {
    const e = markFailureCause(
      new Error(failureCauseSentence(fileSync)),
      fileSync,
    );
    markRemedyContext(e, { arrivalWait: "exchange", fromKeyFile: true });
    expect(renderFailureForOperator(e)).not.toContain(
      OLDER_KEY_FILE_NO_SHOW_REMEDY,
    );
  }
});

test("an SFTP no-show names the server and --peer-timeout only", () => {
  expect(rendered(SAMPLES["partner-never-arrived"][1])).toBe(
    "Your partner did not arrive in the shared folder on the SFTP server in " +
      "the time this run waited.\n" +
      "Check that you and your partner use the same server and folder: you " +
      "may use one folder while your partner uses two, or the reverse. Then " +
      "run again; " +
      "--peer-timeout sets how long to wait.",
  );
});

test("a no-show with a file of this side's name names peer_id and no timeout flag", () => {
  const shared = SAMPLES["partner-never-arrived"][3]!;
  for (const arrivalWait of [undefined, ...ARRIVAL_WAITS])
    expect(rendered(shared, arrivalWait)).toBe(
      "Your partner did not arrive in the shared folder within 90 seconds, " +
        "and a file with this side's name appeared in it.\n" +
        "The likely cause is that both parties set the same peer_id: set a " +
        "different peer_id on one side, changing its text rather than only " +
        "fields such as %Y or %K, then run again.",
    );
  const sftp = rendered({ kind: "partner-never-arrived", channel: "sftp" });
  expect(sftp).toContain("--peer-timeout");
  expect(sftp).not.toContain("peer_id");
});

test("a no-show after an ignored partner hello names its age and the window", () => {
  const [, , , , ignored, both] = SAMPLES["partner-never-arrived"];
  const remedy =
    "Check that you and your partner use the same folder and that it is " +
    "syncing: you may use one folder while your partner uses two, or the " +
    "reverse. Then run " +
    "again. If the file this run ignored was your partner's current one, " +
    "raise ignore_files_older_than_ms (or --ignore-files-older-than), or " +
    "give both sides the same peer_timeout_ms.";
  expect(rendered(both!, "online-invitation")).not.toContain(
    "ignore_files_older_than_ms (or",
  );
  for (const arrivalWait of [undefined, "exchange"] as const) {
    expect(rendered(ignored!, arrivalWait)).toBe(
      "Your partner did not arrive in the shared folder within 90 seconds; " +
        "at start-up, this run ignored a partner hello file nobody had " +
        "answered for 2 hours, past the limit of 90 seconds.\n" +
        remedy,
    );
    expect(rendered(both!, arrivalWait)).toMatch(
      /^Your partner did not arrive in the shared folder on the SFTP server within 90 seconds, and a file with this side's name appeared in it; at start-up, this run ignored a partner hello file nobody had answered for 2 hours, past the limit of 90 seconds\.\nThe likely cause is that both parties set the same peer_id: .* then run again\. If the file this run ignored was your partner's current one, .* the same peer_timeout_ms\.$/,
    );
  }
  expect(rendered(SAMPLES["partner-never-arrived"][0])).not.toContain(
    "ignore_files_older_than_ms",
  );
});

test("a no-show on an online invitation names --accept-timeout only", () => {
  expect(
    rendered(SAMPLES["partner-never-arrived"][2], "online-invitation"),
  ).toBe(
    "Your partner did not connect within 10 minutes.\n" +
      "Run alcove invite again and have your partner accept the new " +
      "invitation while it waits; --accept-timeout sets how long to wait.",
  );
});

test("an online invitation that ignored an old file says to invite again, not to raise the age", () => {
  const ignored = SAMPLES["partner-never-arrived"][4]!;
  const online = remedyForCause(ignored, {
    arrivalWait: "online-invitation",
  });
  expect(online).toContain("Run alcove invite again");
  expect(online).not.toContain("ignore_files_older_than_ms");
  expect(remedyForCause(ignored, { arrivalWait: "exchange" })).toContain(
    "ignore_files_older_than_ms",
  );
});

test("a no-show on an online invitation says whether it had expired, and names the option that sets the wait", () => {
  const remedyWhere = (
    invitationWaitEnd: InvitationWaitEnd,
    invitationExpired: boolean,
  ): string | undefined => {
    const cause = SAMPLES["partner-never-arrived"][2];
    return failureRemedy(
      markRemedyContext(
        markFailureCause(new Error(failureCauseSentence(cause)), cause),
        {
          arrivalWait: "online-invitation",
          invitationWaitEnd,
          invitationExpired,
        },
      ),
    );
  };
  const again =
    "Run alcove invite again and have your partner accept the new invitation " +
    "while it waits";
  const stoppedFirst =
    "This command stopped waiting before the invitation expires, so your " +
    "partner can no longer accept it.";
  expect(remedyWhere("default-lifetime", true)).toBe(
    `The invitation has expired. ${again}; --accept-timeout sets how long to wait.`,
  );
  expect(remedyWhere("accept-timeout", true)).toBe(
    `The invitation has expired. ${again}; --accept-timeout sets how long to wait.`,
  );
  expect(remedyWhere("expires-in", true)).toBe(
    `The invitation has expired. ${again}; --expires-in sets how long to wait.`,
  );
  expect(remedyWhere("accept-timeout", false)).toBe(
    `${stoppedFirst} ${again}; --accept-timeout sets how long to wait.`,
  );
  expect(remedyWhere("longest-wait", false)).toBe(`${stoppedFirst} ${again}.`);
});

test("a no-show on an acceptance says when to ask for a new invitation", () => {
  const remedyOf = (
    cause: FailureCause,
    acceptingInvitation: boolean,
  ): string | undefined =>
    failureRemedy(
      markRemedyContext(
        markFailureCause(new Error(failureCauseSentence(cause)), cause),
        { arrivalWait: "exchange", acceptingInvitation },
      ),
    );
  for (const cause of SAMPLES["partner-never-arrived"]) {
    const page =
      cause.channel === "filedrop"
        ? ""
        : ", or they no longer have their invitation page";
    expect(remedyOf(cause, true)).toBe(
      `${remedyOf(cause, false)} If their 'alcove invite' was waiting for ` +
        `you and has stopped${page}, ask them for a new invitation.`,
    );
  }
});

test("a missing shared folder names the path and the errno", () => {
  expect(rendered(SAMPLES["folder-missing"][0])).toBe(
    "The folder /data/drop does not exist (ENOENT).\n" +
      "Create or mount the folder, or correct its path, then run again.",
  );
  expect(rendered(SAMPLES["folder-missing"][1])).toBe(
    "The path /data/drop does not name a folder (ENOTDIR).\n" +
      "Correct the path so it names a folder, then run again.",
  );
});

test("a missing shared folder's remedy names what named the folder", () => {
  const sourced = (cause: FailureCause, source: string): string =>
    renderFailureForOperator(
      markFolderSource(
        markFailureCause(new Error(failureCauseSentence(cause)), cause),
        source,
      ),
    );
  expect(sourced(SAMPLES["folder-missing"][0], "connection.path")).toBe(
    "The folder /data/drop does not exist (ENOENT).\n" +
      "Create or mount the folder, or correct connection.path, then run again.",
  );
  expect(
    sourced(SAMPLES["folder-missing"][1], "connection.outbound_path"),
  ).toBe(
    "The path /data/drop does not name a folder (ENOTDIR).\n" +
      "Correct connection.outbound_path so it names a folder, then run again.",
  );
  expect(sourced(SAMPLES["folder-missing"][0], FILE_URL_SOURCE)).toBe(
    "The folder /data/drop does not exist (ENOENT).\n" +
      "Create or mount the folder, or correct the file:// URL, then run again.",
  );
});

test("a relay registrar with no connection names its host and port and the outbound access it needs", () => {
  expect(rendered(SAMPLES["relay-registrar-unreachable"][0])).toBe(
    "The relay registrar at relay.example.org port 8443 could not be " +
      "reached (ECONNREFUSED).\n" +
      "This device needs outbound access to relay.example.org on TCP port " +
      "8443: if this network allows only some ports out, have that port " +
      "opened or run from a network that allows it.",
  );
});

test("a relay registrar name that does not resolve points at the configured address and DNS, not the port", () => {
  expect(rendered(SAMPLES["relay-registrar-unreachable"][1])).toBe(
    "The relay registrar's host name relay.example.org did not resolve to " +
      "an address (ENOTFOUND).\n" +
      "Check the registrar address in connection.relay_registrar.url and " +
      "that this device's DNS resolves relay.example.org, then run again.",
  );
});

test.each([
  [
    2,
    "The relay registrar at relay.example.org port 8443 closed the " +
      "connection without answering (ECONNRESET).",
  ],
  [
    3,
    "The relay registrar at relay.example.org port 8443 did not answer " +
      "within 15 seconds.",
  ],
])(
  "a relay registrar that connected and did not answer points at the registrar, not the port (sample %i)",
  (index, sentence) => {
    expect(rendered(SAMPLES["relay-registrar-unreachable"][index])).toBe(
      `${sentence}\n` +
        "The registrar did not complete the " +
        "request: ask whoever runs the relay to check that its registrar is " +
        "running and reachable from this network, then run again.",
    );
  },
);

test("a coordination server that could not be reached names the network, then whoever runs it", () => {
  for (const cause of SAMPLES["coordination-server-connection-failed"])
    expect(remedyForCause(cause)).toBe(
      COORDINATION_SERVER_CONNECTION_FAILED_REMEDY,
    );
  expect(rendered(SAMPLES["coordination-server-connection-failed"][0])).toBe(
    "Could not connect to the coordination server.\n" +
      "Check that this device can reach the coordination server, then run " +
      "the exchange again; if it keeps failing, ask whoever runs that server " +
      "to check it.",
  );
  expect(rendered(SAMPLES["coordination-server-connection-failed"][2])).toMatch(
    /^The coordination server did not accept this side within 30 seconds\.\n/,
  );
});

test("a role another connection holds names the other run and connection.role", () => {
  expect(rendered(SAMPLES["role-taken"][1])).toBe(
    "The coordination server already holds a connection in this side's role " +
      "for this exchange, 30 seconds after this run's previous connection " +
      "attempt ended.\n" +
      "Stop any other run of this exchange on this side, and check that your " +
      "connection.role differs from your partner's, one inviter and one " +
      "acceptor, then run again.",
  );
});

test("a refused API key names connection.server.key", () => {
  expect(rendered(SAMPLES["coordination-key-refused"][0])).toBe(
    "The coordination server refused this side's API key.\n" +
      "Check that connection.server.key is the API key this coordination " +
      "server takes, then run again.",
  );
});

test("an unverified coordination server certificate names NODE_EXTRA_CA_CERTS, and a proxied run names the proxy setting", () => {
  const [failed, skipped] = SAMPLES["coordination-certificate-unverified"];
  expect(rendered(failed!)).toBe(
    "The coordination server's TLS certificate did not verify.\n" +
      "If this network intercepts TLS, set the NODE_EXTRA_CA_CERTS environment " +
      "variable to the path of its certificate authority's file (in a " +
      "container, mount the file read-only and use its path there); otherwise " +
      "ask whoever runs the coordination server to check that its " +
      "certificate is current and issued for connection.server.host, then " +
      "run again.",
  );
  expect(rendered(skipped!)).toBe(
    "The connection to the coordination server failed, and this run's " +
      "connections may go through a proxy, so this run did not check " +
      "whether the server's TLS certificate was the cause.\n" +
      "If the proxy intercepts TLS, set the NODE_EXTRA_CA_CERTS environment " +
      "variable to the path of its certificate authority's file (in a " +
      "container, mount the file read-only and use its path there); otherwise " +
      "check that this computer can reach connection.server.host on " +
      "connection.server.port. To check whether the certificate is the " +
      "cause, run with NODE_USE_ENV_PROXY=0, which connects without the " +
      "proxy.",
  );
});

test("a partner channel that can lose or reorder messages asks the partner to connect with Alcove", () => {
  expect(rendered(SAMPLES["partner-channel-not-reliable"][0])).toBe(
    "Your partner opened a data channel that can lose or reorder messages, " +
      "so this run refused it before anything was sent.\n" +
      "Ask your partner to connect with the Alcove web app or command-line " +
      "application, then run the exchange again.",
  );
});

// The text of each no-direct-connection remedy: which party ran, over which
// invitation, and what its run had of a relay.
const PARTNER_RELAY_SWITCHES =
  '"Use this site\'s relay server" in the web app, or connection.turn on the ' +
  "command line";
const NO_DIRECT_CONNECTION_REMEDIES: Array<{
  run: string;
  reader: RelayStepReader;
  relay: NoDirectConnectionRelay;
  context: RemedyContext;
  remedy: string;
}> = [
  {
    run: "an inviting run of alcove exchange",
    reader: "inviting",
    relay: "none",
    context: { arrivalWait: "exchange", accepting: false },
    remedy:
      "A relay usually gets round this. Ask your partner to turn one " +
      "on: " +
      PARTNER_RELAY_SWITCHES +
      ". Then run 'alcove exchange' again when they try again. If " +
      "they cannot, set connection.turn in your configuration, as " +
      "https://alcoveproject.org/docs/CLI#turn shows, then both of " +
      "you run the exchange again. They need no new invitation.",
  },
  {
    run: "an inviting run of alcove exchange",
    reader: "inviting",
    relay: "left-out",
    context: { arrivalWait: "exchange", accepting: false },
    remedy:
      "A relay usually gets round this. Ask your partner to turn one " +
      "on: " +
      PARTNER_RELAY_SWITCHES +
      ". Then run 'alcove exchange' again when they try again. If " +
      "they cannot, add your relay's host to " +
      "connection.allowed_relays, or remove that setting, then both " +
      "of you run the exchange again. They need no new invitation.",
  },
  {
    run: "an inviting run of alcove exchange",
    reader: "inviting",
    relay: "turn",
    context: { arrivalWait: "exchange", accepting: false },
    remedy:
      "Run 'alcove relay check' to test this side's relay, and " +
      "correct connection.turn if it fails. If it passes, ask your " +
      "partner to use a relay too: " +
      PARTNER_RELAY_SWITCHES +
      ". Then run 'alcove exchange' when they start again; they need " +
      "no new invitation.",
  },
  {
    run: "an inviting run of alcove exchange",
    reader: "inviting",
    relay: "websocket",
    context: { arrivalWait: "exchange", accepting: false },
    remedy:
      "Run 'alcove relay check' to test this side's relay, and " +
      "correct connection.websocket_relay if it fails, or add a TURN " +
      "relay as connection.turn. If it passes, ask your partner to " +
      "use a relay too: " +
      PARTNER_RELAY_SWITCHES +
      ". Then run 'alcove exchange' when they start again; they need " +
      "no new invitation.",
  },
  {
    run: "an accepting run of alcove exchange",
    reader: "accepting",
    relay: "none",
    context: { arrivalWait: "exchange", accepting: true },
    remedy:
      "A relay usually gets round this. Set connection.turn in your " +
      "configuration, as https://alcoveproject.org/docs/CLI#turn " +
      "shows, then run 'alcove exchange' when your partner starts " +
      "again. If they send a new invitation, accept it in the same " +
      "folder instead: your configuration keeps its relay. If you " +
      "cannot use a relay, ask your partner to turn one on: " +
      PARTNER_RELAY_SWITCHES +
      ".",
  },
  {
    run: "an accepting run of alcove exchange",
    reader: "accepting",
    relay: "left-out",
    context: { arrivalWait: "exchange", accepting: true },
    remedy:
      "A relay usually gets round this. Add your relay's host to " +
      "connection.allowed_relays, or remove that setting, then run " +
      "'alcove exchange' when your partner starts again. If they send " +
      "a new invitation, accept it in the same folder instead: your " +
      "configuration keeps its relay. If you cannot use a relay, ask " +
      "your partner to turn one on: " +
      PARTNER_RELAY_SWITCHES +
      ".",
  },
  {
    run: "an accepting run of alcove exchange",
    reader: "accepting",
    relay: "turn",
    context: { arrivalWait: "exchange", accepting: true },
    remedy:
      "Run 'alcove relay check' to test this side's relay, and " +
      "correct connection.turn if it fails. If it passes, ask your " +
      "partner to use a relay too: " +
      PARTNER_RELAY_SWITCHES +
      ". Then run 'alcove exchange' when they start again. If they " +
      "send a new invitation, accept it in the same folder instead: " +
      "your configuration keeps its relay.",
  },
  {
    run: "an accepting run of alcove exchange",
    reader: "accepting",
    relay: "websocket",
    context: { arrivalWait: "exchange", accepting: true },
    remedy:
      "Run 'alcove relay check' to test this side's relay, and " +
      "correct connection.websocket_relay if it fails, or add a TURN " +
      "relay as connection.turn. If it passes, ask your partner to " +
      "use a relay too: " +
      PARTNER_RELAY_SWITCHES +
      ". Then run 'alcove exchange' when they start again. If they " +
      "send a new invitation, accept it in the same folder instead: " +
      "your configuration keeps its relay.",
  },
  {
    run: "an online alcove invite",
    reader: "inviting-with-an-ended-invitation",
    relay: "none",
    context: { arrivalWait: "online-invitation", accepting: false },
    remedy:
      "A relay usually gets round this. This invitation ended with " +
      "this run: run 'alcove invite' again, send your partner the new " +
      "invitation, and ask them to turn on a relay when they accept " +
      "it: " +
      PARTNER_RELAY_SWITCHES +
      ". If they cannot, name a relay of your own with --turn, as " +
      "https://alcoveproject.org/docs/CLI#turn shows.",
  },
  {
    run: "an online alcove invite",
    reader: "inviting-with-an-ended-invitation",
    relay: "left-out",
    context: { arrivalWait: "online-invitation", accepting: false },
    remedy:
      "A relay usually gets round this. This invitation ended with " +
      "this run: run 'alcove invite' again, send your partner the new " +
      "invitation, and ask them to turn on a relay when they accept " +
      "it: " +
      PARTNER_RELAY_SWITCHES +
      ". If they cannot, name a relay of your own with --turn, as " +
      "https://alcoveproject.org/docs/CLI#turn shows.",
  },
  {
    run: "an online alcove invite",
    reader: "inviting-with-an-ended-invitation",
    relay: "turn",
    context: { arrivalWait: "online-invitation", accepting: false },
    remedy:
      "This invitation ended with this run. Check the address of the " +
      "relay --turn names, then run 'alcove invite' again, send your " +
      "partner the new invitation, and ask them to use a relay too " +
      "when they accept it: " +
      PARTNER_RELAY_SWITCHES +
      ".",
  },
  {
    run: "an online alcove invite",
    reader: "inviting-with-an-ended-invitation",
    relay: "websocket",
    context: { arrivalWait: "online-invitation", accepting: false },
    remedy:
      "A relay usually gets round this. This invitation ended with " +
      "this run: run 'alcove invite' again, send your partner the new " +
      "invitation, and ask them to turn on a relay when they accept " +
      "it: " +
      PARTNER_RELAY_SWITCHES +
      ". If they cannot, name a relay of your own with --turn, as " +
      "https://alcoveproject.org/docs/CLI#turn shows.",
  },
];

test.each(NO_DIRECT_CONNECTION_REMEDIES)(
  "no direct connection, $run with relay $relay: the remedy reads as expected and agrees with the partner's",
  ({ reader, relay, context, remedy }) => {
    const step = remedyForCause(
      { kind: "no-direct-connection", relay },
      context,
    );
    expect(step).toBe(remedy);
    expect(step).toMatch(/^[A-Z][\x20-\x7e]*\.$/);
    expect(step?.match(/--[a-z-]+/g) ?? []).toHaveLength(
      context.arrivalWait === "online-invitation" ? 1 : 0,
    );
    expect(relayStepFaults(reader, step ?? "")).toEqual([]);
  },
);

test("an accepting run's failure is told apart from an inviting one's", () => {
  const failure = (accepting: boolean) => {
    const cause = { kind: "no-direct-connection", relay: "none" } as const;
    const err = markFailureCause(
      new ConnectionError("no path", "transport"),
      cause,
    );
    markRemedyContext(err, { arrivalWait: "exchange", accepting });
    return failureRemedy(err);
  };
  expect(failure(true)).toContain("If they send a new invitation");
  expect(failure(false)).toContain("They need no new invitation.");
});

test("a partner who left before the start asks both parties to agree on a time", () => {
  expect(rendered(SAMPLES["partner-left-before-start"][0])).toBe(
    "Your partner left the coordination server before the connection to " +
      "them opened.\n" +
      "Agree on a time with your partner, then both of you run the exchange " +
      "again.",
  );
});

test("a connection that closed mid-run asks both parties to run again", () => {
  expect(rendered(SAMPLES["partner-connection-closed"][0])).toBe(
    "The connection to your partner closed before the exchange finished.\n" +
      "Ask your partner to run the exchange again, then run it again yourself.",
  );
});

test("a TURN key the provider refused names the turn entry's api_token, or its key_id for a 404", () => {
  const [unauthorized, notFound] = SAMPLES["turn-key-refused"];
  expect(rendered(unauthorized!)).toBe(
    "Cloudflare refused the TURN key id or its API token: it answered HTTP " +
      "401.\n" +
      "Check that the turn entry's api_token, or the file it names, holds the " +
      "API token of the TURN key its key_id names, then run the exchange " +
      "again.",
  );
  expect(rendered(notFound!)).toBe(
    "Cloudflare refused the TURN key id or its API token: it answered HTTP " +
      "404.\n" +
      "Check that the turn entry's key_id names a TURN key in your Cloudflare " +
      "account, then run the exchange again.",
  );
});

test("a TURN credential the provider did not issue names the network, or a later run", () => {
  const [refused, unanswered] = SAMPLES["turn-credential-not-minted"];
  expect(rendered(refused!)).toBe(
    "Cloudflare did not issue a TURN credential for this run: it answered " +
      "HTTP 503.\n" +
      "Run the exchange again later.",
  );
  expect(rendered(unanswered!)).toBe(
    "Cloudflare did not issue a TURN credential for this run: it did not " +
      "answer within 15 seconds.\n" +
      "Check that this device can reach Cloudflare over HTTPS, then run " +
      "the exchange again.",
  );
});

test("a relay key the registrar does not hold names the enroll command, or a retry where one can confirm it", () => {
  const [otherKey, requestRefused, keyNotKept, notConfirmed, afterRun] =
    SAMPLES["relay-key-not-registered"];
  expect(rendered(otherKey!)).toBe(
    "The relay registrar does not hold the key that signed this exchange's " +
      "relay key registration.\n" +
      "Until the registrar holds this exchange's current key, the relay " +
      `refuses this party's runs; ${RELAY_REENROLLMENT_STEP}.`,
  );
  expect(remedyForCause(keyNotKept!)).toBe(remedyForCause(otherKey!));
  expect(remedyForCause(requestRefused!)).toBe(
    "Check connection.relay_registrar in the configuration; once it is " +
      `corrected, ${RELAY_REENROLLMENT_STEP}.`,
  );
  expect(remedyForCause(notConfirmed!)).toBe(
    "Run the exchange again once the registrar answers.",
  );
  expect(remedyForCause(afterRun!)).toBe(
    "The next run retries the registration before it dials; if the " +
      `registrar then refuses it, ${RELAY_REENROLLMENT_STEP}.`,
  );
});

test("a relay refusing this side's key names the enroll command, and after a cut rotation no step that replaces the key", () => {
  const [notEnrolled, otherKey, afterRotation] = SAMPLES["relay-key-refused"];
  expect(rendered(notEnrolled!)).toBe(
    "The WebSocket relay holds no key for this exchange.\n" +
      "Enroll the exchange at the relay's registrar with 'alcove relay " +
      "enroll', then run the exchange again.",
  );
  expect(remedyForCause(otherKey!)).toContain("--replace-relay-key");
  expect(remedyForCause(afterRotation!)).not.toMatch(/replace|enroll/);
  expect(remedyForCause(afterRotation!)).toContain(
    "ask your partner for a new invitation",
  );
});

test("a refused key at a relay the partner's invitation named asks for the partner's step", () => {
  const [, , afterRotation, notEnrolled, otherKey, invitedAfterRotation] =
    SAMPLES["relay-key-refused"];
  expect(remedyForCause(notEnrolled!)).toContain(
    "Ask your partner to enroll the exchange at its registrar",
  );
  expect(remedyForCause(otherKey!)).toContain(
    "Ask your partner to have the key it holds for this exchange replaced",
  );
  for (const cause of [notEnrolled!, otherKey!])
    expect(remedyForCause(cause)).not.toContain("alcove relay enroll");
  expect(remedyForCause(invitedAfterRotation!)).toBe(
    remedyForCause(afterRotation!),
  );
});

test("an expired proof names this device's clock only before the relay's clock was used", () => {
  const [first, used, unusable] = SAMPLES["relay-proof-expired"];
  expect(rendered(first!)).toBe(
    "The WebSocket relay refused this side's proof as expired, so this " +
      "device's clock and the relay's differ.\n" +
      "Correct this device's clock, then run the exchange again.",
  );
  for (const cause of [used!, unusable!])
    expect(remedyForCause(cause)).toBe(
      "Run the exchange again; if it fails the same way, ask whoever runs " +
        "the relay to check it.",
    );
});

test("a relay connection that could not be made or took no message names where the relay's address came from", () => {
  const byFailure = (failure: string, relaySource?: RelaySource) => ({
    ...SAMPLES["relay-connection-failed"].find(
      (cause) => cause.failure === failure,
    )!,
    ...(relaySource !== undefined && { relaySource }),
  });
  expect(rendered(byFailure("no-connection", "own"))).toBe(
    "Could not connect to the WebSocket relay.\n" +
      "Check that this device can reach the relay and that " +
      "connection.websocket_relay names its address and path, then run the " +
      "exchange again.",
  );
  expect(remedyForCause(byFailure("no-connection", "invitation"))).toBe(
    "Check that this device can reach the WebSocket relay, then run the " +
      "exchange again; if it keeps failing, ask your partner to check the " +
      "relay.",
  );
  expect(remedyForCause(byFailure("no-connection"))).toBe(
    "Check that this device can reach the WebSocket relay, then run the " +
      "exchange again; if it keeps failing, ask whoever runs that relay to " +
      "check it.",
  );
  for (const failure of ["refused-message", "unexpected-message"]) {
    expect(remedyForCause(byFailure(failure, "own"))).toBe(
      "Check that connection.websocket_relay names an Alcove WebSocket " +
        "relay, then run the exchange again.",
    );
    expect(remedyForCause(byFailure(failure, "invitation"))).toBe(
      "The relay came from your partner's invitation " +
        "(connection.invitation_relay). Ask them to check it or to send a " +
        "new invitation.",
    );
    expect(remedyForCause(byFailure(failure))).toBe(
      "Run the exchange again; if it fails the same way, ask whoever runs " +
        "the relay to check it.",
    );
  }
  expect(rendered(byFailure("lost"))).toMatch(
    /^The connection to the WebSocket relay was lost \(close code 1006\)\.\n/,
  );
});

test("an unpinned SFTP host key names the probe and pin steps, and only the run's own trust when nothing is saved", () => {
  const cause = { kind: "sftp-host-key-not-pinned" } as const;
  const saved = remedyForCause(cause, { arrivalWait: "exchange" });
  const runOnly = remedyForCause(cause, {
    arrivalWait: "exchange",
    hostKeyTrustForRunOnly: true,
  });
  for (const remedy of [saved, runOnly])
    expect(remedy).toContain("alcove doctor host-key sftp://HOST[:PORT]");
  expect(saved).toContain("connection.server.host_key_fingerprint");
  expect(saved).toContain("review and pin the presented key");
  expect(runOnly).toContain("for this run only");
  expect(runOnly).not.toContain("configuration");
  const refusal = markFailureCause(
    new Error(failureCauseSentence(cause)),
    cause,
  );
  expect(failureRemedy(refusal)).toBe(saved);
  expect(failureRemedy(markHostKeyTrustForRunOnly(refusal))).toBe(runOnly);
});

test("a partner that pinned another key is answered with the command for the key the run signed with", () => {
  const cause = {
    kind: "partner-refused-certificate",
    certificate: "divergent",
  } as const;
  const keyFile = "/no/such/folder/a key.json";
  const refusal = markSigningKey(
    markFailureCause(
      new PeerAbortError(undefined, undefined, "refused"),
      cause,
    ),
    signingKeyArgument(keyFile),
  );
  expect(failureRemedy(refusal)).toBe(
    "If your partner pinned another of your signing keys, set " +
      "signing.identity_file to it and run again. If you changed signing " +
      "keys, their run stopped too and shows them your new fingerprint: " +
      "check it with them (the command below prints it), ask them to trust it " +
      "on their side, then run again.\n" +
      `  alcove signing fingerprint --identity-file=${pathAsShellWord(keyFile)}`,
  );
});

test("a refused SFTP sign-in names what to change, and that a retry alone does not help", () => {
  const steps = SAMPLES["sftp-sign-in-refused"].map((cause) =>
    remedyForCause(cause),
  );
  expect(steps).toEqual([
    expect.stringContaining("Correct the username or password this run"),
    expect.stringContaining("Correct the username or private key this run"),
    expect.stringContaining("Correct the username or the credentials this run"),
    expect.stringContaining("Set the password or private key"),
  ]);
  for (const step of steps.slice(0, 3))
    expect(step).toContain("Running again unchanged is refused the same way.");
});

test("a sign-in the server did not finish is checked before a rerun, and never called refused", () => {
  const steps = SAMPLES["sftp-sign-in-unfinished"].map((cause) =>
    remedyForCause(cause),
  );
  expect(steps).toEqual([
    expect.stringMatching(/^Check the username and password .*run again, and/),
    expect.stringMatching(
      /^Check the username and private key .*with a longer --connection-timeout/,
    ),
    expect.stringContaining("Set the password or private key"),
  ]);
  for (const step of steps.slice(0, 2)) {
    expect(step).toContain("before you run again");
    expect(step).toContain("lock the account");
    expect(step).not.toContain("is refused the same way");
  }
});

test("an unreached SFTP server's step follows how it failed", () => {
  expect(
    SAMPLES["sftp-server-unreachable"].map((cause) => remedyForCause(cause)),
  ).toEqual([
    expect.stringContaining("Check the server's host and port"),
    expect.stringContaining("connection.server.host"),
    expect.stringContaining("raise --connection-timeout"),
  ]);
});

const SFTP_SETTING_CAUSES = [
  ...SAMPLES["sftp-server-unreachable"],
  ...SAMPLES["sftp-sign-in-refused"],
  ...SAMPLES["sftp-sign-in-unfinished"],
  ...SAMPLES["sftp-host-key-not-pinned"],
  ...SAMPLES["sftp-host-key-not-read"],
  ...SAMPLES["sftp-host-key-changed"],
  ...SAMPLES["sftp-folder-missing"],
];

// What a run with no configuration cannot follow: a key of the file.
const CONFIGURATION_KEY = /connection\.[a-z_]/;

/** The remedy of a run that failed on `cause` and took its SFTP settings from
 * `sftpSettings`. */
const sftpStep = (
  cause: FailureCause,
  sftpSettings?: RemedyContext["sftpSettings"],
  keptHostKeyPin?: RemedyContext["keptHostKeyPin"],
): string =>
  failureRemedy(
    markRemedyContext(
      markFailureCause(new Error(failureCauseSentence(cause)), cause),
      { sftpSettings, keptHostKeyPin },
    ),
  ) ?? "";

test.each(SFTP_SETTING_CAUSES.map((cause) => [JSON.stringify(cause), cause]))(
  "an SFTP step for %s names the configuration only to a run that has one",
  (_, cause) => {
    const configured = sftpStep(cause as FailureCause);
    expect(configured).toBe(remedyForCause(cause as FailureCause));
    expect(configured).toMatch(CONFIGURATION_KEY);
    const onCommandLine = sftpStep(cause as FailureCause, "command-line");
    expect(onCommandLine).not.toMatch(CONFIGURATION_KEY);
    expect(onCommandLine).toMatch(/server address|--server-|--connection-/);
  },
);

const CHANGED_HOST_KEY = SAMPLES["sftp-host-key-changed"][0];

test("an acceptance keeping a configuration answers a changed host key for where its pin came from", () => {
  expect(sftpStep(CHANGED_HOST_KEY, "command-line", "from-configuration")).toBe(
    sftpStep(CHANGED_HOST_KEY),
  );
  const replaced = sftpStep(
    CHANGED_HOST_KEY,
    "command-line",
    "replaced-by-option",
  );
  expect(replaced).toContain("--server-host-key-fingerprint");
  expect(replaced).not.toContain("leave that option out");
});

test("a changed host key on a run given --server-host-key-fingerprint asks for the new one there", () => {
  const given = exchangeStep(CHANGED_HOST_KEY, [
    "--server-host-key-fingerprint",
  ]);
  expect(given).toContain("--server-host-key-fingerprint");
  expect(given).not.toContain("connection.server.host_key_fingerprint");
  const without = exchangeStep(CHANGED_HOST_KEY, ["--server-password"]);
  expect(without).toBe(sftpStep(CHANGED_HOST_KEY));
  expect(without).toContain("connection.server.host_key_fingerprint");
});

test.each([
  ["a quick exchange", quickExchangeOptions],
  ["alcove invite", inviteOptions],
  ["alcove accept", acceptOptions],
])(
  "every option a command-line SFTP step names is one %s takes",
  (_, builder) => {
    const parser = builder(yargs([]));
    const taken = Object.keys(
      (
        parser as unknown as { getOptions(): { key: Record<string, unknown> } }
      ).getOptions().key,
    );
    const named = SFTP_SETTING_CAUSES.flatMap((cause) =>
      [
        sftpStep(cause, "command-line"),
        sftpStep(cause, "command-line", "replaced-by-option"),
      ].flatMap((step) =>
        // `add -it` is docker's own option.
        [...step.matchAll(/--([a-z-]+)/g)].map(([, option]) => option),
      ),
    );
    expect(new Set(named)).toEqual(
      new Set([
        "connection-timeout",
        "server-port",
        "server-username",
        "server-password",
        "server-private-key",
        "server-host-key-fingerprint",
        "outbound-path",
      ]),
    );
    for (const option of named) expect(taken).toContain(option);
  },
);

/** The remedy of an `alcove exchange` that failed on `cause`, given `options`
 * over its configuration. */
const exchangeStep = (cause: FailureCause, options: string[]): string =>
  failureRemedy(
    markRemedyContext(
      markFailureCause(new Error(failureCauseSentence(cause)), cause),
      { sftpSettings: "configuration", settingOptions: new Set(options) },
    ),
  ) ?? "";

test.each<[string, FailureCause, string[], string]>([
  [
    "a refused password",
    { kind: "sftp-sign-in-refused", credential: "password", username: "u" },
    ["--server-password"],
    "(connection.server.username and --server-password)",
  ],
  [
    "a refused username",
    { kind: "sftp-sign-in-refused", credential: "key", username: "u" },
    ["--server-username"],
    "(--server-username and connection.server.private_key)",
  ],
  [
    "a refused password and key",
    {
      kind: "sftp-sign-in-refused",
      credential: "password-and-key",
      username: "u",
    },
    ["--server-username", "--server-password", "--server-private-key"],
    "(--server-username, --server-password and --server-private-key)",
  ],
  [
    "a sign-in the server did not finish",
    { kind: "sftp-sign-in-unfinished", credential: "password", username: "u" },
    ["--server-password"],
    "(connection.server.username and --server-password)",
  ],
  [
    "a port that takes no connection",
    SAMPLES["sftp-server-unreachable"][0],
    ["--server-port"],
    "the server's host (connection.server.host) and port (--server-port)",
  ],
  [
    "a folder not there",
    SAMPLES["sftp-folder-missing"][0],
    ["--outbound-path"],
    "under connection.server (or in --outbound-path)",
  ],
  [
    "a differing retain-files",
    {
      kind: "file-handling-mismatch",
      setting: "retain-files",
      thisSideOn: true,
    },
    ["--retain-files"],
    "Run again with --retain-files or --no-retain-files, whichever matches your partner's setting.",
  ],
  [
    "a differing lockless-rendezvous",
    {
      kind: "file-handling-mismatch",
      setting: "lockless-rendezvous",
      thisSideOn: false,
    },
    ["--lockless-rendezvous"],
    "Run again with --lockless-rendezvous or --no-lockless-rendezvous,",
  ],
])(
  "alcove exchange's step for %s names the option the setting came from, and the configuration's key without one",
  (_, cause, options, named) => {
    expect(exchangeStep(cause, options)).toContain(named);
    // An option that gave another setting changes nothing.
    for (const others of [[], ["--connection-timeout"]])
      expect(exchangeStep(cause, others)).toBe(remedyForCause(cause));
    const parser = exchangeOptions(yargs([])) as unknown as {
      getOptions(): { key: Record<string, unknown> };
    };
    const taken = Object.keys(parser.getOptions().key);
    for (const option of options) expect(taken).toContain(option.slice(2));
  },
);

test("the host-key probe's step for an unreached server names its own address and timeout", () => {
  const steps = SAMPLES["sftp-server-unreachable"].map((cause) =>
    sftpStep(cause, "host-key-probe"),
  );
  for (const step of steps) {
    expect(step).not.toMatch(CONFIGURATION_KEY);
    expect(step).toContain("server address");
    expect(step).not.toContain("--server-port");
  }
  expect(steps.at(-1)).toContain("raise --connect-timeout");
  expect(steps.join()).not.toContain("--connection-timeout");
});

test("an SFTP server refusing connections takes the remedy every app states", () => {
  expect(remedyForCause({ kind: "sftp-connections-refused" })).toBe(
    SFTP_CONNECTIONS_REFUSED_REMEDY,
  );
});

test("an SFTP server that keeps ending sessions takes the remedy every app states, which names no setting", () => {
  const remedy = remedyForCause({ kind: "sftp-sessions-cut-off" });
  expect(remedy).toBe(SFTP_SESSIONS_CUT_OFF_REMEDY);
  expect(remedy).not.toMatch(/connection.per.poll|max.reconnect/i);
});

test("an SFTP host key that was not trusted, or a lock file the server could not create, takes the remedy every app states", () => {
  expect(remedyForCause({ kind: "sftp-host-key-not-trusted" })).toBe(
    SFTP_HOST_KEY_NOT_TRUSTED_REMEDY,
  );
  expect(remedyForCause({ kind: "sftp-lock-file-not-created" })).toBe(
    SFTP_LOCK_FILE_NOT_CREATED_REMEDY,
  );
});

test("a host key the probe could not read names the single dial and the connect timeout", () => {
  const remedy = remedyForCause({ kind: "sftp-host-key-not-read" });
  expect(remedy).toContain("the probe dials once and is not re-dialed");
  expect(remedy).toContain("--connection-timeout");
});

test("a server that is not an SSH server names the allowlist when it sent nothing, and the host and port with the read bound otherwise", () => {
  expect(
    remedyForCause({
      kind: "sftp-server-not-ssh",
      answer: "closed-unanswered",
    }),
  ).toContain("source-IP allowlist");
  const nonSsh = remedyForCause({
    kind: "sftp-server-not-ssh",
    answer: "non-ssh",
    shape: "tls-alert",
  });
  expect(nonSsh).toContain("host and port name the SFTP service");
  expect(nonSsh).toContain(String(PEER_ANSWER_READ_MAX_BYTES));
});

test("an unsupported key exchange names the missing primitive", () => {
  expect(
    remedyForCause({
      kind: "sftp-key-exchange-unsupported",
      missing: ["X25519"],
    }),
  ).toContain("a computer that provides X25519.");
});

test("an exchange file that is not a regular file asks to remove it", () => {
  expect(
    remedyForCause({ kind: "exchange-file-not-regular", path: "/x/y.json" }),
  ).toBe("Remove it from the exchange folder, then run again.");
});

test("a file-handling mismatch names the configuration key that differs", () => {
  expect(
    remedyForCause({
      kind: "file-handling-mismatch",
      setting: "retain-files",
      thisSideOn: true,
    }),
  ).toContain("retain_files");
  expect(
    remedyForCause({
      kind: "file-handling-mismatch",
      setting: "lockless-rendezvous",
      thisSideOn: false,
    }),
  ).toContain("lockless_rendezvous");
});

describe("a side that keeps the files and one that deletes them", () => {
  const mismatch = (
    thisSideOn: boolean,
    facts: { separateFolders?: true },
    context: Parameters<typeof markRemedyContext>[1] = {},
  ): string | undefined => {
    const cause = {
      kind: "file-handling-mismatch",
      setting: "retain-files",
      thisSideOn,
      ...facts,
    } as const;
    const err = markFailureCause(new Error(failureCauseSentence(cause)), cause);
    markRemedyContext(err, context);
    return nextStepBeneathFailure(err);
  };

  test("name one folder against two, and every key the change of folders takes", () => {
    expect(mismatch(true, { separateFolders: true })).toBe(
      "Your partner may use one folder while you use two. Ask them to use " +
        "two as well, or change alcove.yaml: set path in place of " +
        "inbound_path and outbound_path, and remove retain_files and " +
        "lockless_rendezvous. Then run again.",
    );
    expect(mismatch(false, {})).toBe(
      "Your partner may use two folders while you use one. Ask them to " +
        "change back to one and not keep the files, or change alcove.yaml: " +
        "set retain_files, lockless_rendezvous, and timestamp_in_filename to " +
        "true and, if they use two, set inbound_path and outbound_path in " +
        "place of path. Then run again.",
    );
  });

  test("leave out --outbound-path where that option made the two folders", () => {
    const settingOptions = new Set(["--outbound-path"]);
    expect(mismatch(true, { separateFolders: true }, { settingOptions })).toBe(
      "Your partner may use one folder while you use two. Ask them to use " +
        "two as well, or leave out --outbound-path and " +
        "change alcove.yaml: remove retain_files and lockless_rendezvous, and " +
        "if it names inbound_path and outbound_path, set path in their place. Then run again.",
    );
  });

  test("name the options on a run that took the setting from one", () => {
    const settingOptions = FILE_HANDLING_OPTIONS;
    expect(mismatch(true, { separateFolders: true }, { settingOptions })).toBe(
      "Your partner may use one folder while you use two. Ask them to use " +
        "two as well, or run again with one folder and --no-retain-files.",
    );
    expect(mismatch(false, {}, { settingOptions })).toBe(
      "Your partner may use two folders while you use one. Ask them to " +
        "change back to one and not keep the files, or run again with " +
        "--retain-files and, if they use two, --outbound-path naming the " +
        "folder you write to.",
    );
  });

  test("name no second folder where this side keeps them in one", () => {
    expect(mismatch(true, {})).toBe(
      "Ask your partner to keep the exchange files too, or remove " +
        "retain_files from alcove.yaml, and lockless_rendezvous with it " +
        "unless your partner sets that. Then run again.",
    );
    expect(mismatch(true, {}, { settingOptions: FILE_HANDLING_OPTIONS })).toBe(
      "Run again with --retain-files or --no-retain-files, whichever matches " +
        "your partner's setting.",
    );
  });
});

test("a results file not written says not to run again, which folder to fix, and what its results take", () => {
  expect(rendered(SAMPLES["result-file-not-written"][0])).toBe(
    "The results file could not be written in the folder /work/results.\n" +
      "The linkage completed and your partner has their part, so do not run " +
      "this exchange again: a second run would send your data for an exchange " +
      "that already happened. Make /work/results a folder this run's account can write " +
      "to, with free disk space, before your next exchange. This run's " +
      "results were not kept. If you need them, agree on a new exchange with " +
      "your partner, which sends your data again.",
  );
});

test("an undelivered result says the exchange completed and how to receive it", () => {
  expect(
    remedyForCause({
      kind: "result-not-delivered",
      failure: "stalled",
      timedOutMs: 60_000,
    }),
  ).toBe(
    "The exchange itself completed, so re-running conducts a second one: " +
      "fix the receiving command to keep reading, and write the result to a " +
      "path instead of a pipe if it cannot.",
  );
  expect(
    remedyForCause({ kind: "result-not-delivered", failure: "write-failed" }),
  ).toBe(
    "The exchange itself completed, so re-running conducts a second one: " +
      "fix the receiving command to read the result to its end, and write " +
      "the result to a path instead of a pipe if it cannot.",
  );
});

test("a terms change written as a proposal names the command that applies it beneath the sentence", () => {
  const command = "alcove terms apply --config-file b.yaml @b.proposed-terms";
  for (const reason of ["unattended", "not-continuable"] as const) {
    const cause = { kind: "terms-change-not-taken", reason } as const;
    expect(remedyForCause(cause)).toBe(
      `${CONFIGURED_TERMS_PLAN} To apply theirs, review and apply them with ` +
        "alcove terms apply.",
    );
    const err = markTermsApplyCommand(
      markFailureCause(
        new OperatorConfigError(failureCauseSentence(cause)),
        cause,
      ),
      command,
    );
    expect(renderFailureForOperator(err)).toBe(
      `${failureCauseSentence(cause)}\n` +
        `${CONFIGURED_TERMS_PLAN} To apply theirs, review and apply them:\n` +
        `  ${command}`,
    );
  }
});

test("a terms change this run did not take states the step for each reason", () => {
  expect(
    remedyForCause({
      kind: "terms-change-not-taken",
      reason: "would-not-load",
      invalidTerm: "linkage_terms.payload",
    }),
  ).toBe(CONFIGURED_TERMS_PLAN);
  expect(
    remedyForCause({ kind: "terms-change-not-taken", reason: "declined" }),
  ).toBe(
    `${CONFIGURED_TERMS_PLAN} To apply theirs, run the exchange again and ` +
      "answer yes.",
  );
});

test("declined payload columns advise running again only where a configuration is kept or none is needed", () => {
  for (const configuration of ["none", "not-recorded"] as const)
    expect(
      remedyForCause({ kind: "payload-columns-declined", configuration }),
    ).toBe(
      "Run the exchange again to be asked again, or ask your partner about " +
        "the columns.",
    );
  expect(
    remedyForCause({
      kind: "payload-columns-declined",
      configuration: "not-written",
    }),
  ).toBe("Ask your partner about the columns.");
});

test("payload columns not recorded name the file to make writable or the key to set", () => {
  expect(remedyForCause({ kind: "payload-columns-not-recorded" })).toBe(
    "Make the configuration file writable and run again, or list the " +
      "columns you expect under linkage_terms.payload.receive yourself.",
  );
});

test("declined payload columns on an online setup state their remedy above the step for the saved key file", () => {
  const cause = {
    kind: "payload-columns-declined",
    configuration: "not-written",
  } as const;
  const err = markKeyFileSavedConfigNotWritten(
    markStatesItsOwnNextStep(
      markFailureCause(
        new OperatorConfigError(failureCauseSentence(cause)),
        cause,
      ),
    ),
    {
      keyPath: "/k/.alcove.key",
      configPath: "/k/alcove.yaml",
      state: "configuration-not-written",
      writeFailed: false,
    },
  );
  expect(nextStepBeneathFailure(err)).toBe(
    "Ask your partner about the columns.\n" +
      keyFileSavedConfigNotWrittenRemedy(
        {
          keyPath: "/k/.alcove.key",
          configPath: "/k/alcove.yaml",
          state: "configuration-not-written",
          writeFailed: false,
        },
        { kind: "failed", errorStatesItsStep: true },
      ),
  );
});

test("the remedy follows the cause through a wrap", () => {
  const cause = SAMPLES["folder-missing"][0];
  const inner = markFailureCause(new Error(failureCauseSentence(cause)), cause);
  const outer = new Error("failed during synchronization", { cause: inner });
  markFolderSource(inner, "connection.inbound_path");
  expect(renderFailureForOperator(outer).split("\n").at(-1)).toBe(
    "Create or mount the folder, or correct connection.inbound_path, then " +
      "run again.",
  );
});

test("the commands to copy follow the message whole, one per line, past the message's budget", () => {
  const command = `alcove signing fingerprint --identity-file '${"d".repeat(1500)}'`;
  const err = withCommandsToCopy(
    new UsageError(`refused: ${"x".repeat(2000)}`),
    [command, "alcove exchange"],
  );
  const rendered = renderFailureForOperator(err);
  expect(rendered.split("\n").slice(1)).toEqual([
    `  ${command}`,
    "  alcove exchange",
  ]);
  expect(buildErrorEvent(err, "prepare").nextStep).toBe(
    `  ${command}\n  alcove exchange`,
  );
});

test("an error with no catalog cause gets no remedy line", () => {
  expect(renderFailureForOperator(new Error("something else"))).toBe(
    "something else",
  );
});

test("a tagged cause of a kind with no row gets no remedy rather than a throw", () => {
  const unknown = { kind: "partner-went-away" } as unknown as FailureCause;
  const err = markFailureCause(new Error("the partner went away"), unknown);
  expect(failureRemedy(err)).toBeUndefined();
  expect(renderFailureForOperator(err)).toBe("the partner went away");
});

const EXCHANGE_WAIT_REMEDY =
  "Check that your partner has started their side, then run again; " +
  "--peer-timeout sets how long to wait.";
const INVITATION_WAIT_REMEDY =
  "Run alcove invite again and have your partner accept the new " +
  "invitation while it waits; --accept-timeout sets how long to wait.";

test("an error whose remedy does not read the arrival wait is not marked", () => {
  // A mark on the inner error would reach the outer one through the cause
  // chain, so the outer remedy shows whether the inner one was marked.
  const cause = SAMPLES["partner-never-arrived"][2];
  for (const inner of [
    new Error("something else"),
    markFailureCause(new Error("missing"), SAMPLES["folder-missing"][0]),
  ]) {
    expect(markRemedyContext(inner, { arrivalWait: "online-invitation" })).toBe(
      inner,
    );
    const outer = markFailureCause(
      new Error(failureCauseSentence(cause), { cause: inner }),
      cause,
    );
    expect(failureRemedy(outer)).toBe(EXCHANGE_WAIT_REMEDY);
  }
});

test("a thrown value that is not an object is returned unchanged", () => {
  for (const thrown of ["a string", undefined, null])
    expect(markRemedyContext(thrown, { arrivalWait: "exchange" })).toBe(thrown);
});

test("the arrival wait follows the error through a wrap", () => {
  const cause = SAMPLES["partner-never-arrived"][2];
  const inner = markRemedyContext(
    markFailureCause(new Error(failureCauseSentence(cause)), cause),
    { arrivalWait: "online-invitation" },
  );
  const outer = new Error("the invitation was not accepted", { cause: inner });
  expect(failureRemedy(outer)).toBe(INVITATION_WAIT_REMEDY);
});

test("a frozen error is marked like any other", () => {
  const cause = SAMPLES["partner-never-arrived"][2];
  const err = Object.freeze(
    markFailureCause(new Error(failureCauseSentence(cause)), cause),
  );
  expect(markRemedyContext(err, { arrivalWait: "online-invitation" })).toBe(
    err,
  );
  expect(renderFailureForOperator(err)).toBe(
    "Your partner did not connect within 10 minutes.\n" +
      INVITATION_WAIT_REMEDY,
  );
});

test("the kept-setup step says only what applies to a partner that does not sign, and keeps the full step otherwise", () => {
  const state = {
    keyPath: "/k/.alcove.key",
    configPath: "/k/alcove.yaml",
    state: "configuration-kept",
  } as const;
  const ending = { kind: "failed", errorStatesItsStep: false } as const;
  const plain = keyFileSavedConfigNotWrittenRemedy(state, ending);
  const unsigned = keyFileSavedConfigNotWrittenRemedy(state, ending, {
    partnerUnsigned: true,
  });
  expect(plain).toBe(
    "The key file /k/.alcove.key was saved and the configuration " +
      "/k/alcove.yaml kept before the run stopped. Run 'alcove exchange' " +
      "again. If it stops because your partner's deduplicate differs from " +
      "the one /k/alcove.yaml records, run the 'alcove terms apply' command " +
      "it prints, then 'alcove exchange' again. If it fails to authenticate " +
      "or never meets your partner, ask your partner for a new invitation " +
      "and accept it with 'alcove accept', which replaces /k/.alcove.key in " +
      "place.",
  );
  expect(unsigned).toBe(
    "The key file /k/.alcove.key was saved and the configuration " +
      "/k/alcove.yaml kept before the run stopped. Ask your partner to sign " +
      'receipts, or set signing.mode to "none" in /k/alcove.yaml. Then run ' +
      "'alcove exchange' again. If your partner starts over, accept their " +
      "new invitation with 'alcove accept'.",
  );
});

// The step is appended at the display sink after the error chain is escaped,
// so the paths in it are escaped where it is composed.
test("the step for a key file saved before its configuration escapes both paths", () => {
  const state = {
    keyPath: "/keys/\x1b[31mEVIL\n.alcove.key",
    configPath: "/conf/\x1b[31mEVIL\nalcove.yaml",
    state: "configuration-not-written",
    writeFailed: false,
  } as const;
  for (const ending of [
    { kind: "failed", errorStatesItsStep: false },
    { kind: "interrupted" },
  ] as const) {
    const step = keyFileSavedConfigNotWrittenRemedy(state, ending);
    expect(step).not.toContain("\x1b");
    expect(step).not.toContain("\n");
    expect(step).toContain("/keys/<1b>[31mEVIL<0a>.alcove.key");
  }
});

test("the step for a key file saved where a file appeared at the configuration path is to move it and run again, on every ending a retry can follow", () => {
  const state = {
    keyPath: "/k/.alcove.key",
    configPath: "/k/alcove.yaml",
    state: "configuration-appeared-late",
    retryCannotReconnect: false,
  } as const;
  for (const ending of [
    { kind: "failed", errorStatesItsStep: false },
    { kind: "failed", errorStatesItsStep: true },
    { kind: "interrupted" },
  ] as const) {
    const step = keyFileSavedConfigNotWrittenRemedy(state, ending);
    expect(step.endsWith(` ${configAppearedLateStep("/k/alcove.yaml")}`)).toBe(
      true,
    );
    expect(step).toContain("a file appeared at /k/alcove.yaml");
    expect(step).not.toMatch(/delete/i);
  }
});

test.each([
  { state: "configuration-kept" },
  { state: "configuration-not-written", writeFailed: false },
  { state: "configuration-appeared-late", retryCannotReconnect: false },
] as const)(
  "a changed host key is confirmed before the step for a key file saved before its configuration ($state)",
  (setup) => {
    const state = {
      ...setup,
      keyPath: "/k/.alcove.key",
      configPath: "/k/alcove.yaml",
    };
    const err = markKeyFileSavedConfigNotWritten(
      markFailureCause(new Error("refused key"), CHANGED_HOST_KEY),
      state,
    );
    expect(renderFailureForOperator(err)).toBe(
      `refused key\n${remedyForCause(CHANGED_HOST_KEY)}\n` +
        keyFileSavedConfigNotWrittenRemedy(state, {
          kind: "failed",
          errorStatesItsStep: false,
        }),
    );
  },
);

test("the step for a key file saved before its configuration takes a catalog remedy's place beneath the error", () => {
  const cause = SAMPLES["folder-missing"][0];
  const err = markKeyFileSavedConfigNotWritten(
    markFailureCause(new Error(failureCauseSentence(cause)), cause),
    {
      keyPath: "/k/.alcove.key",
      configPath: "/k/alcove.yaml",
      state: "configuration-not-written",
      writeFailed: false,
    },
  );
  const rendered = renderFailureForOperator(err);
  expect(rendered).not.toContain(failureRemedy(err) ?? "no catalog remedy");
  expect(
    rendered.endsWith(
      "Delete /k/.alcove.key before you start again. Ask your partner for a " +
        "new invitation, or create one with 'alcove invite' and have your " +
        "partner accept it.",
    ),
  ).toBe(true);
});

const VAULT_SECRET =
  "the Vault secret secret/alcove/agency-b at https://vault.example.org:8200";

test("the step for a rotated key saved in Vault names the secret, not a key file", () => {
  const step = keyFileSavedConfigNotWrittenRemedy(
    {
      keyPath: VAULT_SECRET,
      keyStoreKind: "vault",
      configPath: "/k/alcove.yaml",
      state: "configuration-kept",
    },
    { kind: "interrupted" },
  );
  expect(step).toContain(`The rotated key was saved in ${VAULT_SECRET}`);
  expect(step).not.toContain("key file");
});

// The run wrote no configuration, so `alcove exchange` has none to run from:
// the step is the setup command again, which writes one.
test("the step for a key left in a Vault secret, with no configuration on disk, names another secret or a delete in Vault, then the setup commands with the Vault flags", () => {
  const step = keyFileSavedConfigNotWrittenRemedy(
    {
      keyPath: VAULT_SECRET,
      keyStoreKind: "vault",
      configPath: "/k/alcove.yaml",
      state: "configuration-not-written",
      writeFailed: false,
    },
    { kind: "failed", errorStatesItsStep: false },
  );
  expect(step).toContain(
    "Before you start again, change --vault-path to a secret that holds no " +
      "key and that your Vault policy covers, or have this secret's current " +
      "version deleted in Vault. " +
      newSetupRemedy("vault"),
  );
  expect(step).toContain("'alcove accept' and the same Vault flags");
  expect(
    step.endsWith(
      newSetupRemedy("vault") +
        " If you change --vault-path, give the new one there too.",
    ),
  ).toBe(true);
  expect(step).not.toContain("alcove exchange");
});

test("the step for a key left in a Vault secret, where a file appeared at the configuration path and a retry cannot reconnect, names another secret or a delete in Vault", () => {
  const step = keyFileSavedConfigNotWrittenRemedy(
    {
      keyPath: VAULT_SECRET,
      keyStoreKind: "vault",
      configPath: "/k/alcove.yaml",
      state: "configuration-appeared-late",
      retryCannotReconnect: true,
    },
    { kind: "failed", errorStatesItsStep: true },
  );
  expect(
    step.endsWith(
      " Before you start again, move the file at /k/alcove.yaml elsewhere, " +
        "and change --vault-path to a secret that holds no key and that " +
        "your Vault policy covers, or have this secret's current version " +
        "deleted in Vault.",
    ),
  ).toBe(true);
});

const RETRY_ENDING = { kind: "failed", errorStatesItsStep: false } as const;

/** The line a failed online setup in `onlineSetup` logs. */
const setupLine = (
  onlineSetup: OnlineSetupState,
  keyStoreKind: KeyStoreKind = "file",
) =>
  keyFileStateStep(
    { standing: "both-stored", onlineSetup, keyStoreKind },
    RETRY_ENDING,
  );

test("the line for an online setup with its key in Vault and its configuration in place names the secret", () => {
  expect(
    setupLine(
      {
        state: "configuration-in-place",
        keyPath: VAULT_SECRET,
        keyStoreKind: "vault",
        configPath: "/k/alcove.yaml",
      },
      "vault",
    ),
  ).toBe(
    `the configuration at /k/alcove.yaml and the rotated key in ` +
      `${VAULT_SECRET} are saved; retry with 'alcove exchange' to recover ` +
      `without re-inviting.`,
  );
});

test.each([
  {
    side: "an inviter",
    accepting: false,
    configPath: "/k/alcove.yaml",
    startOver:
      "set key_store.path in /k/alcove.yaml to a secret that holds no key " +
      "and that your Vault policy covers, or have this secret's current " +
      "version deleted in Vault, then run " +
      "'alcove invite' without a URL to make a new invitation from " +
      "/k/alcove.yaml.",
  },
  {
    side: "an inviter whose configuration is not at the default path",
    accepting: false,
    configPath: "/srv/exchange/agency-b.yaml",
    startOver:
      "set key_store.path in /srv/exchange/agency-b.yaml to a secret that " +
      "holds no key and that your Vault policy covers, or have this " +
      "secret's current version deleted in Vault, " +
      "then run 'alcove invite' without a URL to make a new invitation from " +
      "/srv/exchange/agency-b.yaml.",
  },
  {
    side: "an acceptor",
    accepting: true,
    configPath: "/k/alcove.yaml",
    startOver:
      "run 'alcove accept' on the new invitation your partner sends, which " +
      `replaces the key in ${VAULT_SECRET} in place.`,
  },
])(
  "the line for $side with its key in Vault whose partner ended the run names the secret",
  ({ accepting, configPath, startOver }) => {
    expect(
      setupLine(
        {
          state: "partner-ended",
          accepting,
          keyPath: VAULT_SECRET,
          keyStoreKind: "vault",
          configPath,
        },
        "vault",
      ),
    ).toBe(
      "Your partner ended the exchange after the terms were exchanged. The " +
        `configuration at ${configPath} and the rotated key in ` +
        `${VAULT_SECRET} are saved. If your partner's run says to start ` +
        `again from a new invitation, ${startOver} Otherwise, retry with ` +
        "'alcove exchange'.",
    );
  },
);

const MESSAGE_REFUSED = {
  kind: "failed",
  errorStatesItsStep: false,
  unencryptedMessageRefused: true,
} as const;
const MESSAGE_REFUSED_SEEN =
  "This run read a message in the exchange folder that it could not accept, " +
  "as can happen when your partner starts their run again.";
const RETRY_OR_NEW_INVITATION =
  "Retry the exchange with the same key file; if authentication fails on " +
  "retry, ask your partner for a new invitation.";

test.each([
  ["unchanged", "Run the same command again, with the same key file."],
  [
    "partner-may-lead",
    "This side had not saved the next shared secret when this error " +
      "occurred, and your partner may already have saved it. " +
      RETRY_OR_NEW_INVITATION,
  ],
  [
    "partner-may-lag",
    "The shared secret was already rotated and saved before this error. " +
      RETRY_OR_NEW_INVITATION,
  ],
  [
    "both-stored",
    "The shared secret was already rotated and saved before this error. " +
      RETRY_OR_NEW_INVITATION,
  ],
] as const)(
  "a run that refused an unencrypted message says to run again with its key file, and what to do if that fails (%s)",
  (standing, step) => {
    const line = keyFileStateStep(
      { standing, keyStoreKind: "file" },
      MESSAGE_REFUSED,
    );
    expect(line).toContain(`${MESSAGE_REFUSED_SEEN} ${step}`);
    expect(line).toContain("new invitation");
  },
);

test("a setup with both files in place that refused an unencrypted message says to run the exchange", () => {
  expect(
    keyFileStateStep(
      {
        standing: "both-stored",
        onlineSetup: {
          state: "configuration-in-place",
          keyPath: "/work/.alcove.key",
          configPath: "/work/alcove.yaml",
          keyStoreKind: "file",
        },
        keyStoreKind: "file",
      },
      MESSAGE_REFUSED,
    ),
  ).toBe(
    `${MESSAGE_REFUSED_SEEN} The configuration at /work/alcove.yaml and the ` +
      "rotated key at /work/.alcove.key are on disk. Run 'alcove exchange'. If " +
      "that run fails too, start again from a new invitation.",
  );
});

test.each([
  { state: "configuration-in-place" },
  { state: "partner-ended", accepting: false },
  { state: "partner-ended", accepting: true },
] as const)(
  "the line for both files in place ($state, accepting: $accepting) shows backslashed paths as typed",
  (state) => {
    const keyPath = "C:\\alcove\\.alcove.key";
    const configPath = "C:\\alcove\\alcove.yaml";
    const line = setupLine({ ...state, keyPath, configPath });
    expect(line).toContain(keyPath);
    expect(line).toContain(configPath);
    expect(line).not.toContain("\\\\");
  },
);

test.each([false, true])(
  "an online setup (configuration kept: %s) that failed before anything was saved states no line",
  (kept) => {
    expect(
      keyFileStateStep(
        {
          standing: "unchanged",
          onlineSetup: { state: "key-not-saved", kept },
          keyStoreKind: "file",
        },
        RETRY_ENDING,
      ),
    ).toBeUndefined();
  },
);

test("the step for an online setup that stopped before saving in Vault re-invites through the secret from a kept configuration", () => {
  const step = keyFileNotSavedRemedy({ kind: "interrupted" }, "vault");
  expect(step).toContain("before this side saved its key in the Vault secret");
  expect(step).toContain(VAULT_RE_INVITE_EMPTY_CLAUSE.slice(1));
  expect(step).not.toContain("key file");
  expect(keyFileNotSavedRemedy({ kind: "interrupted" })).toContain(
    "before this side saved its key file",
  );
});

test("the step for an online setup that stopped before saving in Vault, with no configuration on disk, names the setup commands", () => {
  const step = keyFileNotSavedRemedy({ kind: "interrupted" }, "vault", false);
  expect(step).toContain(newSetupRemedy("vault"));
  expect(step).not.toContain("alcove exchange");
  expect(keyFileNotSavedRemedy({ kind: "interrupted" }, "file", false)).toBe(
    keyFileNotSavedRemedy({ kind: "interrupted" }, "file", true),
  );
});

test("a memory shortfall states the step for each check, with the heap limit that fits", () => {
  expect(MEMORY_SHORTFALLS.map((cause) => remedyForCause(cause))).toEqual([
    "Set NODE_OPTIONS=--max-old-space-size=35668 in the environment and run " +
      "the command again.",
    "Run the exchange on a host with more memory.",
  ]);
});

test("a partner message over the memory states the catalog's sentence with the remedy beneath, and keeps it above an online setup's step", () => {
  const cause = MEMORY_SHORTFALLS[1];
  let err: unknown;
  try {
    inboundFrameMemoryCheck(() => cause.availableBytes)(
      cause.messageBytes,
      cause.needBytes,
    );
  } catch (refusal) {
    err = refusal;
  }
  const remedy = remedyForCause(cause);
  expect(renderFailureForOperator(err)).toBe(
    `${failureCauseSentence(cause)}\n${remedy}`,
  );
  expect(exitCodeForError(err)).toBe(64);
  expect(buildErrorEvent(err, "run")).toMatchObject({
    category: "exchange",
    cause,
    nextStep: remedy,
  });
  const setup = {
    keyPath: "/k/.alcove.key",
    configPath: "/k/alcove.yaml",
    state: "configuration-not-written",
    writeFailed: false,
  } as const;
  expect(
    nextStepBeneathFailure(markKeyFileSavedConfigNotWritten(err, setup)),
  ).toBe(
    `${remedy}\n` +
      keyFileSavedConfigNotWrittenRemedy(setup, {
        kind: "failed",
        errorStatesItsStep: true,
      }),
  );
});

test("a last message the partner did not confirm asks to check with the partner, whichever way the wait ended", () => {
  for (const cause of SAMPLES["final-message-unconfirmed"])
    expect(remedyForCause(cause)).toBe(
      "Check with your partner that their exchange finished before either " +
        "of you relies on their copy.",
    );
});

const COMPLETED_ENDINGS = [
  { ending: "a failure", kind: "failed", stopped: "stopped" },
  { ending: "an interrupt", kind: "interrupted", stopped: "was interrupted" },
] as const;

const COMPLETED_STORES = [
  {
    store: "a key file",
    keyStoreKind: "file",
    keyPath: "/k/.alcove.key",
    saved: "The key file /k/.alcove.key was saved",
    keep: "keep /k/.alcove.key",
    onDisk:
      "the configuration at /k/alcove.yaml and the rotated key at " +
      "/k/.alcove.key are on disk",
  },
  {
    store: "Vault",
    keyStoreKind: "vault",
    keyPath: VAULT_SECRET,
    saved: `The rotated key was saved in ${VAULT_SECRET}`,
    keep: `keep the rotated key in ${VAULT_SECRET}`,
    onDisk:
      "the configuration at /k/alcove.yaml and the rotated key in " +
      `${VAULT_SECRET} are saved`,
  },
] as const;

/** The step for a file at the configuration path once the exchange completed. */
const completedLateStep = (saved: string, keep: string, stopped: string) =>
  `${saved}, but a file appeared at /k/alcove.yaml after the initial ` +
  "conflict check, so the configuration was not written, and then the run " +
  `${stopped}. The exchange completed, so ${keep} and do not re-invite. Move ` +
  "the file at /k/alcove.yaml elsewhere, then recreate /k/alcove.yaml to " +
  "match your connection and linkage settings before you run 'alcove " +
  "exchange' again.";

const COMPLETED_FAILURES = [
  {
    ending: "exit 73",
    exitCode: 73,
    failure: () =>
      markExchangeCompleted(withExitCode(new Error("the disk is full"), 73)),
    fixed: [],
  },
  {
    ending: "exit 76",
    exitCode: PARTNER_REFUSED_EXIT_CODE,
    failure: () =>
      markExchangeCompleted(
        new ProtocolRefusalError("duplicate partner row indices"),
      ),
    fixed: [
      "The exchange completed, but your partner's data could not be used, so " +
        "there is no result. Contact your partner before running again: a " +
        "new run sends your records again.",
    ],
  },
] as const;

describe.each(COMPLETED_FAILURES)(
  "beneath $ending after a completed exchange",
  ({ exitCode, failure, fixed }) => {
    test("a plain exchange is told nothing of a saved key", () => {
      expect(exitCodeForError(failure())).toBe(exitCode);
      expect(nextStepBeneathFailure(failure())).toBe(
        fixed.length === 0 ? undefined : fixed.join("\n"),
      );
    });

    test.each(COMPLETED_STORES)(
      "an online setup with $store that found a file at its configuration path is told to keep its key",
      ({ keyStoreKind, keyPath, saved, keep }) => {
        const err = markKeyFileSavedConfigNotWritten(failure(), {
          configPath: "/k/alcove.yaml",
          keyPath,
          keyStoreKind,
          state: "configuration-appeared-late",
          retryCannotReconnect: false,
        });
        expect(nextStepBeneathFailure(err)).toBe(
          [...fixed, completedLateStep(saved, keep, "stopped")].join("\n"),
        );
      },
    );
  },
);

test("a partner refusal before the exchange completed keeps the refusal step", () => {
  const err = new ProtocolRefusalError("duplicate partner row indices");
  expect(nextStepBeneathFailure(err)).toBe(PARTNER_REFUSED_NEXT_STEP);
  expect(nextStepBeneathFailure(err)).not.toBe(UNUSABLE_PARTNER_DATA_NEXT_STEP);
});

describe.each(COMPLETED_ENDINGS)(
  "the step after a completed exchange, on $ending",
  ({ kind, stopped }) => {
    const ending: RunEnding = {
      kind,
      errorStatesItsStep: false,
      exchangeComplete: true,
    };

    test.each(COMPLETED_STORES)(
      "with $store, says to keep the key or what a later run uses",
      ({ keyStoreKind, keyPath, saved, keep, onDisk }) => {
        const files = {
          configPath: "/k/alcove.yaml",
          keyPath,
          keyStoreKind,
        } as const;
        const line = (onlineSetup: OnlineSetupState) =>
          keyFileStateStep(
            { standing: "both-stored", onlineSetup, keyStoreKind },
            ending,
          );
        const recreate =
          `The exchange completed, so ${keep} and do not re-invite; ` +
          "recreate /k/alcove.yaml to match your connection and linkage " +
          "settings before you run 'alcove exchange' again.";
        const laterRun = `${onDisk}, so a later run of this exchange uses 'alcove exchange'.`;

        for (const writeFailed of [true, false])
          expect(
            line({
              ...files,
              state: "configuration-not-written",
              writeFailed,
            }),
          ).toBe(
            (writeFailed
              ? `${saved}, but writing the configuration /k/alcove.yaml ` +
                `failed (logged above), and then the run ${stopped}. `
              : `${saved}, but the run ${stopped} before it wrote the ` +
                "configuration /k/alcove.yaml. ") + recreate,
          );
        for (const retryCannotReconnect of [true, false])
          expect(
            line({
              ...files,
              state: "configuration-appeared-late",
              retryCannotReconnect,
            }),
          ).toBe(completedLateStep(saved, keep, stopped));
        for (const state of [
          { state: "configuration-kept" },
          { state: "configuration-in-place" },
          { state: "partner-ended", accepting: false },
          { state: "partner-ended", accepting: true },
        ] as const)
          expect(line({ ...files, ...state })).toBe(laterRun);
      },
    );

    test.each([
      "unchanged",
      "partner-may-lead",
      "partner-may-lag",
      "both-stored",
    ] as const)(
      "with no online setup or no saved key, standing %s has no line",
      (standing) => {
        for (const onlineSetup of [
          undefined,
          { state: "key-not-saved", kept: false } as const,
        ])
          for (const keyStoreKind of ["file", "vault"] as const)
            expect(
              keyFileStateStep({ standing, onlineSetup, keyStoreKind }, ending),
            ).toBeUndefined();
      },
    );
  },
);

test.each([
  { cell: "exit 73", mark: (err: Error) => withExitCode(err, 73) },
  { cell: "marked as completed", mark: markExchangeCompleted<Error> },
])(
  "beneath a failure after a completed exchange ($cell), a setup with no configuration is told to keep its key",
  ({ mark }) => {
    const err = mark(
      markKeyFileSavedConfigNotWritten(new Error("the disk is full"), {
        keyPath: "/k/.alcove.key",
        configPath: "/k/alcove.yaml",
        state: "configuration-not-written",
        writeFailed: true,
      }),
    );
    expect(nextStepBeneathFailure(err)).toContain(
      "The exchange completed, so keep /k/.alcove.key and do not re-invite;",
    );
    expect(nextStepBeneathFailure(err)).not.toContain("Delete");
  },
);
