import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";
import { ConsoleShuttingDownError } from "@jobs/jobErrors";
import { TERMS_UPDATE_EXCHANGE_RUNNING_REASON } from "@alcove/console-job-api/termsUpdate";
import { gateJobRoute } from "@jobs/routeSupport";
import { refusalCliMessage } from "@jobs/consoleRelayRewrite";

import { defineJobRoute } from "../../jobRoute";

import type { JobTermsUpdateResponse } from "@alcove/console-job-api/termsUpdate";

/** The cause link's head for the CLI's reason or warning. */
const TERMS_UPDATE_CAUSE_HEAD = "alcove terms update";

/**
 * `POST /api/jobs/config/terms-update` -- make a terms update from the opened
 * configuration by running `alcove terms update` on the working folder's
 * `alcove.yaml` and `.alcove.key`, and answer the update it printed and the
 * file in the working folder it saved the update to
 * (docs/spec/SERVER_JOB_CONFIGURATION.md, Making a terms update).
 *
 * No request body. `409` (empty body) while another request is reading or
 * writing those files, `409 { "reason": "exchange-running" }` while an
 * exchange is starting or its child has not exited, `503` once the console
 * is shutting down. A completed attempt is a `200`
 * {@link JobTermsUpdateResponse}.
 */
export const route = defineJobRoute({
  path: "/api/jobs/config/terms-update",
  handlers: {
    POST: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;

      let result: Awaited<ReturnType<typeof gate.manager.makeTermsUpdate>>;
      try {
        result = await gate.manager.makeTermsUpdate();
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
        case "made": {
          const cliWarning = refusalCliMessage(
            TERMS_UPDATE_CAUSE_HEAD,
            result.stderrTail,
          );
          return jobJsonResponse({
            status: "made",
            update: result.update,
            file: result.file,
            ...(cliWarning !== null ? { cliWarning } : {}),
          } satisfies JobTermsUpdateResponse);
        }
        case "refused":
          return jobJsonResponse({
            status: "refused",
            cliMessage: refusalCliMessage(
              TERMS_UPDATE_CAUSE_HEAD,
              result.stderrTail,
            ),
          } satisfies JobTermsUpdateResponse);
        case "configuration-changed":
        case "timeout":
          return jobJsonResponse({
            status: result.kind,
          } satisfies JobTermsUpdateResponse);
        case "failed":
          return jobJsonResponse({
            status: "error",
          } satisfies JobTermsUpdateResponse);
      }
    },
  },
});
