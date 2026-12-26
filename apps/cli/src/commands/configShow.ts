import type { Argv, Arguments } from "yargs";

import {
  CONFIG_SETTING_PROBLEM_TEXT,
  CONFIG_SHOW_OUTPUT_VERSION,
  type ConfigSettingProblem,
  type ConfigSettingSource,
  type ConfigSettingValue,
  type ConfigShowOutput,
  type ConfigShowSetting,
} from "@alcove/cli-contract";
import { turnEntryWrittenIndexes } from "@alcove/connection-settings/connection";
import { payloadColumnWrittenIndexes } from "@alcove/linkage-terms/linkageTermsSchema";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { operatorSuppliedText } from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndRenderOperatorSuppliedText } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { keyNameForMessage } from "@alcove/untrusted-text/describeDecodeError";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import {
  SFTP_CREDENTIAL_SETTING_NAMES,
  settingsUnreadBy,
} from "@alcove/party-files/configFilePaths";
import { isCredentialSetting } from "@alcove/party-files/credentialSettings";
import { ownSettingNames } from "@alcove/party-files/ownSettings";

import { configPlaceholderFields, DEFAULT_CONFIG_PATH } from "../config";
import { readConfigAsWritten } from "../config/exchangeConfig";
import { CONFIG_SHOW_DOC_URL } from "../docLinks";
import {
  literalCredentials,
  type CredentialFields,
} from "../literalCredentials";
import { addLoggingOptions, configFileFlag } from "../optionDefinitions";
import { PROVISION_AUTH_SETTING_NAMES } from "../util/atSignRefs";
import { asciiSafeJsonText } from "../util/jsonLine";
import { runOrExit } from "../util/exit";

import { singleValue } from "../util/flags";
import { configureLogging, logLevelFlag } from "../util/logging";

/** One step into a document: a key of a mapping, or an index of a list. */
type Segment = string | number;

