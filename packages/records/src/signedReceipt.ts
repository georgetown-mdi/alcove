import { z } from "zod";

import {
  boundedBase64UrlSchema,
  boundedMlDsa87SignatureSchema,
} from "@alcove/signing/boundedBase64Url";
import { canonicalBytes } from "@alcove/document-schema/canonical";
import { safeParseLinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import { migrateOnRead } from "@alcove/document-schema/formatMigration";
import { canonicalHmacSha256 } from "@alcove/document-schema/canonicalHmac";
import { hkdfDerive, toBase64Url } from "@alcove/crypto-primitives/crypto";
import { receiveAfterTerms } from "@alcove/connection/partnerAbortFrame";
import {
  SIGNING_CERTIFICATE_VERSION,
  SigningError,
  boundedWireCertificateSchema,
  computeCertificateFingerprint,
  isDualCertificate,
  partnerCertificateCondition,
  verifyPresentedCertificate,
  withPartnerCertificateCondition,
} from "@alcove/signing/signingIdentity";
import {
  decodeEcdsaSignature,
  importPublicSigningKey,
  signWithP256,
  verifyWithP256,
} from "@alcove/signing/signingKeys";
import {
  RUNTIME_ML_DSA_87_SUPPORT,
  decodeMlDsa87Signature,
  importMlDsa87PublicKey,
  signWithMlDsa87,
  verifyWithMlDsa87,
} from "@alcove/signing/mlDsa87";

import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { CanonicalValue } from "@alcove/document-schema/canonical";
import type { CommittedPayload } from "./exchangeRecord.ts";
import type { FormatMigrations } from "@alcove/document-schema/formatMigration";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { MlDsa87Support } from "@alcove/signing/mlDsa87";
import type {
  SignatureCheck,
  SigningCertificate,
  SigningKeyHandle,
} from "@alcove/signing/signingIdentity";
import {
  InternalConsistencyError,
  ConnectionError,
} from "@alcove/errors/errors";

// Certificate-backed signed exchange receipts (the sign/exchange step): both
// parties sign one shared receipt content over signer-bound bytes and swap
// signatures over the live channel, producing one dual-signed record. The
// step, its trust model, and what the content admits are in
// docs/spec/SIGNED_RECEIPT.md ("The signed-receipt step"); the byte layout
// every derivation here must reproduce is docs/spec/EXCHANGE_RECORD.md
// ("Signed receipt").
//
// This module reuses the certificate/pinning primitives
// (signingIdentity.ts), the canonical encoding (@alcove/document-schema/canonical), and the
// committed-payload shape (exchangeRecord.ts) rather than introducing a
// second signing or serialization surface.

// --- Versions and domains ----------------------------------------------------

/** The v1 signed receipt format: both blocks under v1 certificates, ECDSA
 * alone. The version this build writes for a receipt whose two certificates
 * are both v1, which a build reading v1 alone still reads. It moves with the
 * certificate format the record embeds and with the envelope beside the
 * signed content (docs/spec/EXCHANGE_RECORD.md, "Signed receipt file"). */
export const SIGNED_RECEIPT_VERSION = "alcove-signed-receipt/v1";

/** The v2 signed receipt format: each block under a v1, ECDSA-only v2 or dual
 * v2 certificate, a dual one's with an ML-DSA-87 signature beside the ECDSA
 * one. The version this build writes for a receipt holding a v2 certificate,
 * and the version a read receipt is at (docs/spec/EXCHANGE_RECORD.md, "The v2
 * signed receipt"). */
export const SIGNED_RECEIPT_V2_VERSION = "alcove-signed-receipt/v2";

/** A signed receipt's version: the one it was written at, or, read back, the
 * one {@link SIGNED_RECEIPT_MIGRATIONS} moved it to. */
export type SignedReceiptVersion =
  typeof SIGNED_RECEIPT_VERSION | typeof SIGNED_RECEIPT_V2_VERSION;

/**
 * A v1 receipt block as v2 reads it: its certificate and its signature, the
 * members the v1 read kept. A v1 receipt holds v1 certificates, so one holding
 * another version is refused rather than read as v2.
 */
function v1ReceiptBlock(block: unknown, role: HandshakeRole): unknown {
  if (block === null || typeof block !== "object") return block;
  const { certificate, signature } = block as Record<string, unknown>;
  const certificateVersion =
    certificate !== null && typeof certificate === "object"
      ? (certificate as Record<string, unknown>)["version"]
      : undefined;
  if (
    certificateVersion !== undefined &&
    certificateVersion !== SIGNING_CERTIFICATE_VERSION
  )
    throw new Error(
      `its ${role}'s certificate is not an ${SIGNING_CERTIFICATE_VERSION} ` +
        "certificate",
    );
  return { certificate, signature };
}

/**
 * The signed receipt's migrations, run in memory at every read. A receipt is
 * never rewritten. A step moves only what no signature covers: a version
 * whose signed bytes differ from this build's has no step, since its
 * signatures would not verify over the migrated content. The v1 step moves
 * the version and drops each block's members but its certificate and
 * signature, none of which a signature covers.
 *
 * A step never sees the carried `partnerTerms`: readDualSignedRecord takes
 * them off before the steps run and puts them back unchanged.
 */
export const SIGNED_RECEIPT_MIGRATIONS: FormatMigrations<string> =
  Object.freeze({
    fileName: "The signed receipt",
    versionField: "version",
    current: SIGNED_RECEIPT_V2_VERSION,
    steps: Object.freeze([
      {
        from: SIGNED_RECEIPT_VERSION,
        to: SIGNED_RECEIPT_V2_VERSION,
        migrate: (document: Record<string, unknown>) => ({
          ...document,
          initiator: v1ReceiptBlock(document["initiator"], "initiator"),
          responder: v1ReceiptBlock(document["responder"], "responder"),
        }),
      },
    ]),
    failureRemedy:
      "Verify it with the version of Alcove that wrote it, or verify the " +
      "run from its exchange record.",
  });

// The domain label folded into the signed receipt-content bytes. Its version
// tracks the shape of those bytes, not the signature algorithm; the embedded
// certificate's own version separates a v1 certificate from a v3 one inside
// them. See docs/spec/EXCHANGE_RECORD.md ("Receipt signature").
const RECEIPT_CONTENT_DOMAIN = "alcove-signed-receipt-content/v1";

// The two HKDF info labels the session-derived receipt values are taken
// under -- this one and RECEIPT_BINDER_LABEL below -- sit in the disjoint
// space docs/spec/KEY_EXCHANGE.md ("The domain-separation label space")
// enumerates. Each takes a suffix from a fixed, non-empty set, which is what
// keeps it prefix-free; neither is given a variable or optional one.
const RECEIPT_PAYLOAD_MAC_LABEL = "alcove-signed-receipt-payload-v2";

// The two directions the payload MAC keys are derived for. Fixed by the handshake
// roles (not by local/partner), so both parties key the two directions identically.
const RECEIPT_PAYLOAD_MAC_DIRECTIONS = {
  initiatorToResponder: "initiator-to-responder",
  responderToInitiator: "responder-to-initiator",
} as const;

const RECEIPT_BINDER_LABEL = "alcove-signed-receipt-binder-v2";

const RECEIPT_PAYLOAD_MAC_BYTES = 32;

const RECEIPT_BINDER_BYTES = 32;

// --- Per-exchange replay binder ----------------------------------------------

/**
 * Derive the per-exchange replay binder folded into the signed receipt
 * content; its derivation and what it pairs are in
 * docs/spec/SIGNED_RECEIPT.md ("Replay binder").
 *
 * Both parties must call this with the SAME `role` argument, the initiator's:
 * the role suffix is HKDF domain separation, not a per-party value, so
 * passing the local role instead would give the two parties different binders
 * and fail the swap. Passing an unrecognized role throws rather than silently
 * deriving one the two parties may not agree on, mirroring
 * {@link deriveAbortToken}.
 */
export async function deriveReceiptBinder(
  sessionKey: Uint8Array<ArrayBuffer>,
  role: HandshakeRole,
): Promise<string> {
  if (role !== "initiator" && role !== "responder")
    throw new InternalConsistencyError(
      `deriveReceiptBinder: unknown role ${JSON.stringify(role)}; expected ` +
        `"initiator" or "responder"`,
    );
  const bytes = await hkdfDerive(
    sessionKey,
    `${RECEIPT_BINDER_LABEL}:${role}`,
    RECEIPT_BINDER_BYTES,
  );
  return toBase64Url(bytes);
}

// --- Receipt content ---------------------------------------------------------

/**
 * The mutually-verifiable facts both parties sign. Every field is one both
 * parties derive byte-identically after a successful exchange, so a
 * signature over them is evidence a third party (given the pinned
 * fingerprints) can check against either party's view:
 * - `termsHash`: the agreed-terms hash (computeTermsHash; both compute the
 *   same).
 * - `initiatorToResponderPayload` / `responderToInitiatorPayload`: a
 *   session-keyed MAC of the committed payload that flowed in each
 *   direction, keyed by the fixed handshake roles. The empty (no-data)
 *   direction MACs a canonical empty payload, so it too matches on both
 *   sides.
 * - `binder`: the per-exchange session-derived replay binder; identical for
 *   both.
 *
 * One-party-only facts (recordsExposed, the retention pointer, the salted
 * record commitments, the association-table pairing) are absent -- they are
 * not mutually verifiable. Full rationale: docs/spec/EXCHANGE_RECORD.md
 * ("Signed receipt").
 */
export interface ReceiptContent {
  termsHash: string;
  /** Session-keyed MAC of the data the initiator sent to the responder (base64url). */
  initiatorToResponderPayload: string;
  /** Session-keyed MAC of the data the responder sent to the initiator (base64url). */
  responderToInitiatorPayload: string;
  /** The per-exchange replay binder (base64url); identical for both parties. */
  binder: string;
}

/**
 * Derive the per-direction payload MAC key from the session key: HKDF-SHA-256 with
 * a prefix-free label whose direction suffix separates the two directions. Both
 * parties hold the session key, so both derive the same key for each direction.
 * Derived at sign/verify time only -- NEVER stored in the receipt, which holds
 * only the resulting MAC value.
 */
async function deriveDirectionalPayloadMacKey(
  sessionKey: Uint8Array<ArrayBuffer>,
  direction: (typeof RECEIPT_PAYLOAD_MAC_DIRECTIONS)[keyof typeof RECEIPT_PAYLOAD_MAC_DIRECTIONS],
): Promise<Uint8Array<ArrayBuffer>> {
  return hkdfDerive(
    sessionKey,
    `${RECEIPT_PAYLOAD_MAC_LABEL}:${direction}`,
    RECEIPT_PAYLOAD_MAC_BYTES,
  );
}

/**
 * Compute the directional payload MAC over the committed payload's canonical
 * encoding, under a session-derived per-direction key. Its construction and
 * what keying it off the session key buys: docs/spec/EXCHANGE_RECORD.md
 * ("Receipt content"). The payload passed in must already be the record
 * format's committed-payload shape, not the transport's, or the two parties
 * MAC different bytes for the same logical data.
 */
async function macCommittedPayload(
  macKey: Uint8Array<ArrayBuffer>,
  payload: CommittedPayload,
): Promise<string> {
  return toBase64Url(await canonicalHmacSha256(macKey, payload));
}

/**
 * Assemble the receipt content both parties sign, from the facts each holds after
 * the exchange. `handshakeRole` fixes which of this party's payloads is the
 * initiator-to-responder direction and which is the responder-to-initiator one, so
 * both parties key the two directions identically regardless of which is "local".
 * The directional payload MAC keys are derived here from `sessionKey`, used, and
 * discarded -- they are not part of the returned content and never persisted.
 *
 * @param handshakeRole  This party's handshake role.
 * @param termsHash      The agreed-terms hash (both parties compute the same value).
 * @param localPayloadSent      The committed payload THIS party sent the partner.
 * @param partnerPayloadReceived The committed payload THIS party received.
 * @param binder         The per-exchange replay binder (see deriveReceiptBinder).
 * @param sessionKey     The exchange's session key, used to derive the per-direction
 *                       payload MAC keys (both parties hold it).
 */
export async function buildReceiptContent(
  handshakeRole: HandshakeRole,
  termsHash: string,
  localPayloadSent: CommittedPayload,
  partnerPayloadReceived: CommittedPayload,
  binder: string,
  sessionKey: Uint8Array<ArrayBuffer>,
): Promise<ReceiptContent> {
  // The initiator's outbound payload is its localPayloadSent; the responder's
  // outbound payload is likewise its localPayloadSent. Keying by role -- not by
  // local/partner -- makes both parties place the same MAC under the same direction
  // key, so their content objects are byte-identical.
  const [initiatorToResponder, responderToInitiator] =
    handshakeRole === "initiator"
      ? [localPayloadSent, partnerPayloadReceived]
      : [partnerPayloadReceived, localPayloadSent];
  const [i2rKey, r2iKey] = await Promise.all([
    deriveDirectionalPayloadMacKey(
      sessionKey,
      RECEIPT_PAYLOAD_MAC_DIRECTIONS.initiatorToResponder,
    ),
    deriveDirectionalPayloadMacKey(
      sessionKey,
      RECEIPT_PAYLOAD_MAC_DIRECTIONS.responderToInitiator,
    ),
  ]);
  const [initiatorToResponderPayload, responderToInitiatorPayload] =
    await Promise.all([
      macCommittedPayload(i2rKey, initiatorToResponder),
      macCommittedPayload(r2iKey, responderToInitiator),
    ]);
  return {
    termsHash,
    initiatorToResponderPayload,
    responderToInitiatorPayload,
    binder,
  };
}

/**
 * Build the canonical bytes one party signs for a receipt, laid out in
 * docs/spec/EXCHANGE_RECORD.md ("Receipt signature"). The `signer` member
 * binds the SIGNER's own fingerprint and role, which is what makes the two
 * signature blocks in a dual-signed record non-interchangeable. Field order
 * is irrelevant here -- the canonical encoder sorts keys.
 */
function receiptSignatureBytes(
  content: ReceiptContent,
  signerFingerprint: string,
  signerRole: HandshakeRole,
): Uint8Array<ArrayBuffer> {
  // Reconstruct the content in a fixed shape so the signed bytes never depend
  // on extra properties or key order a caller's object might hold, mirroring
  // signingIdentity's certificateBody.
  const canonical: Record<string, CanonicalValue> = {
    termsHash: content.termsHash,
    initiatorToResponderPayload: content.initiatorToResponderPayload,
    responderToInitiatorPayload: content.responderToInitiatorPayload,
    binder: content.binder,
  };
  return canonicalBytes({
    domain: RECEIPT_CONTENT_DOMAIN,
    content: canonical,
    signer: { fingerprint: signerFingerprint, role: signerRole },
  });
}

// --- Sign / verify -----------------------------------------------------------

/**
 * Sign the receipt content with `signer`'s P-256 private key, returning
 * the unpadded base64url ECDSA signature over the signer-bound canonical
 * bytes (the shared content plus this signer's own certificate fingerprint
 * and handshake role, see {@link receiptSignatureBytes}). ECDSA signing is
 * randomized, so two calls over identical input produce different
 * signatures; what reproduces across implementations is the signed bytes,
 * and therefore which signatures verify.
 *
 * @param signer  This party's certificate and the key that signs for it.
 * @param content   The shared receipt content both parties sign.
 * @param signerRole  This signer's handshake role, bound into the signed
 *   bytes.
 * @internal
 */
export async function signReceiptContent(
  signer: SigningKeyHandle,
  content: ReceiptContent,
  signerRole: HandshakeRole,
): Promise<string> {
  const fingerprint = await computeCertificateFingerprint(signer.certificate);
  return signWithP256(
    signer.privateKey,
    receiptSignatureBytes(content, fingerprint, signerRole),
  );
}

/**
 * Sign the receipt content with every key `signer` holds, over the one set
 * of signer-bound bytes: the ECDSA signature {@link signReceiptContent}
 * makes, and, for a dual certificate, a pure ML-DSA-87 signature with an
 * empty context (docs/spec/EXCHANGE_RECORD.md, "The v2 signed receipt").
 *
 * @throws {SigningError} for a handle whose ML-DSA-87 key does not go with
 *   its certificate: none beside a dual certificate, or one beside any other.
 * @internal
 */
export async function signReceiptBlock(
  signer: SigningKeyHandle,
  content: ReceiptContent,
  signerRole: HandshakeRole,
): Promise<SignedReceiptParty> {
  const { certificate, mlDsaPrivateKey } = signer;
  const dual = isDualCertificate(certificate);
  if (dual !== (mlDsaPrivateKey !== undefined))
    throw new SigningError(
      dual
        ? "the signing certificate has an ML-DSA-87 key, and the signer has " +
            "none to sign the receipt with"
        : "the signer has an ML-DSA-87 key, and its certificate has none",
    );
  const bytes = receiptSignatureBytes(
    content,
    await computeCertificateFingerprint(certificate),
    signerRole,
  );
  const signature = await signWithP256(signer.privateKey, bytes);
  if (mlDsaPrivateKey === undefined) return { certificate, signature };
  return {
    certificate,
    signature,
    mlDsaSignature: await signWithMlDsa87(mlDsaPrivateKey, bytes),
  };
}

/** Whether the ECDSA `signature` verifies over `bytes` under `certificate`'s
 * P-256 key; `false` for a malformed signature or key, never a throw. */
async function verifyEcdsaReceiptSignature(
  certificate: SigningCertificate,
  signature: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  try {
    const sig = decodeEcdsaSignature(signature, "receipt signature");
    const key = await importPublicSigningKey(certificate.publicKey);
    return await verifyWithP256(key, sig, bytes);
  } catch {
    return false;
  }
}

/**
 * Whether the ECDSA `signature` is a valid ECDSA P-256 signature over
 * `content` bound to the signer identified by `certificate` and
 * `signerRole`, under `certificate`'s public key. The signed bytes are
 * reconstructed from the shared content plus the signer's OWN certificate
 * fingerprint and role, so a signature made by one party does not verify
 * when checked as the other's. A boolean verdict, never a throw: a malformed
 * signature or public key is a `false`, so a caller feeding a
 * partner-supplied signature always gets a verdict. The signature must be the
 * fixed-length raw `r || s` encoding; any other length is a `false` rather
 * than a decode attempt.
 *
 * The ECDSA half alone: a dual certificate's receipt signature is checked
 * whole by {@link checkReceiptSignatures}.
 *
 * This checks only the signature; the certificate's trust (pin +
 * self-signature) and identity binding MUST already have been gated by
 * {@link verifyPresentedCertificate} BEFORE this is consulted (see
 * {@link verifyPartnerReceipt}) -- verifying against an untrusted
 * certificate proves only that the certificate signed itself, not that it
 * is the pinned partner.
 * @internal
 */
export async function verifyReceiptSignature(
  certificate: SigningCertificate,
  content: ReceiptContent,
  signature: string,
  signerRole: HandshakeRole,
): Promise<boolean> {
  const fingerprint = await computeCertificateFingerprint(certificate);
  return verifyEcdsaReceiptSignature(
    certificate,
    signature,
    receiptSignatureBytes(content, fingerprint, signerRole),
  );
}

/**
 * Check every receipt signature `block`'s certificate calls for, over
 * `content` bound to the block's certificate and `signerRole`: the ECDSA
 * signature, and beside a dual certificate the ML-DSA-87 one, which is
 * checked where `mlDsa87` verifies ML-DSA-87 and reported unchecked
 * elsewhere. A block whose ML-DSA-87 signature its certificate does not call
 * for, or that lacks one its certificate does, fails. Never throws, as
 * {@link verifyReceiptSignature} does not, and holds the same precondition: the
 * certificate's trust is decided before this is consulted.
 * @internal
 */
export async function checkReceiptSignatures(
  block: SignedReceiptParty,
  content: ReceiptContent,
  signerRole: HandshakeRole,
  mlDsa87: MlDsa87Support = RUNTIME_ML_DSA_87_SUPPORT,
): Promise<SignatureCheck> {
  const { certificate, mlDsaSignature } = block;
  const dual = isDualCertificate(certificate);
  if (dual !== (mlDsaSignature !== undefined)) return "failed";
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = receiptSignatureBytes(
      content,
      await computeCertificateFingerprint(certificate),
      signerRole,
    );
  } catch {
    return "failed";
  }
  if (!(await verifyEcdsaReceiptSignature(certificate, block.signature, bytes)))
    return "failed";
  if (!dual || mlDsaSignature === undefined) return "verified";
  let signature: Uint8Array<ArrayBuffer>;
  try {
    signature = decodeMlDsa87Signature(
      mlDsaSignature,
      "receipt ML-DSA-87 signature",
    );
  } catch {
    return "failed";
  }
  if (!(await mlDsa87.verifies())) return "ml-dsa-87-not-checked";
  try {
    const key = await importMlDsa87PublicKey(certificate.mlDsaPublicKey);
    return (await verifyWithMlDsa87(key, signature, bytes))
      ? "verified"
      : "failed";
  } catch {
    return "failed";
  }
}

