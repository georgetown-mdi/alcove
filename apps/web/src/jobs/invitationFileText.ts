/**
 * Whether a file the operator chose holds an invitation, so the console
 * answers an invitation file's text and nothing else (docs/spec/
 * SERVER_JOB_API.md, Reading an invitation file).
 */

import { InvitationDecodeError, decodeInvitation } from "@alcove/core";

import { tokenFromInput } from "@psi/invitationToken";

/**
 * Whether `contents`, read as the start page reads a paste
 * ({@link tokenFromInput}), is an invitation: its token passes the
 * invitation's checksum and is JSON. A token past both that the schema still
 * refuses, as a newer build's is, counts, for the review to explain.
 */
export async function isInvitationText(contents: string): Promise<boolean> {
  const token = tokenFromInput(contents);
  if (token === "") return false;
  try {
    await decodeInvitation(token);
    return true;
  } catch (error) {
    return !(error instanceof InvitationDecodeError);
  }
}
