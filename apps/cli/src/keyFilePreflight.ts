import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { pathInFolder } from "@alcove/cli-contract/config-paths";
import { UsageError } from "@alcove/errors/errors";
import {
  INSTEAD_OF_THE_KEY_FILE,
  KEY_FILE_MOUNT_POINT_FACT,
} from "@alcove/failure-causes/checkProblem";
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  messageWithOperatorText,
  operatorSuppliedText,
  operatorUsageError,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";
import {
  accessListCommandFailure,
  ownerOnlyTempPath,
  removeOwnerOnlyTemp,
  warnIfHardLinked,
  writeFileOwnerOnly,
} from "@alcove/party-files/fileUtils";
import { errnoClause } from "@alcove/party-files/ownPathError";
import { systemRealPath } from "@alcove/party-files/realPath";

import { classifyKeyPath } from "./keyPathClassification";
import type { NotRegularEntry } from "./keyPathClassification";
import { missingDrive, noDriveSentences } from "./missingDrive";

/** The consequence every pre-flight rejection states. */
const FAILS_AT_SAVE = "otherwise the run could not save the key file";

/**
 * What follows the folder to mount, in the instruction to mount the folder
 * that holds a key file that is a mount point of its own.
 */
export const INSTEAD_OF_THE_KEY_FILE_ALONE = `${INSTEAD_OF_THE_KEY_FILE}, and name the key file inside it with --key-file`;

/** Refuse a key path whose own name, or temp sibling `name`, is too long. */
function nameTooLongError(keyFilePath: string, name: string): UsageError {
  const which =
    name === keyFilePath
      ? messageWithOperatorText`its file name`
      : messageWithOperatorText`the temporary file written beside it (${operatorSuppliedText(name)})`;
  const message = messageWithOperatorText`key file path ${operatorSuppliedText(
    keyFilePath,
  )} is too long: ${which} exceeds the filesystem's name limit (ENAMETOOLONG). Choose a shorter key file name before running the exchange; ${FAILS_AT_SAVE}.`;
  return operatorUsageError(message);
}

/**
 * Refuse a key path whose own lookup failed with an errno the later checks do
 * not re-encounter, such as `EIO` from a network mount.
 */
function keyPathUncheckableError(
  keyFilePath: string,
  err: unknown,
): UsageError {
  const message = messageWithOperatorText`key file path ${operatorSuppliedText(
    keyFilePath,
  )} cannot be checked${errnoClause(err)}. Make the path reachable (on a network mount, check the mount), or choose a key file path elsewhere, before running the exchange; ${FAILS_AT_SAVE}.`;
  return operatorUsageError(message);
}

/**
 * Refuse a key path that names a directory or other non-regular entry, itself
 * or through a link to `linkedTo`.
 */
function notRegularFileError(
  keyFilePath: string,
  linkedTo: string,
  kind: NotRegularEntry,
): UsageError {
  const through =
    linkedTo === keyFilePath
      ? messageWithOperatorText``
      : messageWithOperatorText`, through a link to ${operatorSuppliedText(linkedTo)}`;
  const message = messageWithOperatorText`key file path ${operatorSuppliedText(
    keyFilePath,
  )} exists but is not a regular file (${kind}${through}). Move it aside before running the exchange; ${FAILS_AT_SAVE}.`;
  return operatorUsageError(message);
}

/**
 * Refuse a symbolic link that names no file, naming the link: saving the
 * rotated key writes through it and would have no file to replace.
 */
function danglingKeyLinkError(keyFilePath: string): UsageError {
  const message = messageWithOperatorText`key file ${operatorSuppliedText(
    keyFilePath,
  )} is a symbolic link that names no file. Point the link at the key file, or name the key file itself, before running the exchange; ${FAILS_AT_SAVE}.`;
  return operatorUsageError(message);
}

/** A write probe's name, or the temp name the writer gives it first. */
const PROBE_NAME = /^\.alcove-write-probe-\d+-[0-9a-f]{8}(\.tmp\.\d+)?$/;

