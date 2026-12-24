/**
 * The answer `POST /api/jobs/invitation/file` and
 * `POST /api/jobs/invitation/paste` give for an invitation review
 * ({@link JobManager.reviewInvitation}). Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "Reading an invitation file" and
 * "Reviewing a pasted invitation".
 */

import { jobEmptyResponse, jobJsonResponse } from "./gate";
import { ConsoleShuttingDownError } from "./jobErrors";
import { refusalCliMessage } from "./consoleRelayRewrite";

import type {
  InvitationReviewSource,
  JobInvitationFileResponse,
} from "@alcove/console-job-api/invitationFile";
import type { JobManager } from "./jobManager";

/** The cause link's head for the CLI's reason. */
const INVITATION_REVIEW_CAUSE_HEAD = "alcove accept";

/**
 * Review `source` and answer it: `200` with the start page's answer, the
 * CLI's refusal with its message among them; `500` (empty body) where the
 * child timed out, failed, or printed nothing this reader takes; `503`
 * (empty body) once the server has begun shutting down.
 */
export async function invitationReviewResponse(
  manager: JobManager,
  source: InvitationReviewSource,
  requestSignal: AbortSignal,
): Promise<Response> {
  let result: Awaited<ReturnType<JobManager["reviewInvitation"]>>;
  try {
    result = await manager.reviewInvitation(source, requestSignal);
  } catch (error) {
    if (error instanceof ConsoleShuttingDownError) return jobEmptyResponse(503);
    return jobEmptyResponse(500);
  }
  switch (result.kind) {
    case "answer":
      return jobJsonResponse(result.answer satisfies JobInvitationFileResponse);
    case "refused":
      return jobJsonResponse({
        status: "refused",
        reason: result.reason,
        cliMessage: refusalCliMessage(
          INVITATION_REVIEW_CAUSE_HEAD,
          result.stderrTail,
        ),
      } satisfies JobInvitationFileResponse);
    case "file-unavailable":
    case "file-unreadable":
    case "file-too-large":
      return jobJsonResponse({
        status: result.kind,
      } satisfies JobInvitationFileResponse);
    case "timeout":
    case "failed":
      return jobEmptyResponse(500);
  }
}
