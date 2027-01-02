import { SFTP_RECORD_FIELDS, SFTP_RECORD_FINGERPRINT } from "./sftpNoShow";
import { managedRecordFixture as record } from "./managedRecordFixture";

import type {
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type { ManagedFailureTier } from "@psi/managed/managedFailureTiers";
import type { ManagedLocalState } from "@psi/managed/managedLocalStateShape";

const AT = "2026-07-14T09:00:00.000Z";

/** The fingerprint a server presents in place of the saved one. */
export const PRESENTED_FINGERPRINT =
  "SHA256:0123456789abcdefghijklmnopqrstuvwxyzABCDEFA";

type Evidence = [ManagedExchangeRecord, ManagedLocalState | undefined];

function failed(failureKind: ManagedExchangeLastRun["failureKind"]): Evidence {
  return [
    record({ lastRun: { at: AT, outcome: "failed", failureKind } }),
    undefined,
  ];
}

const missed: ManagedExchangeLastRun = { at: AT, outcome: "missed" };

/** The instant {@link MANAGED_FAILURE_TIER_EVIDENCE} is read at. */
export const TIER_EVIDENCE_NOW = Date.parse("2026-07-14T12:00:00.000Z");

/** A record and its sibling state that derive to each tier, exhaustive over the
 * union so a test sweeping it meets a new tier. */
export const MANAGED_FAILURE_TIER_EVIDENCE: Record<
  ManagedFailureTier,
  Evidence
> = {
  input: failed("input"),
  "terms-shortfall": failed("terms-shortfall"),
  "matching-column-blank": failed("matching-column-blank"),
  "too-large": failed("too-large"),
  "terms-change": failed("terms-change"),
  "partner-set-too-large": failed("partner-set-too-large"),
  "partner-refused-set": failed("partner-refused-set"),
  "partner-storage": failed("partner-storage"),
  "partner-refused-terms": failed("partner-refused-terms"),
  "partner-refused-certificate": failed("partner-refused-certificate"),
  "partner-channel-not-reliable": failed("partner-channel-not-reliable"),
  "refused-partner-certificate": failed("refused-partner-certificate"),
  "partner-stopped-signing": failed("partner-stopped-signing"),
  "signing-identity-missing": failed("signing-identity-missing"),
  "turn-provider-credential": failed("turn-provider-credential"),
  "partner-protocol-refusal": failed("partner-protocol-refusal"),
  "partner-stop-at-matching-start": failed("partner-stop-at-matching-start"),
  "partner-stopped-responding": failed("partner-stopped-responding"),
  "shard-stalled": failed("shard-stalled"),
  "shared-name": failed("shared-name"),
  "message-write-unconfirmed": failed("message-write-unconfirmed"),
  "sftp-connections-refused": failed("sftp-connections-refused"),
  "sftp-sessions-cut-off": failed("sftp-sessions-cut-off"),
  "sftp-server-sent-too-much": failed("sftp-server-sent-too-much"),
  "sftp-sign-in": failed("sftp-sign-in"),
  "sftp-sign-in-key-unusable": failed("sftp-sign-in-key-unusable"),
  "sftp-sign-in-missing": failed("sftp-sign-in-missing"),
  "sftp-server-key-changed": [
    record({
      ...SFTP_RECORD_FIELDS,
      lastRun: {
        at: AT,
        outcome: "failed",
        failureKind: "sftp-server-key-changed",
        changedServerKey: {
          saved: [SFTP_RECORD_FINGERPRINT],
          presented: PRESENTED_FINGERPRINT,
        },
      },
    }),
    undefined,
  ],
  "file-handling-mismatch": failed("file-handling-mismatch"),
  "other-run-files": failed("other-run-files"),
  "no-direct-connection": failed("no-direct-connection"),
  "partner-data-unusable": failed("partner-data-unusable"),
  "custody-unreadable": failed("custody-unreadable"),
  storage: failed("storage"),
  transport: failed("transport"),
  unexplained: failed("auth"),
  imported: [
    failed("auth")[0],
    { imported: { importedAt: "2026-07-13T00:00:00.000Z" } },
  ],
  expired: [record({ expires: "2026-07-01T00:00:00.000Z" }), undefined],
  missed: [record({ lastRun: missed }), undefined],
  "partial-rotation": [
    record({
      lastRun: missed,
      rotationInFlightSince: "2026-07-13T09:00:00.000Z",
    }),
    undefined,
  ],
  none: [record(), undefined],
};
