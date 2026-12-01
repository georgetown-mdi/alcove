import { encodeInvitation, generateSharedSecret } from "@alcove/core";

import type { ConnectionEndpoint, LinkageTerms } from "@alcove/core";

// The console's `POST /api/jobs/invitation` answer for the browser suites,
// which stub the job API at the fetch boundary: the token `alcove invite`
// prints for the request's terms, lifetime and coordination server.

/** The `201 { token }` a console mint answers for the request `body`. */
export async function mintedInvitationResponse(
  body: string | undefined,
): Promise<Response> {
  const request = JSON.parse(body ?? "{}") as {
    linkageTerms: LinkageTerms;
    lifetimeSeconds: number;
    signalingServer: Omit<
      Extract<ConnectionEndpoint, { channel: "webrtc" }>,
      "channel"
    >;
  };
  const token = await encodeInvitation({
    version: "1",
    linkageTerms: request.linkageTerms,
    sharedSecret: generateSharedSecret(),
    expires: new Date(
      Date.now() + request.lifetimeSeconds * 1000,
    ).toISOString(),
    connectionEndpoint: { channel: "webrtc", ...request.signalingServer },
  });
  return new Response(JSON.stringify({ token }), {
    status: 201,
    headers: { "Content-Type": "application/json" },
  });
}
