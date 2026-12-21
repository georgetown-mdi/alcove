/**
 * What the console's pages show of an `alcove.yaml` kept in the working
 * folder, from the CLI's own listing of it, `alcove config show --json`
 * (docs/spec/CLI_EVENTS.md, The configuration settings line): one line
 * saying the file decides, and its connection and other settings read-only
 * in place of the controls the file overrides. Nothing here works out a
 * setting the CLI did not list.
 */

import { sanitizeForDisplay } from "@alcove/core";

import { cliMessageSentence } from "@console/consoleInvitationModel";

import type {
  ConfigSettingValue,
  ConfigShowSetting,
} from "@alcove/cli-contract";
import type { WorkingFolderSettingsAnswer } from "@psi/jobClient/workingFolderSettingsClient";

/** The one line over a kept `alcove.yaml`'s settings, before the mint and
 * after it. */
export const KEPT_CONFIGURATION_SETTINGS_LINE =
  "This invitation uses the terms, connection, and settings in the " +
  "alcove.yaml in your working folder, not the ones on these steps.";

/**
 * What the page knows of a kept `alcove.yaml`: its settings as the CLI
 * listed them, the CLI's refusal to read it, or, after a mint that reported
 * the file, nothing more.
 */
export type KeptConfigurationView =
  | { kind: "shown"; settings: ReadonlyArray<ConfigShowSetting> }
  | { kind: "refused"; error: string; cliMessage: string | null }
  | { kind: "unread" };

/** The view `answer` gives, or undefined where the working folder holds no
 * `alcove.yaml` or the read did not answer. */
export function keptConfigurationView(
  answer: WorkingFolderSettingsAnswer | undefined,
): KeptConfigurationView | undefined {
  if (answer?.kind === "shown")
    return { kind: "shown", settings: answer.settings };
  if (answer?.kind === "refused")
    return {
      kind: "refused",
      error: answer.error,
      cliMessage: answer.cliMessage,
    };
  return undefined;
}

/** One setting as the page lists it. */
export interface KeptSettingRow {
  key: string;
  value: string;
}

/** The settings the page lists: the connection's, and the rest. The terms
 * are not listed: the line names them, and the share step states the
 * invitation's. */
export interface KeptSettingGroups {
  connection: ReadonlyArray<KeptSettingRow>;
  settings: ReadonlyArray<KeptSettingRow>;
}

/** The terms' blocks, and the file's format version, which the page does
 * not list. */
const UNLISTED_BLOCKS = [
  "linkage_terms",
  "metadata",
  "standardization",
  "format_version",
];

function blockOf(key: string): string {
  return key.split(/[.[]/, 1)[0] ?? key;
}

function valueText(value: ConfigSettingValue): string {
  return sanitizeForDisplay(
    typeof value === "string" ? value : JSON.stringify(value),
  );
}

/** A setting's value as the page shows it, annotated as the CLI's own
 * listing annotates it. */
export function keptSettingValue(setting: ConfigShowSetting): string {
  if (setting.secret === "present") return "present (value not shown)";
  if (setting.secret === "absent") return "absent";
  if (setting.value === undefined) return "not set";
  const value = valueText(setting.value);
  if (setting.source === "default") return `${value} (default)`;
  if (setting.source === "invitation")
    return `${value} (recorded from your partner's invitation)`;
  return value;
}

/** Whether the file states `setting` or the run gives it a value: a setting
 * the file leaves unset, with no default, is not listed. */
function hasValue(setting: ConfigShowSetting): boolean {
  return (
    setting.source !== "default" ||
    setting.value !== undefined ||
    setting.secret === "present"
  );
}

/** `settings` as the page lists them, in the CLI's order. */
export function keptSettingGroups(
  settings: ReadonlyArray<ConfigShowSetting>,
): KeptSettingGroups {
  const connection: Array<KeptSettingRow> = [];
  const rest: Array<KeptSettingRow> = [];
  for (const setting of settings) {
    const block = blockOf(setting.key);
    if (UNLISTED_BLOCKS.includes(block) || !hasValue(setting)) continue;
    const row = {
      key: sanitizeForDisplay(setting.key),
      value: keptSettingValue(setting),
    };
    (block === "connection" ? connection : rest).push(row);
  }
  return { connection, settings: rest };
}

/** What the page says where the CLI could not read the kept file. */
export function keptConfigurationRefusal(
  view: Extract<KeptConfigurationView, { kind: "refused" }>,
): string {
  return (
    `${sanitizeForDisplay(view.error)} ${cliMessageSentence(view.cliMessage)} ` +
    "Fix alcove.yaml, then open this step again."
  );
}

/**
 * Which of its own controls the review-and-create step offers: none of the
 * run settings cards over a kept `alcove.yaml` an invitation is made over,
 * whose values the step shows in their place.
 */
export function reviewCreateKeptControls(
  keptConfiguration: KeptConfigurationView | undefined,
  makesInvitation: boolean,
): { settingsCards: boolean; kept: KeptConfigurationView | undefined } {
  const kept = makesInvitation ? keptConfiguration : undefined;
  return { settingsCards: kept === undefined, kept };
}
