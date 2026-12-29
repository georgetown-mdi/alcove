import fs from "node:fs";
import path from "node:path";

import {
  configFileFolder,
  namesSameFile,
  pathToSave,
  resolveWrittenPath,
  unusablePathForm,
  workingDirectoryConflict,
  type PathRuleConflict,
  type PathToSave,
  type UnusablePathForm,
} from "@alcove/cli-contract/config-paths";
import { isTurnProviderEntry } from "@alcove/connection-settings/connection";
import { serverProvisionOf } from "@alcove/core/config/serverProvision";
import { keyNameForMessage } from "@alcove/untrusted-text/describeDecodeError";
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  messageWithOperatorText,
  operatorSuppliedText,
  operatorUsageError,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndRenderOperatorSuppliedText } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import type {
  ConnectionConfig,
  HttpAuth,
} from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { KeyStoreConfig } from "@alcove/core/config/keyStore";

import { CONFIG_SET_WORDS, type EditWords } from "./editWords.ts";

// The local paths an exchange configuration file names: each `@path`
// reference, `signing.identity_file`, and the Vault service account token. A
// relative one resolves against the folder holding the file
// (`@alcove/cli-contract/config-paths`); a writer copying a command-line path
// into a file rebases it there.

const PROVISION_AUTH_SETTING = "connection.server.provision.auth";
const HOST_KEY_PIN_SETTING = "connection.server.host_key_fingerprint";

/** The setting each SFTP credential field is written at. */
export const SFTP_CREDENTIAL_SETTING_NAMES = {
  password: "connection.server.password",
  privateKey: "connection.server.private_key",
  privateKeyPassphrase: "connection.server.private_key_passphrase",
} as const;

/** Where a configuration file writes the provisioning endpoint's auth. */
export const PROVISION_AUTH_SETTING_NAMES = {
  bearer: `${PROVISION_AUTH_SETTING}.bearer`,
  password: `${PROVISION_AUTH_SETTING}.password`,
} as const;

/**
 * The settings of the SFTP credentials a `--server-*` flag in `flags`
 * replaces for a run, which the run does not read.
 */
export function credentialSettingsReplacedBy(flags: {
  serverPassword?: unknown;
  serverPrivateKey?: unknown;
  serverPrivateKeyPassphrase?: unknown;
}): ReadonlySet<string> {
  const replaced = new Set<string>();
  if (flags.serverPassword !== undefined)
    replaced.add(SFTP_CREDENTIAL_SETTING_NAMES.password);
  if (flags.serverPrivateKey !== undefined)
    replaced.add(SFTP_CREDENTIAL_SETTING_NAMES.privateKey);
  if (flags.serverPrivateKeyPassphrase !== undefined)
    replaced.add(SFTP_CREDENTIAL_SETTING_NAMES.privateKeyPassphrase);
  return replaced;
}

/**
 * The settings of `spec` a run under `flags` does not read: the SFTP
 * credentials and username a `--server-*` flag replaces, the
 * `server.provision` block `--server-provision` replaces, the auth of one that
 * states `mode: create`, the `peer_id` `--peer-id` replaces, and the signing
 * identity file of a mode that signs with none. A path at one of them is
 * neither resolved nor refused, and neither is a value no run can use (core's
 * `unusableSettings`).
 */
export function settingsUnreadBy(
  spec: Pick<ExchangeSpec, "connection" | "signing">,
  flags: Parameters<typeof credentialSettingsReplacedBy>[0] & {
    serverUsername?: unknown;
    serverProvision?: unknown;
    peerId?: unknown;
  },
): ReadonlySet<string> {
  const unread = new Set(credentialSettingsReplacedBy(flags));
  if (flags.serverUsername !== undefined)
    unread.add("connection.server.username");
  if (flags.peerId !== undefined) unread.add("connection.options.peer_id");
  if (flags.serverProvision !== undefined)
    unread.add("connection.server.provision");
  if (
    flags.serverProvision !== undefined ||
    serverProvisionOf(spec.connection)?.mode === "create"
  ) {
    unread.add(PROVISION_AUTH_SETTING_NAMES.bearer);
    unread.add(PROVISION_AUTH_SETTING_NAMES.password);
  }
  if (spec.signing?.mode !== "certificate") unread.add("signing.identity_file");
  return unread;
}