/**
 * How old a probe's temp file is before the sweep removes it: another run's
 * probe fails if its temp file goes before the rename or link. An arbitrary
 * working value, above the 5 s the writer gives each command it runs.
 */
const STALE_PROBE_TEMP_MS = 60_000;

/** Remove the probe files an interrupted run left in `folder`, best effort. */
function sweepStaleProbes(folder: string): void {
  let names: string[];
  try {
    names = fs.readdirSync(folder);
  } catch {
    // The probe reports what is wrong with the folder.
    return;
  }
  for (const name of names) {
    const match = PROBE_NAME.exec(name);
    if (match === null) continue;
    const probe = pathInFolder(folder, name);
    try {
      if (match[1] === undefined) fs.unlinkSync(probe);
      else if (Date.now() - fs.lstatSync(probe).mtimeMs >= STALE_PROBE_TEMP_MS)
        removeOwnerOnlyTemp(probe);
    } catch {
      /* a concurrent run may have removed it first */
    }
  }
}

/** The writer's system calls that the folder's permissions can refuse. */
const FOLDER_WRITE_CALLS: ReadonlySet<string> = new Set([
  "mkdir",
  "unlink",
  "open",
  "rename",
]);

/** Whether `failure` is a command that ran and exited with a non-zero status. */
function exitedNonZero(failure: unknown): boolean {
  const { status, syscall } = (failure ?? {}) as {
    status?: unknown;
    syscall?: unknown;
  };
  // A command ended by its time limit has the `syscall` of its start.
  return typeof status === "number" && status !== 0 && syscall === undefined;
}

/**
 * What an owner-only write probe's failure is: a refused system call, an
 * access-list command that ran and exited with a non-zero status, or else a
 * check that could not be made, with what failed.
 */
export function classifyProbeFailure(
  err: unknown,
):
  | { kind: "system-call"; syscall: string }
  | { kind: "access-list-refused" }
  | { kind: "unchecked"; failure: unknown } {
  const { syscall } = err as NodeJS.ErrnoException;
  if (syscall !== undefined && !syscall.startsWith("spawnSync"))
    return { kind: "system-call", syscall };
  const command =
    err instanceof Error ? accessListCommandFailure(err) : undefined;
  return syscall === undefined && exitedNonZero(command)
    ? { kind: "access-list-refused" }
    : { kind: "unchecked", failure: command ?? err };
}

/**
 * Why the write probe's check could not be made: the failure's own text, or,
 * where that names the probe file, as the text of a command ended by a signal
 * does, the signal or the error code alone.
 */
export function uncheckedReason(
  failure: unknown,
  probePath: string,
): MessageWithOperatorText {
  const text = failure instanceof Error ? failure.message : String(failure);
  if (!text.includes(path.basename(probePath)))
    return messageWithOperatorText`: ${operatorSuppliedText(text)}`;
  const { signal } = failure as { signal?: unknown };
  return typeof signal === "string"
    ? messageWithOperatorText`: the program that limits a file there to its owner was stopped (${signal})`
    : messageWithOperatorText`${errnoClause(failure)}`;
}

/**
 * The refusal for the write probe's failure: a folder that cannot be written,
 * or read for the writer's directory flush; a volume that refused another step
 * of the save; or else a check that could not be made.
 */
