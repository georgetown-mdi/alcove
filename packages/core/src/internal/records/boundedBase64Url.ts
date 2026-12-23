import { z } from "zod";
import { maxCodeUnits } from "@alcove/document-schema/maxCodeUnits";
import {
  ML_DSA_87_PUBLIC_KEY_BYTES,
  ML_DSA_87_SIGNATURE_BYTES,
} from "../../records/mlDsa87.ts";

/**
 * The length cap on a base64url crypto value a record file or a partner
 * frame holds: a hash, MAC, salt or nonce is 32 bytes (43 unpadded
 * characters), a coordinate 32 bytes, a signature 64 bytes (86). The cap is
 * far above any of them yet refuses a megabyte-scale hostile string at parse,
 * before any decoding or signature work. It bounds the stored exchange
 * record and verification keys as well as the receipt and certificate a
 * partner sends.
 */
export const MAX_BASE64URL_LENGTH = 256;

/**
 * An unpadded base64url string of at most {@link MAX_BASE64URL_LENGTH} code
 * units. Length-capped, not length-locked: a reader decodes the value and
 * checks its exact byte length there, so no width is pinned here.
 */
export const boundedBase64UrlSchema = z
  .string()
  .check(maxCodeUnits(MAX_BASE64URL_LENGTH))
  .regex(/^[A-Za-z0-9_-]+$/, "must be an unpadded base64url string");

/** The unpadded base64url length of `bytes` bytes: 4 characters for each 3
 * bytes, and 2 or 3 for a final 1 or 2. */
function unpaddedBase64UrlLength(bytes: number): number {
  return Math.ceil((bytes * 4) / 3);
}

/** The length bound on an ML-DSA-87 public key's `pub` in a partner frame or a
 * stored receipt: 3,456, the one length a 2,592-byte key has. */
export const MAX_ML_DSA_87_PUBLIC_KEY_LENGTH = unpaddedBase64UrlLength(
  ML_DSA_87_PUBLIC_KEY_BYTES,
);

/** The length bound on an ML-DSA-87 signature in a partner frame or a stored
 * receipt: 6,170, the one length a 4,627-byte signature has. */
export const MAX_ML_DSA_87_SIGNATURE_LENGTH = unpaddedBase64UrlLength(
  ML_DSA_87_SIGNATURE_BYTES,
);

/** An unpadded base64url ML-DSA-87 public key of at most
 * {@link MAX_ML_DSA_87_PUBLIC_KEY_LENGTH} code units. */
export const boundedMlDsa87PublicKeySchema = z
  .string()
  .check(maxCodeUnits(MAX_ML_DSA_87_PUBLIC_KEY_LENGTH))
  .regex(/^[A-Za-z0-9_-]+$/, "must be an unpadded base64url string");

/** An unpadded base64url ML-DSA-87 signature of at most
 * {@link MAX_ML_DSA_87_SIGNATURE_LENGTH} code units. */
export const boundedMlDsa87SignatureSchema = z
  .string()
  .check(maxCodeUnits(MAX_ML_DSA_87_SIGNATURE_LENGTH))
  .regex(/^[A-Za-z0-9_-]+$/, "must be an unpadded base64url string");
