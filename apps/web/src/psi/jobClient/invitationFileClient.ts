import { MAX_INVITATION_FILE_RESPONSE_BYTES } from "@jobContract/invitationFile";

import { isRecord, readJsonOrNull } from "./jobApiBody";

import type { JobInvitationFileRequest } from "@jobContract/invitationFile";
import type { WorkingFolderFileStatus } from "@jobContract/mountBrowsePurpose";

/**
 * What reading an invitation file found: its `contents`, unchecked, or why there
 * is none. A {@link WorkingFolderFileStatus} is the console's answer about a
 * file in its working folder; `error` is a request that did not complete or
 * an answer this client cannot read.
 */
export type InvitationFileRead =
  | { kind: "text"; contents: string }
  | { kind: WorkingFolderFileStatus }
  | { kind: "error" };

const FILE_STATUSES: ReadonlyArray<unknown> = [
  "file-unavailable",
  "file-unreadable",
  "file-too-large",
] satisfies ReadonlyArray<WorkingFolderFileStatus>;

function isWorkingFolderFileStatus(
  value: unknown,
): value is WorkingFolderFileStatus {
  return FILE_STATUSES.includes(value);
}

/** Ask the console for the text of the file `name` at the top of its working
 * folder (`POST /api/jobs/invitation/file`, docs/spec/SERVER_JOB_API.md,
 * Reading an invitation file). */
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
  if (body.status === "read" && typeof body.contents === "string")
    return { kind: "text", contents: body.contents };
  if (isWorkingFolderFileStatus(body.status)) return { kind: body.status };
  return { kind: "error" };
}
