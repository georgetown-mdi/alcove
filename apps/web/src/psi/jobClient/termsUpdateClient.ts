import {
  MAX_TERMS_PREVIEW_RESPONSE_BYTES,
  MAX_TERMS_UPDATE_TEXT_LENGTH,
  TERMS_UPDATE_EXCHANGE_RUNNING_REASON,
  TERMS_UPDATE_FILE_NAME_PATTERN,
  isEncodedTermsUpdate,
  isTermsPreviewDigest,
  termsPreviewRequestOf,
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
  JobTermsPreviewRequest,
  TermsUpdateFileAnswer,
  TermsUpdateFileStatus,
  TermsUpdateFileWriteFailure,
  TermsUpdatePreview,
  TermsUpdateSource,
} from "@jobContract/termsUpdate";

/**
 * How asking the console to make a terms update from the opened
 * configuration ended (`POST /api/jobs/config/terms-update`,
 * docs/spec/SERVER_JOB_API.md, Making a terms update):
 * - `made`: `alcove update` printed `update`; `file` is the file in the
 *   working folder the console wrote it to, or why it could not;
 *   `cliWarning`, where it warned, is its warning, raw as `cliMessage` is.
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
  | {
      kind: "made";
      update: string;
      file: TermsUpdateFileAnswer;
      cliWarning?: string;
    }
  | { kind: "refused"; cliMessage: string | null }
  | {
      kind: "configuration-changed" | "exchange-running" | "busy" | "error";
    };

const FILE_WRITE_FAILURES: ReadonlySet<string> =
  new Set<TermsUpdateFileWriteFailure>([
    "exists",
    "not-permitted",
    "no-space",
    "failed",
  ]);

/** The `file` of a made update's answer, or undefined where it is not one
 * the console writes. */
function termsUpdateFileAnswerOf(
  value: unknown,
): TermsUpdateFileAnswer | undefined {
  if (!isRecord(value)) return undefined;
  const { name, written, reason } = value;
  if (typeof name !== "string" || !TERMS_UPDATE_FILE_NAME_PATTERN.test(name))
    return undefined;
  if (written === true) return { name, written };
  return written === false &&
    typeof reason === "string" &&
    FILE_WRITE_FAILURES.has(reason)
    ? { name, written, reason: reason as TermsUpdateFileWriteFailure }
    : undefined;
}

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
    const file = termsUpdateFileAnswerOf(body.file);
    if (!isEncodedTermsUpdate(update) || file === undefined)
      return { kind: "error" };
    if (cliWarning === undefined) return { kind: "made", update, file };
    return typeof cliWarning === "string"
      ? { kind: "made", update, file, cliWarning }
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

/** A list of the changes a check of `update` printed, and the digest of the
 * line it printed them on, which an apply of that list sends. */
export interface TermsListedPreview {
  preview: TermsUpdatePreview;
  update: string;
  previewDigest: string;
}

/**
 * How asking the console to apply the text of a terms update a preview
 * listed to the opened configuration ended
 * (`POST /api/jobs/config/apply-terms`, docs/spec/SERVER_JOB_API.md,
 * Applying a pasted terms update):
 * - `applied`: `alcove apply` wrote the partner's terms to `alcove.yaml`.
 * - `preview-changed`: the console checked the update again just before
 *   applying it and the check listed other changes than the preview sent, so
 *   nothing was applied; `preview` is the new list, of the same `update`,
 *   which an apply sends with `previewDigest`.
 * - `refused`: it refused and changed nothing; `cliMessage` is its message,
 *   raw as for {@link TermsUpdateOutcome}, or null.
 * - `configuration-changed`, `exchange-running`, `busy`, `error`: as for
 *   {@link TermsUpdateOutcome}.
 */
export type TermsApplyOutcome =
  | { kind: "applied" }
  | ({ kind: "preview-changed" } & TermsListedPreview)
  | { kind: "refused"; cliMessage: string | null }
  | {
      kind: "configuration-changed" | "exchange-running" | "busy" | "error";
    };

