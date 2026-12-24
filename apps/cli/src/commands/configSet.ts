import type { Argv, Arguments } from "yargs";

import {
  IGNORE_FILES_OLDER_THAN_INFINITE,
  MAX_RECONNECT_ATTEMPTS,
} from "@alcove/connection-settings/connection";
import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import { snakeizeKey } from "@alcove/document-schema/camelizeKeys";
import { operatorSuppliedText } from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndRenderOperatorSuppliedText } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import type {
  ConnectionConfig,
  FileSyncOptions,
} from "@alcove/connection-settings/connection";
import type { KeyStoreConfig } from "@alcove/core/config/keyStore";

import { DEFAULT_CONFIG_PATH } from "../config";
import { isCredentialSetting } from "../config/credentialSettings";
import { configFileRefusal } from "../config/persist";
import {
  pathsNameOneFile,
  pathToWriteInConfigFile,
  referencesNameOneFile,
  savedPathProblem,
} from "../config/configFilePaths";
import {
  changesPartnerTerms,
  persistOwnSettings,
  readTermsFile,
  TERMS_BLOCK_NAMES,
  type SettingChange,
  type SettingEdit,
  type SettingValue,
} from "../config/settingsEdit";
import { OWN_SETTINGS_DOC_URL, TERMS_CHANGE_DOC_URL } from "../docLinks";
import { DEFAULT_KEY_FILE_HELP } from "../keyFile";
import {
  addKeyStoreOptions,
  KEY_STORE_FLAGS,
  KEY_STORE_IMPLIED_FIELDS,
  keyStoreFromFlags,
} from "../keyStoreOptions";
import {
  addConnectionTuningOptions,
  addCsvDelimiterOption,
  addFileHandlingOptions,
  addLoggingOptions,
  configFileFlag,
  warnConnectionPerPollShortInterval,
  warnLowPollingFrequency,
} from "../optionDefinitions";
import { warnOnIdentityDivergence } from "../signingIdentityDivergence";
import { runOrExit } from "../util/exit";
import {
  csvDelimiterFlag,
  durationFlagMs,
  durationFlagSeconds,
  MAX_TIMEOUT_SECONDS,
  nonNegativeIntFlag,
  singleValue,
  windowFlagSeconds,
} from "../util/flags";
import { configureLogging, logLevelFlag } from "../util/logging";
import { declarePositionals } from "../util/positionals";
import { vaultKeyStore } from "../vaultKeyStore";

import {
  identityFileChangeNotice,
  readGivenIdentity,
  refuseUnloadedReplacement,
} from "./configSetIdentity";

/** The command as an operator types it. */
const CONFIG_SET_INVOCATION = "alcove config set";

type Channel = ConnectionConfig["channel"];

const IDENTITY_FILE_KEY = "signing.identity_file";

const EVERY_CHANNEL: readonly Channel[] = ["sftp", "filedrop", "webrtc"];
const SHARED_FOLDER_CHANNELS: readonly Channel[] = ["sftp", "filedrop"];

/** One of this party's own settings that `alcove config set` writes. */
interface OwnSetting {
  /**
   * The name `--unset` takes: the flag without its dashes for a setting that
   * has a flag, otherwise the key path.
   */
  name: string;
  keyPath: readonly string[];
  channels: readonly Channel[];
  /** A flagged setting's value from the command line, in the file's units. */
  fromFlag?: (argv: Arguments) => SettingValue | undefined;
  /** A setting with no flag: its value from the text after `KEY=`. */
  fromText?: (text: string) => SettingValue;
  /** What a setting with no flag takes, for the help. */
  textHelp?: string;
  /**
   * A local path, or an `@path` reference, given relative to the working
   * directory and written to name the same file from the file's folder.
   */
  localPath?: "path" | "reference";
}

/**
 * `value` as `setting` writes it into the configuration file `configPath`,
 * and for a local path, why it is not portable, if it is not, and which
 * stated value names the same file.
 */