/**
 * The settings `alcove relay check` and `alcove relay enroll` do not read:
 * the signing identity file, the connection's server with its SFTP credentials
 * and the auth of its `provision` block, `peer_id`, and the cleaning steps.
 * They read the relay settings and the key store.
 */
export function settingsUnreadByRelayCommands(): ReadonlySet<string> {
  return new Set([
    "signing.identity_file",
    ...Object.values(SFTP_CREDENTIAL_SETTING_NAMES),
    `${PROVISION_AUTH_SETTING}.bearer`,
    `${PROVISION_AUTH_SETTING}.password`,
    "connection.server",
    "connection.options.peer_id",
    "standardization",
  ]);
}

/** Maps the local path `written` at `setting` to the path to use. */
type PathMap = (setting: string, written: string, shown?: string) => string;

function mappedReference(
  map: PathMap,
  setting: string,
  value: string | undefined,
): string | undefined {
  if (value === undefined || !value.startsWith("@") || value.length === 1)
    return value;
  return `@${map(setting, value.slice(1), value)}`;
}

function mappedPath(
  map: PathMap,
  setting: string,
  value: string | undefined,
): string | undefined {
  return value === undefined ? value : map(setting, value);
}

function mapHttpAuth(
  map: PathMap,
  setting: string,
  auth: HttpAuth | undefined,
): void {
  if (auth === undefined) return;
  auth.bearer = mappedReference(map, `${setting}.bearer`, auth.bearer);
  auth.password = mappedReference(map, `${setting}.password`, auth.password);
}

/** The name of the option `key` in the `provider_options` map or block at
 * `setting`, as a message shows it ({@link keyNameForMessage}). */
export function providerOptionName(setting: string, key: string): string {
  return `${setting}.${keyNameForMessage(key)}`;
}

function mapProviderOptions(
  map: PathMap,
  setting: string,
  value: unknown,
): unknown {
  if (typeof value === "string") return mappedReference(map, setting, value);
  if (Array.isArray(value))
    return value.map((entry, index) =>
      mapProviderOptions(map, `${setting}[${index}]`, entry),
    );
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
        key,
        mapProviderOptions(map, providerOptionName(setting, key), entry),
      ]),
    );
  return value;
}

function mapConnectionPaths(
  connection: ConnectionConfig,
  map: PathMap,
): ConnectionConfig {
  const mapped = structuredClone(connection);
  switch (mapped.channel) {
    case "sftp": {
      const { server } = mapped;
      for (const [field, setting] of Object.entries(
        SFTP_CREDENTIAL_SETTING_NAMES,
      ) as Array<[keyof typeof SFTP_CREDENTIAL_SETTING_NAMES, string]>)
        server[field] = mappedReference(map, setting, server[field]);
      const pin = server.hostKeyFingerprint;
      if (Array.isArray(pin))
        server.hostKeyFingerprint = pin.map(
          (entry, index) =>
            mappedReference(map, `${HOST_KEY_PIN_SETTING}[${index}]`, entry) ??
            entry,
        );
      else
        server.hostKeyFingerprint = mappedReference(
          map,
          HOST_KEY_PIN_SETTING,
          pin,
        );
      mapHttpAuth(map, PROVISION_AUTH_SETTING, server.provision?.auth);
      break;
    }
    case "webrtc":
      mapHttpAuth(map, PROVISION_AUTH_SETTING, mapped.server.provision?.auth);
      mapped.turn?.forEach((turn, index) => {
        const setting = `connection.turn[${index}]`;
        if (isTurnProviderEntry(turn))
          turn.apiToken =
            mappedReference(map, `${setting}.api_token`, turn.apiToken) ??
            turn.apiToken;
        else
          turn.credential = mappedReference(
            map,
            `${setting}.credential`,
            turn.credential,
          );
      });
      break;
    case "filedrop":
      // Its shared-folder paths are absolute: the schema refuses a relative one.
      break;
  }
  if ("providerOptions" in mapped && mapped.providerOptions !== undefined)
    mapped.providerOptions = mapProviderOptions(
      map,
      "connection.provider_options",
      mapped.providerOptions,
    ) as Record<string, unknown>;
  return mapped;
}

