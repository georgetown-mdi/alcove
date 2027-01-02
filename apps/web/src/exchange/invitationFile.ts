/**
 * An invitation given or taken as a file, beside the link and the text: the
 * file `alcove invite > invitation.txt` writes and `alcove accept
 * "@invitation.txt"` reads. A file's text is taken exactly as a pasted
 * invitation is ({@link invitationReview}).
 */

import { isDemoSiteLinkOrigin } from "@alcove/exchange-file/demoSiteLink";
import { readInvitationText } from "@alcove/exchange-file/invitation";

import { INVITATION_EXPIRED_REFUSAL } from "@psi/acceptInvitation";
import { INVITATION_TEXT_REFUSAL_TEXT } from "@psi/invitationToken";
import { MAX_INVITATION_FILE_BYTES } from "@alcove/console-job-api/invitationFile";

import {
  cliMessageSentence,
  moveOutOfWorkingFolderStep,
} from "@console/consoleInvitationModel";
import { OPEN_CONFIGURATION_LABEL } from "@console/mountedConfiguration";
import { triggerBlobDownload } from "@components/blobDownload";

import type {
  HeldInvitationRead,
  InvitationFileRead,
} from "@psi/jobClient/invitationFileClient";

/** The name of an invitation file, the one the command line's accept
 * instructions name. */
export const INVITATION_FILE_NAME = "invitation.txt";

/** The action that saves the invitation as {@link INVITATION_FILE_NAME}. */
export const INVITATION_FILE_DOWNLOAD_LABEL = "Download invitation.txt";

/** The line beside {@link INVITATION_FILE_DOWNLOAD_LABEL}. */
export const INVITATION_FILE_SECRET_NOTE =
  "The file holds the invitation's one-time secret. Send it only to your " +
  "partner, and delete it once it is sent.";

/** {@link INVITATION_FILE_SECRET_NOTE} where the command shown with the
 * invitation reads it from the file. */
export const INVITATION_FILE_READ_BY_RUN_NOTE =
  "The file holds the invitation's one-time secret. Send it only to your " +
  "partner. Delete it after your run.";

/** The text of an invitation file holding `invitation`, a link or the bare
 * invitation: one line, as `alcove invite` prints it. */
export function invitationFileContent(invitation: string): string {
  return `${invitation}\n`;
}

/** Save `invitation` to the user's disk as {@link INVITATION_FILE_NAME}. */
export function downloadInvitationFile(invitation: string): void {
  triggerBlobDownload(
    INVITATION_FILE_NAME,
    invitationFileContent(invitation),
    "text/plain",
  );
}

/**
 * The start page's error for a full invitation link made on the demo site,
 * on a build that offers its default relay switched off.
 */
export const DEMO_SITE_LINK_REFUSAL =
  "This link opens an invitation on the demo site, so it was not opened " +
  "here. Open the link itself in your browser to accept it there.";

/** The start page's error for a paste with no invitation in it. */
export const INVITATION_REQUIRED = "An invitation is required";

/** The start page's error for a file with no invitation in it. */
export const INVITATION_FILE_EMPTY =
  "This file has no invitation in it. Choose the file your partner sent, " +
  "or paste the invitation.";

/** What the start page does with an invitation it was given: open the
 * accept page at `fragment`, or show `message`. */
export type InvitationReview =
  { kind: "review"; fragment: string } | { kind: "refused"; message: string };

/** What starts the accept page's fragment for an invitation the console
 * holds. A `.` is outside the base64url alphabet, so no token starts so. */
const HELD_INVITATION_FRAGMENT_PREFIX = "held.";

/** The accept page's fragment for the invitation the console holds under
 * `invitationReference`. */
export function heldInvitationFragment(invitationReference: string): string {
  return `${HELD_INVITATION_FRAGMENT_PREFIX}${invitationReference}`;
}

/** The reference of the held invitation the accept page's `fragment` names,
 * or undefined where it names none. */
export function heldInvitationReferenceOf(
  fragment: string,
): string | undefined {
  return fragment.startsWith(HELD_INVITATION_FRAGMENT_PREFIX)
    ? fragment.slice(HELD_INVITATION_FRAGMENT_PREFIX.length)
    : undefined;
}

