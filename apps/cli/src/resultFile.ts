import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { pathInFolder } from "@alcove/cli-contract/config-paths";
import { sameFileContent } from "@alcove/cli-contract/signing-identity-location";
import {
  NEW_SIGNING_KEY_TRUST,
  REPLACE_SHARED_SIGNING_KEY,
  SHARED_SIGNING_KEY_CONSEQUENCE,
  UNUSED_SHARED_SIGNING_KEY_REMEDY,
} from "@alcove/failure-causes/sharedSigningKey";
import { normalizeFiledropPath } from "@alcove/file-sync/fileSyncConnection";
import { UsageError } from "@alcove/errors/errors";
import { recordFileStamp } from "@alcove/records/recordFileStamp";
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  messageWithOperatorText,
  operatorSuppliedText,
  operatorUsageError,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndFitUnescaped } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { DEFAULT_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";
import type {
  MessageWithOperatorText,
  OperatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { shownPath } from "@alcove/party-files/commandLine";
import {
  ownerOnlyWriteCreatesFolder,
  writeFileOwnerOnly,
} from "@alcove/party-files/fileUtils";
import { errnoClause } from "@alcove/party-files/ownPathError";
import { pathForSystem } from "@alcove/party-files/realPath";
import type { OwnSigningIdentityFiles } from "@alcove/party-files/signingIdentityLocation";

import { mayHoldSecret } from "./util/dataIo";
import { startsWithUrlScheme } from "./util/positionals";
import { classifyProbeFailure, uncheckedReason } from "./writeProbeFailure";

/** Basename stem of the result file a run names itself. */
export const DEFAULT_RESULT_BASENAME = "alcove-results";

/**
 * The folder a run writes its files in: the `OUTPUT` folder it was given, or
 * the working directory when the result goes to stdout
 * (docs/spec/EXCHANGE_RECORD.md, Where a run's files go).
 */
export function runArtifactFolder(output: string | undefined): string {
  return output ?? ".";
}

/**
 * The file a run writes its result to: a new `alcove-results-<time>.csv` in
 * the `OUTPUT` folder, `<time>` being the stamp the run's record name has
 * ({@link recordFileStamp}), so the result pairs with its record by name
 * (docs/spec/EXCHANGE_RECORD.md, Result file name).
 */
export function resultFilePath(folder: string, createdAt: string): string {
  return pathInFolder(
    folder,
    `${DEFAULT_RESULT_BASENAME}-${recordFileStamp(createdAt)}.csv`,
  );
}

/**
 * The path `filePath` names, with every directory on the way resolved through
 * the filesystem (symlinks, and on Windows the name's case), so two spellings
 * of one place compare equal. The part of the path that does not exist yet is
 * kept as written.
 */
function canonicalPath(filePath: string): string {
  const absolute = pathForSystem(filePath);
  try {
    return fs.realpathSync.native(absolute);
  } catch {
    const parent = path.dirname(absolute);
    if (parent === absolute) return absolute;
    return path.join(canonicalPath(parent), path.basename(absolute));
  }
}

function isSameOrInside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

/** The fields of a connection that name the folders a file-drop run shares. */
export interface SharedFolderConnection {
  channel: string;
  path?: string;
  inboundPath?: string;
  outboundPath?: string;
  /** Other folders known to be shared. */
  alsoShared?: readonly string[];
}

/** The folders a file-drop `connection` shares; none on any other channel. */
export function filedropFolders(
  connection: SharedFolderConnection | undefined,
): string[] {
  if (connection?.channel !== "filedrop") return [];
  return [
    connection.path,
    connection.inboundPath,
    connection.outboundPath,
    ...(connection.alsoShared ?? []),
  ].filter((folder) => folder !== undefined);
}

/**
 * The folder of a file-drop `connection` ({@link filedropFolders}) that
 * `filePath` is the same as or inside, each folder read as a run opens it
 * ({@link normalizeFiledropPath}) and both paths resolved through the
 * filesystem; `undefined` on any other channel.
 */
export function sharedFolderHolding(
  connection: SharedFolderConnection,
  filePath: string,
): string | undefined {
  const canonical = canonicalPath(filePath);
  return filedropFolders(connection).find((folder) =>
    isSameOrInside(canonical, canonicalPath(normalizeFiledropPath(folder))),
  );
}

/** What the key in use risks in the shared folder and how to replace it.
 * `copy` is the file the run reads it from, where the shared one is a copy. */
function sharedKeyInUseAccount(
  copy?: OperatorSuppliedText,
): MessageWithOperatorText {
  const move =
    copy === undefined
      ? ""
      : messageWithOperatorText`move ${copy} somewhere else, `;
  return messageWithOperatorText`${SHARED_SIGNING_KEY_CONSEQUENCE} ${REPLACE_SHARED_SIGNING_KEY}, ${move}make a new key outside the shared folder with alcove signing fingerprint, and set signing.identity_file to the new file if your configuration names the old one. ${NEW_SIGNING_KEY_TRUST}`;
}

/**
 * The warnings a file-drop run gets for each of its own files placed inside a
 * folder the channel shares ({@link sharedFolderHolding}): the output folder,
 * or the working directory when the run writes its record there, the key
 * file, the signing identity file the run signs with, each other one this
 * party has (`ownSigningIdentityFiles`), and the log file. Empty on any other
 * channel or placement.
 */
export function runFilesInSharedFolderWarnings(params: {
  connection: SharedFolderConnection;
  output: string | undefined;
  writeRecord: boolean;
  keyFilePath: string | undefined;
  signingIdentityFilePath?: string;
  ownSigningIdentityFiles?: OwnSigningIdentityFiles;
  logFilePath?: string;
}): MessageWithOperatorText[] {
  const {
    connection,
    output,
    writeRecord,
    keyFilePath,
    signingIdentityFilePath,
    ownSigningIdentityFiles,
    logFilePath,
  } = params;
  if (connection.channel !== "filedrop") return [];
  const holding = (filePath: string): string | undefined =>
    sharedFolderHolding(connection, filePath);
  // Each path is cut to the per-value budget, so none crowds out the remedy. An
  // invitation may have written the shared folder's path, which stays unmarked
  // and is shown as the run opens it: its forward slashes are not escaped.
  const own = (filePath: string): OperatorSuppliedText =>
    operatorSuppliedText(shownPath(filePath));
  const folder = (folderPath: string): string =>
    redactAndFitUnescaped(
      normalizeFiledropPath(folderPath),
      DEFAULT_MAX_DISPLAY_LENGTH,
    );
  const warnings: MessageWithOperatorText[] = [];
  const runFolderShared =
    output !== undefined || writeRecord
      ? holding(runArtifactFolder(output))
      : undefined;
  if (runFolderShared !== undefined)
    warnings.push(
      output !== undefined
        ? messageWithOperatorText`the output folder ${own(output)} is inside the shared folder ${folder(runFolderShared)}, so anyone who can read that folder, your partner included, can read the result, the exchange record, and its keys. Name an output folder outside it.`
        : messageWithOperatorText`the working directory is inside the shared folder ${folder(runFolderShared)}, so anyone who can read that folder, your partner included, can read the exchange record and its keys written there. Run from a folder outside it, or name an output folder outside it.`,
    );
  const keyFileShared =
    keyFilePath !== undefined ? holding(keyFilePath) : undefined;
  if (keyFilePath !== undefined && keyFileShared !== undefined)
    warnings.push(
      messageWithOperatorText`the key file ${own(keyFilePath)} is inside the shared folder ${folder(keyFileShared)}, so anyone who can read that folder, your partner included, can read the shared secret it holds. Move it outside the folder and pass its new path with --key-file.`,
    );
  const identityFileShared =
    signingIdentityFilePath !== undefined
      ? holding(signingIdentityFilePath)
      : undefined;
  // A leftover key is warned of first: with the key in use moved away and a
  // leftover still beside the configuration, the command that makes a new key
  // would take the leftover.
  const leftoverKeyWarnings: MessageWithOperatorText[] = [];
  const keyInUseWarnings: MessageWithOperatorText[] = [];
  if (signingIdentityFilePath !== undefined && identityFileShared !== undefined)
    keyInUseWarnings.push(
      messageWithOperatorText`the signing key file ${own(signingIdentityFilePath)} is inside the shared folder ${folder(identityFileShared)}. ${sharedKeyInUseAccount()}`,
    );
  const warnedOf = new Set(
    signingIdentityFilePath === undefined
      ? []
      : [canonicalPath(signingIdentityFilePath)],
  );
  const keyInUse = signingIdentityFilePath ?? ownSigningIdentityFiles?.inUse;
  const canonicalKeyInUse =
    keyInUse === undefined ? undefined : canonicalPath(keyInUse);
  for (const identityFile of ownSigningIdentityFiles?.present ?? []) {
    const canonical = canonicalPath(identityFile);
    const shared = holding(identityFile);
    if (shared === undefined || warnedOf.has(canonical)) continue;
    warnedOf.add(canonical);
    const found = messageWithOperatorText`the signing key file ${own(identityFile)} is inside the shared folder ${folder(shared)}.`;
    if (canonical === canonicalKeyInUse)
      keyInUseWarnings.push(
        messageWithOperatorText`${found} This run does not sign with it. ${sharedKeyInUseAccount()}`,
      );
    else if (keyInUse !== undefined && sameFileContent(identityFile, keyInUse))
      keyInUseWarnings.push(
        messageWithOperatorText`${found} It is a copy of your signing key ${own(keyInUse)}. ${sharedKeyInUseAccount(own(keyInUse))}`,
      );
    else
      leftoverKeyWarnings.push(
        messageWithOperatorText`${found} This run does not sign with it. ${SHARED_SIGNING_KEY_CONSEQUENCE} ${UNUSED_SHARED_SIGNING_KEY_REMEDY}`,
      );
  }
  warnings.push(...leftoverKeyWarnings, ...keyInUseWarnings);
  const logFileShared =
    logFilePath !== undefined ? holding(logFilePath) : undefined;
  if (logFilePath !== undefined && logFileShared !== undefined)
    warnings.push(
      messageWithOperatorText`the log file ${own(logFilePath)} is inside the shared folder ${folder(logFileShared)}, so anyone who can read that folder, your partner included, can read what this run logs. Name a log file outside it with --log-file.`,
    );
  return warnings;
}

function outputFolderError(
  output: string,
  problem: string | MessageWithOperatorText,
  remedy: string,
): UsageError {
  const named = mayHoldSecret(output)
    ? "the output folder"
    : messageWithOperatorText`the output folder ${operatorSuppliedText(output)}`;
  const message = messageWithOperatorText`${named} ${problem}. ${remedy} Nothing was sent to your partner.`;
  return operatorUsageError(message);
}

/**
 * Make sure the run can write its files in `output` before the partner is
 * contacted: a missing folder is created (recursively, and left in place if
 * the run fails afterwards), and the folder is then shown writable by creating
 * and removing a probe file in it, through a folder of its own where an
 * owner-only write makes one ({@link ownerOnlyWriteCreatesFolder}). Throws a
 * {@link UsageError} (exit 64) when `output` names something other than a
 * folder, nothing is there and it is written as a URL, the folder cannot be
 * checked, created or written, or its volume cannot limit a file there to its
 * owner.
 */
export function preflightOutputFolder(
  output: string,
  log: ReturnType<typeof getLogger>,
): void {
  let stat: fs.Stats | undefined;
  try {
    stat = fs.statSync(output);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT")
      throw outputFolderError(
        output,
        `cannot be checked${errnoClause(err)}`,
        "Make the folder reachable, or name another folder as the output.",
      );
  }
  if (stat === undefined) {
    if (output.includes("://") || startsWithUrlScheme(output))
      throw new UsageError(
        "The output folder given is an address, not a folder on this " +
          "computer. Name a folder for the results. Nothing was sent to your " +
          "partner.",
      );
    try {
      fs.mkdirSync(output, { recursive: true });
    } catch (err) {
      throw outputFolderError(
        output,
        `cannot be created${errnoClause(err)}`,
        "Create the folder, or name an existing writable folder as the output.",
      );
    }
    log.info(
      `created the output folder${mayHoldSecret(output) ? "" : ` ${shownPath(output)}`} ` +
        "(left in place if the exchange fails)",
    );
  } else if (!stat.isDirectory())
    throw outputFolderError(
      output,
      "is a file, not a folder",
      "The output argument names the folder the run writes its result, " +
        "record, and receipt in: name a folder (for example ./).",
    );
  const probeName = `.alcove-write-probe-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  const probe = pathInFolder(output, probeName);
  let writeError: unknown;
  if (ownerOnlyWriteCreatesFolder()) {
    // A folder can allow a new file and refuse a new folder, so the probe is
    // written as the run writes its files.
    try {
      writeFileOwnerOnly(probe, "");
    } catch (err) {
      if (!fs.existsSync(probe)) throw probeWriteError(output, probe, err);
      writeError = err;
    }
  } else {
    let fd: number;
    try {
      fd = fs.openSync(
        probe,
        fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
      );
    } catch (err) {
      throw notWritable(output, err);
    }
    try {
      fs.closeSync(fd);
    } catch (err) {
      writeError = err;
    }
  }
  try {
    fs.rmSync(probe, { force: true });
  } catch (err) {
    const removal = `the check could not remove its probe file ${probeName}${errnoClause(err)}`;
    throw outputFolderError(
      output,
      writeError === undefined
        ? `was checked for write access, but ${removal}`
        : `is not writable${errnoClause(writeError)}, and ${removal}`,
      `The probe file was left behind and can be deleted. Make sure the ` +
        `run's user can delete files in the folder, or name another folder ` +
        `as the output.`,
    );
  }
  if (writeError !== undefined) throw notWritable(output, writeError);
}

/** The refusal for an owner-only probe write that left no probe file. */
function probeWriteError(
  output: string,
  probePath: string,
  err: unknown,
): UsageError {
  const failure = classifyProbeFailure(err);
  if (failure.kind === "system-call") return notWritable(output, err);
  if (failure.kind === "access-list-refused")
    return outputFolderError(
      output,
      "is on a volume that cannot hold the run's files safely: access to a " +
        "file there could not be limited to its owner",
      "Name a folder on another volume as the output.",
    );
  return outputFolderError(
    output,
    messageWithOperatorText`could not be checked${uncheckedReason(failure.failure, probePath)}`,
    "Run the command again. If it fails again, correct the cause given " +
      "here, or name another folder as the output.",
  );
}

function notWritable(output: string, err: unknown): UsageError {
  return outputFolderError(
    output,
    `is not writable${errnoClause(err)}`,
    "Restore write access to it - in a container, the folder's owner as " +
      "well as its permissions - or name another folder as the output.",
  );
}
