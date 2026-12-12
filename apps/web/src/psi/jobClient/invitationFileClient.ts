import { MAX_INVITATION_FILE_RESPONSE_BYTES } from "@jobContract/invitationFile";

import { isRecord, readJsonOrNull } from "./jobApiBody";

import type {
  InvitationFileStatus,
  JobInvitationFileRequest,
} from "@jobContract/invitationFile";

/**
 * What reading an invitation file found: its `contents` where the browser
 * read the file, the `token` and whether the file is a demo-site invitation
 * link where the console read it, or why there is neither. An
 * {@link InvitationFileStatus} is the console's answer about a file in its
 * working folder; `error` is a request that did not complete or an answer
 * this client cannot read.
 */
export type InvitationFileRead =
  | { kind: "text"; contents: string }
  | { kind: "token"; token: string; demoSiteLink: boolean }
  | { kind: InvitationFileStatus }
  | { kind: "error" };

const FILE_STATUSES: ReadonlyArray<unknown> = [
  "file-unavailable",
  "file-unreadable",
  "file-too-large",
  "not-invitation",
  "cut-off-link",
  "different-links",
] satisfies ReadonlyArray<InvitationFileStatus>;

function isInvitationFileStatus(value: unknown): value is InvitationFileStatus {
  return FILE_STATUSES.includes(value);
}

/** Ask the console for the invitation in the file `name` at the top of its
 * working folder (`POST /api/jobs/invitation/file`, docs/spec/
 * SERVER_JOB_API.md, Reading an invitation file). */
export async function readConsoleInvitationFile(
  name: string,
  fetchImpl: typeof fetch = fetch,
): Promise<InvitationFileRead> {
  let response: Response;
  try {
    response = await fetchImpl("/api/jobs/invitation/file", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ file: name } satisfies JobInvitationFileRequest),
    });
  } catch {
    return { kind: "error" };
  }
  if (!response.ok) return { kind: "error" };
  const body = await readJsonOrNull(
    response,
    MAX_INVITATION_FILE_RESPONSE_BYTES,
  );
  if (!isRecord(body)) return { kind: "error" };
  if (
    body.status === "read" &&
    typeof body.token === "string" &&
    typeof body.demoSiteLink === "boolean"
  )
    return {
      kind: "token",
      token: body.token,
      demoSiteLink: body.demoSiteLink,
    };
  if (isInvitationFileStatus(body.status)) return { kind: body.status };
  return { kind: "error" };
}
