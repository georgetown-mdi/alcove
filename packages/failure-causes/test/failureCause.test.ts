import { describe, expect, test } from "vitest";

import {
  RoundSetLimitError,
  statesItsOwnNextStep,
} from "@alcove/errors/errors";

import { LOCAL_CHECK_CAUSE_SENTENCES } from "../src/checkProblem.ts";
import { localTimeText } from "../src/localTime.ts";
import {
  CLEAN_DIRECTORY_RESTART_REMEDY,
  FAILURE_CAUSE_KINDS,
  failureCauseError,
  failureCauseFromUntrusted,
  failureCauseOf,
  failureCauseSentence,
  formatFileAge,
  formatWaitDuration,
  MATCHES_OVER_LIMIT_REMEDY,
  MATCHING_VALUE_TYPES,
  PARTNER_STOPPED_AT_MATCHING_REMEDY,
  RELAY_CLOCKS,
  RELAY_CONNECTION_FAILURES,
  RELAY_SOURCES,
  relayConnectionFailedRemedy,
  relayProofExpiredRemedy,
  relayRegistrarUnreachableRemedy,
  KEY_FILE_CHECK_CAUSES,
  markFailureCause,
  setOverLimitError,
  setOverLimitRemedy,
  SFTP_HOST_KEY_NOT_TRUSTED_REMEDY,
  SFTP_LOCK_FILE_NOT_CREATED_REMEDY,
  SFTP_PEER_ANSWER_SHAPES,
  singlePassOverLimitRemedy,
  turnCredentialNotMintedRemedy,
  type FailureCause,
  type FailureCauseKind,
  type FailureCauseOfKind,
} from "../src/failureCause.ts";

// Every kind is a key, so a cause added to the catalog fails to compile here
// until it has samples, and the checks below then run over its sentences.
const SAMPLES: {
  readonly [K in FailureCauseKind]: ReadonlyArray<FailureCauseOfKind<K>>;
} = {
  "partner-never-arrived": [
    { kind: "partner-never-arrived", channel: "filedrop" },
    { kind: "partner-never-arrived", channel: "sftp" },
    { kind: "partner-never-arrived", channel: "webrtc" },
    { kind: "partner-never-arrived", channel: "webrtc", waitedMs: 80_000 },
    { kind: "partner-never-arrived", channel: "filedrop", waitedMs: 3_600_000 },
    { kind: "partner-never-arrived", waitedMs: 90_000 },
    {
      kind: "partner-never-arrived",
      channel: "filedrop",
      waitedMs: 90_000,
      sharedName: true,
    },
    { kind: "partner-never-arrived", channel: "sftp", sharedName: true },
    { kind: "partner-never-arrived", sharedName: true },
    {
      kind: "partner-never-arrived",
      channel: "filedrop",
      waitedMs: 90_000,
      ignoredHello: { ageMs: 3 * 3_600_000 + 59_999, windowMs: 90_000 },
    },
    {
      kind: "partner-never-arrived",
      channel: "sftp",
      waitedMs: 150,
      sharedName: true,
      ignoredHello: { ageMs: 59_999, windowMs: 150 },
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
      failure: "no-connection",
      code: "UND_ERR_CONNECT_TIMEOUT",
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
      stage: "before-contact",
      limit: "set-maximum",
      valueCount: 17_000_000,
      limitValues: 16_777_216,
      scope: "first-key",
    },
    {
      kind: "set-over-limit",
      stage: "before-contact",
      limit: "set-maximum",
      valueCount: 301,
      limitValues: 300,
      scope: "every-key",
    },
    {
      kind: "set-over-limit",
      stage: "after-terms",
      limit: "set-maximum",
      valueCount: 10,
      limitValues: 9,
      scope: "widest-key",
    },
    {
      kind: "set-over-limit",
      stage: "after-terms",
      limit: "partner-ceiling",
      valueCount: 9_000_000,
      limitValues: 8_388_608,
      scope: "first-key",
    },
    {
      kind: "set-over-limit",
      stage: "in-round",
      limit: "set-maximum",
      valueCount: 16_777_217,
      limitValues: 16_777_216,
    },
    {
      kind: "set-over-limit",
      stage: "in-round",
      limit: "partner-ceiling",
      valueCount: 3,
      limitValues: 2,
    },
    { kind: "set-over-limit", stage: "before-contact", limit: "uncounted" },
    { kind: "set-over-limit", stage: "after-terms", limit: "uncounted" },
  ],
  "single-pass-over-limit": [
    {
      kind: "single-pass-over-limit",
      limit: "browser-dataset",
      recordCount: 1_200_000,
      linkageKeyCount: 3,
    },
    {
      kind: "single-pass-over-limit",
      limit: "browser-dataset",
      recordCount: 1,
      linkageKeyCount: 1,
      fansOut: true,
      cascadeFits: true,
    },
    {
      kind: "single-pass-over-limit",
      limit: "value-slots",
      local: { effectiveKeyCount: 3, recordCount: 2_000_000 },
      partner: { effectiveKeyCount: 3, recordCount: 400_000 },
      limitSlots: 3_000_000,
      localFansOut: true,
    },
    {
      kind: "single-pass-over-limit",
      limit: "value-slots",
      local: { effectiveKeyCount: 3, recordCount: 400_000 },
      partner: { effectiveKeyCount: 3, recordCount: 2_000_000 },
      limitSlots: 3_000_000,
      partnerFansOut: true,
    },
    {
      kind: "single-pass-over-limit",
      limit: "value-slots",
      local: { effectiveKeyCount: 3, recordCount: 2_000_000 },
      partner: { effectiveKeyCount: 4, recordCount: 1_000_000 },
      limitSlots: 3_000_000,
      cascadeFits: true,
    },
    {
      kind: "single-pass-over-limit",
      limit: "frame",
      frame: "reply",
      frameBytes: 70_000,
      limitBytes: 65_536,
    },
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
  ],
  "matches-over-limit": [
    { kind: "matches-over-limit", list: "grouping" },
    {
      kind: "matches-over-limit",
      list: "resolved",
      matchCount: 9_000_000,
      limitMatches: 8_388_607,
    },
    {
      kind: "matches-over-limit",
      list: "resolved",
      matchCount: 1,
      limitMatches: 0,
    },
  ],
  "shared-secret-unusable": [
    { kind: "shared-secret-unusable", problem: "malformed" },
    {
      kind: "shared-secret-unusable",
      problem: "expired",
      expires: "2026-07-08T19:32:00.000Z",
      stage: "before-handshake",
    },
    {
      kind: "shared-secret-unusable",
      problem: "expired",
      expires: "2026-07-08T19:32:00Z",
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
    { kind: "message-write-unconfirmed", failure: "write-incomplete" },
    { kind: "message-write-unconfirmed", failure: "sequence-spent", seq: 4 },
  ],
  "shared-name-at-entry": [
    { kind: "shared-name-at-entry" },
    { kind: "shared-name-at-entry", keptFiles: true },
  ],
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
    { kind: "unread-messages-over-limit", limit: "messages", limitMessages: 1 },
  ],
  "coordination-server-connection-failed": [
    { kind: "coordination-server-connection-failed", failure: "no-connection" },
    {
      kind: "coordination-server-connection-failed",
      failure: "no-connection",
      waiting: true,
    },
    { kind: "coordination-server-connection-failed", failure: "closed" },
    {
      kind: "coordination-server-connection-failed",
      failure: "closed",
      waiting: true,
    },
    { kind: "coordination-server-connection-failed", failure: "server-error" },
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
    { kind: "turn-key-refused", provider: "cloudflare", status: 403 },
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
      failure: "no-connection",
    },
    {
      kind: "turn-credential-not-minted",
      provider: "cloudflare",
      failure: "no-answer",
      timedOutMs: 15_000,
    },
    {
      kind: "turn-credential-not-minted",
      provider: "cloudflare",
      failure: "not-ice-servers",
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
  ],
  "relay-proof-expired": [
    { kind: "relay-proof-expired" },
    { kind: "relay-proof-expired", relayClock: "used" },
    { kind: "relay-proof-expired", relayClock: "unusable" },
  ],
  "relay-connection-failed": [
    ...RELAY_CONNECTION_FAILURES.map((failure) => ({
      kind: "relay-connection-failed" as const,
      failure,
    })),
    { kind: "relay-connection-failed", failure: "lost", closeCode: 1006 },
    ...RELAY_SOURCES.flatMap((relaySource) => [
      {
        kind: "relay-connection-failed" as const,
        relaySource,
        failure: "refused-message" as const,
      },
      {
        kind: "relay-connection-failed" as const,
        relaySource,
        failure: "lost" as const,
        closeCode: 1006,
      },
    ]),
  ],
  "partner-channel-not-reliable": [{ kind: "partner-channel-not-reliable" }],
  "sftp-host-key-not-pinned": [{ kind: "sftp-host-key-not-pinned" }],
  "sftp-host-key-not-trusted": [{ kind: "sftp-host-key-not-trusted" }],
  "sftp-host-key-not-read": [{ kind: "sftp-host-key-not-read" }],
  "sftp-host-key-changed": [
    {
      kind: "sftp-host-key-changed",
      presented: `SHA256:${"A".repeat(43)}`,
    },
  ],
  "sftp-server-not-ssh": [
    { kind: "sftp-server-not-ssh", answer: "closed-unanswered" },
    ...SFTP_PEER_ANSWER_SHAPES.map((shape) => ({
      kind: "sftp-server-not-ssh" as const,
      answer: "non-ssh" as const,
      shape,
    })),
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
    { kind: "sftp-connect-timed-out", phase: "sftp-start", timedOutMs: 1_500 },
  ],
  "sftp-lock-file-not-created": [{ kind: "sftp-lock-file-not-created" }],
  "exchange-file-not-regular": [
    { kind: "exchange-file-not-regular", path: "/data/drop/alcove-hello.json" },
  ],
  "file-handling-mismatch": [
    {
      kind: "file-handling-mismatch",
      setting: "retain-files",
      thisSideOn: true,
      channel: "filedrop",
      separateFolders: true,
    },
    {
      kind: "file-handling-mismatch",
      setting: "retain-files",
      thisSideOn: true,
    },
    {
      kind: "file-handling-mismatch",
      setting: "retain-files",
      thisSideOn: false,
    },
    {
      kind: "file-handling-mismatch",
      setting: "lockless-rendezvous",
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
      invalidTerm: "linkage_terms.payload",
    },
    { kind: "terms-change-not-taken", reason: "declined" },
  ],
  "payload-columns-declined": [
    { kind: "payload-columns-declined", configuration: "none" },
    { kind: "payload-columns-declined", configuration: "not-written" },
    { kind: "payload-columns-declined", configuration: "not-recorded" },
  ],
  "payload-columns-not-recorded": [{ kind: "payload-columns-not-recorded" }],
  "memory-shortfall": [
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
  ],
  "matching-column-blank": [
    {
      kind: "matching-column-blank",
      columns: [{ name: "ssn", type: "ssn" }],
    },
    {
      kind: "matching-column-blank",
      columns: [
        { name: "Client SSN", type: "ssn" },
        { name: "phone", type: "phone_number" },
      ],
    },
    {
      kind: "matching-column-blank",
      columns: MATCHING_VALUE_TYPES.map((type) => ({ name: type, type })),
    },
    {
      kind: "matching-column-blank",
      columns: [{ name: "ssn", type: "ssn", lastFourOnly: true }],
    },
    {
      kind: "matching-column-blank",
      columns: [
        { name: "ssn", type: "ssn", lastFourOnly: true },
        { name: "phone", type: "phone_number" },
        { name: "spouse", type: "ssn", lastFourOnly: true },
      ],
    },
  ],
  "final-message-unconfirmed": [
    { kind: "final-message-unconfirmed", ending: "wait-expired" },
    { kind: "final-message-unconfirmed", ending: "link-lost" },
  ],
};

