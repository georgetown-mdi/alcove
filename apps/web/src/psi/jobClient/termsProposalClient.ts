import {
  MAX_CLI_MESSAGE_RESPONSE_BYTES,
  isRecord,
  readJsonOrNull,
} from "./jobApiBody";

/**
 * How asking the console to apply a run's terms proposal ended
 * (`POST /api/jobs/:jobId/apply-terms`, docs/spec/SERVER_JOB_API.md):
 * - `applied`: the mounted `alcove.yaml` took on the partner's terms;
 *   `cliWarning`, where the CLI warned, is its warning, raw apart from
 *   control characters, which the one sink showing it escapes.
 * - `refused`: `alcove terms apply` refused and changed nothing.
 * - `configuration-changed`: the mounted `alcove.yaml` changed after it was
 *   opened, so nothing was applied.
 * - `proposal-changed`: the partner's proposed terms changed after the run
 *   showed them, so nothing was applied.
 * - `busy`: an apply is running, or the run has not finished closing.
 * - `unavailable`: the console holds no proposal for this run to apply, which
 *   is also its answer once the proposal was applied.
 * - `error`: anything else, a request that did not complete included, so the
 *   file may have been written.
 */
export type TermsProposalApplyOutcome =
  | { kind: "applied"; cliWarning?: string }
  | { kind: TermsProposalApplyFailure };

/** An outcome of {@link TermsProposalApplyOutcome} other than `applied`. */
export type TermsProposalApplyFailure =
  | "refused"
  | "configuration-changed"
  | "proposal-changed"
  | "busy"
  | "unavailable"
  | "error";

const ANSWERED_FAILURES: ReadonlySet<string> = new Set([
  "refused",
  "configuration-changed",
  "proposal-changed",
]);

/**
 * Ask the console to apply the partner's changed terms that job `jobId`
 * stopped on to the mounted configuration. The console runs `alcove terms
 * apply`; the request carries nothing but the job id.
 */
export async function applyJobTermsProposal(
  jobId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TermsProposalApplyOutcome> {
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/jobs/${encodeURIComponent(jobId)}/apply-terms`,
      { method: "POST" },
    );
  } catch {
    return { kind: "error" };
  }
  if (response.status === 404) return { kind: "unavailable" };
  if (response.status === 409) return { kind: "busy" };
  if (!response.ok) return { kind: "error" };
  const body = await readJsonOrNull(response, MAX_CLI_MESSAGE_RESPONSE_BYTES);
  if (!isRecord(body)) return { kind: "error" };
  const { status, cliWarning } = body;
  // The file is written, so a warning of another type is dropped rather than
  // answered as `error`.
  if (status === "applied")
    return typeof cliWarning === "string"
      ? { kind: "applied", cliWarning }
      : { kind: "applied" };
  return typeof status === "string" && ANSWERED_FAILURES.has(status)
    ? { kind: status as TermsProposalApplyFailure }
    : { kind: "error" };
}