function writtenValue(
  configPath: string,
  setting: OwnSetting,
  value: SettingValue | undefined,
): Pick<SettingEdit, "value" | "savedPathProblem" | "namesStatedValue"> {
  if (typeof value !== "string" || setting.localPath === undefined)
    return { value };
  if (setting.localPath === "path") {
    const saved = pathToWriteInConfigFile(
      configPath,
      settingLabel(setting),
      value,
    );
    return {
      value: saved.written,
      savedPathProblem: savedPathProblem(saved),
      namesStatedValue: (stated) =>
        typeof stated === "string" &&
        pathsNameOneFile(stated, configPath, value),
    };
  }
  if (!value.startsWith("@") || value.length === 1) return { value };
  const saved = pathToWriteInConfigFile(
    configPath,
    settingLabel(setting),
    value.slice(1),
    value,
  );
  return {
    value: `@${saved.written}`,
    savedPathProblem: savedPathProblem(saved),
    namesStatedValue: (stated) =>
      typeof stated === "string" &&
      referencesNameOneFile(stated, configPath, value),
  };
}

const optionKey = (key: string): readonly string[] => [
  "connection",
  "options",
  key,
];

function flagged(
  flag: string,
  keyPath: readonly string[],
  channels: readonly Channel[],
  fromFlag: (argv: Arguments) => SettingValue | undefined,
): OwnSetting {
  return { name: flag, keyPath, channels, fromFlag };
}

function keyed(
  keyPath: readonly string[],
  channels: readonly Channel[],
  textHelp: string,
  fromText: (text: string) => SettingValue = (text) => text,
): OwnSetting {
  return { name: keyPath.join("."), keyPath, channels, fromText, textHelp };
}

const toggle =
  (flag: string) =>
  (argv: Arguments): boolean | undefined =>
    argv[flag] as boolean | undefined;

const text =
  (flag: string) =>
  (argv: Arguments): string | undefined =>
    singleValue(argv, flag) as string | undefined;

const timeoutMs =
  (flag: string) =>
  (argv: Arguments): number | undefined => {
    const seconds = durationFlagSeconds(argv, flag, MAX_TIMEOUT_SECONDS);
    return seconds === undefined ? undefined : seconds * 1000;
  };

function wholeDays(value: string): number {
  if (!/^\d+$/.test(value.trim()))
    throw new UsageError(
      "authentication.token_max_age_days takes a whole number of days, " +
        "for example authentication.token_max_age_days=90.",
    );
  return Number(value.trim());
}

function trueOrFalse(key: string): (value: string) => boolean {
  return (value) => {
    const word = value.trim();
    if (word === "true" || word === "false") return word === "true";
    throw new UsageError(
      `${key} takes true or false, for example ${key}=false.`,
    );
  };
}