const allSamples: FailureCause[] = Object.values(SAMPLES).flat();

describe("the failure-cause catalog", () => {
  test.each(allSamples.map((cause) => [JSON.stringify(cause), cause]))(
    "%s has one plain ASCII sentence ending in a period",
    (_, cause) => {
      const stated = failureCauseSentence(cause);
      // alcove check's sentence for a key file may lead with its path.
      const sentence =
        cause.kind === "key-file-unusable"
          ? stated.replace(cause.path, "The file")
          : stated;
      expect(sentence).toMatch(/^[A-Z][\x20-\x7e]*\.$/);
      // Exactly one sentence: no period followed by more words.
      expect(sentence).not.toMatch(/\.\s+\S/);
      // No flag, control or role tag: those belong to each app's remedy.
      expect(sentence).not.toMatch(/--|\[|\]/);
    },
  );

  test("the audit's causes read as expected", () => {
    expect(
      SAMPLES["partner-never-arrived"].map((cause) =>
        failureCauseSentence(cause),
      ),
    ).toEqual([
      "Your partner did not arrive in the shared folder in the time this run waited.",
      "Your partner did not arrive in the shared folder on the SFTP server in the time this run waited.",
      "Your partner did not connect in the time this run waited.",
      "Your partner did not connect within 80 seconds.",
      "Your partner did not arrive in the shared folder within 1 hour.",
      "Your partner did not arrive within 90 seconds.",
      "Your partner did not arrive in the shared folder within 90 seconds, and a file with this side's name appeared in it.",
      "Your partner did not arrive in the shared folder on the SFTP server in the time this run waited, and a file with this side's name appeared in it.",
      "Your partner did not arrive in the time this run waited, and a file with this side's name appeared during the wait.",
      "Your partner did not arrive in the shared folder within 90 seconds; at start-up, this run ignored a partner hello file nobody had answered for 3 hours, past the limit of 90 seconds.",
      "Your partner did not arrive in the shared folder on the SFTP server within 0.15 seconds, and a file with this side's name appeared in it; at start-up, this run ignored a partner hello file nobody had answered for 59 seconds, past the limit of 0.15 seconds.",
    ]);
    expect(
      SAMPLES["folder-missing"].map((cause) => failureCauseSentence(cause)),
    ).toEqual([
      "The folder /data/drop does not exist (ENOENT).",
      "The path /data/drop does not name a folder (ENOTDIR).",
    ]);
    expect(
      SAMPLES["relay-registrar-unreachable"].map((cause) =>
        failureCauseSentence(cause),
      ),
    ).toEqual([
      "The relay registrar at relay.example.org port 8443 could not be reached (ECONNREFUSED).",
      "The relay registrar at relay.example.org port 8443 could not be reached (connection timed out).",
      "The relay registrar's host name relay.example.org did not resolve to an address (ENOTFOUND).",
      "The relay registrar at relay.example.org port 8443 closed the connection without answering (ECONNRESET).",
      "The relay registrar at relay.example.org port 8443 did not answer within 15 seconds.",
    ]);
    expect(
      SAMPLES["relay-key-not-registered"].map((cause) =>
        failureCauseSentence(cause),
      ),
    ).toEqual([
      "The relay registrar does not hold the key that signed this exchange's relay key registration.",
      "The relay registrar refused the request to register this exchange's relay key.",
      "The key the relay registrar holds for this exchange is derived from a replaced shared secret, which is not kept, so no run can register the current key.",
      "The relay registrar did not confirm this exchange's relay key registration.",
      "The relay registrar did not confirm this exchange's relay key registration.",
    ]);
    expect(failureCauseSentence(SAMPLES["partner-stopped-responding"][0])).toBe(
      "Your partner stopped responding during matching: nothing arrived from them for 2 minutes.",
    );
    expect(
      SAMPLES["set-over-limit"].map((cause) => failureCauseSentence(cause)),
    ).toEqual([
      "Too large to send: the first linkage key gives you at least 17,000,000 values to send, over the 16,777,216 one PSI set can hold, so nothing was sent.",
      "Too large to send: a count-only exchange sends 301 values for every linkage key, over the 300 one PSI set can hold, so nothing was sent.",
      "Too large to send: a count-only exchange sends 10 values for its widest linkage key, over the 9 one PSI set can hold, so the exchange stopped before any linkage key was sent and told your partner.",
      "Too large for your partner: the first linkage key gives you at least 9,000,000 values to send, over the 8,388,608 your partner can receive in one PSI set, so the exchange stopped before any linkage key was sent and told your partner.",
      "Too large to send: the set you send for this linkage key holds 16,777,217 values, over the 16,777,216 one set can hold, so the exchange stopped before sending it and told your partner.",
      "Too large for your partner: the set you send for this linkage key holds 3 values, over the 2 your partner can receive in one PSI set, so the exchange stopped before sending it and told your partner.",
      "Alcove could not count the values the first linkage key gives you to send, so it cannot confirm one PSI set can hold them, and nothing was sent.",
      "Alcove could not count the values the first linkage key gives you to send, so it cannot confirm your partner can receive them, and the exchange stopped before any linkage key was sent and told your partner.",
    ]);
    expect(
      SAMPLES["single-pass-over-limit"].map((cause) =>
        failureCauseSentence(cause),
      ),
    ).toEqual([
      "This dataset is too large to try all keys at once in a browser: 1,200,000 declared records across 3 linkage keys exceed the limit for trying all keys at once.",
      "This dataset is too large to try all keys at once in a browser: 1 declared record across 1 linkage key exceed the limit for trying all keys at once.",
      "This dataset is too large to try all keys at once: you declared 3 effective linkage keys across 2,000,000 records, which is 6,000,000 value slots, above the limit of 3,000,000 value slots per party in an exchange with a browser.",
      "This exchange is too large to try all keys at once: your partner declared 3 effective linkage keys across 2,000,000 records, which is 6,000,000 value slots, above the limit of 3,000,000 value slots per party in an exchange with a browser, while your own 1,200,000 value slots are within it.",
      "This exchange is too large to try all keys at once: you declared 3 effective linkage keys across 2,000,000 records, which is 6,000,000 value slots, and your partner declared 4 effective linkage keys across 1,000,000 records, which is 4,000,000 value slots, above the limit of 3,000,000 value slots per party in an exchange with a browser.",
      "With all keys tried at once, the reply came to 70,000 bytes, above the 65,536 bytes one encrypted message can hold, so the exchange stopped and your partner was told.",
      "With all keys tried at once, the request came to 70,001 bytes, above the 65,536 bytes one encrypted message can hold, so the exchange stopped and your partner was told.",
      "Too large to send: your records give more than 122,713,351 distinct linkage key values, the most one set can hold when all keys are tried at once, so the exchange stopped before masking them and told your partner.",
    ]);
    expect(
      SAMPLES["matches-over-limit"].map((cause) => failureCauseSentence(cause)),
    ).toEqual([
      "This exchange found more matches than it can send, so it stopped and told your partner.",
      "This exchange found 9,000,000 matches, more than the 8,388,607 it can send, so it stopped and told your partner.",
      "This exchange found 1 match, more than the 0 it can send, so it stopped and told your partner.",
    ]);
    expect(
      SAMPLES["shared-secret-unusable"].map((cause) =>
        failureCauseSentence(cause),
      ),
    ).toEqual([
      "The key file's sharedSecret is not a base64url-encoded 32-byte value (43 base64url characters).",
      `The shared secret expired ${localTimeText("2026-07-08T19:32:00.000Z")}.`,
      `The shared secret expired ${localTimeText("2026-07-08T19:32:00Z")}, before the next one was saved.`,
    ]);
    expect(
      SAMPLES["key-file-unusable"].map((cause) => failureCauseSentence(cause)),
    ).toEqual(
      SAMPLES["key-file-unusable"].map(({ path, problem }) =>
        LOCAL_CHECK_CAUSE_SENTENCES[KEY_FILE_CHECK_CAUSES[problem]](path),
      ),
    );
    expect(
      failureCauseSentence(SAMPLES["partner-stopped-at-matching"][0]),
    ).toBe("Matching could not start because your partner's run stopped.");
    expect(
      SAMPLES["partner-refused-certificate"].map((cause) =>
        failureCauseSentence(cause),
      ),
    ).toEqual([
      "Your partner stopped the exchange because they sign receipts and this exchange does not.",
      "Your partner stopped the exchange because they have a different signing fingerprint on file for you.",
    ]);
    expect(
      SAMPLES["message-write-unconfirmed"].map((cause) =>
        failureCauseSentence(cause),
      ),
    ).toEqual([
      "The message may or may not have reached the partner: renaming its file into place was cut off before the server answered and could not be confirmed afterwards.",
      "The message may or may not have reached the partner: its write did not complete.",
      "Cannot send: sequence number 4 was spent on a write the transport could not confirm, so the partner may already hold a message under it.",
    ]);
    expect(failureCauseSentence(SAMPLES["shared-name-at-entry"][0])).toBe(
      "The exchange directory holds a hello file with this side's name, so this run takes it for its own leftover.",
    );
    expect(
      SAMPLES["other-run-files-at-entry"].map(failureCauseSentence),
    ).toEqual([
      "The exchange directory holds files from another run.",
      "A shared folder serves one partner, but several partner hello files are present.",
      "The exchange directory holds files from another run.",
    ]);
    expect(failureCauseSentence(SAMPLES["key-exchange-timed-out"][0])).toBe(
      "Your partner did not answer in time during the key exchange.",
    );
    const [unreadBytes, unreadMessage] = SAMPLES["unread-messages-over-limit"];
    expect(failureCauseSentence(unreadBytes)).toBe(
      "Messages from your partner arrived faster than this device read them, and the unread messages went over the limit of 1,879,048,192 bytes.",
    );
    expect(failureCauseSentence(unreadMessage)).toBe(
      "Messages from your partner arrived faster than this device read them, and the unread messages went over the limit of 1 message.",
    );
  });

  test("the coordination-server causes read as expected", () => {
    const sentences = (
      [
        "coordination-server-connection-failed",
        "role-taken",
        "coordination-key-refused",
        "coordination-certificate-unverified",
        "partner-left-before-start",
        "partner-connection-closed",
      ] as const
    ).flatMap((kind) =>
      SAMPLES[kind].map((cause: FailureCause) => failureCauseSentence(cause)),
    );
    expect(sentences).toEqual([
      "Could not connect to the coordination server.",
      "The connection to the coordination server failed while this side waited for your partner.",
      "The coordination server closed the connection before it accepted this side.",
      "The coordination server closed the connection while this side waited for your partner.",
      "The coordination server reported an error and closed the connection.",
      "The coordination server reported an error and closed the connection while this side waited for your partner.",
      "The coordination server did not accept this side within 30 seconds.",
      "The coordination server already holds a connection in this side's role for this exchange.",
      "The coordination server already holds a connection in this side's role for this exchange, 30 seconds after this run's previous connection attempt ended.",
      "The WebSocket relay already holds a connection in this side's role for this exchange.",
      "The coordination server refused this side's API key.",
      "The coordination server's TLS certificate did not verify.",
      "The connection to the coordination server failed, and this run's connections may go through a proxy, so this run did not check whether the server's TLS certificate was the cause.",
      "Your partner left the coordination server before the connection to them opened.",
      "Your partner left the WebSocket relay before the exchange started.",
      "The connection to your partner closed before the exchange finished.",
    ]);
  });

  test("the no-direct-connection cause reads as expected, by what the run had of a relay", () => {
    expect(
      SAMPLES["no-direct-connection"].map((cause) =>
        failureCauseSentence(cause),
      ),
    ).toEqual([
      "You and your partner were both online, but your networks blocked a direct connection.",
      "You and your partner were both online, but neither a direct connection nor this side's relay connected you.",
      "You and your partner were both online, but neither a direct connection nor this side's relay connected you.",
      "You and your partner were both online, but your networks blocked a direct connection, and this side's allowed relays left out its relay.",
    ]);
  });

  test("the partner-channel cause reads as expected", () => {
    expect(
      failureCauseSentence(SAMPLES["partner-channel-not-reliable"][0]),
    ).toBe(
      "Your partner opened a data channel that can lose or reorder messages, so this run refused it before anything was sent.",
    );
  });

  test("the TURN provider causes read as expected, with the shared remedy for a credential not issued", () => {
    expect(
      (["turn-key-refused", "turn-credential-not-minted"] as const).flatMap(
        (kind) =>
          SAMPLES[kind].map((cause: FailureCause) =>
            failureCauseSentence(cause),
          ),
      ),
    ).toEqual([
      "Cloudflare refused the TURN key id or its API token: it answered HTTP 401.",
      "Cloudflare refused the TURN key id or its API token: it answered HTTP 403.",
      "Cloudflare refused the TURN key id or its API token: it answered HTTP 404.",
      "Cloudflare did not issue a TURN credential for this run: it answered HTTP 503.",
      "Cloudflare did not issue a TURN credential for this run: it could not be reached.",
      "Cloudflare did not issue a TURN credential for this run: it did not answer within 15 seconds.",
      "Cloudflare did not issue a TURN credential for this run: its answer was not a list of TURN servers.",
      "Cloudflare did not issue a TURN credential for this run: its answer listed no TURN server this run can use.",
    ]);
    expect(
      SAMPLES["turn-credential-not-minted"].map((cause) =>
        turnCredentialNotMintedRemedy(cause),
      ),
    ).toEqual([
      "Run the exchange again later.",
      "Check that this device can reach Cloudflare over HTTPS, then run the exchange again.",
      "Check that this device can reach Cloudflare over HTTPS, then run the exchange again.",
      "Run the exchange again later.",
      "Run the exchange again later.",
    ]);
  });

  test("the WebSocket relay causes read as expected", () => {
    const sentences = (
      [
        "relay-key-refused",
        "relay-proof-expired",
        "relay-connection-failed",
      ] as const
    ).flatMap((kind) =>
      SAMPLES[kind]
        .filter((cause: FailureCause) => !("relaySource" in cause))
        .map((cause: FailureCause) => failureCauseSentence(cause)),
    );
    expect(sentences).toEqual([
      "The WebSocket relay holds no key for this exchange.",
      "The WebSocket relay refused this side's proof: the key it holds for this exchange is not the one this side's shared secret derives.",
      "The WebSocket relay refused this side's proof: the key it holds for this exchange is not the one this side's shared secret derives, and may be the one your partner's derives, since a run stopped before both of you saved a new shared secret.",
      "The WebSocket relay refused this side's proof as expired, so this device's clock and the relay's differ.",
      "The WebSocket relay refused this side's proof as expired again, after this side made it on the relay's own clock.",
      "The WebSocket relay refused this side's proof as expired, and the time it stated as its clock is one this side cannot make a proof at.",
      "Could not connect to the WebSocket relay.",
      "The WebSocket relay is serving as many exchanges as it allows.",
      "The WebSocket relay could not check this side's proof.",
      "The WebSocket relay closed the connection before this side's proof reached it.",
      "The WebSocket relay refused a message this side sent.",
      "The WebSocket relay sent a message this side does not take at that point.",
      "The WebSocket relay shut down.",
      "The WebSocket relay closed the connection because nothing crossed it within its idle limit.",
      "The WebSocket relay ended the exchange because your partner stopped receiving.",
      "Your partner's connection to the WebSocket relay ended without a clean close.",
      "Your partner did not answer at the WebSocket relay in time.",
      "The connection to the WebSocket relay was lost (close code 1006).",
    ]);
  });

  test("the SFTP connect, host-key and file-handling causes read as expected", () => {
    const sentences = (
      [
        "sftp-host-key-not-pinned",
        "sftp-host-key-not-trusted",
        "sftp-host-key-not-read",
        "sftp-host-key-changed",
        "sftp-server-not-ssh",
        "sftp-connections-refused",
        "sftp-sessions-cut-off",
        "sftp-server-unreachable",
        "sftp-sign-in-refused",
        "sftp-sign-in-unfinished",
        "sftp-folder-missing",
        "sftp-key-exchange-unsupported",
        "sftp-connect-timed-out",
        "sftp-lock-file-not-created",
        "exchange-file-not-regular",
        "file-handling-mismatch",
      ] as const
    ).flatMap((kind) =>
      SAMPLES[kind].map((cause: FailureCause) => failureCauseSentence(cause)),
    );
    expect(sentences).toEqual([
      "No host key is pinned for the SFTP server, and this run cannot ask anyone to trust the key the server presents, so it did not connect.",
      "The SFTP server's host key was not trusted, so this run sent no credential and pinned nothing.",
      "This run could not read the SFTP server's host key, so it pinned nothing and sent no credential.",
      `The SFTP server presented a host key with fingerprint SHA256:${"A".repeat(43)}, which is not the one this exchange expects, so this run ended without connecting to that server again.`,
      "The SFTP server never identified itself: it accepted the connection and closed it having sent nothing, so the connection was most likely stopped in front of the server.",
      "The SFTP server did not identify itself: the first bytes it sent were an HTTP response, not an SSH identification string - most likely a web server, or a proxy or gateway intercepting this port.",
      "The SFTP server did not identify itself: the first bytes it sent were a TLS alert record, not an SSH identification string - most likely a service speaking TLS, or a TLS-terminating proxy.",
      "The SFTP server did not identify itself: the first bytes it sent were not an SSH identification string - most likely something other than an SSH server answering this port.",
      'The SFTP server is refusing connections from this address for a short time, usually after failed sign-ins: it answered "Not allowed at this time" where it should have identified itself.',
      "The SFTP server keeps ending the connection: it did so twice in a row at one step of this run, such as sending a large file, so the run could not finish.",
      "The SFTP server at sftp.example.org port 22 could not be reached (ECONNREFUSED).",
      "The SFTP server's host name sftp.example.org did not resolve to an address (ENOTFOUND).",
      "The SFTP server at sftp.example.org port 22 did not complete the connection within 30 seconds.",
      "The SFTP server refused the password for user ana.",
      "The SFTP server refused the key for user ana.",
      "The SFTP server refused the password and the key for user ana.",
      "The SFTP server refused to sign in user ana, and this run has no password or key to offer.",
      "The connection to the SFTP server ended during the sign-in for user ana.",
      "The SFTP server did not finish the sign-in for user ana within 30 seconds.",
      "The connection to the SFTP server ended during the sign-in for user ana.",
      "The folder /exchange/county does not exist on the SFTP server.",
      "The SFTP server accepts no key exchange this device can perform: its crypto provider offers no X25519.",
      "The SFTP server did not complete the connection within 30 seconds, so no SFTP session was established.",
      "The SFTP server accepted this connection's key and then did not start SFTP within 1.5 seconds, so no SFTP session was established.",
      "The SFTP server could not create the lock file, and no file is there, so the server failed rather than your partner taking the lock first.",
      "The path /data/drop/alcove-hello.json in the exchange folder is not a regular file, so this run did not open it.",
      "This side keeps the exchange files after the exchange and your partner's run deletes them, so the exchange stopped before any of your data was sent.",
      "This side keeps the exchange files after the exchange and your partner's run deletes them, so the exchange stopped before any of your data was sent.",
      "Your partner's run keeps the exchange files after the exchange and this side deletes them, so the exchange stopped before any of your data was sent.",
      "This side starts the exchange without a lock file and your partner's run uses one, so the exchange stopped before any of your data was sent.",
      "Your partner's run starts the exchange without a lock file and this side uses one, so the exchange stopped before any of your data was sent.",
    ]);
    expect(SFTP_HOST_KEY_NOT_TRUSTED_REMEDY).not.toMatch(/--|_/);
    expect(SFTP_LOCK_FILE_NOT_CREATED_REMEDY).not.toMatch(/--|_/);
  });

  test("an undelivered result reads as expected", () => {
    expect(
      [
        ...SAMPLES["result-not-delivered"],
        ...SAMPLES["result-file-not-written"],
      ].map((cause) => failureCauseSentence(cause)),
    ).toEqual([
      "Nothing more of the result left the process for 1 minute, so the reader has stopped taking it and what is past that point is lost.",
      "The result could not be written to stdout, so what is past the point it stopped is lost.",
      "The results file could not be written in the folder /work/results.",
    ]);
  });

  test("a terms change not taken reads as expected", () => {
    expect(
      SAMPLES["terms-change-not-taken"].map((cause) =>
        failureCauseSentence(cause),
      ),
    ).toEqual([
      "This run is not attended (no terminal on stdin), so it did not take on your partner's linkage terms, wrote them beside the configuration, and stopped before any linkage key or payload was sent.",
      "Your partner's linkage terms differ from yours in the linkage fields, keys, algorithm, strategy, or output direction, which this run was prepared under, or in your partner's deduplicate, which a run does not take on, so this run wrote them beside the configuration and stopped before any linkage key or payload was sent.",
      "Your partner's linkage terms would leave the configuration unable to load (its linkage_terms.payload term would be invalid), so the exchange stopped before any linkage key or payload was sent and the configuration was not changed.",
      "You did not accept your partner's linkage terms, so the exchange stopped before any linkage key or payload was sent and the configuration was not changed.",
    ]);
  });

  test("declined payload columns read as expected", () => {
    expect(
      SAMPLES["payload-columns-declined"].map((cause) =>
        failureCauseSentence(cause),
      ),
    ).toEqual([
      "You did not accept the payload columns your partner declares it sends you, so the exchange stopped before sending any of your linkage keys or payload.",
      "You did not accept the payload columns your partner declares it sends you, so the exchange stopped before sending any of your linkage keys or payload, and no configuration was written.",
      "You did not accept the payload columns your partner declares it sends you, so the exchange stopped before sending any of your linkage keys or payload, and no columns you receive were recorded in the configuration.",
    ]);
  });

  test("a wait that reached its limit and a refused rename read as expected", () => {
    expect(
      SAMPLES["inactivity-limit-reached"].map((cause) =>
        failureCauseSentence(cause),
      ),
    ).toEqual([
      "No message arrived from your partner within 2 minutes, so they appear to have gone silent.",
      "No message arrived from your partner within 30 seconds, so they appear to have gone silent.",
      "No message arrived from your partner within 2 minutes, and no partner was confirmed: the hello file found at start may be left over.",
      "Your partner did not take this side's last message within 8 hours, the wait set from the two parties' record counts.",
      "A file operation got no answer within 1 hour, so the exchange stopped waiting for it.",
    ]);
    expect(failureCauseSentence({ kind: "rename-refused" })).toBe(
      "A file this side wrote under a temporary name could not be renamed into place, so the server may not allow renames.",
    );
  });

  test("payload columns not recorded read as expected", () => {
    expect(failureCauseSentence({ kind: "payload-columns-not-recorded" })).toBe(
      "The run could not record in the configuration the payload columns your partner declares it sends you, so it stopped before any linkage key or payload was sent.",
    );
  });

  test("a memory shortfall reads as expected", () => {
    expect(
      SAMPLES["memory-shortfall"].map((cause) => failureCauseSentence(cause)),
    ).toEqual([
      "The 40,000,000 CSV records this command reads need at least 5.76 GB of heap, more than this process's limit of 4.40 GB, so it stopped.",
      "Your partner's message is 52.4 MB and needs about 3.00 GB of memory to process, but this machine has 1.00 GB available now, so the exchange stopped.",
    ]);
  });

  test("blank matching columns read as expected", () => {
    expect(
      SAMPLES["matching-column-blank"].map((cause) =>
        failureCauseSentence(cause),
      ),
    ).toEqual([
      'Column "ssn" produces no Social Security number in any row, so it cannot be used for matching, and nothing was sent to your partner.',
      'Column "Client SSN" produces no Social Security number and column "phone" produces no phone number in any row, so they cannot be used for matching, and nothing was sent to your partner.',
      'Column "ssn" produces no Social Security number, ' +
        'column "ssn4" produces no last 4 digits of a Social Security number, ' +
        'column "common_id" produces no common ID, ' +
        'column "first_name" produces no first name, ' +
        'column "last_name" produces no last name, ' +
        'column "date_of_birth" produces no date of birth, ' +
        'column "phone_number" produces no phone number, ' +
        'column "email_address" produces no email address, ' +
        'column "street_number" produces no street number, ' +
        'column "street_name" produces no street name, ' +
        'column "unit" produces no apartment or unit number, ' +
        'column "city" produces no city, ' +
        'column "zip_code" produces no ZIP code, ' +
        'column "state" produces no state, and ' +
        'column "county" produces no county in any row, so they cannot be used for matching, and nothing was sent to your partner.',
      'Column "ssn" holds only the last four digits of a Social Security number, so the keys that need the full number would find nothing, and nothing was sent to your partner.',
      'Column "phone" produces no phone number in any row, so it cannot be used for matching, and columns "ssn" and "spouse" hold only the last four digits of a Social Security number, so the keys that need the full number would find nothing, and nothing was sent to your partner.',
    ]);
  });

  test("a last message the partner did not confirm reads as expected", () => {
    expect(
      SAMPLES["final-message-unconfirmed"].map((cause) =>
        failureCauseSentence(cause),
      ),
    ).toEqual([
      "Your partner did not confirm receiving your last message before the wait for them ran out, so their exchange may have ended without it.",
      "The connection closed before your partner confirmed receiving your last message, so they may or may not have received it.",
    ]);
  });

  test("a relay remedy names a clock step only for a refusal this side's own clock can explain", () => {
    expect(relayProofExpiredRemedy({ kind: "relay-proof-expired" })).toMatch(
      /^Correct this device's clock/,
    );
    for (const relayClock of RELAY_CLOCKS)
      expect(
        relayProofExpiredRemedy({ kind: "relay-proof-expired", relayClock }),
      ).not.toMatch(/clock/);
  });

  test("a relay that takes no message is the partner's to check where their invitation named it, and otherwise its operator's", () => {
    for (const failure of ["refused-message", "unexpected-message"] as const) {
      const cause = { kind: "relay-connection-failed", failure } as const;
      expect(
        relayConnectionFailedRemedy({ ...cause, relaySource: "invitation" }),
      ).toBe(
        "The relay came from your partner's invitation. Ask them to check it " +
          "or to send a new invitation.",
      );
      expect(relayConnectionFailedRemedy(cause)).toBe(
        "Run the exchange again; if it fails the same way, ask whoever runs " +
          "the relay to check it.",
      );
    }
  });

  test("a relay from the invitation that was not reached is the partner's to check", () => {
    const step =
      "Check that this device can reach the WebSocket relay, then run the " +
      "exchange again; if it keeps failing, ask ";
    for (const cause of [
      { kind: "relay-connection-failed", failure: "no-connection" },
      { kind: "relay-connection-failed", failure: "lost", closeCode: 1006 },
    ] as const) {
      expect(
        relayConnectionFailedRemedy({ ...cause, relaySource: "invitation" }),
      ).toBe(`${step}your partner to check the relay.`);
      for (const other of [cause, { ...cause, relaySource: "own" as const }])
        expect(relayConnectionFailedRemedy(other)).toBe(
          `${step}whoever runs that relay to check it.`,
        );
    }
  });

  test("the remedies the apps share for the run-ending refusals name no setting", () => {
    expect(PARTNER_STOPPED_AT_MATCHING_REMEDY).toBe(
      "Make sure you both run the current version of Alcove, then run the exchange again.",
    );
    expect(CLEAN_DIRECTORY_RESTART_REMEDY).toBe(
      "Re-run the exchange in a clean directory; both parties must start the new exchange fresh.",
    );
  });

  test("the single-pass remedy names the party whose data is over the limit", () => {
    const local =
      "Reduce the record count or split the dataset into smaller batches, " +
      "or agree on new terms with fewer linkage keys with your partner.";
    const fanOut =
      " Removing a step that splits values or expands a key also lowers the count.";
    const cascade = (condition = "") =>
      ` The two of you can also agree on new terms that try one key at a time${condition}. That finds the same matches in more round trips, so it is slower over a shared folder or SFTP.`;
    expect(
      SAMPLES["single-pass-over-limit"].map((cause) =>
        singlePassOverLimitRemedy(cause),
      ),
    ).toEqual([
      local,
      local +
        fanOut +
        cascade(", if your partner's file is not too large for that either"),
      local + fanOut,
      "Ask your partner to reduce their record count or split their dataset. Your partner can also remove a step that splits values or expands a key.",
      `${local} Ask your partner to reduce their record count or split their dataset too.${cascade()}`,
      "To shrink it, either party can reduce its record count or split its dataset into smaller batches, or the two parties can agree on new terms with fewer linkage keys.",
      local,
      local,
    ]);
    expect(MATCHES_OVER_LIMIT_REMEDY).toBe(
      "This usually means many records on both sides share a key value. Use a more distinctive key or split the data into smaller batches.",
    );
  });

  test.each(["yes", 1, false, null])(
    "a cascadeFits of %j is dropped and its cause kept",
    (cascadeFits) => {
      const [browser, , , , slots] = SAMPLES["single-pass-over-limit"];
      expect(failureCauseFromUntrusted({ ...browser, cascadeFits })).toEqual(
        browser,
      );
      const { cascadeFits: stated, ...rest } = slots as {
        cascadeFits?: true;
      };
      expect(stated).toBe(true);
      expect(failureCauseFromUntrusted({ ...rest, cascadeFits })).toEqual(rest);
    },
  );

  test("the set-size remedy names the command-line application only for a first round over the partner's ceiling", () => {
    const split =
      "Split the input into smaller files and run one exchange for each.";
    expect(
      SAMPLES["set-over-limit"].map((cause) => setOverLimitRemedy(cause)),
    ).toEqual([
      split,
      split,
      split,
      `${split.slice(0, -1)}, or ask your partner to run the exchange with the command-line application.`,
      split,
      split,
      split,
      split,
    ]);
  });

  test("a set-size refusal is a RoundSetLimitError stating its sentence, its reason read from the limit", () => {
    const failure = new RangeError("Map maximum size exceeded");
    const [overMaximum, , , overCeiling] = SAMPLES["set-over-limit"];
    const uncounted = SAMPLES["set-over-limit"][6];
    const reasons = [overMaximum, overCeiling, uncounted].map((cause) => {
      const err = setOverLimitError(cause, { cause: failure });
      expect(err).toBeInstanceOf(RoundSetLimitError);
      expect(err.message).toBe(failureCauseSentence(cause));
      expect(err.cause).toBe(failure);
      expect(failureCauseOf(err)).toBe(cause);
      expect(statesItsOwnNextStep(err, { ownOnly: true })).toBe(true);
      return err.reason;
    });
    expect(reasons).toEqual([
      "over-set-maximum",
      "over-partner-ceiling",
      "uncounted",
    ]);
  });

  test("the registrar remedy names no setting or file for any class", () => {
    expect(
      SAMPLES["relay-registrar-unreachable"].map((cause) =>
        relayRegistrarUnreachableRemedy(cause),
      ),
    ).toEqual([
      "This device needs outbound access to relay.example.org on TCP port 8443: if this network allows only some ports out, have that port opened or run from a network that allows it.",
      "This device needs outbound access to relay.example.org on TCP port 8443: if this network allows only some ports out, have that port opened or run from a network that allows it.",
      "Check the registrar address this exchange is configured with and that this device's DNS resolves relay.example.org, then run again.",
      "The registrar did not complete the request: ask whoever runs the relay to check that its registrar is running and reachable from this network, then run again.",
      "The registrar did not complete the request: ask whoever runs the relay to check that its registrar is running and reachable from this network, then run again.",
    ]);
  });

  test("a path is composed raw, for the display sink to escape", () => {
    const path = "/data/a\nb";
    expect(
      failureCauseSentence({ kind: "folder-missing", path, code: "ENOENT" }),
    ).toContain(path);
  });
});

