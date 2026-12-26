// The line `alcove signing fingerprint --json` prints on stdout. Contract:
// docs/spec/CLI_EVENTS.md#the-fingerprint-line.

/** The `version` of the line `alcove signing fingerprint --json` prints. */
export const FINGERPRINT_OUTPUT_VERSION = 1;

/**
 * The object `alcove signing fingerprint --json` prints as one JSON line:
 * the `fingerprint` of the signing identity the command created, loaded,
 * regenerated or upgraded; `boundIdentity`, the party name that identity is
 * bound to, exactly as its certificate states it; `upgradable`, true where
 * that identity has no ML-DSA-87 key and this runtime signs with ML-DSA-87, so
 * `--upgrade` can add one; and, on an `--upgrade` that replaced the identity,
 * the fingerprint it replaced.
 */
export interface FingerprintOutput {
  version: typeof FINGERPRINT_OUTPUT_VERSION;
  fingerprint: string;
  boundIdentity: string;
  upgradable: boolean;
  replacedFingerprint?: string;
}
