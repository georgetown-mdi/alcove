import {
  MAX_INVITATION_FILE_BODY_BYTES,
  gateJobRoute,
  readJobRequestBody,
} from "@jobs/routeSupport";
import { invitationFileRequestOf } from "@alcove/console-job-api/invitationFile";
import { invitationReviewResponse } from "@jobs/invitationReviewResponse";
import { jobEmptyResponse } from "@jobs/gate";

import { defineJobRoute } from "../../jobRoute";

/**
 * `POST /api/jobs/invitation/file` -- the invitation in the file the operator
 * chose at the top of the working folder, read once under
 * `MAX_INVITATION_FILE_BYTES` and reviewed by `alcove accept
 * --review-only` as a paste of its text is
 * (docs/spec/SERVER_JOB_CONFIGURATION.md, Reading an invitation file). Only the
 * token, whether the text is a demo-site invitation link, and a refusal's
 * reason and the CLI's message are answered, never a link or any other text of
 * the file.
 *
 * The body is `{ "file" }`, read under
 * {@link MAX_INVITATION_FILE_BODY_BYTES}: `413` above it, `400` for any other
 * shape, a name with a leading dot or more than one segment included. A
 * `200` `JobInvitationFileResponse` otherwise, or the `500` and `503` of
 * {@link invitationReviewResponse}.
 */
export const route = defineJobRoute({
  path: "/api/jobs/invitation/file",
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
      const parsed = invitationFileRequestOf(body.value);
      if (parsed === undefined) return jobEmptyResponse(400);

      return invitationReviewResponse(
        gate.manager.reviewInvitation(
          { kind: "file", name: parsed.file },
          request.signal,
        ),
      );
    },
  },
});