function mapKeyStorePaths(
  keyStore: KeyStoreConfig,
  map: PathMap,
): KeyStoreConfig {
  return {
    ...keyStore,
    auth: {
      ...keyStore.auth,
      serviceAccountToken: mappedReference(
        map,
        "key_store.auth.service_account_token",
        keyStore.auth.serviceAccountToken,
      ),
    },
  };
}

/** The parts of an exchange configuration that name local paths. */
type PathBearingSpec = Partial<
  Pick<ExchangeSpec, "connection" | "signing" | "keyStore">
>;

function mapSpecPaths<S extends PathBearingSpec>(spec: S, map: PathMap): S {
  return {
    ...spec,
    ...(spec.connection !== undefined && {
      connection: mapConnectionPaths(spec.connection, map),
    }),
    ...(spec.signing !== undefined && {
      signing: {
        ...spec.signing,
        identityFile: mappedPath(
          map,
          "signing.identity_file",
          spec.signing.identityFile,
        ),
      },
    }),
    ...(spec.keyStore !== undefined && {
      keyStore: mapKeyStorePaths(spec.keyStore, map),
    }),
  };
}

/** A local path a configuration names, at the setting that names it. */
export interface NamedLocalPath {
  setting: string;
  /** The path, without the `@` of a reference. */
  written: string;
  /** The value as the file writes it, a reference with its `@`. */
  shown: string;
}

/**
 * Each local path `spec` names: those under `connection`, then `signing`,
 * then `key_store`.
 */
export function localPathsNamed(spec: ExchangeSpec): NamedLocalPath[] {
  const named: NamedLocalPath[] = [];
  mapSpecPaths(spec, (setting, written, shown) => {
    named.push({ setting, written, shown: shown ?? written });
    return written;
  });
  return named;
}

/**
 * Each local path `spec` writes, by setting, as the configuration file writes
 * it: an `@path` reference with its `@`.
 */
export function pathsAsWritten(
  spec: ExchangeSpec,
): ReadonlyMap<string, string> {
  return new Map(
    localPathsNamed(spec).map(({ setting, shown }) => [setting, shown]),
  );
}

const shownPath = (filePath: string): string =>
  redactAndRenderOperatorSuppliedText(operatorSuppliedText(filePath));

// A run resolves one setting more than once (the loader, the key store, the
// signing step), and each conflict is warned of once per process.
const conflictsWarned = new Set<string>();

function warnOfConflict(
  configFile: string,
  setting: string,
  shown: string,
  conflict: PathRuleConflict,
): void {
  const key = [
    configFile,
    setting,
    shown,
    conflict.inFolder,
    conflict.inWorkingDirectory,
  ].join("\0");
  if (conflictsWarned.has(key)) return;
  conflictsWarned.add(key);
  getLogger("config").warn(
    `${sanitizeForDisplay(setting)} in ${shownPath(configFile)} is written ` +
      `${shownPath(shown)}, so this run reads ` +
      `${shownPath(conflict.inFolder)}, beside the configuration. Earlier ` +
      `releases read ${shownPath(conflict.inWorkingDirectory)}, from the ` +
      `working directory. If you meant that file, write its path in ` +
      `${sanitizeForDisplay(setting)}.`,
  );
}

function warnOfKeyFileOnlyInWorkingDirectory(
  configFile: string,
  conflict: PathRuleConflict,
): void {
  const key = [
    configFile,
    "--key-file",
    "missing",
    conflict.inFolder,
    conflict.inWorkingDirectory,
  ].join("\0");
  if (conflictsWarned.has(key)) return;
  conflictsWarned.add(key);
  getLogger("config").warn(
    `there is no key file beside the configuration file ` +
      `${shownPath(configFile)}, at ${shownPath(conflict.inFolder)}. The ` +
      `working directory holds ${shownPath(conflict.inWorkingDirectory)}, ` +
      "which earlier releases used. If you meant that file, name it with " +
      "--key-file, or move it beside the configuration file.",
  );
}

/** The key file's default name, and the only one earlier releases looked for. */
export const DEFAULT_KEY_FILE_NAME = ".alcove.key";