function probeFailureError(
  parent: string,
  probePath: string,
  err: unknown,
): UsageError {
  const { syscall, path: failedPath } = err as NodeJS.ErrnoException;
  const parentText = operatorSuppliedText(parent);
  if (syscall === "open" && failedPath === path.dirname(probePath))
    return operatorUsageError(
      messageWithOperatorText`key file parent directory ${parentText} is not readable${errnoClause(err)}. Restore read permission on the directory before running the exchange; ${FAILS_AT_SAVE}.`,
    );
  if (syscall !== undefined && FOLDER_WRITE_CALLS.has(syscall))
    return operatorUsageError(
      messageWithOperatorText`key file parent directory ${parentText} is not writable${errnoClause(err)}. Restore write access - the directory's owner as well as its permissions, since in a container Alcove runs as its own account and a mounted directory keeps the owner it has outside - before running the exchange; ${FAILS_AT_SAVE}.`,
    );
  const failure = classifyProbeFailure(err);
  if (failure.kind === "unchecked")
    return operatorUsageError(
      messageWithOperatorText`key file parent directory ${parentText} could not be checked${uncheckedReason(failure.failure, probePath)}. Run the command again. If it fails again, correct the cause given here, or choose a key file path in another folder; ${FAILS_AT_SAVE}.`,
    );
  // The writer's own access-list error is no system error, and its text gives
  // steps for a file that exists, which the probe's does not.
  const reason =
    failure.kind === "access-list-refused"
      ? messageWithOperatorText`access to a file there could not be limited to its owner`
      : failure.syscall === "link"
        ? messageWithOperatorText`a hard link could not be made there${errnoClause(err)}`
        : messageWithOperatorText`a file could not be saved there${errnoClause(err)}`;
  return operatorUsageError(
    messageWithOperatorText`key file parent directory ${parentText} is on a volume that cannot hold the key file safely: ${reason}. Choose a key file path on another volume before running the exchange; ${FAILS_AT_SAVE}.`,
  );
}

/**
 * The mount points `/proc/self/mountinfo` lists: the fifth field of each line,
 * with the octal escapes the kernel writes for a space, tab, newline, or
 * backslash decoded.
 */
function mountPointsOf(mountinfo: string): Set<string> {
  const points = new Set<string>();
  for (const line of mountinfo.split("\n")) {
    const field = line.split(" ")[4];
    if (field !== undefined && field !== "")
      points.add(
        field.replace(/\\([0-7]{3})/g, (_, octal: string) =>
          String.fromCharCode(parseInt(octal, 8)),
        ),
      );
  }
  return points;
}

/**
 * Whether the directory entry at `keyFilePath` is itself a mount point, as a
 * key file bind-mounted on its own into a container is. Read from
 * `/proc/self/mountinfo`, so it answers only on Linux; elsewhere, or where that
 * file cannot be read, it answers false.
 */
export function keyFileIsMountPoint(keyFilePath: string): boolean {
  let mountinfo: string;
  try {
    mountinfo = fs.readFileSync("/proc/self/mountinfo", "utf8");
  } catch {
    return false;
  }
  const entry = path.join(
    systemRealPath(path.dirname(keyFilePath)),
    path.basename(keyFilePath),
  );
  return mountPointsOf(mountinfo).has(entry);
}

/**
 * Pre-flight validation for an authenticated exchange's key-file path, run
 * before any credential is presented. Creates the parent as
 * {@link saveKeyFile} does post-handshake, writes an empty probe file through
 * the writer that save uses, and rejects up front the cases where the save
 * would fail. Why the check runs pre-handshake:
 * docs/spec/CREDENTIAL_STORAGE.md, "Writable-and-readable-parent pre-flight".
 *
 * Returns the trimmed key-file path (leading/trailing whitespace removed,
 * without mutating the caller's value); the trimmed result is what the
 * caller must hand to {@link saveKeyFile}. Throws a {@link UsageError} (exit
 * 64) -- with the user-facing error strings -- when:
 *
 * - `keyFilePath` is missing or whitespace-only;
 * - the path is a symbolic link naming nothing;
 * - the path, or the file a link at it names, already exists but is a
 *   directory or other non-regular node;
 * - the path's own lookup fails with an errno the later checks do not
 *   re-encounter (an `EIO`, for example);
 * - the path, or the temp name the write creates beside it, is too long;
 * - the parent exists but is not a directory, or cannot be created, written,
 *   or (on POSIX) read;
 * - the parent's volume refuses another step of the save, such as the macOS
 *   access-list strip or, with `exclusive`, the hard link;
 * - the check itself could not be made, such as a command that did not start;
 * - on Linux, the key file is a mount point of its own.
 *
 * Where the path is a symbolic link, the checks after the first two test the
 * file it names and that file's directory, which the write replaces and
 * writes into. A key file with another hard link is warned about through `log`.
 *
 * Side effect: creates the parent directory (recursively) when it does not yet
 * exist, mirroring {@link saveKeyFile}; the creation is logged and left in place
 * even if a subsequent handshake or exchange fails. The checks then run once
 * more, since a path such as `new/../key` names nothing until `new` exists.
 *
 * `log` receives the parent-directory-created notice; pass the same logger
 * `runProtocol` uses so the message holds the run's context. `exclusive`
 * states that the run's next save is an exclusive one.
 * `afterCreatingParent` marks that second run; callers leave it unset.
 */
