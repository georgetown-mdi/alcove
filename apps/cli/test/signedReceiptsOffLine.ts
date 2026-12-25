/**
 * What `alcove check` prints for a configuration that does not sign, with no
 * key file where a signing run would look.
 *
 * @internal test-only helper
 */
export const SIGNED_RECEIPTS_OFF_LINE =
  "Signed receipts are off. They are optional, but a partner who signs " +
  "refuses a run that does not. A signing key is a private key that signs a " +
  "receipt of each exchange, so it can be checked later.";
