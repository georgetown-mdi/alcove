/**
 * The `alcove config set` child that writes the steps' edits into the opened
 * configuration in the working folder, as an operator runs it there by hand:
 * this party's own settings on any channel, and on a webrtc configuration the
 * terms blocks through `--terms-file`. The CLI edits the file in place and
 * checks the result; this driver writes nothing there. Contract:
 * docs/spec/SERVER_JOB_API.md, "Saving settings to an opened configuration"
 * and "Saving an opened configuration back".
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { IGNORE_FILES_OLDER_THAN_INFINITE, snakeizeKeys } from "@alcove/core";

import { runCapturedCliChild } from "./capturedCliChild";

import type {
  LinkageTerms,
  Metadata,
  PartnerOriginText,
  Standardization,
} from "@alcove/core";
import type { JobConfigurationSettings } from "@jobContract/intentSchemas";

import type { CapturedChildStop } from "./capturedCliChild";

/** The child's budget: a local read, check, and write of one file, as the
 * terms apply's. */
const CONFIG_SET_SIGTERM_MS = 15_000;

const CONFIG_SET_SIGKILL_GRACE_MS = 5_000;

/** The stderr kept for a refusal: the CLI writes its reason last. */
const CONFIG_SET_STDERR_TAIL_CAP = 8192;

type SettingValue = NonNullable<
  JobConfigurationSettings[keyof JobConfigurationSettings]
>;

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

const key = (name: string): SettingSpelling => ({ form: "key", name });

/**
 * Every setting the save writes, and the name the command line gives it: an
 * allowlist keyed by the request's own field names, so a token's flag or key
 * is always one written here and never a client string.
 */
const SETTING_SPELLINGS: {
  readonly [Name in keyof Required<JobConfigurationSettings>]: SettingSpelling;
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
};

/** The command-line tokens `settings` asks for, in the allowlist's order. */
function settingTokens(settings: JobConfigurationSettings): Array<string> {
  const tokens: Array<string> = [];
  for (const [field, spelling] of Object.entries(SETTING_SPELLINGS)) {
    const value = settings[field as keyof JobConfigurationSettings];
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
export function changesAnySetting(settings: JobConfigurationSettings): boolean {
  return settingTokens(settings).length > 0;
}

/**
 * The terms blocks a save writes through `--terms-file`: each replaces the
 * file's block where the two differ once loaded, and an absent `metadata` or
 * `standardization` removes the file's.
 */
export interface ConfigSetTerms {
  linkageTerms: LinkageTerms;
  metadata?: Metadata;
  standardization?: Standardization;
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
  settings: JobConfigurationSettings;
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
  return JSON.stringify(
    snakeizeKeys({
      linkageTerms: terms.linkageTerms,
      metadata: terms.metadata ?? null,
      standardization: terms.standardization ?? null,
    }),
  );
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
  settings: JobConfigurationSettings;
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
