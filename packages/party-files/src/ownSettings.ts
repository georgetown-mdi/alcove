import {
  MAX_TIMEOUT_SECONDS,
  MAX_TIMEOUT_WHOLE_DAYS,
} from "@alcove/connection-settings/connection";
import { readEnteredSftpRelayUrl } from "@alcove/connection-settings/sftpRelayUrl";
import { UsageError } from "@alcove/errors/errors";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";

import {
  pathsNameOneFile,
  pathToWriteInConfigFile,
  referencesNameOneFile,
  savedPathProblem,
  takesPathReference,
} from "./configFilePaths.ts";
import { configFileRefusal } from "./configInPlaceEdit.ts";
import { configFileArgument } from "./commandLine.ts";
import {
  identityFileChangeNotice,
  readGivenIdentity,
  refuseUnloadedReplacement,
} from "./identityReplacement.ts";
import { persistOwnSettings } from "./settingsEdit.ts";
import { warnOnIdentityDivergence } from "./signingIdentityDivergence.ts";
import type { GivenIdentityRead } from "./identityReplacement.ts";
import type {
  OwnSettingsWrite,
  SettingEdit,
  SettingsBefore,
  SettingValue,
  TermsBlocks,
} from "./settingsEdit.ts";
import type { EditWords } from "./editWords.ts";
import type { TurnEntriesEdit } from "./turnEntriesEdit.ts";

// The settings a party changes in its own configuration without agreeing
// them with its partner, and the change of them: by `alcove config set`, and
// by the console.

type Channel = ConnectionConfig["channel"];

const EVERY_CHANNEL: readonly Channel[] = ["sftp", "filedrop", "webrtc"];
const SHARED_FOLDER_CHANNELS: readonly Channel[] = ["sftp", "filedrop"];

interface OwnSettingRule {
  channels: readonly Channel[];
  /**
   * A local path, or an `@path` reference, given relative to the working
   * directory and written to name the same file from the file's folder.
   */
  localPath?: "path" | "reference";
  /** A wait in milliseconds, held to whole seconds and
   * {@link MAX_TIMEOUT_SECONDS}. */
  wholeSeconds?: boolean;
}

/** One of this party's own settings, where the file holds it. */
export interface OwnSettingKey extends OwnSettingRule {
  keyPath: readonly string[];
}

const RULES = {
  "connection.options.server_connect_timeout_ms": {
    channels: EVERY_CHANNEL,
    wholeSeconds: true,
  },
  "connection.options.peer_timeout_ms": {
    channels: EVERY_CHANNEL,
    wholeSeconds: true,
  },
  "connection.options.inactivity_timeout_ms": {
    channels: EVERY_CHANNEL,
    wholeSeconds: true,
  },
  "connection.options.poll_interval_ms": { channels: SHARED_FOLDER_CHANNELS },
  "connection.options.max_reconnect_attempts": { channels: EVERY_CHANNEL },
  "connection.options.retain_files": { channels: SHARED_FOLDER_CHANNELS },
  "connection.options.timestamp_in_filename": {
    channels: SHARED_FOLDER_CHANNELS,
  },
  "connection.options.lockless_rendezvous": {
    channels: SHARED_FOLDER_CHANNELS,
  },
  "connection.options.peer_id": { channels: SHARED_FOLDER_CHANNELS },
  "connection.options.ignore_files_older_than_ms": {
    channels: SHARED_FOLDER_CHANNELS,
    wholeSeconds: true,
  },
  "connection.options.write_without_renaming": {
    channels: SHARED_FOLDER_CHANNELS,
  },
  "connection.options.connection_per_poll": { channels: ["sftp"] },
  "connection.allowed_relays": { channels: ["webrtc"] },
  "connection.server.secure": { channels: ["webrtc"] },
  csv_delimiter: { channels: EVERY_CHANNEL },
  include_matching_key: { channels: EVERY_CHANNEL },
  include_own_columns: { channels: EVERY_CHANNEL },
  allowed_blank_columns: { channels: EVERY_CHANNEL },
  retention_disposition: { channels: EVERY_CHANNEL },
  "authentication.token_max_age_days": { channels: EVERY_CHANNEL },
  "signing.mode": { channels: EVERY_CHANNEL },
  "signing.partner_fingerprint": { channels: EVERY_CHANNEL },
  "signing.identity_file": { channels: EVERY_CHANNEL, localPath: "path" },
} as const satisfies Record<string, OwnSettingRule>;

/** The key of one own setting, as `alcove.yaml` spells it. */
export type OwnSettingName = keyof typeof RULES;

const IDENTITY_FILE: OwnSettingName = "signing.identity_file";
const CHANNEL = "connection.channel";
const SFTP_RELAY = "connection.sftp_relay";
const PROVISION_MODE = "connection.server.provision.mode";

