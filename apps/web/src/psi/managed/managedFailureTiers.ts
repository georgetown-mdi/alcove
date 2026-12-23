/**
 * A managed exchange's failure tier, derived from the record's own evidence
 * (never the live error), so an unattended failure tiers the same at the next
 * visit as when it failed. Rationale: docs/notes/managed-exchange-design.md,
 * "Telling a desync from an attack".
 */

import {
  answersRotationInFlight,
  raisedStandingCondition,
  recentRunsOf,
  runHoldsSecretVerdict,
  runSucceededSince,
  runSucceededWithNoVerdictSince,
} from "./managedRecordLastRun";
import { managedExchangeLapsed } from "./managedExpiry";
import { offeredManagedPreviousSecret } from "./managedRecordRotation";

import type {
  ManagedExchangeRecord,
  ManagedStandingCondition,
} from "./managedExchangeRecord";
import type { ManagedLocalState } from "./managedLocalStateShape";

/**
 * The failure tier a record's bookkeeping resolves to. Each benign tier names a
 * recovery; only `"unexplained"` has the out-of-band confirmation. A tier whose
 * cause recurs identically at the next window offers no retry.
 *
 * - `"expired"` -- the secret's age bound lapsed (re-invite).
 * - `"input"` -- the file was missing or unreadable (put it back and retry).
 * - `"terms-shortfall"` -- the file cannot supply every agreed linkage key (a
 *   covering file, or terms re-agreed with the partner).
 * - `"too-large"` -- this run's set exceeds what the partner can receive (split
 *   the input).
 * - `"terms-change"` -- the partner's changed terms were not taken on, before any
 *   key or data moved (apply or decline the change).
 * - `"partner-set-too-large"` -- the partner's set exceeds what this browser can
 *   match (the command-line application, or the partner splits their input).
 * - `"partner-refused-set"` -- the partner's run refused to send its set for a
 *   cause other than size (ask the partner).
 * - `"partner-storage"` -- the partner could not save the next secret this
 *   device saved, so the two hold different secrets (re-invite).
 * - `"partner-refused-terms"` -- the partner's run refused this exchange's
 *   linkage terms as differing from its own, before any key or data moved
 *   (terms agreed on with the partner through a terms update).
 * - `"partner-refused-certificate"` -- the partner's run signs receipts and
 *   stopped this one, which signs none or signs with an identity the partner
 *   did not pin (the partner stops signing for this exchange or replaces its
 *   pin, or a signing exchange is set up).
 * - `"partner-channel-not-reliable"` -- this run refused the data channel the
 *   partner opened, which can lose or reorder a message (the partner connects
 *   with the Alcove web app or command-line application).
 * - `"refused-partner-certificate"` -- this exchange signs and refused the
 *   certificate the partner presented, before any key or data moved (the
 *   operator trusts the presented fingerprint, or the partner signs as
 *   pinned).
 * - `"partner-stopped-signing"` -- this exchange signs and the partner
 *   presented no certificate, before any key or data moved (the partner signs
 *   again, or this exchange stops signing).
 * - `"signing-identity-missing"` -- this browser holds no usable identity
 *   under the fingerprint the exchange signs with, so the run stopped before
 *   connecting (load the identity from its file).
 * - `"turn-provider-credential"` -- this browser holds no API token for the
 *   own relay's provider TURN key, or the provider refused the token or key
 *   id, so the run stopped before connecting (fix them under Connection
 *   settings).
 * - `"partner-protocol-refusal"` -- this party refused what the partner sent
 *   as not following the exchange protocol (the two parties compare their
 *   versions of Alcove).
 * - `"partner-stop-at-matching-start"` -- the partner's first message of
 *   matching was its local-fault abort (both run the current version, then
 *   run again).
 * - `"missed"` -- the partner never arrived within the wait (the next window, or
 *   run again once the partner is ready).
 * - `"custody-unreadable"` -- the stored record could not be
 *   read, before anything rotated (none here).
 * - `"storage"` -- a rotation could not be persisted and may have desynced the
 *   parties (re-invite, or the next run where {@link storageReach} says so).
 * - `"partial-rotation"` -- a rotation never saved and a later run met no partner,
 *   who probably saved a secret this device lacks (re-invite). Read only beside
 *   that no-show, so it cannot stand in for an unexplained handshake failure.
 * - `"imported"` -- an import since the last success, read beside a
 *   failed-closed handshake or a no-show after the import (the newest copy,
 *   or re-invite).
 * - `"partner-stopped-responding"` -- nothing arrived from the partner for the
 *   partner-silence bound during matching (ask the partner, then retry).
 * - `"shard-stalled"` -- a PSI worker of this browser's split encryption
 *   reported no progress for its timeout (retry).
 * - `"transport"` -- a connection drop that is not a failed-closed handshake, or a
 *   cancelled run (retry).
 * - `"unexplained"` -- a failed-closed (`auth`) handshake with no benign
 *   explanation.
 * - `"none"` -- no failure recorded.
 */
