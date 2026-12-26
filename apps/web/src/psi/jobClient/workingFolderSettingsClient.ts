import {
  CONFIG_SETTING_PROBLEMS,
  CONFIG_SETTING_SOURCES,
} from "@alcove/cli-contract";

import {
  MAX_CLI_MESSAGE_RESPONSE_BYTES,
  MAX_JOB_LISTING_RESPONSE_BYTES,
  isRecord,
  readBoundedJson,
  readJsonOrNull,
} from "./jobApiBody";

import type { ConfigShowSetting } from "@alcove/cli-contract";

/**
 * The browser's read of `GET /api/jobs/config/values`: the settings of the
 * `alcove.yaml` in the working folder, as the console reads them
 * (docs/spec/SERVER_JOB_CONFIGURATION.md, "Showing the working folder's
 * configuration"). This only narrows the body, so a proxy's page or a console
 * at another version reaches the page as an answer it could not read.
 */
export type WorkingFolderSettingsAnswer =
  /** The working folder holds no `alcove.yaml`. */
  | { kind: "absent" }
  /** Each setting of the file. */
  | { kind: "shown"; settings: ReadonlyArray<ConfigShowSetting> }
  /** The console could not read the file: its sentence, and the reason, raw,
   * or null where the answer gave none. */
  | { kind: "refused"; error: string; detail: string | null }
  /** The read did not answer, or answered with a body this cannot read. */
  | { kind: "unavailable" };

const UNNAMED_REFUSAL =
  "The console could not read the alcove.yaml in your working folder.";

function isSettingValue(value: unknown): boolean {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return true;
  if (Array.isArray(value)) return value.every(isSettingValue);
  return isRecord(value) && Object.values(value).every(isSettingValue);
}

function settingOf(value: unknown): ConfigShowSetting | undefined {
  if (!isRecord(value)) return undefined;
  const { key, source, secret, problems } = value;
  if (typeof key !== "string" || key.length === 0) return undefined;
  if (!(CONFIG_SETTING_SOURCES as ReadonlyArray<unknown>).includes(source))
    return undefined;
  if ("value" in value && !isSettingValue(value.value)) return undefined;
  if (secret !== undefined && secret !== "present" && secret !== "absent")
    return undefined;
  if (
    problems !== undefined &&
    (!Array.isArray(problems) ||
      !problems.every((problem) =>
        (CONFIG_SETTING_PROBLEMS as ReadonlyArray<unknown>).includes(problem),
      ))
  )
    return undefined;
  return value as unknown as ConfigShowSetting;
}

/** Read the settings of the working folder's `alcove.yaml`. Fails toward
 * `unavailable`, which the page treats as no answer. */
export async function fetchWorkingFolderSettings(
  fetchImpl: typeof fetch = fetch,
): Promise<WorkingFolderSettingsAnswer> {
  try {
    const response = await fetchImpl("/api/jobs/config/values", {
      method: "GET",
    });
    if (response.status === 400) {
      const body: unknown = await readJsonOrNull(
        response,
        MAX_CLI_MESSAGE_RESPONSE_BYTES,
      );
      const error = isRecord(body) ? body.error : undefined;
      const detail = isRecord(body) ? body.detail : undefined;
      return {
        kind: "refused",
        error:
          typeof error === "string" && error.length > 0
            ? error
            : UNNAMED_REFUSAL,
        detail: typeof detail === "string" ? detail : null,
      };
    }
    if (!response.ok) return { kind: "unavailable" };
    const body: unknown = await readBoundedJson(
      response,
      MAX_JOB_LISTING_RESPONSE_BYTES,
    );
    if (!isRecord(body)) return { kind: "unavailable" };
    if (body.present === false) return { kind: "absent" };
    if (body.present !== true || !Array.isArray(body.settings))
      return { kind: "unavailable" };
    const settings = body.settings.map(settingOf);
    if (settings.some((setting) => setting === undefined))
      return { kind: "unavailable" };
    return {
      kind: "shown",
      settings: settings as Array<ConfigShowSetting>,
    };
  } catch {
    return { kind: "unavailable" };
  }
}