/** The own setting at `name`. */
export function ownSetting(name: OwnSettingName): OwnSettingKey {
  return { keyPath: name.split("."), ...RULES[name] };
}

/** The name of each own setting `channel` takes. */
export function ownSettingNames(channel: Channel): string[] {
  return Object.entries<OwnSettingRule>(RULES)
    .filter(([, { channels }]) => channels.includes(channel))
    .map(([name]) => name);
}

/**
 * The setting at `name`, any the file holds, for an edit held to what a run
 * accepts: a wait need not be whole seconds, and the schema refuses a setting
 * the file's channel does not take where {@link RULES} does not name it.
 */
export function settingToChange(name: string): OwnSettingKey {
  const rule: OwnSettingRule | undefined = Object.hasOwn(RULES, name)
    ? RULES[name as OwnSettingName]
    : undefined;
  return {
    keyPath: name.split("."),
    channels: rule?.channels ?? EVERY_CHANNEL,
    localPath: takesPathReference(name) ? "reference" : rule?.localPath,
  };
}

/** One own setting to write, or to remove where `value` is `undefined`. */
export interface OwnSettingRequest {
  setting: OwnSettingKey;
  /** The name a refusal gives the setting: its flag, or its key. */
  label: string;
  value: SettingValue | undefined;
}

/**
 * The edit `request` makes to the configuration file `configPath`: for a
 * local path, its value written to name the same file from the file's folder,
 * with why it is not portable, if it is not, and which stated value already
 * names that file; for an SFTP relay url the schema takes, the form it reads
 * it as.
 */
export function ownSettingEdit(
  configPath: string,
  { setting, label, value }: OwnSettingRequest,
): SettingEdit {
  const { keyPath, localPath } = setting;
  if (localPath === "reference" && Array.isArray(value)) {
    const entries = (value as readonly string[]).map((entry) =>
      ownSettingEdit(configPath, { setting, label, value: entry }),
    );
    return {
      keyPath,
      label,
      value: entries.map((entry) => entry.value as string),
      savedPathProblem: entries.find(
        (entry) => entry.savedPathProblem !== undefined,
      )?.savedPathProblem,
    };
  }
  if (typeof value === "string" && keyPath.join(".") === SFTP_RELAY)
    return {
      keyPath,
      label,
      value: readEnteredSftpRelayUrl(value, label).url ?? value,
    };
  if (typeof value !== "string" || localPath === undefined)
    return { keyPath, label, value };
  if (localPath === "path") {
    const saved = pathToWriteInConfigFile(configPath, label, value);
    return {
      keyPath,
      label,
      value: saved.written,
      savedPathProblem: savedPathProblem(saved),
      namesStatedValue: (stated) =>
        typeof stated === "string" &&
        pathsNameOneFile(stated, configPath, value),
    };
  }
  if (!value.startsWith("@") || value.length === 1)
    return { keyPath, label, value };
  const saved = pathToWriteInConfigFile(
    configPath,
    label,
    value.slice(1),
    value,
  );
  return {
    keyPath,
    label,
    value: `@${saved.written}`,
    savedPathProblem: savedPathProblem(saved),
    namesStatedValue: (stated) =>
      typeof stated === "string" &&
      referencesNameOneFile(stated, configPath, value),
  };
}

/** The channel `requests` set, else `stated`, the one the file has. */
function channelAfter(
  requests: readonly OwnSettingRequest[],
  stated: string | undefined,
): SettingValue | undefined {
  const set = requests
    .filter(({ setting }) => setting.keyPath.join(".") === CHANNEL)
    .at(-1)?.value;
  return set ?? stated;
}

/**
 * Refuse a value for a setting `channel` does not take. A removal is allowed on
 * any channel, and a `channel` that is none is left for the load to refuse.
 */
function refuseOffChannel(
  configPath: string,
  { setting, label, value }: OwnSettingRequest,
  channel: SettingValue | undefined,
  stated: string | undefined,
): void {
  if (value === undefined || !isChannel(channel)) return;
  if (setting.channels.includes(channel)) return;
  const uses = channel === stated ? "uses" : "would use";
  const channels = setting.channels.join(" and ");
  throw configFileRefusal(
    configPath,
    `${uses} the ${channel} channel, and ${label} applies ` +
      `only to ${channels}. Nothing was written.`,
  );
}

function isChannel(value: SettingValue | undefined): value is Channel {
  return (EVERY_CHANNEL as readonly unknown[]).includes(value);
}

