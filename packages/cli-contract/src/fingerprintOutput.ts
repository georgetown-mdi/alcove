// The line `alcove signing fingerprint --json` prints on stdout. Contract:
// docs/spec/CLI_STDOUT_LINES.md#the-fingerprint-line.

/** The `version` of the line `alcove signing fingerprint --json` prints. */
export const FINGERPRINT_OUTPUT_VERSION = 1;

/**
 * The object `alcove signing fingerprint --json` prints as one JSON line:
 * the `fingerprint` of the signing identity the command created, loaded or
 * regenerated, and `boundIdentity`, the party name that identity is bound to,
 * exactly as its certificate states it.
 */
export interface FingerprintOutput {
  version: typeof FINGERPRINT_OUTPUT_VERSION;
  fingerprint: string;
  boundIdentity: string;
}
