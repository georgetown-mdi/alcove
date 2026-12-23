import { fromBase64Url, toBase64Url } from "@alcove/crypto-primitives/crypto";
import { SigningError } from "./signingKeys.ts";
import { ML_DSA_87_PROBE_VECTOR } from "../internal/records/mlDsa87ProbeVector.ts";

// ML-DSA-87 (FIPS 204) through crypto.subtle: the key and signature encodings
// the v2 certificate and identity pin, the calls that sign and verify, and the
// two probes that decide whether this runtime performs them. No library
// outside crypto.subtle is used. Normative sizes, encodings and probes:
// docs/spec/SIGNED_RECEIPT.md, "Signing formats v2".

/** Byte length of an ML-DSA-87 public key. */
export const ML_DSA_87_PUBLIC_KEY_BYTES = 2592;

/** Byte length of an ML-DSA-87 signature. */
export const ML_DSA_87_SIGNATURE_BYTES = 4627;

/** Byte length of an ML-DSA-87 private key seed. */
const ML_DSA_87_SEED_BYTES = 32;

const ML_DSA_87 = { name: "ML-DSA-87" } as const;

/** An ML-DSA-87 public key as `crypto.subtle` exports it, less `ext` and
 * `key_ops`: `pub` is the encoded key in unpadded base64url. */
export interface MlDsa87PublicJwk {
  kty: "AKP";
  alg: "ML-DSA-87";
  pub: string;
}

/** An ML-DSA-87 private key as `crypto.subtle` exports it, less `ext` and
 * `key_ops`: the public key and the 32-byte seed `priv`. As sensitive as any
 * private key. */
export interface MlDsa87PrivateJwk extends MlDsa87PublicJwk {
  priv: string;
}

// The lib.dom typings name no ML-DSA algorithm and no AKP JWK member, so the
// calls this module makes are typed here.
interface MlDsaSubtle {
  generateKey(
    algorithm: typeof ML_DSA_87,
    extractable: boolean,
    usages: Array<KeyUsage>,
  ): Promise<CryptoKeyPair>;
  importKey(
    format: "jwk",
    keyData: MlDsa87PublicJwk | MlDsa87PrivateJwk,
    algorithm: typeof ML_DSA_87,
    extractable: boolean,
    usages: Array<KeyUsage>,
  ): Promise<CryptoKey>;
  exportKey(format: "jwk", key: CryptoKey): Promise<Record<string, unknown>>;
  sign(
    algorithm: typeof ML_DSA_87,
    key: CryptoKey,
    data: Uint8Array<ArrayBuffer>,
  ): Promise<ArrayBuffer>;
  verify(
    algorithm: typeof ML_DSA_87,
    key: CryptoKey,
    signature: Uint8Array<ArrayBuffer>,
    data: Uint8Array<ArrayBuffer>,
  ): Promise<boolean>;
}

function mlDsaSubtle(subtle: SubtleCrypto = crypto.subtle): MlDsaSubtle {
  return subtle as unknown as MlDsaSubtle;
}

/**
 * Decode one base64url field to exactly `expectedBytes` bytes, naming the
 * length seen otherwise. With `canonical`, the field must also be the one
 * unpadded string of those bytes, as a fingerprinted value must.
 *
 * @throws {SigningError}
 */
function decodeExact(
  value: string,
  expectedBytes: number,
  label: string,
  canonical: boolean,
): Uint8Array<ArrayBuffer> {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = fromBase64Url(value);
  } catch {
    throw new SigningError(`${label} is not valid base64url`);
  }
  if (bytes.length !== expectedBytes)
    throw new SigningError(
      `${label} must be ${expectedBytes} bytes, got ${bytes.length}`,
    );
  if (canonical && toBase64Url(bytes) !== value)
    throw new SigningError(
      `${label} is not the canonical unpadded base64url encoding of ` +
        `${expectedBytes} bytes`,
    );
  return bytes;
}

/**
 * Check an ML-DSA-87 public key's `pub` decodes to
 * {@link ML_DSA_87_PUBLIC_KEY_BYTES} bytes in its one canonical encoding: the
 * fingerprint covers the literal string.
 *
 * @throws {SigningError}
 */
export function assertMlDsa87PublicKeyEncoding(
  jwk: MlDsa87PublicJwk,
  label = "certificate ML-DSA-87 public key",
): void {
  decodeExact(jwk.pub, ML_DSA_87_PUBLIC_KEY_BYTES, label, true);
}

