import { INVITATION_REFUSAL_REASONS } from "@alcove/cli-contract";

import { MAX_INVITATION_FILE_RESPONSE_BYTES } from "@jobContract/invitationFile";

import { reviewedInvitationTerms } from "../reviewedInvitation";

import { isRecord, readJsonOrNull } from "./jobApiBody";

import type {
  InvitationFileStatus,
  JobInvitationFileRequest,
  JobInvitationPasteRequest,
} from "@jobContract/invitationFile";
import type { InvitationRefusalReason } from "@alcove/cli-contract";

import type { AcceptedInvitationTerms } from "../acceptInvitation";

/**
 * What reading an invitation file found: its `contents` where the browser
 * read the file; where the console's CLI reviewed it, the `token`, whether
 * the file is a demo-site invitation link, and the terms the CLI's `review`
 * states; or why there is neither. An
 * {@link InvitationFileStatus} is the console's answer about a file in its
 * working folder; `refused` is an invitation the CLI read and refused, with
 * its `reason` and message; `error` is a request that did not complete or an
 * answer this client cannot read. A paste the console reviews is answered
 * the same way, never with a file's status.
 */
export type InvitationFileRead =
  | { kind: "text"; contents: string }
  | {
      kind: "token";
      token: string;
      demoSiteLink: boolean;
      review: AcceptedInvitationTerms;
    }
  | { kind: InvitationFileStatus }
  | {
      kind: "refused";
      reason: InvitationRefusalReason;
      cliMessage: string | null;
    }
  | { kind: "error" };

const FILE_STATUSES: ReadonlyArray<unknown> = [
  "file-unavailable",
  "file-unreadable",
  "file-too-large",
  "not-invitation",
  "cut-off-link",
  "different-links",
  "damaged-code",
  "unreadable-code",
  "too-long",
] satisfies ReadonlyArray<InvitationFileStatus>;

const REFUSAL_REASONS: ReadonlyArray<unknown> = INVITATION_REFUSAL_REASONS;

function isInvitationFileStatus(value: unknown): value is InvitationFileStatus {
  return FILE_STATUSES.includes(value);
}

/** POST `body` to `url`, a console invitation review route, and read its
 * answer. A `413` is `too-long` where `bodyTooLarge` is set. */
async function postInvitationReview(
  url: string,
  body: JobInvitationFileRequest | JobInvitationPasteRequest,
  fetchImpl: typeof fetch,
  bodyTooLarge: boolean,
): Promise<InvitationFileRead> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return { kind: "error" };
  }
  if (bodyTooLarge && response.status === 413) return { kind: "too-long" };
  if (!response.ok) return { kind: "error" };
  const answer = await readJsonOrNull(
    response,
    MAX_INVITATION_FILE_RESPONSE_BYTES,
  );
  if (!isRecord(answer)) return { kind: "error" };
  if (
    answer.status === "read" &&
    typeof answer.token === "string" &&
    typeof answer.demoSiteLink === "boolean"
  ) {
    const review = reviewedInvitationTerms(answer.review);
    return review === undefined
      ? { kind: "error" }
      : {
          kind: "token",
          token: answer.token,
          demoSiteLink: answer.demoSiteLink,
          review,
        };
  }
  if (
    answer.status === "refused" &&
    REFUSAL_REASONS.includes(answer.reason) &&
    (answer.cliMessage === null || typeof answer.cliMessage === "string")
  )
    return {
      kind: "refused",
      reason: answer.reason as InvitationRefusalReason,
      cliMessage: answer.cliMessage,
    };
  if (isInvitationFileStatus(answer.status)) return { kind: answer.status };
  return { kind: "error" };
}

/** Ask the console to review the invitation in the file `name` at the top
 * of its working folder (`POST /api/jobs/invitation/file`, docs/spec/
 * SERVER_JOB_API.md, Reading an invitation file). */
export async function readConsoleInvitationFile(
  name: string,
  fetchImpl: typeof fetch = fetch,
): Promise<InvitationFileRead> {
  return postInvitationReview(
    "/api/jobs/invitation/file",
    { file: name },
    fetchImpl,
    false,
  );
}

/** Ask the console to review the invitation in `invitation`, the text the
 * operator pasted (`POST /api/jobs/invitation/paste`, docs/spec/
 * SERVER_JOB_API.md, Reviewing a pasted invitation). */
export async function reviewConsoleInvitationPaste(
  invitation: string,
  fetchImpl: typeof fetch = fetch,
): Promise<InvitationFileRead> {
  return postInvitationReview(
    "/api/jobs/invitation/paste",
    { invitation },
    fetchImpl,
    true,
  );
}
