import {
  MAX_TERMS_APPLY_BODY_BYTES,
  gateJobRoute,
  readJobRequestBody,
} from "@jobs/routeSupport";
import {
  TERMS_UPDATE_EXCHANGE_RUNNING_REASON,
  termsListedPreview,
  termsUpdateSourceOf,
} from "@alcove/console-job-api/termsUpdate";
import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";
import { ConsoleShuttingDownError } from "@jobs/jobErrors";
import { refusalCliMessage } from "@jobs/consoleRelayRewrite";

import { defineJobRoute } from "../../jobRoute";

import type { JobTermsPreviewResponse } from "@alcove/console-job-api/termsUpdate";

/** The cause link's head for the CLI's reason or warning. */
const TERMS_PREVIEW_CAUSE_HEAD = "alcove terms apply";

/**
 * `POST /api/jobs/config/preview-terms` -- what a terms update the operator
 * pasted or chose would change in the opened configuration, from `alcove
 * apply --dry-run` on the working folder's `alcove.yaml` and `.alcove.key`,
 * the text passed to it unread and nothing written
 * (docs/spec/SERVER_JOB_CONFIGURATION.md, Previewing a pasted terms update).
 *
 * The body is `{ "update" }` or `{ "updateFile" }`, read under
 * {@link MAX_TERMS_APPLY_BODY_BYTES}: `413` above it, `400` for any other
 * shape, a file name with a leading dot or more than one segment included.
 * A chosen file's text is read once, and that text is checked as a paste
 * is. The `409`s and the `503` are `POST /api/jobs/config/apply-terms`'s. A
 * completed attempt is a `200` {@link JobTermsPreviewResponse}, a listed
 * preview stating the text it checked and the digest an apply sends.
 */
export const route = defineJobRoute({
  path: "/api/jobs/config/preview-terms",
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

      let result: Awaited<ReturnType<typeof gate.manager.previewTermsUpdate>>;
      try {
        result = await gate.manager.previewTermsUpdate(source, request.signal);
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
        case "preview":
          return jobJsonResponse({
            status: "preview",
            ...termsListedPreview(
              result,
              refusalCliMessage(TERMS_PREVIEW_CAUSE_HEAD, result.stderrTail),
            ),
          } satisfies JobTermsPreviewResponse);
        case "file-unavailable":
        case "file-unreadable":
        case "file-too-large":
        case "configuration-changed":
        case "timeout":
          return jobJsonResponse({
            status: result.kind,
          } satisfies JobTermsPreviewResponse);
        case "refused":
          return jobJsonResponse({
            status: "refused",
            cliMessage: refusalCliMessage(
              TERMS_PREVIEW_CAUSE_HEAD,
              result.stderrTail,
            ),
          } satisfies JobTermsPreviewResponse);
        case "failed":
          return jobJsonResponse({
            status: "error",
          } satisfies JobTermsPreviewResponse);
      }
    },
  },
});