/** The name of the web app's key file download, which a command reads where
 * the configuration's folder holds no {@link DEFAULT_KEY_FILE_NAME}. */
export const EXPORTED_KEY_FILE_NAME = "alcove.key";

/**
 * Warn, once, where the key file `keyFile`, the default beside the
 * configuration file `configFile`, and the `.alcove.key` in the
 * working directory are both there and are different files: the run uses
 * `keyFile`. On a `"read"`, where `keyFile` is not there and the working
 * directory holds one, warn of that one instead, before the command refuses
 * the missing file; a `"write"` of a new file warns of nothing. It lasts as
 * long as the configuration paths' warning ({@link resolveConfigFilePath}),
 * through the same {@link workingDirectoryConflict}.
 */
export function warnOfDefaultKeyFileConflict(
  configFile: string,
  keyFile: string,
  operation: "read" | "write",
): void {
  const folder = configFileFolder(configFile);
  const byName = workingDirectoryConflict(folder, DEFAULT_KEY_FILE_NAME);
  if (byName === undefined) return;
  const conflict = {
    inFolder: resolveWrittenPath(folder, path.basename(keyFile)),
    inWorkingDirectory: byName.inWorkingDirectory,
  };
  if (namesSameFile(conflict.inFolder, conflict.inWorkingDirectory)) return;
  if (!fs.existsSync(conflict.inFolder)) {
    if (operation === "read")
      warnOfKeyFileOnlyInWorkingDirectory(configFile, conflict);
    return;
  }
  const key = [
    configFile,
    "--key-file",
    conflict.inFolder,
    conflict.inWorkingDirectory,
  ].join("\0");
  if (conflictsWarned.has(key)) return;
  conflictsWarned.add(key);
  getLogger("config").warn(
    `this run uses the key file ${shownPath(conflict.inFolder)}, beside ` +
      `the configuration file ${shownPath(configFile)}. Earlier releases ` +
      `used ${shownPath(conflict.inWorkingDirectory)}, a different key ` +
      "file in the working directory. If you meant that file, name it with " +
      "--key-file.",
  );
}

/** Whether the files at `first` and `second` hold different bytes; `false`
 * where that cannot be told. */
function contentsDiffer(first: string, second: string): boolean {
  try {
    const stats = [fs.statSync(first), fs.statSync(second)];
    if (!stats.every((stat) => stat.isFile())) return false;
    if (stats[0].size !== stats[1].size) return true;
    return !fs.readFileSync(first).equals(fs.readFileSync(second));
  } catch {
    return false;
  }
}

const keyFilesCompared = new Set<string>();

/**
 * Warn where the key file `keyFile`, the default beside the configuration file
 * `configFile`, is the `.alcove.key` and an `alcove.key` beside it differs: the
 * run uses the first. The two are compared once per process, since a run that
 * saves its next secret makes two equal files differ.
 */
export function warnOfUnusedExportedKeyFile(
  configFile: string,
  keyFile: string,
): void {
  if (path.basename(keyFile) !== DEFAULT_KEY_FILE_NAME) return;
  const folder = configFileFolder(configFile);
  const used = resolveWrittenPath(folder, DEFAULT_KEY_FILE_NAME);
  if (keyFilesCompared.has(used)) return;
  keyFilesCompared.add(used);
  const unused = resolveWrittenPath(folder, EXPORTED_KEY_FILE_NAME);
  if (!contentsDiffer(used, unused)) return;
  getLogger("config").warn(
    `this run uses the key file ${shownPath(used)}, not ` +
      `${shownPath(unused)}, which is beside it and differs. If you meant ` +
      "that file, name it with --key-file; if you no longer need it, move it " +
      "to another folder.",
  );
}

const WINDOWS_FORM_REASON: Record<
  Exclude<UnusablePathForm, "drive">,
  string
> = {
  driveRelative: "a path from the current folder of a drive",
  rootRelative: "a path from the root of the current drive",
};

/**
 * Refuse the local path `written` at `setting` of the configuration file
 * `configFile` where its leading form cannot name the file it means on
 * `platform` ({@link unusablePathForm}), naming the setting, the path as
 * written (`shown`), and what to write instead.
 *
 * @throws {UsageError} for such a path (exit 64).
 */
