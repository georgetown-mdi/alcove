import type { Argv, Arguments } from "yargs";

import {
  CONFIG_SETTING_PROBLEM_TEXT,
  CONFIG_SHOW_OUTPUT_VERSION,
  type ConfigSettingValue,
  type ConfigShowOutput,
  type ConfigShowSetting,
} from "@alcove/cli-contract";
import { readConfigAsWritten } from "@alcove/party-files/configAsWritten";
import { configSettings } from "@alcove/party-files/configSettings";
import { operatorSuppliedText } from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndRenderOperatorSuppliedText } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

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

/**
 * The listing `alcove config show` prints for the configuration at
 * `configFile`: a line naming the file, then one line per setting, each
 * problem on a line of its own under it.
 */
export function settingsListing(
  configFile: string,
  settings: readonly ConfigShowSetting[],
): string {
  const lines = [
    `Settings in config file ${redactAndRenderOperatorSuppliedText(
      operatorSuppliedText(configFile),
    )}:`,
  ];
  for (const setting of settings) {
    lines.push(
      `  ${sanitizeForDisplay(setting.key)}: ${shownSetting(setting)}`,
    );
    for (const problem of setting.problems ?? [])
      lines.push(`    Problem: ${CONFIG_SETTING_PROBLEM_TEXT[problem]}`);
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
          "invitation. A credential is shown as present or absent, never\n" +
          "its value. A problem with a setting, such as a placeholder still\n" +
          "in the file, is printed under it. Reads no key file and no\n" +
          "@path reference, and writes nothing.",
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
      const settings = configSettings(readConfigAsWritten(configPath));
      if (argv["json"] === true) {
        const output: ConfigShowOutput = {
          version: CONFIG_SHOW_OUTPUT_VERSION,
          settings,
        };
        process.stdout.write(`${asciiSafeJsonText(JSON.stringify(output))}\n`);
        return;
      }
      process.stdout.write(`${settingsListing(configPath, settings)}\n`);
    });
  } finally {
    closeLogging?.();
  }
}
