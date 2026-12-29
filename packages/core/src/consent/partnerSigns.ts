import type { SigningMode } from "@alcove/signing/signing";

/**
 * Whether accepting an invitation stating `inviterSigningFingerprint` leaves
 * this party unsigned under a partner that signs: an invitation states a
 * fingerprint only where its inviter signs receipts, and a signing party
 * refuses a partner that presents no certificate, so the exchange is refused
 * on both sides until this party signs too. `keptSigningMode` is the signing
 * mode of the configuration an acceptance keeps, `undefined` where it keeps
 * none or the kept one has no `signing` block.
 */
export function partnerSignsWhereYouDoNot(
  inviterSigningFingerprint: string | undefined,
  keptSigningMode: SigningMode | undefined,
): boolean {
  return (
    inviterSigningFingerprint !== undefined && keptSigningMode !== "certificate"
  );
}

/** Said before a person accepts, where {@link partnerSignsWhereYouDoNot}. */
export const PARTNER_SIGNS =
  "Your partner signs receipts, so the exchange is refused unless you sign " +
  "them too.";

/** The offer's advice to use a signing key made earlier. `useIt` says how,
 * as an instruction that follows a comma. */
export function existingSigningKeyAdvice(useIt: string): string {
  return (
    `If you have one anywhere else, ${useIt}: a partner who trusts your ` +
    "first key refuses a second."
  );
}
