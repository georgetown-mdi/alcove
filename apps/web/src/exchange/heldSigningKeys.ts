import {
  listSigningIdentities,
  replacedFingerprints,
} from "@psi/signingIdentityStore";
import { fetchHeldSigningKey } from "@psi/jobClient/signingIdentityClient";

import type { BrowserSigningIdentity } from "@psi/signingIdentityStore";
import type { HeldConsoleSigningKey } from "@psi/jobClient/signingIdentityClient";

/** The signing keys this side already has when an invitation is opened: those
 * in this browser, or the console's at its default place. */
export type HeldSigningKeys =
  | { kind: "none" }
  | { kind: "browser"; identities: ReadonlyArray<BrowserSigningIdentity> }
  | { kind: "console"; key: HeldConsoleSigningKey };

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
