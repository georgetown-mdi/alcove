import {
  JobApiConfigError,
  jobEmptyResponse,
  jobJsonResponse,
} from "@jobs/gate";
import {
  MAX_SFTP_AUTHOR_BODY_BYTES,
  gateJobRoute,
  readJobRequestBody,
} from "@jobs/routeSupport";
import { ConsoleShuttingDownError } from "@jobs/jobErrors";

import { defineJobRoute } from "../../jobRoute";

import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";

/**
 * `/api/jobs/sftp/` -- the SFTP connection an sftp job runs against. Shares
 * `gateJobRoute` (404 when the API is disabled, no-store, no CORS), the same
 * shape family as `/api/jobs/rendezvous`. The host-key probe lives at the sibling
 * `/api/jobs/sftp/probe`.
 *
 * - `GET` reports the in-app authored connection as the manager's explicitly
 *   mapped, credential-free projection: `{ configured: false }` or
 *   `{ configured: true, host, port?, username?, hostKeyFingerprint, path?,
 *   inboundPath?, outboundPath?, credentialWarnings, zeroSetupRefusal? }` --
 *   the remote directory in whichever single form the connection holds, the
 *   split `inboundPath`/`outboundPath` pair being mutually exclusive with
 *   `path`; no credential or credential reference; `credentialWarnings` names
 *   any credential field that resolves inside the data root or rendezvous
 *   mount (field and directory only); `zeroSetupRefusal` is the token a
 *   zero-setup create would refuse the connection with. Either form adds
 *   `pastedCredentialEndsWithContainer: true` where a pasted credential's file
 *   goes with the container. The console web build
 *   gates the run-SFTP-here behavior, authors an invitation endpoint from
 *   the host, port and folders, and fills in the form that edits the
 *   connection.
 * - `PUT` authors the connection from a file-reference credential body. A
 *   validation failure is a `400` naming a field path, never a value.
 * - `DELETE` forgets the authored connection (idempotent `204`).
 *
 * The static `sftp` segment is not reachable as a `$jobId` parameter: job ids are
 * validated as v4 UUIDs before any use, and `sftp` is not one. `POST` stays
 * closed on `/api/jobs` -- all authored connection material flows through this
 * endpoint, so the job-create intent gains no connection field.
 */
export const route = defineJobRoute({
  path: "/api/jobs/sftp",
  handlers: {
    GET: ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      const connection = gate.manager.sftpProjection();
      return jobJsonResponse({
        ...(connection === null
          ? { configured: false }
          : { configured: true, ...connection }),
        ...(gate.manager.pastedCredentialPlace() === "container"
          ? { pastedCredentialEndsWithContainer: true }
          : {}),
      });
    },
    PUT: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;

      const body = await readJobRequestBody(
        request,
        MAX_SFTP_AUTHOR_BODY_BYTES,
      );
      if (body.kind === "too-large") return jobEmptyResponse(413);
      if (body.kind === "invalid") return jobEmptyResponse(400);

      let connection: SftpConnectionProjection;
      try {
        connection = gate.manager.authorSftpServer(body.value);
      } catch (error) {
        if (error instanceof ConsoleShuttingDownError)
          return jobEmptyResponse(503);
        // A validation failure names a field path only (never a submitted
        // value), so showing the message helps the operator fix the input
        // without leaking a credential reference or secret.
        if (error instanceof JobApiConfigError)
          return jobJsonResponse({ error: error.message }, 400);
        return jobEmptyResponse(400);
      }
      return jobJsonResponse({
        configured: true,
        ...connection,
      });
    },
    DELETE: ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      gate.manager.clearAuthoredSftpServer();
      return jobEmptyResponse(204);
    },
  },
});