// --- Dual-signed record ------------------------------------------------------

/**
 * One party's contribution to a dual-signed record: its self-signed
 * certificate (holding its identity and public key) and its signature over
 * the receipt content bound to this party's own fingerprint and role. A
 * verifier trusts the certificate by fingerprint pin, then checks the
 * signature (against bytes bound to this party) and the certificate's
 * identity binding.
 */
export interface SignedReceiptParty {
  certificate: SigningCertificate;
  /** ECDSA P-256 signature (unpadded base64url raw `r || s`) over the receipt
   * content bound to this party's fingerprint and role. */
  signature: string;
  /** ML-DSA-87 signature (unpadded base64url) over the same bytes, present
   * exactly when {@link certificate} is a dual v2 certificate. */
  mlDsaSignature?: string;
}

/**
 * A dual-signed exchange record: the mutually-verifiable receipt content
 * plus both parties' certificates and signatures, serialized via the
 * canonical encoding so the verification item can parse it back. Roles are
 * fixed by the handshake (initiator / responder), not by "local"/"partner",
 * so both parties sign and store the same content and the same two
 * signature blocks: each party copies the signature the other sent rather
 * than re-deriving it, and those fields agree byte for byte across the two
 * copies even though ECDSA signing is randomized. A third party
 * holding a record can re-encode either signature (ECDSA is malleable in
 * `s`) and produce a differing copy that still verifies, so the artifacts
 * are compared by verifying them, not by hashing the file. Full detail:
 * docs/spec/EXCHANGE_RECORD.md ("Signed receipt file").
 */
