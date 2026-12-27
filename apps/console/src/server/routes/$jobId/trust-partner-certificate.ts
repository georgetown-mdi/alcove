import { gateJobRoute, validateJobIdParam } from "@jobs/routeSupport";
import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";
import { ConsoleShuttingDownError } from "@jobs/jobErrors";

import { defineJobRoute } from "../../jobRoute";

/**
 * `POST /api/jobs/:jobId/trust-partner-certificate` -- trust the partner
 * certificate a run refused as other than the pin, by writing the
 * fingerprint the run's terminal event stated into the working folder's
 * `alcove.yaml`
 * (docs/spec/SERVER_JOB_SUBPROCESS.md, "Trusting a refused partner
 * certificate").
 *
 * No request body: the fingerprint is the one this server recorded, never a
 * value the browser sends. `404` on a malformed or unknown id and on a run
 * that ended on no such refusal; `409` (empty body) while a child holds the
 * working folder's files or the run's child has not exited; `503` once the
 * console is shutting down. A completed attempt is `200 { "status" }`:
 * `trusted`, `trusted-file-changed`, `refused` with the edit's reason as
 * `detail`, `failed`, or `pin-changed`.
 */
export const route = defineJobRoute({
  path: "/api/jobs/$jobId/trust-partner-certificate",
  handlers: {
    POST: async ({ request, params }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      const jobId = validateJobIdParam(params.jobId);
      if (jobId === null) return jobEmptyResponse(404);

      let result: Awaited<
        ReturnType<typeof gate.manager.trustPresentedPartnerCertificate>
      >;
      try {
        result = await gate.manager.trustPresentedPartnerCertificate(jobId);
      } catch (error) {
        if (error instanceof ConsoleShuttingDownError)
          return jobEmptyResponse(503);
        return jobEmptyResponse(500);
      }
      if (result.kind === "unavailable") return jobEmptyResponse(404);
      if (result.kind === "busy") return jobEmptyResponse(409);
      return jobJsonResponse({
        status: result.kind,
        ...(result.kind === "refused" ? { detail: result.detail } : {}),
      });
    },
  },
});