export function assertUsablePathForm(
  configFile: string,
  setting: string,
  written: string,
  shown: string = written,
  platform: NodeJS.Platform = process.platform,
): void {
  const form = unusablePathForm(written, platform);
  if (form === undefined) return;
  const { reason, instead, fromCurrentDrive } = unusablePathAdvice(
    form,
    platform,
  );
  const folder = operatorSuppliedText(configFileFolder(configFile));
  const literal = fileOfThatName(form, fromCurrentDrive, written, shown);
  const message = messageWithOperatorText`${setting} in ${operatorSuppliedText(
    configFile,
  )} is written ${operatorSuppliedText(shown)}, ${reason}. ${instead}${folder}.${literal}`;
  throw operatorUsageError(message);
}

/**
 * The sentence naming how to write a file whose name begins `C:` where
 * `written` is a drive-relative path off Windows (`written` with `./` in
 * front, a reference with its `@`), else nothing.
 */
function fileOfThatName(
  form: UnusablePathForm,
  fromCurrentDrive: boolean,
  written: string,
  shown: string,
) {
  if (fromCurrentDrive || form !== "driveRelative") return "";
  const prefix = shown === written ? "" : "@";
  return messageWithOperatorText` For a file of that name, write ${operatorSuppliedText(
    `${prefix}./${written}`,
  )}.`;
}

/** What a refusal of `form` on `platform` says it is, and what to write. */
function unusablePathAdvice(
  form: UnusablePathForm,
  platform: NodeJS.Platform,
): { reason: string; instead: string; fromCurrentDrive: boolean } {
  const fromCurrentDrive = platform === "win32" && form !== "drive";
  return {
    fromCurrentDrive,
    reason: fromCurrentDrive
      ? `${WINDOWS_FORM_REASON[form as Exclude<UnusablePathForm, "drive">]}, not from the configuration's folder`
      : "which reads as a Windows drive path",
    instead: fromCurrentDrive
      ? "Write the full path, starting with its drive letter, or a path " +
        "relative to the configuration's folder, "
      : "Write the path where this system sees the file (in a container, " +
        "where the file is mounted), or a path relative to the " +
        "configuration's folder, ",
  };
}

/** The flag each setting a command line writes into a configuration is given by. */
const SAVED_PATH_FLAGS: Readonly<Record<string, string>> = {
  [SFTP_CREDENTIAL_SETTING_NAMES.password]: "--server-password",
  [SFTP_CREDENTIAL_SETTING_NAMES.privateKey]: "--server-private-key",
  [SFTP_CREDENTIAL_SETTING_NAMES.privateKeyPassphrase]:
    "--server-private-key-passphrase",
  [`${PROVISION_AUTH_SETTING}.bearer`]: "--server-provision-bearer",
  [`${PROVISION_AUTH_SETTING}.password`]: "--server-provision-password",
  "signing.identity_file": "--identity-file",
  "key_store.auth.service_account_token": "--vault-service-account-token",
};

/** Whether the setting at `name` takes an `@path` reference, or a list that
 * may hold them. */
export function takesPathReference(name: string): boolean {
  return (
    name === HOST_KEY_PIN_SETTING ||
    (name !== "signing.identity_file" && Object.hasOwn(SAVED_PATH_FLAGS, name))
  );
}

/** What a refusal of a path to save calls the setting: its flag, else its key. */
function savedPathLabel(setting: string): string {
  return Object.hasOwn(SAVED_PATH_FLAGS, setting)
    ? SAVED_PATH_FLAGS[setting]
    : setting;
}

/**
 * Refuse the path `given` on the command line at `label` (a flag, or a
 * setting that has none) where `saved`, the text a command would write into
 * the configuration file `configFile` for it, begins in a form that file's
 * load refuses ({@link assertUsablePathForm}). `shown` is the value as typed,
 * with its `@` for a reference.
 *
 * @throws {UsageError} for such a path (exit 64), before anything is written.
 */