export interface DualSignedRecord {
  version: SignedReceiptVersion;
  content: ReceiptContent;
  initiator: SignedReceiptParty;
  responder: SignedReceiptParty;
  /**
   * The linkage terms of the party the holder of this copy exchanged with,
   * retained beside the signed content so the agreed-terms hash can be
   * re-derived from the receipt and the holder's own terms, with no second
   * file. This is the one field the two parties' copies differ in: each
   * holds the OTHER party's terms.
   *
   * UNSIGNED: neither signature covers it, so a verifier re-derives the
   * hash from it and compares (recordVerification.ts,
   * signedReceiptVerification.ts) rather than trusting the copy -- terms
   * that do not reproduce `content.termsHash` are a mismatch, unless they
   * state the verifier's own terms (verificationTerms.ts). Absent from a
   * receipt whose holder stripped them, or whose copy this build could not
   * read (see {@link readDualSignedRecord}): it verifies exactly as it does
   * with them and leaves the hash to be checked against a supplied
   * document instead.
   */
  partnerTerms?: LinkageTerms;
}

// --- Schema (for the verification item to parse back) ------------------------

// The signature travels on an untrusted partner wire frame, so a ~512MB frame
// would otherwise pass the shape schema before any signature work; the
// base64url cap (boundedBase64Url.ts) rejects it at parse. The certificate beside it is bounded by
// boundedWireCertificateSchema, shared with the terms exchange's own
// certificate field (signingIdentity.ts).
const ReceiptContentSchema: z.ZodType<ReceiptContent> = z.object({
  termsHash: boundedBase64UrlSchema,
  initiatorToResponderPayload: boundedBase64UrlSchema,
  responderToInitiatorPayload: boundedBase64UrlSchema,
  binder: boundedBase64UrlSchema,
});

