import { fetchHeldSigningKey } from "@psi/jobClient/signingIdentityClient";
import { listSigningIdentities } from "@psi/signingIdentityStore";

import type { BrowserSigningIdentity } from "@psi/signingIdentityStore";
import type { HeldConsoleSigningKey } from "@psi/jobClient/signingIdentityClient";
import type { ReceiptsDraft } from "@psi/receiptsModel";

/** The signing keys this side already has: those in this browser, or the
 * console's at its default place. */
export type HeldSigningKeys =
  | { kind: "none" }
  | { kind: "browser"; identities: ReadonlyArray<BrowserSigningIdentity> }
  | { kind: "console"; key: HeldConsoleSigningKey };

/** `held`, with the console's default key as the last step's receipts settings
 * have since read it: the command line can replace the key meanwhile. */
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

/** This browser's usable signing keys. Empty where the keys could
 * not be read, so the page goes on as with none. */
export async function browserHeldKeys(): Promise<
  Array<BrowserSigningIdentity>
> {
  try {
    return (await listSigningIdentities()).flatMap((entry) =>
      entry.kind === "usable" ? [entry.identity] : [],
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
