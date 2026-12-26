import { z } from "zod";
import { maxCodeUnits } from "@alcove/document-schema/maxCodeUnits";

import { camelizeKeys } from "@alcove/document-schema/camelizeKeys";
import {
  annotate,
  annotationKey,
  annotationOf,
} from "@alcove/errors/failureAnnotation";
import { partnerPinIsPresent } from "../config/signing.ts";
import { MAX_TEXT_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { canonicalBytes } from "@alcove/document-schema/canonical";
import { loneSurrogateIndex } from "@alcove/untrusted-text/wellFormedString";
import {
  bytesEqual,
  fromBase64Url,
  sha256,
  toBase64Url,
} from "@alcove/crypto-primitives/crypto";
import {
  SigningError,
  assertP256SigningKey,
  assertPrivateKeyMatchesPublic,
  assertSigningKeyMatchesPublic,
  decodeEcdsaSignature,
  exportPublicSigningKey,
  generateP256PrivateJwk,
  importP256SigningKeyPair,
  importPrivateSigningKey,
  importPublicSigningKey,
  signWithP256,
  verifyWithP256,
} from "./signingKeys.ts";
import {
  RUNTIME_ML_DSA_87_SUPPORT,
  assertMlDsa87PublicKeyEncoding,
  assertMlDsa87SigningKey,
  decodeMlDsa87Signature,
  exportMlDsa87PublicKey,
  generateMlDsa87PrivateJwk,
  importMlDsa87KeyPair,
  importMlDsa87PrivateKey,
  importMlDsa87PublicKey,
  signWithMlDsa87,
  verifyWithMlDsa87,
} from "./mlDsa87.ts";
import {
  boundedBase64UrlSchema,
  boundedMlDsa87PublicKeySchema,
  boundedMlDsa87SignatureSchema,
} from "../internal/records/boundedBase64Url.ts";
import {
  migrateOnRead,
  readableFormatVersions,
} from "@alcove/document-schema/formatMigration";
import {
  signSuccessionStatement,
  verifySuccessionSignature,
} from "../internal/records/signingSuccession.ts";

import type { CanonicalValue } from "@alcove/document-schema/canonical";
import type { FormatMigrations } from "@alcove/document-schema/formatMigration";
import type {
  MlDsa87PrivateJwk,
  MlDsa87PublicJwk,
  MlDsa87Support,
} from "./mlDsa87.ts";
import type { P256PrivateJwk, P256PublicJwk } from "./signingKeys.ts";

// The long-lived signing identity that backs certificate-mode exchange
// receipts (Phase 2). Each party generates one keypair and one self-signed
// certificate holding its `identity`, persists it owner-read-only, and
// reuses it across every exchange and every partner. The partner pins this
// certificate's fingerprint before or at their first exchange; every later
// receipt verifies against the same key, so the identity must stay stable for
// its whole life. Regenerating it invalidates any fingerprint a partner has
// pinned.
//
// Trust model: pinned self-signed. There is no CA chain and no revocation --
// the fingerprint pin, authenticated by the channel the invitation travelled,
// is the trust anchor. The certificate format is a small canonical-JSON
// document signed over its RFC 8785 canonical bytes; see
// docs/SECURITY_DESIGN.md.
//
// Key handling, the signature encoding, and the algorithm parameters live in
// signingKeys.ts, shared with signedReceipt.ts.

export { SigningError } from "./signingKeys.ts";
export type { P256PrivateJwk } from "./signingKeys.ts";
export type { MlDsa87PrivateJwk, MlDsa87PublicJwk } from "./mlDsa87.ts";

// --- Versions and domains ----------------------------------------------------

/** The v1 certificate format version: ECDSA over P-256 alone. A certificate
 * has no migration step, since its fingerprint covers its version, so a reader
 * reads each version it knows as written and refuses any other. */
export const SIGNING_CERTIFICATE_VERSION = "alcove-signing-cert/v1";

/** The v2 certificate format version: the v1 members, and in a dual
 * certificate an ML-DSA-87 key and self-signature beside them. */
export const SIGNING_CERTIFICATE_V2_VERSION = "alcove-signing-cert/v2";

/** The v1 version of the on-disk signing identity file (private key +
 * certificate), the version this build writes. */
export const SIGNING_IDENTITY_VERSION = "alcove-signing-identity/v1";

/** The v2 version of the on-disk signing identity file, the version a loaded
 * identity is at. */
export const SIGNING_IDENTITY_V2_VERSION = "alcove-signing-identity/v2";

/**
 * The signing identity file's migrations, run in memory at every load; the
 * file is never rewritten. The v1 step moves the version alone and keeps the
 * members v1 reads, and the identity keeps its v1 certificate, whose
 * fingerprint covers its own version.
 */
export const SIGNING_IDENTITY_MIGRATIONS: FormatMigrations<string> =
  Object.freeze({
    fileName: "The signing key file",
    versionField: "version",
    current: SIGNING_IDENTITY_V2_VERSION,
    steps: Object.freeze([
      {
        from: SIGNING_IDENTITY_VERSION,
        to: SIGNING_IDENTITY_V2_VERSION,
        migrate: (document: Record<string, unknown>) => {
          const certificate = document["certificate"];
          const certificateVersion =
            certificate !== null && typeof certificate === "object"
              ? (certificate as Record<string, unknown>)["version"]
              : undefined;
          // A certificate stating no version is left to the schema, which names
          // what is missing.
          if (
            certificateVersion !== undefined &&
            certificateVersion !== SIGNING_CERTIFICATE_VERSION
          )
            throw new Error(
              `its certificate is not an ${SIGNING_CERTIFICATE_VERSION} certificate`,
            );
          return {
            privateKey: document["privateKey"],
            certificate,
          };
        },
      },
    ]),
    failureRemedy:
      "Make a new signing key, which every partner must pin again.",
  });

// Domain-separation labels folded into the bytes that are signed and hashed.
// They keep a certificate self-signature cryptographically distinct from a
// receipt signature and from the fingerprint pre-image, so a signature or
// digest produced in one context can never be replayed as another. Not
// versioned alongside the certificate format: the body's own `version` field
// is already inside the bytes both labels cover, so a v1 and a v3 body
// already separate.
const CERTIFICATE_SIGNATURE_DOMAIN = "alcove-signing-cert-signature/v2";
const CERTIFICATE_FINGERPRINT_DOMAIN = "alcove-signing-cert-fingerprint/v2";

/** The one signature algorithm supported by this certificate version: ECDSA
 * over P-256 with SHA-256, the signature encoded as the fixed-length raw
 * `r || s` (IEEE P1363). A field rather than an implicit assumption, so an
 * authority-backed mode (which may use another scheme) can add a value
 * without changing the certificate shape. */
type SigningAlgorithm = "ecdsa-p256-sha256";

const SIGNING_ALGORITHM: SigningAlgorithm = "ecdsa-p256-sha256";

// --- Types -------------------------------------------------------------------

/**
 * The signed content of a v1 certificate -- the "to-be-signed" body. The
 * self-signature is computed over this (domain-separated), and the fingerprint
 * is a hash of this (domain-separated), so both the signature and the pinned
 * fingerprint bind the public key to the asserted identity together. Field
 * order is irrelevant: the canonical encoding sorts keys.
 */
export interface CertificateBodyV1 {
  version: typeof SIGNING_CERTIFICATE_VERSION;
  algorithm: SigningAlgorithm;
  /** The party's self-asserted identity (its `linkage_terms.identity`). A
   * receipt is authorized only if its asserted identity matches this exactly. */
  identity: string;
  publicKey: P256PublicJwk;
}

/** The body of a v2 certificate: every member but its two signatures, so the
 * ML-DSA-87 key of a dual certificate is inside both self-signatures and the
 * fingerprint. */
export interface CertificateBodyV2 {
  version: typeof SIGNING_CERTIFICATE_V2_VERSION;
  algorithm: SigningAlgorithm;
  /** As {@link CertificateBodyV1.identity}. */
  identity: string;
  publicKey: P256PublicJwk;
  /** The ML-DSA-87 public key, in a dual certificate only. */
  mlDsaPublicKey?: MlDsa87PublicJwk;
}

/** The signed content of a certificate of either version. */
export type CertificateBody = CertificateBodyV1 | CertificateBodyV2;

/** A self-signed v1 certificate: the body plus a signature over it made with
 * the body's own public key. */
export interface SigningCertificateV1 extends CertificateBodyV1 {
  /** ECDSA P-256 signature (unpadded base64url raw `r || s`) over the
   * domain-separated canonical bytes of the body, by the body's public key. */
  signature: string;
}

/** A self-signed v2 certificate: dual, with both ML-DSA-87 members, or
 * ECDSA-only, with neither. A parse refuses one with exactly one of them. */
export interface SigningCertificateV2 extends CertificateBodyV2 {
  /** As {@link SigningCertificateV1.signature}. */
  signature: string;
  /** The ML-DSA-87 self-signature over the same bytes, by
   * {@link CertificateBodyV2.mlDsaPublicKey}, in a dual certificate only. */
  mlDsaSignature?: string;
}

/** A v2 certificate with an ML-DSA-87 key and self-signature. */
export interface DualSigningCertificate extends SigningCertificateV2 {
  mlDsaPublicKey: MlDsa87PublicJwk;
  mlDsaSignature: string;
}

/** A self-signed certificate of either version. */
export type SigningCertificate = SigningCertificateV1 | SigningCertificateV2;

/** Whether `certificate` is a dual v2 certificate. */
export function isDualCertificate(
  certificate: SigningCertificate,
): certificate is DualSigningCertificate {
  return (
    certificate.version === SIGNING_CERTIFICATE_V2_VERSION &&
    certificate.mlDsaPublicKey !== undefined &&
    certificate.mlDsaSignature !== undefined
  );
}

/**
 * A v1 signing identity file: the private key and the self-signed certificate
 * it issued. Holding this allows signing as the identity, so it is persisted
 * owner-read-only and never shared. The certificate alone (its public half) is
 * shareable; its fingerprint is what a partner pins.
 */
export interface SigningIdentityV1 {
  version: typeof SIGNING_IDENTITY_VERSION;
  privateKey: P256PrivateJwk;
  certificate: SigningCertificateV1;
}

/**
 * A succession statement: the predecessor certificate, whole, and its P-256
 * key's signature naming the successor, the certificate beside the statement.
 * The predecessor is a v1 or ECDSA-only v2 certificate, the successor a dual
 * one, and both state the same `identity`.
 */
export interface SuccessionStatement {
  certificate: SigningCertificate;
  signature: string;
}

/**
 * A v2 signing identity: a v2 certificate, dual or ECDSA-only, or the v1
 * certificate of an identity migrated from v1, with the private keys it
 * calls for. Persisted and shared as {@link SigningIdentityV1} is.
 */
export interface SigningIdentityV2 {
  version: typeof SIGNING_IDENTITY_V2_VERSION;
  privateKey: P256PrivateJwk;
  /** Present exactly when the certificate is dual. */
  mlDsaPrivateKey?: MlDsa87PrivateJwk;
  certificate: SigningCertificate;
  /** The statement by which the identity's earlier certificate vouches for
   * this one, kept until every partner has moved its pin. */
  succession?: SuccessionStatement;
}

/** A signing identity of either version. A load always yields
 * {@link SigningIdentityV2}. */
export type SigningIdentity = SigningIdentityV1 | SigningIdentityV2;

/** This party's signer: its certificate, and the platform keys that sign for
 * it. */
export interface SigningKeyHandle {
  certificate: SigningCertificate;
  /** ECDSA P-256 private key with the "sign" usage, extractable or not. */
  privateKey: CryptoKey;
  /** ML-DSA-87 private key with the "sign" usage, present exactly when the
   * certificate is dual. */
  mlDsaPrivateKey?: CryptoKey;
  /** The identity's succession statement, presented beside the certificate
   * at the terms exchange. */
  succession?: SuccessionStatement;
}

/**
 * The refusal of a dual identity for signing where this runtime cannot sign
 * with ML-DSA-87: a dual certificate's signatures are incomplete without the
 * ML-DSA-87 half. A {@link SigningError}, so the CLI exits 64.
 */
export class MlDsa87SigningUnavailableError extends SigningError {
  constructor() {
    super(
      "this signing key file holds an ML-DSA-87 key, and this runtime cannot " +
        "sign with ML-DSA-87. Sign with it where ML-DSA-87 signing is " +
        "available, or make a new signing key here, which signs with ECDSA " +
        "only and which every partner must pin again.",
    );
    this.name = "MlDsa87SigningUnavailableError";
  }
}

// --- Schemas -----------------------------------------------------------------

// Unpadded base64url. Exact byte lengths are checked after decoding (with a
// precise message) rather than length-locked here, mirroring exchangeRecord's
// approach: a reader verifies by decoding and using the bytes, so the schema
// only needs to confirm the alphabet.
const base64UrlSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/, "must be an unpadded base64url string");

