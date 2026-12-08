import { gateJobRoute, validateJobIdParam } from "@jobs/routeSupport";
import { jobEmptyResponse } from "@jobs/gate";
import { jobFileDownloadResponse } from "@jobs/jobFileDownload";
import { servableAgreedTermsPath } from "@jobs/runArtifacts";

import { defineJobRoute } from "../../jobRoute";

/**
 * `GET /api/jobs/:jobId/terms` -- serve the agreed-terms file the CLI wrote
 * beside the job's record: both parties' linkage terms, which
 * `alcove verify-receipt` reads from beside the record to check its
 * agreed-terms hash.
 *
 * Feature-gated, id-validated, and served from the record's own server-chosen
 * directory under that run's stamp (never derived from client input), under
 * the record route's gate and only once the file is on disk, which the status
 * body's `recordTermsAvailable` states. Served with the record pair's nosniff
 * and no-store headers: it holds the partner's terms in full.
 */
export const route = defineJobRoute({
  path: "/api/jobs/$jobId/terms",
  handlers: {
    GET: async ({ request, params }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      const jobId = validateJobIdParam(params.jobId);
      if (jobId === null) return jobEmptyResponse(404);

      const view = gate.manager.getJobView(jobId);
      if (view === null) return jobEmptyResponse(404);
      const termsPath = servableAgreedTermsPath(view);
      if (termsPath === null) return jobEmptyResponse(404);

      return jobFileDownloadResponse(termsPath, {
        contentType: "application/json; charset=utf-8",
        fileName: "alcove-record.terms.json",
      });
    },
  },
});