/**
 * Decode an ML-DSA-87 signature field, refusing any length but
 * {@link ML_DSA_87_SIGNATURE_BYTES} with the length seen, and any spelling
 * but the one canonical encoding of its bytes: a final character with
 * nonzero unused bits decodes to the same bytes, and is refused, as the ECDSA
 * signature field refuses it (`decodeEcdsaSignature`).
 *
 * @throws {SigningError}
 */
export function decodeMlDsa87Signature(
  value: string,
  label: string,
): Uint8Array<ArrayBuffer> {
  return decodeExact(value, ML_DSA_87_SIGNATURE_BYTES, label, true);
}

/**
 * Import an ML-DSA-87 public key for verification.
 *
 * @throws {SigningError}
 */
export async function importMlDsa87PublicKey(
  jwk: MlDsa87PublicJwk,
  label = "certificate ML-DSA-87 public key",
): Promise<CryptoKey> {
  assertMlDsa87PublicKeyEncoding(jwk, label);
  try {
    return await mlDsaSubtle().importKey(
      "jwk",
      { kty: "AKP", alg: "ML-DSA-87", pub: jwk.pub },
      ML_DSA_87,
      false,
      ["verify"],
    );
  } catch (err) {
    throw new SigningError(
      `${label} is not a valid ML-DSA-87 key: ` +
        (err instanceof Error ? err.message : String(err)),
    );
  }
}

/**
 * Import an ML-DSA-87 private key for signing, not extractable. Whether the
 * platform checks `priv` against `pub` is not relied on: a caller holding a
 * certificate checks the key with a probe signature.
 *
 * @throws {SigningError}
 */
export async function importMlDsa87PrivateKey(
  jwk: MlDsa87PrivateJwk,
  label = "signing ML-DSA-87 private key",
): Promise<CryptoKey> {
  decodeExact(jwk.pub, ML_DSA_87_PUBLIC_KEY_BYTES, `${label} pub`, true);
  decodeExact(jwk.priv, ML_DSA_87_SEED_BYTES, `${label} seed`, false);
  try {
    return await mlDsaSubtle().importKey(
      "jwk",
      { kty: "AKP", alg: "ML-DSA-87", pub: jwk.pub, priv: jwk.priv },
      ML_DSA_87,
      false,
      ["sign"],
    );
  } catch (err) {
    throw new SigningError(
      `${label} is not a valid ML-DSA-87 private key: ` +
        (err instanceof Error ? err.message : String(err)),
    );
  }
}

/**
 * Import an ML-DSA-87 private key as a key pair: the private half not
 * extractable, and the public half extractable, for a certificate to export.
 *
 * @throws {SigningError}
 */
export async function importMlDsa87KeyPair(
  jwk: MlDsa87PrivateJwk,
): Promise<CryptoKeyPair> {
  const privateKey = await importMlDsa87PrivateKey(jwk);
  const publicKey = await mlDsaSubtle().importKey(
    "jwk",
    { kty: "AKP", alg: "ML-DSA-87", pub: jwk.pub },
    ML_DSA_87,
    true,
    ["verify"],
  );
  return { privateKey, publicKey };
}

/**
 * Export an ML-DSA-87 public key as the JWK a certificate body holds, its
 * `pub` checked for length and encoding.
 *
 * @throws {SigningError}
 */
export async function exportMlDsa87PublicKey(
  publicKey: CryptoKey,
): Promise<MlDsa87PublicJwk> {
  const jwk = await mlDsaSubtle().exportKey("jwk", publicKey);
  if (typeof jwk["pub"] !== "string")
    throw new SigningError(
      "the platform exported an ML-DSA-87 public key without its pub member",
    );
  const publicJwk: MlDsa87PublicJwk = {
    kty: "AKP",
    alg: "ML-DSA-87",
    pub: jwk["pub"],
  };
  assertMlDsa87PublicKeyEncoding(publicJwk, "signing ML-DSA-87 public key");
  return publicJwk;
}

/**
 * Generate a fresh ML-DSA-87 key and return it as a private JWK, generated
 * extractable because the identity file holds it. The caller writes the result
 * owner-read-only.
 *
 * @throws {SigningError}
 */
export async function generateMlDsa87PrivateJwk(): Promise<MlDsa87PrivateJwk> {
  const subtle = mlDsaSubtle();
  const pair = await subtle.generateKey(ML_DSA_87, true, ["sign", "verify"]);
  const jwk = await subtle.exportKey("jwk", pair.privateKey);
  if (typeof jwk["pub"] !== "string" || typeof jwk["priv"] !== "string")
    throw new SigningError(
      "the platform generated an ML-DSA-87 key without its pub and priv members",
    );
  return { kty: "AKP", alg: "ML-DSA-87", pub: jwk["pub"], priv: jwk["priv"] };
}

