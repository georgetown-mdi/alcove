import type { Argv, Arguments } from "yargs";

import {
  CONFIG_SETTING_PROBLEM_TEXT,
  CONFIG_SHOW_OUTPUT_VERSION,
  type ConfigSettingValue,
  type ConfigShowOutput,
  type ConfigShowSetting,
} from "@alcove/cli-contract";
import { settingNames } from "@alcove/exchange-file/settingKinds";
import { whyNotChanged } from "@alcove/party-files/changeableSettings";
import { shownPath } from "@alcove/party-files/commandLine";
import { readConfigAsWritten } from "@alcove/party-files/configAsWritten";
import {
  configSettings,
  unlistedSettings,
} from "@alcove/party-files/configSettings";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";

import { DEFAULT_CONFIG_PATH } from "../config";
import { CONFIG_SHOW_DOC_URL } from "../docLinks";
import { addLoggingOptions, configFileFlag } from "../optionDefinitions";
import { asciiSafeJsonText } from "../util/jsonLine";
import { runOrExit } from "../util/exit";

import { singleValue } from "../util/flags";
import { configureLogging, logLevelFlag } from "../util/logging";

/**
 * A value as the listing shows it: text, a list or a block as JSON, escaped
 * once, so a tab reads `\t`, a backslash `\\`, and a character outside
 * printable ASCII `\uXXXX`.
 */
function shownValue(value: ConfigSettingValue): string {
  return typeof value === "string" ||
    (value !== null && typeof value === "object")
    ? asciiSafeJsonText(JSON.stringify(value))
    : String(value);
}

/** What the listing shows after a setting's key. */
function shownSetting(setting: ConfigShowSetting): string {
  if (setting.secret === "present") return "present (value not shown)";
  if (setting.secret === "absent") return "absent";
  if (setting.value === undefined) return "(not set)";
  const value = shownValue(setting.value);
  if (setting.source === "default") return `${value} (default)`;
  if (setting.source === "invitation")
    return `${value} (recorded from your partner's invitation)`;
  return value;
}

type Channel = ConnectionConfig["channel"];

const SERVER_HEADINGS: Readonly<Record<Channel, string>> = {
  sftp: "SFTP server",
  filedrop: "Shared folder",
  webrtc: "Coordination server and relays",
};

const WAITS_AND_RETRIES: ReadonlySet<string> = new Set(
  [
    "peer_timeout_ms",
    "inactivity_timeout_ms",
    "server_connect_timeout_ms",
    "max_reconnect_attempts",
    "poll_interval_ms",
    "connection_per_poll",
  ].map((option) => `connection.options.${option}`),
);

const EXCHANGE_HEADING = "Exchange";
const WAITS_HEADING = "Waiting and retries";
const DIRECTORY_HEADING = "Exchange directory (advanced)";
const KEY_STORE_HEADING = "Key in Vault";
const TERMS_HEADING = "Terms, which 'alcove config set' does not change";

/** The headings of the listing, in order: those of the quick exchange's help,
 * then one for the key store and one for the terms. */
function headings(channel: Channel): string[] {
  return [
    EXCHANGE_HEADING,
    SERVER_HEADINGS[channel],
    WAITS_HEADING,
    DIRECTORY_HEADING,
    KEY_STORE_HEADING,
    TERMS_HEADING,
  ];
}

/** The heading `key` is listed under. */
function headingOf(key: string, channel: Channel): string {
  if (whyNotChanged(settingName(key)) === "terms") return TERMS_HEADING;
  if (WAITS_AND_RETRIES.has(key)) return WAITS_HEADING;
  if (key.startsWith("connection.options")) return DIRECTORY_HEADING;
  if (key.startsWith("connection.")) return SERVER_HEADINGS[channel];
  return key.startsWith("key_store") ? KEY_STORE_HEADING : EXCHANGE_HEADING;
}

/** `key` without the place in a list, `[N]`, and what follows it. */
function settingName(key: string): string {
  return key.split("[")[0];
}

/** The lists shown as a count, last in the listing, and the words for one. */
const COUNTED_LISTS: ReadonlyArray<{
  name: string;
  counted: (count: number) => string;
}> = [
  {
    name: "linkage_terms.linkage_keys",
    counted: (count) => (count === 1 ? "1 key" : `${count} keys`),
  },
  {
    name: "standardization",
    counted: (count) =>
      `cleaning for ${count === 1 ? "1 field" : `${count} fields`}`,
  },
];

/** `settings` in the order of the configuration schema. */
function inSchemaOrder(
  settings: readonly ConfigShowSetting[],
): ConfigShowSetting[] {
  const places = new Map(settingNames().map((name, place) => [name, place]));
  const placeOf = (key: string): number => {
    const segments = settingName(key).split(".");
    for (let length = segments.length; length > 0; length -= 1) {
      const place = places.get(segments.slice(0, length).join("."));
      if (place !== undefined) return place;
    }
    return places.size;
  };
  return settings
    .map((setting) => ({ setting, place: placeOf(setting.key) }))
    .sort((a, b) => a.place - b.place)
    .map(({ setting }) => setting);
}

