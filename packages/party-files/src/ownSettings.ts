import { MAX_TIMEOUT_SECONDS } from "@alcove/connection-settings/connection";
import { UsageError } from "@alcove/errors/errors";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";

import {
  pathsNameOneFile,
  pathToWriteInConfigFile,
  referencesNameOneFile,
  savedPathProblem,
} from "./configFilePaths.ts";
import { configFileRefusal } from "./configInPlaceEdit.ts";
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
  SettingValue,
  TermsBlocks,
} from "./settingsEdit.ts";
import type { EditWords } from "./editWords.ts";

// The settings a party changes in its own configuration without agreeing
// them with its partner, and the change of them: by `alcove config set`, and
// by the console.

type Channel = ConnectionConfig["channel"];

export const EVERY_CHANNEL: readonly Channel[] = ["sftp", "filedrop", "webrtc"];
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
  "connection.options.unexpected_files": { channels: SHARED_FOLDER_CHANNELS },
  "connection.allowed_relays": { channels: ["webrtc"] },
  "connection.server.secure": { channels: ["webrtc"] },
  csv_delimiter: { channels: EVERY_CHANNEL },
  include_matching_key: { channels: EVERY_CHANNEL },
  include_own_columns: { channels: EVERY_CHANNEL },
  retention_disposition: { channels: EVERY_CHANNEL },
  "authentication.token_max_age_days": { channels: EVERY_CHANNEL },
  "signing.mode": { channels: EVERY_CHANNEL },
  "signing.partner_fingerprint": { channels: EVERY_CHANNEL },
  "signing.identity_file": { channels: EVERY_CHANNEL, localPath: "path" },
} as const satisfies Record<string, OwnSettingRule>;

/** The key of one own setting, as `alcove.yaml` spells it. */
export type OwnSettingName = keyof typeof RULES;

const IDENTITY_FILE: OwnSettingName = "signing.identity_file";

/** The own setting at `name`. */
export function ownSetting(name: OwnSettingName): OwnSettingKey {
  return { keyPath: name.split("."), ...RULES[name] };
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
 * names that file.
 */
export function ownSettingEdit(
  configPath: string,
  { setting, label, value }: OwnSettingRequest,
): SettingEdit {
  const { keyPath, localPath } = setting;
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

function refuseOffChannel(
  configPath: string,
  { setting, label }: OwnSettingRequest,
  channel: Channel,
): void {
  if (setting.channels.includes(channel)) return;
  const channels = setting.channels.join(" and ");
  throw configFileRefusal(
    configPath,
    `uses the ${channel} channel, and ${label} applies ` +
      `only to ${channels}. Nothing was written.`,
  );
}

function refusePartSecond({ setting, label, value }: OwnSettingRequest): void {
  if (setting.wholeSeconds !== true || typeof value !== "number") return;
  if (value % 1000 === 0 && value <= MAX_TIMEOUT_SECONDS * 1000) return;
  throw new UsageError(
    `${label} takes a whole number of seconds, at most ` +
      `${MAX_TIMEOUT_SECONDS / 86_400} days. Nothing was written.`,
  );
}

/** What {@link changeOwnSettings} wrote, and the identity it read. */
export interface OwnSettingsChange extends OwnSettingsWrite {
  /** The signing identity file asked for, and what reading it found. */
  givenIdentity?: { file: string; read: GivenIdentityRead };
}

/**
 * Change this party's own settings in the configuration file `configPath`, as
 * {@link persistOwnSettings} writes them: each of `requests`, then what
 * `alsoEdit` adds from the loaded file, and the terms `blocks`. A setting the
 * file's channel does not take is refused, as is an identity file in place of
 * a stated one where no identity loads from it.
 *
 * @throws {UsageError} for a refused change, with nothing written.
 */
export async function changeOwnSettings(params: {
  configPath: string;
  requests: readonly OwnSettingRequest[];
  blocks?: TermsBlocks;
  alsoEdit?: (loaded: ExchangeSpec) => readonly SettingEdit[];
  words?: EditWords;
  /** Where a saved path that is not portable is warned of. */
  log?: { warn: (message: string) => void };
}): Promise<OwnSettingsChange> {
  const { configPath, requests, blocks, alsoEdit, words, log } = params;
  for (const request of requests) refusePartSecond(request);
  const file = requests.find(
    ({ setting }) => setting.keyPath.join(".") === IDENTITY_FILE,
  )?.value;
  const givenIdentity =
    typeof file === "string"
      ? { file, read: await readGivenIdentity(file) }
      : undefined;
  const written = persistOwnSettings(
    configPath,
    (loaded) => {
      if (givenIdentity !== undefined)
        refuseUnloadedReplacement({
          configPath,
          stated: loaded.signing?.identityFile,
          given: givenIdentity.file,
          read: givenIdentity.read,
          words,
        });
      return [
        ...requests.map((request) => {
          refuseOffChannel(configPath, request, loaded.connection.channel);
          return ownSettingEdit(configPath, request);
        }),
        ...(alsoEdit?.(loaded) ?? []),
      ];
    },
    blocks,
    { log, words },
  );
  return { ...written, givenIdentity };
}

/**
 * Warn of what `change` did to this party's signing identity: a partner who
 * pinned the replaced one refuses the next signed exchange
 * ({@link identityFileChangeNotice}), and one bound to another name than the
 * agreed terms state cannot sign them ({@link warnOnIdentityDivergence}).
 */
export async function warnOfIdentityChange(
  configPath: string,
  { changes, givenIdentity, spec }: OwnSettingsChange,
  log: { warn: (message: string) => void },
  words?: EditWords,
): Promise<void> {
  const change = changes.find(
    ({ keyPath }) => keyPath.join(".") === IDENTITY_FILE,
  );
  if (change === undefined) return;
  if (typeof change.before === "string") {
    const notice = await identityFileChangeNotice({
      configPath,
      before: change.before,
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
      words,
    );
}