// A block admits no member beyond its three, and holds `mlDsaSignature`
// exactly beside a dual certificate. The stored receipt and the swap frame
// share it.
const SignedReceiptPartySchema: z.ZodType<SignedReceiptParty> = z
  .strictObject({
    certificate: boundedWireCertificateSchema,
    signature: boundedBase64UrlSchema,
    mlDsaSignature: boundedMlDsa87SignatureSchema.optional(),
  })
  .superRefine((block, context) => {
    const dual = isDualCertificate(block.certificate);
    if (dual !== (block.mlDsaSignature !== undefined))
      context.addIssue({
        code: "custom",
        path: ["mlDsaSignature"],
        message: dual
          ? "a block whose certificate has an ML-DSA-87 key states " +
            "mlDsaSignature"
          : "a block whose certificate has no ML-DSA-87 key states no " +
            "mlDsaSignature",
      });
  });

// The carried terms are partner-authored, so they are read through
// safeParseLinkageTerms -- the same capped camelize pre-pass and bounded
// schema every other path that parses a partner's terms takes
// (docs/spec/PARSED_INPUT_BOUNDS.md, "Application-layer parsed-input bounds";
// docs/spec/TRANSFORM_PARAMETER_BOUNDS.md, "Transform-parameter declared
// types"). The pre-pass is what holds the width
// budget: the schema's own well-formedness walk is unbounded over a single
// `transform.params` value, so a document past MAX_NODE_COUNT is refused
// before that walk runs. The non-throwing helper returns its bound refusals
// as a result rather than a throw out of the enclosing read.
//
// The document is outside both signatures, so a copy this build cannot read
// is set aside (see readDualSignedRecord) rather than failing the receipt.
const DualSignedRecordSignedFieldsSchema = z.object({
  version: z.literal(SIGNED_RECEIPT_V2_VERSION),
  content: ReceiptContentSchema,
  initiator: SignedReceiptPartySchema,
  responder: SignedReceiptPartySchema,
});

