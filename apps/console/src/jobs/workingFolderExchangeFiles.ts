/**
 * The `alcove.yaml` and `.alcove.key` of a console exchange in the working
 * folder. For an invitation the console writes `alcove.yaml` and its
 * `alcove invite` child writes the key; for an acceptance its `alcove accept`
 * child writes both. The CLI rotates the key and records the partner's pin in
 * them in place, so the same folder runs the exchange again from the command
 * line.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  parseSensitiveJson,
  parseSensitiveYaml,
} from "@alcove/document-schema/sensitiveFile";
import { KeyFileSchema } from "@alcove/core/config/keyFile";
import { normalizeFiledropPath } from "@alcove/core/connection/fileSyncConnection";

import {
  CREDENTIAL_FILE_FIELDS,
  CREDENTIAL_FILE_FIELD_SPELLINGS,
} from "@alcove/printed-run-commands/connectionPathFields";
import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";

import { JOB_FILE_MODE, jobPathPresent, resolveWorkdirFile } from "./workdir";
import { MAX_CONFIGURATION_FILE_BYTES } from "./configLoad";
import { MAX_MOUNTED_KEY_FILE_BYTES } from "./mountedKeyFile";
import { readBoundedMountedBytes } from "./boundedMountedFile";

import type { CredentialFileField } from "@alcove/printed-run-commands/connectionPathFields";
import type { WorkingFolderExchangeFileName } from "@alcove/console-job-api/consoleInvitation";

/** The paths of an exchange's configuration and key file. */
export interface ExchangeFilePaths {
  configPath: string;
  keyPath: string;
}

/** A sha256 digest of each file's bytes, so no secret is kept. `key` is null
 * where the configuration names a `key_store`, which holds the secret in
 * place of a key file. */
export interface ExchangeFileDigests {
  config: string;
  key: string | null;
}

/**
 * What identifies an invitation: a digest of its original shared secret, so
 * the console keeps no secret past the run that used it.
 */
export function invitationIdOf(sharedSecret: string): string {
  return crypto.createHash("sha256").update(sharedSecret).digest("hex");
}

/** What identifies the encoded invitation an acceptance was posted for, so an
 * acceptance of the same invitation, whatever reference or text it is held
 * under, is told from another invitation's acceptance. */
export function acceptedInvitationIdOf(encodedInvitation: string): string {
  return crypto.createHash("sha256").update(encodedInvitation).digest("hex");
}

function digestOf(bytes: Buffer): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

/** Why a webrtc run's files refused it ({@link WorkingFolderFilesRefusedError}). */
export type WorkingFolderFilesFault = "present" | "unwritable" | "absent";

const WORKING_FOLDER_FILES_FAULT_MESSAGES: Record<
  WorkingFolderFilesFault,
  string
> = {
  present: "the working folder already holds an exchange configuration",
  unwritable:
    "the exchange configuration could not be written to the working folder",
  absent: "the working folder holds neither file of the invitation's mint",
};

/**
 * Thrown when a run cannot run over or write its files in the working
 * folder: `present` when an inviter's run finds an `alcove.yaml` or
 * `.alcove.key` there that its invitation's mint did not leave, or a retry
 * finds its `alcove.yaml` changed, `unwritable` when the folder refused the
 * write, `absent` when an inviter's run finds neither file its invitation's
 * mint left. `heldByConsoleExchange` says both files are there with the
 * bytes an earlier exchange on this console left. Nothing is left behind.
 */
export class WorkingFolderFilesRefusedError extends Error {
  readonly fault: WorkingFolderFilesFault;
  readonly heldByConsoleExchange: boolean;
  constructor(fault: WorkingFolderFilesFault, heldByConsoleExchange = false) {
    super(WORKING_FOLDER_FILES_FAULT_MESSAGES[fault]);
    this.name = "WorkingFolderFilesRefusedError";
    this.fault = fault;
    this.heldByConsoleExchange = heldByConsoleExchange;
  }
}

/** The working folder's `alcove.yaml` and `.alcove.key` paths. */
export function workingFolderExchangeFilePaths(
  dataRoot: string,
): ExchangeFilePaths {
  const configPath = resolveWorkdirFile(dataRoot, JOB_FILE_NAMES.config);
  const keyPath = resolveWorkdirFile(dataRoot, JOB_FILE_NAMES.key);
  if (configPath === null || keyPath === null)
    throw new Error("an exchange file name resolved outside the data root");
  return { configPath, keyPath };
}

