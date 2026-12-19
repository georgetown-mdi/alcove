// The line `alcove config show --json` prints on stdout. Contract:
// docs/spec/CLI_EVENTS.md#the-configuration-settings-line.

/** The `version` of the line `alcove config show --json` prints. */
export const CONFIG_SHOW_OUTPUT_VERSION = 1;

/**
 * Where a setting's value comes from: the configuration file states it
 * (`file`), the file does not state it (`default`), or the file states it as
 * an acceptance recorded it from the partner's invitation (`invitation`).
 */
export const CONFIG_SETTING_SOURCES = [
  "file",
  "default",
  "invitation",
] as const;

/** One of {@link CONFIG_SETTING_SOURCES}. */
export type ConfigSettingSource = (typeof CONFIG_SETTING_SOURCES)[number];

/**
 * What is wrong with a setting the file states: it still holds a placeholder
 * (`placeholder`), it is a credential written as typed rather than as an
 * `@path` reference (`typedCredential`), a run ignores it in this file
 * (`ignored`), or a run with the file's other settings does not read it
 * (`unread`).
 */
export const CONFIG_SETTING_PROBLEMS = [
  "placeholder",
  "typedCredential",
  "ignored",
  "unread",
] as const;

/** One of {@link CONFIG_SETTING_PROBLEMS}. */
export type ConfigSettingProblem = (typeof CONFIG_SETTING_PROBLEMS)[number];

/**
 * A setting's value, as a run uses it: the configuration as parsed, so a
 * `csv_delimiter` the file writes as `tab` is the tab character.
 */
export type ConfigSettingValue =
  | string
  | number
  | boolean
  | null
  | ConfigSettingValue[]
  | { [key: string]: ConfigSettingValue };

/**
 * One setting of the configuration: its `key` as the file spells it, dotted,
 * with `[N]` for an entry of a list; its `value`, absent for a credential and
 * for a setting the file does not state that the run gives its own default;
 * for a credential, `secret` in place of the value; its `source`; and its
 * `problems`, absent where it has none.
 */
export interface ConfigShowSetting {
  key: string;
  source: ConfigSettingSource;
  value?: ConfigSettingValue;
  secret?: "present" | "absent";
  problems?: ConfigSettingProblem[];
}

/** The object `alcove config show --json` prints as one JSON line. */
export interface ConfigShowOutput {
  version: typeof CONFIG_SHOW_OUTPUT_VERSION;
  settings: ConfigShowSetting[];
}