/**
 * The version a receipt of these two blocks is written at: v1 where both
 * certificates are v1, which a build reading v1 alone still reads, and v2
 * otherwise.
 */
export function signedReceiptVersionFor(
  initiator: SignedReceiptParty,
  responder: SignedReceiptParty,
): SignedReceiptVersion {
  return initiator.certificate.version === SIGNING_CERTIFICATE_VERSION &&
    responder.certificate.version === SIGNING_CERTIFICATE_VERSION
    ? SIGNED_RECEIPT_VERSION
    : SIGNED_RECEIPT_V2_VERSION;
}

/** Serialize a {@link DualSignedRecord} to its on-disk/download string form:
 * pretty JSON with a trailing newline, matching the exchange-record on-disk form.
 * This is the human-readable persisted form, NOT the canonical encoding (which is
 * only the bytes that are signed). */
export function serializeDualSignedRecord(record: DualSignedRecord): string {
  return JSON.stringify(record, null, 2) + "\n";
}

/** A signed receipt read from a raw value: the record, and whether its
 * carried partner terms were set aside. */
export interface ReadDualSignedRecord {
  record: DualSignedRecord;
  /** True when the receipt carried partner terms this build could not read.
   * They are absent from {@link record}, which then reads as a receipt that
   * carried none. */
  carriedTermsSetAside: boolean;
}