/**
 * What the start page does with `input`, a pasted invitation or a file's
 * text: the invitation @alcove/exchange-file's `readInvitationText` finds in it, for the
 * accept screen to decode, or the reader's refusal, a blank input refused
 * with `emptyMessage`. A demo-site link is refused where
 * `refuseDemoSiteLinks` is set.
 */
export function invitationReview(
  input: string,
  refuseDemoSiteLinks: boolean,
  emptyMessage: string = INVITATION_REQUIRED,
): InvitationReview {
  const read = readInvitationText(input);
  if (read.kind === "refused")
    return {
      kind: "refused",
      message:
        read.refusal === "empty"
          ? emptyMessage
          : INVITATION_TEXT_REFUSAL_TEXT[read.refusal],
    };
  return fragmentReview(
    read.invitation,
    isDemoSiteLinkOrigin(read.linkOrigin),
    refuseDemoSiteLinks,
    emptyMessage,
  );
}

/** The review opening the accept page at `fragment`, for an input that is a
 * demo-site invitation link where `demoSiteLink` is set, by
 * {@link invitationReview}'s rules. */
function fragmentReview(
  fragment: string,
  demoSiteLink: boolean,
  refuseDemoSiteLinks: boolean,
  emptyMessage: string,
): InvitationReview {
  if (refuseDemoSiteLinks && demoSiteLink)
    return { kind: "refused", message: DEMO_SITE_LINK_REFUSAL };
  return fragment === ""
    ? { kind: "refused", message: emptyMessage }
    : { kind: "review", fragment };
}

/** The review of an invitation the console holds, by
 * {@link invitationReview}'s rules. */
function heldReview(
  read: HeldInvitationRead,
  refuseDemoSiteLinks: boolean,
  emptyMessage: string,
): InvitationReview {
  return fragmentReview(
    heldInvitationFragment(read.invitationReference),
    read.demoSiteLink,
    refuseDemoSiteLinks,
    emptyMessage,
  );
}

const FILE_TOO_LARGE_TEXT =
  "This file is too large to be an invitation. Choose the file your " +
  "partner sent, or paste the invitation.";

/** What the start page says for each read of an invitation file that found
 * no invitation. */
export const INVITATION_FILE_NOT_READ_TEXT = {
  "file-too-large": FILE_TOO_LARGE_TEXT,
  "too-long": FILE_TOO_LARGE_TEXT,
  "file-unreadable":
    "Could not read that file. Check its permissions, or paste the " +
    "invitation.",
  "file-unavailable":
    "That file is no longer in your working folder. Refresh the list and " +
    "choose it again.",
  "not-invitation":
    "No invitation was found in this file. Its link may have been changed " +
    "in transit, as some email programs do, or other text may be around " +
    "it. Paste just the invitation code or link, or choose the invitation " +
    "file your partner sent.",
  "cut-off-link":
    "The invitation link in this file is cut off, changed, or runs into text " +
    "after it on the same line or the next. Copy just the whole link from " +
    "your partner's message and paste it.",
  "different-links":
    "This file has two different invitation links. Paste the link from " +
    "your partner's newest message.",
  "damaged-code":
    "This file does not hold a whole invitation. If it is the one your " +
    "partner sent, it may have been cut off or changed in transit: ask " +
    "your partner to send it again, or paste the invitation from their " +
    "message.",
  "unreadable-code":
    "The invitation in this file could not be read. Ask your partner to " +
    "send a new one.",
  error:
    "The console did not read that file. Try again, or paste the invitation.",
} as const satisfies Record<
  Exclude<InvitationFileRead["kind"], "text" | "held" | "refused">,
  string
>;

/** What the console's start page says for each review of a paste that
 * found no invitation; a paste is never answered a file's status. */
export const INVITATION_PASTE_NOT_READ_TEXT = {
  "not-invitation": INVITATION_TEXT_REFUSAL_TEXT.noLink,
  "cut-off-link": INVITATION_TEXT_REFUSAL_TEXT.cutOffLink,
  "different-links": INVITATION_TEXT_REFUSAL_TEXT.differentLinks,
  "damaged-code":
    "This is not a whole invitation. If it is the one your partner sent, " +
    "it may have been cut off or changed in transit: copy the whole " +
    "invitation from their message again and paste it, or ask your " +
    "partner to send it again.",
  "unreadable-code":
    "This invitation could not be read. Ask your partner to send a new one.",
  "too-long": INVITATION_TEXT_REFUSAL_TEXT.tooLong,
  error: "The console did not check the invitation. Try again.",
} as const satisfies Record<
  Exclude<
    InvitationFileRead["kind"],
    | "text"
    | "held"
    | "refused"
    | "file-unavailable"
    | "file-unreadable"
    | "file-too-large"
  >,
  string
