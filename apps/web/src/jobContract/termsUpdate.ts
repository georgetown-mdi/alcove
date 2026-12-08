/**
 * The wire shape of `POST /api/jobs/config/terms-update`, shared by the route
 * and the browser's client. Contract: docs/spec/SERVER_JOB_API.md, "Making a
 * terms update".
 */

import { MAX_ENCODED_TERMS_UPDATE_LENGTH } from "@alcove/core";

/** An encoded terms update: unpadded base64url body and MAC, joined by a dot. */
const ENCODED_TERMS_UPDATE_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** Whether `value` has the form of an encoded terms update within core's
 * length bound. The MAC is checked by the partner who applies it. */
export function isEncodedTermsUpdate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_ENCODED_TERMS_UPDATE_LENGTH &&
    ENCODED_TERMS_UPDATE_PATTERN.test(value)
  );
}

/**
 * The `200` answer:
 * - `made`: `alcove update` exited 0 and printed `update`; `cliWarning`, where
 *   it warned, is its labelled stderr, raw as `cliMessage` is.
 * - `refused`: it exited non-zero; `cliMessage` is its labelled stderr tail,
 *   raw apart from control characters, or null where it wrote none.
 * - `configuration-changed`: `alcove.yaml` is not the file this console
 *   opened, or the console restarted since, so nothing ran.
 * - `timeout`: the console stopped a child that ran past its budget.
 * - `error`: the child could not run, or printed no update.
 */
export type JobTermsUpdateResponse =
  | { status: "made"; update: string; cliWarning?: string }
  | { status: "refused"; cliMessage: string | null }
  | { status: "configuration-changed" | "timeout" | "error" };

/** The reason a `409` names while an exchange is using the working folder's
 * files; a `409` with no body means another request is changing them. */
export const TERMS_UPDATE_EXCHANGE_RUNNING_REASON = "exchange-running";
