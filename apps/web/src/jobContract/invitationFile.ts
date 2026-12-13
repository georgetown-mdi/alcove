/**
 * The wire shapes of `POST /api/jobs/invitation/file` and
 * `POST /api/jobs/invitation/paste`, shared by the routes and the browser's
 * client. Contract: docs/spec/SERVER_JOB_API.md, "Reading an invitation file"
 * and "Reviewing a pasted invitation".
 */

import { MAX_RAW_INVITATION_LENGTH } from "@alcove/core";

import { isAdmissibleInputName } from "./workInputName";

import type {
  InvitationRefusalReason,
  ReviewedInvitation,
} from "@alcove/cli-contract";

import type { WorkingFolderFileStatus } from "./mountBrowsePurpose";

/** The most bytes of an invitation file read: the bound core takes a pasted
 * invitation under before it strips the whitespace a hard wrap leaves. */
export const MAX_INVITATION_FILE_BYTES = MAX_RAW_INVITATION_LENGTH;

/** The cap on the review line a review child prints, an arbitrary working
 * bound: the line copies parts of an invitation of at most
 * `MAX_RAW_INVITATION_LENGTH` characters, each escaped to a few characters. */
export const MAX_INVITATION_REVIEW_LINE_BYTES = 16 * MAX_RAW_INVITATION_LENGTH;

/** The cap on either route's answer: a token as long as the file at six
 * JSON bytes a byte, the review copied from a line under
 * {@link MAX_INVITATION_REVIEW_LINE_BYTES}, and the object around them. A
 * refusal's `cliMessage` is the CLI's bounded stderr tail, far shorter. */
export const MAX_INVITATION_FILE_RESPONSE_BYTES =
  6 * MAX_INVITATION_FILE_BYTES + MAX_INVITATION_REVIEW_LINE_BYTES + 1024;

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
 * decodes to no invitation; `too-long` for text over core's length bound; or
 * `not-invitation` for any other text that is no invitation. */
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
 * answers it: `read`, with the `token` the CLI checked, whether the text is
 * a demo-site invitation link, and the invitation its review line states as
 * `review`, never a link or any other text; an {@link InvitationTextStatus};
 * or `refused`, for an invitation the CLI read and refused, with the CLI's
 * `reason` and its message (`cliMessage`).
 */
export type JobInvitationReviewResponse =
  | {
      status: "read";
      token: string;
      demoSiteLink: boolean;
      review: ReviewedInvitation;
    }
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
