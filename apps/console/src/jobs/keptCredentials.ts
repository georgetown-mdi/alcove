/**
 * Which pasted credentials an `alcove.yaml` names, and the record beside each
 * one of the files that do, so that a start in another folder does not delete
 * a credential in use. Contract: docs/spec/SERVER_JOB_CONNECTIONS.md, "Keeping
 * a pasted credential".
 */

import fs from "node:fs";
import path from "node:path";

import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { SIGNING_IDENTITY_FILE_NAME } from "@alcove/cli-contract/signing-identity-location";
import { getLogger } from "@alcove/untrusted-text/logger";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";
import { writeFileOwnerOnly } from "@alcove/party-files/fileUtils";

import {
  MAX_CONFIGURATION_FILE_BYTES,
  readBoundedMountedFile,
} from "./boundedMountedFile";
import {
  credentialReferencePath,
  realpathOrResolved,
} from "./consoleOwnedFiles";

const log = getLogger("job-api");

/** The errno of `error`, alone: its message holds a path. */
function errnoOf(error: unknown): string {
  return error instanceof Error && "code" in error
    ? String(error.code)
    : "unknown";
}

/** Warn that `name`, an entry of the folder of pasted credentials, could not
 * be checked or deleted. */
export function warnCredentialEntryLeft(name: string, error: unknown): void {
  log.warn(
    `Could not check or delete ${name} in the console's credential folder ` +
      `(${errnoOf(error)}). The console tries again later; to remove it now, ` +
      "delete it yourself.",
  );
}

/** Warn that no record could be written for `name`, a credential an
 * `alcove.yaml` names. */
function warnCredentialUseNotNoted(name: string, error: unknown): void {
  log.warn(
    `Could not note that ${name} in the console's credential folder is in use ` +
      `(${errnoOf(error)}). Keep the file: alcove.yaml names it. The console ` +
      "tries again later.",
  );
}

/** A credential's file name, the UUID the console gave it. */
const CREDENTIAL_NAME = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * A record's file name: the credential's, then the folder holding the
 * `alcove.yaml` ({@link folderId}). Its content is that file's path and
 * nothing else.
 */
const RECORD_NAME = /^([0-9a-f-]{36})\.(\d+-\d+)$/;

/**
 * The folder an interrupted write of a credential or a record leaves on macOS
 * and Windows, with what it had written inside.
 */
const INTERRUPTED_WRITE_NAME = /^[0-9a-f-]{36}(?:\.\d+-\d+)?\.tmp\.\d+$/;

/** Whether `name`, a folder's in the folder of pasted credentials, is that of
 * an interrupted write. */
export function isInterruptedWriteFolder(name: string): boolean {
  return INTERRUPTED_WRITE_NAME.test(name);
}

/**
 * What tells one folder from another at the same path, as two folders mounted
 * in turn at `/work` are: its file number and when it was made. A folder that
 * cannot be read gets an id no folder has.
 */
function folderId(folder: string): string {
  try {
    const { ino, birthtimeNs } = fs.statSync(folder, { bigint: true });
    // Node reads both as signed, and RECORD_NAME holds digits alone.
    return `${BigInt.asUintN(64, ino)}-${BigInt.asUintN(64, birthtimeNs)}`;
  } catch {
    return "0-0";
  }
}

function configurationPath(dataRoot: string): string {
  return path.resolve(dataRoot, JOB_FILE_NAMES.config);
}

function recordPath(credential: string, dataRoot: string): string {
  return `${credential}.${folderId(path.resolve(dataRoot))}`;
}

/**
 * Whether the `alcove.yaml` at `configPath` names `credential` in its server
 * block, by a path that leads to it, links followed, or that ends in its file
 * name: a credential folder mounted at another path changes every path but not
 * the name. `unknown` where the file cannot be read as a configuration,
 * `absent` where no file is there.
 */
function namesCredential(
  configPath: string,
  credential: string,
): "yes" | "no" | "absent" | "unknown" {
  const read = readBoundedMountedFile(configPath, MAX_CONFIGURATION_FILE_BYTES);
  if (read.outcome === "absent") return "absent";
  if (read.outcome !== "read") return "unknown";
  let document: unknown;
  try {
    document = parseSensitiveYaml(read.source, "exchange configuration");
  } catch {
    return "unknown";
  }
  const connection = isMapping(document) ? document.connection : undefined;
  if (!isMapping(connection)) return "unknown";
  if (!isMapping(connection.server)) return "no";
  const name = path.basename(credential);
  const target = realpathOrResolved(credential);
  return Object.values(connection.server).some((value) => {
    if (typeof value !== "string") return false;
    const named = credentialReferencePath(value, path.dirname(configPath));
    return (
      named !== undefined &&
      (path.basename(named) === name || realpathOrResolved(named) === target)
    );
  })
    ? "yes"
    : "no";
}

