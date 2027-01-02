// One representative cause of each kind in the failure-cause catalog, which
// the CLI's suite and the console's suite both drive through their remedy
// functions, so the same cause is checked to state the catalog's sentence in
// both. Keyed on every kind, so a kind the catalog adds fails to compile here
// until it has a sample.

import type { FailureCauseKind, FailureCauseOfKind } from "../failureCause.ts";

/** One representative failure cause per {@link FailureCauseKind}. */
export const REPRESENTATIVE_FAILURE_CAUSES: {
  readonly [K in FailureCauseKind]: FailureCauseOfKind<K>;
} = {
  "partner-never-arrived": {
    kind: "partner-never-arrived",
    channel: "filedrop",
    waitedMs: 90_000,
  },
  "folder-missing": {
    kind: "folder-missing",
    path: "/data/drop",
    code: "ENOENT",
  },
  "relay-registrar-unreachable": {
    kind: "relay-registrar-unreachable",
    host: "relay.example.org",
    port: 8443,
    failure: "no-connection",
    code: "ECONNREFUSED",
  },
  "relay-key-not-registered": {
    kind: "relay-key-not-registered",
    failure: "other-key",
  },
  "partner-stopped-responding": {
    kind: "partner-stopped-responding",
    silentMs: 120_000,
  },
  "set-over-limit": {
    kind: "set-over-limit",
    stage: "after-terms",
    limit: "partner-ceiling",
    valueCount: 9_000_000,
    limitValues: 8_388_608,
    scope: "first-key",
  },
  "single-pass-over-limit": {
    kind: "single-pass-over-limit",
    limit: "value-slots",
    local: { effectiveKeyCount: 3, recordCount: 400_000 },
    partner: { effectiveKeyCount: 3, recordCount: 2_000_000 },
    limitSlots: 3_000_000,
    partnerFansOut: true,
    cascadeFits: true,
  },
  "matches-over-limit": {
    kind: "matches-over-limit",
    list: "resolved",
    matchCount: 9_000_000,
    limitMatches: 8_388_607,
  },
  "shared-secret-unusable": {
    kind: "shared-secret-unusable",
    problem: "expired",
    expires: "2026-07-08T19:32:00.000Z",
    stage: "before-handshake",
  },
  "key-file-unusable": {
    kind: "key-file-unusable",
    path: "/data/.alcove.key",
    problem: "malformed",
  },
  "partner-not-verified": { kind: "partner-not-verified" },
  "partner-stopped-at-matching": { kind: "partner-stopped-at-matching" },
  "partner-refused-certificate": {
    kind: "partner-refused-certificate",
    certificate: "divergent",
  },
  "message-write-unconfirmed": {
    kind: "message-write-unconfirmed",
    failure: "sequence-spent",
    seq: 4,
  },
  "shared-name-at-entry": { kind: "shared-name-at-entry" },
  "other-run-files-at-entry": { kind: "other-run-files-at-entry" },
  "key-exchange-timed-out": { kind: "key-exchange-timed-out" },
  "inactivity-limit-reached": {
    kind: "inactivity-limit-reached",
    wait: "message",
    waitedMs: 120_000,
    limit: "setting",
  },
  "rename-refused": { kind: "rename-refused" },
  "unread-messages-over-limit": {
    kind: "unread-messages-over-limit",
    limit: "bytes",
    limitBytes: 1_879_048_192,
  },
  "coordination-server-connection-failed": {
    kind: "coordination-server-connection-failed",
    failure: "no-connection",
  },
  "role-taken": { kind: "role-taken", at: "coordination-server" },
  "coordination-key-refused": { kind: "coordination-key-refused" },
  "coordination-certificate-unverified": {
    kind: "coordination-certificate-unverified",
    check: "failed",
  },
  "partner-left-before-start": {
    kind: "partner-left-before-start",
    at: "coordination-server",
  },
  "partner-connection-closed": { kind: "partner-connection-closed" },
  "no-direct-connection": { kind: "no-direct-connection", relay: "none" },
  "turn-key-refused": {
    kind: "turn-key-refused",
    provider: "cloudflare",
    status: 401,
  },
  "turn-credential-not-minted": {
    kind: "turn-credential-not-minted",
    provider: "cloudflare",
    failure: "no-answer",
    timedOutMs: 15_000,
  },
  "relay-key-refused": { kind: "relay-key-refused", state: "not-enrolled" },
  "relay-proof-expired": { kind: "relay-proof-expired" },
  "relay-connection-failed": {
    kind: "relay-connection-failed",
    failure: "partner-dropped",
  },
  "partner-channel-not-reliable": { kind: "partner-channel-not-reliable" },
  "sftp-host-key-not-pinned": { kind: "sftp-host-key-not-pinned" },
  "sftp-host-key-not-trusted": { kind: "sftp-host-key-not-trusted" },
  "sftp-host-key-not-read": { kind: "sftp-host-key-not-read" },
  "sftp-host-key-changed": {
    kind: "sftp-host-key-changed",
    presented: `SHA256:${"A".repeat(43)}`,
  },
  "sftp-server-not-ssh": {
    kind: "sftp-server-not-ssh",
    answer: "non-ssh",
    shape: "http",
  },
  "sftp-connections-refused": { kind: "sftp-connections-refused" },
  "sftp-sessions-cut-off": { kind: "sftp-sessions-cut-off" },
  "sftp-server-unreachable": {
    kind: "sftp-server-unreachable",
    host: "sftp.example.org",
    port: 22,
    failure: "no-connection",
    code: "ECONNREFUSED",
  },
  "sftp-sign-in-refused": {
    kind: "sftp-sign-in-refused",
    username: "ana",
    credential: "password",
  },
  "sftp-sign-in-unfinished": {
    kind: "sftp-sign-in-unfinished",
    username: "ana",
    credential: "password",
  },
  "sftp-folder-missing": {
    kind: "sftp-folder-missing",
    path: "/exchange/county",
  },
  "sftp-key-exchange-unsupported": {
    kind: "sftp-key-exchange-unsupported",
    missing: ["X25519"],
  },
  "sftp-connect-timed-out": {
    kind: "sftp-connect-timed-out",
    phase: "handshake",
    timedOutMs: 30_000,
  },
  "sftp-lock-file-not-created": { kind: "sftp-lock-file-not-created" },
  "exchange-file-not-regular": {
    kind: "exchange-file-not-regular",
    path: "/data/drop/alcove-hello-a.json",
  },
  "file-handling-mismatch": {
    kind: "file-handling-mismatch",
    setting: "retain-files",
    thisSideOn: false,
  },
  "result-not-delivered": {
    kind: "result-not-delivered",
    failure: "stalled",
    timedOutMs: 60_000,
  },
  "result-file-not-written": {
    kind: "result-file-not-written",
    path: "/work/results",
  },
  "terms-change-not-taken": {
    kind: "terms-change-not-taken",
    reason: "would-not-load",
    invalidTerm: "linkage_terms.payload",
  },
  "payload-columns-declined": {
    kind: "payload-columns-declined",
    configuration: "not-recorded",
  },
  "payload-columns-not-recorded": {
    kind: "payload-columns-not-recorded",
  },
  "memory-shortfall": {
    kind: "memory-shortfall",
    check: "partner-message",
    messageBytes: 480_000_000,
    needBytes: 1_920_000_000,
    availableBytes: 1_200_000_000,
  },
  "matching-column-blank": {
    kind: "matching-column-blank",
    columns: [{ name: "ssn", type: "ssn" }],
  },
  "final-message-unconfirmed": {
    kind: "final-message-unconfirmed",
    ending: "wait-expired",
  },
};
