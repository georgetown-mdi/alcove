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

/** The agreed terms as an exchange record holds them. */
export const AgreedTermsSchema: z.ZodType<AgreedTerms> = z.strictObject({
  localTerms: storedLinkageTermsSchema,
  partnerTerms: storedLinkageTermsSchema,
});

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
