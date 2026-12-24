import {
  MAX_INVITATION_FILE_BODY_BYTES,
  gateJobRoute,
  readJobRequestBody,
} from "@jobs/routeSupport";
import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";
import { heldInvitationRequestOf } from "@alcove/console-job-api/invitationFile";

import { defineJobRoute } from "../../jobRoute";

import type { JobHeldInvitationLookupResponse } from "@alcove/console-job-api/invitationFile";

/**
 * `POST /api/jobs/invitation/held` -- the invitation a review on the start
 * page held, as that review answered it, so the accept page shows it
 * without the CLI reviewing it again (docs/spec/SERVER_JOB_CONFIGURATION.md, An
 * invitation the console holds).
 *
 * The body is `{ "invitationReference" }`, read under
 * {@link MAX_INVITATION_FILE_BODY_BYTES}: `413` above it, `400` for any
 * other shape.
 */
export const route = defineJobRoute({
  path: "/api/jobs/invitation/held",
  handlers: {
    POST: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;

      const body = await readJobRequestBody(
        request,
        MAX_INVITATION_FILE_BODY_BYTES,
      );
      if (body.kind === "too-large") return jobEmptyResponse(413);
      if (body.kind === "invalid") return jobEmptyResponse(400);
      const parsed = heldInvitationRequestOf(body.value);
      if (parsed === undefined) return jobEmptyResponse(400);

      return jobJsonResponse(
        gate.manager.heldInvitation(
          parsed.invitationReference,
        ) satisfies JobHeldInvitationLookupResponse,
      );
    },
  },
});
