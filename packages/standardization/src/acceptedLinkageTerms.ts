// What an ACCEPTOR runs after adopting an inviter's terms. It reads terms
// already parsed by the schema in linkageTermsSchema.ts.

import { AcceptedTermsShapeError, UsageError } from "@alcove/errors/errors";
import { snakeizeKey } from "@alcove/document-schema/camelizeKeys";
import { BIDI_CONTROL_PATTERN } from "@alcove/untrusted-text/nameControls";
import { holdsPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  assertBothSidedDeduplicateImplemented,
  assertCountOnlyTermsShape,
  assertDeduplicateImplemented,
} from "@alcove/linkage-terms/linkageTermsPolicy";
import { assertTransformsCompile } from "./linkageSatisfiability.ts";
import { quoteTermsValueList } from "@alcove/linkage-terms/compatibilityMessage";
import {
  LinkageTermsSchema,
  MAX_TEXT_LENGTH,
  PRIVATE_KEY_IDENTITY_MESSAGE,
  TEXT_CONTROL_CHAR_MESSAGE,
  TEXT_CONTROL_CHAR_PATTERN,
  TEXT_DIRECTION_MESSAGE,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  LinkageTerms,
  Payload,
} from "@alcove/linkage-terms/linkageTermsSchema";

/**
 * Derive the {@link LinkageTerms} an ACCEPTOR runs from the inviter's terms
 * decoded from an invitation. The acceptor adopts the inviter's shared,
 * agreed fields verbatim -- `algorithm`, `linkageFields`,
 * `linkageKeys`, `legalAgreement`, and so on are cross-checked for equality
 * at exchange time -- but four facets are the acceptor's own perspective and
 * are derived, not copied:
 *
 * - `identity` is replaced with the acceptor's own name (a CLI flag or
 *   prompt, a browser field), so the inviter's identity does not leak into
 *   the acceptor's terms. Held here to the same rules the schema holds a
 *   party `identity` to (control characters, text-direction characters,
 *   non-empty, {@link MAX_TEXT_LENGTH}), under a refusal naming the local
 *   input, rather than at the generic re-check below.
 * - `output` is MIRRORED, not copied: {@link validateCompatibility} compares
 *   it as a mirror (`local.expectsOutput` against `partner.shareWithPartner`
 *   and vice versa), so a verbatim copy is only accidentally correct for the
 *   symmetric "both receive" case.
 * - `payload` is MIRRORED for the same reason: the acceptor's `send` becomes
 *   the inviter's `receive` and vice versa. An absent inviter `receive`
 *   yields an absent acceptor `send` (lazy); an explicit empty inviter
 *   `receive: []` yields an explicit empty acceptor `send: []` (strict),
 *   matching {@link validateCompatibility}'s lazy/strict reading.
 * - `deduplicate` is the ACCEPTOR's own, taken from `acceptorDeduplicate`
 *   and defaulting to false, neither copied nor mirrored: it is per-party
 *   and declares that several of the DECLARING party's own records may
 *   match the partner's, so it is never the inviter's to set for the
 *   acceptor -- copying it would let a hostile inviter claim
 *   `deduplicate: true` to put the acceptor on the "many" side, then
 *   present `false` at the terms exchange. A seat where the accepting
 *   party authors its own side passes its operator's value; a caller with
 *   no such control passes none and gets the closed default. The
 *   invitation's declared value for the inviter's own side is retained
 *   separately by a caller holding the token, as
 *   `expectedPartnerDeduplicate` (`PreparedExchange`, exchange.ts); what
 *   the resulting pair discloses is stated on the consent surfaces
 *   (`describeDeduplicatePair`, `@alcove/consent/consentFacts`).
 *
 * Metadata and standardization stay per-party and local; this function
 * shapes only the agreed linkage terms.
 *
 * It fails closed: a config valid for the INVITER can mirror to one
 * incoherent for the acceptor (an inviter that is the sole receiver may
 * have a `payload.send` that needs the acceptor to receive output, but the
 * acceptor mirrors to `expectsOutput: false`), and an `acceptorDeduplicate`
 * the mirrored document cannot hold is refused the same way -- the schema
 * takes `deduplicate: true` only from a party that receives the result, so a
 * sole-receiver invitation admits no value but the closed default, which a
 * seat offering a control for this party's own side reads before offering
 * it. The derived terms are re-checked against {@link LinkageTermsSchema}
 * and an incoherent result throws, aborting acceptance cleanly, under the
 * SCHEMA's own issues rather than an account of one shape, so the refusal
 * names the rule the derived document broke. Each issue is delimited
 * ({@link quoteTermsValueList}), so a value one of them names cannot spell a
 * clause of Alcove's own; `identity` -- the one substituted value, and the
 * accepting operator's own -- is refused above under an account naming the
 * local input if it fails its own rules.
 *
 * It also refuses a `psi-c` document outside the count-only shape
 * ({@link assertCountOnlyTermsShape}) and a deduplicating invitation under a
 * strategy that cannot match one ({@link assertDeduplicateImplemented}),
 * both read from the INVITER's terms before the mirror is built, so the
 * refusal names the rule the received document breaks and keeps such an
 * invitation off the consent surfaces and off the wire. Both rules are
 * asserted again over the DERIVED document, which is what answers an
 * `acceptorDeduplicate` the accepting party's own side cannot hold: a
 * count-only document sets it false, and a strategy matching no
 * deduplicating cardinality takes it from neither party.
 *
 * It also compiles every element transform the inviter's terms declare
 * ({@link assertTransformsCompile}), so a step whose factory refuses its
 * declared params is refused here rather than at key realization, where the
 * run reaches it. The invitation's own transforms alone: a standardization is
 * per-party and local, and this party's own is checked at its prepare step.
 *
 * @throws {UsageError} when `acceptorIdentity` contains a control or
 *   text-direction character or private key material, is empty, or exceeds
 *   {@link MAX_TEXT_LENGTH},
 *   or when either party's terms are `psi-c` outside the count-only shape or
 *   declare `deduplicate` under a strategy that matches no deduplicating
 *   cardinality, or when an element transform the inviter declared does not
 *   compile.
 * @throws {AcceptedTermsShapeError} when the derived document fails
 *   {@link LinkageTermsSchema}: the inviter's terms cannot be coherently
 *   accepted for the mirrored output direction, or `acceptorDeduplicate` is
 *   a value that document cannot hold.
 */