function refusePartSecond({ setting, label, value }: OwnSettingRequest): void {
  if (setting.wholeSeconds !== true || typeof value !== "number") return;
  if (value % 1000 === 0 && value <= MAX_TIMEOUT_SECONDS * 1000) return;
  throw new UsageError(
    `${label} takes a whole number of seconds, at most ` +
      `about ${MAX_TIMEOUT_WHOLE_DAYS} days. Nothing was written.`,
  );
}

/** Refuse the provision mode whose endpoint nothing calls. The schema takes it,
 * so a file already holding it loads. */
function refuseCreateMode({ setting, label, value }: OwnSettingRequest): void {
  if (setting.keyPath.join(".") !== PROVISION_MODE || value !== "create")
    return;
  throw new UsageError(
    `${label} cannot be create: no command calls the endpoint of such a ` +
      "block. Use start, which wakes a server at a fixed address. Nothing was " +
      "written.",
  );
}

/** What {@link changeOwnSettings} wrote, and the identity it read. */
export interface OwnSettingsChange extends OwnSettingsWrite {
  /** The signing identity file asked for, and what reading it found. */
  givenIdentity?: { file: string; read: GivenIdentityRead };
}

/**
 * Change this party's own settings in the configuration file `configPath`, as
 * {@link persistOwnSettings} writes them: each of `requests` in order, the
 * `turn` list's entries, and the terms `blocks`. Refused are a value for a setting that the channel the file
 * will have does not take, `mode: create`, a setting no run can use that
 * `requests` give or put to use, and an identity file in place of a stated one
 * where no identity loads from it.
 *
 * @throws {UsageError} for a refused change, with nothing written.
 */
export async function changeOwnSettings(params: {
  configPath: string;
  requests: readonly OwnSettingRequest[];
  blocks?: TermsBlocks;
  turn?: TurnEntriesEdit;
  words?: EditWords;
  /** Where a saved path that is not portable is warned of. */
  log?: { warn: (message: string) => void };
  /** Run after the identity file is read and just before the configuration file
   * is, with nothing yielding between. Where it throws, the file is unchanged. */
  beforeRead?: () => void;
  /** Run on the changed configuration once every check of the change passes and
   * before the file is written. Where it throws, the file is unchanged. */
  beforeWrite?: (changed: ExchangeSpec) => Promise<void>;
}): Promise<OwnSettingsChange> {
  const { configPath, requests, blocks, turn, words, log, beforeWrite } =
    params;
  for (const request of requests) {
    refusePartSecond(request);
    refuseCreateMode(request);
  }
  const file = requests
    .filter(({ setting }) => setting.keyPath.join(".") === IDENTITY_FILE)
    .at(-1)?.value;
  const givenIdentity =
    typeof file === "string"
      ? { file, read: await readGivenIdentity(file) }
      : undefined;
  const editsFor = (before: SettingsBefore): SettingEdit[] => {
    if (givenIdentity !== undefined)
      refuseUnloadedReplacement({
        configPath,
        stated: before.identityFiles,
        given: givenIdentity.file,
        read: givenIdentity.read,
        words,
      });
    const stated = before.channel;
    const channel = channelAfter(requests, stated);
    return requests.map((request) => {
      refuseOffChannel(configPath, request, channel, stated);
      return ownSettingEdit(configPath, request);
    });
  };
  const persist = (write: boolean): OwnSettingsWrite =>
    persistOwnSettings(configPath, editsFor, blocks, {
      log,
      words,
      write,
      refuseUnusable: true,
      turn,
    });
  params.beforeRead?.();
  if (beforeWrite !== undefined) await beforeWrite(persist(false).spec);
  return { ...persist(true), givenIdentity };
}

/**
 * Warn of what `change` did to this party's signing identity: a partner who
 * pinned the replaced one refuses the next signed exchange
 * ({@link identityFileChangeNotice}), and one bound to another name than the
 * agreed terms state cannot sign them ({@link warnOnIdentityDivergence}).
 */
export async function warnOfIdentityChange(
  configPath: string,
  { before, givenIdentity, spec }: OwnSettingsChange,
  log: { warn: (message: string) => void },
  words?: EditWords,
): Promise<void> {
  const after = spec.signing?.identityFile;
  const replaced = before.identityFiles.filter((file) => file !== after);
  if (replaced.length === 0 && before.identityFiles.length > 0) return;
  for (const stated of replaced) {
    const notice = await identityFileChangeNotice({
      configPath,
      before: stated,
      after: givenIdentity?.file,
      afterRead: givenIdentity?.read,
      words,
    });
    if (notice !== undefined) log.warn(notice);
  }
  if (givenIdentity?.read.kind === "found")
    warnOnIdentityDivergence(
      givenIdentity.read.certificate,
      spec.linkageTerms.identity,
      log,
      configFileArgument(configPath),
      words,
    );
}
