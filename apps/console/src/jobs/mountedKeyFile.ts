/**
 * The key file beside the configuration the operator mounted: the
 * `.alcove.key` a console run of an OPENED configuration runs under, so the
 * run continues the exchange that file established instead of needing a new
 * invitation.
 *
 * The file is checked here and then handed to the CLI child by path: the child
 * reads the secret, and writes the rotated one back to the same file at the
 * handshake, as a command-line run does. Nothing here returns the secret, and
 * no refusal states anything read from the file -- the operator is told which
 * fault it is and nothing else.
 */

import {
  KeyFileSchema,
  keyFileRefusedAsNewer,
} from "@alcove/core/config/keyFile";
import { parseSensitiveJson } from "@alcove/document-schema/sensitiveFile";

import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";

import { readBoundedMountedFile } from "./boundedMountedFile";
import { resolveWorkdirFile } from "./workdir";

/** Upper bound, in bytes, on the key file this check reads. The file holds one
 * secret and one instant, so anything larger is not a key file. */
export const MAX_MOUNTED_KEY_FILE_BYTES = 10_000;

/** Which fault a refused mounted key file is: `newer` is one a newer Alcove
 * wrote ({@link keyFileRefusedAsNewer}). */
export type MountedKeyFileFault = "absent" | "invalid" | "newer";

const MOUNTED_KEY_FILE_FAULT_MESSAGES: Record<MountedKeyFileFault, string> = {
  absent: "your working folder holds no key file beside the configuration",
  invalid:
    "the key file beside the mounted configuration is not one Alcove can read",
  newer:
    "the key file beside the mounted configuration was written by a newer version of Alcove",
};

/**
 * Raised when an opened configuration's run finds no usable key file beside
 * the configuration. The message states nothing read from the file.
 */
export class MountedKeyFileRefusedError extends Error {
  constructor(readonly fault: MountedKeyFileFault) {
    super(MOUNTED_KEY_FILE_FAULT_MESSAGES[fault]);
    this.name = "MountedKeyFileRefusedError";
  }
}

/**
 * The path of the key file beside the mounted configuration, once it has been
 * read and checked against the key-file shape.
 *
 * Read through {@link readBoundedMountedFile}, so a FIFO, a device, or a file
 * over {@link MAX_MOUNTED_KEY_FILE_BYTES} at the name is refused as `invalid`
 * without blocking this synchronous server.
 *
 * @throws {MountedKeyFileRefusedError} `absent` when no file is at the name,
 *   `newer` when a newer Alcove wrote it, and `invalid` when it cannot be read
 *   or is not a key file.
 */
export function checkedMountedKeyFilePath(dataRoot: string): string {
  const filePath = resolveWorkdirFile(dataRoot, JOB_FILE_NAMES.key);
  if (filePath === null) throw new MountedKeyFileRefusedError("absent");
  const read = readBoundedMountedFile(filePath, MAX_MOUNTED_KEY_FILE_BYTES);
  if (read.outcome === "absent") throw new MountedKeyFileRefusedError("absent");
  if (read.outcome !== "read") throw new MountedKeyFileRefusedError("invalid");
  let parsed: unknown;
  try {
    parsed = parseSensitiveJson(read.source, "mounted key file");
  } catch {
    throw new MountedKeyFileRefusedError("invalid");
  }
  const keyFile = KeyFileSchema.safeParse(parsed);
  if (!keyFile.success)
    throw new MountedKeyFileRefusedError(
      keyFileRefusedAsNewer(keyFile.error) ? "newer" : "invalid",
    );
  return filePath;
}

/**
 * The `--key-file` a run of the mounted configuration is given: the checked
 * key file beside it, or, where the configuration names a `key_store`, the
 * name beside it unchecked. The CLI reads such a run's key from the store and
 * never the key file, so the console checks nothing of either.
 *
 * @throws {MountedKeyFileRefusedError} as {@link checkedMountedKeyFilePath},
 *   for a configuration naming no `key_store`.
 */
export function mountedRunKeyFilePath(
  dataRoot: string,
  namesKeyStore: boolean,
): string {
  if (!namesKeyStore) return checkedMountedKeyFilePath(dataRoot);
  const filePath = resolveWorkdirFile(dataRoot, JOB_FILE_NAMES.key);
  if (filePath === null) throw new MountedKeyFileRefusedError("absent");
  return filePath;
}

/**
 * Which fault {@link checkedMountedKeyFilePath} would refuse a run
 * of the mounted configuration with, or undefined where the key file beside it
 * is usable or the configuration names a `key_store`, whose run reads no key
 * file: read when the configuration is opened, so the operator learns of it
 * then rather than when the run starts.
 */
export function mountedKeyFileFault(
  dataRoot: string,
  namesKeyStore: boolean,
): MountedKeyFileFault | undefined {
  if (namesKeyStore) return undefined;
  try {
    checkedMountedKeyFilePath(dataRoot);
    return undefined;
  } catch (error) {
    if (error instanceof MountedKeyFileRefusedError) return error.fault;
    throw error;
  }
}
