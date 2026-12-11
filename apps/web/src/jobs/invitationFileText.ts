/**
 * The invitation in a file the operator chose, so the console answers the
 * invitation and no other text of the file (docs/spec/SERVER_JOB_API.md,
 * Reading an invitation file).
 */

import {
  InvitationDecodeError,
  decodeInvitation,
  stripInvitationWhitespace,
} from "@alcove/core";

import { tokenFromInput } from "@psi/invitationToken";

/** The start of a link's scheme, `http://` or `https://`. */
const LINK_SCHEME = /https?:\/\//gi;

/** A line of an invitation token, once its whitespace is removed: the
 * characters `fromBase64Url` takes. Only ends the token's text; whether that
 * text is an invitation is `decodeInvitation`'s to decide. */
const TOKEN_LINE = /^[A-Za-z0-9_=-]+$/;

/**
 * The invitation in `contents`, or undefined where it holds none: the link
 * from its `http://` or `https://` to the end of its token, else the bare
 * token, hard-wrap whitespace removed. The token is read as a paste is
 * ({@link tokenFromInput}) up to {@link tokenTextEnd}, and counts where it
 * passes the checksum and is JSON, a token the schema refuses included.
 */
export async function invitationInFileText(
  contents: string,
): Promise<string | undefined> {
  const trimmed = contents.trim();
  const hash = trimmed.indexOf("#");
  const token = tokenFromInput(
    trimmed.slice(0, tokenTextEnd(trimmed, hash + 1)),
  );
  if (token === "") return undefined;
  try {
    await decodeInvitation(token);
  } catch (error) {
    if (error instanceof InvitationDecodeError) return undefined;
  }
  const link = hash === -1 ? undefined : linkBefore(trimmed.slice(0, hash));
  return link === undefined ? token : `${link}#${token}`;
}

/** Where the token's text starting at `start` in `text` ends, so the text
 * after it is not answered: before the first blank line, or line holding a
 * character outside {@link TOKEN_LINE}, after any whitespace at `start`. */
function tokenTextEnd(text: string, start: number): number {
  const leading = /^\s*/.exec(text.slice(start))?.[0].length ?? 0;
  let end = start + leading;
  for (const line of text.slice(end).matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    if (!TOKEN_LINE.test(stripInvitationWhitespace(line[0]))) break;
    end += line[0].length;
  }
  return end;
}

/** The link `beforeHash` ends in: its last unbroken run of text, from the run's
 * last `http://` or `https://`, or undefined where the run has none. */
function linkBefore(beforeHash: string): string | undefined {
  const lastRun = beforeHash.slice(beforeHash.search(/\S*$/));
  const last = [...lastRun.matchAll(LINK_SCHEME)].at(-1);
  return last === undefined ? undefined : lastRun.slice(last.index);
}
