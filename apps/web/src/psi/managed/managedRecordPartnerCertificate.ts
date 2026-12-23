/**
 * The partner certificate a saved exchange record pins: the writes that change
 * the pin and the replaced fingerprint, and what a refused certificate allows.
 */

import {
  parseManagedExchangeRecord,
  runnableManagedExchangeOrRefuse,
} from "./managedExchangeRecord";

import type {
  DivergentPartnerCertificate,
  PartnerCertificateMove,
} from "@alcove/core/exchange/signingChecks";
import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type { PartnerPredecessor } from "@alcove/core/config/signing";

/**
 * Record the partner certificate fingerprint a run adopted at its first
 * authenticated contact as the signing block's partner pin, producing a
 * validated new record. A pin equal to it leaves the record as it is.
 * Nothing else changes; the input record is not mutated.
 *
 * @throws {Error} if the document does not sign in `certificate` mode, or
 *   already pins another fingerprint: core adopts only where none is on file,
 *   and this write replaces no pin.
 * @throws {ZodError} if `fingerprint` is malformed.
 */
export function applyManagedExchangePartnerSigningPin(
  record: RunnableManagedExchangeRecord,
  fingerprint: string,
): RunnableManagedExchangeRecord {
  const { signing } = record.exchangeFile;
  if (signing?.mode !== "certificate")
    throw new Error(
      "a partner signing pin is recorded only for an exchange that signs " +
        "in certificate mode",
    );
  if (signing.partnerFingerprint === fingerprint) return record;
  if (signing.partnerFingerprint !== undefined)
    throw new Error(
      "this exchange already pins another partner signing fingerprint, " +
        "which a run never replaces",
    );
  return runnableManagedExchangeOrRefuse(
    parseManagedExchangeRecord({
      ...record,
      exchangeFile: {
        ...record.exchangeFile,
        signing: { ...signing, partnerFingerprint: fingerprint },
      },
    }),
  );
}

/** A partner pin {@link applyManagedExchangePartnerCertificateMove} moved:
 * the record holding it, and the replaced fingerprint the move dropped where
 * the record kept another one. */
export interface ManagedPartnerCertificateMoved {
  record: RunnableManagedExchangeRecord;
  dropped?: string;
}

/**
 * Record a pin a verified succession moved (docs/spec/SIGNED_RECEIPT.md,
 * "Where the moved pin is recorded"): the signing block's
 * `partnerFingerprint` becomes `move.successor` and its `partnerPredecessor`
 * holds `move.predecessor` with `replacedOn`, in one validated new record. A
 * compare-and-set: where the document no longer pins `move.predecessor` in
 * `certificate` mode, nothing is recorded and `undefined` is returned. A
 * replaced fingerprint already kept is replaced, and returned as `dropped`
 * where it differs from `move.predecessor`. The input record is not mutated.
 *
 * @throws {ZodError} if a fingerprint or `replacedOn` is malformed.
 */
export function applyManagedExchangePartnerCertificateMove(
  record: RunnableManagedExchangeRecord,
  move: PartnerCertificateMove,
  replacedOn: string,
): ManagedPartnerCertificateMoved | undefined {
  const { signing } = record.exchangeFile;
  if (
    signing?.mode !== "certificate" ||
    signing.partnerFingerprint !== move.predecessor
  )
    return undefined;
  const kept = signing.partnerPredecessor?.fingerprint;
  const moved = runnableManagedExchangeOrRefuse(
    parseManagedExchangeRecord({
      ...record,
      exchangeFile: {
        ...record.exchangeFile,
        signing: {
          ...signing,
          partnerFingerprint: move.successor,
          partnerPredecessor: { fingerprint: move.predecessor, replacedOn },
        },
      },
    }),
  );
  return kept !== undefined && kept !== move.predecessor
    ? { record: moved, dropped: kept }
    : { record: moved };
}

/**
 * Raised when the replaced fingerprint a removal was shown is not the one the
 * record stores: a run recorded a newer move, or another write removed it, so
 * nothing is written. `found` is the replaced fingerprint the stored document
 * holds, `undefined` where it holds none.
 */
export class ManagedReplacedFingerprintChangedError extends Error {
  readonly found: PartnerPredecessor | undefined;

  constructor(found: PartnerPredecessor | undefined) {
    super(
      "the partner's replaced fingerprint changed since the removal was " +
        "shown, so nothing was written",
    );
    this.found = found;
    this.name = "ManagedReplacedFingerprintChangedError";
  }
}

/**
 * Remove the partner's replaced fingerprint from the document's signing
 * block, the operator's removal of a fingerprint whose key they no longer
 * trust, producing a validated new record: what deleting
 * `signing.partner_predecessor` does on the command line. A compare-and-set:
 * `shown` is the replaced fingerprint the operator was shown, and the write
 * refuses unless the block still holds it with the same `replacedOn`. Nothing
 * else changes; the input record is not mutated.
 *
 * @throws {ManagedReplacedFingerprintChangedError} if the block holds no
 *   replaced fingerprint, or another one or date than `shown`.
 */
