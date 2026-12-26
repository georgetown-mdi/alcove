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
 * The prefix every fill-this-in value a written configuration holds begins
 * with: the `init` template's and the provisioning commands' host, username,
 * directory, and identity placeholders.
 */
export const CONFIG_PLACEHOLDER_PREFIX = "REPLACE_WITH_";

/**
 * What each problem tells the operator, what is wrong and then what to do:
 * the `Problem:` line `alcove config show` prints under the setting, and the
 * words a program showing the setting gives it.
 */
export const CONFIG_SETTING_PROBLEM_TEXT: Readonly<
  Record<ConfigSettingProblem, string>
> = {
  placeholder:
    `This is still a ${CONFIG_PLACEHOLDER_PREFIX}... placeholder. Replace ` +
    "it with this exchange's value.",
  typedCredential:
    "The credential is written here as typed. Put it in a file of its own " +
    'and give that file\'s path here with a leading @, such as "@./secret.txt".',
  ignored:
    "A run does not read this here: the shared secret and its expiry come " +
    "from the key file or the key store. Remove the line.",
  unread:
    "A run with this configuration's other settings does not read it. " +
    "Remove it, or change the setting that makes a run skip it.",
};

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
 * with `[N]` for an entry of a list, and with each name that holds a colon cut
 * after its first one; a key is not unique, since a name cut this way, or one
 * holding `.`, `[`, or `]`, can repeat another; its `value`, absent for a
 * credential, for a `connection.server.host` a create-mode `provision` block has
 * yet to supply, and for a setting the file does not state that the run gives
 * its own default; for a credential, `secret` in place of the value; its
 * `source`; and its `problems`, absent where it has none.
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