const P256PublicJwkSchema: z.ZodType<P256PublicJwk> = z.object({
  kty: z.literal("EC"),
  crv: z.literal("P-256"),
  x: base64UrlSchema,
  y: base64UrlSchema,
});

const P256PrivateJwkSchema: z.ZodType<P256PrivateJwk> = z.object({
  kty: z.literal("EC"),
  crv: z.literal("P-256"),
  x: base64UrlSchema,
  y: base64UrlSchema,
  d: base64UrlSchema,
});

const SigningAlgorithmSchema: z.ZodType<SigningAlgorithm> =
  z.literal(SIGNING_ALGORITHM);

const SigningCertificateV1Schema = z.object({
  version: z.literal(SIGNING_CERTIFICATE_VERSION),
  algorithm: SigningAlgorithmSchema,
  identity: z.string().min(1),
  publicKey: P256PublicJwkSchema,
  signature: base64UrlSchema,
});

const MlDsa87PublicJwkSchema: z.ZodType<MlDsa87PublicJwk> = z.strictObject({
  kty: z.literal("AKP"),
  alg: z.literal("ML-DSA-87"),
  pub: base64UrlSchema,
});

const MlDsa87PrivateJwkSchema: z.ZodType<MlDsa87PrivateJwk> = z.strictObject({
  kty: z.literal("AKP"),
  alg: z.literal("ML-DSA-87"),
  pub: base64UrlSchema,
  priv: base64UrlSchema,
});

const DUAL_MEMBERS_MESSAGE =
  "a v2 certificate states both mlDsaPublicKey and mlDsaSignature, or neither";

/** The ML-DSA-87 member a v2 certificate lacks while stating the other, or
 * undefined where it states both or neither. */
function halfMissingMlDsaMember(
  certificate: Partial<SigningCertificateV2>,
): "mlDsaPublicKey" | "mlDsaSignature" | undefined {
  const hasKey = certificate.mlDsaPublicKey !== undefined;
  const hasSignature = certificate.mlDsaSignature !== undefined;
  if (hasKey === hasSignature) return undefined;
  return hasKey ? "mlDsaSignature" : "mlDsaPublicKey";
}

// A v2 certificate admits no member outside its list, at its top level or in
// either key, since its fingerprint covers every member but the signatures.
const SigningCertificateV2Schema = z
  .strictObject({
    version: z.literal(SIGNING_CERTIFICATE_V2_VERSION),
    algorithm: SigningAlgorithmSchema,
    identity: z.string().min(1),
    publicKey: z.strictObject({
      kty: z.literal("EC"),
      crv: z.literal("P-256"),
      x: base64UrlSchema,
      y: base64UrlSchema,
    }),
    mlDsaPublicKey: MlDsa87PublicJwkSchema.optional(),
    signature: base64UrlSchema,
    mlDsaSignature: base64UrlSchema.optional(),
  })
  .superRefine((certificate, context) => {
    const missing = halfMissingMlDsaMember(certificate);
    if (missing !== undefined)
      context.addIssue({
        code: "custom",
        path: [missing],
        message: DUAL_MEMBERS_MESSAGE,
      });
  });

/**
 * Field-shape schema for an on-disk {@link SigningCertificate}, the
 * operator-trusted identity's: the signed body plus the base64url
 * self-signatures, with no length bound on any field, the version choosing
 * the member set. A partner wire frame parses its certificate with
 * {@link boundedWireCertificateSchema} instead. Shape only -- it does NOT
 * self-verify; a caller that trusts the certificate runs
 * {@link assertPartnerCertificateTrusted} / {@link verifyPresentedCertificate},
 * which check the self-signature and the fingerprint pin.
 */
const SigningCertificateSchema: z.ZodType<SigningCertificate> =
  z.discriminatedUnion("version", [
    SigningCertificateV1Schema,
    SigningCertificateV2Schema,
  ]);