/**
 * Parse and validate a {@link DualSignedRecord} from a raw value (e.g. the result
 * of `JSON.parse`). An earlier version a migration reads is migrated in memory,
 * `raw` left as it is; any other `version` than the current one is refused.
 * Shape validation only -- signature, certificate, and pin verification belong to
 * `verifyDualSignedRecord` (signedReceiptVerification.ts), which a caller runs on
 * the parsed record.
 *
 * Every member either signature covers, and the certificates, are validated
 * strictly: a receipt whose signed content, certificate or signature block does
 * not parse is refused. The carried `partnerTerms` lie outside both signatures
 * (docs/spec/EXCHANGE_RECORD.md, "The unsigned envelope"), so a copy the
 * bounded linkage-terms schema refuses is set aside instead: the record is
 * returned without it, as a receipt that carried none, and the result says so.
 * A later build that tightens the terms schema therefore still verifies the
 * signatures of a receipt an earlier build wrote. The carried terms are
 * taken off before the migration runs, so it never copies them.
 *
 * @param migrations the format's migrations; this build's by default.
 * @throws {FormatMigrationError} if a migration fails.
 * @throws {z.ZodError} if validation of any member but the carried terms fails.
 */
export function readDualSignedRecord(
  raw: unknown,
  migrations: FormatMigrations<string> = SIGNED_RECEIPT_MIGRATIONS,
): ReadDualSignedRecord {
  let carried: unknown;
  let document = raw;
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const withoutTerms = { ...(raw as Record<string, unknown>) };
    if (Object.hasOwn(withoutTerms, "partnerTerms")) {
      carried = withoutTerms["partnerTerms"];
      delete withoutTerms["partnerTerms"];
    }
    document = withoutTerms;
  }
  const signed = DualSignedRecordSignedFieldsSchema.parse(
    migrateOnRead(document, migrations),
  );
  if (carried === undefined)
    return { record: signed, carriedTermsSetAside: false };
  const terms = safeParseLinkageTerms(carried);
  return terms.success
    ? {
        record: { ...signed, partnerTerms: terms.data },
        carriedTermsSetAside: false,
      }
    : { record: signed, carriedTermsSetAside: true };
}

/**
 * {@link readDualSignedRecord}'s record alone. A caller that tells its reader
 * what a set-aside copy meant reads through that function instead, since this
 * one does not say whether the receipt carried terms that were set aside.
 *
 * @param migrations the format's migrations; this build's by default.
 * @throws {FormatMigrationError} if a migration fails.
 * @throws {z.ZodError} if validation of any member but the carried terms fails.
 */
export function parseDualSignedRecord(
  raw: unknown,
  migrations: FormatMigrations<string> = SIGNED_RECEIPT_MIGRATIONS,
): DualSignedRecord {
  return readDualSignedRecord(raw, migrations).record;
}

// --- Wire exchange -----------------------------------------------------------

// The frame one party sends the other: its certificate and its signature over the
// shared receipt content. The content itself is NOT on the wire -- both parties
// compute it locally from state they already hold (the record commitments, the
// terms hash, and the session-derived binder), so the receiver rebuilds the same
// content and verifies the signature against it. A partner that signed a DIFFERENT
// content therefore fails verification here, not by a content comparison. The
// frame is the block the receipt stores, a dual certificate's ML-DSA-87
// signature included.
const receiptWireSchema = SignedReceiptPartySchema;

