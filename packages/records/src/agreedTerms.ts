import { z } from "zod";

import { safeParseStoredLinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// Both parties' linkage terms as this party's run held them when it computed
// the record's agreed-terms hash, so a holder re-derives that hash with no file
// from the partner. The exchange record holds them; a run that wrote a version 1
// record kept them in a file beside it. See docs/spec/EXCHANGE_RECORD.md
// ("Agreed terms", "Agreed-terms file").

/** The one recognized format version for an {@link AgreedTerms} file. */
export const AGREED_TERMS_VERSION = "alcove-agreed-terms-file/v1";

/**
 * The largest agreed-terms file a verifier reads, in bytes: far above two
 * parties' terms at every schema bound a real exchange reaches, and far below
 * a size whose read costs memory or time.
 */
export const MAX_AGREED_TERMS_FILE_BYTES = 1024 * 1024;

/**
 * The two linkage-terms documents an exchange record's `termsHash` is
 * computed over, exactly as the run passed them to `computeTermsHash`.
 * Unsigned and self-attested like the record: a verifier re-hashes them and
 * compares, so terms that do not belong to the record report a mismatch.
 */
export interface AgreedTerms {
  /** The terms this party stated at the terms exchange. */
  localTerms: LinkageTerms;
  /** The terms the partner stated at the terms exchange. */
  partnerTerms: LinkageTerms;
}

/** Either half of {@link AgreedTerms}. */
export type AgreedTermsHalf = keyof AgreedTerms;

/** Stands in a record read from a file for a half the record states and this
 * build's terms schema refuses: "could not read", never "holds none". */
export const TERMS_SET_ASIDE = "terms-set-aside";

/** A half of the agreed terms as a record read from a file holds it. */
export type ReadTermsHalf = LinkageTerms | typeof TERMS_SET_ASIDE;

/** {@link AgreedTerms} as a record read from a file holds them: both halves are
 * always there, each as terms or as {@link TERMS_SET_ASIDE}. */
export type ReadAgreedTerms = Record<AgreedTermsHalf, ReadTermsHalf>;

/** The terms `half` holds, or `undefined` where there are none to use: the
 * half was set aside, or there is no half. */
export function usableTerms(
  half: ReadTermsHalf | undefined,
): LinkageTerms | undefined {
  return half === TERMS_SET_ASIDE ? undefined : half;
}

/** The halves of `terms` this build could not read. */
export function halvesSetAside(
  terms: ReadAgreedTerms | undefined,
): AgreedTermsHalf[] {
  if (terms === undefined) return [];
  return (["localTerms", "partnerTerms"] as const).filter(
    (half) => terms[half] === TERMS_SET_ASIDE,
  );
}

/** The file an earlier version of Alcove wrote beside a version 1 record. */
export interface AgreedTermsFile extends AgreedTerms {
  version: typeof AGREED_TERMS_VERSION;
}

// Both halves are read through the bounded linkage-terms schema: the record or
// file may have come from anyone. It holds what its writer serialized and
// nothing else, so an unknown member at either level is refused rather than
// dropped before the terms are re-hashed.
const storedLinkageTermsSchema: z.ZodType<LinkageTerms> = z
  .unknown()
  .transform((raw, ctx) => {
    const parsed = safeParseStoredLinkageTerms(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) ctx.addIssue({ ...issue });
      return z.NEVER;
    }
    return parsed.data;
  });

/** The agreed terms as a run writes them into its exchange record. */
export const AgreedTermsSchema: z.ZodType<AgreedTerms> = z.strictObject({
  localTerms: storedLinkageTermsSchema,
  partnerTerms: storedLinkageTermsSchema,
});

const readTermsHalfSchema: z.ZodType<ReadTermsHalf> = z
  .unknown()
  .transform((raw, ctx) => {
    if (raw === undefined) {
      ctx.addIssue({ code: "custom", message: "must state both halves" });
      return z.NEVER;
    }
    const parsed = safeParseStoredLinkageTerms(raw);
    return parsed.success ? parsed.data : TERMS_SET_ASIDE;
  });

/** The agreed terms as an exchange record is read: a half the terms schema
 * refuses is set aside, and a missing half or another member is refused. See
 * docs/spec/EXCHANGE_RECORD.md ("Terms a reader cannot read"). */
export const ReadAgreedTermsSchema: z.ZodType<ReadAgreedTerms> = z.strictObject(
  {
    localTerms: readTermsHalfSchema,
    partnerTerms: readTermsHalfSchema,
  },
);

const AgreedTermsFileSchema: z.ZodType<AgreedTermsFile> = z.strictObject({
  version: z.literal(AGREED_TERMS_VERSION),
  localTerms: storedLinkageTermsSchema,
  partnerTerms: storedLinkageTermsSchema,
});

/**
 * Parse and validate an {@link AgreedTermsFile} from a raw value. Rejects an
 * unrecognized `version` rather than migrating it.
 *
 * @throws {z.ZodError} if validation fails.
 */
export function parseAgreedTerms(raw: unknown): AgreedTermsFile {
  return AgreedTermsFileSchema.parse(raw);
}
