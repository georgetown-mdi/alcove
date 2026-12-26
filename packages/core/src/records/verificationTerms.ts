import { canonicalString } from "@alcove/document-schema/canonical";
import {
  payloadReceiveFillsOnFirstRun,
  termsResolvingPayloadReceive,
} from "@alcove/linkage-terms/recurringTerms";

import { computeTermsHash } from "./exchangeRecord.ts";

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
 * from the source the verification took it from: for this party's half, the
 * document the verifier named; for the partner's, the copy a signed receipt
 * holds. The receipt may be the partner's, so a difference from it is worded
 * without saying whose terms they are.
 */
export type AgreedTermsFileDifference =
  | { half: "localTerms"; source: "named" }
  | { half: "partnerTerms"; source: "receipt" };

/** Every document a verification can take the agreed terms from. */
export interface VerificationTermsSources {
  /** This party's terms, from a document the verifier named. */
  namedLocalTerms?: LinkageTerms;
  /** A signed receipt, this party's copy or the partner's, whose unsigned
   * envelope may hold the terms of the party opposite its holder. */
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
  /** Present when the receipt's copy states this party's terms and not also
   * the partner's, as the partner's copy of the receipt does, so it supplied
   * no partner's half. */
  receiptStatesLocalTerms?: true;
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

// Whether the receipt's copy states the half the verifier named. With no
// partner's half to resolve against, a receive list the named document alone
// sets may be the one a recurring first run filled in, so it is left out of
// the comparison. A match then, where neither pair verificationTerms hashes
// gives the signed hash, leaves the hash not checked, never verified.
function receiptStatesNamedHalf(
  named: LinkageTerms,
  receiptTerms: LinkageTerms,
  partnerTerms: LinkageTerms | undefined,
): boolean {
  const receive = named.payload?.receive;
  const receiptHalf =
    partnerTerms === undefined &&
    receive !== undefined &&
    payloadReceiveFillsOnFirstRun(receiptTerms)
      ? { ...receiptTerms, payload: { ...receiptTerms.payload, receive } }
      : receiptTerms;
  return sameHalf(named, receiptHalf, partnerTerms);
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
  const receiptTerms = sources.receipt?.partnerTerms;
  const localTerms = sources.namedLocalTerms ?? file?.localTerms;
  const partnerTerms = receiptTerms ?? file?.partnerTerms;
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
      receiptTerms !== undefined &&
      !sameHalf(file.partnerTerms, receiptTerms, localTerms)
    ) {
      agreedTermsFileDifferences.push({
        half: "partnerTerms",
        source: "receipt",
      });
      if (file.partnerTerms.identity !== receiptTerms.identity)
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
 * The agreed terms a verification checks the record's hash with. This party's
 * half comes from the document the verifier named, and the partner's from the
 * copy the signed receipt holds; the agreed-terms file supplies a half that
 * source does not. Where the file holds a half another source supplied, it is
 * compared with that half, and a difference is reported.
 *
 * No source is trusted on its own: the terms are only ever re-hashed and
 * compared with the hash in the record or the one the signatures cover, so
 * terms that do not belong to the run report a mismatch.
 *
 * Either party's copy of the file serves: the partner's states the same two
 * documents with the halves exchanged, so the file is read in whichever order
 * differs from the other sources in fewer halves. Orders that differ equally
 * fail the verification either way: the parties' names decide between them,
 * then which order's local half matches its source. With no other source the
 * file is read as written, since the hash does not depend on the order.
 *
 * Either party's copy of the receipt serves too. Where its copy of the terms
 * states the half the verifier named, it is the partner's receipt and
 * supplies no partner's half: that comes from the file, or is missing. The
 * exception is a receipt whose signed hash its copy gives, paired with the
 * named half or with itself: the copy is then the partner's half too. Paired
 * with itself, it shows two parties whose terms are identical, so a named half
 * changed since the run is a mismatch.
 */
export async function verificationTerms(
  sources: VerificationTermsSources,
): Promise<VerificationTerms> {
  const { namedLocalTerms, receipt, agreedTermsFile } = sources;
  if (namedLocalTerms !== undefined && receipt?.partnerTerms !== undefined) {
    const receiptTerms = receipt.partnerTerms;
    const withoutReceipt = resolveWithFewestDifferences({
      namedLocalTerms,
      agreedTermsFile,
    });
    if (
      receiptStatesNamedHalf(
        namedLocalTerms,
        receiptTerms,
        withoutReceipt.partnerTerms,
      ) &&
      (await computeTermsHash(namedLocalTerms, receiptTerms)) !==
        receipt.content.termsHash &&
      (await computeTermsHash(receiptTerms, receiptTerms)) !==
        receipt.content.termsHash
    )
      return { ...withoutReceipt, receiptStatesLocalTerms: true };
  }
  return resolveWithFewestDifferences(sources);
}

function resolveWithFewestDifferences(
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
