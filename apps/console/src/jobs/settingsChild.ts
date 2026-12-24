/**
 * The `alcove config set` child that writes this party's choices into the
 * working folder's configuration, as an operator runs it there by hand: the
 * steps' edits to an opened configuration, an acceptance's choices on the
 * file `alcove accept` wrote, and a retry's allowed relays. Its own settings
 * go as flags or `KEY=VALUE`, and terms blocks through `--terms-file` where
 * the save states them. The CLI edits the file in place and checks the
 * result; this driver writes nothing there. Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "Saving settings to an opened
 * configuration" and "Saving an opened configuration back", and
 * docs/spec/SERVER_JOB_SUBPROCESS.md, "Accept invocation".
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { IGNORE_FILES_OLDER_THAN_INFINITE } from "@alcove/connection-settings/connection";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import { runCapturedCliChild } from "./capturedCliChild";

import type { JobConfigurationSettings } from "@alcove/console-job-api/intentSchemas";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { PartnerOriginText } from "@alcove/untrusted-text/partnerOriginText";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

import type { CapturedChildStop } from "./capturedCliChild";

/** The child's budget: a local read, check, and write of one file, as the
 * terms apply's. */
const CONFIG_SET_SIGTERM_MS = 15_000;

const CONFIG_SET_SIGKILL_GRACE_MS = 5_000;

/** The stderr kept for a refusal: the CLI writes its reason last. */
const CONFIG_SET_STDERR_TAIL_CAP = 8192;

/**
 * The settings one `alcove config set` run writes: those a save request
 * carries, the webrtc connection settings only the console states, which an
 * acceptance and a run over the console's pair write, and the partner pin a
 * trust of a refused certificate writes from the value the run recorded.
 * `allowedRelays` set to null removes the list.
 */
export interface ConfigSetSettings extends JobConfigurationSettings {
  allowedRelays?: ReadonlyArray<string> | null;
  serverSecure?: boolean;
  partnerFingerprint?: string;
}

type SettingValue = NonNullable<ConfigSetSettings[keyof ConfigSetSettings]>;

/** How the command line names one setting: by its `alcove config set` flag,
 * or by its key where it has none. `spell` writes a value as the CLI reads
 * it. */
interface SettingSpelling {
  form: "flag" | "key";
  name: string;
  spell?: (value: SettingValue) => string;
}

/**
 * A duration for a flag taking a unit of seconds or coarser. A value that is
 * not whole seconds goes as milliseconds, which the CLI refuses in its own
 * words.
 */
