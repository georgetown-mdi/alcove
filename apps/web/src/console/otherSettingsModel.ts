import type {
  ConfigSettingValue,
  ConfigShowSetting,
} from "@alcove/cli-contract";
import type {
  OtherSetting,
  OtherSettingValue,
  OtherSettingValues,
} from "@alcove/console-job-api/otherSettings";
import type { OpenedChannel } from "@alcove/console-job-api/disclosedConfiguration";

/**
 * The settings of an opened `alcove.yaml` no card edits, as the review step
 * draws them: the console's list of them (`GET /api/jobs/config/settings`)
 * beside what the opened file states of each, and the operator's
 * edits, held as typed until a save. A setting added to the list is drawn with
 * no change here.
 */

export const OTHER_SETTINGS_HEADING = "Other settings in alcove.yaml";

/** What a field holds in place of the file's own value: text to write, or
 * `"default"` to take the setting out of the file. */
export type OtherSettingEdit = { typed: string } | "default";

/** The operator's edits, by setting name. */
export type OtherSettingEdits = Readonly<Record<string, OtherSettingEdit>>;

/** One setting with what the file states of it: `own` where the console lists
 * it by name, and `within` for what it lists inside a block or a list of
 * entries. */
export interface OtherSettingRow {
  setting: OtherSetting;
  own?: ConfigShowSetting;
  within: ReadonlyArray<ConfigShowSetting>;
}

/** The settings that name an opened filedrop configuration's shared folders. */
const SHARED_FOLDER_SETTINGS = [
  "connection.path",
  "connection.inbound_path",
  "connection.outbound_path",
];

/** Whether a save of `values` changes a shared folder of the opened
 * configuration. */
export function changesSharedFolder(
  values: OtherSettingValues | undefined,
): boolean {
  return (
    values !== undefined &&
    SHARED_FOLDER_SETTINGS.some((name) => Object.hasOwn(values, name))
  );
}

/** The rows of one subject. */
export interface OtherSettingGroup {
  label: string;
  rows: ReadonlyArray<OtherSettingRow>;
}

/** The subject of the settings under each block, the longest name that fits
 * deciding, in the order the groups are shown. */
const GROUPS: ReadonlyArray<{ label: string; blocks: ReadonlyArray<string> }> =
  [
    { label: "Connection", blocks: ["connection"] },
    { label: "Server", blocks: ["connection.server"] },
    { label: "Timeouts and retries", blocks: ["connection.options"] },
    {
      label: "Relay servers",
      blocks: [
        "connection.stun",
        "connection.turn",
        "connection.invitation_relay",
        "connection.allowed_relays",
        "connection.relay_registrar",
        "connection.websocket_relay",
        "connection.sftp_relay",
      ],
    },
    {
      label: "Service that starts the server",
      blocks: ["connection.server.provision"],
    },
    { label: "Signing", blocks: ["signing"] },
    { label: "Shared secret", blocks: ["authentication", "key_store"] },
  ];

const NO_GROUP = "Everything else";

/** The label of the longest block that holds `name`, or `none`. */
export function blockLabel(
  groups: ReadonlyArray<{ label: string; blocks: ReadonlyArray<string> }>,
  name: string,
  none: string,
): string {
  let best = { label: none, length: 0 };
  for (const { label, blocks } of groups)
    for (const block of blocks)
      if (
        (name === block || name.startsWith(`${block}.`)) &&
        block.length > best.length
      )
        best = { label, length: block.length };
  return best.label;
}

/** The subject of the setting `name`. */
export function settingGroupLabel(name: string): string {
  return blockLabel(GROUPS, name, NO_GROUP);
}

/** The settings `channel`'s cards leave out, grouped by subject, each with
 * what `shown` says of it. */
export function otherSettingGroups(
  settings: ReadonlyArray<OtherSetting>,
  shown: ReadonlyArray<ConfigShowSetting>,
  channel: OpenedChannel,
): Array<OtherSettingGroup> {
  const rows = settings
    .filter(({ channels }) => channels.includes(channel))
    .map((setting): OtherSettingRow => ({
      setting,
      own: shown.find(({ key }) => key === setting.name),
      within: shown.filter(
        ({ key }) =>
          key.startsWith(`${setting.name}.`) ||
          key.startsWith(`${setting.name}[`),
      ),
    }));
  return [...GROUPS.map(({ label }) => label), NO_GROUP]
    .map((label) => ({
      label,
      rows: rows.filter(
        ({ setting }) => settingGroupLabel(setting.name) === label,
      ),
    }))
    .filter((group) => group.rows.length > 0);
}

/** How a setting's value is entered. */
export type OtherSettingControl =
  | { kind: "none" }
  | { kind: "text"; placeholder?: string }
  | { kind: "list" }
  | {
      kind: "choice";
      choices: ReadonlyArray<{ value: string; label: string }>;
    };

export function otherSettingControl({
  forms,
  credential,
  readOnly,
}: OtherSetting): OtherSettingControl {
  if (readOnly !== undefined) return { kind: "none" };
  if (credential === true) return { kind: "text", placeholder: "@./file.txt" };
  if (forms.some(({ kind }) => kind === "list")) return { kind: "list" };
  if (
    forms.every(
      ({ kind, values }) => kind === "boolean" || values !== undefined,
    )
  )
    return {
      kind: "choice",
      choices: forms.flatMap(({ kind, values }) =>
        kind === "boolean"
          ? [
              { value: "true", label: "Yes (true)" },
              { value: "false", label: "No (false)" },
            ]
          : (values ?? []).map((value) => ({ value, label: value })),
      ),
    };
  return { kind: "text" };
}

/** A setting's value as text: a list one entry to a line, or `[]` where it
 * holds none. */
