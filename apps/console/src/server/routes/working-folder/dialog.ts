import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";
import { gateJobRoute } from "@jobs/routeSupport";

import { defineJobRoute } from "../../jobRoute";
import { nativeWorkingFolder } from "../../nativeWorkingFolder";

/**
 * `POST /api/jobs/working-folder/dialog` -- have the operator pick a folder in
 * Windows' own dialog, and answer its path. It changes nothing: the page sends
 * the path to `PUT /api/jobs/working-folder`. The answer waits for the dialog,
 * and a client that disconnects closes it. `404` where the native launcher did
 * not start this console.
 */
export const route = defineJobRoute({
  path: "/api/jobs/working-folder/dialog",
  handlers: {
    POST: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      const workingFolder = nativeWorkingFolder();
      return workingFolder === undefined
        ? jobEmptyResponse(404)
        : jobJsonResponse(await workingFolder.choose(request.signal));
    },
  },
});
