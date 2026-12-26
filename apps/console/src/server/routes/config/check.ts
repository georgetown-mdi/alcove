import { gateJobRoute } from "@jobs/routeSupport";

import { defineJobRoute } from "../../jobRoute";
import { jsonLineResponse } from "../../jsonLineResponse";

/**
 * `GET /api/jobs/config/check` -- what `alcove check --json` run in the
 * working folder finds in its `alcove.yaml`, answered as
 * {@link jsonLineResponse} states. Shares `gateJobRoute` (404 when the API is
 * disabled, no-store, no CORS). A request the browser gives up stops the
 * child.
 */
export const route = defineJobRoute({
  path: "/api/jobs/config/check",
  handlers: {
    GET: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      return jsonLineResponse(
        await gate.manager.checkWorkingFolderConfiguration(request.signal),
        {
          command: "alcove check",
          refused:
            "alcove check could not check the alcove.yaml in your working folder.",
        },
      );
    },
  },
});
