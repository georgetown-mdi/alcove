/**
 * The settings of an opened `alcove.yaml` that no card of the page edits: the
 * list the page draws a field from for each, and the edit a save asks for by
 * name. Both come from the list `alcove config set` judges a name by
 * (@alcove/party-files/changeableSettings), so a setting added there appears
 * on the page. Contract: docs/spec/SERVER_JOB_CONFIGURATION.md, "The other
 * settings of an opened configuration".
 */

import path from "node:path";

import { UsageError } from "@alcove/errors/errors";
import { changeableSettings } from "@alcove/party-files/changeableSettings";
import { settingToChange } from "@alcove/party-files/ownSettings";

import { CARD_SETTING_KEYS, WEBRTC_CARD_SETTINGS } from "./cardSettings";

import type {
  OtherSetting,
  OtherSettingValue,
  OtherSettingValues,
} from "@alcove/console-job-api/otherSettings";
import type { ChangeableSetting } from "@alcove/party-files/changeableSettings";
import type { JobSftpServerEntry } from "@alcove/console-job-api/sftpConnection";
import type { OpenedChannel } from "@alcove/console-job-api/disclosedConfiguration";
import type { OwnSettingRequest } from "@alcove/party-files/ownSettings";

/** Every `connection.server` setting the SFTP connection card edits. */
const SFTP_SERVER_CARD_KEYS = {
  host: "host",
  port: "port",
  username: "username",
  path: "path",
  inboundPath: "inbound_path",
  outboundPath: "outbound_path",
  hostKeyFingerprint: "host_key_fingerprint",
  password: "password",
  privateKey: "private_key",
  privateKeyPassphrase: "private_key_passphrase",
  keyboardInteractive: "keyboard_interactive",
} as const satisfies Record<keyof JobSftpServerEntry, string>;

const CARD_SETTINGS: Readonly<Record<OpenedChannel, ReadonlySet<string>>> = {
  sftp: new Set([
    ...Object.values<string>(CARD_SETTING_KEYS),
    ...Object.values(SFTP_SERVER_CARD_KEYS).map(
      (key) => `connection.server.${key}`,
    ),
  ]),
  filedrop: new Set(Object.values<string>(CARD_SETTING_KEYS)),
  webrtc: new Set(WEBRTC_CARD_SETTINGS.map((name) => CARD_SETTING_KEYS[name])),
};

/**
 * The settings the page does not show: the version Alcove writes itself, the
 * channel, which the page shows as how the exchange runs, and the partner's
 * earlier certificate, which a trust of a new one records.
 */
const NOT_SHOWN = [
  "format_version",
  "connection.channel",
  "signing.partner_predecessor",
];

const SIGNING_KEY_FILE = "signing.identity_file";

const EDIT_IN_FILE = "Edit it in alcove.yaml, then open the file again.";

function shown({ name }: ChangeableSetting): boolean {
  return !NOT_SHOWN.some(
    (left) => name === left || name.startsWith(`${left}.`),
  );
}

/** Whether `name` is a block whose settings are listed one by one. */
function hasListedMembers(
  name: string,
  all: ReadonlyArray<ChangeableSetting>,
): boolean {
  return all.some((other) => other.name.startsWith(`${name}.`));
}

let listed: ReadonlyArray<OtherSetting> | undefined;

/** Every setting some channel's cards leave out, in the configuration
 * schema's order. */
export function otherSettings(): ReadonlyArray<OtherSetting> {
  if (listed !== undefined) return listed;
  const all = changeableSettings();
  listed = all
    .filter(
      (setting) =>
        shown(setting) &&
        (setting.editable || !hasListedMembers(setting.name, all)),
    )
    .map((setting): OtherSetting => ({
      name: setting.name,
      channels: setting.channels.filter(
        (channel) => !CARD_SETTINGS[channel].has(setting.name),
      ),
      forms: setting.forms,
      help: setting.help,
      ...(setting.credential ? { credential: true as const } : {}),
      ...(setting.required ? { required: true as const } : {}),
      ...(setting.name === SIGNING_KEY_FILE
        ? {
            readOnly:
              "The console signs with the key chosen under Receipts and " +
              `record keeping. To sign with another file: ${EDIT_IN_FILE}`,
          }
        : !setting.editable
          ? { readOnly: EDIT_IN_FILE, removeOnly: true as const }
          : {}),
    }))
    .filter(({ channels }) => channels.length > 0);
  return listed;
}

/** `value`, each `@path` of it from the folder of the configuration file, as
 * the file itself reads one, rather than from the console's own. */
function fromConfigFolder(
  configPath: string,
  value: OtherSettingValue,
): OtherSettingValue {
  if (Array.isArray(value))
    return value.map((entry) => fromConfigFolder(configPath, entry) as string);
  return typeof value === "string" && /^@./.test(value)
    ? `@${path.resolve(path.dirname(configPath), value.slice(1))}`
    : value;
}

/**
 * What `values` asks of the configuration file at `configPath`.
 *
 * @throws {UsageError} for a name {@link otherSettings} does not list, a value
 *   for a setting the page does not give one, and a credential given as itself
 *   rather than as the file that holds it, which the message does not repeat.
 */
export function otherSettingRequests(
  configPath: string,
  values: OtherSettingValues,
): Array<OwnSettingRequest> {
  return Object.entries(values).map(([name, value]) => {
    const setting = otherSettings().find((entry) => entry.name === name);
    if (setting === undefined)
      throw new UsageError(
        "one of the settings sent is not one the console changes. Reload " +
          "the page, then try again.",
      );
    if (
      setting.readOnly !== undefined &&
      (value !== null || setting.removeOnly !== true)
    )
      throw new UsageError(
        `the console does not change ${name}. ${setting.readOnly}`,
      );
    if (
      setting.credential === true &&
      value !== null &&
      !(typeof value === "string" && /^@./.test(value))
    )
      throw new UsageError(
        `${name} is a credential. Put it in a file and give that file's ` +
          "path with a leading @.",
      );
    const key = settingToChange(name);
    return {
      setting: key,
      label: name,
      value:
        value === null
          ? undefined
          : key.localPath === "reference"
            ? fromConfigFolder(configPath, value)
            : value,
    } as OwnSettingRequest;
  });
}
