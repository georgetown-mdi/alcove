import { INVITATION_REFUSAL_REASONS } from "@alcove/cli-contract";

import {
  INVITATION_REFERENCE_PATTERN,
  MAX_INVITATION_FILE_RESPONSE_BYTES,
} from "@alcove/console-job-api/invitationFile";

import {
  reviewedInvitationTerms,
  reviewedKeptConfiguration,
  reviewedRefusedRuns,
} from "../reviewedInvitation";

import { isRecord, readJsonOrNull } from "./jobApiBody";

import type {
  InvitationFileStatus,
  JobHeldInvitationRequest,
  JobInvitationFileRequest,
  JobInvitationPasteRequest,
} from "@alcove/console-job-api/invitationFile";
import type {
  InvitationRefusalReason,
  ReviewedKeptConfiguration,
  ReviewedRefusedRuns,
} from "@alcove/cli-contract";

import type { AcceptedInvitationTerms } from "../acceptInvitation";

/** An invitation the console's CLI reviewed and the console holds: the
 * `invitationReference` it is held under, whether the CLI read it from a
 * demo-site invitation link, the terms the CLI's `review` states, and, over
 * an `alcove.yaml` kept in the working folder, what the CLI states accepting
 * would change in it, and why every exchange would then be refused, if so. */
export interface HeldInvitationRead {
  kind: "held";
  invitationReference: string;
  demoSiteLink: boolean;
  review: AcceptedInvitationTerms;
  keptConfiguration?: ReviewedKeptConfiguration;
  refusedRuns?: ReviewedRefusedRuns;
}

/**
 * What reading an invitation file found: its `contents` where the browser
 * read the file; a {@link HeldInvitationRead} where the console's CLI
 * reviewed it; or why there is neither. An
 * {@link InvitationFileStatus} is the console's answer about a file in its
 * working folder; `refused` is an invitation the CLI read and refused, with
 * its `reason` and message; `error` is a request that did not complete or an
 * answer this client cannot read. A paste the console reviews is answered
 * the same way, never with a file's status.
 */
export type InvitationFileRead =
  | { kind: "text"; contents: string }
  | HeldInvitationRead
  | { kind: InvitationFileStatus }
  | {
      kind: "refused";
      reason: InvitationRefusalReason;
      cliMessage: string | null;
    }
  | { kind: "error" };

/** What asking the console for an invitation it holds found: what a review
 * of it finds, or `not-held` where it holds none under the reference. */
export type HeldInvitationLookup = InvitationFileRead | { kind: "not-held" };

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

/** POST `body` to `url`, a console invitation route, and read its answer as
 * an object. A `413` is `too-long` where `bodyTooLarge` is set. */
async function postInvitationRoute(
  url: string,
  body:
    | JobInvitationFileRequest
    | JobInvitationPasteRequest
    | JobHeldInvitationRequest,
  fetchImpl: typeof fetch,
  bodyTooLarge: boolean,
): Promise<Record<string, unknown> | "too-long" | "error"> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return "error";
  }
  if (bodyTooLarge && response.status === 413) return "too-long";
  if (!response.ok) return "error";
  const answer = await readJsonOrNull(
    response,
    MAX_INVITATION_FILE_RESPONSE_BYTES,
  );
  return isRecord(answer) ? answer : "error";
}

/** `answer` as a {@link HeldInvitationRead}, or undefined where it is not a
 * `read` answer this client takes. */
function heldInvitationOf(
  answer: Record<string, unknown>,
): HeldInvitationRead | undefined {
  if (
    answer.status !== "read" ||
    typeof answer.invitationReference !== "string" ||
    !INVITATION_REFERENCE_PATTERN.test(answer.invitationReference) ||
    typeof answer.demoSiteLink !== "boolean"
  )
    return undefined;
  const review = reviewedInvitationTerms(answer.review);
  if (review === undefined) return undefined;
  const keptConfiguration =
    answer.keptConfiguration === undefined
      ? undefined
      : reviewedKeptConfiguration(answer.keptConfiguration);
  if (answer.keptConfiguration !== undefined && keptConfiguration === undefined)
    return undefined;
  const refusedRuns =
    answer.refusedRuns === undefined
      ? undefined
      : reviewedRefusedRuns(answer.refusedRuns);
  if (answer.refusedRuns !== undefined && refusedRuns === undefined)
    return undefined;
  return {
    kind: "held",
    invitationReference: answer.invitationReference,
    demoSiteLink: answer.demoSiteLink,
    review,
    ...(keptConfiguration !== undefined ? { keptConfiguration } : {}),
    ...(refusedRuns !== undefined ? { refusedRuns } : {}),
  };
}

/** POST `body` to `url`, a console invitation review route, and read its
 * answer. */
async function postInvitationReview(
  url: string,
  body: JobInvitationFileRequest | JobInvitationPasteRequest,
  fetchImpl: typeof fetch,
  bodyTooLarge: boolean,
): Promise<InvitationFileRead> {
  return reviewReadOf(
    await postInvitationRoute(url, body, fetchImpl, bodyTooLarge),
  );
}

/** What `answer`, a console invitation route's, says a review found. */
function reviewReadOf(
  answer: Awaited<ReturnType<typeof postInvitationRoute>>,
): InvitationFileRead {
  if (answer === "too-long" || answer === "error") return { kind: answer };
  if (answer.status === "read")
    return heldInvitationOf(answer) ?? { kind: "error" };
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
 * SERVER_JOB_CONFIGURATION.md, Reading an invitation file). */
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
 * SERVER_JOB_CONFIGURATION.md, Reviewing a pasted invitation). */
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

/** Ask the console for the invitation a review held under
 * `invitationReference` (`POST /api/jobs/invitation/held`, docs/spec/
 * SERVER_JOB_CONFIGURATION.md, An invitation the console holds). */
export async function readHeldConsoleInvitation(
  invitationReference: string,
  fetchImpl: typeof fetch = fetch,
): Promise<HeldInvitationLookup> {
  const answer = await postInvitationRoute(
    "/api/jobs/invitation/held",
    { invitationReference },
    fetchImpl,
    false,
  );
  return typeof answer === "object" && answer.status === "not-held"
    ? { kind: "not-held" }
    : reviewReadOf(answer);
}
