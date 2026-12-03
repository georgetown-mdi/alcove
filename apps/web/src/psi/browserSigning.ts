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

/** What the signed-receipt setting says when the identities stored in this
 * browser cannot be listed. */
export const IDENTITY_LIST_FAILED_MESSAGE =
  "The signing identities stored in this browser could not be read, so " +
  "reload the page to try again.";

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

/** How an invitation resumed after a reload signs its receipt. */
export type ResumeSigning =
  | { kind: "unsigned" }
  | { kind: "signed"; identity: BrowserSigningIdentity }
  /** The identity it was created to sign with is not in this browser, or
   * its stored entry cannot be read: the run does not start until that
   * identity's file is loaded. */
  | { kind: "identity-missing" };

/** What the resume offer says in place of the file choice when the signing
 * identity is missing. */
export const RESUME_SIGNING_IDENTITY_MISSING_MESSAGE =
  "This invitation signs with an identity that is no longer in this " +
  "browser. Load its identity file to keep waiting, or discard the invitation.";

/** What the resume offer says of an identity file that holds an identity
 * other than the one the invitation signs with. */
export const RESUME_OTHER_IDENTITY_MESSAGE =
  "This file holds a different identity from the one this invitation signs " +
  "with, so load that identity's file or discard the invitation.";

/**
 * How a kept invitation created to sign with the identity whose fingerprint
 * is `fingerprint` signs when resumed, reading that identity through
 * `readIdentity`. An invitation created without signing resumes unsigned; one
 * created with signing never does.
 */
export async function resumeSigning(
  fingerprint: string | undefined,
  readIdentity: (
    fingerprint: string,
  ) => Promise<BrowserSigningIdentity | undefined>,
): Promise<ResumeSigning> {
  if (fingerprint === undefined) return { kind: "unsigned" };
  let identity: BrowserSigningIdentity | undefined;
  try {
    identity = await readIdentity(fingerprint);
  } catch {
    return { kind: "identity-missing" };
  }
  return identity === undefined || identity.fingerprint !== fingerprint
    ? { kind: "identity-missing" }
    : { kind: "signed", identity };
}

/** The key handle a run signs with, or `undefined` where it signs nothing. */
export function browserSigner(
  choice: BrowserSigningChoice,
): SigningKeyHandle | undefined {
  return choice.kind === "on" ? choice.identity?.handle : undefined;
}

/** The fingerprint of the identity a run signs with, or `undefined` where it
 * signs nothing. */
export function browserSigningFingerprint(
  choice: BrowserSigningChoice,
): string | undefined {
  return choice.kind === "on" ? choice.identity?.fingerprint : undefined;
}
