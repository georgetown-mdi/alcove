import {
  MAX_INVITATION_FILE_BODY_BYTES,
  gateJobRoute,
  readJobRequestBody,
} from "@jobs/routeSupport";
import {
  MAX_INVITATION_FILE_BYTES,
  invitationFileRequestOf,
} from "@jobContract/invitationFile";
import {
  jobEmptyResponse,
  jobJsonResponse,
  readJobApiConfig,
} from "@jobs/gate";
import { isInvitationText } from "@jobs/invitationFileText";
import { readWorkingFolderFileChoice } from "@jobs/workingFolderFileChoice";

import { defineJobRoute } from "../../jobRoute";

import type { JobInvitationFileResponse } from "@jobContract/invitationFile";

/**
 * `POST /api/jobs/invitation/file` -- the text of the invitation file the
 * operator chose at the top of the working folder, read once under
 * {@link MAX_INVITATION_FILE_BYTES}, for the start page to take as it takes
 * a pasted invitation (docs/spec/SERVER_JOB_API.md, Reading an invitation
 * file). The text is answered only where it is an invitation
 * ({@link isInvitationText}), and `not-invitation`, with no text, otherwise,
 * so a file chosen by mistake does not reach the browser.
 *
 * The body is `{ "file" }`, read under
 * {@link MAX_INVITATION_FILE_BODY_BYTES}: `413` above it, `400` for any other
 * shape, a name with a leading dot or more than one segment included. A
 * `200` {@link JobInvitationFileResponse} otherwise.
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

      const read = readWorkingFolderFileChoice(
        readJobApiConfig().dataRoot,
        parsed.file,
        MAX_INVITATION_FILE_BYTES,
      );
      let answer: JobInvitationFileResponse;
      if (read.kind !== "text") answer = { status: read.kind };
      else if (await isInvitationText(read.contents))
        answer = { status: "read", contents: read.contents };
      else answer = { status: "not-invitation" };
      return jobJsonResponse(answer);
    },
  },
});