describe("formatWaitDuration", () => {
  test.each([
    [150, "0.15 seconds"],
    [1_000, "1 second"],
    [80_000, "80 seconds"],
    [60_000, "1 minute"],
    [600_000, "10 minutes"],
    [3_600_000, "1 hour"],
    [7_200_000, "2 hours"],
    [90_000, "90 seconds"],
    [0, "0 seconds"],
    [86_400_000, "24 hours"],
    [4_500_000, "75 minutes"],
    [1_234_500, "1,234.5 seconds"],
    [3_600_000_000, "1,000 hours"],
  ])("%d ms is %s", (ms, text) => {
    expect(formatWaitDuration(ms)).toBe(text);
  });
});

test.each([
  [3_587_000, "within 1 hour."],
  [3_300_000, "within 55 minutes."],
  [875_000, "within 15 minutes."],
  [599_000, "within 599 seconds."],
  [90_000, "within 90 seconds."],
])("a partner-never-arrived wait of %d ms reads %s", (waitedMs, text) => {
  expect(
    failureCauseSentence({
      kind: "partner-never-arrived",
      channel: "sftp",
      waitedMs,
    }),
  ).toContain(text);
});

describe("formatFileAge", () => {
  test.each([
    [-5_000, "0 seconds"],
    [999, "0 seconds"],
    [59_999, "59 seconds"],
    [60_000, "1 minute"],
    [119_999, "1 minute"],
    [3 * 3_600_000 + 59_999, "3 hours"],
  ])("%d ms is %s", (ms, text) => {
    expect(formatFileAge(ms)).toBe(text);
  });
});