// A partner's certificate identity: bounded, and well-formed UTF-16, since the
// pin match and self-signature check canonically encode it.
const boundedWireIdentitySchema = z
  .string()
  .min(1)
  .check(maxCodeUnits(MAX_TEXT_LENGTH))
  .refine((value) => loneSurrogateIndex(value) < 0, {
    message: "must not contain an unpaired UTF-16 surrogate",
  });

const SuccessionStatementSchema: z.ZodType<SuccessionStatement> =
  z.strictObject({
    certificate: SigningCertificateSchema,
    signature: base64UrlSchema,
  });

const SigningIdentityV2Schema: z.ZodType<SigningIdentityV2> = z.strictObject({
  version: z.literal(SIGNING_IDENTITY_V2_VERSION),
  privateKey: P256PrivateJwkSchema,
  mlDsaPrivateKey: MlDsa87PrivateJwkSchema.optional(),
  certificate: SigningCertificateSchema,
  succession: SuccessionStatementSchema.optional(),
});

/**
 * A certificate parsed from an untrusted partner wire frame -- the terms
 * exchange's `certificate` field and the receipt swap's frame -- with every
 * partner-controlled field length-capped so an oversized frame is rejected at
 * parse, before any fingerprint or signature work, rather than forcing
 * proportional allocation. The bounds mirror the on-disk record format's caps
 * (identity -> {@link MAX_TEXT_LENGTH}, every base64url field ->
 * {@link boundedBase64UrlSchema}). The identity must also be well-formed
 * UTF-16, since the pin match and self-signature check canonically encode
 * it; this is the wire safety check the shared
 * {@link SigningCertificateSchema} (used for operator-trusted on-disk
 * identities) leaves unbounded. Shape only -- it does NOT self-verify;
 * {@link verifyCertificateSelfSignature} and
 * {@link verifyPresentedCertificate} check the self-signature and the pin.
 *
 * Admits all three certificate kinds: v1, ECDSA-only v2 and dual v2. A v2
 * certificate is held to its member list as {@link SigningCertificateSchema}
 * holds it, with each ML-DSA-87 field bounded at the one length a real value
 * has (docs/spec/SIGNED_RECEIPT.md, "Bounds on the v2 fields").
 *
 * @internal exported for the two wire frames that embed a certificate.
 */
export const boundedWireCertificateSchema: z.ZodType<SigningCertificate> =
  z.discriminatedUnion("version", [
    z.object({
      version: z.literal(SIGNING_CERTIFICATE_VERSION),
      algorithm: SigningAlgorithmSchema,
      identity: boundedWireIdentitySchema,
      publicKey: z.object({
        kty: z.literal("EC"),
        crv: z.literal("P-256"),
        x: boundedBase64UrlSchema,
        y: boundedBase64UrlSchema,
      }),
      signature: boundedBase64UrlSchema,
    }),
    z
      .strictObject({
        version: z.literal(SIGNING_CERTIFICATE_V2_VERSION),
        algorithm: SigningAlgorithmSchema,
        identity: boundedWireIdentitySchema,
        publicKey: z.strictObject({
          kty: z.literal("EC"),
          crv: z.literal("P-256"),
          x: boundedBase64UrlSchema,
          y: boundedBase64UrlSchema,
        }),
        mlDsaPublicKey: z
          .strictObject({
            kty: z.literal("AKP"),
            alg: z.literal("ML-DSA-87"),
            pub: boundedMlDsa87PublicKeySchema,
          })
          .optional(),
        signature: boundedBase64UrlSchema,
        mlDsaSignature: boundedMlDsa87SignatureSchema.optional(),
      })
      .superRefine((certificate, context) => {
        const missing = halfMissingMlDsaMember(certificate);
        if (missing !== undefined)
          context.addIssue({
            code: "custom",
            path: [missing],
            message: DUAL_MEMBERS_MESSAGE,
          });
      }),
  ]);

/**
 * A succession statement parsed from the terms exchange's `succession` field,
 * partner-controlled: its certificate under {@link boundedWireCertificateSchema}
 * and its signature under the 256-character bound, so an oversized statement
 * is refused at parse, before any fingerprint or signature work. A member
 * outside the two is refused. Shape only; {@link verifyPartnerSuccession}
 * runs the checks.
 *
 * @internal exported for the terms exchange's envelope parse.
 */
export const boundedWireSuccessionSchema: z.ZodType<SuccessionStatement> =
  z.strictObject({
    certificate: boundedWireCertificateSchema,
    signature: boundedBase64UrlSchema,
  });

// --- Canonical inputs --------------------------------------------------------

/** Extract just the signed/fingerprinted body from a certificate, in a fixed
 * shape, so the signature- and fingerprint-input bytes never depend on extra
 * fields or property order a caller's object might hold. A v2 body is every
 * member a v2 certificate admits but its two signatures. */
function certificateBody(cert: CertificateBody): CanonicalValue {
  const body: Record<string, CanonicalValue> = {
    version: cert.version,
    algorithm: cert.algorithm,
    identity: cert.identity,
    publicKey: {
      kty: cert.publicKey.kty,
      crv: cert.publicKey.crv,
      x: cert.publicKey.x,
      y: cert.publicKey.y,
    },
  };
  if (
    cert.version === SIGNING_CERTIFICATE_V2_VERSION &&
    cert.mlDsaPublicKey !== undefined
  )
    body["mlDsaPublicKey"] = {
      kty: cert.mlDsaPublicKey.kty,
      alg: cert.mlDsaPublicKey.alg,
      pub: cert.mlDsaPublicKey.pub,
    };
  return body;
}

function signatureInput(cert: CertificateBody): Uint8Array<ArrayBuffer> {
  return canonicalBytes({
    domain: CERTIFICATE_SIGNATURE_DOMAIN,
    certificate: certificateBody(cert),
  });
}

function fingerprintInput(cert: CertificateBody): Uint8Array<ArrayBuffer> {
  return canonicalBytes({
    domain: CERTIFICATE_FINGERPRINT_DOMAIN,
    certificate: certificateBody(cert),
  });
}

// --- Fingerprint -------------------------------------------------------------

/**
 * Compute a certificate's fingerprint: the unpadded base64url SHA-256 over
 * the domain-separated canonical encoding of the certificate body. The body
 * holds both the public key and the asserted identity, so the fingerprint
 * binds them together -- pinning a fingerprint pins that key-to-identity
 * binding. It covers the body and never the signature, so it stays a known
 * answer for a given key and identity even though ECDSA signing is
 * randomized. The same logical certificate yields the same fingerprint on
 * any implementation (RFC 8785); see docs/spec/CANONICAL_ENCODING.md.
 */
export async function computeCertificateFingerprint(
  cert: CertificateBody,
): Promise<string> {
  return toBase64Url(await sha256(fingerprintInput(cert)));
}

// --- Generation --------------------------------------------------------------

/** Options for {@link generateSigningIdentity}. */
interface GenerateSigningIdentityOptions {
  /** The identity file format to make: `v1`, or `v2`, which is dual where
   * this runtime signs with ML-DSA-87 and ECDSA-only where it does not. */
  format?: "v1" | "v2";
  /** A fixed P-256 private key to bind instead of generating a fresh one.
   * Production callers omit this -- `crypto.subtle.generateKey` takes no seed,
   * so a fixed key is the only way to make generation reproducible; tests and
   * the checked-in cross-implementation vectors supply one. */
  privateKey?: P256PrivateJwk;
  /** A fixed ML-DSA-87 private key for a dual `v2` identity, for the same
   * reason as {@link privateKey}. */
  mlDsaPrivateKey?: MlDsa87PrivateJwk;
  /** What this runtime does with ML-DSA-87; the process's probes by default. */
  mlDsa87?: MlDsa87Support;
}

/**
 * Generate a new long-lived signing identity bound to `identity`: a P-256
 * keypair, a self-signed certificate holding `identity` and the public key,
 * and the private key. A `v2` identity where this runtime signs with
 * ML-DSA-87 also has an ML-DSA-87 key, in its certificate and beside the
 * P-256 key. The certificate's fingerprint is fully determined by the keys
 * and the identity; the self-signatures are not, because both schemes sign
 * randomized.
 *
 * @throws {SigningError} if `identity` is empty, a supplied key is not a
 *   valid key, or an ML-DSA-87 key is supplied where the identity made is not
 *   dual.
 */
