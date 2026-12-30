import {
  INVITATION_NEWER_REMEDY,
  InvitationDecodeError,
  isInvitationTranscriptionFault,
  isNewerInvitationVersionError,
} from "@alcove/exchange-file/invitation";
import {
  KeyFoldCollisionError,
  NestingDepthExceededError,
  NodeCountExceededError,
} from "@alcove/document-schema/camelizeKeys";
import {
  describeDecodeError,
  rawDecodeErrorDescription,
} from "@alcove/untrusted-text/describeDecodeError";
import { COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";
import { ZodError } from "zod";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { SharedFolderInvitationError } from "@psi/acceptInvitation";

import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";

/**
 * Why the accept route could not open the invitation in its link, shaped by the
 * remedy the acceptor has:
 *
 * - `noToken` -- the link held no invitation; paste one on the start page.
 * - `damaged` -- the string was cut or changed in transit (too short, not
 *   base64url, a checksum mismatch); copy the whole link again or ask for it
 *   again.
 * - `newer` -- a newer version of Alcove made the invitation; reload for the
 *   newest version, then ask the partner which version made it
 *   ({@link NEWER_INVITATION_BODY}).
 * - `unreadable` -- the string arrived intact but is not an invitation this
 *   build reads; only a new one from the partner helps.
 * - `sharedFolder` -- an invitation to a shared-folder exchange, which the web
 *   app does not run; accept it in another app, whose guides the page links.
 * - `refused` -- a readable invitation this page will not run (expired, an
 *   endpoint it cannot drive, terms it refuses), whose message already states
 *   what to do.
 * - `console` -- on the console, an invitation its CLI's review refused or
 *   found no invitation in, or a review that did not complete, whose message
 *   (consoleAcceptReview.ts) states the CLI's reason or what to do.
 *
 * `detail` is the decoder's own description, shown behind a disclosure.
 */
export type InvitationDecodeRefusal =
  | { kind: "noToken" }
  | { kind: "damaged"; detail: Displayable }
  | { kind: "newer"; detail: Displayable }
  | { kind: "unreadable"; detail: Displayable }
  | { kind: "sharedFolder" }
  | { kind: "refused"; message: Displayable }
  | { kind: "console"; message: string };

/** The body of the `newer` refusal: what happened, then the browser's remedy.
 * A browser updates by reloading, and where the hosted build is itself older
 * than the partner's tool only the partner can say which version to use, so
 * the library's update sentence (`INVITATION_NEWER_REMEDY`), which the command
 * line states, is not the remedy here. */
export const NEWER_INVITATION_BODY =
  "This invitation was made by a newer version of Alcove than this one. " +
  "Reload this page to get the newest version, then open the invitation " +
  "again. If it still fails, ask your partner which version of Alcove made " +
  "the invitation.";

/** The decoder's description of a newer-version refusal without the library's
 * update sentence, which the acceptor screen replaces with {@link
 * NEWER_INVITATION_BODY}. */
function newerInvitationDetail(error: unknown): Displayable {
  const described = rawDecodeErrorDescription(error);
  const remedy = ` ${INVITATION_NEWER_REMEDY}`;
  return redactAndSanitizeForDisplay(
    described.endsWith(remedy) ? described.slice(0, -remedy.length) : described,
    { maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH },
  );
}

/** Classify an error the accept route's decode threw. */
export function invitationDecodeRefusal(
  error: unknown,
): InvitationDecodeRefusal {
  if (error instanceof InvitationDecodeError)
    return isInvitationTranscriptionFault(error)
      ? { kind: "damaged", detail: describeDecodeError(error) }
      : { kind: "unreadable", detail: describeDecodeError(error) };
  if (isNewerInvitationVersionError(error))
    return { kind: "newer", detail: newerInvitationDetail(error) };
  if (
    error instanceof ZodError ||
    error instanceof KeyFoldCollisionError ||
    error instanceof NestingDepthExceededError ||
    error instanceof NodeCountExceededError
  )
    return { kind: "unreadable", detail: describeDecodeError(error) };
  if (error instanceof SharedFolderInvitationError)
    return { kind: "sharedFolder" };
  return { kind: "refused", message: describeDecodeError(error) };
}