/** The line of one setting, and each problem on a line of its own under it. */
function settingLines(setting: ConfigShowSetting): string[] {
  return [
    `  ${sanitizeForDisplay(setting.key)}: ${shownSetting(setting)}`,
    ...(setting.problems ?? []).map(
      (problem) => `    Problem: ${CONFIG_SETTING_PROBLEM_TEXT[problem]}`,
    ),
  ];
}

/**
 * The lines of one of {@link COUNTED_LISTS}: how many entries `rows`, the
 * settings in it, belong to, then each of them that has a problem. A list the
 * file leaves out or leaves empty is the one line any setting is.
 */
function countedLines(
  name: string,
  counted: (count: number) => string,
  rows: readonly ConfigShowSetting[],
): string[] {
  const entries = new Set(
    rows
      .filter(({ key }) => key.startsWith(`${name}[`))
      .map(({ key }) => key.slice(name.length, key.indexOf("]"))),
  );
  if (entries.size === 0)
    return (
      rows.length > 0 ? rows : [{ key: name, source: "default" as const }]
    ).flatMap(settingLines);
  return [
    `  ${name}: ${counted(entries.size)}, listed only in the file and by --json`,
    ...rows
      .filter(({ problems }) => problems !== undefined)
      .flatMap(settingLines),
  ];
}

/**
 * The listing `alcove config show` prints for the configuration at
 * `configFile`: a line naming the file, then under each heading one line per
 * setting, those `alcove config set` takes and the file leaves out included.
 * The linkage keys and the cleaning are a count each.
 */
export function settingsListing(
  configFile: string,
  settings: readonly ConfigShowSetting[],
  channel: Channel,
): string {
  const isCounted = (key: string): boolean =>
    COUNTED_LISTS.some(({ name }) => settingName(key) === name);
  const listed = inSchemaOrder([
    ...settings,
    ...unlistedSettings(settings, channel),
  ]);
  const lines = [
    `Settings in config file ${shownPath(configFile)}:`,
    "Values are from the file unless marked.",
  ];
  for (const heading of headings(channel)) {
    const rows = listed
      .filter(
        ({ key }) => !isCounted(key) && headingOf(key, channel) === heading,
      )
      .flatMap(settingLines);
    if (heading === TERMS_HEADING)
      for (const { name, counted } of COUNTED_LISTS)
        rows.push(
          ...countedLines(
            name,
            counted,
            settings.filter(({ key }) => settingName(key) === name),
          ),
        );
    if (rows.length > 0) lines.push("", `${heading}:`, ...rows);
  }
  return lines.join("\n");
}

export function builder(cmd: Argv): Argv {
  return addLoggingOptions(
    cmd
      .usage(
        "Usage: $0 config show [--config-file FILE] [--json]\n\n" +
          "Print each setting of alcove.yaml with its value and where the\n" +
          "value comes from: the file, a default, or your partner's\n" +
          "invitation. The linkage keys and the cleaning are a count each;\n" +
          "the file and --json have them in full. A credential is shown as\n" +
          "present or absent, never its value. A problem with a setting,\n" +
          "such as a placeholder still in the file, is printed under it.\n" +
          "Reads no key file and no @path reference, and writes nothing.",
      )
      .epilog(`See ${CONFIG_SHOW_DOC_URL}`)
      .option("config-file", {
        type: "string",
        describe: `the configuration to show (default: ${DEFAULT_CONFIG_PATH})`,
      })
      .option("json", {
        type: "boolean",
        default: false,
        describe:
          "print one JSON line on stdout in place of the listing: each " +
          "setting's key, value, source, and problems",
      }),
  );
}

export async function handler(argv: Arguments): Promise<void> {
  let closeLogging: (() => void) | undefined;
  try {
    await runOrExit("config-show", async () => {
      const { close } = configureLogging({
        logLevel: logLevelFlag(argv),
        logFile: singleValue(argv, "log-file") as string | undefined,
        name: "config-show",
      });
      closeLogging = close;
      const configPath = configFileFlag(argv);
      const config = readConfigAsWritten(configPath);
      const settings = configSettings(config);
      if (argv["json"] === true) {
        const output: ConfigShowOutput = {
          version: CONFIG_SHOW_OUTPUT_VERSION,
          settings,
        };
        process.stdout.write(`${asciiSafeJsonText(JSON.stringify(output))}\n`);
        return;
      }
      const { channel } = config.spec.connection;
      process.stdout.write(
        `${settingsListing(configPath, settings, channel)}\n`,
      );
    });
  } finally {
    closeLogging?.();
  }
}