export async function generateSigningIdentity(
  identity: string,
  options?: GenerateSigningIdentityOptions & { format?: "v1" },
): Promise<SigningIdentityV1>;
export async function generateSigningIdentity(
  identity: string,
  options: GenerateSigningIdentityOptions & { format: "v2" },
): Promise<SigningIdentityV2>;
export async function generateSigningIdentity(
  identity: string,
  options: GenerateSigningIdentityOptions = {},
): Promise<SigningIdentity> {
  if (identity.length === 0)
    throw new SigningError(
      "cannot generate a signing key for an empty identity string",
    );

  const jwk = options.privateKey ?? (await generateP256PrivateJwk());
  const privateKey: P256PrivateJwk = {
    kty: "EC",
    crv: "P-256",
    x: jwk.x,
    y: jwk.y,
    d: jwk.d,
  };
  // Import even a freshly generated key rather than trusting the exported JWK:
  // the call that makes the key usable for signing is also the one that pins its
  // coordinates to the canonical encoding the fingerprint binds.
  const keyPair = await importP256SigningKeyPair(jwk);

  const dual =
    options.format === "v2" &&
    (await (options.mlDsa87 ?? RUNTIME_ML_DSA_87_SUPPORT).signs());
  if (options.mlDsaPrivateKey !== undefined && !dual)
    throw new SigningError(
      "an ML-DSA-87 key was supplied for a signing key that is not dual",
    );
  if (options.format !== "v2")
    return {
      version: SIGNING_IDENTITY_VERSION,
      privateKey,
      certificate: await createSigningCertificate(identity, keyPair),
    };

  if (!dual)
    return {
      version: SIGNING_IDENTITY_V2_VERSION,
      privateKey,
      certificate: await createSigningCertificateV2(identity, keyPair),
    };
  const mlDsaJwk =
    options.mlDsaPrivateKey ?? (await generateMlDsa87PrivateJwk());
  return {
    version: SIGNING_IDENTITY_V2_VERSION,
    privateKey,
    mlDsaPrivateKey: {
      kty: "AKP",
      alg: "ML-DSA-87",
      pub: mlDsaJwk.pub,
      priv: mlDsaJwk.priv,
    },
    certificate: await createSigningCertificateV2(
      identity,
      keyPair,
      await importMlDsa87KeyPair(mlDsaJwk),
    ),
  };
}

/**
 * Build and self-sign a v1 certificate bound to `identity` from a P-256 key
 * pair, reading only its public half: the private key may be
 * non-extractable. The exported public coordinates are held to the canonical
 * encoding the fingerprint binds.
 *
 * @throws {SigningError} if `identity` is empty or the public key is not a
 *   canonically encoded P-256 point.
 */
export async function createSigningCertificate(
  identity: string,
  keyPair: CryptoKeyPair,
): Promise<SigningCertificateV1> {
  if (identity.length === 0)
    throw new SigningError(
      "cannot create a signing certificate for an empty identity string",
    );
  const body: CertificateBodyV1 = {
    version: SIGNING_CERTIFICATE_VERSION,
    algorithm: SIGNING_ALGORITHM,
    identity,
    publicKey: await exportPublicSigningKey(keyPair.publicKey),
  };
  const signature = await signWithP256(
    keyPair.privateKey,
    signatureInput(body),
  );
  return { ...body, signature };
}

/**
 * Build and self-sign a v2 certificate bound to `identity`: dual where
 * `mlDsaKeyPair` is given, both self-signatures over the same bytes, and
 * ECDSA-only where it is not. Reads only the public halves, so either
 * private key may be non-extractable.
 *
 * @throws {SigningError} if `identity` is empty or a public key is not
 *   canonically encoded.
 */
export async function createSigningCertificateV2(
  identity: string,
  keyPair: CryptoKeyPair,
  mlDsaKeyPair?: CryptoKeyPair,
): Promise<SigningCertificateV2> {
  if (identity.length === 0)
    throw new SigningError(
      "cannot create a signing certificate for an empty identity string",
    );
  const body: CertificateBodyV2 = {
    version: SIGNING_CERTIFICATE_V2_VERSION,
    algorithm: SIGNING_ALGORITHM,
    identity,
    publicKey: await exportPublicSigningKey(keyPair.publicKey),
  };
  if (mlDsaKeyPair === undefined)
    return {
      ...body,
      signature: await signWithP256(keyPair.privateKey, signatureInput(body)),
    };
  const dualBody: CertificateBodyV2 = {
    ...body,
    mlDsaPublicKey: await exportMlDsa87PublicKey(mlDsaKeyPair.publicKey),
  };
  const signed = signatureInput(dualBody);
  return {
    ...dualBody,
    signature: await signWithP256(keyPair.privateKey, signed),
    mlDsaSignature: await signWithMlDsa87(mlDsaKeyPair.privateKey, signed),
  };
}

// --- Signing key handle ------------------------------------------------------

/**
 * Refuse an identity with an ML-DSA-87 private key beside a certificate that
 * is not dual, or a dual certificate with none beside it.
 *
 * @throws {SigningError}
 */
function assertMlDsaKeyPresence(
  certificate: SigningCertificate,
  mlDsaPrivateKey: unknown,
): void {
  const dual = isDualCertificate(certificate);
  if (dual === (mlDsaPrivateKey !== undefined)) return;
  throw new SigningError(
    dual
      ? "signing key file is inconsistent: its certificate has an ML-DSA-87 " +
          "key, and it has no ML-DSA-87 private key"
      : "signing key file is inconsistent: it has an ML-DSA-87 private key, " +
          "and its certificate has no ML-DSA-87 key",
  );
}

/**
 * Refuse a dual certificate for signing where `mlDsa87` cannot sign with
 * ML-DSA-87, before any ML-DSA-87 key is imported.
 *
 * @throws {MlDsa87SigningUnavailableError}
 */
async function assertCanSignFor(
  certificate: SigningCertificate,
  mlDsa87: MlDsa87Support,
): Promise<void> {
  if (isDualCertificate(certificate) && !(await mlDsa87.signs()))
    throw new MlDsa87SigningUnavailableError();
}

/**
 * Import a signing identity's private keys, non-extractable, as the handle
 * core signs with. The caller has already loaded the document through
 * {@link parseSigningIdentity}, which checks each key against its
 * certificate.
 *
 * @throws {MlDsa87SigningUnavailableError} for a dual identity where this
 *   runtime cannot sign with ML-DSA-87.
 * @throws {SigningError} if a private key is not a valid key.
 */
export async function signingKeyHandleFromIdentity(
  identity: SigningIdentity,
  options: { mlDsa87?: MlDsa87Support } = {},
): Promise<SigningKeyHandle> {
  await assertCanSignFor(
    identity.certificate,
    options.mlDsa87 ?? RUNTIME_ML_DSA_87_SUPPORT,
  );
  const privateKey = await importPrivateSigningKey(identity.privateKey);
  const v2 = identity.version === SIGNING_IDENTITY_V2_VERSION;
  const mlDsaJwk = v2 ? identity.mlDsaPrivateKey : undefined;
  const succession = v2 ? identity.succession : undefined;
  assertMlDsaKeyPresence(identity.certificate, mlDsaJwk);
  return {
    certificate: identity.certificate,
    privateKey,
    ...(mlDsaJwk !== undefined && {
      mlDsaPrivateKey: await importMlDsa87PrivateKey(mlDsaJwk),
    }),
    ...(succession !== undefined && { succession }),
  };
}

// A fixed, domain-separated probe message for the ML-DSA-87 half of the
// keypair-agreement check, as signingKeys.ts keeps one for the P-256 half.
const ML_DSA_KEYPAIR_PROBE = new TextEncoder().encode(
  "alcove-signing-keypair-probe/ml-dsa-87/v1",
);

/**
 * Assert that a signature `privateKey` makes verifies under the ML-DSA-87
 * public key of `certificate`.
 *
 * @throws {SigningError}
 */
async function assertMlDsaKeyMatchesCertificate(
  privateKey: CryptoKey,
  certificate: DualSigningCertificate,
  message: string,
): Promise<void> {
  const publicKey = await importMlDsa87PublicKey(certificate.mlDsaPublicKey);
  const signature = decodeMlDsa87Signature(
    await signWithMlDsa87(privateKey, ML_DSA_KEYPAIR_PROBE),
    "ML-DSA-87 probe signature",
  );
  if (!(await verifyWithMlDsa87(publicKey, signature, ML_DSA_KEYPAIR_PROBE)))
    throw new SigningError(message);
}

