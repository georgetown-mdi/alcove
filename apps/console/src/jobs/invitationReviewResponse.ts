/**
 * The answer `POST /api/jobs/invitation/file`,
 * `POST /api/jobs/invitation/paste` and `POST /api/jobs/invitation/held` give
 * for an invitation review ({@link JobManager.reviewInvitation},
 * {@link JobManager.heldInvitation}). Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "Reading an invitation file",
 * "Reviewing a pasted invitation" and "An invitation the console holds".
 */

import { jobEmptyResponse, jobJsonResponse } from "./gate";
import { ConsoleShuttingDownError } from "./jobErrors";
import { refusalCliMessage } from "./consoleRelayRewrite";

import type {
  JobHeldInvitationLookupResponse,
  JobInvitationFileResponse,
} from "@alcove/console-job-api/invitationFile";
import type { JobManager } from "./jobManager";

/** The cause link's head for the CLI's reason. */
const INVITATION_REVIEW_CAUSE_HEAD = "alcove accept";

/**
 * Answer `review`: `200` with what it found, the CLI's refusal with its
 * message among them; `500` (empty body) where the child timed out, failed,
 * or printed nothing this reader takes; `503` (empty body) once the server
 * has begun shutting down.
 */
export async function invitationReviewResponse(
  review: ReturnType<
    JobManager["reviewInvitation"] | JobManager["heldInvitation"]
  >,
): Promise<Response> {
  let result: Awaited<typeof review>;
  try {
    result = await review;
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
    case "not-held":
      return jobJsonResponse({ status: result.kind } satisfies
        JobInvitationFileResponse | JobHeldInvitationLookupResponse);
    case "timeout":
    case "failed":
      return jobEmptyResponse(500);
  }
}
