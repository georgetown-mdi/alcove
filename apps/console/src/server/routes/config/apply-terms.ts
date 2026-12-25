import {
  MAX_TERMS_APPLY_BODY_BYTES,
  gateJobRoute,
  readJobRequestBody,
} from "@jobs/routeSupport";
import {
  TERMS_UPDATE_EXCHANGE_RUNNING_REASON,
  termsApplyUpdateOf,
  termsListedPreview,
} from "@alcove/console-job-api/termsUpdate";
import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";
import { ConsoleShuttingDownError } from "@jobs/jobErrors";
import { refusalCliMessage } from "@jobs/consoleRelayRewrite";

import { defineJobRoute } from "../../jobRoute";

import type { JobTermsApplyResponse } from "@alcove/console-job-api/termsUpdate";

/** The cause link's head for the CLI's reason or warning. */
const TERMS_APPLY_CAUSE_HEAD = "alcove terms apply";

/**
 * `POST /api/jobs/config/apply-terms` -- apply the text of a terms update a
 * preview listed, pasted or read from a chosen file, to the opened
 * configuration by running `alcove terms apply` on the working folder's
 * `alcove.yaml` and `.alcove.key`, the text passed to it unread, once a
 * check just before it lists what that preview listed
 * (docs/spec/SERVER_JOB_CONFIGURATION.md, Applying a pasted terms update).
 *
 * The body is `{ "update", "previewDigest" }`, read under
 * {@link MAX_TERMS_APPLY_BODY_BYTES}: `413` above it, `400` for any other
 * shape, a file name or a body without the digest included. `409`
 * (empty body) while another request is reading or writing those files,
 * `409 { "reason": "exchange-running" }` while an exchange is starting or its
 * child has not exited, `503` once the console is shutting down. A completed
 * attempt is a `200` {@link JobTermsApplyResponse}.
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
      const applyRequest = termsApplyUpdateOf(body.value);
      if (applyRequest === undefined) return jobEmptyResponse(400);

      let result: Awaited<ReturnType<typeof gate.manager.applyTermsUpdate>>;
      try {
        result = await gate.manager.applyTermsUpdate(applyRequest);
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
        case "applied": {
          const cliWarning = refusalCliMessage(
            TERMS_APPLY_CAUSE_HEAD,
            result.stderrTail,
          );
          return jobJsonResponse({
            status: "applied",
            ...(cliWarning !== null ? { cliWarning } : {}),
          } satisfies JobTermsApplyResponse);
        }
        case "configuration-changed":
        case "timeout":
          return jobJsonResponse({
            status: result.kind,
          } satisfies JobTermsApplyResponse);
        case "preview-changed":
          return jobJsonResponse({
            status: "preview-changed",
            ...termsListedPreview(
              result,
              refusalCliMessage(TERMS_APPLY_CAUSE_HEAD, result.stderrTail),
            ),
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