/**
 * Assert that a handle's keys sign for its certificate: an ECDSA P-256 key
 * with the `sign` usage whose signature verifies under the certificate's
 * public key, and, for a dual certificate, an ML-DSA-87 key likewise under
 * its ML-DSA-87 key, with no ML-DSA-87 key beside any other certificate.
 * Reads nothing of the keys but their signatures, so it holds for
 * non-extractable keys.
 *
 * @throws {SigningError}
 */
export async function assertSigningKeyHandle(
  handle: SigningKeyHandle,
  options: { mlDsa87?: MlDsa87Support } = {},
): Promise<void> {
  assertP256SigningKey(handle.privateKey);
  await assertSigningKeyMatchesPublic(
    handle.privateKey,
    handle.certificate.publicKey,
    "the signing key does not match its certificate's public key",
  );
  if (!isDualCertificate(handle.certificate)) {
    if (handle.mlDsaPrivateKey !== undefined)
      throw new SigningError(
        "the handle has an ML-DSA-87 key, and its certificate has none",
      );
    return;
  }
  if (handle.mlDsaPrivateKey === undefined)
    throw new SigningError(
      "the certificate has an ML-DSA-87 key, and the handle has none to " +
        "sign with",
    );
  await assertCanSignFor(
    handle.certificate,
    options.mlDsa87 ?? RUNTIME_ML_DSA_87_SUPPORT,
  );
  assertMlDsa87SigningKey(handle.mlDsaPrivateKey);
  await assertMlDsaKeyMatchesCertificate(
    handle.mlDsaPrivateKey,
    handle.certificate,
    "the ML-DSA-87 signing key does not match its certificate's ML-DSA-87 " +
      "public key",
  );
}

// --- Self-signature verification ---------------------------------------------

/**
 * What a self-signature check found of a certificate's ML-DSA-87
 * self-signature: none called for, one that verified, or one this runtime
 * cannot verify and so did not check.
 */
type MlDsa87SelfSignatureCheck = "absent" | "verified" | "notChecked";

/**
 * Assert a certificate's self-signatures, throwing a {@link SigningError} that
 * names the specific failure: a malformed or off-curve public key, a malformed
 * or wrong-length signature, a dual certificate stating one ML-DSA-87 member
 * without the other, or a signature that does not verify. This is the
 * throwing form used on every load and trust path so a bad key is reported as
 * such rather than masquerading as a failed signature. Pure check; does not
 * consult any pin or identity.
 *
 * A dual certificate's ML-DSA-87 encodings are checked in every runtime, and
 * its ML-DSA-87 self-signature only where `mlDsa87` verifies ML-DSA-87; the
 * result says which.
 *
 * @throws {SigningError}
 */
async function assertCertificateSelfSignature(
  cert: SigningCertificate,
  mlDsa87: MlDsa87Support = RUNTIME_ML_DSA_87_SUPPORT,
): Promise<MlDsa87SelfSignatureCheck> {
  if (cert.version === SIGNING_CERTIFICATE_V2_VERSION) {
    const missing = halfMissingMlDsaMember(cert);
    if (missing !== undefined)
      throw new SigningError(
        `${DUAL_MEMBERS_MESSAGE}; this one has no ${missing}`,
      );
  }
  // Each of these throws a precise SigningError naming what is wrong.
  const key = await importPublicSigningKey(cert.publicKey);
  const signature = decodeEcdsaSignature(
    cert.signature,
    "certificate signature",
  );
  const dual = isDualCertificate(cert);
  if (dual) assertMlDsa87PublicKeyEncoding(cert.mlDsaPublicKey);
  const mlDsaSignature = dual
    ? decodeMlDsa87Signature(
        cert.mlDsaSignature,
        "certificate ML-DSA-87 signature",
      )
    : undefined;
  const signed = signatureInput(cert);
  if (!(await verifyWithP256(key, signature, signed)))
    throw new SigningError(
      "certificate self-signature does not verify; the certificate is " +
        "malformed or has been tampered with",
    );
  if (!dual || mlDsaSignature === undefined) return "absent";
  if (!(await mlDsa87.verifies())) return "notChecked";
  const mlDsaKey = await importMlDsa87PublicKey(cert.mlDsaPublicKey);
  if (!(await verifyWithMlDsa87(mlDsaKey, mlDsaSignature, signed)))
    throw new SigningError(
      "certificate ML-DSA-87 self-signature does not verify; the " +
        "certificate is malformed or has been tampered with",
    );
  return "verified";
}

/**
 * What a check of every signature a certificate or a receipt block calls for
 * found: each one verified; one did not verify or could not be decoded; or
 * each ECDSA signature verified and each ML-DSA-87 one went unchecked, since
 * this runtime does not verify ML-DSA-87.
 */
export type SignatureCheck = "verified" | "failed" | "ml-dsa-87-not-checked";

/**
 * Check a certificate's self-signatures, as {@link
 * assertCertificateSelfSignature} does, as a {@link SignatureCheck}: `failed`
 * for a malformed signature, an invalid public key, or a signature that does
 * not verify, and `ml-dsa-87-not-checked` for a dual certificate whose ECDSA
 * self-signature verifies where `mlDsa87` cannot verify ML-DSA-87.
 */
export async function checkCertificateSelfSignature(
  cert: SigningCertificate,
  mlDsa87: MlDsa87Support = RUNTIME_ML_DSA_87_SUPPORT,
): Promise<SignatureCheck> {
  try {
    const mlDsa = await assertCertificateSelfSignature(cert, mlDsa87);
    return mlDsa === "notChecked" ? "ml-dsa-87-not-checked" : "verified";
  } catch {
    return "failed";
  }
}

/**
 * Whether a certificate's self-signatures are valid: `false` only where
 * {@link checkCertificateSelfSignature} finds `failed`, so a dual certificate
 * whose ML-DSA-87 self-signature this runtime cannot verify counts as valid.
 * @internal
 */
export async function verifyCertificateSelfSignature(
  cert: SigningCertificate,
  mlDsa87: MlDsa87Support = RUNTIME_ML_DSA_87_SUPPORT,
): Promise<boolean> {
  return (await checkCertificateSelfSignature(cert, mlDsa87)) !== "failed";
}

// --- Parse / serialize -------------------------------------------------------

/**
 * Parse, validate, and self-verify a certificate from a raw value (e.g. the
 * result of `JSON.parse`). Snake_case keys are camelized first. Beyond schema
 * validation this rejects a public key that is not a canonically encoded point
 * on P-256 and a certificate whose self-signature does not verify, so a parsed
 * certificate is always internally consistent (it does not establish trust --
 * that is the pin's job). Its `version` chooses the member set: a v1
 * certificate drops a member outside its own, a v2 certificate is refused for
 * one, and any other `version` is rejected by the schema, not reinterpreted.
 * A dual certificate's ML-DSA-87 self-signature is checked where `mlDsa87`
 * verifies ML-DSA-87, and left unchecked elsewhere.
 *
 * @throws {ZodError} if the shape is invalid.
 * @throws {SigningError} if a key is malformed or a self-signature does not
 *   verify.
 */
export async function parseCertificate(
  raw: unknown,
  options: { mlDsa87?: MlDsa87Support } = {},
): Promise<SigningCertificate> {
  const cert = SigningCertificateSchema.parse(camelizeKeys(raw));
  await assertCertificateSelfSignature(cert, options.mlDsa87);
  return cert;
}

/** The signing identity file versions this build reads: the current one, then
 * each version a migration leads from. */
export const READABLE_SIGNING_IDENTITY_VERSIONS: ReadonlyArray<string> =
  readableFormatVersions(SIGNING_IDENTITY_MIGRATIONS);

/**
 * The certificate in a parsed signing identity document, read as
 * {@link parseCertificate} reads one, without importing the private key
 * beside it. The document's own version is checked first, so a document of
 * an unrecognized format is not mined for a certificate, and a v1 document is
 * moved through its migration step, which holds it to a v1 certificate. Each
 * app keeps its own file read and decides what a refusal means.
 *
 * @throws {Error} if the document's version is not one this build reads.
 * @throws {FormatMigrationError} if a v1 document's certificate is not v1.
 * @throws {ZodError} if the certificate's shape is invalid.
 * @throws {SigningError} if its key is malformed or a self-signature does
 *   not verify.
 */
