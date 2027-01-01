/**
 * The browser-side reader for a console run's signed receipt: whether the
 * console has one for a job, where to download it from, and what to name the
 * saved file. The ask is independent of how the run ended, so the download is
 * never gated on a successful terminal (docs/spec/SERVER_JOB_API.md, "The
 * `GET /api/jobs/:jobId/receipt` response").
 */

import {
  askUntilAnswered,
  readJobStatusBody,
} from "@psi/jobClient/jobStatusAsk";
import { delayUntilAborted } from "@psi/delayUntilAborted";

import { recordFileStamp } from "@alcove/records/recordFileStamp";

import type { RecordUnavailableReason } from "@alcove/console-job-api/recordUnavailableReason";

/** The console endpoint the receipt downloads from; the console resolves the
 * file's path inside the job's own workdir. */
function jobReceiptUrl(jobId: string): string {
  return `/api/jobs/${jobId}/receipt`;
}

/**
 * What one ask told the caller about this run's receipt. `missing` is a run
 * that asked for a receipt the console does not have; `none` is a readable
 * answer that establishes nothing; `unanswered` is an ask with no readable
 * body, which is never folded into `none` because `none` renders as nothing.
 */
export type JobReceiptOffer =
  | { kind: "available"; receiptUrl: string; receiptFileName: string }
  | { kind: "missing" }
  | { kind: "none" }
  | { kind: "unanswered" };

/**
 * The download name for the receipt, on the record downloads' stamped
 * convention (the CLI's `defaultReceiptPath`). The stamp falls back to the job
 * id where the status body reports no record, since a run can have a receipt
 * without one.
 */
function receiptFileName(jobId: string, status: JobStatusFields): string {
  const stamp =
    status.recordAvailable === true &&
    typeof status.recordCreatedAt === "string"
      ? recordFileStamp(status.recordCreatedAt)
      : jobId;
  return `alcove-receipt-${stamp}.json`;
}

/** The status-body fields this reader looks at, unknown until read. */
interface JobStatusFields {
  receiptAvailable?: unknown;
  receiptRequested?: unknown;
  recordAvailable?: unknown;
  recordCreatedAt?: unknown;
  recordUnavailableReason?: unknown;
}

/** What one ask answered: an offer, or `unnamed` while the run's record, whose
 * time names the receipt's file, may still be written. */
type JobReceiptAnswer =
  JobReceiptOffer | { kind: "unnamed"; offer: JobReceiptOffer };

const RECORD_NOT_SETTLED: RecordUnavailableReason = "not-settled";

/**
 * Where this job's receipt stands, read off `GET /api/jobs/:jobId` in one ask.
 * Only a literal `true` on either receipt field answers; any other readable
 * body is `none`. An ask with no readable body is `unanswered`.
 */
export function fetchJobReceiptOffer(
  jobId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<JobReceiptAnswer> {
  return readJobStatusBody<JobReceiptAnswer>(jobId, fetchImpl, {
    unanswered: { kind: "unanswered" },
    notAnObject: { kind: "none" },
    read: (status: JobStatusFields) => {
      if (status.receiptAvailable === true) {
        const offer = {
          kind: "available" as const,
          receiptUrl: jobReceiptUrl(jobId),
          receiptFileName: receiptFileName(jobId, status),
        };
        return status.recordUnavailableReason === RECORD_NOT_SETTLED
          ? { kind: "unnamed", offer }
          : offer;
      }
      return status.receiptRequested === true
        ? { kind: "missing" }
        : { kind: "none" };
    },
  });
}

/** The gap between asks after one with no answer. */
const RECEIPT_AVAILABILITY_RETRY_MS = 2_000;

/**
 * Consecutive unanswered asks before the caller gives up on this run.
 *
 * @internal exported for the unit test, which pins where a failing route stops.
 */
export const RECEIPT_AVAILABILITY_UNANSWERED_LIMIT = 5;

/**
 * Asks that find the receipt before the record's time is known, after which
 * the receipt is offered under the job's id.
 *
 * @internal exported for the unit test.
 */
export const RECEIPT_UNNAMED_LIMIT = 5;

/**
 * Ask the console where this job's receipt stands, re-asking while an ask has
 * no answer, and up to {@link RECEIPT_UNNAMED_LIMIT} times in all while the
 * record that names the file may still come. Any other answer is final, since
 * the run has settled. Unanswered asks are re-asked up to
 * {@link RECEIPT_AVAILABILITY_UNANSWERED_LIMIT} times in a row before ending in
 * `unanswered`. A caller that stops the ask gets `none`.
 */
export async function askJobReceiptOffer(
  jobId: string,
  signal: AbortSignal,
  {
    fetchImpl = fetch,
    delay = delayUntilAborted,
  }: {
    fetchImpl?: typeof fetch;
    delay?: (ms: number, signal: AbortSignal) => Promise<void>;
  } = {},
): Promise<JobReceiptOffer> {
  let unnamed = 0;
  return askUntilAnswered<JobReceiptAnswer, JobReceiptOffer>({
    ask: () => fetchJobReceiptOffer(jobId, fetchImpl),
    step: (answer) => {
      if (answer.kind === "unanswered") return "unanswered";
      if (answer.kind !== "unnamed") return { end: answer };
      return ++unnamed >= RECEIPT_UNNAMED_LIMIT
        ? { end: answer.offer }
        : "reask";
    },
    stopped: { kind: "none" },
    gaveUp: { kind: "unanswered" },
    unansweredLimit: RECEIPT_AVAILABILITY_UNANSWERED_LIMIT,
    retryMs: RECEIPT_AVAILABILITY_RETRY_MS,
    signal,
    delay,
  });
}