/** A setting of the document and the value it holds. */
interface Leaf {
  path: Segment[];
  value: unknown;
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The setting's key as it is printed: as the file spells it, `a.b[0].c`, each
 * name cut after a colon ({@link keyNameForMessage}) and otherwise as written,
 * so two settings can have one key. */
function keyOf(path: readonly Segment[]): string {
  return path
    .map((segment, index) => {
      if (typeof segment === "number") return `[${segment}]`;
      const name = keyNameForMessage(segment);
      return index === 0 ? name : `.${name}`;
    })
    .join("");
}

/**
 * Whether the mapping at `path` is one setting rather than a block: a
 * transform's `params` and the connection's `provider_options`, whose keys
 * are free-form.
 */
function isWholeSetting(path: readonly Segment[]): boolean {
  return (
    path[path.length - 1] === "params" ||
    keyOf(path) === "connection.provider_options"
  );
}

/**
 * Every setting under `value`: a mapping is entered key by key, a list
 * holding a mapping or a list is entered entry by entry, and anything else,
 * a list of plain values included, is one setting.
 */
function leavesOf(value: unknown, path: Segment[], into: Leaf[]): Leaf[] {
  if (isMapping(value) && !isWholeSetting(path)) {
    const entries = Object.entries(value);
    if (entries.length === 0) into.push({ path, value });
    for (const [key, item] of entries) leavesOf(item, [...path, key], into);
    return into;
  }
  if (
    Array.isArray(value) &&
    value.some((item) => isMapping(item) || Array.isArray(item))
  ) {
    value.forEach((item, index) => leavesOf(item, [...path, index], into));
    return into;
  }
  into.push({ path, value });
  return into;
}

/** Whether the document states a value at `path`. */
function states(document: unknown, path: readonly Segment[]): boolean {
  let node = document;
  for (const segment of path) {
    if (typeof segment === "number") {
      if (!Array.isArray(node) || segment >= node.length) return false;
      node = node[segment];
    } else {
      if (!isMapping(node) || !Object.hasOwn(node, segment)) return false;
      node = node[segment];
    }
  }
  return node !== undefined;
}

/** The list at `keys` in `document`, or `undefined` where it holds none. */
function listAt(
  document: unknown,
  keys: readonly string[],
): unknown[] | undefined {
  let node = document;
  for (const key of keys) {
    if (!isMapping(node) || !Object.hasOwn(node, key)) return undefined;
    node = node[key];
  }
  return Array.isArray(node) ? node : undefined;
}

/**
 * The lists of mappings the configuration reads to a different number of
 * entries than the file wrote, with each read entry's written index as core
 * reads it: a `turn` entry joining several urls with commas reads to one
 * entry each, and a repeated payload column reads to the first.
 */
const REREAD_LISTS: ReadonlyArray<{
  keys: readonly string[];
  writtenIndexes: (written: readonly unknown[]) => number[];
}> = [
  { keys: ["connection", "turn"], writtenIndexes: turnEntryWrittenIndexes },
  {
    keys: ["linkage_terms", "payload", "send"],
    writtenIndexes: payloadColumnWrittenIndexes,
  },
  {
    keys: ["linkage_terms", "payload", "receive"],
    writtenIndexes: payloadColumnWrittenIndexes,
  },
];

/** A list of the document that reads to other entries than it wrote. */
interface RereadList {
  keys: readonly string[];
  /** The written index of each entry the list reads to. */
  indexes: readonly number[];
}

/** Each list of the document that is one of {@link REREAD_LISTS}. */
function rereadListsOf(document: unknown): RereadList[] {
  const found: RereadList[] = [];
  for (const { keys, writtenIndexes } of REREAD_LISTS) {
    const written = listAt(document, keys);
    if (written !== undefined)
      found.push({ keys, indexes: writtenIndexes(written) });
  }
  return found;
}

/**
 * The path in the document as the file writes it of the setting at `path` in
 * the configuration as read: where `path` is within an entry of one of
 * `lists`, the index is the written entry's.
 */
function writtenPath(
  lists: readonly RereadList[],
  path: readonly Segment[],
): Segment[] {
  for (const { keys, indexes } of lists) {
    const index = path[keys.length];
    if (typeof index !== "number" || !keys.every((key, at) => path[at] === key))
      continue;
    const origin = indexes[index];
    return origin === undefined
      ? [...path]
      : [...keys, origin, ...path.slice(keys.length + 1)];
  }
  return [...path];
}

/**
 * Whether the setting at `path` holds a secret value: a credential of the
 * connection ({@link isCredentialSetting}), the connection's
 * `provider_options`, whose values reach the transport as written, and the
 * shared secret.
 */
function holdsSecret(path: readonly Segment[]): boolean {
  const key = keyOf(path);
  return (
    isCredentialSetting(
      path.filter((segment): segment is string => typeof segment === "string"),
    ) ||
    key === "connection.provider_options" ||
    key === "authentication.shared_secret"
  );
}

/**
 * The settings an acceptance records from the partner's invitation: the
 * relay it names, and the `deduplicate` it declares for the partner's side.
 */
function recordedFromInvitation(path: readonly Segment[]): boolean {
  return (
    path[0] === "expected_partner_deduplicate" ||
    (path[0] === "connection" && path[1] === "invitation_relay")
  );
}

/** Whether the problem a check names at `field` is one of `key`'s. */
function isWithin(field: string, key: string): boolean {
  return (
    field === key || field.startsWith(`${key}.`) || field.startsWith(`${key}[`)
  );
}

/** The problems the checks below find by key, each at a key the schema names,
 * which holds no colon. A placeholder is found in a setting's own value.
 * A `server.provision` block with `mode: create` is not reported unread:
 * removing its `mode` alone leaves a block whose endpoint every run calls. */
function problemsByKey(
  spec: ExchangeSpec,
  injectedKeys: readonly string[],
): Array<{ field: string; problem: ConfigSettingProblem }> {
  const found: Array<{ field: string; problem: ConfigSettingProblem }> = [];
  const server = (spec.connection as { server?: CredentialFields }).server;
  for (const { configField } of literalCredentials(server))
    found.push({ field: configField, problem: "typedCredential" });
  for (const key of injectedKeys)
    found.push({ field: `authentication.${key}`, problem: "ignored" });
  const provisionAuth: string[] = Object.values(PROVISION_AUTH_SETTING_NAMES);
  for (const field of settingsUnreadBy(spec, {}))
    if (!provisionAuth.includes(field))
      found.push({ field, problem: "unread" });
  return found;
}

/**
 * Every setting of the configuration at `configFile`, read as `alcove
 * exchange` reads it: each the file states, in the order the configuration
 * schema reads them, then each credential the channel signs in with and each
 * of this party's own settings ({@link ownSettingNames}), where the file does
 * not state it. A credential's value is never in it.
 *
 * @throws {OperatorConfigError} where the file is missing, cannot be read or
 *   parsed, or is not a valid configuration, naming the file and the cause.
 */
export function configSettings(configFile: string): ConfigShowSetting[] {
  const { document, spec, injectedAuth } = readConfigAsWritten(configFile);
  const asWritten = snakeizeKeys(document);
  const rereadLists = rereadListsOf(asWritten);
  const settings: ConfigShowSetting[] = [];
  const holdingPlaceholder = new Set<ConfigShowSetting>();
  const setting = (
    path: readonly Segment[],
    source: ConfigSettingSource,
    value: unknown,
  ): ConfigShowSetting => ({
    key: keyOf(path),
    source,
    ...(holdsSecret(path)
      ? { secret: value === undefined ? "absent" : "present" }
      : value !== undefined && { value: value as ConfigSettingValue }),
  });
  const leaves: Leaf[] = [];
  const injected: Leaf[] = injectedAuth.map(({ key, value }) => ({
    path: ["authentication", key],
    value,
  }));
  let injectedPlaced = injected.length === 0;
  for (const [key, value] of Object.entries(
    snakeizeKeys(spec) as Record<string, unknown>,
  )) {
    if (key !== "authentication" || injectedPlaced) {
      leavesOf(value, [key], leaves);
      continue;
    }
    if (!isMapping(value) || Object.keys(value).length > 0)
      leavesOf(value, [key], leaves);
    leaves.push(...injected);
    injectedPlaced = true;
  }
  if (!injectedPlaced) leaves.push(...injected);
  for (const leaf of leaves) {
    const source: ConfigSettingSource = injected.includes(leaf)
      ? "file"
      : !states(asWritten, writtenPath(rereadLists, leaf.path))
        ? "default"
        : recordedFromInvitation(leaf.path)
          ? "invitation"
          : "file";
    const shown = setting(leaf.path, source, leaf.value);
    settings.push(shown);
    if (
      !injected.includes(leaf) &&
      configPlaceholderFields(leaf.value, []).length > 0
    )
      holdingPlaceholder.add(shown);
  }
  const listed = (key: string): boolean =>
    settings.some((shown) => isWithin(shown.key, key));
  const channel = spec.connection.channel;
  const unstated = [
    ...(channel === "sftp" ? Object.values(SFTP_CREDENTIAL_SETTING_NAMES) : []),
    ...ownSettingNames(channel),
  ];
  for (const key of unstated)
    if (!listed(key))
      settings.push(setting(key.split("."), "default", undefined));
  const problems = problemsByKey(
    spec,
    injectedAuth.map(({ key }) => key),
  );
  return settings.map((shown) => {
    if (shown.source === "default") return shown;
    const own = problems
      .filter(({ field }) => isWithin(field, shown.key))
      .map(({ problem }) => problem);
    if (holdingPlaceholder.has(shown)) own.unshift("placeholder");
    return own.length === 0 ? shown : { ...shown, problems: [...new Set(own)] };
  });
}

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
      const settings = configSettings(configPath);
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
