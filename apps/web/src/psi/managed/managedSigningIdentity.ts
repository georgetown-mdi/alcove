/**
 * The browser signing identity a recurring run signs its receipt with, loaded
 * before the run contacts its partner. The record names the identity by its
 * certificate fingerprint ({@link ManagedExchangeRecord.signingIdentity});
 * the key is read from this browser's identity store, which checks it signs
 * for its certificate before handing it out (`../signingIdentityStore.ts`).
 */

import { getLogger } from "@alcove/untrusted-text/logger";

import { getSigningIdentity } from "../signingIdentityStore";

import { managedSigningFingerprint } from "./managedExchangeRecord";

import type { SigningKeyHandle } from "@alcove/core/records/signingIdentity";

import type { ManagedExchangeRecord } from "./managedExchangeRecord";

const log = getLogger("managedSigningIdentity");

/**
 * The identity a signing exchange names is not one this browser can sign
 * with: none is stored under its fingerprint, or the stored one failed its
 * check. Raised before the run contacts its partner, so nothing is sent.
 */
export class ManagedSigningIdentityMissingError extends Error {
  /** The certificate fingerprint the exchange names. */
  readonly fingerprint: string;

  constructor(fingerprint: string, options?: ErrorOptions) {
    super(
      "this browser holds no usable signing identity with the fingerprint " +
        "this exchange signs with",
      options,
    );
    this.name = "ManagedSigningIdentityMissingError";
    this.fingerprint = fingerprint;
  }
}

/**
 * The signer `record` signs its receipt with, or `undefined` where it signs
 * nothing.
 *
 * @throws {ManagedSigningIdentityMissingError} where the record names an
 *   identity this browser does not hold, or holds in a form that fails its
 *   check.
 */
export async function loadManagedSigner(
  record: Pick<ManagedExchangeRecord, "signingIdentity">,
): Promise<SigningKeyHandle | undefined> {
  const fingerprint = managedSigningFingerprint(record);
  if (fingerprint === undefined) return undefined;
  let identity;
  try {
    identity = await getSigningIdentity(fingerprint);
  } catch (error) {
    log.warn("the stored signing identity failed its check");
    throw new ManagedSigningIdentityMissingError(fingerprint, {
      cause: error,
    });
  }
  if (identity?.fingerprint !== fingerprint)
    throw new ManagedSigningIdentityMissingError(fingerprint);
  return identity.handle;
}
