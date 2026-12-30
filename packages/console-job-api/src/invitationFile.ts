/**
 * The wire shapes of `POST /api/jobs/invitation/file`,
 * `POST /api/jobs/invitation/paste` and `POST /api/jobs/invitation/held`,
 * shared by the routes and the browser's client. Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "Reading an invitation file",
 * "Reviewing a pasted invitation" and "An invitation the console holds".
 */

import { MAX_RAW_INVITATION_LENGTH } from "@alcove/exchange-file/invitation";

import { isAdmissibleInputName } from "./workInputName.ts";

import type {
  InvitationRefusalReason,
  ReviewedInvitation,
  ReviewedKeptConfiguration,
  ReviewedRefusedRuns,
} from "@alcove/cli-contract";

import type { WorkingFolderFileStatus } from "./mountBrowsePurpose.ts";

/** The most bytes of an invitation file read: the bound the library takes a
 * pasted invitation under before it strips the whitespace a hard wrap leaves.
 */
export const MAX_INVITATION_FILE_BYTES = MAX_RAW_INVITATION_LENGTH;

/** The cap on the review line a review child prints, an arbitrary working
 * bound: the line copies parts of an invitation of at most
 * `MAX_RAW_INVITATION_LENGTH` characters, each escaped to a few characters. */
export const MAX_INVITATION_REVIEW_LINE_BYTES = 16 * MAX_RAW_INVITATION_LENGTH;

/** The cap on each route's answer: the review copied from a line under
 * {@link MAX_INVITATION_REVIEW_LINE_BYTES}, which written again as JSON is
 * no longer, and the object around it. A refusal's `cliMessage` is the
 * CLI's bounded stderr, far shorter. */
export const MAX_INVITATION_FILE_RESPONSE_BYTES =
  MAX_INVITATION_REVIEW_LINE_BYTES + 1024;

/** The form of the reference the console holds a reviewed invitation under:
 * a random UUID. */
export const INVITATION_REFERENCE_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The body of `POST /api/jobs/invitation/file`: the name of a file at the
 * top of the working folder. */
export interface JobInvitationFileRequest {
  file: string;
}

/** `body` as a {@link JobInvitationFileRequest}, or undefined where it is not
 * exactly one admissible file name. */
export function invitationFileRequestOf(
  body: unknown,
): JobInvitationFileRequest | undefined {
  const file = onlyStringMember(body, "file");
  return file !== undefined && isAdmissibleInputName(file)
    ? { file }
    : undefined;
}

/** The body of `POST /api/jobs/invitation/paste`: the text the operator
 * pasted, as pasted. */
export interface JobInvitationPasteRequest {
  invitation: string;
}

/** `body` as a {@link JobInvitationPasteRequest}, or undefined where it is
 * not an object holding exactly one string `invitation`. */
export function invitationPasteRequestOf(
  body: unknown,
): JobInvitationPasteRequest | undefined {
  const invitation = onlyStringMember(body, "invitation");
  return invitation !== undefined ? { invitation } : undefined;
}

/** The body of `POST /api/jobs/invitation/held`: the reference a review
 * answered. */
export interface JobHeldInvitationRequest {
  invitationReference: string;
}

/** `body` as a {@link JobHeldInvitationRequest}, or undefined where it is not
 * an object holding exactly one `invitationReference` of the reference's
 * form. */
export function heldInvitationRequestOf(
  body: unknown,
): JobHeldInvitationRequest | undefined {
  const invitationReference = onlyStringMember(body, "invitationReference");
  return invitationReference !== undefined &&
    INVITATION_REFERENCE_PATTERN.test(invitationReference)
    ? { invitationReference }
    : undefined;
}

/** An invitation the start page asks the console to review: the text the
 * operator pasted, or the name of the file they chose. */
export type InvitationReviewSource =
  { kind: "pasted"; invitation: string } | { kind: "file"; name: string };

function onlyStringMember(body: unknown, name: string): string | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return undefined;
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== name) return undefined;
  const value = (body as Record<string, unknown>)[name];
  return typeof value === "string" ? value : undefined;
}

/** Why `alcove accept --review-only` found no invitation in a text, as the
 * start page words it: `cut-off-link` for an invitation link with nothing
 * after its `#` or whose invitation is cut off or changed;
 * `different-links` for two different invitation links; `damaged-code` for a
 * bare code cut or changed in transit; `unreadable-code` for a bare code that
 * decodes to no invitation; `too-long` for text over the library's length
 * bound; or `not-invitation` for any other text that is no invitation. */
export type InvitationTextStatus =
  | "not-invitation"
  | "cut-off-link"
  | "different-links"
  | "damaged-code"
  | "unreadable-code"
  | "too-long";

/** What reading an invitation file found other than an invitation: a
 * {@link WorkingFolderFileStatus} or an {@link InvitationTextStatus}. */
export type InvitationFileStatus =
  WorkingFolderFileStatus | InvitationTextStatus;

/**
 * What `alcove accept --review-only` found in a text, as either route
 * answers it: `read`, with the `invitationReference` the console holds the
 * text under, whether the CLI read it from a demo-site invitation link, and
 * the invitation its review line states as `review`, never the text itself;
 * an {@link InvitationTextStatus}; or `refused`, for an invitation the CLI
 * read and refused, with the CLI's `reason` and its message (`cliMessage`).
 */
export type JobInvitationReviewResponse =
  | JobHeldInvitationResponse
  | { status: InvitationTextStatus }
  | {
      status: "refused";
      reason: InvitationRefusalReason;
      cliMessage: string | null;
    };

/** The `200` answer of `POST /api/jobs/invitation/file`: a
 * {@link JobInvitationReviewResponse}, or a {@link WorkingFolderFileStatus}
 * where the file was not read. */
export type JobInvitationFileResponse =
  JobInvitationReviewResponse | { status: WorkingFolderFileStatus };

/** An invitation the console reviewed and holds, as a review answers it:
 * over an `alcove.yaml` kept in the working folder, with what the CLI's review
 * states accepting would write into it, `keptConfiguration`, and, where every
 * exchange would then be refused, why, `refusedRuns`. */
export interface JobHeldInvitationResponse {
  status: "read";
  invitationReference: string;
  demoSiteLink: boolean;
  review: ReviewedInvitation;
  keptConfiguration?: ReviewedKeptConfiguration;
  refusedRuns?: ReviewedRefusedRuns;
}

/** The `200` answer of `POST /api/jobs/invitation/held`: the invitation as
 * its review answered it, or, where that review was over a kept
 * `alcove.yaml`, as a new one does, a refusal among them; or `not-held` where
 * the console holds none under the reference. */
export type JobHeldInvitationLookupResponse =
  JobInvitationReviewResponse | { status: "not-held" };