export function assertSavablePathForm(
  configFile: string,
  label: string,
  given: string,
  saved: string,
  shown: string = given,
  platform: NodeJS.Platform = process.platform,
): void {
  const form = unusablePathForm(saved, platform);
  if (form === undefined) return;
  const { reason, instead } = unusablePathAdvice(form, platform);
  const folder = operatorSuppliedText(configFileFolder(configFile));
  const message = messageWithOperatorText`${label} is ${operatorSuppliedText(
    shown,
  )}, ${reason}. ${instead}${folder}. Nothing was written.`;
  throw operatorUsageError(message);
}

/**
 * {@link resolveConfigFilePath} with no working-directory warning, for a
 * setting the run does not read.
 *
 * @throws {UsageError} as {@link assertUsablePathForm} does.
 */
export function resolveUnreadConfigFilePath(
  configFile: string,
  setting: string,
  written: string,
  shown: string = written,
): string {
  assertUsablePathForm(configFile, setting, written, shown);
  return resolveWrittenPath(configFileFolder(configFile), written);
}

/**
 * The absolute path the local path `written` at `setting` of the
 * configuration file `configFile` names: a relative one against the folder
 * holding the file. A path in a form that cannot name the file it means here
 * is refused ({@link assertUsablePathForm}). Where the working directory holds
 * a different file at a relative `written`, which earlier releases read, it is
 * warned of once.
 */
export function resolveConfigFilePath(
  configFile: string,
  setting: string,
  written: string,
  shown: string = written,
): string {
  const resolved = resolveUnreadConfigFilePath(
    configFile,
    setting,
    written,
    shown,
  );
  const conflict = workingDirectoryConflict(
    configFileFolder(configFile),
    written,
  );
  if (conflict !== undefined)
    warnOfConflict(configFile, setting, shown, conflict);
  return resolved;
}

/**
 * `spec`, read from the configuration file `configFile`, with each local path
 * it names made absolute ({@link resolveConfigFilePath}), except a setting in
 * `unread`, which the run does not read and which is left as written.
 */
export function resolveConfigFilePaths(
  spec: ExchangeSpec,
  configFile: string,
  unread: ReadonlySet<string> = new Set(),
): ExchangeSpec {
  return mapSpecPaths(spec, (setting, written, shown) =>
    unread.has(setting)
      ? written
      : resolveConfigFilePath(configFile, setting, written, shown),
  );
}

/**
 * The `key_store` block of the configuration file `configFile` with its
 * service account token reference made absolute.
 */
export function resolveKeyStorePaths(
  keyStore: KeyStoreConfig,
  configFile: string,
): KeyStoreConfig {
  return mapKeyStorePaths(keyStore, (setting, written, shown) =>
    resolveConfigFilePath(configFile, setting, written, shown),
  );
}

/**
 * Whether the local path `kept`, written in the configuration file
 * `configFile`, and the path `stated`, given on the command line, name one
 * file: each against its own base, and by the file, not the text.
 */
export function pathsNameOneFile(
  kept: string,
  configFile: string,
  stated: string,
): boolean {
  return namesSameFile(
    resolveWrittenPath(configFileFolder(configFile), kept),
    resolveWrittenPath(process.cwd(), stated),
  );
}

/**
 * Whether the `@path` reference `kept`, written in the configuration file
 * `configFile`, and the reference `stated`, given on the command line, name
 * one file ({@link pathsNameOneFile}). Any other pair of values is the same
 * where the text is.
 */
export function referencesNameOneFile(
  kept: string | undefined,
  configFile: string,
  stated: string,
): boolean {
  if (
    kept === undefined ||
    !kept.startsWith("@") ||
    !stated.startsWith("@") ||
    kept.length === 1 ||
    stated.length === 1
  )
    return kept === stated;
  return pathsNameOneFile(kept.slice(1), configFile, stated.slice(1));
}

/**
 * The path `given` at `label` (a flag) on the command line as it is written
 * into the configuration file `configFile`, naming the same file once read
 * back (`pathToSave`). Where the text written is one the file's load refuses
 * ({@link assertSavablePathForm}), the path is refused here instead, so no
 * command saves what the next run would not accept. `shown` is the value as
 * typed, with its `@` for a reference.
 *
 * @throws {UsageError} for such a path (exit 64).
 */
