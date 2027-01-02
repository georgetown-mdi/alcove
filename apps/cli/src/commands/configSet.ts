import type { Argv, Arguments } from "yargs";

import {
  settingKinds,
  type SettingKind,
} from "@alcove/exchange-file/settingKinds";
import { snakeizeKey } from "@alcove/document-schema/camelizeKeys";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";
import { UsageError } from "@alcove/errors/errors";
import { shownPath } from "@alcove/party-files/commandLine";
import {
  changeableSetting,
  whyNotChanged,
} from "@alcove/party-files/changeableSettings";
import { isCredentialSetting } from "@alcove/party-files/credentialSettings";
import {
  changeOwnSettings,
  settingToChange,
  warnOfIdentityChange,
  type OwnSettingRequest,
  type OwnSettingsChange,
} from "@alcove/party-files/ownSettings";
import {
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import type { FileSyncOptions } from "@alcove/connection-settings/connection";
import {
  keyStoreLocation,
  type KeyStoreConfig,
} from "@alcove/exchange-file/keyStore";
import { keepsKeyStore, keyStoresLeft } from "@alcove/party-files/settingsEdit";
import type {
  SettingChange,
  SettingsBefore,
  SettingValue,
} from "@alcove/party-files/settingsEdit";

import { DEFAULT_CONFIG_PATH } from "../config";
import { warnUnusedAuthentication } from "../config/unusedSettings";
import { OWN_SETTINGS_DOC_URL, TERMS_CHANGE_DOC_URL } from "../docLinks";
import { DEFAULT_KEY_FILE_HELP } from "../keyFile";
import {
  addLoggingOptions,
  configFileFlag,
  warnConnectionPerPollShortInterval,
  warnLowPollingFrequency,
} from "../optionDefinitions";
import { runOrExit } from "../util/exit";
import { singleValue } from "../util/flags";
import { configureLogging, logLevelFlag } from "../util/logging";
import { declarePositionals } from "../util/positionals";
import {
  reportSigningKey,
  signingKeyForReceipts,
  signingKeyPlace,
  warnOfKeyFolder,
} from "../signingKey";
import type { SigningKeyForReceipts } from "../signingKey";

/** What to do in place of each setting the schema does not support yet. */
const UNSUPPORTED_INSTEAD: Readonly<Record<string, string>> = {
  "connection.server.certificate":
    "Sign in with a password or a private key instead.",
  "connection.server.known_hosts":
    "Set connection.server.host_key_fingerprint instead.",
};

const POLL_INTERVAL = "connection.options.poll_interval_ms";
const SIGNING_MODE = "signing.mode";
const CONNECTION_PER_POLL = "connection.options.connection_per_poll";

/**
 * `text` as the file holds it at `name`, where the schema takes `kinds`.
 *
 * @throws {UsageError} for a setting that takes only a number, or only true or
 *   false, given anything else. It does not repeat `text`, which may be a
 *   secret.
 */
function valueOf(
  name: string,
  text: string,
  kinds: ReadonlySet<SettingKind>,
): SettingValue {
  const word = text.trim();
  if (kinds.has("boolean") && (word === "true" || word === "false"))
    return word === "true";
  if (kinds.has("integer") && /^-?\d+(\.\d+)?$/.test(word)) return Number(word);
  if (kinds.has("list") && word.startsWith("["))
    return parseSensitiveYaml(word, `the value of ${name}`) as string[];
  if (kinds.size === 1 && kinds.has("integer"))
    throw new UsageError(
      `${name} takes a number${name.endsWith("_ms") ? ", such as 5000" : ""}.`,
    );
  if (kinds.size === 1 && kinds.has("boolean"))
    throw new UsageError(`${name} takes true or false.`);
  return text;
}

/**
 * The leading part of `keyPath` that the schema knows as names: all of a typed
 * name a refusal may repeat, since the rest may be a secret.
 */
function knownName(keyPath: readonly string[]): string {
  const end = keyPath.findIndex((_, index) => {
    const kinds = settingKinds(keyPath.slice(0, index + 1));
    return kinds.size === 0 || kinds.has("entry");
  });
  return keyPath.slice(0, end === -1 ? keyPath.length : end).join(".");
}

/**
 * Why this command does not change the setting at `keyPath`, which the list of
 * settings leaves out or gives no value to. `where` says which argument names
 * it, for a refusal that may not repeat it.
 */
function nameRefusal(keyPath: readonly string[], where: string): string {
  const name = keyPath.join(".");
  const known = knownName(keyPath);
  switch (whyNotChanged(name)) {
    case "keyFile":
      return (
        `${name} is kept in the key file, not in alcove.yaml. To replace the ` +
        "shared secret, run 'alcove invite', or 'alcove accept' with a new " +
        "invitation from your partner."
      );
    case "terms":
      return (
        `${known} is part of the terms you agree with your partner: edit the ` +
        `terms in alcove.yaml, then run 'alcove terms update' (${TERMS_CHANGE_DOC_URL}).`
      );
    case "credential":
      return (
        `${name} is a credential, which 'alcove config set' does not change. ` +
        "Edit it in alcove.yaml."
      );
    case "unsupported":
      return (
        `${name} is not supported yet: if alcove.yaml states it, remove it ` +
        `there. ${UNSUPPORTED_INSTEAD[name]}`
      );
    case "byHand":
    case undefined:
      break;
  }
  const kinds = settingKinds(keyPath);
  if ((name !== "" && known === name) || kinds.has("entry"))
    return `'alcove config set' does not change ${
      kinds.has("entry") ? `a single entry of ${known}` : known
    }. Edit it in alcove.yaml.`;
  return (
    `${where} names no setting${known === "" ? "" : ` in ${known}`}.` +
    " Run 'alcove config show' for the names of the settings, or edit " +
    "alcove.yaml."
  );
}

/**
 * The change of the setting `given` to `text`, or its removal where `text` is
 * `undefined`. `where` says which argument `given` is, for a refusal that may
 * not repeat its text.
 *
 * @throws {UsageError} for a setting this command does not change, and for a
 *   credential given as itself rather than as the file that holds it.
 */
function requestOf(
  given: string,
  text: string | undefined,
  where: string,
): OwnSettingRequest {
  // An index is its own segment, so the list it is in is still found.
  const keyPath = given.replaceAll("[", ".[").split(".").map(snakeizeKey);
  const name = keyPath.join(".");
  const listed = changeableSetting(name);
  const kinds = settingKinds(keyPath);
  if (listed === undefined || (text !== undefined && kinds.has("entries")))
    throw new UsageError(nameRefusal(keyPath, where));
  if (text !== undefined && listed.credential && !/^@./.test(text))
    throw new UsageError(
      `${name} is a credential. Put it in a file and give that file: ` +
        `${name}=@path.`,
    );
  return {
    setting: settingToChange(name),
    label: name,
    value: text === undefined ? undefined : valueOf(name, text, kinds),
  };
}

function listOf(value: unknown): string[] {
  if (value === undefined) return [];
  return (Array.isArray(value) ? value : [value]).map(String);
}

/** The changes asked for, removals first, so a block can be replaced whole. */
function requestsOf(argv: Arguments): OwnSettingRequest[] {
  const given = new Set<string>();
  const requests = [
    ...listOf(argv["unset"]).map((name, index) =>
      requestOf(name, undefined, `--unset argument ${index + 1}`),
    ),
    ...listOf(argv["settings"]).map((token, index) => {
      const where = `NAME=VALUE argument ${index + 1}`;
      const equals = token.indexOf("=");
      // The token is not echoed: it may be a value pasted on its own.
      if (equals <= 0)
        throw new UsageError(
          `${where} has no "=" after a name. Give each setting as ` +
            `NAME=VALUE, such as ${POLL_INTERVAL}=5000.`,
        );
      const request = requestOf(
        token.slice(0, equals),
        token.slice(equals + 1),
        where,
      );
      if (given.has(request.label))
        throw new UsageError(
          `${request.label} is given more than once; give each setting once.`,
        );
      given.add(request.label);
      return request;
    }),
  ];
  if (requests.length === 0)
    throw new UsageError(
      "'alcove config set' was given no setting to change. Give NAME=VALUE, " +
        `such as ${POLL_INTERVAL}=5000, or --unset NAME.`,
    );
  return requests;
}

function shownValue(value: unknown): string {
  if (value === undefined) return "(not set)";
  if (value === null) return "(no value)";
  return typeof value === "string" || Array.isArray(value)
    ? JSON.stringify(value)
    : String(value);
}

/** Whether `value` is a block or a list of them, which may hold a credential. */
function holdsSettings(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsSettings);
  return typeof value === "object" && value !== null;
}

