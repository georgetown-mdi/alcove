import {
  MAX_INVITATION_FILE_BODY_BYTES,
  gateJobRoute,
  readJobRequestBody,
} from "@jobs/routeSupport";
import { heldInvitationRequestOf } from "@alcove/console-job-api/invitationFile";
import { invitationReviewResponse } from "@jobs/invitationReviewResponse";
import { jobEmptyResponse } from "@jobs/gate";

import { defineJobRoute } from "../../jobRoute";

/**
 * `POST /api/jobs/invitation/held` -- the invitation a review on the start
 * page held: as that review answered it, or, where it was reviewed over an
 * `alcove.yaml` kept in the working folder, as a new review over the folder
 * finds it (docs/spec/SERVER_JOB_CONFIGURATION.md, An invitation the console
 * holds).
 *
 * The body is `{ "invitationReference" }`, read under
 * {@link MAX_INVITATION_FILE_BODY_BYTES}: `413` above it, `400` for any
 * other shape. A `200` `JobHeldInvitationLookupResponse` otherwise, or the
 * `500` and `503` of {@link invitationReviewResponse}.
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

      return invitationReviewResponse(
        gate.manager.heldInvitation(parsed.invitationReference, request.signal),
      );
    },
  },
});
