import { canonicalBytes } from "@alcove/document-schema/canonical";
import {
  decodeEcdsaSignature,
  importPublicSigningKey,
  signWithP256,
  verifyWithP256,
} from "../../records/signingKeys.ts";

import type { P256PublicJwk } from "../../records/signingKeys.ts";

// The bytes a succession statement signs and the ECDSA signature over them.
// The rules on which certificates a statement may join, and the checks a
// verifier runs, are in signingIdentity.ts. Spec: docs/spec/SIGNED_RECEIPT.md,
// "The succession statement".

/** The succession statement's domain label, distinct from the certificate
 * signature and fingerprint labels and the receipt content label, so no other
 * signature can be presented as a statement. */
export const SIGNING_SUCCESSION_DOMAIN = "alcove-signing-cert-succession/v1";

/** The canonical bytes a succession statement's signature covers. */
export function successionStatementBytes(
  predecessorFingerprint: string,
  successorFingerprint: string,
): Uint8Array<ArrayBuffer> {
  return canonicalBytes({
    domain: SIGNING_SUCCESSION_DOMAIN,
    predecessor: predecessorFingerprint,
    successor: successorFingerprint,
  });
}

/** Sign the statement that `successorFingerprint` succeeds
 * `predecessorFingerprint` with the predecessor's P-256 private key. */
export async function signSuccessionStatement(
  predecessorPrivateKey: CryptoKey,
  predecessorFingerprint: string,
  successorFingerprint: string,
): Promise<string> {
  return signWithP256(
    predecessorPrivateKey,
    successionStatementBytes(predecessorFingerprint, successorFingerprint),
  );
}

/**
 * Whether `signature` is a statement, under the predecessor's public key,
 * that `successorFingerprint` succeeds `predecessorFingerprint`. A signature
 * that is not the canonical encoding of 64 bytes, and a key that is not a
 * P-256 point, are each a statement that does not verify.
 */
export async function verifySuccessionSignature(
  predecessorPublicKey: P256PublicJwk,
  signature: string,
  predecessorFingerprint: string,
  successorFingerprint: string,
): Promise<boolean> {
  try {
    return await verifyWithP256(
      await importPublicSigningKey(
        predecessorPublicKey,
        "predecessor public key",
      ),
      decodeEcdsaSignature(signature, "succession signature"),
      successionStatementBytes(predecessorFingerprint, successorFingerprint),
    );
  } catch {
    return false;
  }
}
