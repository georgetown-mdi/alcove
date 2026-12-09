import {
  MAX_TERMS_PREVIEW_RESPONSE_BYTES,
  TERMS_UPDATE_EXCHANGE_RUNNING_REASON,
  isEncodedTermsUpdate,
  termsUpdatePreviewOf,
} from "@jobContract/termsUpdate";

import {
  MAX_INVITATION_MINT_RESPONSE_BYTES,
  MAX_JOB_STATUS_RESPONSE_BYTES,
  isRecord,
  readJsonOrNull,
} from "./jobApiBody";

import type {
  JobTermsApplyRequest,
  TermsUpdatePreview,
} from "@jobContract/termsUpdate";

/**
 * How asking the console to make a terms update from the opened
 * configuration ended (`POST /api/jobs/config/terms-update`,
 * docs/spec/SERVER_JOB_API.md, Making a terms update):
 * - `made`: `alcove update` printed `update`; `cliWarning`, where it warned,
 *   is its warning, raw as `cliMessage` is.
 * - `refused`: it refused; `cliMessage` is its message, raw apart from
 *   control characters, which the one sink showing it escapes, or null.
 * - `configuration-changed`: `alcove.yaml` changed after it was opened, or
 *   the console restarted, so nothing ran.
 * - `exchange-running`: an exchange is using the working folder's files.
 * - `busy`: the console is changing `alcove.yaml` for another request.
 * - `error`: anything else, a timeout and a request that did not complete
 *   included.
 */
export type TermsUpdateOutcome =
  | { kind: "made"; update: string; cliWarning?: string }
  | { kind: "refused"; cliMessage: string | null }
  | {
      kind: "configuration-changed" | "exchange-running" | "busy" | "error";
    };

/** Ask the console to run `alcove update` on the working folder's files; the
 * request carries nothing. */
export async function makeConsoleTermsUpdate(
  fetchImpl: typeof fetch = fetch,
): Promise<TermsUpdateOutcome> {
  let response: Response;
  try {
    response = await fetchImpl("/api/jobs/config/terms-update", {
      method: "POST",
    });
  } catch {
    return { kind: "error" };
  }
  if (response.status === 409) {
    const busy = await readJsonOrNull(response, MAX_JOB_STATUS_RESPONSE_BYTES);
    return {
      kind:
        isRecord(busy) && busy.reason === TERMS_UPDATE_EXCHANGE_RUNNING_REASON
          ? "exchange-running"
          : "busy",
    };
  }
  if (!response.ok) return { kind: "error" };
  const body = await readJsonOrNull(
    response,
    MAX_INVITATION_MINT_RESPONSE_BYTES,
  );
  if (!isRecord(body)) return { kind: "error" };
  if (body.status === "made") {
    const { update, cliWarning } = body;
    if (!isEncodedTermsUpdate(update)) return { kind: "error" };
    if (cliWarning === undefined) return { kind: "made", update };
    return typeof cliWarning === "string"
      ? { kind: "made", update, cliWarning }
      : { kind: "error" };
  }
  if (
    body.status === "refused" &&
    (typeof body.cliMessage === "string" || body.cliMessage === null)
  )
    return { kind: "refused", cliMessage: body.cliMessage };
  if (body.status === "configuration-changed")
    return { kind: "configuration-changed" };
  return { kind: "error" };
}

/**
 * How asking the console to apply a pasted terms update to the opened
 * configuration ended (`POST /api/jobs/config/apply-terms`,
 * docs/spec/SERVER_JOB_API.md, Applying a pasted terms update):
 * - `applied`: `alcove apply` wrote the partner's terms to `alcove.yaml`.
 * - `refused`: it refused and changed nothing; `cliMessage` is its message,
 *   raw as for {@link TermsUpdateOutcome}, or null.
 * - `configuration-changed`, `exchange-running`, `busy`, `error`: as for
 *   {@link TermsUpdateOutcome}.
 */
