import { gateJobRoute } from "@jobs/routeSupport";
import { jobJsonResponse } from "@jobs/gate";
import { otherSettings } from "@jobs/otherSettings";

import { defineJobRoute } from "../../jobRoute";

import type { OtherSettingsResponse } from "@alcove/console-job-api/otherSettings";

/**
 * `GET /api/jobs/config/settings` -- the settings of an `alcove.yaml` the page
 * has no card for, with what each takes and what it is for
 * ({@link otherSettings}). It reads no file of the operator's. Shares
 * `gateJobRoute` (404 when the API is disabled, no-store, no CORS). The static
 * `config` segment cannot be captured as a job id: ids are validated as
 * canonical v4 UUIDs before any use, which `config` is not.
 */
export const route = defineJobRoute({
  path: "/api/jobs/config/settings",
  handlers: {
    GET: ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      const body: OtherSettingsResponse = { settings: [...otherSettings()] };
      return jobJsonResponse(body);
    },
  },
});