describe("the failure-cause tag", () => {
  const cause: FailureCause = {
    kind: "folder-missing",
    path: "/data/drop",
    code: "ENOENT",
  };

  test("is read off the error itself and through its cause chain", () => {
    const tagged = markFailureCause(new Error("inner"), cause);
    expect(failureCauseOf(tagged)).toBe(cause);
    const outer = new Error("outer", {
      cause: new Error("middle", { cause: tagged }),
    });
    expect(failureCauseOf(outer)).toBe(cause);
  });

  test("leaves the message and class alone", () => {
    class Custom extends Error {}
    const tagged = markFailureCause(new Custom("unchanged"), cause);
    expect(tagged).toBeInstanceOf(Custom);
    expect(tagged.message).toBe("unchanged");
  });

  test("is absent from an untagged chain, including a cyclic one", () => {
    const a = new Error("a");
    const b = new Error("b", { cause: a });
    (a as { cause?: unknown }).cause = b;
    expect(failureCauseOf(b)).toBeUndefined();
    expect(failureCauseOf("not an error")).toBeUndefined();
  });

  test("failureCauseError states the sentence and holds the cause", () => {
    const err = failureCauseError(cause);
    expect(err.message).toBe(failureCauseSentence(cause));
    expect(failureCauseOf(err)).toBe(cause);
  });
});

