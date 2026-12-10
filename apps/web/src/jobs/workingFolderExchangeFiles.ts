/**
 * The `alcove.yaml` and `.alcove.key` of a console webrtc exchange. For an
 * invitation the console writes `alcove.yaml` and its `alcove invite` child
 * writes the key; for an acceptance the console writes both when the run
 * starts. The CLI rotates the key and records the partner's pin in them in
 * place, so the same folder runs the exchange again from the command line.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { z } from "zod";

import {
  AllowedRelaySchema,
  KeyFileSchema,
  editSensitiveYamlDocument,
  parseSensitiveJson,
  parseSensitiveYaml,
} from "@alcove/core";

import {
  CREDENTIAL_FILE_FIELDS,
  CREDENTIAL_FILE_FIELD_SPELLINGS,
} from "@jobContract/connectionPathFields";
import { JOB_FILE_NAMES } from "@jobContract/intentSchemas";

import { JOB_FILE_MODE, jobPathPresent, resolveWorkdirFile } from "./workdir";
import { MAX_CONFIGURATION_FILE_BYTES } from "./configLoad";
import { MAX_MOUNTED_KEY_FILE_BYTES } from "./mountedKeyFile";
import { readBoundedMountedBytes } from "./boundedMountedFile";

import type { CredentialFileField } from "@jobContract/connectionPathFields";
import type { WorkingFolderExchangeFileName } from "@jobContract/consoleInvitation";

/** The paths of an exchange's configuration and key file. */
export interface ExchangeFilePaths {
  configPath: string;
  keyPath: string;
}

/** A sha256 digest of each file's bytes, so no secret is kept. */
export interface ExchangeFileDigests {
  config: string;
  key: string;
}

/**
 * What identifies an invitation: a digest of its original shared secret, so
 * the console keeps no secret past the run that used it.
 */
export function invitationIdOf(sharedSecret: string): string {
  return crypto.createHash("sha256").update(sharedSecret).digest("hex");
}

/** What identifies the encoded invitation an acceptance was posted with, so
 * a retry posting it again is told from another invitation's acceptance. */
