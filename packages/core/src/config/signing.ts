import { z } from "zod";
import { camelizeKey, camelizeKeys } from "../utils/camelizeKeys.js";
import { safeParseCamelized } from "./safeParseCamelized.js";

// Signing configuration for exchange receipts: the optional `signing` block of
// alcove.yaml (docs/EXCHANGE_REFERENCE.md, Signing). It contains only
// non-secret references; the signing private key stays out of the config and
// the rotating key file (docs/SECURITY_DESIGN.md).

/**
 * Canonical form of a certificate fingerprint: an unpadded base64url SHA-256
 * digest, exactly 43 characters, so a truncated or mistyped paste fails. The
 * last character is limited to values whose two unused low bits are zero, as
 * `alcove fingerprint` emits them, so the pin is a 1:1 image of the digest.
 */
export const FINGERPRINT_REGEX = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

/**
 * Receipt signing mode. Mirrors the two modes in
 * docs/spec/SIGNED_RECEIPT.md#third-party-verifiable-proof-of-a-data-flow, plus
 * an explicit `none`:
 * - `none` -- no receipt is signed (only the unsigned self-attested record).
 * - `session-derived` -- a MAC under the shared session key: tamper-evident,
 *   not non-repudiation, not third-party verifiable.
 * - `certificate` -- a signature under this party's long-lived signing
 *   identity: the only mode with third-party-verifiable non-repudiation.
 */
export type SigningMode = "none" | "session-derived" | "certificate";

const SigningModeSchema: z.ZodType<SigningMode> = z.enum([
  "none",
  "session-derived",
  "certificate",
]);

/**
 * The `signing` block of an {@link ExchangeSpec}. Paths are local to the party
 * holding the config; `partnerFingerprint`, the one field from the partner, is
 * a public value the partner sends.
 */
export interface SigningConfig {
  /** Receipt signing mode for this exchange. */
  mode: SigningMode;
  /**
   * Path to this party's signing identity file (private key and self-signed
   * certificate); the CLI resolves no default. Required in `certificate` mode,
   * checked at the CLI's pre-flight so a partially authored config parses.
   * Stored verbatim: a consumer opening it tilde-expands it (`expandTilde`).
   */
  identityFile?: string;
  /**
   * The partner's pinned certificate fingerprint: set in advance from the
   * value the partner sends, or recorded at the first authenticated contact. A
   * partner certificate is trusted only if its fingerprint matches this value.
   */
  partnerFingerprint?: string;
  /**
   * Whether a run has confirmed {@link partnerFingerprint} by passing the
   * certificate check against it: `false` for a pin taken from an invitation,
   * or set through the trust step, that no run has passed yet. Absent means
   * confirmed, as in every file written before the key existed
   * ({@link partnerPinConfirmed}).
   */
  partnerFingerprintConfirmed?: boolean;
  /**
   * The partner's replaced fingerprint: the pin a verified succession moved
   * off, kept beside the new pin by the write that moved it
   * (docs/spec/SIGNED_RECEIPT.md, "The replaced fingerprint").
   */
  partnerPredecessor?: PartnerPredecessor;
}

/** The `signing.partner_predecessor` mapping of a {@link SigningConfig}. */
export interface PartnerPredecessor {
  /** The predecessor's fingerprint, written as a pin is written. */
  fingerprint: string;
  /** The UTC date of the write that moved the pin, `YYYY-MM-DD`. */
  replacedOn: string;
}

const PartnerPredecessorSchema: z.ZodType<PartnerPredecessor> = z.strictObject({
  fingerprint: z
    .string()
    .regex(
      FINGERPRINT_REGEX,
      "partner_predecessor.fingerprint must be an unpadded base64url " +
        "SHA-256 digest (43 characters); copy the whole value",
    ),
  replacedOn: z.iso.date(
    "partner_predecessor.replaced_on must be a date written YYYY-MM-DD",
  ),
});

const PartnerFingerprintSchema = z
  .string()
  .regex(
    FINGERPRINT_REGEX,
    "partner_fingerprint must be an unpadded base64url SHA-256 digest (43 " +
      "characters); copy the whole value",
  );

const SigningConfigSchema: z.ZodType<SigningConfig> = z.object({
  mode: SigningModeSchema,
  identityFile: z.string().min(1).optional(),
  partnerFingerprint: PartnerFingerprintSchema.optional(),
  partnerFingerprintConfirmed: z
    .boolean("partner_fingerprint_confirmed must be true or false")
    .optional(),
  partnerPredecessor: PartnerPredecessorSchema.optional(),
});