/**
 * Whether `key` is an ML-DSA-87 key with the `sign` usage.
 *
 * @throws {SigningError}
 */
export function assertMlDsa87SigningKey(key: CryptoKey): void {
  if (key.algorithm.name !== ML_DSA_87.name)
    throw new SigningError(
      `the ML-DSA-87 signing key is not an ML-DSA-87 key: its algorithm is ${String(key.algorithm.name)}`,
    );
  if (!key.usages.includes("sign"))
    throw new SigningError("the ML-DSA-87 signing key does not permit signing");
}

/**
 * Sign `message` with an imported ML-DSA-87 private key, returning the
 * unpadded base64url signature. Pure ML-DSA with an empty context: the call
 * passes no `context` member.
 */
export async function signWithMlDsa87(
  key: CryptoKey,
  message: Uint8Array<ArrayBuffer>,
): Promise<string> {
  return toBase64Url(
    new Uint8Array(await mlDsaSubtle().sign(ML_DSA_87, key, message)),
  );
}

/** Whether `signature` verifies over `message` under an imported ML-DSA-87
 * public key, with an empty context. */
export async function verifyWithMlDsa87(
  key: CryptoKey,
  signature: Uint8Array<ArrayBuffer>,
  message: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  return mlDsaSubtle().verify(ML_DSA_87, key, signature, message);
}

// --- Probes ------------------------------------------------------------------

const PROBE_MESSAGE = new TextEncoder().encode(ML_DSA_87_PROBE_VECTOR.message);

/**
 * The verifying probe: `subtle` imports the probe constant's public key and
 * verifies its fixed signature. Any refusal, or a false result, is `false`,
 * never an error.
 *
 * @internal exported for the probe tests.
 */
export async function probeMlDsa87Verifying(
  subtle: SubtleCrypto = crypto.subtle,
): Promise<boolean> {
  try {
    const dsa = mlDsaSubtle(subtle);
    const key = await dsa.importKey(
      "jwk",
      { kty: "AKP", alg: "ML-DSA-87", pub: ML_DSA_87_PROBE_VECTOR.publicKey },
      ML_DSA_87,
      false,
      ["verify"],
    );
    return (
      (await dsa.verify(
        ML_DSA_87,
        key,
        fromBase64Url(ML_DSA_87_PROBE_VECTOR.signature),
        PROBE_MESSAGE,
      )) === true
    );
  } catch {
    return false;
  }
}

/**
 * The signing probe: `subtle` imports the probe constant's key from its seed,
 * in the form an identity file's `mlDsaPrivateKey` takes, signs the fixed
 * message, and verifies that signature. Any refusal, or a false result, is
 * `false`, never an error.
 *
 * @internal exported for the probe tests.
 */
export async function probeMlDsa87Signing(
  subtle: SubtleCrypto = crypto.subtle,
): Promise<boolean> {
  try {
    const dsa = mlDsaSubtle(subtle);
    const jwk = {
      kty: "AKP",
      alg: "ML-DSA-87",
      pub: ML_DSA_87_PROBE_VECTOR.publicKey,
    } as const;
    const privateKey = await dsa.importKey(
      "jwk",
      { ...jwk, priv: ML_DSA_87_PROBE_VECTOR.seed },
      ML_DSA_87,
      false,
      ["sign"],
    );
    const publicKey = await dsa.importKey("jwk", jwk, ML_DSA_87, false, [
      "verify",
    ]);
    const signature = new Uint8Array(
      await dsa.sign(ML_DSA_87, privateKey, PROBE_MESSAGE),
    );
    return (
      signature.length === ML_DSA_87_SIGNATURE_BYTES &&
      (await dsa.verify(ML_DSA_87, publicKey, signature, PROBE_MESSAGE)) ===
        true
    );
  } catch {
    return false;
  }
}

/** What a runtime does with ML-DSA-87, by the two probes. */
export interface MlDsa87Support {
  /** Whether the verifying probe passes. */
  verifies(): Promise<boolean>;
  /** Whether both probes pass: the runtime counts as signing only then. */
  signs(): Promise<boolean>;
}

let verifyingProbe: Promise<boolean> | undefined;
let signingProbe: Promise<boolean> | undefined;

/** This process's or page's ML-DSA-87 support: each probe runs once, before
 * the first operation of its kind, and its outcome is kept. */
export const RUNTIME_ML_DSA_87_SUPPORT: MlDsa87Support = Object.freeze({
  verifies: () => (verifyingProbe ??= probeMlDsa87Verifying()),
  signs: async () =>
    (await (verifyingProbe ??= probeMlDsa87Verifying())) &&
    (await (signingProbe ??= probeMlDsa87Signing())),
});