export function preflightKeyFilePath(
  keyFilePath: string,
  log: ReturnType<typeof getLogger>,
  { exclusive = false }: { exclusive?: boolean } = {},
  afterCreatingParent = false,
): string {
  // A missing or whitespace-only keyFilePath would otherwise create a file
  // named " " in the current directory instead of failing clearly; trimming
  // matches what the caller must hand to saveKeyFile (see the JSDoc above).
  if (typeof keyFilePath !== "string" || keyFilePath.trim().length === 0)
    throw new UsageError(
      "the key file path is empty. Name the key file with --key-file " +
        `before running the exchange; ${FAILS_AT_SAVE}.`,
    );
  const kfp = keyFilePath.trim();
  // saveKeyFile writes through a symlink to the file it names, renaming a temp
  // file onto that file in its own directory, so every check below tests the
  // file a link names and that file's directory.
  const classification = classifyKeyPath(kfp);
  if (classification.kind === "dangling-link") throw danglingKeyLinkError(kfp);
  if (
    classification.kind === "looping-link" ||
    classification.kind === "unfollowable-link"
  )
    throw keyPathUncheckableError(kfp, classification.error);
  const keyFileExists = classification.kind === "regular-file";
  let target = kfp;
  if (
    classification.kind === "unreadable" ||
    classification.kind === "link-target-unreadable"
  ) {
    if (classification.kind === "link-target-unreadable")
      target = classification.target;
    const err = classification.error;
    const code = (err as NodeJS.ErrnoException).code;
    // Fall through only for ENOENT, ENOTDIR, EACCES, and ELOOP -- the codes
    // the downstream parent/probe checks re-encounter and re-classify with
    // actionable guidance. Any other code (above all ENAMETOOLONG, which those
    // checks do not reproduce) stops pre-flight here, so it does not wrongly
    // pass and leave saveKeyFile to fail post-handshake, after the secret has
    // rotated.
    if (code === "ENAMETOOLONG") throw nameTooLongError(kfp, kfp);
    if (
      code !== "ENOENT" &&
      code !== "ENOTDIR" &&
      code !== "EACCES" &&
      code !== "ELOOP"
    )
      throw keyPathUncheckableError(kfp, err);
  } else if (classification.kind === "not-regular-file") {
    throw notRegularFileError(kfp, classification.target, classification.entry);
  } else {
    target = classification.target;
  }
  // Pre-validate the parent: create it if missing (mirroring saveKeyFile's
  // `mkdirSync({ recursive: true })`) and confirm it is a directory, so
  // saveKeyFile cannot fail here after the handshake (see the JSDoc above).
  const parent = path.dirname(target);
  const parentText = operatorSuppliedText(parent);
  let parentStat: fs.Stats | undefined;
  try {
    parentStat = fs.statSync(parent);
  } catch (err) {
    // ENOENT means the parent does not yet exist. saveKeyFile would create
    // it via `mkdirSync({ recursive: true })`, so do the same here. Any
    // failure that prevents creation (EACCES on a read-only ancestor, a
    // dangling symlink whose target cannot be created) is the real
    // misconfiguration and is reported with a clearer message.
    if ((err as NodeJS.ErrnoException).code !== "ENOENT")
      throw operatorUsageError(
        messageWithOperatorText`key file parent directory ${parentText} is not accessible${errnoClause(err)}. Make the directory reachable, or choose a key file path elsewhere, before running the exchange; ${FAILS_AT_SAVE}.`,
      );
    const drive = missingDrive(parent);
    if (drive !== undefined)
      throw operatorUsageError(
        messageWithOperatorText`key file parent directory ${parentText} does not exist. ${noDriveSentences(drive, "file")}`,
      );
    try {
      fs.mkdirSync(parent, { recursive: true });
      // Logged so a directory that appeared is explained even if the run
      // fails afterwards (see the JSDoc above).
      log.info(
        `created key file parent directory ${parent} (left in place if the ` +
          "exchange fails)",
      );
      parentStat = fs.statSync(parent);
    } catch (createErr) {
      // lstat can distinguish a dangling symlink (target missing) from a
      // truly absent path so the hint points at the actual cause.
      let hint = "";
      try {
        if (fs.lstatSync(parent).isSymbolicLink())
          hint = ": it is a symbolic link, possibly dangling";
      } catch {
        /* lstat failure: parent truly absent; default message applies. */
      }
      throw operatorUsageError(
        messageWithOperatorText`key file parent directory ${parentText} cannot be created${errnoClause(createErr)}${hint}. Create the directory, or choose a key file path in an existing writable directory, before running the exchange; ${FAILS_AT_SAVE}.`,
      );
    }
    if (!afterCreatingParent)
      return preflightKeyFilePath(kfp, log, { exclusive }, true);
  }
  if (!parentStat.isDirectory())
    throw operatorUsageError(
      messageWithOperatorText`key file parent ${parentText} exists but is not a directory. Choose a key file path inside a directory before running the exchange; ${FAILS_AT_SAVE}.`,
    );
  // Only once the parent exists: under a missing directory lstat fails ENOENT
  // before it measures the final component. The write's first act is on
  // `<name>.tmp.<pid>`, longer than the key's own name, so a name within a
  // few bytes of the limit fits and its temp sibling does not. On macOS and
  // Windows that is a folder, and the path checked is the file's in it.
  for (const name of [target, ownerOnlyTempPath(target)]) {
    try {
      fs.lstatSync(name);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENAMETOOLONG")
        throw nameTooLongError(target, name);
    }
  }
  // fs.accessSync(W_OK) is unreliable here (Windows checks only the read-only
  // attribute; Linux can misreport under capabilities like CAP_DAC_OVERRIDE),
  // so an empty file goes through the save's own writer. The random part of
  // the name keeps concurrent runs apart.
  sweepStaleProbes(parent);
  const probePath = pathInFolder(
    parent,
    `.alcove-write-probe-${process.pid}-` + crypto.randomUUID().slice(0, 8),
  );
  try {
    writeFileOwnerOnly(probePath, "", { exclusive });
  } catch (err) {
    throw probeFailureError(parent, probePath, err);
  } finally {
    // The writer removes its temp file; the probe itself is there after a
    // success, or after a rename whose directory flush failed.
    try {
      fs.unlinkSync(probePath);
    } catch {
      /* absent after most failures */
    }
  }
  // A bind mount of the key file alone passes every check above, but the
  // rename that saves the rotated key fails EBUSY on a mount point.
  if (keyFileExists && keyFileIsMountPoint(target)) {
    const message = messageWithOperatorText`key file ${operatorSuppliedText(
      target,
    )} ${KEY_FILE_MOUNT_POINT_FACT}. Mount the folder ${operatorSuppliedText(
      path.dirname(target),
    )}${INSTEAD_OF_THE_KEY_FILE_ALONE}, before running the exchange; ${FAILS_AT_SAVE}.`;
    throw operatorUsageError(message);
  }
  if (keyFileExists) warnIfHardLinked(kfp, "key file", "shared secret", log);
  return kfp;
}
