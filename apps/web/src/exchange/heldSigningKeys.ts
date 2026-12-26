import {
  listSigningIdentities,
  replacedFingerprints,
} from "@psi/signingIdentityStore";
import { fetchHeldSigningKey } from "@psi/jobClient/signingIdentityClient";

import type {
  HeldConsoleSigningKey,
  SigningFingerprintOutcome,
} from "@psi/jobClient/signingIdentityClient";
import type { BrowserSigningIdentity } from "@psi/signingIdentityStore";
import type { ReceiptsDraft } from "@psi/receiptsModel";

/** The signing keys this side already has: those in this browser, or the
 * console's at its default place. */
export type HeldSigningKeys =
  | { kind: "none" }
  | { kind: "browser"; identities: ReadonlyArray<BrowserSigningIdentity> }
  | { kind: "console"; key: HeldConsoleSigningKey };

/** `held`, with the console's default key as the last step's receipts settings
 * have since read it: an upgrade there replaces the key. */
export function heldKeysAfterReceipts(
  held: HeldSigningKeys,
  { identityLocation, ownFingerprint, boundIdentity }: ReceiptsDraft,
): HeldSigningKeys {
  if (
    held.kind !== "console" ||
    identityLocation !== undefined ||
    ownFingerprint === undefined ||
    boundIdentity === undefined
  )
    return held;
  return {
    kind: "console",
    key: { fingerprint: ownFingerprint, boundIdentity },
  };
}

/** What is held once an upgrade of the console's default key is answered,
 * `before` being what was held when it was sent. */
export function heldKeysAfterUpgrade(
  before: HeldSigningKeys,
  outcome: SigningFingerprintOutcome,
): HeldSigningKeys {
  if (
    outcome.kind === "refused" ||
    outcome.kind === "sharedFolder" ||
    outcome.kind === "openExchange"
  )
    return before;
  if (outcome.kind !== "ok") return { kind: "none" };
  const { fingerprint, boundIdentity } = outcome;
  return { kind: "console", key: { fingerprint, boundIdentity } };
}

/** This browser's usable signing keys that no other replaced. Empty where the
 * keys could not be read, so the page goes on as with none. */
export async function browserHeldKeys(): Promise<
  Array<BrowserSigningIdentity>
> {
  try {
    const entries = await listSigningIdentities();
    const replaced = replacedFingerprints(entries);
    return entries.flatMap((entry) =>
      entry.kind === "usable" && !replaced.has(entry.identity.fingerprint)
        ? [entry.identity]
        : [],
    );
  } catch {
    return [];
  }
}

/** Read the signing keys this side has. It makes none. */
export async function readHeldSigningKeys(
  consoleBuild: boolean,
): Promise<HeldSigningKeys> {
  if (consoleBuild) {
    const key = await fetchHeldSigningKey();
    return key === undefined ? { kind: "none" } : { kind: "console", key };
  }
  const identities = await browserHeldKeys();
  return identities.length === 0
    ? { kind: "none" }
    : { kind: "browser", identities };
}
