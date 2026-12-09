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

/**
 * The body of `POST /api/jobs/config/apply-terms`: the text the operator
 * pasted, as pasted. The CLI reads and checks it. Contract:
 * docs/spec/SERVER_JOB_API.md, "Applying a pasted terms update".
 */
export interface JobTermsApplyRequest {
  update: string;
}

/** The pasted text of a {@link JobTermsApplyRequest} body, or undefined where
 * the body is not an object holding exactly that one string. */
export function pastedTermsUpdateOf(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return undefined;
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "update") return undefined;
  const { update } = body as { update: unknown };
  return typeof update === "string" ? update : undefined;
}

/**
 * The `200` answer of `POST /api/jobs/config/apply-terms`:
 * - `applied`: `alcove apply` exited 0, having written `alcove.yaml`.
 * - `refused`: it exited non-zero and changed nothing; `cliMessage` is its
 *   labelled stderr tail, raw apart from control characters, or null.
 * - `configuration-changed`, `timeout`, `error`: as for
 *   {@link JobTermsUpdateResponse}.
 */
export type JobTermsApplyResponse =
  | { status: "applied" }
  | { status: "refused"; cliMessage: string | null }
  | { status: "configuration-changed" | "timeout" | "error" };
