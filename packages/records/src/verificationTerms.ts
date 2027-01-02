import { canonicalString } from "@alcove/document-schema/canonical";
import {
  payloadReceiveFillsOnFirstRun,
  termsResolvingPayloadReceive,
} from "@alcove/linkage-terms/recurringTerms";

import { halvesSetAside, usableTerms } from "./agreedTerms.ts";
import { computeTermsHash } from "./exchangeRecord.ts";

import type { AgreedTerms, ReadAgreedTerms } from "./agreedTerms.ts";
import type { DualSignedRecord } from "./signedReceipt.ts";
import type { ReadExchangeRecord } from "./exchangeRecord.ts";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// Which document supplies each half of the agreed terms a verification checks
// the record's hash with, and whether the run's own copy of them states the same
// half: the copy in the record, or in the file beside a version 1 record. Both
// receipt verifiers resolve their terms here, so one set of inputs gets one
// answer. Order and rationale: docs/spec/EXCHANGE_RECORD.md ("Agreed terms").

/**
 * A half of the agreed terms that the run's own copy states differently from
 * the source the verification took it from: for this party's half, the
 * document the verifier named; for the partner's, the copy a signed receipt
 * holds. The receipt may be the partner's, so a difference from it is worded
 * without saying whose terms they are.
 */
export type AgreedTermsDifference =
  | { half: "localTerms"; source: "named" }
  | { half: "partnerTerms"; source: "receipt" };

/** Every document a verification can take the agreed terms from. */
export interface VerificationTermsSources {
  /** This party's terms, from a document the verifier named. */
  namedLocalTerms?: LinkageTerms;
  /** A signed receipt, this party's copy or the partner's, whose unsigned
   * envelope may hold the terms of the party opposite its holder. */
  receipt?: DualSignedRecord;
  /** The exchange record, this party's or the partner's, which states both
   * parties' terms unless it is a version 1 record. A half it holds that this
   * build could not read supplies nothing and is compared with nothing. */
  record?: Pick<ReadExchangeRecord, "agreedTerms">;
  /** The agreed-terms file beside a version 1 record. Not used where
   * {@link record} states the terms. */
  agreedTermsFile?: AgreedTerms;
}

/** The two halves a verification checks the agreed-terms hash with, and the
 * halves the run's own copy states differently. */
