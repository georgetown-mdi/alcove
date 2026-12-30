import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import { filedropEndpointForRendezvous } from "@console/filedropRendezvousChoice";
import { sftpEndpointForConnection } from "@console/sftpConnectionChoice";

import type { ConnectionEndpoint } from "@alcove/exchange-file/invitation";
import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";

// The console's `POST /api/jobs/invitation` answer for the browser suites,
// which stub the job API at the fetch boundary: the token `alcove invite`
// prints for the request's terms and lifetime, naming the endpoint the
// console's alcove.yaml gives it -- the coordination server the request
// names, the SFTP server a command-line run names, or else the console's
// own SFTP connection or shared folder, as the console reported them. The token
// declares kept files where the request's options keep them. A request stating
// no terms is over a kept alcove.yaml, whose terms the token takes and which
// the answer reports as kept.

/** The terms the stubbed working folder's alcove.yaml states. */
const KEPT_FILE_TERMS = getDefaultLinkageTerms(
  "Agency A",
  inferMetadata(["ssn", "first_name", "last_name", "dob"], []),
);

/** What the stubbed console reported holding: the `GET /api/jobs/sftp` and
 * `GET /api/jobs/rendezvous` bodies. */
export interface StubConsoleConnections {
  sftp?: unknown;
  rendezvous?: unknown;
}

/** The `201 { token, filesKept }` a console mint answers for the request `body`. */
export async function mintedInvitationResponse(
  body: string | undefined,
  connections: StubConsoleConnections = {},
): Promise<Response> {
  const request = JSON.parse(body ?? "{}") as {
    channel: ConnectionEndpoint["channel"];
    linkageTerms?: LinkageTerms;
    lifetimeSeconds: number;
    options?: { retainFiles?: boolean };
    signalingServer?: Omit<
      Extract<ConnectionEndpoint, { channel: "webrtc" }>,
      "channel"
    >;
  };
  const endpoint = namedEndpoint(request, connections);
  const token = await encodeInvitation({
    version: "1",
    linkageTerms: request.linkageTerms ?? KEPT_FILE_TERMS,
    sharedSecret: generateSharedSecret(),
    expires: new Date(
      Date.now() + request.lifetimeSeconds * 1000,
    ).toISOString(),
    ...(endpoint !== undefined ? { connectionEndpoint: endpoint } : {}),
    ...(endpoint !== undefined && request.options?.retainFiles === true
      ? { inviterRetainsFiles: true }
      : {}),
  });
  const filesKept = request.linkageTerms === undefined ? ["alcove.yaml"] : [];
  return new Response(JSON.stringify({ token, filesKept }), {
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
  },
  connections: StubConsoleConnections,
): ConnectionEndpoint | undefined {
  if (request.channel === "webrtc")
    return request.signalingServer !== undefined
      ? { channel: "webrtc", ...request.signalingServer }
      : undefined;
  if (request.channel === "sftp") {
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
