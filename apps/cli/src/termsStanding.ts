import { isHistoryVerifierOf } from "@alcove/session/rotationHistory";
import {
  annotate,
  annotationKey,
  annotationOf,
} from "@alcove/errors/failureAnnotation";

import type { KeyFile } from "./keyFile";

/**
 * Whether the two parties have completed a key exchange under this party's
 * terms: `first-run` where they have not, `established` where they have.
 */
export type TermsStanding = "first-run" | "established";

/**
 * Whether the partnership `key` belongs to has completed a key exchange that
 * stored a rotated secret. It has not while the stored secret is still the
 * invitation's own, which `invitationVerifier` tells: the terms are agreed
 * before a rotated secret is stored, so a run the terms stop leaves it. A key
 * holding no verifier does not say, which is `undefined`.
 */
export async function termsStandingOf(
  key: Pick<KeyFile, "sharedSecret" | "invitationVerifier">,
): Promise<TermsStanding | undefined> {
  if (key.invitationVerifier === undefined) return undefined;
  return (await isHistoryVerifierOf(key.invitationVerifier, key.sharedSecret))
    ? "first-run"
    : "established";
}

const TERMS_STANDING = annotationKey<TermsStanding>("terms standing");

/** Record on `error`, a run's failure, the standing the run started with, for
 * its terminal event to state. */
export function markTermsStanding(
  error: object,
  standing: TermsStanding,
): void {
  annotate(error, TERMS_STANDING, standing);
}

/** The standing recorded on `error` or its causes, `undefined` where the run
 * did not know it. */
export function markedTermsStanding(error: unknown): TermsStanding | undefined {
  return annotationOf(error, TERMS_STANDING);
}
