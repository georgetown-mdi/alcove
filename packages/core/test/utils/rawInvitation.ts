// The invitation token encoding below its schema check.

/**
 * Builds a raw invitation token for tests without the production encoder
 * (`encodeInvitation` in `src/config/invitation.ts`), so a decode test can
 * pass a payload that encoder would refuse.
 */
export async function encodeRawInvitationPayload(
  payload: string,
): Promise<string> {
  const bytes = new TextEncoder().encode(payload);
  const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const base64Url = (b: Uint8Array) => Buffer.from(b).toString("base64url");
  return base64Url(bytes) + base64Url(new Uint8Array(hash).slice(0, 4));
}

/** {@link encodeRawInvitationPayload} over `token`'s JSON. */
export async function encodeRawInvitation(token: unknown): Promise<string> {
  return encodeRawInvitationPayload(JSON.stringify(token));
}
