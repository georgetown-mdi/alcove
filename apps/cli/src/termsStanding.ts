import { isHistoryVerifierOf } from "@alcove/core/rotationHistory";
import type { TermsStanding } from "@alcove/core/termsDeltaDisplay";

import type { KeyFile } from "./keyFile";

/**
 * Whether the partnership `key` belongs to has completed a key exchange that
 * stored a rotated secret. It has not while the stored secret is still the
 * invitation's own, which `invitationVerifier` tells: the terms are agreed
 * before a rotated secret is stored, so a run the terms stop leaves it. A key
 * holding no verifier does not say, and is taken as `established`.
 */
export async function termsStandingOf(
  key: Pick<KeyFile, "sharedSecret" | "invitationVerifier">,
): Promise<TermsStanding> {
  return key.invitationVerifier !== undefined &&
    (await isHistoryVerifierOf(key.invitationVerifier, key.sharedSecret))
    ? "first-run"
    : "established";
}
