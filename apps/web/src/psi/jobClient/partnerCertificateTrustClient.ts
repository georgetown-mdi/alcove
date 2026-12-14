import {
  MAX_JOB_STATUS_RESPONSE_BYTES,
  isRecord,
  readJsonOrNull,
} from "./jobApiBody";

/**
 * How asking the console to trust the partner certificate a run refused
 * ended (`POST /api/jobs/:jobId/trust-partner-certificate`,
 * docs/spec/SERVER_JOB_API.md):
 * - `trusted`: the working folder's `alcove.yaml` pins the presented
 *   fingerprint.
 * - `refused`: `alcove config set` refused and changed nothing.
 * - `pin-changed`: that file no longer pins the fingerprint the run was
 *   refused against, so nothing was changed.
 * - `busy`: another change to the working folder's files is running, or the
 *   run has not finished closing.
 * - `unavailable`: the console holds no such refusal for this run.
 * - `error`: anything else, a request that did not complete included.
 */
export type PartnerCertificateTrustOutcome =
  "trusted" | "refused" | "pin-changed" | "busy" | "unavailable" | "error";

const ANSWERED_STATUSES: ReadonlySet<string> = new Set([
  "trusted",
  "refused",
  "pin-changed",
]);

/**
 * Ask the console to trust the partner certificate job `jobId` refused. The
 * console runs `alcove config set` with the fingerprint it recorded for the
 * run; the request carries nothing but the job id.
 */
export async function trustJobPartnerCertificate(
  jobId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PartnerCertificateTrustOutcome> {
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/jobs/${encodeURIComponent(jobId)}/trust-partner-certificate`,
      { method: "POST" },
    );
  } catch {
    return "error";
  }
  if (response.status === 404) return "unavailable";
  if (response.status === 409) return "busy";
  if (!response.ok) return "error";
  const body = await readJsonOrNull(response, MAX_JOB_STATUS_RESPONSE_BYTES);
  const status = isRecord(body) ? body.status : undefined;
  return typeof status === "string" && ANSWERED_STATUSES.has(status)
    ? (status as PartnerCertificateTrustOutcome)
    : "error";
}