function changeLine({
  keyPath,
  before,
  after,
  spellingOf,
}: SettingChange): string {
  const name = keyPath.join(".");
  const hidden =
    isCredentialSetting(spellingOf ?? keyPath) || holdsSettings(before);
  if (spellingOf !== undefined) {
    const removed = `removed, another spelling of ${spellingOf.join(".")}`;
    return sanitizeForDisplay(
      `  ${name}: ${hidden ? removed : `${shownValue(before)} -> (${removed})`}`,
    );
  }
  const change = hidden
    ? after === undefined
      ? "removed"
      : "set (value not shown)"
    : `${shownValue(before)} -> ${
        after === undefined
          ? "(not set; the default applies)"
          : shownValue(after)
      }`;
  return sanitizeForDisplay(`  ${name}: ${change}`);
}

function shownLocation(keyStore: KeyStoreConfig): string {
  return shownPath(keyStoreLocation(keyStore));
}

/**
 * Tell the operator where the shared secret is once the edit sets, removes, or
 * points the `key_store` block at another secret. The edit reads no store.
 */
function reportKeyStoreChange(
  before: SettingsBefore["keyStores"],
  after: KeyStoreConfig | undefined,
  log: { info: (text: string) => void; warn: (text: string) => void },
): void {
  if (keepsKeyStore(before, after)) return;
  if (before.length === 0) {
    if (after !== undefined)
      log.info(
        "Runs with this configuration keep the shared secret in " +
          `${shownLocation(after)}. If they used a key file, move it there ` +
          "with 'alcove config move-key'.",
      );
    return;
  }
  const left = keyStoresLeft(before, after).map(shownPath);
  const startOver =
    "set key_store back to it with 'alcove config set'; to start over, run " +
    "'alcove accept INVITATION' with a new invitation from your partner";
  if (after === undefined)
    log.warn(
      "the configuration names no key store, so its runs read the key " +
        `file (--key-file, ${DEFAULT_KEY_FILE_HELP} by default), and the shared ` +
        `secret is still in ${left.join(" or ")}. To run from that ` +
        `secret again, ${startOver}.`,
    );
  else
    log.warn(
      `the configuration names ${shownLocation(after)}, so its runs read ` +
        "the key from there" +
        // A file stating two blocks did not load, so no run read from either.
        (before.length > 1
          ? `. The file also named ${left.join(" and ")}, and if the shared ` +
            "secret was kept there, it is still there"
          : `, and the shared secret is still in ${left.join(" or ")}`) +
        ". To run from that secret again, " +
        `${startOver}, which writes the key to ${shownLocation(after)}.`,
    );
}