/**
 * How asking the console what a terms update the operator pasted or chose
 * would change in the opened configuration ended
 * (`POST /api/jobs/config/preview-terms`, docs/spec/SERVER_JOB_API.md,
 * Previewing a pasted terms update):
 * - `preview`: `alcove apply --dry-run` listed the changes, each string the
 *   CLI's escaped text, of `update`, the text it checked, which an apply
 *   sends with `previewDigest`; nothing was written.
 * - `file-unavailable`: the chosen file is no longer in the working folder,
 *   or is not one the console offers, so nothing ran.
 * - `file-unreadable`: the chosen file is there, but the console could not
 *   read it, so nothing ran.
 * - `file-too-large`: the chosen file is longer than an update can be, so
 *   nothing ran.
 * - `refused`, `configuration-changed`, `exchange-running`, `busy`, `error`:
 *   as for {@link TermsApplyOutcome}, a request aborted included in `error`.
 */
export type TermsPreviewOutcome =
  | ({ kind: "preview" } & TermsListedPreview)
  | { kind: "refused"; cliMessage: string | null }
  | {
      kind:
        | TermsUpdateFileStatus
        | "configuration-changed"
        | "exchange-running"
        | "busy"
        | "error";
    };

/** The outcome a `refused` or `configuration-changed` answer of either
 * route maps to, or undefined for any other. */
function sharedOutcomeOf(
  body: Record<string, unknown>,
):
  | { kind: "refused"; cliMessage: string | null }
  | { kind: "configuration-changed" }
  | undefined {
  if (
    body.status === "refused" &&
    (typeof body.cliMessage === "string" || body.cliMessage === null)
  )
    return { kind: "refused", cliMessage: body.cliMessage };
  if (body.status === "configuration-changed")
    return { kind: "configuration-changed" };
  return undefined;
}

/** POST `body` to `url`, answering the `409`s as both routes do. */
async function postTermsUpdateBody(
  url: string,
  body: JobTermsPreviewRequest | JobTermsApplyRequest,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<
  | { kind: "response"; response: Response }
  | { kind: "exchange-running" | "busy" | "error" }
> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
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
  return { kind: "response", response };
}

/** Ask the console to run `alcove apply --dry-run` on `source`, the text the
 * operator pasted or the file they chose, against the working folder's
 * files; `signal` abandons the request and stops the child. */
export async function previewConsoleTermsUpdate(
  source: TermsUpdateSource,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<TermsPreviewOutcome> {
  const posted = await postTermsUpdateBody(
    "/api/jobs/config/preview-terms",
    termsPreviewRequestOf(source),
    fetchImpl,
    signal,
  );
  if (posted.kind !== "response") return posted;
  const body = await readJsonOrNull(
    posted.response,
    MAX_TERMS_PREVIEW_RESPONSE_BYTES,
  );
  if (!isRecord(body)) return { kind: "error" };
  if (body.status === "preview") {
    const listed = listedPreviewOf(body);
    return listed === undefined
      ? { kind: "error" }
      : { kind: "preview", ...listed };
  }
  if (
    body.status === "file-unavailable" ||
    body.status === "file-unreadable" ||
    body.status === "file-too-large"
  )
    return { kind: body.status };
  return sharedOutcomeOf(body) ?? { kind: "error" };
}

/** The list a `preview` or `preview-changed` answer states, or undefined
 * where any part of it is not the shape and bound the console answers. */
function listedPreviewOf(
  body: Record<string, unknown>,
): TermsListedPreview | undefined {
  const preview = termsUpdatePreviewOf(body.changes);
  const { update, previewDigest } = body;
  return preview === undefined ||
    typeof update !== "string" ||
    update.length > MAX_TERMS_UPDATE_TEXT_LENGTH ||
    !isTermsPreviewDigest(previewDigest)
    ? undefined
    : { preview, update, previewDigest };
}

/** Ask the console to run `alcove apply` on `request.update`, the text a
 * preview listed, against the working folder's files, once its check just
 * before the apply prints the line `request.previewDigest` names. */
export async function applyConsoleTermsUpdate(
  request: JobTermsApplyRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<TermsApplyOutcome> {
  const posted = await postTermsUpdateBody(
    "/api/jobs/config/apply-terms",
    { update: request.update, previewDigest: request.previewDigest },
    fetchImpl,
  );
  if (posted.kind !== "response") return posted;
  const body = await readJsonOrNull(
    posted.response,
    MAX_TERMS_PREVIEW_RESPONSE_BYTES,
  );
  if (!isRecord(body)) return { kind: "error" };
  if (body.status === "applied") return { kind: "applied" };
  if (body.status === "preview-changed") {
    const listed = listedPreviewOf(body);
    return listed === undefined || listed.update !== request.update
      ? { kind: "error" }
      : { kind: "preview-changed", ...listed };
  }
  return sharedOutcomeOf(body) ?? { kind: "error" };
}
