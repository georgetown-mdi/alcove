/**
 * The token out of a pasted invitation, read by the start page and by the
 * console's server; it imports core alone, so the server bundle takes it
 * without the browser's invitation module.
 */

import { stripInvitationWhitespace } from "@alcove/core";

/**
 * Extract the token from a pasted deep link or bare code, the inverse of
 * `deepLinkFor`. `stripInvitationWhitespace` leaves input past its length
 * bound unchanged, for `decodeInvitation` to refuse at `/accept`.
 */
export function tokenFromInput(input: string): string {
  const trimmed = input.trim();
  const hash = trimmed.indexOf("#");
  const token = hash === -1 ? trimmed : trimmed.slice(hash + 1);
  return stripInvitationWhitespace(token);
}
