import { encodeInvitation, generateSharedSecret } from "@alcove/core";

import { filedropEndpointForRendezvous } from "@console/filedropRendezvousChoice";
import { sftpEndpointForConnection } from "@console/sftpConnectionChoice";

import type { ConnectionEndpoint, LinkageTerms } from "@alcove/core";
import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";
import type { SftpConnectionProjection } from "@jobContract/sftpConnection";

// The console's `POST /api/jobs/invitation` answer for the browser suites,
// which stub the job API at the fetch boundary: the token `alcove invite`
// prints for the request's terms and lifetime, naming the endpoint the
// console's alcove.yaml gives it -- the coordination server the request
// names, the SFTP server a command-line run names, or else the console's
// own SFTP connection or shared folder, as the console reported them.

/** What the stubbed console reported holding: the `GET /api/jobs/sftp` and
 * `GET /api/jobs/rendezvous` bodies. */
export interface StubConsoleConnections {
  sftp?: unknown;
  rendezvous?: unknown;
}

/** The `201 { token }` a console mint answers for the request `body`. */
export async function mintedInvitationResponse(
  body: string | undefined,
  connections: StubConsoleConnections = {},
): Promise<Response> {
  const request = JSON.parse(body ?? "{}") as {
    channel: ConnectionEndpoint["channel"];
    linkageTerms: LinkageTerms;
    lifetimeSeconds: number;
    signalingServer?: Omit<
      Extract<ConnectionEndpoint, { channel: "webrtc" }>,
      "channel"
    >;
    commandLineServer?: { host: string; path?: string };
  };
  const endpoint = namedEndpoint(request, connections);
  const token = await encodeInvitation({
    version: "1",
    linkageTerms: request.linkageTerms,
    sharedSecret: generateSharedSecret(),
    expires: new Date(
      Date.now() + request.lifetimeSeconds * 1000,
    ).toISOString(),
    ...(endpoint !== undefined ? { connectionEndpoint: endpoint } : {}),
  });
  return new Response(JSON.stringify({ token }), {
    status: 201,
    headers: { "Content-Type": "application/json" },
  });
}

function namedEndpoint(
  request: {
    channel: ConnectionEndpoint["channel"];
    signalingServer?: Omit<
      Extract<ConnectionEndpoint, { channel: "webrtc" }>,
      "channel"
    >;
    commandLineServer?: { host: string; path?: string };
  },
  connections: StubConsoleConnections,
): ConnectionEndpoint | undefined {
  if (request.channel === "webrtc")
    return request.signalingServer !== undefined
      ? { channel: "webrtc", ...request.signalingServer }
      : undefined;
  if (request.channel === "sftp") {
    if (request.commandLineServer !== undefined)
      return { channel: "sftp", ...request.commandLineServer };
    const sftp = connections.sftp as
      (SftpConnectionProjection & { configured?: boolean }) | undefined;
    return sftp?.configured === true
      ? sftpEndpointForConnection(sftp)
      : undefined;
  }
  return filedropEndpointForRendezvous(
    connections.rendezvous as JobRendezvousConfig | undefined,
  );
}