/** A list given as its entries separated by commas; empty is an empty list. */
function commaList(value: string): string[] {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

/** The fields of the `key_store` block, one per Vault flag. */
const KEY_STORE_SETTINGS: readonly OwnSetting[] = KEY_STORE_FLAGS.map(
  ({ flag, keyPath }) => ({
    ...flagged(flag, ["key_store", ...keyPath], EVERY_CHANNEL, text(flag)),
    ...(keyPath.at(-1) === "service_account_token" && {
      localPath: "reference" as const,
    }),
  }),
);

/** The whole `key_store` block, which only `--unset key_store` names. */
const KEY_STORE_BLOCK: OwnSetting = {
  name: "key_store",
  keyPath: ["key_store"],
  channels: EVERY_CHANNEL,
};

const isKeyStoreField = (setting: OwnSetting): boolean =>
  KEY_STORE_SETTINGS.includes(setting);

/**
 * Every setting `alcove config set` writes. An allowlist: a key not here is
 * refused, by the category {@link refusalFor} names.
 */
const OWN_SETTINGS: readonly OwnSetting[] = [
  flagged(
    "connection-timeout",
    optionKey("server_connect_timeout_ms"),
    EVERY_CHANNEL,
    timeoutMs("connection-timeout"),
  ),
  flagged(
    "peer-timeout",
    optionKey("peer_timeout_ms"),
    EVERY_CHANNEL,
    timeoutMs("peer-timeout"),
  ),
  flagged(
    "inactivity-timeout",
    optionKey("inactivity_timeout_ms"),
    EVERY_CHANNEL,
    timeoutMs("inactivity-timeout"),
  ),
  flagged(
    "polling-frequency",
    optionKey("poll_interval_ms"),
    SHARED_FOLDER_CHANNELS,
    (argv) => durationFlagMs(argv, "polling-frequency"),
  ),
  flagged(
    "max-reconnect-attempts",
    optionKey("max_reconnect_attempts"),
    EVERY_CHANNEL,
    (argv) =>
      nonNegativeIntFlag(
        argv,
        "max-reconnect-attempts",
        MAX_RECONNECT_ATTEMPTS,
      ),
  ),
  flagged(
    "retain-files",
    optionKey("retain_files"),
    SHARED_FOLDER_CHANNELS,
    toggle("retain-files"),
  ),
  flagged(
    "timestamp-in-filename",
    optionKey("timestamp_in_filename"),
    SHARED_FOLDER_CHANNELS,
    toggle("timestamp-in-filename"),
  ),
  flagged(
    "lockless-rendezvous",
    optionKey("lockless_rendezvous"),
    SHARED_FOLDER_CHANNELS,
    toggle("lockless-rendezvous"),
  ),
  flagged(
    "peer-id",
    optionKey("peer_id"),
    SHARED_FOLDER_CHANNELS,
    text("peer-id"),
  ),
  flagged(
    "ignore-files-older-than",
    optionKey("ignore_files_older_than_ms"),
    SHARED_FOLDER_CHANNELS,
    (argv) => {
      const window = windowFlagSeconds(
        argv,
        "ignore-files-older-than",
        MAX_TIMEOUT_SECONDS,
      );
      return window === undefined || window === IGNORE_FILES_OLDER_THAN_INFINITE
        ? window
        : window * 1000;
    },
  ),
  flagged(
    "write-without-renaming",
    optionKey("write_without_renaming"),
    SHARED_FOLDER_CHANNELS,
    toggle("write-without-renaming"),
  ),
  flagged(
    "connection-per-poll",
    optionKey("connection_per_poll"),
    ["sftp"],
    toggle("connection-per-poll"),
  ),
  keyed(
    optionKey("unexpected_files"),
    SHARED_FOLDER_CHANNELS,
    "error, warn, or ignore",
  ),
  keyed(
    ["connection", "allowed_relays"],
    ["webrtc"],
    "relay hosts separated by commas, such as " +
      "relay.example.org,relay.example.org:443; an empty value keeps no relay",
    commaList,
  ),
  keyed(
    ["connection", "server", "secure"],
    ["webrtc"],
    "false for a coordination server reached without TLS, or true",
    trueOrFalse("connection.server.secure"),
  ),
  flagged("csv-delimiter", ["csv_delimiter"], EVERY_CHANNEL, (argv) =>
    csvDelimiterFlag(argv) === undefined
      ? undefined
      : String(argv["csv-delimiter"]),
  ),
  flagged(
    "include-matching-key",
    ["include_matching_key"],
    EVERY_CHANNEL,
    toggle("include-matching-key"),
  ),
  keyed(["include_own_columns"], EVERY_CHANNEL, "disclosed or all"),
  keyed(
    ["retention_disposition"],
    EVERY_CHANNEL,
    "where you file your copy of each exchange record",
  ),
  keyed(
    ["authentication", "token_max_age_days"],
    EVERY_CHANNEL,
    "a whole number of days",
    wholeDays,
  ),
  keyed(
    ["signing", "mode"],
    EVERY_CHANNEL,
    "none, session-derived, or certificate",
  ),
  flagged(
    "partner-fingerprint",
    ["signing", "partner_fingerprint"],
    EVERY_CHANNEL,
    text("partner-fingerprint"),
  ),
  {
    ...flagged(
      "identity-file",
      ["signing", "identity_file"],
      EVERY_CHANNEL,
      text("identity-file"),
    ),
    localPath: "path",
  },
  ...KEY_STORE_SETTINGS,
  KEY_STORE_BLOCK,
];

/**
 * The key of each setting `alcove config set` writes on `channel`, but the
 * fields of the optional `key_store` block.
 */
export function ownSettingKeys(channel: Channel): string[] {
  return OWN_SETTINGS.filter(
    (setting) =>
      setting.channels.includes(channel) &&
      setting !== KEY_STORE_BLOCK &&
      !isKeyStoreField(setting),
  ).map((setting) => setting.keyPath.join("."));
}

type RefusalCategory =
  "credential" | "secret" | "terms" | "path" | "key-store" | "other";

/**
 * The flags other commands take that name a setting this command refuses by
 * category. Declared hidden, so each is refused with its category's reason
 * rather than as an unknown option.
 */
const REFUSED_FLAGS: Readonly<Record<string, RefusalCategory>> = {
  "server-password": "credential",
  "server-private-key": "credential",
  "server-private-key-passphrase": "credential",
  "server-provision-bearer": "credential",
  "server-provision-username": "credential",
  "server-provision-password": "credential",
  identity: "terms",
  "linkage-strategy": "terms",
  "outbound-path": "path",
};

/** The block of the terms each flag in {@link REFUSED_FLAGS} refused as terms sets. */
const TERMS_FLAG_BLOCKS: Readonly<Record<string, string>> = {
  identity: "linkage_terms",
  "linkage-strategy": "linkage_terms",
};

const TERMS_BLOCKS = new Set([
  "linkage_terms",
  "metadata",
  "standardization",
  "expected_partner_deduplicate",
]);

const FOLDER_PATH_KEYS = new Set([
  "connection.path",
  "connection.inbound_path",
  "connection.outbound_path",
  "connection.server.path",
  "connection.server.inbound_path",
  "connection.server.outbound_path",
]);

/** The category a key this command does not write is refused by. */
function keyCategory(keyPath: readonly string[]): RefusalCategory {
  const [top, second] = keyPath;
  if (top === "key_store") return "key-store";
  if (
    top === "authentication" &&
    (second === "shared_secret" || second === "expires")
  )
    return "secret";
  if (TERMS_BLOCKS.has(top)) return "terms";
  if (top !== "connection") return "other";
  if (isCredentialSetting(keyPath)) return "credential";
  return FOLDER_PATH_KEYS.has(keyPath.join(".")) ? "path" : "other";
}

/** The block of the terms `name`, a key or a `--` flag, belongs to. */
function termsBlockOf(name: string): string {
  if (name.startsWith("--")) {
    const flag = name.slice(2);
    return Object.hasOwn(TERMS_FLAG_BLOCKS, flag)
      ? TERMS_FLAG_BLOCKS[flag]
      : flag;
  }
  return keyPathOf(name)[0];
}

/** The refusal of `name`, a key or a flag, by its category. */
function refusalFor(category: RefusalCategory, name: string): UsageError {
  switch (category) {
    case "credential":
      return new UsageError(
        `${name} is a credential, which ${CONFIG_SET_INVOCATION} does not ` +
          "write. Put the credential in a file and name it in alcove.yaml " +
          "as an @path reference.",
      );
    case "secret":
      return new UsageError(
        `${name} is not set in alcove.yaml: the shared secret and its ` +
          "expiry are kept in the key file, and Alcove rotates them.",
      );
    case "terms": {
      const block = termsBlockOf(name);
      return new UsageError(
        `${name} is part of the terms you agree with your partner, which ` +
          ((TERMS_BLOCK_NAMES as ReadonlyArray<string>).includes(block)
            ? `${CONFIG_SET_INVOCATION} changes only as a whole block. ` +
              `Change the terms in alcove.yaml, or give the ${block} block ` +
              "with --terms-file"
            : `${CONFIG_SET_INVOCATION} does not change. Change the terms ` +
              "in alcove.yaml") +
          `, then run alcove terms update: ${TERMS_CHANGE_DOC_URL}`,
      );
    }
    case "path":
      return new UsageError(
        `${name} names a path, which ${CONFIG_SET_INVOCATION} does not ` +
          "change. Edit it in alcove.yaml.",
      );
    case "key-store":
      return new UsageError(
        `${name} is part of the key_store block, which ` +
          `${CONFIG_SET_INVOCATION} writes only from the Vault flags, such ` +
          "as --vault-address URL. Give those flags, or --unset key_store " +
          "to remove the block.",
      );
    case "other":
      return new UsageError(
        `${name} is not a setting ${CONFIG_SET_INVOCATION} changes. Edit it ` +
          `in alcove.yaml, or run ${CONFIG_SET_INVOCATION} --help for the ` +
          "settings it changes.",
      );
  }
}

function keyPathOf(key: string): string[] {
  return key.split(".").map((segment) => snakeizeKey(segment));
}

function settingAt(keyPath: readonly string[]): OwnSetting | undefined {
  const joined = keyPath.join(".");
  return OWN_SETTINGS.find((setting) => setting.keyPath.join(".") === joined);
}

/** A setting given as `KEY=VALUE`, or the refusal of it. */
function keyedRequest(token: string): {
  setting: OwnSetting;
  value: SettingValue;
} {
  const equals = token.indexOf("=");
  // The token is not echoed: it may be a value pasted on its own.
  if (equals <= 0)
    throw new UsageError(
      "An argument you gave is not a KEY=VALUE setting. Give KEY=VALUE, " +
        "such as retention_disposition=TEXT, or a setting flag, such as " +
        "--polling-frequency 5s.",
    );
  const key = token.slice(0, equals);
  const setting = settingAt(keyPathOf(key));
  if (setting === undefined) throw refusalFor(keyCategory(keyPathOf(key)), key);
  if (setting.fromText === undefined && setting.fromFlag === undefined)
    throw refusalFor(keyCategory(setting.keyPath), key);
  if (setting.fromText === undefined)
    throw new UsageError(
      `${key} is set with --${setting.name}, not as KEY=VALUE: for ` +
        `example, ${CONFIG_SET_INVOCATION} --${setting.name} VALUE.`,
    );
  return { setting, value: setting.fromText(token.slice(equals + 1)) };
}

/** The setting `--unset NAME` removes, or the refusal of NAME. */
function unsetRequest(given: string): OwnSetting {
  const name = given.replace(/^--/, "");
  const byName = OWN_SETTINGS.find((setting) => setting.name === name);
  if (byName !== undefined) return byName;
  const category = Object.hasOwn(REFUSED_FLAGS, name)
    ? REFUSED_FLAGS[name]
    : undefined;
  if (category !== undefined) throw refusalFor(category, `--${name}`);
  const keyPath = keyPathOf(name);
  const byKey = settingAt(keyPath);
  if (byKey !== undefined)
    throw new UsageError(
      `--unset takes ${byKey.name} for ${byKey.keyPath.join(".")}: ` +
        `${CONFIG_SET_INVOCATION} --unset ${byKey.name}.`,
    );
  throw refusalFor(keyCategory(keyPath), name);
}

function listOf(value: unknown): string[] {
  if (value === undefined) return [];
  return (Array.isArray(value) ? value : [value]).map(String);
}

interface SettingRequest {
  setting: OwnSetting;
  value: SettingValue | undefined;
}

/**
 * The settings the command line asks to set or remove, after every refusal
 * that needs no file: a refused flag or key, a key given in place of its
 * flag, a setting given twice, and no setting at all.
 */
function requestedSettings(
  argv: Arguments,
  { termsGiven }: { termsGiven: boolean },
): SettingRequest[] {
  for (const [flag, category] of Object.entries(REFUSED_FLAGS))
    if (argv[flag] !== undefined) throw refusalFor(category, `--${flag}`);
  const requests: SettingRequest[] = [];
  for (const setting of OWN_SETTINGS) {
    const value = setting.fromFlag?.(argv);
    if (value !== undefined) requests.push({ setting, value });
  }
  for (const token of listOf(argv["settings"]))
    requests.push(keyedRequest(token));
  for (const name of listOf(argv["unset"]))
    requests.push({ setting: unsetRequest(name), value: undefined });
  const seen = new Set<string>();
  for (const { setting } of requests) {
    if (seen.has(setting.name))
      throw new UsageError(
        `${setting.name} is given more than once; give each setting once.`,
      );
    seen.add(setting.name);
  }
  if (
    seen.has(KEY_STORE_BLOCK.name) &&
    requests.some(({ setting }) => isKeyStoreField(setting))
  )
    throw new UsageError(
      "--unset key_store removes the block the Vault flags write, so the " +
        "two cannot be given together. Give one or the other.",
    );
  if (requests.length === 0 && !termsGiven)
    throw new UsageError(
      `${CONFIG_SET_INVOCATION} was given no setting to change. Give a ` +
        "setting flag, such as --polling-frequency 5s, a KEY=VALUE for a " +
        "setting with no flag, --unset NAME, or --terms-file FILE.",
    );
  return requests;
}

function settingLabel(setting: OwnSetting): string {
  return setting.fromFlag === undefined ? setting.name : `--${setting.name}`;
}

/**
 * The edit that writes `value` to `setting` in the configuration file
 * `configPath`, as this command makes it.
 */
function settingEdit(
  configPath: string,
  setting: OwnSetting,
  value: SettingValue | undefined,
): SettingEdit {
  return {
    keyPath: setting.keyPath,
    label: settingLabel(setting),
    ...writtenValue(configPath, setting, value),
  };
}

/**
 * The edits `alcove config set --identity-file IDENTITY_FILE
 * signing.mode=certificate` makes, for another command that turns signing on
 * through the same write ({@link persistOwnSettings}) to the configuration file
 * `configPath`; with no `identityFile`, those of `alcove config set
 * signing.mode=certificate`, which keeps the identity file the file names.
 */
export function signingIdentityEdits(
  configPath: string,
  identityFile: string | undefined,
): SettingEdit[] {
  const edit = (keyPath: readonly string[], value: string): SettingEdit => {
    const setting = settingAt(keyPath);
    if (setting === undefined)
      throw new InternalConsistencyError(
        `internal error: ${CONFIG_SET_INVOCATION} has no setting at ` +
          keyPath.join("."),
      );
    return settingEdit(configPath, setting, value);
  };
  return [
    ...(identityFile !== undefined
      ? [edit(["signing", "identity_file"], identityFile)]
      : []),
    edit(["signing", "mode"], "certificate"),
  ];
}

function refuseOffChannel(
  configPath: string,
  setting: OwnSetting,
  channel: Channel,
): void {
  if (setting.channels.includes(channel)) return;
  const channels = setting.channels.join(" and ");
  throw configFileRefusal(
    configPath,
    `uses the ${channel} channel, and ${settingLabel(setting)} applies ` +
      `only to ${channels}. Nothing was written.`,
  );
}

function shownValue(value: unknown): string {
  if (value === undefined) return "(not set)";
  return typeof value === "string" || Array.isArray(value)
    ? JSON.stringify(value)
    : String(value);
}

function changeLine(change: SettingChange): string {
  const removesBlock =
    change.after === undefined &&
    typeof change.before === "object" &&
    change.before !== null &&
    !Array.isArray(change.before);
  if (removesBlock)
    return sanitizeForDisplay(`  ${change.keyPath.join(".")}: removed`);
  const after =
    change.after === undefined
      ? "(not set; the default applies)"
      : shownValue(change.after);
  return sanitizeForDisplay(
    `  ${change.keyPath.join(".")}: ${shownValue(change.before)} -> ${after}`,
  );
}

const KEY_FORM_HELP = OWN_SETTINGS.filter(
  (setting) => setting.textHelp !== undefined,
)
  .map((setting) => `${setting.name} (${setting.textHelp ?? ""})`)
  .join("; ");

/**
 * The edits writing `backend` and `auth.method` beside the Vault flags.
 * Where the file states no block yet, flags that do not name a whole one
 * are refused first, by flag.
 */
function impliedKeyStoreEdits(
  argv: Arguments,
  requests: readonly SettingRequest[],
  stated: KeyStoreConfig | undefined,
): SettingEdit[] {
  const setsField = requests.some(
    ({ setting, value }) => isKeyStoreField(setting) && value !== undefined,
  );
  if (!setsField) return [];
  if (stated === undefined) keyStoreFromFlags(argv);
  return KEY_STORE_IMPLIED_FIELDS.map(({ keyPath, value }) => ({
    keyPath: ["key_store", ...keyPath],
    label: ["key_store", ...keyPath].join("."),
    value,
  }));
}

function shownLocation(keyStore: KeyStoreConfig): string {
  return redactAndRenderOperatorSuppliedText(
    operatorSuppliedText(vaultKeyStore(keyStore).location),
  );
}

/**
 * What the operator is told where the edit sets, removes, or points the
 * `key_store` block at another secret. A removal or a new secret reads no
 * store, so it names where the secret was kept.
 */
function keyStoreChangeNotice(
  before: KeyStoreConfig | undefined,
  after: KeyStoreConfig | undefined,
): { level: "info" | "warn"; text: string } | undefined {
  if (
    before !== undefined &&
    after !== undefined &&
    vaultKeyStore(before).location !== vaultKeyStore(after).location
  )
    return {
      level: "warn",
      text:
        `the configuration names ${shownLocation(after)}, so its runs read ` +
        "the key from there, and the shared secret is still in " +
        `${shownLocation(before)}. To run from that secret again, set the ` +
        "key store back with the Vault flags; to start over, run 'alcove " +
        "accept INVITATION' with a new invitation from your partner, which " +
        `writes the key to ${shownLocation(after)}.`,
    };
  if (before !== undefined && after === undefined)
    return {
      level: "warn",
      text:
        "the configuration names no key store, so its runs read the key " +
        `file (--key-file, ${DEFAULT_KEY_FILE_HELP} by default), and the shared ` +
        `secret is still in ${shownLocation(before)}. To run from that ` +
        "secret again, set the key store again with the Vault flags; to " +
        "start over, run 'alcove accept INVITATION' with a new invitation " +
        "from your partner.",
    };
  if (before === undefined && after !== undefined)
    return {
      level: "info",
      text:
        "Runs with this configuration keep the shared secret in " +
        `${shownLocation(after)}. If they used a key file, move it there ` +
        "with 'alcove config move-key'.",
    };
  return undefined;
}

export function builder(cmd: Argv): Argv {
  const withSettings = addFileHandlingOptions(
    addConnectionTuningOptions(
      declarePositionals(cmd, {
        command: "config set",
        usage:
          "[SETTING FLAGS] [KEY=VALUE ...] [--unset NAME ...] [--terms-file FILE]",
        optional: ["settings"],
      })
        .usage(
          "Usage: $0 config set [SETTING FLAGS] [KEY=VALUE ...] " +
            "[--unset NAME ...] [--terms-file FILE] [options]\n\n" +
            "Change this party's own settings in alcove.yaml, keeping every\n" +
            "line it does not change, comments included. A setting flag takes\n" +
            "the value 'alcove exchange' takes for one run and writes it for\n" +
            "every run. A setting with no flag is given as KEY=VALUE.\n" +
            "--unset NAME removes a setting so its default applies; NAME is\n" +
            "the flag without its dashes, or the KEY. --identity-file in\n" +
            "place of a stated signing identity file must name an identity\n" +
            "that loads, and a different identity is warned of: a partner\n" +
            "who pinned the old one refuses your signed exchanges until\n" +
            "they trust the new fingerprint with 'alcove config set\n" +
            "--partner-fingerprint'.\n" +
            "--terms-file replaces whole terms blocks. The --vault flags\n" +
            "write the key_store block, which keeps the shared secret in\n" +
            "Vault, and --unset key_store removes it; 'alcove config\n" +
            "move-key' moves the key file there. Credentials, the shared\n" +
            "secret, single terms settings, and folder paths are not\n" +
            "changed here: edit them in alcove.yaml.",
        )
        .epilog(`See ${OWN_SETTINGS_DOC_URL}`)
        .positional("settings", {
          type: "string",
          array: true,
          describe: `a setting with no flag, as KEY=VALUE: ${KEY_FORM_HELP}`,
        })
        .option("config-file", {
          type: "string",
          describe: `the configuration to change (default: ${DEFAULT_CONFIG_PATH})`,
        })
        .option("unset", {
          type: "string",
          describe:
            "remove a setting so its default applies: the flag without its " +
            "dashes, or the KEY; repeat it for each setting",
        })
        .option("terms-file", {
          type: "string",
          describe:
            "a YAML file holding any of linkage_terms, metadata, and " +
            "standardization, as alcove.yaml spells them: each replaces the " +
            "configuration's block where the two differ, and null removes it",
        }),
    ),
  );
  return Object.keys(REFUSED_FLAGS).reduce(
    (built, flag) => built.option(flag, { type: "string", hidden: true }),
    addKeyStoreOptions(
      addLoggingOptions(addCsvDelimiterOption(withSettings)),
      "keep the shared secret in Vault",
    )
      .option("include-matching-key", {
        type: "boolean",
        describe:
          "end your result file with a matched_on_key column naming the " +
          "linkage key each pair matched on; --no-include-matching-key " +
          "writes false",
      })
      .option("partner-fingerprint", {
        type: "string",
        describe:
          "your partner's signing certificate fingerprint, written to " +
          "signing.partner_fingerprint",
      })
      .option("identity-file", {
        type: "string",
        describe:
          "your signing identity file, written to signing.identity_file; " +
          "in place of another, the identity there must load",
      }),
  );
}

export async function handler(argv: Arguments): Promise<void> {
  let closeLogging: (() => void) | undefined;
  try {
    await runOrExit("config-set", async () => {
      const { log, close } = configureLogging({
        logLevel: logLevelFlag(argv),
        logFile: singleValue(argv, "log-file") as string | undefined,
        name: "config-set",
      });
      closeLogging = close;
      const configPath = configFileFlag(argv);
      const termsPath = singleValue(argv, "terms-file") as string | undefined;
      const requests = requestedSettings(argv, {
        termsGiven: termsPath !== undefined,
      });
      const blocks =
        termsPath === undefined ? undefined : readTermsFile(termsPath);
      const identityValue = requests.find(
        ({ setting }) => setting.keyPath.join(".") === IDENTITY_FILE_KEY,
      )?.value;
      const givenIdentityFile =
        typeof identityValue === "string" ? identityValue : undefined;
      const givenIdentity =
        givenIdentityFile === undefined
          ? undefined
          : await readGivenIdentity(givenIdentityFile);
      const { changes, blockChanges, before, spec } = persistOwnSettings(
        configPath,
        (loaded) => {
          if (givenIdentityFile !== undefined && givenIdentity !== undefined)
            refuseUnloadedReplacement({
              configPath,
              stated: loaded.signing?.identityFile,
              given: givenIdentityFile,
              read: givenIdentity,
            });
          return [
            ...requests.map(({ setting, value }): SettingEdit => {
              refuseOffChannel(configPath, setting, loaded.connection.channel);
              return settingEdit(configPath, setting, value);
            }),
            ...impliedKeyStoreEdits(argv, requests, loaded.keyStore),
          ];
        },
        blocks,
      );
      const shownConfig = redactAndRenderOperatorSuppliedText(
        operatorSuppliedText(configPath),
      );
      if (changes.length === 0 && blockChanges.length === 0) {
        log.info(
          `config file ${shownConfig} already states these settings; ` +
            "nothing was written.",
        );
        return;
      }
      log.info(
        [
          `Changed config file ${shownConfig}:`,
          ...blockChanges.map(
            ({ name, removed }) =>
              `  ${name}: ${removed ? "removed" : "replaced"}`,
          ),
          ...changes.map(changeLine),
        ].join("\n"),
      );
      const identityChange = changes.find(
        ({ keyPath }) => keyPath.join(".") === IDENTITY_FILE_KEY,
      );
      if (typeof identityChange?.before === "string") {
        const notice = await identityFileChangeNotice({
          configPath,
          before: identityChange.before,
          after: givenIdentityFile,
          afterRead: givenIdentity,
        });
        if (notice !== undefined) log.warn(notice);
      }
      if (identityChange !== undefined && givenIdentity?.kind === "found")
        warnOnIdentityDivergence(
          givenIdentity.certificate,
          spec.linkageTerms.identity,
          log,
        );
      const keyStoreNotice = keyStoreChangeNotice(
        before.keyStore,
        spec.keyStore,
      );
      if (keyStoreNotice?.level === "warn") log.warn(keyStoreNotice.text);
      if (keyStoreNotice?.level === "info") log.info(keyStoreNotice.text);
      if (changesPartnerTerms(before, spec))
        log.info(
          "The terms you agree with your partner changed. Run alcove terms update " +
            "and send your partner what it prints, so their next exchange " +
            `takes these terms: ${TERMS_CHANGE_DOC_URL}`,
        );
      const requested = (name: string): boolean =>
        requests.some(({ setting }) => setting.name === name);
      const channel = spec.connection.channel;
      const options = spec.connection.options as FileSyncOptions | undefined;
      if (requested("polling-frequency"))
        warnLowPollingFrequency(channel, options?.pollIntervalMs, log);
      if (requested("polling-frequency") || requested("connection-per-poll"))
        warnConnectionPerPollShortInterval(
          channel,
          options?.connectionPerPoll,
          options?.pollIntervalMs,
          log,
        );
    });
  } finally {
    closeLogging?.();
  }
}
