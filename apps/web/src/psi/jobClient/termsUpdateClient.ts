import { TERMS_UPDATE_FILE_NAME_PATTERN } from "@alcove/cli-contract";

import {
  MAX_TERMS_PREVIEW_RESPONSE_BYTES,
  MAX_TERMS_UPDATE_TEXT_LENGTH,
  TERMS_UPDATE_EXCHANGE_RUNNING_REASON,
  isEncodedTermsUpdate,
  isTermsPreviewDigest,
  termsPreviewRequestOf,
  termsUpdatePreviewOf,
} from "@alcove/console-job-api/termsUpdate";

import {
  MAX_CLI_MESSAGE_RESPONSE_BYTES,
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
  TermsUpdatePreview,
  TermsUpdateSource,
} from "@alcove/console-job-api/termsUpdate";

/**
 * How asking the console to make a terms update from the opened
 * configuration ended (`POST /api/jobs/config/terms-update`,
 * docs/spec/SERVER_JOB_CONFIGURATION.md, Making a terms update):
 * - `made`: `alcove terms update` printed `update`; `file` is the file in the
 *   working folder it saved the update to, or that it saved none;
 *   `cliWarning`, where it warned, is its warning, raw as `cliMessage` is.
 * - `refused`: it refused; `cliMessage` is its message, raw apart from
 *   control characters, which the one sink showing it escapes, or null.
 * - `configuration-changed`: `alcove.yaml` changed after it was opened, or
 *   the console restarted, so nothing ran.
 * - `exchange-running`: an exchange is using the working folder's files.
 * - `busy`: the console is changing `alcove.yaml` for another request.
 * - `error`: the console turned the request down for another reason, so
 *   nothing ran.
 * - `unconfirmed`: anything else, a timeout and a request that did not
 *   complete included, so `alcove.yaml` may have been written.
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
    }
  | { kind: "unconfirmed" };

/** What an answer other than a 2xx and the `409`s says of a request that can
 * write `alcove.yaml`: a 4xx turned it down before anything ran, and any
 * other leaves the write unknown. */
function notOkOutcome(
  response: Response,
): { kind: "error" } | { kind: "unconfirmed" } {
  return response.status >= 400 && response.status < 500
    ? { kind: "error" }
    : { kind: "unconfirmed" };
}

/** The `file` of a made update's answer, or undefined where it is not one
 * the command line saves. */
function termsUpdateFileAnswerOf(
  value: unknown,
): TermsUpdateFileAnswer | undefined {
  if (!isRecord(value)) return undefined;
  const { name, written } = value;
  if (written === false) return { written };
  return written === true &&
    typeof name === "string" &&
    TERMS_UPDATE_FILE_NAME_PATTERN.test(name)
    ? { name, written }
    : undefined;
}

/** Ask the console to run `alcove terms update` on the working folder's files;
 * the request carries nothing. */
