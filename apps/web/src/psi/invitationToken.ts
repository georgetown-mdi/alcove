/**
 * What the start page and a partner's re-invite say about a pasted invitation
 * core's `readInvitationText` found no invitation in.
 */

import type { InvitationTextRefusal } from "@alcove/core";

/** The error for each text core's `readInvitationText` refuses, a blank one
 * aside, which each reader words for itself. */
export const INVITATION_TEXT_REFUSAL_TEXT = {
  tooLong:
    "This is too long to be an invitation. Copy just the invitation link " +
    "from your partner's message and paste it.",
  noLink:
    "No invitation was found. If the invitation came with other text " +
    "around it, copy just the invitation link or code and paste it.",
  cutOffLink:
    "The invitation link is cut off. Copy the whole link from your " +
    "partner's message again, or ask your partner to send it again.",
  differentLinks:
    "This has two different invitation links. Paste the link from your " +
    "partner's newest message.",
} as const satisfies Record<Exclude<InvitationTextRefusal, "empty">, string>;