/** Whether the `alcove.yaml` in `dataRoot` names `credential`, which keeps its
 * file once this console stops. */
export function namedInWorkingFolder(
  credential: string,
  dataRoot: string,
): boolean {
  return namesCredential(configurationPath(dataRoot), credential) === "yes";
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Record that the `alcove.yaml` in `dataRoot` names `credential`, readable by
 * this account alone. Returns whether no record said so before.
 */
export function recordNaming(credential: string, dataRoot: string): boolean {
  const record = recordPath(credential, dataRoot);
  const recorded = recordedConfiguration(record);
  const configPath = configurationPath(dataRoot);
  if (recorded !== configPath) writeFileOwnerOnly(record, configPath);
  return recorded === undefined;
}

/** The path `record` holds, or undefined where it cannot be read. */
function recordedConfiguration(record: string): string | undefined {
  try {
    return fs.readFileSync(record, "utf8");
  } catch {
    return undefined;
  }
}

/** Drop the record that the `alcove.yaml` in `dataRoot` names `credential`
 * once a write that was to name it has ended without doing so. With no file
 * there, only a record this write made (`recordedHere`) is dropped: an earlier
 * one can be of a file the operator has since moved. */
export function endNaming(
  credential: string,
  dataRoot: string,
  recordedHere: boolean,
): void {
  const names = namesCredential(configurationPath(dataRoot), credential);
  if (names !== "no" && !(names === "absent" && recordedHere)) return;
  const record = recordPath(credential, dataRoot);
  try {
    fs.rmSync(record, { force: true });
  } catch (error) {
    warnCredentialEntryLeft(path.basename(record), error);
  }
}

/** Whether the `alcove.yaml` that `record` is of may still name `credential`:
 * all but a file read in the same folder that does not. */
function mayStillName(record: string, credential: string): boolean {
  const configPath = recordedConfiguration(record);
  if (configPath === undefined) return true;
  const folder = RECORD_NAME.exec(path.basename(record))?.[2];
  return (
    folderId(path.dirname(configPath)) !== folder ||
    namesCredential(configPath, credential) !== "no"
  );
}

function recordsOf(credential: string): Array<string> {
  const folder = path.dirname(credential);
  return fs
    .readdirSync(folder)
    .filter((name) => RECORD_NAME.exec(name)?.[1] === path.basename(credential))
    .map((name) => path.join(folder, name));
}

/**
 * Record the file at `entryPath` in the folder of pasted credentials where it
 * is a credential the `alcove.yaml` in `dataRoot` names, so that a file copied
 * into another folder counts from the time a console runs there. Returns
 * whether it is one, a record that cannot be written being logged alone.
 */
export function recordIfNamed(entryPath: string, dataRoot: string): boolean {
  const name = path.basename(entryPath);
  if (!CREDENTIAL_NAME.test(name)) return false;
  if (namesCredential(configurationPath(dataRoot), entryPath) !== "yes")
    return false;
  try {
    recordNaming(entryPath, dataRoot);
  } catch (error) {
    warnCredentialUseNotNoted(name, error);
  }
  return true;
}

/**
 * Whether a sweep keeps the file at `entryPath` in the folder of pasted
 * credentials: a credential among `held` or that an `alcove.yaml` may name, a
 * record of one, or the signing key of a signing folder used for credentials
 * too. A credential the `alcove.yaml` in `dataRoot` names is recorded and kept.
 * Anything else is what an interrupted write left.
 */
export function isKeptCredentialEntry(
  entryPath: string,
  dataRoot: string,
  held: ReadonlyArray<string>,
): boolean {
  const name = path.basename(entryPath);
  if (name === SIGNING_IDENTITY_FILE_NAME) return true;
  const recorded = RECORD_NAME.exec(name)?.[1];
  if (recorded !== undefined) {
    const credential = path.join(path.dirname(entryPath), recorded);
    return (
      fs.existsSync(credential) &&
      (held.includes(credential) || mayStillName(entryPath, credential))
    );
  }
  if (!CREDENTIAL_NAME.test(name)) return false;
  if (held.includes(entryPath)) return true;
  if (recordIfNamed(entryPath, dataRoot)) return true;
  return recordsOf(entryPath).some((record) => mayStillName(record, entryPath));
}