export type ManagedFailureTier =
  | "expired"
  | "input"
  | "terms-shortfall"
  | "too-large"
  | "terms-change"
  | "partner-set-too-large"
  | "partner-refused-set"
  | "partner-storage"
  | "partner-refused-terms"
  | "partner-refused-certificate"
  | "partner-channel-not-reliable"
  | "refused-partner-certificate"
  | "partner-stopped-signing"
  | "signing-identity-missing"
  | "turn-provider-credential"
  | "partner-protocol-refusal"
  | "partner-stop-at-matching-start"
  | "custody-unreadable"
  | "missed"
  | "storage"
  | "partial-rotation"
  | "imported"
  | "partner-stopped-responding"
  | "shard-stalled"
  | "transport"
  | "unexplained"
  | "none";

/**
 * Whether a record's secret came from an import and has not
 * succeeded since: the `imported` marker is cleared by the first rotation after
 * one, so its presence alone is the evidence.
 */
export function importedSinceLastSuccess(
  local: ManagedLocalState | undefined,
): boolean {
  return local?.imported !== undefined;
}

/**
 * Whether a rotation began and was not saved before the run stamped in
 * `lastRun`, so a later run has passed without clearing it. A marker set after
 * the stamp belongs to a run still in flight or the interrupted run itself.
 */
function rotationInFlightBeforeLastRun(record: ManagedExchangeRecord): boolean {
  const since = record.rotationInFlightSince;
  const lastRun = record.lastRun;
  if (since === undefined || lastRun === undefined) return false;
  return Date.parse(since) < Date.parse(lastRun.at);
}

/**
 * Whether the run stamped in `lastRun` came after an import that no success
 * has followed: a restored copy's no-show then reads as a possibly stale
 * copy. An entry the import itself brought in from the file is not after it.
 */
function importedBeforeLastRun(
  record: ManagedExchangeRecord,
  local: ManagedLocalState | undefined,
): boolean {
  const importedAt = local?.imported?.importedAt;
  const lastRun = record.lastRun;
  if (importedAt === undefined || lastRun === undefined) return false;
  return Date.parse(importedAt) < Date.parse(lastRun.at);
}

/**
 * Whether a run launched on `atLaunch` that met no partner is the
 * partial-rotation state: a rotation-in-flight marker with no standing condition
 * and no later outcome ({@link answersRotationInFlight}).
 */
export function rotationInFlightUnansweredAtLaunch(
  atLaunch: ManagedExchangeRecord,
): boolean {
  const since = atLaunch.rotationInFlightSince;
  if (since === undefined) return false;
  if (raisedStandingCondition(atLaunch) !== undefined) return false;
  const lastRun = atLaunch.lastRun;
  return lastRun === undefined || !answersRotationInFlight(lastRun, since);
}

/** A record's failure tier and whether the standing condition, rather than the
 * last run, supplied it: an earlier run's condition says nothing about the last
 * one. */
export interface ManagedFailureReading {
  /** The tier the record's evidence resolves to. */
  tier: ManagedFailureTier;
  standing: boolean;
}

