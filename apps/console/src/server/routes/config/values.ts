import { ConfigurationLoadRefusedError } from "@jobs/configLoad";
import { gateJobRoute } from "@jobs/routeSupport";
import { jobJsonResponse } from "@jobs/gate";

import { defineJobRoute } from "../../jobRoute";

import type { WorkingFolderSettingsResponse } from "@alcove/console-job-api/workingFolderSettings";

/**
 * `GET /api/jobs/config/values` -- each setting of the `alcove.yaml` in the
 * working folder, with its value, where the value comes from and its problems,
 * as `alcove config show` lists them. A credential is present or absent, never
 * its value. `{ present: false }` where the name holds nothing, and a file that
 * cannot be read is a `400 { error, detail }`. Each answer's `filesKept` names
 * the exchange files in the folder. Shares `gateJobRoute` (404 when
 * the API is disabled, no-store, no CORS). The static `config` segment cannot
 * be captured as a job id: ids are validated as canonical v4 UUIDs before any
 * use, which `config` is not.
 */
export const route = defineJobRoute({
  path: "/api/jobs/config/values",
  handlers: {
    GET: ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      const filesKept = gate.manager.workingFolderFilesKept();
      let body: WorkingFolderSettingsResponse;
      try {
        const settings = gate.manager.workingFolderSettings();
        body =
          settings === undefined
            ? { present: false, filesKept }
            : { present: true, settings, filesKept };
      } catch (error) {
        if (error instanceof ConfigurationLoadRefusedError)
          return jobJsonResponse(
            {
              error:
                "The console could not read the alcove.yaml in your working folder.",
              detail: error.message,
              filesKept,
            },
            400,
          );
        throw error;
      }
      return jobJsonResponse(body);
    },
  },
});