export async function certificateFromIdentityDocument(
  document: unknown,
  options: { mlDsa87?: MlDsa87Support } = {},
): Promise<SigningCertificate> {
  return parseCertificate(
    migratedIdentityDocument(document)["certificate"],
    options,
  );
}

function migratedIdentityDocument(document: unknown): Record<string, unknown> {
  const version =
    document !== null && typeof document === "object"
      ? (document as Record<string, unknown>)["version"]
      : undefined;
  if (
    typeof version !== "string" ||
    !READABLE_SIGNING_IDENTITY_VERSIONS.includes(version)
  )
    throw new Error(
      `expected version ${READABLE_SIGNING_IDENTITY_VERSIONS.join(" or ")}; this ` +
        "is not a signing key file of a recognized format",
    );
  return migrateOnRead(document, SIGNING_IDENTITY_MIGRATIONS) as Record<
    string,
    unknown
  >;
}

/** The fingerprints a verifier's own signing identity anchors its own
 * certificates with. */
export interface OwnCertificateFingerprints {
  /** The fingerprint of the identity's certificate. */
  certificate: string;
  /** The fingerprint of its `succession` predecessor, where it has one. */
  predecessor?: string;
}

/**
 * The fingerprints of the certificates a parsed signing identity document
 * makes its holder's own: its certificate's, read as
 * {@link certificateFromIdentityDocument} reads it, and, where the document
 * has a `succession`, its predecessor's, once the statement passes the checks
 * an identity load runs on it (docs/spec/SIGNED_RECEIPT.md, "Own receipts
 * signed before the upgrade"). The private keys are not imported.
 *
 * @throws as {@link certificateFromIdentityDocument} does, and a
 *   {@link SigningError} for a `succession` that fails a check.
 */
export async function ownCertificateFingerprints(
  document: unknown,
  options: { mlDsa87?: MlDsa87Support } = {},
): Promise<OwnCertificateFingerprints> {
  const mlDsa87 = options.mlDsa87 ?? RUNTIME_ML_DSA_87_SUPPORT;
  const migrated = migratedIdentityDocument(document);
  const certificate = await parseCertificate(migrated["certificate"], {
    mlDsa87,
  });
  const fingerprint = await computeCertificateFingerprint(certificate);
  if (migrated["succession"] === undefined) return { certificate: fingerprint };
  const check = await checkSuccessionStatement(
    SuccessionStatementSchema.parse(camelizeKeys(migrated["succession"])),
    certificate,
    mlDsa87,
  );
  if (!check.verified)
    throw new SigningError(
      "signing key file is inconsistent: its succession statement " +
        IDENTITY_SUCCESSION_FAILURES[check.failedCheck],
    );
  return { certificate: fingerprint, predecessor: check.predecessor };
}

/**
 * Parse, validate, and self-verify a signing identity (private keys +
 * certificate) from a raw value, a v1 document moved to v2 in memory. In
 * addition to {@link parseCertificate}'s checks, this verifies that the
 * private key is a valid P-256 key belonging with the public coordinates
 * stored beside it and that those coordinates are the certificate's, so a
 * tampered or mismatched identity file is rejected on load rather than
 * producing receipts that fail to verify. A dual identity's ML-DSA-87 key is
 * held to the same: its `pub` is the certificate's, and a probe signature it
 * makes verifies under the certificate's ML-DSA-87 key.
 *
 * A dual identity is refused where `mlDsa87` cannot sign with ML-DSA-87,
 * before any of its ML-DSA-87 keys is used. A `succession` is held to the
 * checks that need neither a pin nor agreed terms: checks 2, 3 and 5, and the
 * half of check 4 that compares the two certificates' identities
 * (docs/spec/SIGNED_RECEIPT.md, "The v2 signing identity").
 *
 * @throws {FormatMigrationError} if a v1 document's certificate is not v1.
 * @throws {ZodError} if the shape is invalid.
 * @throws {MlDsa87SigningUnavailableError} for a dual identity where this
 *   runtime cannot sign with ML-DSA-87.
 * @throws {SigningError} if a key is malformed, a self-signature does not
 *   verify, or a private key and its certificate's public key disagree.
 */
export async function parseSigningIdentity(
  raw: unknown,
  options: { mlDsa87?: MlDsa87Support } = {},
): Promise<SigningIdentityV2> {
  const mlDsa87 = options.mlDsa87 ?? RUNTIME_ML_DSA_87_SUPPORT;
  const id = SigningIdentityV2Schema.parse(
    migrateOnRead(camelizeKeys(raw), SIGNING_IDENTITY_MIGRATIONS),
  );
  assertMlDsaKeyPresence(id.certificate, id.mlDsaPrivateKey);
  await assertCanSignFor(id.certificate, mlDsa87);
  // Validates the certificate (keys + self-signatures) the same way a
  // standalone certificate would be checked.
  await parseCertificate(id.certificate, { mlDsa87 });
  const privateKey = await importPrivateSigningKey(id.privateKey);
  await assertPrivateKeyMatchesPublic(
    privateKey,
    id.privateKey,
    id.certificate.publicKey,
    "signing key file is inconsistent: the private key does not match its " +
      "certificate's public key",
  );
  if (isDualCertificate(id.certificate) && id.mlDsaPrivateKey !== undefined) {
    const mismatch =
      "signing key file is inconsistent: the ML-DSA-87 private key does " +
      "not match its certificate's ML-DSA-87 public key";
    if (id.mlDsaPrivateKey.pub !== id.certificate.mlDsaPublicKey.pub)
      throw new SigningError(mismatch);
    await assertMlDsaKeyMatchesCertificate(
      await importMlDsa87PrivateKey(id.mlDsaPrivateKey),
      id.certificate,
      mismatch,
    );
  }
  if (id.succession !== undefined) {
    const check = await checkSuccessionStatement(
      id.succession,
      id.certificate,
      mlDsa87,
    );
    if (!check.verified)
      throw new SigningError(
        "signing key file is inconsistent: its succession statement " +
          IDENTITY_SUCCESSION_FAILURES[check.failedCheck],
      );
  }
  return id;
}

/** Bytes of the largest identity file the build writes, less its two
 * `identity` members: a dual v2 identity with a succession, measured by
 * signingIdentity.test.ts. */
const LARGEST_IDENTITY_FILE_REST_BYTES = 14_592;

/** Room above that file for the whitespace a copy re-indented up to eight
 * spaces a level, with CRLF line ends, adds: 685 bytes, measured by the same
 * test. */
const IDENTITY_FILE_WHITESPACE_ALLOWANCE_BYTES = 1024;

/**
 * The largest signing identity file a reader with a size cap reads: the
 * largest file the build writes, whose two `identity` members at the terms'
 * cap with every code unit a six-byte `\uXXXX` escape add 12,288 bytes to
 * the rest, and a re-indented or CRLF copy of it. Spec:
 * docs/spec/SIGNED_RECEIPT.md, "The largest identity file".
 */
export const MAX_SIGNING_IDENTITY_DOCUMENT_BYTES =
  2 * 6 * MAX_TEXT_LENGTH +
  LARGEST_IDENTITY_FILE_REST_BYTES +
  IDENTITY_FILE_WHITESPACE_ALLOWANCE_BYTES;

// Pretty JSON with a trailing newline, matching the exchange-record on-disk
// form. This is the human-readable persisted form, NOT the canonical encoding
// (which is only the bytes that are signed or hashed).
function serialize(value: SigningIdentity | SigningCertificate): string {
  return JSON.stringify(value, null, 2) + "\n";
}

/** Serialize a signing identity (including the private key) to its on-disk
 * string form. The caller is responsible for writing it owner-read-only. */
export function serializeSigningIdentity(id: SigningIdentity): string {
  return serialize(id);
}

/** Serialize a certificate (public; no private key) to its shareable/export
 * string form. */
export function serializeCertificate(cert: SigningCertificate): string {
  return serialize(cert);
}

// --- Identity binding --------------------------------------------------------

/**
 * Whether `certificate` authorizes `assertedIdentity`: an exact match of the
 * full identity, compared over the same canonical bytes the record commits to
 * and a receipt signs (RFC 8785). Because `identity` is a string, this is exact
 * string equality; expressing it over the canonical encoding keeps the check on
 * the identity bytes the rest of the receipt system agrees on.
 */
export function certificateAuthorizesIdentity(
  certificate: CertificateBody,
  assertedIdentity: string,
): boolean {
  return canonicalBytesEqual(certificate.identity, assertedIdentity);
}

