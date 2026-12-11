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
import { invitationInFileText } from "@jobs/invitationFileText";
import { readWorkingFolderFileChoice } from "@jobs/workingFolderFileChoice";

import { defineJobRoute } from "../../jobRoute";

import type { JobInvitationFileResponse } from "@jobContract/invitationFile";

/**
 * `POST /api/jobs/invitation/file` -- the invitation in the file the operator
 * chose at the top of the working folder, read once under
 * {@link MAX_INVITATION_FILE_BYTES} and read as the start page reads a paste
 * of its text (docs/spec/SERVER_JOB_API.md, Reading an invitation file). Only
 * the token, and whether the text is a demo-site invitation link, are
 * answered ({@link invitationInFileText}), never a link or any other text of
 * the file, and `not-invitation`, with no text, where the file holds none, so
 * a file chosen by mistake, or the rest of a file holding an invitation, does
 * not reach the browser.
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
      if (read.kind !== "text")
        return jobJsonResponse({
          status: read.kind,
        } satisfies JobInvitationFileResponse);
      const invitation = await invitationInFileText(read.contents);
      return jobJsonResponse(
        (invitation === undefined
          ? { status: "not-invitation" }
          : {
              status: "read",
              token: invitation.token,
              demoSiteLink: invitation.demoSiteLink,
            }) satisfies JobInvitationFileResponse,
      );
    },
  },
});