export function acceptedInvitationIdOf(encoded: string): string {
  return crypto.createHash("sha256").update(encoded).digest("hex");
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
 * Thrown when a webrtc run cannot run over or write its files in the working
 * folder: `present` when an `alcove.yaml` or `.alcove.key` is already there
 * and is not the run's own, `unwritable` when the folder refused the write,
 * `absent` when an inviter's run finds neither file its invitation's mint
 * left. `heldByConsoleExchange` says both files are there with the bytes an
 * earlier exchange on this console left. Nothing is left behind.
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
export function createOwnerOnly(filePath: string, content: Buffer): void {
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
 * Write `config` into the working folder as `alcove.yaml`, owner-only and
 * only where nothing is at either exchange file name, for `alcove invite` to
 * mint over and write `.alcove.key` beside.
 *
 * @throws {WorkingFolderFilesRefusedError} when either name is taken or the
 *   folder cannot be written.
 */
export function createWorkingFolderConfiguration(
  dataRoot: string,
  config: string,
): void {
  if (workingFolderExchangeFilesPresent(dataRoot))
    throw new WorkingFolderFilesRefusedError("present");
  const { configPath } = workingFolderExchangeFilePaths(dataRoot);
  try {
    createOwnerOnly(configPath, Buffer.from(config, "utf8"));
  } catch (error) {
    throw new WorkingFolderFilesRefusedError(
      (error as NodeJS.ErrnoException).code === "EEXIST"
        ? "present"
        : "unwritable",
    );
  }
}

/** Remove both of the working folder's exchange file names, whatever is at
 * them: for a mint that failed, whose files only it and its child wrote. */
export function removeWorkingFolderExchangeFiles(dataRoot: string): void {
  const { configPath, keyPath } = workingFolderExchangeFilePaths(dataRoot);
  fs.rmSync(keyPath, { force: true });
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
 * unless both files are there ({@link readWorkingFolderExchangeFiles}). */
export function workingFolderExchangeFileDigests(
  dataRoot: string,
): ExchangeFileDigests | undefined {
  const files = readWorkingFolderExchangeFiles(dataRoot);
  return files.config !== undefined && files.key !== undefined
    ? { config: digestOf(files.config), key: digestOf(files.key) }
    : undefined;
}

/**
 * Whether the working folder's pair is the one `expected` describes: the
 * configuration's bytes match `expected.config`, and the key file's bytes
 * match `expected.key` or the file holds the original secret of the
 * invitation `invitation` identifies.
 */
export function workingFolderExchangeFilesMatch(
  dataRoot: string,
  expected: ExchangeFileDigests,
  invitation: string,
): boolean {
  const files = readWorkingFolderExchangeFiles(dataRoot);
  if (files.config === undefined || files.key === undefined) return false;
  if (digestOf(files.config) !== expected.config) return false;
  return (
    digestOf(files.key) === expected.key ||
    keyFileHoldsSecretOf(files.key, invitation)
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
 * Remove the working folder's pair only when both files still have exactly
 * the bytes `written` describes; anything else is left as it is.
 *
 * @returns whether the pair was removed.
 */
export function removeUnchangedWorkingFolderExchangeFiles(
  dataRoot: string,
  written: ExchangeFileDigests,
): boolean {
  const current = workingFolderExchangeFileDigests(dataRoot);
  if (
    current === undefined ||
    current.config !== written.config ||
    current.key !== written.key
  )
    return false;
  const { configPath, keyPath } = workingFolderExchangeFilePaths(dataRoot);
  fs.rmSync(keyPath, { force: true });
  fs.rmSync(configPath, { force: true });
  return true;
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
  return isMapping(parsed) && isMapping(parsed.connection)
    ? parsed.connection
    : undefined;
}

const ALLOWED_RELAYS_PATH = ["connection", "allowed_relays"];

const CONFIGURATION_LABEL = "the working folder's exchange configuration";

const StatedAllowedRelaysSchema = z.array(AllowedRelaySchema).optional();

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The `connection.allowed_relays` a configuration's bytes state, each entry
 * normalized by core's rule, or undefined where they state none. Null where
 * the bytes are not a YAML mapping with a `connection` mapping, or the key
 * holds anything but a list of entries.
 */
function statedAllowedRelays(config: Buffer): Array<string> | undefined | null {
  let parsed: unknown;
  try {
    parsed = parseSensitiveYaml(config.toString("utf8"), CONFIGURATION_LABEL);
  } catch {
    return null;
  }
  if (!isMapping(parsed) || !isMapping(parsed.connection)) return null;
  const stated = StatedAllowedRelaysSchema.safeParse(
    parsed.connection.allowed_relays,
  );
  return stated.success ? stated.data : null;
}

function sameAllowedRelays(
  a: ReadonlyArray<string> | undefined,
  b: ReadonlyArray<string> | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((entry, index) => entry === b[index]);
}

/**
 * The working folder's `alcove.yaml` with each of `edits` set at its path,
 * every other line keeping its bytes where the YAML writer allows. Nothing is
 * written ({@link replaceWorkingFolderConfiguration}).
 *
 * @throws {Error} where no configuration within its size bound is there, or
 *   it is not YAML.
 */
export function editedWorkingFolderConfiguration(
  dataRoot: string,
  edits: ReadonlyArray<{ path: ReadonlyArray<string>; value: unknown }>,
): string {
  const { configPath } = workingFolderExchangeFilePaths(dataRoot);
  const config = readConfigBytes(configPath);
  if (config === undefined)
    throw new Error("the working folder holds no configuration to edit");
  return editSensitiveYamlDocument(
    config.toString("utf8"),
    CONFIGURATION_LABEL,
    (doc) => {
      for (const { path: keyPath, value } of edits)
        doc.setIn([...keyPath], value);
    },
  );
}

/**
 * Replace the working folder's `alcove.yaml` with `config`: a new owner-only
 * file renamed over its name, so a link put there is replaced rather than
 * written through.
 *
 * @throws {WorkingFolderFilesRefusedError} `unwritable` where it cannot be
 *   replaced.
 */
export function replaceWorkingFolderConfiguration(
  dataRoot: string,
  config: string,
): void {
  const { configPath } = workingFolderExchangeFilePaths(dataRoot);
  try {
    writeReplacing(configPath, Buffer.from(config, "utf8"), JOB_FILE_MODE);
  } catch {
    throw new WorkingFolderFilesRefusedError("unwritable");
  }
}

/**
 * Set the working folder's `alcove.yaml`, whose bytes have the digest
 * `expectedConfig`, to state `allowedRelays` as its
 * `connection.allowed_relays`, removing the key where that is undefined. A
 * file already stating that list is left as it is. Every other line keeps
 * its bytes where the YAML writer allows, and the file is replaced by a new
 * owner-only file renamed over its name, so a link put there is replaced
 * rather than written through.
 *
 * @returns the digest of the bytes written, or undefined where nothing was.
 * @throws {WorkingFolderFilesRefusedError} `present` where the file's bytes
 *   are not those, `unwritable` where it is no configuration this can edit
 *   or cannot be replaced.
 */
export function setWorkingFolderAllowedRelays(
  dataRoot: string,
  expectedConfig: string,
  allowedRelays: ReadonlyArray<string> | undefined,
): string | undefined {
  const { configPath } = workingFolderExchangeFilePaths(dataRoot);
  const config = readConfigBytes(configPath);
  if (config === undefined || digestOf(config) !== expectedConfig)
    throw new WorkingFolderFilesRefusedError("present");
  const stated = statedAllowedRelays(config);
  if (stated !== null && sameAllowedRelays(stated, allowedRelays))
    return undefined;
  let edited: Buffer;
  try {
    edited = Buffer.from(
      editSensitiveYamlDocument(
        config.toString("utf8"),
        CONFIGURATION_LABEL,
        (doc) => {
          if (allowedRelays === undefined) doc.deleteIn(ALLOWED_RELAYS_PATH);
          else doc.setIn(ALLOWED_RELAYS_PATH, [...allowedRelays]);
        },
      ),
      "utf8",
    );
    writeReplacing(configPath, edited, JOB_FILE_MODE);
  } catch {
    throw new WorkingFolderFilesRefusedError("unwritable");
  }
  return digestOf(edited);
}

/**
 * Write `content` to a new file beside `destination`, flush it, and rename it
 * over `destination`, so an interrupted write leaves what was there as it was.
 */
function writeReplacing(
  destination: string,
  content: string | Buffer,
  mode: number,
): void {
  const temporary = path.join(
    path.dirname(destination),
    `.${path.basename(destination)}.${crypto.randomUUID()}.tmp`,
  );
  let renamed = false;
  try {
    const fd = fs.openSync(temporary, "wx", mode);
    try {
      fs.writeFileSync(fd, content);
      fs.fchmodSync(fd, mode);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, destination);
    renamed = true;
  } finally {
    if (!renamed) fs.rmSync(temporary, { force: true });
  }
}
