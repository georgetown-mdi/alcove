import {
  MAX_INVITATION_PASTE_BODY_BYTES,
  gateJobRoute,
  readJobRequestBody,
} from "@jobs/routeSupport";
import { invitationPasteRequestOf } from "@alcove/console-job-api/invitationFile";
import { invitationReviewResponse } from "@jobs/invitationReviewResponse";
import { jobEmptyResponse } from "@jobs/gate";

import { defineJobRoute } from "../../jobRoute";

/**
 * `POST /api/jobs/invitation/paste` -- the invitation in the text the
 * operator pasted on the start page, reviewed by `alcove accept
 * --review-only` (docs/spec/SERVER_JOB_CONFIGURATION.md, Reviewing a pasted
 * invitation). It answers as `POST /api/jobs/invitation/file` does for a
 * file's text.
 *
 * The body is `{ "invitation" }`, read under
 * {@link MAX_INVITATION_PASTE_BODY_BYTES}: `413` above it, `400` for any
 * other shape.
 */
export const route = defineJobRoute({
  path: "/api/jobs/invitation/paste",
  handlers: {
    POST: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;

      const body = await readJobRequestBody(
        request,
        MAX_INVITATION_PASTE_BODY_BYTES,
      );
      if (body.kind === "too-large") return jobEmptyResponse(413);
      if (body.kind === "invalid") return jobEmptyResponse(400);
      const parsed = invitationPasteRequestOf(body.value);
      if (parsed === undefined) return jobEmptyResponse(400);

      return invitationReviewResponse(
        gate.manager.reviewInvitation(
          { kind: "pasted", invitation: parsed.invitation },
          request.signal,
        ),
      );
    },
  },
});
