import {
  MAX_VERIFY_BODY_BYTES,
  gateJobRoute,
  readJobRequestBody,
} from "@jobs/routeSupport";
import {
  VERIFY_FILE_NOT_IN_FOLDER_REASON,
  jobVerifyRequestSchema,
} from "@alcove/console-job-api/verifyReceipt";
import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";
import { ConsoleShuttingDownError } from "@jobs/jobErrors";
import { refusalCliMessage } from "@jobs/consoleRelayRewrite";

import { defineJobRoute } from "../jobRoute";

import type {
  JobVerifyResponse,
  VerifyFileNotInFolderBody,
} from "@alcove/console-job-api/verifyReceipt";

const VERIFY_CAUSE_HEAD = "alcove receipt verify";

/**
 * `POST /api/jobs/verify` -- run `alcove receipt verify` over files in the
 * working folder, and an input in the input folder, and answer its verdict
 * and report, or the CLI's message when it gave none
 * (docs/spec/SERVER_JOB_API.md, Verifying an exchange record). `400`
 * `{ "reason": "file-not-in-folder", "field" }` for a path naming no regular
 * file inside the working folder, or an input the input listing does not
 * offer; `200`
 * `{ "status": "folder-unreadable" }` when the working folder does not
 * resolve; `409` (empty body) while another
 * check runs; `503` once the console is shutting down. A client disconnect
 * stops the child, so the next check is not refused.
 */
export const route = defineJobRoute({
  path: "/api/jobs/verify",
  handlers: {
    POST: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;

      const body = await readJobRequestBody(request, MAX_VERIFY_BODY_BYTES);
      if (body.kind === "too-large") return jobEmptyResponse(413);
      if (body.kind === "invalid") return jobEmptyResponse(400);
      const parsed = jobVerifyRequestSchema.safeParse(body.value);
      if (!parsed.success) return jobEmptyResponse(400);

      let result: Awaited<ReturnType<typeof gate.manager.verifyReceipt>>;
      try {
        result = await gate.manager.verifyReceipt(parsed.data, request.signal);
      } catch (error) {
        if (error instanceof ConsoleShuttingDownError)
          return jobEmptyResponse(503);
        return jobEmptyResponse(500);
      }
      switch (result.kind) {
        case "busy":
          return jobEmptyResponse(409);
        case "file-not-in-folder":
          return jobJsonResponse(
            {
              reason: VERIFY_FILE_NOT_IN_FOLDER_REASON,
              field: result.field,
            } satisfies VerifyFileNotInFolderBody,
            400,
          );
        case "failed":
        case "folder-unreadable":
          return jobJsonResponse({
            status: result.kind,
          } satisfies JobVerifyResponse);
        case "refused":
          return jobJsonResponse({
            status: "refused",
            cliMessage: refusalCliMessage(VERIFY_CAUSE_HEAD, result.stderrTail),
          } satisfies JobVerifyResponse);
        case "verdict":
          return jobJsonResponse({
            status: "verdict",
            verdict: result.verdict,
            report: result.report,
            cliMessage: refusalCliMessage(VERIFY_CAUSE_HEAD, result.stderrTail),
          } satisfies JobVerifyResponse);
      }
    },
  },
});
