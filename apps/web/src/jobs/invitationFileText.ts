/**
 * The invitation in a file the operator chose, read as the start page reads
 * a paste of the file's text, so the console answers the token and no other
 * text of the file (docs/spec/SERVER_JOB_API.md, Reading an invitation file).
 */

import { InvitationDecodeError, decodeInvitation } from "@alcove/core";

import { isDemoSiteInvitationLink } from "@psi/demoSiteLink";
import { tokenFromInput } from "@psi/invitationToken";

/** The invitation a file holds: its token, and whether the file's text is a
 * demo-site invitation link. */
export interface InvitationInFile {
  token: string;
  demoSiteLink: boolean;
}

/**
 * The invitation in `contents`, or undefined where it holds none: the token
 * the paste path reads from the same text ({@link tokenFromInput}), where it
 * passes the checksum and is JSON, a token the schema refuses included, and
 * whether the paste path takes the text for a demo-site invitation link
 * ({@link isDemoSiteInvitationLink}).
 */
export async function invitationInFileText(
  contents: string,
): Promise<InvitationInFile | undefined> {
  const token = tokenFromInput(contents);
  if (token === "") return undefined;
  try {
    await decodeInvitation(token);
  } catch (error) {
    if (error instanceof InvitationDecodeError) return undefined;
  }
  return { token, demoSiteLink: isDemoSiteInvitationLink(contents) };
}