export function otherSettingText(value: ConfigSettingValue): string {
  if (Array.isArray(value) && value.length > 0 && !value.some(isBlock))
    return value.join("\n");
  return typeof value === "string" ? value : JSON.stringify(value);
}

function isBlock(value: ConfigSettingValue): boolean {
  return typeof value === "object" && value !== null;
}

/** Whether the file states the setting, itself or something inside it. */
export function isStated({ own, within }: OtherSettingRow): boolean {
  return [...(own === undefined ? [] : [own]), ...within].some(
    ({ source }) => source !== "default",
  );
}

/** What the field of `row` holds before an edit: the file's own value, blank
 * where it states none and for a credential. */
export function statedText(row: OtherSettingRow): string {
  return isStated(row) &&
    row.own?.value !== undefined &&
    row.setting.credential !== true
    ? otherSettingText(row.own.value)
    : "";
}

/** `edits` with the field of `row` holding `text`: no edit where the file
 * holds it already, and a removal where a stated setting's field is
 * emptied. */
export function withOtherSettingText(
  edits: OtherSettingEdits,
  row: OtherSettingRow,
  text: string,
): OtherSettingEdits {
  const { [row.setting.name]: _held, ...others } = edits;
  if (text === statedText(row)) return others;
  if (text.trim() !== "")
    return { ...others, [row.setting.name]: { typed: text } };
  return isStated(row) ? { ...others, [row.setting.name]: "default" } : others;
}

/** What an entered text gives a save, or what is wrong with it. */
type EnteredValue = { value: OtherSettingValue } | { problem: string };

const CREDENTIAL_PROBLEM =
  "Put the credential in a file of its own and enter that file's path here " +
  "with a leading @, such as @./file.txt.";

/** `text` as the setting's own type of value. */
export function enteredValue(
  { forms, credential }: OtherSetting,
  text: string,
): EnteredValue {
  if (credential === true)
    return /^@./.test(text.trim())
      ? { value: text.trim() }
      : { problem: CREDENTIAL_PROBLEM };
  if (forms.some(({ values }) => values?.includes(text) === true))
    return { value: text };
  if (
    forms.some(({ kind }) => kind === "boolean") &&
    (text === "true" || text === "false")
  )
    return { value: text === "true" };
  if (forms.some(({ kind }) => kind === "list")) {
    const lines = text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
    return { value: lines.length === 1 && lines[0] === "[]" ? [] : lines };
  }
  const integer = forms.find(({ kind }) => kind === "integer");
  if (integer !== undefined) {
    const { minimum = 0, maximum = Number.MAX_SAFE_INTEGER } = integer;
    const value = /^-?\d+$/.test(text.trim()) ? Number(text) : Number.NaN;
    return value >= minimum && value <= maximum
      ? { value }
      : {
          problem:
            integer.maximum === undefined
              ? `Enter a whole number, ${minimum} or more.`
              : `Enter a whole number from ${minimum} to ${maximum}.`,
        };
  }
  const longest = Math.max(
    ...forms.map(({ maxLength = Number.POSITIVE_INFINITY }) => maxLength),
  );
  return text.length <= longest
    ? { value: text }
    : { problem: `Enter at most ${longest} characters.` };
}

/** What a save sends for `edits`, and what is wrong with those it cannot
 * send, each by setting name. */
export function otherSettingsToSave(
  groups: ReadonlyArray<OtherSettingGroup>,
  edits: OtherSettingEdits,
): { values: OtherSettingValues; problems: Record<string, string> } {
  const values: OtherSettingValues = {};
  const problems: Record<string, string> = {};
  for (const { setting } of groups.flatMap(({ rows }) => rows)) {
    if (!Object.hasOwn(edits, setting.name)) continue;
    const edit = edits[setting.name];
    const entered: EnteredValue =
      edit === "default" ? { value: null } : enteredValue(setting, edit.typed);
    if ("problem" in entered) problems[setting.name] = entered.problem;
    else values[setting.name] = entered.value;
  }
  return { values, problems };
}

/** The block the setting `name` is in. */
function blockOf(name: string): string {
  return name.slice(0, name.lastIndexOf("."));
}

/** What the field of `row` says of the value it holds. */
export function otherSettingStanding(
  row: OtherSettingRow,
  edit: OtherSettingEdit | undefined,
): string {
  if (edit === "default" && row.setting.required === true)
    return (
      "Not saved yet. This setting has no default. Enter a value: a save is " +
      `refused while alcove.yaml has ${blockOf(row.setting.name)} without it.`
    );
  if (edit === "default")
    return "Not saved yet. Saving removes it from alcove.yaml, so the default applies.";
  if (edit !== undefined) return "Not saved yet.";
  const { own, setting } = row;
  if (isStated(row)) {
    if (setting.credential === true || own?.secret === "present")
      return "Set in alcove.yaml. The value is not shown.";
    return own?.source === "invitation"
      ? "Recorded from your partner's invitation."
      : "Set in alcove.yaml.";
  }
  return own?.value === undefined || setting.credential === true
    ? "Not set in alcove.yaml."
    : `Not set in alcove.yaml. The default is ${otherSettingText(own.value)}.`;
}

/** The line beside a closed section's label. */
export function otherSettingsSummary(
  rows: ReadonlyArray<OtherSettingRow>,
  edits: OtherSettingEdits,
  problems: Readonly<Record<string, string>>,
): string {
  const names = rows.map(({ setting }) => setting.name);
  if (names.some((name) => Object.hasOwn(problems, name)))
    return "A value needs correcting";
  const edited = names.filter((name) => Object.hasOwn(edits, name)).length;
  if (edited > 0)
    return `${edited} ${edited === 1 ? "change" : "changes"} not saved`;
  const stated = rows.filter(isStated).length;
  return stated === 0 ? "None set" : `${stated} set`;
}
