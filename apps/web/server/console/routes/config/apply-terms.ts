import { ConsoleShuttingDownError, refusalCliMessage } from "@jobs/jobManager";
import {
  MAX_TERMS_APPLY_BODY_BYTES,
  gateJobRoute,
  readJobRequestBody,
} from "@jobs/routeSupport";
import {
  TERMS_UPDATE_EXCHANGE_RUNNING_REASON,
  termsUpdateSourceOf,
} from "@jobContract/termsUpdate";
import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";

import { defineJobRoute } from "../../jobRoute";

import type { JobTermsApplyResponse } from "@jobContract/termsUpdate";

/** The cause link's head for the CLI's reason. */
const TERMS_APPLY_CAUSE_HEAD = "alcove apply";

/**
 * `POST /api/jobs/config/apply-terms` -- apply a terms update the operator
 * pasted or chose in the working folder to the opened configuration by
 * running `alcove apply` on the working folder's `alcove.yaml` and
 * `.alcove.key`, the update passed to it unread (docs/spec/SERVER_JOB_API.md,
 * Applying a pasted terms update).
 *
 * The body is `{ "update" }` or `{ "updateFile" }`, read under
 * {@link MAX_TERMS_APPLY_BODY_BYTES}: `413` above it, `400` for any other
 * shape, a file name with a leading dot or more than one segment included.
 * `409` (empty body) while another request is reading or writing those
 * files, `409 { "reason": "exchange-running" }` while an exchange is
 * starting or its child has not exited, `503` once the console is shutting
 * down. A completed attempt is a `200` {@link JobTermsApplyResponse}.
 */
export const route = defineJobRoute({
  path: "/api/jobs/config/apply-terms",
  handlers: {
    POST: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;

      const body = await readJobRequestBody(
        request,
        MAX_TERMS_APPLY_BODY_BYTES,
      );
      if (body.kind === "too-large") return jobEmptyResponse(413);
      if (body.kind === "invalid") return jobEmptyResponse(400);
      const source = termsUpdateSourceOf(body.value);
      if (source === undefined) return jobEmptyResponse(400);

      let result: Awaited<ReturnType<typeof gate.manager.applyTermsUpdate>>;
      try {
        result = await gate.manager.applyTermsUpdate(source);
      } catch (error) {
        if (error instanceof ConsoleShuttingDownError)
          return jobEmptyResponse(503);
        return jobEmptyResponse(500);
      }
      switch (result.kind) {
        case "busy":
          return jobEmptyResponse(409);
        case "exchange-running":
          return jobJsonResponse(
            { reason: TERMS_UPDATE_EXCHANGE_RUNNING_REASON },
            409,
          );
        case "applied":
        case "file-unavailable":
        case "file-too-large":
        case "configuration-changed":
        case "timeout":
          return jobJsonResponse({
            status: result.kind,
          } satisfies JobTermsApplyResponse);
        case "refused":
          return jobJsonResponse({
            status: "refused",
            cliMessage: refusalCliMessage(
              TERMS_APPLY_CAUSE_HEAD,
              result.stderrTail,
            ),
          } satisfies JobTermsApplyResponse);
        case "failed":
          return jobJsonResponse({
            status: "error",
          } satisfies JobTermsApplyResponse);
      }
    },
  },
});
