/**
 * The invitation `alcove accept --review-only` states, as the console's
 * review routes forward it, for the web app's tests. Every string here is
 * printable ASCII with no backslash, which the CLI's escaping leaves as it
 * is, so a review of a token holding them states each one unchanged.
 */

import { decodeInvitation, isInvitationExpired } from "@alcove/core";

import type { InvitationToken, LinkageTerms } from "@alcove/core";
import type { ReviewedInvitation } from "@alcove/cli-contract";

import type { AcceptedInvitationTerms } from "@psi/acceptInvitation";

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
export const REVIEWED_TERMS: AcceptedInvitationTerms = {
  expires: "2099-01-01T00:00:00.000Z",
  connectionEndpoint: reviewedEndpoint,
  linkageTerms: reviewedTerms,
};

/**
 * What the review line states of `token`, for a test whose strings the CLI
 * leaves unchanged: each member it copies, the secret, version, `about` and
 * a relay's exchange id left out.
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
    linkageTerms,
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

/** The URL the console's accept page posts its invitation to for review. */
export const INVITATION_PASTE_URL = "/api/jobs/invitation/paste";

/**
 * A stand-in for the console's answer to `POST /api/jobs/invitation/paste`
 * with `body`, for a page test with no CLI: a bare invitation that decodes
 * and has not expired is reviewed ({@link reviewOfToken}), an expired one
 * refused with the CLI's message, and any other text answered as a damaged
 * code.
 */
export async function invitationPasteAnswer(body: unknown): Promise<Response> {
  const json = (answer: unknown) =>
    new Response(JSON.stringify(answer), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  let invitation: unknown;
  try {
    invitation =
      typeof body === "string"
        ? (JSON.parse(body) as { invitation?: unknown }).invitation
        : undefined;
  } catch {
    invitation = undefined;
  }
  if (typeof invitation !== "string")
    return new Response(null, { status: 400 });
  const encoded = invitation.trim();
  let token: InvitationToken;
  try {
    token = await decodeInvitation(encoded);
  } catch {
    return json({ status: "damaged-code" });
  }
  if (isInvitationExpired(token.expires, new Date()))
    return json({
      status: "refused",
      reason: "expired",
      cliMessage: "invalid invitation: this invitation has expired",
    });
  return json({
    status: "read",
    token: encoded,
    demoSiteLink: false,
    review: reviewOfToken(token),
  });
}