function canonicalBytesEqual(a: string, b: string): boolean {
  // Both are plain strings, so their canonical encodings are equal iff the
  // strings are equal; routing through canonicalBytes documents that the binding
  // operates on the canonical identity bytes and stays correct if `identity`
  // ever becomes structured.
  return bytesEqual(canonicalBytes(a), canonicalBytes(b));
}

/**
 * Assert that `certificate` authorizes `assertedIdentity`, throwing a
 * {@link SigningError} otherwise. Used to gate accepting a receipt: a receipt
 * whose asserted identity is not the one its presenting certificate holds is
 * rejected.
 */
export function assertCertificateAuthorizesIdentity(
  certificate: CertificateBody,
  assertedIdentity: string,
): void {
  if (!certificateAuthorizesIdentity(certificate, assertedIdentity))
    throw withPartnerCertificateCondition(
      new SigningError(
        "receipt identity is not authorized by the presenting certificate: " +
          "the certificate is bound to a different identity",
      ),
      "unauthorizedIdentity",
    );
}

// --- Partner certificate trust (fingerprint pinning) -------------------------

/**
 * Every condition a partner-certificate check refuses on, against whether that
 * refusal is positive evidence about the certificate the partner PRESENTED:
 * that it is not the pinned identity.
 *
 * Keyed rather than listed, on the pattern `PARTNER_CERTIFICATE_REFUSAL_MESSAGES`
 * (../exchange/signingChecks.ts) follows: a condition added here without a
 * verdict beside it does not compile, rather than falling through to `false`
 * and leaving a disclosure record silent about an authentication failure the
 * run observed.
 *
 * The three `true` rows are the run holding the partner's certificate body and
 * finding it wrong. `unpinned` is about this party's own configuration and says
 * nothing about the certificate beside it; `unreadable` and `absent` refuse
 * before any certificate body is in hand. What the record built from this
 * states is fixed in docs/spec/EXCHANGE_RECORD.md ("When a record is owed").
 */
export const PARTNER_CERTIFICATE_MISMATCH_OBSERVED = {
  /** The wire value is not a certificate this format admits. */
  unreadable: false,
  /** The partner presented no certificate at all. */
  absent: false,
  /** No fingerprint is pinned locally, so nothing was compared. */
  unpinned: false,
  /** The presented certificate's self-signature does not verify. */
  unverified: true,
  /** The presented certificate does not authorize the identity under which
   * its holder agreed on the terms. */
  unauthorizedIdentity: true,
  /** The presented certificate's fingerprint is not the pinned one. */
  divergent: true,
} as const;

/** Which condition a partner-certificate check refused on. */
export type PartnerCertificateCondition =
  keyof typeof PARTNER_CERTIFICATE_MISMATCH_OBSERVED;

// An annotation rather than a field on one error class: the same condition is
// raised as a SigningError here and re-raised as a ReceiptVerificationError by
// the receipt step, and one reader answers for both.
const PARTNER_CERTIFICATE_CONDITION =
  annotationKey<PartnerCertificateCondition>("partner certificate condition");

/**
 * `error` tagged with the partner-certificate condition it refused on, so a
 * consumer deciding on the condition reads that value rather than matching the
 * message text.
 */
export function withPartnerCertificateCondition<E extends Error>(
  error: E,
  condition: PartnerCertificateCondition,
): E {
  return annotate(error, PARTNER_CERTIFICATE_CONDITION, condition);
}

/**
 * The partner-certificate condition `error`, or any link in its `cause` chain,
 * refused on; `undefined` where none of them holds one. The chain is walked so
 * a re-raise keeping the original as its `cause` still answers -- the receipt
 * step wraps a {@link SigningError} that way.
 */
export function partnerCertificateCondition(
  error: unknown,
): PartnerCertificateCondition | undefined {
  const condition: unknown = annotationOf(error, PARTNER_CERTIFICATE_CONDITION);
  // Own-key rather than `in`: a condition naming an inherited member --
  // `toString`, `constructor`, `__proto__` -- passes a prototype-chain
  // membership test, and the lookup over it then yields that member in place of
  // the boolean observedPartnerCertificateMismatch is declared to return.
  return typeof condition === "string" &&
    Object.hasOwn(PARTNER_CERTIFICATE_MISMATCH_OBSERVED, condition)
    ? (condition as PartnerCertificateCondition)
    : undefined;
}

/**
 * Whether the run that failed with `error` positively observed that the
 * certificate the partner presented is not the pinned identity: a fingerprint
 * that is not the pinned one, a certificate that does not authorize the agreed
 * identity, or a self-signature that does not verify.
 *
 * False for every failure that says nothing about a presented certificate -- a
 * transport drop, a refused received payload, a receipt signature that did not
 * verify over a certificate that DID match the pin, and a run with no pin on
 * file, which is a gap in this party's own configuration.
 */
export function observedPartnerCertificateMismatch(error: unknown): boolean {
  const condition = partnerCertificateCondition(error);
  return (
    condition !== undefined && PARTNER_CERTIFICATE_MISMATCH_OBSERVED[condition]
  );
}

/** Whether `certificate`'s fingerprint matches `pinnedFingerprint`, compared in
 * constant time over the decoded digest bytes. */
export async function matchesPinnedFingerprint(
  certificate: CertificateBody,
  pinnedFingerprint: string,
): Promise<boolean> {
  const actual = await computeCertificateFingerprint(certificate);
  let actualBytes: Uint8Array<ArrayBuffer>;
  let pinnedBytes: Uint8Array<ArrayBuffer>;
  try {
    actualBytes = fromBase64Url(actual);
    pinnedBytes = fromBase64Url(pinnedFingerprint);
  } catch {
    // A malformed pinned value cannot match anything, so this returns false
    // rather than throwing. A caller should validate the pin against
    // FINGERPRINT_REGEX before this comparison to report a malformed pin as
    // its own error rather than a certificate mismatch; the exchange path
    // gets that from SigningConfigSchema, and `record verify` validates
    // both its --partner-fingerprint flag and the config value directly.
    return false;
  }
  return bytesEqual(actualBytes, pinnedBytes);
}

/**
 * Assert that a presented partner certificate is trusted: it self-verifies
 * and its fingerprint matches `pinnedFingerprint`, the value the terms
 * exchange resolved (the pin on file, or the fingerprint a first
 * authenticated contact adopted there). Rejects, with a clear error, a
 * certificate presented when none was resolved (`pinnedFingerprint` absent),
 * one whose self-signature does not verify, and one whose fingerprint does
 * not match -- in every case before any receipt presented with it is
 * accepted. A dual certificate's ML-DSA-87 self-signature is checked where
 * `mlDsa87` verifies ML-DSA-87; the result says whether it was.
 *
 * @throws {SigningError}
 * @internal
 */
export async function assertPartnerCertificateTrusted(
  certificate: SigningCertificate,
  pinnedFingerprint: string | undefined,
  mlDsa87: MlDsa87Support = RUNTIME_ML_DSA_87_SUPPORT,
): Promise<Exclude<SignatureCheck, "failed">> {
  if (!partnerPinIsPresent(pinnedFingerprint))
    throw withPartnerCertificateCondition(
      new SigningError(
        "no pinned partner fingerprint is configured, so the partner's " +
          "certificate cannot be trusted; accept an invitation that states " +
          "your partner's fingerprint, or run the exchange over an " +
          "authenticated connection, whose first run records it, or, on the " +
          "command line, set signing.partner_fingerprint in alcove.yaml",
      ),
      "unpinned",
    );
  // Report the precise reason (invalid key vs. failed signature) with
  // partner-facing context rather than a single generic message.
  let mlDsa: MlDsa87SelfSignatureCheck;
  try {
    mlDsa = await assertCertificateSelfSignature(certificate, mlDsa87);
  } catch (err) {
    throw withPartnerCertificateCondition(
      new SigningError(
        "partner certificate is not valid: " +
          (err instanceof Error ? err.message : String(err)),
      ),
      "unverified",
    );
  }
  if (!(await matchesPinnedFingerprint(certificate, pinnedFingerprint)))
    throw withPartnerCertificateCondition(
      new SigningError(
        "partner certificate fingerprint does not match the pinned value; the " +
          "certificate is not for the partner's pinned signing key; if the partner " +
          "made a new signing key, check its fingerprint with them and trust " +
          "it: on the command line, set signing.partner_fingerprint to it",
      ),
      "divergent",
    );
  return mlDsa === "notChecked" ? "ml-dsa-87-not-checked" : "verified";
}