>;

/** The error for an invitation the console's CLI read and refused. An
 * expired one has the page's own sentence. Any other shows the CLI's message,
 * escaped here, its one sink. An invitation refused over the
 * working folder's `alcove.yaml`, as one already accepted into it is, adds
 * what to do with that file on the console. */
export function invitationRefusedByCliText({
  reason,
  cliMessage,
}: Pick<
  Extract<InvitationFileRead, { kind: "refused" }>,
  "reason" | "cliMessage"
>): string {
  if (reason === "expired") return INVITATION_EXPIRED_REFUSAL;
  const refusal = `The CLI refused this invitation. ${cliMessageSentence(cliMessage)}`;
  return reason === "keptConfiguration"
    ? `${refusal} ${KEPT_CONFIGURATION_STEPS}`
    : refusal;
}

/** What to do with the exchange already set up in the working folder. */
const KEPT_CONFIGURATION_STEPS =
  "To run the exchange already set up in your working folder, choose " +
  `${OPEN_CONFIGURATION_LABEL} on the first step of a new exchange. To start ` +
  `a new exchange instead, ${moveOutOfWorkingFolderStep()} first.`;

/** What the start page does with a read of an invitation file: its text, or
 * the held invitation the console's CLI review gave, is taken as
 * {@link invitationReview} takes a paste. */
export function invitationFileReview(
  read: InvitationFileRead,
  refuseDemoSiteLinks: boolean,
): InvitationReview {
  if (read.kind === "text")
    return invitationReview(
      read.contents,
      refuseDemoSiteLinks,
      INVITATION_FILE_EMPTY,
    );
  if (read.kind === "held")
    return heldReview(read, refuseDemoSiteLinks, INVITATION_FILE_EMPTY);
  if (read.kind === "refused")
    return {
      kind: "refused",
      message: invitationRefusedByCliText(read),
    };
  return {
    kind: "refused",
    message: INVITATION_FILE_NOT_READ_TEXT[read.kind],
  };
}

/** What the console's start page does with its CLI's review of a pasted
 * invitation: the held invitation and its demo-site check, as
 * {@link invitationReview} takes a paste, or the refusal. */
export function invitationPasteReview(
  read: InvitationFileRead,
  refuseDemoSiteLinks: boolean,
): InvitationReview {
  switch (read.kind) {
    case "held":
      return heldReview(read, refuseDemoSiteLinks, INVITATION_REQUIRED);
    case "refused":
      return {
        kind: "refused",
        message: invitationRefusedByCliText(read),
      };
    case "not-invitation":
    case "cut-off-link":
    case "different-links":
    case "damaged-code":
    case "unreadable-code":
    case "too-long":
      return {
        kind: "refused",
        message: INVITATION_PASTE_NOT_READ_TEXT[read.kind],
      };
    default:
      return { kind: "refused", message: INVITATION_PASTE_NOT_READ_TEXT.error };
  }
}

/** What reading an invitation file in the browser finds: its text, or why
 * it was not read. */
export type BrowserInvitationFileRead =
  | { kind: "text"; contents: string }
  | { kind: "file-too-large" | "file-unreadable" };

/**
 * Read `file`, an invitation file the user chose in the browser, under
 * {@link MAX_INVITATION_FILE_BYTES}, the bound a pasted invitation is taken
 * under: `file-too-large` past it, and `file-unreadable` where the browser
 * cannot read it.
 */
export async function readInvitationFile(
  file: Blob,
): Promise<BrowserInvitationFileRead> {
  if (file.size > MAX_INVITATION_FILE_BYTES) return { kind: "file-too-large" };
  try {
    return { kind: "text", contents: await file.text() };
  } catch {
    return { kind: "file-unreadable" };
  }
}
