import { computeCertificateFingerprint } from "@alcove/core/records/signingIdentity";

import type { DualSignedRecord } from "@alcove/core/records/signedReceipt";
import type { HandshakeRole } from "@alcove/core/connection/handshakeRole";

/** A signed run's receipt and the two certificate fingerprints it is signed
 * under. */
export interface SignedRunReceipt {
  record: DualSignedRecord;
  /** This party's fingerprint. */
  ownFingerprint: string;
  /** The partner's fingerprint, adopted at the terms exchange. */
  partnerFingerprint: string;
}

/** The receipt a run in `role` signed, with the fingerprint of each party's
 * certificate in it. */
export async function signedRunReceipt(
  record: DualSignedRecord,
  role: HandshakeRole,
): Promise<SignedRunReceipt> {
  const partnerRole: HandshakeRole =
    role === "initiator" ? "responder" : "initiator";
  return {
    record,
    ownFingerprint: await computeCertificateFingerprint(
      record[role].certificate,
    ),
    partnerFingerprint: await computeCertificateFingerprint(
      record[partnerRole].certificate,
    ),
  };
}
