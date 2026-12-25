import {
  MAX_WORKING_FOLDER_BODY_BYTES,
  gateJobRoute,
  readJobRequestBody,
} from "@jobs/routeSupport";
import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";
import { workingFolderChangeRequestSchema } from "@alcove/console-job-api/workingFolder";

import type { WorkingFolderAnswer } from "@alcove/console-job-api/workingFolder";

import { defineJobRoute } from "../../jobRoute";
import { nativeWorkingFolder } from "../../nativeWorkingFolder";

/**
 * `GET /api/jobs/working-folder` -- the folder a console of the native Windows
 * install works in, and the one it could not find at its start.
 * `PUT` -- move the console to the folder `{ folder }` names. Contract:
 * docs/spec/SERVER_JOB_API.md, "Changing the working folder". Where the native
 * launcher did not start this console, `GET` answers an empty object, since
 * the start page asks on every load, and `PUT` answers `404`.
 */
export const route = defineJobRoute({
  path: "/api/jobs/working-folder",
  handlers: {
    GET: ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      const answer: WorkingFolderAnswer = nativeWorkingFolder()?.report() ?? {};
      return jobJsonResponse(answer);
    },
    PUT: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      const workingFolder = nativeWorkingFolder();
      if (workingFolder === undefined) return jobEmptyResponse(404);

      const body = await readJobRequestBody(
        request,
        MAX_WORKING_FOLDER_BODY_BYTES,
      );
      if (body.kind === "too-large") return jobEmptyResponse(413);
      if (body.kind === "invalid") return jobEmptyResponse(400);
      const parsed = workingFolderChangeRequestSchema.safeParse(body.value);
      if (!parsed.success) return jobEmptyResponse(400);
      return jobJsonResponse(await workingFolder.change(parsed.data.folder));
    },
  },
});
