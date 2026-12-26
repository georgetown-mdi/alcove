// The line `alcove config describe --json` prints on stdout. Contract:
// docs/spec/CLI_EVENTS.md#the-settings-description-line.

/** The `version` of the line `alcove config describe --json` prints. */
export const CONFIG_DESCRIBE_OUTPUT_VERSION = 1;

/**
 * What a setting holds: text, `@` and the path of the file that holds the
 * value (`fileReference`), a whole number (`integer`), `true` or `false`
 * (`boolean`), a list of plain text (`list`), a list `alcove config set` does
 * not write (`entries`), or further settings (`block`).
 */
export const CONFIG_SETTING_TYPES = [
  "text",
  "fileReference",
  "integer",
  "boolean",
  "list",
  "entries",
  "block",
] as const;

/** One of {@link CONFIG_SETTING_TYPES}. */
export type ConfigSettingType = (typeof CONFIG_SETTING_TYPES)[number];

/**
 * One type of value a setting takes: the least and greatest `integer`, the
 * least and greatest length of a `text` in UTF-16 code units, and the only
 * `values` a `text` may be, each absent where the setting has none.
 */
export interface ConfigSettingForm {
  type: ConfigSettingType;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  values?: string[];
}

/**
 * One setting `alcove config set` changes: its `key` as that command takes it;
 * each type of value it takes; whether the command gives it a value
 * (`editable`) or can only remove it; and what it does, in a sentence or two.
 */
export interface ConfigDescribeSetting {
  key: string;
  types: ConfigSettingForm[];
  editable: boolean;
  help: string;
}

/** The object `alcove config describe --json` prints as one JSON line. */
export interface ConfigDescribeOutput {
  version: typeof CONFIG_DESCRIBE_OUTPUT_VERSION;
  settings: ConfigDescribeSetting[];
}
