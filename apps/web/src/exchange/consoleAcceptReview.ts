/**
 * The console's accept page opens an invitation from its CLI's review rather
 * than decoding it: the page posts the encoded invitation, unread, to
 * `POST /api/jobs/invitation/paste`, which runs `alcove accept --review-only`
 * on it (docs/spec/SERVER_JOB_API.md, Reviewing a pasted invitation), and
 * shows the terms the CLI's review states, or the CLI's refusal.
 */

import {
  NO_DRIVABLE_ENDPOINT_REFUSAL,
  endpointDrivableHere,
} from "@psi/acceptInvitation";

import {
  INVITATION_PASTE_NOT_READ_TEXT,
  invitationRefusedByCliText,
} from "./invitationFile";

import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { InvitationFileRead } from "@psi/jobClient/invitationFileClient";

import type { InvitationDecodeRefusal } from "./invitationDecodeRefusal";

/** What the console's accept page does with its CLI's review: open the
 * `invitation`, or show the `refusal`. */
export type ConsoleAcceptReview =
  | { kind: "ready"; invitation: AcceptableInvitation }
  | { kind: "refused"; refusal: InvitationDecodeRefusal };

function refused(message: string): ConsoleAcceptReview {
  return { kind: "refused", refusal: { kind: "console", message } };
}

/**
 * The accept page's outcome for `read`, the console's review of `encoded`:
 * an invitation the CLI reviewed opens on the terms its review states, with
 * `encoded` kept, unread, for the acceptance to send; one the CLI refused
 * shows the CLI's reason; a text it found no invitation in, and a review
 * that did not complete, show what the start page says of a paste. An
 * invitation whose review names no endpoint the console can run is refused
 * as the hosted page refuses it.
 */
export function consoleAcceptReview(
  encoded: string,
  read: InvitationFileRead,
): ConsoleAcceptReview {
  switch (read.kind) {
    case "token": {
      const endpoint = read.review.connectionEndpoint;
      if (endpoint === undefined || !endpointDrivableHere(endpoint, "console"))
        return refused(NO_DRIVABLE_ENDPOINT_REFUSAL);
      return {
        kind: "ready",
        invitation: {
          source: "reviewed",
          terms: read.review,
          endpoint,
          encoded,
        },
      };
    }
    case "refused":
      return refused(invitationRefusedByCliText(read.cliMessage));
    case "not-invitation":
    case "cut-off-link":
    case "different-links":
    case "damaged-code":
    case "unreadable-code":
    case "too-long":
      return refused(INVITATION_PASTE_NOT_READ_TEXT[read.kind]);
    default:
      return refused(INVITATION_PASTE_NOT_READ_TEXT.error);
  }
}
