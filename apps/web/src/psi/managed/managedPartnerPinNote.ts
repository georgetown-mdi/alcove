/**
 * The note a managed run states when the partner certificate it adopts, on an
 * exchange whose pin a re-invite dropped, has another fingerprint than the
 * pin dropped then (`partnerFingerprintBeforeReinvite`,
 * ./managedExchangeRecord.ts), so a changed partner identity is never taken
 * without the operator being told.
 */

/**
 * The note for a run that adopted `adopted` where the exchange held `before`
 * until the last invitation, or `undefined` where the two are the same or the
 * exchange held none.
 */
export function partnerFingerprintChangedNote(
  before: string | undefined,
  adopted: string,
): string | undefined {
  if (before === undefined || before === adopted) return undefined;
  return (
    "Your partner signed this run with a different certificate from the one " +
    "this exchange had on file before the last invitation: fingerprint " +
    `${adopted}, where it had ${before}. Later runs accept only the new one. ` +
    "Check with your partner that they changed how they sign."
  );
}
