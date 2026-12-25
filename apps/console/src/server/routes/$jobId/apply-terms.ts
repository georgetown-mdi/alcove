import { gateJobRoute, validateJobIdParam } from "@jobs/routeSupport";
import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";
import { ConsoleShuttingDownError } from "@jobs/jobErrors";
import { refusalCliMessage } from "@jobs/consoleRelayRewrite";

import { defineJobRoute } from "../../jobRoute";

/** The cause link's head for the CLI's warning. */
const TERMS_APPLY_CAUSE_HEAD = "alcove terms apply";

/**
 * `POST /api/jobs/:jobId/apply-terms` -- apply the partner's changed linkage
 * terms a run of the opened configuration stopped on to the mounted
 * `alcove.yaml`, by running the CLI's `alcove terms apply` on the proposal the
 * run wrote (docs/spec/SERVER_JOB_SUBPROCESS.md, "Applying a partner's terms
 * change").
 *
 * No request body. `404` on a malformed or unknown id and on a job with no
 * proposal to apply; `409` (empty body) while an apply, a settings save, or
 * an invitation mint runs, or the run's child has not exited; `503` once the
 * console is shutting down. A completed attempt is `200 { "status" }`:
 * `applied`, `refused`, `timeout`, `error`, `configuration-changed`,
 * or `proposal-changed`. An `applied` answer has `cliWarning` where the CLI
 * warned: its labelled stderr tail, raw apart from control characters.
 */
export const route = defineJobRoute({
  path: "/api/jobs/$jobId/apply-terms",
  handlers: {
    POST: async ({ request, params }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      const jobId = validateJobIdParam(params.jobId);
      if (jobId === null) return jobEmptyResponse(404);

      let result: Awaited<ReturnType<typeof gate.manager.applyTermsProposal>>;
      try {
        result = await gate.manager.applyTermsProposal(jobId);
      } catch (error) {
        if (error instanceof ConsoleShuttingDownError)
          return jobEmptyResponse(503);
        return jobEmptyResponse(500);
      }
      if (result.kind === "unavailable") return jobEmptyResponse(404);
      if (result.kind === "busy") return jobEmptyResponse(409);
      if (result.kind !== "applied")
        return jobJsonResponse({ status: result.kind });
      const cliWarning = refusalCliMessage(
        TERMS_APPLY_CAUSE_HEAD,
        result.stderrTail,
      );
      return jobJsonResponse({
        status: result.kind,
        ...(cliWarning !== null ? { cliWarning } : {}),
      });
    },
  },
});