export function pathToWriteInConfigFile(
  configFile: string,
  label: string,
  given: string,
  shown: string = given,
): PathToSave {
  const saved = pathToSave(configFileFolder(configFile), given);
  assertSavablePathForm(configFile, label, given, saved.written, shown);
  return saved;
}

/**
 * Why a saved local path is not portable: its file is outside the
 * configuration's folder, or its text goes above the folder and comes back in
 * by the folder's name, so it is not found if the folder is renamed or mounted
 * under another name.
 */
export type SavedPathProblem = "outsideFolder" | "climbsAboveFolder";

/** The {@link SavedPathProblem} of a path as {@link pathToSave} saves it. */
export function savedPathProblem(
  saved: PathToSave,
): SavedPathProblem | undefined {
  if (saved.outsideFolder) return "outsideFolder";
  if (saved.climbsAboveFolder) return "climbsAboveFolder";
  return undefined;
}

/** A local path a writer saved that is not portable. */
export interface NonPortableSavedPath {
  setting: string;
  /** The value as saved, an `@path` reference with its `@`. */
  saved: string;
  problem: SavedPathProblem;
}

/** Where a warning about a written configuration goes. */
export interface SavedPathWarningOptions {
  /** Defaults to the `config` logger. */
  log?: { warn: (message: string) => void };
  /** Defaults to `alcove config set`'s. */
  words?: EditWords;
}

function nonPortableSavedPathWarning(
  configFile: string,
  { setting, saved, problem }: NonPortableSavedPath,
  { shownPath }: EditWords,
): string {
  const savedAs = `${setting} in ${shownPath(configFile)} is saved as ${shownPath(saved)}`;
  switch (problem) {
    case "outsideFolder":
      return (
        `${savedAs}, because the file is outside the configuration's ` +
        "folder. It will not be found if the configuration is used on another " +
        "machine or mounted in a container. Moving the file into the folder " +
        "keeps the configuration portable."
      );
    case "climbsAboveFolder":
      return (
        `${savedAs}, which leaves the configuration's folder and comes back ` +
        "in by the folder's name. It will not be found if the folder is " +
        "renamed or mounted under another name. To keep the configuration " +
        'portable, change it to a path from the folder with no "..".'
      );
  }
}

/**
 * Warn, once the configuration file `configFile` is written, of each path
 * `saved` holds that is not portable, through `options.log` where given.
 */
export function warnOfNonPortableSavedPaths(
  configFile: string,
  saved: readonly NonPortableSavedPath[],
  options: SavedPathWarningOptions = {},
): void {
  const log = options.log ?? getLogger("config");
  const words = options.words ?? CONFIG_SET_WORDS;
  for (const entry of saved)
    log.warn(nonPortableSavedPathWarning(configFile, entry, words));
}

/**
 * Refuse, before anything is written, a local path `spec` holds that the
 * configuration file `configFile` could not keep: one a command would save in
 * a form the file's load refuses ({@link assertSavablePathForm}). For a
 * command that learns of its paths before it begins a run that saves them, so
 * the refusal comes ahead of the run.
 *
 * @throws {UsageError} for such a path (exit 64).
 */
export function assertPathsSavable(
  spec: PathBearingSpec,
  configFile: string,
): void {
  rebaseConfigFilePaths(spec, configFile);
}

/**
 * `spec`, built from command-line values for a new configuration file at
 * `configFile`, with each local path it names rewritten to name the same file
 * once read back from that file, and each path that is not portable.
 */
export function rebaseConfigFilePaths<S extends PathBearingSpec>(
  spec: S,
  configFile: string,
): { spec: S; nonPortable: NonPortableSavedPath[] } {
  const nonPortable: NonPortableSavedPath[] = [];
  const rebased = mapSpecPaths(spec, (setting, given, shown) => {
    const saved = pathToWriteInConfigFile(
      configFile,
      savedPathLabel(setting),
      given,
      shown ?? given,
    );
    const problem = savedPathProblem(saved);
    if (problem !== undefined)
      nonPortable.push({
        setting,
        saved: shown === undefined ? saved.written : `@${saved.written}`,
        problem,
      });
    return saved.written;
  });
  return { spec: rebased, nonPortable };
}
