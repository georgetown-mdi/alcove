import { gateJobRoute } from "@jobs/routeSupport";

import { defineJobRoute } from "../../jobRoute";
import { jsonLineResponse } from "../../jsonLineResponse";

/**
 * `GET /api/jobs/config/show` -- the settings of the `alcove.yaml` in the
 * working folder, as `alcove config show --json` run there prints them,
 * answered as {@link jsonLineResponse} states. Shares `gateJobRoute` (404 when
 * the API is disabled, no-store, no CORS). The static `config` segment cannot
 * be captured as a job id: ids are validated as canonical v4 UUIDs before any
 * use, which `config` is not.
 */
export const route = defineJobRoute({
  path: "/api/jobs/config/show",
  handlers: {
    GET: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      return jsonLineResponse(
        await gate.manager.showWorkingFolderConfiguration(),
        {
          command: "alcove config show",
          refused:
            "alcove config show could not read the alcove.yaml in your working folder.",
        },
      );
    },
  },
});
