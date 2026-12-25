import { WORKING_FOLDER_REFUSALS } from "@alcove/console-job-api/workingFolder";

import {
  MAX_JOB_LISTING_RESPONSE_BYTES,
  isRecord,
  readJsonOrNull,
} from "./jobApiBody";

import type {
  WorkingFolderChange,
  WorkingFolderChangeRequest,
  WorkingFolderChoice,
  WorkingFolderRefusal,
  WorkingFolderReport,
} from "@alcove/console-job-api/workingFolder";

const WORKING_FOLDER_URL = "/api/jobs/working-folder";

/** How a change request ended: the console's answer, or `error` where there
 * is none this client can read. */
export type WorkingFolderChangeOutcome =
  WorkingFolderChange | { status: "error" };

/** How a dialog request ended: the console's answer, or `error` where there
 * is none. */
export type WorkingFolderChoiceOutcome =
  WorkingFolderChoice | { status: "error" };

/** Send one request and return its answer as an object, or undefined where
 * there is none. */
async function ask(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
): Promise<Record<string, unknown> | undefined> {
  try {
    const response = await fetchImpl(url, init);
    if (!response.ok) return undefined;
    const body = await readJsonOrNull(response, MAX_JOB_LISTING_RESPONSE_BYTES);
    return isRecord(body) ? body : undefined;
  } catch {
    return undefined;
  }
}

/** The console's working folder (`GET /api/jobs/working-folder`,
 * docs/spec/SERVER_JOB_API.md, Changing the working folder), or undefined on
 * a console whose folder its page does not change. */
export async function fetchWorkingFolder(
  fetchImpl: typeof fetch = fetch,
): Promise<WorkingFolderReport | undefined> {
  const body = await ask(WORKING_FOLDER_URL, {}, fetchImpl);
  if (typeof body?.folder !== "string") return undefined;
  return typeof body.missingFolder === "string"
    ? { folder: body.folder, missingFolder: body.missingFolder }
    : { folder: body.folder };
}

/** Have the console work in `folder` from here on. */
export async function changeWorkingFolder(
  folder: string,
  fetchImpl: typeof fetch = fetch,
): Promise<WorkingFolderChangeOutcome> {
  const request: WorkingFolderChangeRequest = { folder };
  const body = await ask(
    WORKING_FOLDER_URL,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    },
    fetchImpl,
  );
  if (body?.status === "changed") return { status: "changed" };
  if (
    body?.status === "console-running" &&
    typeof body.address === "string" &&
    /^http:\/\//.test(body.address)
  )
    return { status: "console-running", address: body.address };
  if (
    body?.status === "refused" &&
    WORKING_FOLDER_REFUSALS.includes(body.reason as WorkingFolderRefusal)
  )
    return { status: "refused", reason: body.reason as WorkingFolderRefusal };
  return { status: "error" };
}

/** Have the operator pick a folder in Windows' own dialog. Aborting `signal`
 * closes it. */
export async function chooseWorkingFolder(
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<WorkingFolderChoiceOutcome> {
  const body = await ask(
    `${WORKING_FOLDER_URL}/dialog`,
    { method: "POST", signal },
    fetchImpl,
  );
  if (body === undefined) return { status: "error" };
  if (body.status === "chosen" && typeof body.folder === "string")
    return { status: "chosen", folder: body.folder };
  return { status: body.status === "cancelled" ? "cancelled" : "failed" };
}