/** Warn of each setting left in the file that no run can use. */
function warnOfUnusableSettings(
  unusable: readonly string[],
  log: { warn: (text: string) => void },
): void {
  for (const setting of unusable)
    log.warn(
      "no run can use the configuration until you correct this in the file: " +
        sanitizeForDisplay(setting, {
          maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
        }),
    );
}

export function builder(cmd: Argv): Argv {
  return addLoggingOptions(
    declarePositionals(cmd, {
      command: "config set",
      usage: "NAME=VALUE [NAME=VALUE ...] [--unset NAME ...]",
      optional: ["settings"],
    })
      .usage(
        "Usage: $0 config set NAME=VALUE [NAME=VALUE ...] [--unset NAME ...]\n\n" +
          "Change settings in alcove.yaml, keeping every line not changed,\n" +
          "comments included. VALUE is written as the file holds it, so a\n" +
          "wait is in milliseconds. Every change is checked first, and if\n" +
          "one is refused nothing is written. Give a credential as the file\n" +
          "that holds it: NAME=@path. 'alcove config show' prints the names.\n\n" +
          "signing.mode=certificate turns signed receipts on, making your\n" +
          "signing key first if there is none.",
      )
      .epilog(`See ${OWN_SETTINGS_DOC_URL}`)
      .positional("settings", {
        type: "string",
        array: true,
        describe: `a setting and its value, such as ${POLL_INTERVAL}=5000`,
      })
      .option("config-file", {
        type: "string",
        describe: `the configuration to change (default: ${DEFAULT_CONFIG_PATH})`,
      })
      .option("unset", {
        type: "string",
        describe:
          "remove a setting so its default applies; repeat it for each setting",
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
      const requests = requestsOf(argv);
      const requested = (name: string): boolean =>
        requests.some(({ label }) => label === name);
      // The key's checks and the change of its file can state one warning.
      const warned = new Set<string>();
      const identityLog = {
        info: (text: string) => log.info(text),
        warn: (text: string) => {
          if (!warned.has(text)) log.warn(text);
          warned.add(text);
        },
      };
      let signingKey: SigningKeyForReceipts | undefined;
      let change: OwnSettingsChange;
      try {
        change = await changeOwnSettings({
          configPath,
          requests,
          beforeWrite: async (changed) => {
            if (
              requested(SIGNING_MODE) &&
              changed.signing?.mode === "certificate"
            ) {
              signingKey = await signingKeyForReceipts(
                configPath,
                changed,
                identityLog,
              );
              if (signingKey.made)
                warnOfKeyFolder(signingKey.location, changed.connection, log);
            }
          },
        });
      } catch (err) {
        if (signingKey?.made === true)
          log.info(
            `Made your signing key at ${signingKeyPlace(signingKey)}. ` +
              "The next try uses this key.",
          );
        throw err;
      }
      const shownConfig = shownPath(configPath);
      if (change.changes.length === 0) {
        log.info(
          `config file ${shownConfig} already states these settings; ` +
            `${signingKey?.made === true ? "it was not changed" : "nothing was written"}.`,
        );
        if (signingKey !== undefined) reportSigningKey(signingKey, log);
        warnOfUnusableSettings(change.unusable, log);
        warnUnusedAuthentication(
          change.ignoredAuthentication,
          change.spec.keyStore,
          log,
        );
        return;
      }
      log.info(
        [
          `Changed config file ${shownConfig}:`,
          ...change.changes.map(changeLine),
        ].join("\n"),
      );
      warnOfUnusableSettings(change.unusable, log);
      warnUnusedAuthentication(
        change.ignoredAuthentication,
        change.spec.keyStore,
        log,
      );
      if (signingKey !== undefined) reportSigningKey(signingKey, log);
      await warnOfIdentityChange(configPath, change, identityLog);
      reportKeyStoreChange(change.before.keyStores, change.spec.keyStore, log);
      const { channel } = change.spec.connection;
      const options = change.spec.connection.options as
        FileSyncOptions | undefined;
      if (requested(POLL_INTERVAL))
        warnLowPollingFrequency(channel, options?.pollIntervalMs, log);
      if (requested(POLL_INTERVAL) || requested(CONNECTION_PER_POLL))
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