export function applyManagedExchangeReplacedFingerprintRemoval(
  record: ManagedExchangeRecord,
  shown: PartnerPredecessor,
): ManagedExchangeRecord {
  const { signing } = record.exchangeFile;
  const kept = signing?.partnerPredecessor;
  if (
    signing === undefined ||
    kept?.fingerprint !== shown.fingerprint ||
    kept.replacedOn !== shown.replacedOn
  )
    throw new ManagedReplacedFingerprintChangedError(kept);
  const { partnerPredecessor: _removed, ...rest } = signing;
  return parseManagedExchangeRecord({
    ...record,
    exchangeFile: { ...record.exchangeFile, signing: rest },
  });
}

/**
 * Raised when the refusal a trust was shown for is not the refusal the record
 * stores: a later run stored another one, so nothing is written.
 */
export class ManagedPartnerCertificateRefusalChangedError extends Error {
  constructor() {
    super(
      "the refused partner certificate changed since the trust was shown, so " +
        "nothing was written",
    );
    this.name = "ManagedPartnerCertificateRefusalChangedError";
  }
}

/**
 * Replace the partner pin with the fingerprint of the certificate the record's
 * last run refused, the operator's trust of it, producing a validated new
 * record. `shown` is the refusal the operator was shown: the write refuses
 * unless the refusal the record stores in `lastRun` holds the same two
 * fingerprints, and the value written is the stored `presented`, never
 * `shown`'s. It also refuses unless the document still pins the stored
 * `pinned`, so a trust shown before another write changed the pin, or before
 * the refusal was stored, replaces nothing. Nothing else changes; the input
 * record is not mutated.
 *
 * @throws {ManagedPartnerCertificateRefusalChangedError} if the stored refusal
 *   differs from `shown` in either fingerprint.
 * @throws {Error} if the last run recorded no divergent partner certificate
 *   refusal, the document does not sign in `certificate` mode, or it pins
 *   anything but the refusal's `pinned`.
 */
export function applyManagedExchangeTrustedPartnerCertificate(
  record: RunnableManagedExchangeRecord,
  shown: DivergentPartnerCertificate,
): RunnableManagedExchangeRecord {
  const refused = trustablePartnerCertificate(record);
  const { signing } = record.exchangeFile;
  if (refused === undefined || signing?.mode !== "certificate")
    throw new Error(
      "this exchange stores no refused partner certificate that it still " +
        "pins the fingerprint of",
    );
  if (refused.pinned !== shown.pinned || refused.presented !== shown.presented)
    throw new ManagedPartnerCertificateRefusalChangedError();
  return runnableManagedExchangeOrRefuse(
    parseManagedExchangeRecord({
      ...record,
      exchangeFile: {
        ...record.exchangeFile,
        signing: { ...signing, partnerFingerprint: refused.presented },
      },
    }),
  );
}

/**
 * The divergent refusal `record`'s last run recorded that the operator can
 * still trust: its pinned fingerprint is the document's pin. `undefined` for
 * any other last run, or once the pin has changed.
 */
export function trustablePartnerCertificate(
  record: ManagedExchangeRecord,
): DivergentPartnerCertificate | undefined {
  return recordedPartnerCertificateTrust(record) === "trustable"
    ? record.lastRun?.partnerCertificate
    : undefined;
}

/**
 * Where `record` stands on the divergent refusal its last run recorded
 * ({@link partnerCertificateTrust}); `undefined` for any other last run.
 */
export function recordedPartnerCertificateTrust(
  record: ManagedExchangeRecord,
): ReturnType<typeof partnerCertificateTrust> {
  const refused = record.lastRun?.partnerCertificate;
  return refused !== undefined &&
    record.lastRun?.failureKind === "refused-partner-certificate"
    ? partnerCertificateTrust(record, refused)
    : undefined;
}

/**
 * The date `record`'s replaced fingerprint (`partnerPredecessor`) states,
 * where `refused.presented` is that fingerprint: the partner presented the
 * certificate a verified succession replaced. `undefined` otherwise. It
 * selects copy only; the trust step and its write are the same either way.
 */
export function replacedPartnerCertificateOn(
  record: ManagedExchangeRecord,
  refused: DivergentPartnerCertificate,
): string | undefined {
  const predecessor = record.exchangeFile.signing?.partnerPredecessor;
  return predecessor?.fingerprint === refused.presented
    ? predecessor.replacedOn
    : undefined;
}

/**
 * Where `record` stands on the divergent refusal `refused`: `"trustable"`
 * while it signs in certificate mode and still pins `refused.pinned`,
 * `"trusted"` once it pins `refused.presented`, and `undefined` otherwise.
 */
export function partnerCertificateTrust(
  record: ManagedExchangeRecord,
  refused: DivergentPartnerCertificate,
): "trustable" | "trusted" | undefined {
  const { signing } = record.exchangeFile;
  if (signing?.mode !== "certificate") return undefined;
  if (signing.partnerFingerprint === refused.pinned) return "trustable";
  if (signing.partnerFingerprint === refused.presented) return "trusted";
  return undefined;
}
