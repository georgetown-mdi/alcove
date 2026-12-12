/**
 * The wire shape of `POST /api/jobs/invitation/file`, shared by the route and
 * the browser's client. Contract: docs/spec/SERVER_JOB_API.md, "Reading an
 * invitation file".
 */

import { MAX_RAW_INVITATION_LENGTH } from "@alcove/core";

import { isAdmissibleInputName } from "./workInputName";

import type { WorkingFolderFileStatus } from "./mountBrowsePurpose";

/** The most bytes of an invitation file read: the bound core takes a pasted
 * invitation under before it strips the whitespace a hard wrap leaves. */
export const MAX_INVITATION_FILE_BYTES = MAX_RAW_INVITATION_LENGTH;

/** The cap on a `POST /api/jobs/invitation/file` answer: a token as long as
 * the file at six JSON bytes a byte, and the object around it. */
export const MAX_INVITATION_FILE_RESPONSE_BYTES =
  6 * MAX_INVITATION_FILE_BYTES + 1024;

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
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return undefined;
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "file") return undefined;
  const { file } = body as Record<string, unknown>;
  return typeof file === "string" && isAdmissibleInputName(file)
    ? { file }
    : undefined;
}

/** What reading an invitation file found other than an invitation: a
 * {@link WorkingFolderFileStatus}; `cut-off-link` for an invitation link with
 * nothing after its `#` or whose invitation is cut off or changed;
 * `different-links` for two different invitation links; or `not-invitation`
 * for any other text that is no invitation. */
export type InvitationFileStatus =
  | WorkingFolderFileStatus
  | "not-invitation"
  | "cut-off-link"
  | "different-links";

/**
 * The `200` answer of `POST /api/jobs/invitation/file`: `read`, with the
 * `token` read from the file as from a paste of its text and whether that
 * text is a demo-site invitation link, never a link or any other text of the
 * file, or an {@link InvitationFileStatus} with neither.
 */
export type JobInvitationFileResponse =
  | { status: "read"; token: string; demoSiteLink: boolean }
  | { status: InvitationFileStatus };
