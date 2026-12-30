/**
 * The invitation `alcove accept --review-only` states, as the console's
 * review routes forward it, for the web app's tests, and stand-ins for those
 * routes for a page test with no CLI.
 */

import {
  decodeInvitation,
  isInvitationExpired,
} from "@alcove/exchange-file/invitation";

import type { InvitationToken } from "@alcove/exchange-file/invitation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { JobHeldInvitationResponse } from "@alcove/console-job-api/invitationFile";
import type { ReviewedInvitation } from "@alcove/cli-contract";

const reviewedTerms = {
  identity: "County Health Department",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: false, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [
    { name: "first_name", type: "first_name" },
    { name: "last_name", type: "last_name" },
  ],
  linkageKeys: [
    {
      name: "first name + last name",
      elements: [{ field: "first_name" }, { field: "last_name" }],
    },
  ],
} satisfies LinkageTerms;

const reviewedEndpoint = {
  channel: "webrtc",
  host: "peers.partner.test",
  port: 443,
  path: "/peerjs",
} as const;

/** A reviewed WebRTC invitation, as the review line's `invitation` holds it. */
export const REVIEWED_INVITATION: ReviewedInvitation = {
  expires: "2099-01-01T00:00:00.000Z",
  connectionEndpoint: reviewedEndpoint,
  linkageTerms: reviewedTerms,
};

/** The terms the accept page reads from {@link REVIEWED_INVITATION}. */
export const REVIEWED_TERMS: ReviewedInvitation = {
  expires: "2099-01-01T00:00:00.000Z",
  connectionEndpoint: reviewedEndpoint,
  linkageTerms: reviewedTerms,
};

/**
 * What the review line states of `token`: each member it copies, as the
 * token holds it, the secret, version, `about` and a relay's exchange id
 * left out.
 */
export function reviewOfToken(token: InvitationToken): ReviewedInvitation {
  const { version: _version, ...linkageTerms } = token.linkageTerms;
  const endpoint = token.connectionEndpoint;
  let connectionEndpoint: ReviewedInvitation["connectionEndpoint"];
  if (endpoint?.channel === "webrtc" && endpoint.relay !== undefined) {
    const { websocketExchangeId: _exchangeId, ...relay } = endpoint.relay;
    connectionEndpoint = { ...endpoint, relay };
  } else connectionEndpoint = endpoint;
  return {
    // The terms type a transform param as unknown; a decoded token holds JSON.
    linkageTerms: linkageTerms as ReviewedInvitation["linkageTerms"],
    ...(token.expires !== undefined ? { expires: token.expires } : {}),
    ...(token.inviterRetainsFiles !== undefined
      ? { inviterRetainsFiles: token.inviterRetainsFiles }
      : {}),
    ...(token.inviterSigningFingerprint !== undefined
      ? { inviterSigningFingerprint: token.inviterSigningFingerprint }
      : {}),
    ...(connectionEndpoint !== undefined ? { connectionEndpoint } : {}),
  };
}

/** The URL the console's start and accept pages post an invitation to for
 * review. */
export const INVITATION_PASTE_URL = "/api/jobs/invitation/paste";

/** The URL the console's accept page asks for the invitation a review
 * held. */
export const INVITATION_HELD_URL = "/api/jobs/invitation/held";

/** What {@link heldInvitationAnswer} has held, by reference. */
const heldAnswers = new Map<string, JobHeldInvitationResponse>();

/** The console's `read` answer for `token`, its CLI's review of it, held
 * under a new reference that {@link invitationReviewAnswer} answers again on
 * the held route. */
export function heldInvitationAnswer(
  token: InvitationToken,
  demoSiteLink = false,
): JobHeldInvitationResponse {
  const answer: JobHeldInvitationResponse = {
    status: "read",
    invitationReference: globalThis.crypto.randomUUID(),
    demoSiteLink,
    review: reviewOfToken(token),
  };
  heldAnswers.set(answer.invitationReference, answer);
  return answer;
}

function jsonAnswer(answer: unknown): Response {
  return new Response(JSON.stringify(answer), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

/** `body`'s string member `name`, or undefined. */
function memberOf(body: unknown, name: string): string | undefined {
  try {
    const value =
      typeof body === "string"
        ? (JSON.parse(body) as Record<string, unknown>)[name]
        : undefined;
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A stand-in for the console's answer to `url`, `POST
 * /api/jobs/invitation/paste` or `POST /api/jobs/invitation/held`, with
 * `body`, for a page test with no CLI. A pasted bare invitation that decodes
 * and has not expired is reviewed and held ({@link heldInvitationAnswer}), an
 * expired one refused with the CLI's message, and any other text answered as
 * a damaged code; a held reference is answered as its review was, or
 * `not-held`.
 */
export async function invitationReviewAnswer(
  url: string,
  body: unknown,
): Promise<Response> {
  if (url === INVITATION_HELD_URL) {
    const reference = memberOf(body, "invitationReference");
    if (reference === undefined) return new Response(null, { status: 400 });
    return jsonAnswer(heldAnswers.get(reference) ?? { status: "not-held" });
  }
  const invitation = memberOf(body, "invitation");
  if (invitation === undefined) return new Response(null, { status: 400 });
  let token: InvitationToken;
  try {
    token = await decodeInvitation(invitation.trim());
  } catch {
    return jsonAnswer({ status: "damaged-code" });
  }
  if (isInvitationExpired(token.expires, new Date()))
    return jsonAnswer({
      status: "refused",
      reason: "expired",
      cliMessage: "invalid invitation: this invitation has expired",
    });
  return jsonAnswer(heldInvitationAnswer(token));
}

/** Whether `url` is a route {@link invitationReviewAnswer} stands in for. */
export function isInvitationReviewUrl(url: string): boolean {
  return url === INVITATION_PASTE_URL || url === INVITATION_HELD_URL;
}
