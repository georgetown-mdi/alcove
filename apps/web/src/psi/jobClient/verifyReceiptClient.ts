import {
  VERIFY_FILE_NOT_IN_FOLDER_REASON,
  isVerifyFileField,
} from "@alcove/console-job-api/verifyReceipt";

import {
  MAX_JOB_LISTING_RESPONSE_BYTES,
  isRecord,
  readJsonOrNull,
} from "./jobApiBody";

import type {
  JobVerifyRequest,
  JobVerifyResponse,
  VerifyFileField,
  VerifyVerdict,
} from "@alcove/console-job-api/verifyReceipt";

/**
 * How a console verify request ended: the server's answer
 * ({@link JobVerifyResponse}), `file-not-in-folder` with the field of a
 * chosen file no longer in the working folder, `busy` while another check
 * runs, or `error` for anything else, an aborted request included.
 */
export type ConsoleVerifyOutcome =
  | JobVerifyResponse
  | { status: "file-not-in-folder"; field: VerifyFileField }
  | { status: "busy" | "error" };

const VERDICTS: ReadonlyArray<VerifyVerdict> = [
  "verified",
  "failed",
  "incomplete",
];

function isCliMessage(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function verifyResponseOf(body: unknown): ConsoleVerifyOutcome {
  if (!isRecord(body)) return { status: "error" };
  if (body.status === "failed" || body.status === "folder-unreadable")
    return { status: body.status };
  if (body.status === "refused" && isCliMessage(body.cliMessage))
    return { status: "refused", cliMessage: body.cliMessage };
  if (
    body.status === "verdict" &&
    VERDICTS.includes(body.verdict as VerifyVerdict) &&
    typeof body.report === "string" &&
    isCliMessage(body.cliMessage)
  )
    return {
      status: "verdict",
      verdict: body.verdict as VerifyVerdict,
      report: body.report,
      cliMessage: body.cliMessage,
    };
  return { status: "error" };
}

/** Run `alcove receipt verify` on the console's server over the files
 * `request` names (`POST /api/jobs/verify`, docs/spec/SERVER_JOB_API.md,
 * Verifying an exchange record). Aborting `signal` closes the request, which
 * stops the child. */
export async function postConsoleVerify(
  request: JobVerifyRequest,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<ConsoleVerifyOutcome> {
  let response: Response;
  try {
    response = await fetchImpl("/api/jobs/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
      ...(signal !== undefined ? { signal } : {}),
    });
  } catch {
    return { status: "error" };
  }
  if (response.status === 409) return { status: "busy" };
  const body = await readJsonOrNull(response, MAX_JOB_LISTING_RESPONSE_BYTES);
  if (response.status === 400)
    return isRecord(body) &&
      body.reason === VERIFY_FILE_NOT_IN_FOLDER_REASON &&
      isVerifyFileField(body.field)
      ? { status: "file-not-in-folder", field: body.field }
      : { status: "error" };
  return response.ok ? verifyResponseOf(body) : { status: "error" };
}