type ReceiptWireMessage = SignedReceiptParty;

/**
 * A dedicated error kind for the receipt step so the CLI can report a
 * failed partner-signature or fingerprint-pin check as a security event
 * distinct from a plain transport drop. It is a {@link ConnectionError} of
 * kind `"security"`, marking it as a trust-boundary failure a consumer must
 * not silently retry. The CLI's exit-code mapping reads the class and
 * yields 76 (EX_PROTOCOL): the partner's certificate or signature was
 * refused, not this party's configuration, and a retry meets the same
 * partner.
 */
export class ReceiptVerificationError extends ConnectionError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, "security", options);
    this.name = "ReceiptVerificationError";
  }
}

/**
 * Verify a partner's presented receipt: the certificate is trusted by pin
 * (self-signature + pinned fingerprint) and authorizes the partner's
 * AGREED-TERMS identity, and only then does the signature verify over the
 * shared content bound to the partner's role. The fingerprint-pin check
 * runs strictly before the signature check, fail-closed: an untrusted,
 * unpinned, mismatched, or wrong-identity certificate throws before the
 * signature is examined, so a partner whose certificate is not the pinned
 * identity is rejected without the receipt's signature ever being trusted.
 *
 * @param partnerRole  The partner's handshake role (the opposite of the
 *   local party's), bound into the signed bytes the partner's signature is
 *   checked against.
 * @param partnerAssertedIdentity  The identity the partner used in the
 *   AGREED TERMS (`partnerTerms.identity`), which the pinned certificate
 *   must authorize -- NOT the certificate's own identity, whose use would
 *   make the authorization a tautology.
 *
 * Every signature the certificate calls for is checked: a dual certificate's
 * ML-DSA-87 self-signature and receipt signature beside the ECDSA ones,
 * where `mlDsa87` verifies ML-DSA-87. Either half that does not verify fails
 * as a v1 signature does.
 *
 * @returns the partner's block, and whether any ML-DSA-87 signature in it
 *   went unchecked.
 * @throws {ReceiptVerificationError} on an untrusted/unpinned/mismatched
 *   certificate, a certificate that does not authorize the agreed-terms
 *   identity, or a signature that does not verify.
 */
async function verifyPartnerReceipt(
  wire: ReceiptWireMessage,
  content: ReceiptContent,
  pinnedFingerprint: string | undefined,
  partnerRole: HandshakeRole,
  partnerAssertedIdentity: string,
  mlDsa87: MlDsa87Support,
): Promise<{ party: SignedReceiptParty; mlDsa87NotChecked: boolean }> {
  // Fingerprint-pin (and self-signature and identity-binding) check first,
  // fail-closed: verifyPresentedCertificate throws SigningError for an
  // unpinned, untrusted, mismatched, or wrong-identity certificate before we
  // ever consult the signature. The asserted identity is the partner's
  // agreed-terms identity, so the pinned certificate must authorize the
  // identity the partner used in the agreed terms -- not merely match its
  // own identity. Re-tag as a ReceiptVerificationError so the receipt
  // step's failures share one security-kind error the CLI reports clearly.
  //
  // The gate's own condition is carried onto the re-raise, so a consumer
  // deciding on WHICH check refused -- the self-attested record's statement
  // about the certificate the partner presented -- reads a value rather than
  // this composed message (see PARTNER_CERTIFICATE_MISMATCH_OBSERVED).
  let selfSignature: SignatureCheck;
  try {
    selfSignature = await verifyPresentedCertificate({
      certificate: wire.certificate,
      pinnedFingerprint,
      assertedIdentity: partnerAssertedIdentity,
      mlDsa87,
    });
  } catch (err) {
    const refusal = new ReceiptVerificationError(
      "partner certificate is not trusted: " +
        (err instanceof Error ? err.message : String(err)),
      { cause: err },
    );
    const condition = partnerCertificateCondition(err);
    throw condition === undefined
      ? refusal
      : withPartnerCertificateCondition(refusal, condition);
  }
  // Only after the certificate is trusted by pin do we check the signature over
  // the shared receipt content bound to the partner's role. A partner that signed a
  // different content (or a different exchange, via a different binder), or whose
  // signature block was swapped with the local party's (a different bound role),
  // fails here.
  //
  // This refusal takes no partner-certificate condition, and must not: the
  // certificate reached here by matching the pin, so what failed is the
  // signature over it, not the identity behind it.
  const signatures = await checkReceiptSignatures(
    wire,
    content,
    partnerRole,
    mlDsa87,
  );
  if (signatures === "failed")
    throw new ReceiptVerificationError(
      "partner receipt signature does not verify against this exchange's " +
        "content; the signature is invalid, or the partner signed a different " +
        "exchange (a receipt from another session cannot be presented as " +
        "evidence of this one)",
    );
  const party: SignedReceiptParty =
    wire.mlDsaSignature === undefined
      ? { certificate: wire.certificate, signature: wire.signature }
      : {
          certificate: wire.certificate,
          signature: wire.signature,
          mlDsaSignature: wire.mlDsaSignature,
        };
  return {
    party,
    mlDsa87NotChecked:
      selfSignature === "ml-dsa-87-not-checked" ||
      signatures === "ml-dsa-87-not-checked",
  };
}