/** The tiers a standing condition can resolve to. */
export type ManagedStandingTier =
  "storage" | "partner-storage" | "imported" | "unexplained";

/** The tier a standing condition resolves to, the same reading
 * {@link deriveManagedFailureTier} makes of the equivalent `lastRun` entry, so a
 * condition tiers identically however many runs ago it was raised. */
export function managedStandingConditionTier(
  condition: ManagedStandingCondition,
  local: ManagedLocalState | undefined,
): ManagedStandingTier {
  if (condition.kind === "storage") return "storage";
  if (condition.kind === "partner-storage") return "partner-storage";
  return importedSinceLastSuccess(local) ? "imported" : "unexplained";
}

/**
 * What a `"partner-storage"` reading can say about reaching the partner, as of
 * `now`: a run succeeded since the partner's failed save and no run since it
 * holds a verdict on the secret (`"succeeded-since"`), the record holds a
 * previous secret its next run would offer (`"kept"`), or neither, which only
 * a re-invite answers (`"not-kept"`). Where a run is listed as succeeded
 * since the failed save, but a failed save on this device or a failed-closed
 * handshake is listed after it too, the re-invite stands, and no copy may say
 * that no run can reach the partner (`"not-kept-after-success"`). The failed
 * save is the standing condition's, else the last run's.
 */
export type PartnerStorageReach =
  "succeeded-since" | "kept" | "not-kept" | "not-kept-after-success";

/** The {@link PartnerStorageReach} of `record` at `now`. */
export function partnerStorageReach(
  record: ManagedExchangeRecord,
  now: number,
): PartnerStorageReach {
  const condition = raisedStandingCondition(record);
  const since =
    condition?.kind === "partner-storage"
      ? condition.since
      : record.lastRun?.at;
  if (since !== undefined && runSucceededWithNoVerdictSince(record, since))
    return "succeeded-since";
  if (offeredManagedPreviousSecret(record, now) !== undefined) return "kept";
  return since !== undefined && runSucceededSince(record, since)
    ? "not-kept-after-success"
    : "not-kept";
}

/**
 * What a `"storage"` reading can say about reaching the partner: a run
 * succeeded since the failed save and no run since it holds a verdict on the
 * secret (`"succeeded-since"`), the failed save's
 * entry recorded that the next run can still reach the partner
 * (`"next-run-heals"`), or neither, which a re-invite answers
 * (`"reinvite"`). The failed save is the standing condition's, else the last
 * run's.
 */
export type StorageReach = "succeeded-since" | "next-run-heals" | "reinvite";

/** The {@link StorageReach} of `record`. A success since the failed save
 * reads as `"succeeded-since"` only where no listed run after the failed save
 * holds a verdict on the secret ({@link runSucceededWithNoVerdictSince}),
 * whether before or after the success, since first raise wins keeps such a
 * run off the standing condition. Otherwise the entry read is the newest
 * listed run holding such a verdict from the failed save on, so a handshake
 * that failed after it is not read as a heal to come. */
export function storageReach(record: ManagedExchangeRecord): StorageReach {
  const condition = raisedStandingCondition(record);
  const since =
    condition?.kind === "storage" ? condition.since : record.lastRun?.at;
  if (since === undefined) return "reinvite";
  if (runSucceededWithNoVerdictSince(record, since)) return "succeeded-since";
  const sinceMs = Date.parse(since);
  const verdict = recentRunsOf(record).find(
    (run) => Date.parse(run.at) >= sinceMs && runHoldsSecretVerdict(run),
  );
  return verdict?.failureKind === "storage" && verdict.nextRunHeals === true
    ? "next-run-heals"
    : "reinvite";
}

/**
 * Read a record's failure tier and its source as of `now`. The standing
 * condition supplies the tier where the last run shows no failure or a no-show
 * (so later stamps do not hide it), and where a persist failure explains an
 * `"unexplained"` reading. It never displaces a recorded benign cause, which is
 * this run's own actionable state.
 */