/**
 * Schema for the optional `signing` block, embedded by
 * {@link ExchangeSpecSchema}. Field shapes only: `certificate` mode's
 * cross-field requirements are enforced at the pre-exchange gate, so a
 * partially authored config parses.
 */
export { SigningConfigSchema };

/**
 * Whether a partner certificate fingerprint is pinned; its absence marks a
 * first authenticated contact. The one reading that
 * `assertPartnerCertificateTrusted`, `resolvePartnerCertificateOrAbort`,
 * `assertCertificateModePinsPartner` and `assertPartnerFingerprintRecordable`
 * must agree on. An empty string, which {@link FINGERPRINT_REGEX} cannot
 * produce, counts as no pin.
 */
export function partnerPinIsPresent(
  pinnedFingerprint: string | undefined,
): pinnedFingerprint is string {
  return pinnedFingerprint !== undefined && pinnedFingerprint.length > 0;
}

/**
 * Whether the pin of `signing` is confirmed: only an explicit
 * `partner_fingerprint_confirmed: false` marks it unconfirmed, so a block
 * written before the key existed reads as confirmed.
 */
export function partnerPinConfirmed(
  signing: Pick<SigningConfig, "partnerFingerprintConfirmed"> | undefined,
): boolean {
  return signing?.partnerFingerprintConfirmed !== false;
}

/**
 * Parse and validate a raw value as a {@link SigningConfig}. Snake_case keys are
 * converted to camelCase before validation, so JSON/YAML from disk can be passed
 * directly.
 *
 * @throws {ZodError} if validation fails.
 */
export function parseSigningConfig(raw: unknown): SigningConfig {
  return SigningConfigSchema.parse(camelizeKeys(raw));
}

/**
 * Non-throwing version of {@link parseSigningConfig}. Honors the "safe" contract
 * for the {@link camelizeKeys} bounds too -- see {@link safeParseCamelized}.
 */
export function safeParseSigningConfig(raw: unknown) {
  return safeParseCamelized(SigningConfigSchema, raw);
}

/** The `partnerPredecessor` member of a {@link SigningConfig} alone. */
export type PartnerPredecessorEntry = Pick<SigningConfig, "partnerPredecessor">;

const PartnerPredecessorEntrySchema: z.ZodType<PartnerPredecessorEntry> =
  z.object({ partnerPredecessor: PartnerPredecessorSchema.optional() });

/** The `partnerFingerprint` member of a {@link SigningConfig} alone. */
export type PartnerFingerprintEntry = Pick<SigningConfig, "partnerFingerprint">;

const PartnerFingerprintEntrySchema: z.ZodType<PartnerFingerprintEntry> =
  z.object({ partnerFingerprint: PartnerFingerprintSchema.optional() });

/**
 * Parse one key out of a raw `signing` block with the rules
 * {@link SigningConfigSchema} holds it to: a null value, or the key written in
 * both spellings, fails as it fails a whole-block parse. The block's other
 * keys are not read.
 */
function safeParseSigningKey<T>(
  schema: z.ZodType<T>,
  camelizedKey: string,
  block: Record<string, unknown>,
): z.ZodSafeParseResult<T> {
  const entries = Object.fromEntries(
    Object.entries(block).filter(([key]) => camelizeKey(key) === camelizedKey),
  );
  return safeParseCamelized(schema, entries);
}

/**
 * Parse `signing.partner_predecessor` out of a raw `signing` block, for a
 * reader that takes that one key rather than the whole block.
 */
export function safeParsePartnerPredecessor(
  block: Record<string, unknown>,
): z.ZodSafeParseResult<PartnerPredecessorEntry> {
  return safeParseSigningKey(
    PartnerPredecessorEntrySchema,
    "partnerPredecessor",
    block,
  );
}

/**
 * Parse `signing.partner_fingerprint` out of a raw `signing` block, as
 * {@link safeParsePartnerPredecessor} parses the replaced fingerprint.
 */
export function safeParsePartnerFingerprint(
  block: Record<string, unknown>,
): z.ZodSafeParseResult<PartnerFingerprintEntry> {
  return safeParseSigningKey(
    PartnerFingerprintEntrySchema,
    "partnerFingerprint",
    block,
  );
}