export async function makeConsoleTermsUpdate(
  fetchImpl: typeof fetch = fetch,
): Promise<TermsUpdateOutcome> {
  let response: Response;
  try {
    response = await fetchImpl("/api/jobs/config/terms-update", {
      method: "POST",
    });
  } catch {
    return { kind: "unconfirmed" };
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
  if (!response.ok) return notOkOutcome(response);
  const body = await readJsonOrNull(
    response,
    MAX_INVITATION_MINT_RESPONSE_BYTES,
  );
  if (!isRecord(body)) return { kind: "unconfirmed" };
  if (body.status === "made") {
    const { update, cliWarning } = body;
    const file = termsUpdateFileAnswerOf(body.file);
    if (!isEncodedTermsUpdate(update) || file === undefined)
      return { kind: "unconfirmed" };
    if (cliWarning === undefined) return { kind: "made", update, file };
    return typeof cliWarning === "string"
      ? { kind: "made", update, file, cliWarning }
      : { kind: "unconfirmed" };
  }
  if (
    body.status === "refused" &&
    (typeof body.cliMessage === "string" || body.cliMessage === null)
  )
    return { kind: "refused", cliMessage: body.cliMessage };
  if (body.status === "configuration-changed")
    return { kind: "configuration-changed" };
  return { kind: "unconfirmed" };
}

/** A list of the changes a check of `update` printed, the digest of the line
 * it printed them on, which an apply of that list sends, and, where it warned,
 * its warning, raw as `cliMessage` is. */
export interface TermsListedPreview {
  preview: TermsUpdatePreview;
  update: string;
  previewDigest: string;
  cliWarning?: string;
}

/** The cap on an answer that can state a {@link TermsListedPreview}: the list
 * and the CLI's warning. */
const MAX_TERMS_LISTING_RESPONSE_BYTES =
  MAX_TERMS_PREVIEW_RESPONSE_BYTES + MAX_CLI_MESSAGE_RESPONSE_BYTES;

/**
 * How asking the console to apply the text of a terms update a preview
 * listed to the opened configuration ended
 * (`POST /api/jobs/config/apply-terms`, docs/spec/SERVER_JOB_CONFIGURATION.md,
 * Applying a pasted terms update):
 * - `applied`: `alcove terms apply` wrote the partner's terms to `alcove.yaml`;
 *   `cliWarning`, where it warned, is its warning, raw as `cliMessage` is.
 * - `preview-changed`: the console checked the update again just before
 *   applying it and the check listed other changes than the preview sent, so
 *   nothing was applied; `preview` is the new list, of the same `update`,
 *   which an apply sends with `previewDigest`.
 * - `refused`: it refused and changed nothing; `cliMessage` is its message,
 *   raw as for {@link TermsUpdateOutcome}, or null.
 * - `configuration-changed`, `exchange-running`, `busy`, `unconfirmed`: as
 *   for {@link TermsUpdateOutcome}.
 * - `error`: as for {@link TermsUpdateOutcome}, and an answer that the list
 *   changed which states no list; nothing was applied.
 */
export type TermsApplyOutcome =
  | { kind: "applied"; cliWarning?: string }
  | ({ kind: "preview-changed" } & TermsListedPreview)
  | { kind: "refused"; cliMessage: string | null }
  | {
      kind: "configuration-changed" | "exchange-running" | "busy" | "error";
    }
  | { kind: "unconfirmed" };

/**
 * How asking the console what a terms update the operator pasted or chose
 * would change in the opened configuration ended
 * (`POST /api/jobs/config/preview-terms`,
 * docs/spec/SERVER_JOB_CONFIGURATION.md, Previewing a pasted terms update):
 * - `preview`: `alcove terms apply --dry-run` listed the changes, each
 *   string the CLI's escaped text, of `update`, the text it checked, which an apply
 *   sends with `previewDigest`; nothing was written.
 * - `file-unavailable`: the chosen file is no longer in the working folder,
 *   or is not one the console offers, so nothing ran.
 * - `file-unreadable`: the chosen file is there, but the console could not
 *   read it, so nothing ran.
 * - `file-too-large`: the chosen file is longer than an update can be, so
 *   nothing ran.
 * - `refused`, `configuration-changed`, `exchange-running`, `busy`: as for
 *   {@link TermsApplyOutcome}.
 * - `error`: anything else, a timeout and a request aborted included. A
 *   preview writes nothing.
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
  | { kind: "unconfirmed" }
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
    return { kind: "unconfirmed" };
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
  if (!response.ok) return notOkOutcome(response);
  return { kind: "response", response };
}

/** Ask the console to run `alcove terms apply --dry-run` on `source`, the text
 * the operator pasted or the file they chose, against the working folder's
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
  if (posted.kind === "unconfirmed") return { kind: "error" };
  if (posted.kind !== "response") return posted;
  const body = await readJsonOrNull(
    posted.response,
    MAX_TERMS_LISTING_RESPONSE_BYTES,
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
  const { update, previewDigest, cliWarning } = body;
  return preview === undefined ||
    typeof update !== "string" ||
    update.length > MAX_TERMS_UPDATE_TEXT_LENGTH ||
    !isTermsPreviewDigest(previewDigest) ||
    (cliWarning !== undefined && typeof cliWarning !== "string")
    ? undefined
    : {
        preview,
        update,
        previewDigest,
        ...(cliWarning !== undefined ? { cliWarning } : {}),
      };
}

/** Ask the console to run `alcove terms apply` on `request.update`, the text a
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
    MAX_TERMS_LISTING_RESPONSE_BYTES,
  );
  if (!isRecord(body)) return { kind: "unconfirmed" };
  // The file is written, so a warning of another type is dropped rather than
  // answered as `unconfirmed`.
  if (body.status === "applied")
    return typeof body.cliWarning === "string"
      ? { kind: "applied", cliWarning: body.cliWarning }
      : { kind: "applied" };
  if (body.status === "preview-changed") {
    const listed = listedPreviewOf(body);
    return listed === undefined || listed.update !== request.update
      ? { kind: "error" }
      : { kind: "preview-changed", ...listed };
  }
  return sharedOutcomeOf(body) ?? { kind: "unconfirmed" };
}