export function readManagedFailure(
  record: ManagedExchangeRecord,
  local: ManagedLocalState | undefined,
  now: number,
): ManagedFailureReading {
  // Checked first: never routed through attack framing, matching the
  // pre-connection check.
  if (managedExchangeLapsed(record, now))
    return { tier: "expired", standing: false };
  const recorded = recordedFailureTier(record, local);
  const condition = raisedStandingCondition(record);
  if (condition === undefined) {
    if (recorded === "missed" && rotationInFlightBeforeLastRun(record))
      return { tier: "partial-rotation", standing: false };
    if (recorded === "missed" && importedBeforeLastRun(record, local))
      return { tier: "imported", standing: false };
    return { tier: recorded, standing: false };
  }
  if (recorded === "none" || recorded === "missed")
    return {
      tier: managedStandingConditionTier(condition, local),
      standing: true,
    };
  if (recorded === "unexplained" && condition.kind === "storage")
    return { tier: "storage", standing: true };
  return { tier: recorded, standing: false };
}

/** {@link readManagedFailure} without the source. */
export function deriveManagedFailureTier(
  record: ManagedExchangeRecord,
  local: ManagedLocalState | undefined,
  now: number,
): ManagedFailureTier {
  return readManagedFailure(record, local, now).tier;
}

/**
 * The tier the record's last-run bookkeeping resolves to: a recorded benign
 * cause, then a restore since the last success, and only then `"unexplained"`.
 * Rationale for the order: docs/notes/managed-exchange-design.md, "Telling a
 * desync from an attack" and "Recovery: fast re-invite".
 */
function recordedFailureTier(
  record: ManagedExchangeRecord,
  local: ManagedLocalState | undefined,
): ManagedFailureTier {
  const lastRun = record.lastRun;
  if (lastRun === undefined || lastRun.outcome === "succeeded") return "none";
  // A skipped window attempted nothing; the standing condition is read across
  // it.
  if (lastRun.outcome === "skipped") return "none";
  if (lastRun.outcome === "missed") return "missed";

  if (lastRun.failureKind === "input") return "input";
  if (lastRun.failureKind === "terms-shortfall") return "terms-shortfall";
  if (lastRun.failureKind === "too-large") return "too-large";
  if (lastRun.failureKind === "terms-change") return "terms-change";
  if (lastRun.failureKind === "partner-set-too-large")
    return "partner-set-too-large";
  if (lastRun.failureKind === "partner-refused-set")
    return "partner-refused-set";
  if (lastRun.failureKind === "partner-storage") return "partner-storage";
  if (lastRun.failureKind === "partner-refused-terms")
    return "partner-refused-terms";
  if (lastRun.failureKind === "partner-refused-certificate")
    return "partner-refused-certificate";
  if (lastRun.failureKind === "partner-channel-not-reliable")
    return "partner-channel-not-reliable";
  if (lastRun.failureKind === "refused-partner-certificate")
    return "refused-partner-certificate";
  if (lastRun.failureKind === "partner-stopped-signing")
    return "partner-stopped-signing";
  if (lastRun.failureKind === "signing-identity-missing")
    return "signing-identity-missing";
  if (lastRun.failureKind === "turn-provider-credential")
    return "turn-provider-credential";
  if (lastRun.failureKind === "partner-protocol-refusal")
    return "partner-protocol-refusal";
  if (lastRun.failureKind === "partner-stop-at-matching-start")
    return "partner-stop-at-matching-start";
  if (lastRun.failureKind === "custody-unreadable") return "custody-unreadable";
  if (lastRun.failureKind === "storage") return "storage";

  // A restore explains only a failed-closed `auth` handshake, never a
  // transport drop.
  if (lastRun.failureKind === "auth" && importedSinceLastSuccess(local))
    return "imported";

  if (lastRun.failureKind === "partner-stopped-responding")
    return "partner-stopped-responding";
  if (lastRun.failureKind === "shard-stalled") return "shard-stalled";
  if (lastRun.failureKind === "transport") return "transport";

  if (lastRun.failureKind === "cancelled") return "transport";

  return "unexplained";
}
