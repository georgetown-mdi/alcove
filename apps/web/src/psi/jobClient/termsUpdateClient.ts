import {
  TERMS_UPDATE_EXCHANGE_RUNNING_REASON,
  isEncodedTermsUpdate,
} from "@jobContract/termsUpdate";

import {
  MAX_INVITATION_MINT_RESPONSE_BYTES,
  MAX_JOB_STATUS_RESPONSE_BYTES,
  isRecord,
  readJsonOrNull,
} from "./jobApiBody";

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
