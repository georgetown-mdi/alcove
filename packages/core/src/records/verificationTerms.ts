import { canonicalString } from "@alcove/document-schema/canonical";
import { termsResolvingPayloadReceive } from "@alcove/linkage-terms/recurringTerms";
import { partnerTermsForVerification } from "./signedReceiptVerification.ts";

import type { AgreedTerms } from "./agreedTerms.ts";
import type { DualSignedRecord } from "./signedReceipt.ts";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// Which document supplies each half of the agreed terms a verification checks
// the record's hash with, and whether the agreed-terms file beside the record
// states the same half. Both receipt verifiers resolve their terms here, so one
// set of inputs gets one answer. Order and rationale:
// docs/spec/EXCHANGE_RECORD.md ("Agreed-terms file").

/**
 * A half of the agreed terms that the agreed-terms file states differently
 * from the source the verification took it from: a document the verifier
 * named, or, for the partner's half, the copy a signed receipt holds.
 */
export type AgreedTermsFileDifference =
  | { half: "localTerms"; source: "named" }
  | { half: "partnerTerms"; source: "named" | "receipt" };

/** Every document a verification can take the agreed terms from. */
export interface VerificationTermsSources {
  /** This party's terms, from a document the verifier named. */
  namedLocalTerms?: LinkageTerms;
  /** The partner's terms, from a document the verifier named. */
  namedPartnerTerms?: LinkageTerms;
  /** A signed receipt, whose unsigned envelope may hold the partner's terms. */
  receipt?: DualSignedRecord;
  /** The agreed-terms file beside the exchange record: this party's copy or
   * the partner's. */
  agreedTermsFile?: AgreedTerms;
}

/** The two halves a verification checks the agreed-terms hash with, and the
 * halves the agreed-terms file states differently. */
export interface VerificationTerms {
  localTerms?: LinkageTerms;
  partnerTerms?: LinkageTerms;
  agreedTermsFileDifferences: AgreedTermsFileDifference[];
}

// Two copies of one half are the same terms when the agreed-terms hash cannot
// tell them apart: each with an unset payload.receive resolved against the
// same other half, so a configuration whose receive a recurring first run
// filled in still matches the copy as sent. A copy outside the canonical
// encoding domain cannot be shown equal, so it differs.
function sameHalf(
  a: LinkageTerms,
  b: LinkageTerms,
  otherHalf: LinkageTerms | undefined,
): boolean {
  try {
    const encode = (terms: LinkageTerms): string =>
      canonicalString(
        otherHalf === undefined
          ? terms
          : termsResolvingPayloadReceive(terms, otherHalf),
      );
    return encode(a) === encode(b);
  } catch {
    return false;
  }
}

type AgreedTermsHalves = Pick<AgreedTerms, "localTerms" | "partnerTerms">;

interface ResolvedHalves {
  terms: VerificationTerms;
  /** How many of the differing halves also name another party than the source
   * they differ from. */
  differencesNamingAnotherParty: number;
}

// The terms the sources resolve to with the file's two halves in the order
// `file` has them. Each source is compared with one half and each half with
// one source, so a file naming one party twice cannot match both.
function resolveWithHalves(
  sources: VerificationTermsSources,
  file: AgreedTermsHalves | undefined,
): ResolvedHalves {
  const partnerBeforeFile = partnerTermsForVerification(
    sources.namedPartnerTerms,
    sources.receipt,
  );
  const localTerms = sources.namedLocalTerms ?? file?.localTerms;
  const partnerTerms = partnerBeforeFile ?? file?.partnerTerms;
  const agreedTermsFileDifferences: AgreedTermsFileDifference[] = [];
  let differencesNamingAnotherParty = 0;
  if (file !== undefined) {
    if (
      sources.namedLocalTerms !== undefined &&
      !sameHalf(file.localTerms, sources.namedLocalTerms, partnerTerms)
    ) {
      agreedTermsFileDifferences.push({ half: "localTerms", source: "named" });
      if (file.localTerms.identity !== sources.namedLocalTerms.identity)
        differencesNamingAnotherParty += 1;
    }
    if (
      partnerBeforeFile !== undefined &&
      !sameHalf(file.partnerTerms, partnerBeforeFile, localTerms)
    ) {
      agreedTermsFileDifferences.push({
        half: "partnerTerms",
        source: sources.namedPartnerTerms !== undefined ? "named" : "receipt",
      });
      if (file.partnerTerms.identity !== partnerBeforeFile.identity)
        differencesNamingAnotherParty += 1;
    }
  }
  return {
    terms: { localTerms, partnerTerms, agreedTermsFileDifferences },
    differencesNamingAnotherParty,
  };
}

function localHalfDifferences(terms: VerificationTerms): number {
  return terms.agreedTermsFileDifferences.filter(
    (difference) => difference.half === "localTerms",
  ).length;
}

/**
 * The agreed terms a verification checks the record's hash with. Each half
 * comes from the first source that supplies it: a document the verifier
 * named, then, for the partner's half, the copy the signed receipt holds,
 * then the agreed-terms file. Where the file holds a half another source
 * supplied, it is compared with that half, and a difference is reported.
 *
 * Either party's copy of the file serves: the partner's states the same two
 * documents with the halves exchanged, so the file is read in whichever order
 * differs from the other sources in fewer halves. Orders that differ equally
 * fail the verification either way: the parties' names decide between them,
 * then which order's local half matches its source. With no other source the
 * file is read as written, since the hash does not depend on the order.
 */
export function verificationTerms(
  sources: VerificationTermsSources,
): VerificationTerms {
  const file = sources.agreedTermsFile;
  const asWritten = resolveWithHalves(sources, file);
  if (
    file === undefined ||
    asWritten.terms.agreedTermsFileDifferences.length === 0
  )
    return asWritten.terms;
  const exchanged = resolveWithHalves(sources, {
    localTerms: file.partnerTerms,
    partnerTerms: file.localTerms,
  });
  const fewerWhenExchanged =
    asWritten.terms.agreedTermsFileDifferences.length -
      exchanged.terms.agreedTermsFileDifferences.length ||
    asWritten.differencesNamingAnotherParty -
      exchanged.differencesNamingAnotherParty ||
    localHalfDifferences(asWritten.terms) -
      localHalfDifferences(exchanged.terms);
  return fewerWhenExchanged > 0 ? exchanged.terms : asWritten.terms;
}