function coarseDurationText(value: SettingValue): string {
  if (value === IGNORE_FILES_OLDER_THAN_INFINITE) return value;
  const ms = Number(value);
  return ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`;
}

const flag = (
  name: string,
  spell?: (value: SettingValue) => string,
): SettingSpelling => ({ form: "flag", name, ...(spell ? { spell } : {}) });

const key = (
  name: string,
  spell?: (value: SettingValue) => string,
): SettingSpelling => ({ form: "key", name, ...(spell ? { spell } : {}) });

/** A list as the CLI reads a list-valued key: its entries joined by commas,
 * and no entry for an empty list. */
function commaListText(value: SettingValue): string {
  return Array.isArray(value) ? value.join(",") : String(value);
}

/**
 * Every setting the save writes, and the name the command line gives it: an
 * allowlist keyed by the request's own field names, so a token's flag or key
 * is always one written here and never a client string.
 */
const SETTING_SPELLINGS: {
  readonly [Name in keyof Required<ConfigSetSettings>]: SettingSpelling;
} = {
  pollIntervalMs: flag("polling-frequency", (value) => `${Number(value)}ms`),
  peerTimeoutMs: flag("peer-timeout", coarseDurationText),
  inactivityTimeoutMs: flag("inactivity-timeout", coarseDurationText),
  serverConnectTimeoutMs: flag("connection-timeout", coarseDurationText),
  maxReconnectAttempts: flag("max-reconnect-attempts"),
  retainFiles: flag("retain-files"),
  timestampInFilename: flag("timestamp-in-filename"),
  locklessRendezvous: flag("lockless-rendezvous"),
  peerId: flag("peer-id"),
  unexpectedFiles: key("connection.options.unexpected_files"),
  writeWithoutRenaming: flag("write-without-renaming"),
  connectionPerPoll: flag("connection-per-poll"),
  ignoreFilesOlderThanMs: flag("ignore-files-older-than", coarseDurationText),
  csvDelimiter: flag("csv-delimiter"),
  includeMatchingKey: flag("include-matching-key"),
  includeOwnColumns: key("include_own_columns"),
  retentionDisposition: key("retention_disposition"),
  tokenMaxAgeDays: key("authentication.token_max_age_days"),
  signingMode: key("signing.mode"),
  allowedRelays: key("connection.allowed_relays", commaListText),
  serverSecure: key("connection.server.secure"),
  partnerFingerprint: flag("partner-fingerprint"),
};

/** The command-line tokens `settings` asks for, in the allowlist's order. */
function settingTokens(settings: ConfigSetSettings): Array<string> {
  const tokens: Array<string> = [];
  for (const [field, spelling] of Object.entries(SETTING_SPELLINGS)) {
    const value = settings[field as keyof ConfigSetSettings];
    if (value === undefined) continue;
    if (value === null) {
      tokens.push(`--unset=${spelling.name}`);
      continue;
    }
    const text = spelling.spell?.(value) ?? String(value);
    tokens.push(
      spelling.form === "flag"
        ? `--${spelling.name}=${text}`
        : `${spelling.name}=${text}`,
    );
  }
  return tokens;
}

/** Whether `settings` asks for any change at all. */
export function changesAnySetting(settings: ConfigSetSettings): boolean {
  return settingTokens(settings).length > 0;
}

/**
 * The terms blocks a save writes through `--terms-file`: each block given
 * replaces the file's where the two differ once loaded, a null one removes
 * the file's, and an absent one leaves the file's as it is.
 */
export interface ConfigSetTerms {
  linkageTerms?: LinkageTerms;
  metadata?: Metadata | null;
  standardization?: Standardization | null;
}

/**
 * The child's argv: a fixed template and the server-anchored configuration
 * path, then one token per setting, then the server-written terms file and
 * the server-resolved identity file where given. A flagged setting is a single
 * `--flag=value` token and a keyed one a single `key=value` token, so no value
 * is read as a flag or a key of its own whatever it holds.
 *
 * @internal exported for testing
 */
export function configSetArgv(args: {
  binaryPath: string;
  configPath: string;
  settings: ConfigSetSettings;
  termsPath?: string;
  identityFile?: string;
}): Array<string> {
  return [
    args.binaryPath,
    "config",
    "set",
    `--config-file=${args.configPath}`,
    ...settingTokens(args.settings),
    ...(args.identityFile !== undefined
      ? [`--identity-file=${args.identityFile}`]
      : []),
    ...(args.termsPath !== undefined ? [`--terms-file=${args.termsPath}`] : []),
  ];
}

/** The terms file's text: the blocks as `alcove.yaml` spells them, in JSON,
 * which the command reads as YAML. */
function termsFileText(terms: ConfigSetTerms): string {
  return JSON.stringify(snakeizeKeys(terms));
}

/**
 * How the child ended: `set` when it exited 0; `refused` when it exited
 * non-zero, with what it last wrote on stderr; `failed` when it could not be
 * spawned or was killed.
 */
export type ConfigSetChildResult =
  | { kind: "set" }
  | { kind: "refused"; stderrTail: PartnerOriginText | null }
  | { kind: "failed" };

/**
 * Run `alcove config set` in the working folder (`cwd`) through the shared
 * captured-child boundary. Its stdout is not read: the command reports on
 * stderr. `terms` are written to an owner-only file in a directory of their
 * own outside the working folder, removed once the child exits.
 */
export async function runConfigSetChild(args: {
  binaryPath: string;
  configPath: string;
  settings: ConfigSetSettings;
  terms?: ConfigSetTerms;
  identityFile?: string;
  cwd: string;
  childEnv?: NodeJS.ProcessEnv;
  stop?: CapturedChildStop;
}): Promise<ConfigSetChildResult> {
  const termsDir =
    args.terms === undefined
      ? undefined
      : fs.mkdtempSync(path.join(os.tmpdir(), "alcove-config-set-"));
  try {
    let termsPath: string | undefined;
    if (termsDir !== undefined && args.terms !== undefined) {
      termsPath = path.join(termsDir, "terms.yaml");
      fs.writeFileSync(termsPath, termsFileText(args.terms), {
        flag: "wx",
        mode: 0o600,
      });
    }
    const outcome = await runCapturedCliChild({
      argv: configSetArgv({
        binaryPath: args.binaryPath,
        configPath: args.configPath,
        settings: args.settings,
        ...(termsPath !== undefined ? { termsPath } : {}),
        ...(args.identityFile !== undefined
          ? { identityFile: args.identityFile }
          : {}),
      }),
      cwd: args.cwd,
      ...(args.childEnv !== undefined ? { childEnv: args.childEnv } : {}),
      sigtermMs: CONFIG_SET_SIGTERM_MS,
      sigkillGraceMs: CONFIG_SET_SIGKILL_GRACE_MS,
      stderrTailCap: CONFIG_SET_STDERR_TAIL_CAP,
      ...(args.stop !== undefined ? { stop: args.stop } : {}),
    });
    if (outcome.kind !== "exited" || outcome.code === null)
      return { kind: "failed" };
    if (outcome.code !== 0)
      return { kind: "refused", stderrTail: outcome.stderrTail ?? null };
    return { kind: "set" };
  } finally {
    if (termsDir !== undefined)
      fs.rmSync(termsDir, { recursive: true, force: true });
  }
}
