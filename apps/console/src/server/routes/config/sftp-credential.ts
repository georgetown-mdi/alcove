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

/**
 * `/api/jobs/config/sftp-credential` -- a credential for the next run in
 * place of the opened sftp configuration, standing in for one of its
 * credential fields whose file the run cannot read
 * (docs/spec/SERVER_JOB_CONFIGURATION.md, Supplying a credential the run cannot
 * read).
 *
 * - `PUT` holds one, from `{ setting, server, credential }`: `setting` the
 *   field as the file spells it (`connection.server.password`), `server` the
 *   file's host, port and username as the page last knew them, refused where
 *   the file names another, and `credential` a typed `@path`, a mount locator, or a pasted
 *   value, as the SFTP authoring body's.
 *   It answers `{ supplied, warnings }`: the fields held, as the file spells
 *   them, and the credential's containment warnings. A refusal is a `400 {
 *   error }` naming the setting, never a submitted value or a path.
 * - `DELETE` drops every one held, deleting a pasted value's file
 *   (idempotent `204`).
 *
 * Nothing is written to `alcove.yaml`: the run passes the credential to the
 * CLI as its `--server-*` override.
 */
export const route = defineJobRoute({
  path: "/api/jobs/config/sftp-credential",
  handlers: {
    PUT: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;

      const body = await readJobRequestBody(
        request,
        MAX_SFTP_AUTHOR_BODY_BYTES,
      );
      if (body.kind === "too-large") return jobEmptyResponse(413);
      if (body.kind === "invalid") return jobEmptyResponse(400);

      try {
        return jobJsonResponse(gate.manager.supplyServerCredential(body.value));
      } catch (error) {
        if (error instanceof ConsoleShuttingDownError)
          return jobEmptyResponse(503);
        if (error instanceof JobApiConfigError)
          return jobJsonResponse({ error: error.message }, 400);
        return jobEmptyResponse(400);
      }
    },
    DELETE: ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      gate.manager.clearSuppliedServerCredentials();
      return jobEmptyResponse(204);
    },
  },
});