export interface VerificationTerms {
  localTerms?: LinkageTerms;
  partnerTerms?: LinkageTerms;
  agreedTermsDifferences: AgreedTermsDifference[];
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

// Whether a copy of this party's half, the record's or a receipt's, states the
// half the verifier named. With no partner's half to resolve an unset receive
// list against, a list only one of the two sets may be the one a recurring
// first run filled in, so it is left out of the comparison. Such a match must
// leave the hash not checked, never verified.
function statesNamedHalf(
  copy: LinkageTerms,
  named: LinkageTerms,
  partnerTerms: LinkageTerms | undefined,
): boolean {
  return partnerTerms === undefined
    ? sameHalf(
        withUnsetReceiveFrom(copy, named),
        withUnsetReceiveFrom(named, copy),
        undefined,
      )
    : sameHalf(copy, named, partnerTerms);
}

function withUnsetReceiveFrom(
  terms: LinkageTerms,
  other: LinkageTerms,
): LinkageTerms {
  const receive = other.payload?.receive;
  return receive !== undefined && payloadReceiveFillsOnFirstRun(terms)
    ? { ...terms, payload: { ...terms.payload, receive } }
    : terms;
}

interface ResolvedHalves {
  terms: VerificationTerms;
  /** How many of the differing halves also name another party than the source
   * they differ from. */
  differencesNamingAnotherParty: number;
  /** How many halves of the copy state the same terms as another source. */
  halvesConfirmed: number;
}

// The terms the sources resolve to with the run's own copy in the order `copy`
// has its halves. Each source is compared with one half and each half with
// one source, so a copy naming one party twice cannot match both.
function resolveWithHalves(
  sources: VerificationTermsSources,
  copy: ReadAgreedTerms | undefined,
): ResolvedHalves {
  const receiptTerms = sources.receipt?.partnerTerms;
  const copyOfLocal = usableTerms(copy?.localTerms);
  const copyOfPartner = usableTerms(copy?.partnerTerms);
  const localTerms = sources.namedLocalTerms ?? copyOfLocal;
  const partnerTerms = receiptTerms ?? copyOfPartner;
  const agreedTermsDifferences: AgreedTermsDifference[] = [];
  let differencesNamingAnotherParty = 0;
  let halvesConfirmed = 0;
  if (copyOfLocal !== undefined && sources.namedLocalTerms !== undefined) {
    if (statesNamedHalf(copyOfLocal, sources.namedLocalTerms, partnerTerms))
      halvesConfirmed += 1;
    else {
      agreedTermsDifferences.push({ half: "localTerms", source: "named" });
      if (copyOfLocal.identity !== sources.namedLocalTerms.identity)
        differencesNamingAnotherParty += 1;
    }
  }
  if (copyOfPartner !== undefined && receiptTerms !== undefined) {
    if (sameHalf(copyOfPartner, receiptTerms, localTerms)) halvesConfirmed += 1;
    else {
      agreedTermsDifferences.push({
        half: "partnerTerms",
        source: "receipt",
      });
      if (copyOfPartner.identity !== receiptTerms.identity)
        differencesNamingAnotherParty += 1;
    }
  }
  return {
    terms: { localTerms, partnerTerms, agreedTermsDifferences },
    differencesNamingAnotherParty,
    halvesConfirmed,
  };
}

function localHalfDifferences(terms: VerificationTerms): number {
  return terms.agreedTermsDifferences.filter(
    (difference) => difference.half === "localTerms",
  ).length;
}

/**
 * The agreed terms a verification checks the record's hash with. This party's
 * half comes from the document the verifier named, and the partner's from the
 * copy the signed receipt holds; the run's own copy, in the record or in the
 * file beside a version 1 record, supplies a half that source does not. Where
 * another source supplied a half, that copy is compared with it, and a
 * difference is reported.
 *
 * No source is trusted on its own: the terms are only ever re-hashed and
 * compared with the hash in the record or the one the signatures cover, so
 * terms that do not belong to the run report a mismatch.
 *
 * Either party's record or file serves: the partner's states the same two
 * documents with the halves exchanged, so the copy is read in whichever order
 * differs from the other sources in fewer halves. Orders that differ equally
 * fail the verification either way: the parties' names decide between them,
 * then which order's local half matches its source. With no other source the
 * copy is read as written, since the hash does not depend on the order. A
 * record with one half set aside has one half to compare, so where neither
 * order differs, the one in which that half matches a source is taken: read
 * the other way, a record no one changed could miss its own hash.
 *
 * Either party's copy of the receipt serves too. Where its copy of the terms
 * states the half the verifier named, it is the partner's receipt and
 * supplies no partner's half: that comes from the run's own copy, or is
 * missing. The
 * exception is a receipt whose signed hash its copy gives, paired with the
 * named half or with itself: the copy is then the partner's half too. Paired
 * with itself, it shows two parties whose terms are identical, so a named half
 * changed since the run is a mismatch.
 */
export async function verificationTerms(
  sources: VerificationTermsSources,
): Promise<VerificationTerms> {
  const { namedLocalTerms, receipt } = sources;
  if (namedLocalTerms !== undefined && receipt?.partnerTerms !== undefined) {
    const receiptTerms = receipt.partnerTerms;
    const withoutReceipt = resolveWithFewestDifferences({
      ...sources,
      receipt: undefined,
    });
    if (
      statesNamedHalf(
        receiptTerms,
        namedLocalTerms,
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
  const copy: ReadAgreedTerms | undefined =
    sources.record?.agreedTerms ?? sources.agreedTermsFile;
  const asWritten = resolveWithHalves(sources, copy);
  if (
    copy === undefined ||
    (asWritten.terms.agreedTermsDifferences.length === 0 &&
      halvesSetAside(copy).length === 0)
  )
    return asWritten.terms;
  const exchanged = resolveWithHalves(sources, {
    localTerms: copy.partnerTerms,
    partnerTerms: copy.localTerms,
  });
  const fewerWhenExchanged =
    asWritten.terms.agreedTermsDifferences.length -
      exchanged.terms.agreedTermsDifferences.length ||
    asWritten.differencesNamingAnotherParty -
      exchanged.differencesNamingAnotherParty ||
    localHalfDifferences(asWritten.terms) -
      localHalfDifferences(exchanged.terms) ||
    exchanged.halvesConfirmed - asWritten.halvesConfirmed;
  return fewerWhenExchanged > 0 ? exchanged.terms : asWritten.terms;
}
