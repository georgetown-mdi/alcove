import { gateJobRoute, validateJobIdParam } from "@jobs/routeSupport";
import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";
import { withSameMachineLines } from "@jobs/sameMachineCommand";

import { defineJobRoute } from "../../jobRoute";

/**
 * `GET /api/jobs/:jobId/handoff` -- the recurring-run hand-off for a job: the
 * portable, secret-free material an operator needs to graduate a prototyped
 * console exchange to a scheduled `alcove` command-line run.
 *
 * Feature-gated and id-validated exactly like the other job routes (404 when the
 * API is off; loopback-only; no-store; no CORS). A malformed, unknown, deleted, or
 * restart-forgotten id is a clean 404, indistinguishable from an unknown route.
 *
 * The response is the manager's {@link JobHandoff}, composed at job creation and
 * held on the record. It holds NO shared secret, NO key-file body, NO inline
 * credential value, and NO container-internal path: the credential `@path` (sftp)
 * and the filedrop rendezvous directory are shown as fixed placeholders, while
 * the portable host/port/username, host-key fingerprint, and linkage terms are
 * the values the run used. A working-folder hand-off adds the commands that
 * run it on this machine ({@link withSameMachineLines}), the one place the
 * console's mount paths and the host paths and volumes its launcher passed
 * are sent.
 */
export const route = defineJobRoute({
  path: "/api/jobs/$jobId/handoff",
  handlers: {
    GET: ({ request, params }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      const jobId = validateJobIdParam(params.jobId);
      if (jobId === null) return jobEmptyResponse(404);

      const handoff = gate.manager.getJobHandoff(jobId);
      if (handoff === null) return jobEmptyResponse(404);

      return jobJsonResponse(
        withSameMachineLines(
          handoff,
          gate.manager.getJobHandoffCredentialFiles(jobId),
        ),
      );
    },
  },
});
