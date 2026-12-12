/**
 * The invitation in a file the operator chose, read as the start page reads
 * a paste of the file's text, so the console answers the token and no other
 * text of the file (docs/spec/SERVER_JOB_API.md, Reading an invitation file).
 */

import { ZodError } from "zod";

import {
  InvitationDecodeError,
  KeyFoldCollisionError,
  UsageError,
  decodeInvitation,
  isInvitationTranscriptionFault,
  readInvitationText,
} from "@alcove/core";

import { isDemoSiteLinkOrigin } from "@psi/demoSiteLink";

import type { JobInvitationFileResponse } from "@jobContract/invitationFile";

/**
 * The console's answer for `contents`: the invitation core's
 * `readInvitationText` finds in it, where it passes the checksum and is
 * JSON, a token the schema refuses included, and whether it was read from a
 * demo-site link ({@link isDemoSiteLinkOrigin}). `cut-off-link` for a link
 * whose invitation the reader or the checksum refuses, `different-links` for
 * two links, and `not-invitation` for anything else.
 *
 * Only the refusals `decodeInvitation` raises after the checksum count as a
 * readable token. Any other error is rethrown, so the route answers with an
 * error and the file's text stays on the server.
 */
export async function invitationInFileText(
  contents: string,
): Promise<JobInvitationFileResponse> {
  const read = readInvitationText(contents);
  if (read.kind === "refused")
    return {
      status:
        read.refusal === "cutOffLink"
          ? "cut-off-link"
          : read.refusal === "differentLinks"
            ? "different-links"
            : "not-invitation",
    };
  try {
    await decodeInvitation(read.invitation);
  } catch (error) {
    if (error instanceof InvitationDecodeError)
      return {
        status:
          read.linkOrigin !== undefined && isInvitationTranscriptionFault(error)
            ? "cut-off-link"
            : "not-invitation",
      };
    if (!(
      error instanceof ZodError ||
      error instanceof UsageError ||
      error instanceof KeyFoldCollisionError
    ))
      throw error;
  }
  return {
    status: "read",
    token: read.invitation,
    demoSiteLink: isDemoSiteLinkOrigin(read.linkOrigin),
  };
}