export type TermsApplyOutcome =
  | { kind: "applied" }
  | { kind: "refused"; cliMessage: string | null }
  | {
      kind: "configuration-changed" | "exchange-running" | "busy" | "error";
    };

/**
 * How asking the console what a pasted terms update would change in the
 * opened configuration ended (`POST /api/jobs/config/preview-terms`,
 * docs/spec/SERVER_JOB_API.md, Previewing a pasted terms update):
 * - `preview`: `alcove apply --dry-run` listed the changes, each string the
 *   CLI's escaped text; nothing was written.
 * - `refused`, `configuration-changed`, `exchange-running`, `busy`, `error`:
 *   as for {@link TermsApplyOutcome}, a request aborted included in `error`.
 */
export type TermsPreviewOutcome =
  | { kind: "preview"; preview: TermsUpdatePreview }
  | { kind: "refused"; cliMessage: string | null }
  | {
      kind: "configuration-changed" | "exchange-running" | "busy" | "error";
    };

/** Ask the console to run `alcove apply --dry-run` on `update`, the text the
 * operator pasted, against the working folder's files; `signal` abandons the
 * request and stops the child. */
export async function previewConsoleTermsUpdate(
  update: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<TermsPreviewOutcome> {
  let response: Response;
  try {
    response = await fetchImpl("/api/jobs/config/preview-terms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ update } satisfies JobTermsApplyRequest),
      ...(signal !== undefined ? { signal } : {}),
    });
  } catch {
    return { kind: "error" };
  }
  if (response.status === 409) {
    const busy = await readJsonOrNull(response, MAX_JOB_STATUS_RESPONSE_BYTES);
    return {
      kind:
        isRecord(busy) && busy.reason === TERMS_UPDATE_EXCHANGE_RUNNING_REASON
          ? "exchange-running"
          : "busy",
    };
  }
  if (!response.ok) return { kind: "error" };
  const body = await readJsonOrNull(response, MAX_TERMS_PREVIEW_RESPONSE_BYTES);
  if (!isRecord(body)) return { kind: "error" };
  if (body.status === "preview") {
    const preview = termsUpdatePreviewOf(body.changes);
    return preview === undefined
      ? { kind: "error" }
      : { kind: "preview", preview };
  }
  if (
    body.status === "refused" &&
    (typeof body.cliMessage === "string" || body.cliMessage === null)
  )
    return { kind: "refused", cliMessage: body.cliMessage };
  if (body.status === "configuration-changed")
    return { kind: "configuration-changed" };
  return { kind: "error" };
}

/** Ask the console to run `alcove apply` on `update`, the text the operator
 * pasted, against the working folder's files. */
export async function applyConsoleTermsUpdate(
  update: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TermsApplyOutcome> {
  let response: Response;
  try {
    response = await fetchImpl("/api/jobs/config/apply-terms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ update } satisfies JobTermsApplyRequest),
    });
  } catch {
    return { kind: "error" };
  }
  if (response.status === 409) {
    const busy = await readJsonOrNull(response, MAX_JOB_STATUS_RESPONSE_BYTES);
    return {
      kind:
        isRecord(busy) && busy.reason === TERMS_UPDATE_EXCHANGE_RUNNING_REASON
          ? "exchange-running"
          : "busy",
    };
  }
  if (!response.ok) return { kind: "error" };
  const body = await readJsonOrNull(
    response,
    MAX_INVITATION_MINT_RESPONSE_BYTES,
  );
  if (!isRecord(body)) return { kind: "error" };
  if (body.status === "applied") return { kind: "applied" };
  if (
    body.status === "refused" &&
    (typeof body.cliMessage === "string" || body.cliMessage === null)
  )
    return { kind: "refused", cliMessage: body.cliMessage };
  if (body.status === "configuration-changed")
    return { kind: "configuration-changed" };
  return { kind: "error" };
}
