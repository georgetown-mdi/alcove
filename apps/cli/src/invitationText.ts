import {
  decodeInvitation,
  InvitationDecodeError,
  isInvitationTranscriptionFault,
  MAX_RAW_INVITATION_LENGTH,
  readInvitationText,
} from "@alcove/exchange-file/invitation";
import { UsageError } from "@alcove/errors/errors";
import type {
  InvitationTextRefusal,
  InvitationToken,
} from "@alcove/exchange-file/invitation";

/** What the CLI says for each text @alcove/exchange-file's `readInvitationText` refuses. */
export const INVITATION_TEXT_REFUSAL_TEXT = {
  empty:
    "the invitation is empty; give the invitation link or code your partner sent",
  tooLong:
    `the text is over ${MAX_RAW_INVITATION_LENGTH} characters, too long to ` +
    "be an invitation; use just the invitation link from your partner's " +
    "message",
  noLink:
    "no invitation was found; the link may have been changed in transit, " +
    "as some email programs do, or other text may be around it; use just " +
    "the invitation code or link, or the invitation file",
  cutOffLink:
    "the invitation link is cut off; copy the whole link from your " +
    "partner's message again, or ask your partner to send it again",
  differentLinks:
    "the text has two different invitation links; use the link from your " +
    "partner's newest message",
} as const satisfies Record<InvitationTextRefusal, string>;

/** A text @alcove/exchange-file's `readInvitationText` refuses, named by {@link refusal}. */
export class InvitationTextRefusedError extends UsageError {
  readonly refusal: InvitationTextRefusal;
  constructor(refusal: InvitationTextRefusal) {
    super(INVITATION_TEXT_REFUSAL_TEXT[refusal]);
    this.name = "InvitationTextRefusedError";
    this.refusal = refusal;
  }
}

/** What the CLI says for an invitation, a link or a bare code, the checksum
 * refuses: cut off, changed, or run into text after it on the same line or
 * the next. */
function transcriptionFaultText(what: "link" | "code"): string {
  return (
    `the invitation ${what} is cut off, changed, or runs into text after it ` +
    `on the same line or the next; use just the whole ${what} from your ` +
    "partner's message, or ask your partner to send it again"
  );
}

/** {@link transcriptionFaultText} for an invitation link. */
export const LINK_TRANSCRIPTION_FAULT_TEXT = transcriptionFaultText("link");
/** {@link transcriptionFaultText} for a bare invitation code. */
export const CODE_TRANSCRIPTION_FAULT_TEXT = transcriptionFaultText("code");

/** A transcription fault in an invitation read from a link, worded as
 * {@link LINK_TRANSCRIPTION_FAULT_TEXT}. */
export class LinkTranscriptionFaultError extends InvitationDecodeError {
  constructor(failure: InvitationDecodeError["failure"]) {
    super(failure, LINK_TRANSCRIPTION_FAULT_TEXT);
    this.name = "LinkTranscriptionFaultError";
  }
}

/**
 * Decode the invitation @alcove/exchange-file's `readInvitationText` finds in `text`, an
 * invitation argument or the text of an `@`-file, with `linkOrigin`, the
 * text of the link before its `/accept#`, where it was read from a link.
 *
 * @throws {InvitationTextRefusedError} for a text the reader refuses.
 * @throws whatever `decodeInvitation` throws, a transcription fault in an
 *   invitation read from a link as {@link LinkTranscriptionFaultError}, and
 *   one in a bare code worded as {@link CODE_TRANSCRIPTION_FAULT_TEXT}.
 */
export async function decodeInvitationText(
  text: string,
): Promise<{ token: InvitationToken; linkOrigin?: string }> {
  const read = readInvitationText(text);
  if (read.kind === "refused")
    throw new InvitationTextRefusedError(read.refusal);
  try {
    const token = await decodeInvitation(read.invitation);
    return read.linkOrigin !== undefined
      ? { token, linkOrigin: read.linkOrigin }
      : { token };
  } catch (err) {
    if (!isInvitationTranscriptionFault(err)) throw err;
    throw read.linkOrigin !== undefined
      ? new LinkTranscriptionFaultError(err.failure)
      : new InvitationDecodeError(err.failure, CODE_TRANSCRIPTION_FAULT_TEXT);
  }
}