/** Whether either of the working folder's two exchange file names is taken,
 * by anything, a link included. */
export function workingFolderExchangeFilesPresent(dataRoot: string): boolean {
  const { configPath, keyPath } = workingFolderExchangeFilePaths(dataRoot);
  return jobPathPresent(configPath) || jobPathPresent(keyPath);
}

/** The names of the working folder's two exchange files that may still be
 * there: taken by anything, a link included, or not known to be gone. */
export function workingFolderExchangeFilesLeft(
  dataRoot: string,
): Array<WorkingFolderExchangeFileName> {
  const { configPath, keyPath } = workingFolderExchangeFilePaths(dataRoot);
  const mayRemain = (filePath: string): boolean => {
    try {
      return fs.lstatSync(filePath, { throwIfNoEntry: false }) !== undefined;
    } catch {
      return true;
    }
  };
  return [
    ...(mayRemain(configPath) ? [JOB_FILE_NAMES.config] : []),
    ...(mayRemain(keyPath) ? [JOB_FILE_NAMES.key] : []),
  ];
}

/** Remove `filePath` if present, leaving the caller's own error the one
 * reported. */
function removeQuietly(filePath: string): void {
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // The failure that led here is the one the caller reports.
  }
}

/** Create `filePath` owner-only, failing when anything is at the name. A file
 * this call created is removed when its write fails. */