/** Inputs to {@link exchangeSignedReceipt}: this party's signer and the
 * pinned partner fingerprint, the partner's agreed-terms identity, plus the
 * locally-built receipt content. */
export interface SignedReceiptExchangeInputs {
  signer: SigningKeyHandle;
  /** The partner fingerprint the terms exchange resolved: the configured pin,
   * or the certificate adopted at first authenticated contact. A caller
   * passing none has verification fail closed. */
  pinnedFingerprint: string | undefined;
  /** The identity the partner used in the AGREED TERMS (`partnerTerms.identity`).
   * The pinned certificate must authorize this exact identity, so the authorization
   * binds the partner's agreed-terms identity rather than restating the certificate's
   * own. */
  partnerIdentity: string;
  content: ReceiptContent;
  /** The partner's linkage terms, as the terms exchange parsed them, retained
   * in the record's unsigned envelope. */
  partnerTerms: LinkageTerms;
  /**
   * Called once the swap completes when the partner's certificate is dual and
   * this runtime does not verify ML-DSA-87, so its ML-DSA-87 signatures were
   * not checked here: the receipt is written as received, and the caller
   * tells its operator (docs/spec/SIGNED_RECEIPT.md, "The v2 signed
   * receipt").
   */
  onPartnerMlDsa87NotChecked?: () => void;
  /** What this runtime does with ML-DSA-87; the process's probes by default. */
  mlDsa87?: MlDsa87Support;
}

/**
 * Run the signature exchange over an open {@link MessageConnection} at the
 * conclusion of a successful exchange, producing one
 * {@link DualSignedRecord} holding both parties' signatures and
 * certificates.
 *
 * Both parties compute the SAME receipt content locally (the caller passes
 * it in), sign it with every key the signer holds, and swap
 * `{certificate, signature, mlDsaSignature}` frames, the last member beside a
 * dual certificate only. The record is written at the version
 * {@link signedReceiptVersionFor} picks for the two blocks. Deterministic
 * sender ordering (initiator sends first) follows the existing
 * control-frame convention (see exchangePayloads): the initiator sends then
 * receives; the responder receives then sends. Each party verifies the
 * partner's certificate fingerprint against the pin BEFORE the signature,
 * and a failure throws a {@link ReceiptVerificationError} that terminates
 * the exchange -- the partner signature is not persisted as a valid
 * artifact.
 *
 * Known limitation, accepted not mitigated: this is post-result evidence,
 * not a fair exchange -- a party may capture the partner's signature and
 * decline to send its own; any failure terminates the run. See
 * docs/spec/SIGNED_RECEIPT.md.
 */
export async function exchangeSignedReceipt(
  conn: MessageConnection,
  handshakeRole: HandshakeRole,
  inputs: SignedReceiptExchangeInputs,
): Promise<DualSignedRecord> {
  const { signer, pinnedFingerprint, partnerIdentity, content, partnerTerms } =
    inputs;
  const mlDsa87 = inputs.mlDsa87 ?? RUNTIME_ML_DSA_87_SUPPORT;
  // This party signs bytes bound to its OWN role; the partner's role is the
  // opposite, and its signature is verified against bytes bound to that role.
  const partnerRole: HandshakeRole =
    handshakeRole === "initiator" ? "responder" : "initiator";
  const localParty = await signReceiptBlock(signer, content, handshakeRole);
  const localFrame: ReceiptWireMessage = localParty;

  let partner: { party: SignedReceiptParty; mlDsa87NotChecked: boolean };
  if (handshakeRole === "initiator") {
    await conn.send(localFrame);
    const partnerWire = await receiveAfterTerms(conn, receiptWireSchema);
    // The responder sends its frame once it has read this party's.
    conn.markAllSentRead?.();
    partner = await verifyPartnerReceipt(
      partnerWire,
      content,
      pinnedFingerprint,
      partnerRole,
      partnerIdentity,
      mlDsa87,
    );
  } else {
    // Responder: receive and verify the partner's frame first, then send its own
    // terminal frame. verifyPartnerReceipt runs before this side's send, so a
    // fingerprint/signature failure terminates before the responder discloses its
    // own signature -- fail-closed, and the partner is left with no valid artifact.
    const partnerWire = await receiveAfterTerms(conn, receiptWireSchema);
    partner = await verifyPartnerReceipt(
      partnerWire,
      content,
      pinnedFingerprint,
      partnerRole,
      partnerIdentity,
      mlDsa87,
    );
    // The receipt exchange's terminal frame. Like exchangePayloads' responder
    // send, it relies on the transport's exactly-once-or-terminal delivery of the
    // final frame (a durable send drained by the clean close, or a flushed
    // buffer); no application-level dedup. See exchangePayloads for the contract.
    await conn.send(localFrame);
  }
  if (partner.mlDsa87NotChecked) inputs.onPartnerMlDsa87NotChecked?.();

  const [initiatorParty, responderParty] =
    handshakeRole === "initiator"
      ? [localParty, partner.party]
      : [partner.party, localParty];

  return {
    version: signedReceiptVersionFor(initiatorParty, responderParty),
    content,
    initiator: initiatorParty,
    responder: responderParty,
    partnerTerms,
  };
}