/** Inputs to {@link verifyPresentedCertificate}. */
interface PresentedCertificateCheck {
  /** The certificate presented by the partner (e.g. included in a receipt). */
  certificate: SigningCertificate;
  /** The locally pinned partner fingerprint, if any. */
  pinnedFingerprint: string | undefined;
  /** The identity the receipt asserts for the presenting party. */
  assertedIdentity: string;
  /** What this runtime does with ML-DSA-87; the process's probes by default. */
  mlDsa87?: MlDsa87Support;
}

/**
 * Full acceptance gate for a partner certificate presented with a receipt:
 * trust it by pin (self-signature + pinned fingerprint) and then require that it
 * authorizes the receipt's asserted identity. Throws on the first failure with a
 * clear, user-facing message. This is the single entry point a receipt-
 * verification phase calls.
 *
 * Note for that caller: validate `pinnedFingerprint` against `FINGERPRINT_REGEX`
 * first, whatever its source -- see the note in
 * {@link matchesPinnedFingerprint}, where a malformed pin is indistinguishable
 * from a genuine mismatch.
 *
 * @returns whether the certificate's ML-DSA-87 self-signature, where it has
 *   one, was checked.
 * @throws {SigningError}
 */
export async function verifyPresentedCertificate(
  check: PresentedCertificateCheck,
): Promise<Exclude<SignatureCheck, "failed">> {
  const selfSignature = await assertPartnerCertificateTrusted(
    check.certificate,
    check.pinnedFingerprint,
    check.mlDsa87,
  );
  assertCertificateAuthorizesIdentity(
    check.certificate,
    check.assertedIdentity,
  );
  return selfSignature;
}

// --- Succession statement ----------------------------------------------------

/**
 * The checks a verifier runs on a succession statement, numbered as
 * docs/spec/SIGNED_RECEIPT.md ("The succession statement") numbers them:
 * 1, the predecessor's fingerprint is the pin on file; 2, the predecessor is a
 * v1 or ECDSA-only v2 certificate that self-verifies; 3, the successor is a
 * dual certificate that self-verifies; 4, both state the same identity, and
 * the successor authorizes the partner's agreed identity; 5, the statement's
 * signature verifies under the predecessor's key.
 */
export type SuccessionCheckNumber = 1 | 2 | 3 | 4 | 5;

/** What a succession check found: both fingerprints and how the successor's
 * self-signatures were checked where every check held, else the first check
 * that failed. */
export type SuccessionCheck<Failed extends SuccessionCheckNumber> =
  | {
      verified: true;
      predecessor: string;
      successor: string;
      successorSelfSignature: Exclude<SignatureCheck, "failed">;
    }
  | { verified: false; failedCheck: Failed };

/** How a loaded identity's `succession` fails each check a load runs,
 * completing "its succession statement". */
const IDENTITY_SUCCESSION_FAILURES: Record<2 | 3 | 4 | 5, string> = {
  2:
    "names a predecessor certificate that has an ML-DSA-87 key or does not " +
    "verify under its own key. Remove the succession member from the " +
    "signing key file, which changes no fingerprint.",
  3:
    "is beside a certificate that has no ML-DSA-87 key. Remove the " +
    "succession member from the signing key file, which changes no fingerprint.",
  4:
    "names a predecessor certificate bound to another identity. Remove the " +
    "succession member from the signing key file, which changes no fingerprint.",
  5:
    "has a signature that does not verify under the predecessor " +
    "certificate's key. Remove the succession member from the signing " +
    "key file, which changes no fingerprint.",
};

/**
 * Run the checks on `statement` that need neither a pin nor agreed terms,
 * with `successor` as the certificate beside it: 2, 3, the half of 4 that
 * compares the two certificates' identities, and 5. A dual successor's
 * ML-DSA-87 self-signature is checked where `mlDsa87` verifies ML-DSA-87.
 */
async function checkSuccessionStatement(
  statement: SuccessionStatement,
  successor: SigningCertificate,
  mlDsa87: MlDsa87Support,
): Promise<SuccessionCheck<2 | 3 | 4 | 5>> {
  const predecessor = statement.certificate;
  if (
    isDualCertificate(predecessor) ||
    (await checkCertificateSelfSignature(predecessor, mlDsa87)) !== "verified"
  )
    return { verified: false, failedCheck: 2 };
  const successorSelfSignature = isDualCertificate(successor)
    ? await checkCertificateSelfSignature(successor, mlDsa87)
    : "failed";
  if (successorSelfSignature === "failed")
    return { verified: false, failedCheck: 3 };
  if (!certificateAuthorizesIdentity(successor, predecessor.identity))
    return { verified: false, failedCheck: 4 };
  const predecessorFingerprint =
    await computeCertificateFingerprint(predecessor);
  const successorFingerprint = await computeCertificateFingerprint(successor);
  if (
    !(await verifySuccessionSignature(
      predecessor.publicKey,
      statement.signature,
      predecessorFingerprint,
      successorFingerprint,
    ))
  )
    return { verified: false, failedCheck: 5 };
  return {
    verified: true,
    predecessor: predecessorFingerprint,
    successor: successorFingerprint,
    successorSelfSignature,
  };
}

/** Inputs to {@link verifyPartnerSuccession}. */
interface PartnerSuccessionCheck {
  /** The statement the partner's terms envelope presented. */
  statement: SuccessionStatement;
  /** The certificate the partner presented beside it. */
  presented: SigningCertificate;
  /** The partner fingerprint pinned on file, which the presented
   * certificate's does not match. */
  pinnedFingerprint: string;
  /** The identity under which the partner agreed on the terms. */
  partnerAgreedIdentity: string;
  /** What this runtime does with ML-DSA-87; the process's probes by default. */
  mlDsa87?: MlDsa87Support;
}

/**
 * Run all five checks on a partner's succession statement at the terms
 * exchange. Check 1 runs first, so a statement whose predecessor is not the
 * pin costs no signature work. Where the runtime cannot verify ML-DSA-87, the
 * successor's ML-DSA-87 self-signature is left unchecked, and the result's
 * `successorSelfSignature` says so (docs/spec/SIGNED_RECEIPT.md, "Limits").
 */
export async function verifyPartnerSuccession(
  check: PartnerSuccessionCheck,
): Promise<SuccessionCheck<SuccessionCheckNumber>> {
  if (
    !(await matchesPinnedFingerprint(
      check.statement.certificate,
      check.pinnedFingerprint,
    ))
  )
    return { verified: false, failedCheck: 1 };
  const result = await checkSuccessionStatement(
    check.statement,
    check.presented,
    check.mlDsa87 ?? RUNTIME_ML_DSA_87_SUPPORT,
  );
  if (!result.verified) return result;
  if (
    !certificateAuthorizesIdentity(check.presented, check.partnerAgreedIdentity)
  )
    return { verified: false, failedCheck: 4 };
  return result;
}

/**
 * Make the statement by which `predecessor`'s certificate vouches for
 * `successor`, signed with the predecessor's P-256 key. Refuses a pair the
 * statement does not admit: a predecessor with an ML-DSA-87 key, a successor
 * without one, or two certificates bound to different identities.
 *
 * @throws {SigningError} for a pair the statement does not admit, or a
 *   predecessor key that does not sign for its certificate.
 */
export async function createSuccessionStatement(
  predecessor: { certificate: SigningCertificate; privateKey: CryptoKey },
  successor: SigningCertificate,
): Promise<SuccessionStatement> {
  if (isDualCertificate(predecessor.certificate))
    throw new SigningError(
      "a certificate with an ML-DSA-87 key cannot be a succession's " +
        "predecessor",
    );
  if (!isDualCertificate(successor))
    throw new SigningError(
      "a succession's successor must be a certificate with an ML-DSA-87 key",
    );
  if (
    !certificateAuthorizesIdentity(successor, predecessor.certificate.identity)
  )
    throw new SigningError(
      "a succession's two certificates must be bound to the same identity",
    );
  await assertSigningKeyMatchesPublic(
    predecessor.privateKey,
    predecessor.certificate.publicKey,
    "the predecessor's signing key does not match its certificate's public key",
  );
  return {
    certificate: predecessor.certificate,
    signature: await signSuccessionStatement(
      predecessor.privateKey,
      await computeCertificateFingerprint(predecessor.certificate),
      await computeCertificateFingerprint(successor),
    ),
  };
}