function createOwnerOnly(filePath: string, content: Buffer): void {
  const fd = fs.openSync(filePath, "wx", JOB_FILE_MODE);
  try {
    try {
      fs.writeFileSync(fd, content);
      fs.fchmodSync(fd, JOB_FILE_MODE);
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    removeQuietly(filePath);
    throw error;
  }
}

/**
 * Write `documents` into the working folder as `alcove.yaml` and
 * `.alcove.key`, each owner-only and created only where nothing is at the
 * name, a link included. Where the key file cannot be created the
 * configuration just written is removed.
 *
 * @returns the digests of the bytes written.
 * @throws {WorkingFolderFilesRefusedError} when either name is taken or the
 *   folder cannot be written.
 */
export function createWorkingFolderExchangeFiles(
  dataRoot: string,
  documents: { config: string; key: string },
): ExchangeFileDigests {
  const target = workingFolderExchangeFilePaths(dataRoot);
  const config = Buffer.from(documents.config, "utf8");
  const key = Buffer.from(documents.key, "utf8");
  let configWritten = false;
  try {
    createOwnerOnly(target.configPath, config);
    configWritten = true;
    createOwnerOnly(target.keyPath, key);
  } catch (error) {
    if (configWritten) removeQuietly(target.configPath);
    throw new WorkingFolderFilesRefusedError(
      (error as NodeJS.ErrnoException).code === "EEXIST"
        ? "present"
        : "unwritable",
    );
  }
  return { config: digestOf(config), key: digestOf(key) };
}

/**
 * Write `config` into the working folder as `alcove.yaml`, owner-only, for
 * `alcove invite` to mint over and write `.alcove.key` beside. Where anything
 * is already at the name, a link included, it is left as it is, and
 * `alcove invite` reads it as an operator's run there would.
 *
 * @returns whether the file was written.
 * @throws {WorkingFolderFilesRefusedError} `unwritable` when the folder
 *   cannot be written.
 */
export function createWorkingFolderConfiguration(
  dataRoot: string,
  config: string,
): boolean {
  const { configPath } = workingFolderExchangeFilePaths(dataRoot);
  try {
    createOwnerOnly(configPath, Buffer.from(config, "utf8"));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw new WorkingFolderFilesRefusedError("unwritable");
  }
}

/** Remove the working folder's exchange file names `names` lists, whatever
 * is at them: for a mint or an acceptance that failed, whose files only it
 * and its child wrote. */
export function removeWorkingFolderExchangeFiles(
  dataRoot: string,
  names: ReadonlyArray<WorkingFolderExchangeFileName> = [
    JOB_FILE_NAMES.config,
    JOB_FILE_NAMES.key,
  ],
): void {
  const { configPath, keyPath } = workingFolderExchangeFilePaths(dataRoot);
  if (names.includes(JOB_FILE_NAMES.key)) fs.rmSync(keyPath, { force: true });
  if (names.includes(JOB_FILE_NAMES.config))
    fs.rmSync(configPath, { force: true });
}

/** The shared secret the working folder's `.alcove.key` holds, read without
 * following a link, or undefined where no key file Alcove reads is there. */
export function workingFolderKeySecret(dataRoot: string): string | undefined {
  const key = readWorkingFolderExchangeFiles(dataRoot).key;
  return key === undefined ? undefined : keyFileSecret(key);
}

/**
 * The working folder's pair on disk: each file's bytes where a regular
 * file within its size bound is at the name, read without following a link,
 * else undefined.
 */
function readWorkingFolderExchangeFiles(dataRoot: string): {
  config: Buffer | undefined;
  key: Buffer | undefined;
} {
  const { configPath, keyPath } = workingFolderExchangeFilePaths(dataRoot);
  const key = readBoundedMountedBytes(keyPath, MAX_MOUNTED_KEY_FILE_BYTES, {
    followLink: false,
  });
  return {
    config: readConfigBytes(configPath),
    key: key.outcome === "read" ? key.bytes : undefined,
  };
}

function readConfigBytes(configPath: string): Buffer | undefined {
  const config = readBoundedMountedBytes(
    configPath,
    MAX_CONFIGURATION_FILE_BYTES,
    { followLink: false },
  );
  return config.outcome === "read" ? config.bytes : undefined;
}

/** The digests of the working folder's pair on disk, or undefined
 * unless both files are there ({@link readWorkingFolderExchangeFiles}). Where
 * `keyStored`, the pair's secret is in the `key_store` its configuration
 * names, and only the configuration need be there. */
export function workingFolderExchangeFileDigests(
  dataRoot: string,
  keyStored = false,
): ExchangeFileDigests | undefined {
  const files = readWorkingFolderExchangeFiles(dataRoot);
  if (files.config === undefined) return undefined;
  if (keyStored) return { config: digestOf(files.config), key: null };
  return files.key !== undefined
    ? { config: digestOf(files.config), key: digestOf(files.key) }
    : undefined;
}

/** Whether the working folder's `alcove.yaml`, read once without following a
 * link, names a `key_store`, under either spelling of its key. */
export function workingFolderNamesKeyStore(dataRoot: string): boolean {
  const document = workingFolderDocument(dataRoot);
  return (
    document !== undefined &&
    (document.key_store !== undefined || document.keyStore !== undefined)
  );
}

/**
 * Whether the working folder's pair is the one `expected` describes: the
 * configuration's bytes match `expected.config`, and, unless the secret is in
 * a key store, the key file's bytes match `expected.key` or the file holds
 * the original secret of the invitation `invitation` identifies, where one
 * is given.
 */
export function workingFolderExchangeFilesMatch(
  dataRoot: string,
  expected: ExchangeFileDigests,
  invitation: string | undefined,
): boolean {
  const files = readWorkingFolderExchangeFiles(dataRoot);
  if (files.config === undefined) return false;
  if (digestOf(files.config) !== expected.config) return false;
  if (expected.key === null) return true;
  if (files.key === undefined) return false;
  return (
    digestOf(files.key) === expected.key ||
    (invitation !== undefined && keyFileHoldsSecretOf(files.key, invitation))
  );
}

function keyFileHoldsSecretOf(key: Buffer, invitation: string): boolean {
  const secret = keyFileSecret(key);
  return secret !== undefined && invitationIdOf(secret) === invitation;
}

function keyFileSecret(key: Buffer): string | undefined {
  let parsed: unknown;
  try {
    parsed = parseSensitiveJson(key.toString("utf8"), "key file");
  } catch {
    return undefined;
  }
  const keyFile = KeyFileSchema.safeParse(parsed);
  return keyFile.success ? keyFile.data.sharedSecret : undefined;
}

/**
 * The credential fields the `connection.server` block of the working
 * folder's `alcove.yaml` states, read once without following a link, under
 * either spelling of each field's key. Empty where no regular file within the
 * size bound is at the name, or its bytes are not a YAML mapping with that
 * block.
 */
export function workingFolderServerCredentials(
  dataRoot: string,
): Partial<Record<CredentialFileField, string>> {
  const server = workingFolderConnection(dataRoot)?.server;
  if (!isMapping(server)) return {};
  const credentials: Partial<Record<CredentialFileField, string>> = {};
  for (const field of CREDENTIAL_FILE_FIELDS) {
    const yamlKey = CREDENTIAL_FILE_FIELD_SPELLINGS[field].yamlPath
      .split(".")
      .pop();
    for (const key of [yamlKey ?? field, field]) {
      const value = server[key];
      if (typeof value === "string") {
        credentials[field] = value;
        break;
      }
    }
  }
  return credentials;
}

/**
 * The `connection` block of the working folder's `alcove.yaml` as its YAML
 * states it, snake_case keys and all, read once without following a link and
 * not held to any schema. Undefined where no regular file within the size
 * bound is at the name, or its bytes are not a YAML mapping with that block.
 */
export function workingFolderConnection(
  dataRoot: string,
): Record<string, unknown> | undefined {
  const connection = workingFolderDocument(dataRoot)?.connection;
  return isMapping(connection) ? connection : undefined;
}

/**
 * The shared folders the `connection` block of the working folder's
 * `alcove.yaml` names (`path`, or `inbound_path` and `outbound_path`, under
 * either spelling), as `alcove exchange` opens them, read once without
 * following a link. A relative folder is left out: `alcove exchange` refuses a
 * file naming one. Empty where no folder can be read.
 */
export function workingFolderSharedFolders(dataRoot: string): Array<string> {
  const connection = workingFolderConnection(dataRoot);
  if (connection === undefined) return [];
  return [
    connection.path,
    connection.inbound_path,
    connection.inboundPath,
    connection.outbound_path,
    connection.outboundPath,
  ]
    .filter((folder) => typeof folder === "string" && folder !== "")
    .map((folder) => normalizeFiledropPath(folder as string))
    .filter((folder) => path.isAbsolute(folder));
}

/**
 * Whether the `connection.options` block of the working folder's
 * `alcove.yaml` turns retain mode on, under either spelling of its key, read
 * once without following a link. False where no YAML mapping is there to
 * read.
 */
export function workingFolderRetainFiles(dataRoot: string): boolean {
  const options = workingFolderConnection(dataRoot)?.options;
  return (
    isMapping(options) &&
    (options.retain_files === true || options.retainFiles === true)
  );
}

/**
 * Whether the `connection.options` block of the working folder's
 * `alcove.yaml` turns the lockless rendezvous on, under either spelling of
 * its key, read once without following a link: no invitation states the
 * setting. Undefined where no YAML mapping is there to read.
 */
export function workingFolderLocklessRendezvous(
  dataRoot: string,
): boolean | undefined {
  const document = workingFolderDocument(dataRoot);
  if (document === undefined) return undefined;
  const connection = document.connection;
  const options = isMapping(connection) ? connection.options : undefined;
  if (!isMapping(options)) return false;
  return (
    options.lockless_rendezvous === true || options.locklessRendezvous === true
  );
}

/** The working folder's `alcove.yaml` as the YAML mapping it states, read
 * once without following a link and not held to any schema, or undefined. */
function workingFolderDocument(
  dataRoot: string,
): Record<string, unknown> | undefined {
  const config = readConfigBytes(
    workingFolderExchangeFilePaths(dataRoot).configPath,
  );
  if (config === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = parseSensitiveYaml(config.toString("utf8"), CONFIGURATION_LABEL);
  } catch {
    return undefined;
  }
  return isMapping(parsed) ? parsed : undefined;
}

const CONFIGURATION_LABEL = "the working folder's exchange configuration";

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The working folder's `alcove.yaml` as text, read once without following a
 * link.
 *
 * @throws {Error} where no configuration within its size bound is there.
 */
export function workingFolderConfigurationText(dataRoot: string): string {
  const config = readConfigBytes(
    workingFolderExchangeFilePaths(dataRoot).configPath,
  );
  if (config === undefined)
    throw new Error("the working folder holds no configuration");
  return config.toString("utf8");
}
