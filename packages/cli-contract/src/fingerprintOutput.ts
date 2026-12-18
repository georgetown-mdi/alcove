// The line `alcove identity fingerprint --json` prints on stdout. Contract:
// docs/spec/CLI_EVENTS.md#the-fingerprint-line.

/** The `version` of the line `alcove identity fingerprint --json` prints. */
export const FINGERPRINT_OUTPUT_VERSION = 1;

/**
 * The object `alcove identity fingerprint --json` prints as one JSON line:
 * the `fingerprint` of the signing identity the command created, loaded,
 * regenerated or upgraded; `upgradable`, true where that identity has no
 * ML-DSA-87 key and this runtime signs with ML-DSA-87, so `--upgrade` can add
 * one; and, on an `--upgrade` that replaced the identity, the fingerprint it
 * replaced.
 */
export interface FingerprintOutput {
  version: typeof FINGERPRINT_OUTPUT_VERSION;
  fingerprint: string;
  upgradable: boolean;
  replacedFingerprint?: string;
}
