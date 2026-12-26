import {
  MAX_JOB_LISTING_RESPONSE_BYTES,
  isRecord,
  readBoundedJson,
} from "./jobApiBody";

import type { OtherSetting } from "@alcove/console-job-api/otherSettings";

/** What reading the settings no card edits answers. */
export type OtherSettingsAnswer =
  | { kind: "listed"; settings: ReadonlyArray<OtherSetting> }
  /** The read did not answer, or answered with a body this cannot read. */
  | { kind: "unavailable" };

function isOtherSetting(value: unknown): value is OtherSetting {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    typeof value.help === "string" &&
    Array.isArray(value.channels) &&
    Array.isArray(value.forms) &&
    value.forms.every(
      (form) => isRecord(form) && typeof form.kind === "string",
    ) &&
    (value.readOnly === undefined || typeof value.readOnly === "string")
  );
}

/**
 * Read which settings of `alcove.yaml` no card edits, and what each takes
 * (`GET /api/jobs/config/settings`): the console's own list, which holds
 * nothing of the operator's file.
 */
export async function fetchOtherSettings(
  fetchImpl: typeof fetch = fetch,
): Promise<OtherSettingsAnswer> {
  try {
    const response = await fetchImpl("/api/jobs/config/settings", {
      method: "GET",
    });
    if (!response.ok) return { kind: "unavailable" };
    const body: unknown = await readBoundedJson(
      response,
      MAX_JOB_LISTING_RESPONSE_BYTES,
    );
    return isRecord(body) &&
      Array.isArray(body.settings) &&
      body.settings.every(isOtherSetting)
      ? { kind: "listed", settings: body.settings }
      : { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  }
}
