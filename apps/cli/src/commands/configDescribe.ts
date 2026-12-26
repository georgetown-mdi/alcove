import type { Argv, Arguments } from "yargs";

import {
  CONFIG_DESCRIBE_OUTPUT_VERSION,
  type ConfigDescribeOutput,
  type ConfigDescribeSetting,
  type ConfigSettingForm,
} from "@alcove/cli-contract";
import { settingForms } from "@alcove/core/config/settingKinds";

import { SETTING_HELP } from "../config/settingHelp";
import { CONFIG_DESCRIBE_DOC_URL } from "../docLinks";
import { addLoggingOptions } from "../optionDefinitions";
import { asciiSafeJsonText } from "../util/jsonLine";
import { runOrExit } from "../util/exit";
import { singleValue } from "../util/flags";
import { configureLogging, logLevelFlag } from "../util/logging";
import { changeableSettingNames, takesOnlyFileReference } from "./configSet";

/**
 * Every setting `alcove config set` changes, on any channel, in the order of
 * the configuration schema, each block before the settings in it.
 */
export function describedSettings(): ConfigDescribeSetting[] {
  return changeableSettingNames().map((key) => {
    const types = takesOnlyFileReference(key)
      ? [{ type: "fileReference" as const }]
      : settingForms(key.split(".")).map(
          ({ kind, ...limits }): ConfigSettingForm => ({
            type: kind,
            ...limits,
          }),
        );
    return {
      key,
      types,
      editable: types.some(
        ({ type }) => type !== "block" && type !== "entries",
      ),
      help: SETTING_HELP[key],
    };
  });
}

function shownRange({ minimum, maximum }: ConfigSettingForm): string {
  if (minimum === undefined)
    return maximum === undefined ? "" : `, at most ${maximum}`;
  return maximum === undefined
    ? `, at least ${minimum}`
    : ` from ${minimum} to ${maximum}`;
}

function choiceOf(values: readonly string[]): string {
  if (values.length < 3) return values.join(" or ");
  return `${values.slice(0, -1).join(", ")}, or ${values[values.length - 1]}`;
}

/** What the listing says a setting of `form` takes. */
function shownForm(form: ConfigSettingForm): string {
  switch (form.type) {
    case "text":
      if (form.values !== undefined) return choiceOf(form.values);
      return form.maxLength === undefined
        ? "text"
        : `text of at most ${form.maxLength} characters`;
    case "fileReference":
      return "@ and the path of the file that holds it";
    case "integer":
      return `a whole number${shownRange(form)}`;
    case "boolean":
      return "true or false";
    case "list":
      return "a list, such as [a, b]";
    case "entries":
      return "a list of entries";
    case "block":
      return "a block of settings";
  }
}

/**
 * The listing `alcove config describe` prints: the settings `alcove config set`
 * gives a value, then those it can only remove, each on a line with what it
 * takes and its help on the line under it.
 */
export function descriptionListing(
  settings: readonly ConfigDescribeSetting[],
): string {
  const linesOf = (editable: boolean): string[] =>
    settings
      .filter((setting) => setting.editable === editable)
      .flatMap(({ key, types, help }) => [
        `  ${key}: ${types.map(shownForm).join(", or ")}`,
        `    ${help}`,
      ]);
  return [
    "Settings to change with 'alcove config set NAME=VALUE':",
    ...linesOf(true),
    "",
    "Settings to remove whole with 'alcove config set --unset NAME', which is " +
      "refused where the configuration needs the setting, or to edit in " +
      "alcove.yaml:",
    ...linesOf(false),
  ].join("\n");
}

export function builder(cmd: Argv): Argv {
  return addLoggingOptions(
    cmd
      .usage(
        "Usage: $0 config describe [--json]\n\n" +
          "List the settings 'alcove config set' changes, each with what it\n" +
          "takes and what it does. Which of them a configuration takes\n" +
          "depends on its channel. Reads no file: 'alcove config show'\n" +
          "prints the values in your alcove.yaml.",
      )
      .epilog(`See ${CONFIG_DESCRIBE_DOC_URL}`)
      .option("json", {
        type: "boolean",
        default: false,
        describe:
          "print one JSON line on stdout in place of the listing: each " +
          "setting's key, types, help, and whether it can be given a value",
      }),
  );
}

export async function handler(argv: Arguments): Promise<void> {
  let closeLogging: (() => void) | undefined;
  try {
    await runOrExit("config-describe", async () => {
      const { close } = configureLogging({
        logLevel: logLevelFlag(argv),
        logFile: singleValue(argv, "log-file") as string | undefined,
        name: "config-describe",
      });
      closeLogging = close;
      const settings = describedSettings();
      if (argv["json"] === true) {
        const output: ConfigDescribeOutput = {
          version: CONFIG_DESCRIBE_OUTPUT_VERSION,
          settings,
        };
        process.stdout.write(`${asciiSafeJsonText(JSON.stringify(output))}\n`);
        return;
      }
      process.stdout.write(`${descriptionListing(settings)}\n`);
    });
  } finally {
    closeLogging?.();
  }
}
