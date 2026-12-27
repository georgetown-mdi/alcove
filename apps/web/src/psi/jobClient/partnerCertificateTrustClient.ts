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
 * - `refused`: the edit of that file was refused and changed nothing.
 * - `pin-changed`: that file pins neither the presented fingerprint nor the
 *   one the run was refused against, or pins the refused one again after a
 *   trust, so nothing was changed.
 * - `busy`: another change to the working folder's files is running, or the
 *   run has not finished closing.
 * - `unavailable`: the console holds no such refusal for this run.
 * - `error`: anything else, a request that did not complete included.
 */
export type PartnerCertificateTrustOutcome =
  "trusted" | "refused" | "pin-changed" | "busy" | "unavailable" | "error";

/** The console's answer: `detail` is why a refused edit was refused, raw. */
export interface PartnerCertificateTrustAnswer {
  outcome: PartnerCertificateTrustOutcome;
  detail?: string;
}

const ANSWERED_STATUSES: ReadonlySet<string> = new Set([
  "trusted",
  "refused",
  "pin-changed",
]);

/**
 * Ask the console to trust the partner certificate job `jobId` refused. The
 * console writes the fingerprint it recorded for the run; the request
 * carries nothing but the job id.
 */
export async function trustJobPartnerCertificate(
  jobId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PartnerCertificateTrustAnswer> {
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/jobs/${encodeURIComponent(jobId)}/trust-partner-certificate`,
      { method: "POST" },
    );
  } catch {
    return { outcome: "error" };
  }
  if (response.status === 404) return { outcome: "unavailable" };
  if (response.status === 409) return { outcome: "busy" };
  if (!response.ok) return { outcome: "error" };
  const body = await readJsonOrNull(response, MAX_JOB_STATUS_RESPONSE_BYTES);
  const { status, detail } = isRecord(body) ? body : {};
  return typeof status === "string" && ANSWERED_STATUSES.has(status)
    ? {
        outcome: status as PartnerCertificateTrustOutcome,
        ...(typeof detail === "string" ? { detail } : {}),
      }
    : { outcome: "error" };
}