describe("failureCauseFromUntrusted", () => {
  test("lists every kind the catalog declares", () => {
    expect([...FAILURE_CAUSE_KINDS].sort()).toEqual(
      Object.keys(SAMPLES).sort(),
    );
  });

  test.each(allSamples.map((cause) => [JSON.stringify(cause), cause]))(
    "rebuilds %s unchanged",
    (_, cause) => {
      expect(failureCauseFromUntrusted(cause)).toEqual(cause);
    },
  );

  test("keeps the facts its kind holds and drops every other key", () => {
    expect(
      failureCauseFromUntrusted({
        kind: "partner-never-arrived",
        channel: "filedrop",
        path: "/elsewhere",
        extra: { nested: true },
      }),
    ).toEqual({ kind: "partner-never-arrived", channel: "filedrop" });
  });

  test("keeps a suggested heap on an own-input shortfall only", () => {
    expect(
      failureCauseFromUntrusted({
        kind: "memory-shortfall",
        check: "partner-message",
        messageBytes: 52_428_800,
        needBytes: 3_000_000_000,
        availableBytes: 1_000_000_000,
        suggestedHeapMiB: 4096,
      }),
    ).toEqual({
      kind: "memory-shortfall",
      check: "partner-message",
      messageBytes: 52_428_800,
      needBytes: 3_000_000_000,
      availableBytes: 1_000_000_000,
    });
  });

  test("rebuilds an uncounted set-size cause from its stage and limit alone", () => {
    expect(
      failureCauseFromUntrusted({
        kind: "set-over-limit",
        stage: "after-terms",
        limit: "uncounted",
        valueCount: 12,
        scope: "first-key",
      }),
    ).toEqual({
      kind: "set-over-limit",
      stage: "after-terms",
      limit: "uncounted",
    });
  });

  test("rebuilds an ignored hello from its age and window alone", () => {
    expect(
      failureCauseFromUntrusted({
        kind: "partner-never-arrived",
        ignoredHello: { ageMs: 120_000, windowMs: 60_000, name: "p1-hello" },
      }),
    ).toEqual({
      kind: "partner-never-arrived",
      ignoredHello: { ageMs: 120_000, windowMs: 60_000 },
    });
  });

  // An older build rebuilt this kind from channel and waitedMs alone, so the
  // shared-name fact it did not know was dropped with the cause kept; a fact
  // added after this build is dropped the same way.
  test("drops a fact added after this build and keeps the cause", () => {
    expect(
      failureCauseFromUntrusted({
        kind: "partner-never-arrived",
        channel: "sftp",
        waitedMs: 90_000,
        sharedName: true,
        laterFact: "unknown to this build",
      }),
    ).toEqual({
      kind: "partner-never-arrived",
      channel: "sftp",
      waitedMs: 90_000,
      sharedName: true,
    });
  });

  test.each([
    ["an unknown kind", { kind: "partner-refused" }],
    ["a kind of the wrong type", { kind: 1 }],
    ["no kind", { channel: "filedrop" }],
    ["an inherited kind name", { kind: "toString" }],
    [
      "a channel off the list",
      { kind: "partner-never-arrived", channel: "carrier-pigeon" },
    ],
    ["a negative wait", { kind: "partner-never-arrived", waitedMs: -1 }],
    ["a fractional wait", { kind: "partner-never-arrived", waitedMs: 1.5 }],
    ["a wait as text", { kind: "partner-never-arrived", waitedMs: "90000" }],
    [
      "a shared name stated false",
      { kind: "partner-never-arrived", sharedName: false },
    ],
    [
      "a shared name as text",
      { kind: "partner-never-arrived", sharedName: "true" },
    ],
    [
      "an ignored hello stated true",
      { kind: "partner-never-arrived", ignoredHello: true },
    ],
    [
      "an ignored hello as a list",
      { kind: "partner-never-arrived", ignoredHello: [1, 2] },
    ],
    [
      "an ignored hello with no window",
      { kind: "partner-never-arrived", ignoredHello: { ageMs: 1 } },
    ],
    [
      "an ignored hello with a negative age",
      {
        kind: "partner-never-arrived",
        ignoredHello: { ageMs: -1, windowMs: 1 },
      },
    ],
    [
      "an ignored hello with a fractional window",
      {
        kind: "partner-never-arrived",
        ignoredHello: { ageMs: 1, windowMs: 0.5 },
      },
    ],
    ["a folder with no path", { kind: "folder-missing", code: "ENOENT" }],
    [
      "a folder code off the list",
      { kind: "folder-missing", path: "/data", code: "EACCES" },
    ],
    [
      "a registrar with no host",
      {
        kind: "relay-registrar-unreachable",
        port: 443,
        failure: "no-answer",
        timedOutMs: 1,
      },
    ],
    [
      "a registrar host that is empty",
      {
        kind: "relay-registrar-unreachable",
        host: "",
        port: 443,
        failure: "no-answer",
        timedOutMs: 1,
      },
    ],
    [
      "a registrar host that is not text",
      {
        kind: "relay-registrar-unreachable",
        host: 7,
        port: 443,
        failure: "no-answer",
        timedOutMs: 1,
      },
    ],
    [
      "a registrar port of zero",
      {
        kind: "relay-registrar-unreachable",
        host: "r",
        port: 0,
        failure: "no-answer",
        timedOutMs: 1,
      },
    ],
    [
      "a registrar port past 65535",
      {
        kind: "relay-registrar-unreachable",
        host: "r",
        port: 65536,
        failure: "no-answer",
        timedOutMs: 1,
      },
    ],
    [
      "a fractional registrar port",
      {
        kind: "relay-registrar-unreachable",
        host: "r",
        port: 443.5,
        failure: "no-answer",
        timedOutMs: 1,
      },
    ],
    [
      "a registrar port as text",
      {
        kind: "relay-registrar-unreachable",
        host: "r",
        port: "443",
        failure: "no-answer",
        timedOutMs: 1,
      },
    ],
    [
      "a registrar failure class off the list",
      {
        kind: "relay-registrar-unreachable",
        host: "r",
        port: 443,
        failure: "refused",
        code: "ECONNREFUSED",
      },
    ],
    [
      "a registrar with no failure class",
      {
        kind: "relay-registrar-unreachable",
        host: "r",
        port: 443,
        code: "ECONNREFUSED",
      },
    ],
    [
      "a no-connection code from another class",
      {
        kind: "relay-registrar-unreachable",
        host: "r",
        port: 443,
        failure: "no-connection",
        code: "ENOTFOUND",
      },
    ],
    [
      "a name-not-resolved code from another class",
      {
        kind: "relay-registrar-unreachable",
        host: "r",
        port: 443,
        failure: "name-not-resolved",
        code: "ECONNREFUSED",
      },
    ],
    [
      "a no-answer code off the list",
      {
        kind: "relay-registrar-unreachable",
        host: "r",
        port: 443,
        failure: "no-answer",
        code: "ETIMEDOUT",
      },
    ],
    [
      "a no-answer with both a code and a timeout",
      {
        kind: "relay-registrar-unreachable",
        host: "r",
        port: 443,
        failure: "no-answer",
        code: "ECONNRESET",
        timedOutMs: 1,
      },
    ],
    [
      "a no-answer with neither a code nor a timeout",
      {
        kind: "relay-registrar-unreachable",
        host: "r",
        port: 443,
        failure: "no-answer",
      },
    ],
    [
      "a fractional registrar timeout",
      {
        kind: "relay-registrar-unreachable",
        host: "r",
        port: 443,
        failure: "no-answer",
        timedOutMs: 1.5,
      },
    ],
    [
      "a negative registrar timeout",
      {
        kind: "relay-registrar-unreachable",
        host: "r",
        port: 443,
        failure: "no-answer",
        timedOutMs: -1,
      },
    ],
    [
      "a set-size cause with no stage",
      { kind: "set-over-limit", limit: "uncounted" },
    ],
    [
      "a set-size stage off the list",
      { kind: "set-over-limit", stage: "mid-round", limit: "uncounted" },
    ],
    [
      "a set-size limit off the list",
      { kind: "set-over-limit", stage: "in-round", limit: "memory" },
    ],
    [
      "a set-size count with no limit figure",
      {
        kind: "set-over-limit",
        stage: "in-round",
        limit: "set-maximum",
        valueCount: 3,
      },
    ],
    [
      "a fractional set-size count",
      {
        kind: "set-over-limit",
        stage: "in-round",
        limit: "partner-ceiling",
        valueCount: 3.5,
        limitValues: 2,
      },
    ],
    [
      "a set-size scope off the list",
      {
        kind: "set-over-limit",
        stage: "after-terms",
        limit: "set-maximum",
        valueCount: 3,
        limitValues: 2,
        scope: "every-round",
      },
    ],
    [
      "a single-pass limit off the list",
      { kind: "single-pass-over-limit", limit: "memory", limitValues: 1 },
    ],
    [
      "a browser dataset with no key count",
      {
        kind: "single-pass-over-limit",
        limit: "browser-dataset",
        recordCount: 1,
      },
    ],
    [
      "a browser dataset whose fan-out is false",
      {
        kind: "single-pass-over-limit",
        limit: "browser-dataset",
        recordCount: 1,
        linkageKeyCount: 1,
        fansOut: false,
      },
    ],
    [
      "a value-slot count no party breaches",
      {
        kind: "single-pass-over-limit",
        limit: "value-slots",
        local: { effectiveKeyCount: 1, recordCount: 2 },
        partner: { effectiveKeyCount: 1, recordCount: 2 },
        limitSlots: 2,
      },
    ],
    [
      "a value-slot party with a negative record count",
      {
        kind: "single-pass-over-limit",
        limit: "value-slots",
        local: { effectiveKeyCount: 1, recordCount: -3 },
        partner: { effectiveKeyCount: 1, recordCount: 3 },
        limitSlots: 2,
      },
    ],
    [
      "a value-slot party as a list",
      {
        kind: "single-pass-over-limit",
        limit: "value-slots",
        local: [1, 3],
        partner: { effectiveKeyCount: 1, recordCount: 3 },
        limitSlots: 2,
      },
    ],
    [
      "a single-pass frame off the list",
      {
        kind: "single-pass-over-limit",
        limit: "frame",
        frame: "table",
        frameBytes: 2,
        limitBytes: 1,
      },
    ],
    [
      "a fractional distinct-value limit",
      {
        kind: "single-pass-over-limit",
        limit: "distinct-values",
        limitValues: 1.5,
      },
    ],
    [
      "a matched list off the list",
      { kind: "matches-over-limit", list: "pairs" },
    ],
    [
      "a resolved table with no limit figure",
      { kind: "matches-over-limit", list: "resolved", matchCount: 3 },
    ],
    [
      "a shared-secret problem off the list",
      { kind: "shared-secret-unusable", problem: "revoked" },
    ],
    [
      "an expired secret with an empty expiry",
      {
        kind: "shared-secret-unusable",
        problem: "expired",
        expires: "",
        stage: "before-handshake",
      },
    ],
    [
      "an expired secret with a numeric expiry",
      {
        kind: "shared-secret-unusable",
        problem: "expired",
        expires: 1_783_539_120_000,
        stage: "before-handshake",
      },
    ],
    [
      "an expired secret with no stage",
      {
        kind: "shared-secret-unusable",
        problem: "expired",
        expires: "2026-07-08T19:32:00Z",
      },
    ],
    [
      "a key file problem off the list",
      {
        kind: "key-file-unusable",
        path: "/data/.alcove.key",
        problem: "expired",
      },
    ],
    [
      "a key file problem with an empty path",
      { kind: "key-file-unusable", path: "", problem: "missing" },
    ],
    [
      "an unreadable key file whose refused access is not a mark",
      {
        kind: "key-file-unusable",
        path: "/data/.alcove.key",
        problem: "unreadable",
        accessRefused: "EACCES",
      },
    ],
    [
      "a refused certificate off the list",
      { kind: "partner-refused-certificate", certificate: "unverified" },
    ],
    [
      "a refused certificate with no state",
      { kind: "partner-refused-certificate" },
    ],
    [
      "a message write failure off the list",
      { kind: "message-write-unconfirmed", failure: "write-refused" },
    ],
    [
      "a spent sequence number with no number",
      { kind: "message-write-unconfirmed", failure: "sequence-spent" },
    ],
    [
      "a negative spent sequence number",
      { kind: "message-write-unconfirmed", failure: "sequence-spent", seq: -1 },
    ],
    [
      "an unread-message bound off the list",
      { kind: "unread-messages-over-limit", limit: "frames", limitBytes: 1 },
    ],
    [
      "an unread-byte bound with the other bound's fact",
      { kind: "unread-messages-over-limit", limit: "bytes", limitMessages: 1 },
    ],
    [
      "a fractional unread-message bound",
      {
        kind: "unread-messages-over-limit",
        limit: "messages",
        limitMessages: 1.5,
      },
    ],
    [
      "a coordination-server failure off the list",
      { kind: "coordination-server-connection-failed", failure: "refused" },
    ],
    [
      "a coordination-server wait that is not true",
      {
        kind: "coordination-server-connection-failed",
        failure: "closed",
        waiting: false,
      },
    ],
    [
      "an unconfirmed registration with no duration",
      {
        kind: "coordination-server-connection-failed",
        failure: "no-confirmation",
      },
    ],
    [
      "a role held at a server off the list",
      { kind: "role-taken", at: "turn" },
    ],
    [
      "a fractional role hold",
      { kind: "role-taken", at: "relay", heldMs: 1.5 },
    ],
    [
      "a certificate check off the list",
      { kind: "coordination-certificate-unverified", check: "expired" },
    ],
    [
      "a partner who left a server off the list",
      { kind: "partner-left-before-start" },
    ],
    [
      "no direct connection without what the run had of a relay",
      { kind: "no-direct-connection" },
    ],
    [
      "no direct connection with a relay off the list",
      { kind: "no-direct-connection", relay: "turn:relay.example.org" },
    ],
    [
      "a refused TURN key from a provider off the list",
      { kind: "turn-key-refused", provider: "acme", status: 401 },
    ],
    [
      "a refused TURN key with a status off the list",
      { kind: "turn-key-refused", provider: "cloudflare", status: 500 },
    ],
    [
      "a refused TURN key with its status as text",
      { kind: "turn-key-refused", provider: "cloudflare", status: "401" },
    ],
    [
      "a TURN credential not issued for a reason off the list",
      {
        kind: "turn-credential-not-minted",
        provider: "cloudflare",
        failure: "invalid key: placeholder-turn-api-token",
      },
    ],
    [
      "a TURN credential refusal with no status",
      {
        kind: "turn-credential-not-minted",
        provider: "cloudflare",
        failure: "refused",
      },
    ],
    [
      "a TURN credential refusal with a fractional status",
      {
        kind: "turn-credential-not-minted",
        provider: "cloudflare",
        failure: "refused",
        status: 500.5,
      },
    ],
    [
      "an unanswered TURN mint with no duration",
      {
        kind: "turn-credential-not-minted",
        provider: "cloudflare",
        failure: "no-answer",
      },
    ],
    [
      "a TURN credential not issued with no provider",
      { kind: "turn-credential-not-minted", failure: "no-connection" },
    ],
    [
      "a relay key registration failure off the list",
      { kind: "relay-key-not-registered", failure: "refused" },
    ],
    [
      "a relay key registration whose retry is not true",
      {
        kind: "relay-key-not-registered",
        failure: "not-confirmed",
        nextRunRetries: false,
      },
    ],
    [
      "a relay key state off the list",
      { kind: "relay-key-refused", state: "revoked" },
    ],
    [
      "a refused relay key whose relay's source is off the list",
      {
        kind: "relay-key-refused",
        state: "other-key",
        relaySource: "partner",
      },
    ],
    [
      "a relay clock off the list",
      { kind: "relay-proof-expired", relayClock: "skewed" },
    ],
    [
      "a relay connection failure off the list",
      { kind: "relay-connection-failed", failure: "refused" },
    ],
    [
      "a relay source off the list",
      {
        kind: "relay-connection-failed",
        relaySource: "partner",
        failure: "full",
      },
    ],
    [
      "a lost relay connection with a relay source off the list",
      {
        kind: "relay-connection-failed",
        relaySource: null,
        failure: "lost",
        closeCode: 1006,
      },
    ],
    [
      "a lost relay connection with no close code",
      { kind: "relay-connection-failed", failure: "lost" },
    ],
    [
      "a lost relay connection with a fractional close code",
      { kind: "relay-connection-failed", failure: "lost", closeCode: 1006.5 },
    ],
    [
      "a lost relay connection whose close code is text",
      { kind: "relay-connection-failed", failure: "lost", closeCode: "1006" },
    ],
    [
      "a changed host key whose fingerprint is not one",
      { kind: "sftp-host-key-changed", presented: "SHA256:trust me" },
    ],
    [
      "a changed host key with no fingerprint",
      { kind: "sftp-host-key-changed" },
    ],
    [
      "an unreached SFTP server with no host",
      {
        kind: "sftp-server-unreachable",
        port: 22,
        failure: "no-connection",
        code: "ECONNREFUSED",
      },
    ],
    [
      "an unreached SFTP server that reset the connection",
      {
        kind: "sftp-server-unreachable",
        host: "sftp.example.org",
        port: 22,
        failure: "no-answer",
        code: "ECONNRESET",
      },
    ],
    [
      "a refused SFTP sign-in with no user",
      { kind: "sftp-sign-in-refused", credential: "password" },
    ],
    [
      "a refused SFTP sign-in whose credential is off the list",
      {
        kind: "sftp-sign-in-refused",
        username: "ana",
        credential: "hunter2",
      },
    ],
    [
      "an unfinished SFTP sign-in with no user",
      { kind: "sftp-sign-in-unfinished", credential: "password" },
    ],
    [
      "an unfinished SFTP sign-in whose credential is off the list",
      {
        kind: "sftp-sign-in-unfinished",
        username: "ana",
        credential: "hunter2",
      },
    ],
    [
      "an unfinished SFTP sign-in whose timeout is no number",
      {
        kind: "sftp-sign-in-unfinished",
        username: "ana",
        timedOutMs: "30000",
      },
    ],
    [
      "a missing SFTP folder with an empty path",
      { kind: "sftp-folder-missing", path: "" },
    ],
    [
      "an SFTP answer shape off the list",
      { kind: "sftp-server-not-ssh", answer: "non-ssh", shape: "ftp" },
    ],
    [
      "a closed SFTP answer with a shape",
      {
        kind: "sftp-server-not-ssh",
        answer: "closed-unanswered",
        shape: "http",
      },
    ],
    [
      "a key exchange with no primitive missing",
      { kind: "sftp-key-exchange-unsupported", missing: [] },
    ],
    [
      "a key-exchange primitive off the list",
      { kind: "sftp-key-exchange-unsupported", missing: ["X448"] },
    ],
    [
      "a key-exchange primitive named twice",
      { kind: "sftp-key-exchange-unsupported", missing: ["X25519", "X25519"] },
    ],
    [
      "an SFTP connect phase off the list",
      { kind: "sftp-connect-timed-out", phase: "auth", timedOutMs: 1_000 },
    ],
    [
      "an SFTP connect timeout with no wait",
      { kind: "sftp-connect-timed-out", phase: "handshake" },
    ],
    [
      "an exchange file with an empty path",
      { kind: "exchange-file-not-regular", path: "" },
    ],
    [
      "a file-handling setting off the list",
      { kind: "file-handling-mismatch", setting: "peer-id", thisSideOn: true },
    ],
    [
      "a file-handling mismatch on a channel with no folders",
      {
        kind: "file-handling-mismatch",
        setting: "retain-files",
        thisSideOn: true,
        channel: "webrtc",
      },
    ],
    [
      "separate folders that are not",
      {
        kind: "file-handling-mismatch",
        setting: "retain-files",
        thisSideOn: true,
        separateFolders: false,
      },
    ],
    [
      "kept files that are not",
      { kind: "other-run-files-at-entry", keptFiles: false },
    ],
    [
      "kept files under this side's name that are not",
      { kind: "shared-name-at-entry", keptFiles: "yes" },
    ],
    [
      "a file-handling value that is not a boolean",
      {
        kind: "file-handling-mismatch",
        setting: "retain-files",
        thisSideOn: "true",
      },
    ],
    [
      "an undelivered result's failure off the list",
      { kind: "result-not-delivered", failure: "file-not-written" },
    ],
    [
      "a stalled result with no wait",
      { kind: "result-not-delivered", failure: "stalled" },
    ],
    [
      "a stalled result with a negative wait",
      { kind: "result-not-delivered", failure: "stalled", timedOutMs: -1 },
    ],
    [
      "a stalled result with a fractional wait",
      { kind: "result-not-delivered", failure: "stalled", timedOutMs: 1.5 },
    ],
    [
      "a failed result write with a wait",
      {
        kind: "result-not-delivered",
        failure: "write-failed",
        timedOutMs: 60_000,
      },
    ],
    [
      "a results file not written, with an empty folder path",
      { kind: "result-file-not-written", path: "" },
    ],
    [
      "a terms change's reason off the list",
      { kind: "terms-change-not-taken", reason: "timed-out" },
    ],
    [
      "a terms change that would not load with no term",
      { kind: "terms-change-not-taken", reason: "would-not-load" },
    ],
    [
      "a terms change whose term is not a configuration key",
      {
        kind: "terms-change-not-taken",
        reason: "would-not-load",
        invalidTerm: "linkage_terms payload\n",
      },
    ],
    [
      "a terms change whose term is too long",
      {
        kind: "terms-change-not-taken",
        reason: "would-not-load",
        invalidTerm: "a".repeat(65),
      },
    ],
    [
      "a declined terms change with a term",
      {
        kind: "terms-change-not-taken",
        reason: "declined",
        invalidTerm: "linkage_terms",
      },
    ],
    [
      "declined payload columns with no configuration fact",
      { kind: "payload-columns-declined" },
    ],
    [
      "declined payload columns with a configuration off the list",
      { kind: "payload-columns-declined", configuration: "deleted" },
    ],
    [
      "a memory shortfall with no check",
      {
        kind: "memory-shortfall",
        needBytes: 1_447_000_000,
        availableBytes: 1_000_000_000,
      },
    ],
    [
      "a memory shortfall whose check is off the list",
      {
        kind: "memory-shortfall",
        check: "worker-heap",
        needBytes: 1_447_000_000,
        availableBytes: 1_000_000_000,
      },
    ],
    [
      "a memory shortfall whose count is not a whole number",
      {
        kind: "memory-shortfall",
        check: "own-input",
        records: "40,000,000",
        needBytes: 5_760_000_000,
        heapLimitBytes: 4_395_630_592,
        suggestedHeapMiB: 35_668,
      },
    ],
    [
      "a memory shortfall whose need is negative",
      {
        kind: "memory-shortfall",
        check: "partner-message",
        messageBytes: 52_428_800,
        needBytes: -1,
        availableBytes: 1_000_000_000,
      },
    ],
    [
      "a heap shortfall with no suggested heap",
      {
        kind: "memory-shortfall",
        check: "own-input",
        records: 2_000_000,
        needBytes: 390_000_000,
        heapLimitBytes: 268_435_456,
      },
    ],
    [
      "a wait for something the catalog does not list",
      { kind: "inactivity-limit-reached", wait: "lunch", waitedMs: 1 },
    ],
    [
      "a wait whose length is not a whole number",
      { kind: "inactivity-limit-reached", wait: "message", waitedMs: 1.5 },
    ],
    [
      "a wait whose limit is not listed",
      {
        kind: "inactivity-limit-reached",
        wait: "message",
        waitedMs: 1,
        limit: "none",
      },
    ],
    [
      "a wait whose unconfirmed hello is text",
      {
        kind: "inactivity-limit-reached",
        wait: "message",
        waitedMs: 1,
        unconfirmedHello: "a-hello-48.json",
      },
    ],
    [
      "a wait whose replaced matching wait is false",
      {
        kind: "inactivity-limit-reached",
        wait: "message",
        waitedMs: 1,
        limit: "setting",
        replacesMatchingWait: false,
      },
    ],
    [
      "a key-exchange timeout whose inactivity limit is false",
      { kind: "key-exchange-timed-out", atInactivityLimit: false },
    ],
    [
      "a heap shortfall whose suggested heap is zero",
      {
        kind: "memory-shortfall",
        check: "own-input",
        records: 2_000_000,
        needBytes: 390_000_000,
        heapLimitBytes: 268_435_456,
        suggestedHeapMiB: 0,
      },
    ],
    [
      "a heap shortfall whose suggested heap is fractional",
      {
        kind: "memory-shortfall",
        check: "own-input",
        records: 2_000_000,
        needBytes: 390_000_000,
        heapLimitBytes: 268_435_456,
        suggestedHeapMiB: 4096.5,
      },
    ],
    [
      "a heap shortfall whose suggested heap is text",
      {
        kind: "memory-shortfall",
        check: "own-input",
        records: 2_000_000,
        needBytes: 390_000_000,
        heapLimitBytes: 268_435_456,
        suggestedHeapMiB: "4096",
      },
    ],
    [
      "a heap shortfall with no heap limit",
      {
        kind: "memory-shortfall",
        check: "own-input",
        records: 2_000_000,
        needBytes: 390_000_000,
      },
    ],
    [
      "blank matching columns naming none",
      { kind: "matching-column-blank", columns: [] },
    ],
    [
      "a blank matching column with no name",
      { kind: "matching-column-blank", columns: [{ name: "", type: "ssn" }] },
    ],
    [
      "blank matching columns with one type off the list",
      {
        kind: "matching-column-blank",
        columns: [
          { name: "ssn", type: "ssn" },
          { name: "id", type: "identifier" },
        ],
      },
    ],
    [
      "a last-four mark that is not true",
      {
        kind: "matching-column-blank",
        columns: [{ name: "ssn", type: "ssn", lastFourOnly: false }],
      },
    ],
    [
      "a last-four mark on another type",
      {
        kind: "matching-column-blank",
        columns: [{ name: "phone", type: "phone_number", lastFourOnly: true }],
      },
    ],
    [
      "a blank matching column that is not an object",
      { kind: "matching-column-blank", columns: ["ssn"] },
    ],
    [
      "an unconfirmed last message with no ending",
      { kind: "final-message-unconfirmed" },
    ],
    [
      "an unconfirmed last message whose ending is off the list",
      { kind: "final-message-unconfirmed", ending: "timed-out" },
    ],
    ["an array", ["partner-never-arrived"]],
    ["a string", "partner-never-arrived"],
    ["null", null],
  ])("refuses %s", (_, value) => {
    expect(failureCauseFromUntrusted(value)).toBeUndefined();
  });
});
