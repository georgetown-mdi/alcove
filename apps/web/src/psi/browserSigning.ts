/**
 * The signing-identity setting of an exchange this browser runs: whether it
 * signs a receipt, and with which identity from this browser's store
 * (`signingIdentityStore.ts`). The identity's certificate names the party, so
 * choosing one fills the exchange's party name, and a different name needs a
 * different identity. Model: docs/notes/web-receipt-signing.md, part 3.
 */

import type { SigningKeyHandle } from "@alcove/core";

import type { BrowserSigningIdentity } from "./signingIdentityStore";

/** Whether the exchange signs a receipt, and the identity chosen for it. */
export type BrowserSigningChoice =
  | { kind: "off" }
  | { kind: "on"; identity: BrowserSigningIdentity | undefined };

/** An exchange that signs nothing: the setting's starting value. */
export const BROWSER_SIGNING_OFF: BrowserSigningChoice = { kind: "off" };

/** Why a signing exchange cannot start: no identity chosen. */
export const NO_SIGNING_IDENTITY_PROBLEM =
  "Choose the identity that signs your receipt, or turn the signed receipt off.";

/** Why a signing exchange cannot start: its party name is not the one the
 * chosen identity's certificate states. */
export function signingNameProblem(identityName: string): string {
  return `A different name needs a new identity: this one signs as "${identityName}".`;
}

/**
 * Why the exchange cannot start with this setting, as one sentence, or
 * `undefined` where it can. `partyName` is the name the exchange's terms
 * state, which the certificate must state exactly.
 */
export function browserSigningProblem(
  choice: BrowserSigningChoice,
  partyName: string,
): string | undefined {
  if (choice.kind === "off") return undefined;
  if (choice.identity === undefined) return NO_SIGNING_IDENTITY_PROBLEM;
  if (choice.identity.name !== partyName)
    return signingNameProblem(choice.identity.name);
  return undefined;
}

/** The key handle a run signs with, or `undefined` where it signs nothing. */
export function browserSigner(
  choice: BrowserSigningChoice,
): SigningKeyHandle | undefined {
  return choice.kind === "on" ? choice.identity?.handle : undefined;
}