export function deriveAcceptedLinkageTerms(
  inviterTerms: LinkageTerms,
  acceptorIdentity: string,
  acceptorDeduplicate: boolean = false,
): LinkageTerms {
  // This party's own name takes the rules the schema holds a party `identity` to
  // here, before it is substituted (see the doc comment): left to the re-check at
  // the end, the same value is refused as an invitation that cannot be accepted --
  // an account of an input the operator supplied itself. Every content rule the
  // field holds, each under the message the schema states it by.
  if (TEXT_CONTROL_CHAR_PATTERN.test(acceptorIdentity))
    throw new UsageError(
      "the identity supplied for this party cannot be used: " +
        `${TEXT_CONTROL_CHAR_MESSAGE}. Supply one that has none.`,
    );
  if (BIDI_CONTROL_PATTERN.test(acceptorIdentity))
    throw new UsageError(
      "the identity supplied for this party cannot be used: " +
        `${TEXT_DIRECTION_MESSAGE}. Supply one that has none.`,
    );
  if (holdsPrivateKeyMaterial(acceptorIdentity))
    throw new UsageError(
      "the identity supplied for this party cannot be used: " +
        `${PRIVATE_KEY_IDENTITY_MESSAGE}. Supply one that has none.`,
    );
  if (acceptorIdentity.length === 0)
    throw new UsageError(
      "the identity supplied for this party cannot be used: it is empty. " +
        "Supply a name for this party.",
    );
  if (acceptorIdentity.length > MAX_TEXT_LENGTH)
    throw new UsageError(
      "the identity supplied for this party cannot be used: it is longer than " +
        `${MAX_TEXT_LENGTH} characters. Supply a shorter one.`,
    );
  assertCountOnlyTermsShape(inviterTerms);
  assertDeduplicateImplemented(inviterTerms);
  // The element transforms are compiled here rather than left to key
  // realization, which is the first point a run would reach them: the accept
  // boundary is where this party still holds the decision, and a step whose
  // factory refuses its params makes the exchange the invitation offers one
  // that cannot run. The standardization is omitted -- this reads the
  // invitation's own content, and a standardization is per-party and local.
  assertTransformsCompile(inviterTerms);
  const derived: LinkageTerms = {
    ...inviterTerms,
    identity: acceptorIdentity,
    // This party's own side of the cardinality, which the invitation does
    // not pass to it: whether SEVERAL of this party's records may match one
    // of the partner's is a disclosure about this party's own data, so it
    // starts closed and is the accepting party's alone to open (see the doc
    // comment).
    deduplicate: acceptorDeduplicate,
    output: {
      expectsOutput: inviterTerms.output.shareWithPartner,
      shareWithPartner: inviterTerms.output.expectsOutput,
    },
  };
  // Mirror the payload `send`/`receive` (see the doc comment). Built explicitly so
  // an absent inviter `receive` yields an absent acceptor `send` (rather than an
  // empty list), keeping the acceptor lazy on a direction the inviter left open; an
  // explicit empty inviter `receive: []` mirrors to an explicit empty acceptor
  // `send: []` (present, not absent), preserving the strict reading on that direction.
  if (inviterTerms.payload !== undefined) {
    const mirrored: Payload = {};
    if (inviterTerms.payload.receive !== undefined)
      mirrored.send = inviterTerms.payload.receive;
    if (inviterTerms.payload.send !== undefined)
      mirrored.receive = inviterTerms.payload.send;
    derived.payload = mirrored;
  }
  // The same two rules over the derived document: the checks above read the
  // inviter's terms, where the accepting party's own `deduplicate` does not
  // appear, so a value that document cannot hold is refused here.
  assertCountOnlyTermsShape(derived);
  assertDeduplicateImplemented(derived);
  // The accept boundary is the first point the `deduplicate` PAIR is knowable,
  // this party holding the inviter's document and setting its own side, so a
  // pair no strategy of the two documents matches is refused here as well as at
  // the run boundary rather than only there, which is what keeps it off the
  // consent surfaces (docs/spec/FAN_OUT_MATCHING.md, The combinations that stay
  // unsupported).
  assertBothSidedDeduplicateImplemented(derived, inviterTerms);
  // Fail closed on an inviter config that mirrors to an incoherent acceptor config
  // (see the doc comment). safeParse is a validity gate only; return the object we
  // built, not parsed.data, so the canonical/agreed-terms bytes are unchanged.
  const recheck = LinkageTermsSchema.safeParse(derived);
  if (!recheck.success) {
    throw new AcceptedTermsShapeError(
      "the invitation's linkage terms cannot be accepted unchanged: the terms " +
        "derived for you (the invitation's output direction and payload " +
        "mirrored, with your own deduplicate) are not valid linkage terms: " +
        quoteTermsValueList(
          recheck.error.issues.map((issue) =>
            issue.path.length > 0
              ? `${issue.path
                  .map((segment) =>
                    typeof segment !== "string"
                      ? String(segment)
                      : holdsPrivateKeyMaterial(segment)
                        ? segment
                        : snakeizeKey(segment),
                  )
                  .join(".")}: ${issue.message}`
              : issue.message,
          ),
        ) +
        ". Ask the inviting party for terms you can run, or clear your own " +
        "deduplicate setting.",
    );
  }
  return derived;
}
