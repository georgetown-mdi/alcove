/**
 * The console's accept page opens an invitation from its CLI's review rather
 * than decoding it. Reached from the start page, its fragment names the
 * invitation the console holds from the start page's review, which the page
 * asks for (`POST /api/jobs/invitation/held`): the CLI reviews it again only
 * over an `alcove.yaml` kept in the working folder. Reached by an invitation
 * link, the page posts the encoded invitation, unread, to
 * `POST /api/jobs/invitation/paste`, which runs `alcove accept --review-only`
 * on it and holds it under a reference the page can then ask for. Either way
 * it shows the terms the CLI's review states, or the CLI's refusal
 * (docs/spec/SERVER_JOB_CONFIGURATION.md, An invitation the console holds).
 */

import {
  INVITATION_EXPIRED_REFUSAL,
  NO_DRIVABLE_ENDPOINT_REFUSAL,
  endpointDrivableHere,
} from "@psi/acceptInvitation";
import {
  readHeldConsoleInvitation,
  reviewConsoleInvitationPaste,
} from "@psi/jobClient/invitationFileClient";
import { isInvitationExpired } from "@alcove/exchange-file/invitation";

import {
  INVITATION_PASTE_NOT_READ_TEXT,
  heldInvitationReferenceOf,
  invitationRefusedByCliText,
} from "@exchange/invitationFile";
import { INVITATION_NOT_HELD_REMEDY } from "./consoleInvitationModel";

import type {
  HeldInvitationLookup,
  InvitationFileRead,
} from "@psi/jobClient/invitationFileClient";
import type { AcceptableInvitation } from "@psi/acceptInvitation";

import type { InvitationDecodeRefusal } from "@exchange/invitationDecodeRefusal";

/** What the console's accept page does with its CLI's review: open the
 * `invitation`, or show the `refusal`. `incomplete` marks a review that found
 * nothing of the invitation, which asking again may. */
export type ConsoleAcceptReview =
  | { kind: "ready"; invitation: AcceptableInvitation }
  | { kind: "refused"; refusal: InvitationDecodeRefusal; incomplete?: true };

/** The accept page's refusal for an invitation the console no longer
 * holds. */
export const INVITATION_NOT_HELD_TEXT =
  "The console no longer has this invitation. It lets go of one when " +
  `its exchange starts or the console restarts. ${INVITATION_NOT_HELD_REMEDY}`;

function refused(message: string): ConsoleAcceptReview {
  return { kind: "refused", refusal: { kind: "console", message } };
}

/**
 * The accept page's outcome for `read`, the console's review of an
 * invitation: one the CLI reviewed opens on the terms its review states,
 * with the reference the console holds it under kept for the acceptance to
 * send; one the CLI refused shows the CLI's reason; one the console no
 * longer holds says so; a text it found no invitation in, and a review that
 * did not complete, show what the start page says of a paste. A held
 * invitation whose review states an `expires` that has passed by `now`, or
 * names no endpoint the console can run, is refused as the hosted page
 * refuses it.
 */
export function consoleAcceptReview(
  read: InvitationFileRead | HeldInvitationLookup,
  now: Date = new Date(),
): ConsoleAcceptReview {
  switch (read.kind) {
    case "held": {
      if (isInvitationExpired(read.review.expires, now))
        return refused(INVITATION_EXPIRED_REFUSAL);
      const endpoint = read.review.connectionEndpoint;
      if (endpoint === undefined || !endpointDrivableHere(endpoint, "console"))
        return refused(NO_DRIVABLE_ENDPOINT_REFUSAL);
      return {
        kind: "ready",
        invitation: {
          source: "reviewed",
          terms: read.review,
          endpoint,
          invitationReference: read.invitationReference,
          ...(read.keptConfiguration !== undefined
            ? { keptConfiguration: read.keptConfiguration }
            : {}),
          ...(read.refusedRuns !== undefined
            ? { refusedRuns: read.refusedRuns }
            : {}),
        },
      };
    }
    case "refused":
      return refused(invitationRefusedByCliText(read));
    case "not-held":
      return refused(INVITATION_NOT_HELD_TEXT);
    case "not-invitation":
    case "cut-off-link":
    case "different-links":
    case "damaged-code":
    case "unreadable-code":
    case "too-long":
      return refused(INVITATION_PASTE_NOT_READ_TEXT[read.kind]);
    default:
      return {
        kind: "refused",
        refusal: {
          kind: "console",
          message: INVITATION_PASTE_NOT_READ_TEXT.error,
        },
        incomplete: true,
      };
  }
}

/** The console's review of the invitation the accept page's `fragment`
 * names: the one it holds, or the encoded invitation, reviewed by the
 * CLI. */
export async function consoleAcceptPageReview(
  fragment: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ConsoleAcceptReview> {
  const reference = heldInvitationReferenceOf(fragment);
  return consoleAcceptReview(
    reference === undefined
      ? await reviewConsoleInvitationPaste(fragment, fetchImpl)
      : await readHeldConsoleInvitation(reference, fetchImpl),
  );
}
