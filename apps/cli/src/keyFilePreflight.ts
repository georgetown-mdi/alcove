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
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import {
  ownerOnlyTempPath,
  warnIfHardLinked,
} from "@alcove/party-files/fileUtils";
import { systemRealPath } from "@alcove/party-files/realPath";

import { classifyKeyPath } from "./keyPathClassification";
import type { NotRegularEntry } from "./keyPathClassification";
import { missingDrive, noDriveSentences } from "./missingDrive";

/** The consequence every pre-flight rejection states. */
const FAILS_AFTER_KEY_EXCHANGE =
  "otherwise saving the rotated key would fail after the key exchange and " +
  "both parties would need to re-invite";

/**
 * What follows the folder to mount, in the instruction to mount the folder
 * that holds a key file that is a mount point of its own.
 */
export const INSTEAD_OF_THE_KEY_FILE_ALONE = `${INSTEAD_OF_THE_KEY_FILE}, and name the key file inside it with --key-file`;

/** The refusal for `message`, keeping the spans the operator supplied. */
function refusal(message: ReturnType<typeof messageWithOperatorText>) {
  return keepOperatorSuppliedText(new UsageError(message.text), message);
}

/** Refuse a key path whose own name, or temp sibling `name`, is too long. */
function nameTooLongError(keyFilePath: string, name: string): UsageError {
  const which =
    name === keyFilePath
      ? messageWithOperatorText`its file name`
      : messageWithOperatorText`the temporary file written beside it (${operatorSuppliedText(name)})`;
  const message = messageWithOperatorText`key file path ${operatorSuppliedText(
    keyFilePath,
  )} is too long: ${which} exceeds the filesystem's name limit (ENAMETOOLONG). Choose a shorter key file name before running the exchange; ${FAILS_AFTER_KEY_EXCHANGE}.`;
  return keepOperatorSuppliedText(new UsageError(message.text), message);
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
  )} cannot be checked: ${operatorSuppliedText(err instanceof Error ? err.message : String(err))}. Make the path reachable (on a network mount, check the mount), or choose a key file path elsewhere, before running the exchange; ${FAILS_AFTER_KEY_EXCHANGE}.`;
  return keepOperatorSuppliedText(new UsageError(message.text), message);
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
  )} exists but is not a regular file (${kind}${through}). Move it aside before running the exchange; ${FAILS_AFTER_KEY_EXCHANGE}.`;
  return keepOperatorSuppliedText(new UsageError(message.text), message);
}

/**
 * Refuse a symbolic link that names no file, naming the link: saving the
 * rotated key writes through it and would have no file to replace.
 */
function danglingKeyLinkError(keyFilePath: string): UsageError {
  const message = messageWithOperatorText`key file ${operatorSuppliedText(
    keyFilePath,
  )} is a symbolic link that names no file. Point the link at the key file, or name the key file itself, before running the exchange; ${FAILS_AFTER_KEY_EXCHANGE}.`;
  return keepOperatorSuppliedText(new UsageError(message.text), message);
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
 * before any credential is presented. Mirrors what {@link saveKeyFile} does
 * post-handshake (recursive parent `mkdir`, a write, and on POSIX a
 * parent-directory fsync that opens the parent for reading) and rejects up
 * front the cases where that write would fail. Why the check runs
 * pre-handshake: docs/spec/CREDENTIAL_STORAGE.md, "Writable-and-readable-
 * parent pre-flight".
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
 * `runProtocol` uses so the message holds the run's context.
 * `afterCreatingParent` marks that second run; callers leave it unset.
 */
export function preflightKeyFilePath(
  keyFilePath: string,
  log: ReturnType<typeof getLogger>,
  afterCreatingParent = false,
): string {
  // A missing or whitespace-only keyFilePath would otherwise create a file
  // named " " in the current directory instead of failing clearly; trimming
  // matches what the caller must hand to saveKeyFile (see the JSDoc above).
  if (typeof keyFilePath !== "string" || keyFilePath.trim().length === 0)
    throw new UsageError(
      "the key file path is empty. Name the key file with --key-file " +
        `before running the exchange; ${FAILS_AFTER_KEY_EXCHANGE}.`,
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
      throw refusal(
        messageWithOperatorText`key file parent directory ${parentText} is not accessible: ${operatorSuppliedText(err instanceof Error ? err.message : String(err))}. Make the directory reachable, or choose a key file path elsewhere, before running the exchange; ${FAILS_AFTER_KEY_EXCHANGE}.`,
      );
    const drive = missingDrive(parent);
    if (drive !== undefined)
      throw refusal(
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
          hint = " (path is a symbolic link, possibly dangling)";
      } catch {
        /* lstat failure: parent truly absent; default message applies. */
      }
      throw refusal(
        messageWithOperatorText`key file parent directory ${parentText} cannot be created${hint}: ${operatorSuppliedText(createErr instanceof Error ? createErr.message : String(createErr))}. Create the directory, or choose a key file path in an existing writable directory, before running the exchange; ${FAILS_AFTER_KEY_EXCHANGE}.`,
      );
    }
    if (!afterCreatingParent) return preflightKeyFilePath(kfp, log, true);
  }
  if (!parentStat.isDirectory())
    throw refusal(
      messageWithOperatorText`key file parent ${parentText} exists but is not a directory. Choose a key file path inside a directory before running the exchange; ${FAILS_AFTER_KEY_EXCHANGE}.`,
    );
  // Only once the parent exists: under a missing directory lstat fails ENOENT
  // before it measures the final component. The write's first act is on
  // `<name>.tmp.<pid>`, longer than the key's own name, so a name within a
  // few bytes of the limit fits and its temp sibling does not.
  for (const name of [target, ownerOnlyTempPath(target)]) {
    try {
      fs.lstatSync(name);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENAMETOOLONG")
        throw nameTooLongError(target, name);
    }
  }
  // Best-effort writability check for the common case of a read-only parent
  // before the secret rotates: fs.accessSync(W_OK) is unreliable here
  // (Windows checks only the read-only attribute; Linux can misreport under
  // capabilities like CAP_DAC_OVERRIDE), so a create-and-unlink probe on a
  // sentinel file exercises the real permission path saveKeyFile will use.
  // PID + a random nonce avoid collisions between concurrent runs; the
  // `finally` unlink cleans up even on a partial failure.
  //
  // Sweep stale probe files left by an earlier SIGKILL'd/OOM'd run so the
  // directory does not accumulate zero-byte litter, matching the exact name
  // pattern (`.alcove-write-probe-<pid>-<8 hex chars>`) so an unrelated
  // file with this prefix is not unlinked. Safe on POSIX even against a
  // concurrent run's open probe (unlink does not invalidate its fd); on
  // Windows a peer's open probe cannot be unlinked (EPERM, swallowed) and
  // is left as cosmetic litter for the next sweep.
  const PROBE_NAME_RE = /^\.alcove-write-probe-\d+-[0-9a-f]{8}$/;
  try {
    for (const entry of fs.readdirSync(parent)) {
      if (PROBE_NAME_RE.test(entry)) {
        try {
          fs.unlinkSync(pathInFolder(parent, entry));
        } catch {
          /* best-effort cleanup; ignore failures (e.g. ENOENT from a
           * concurrent run that just unlinked its own probe). */
        }
      }
    }
  } catch {
    /* readdir failure (permission, transient) is non-fatal: the probe
     * itself will report the underlying access problem with a clearer
     * message. */
  }
  const probeName =
    `.alcove-write-probe-${process.pid}-` + crypto.randomUUID().slice(0, 8);
  const probePath = pathInFolder(parent, probeName);
  let probeFd: number | undefined;
  try {
    probeFd = fs.openSync(
      probePath,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
    );
  } catch (err) {
    throw refusal(
      messageWithOperatorText`key file parent directory ${parentText} is not writable: ${operatorSuppliedText(err instanceof Error ? err.message : String(err))}. Restore write access - the directory's owner as well as its permissions, since in a container Alcove runs as its own account and a mounted directory keeps the owner it has outside - before running the exchange; ${FAILS_AFTER_KEY_EXCHANGE}.`,
    );
  } finally {
    if (probeFd !== undefined) {
      try {
        fs.closeSync(probeFd);
      } catch {
        /* best-effort cleanup */
      }
    }
    try {
      fs.unlinkSync(probePath);
    } catch {
      /* best-effort cleanup; open() may have failed before the file was
       * created, in which case unlink ENOENT is expected. */
    }
  }
  // Mirrors saveKeyFile's post-rename durability step (fsyncParentDir opens
  // the parent for read); a write+execute-but-not-readable parent (mode
  // 0o300) would pass the write probe above yet fail that read-open after
  // the handshake. Why the pre-flight covers it up front: docs/spec/
  // CREDENTIAL_STORAGE.md, "Writable-and-readable-parent pre-flight".
  // POSIX-only: on Windows openSync on a directory fails outright and the
  // parent fsync is skipped, so there is no read requirement to verify.
  if (process.platform !== "win32") {
    let parentReadFd: number | undefined;
    try {
      parentReadFd = fs.openSync(parent, "r");
    } catch (err) {
      throw refusal(
        messageWithOperatorText`key file parent directory ${parentText} is not readable: ${operatorSuppliedText(err instanceof Error ? err.message : String(err))}. Restore read permission on the directory before running the exchange; ${FAILS_AFTER_KEY_EXCHANGE}.`,
      );
    } finally {
      if (parentReadFd !== undefined) {
        try {
          fs.closeSync(parentReadFd);
        } catch {
          /* best-effort cleanup */
        }
      }
    }
  }
  // A bind mount of the key file alone passes every check above, but the
  // rename that saves the rotated key fails EBUSY on a mount point.
  if (keyFileExists && keyFileIsMountPoint(target)) {
    const message = messageWithOperatorText`key file ${operatorSuppliedText(
      target,
    )} ${KEY_FILE_MOUNT_POINT_FACT}. Mount the folder ${operatorSuppliedText(
      path.dirname(target),
    )}${INSTEAD_OF_THE_KEY_FILE_ALONE}, before running the exchange; ${FAILS_AFTER_KEY_EXCHANGE}.`;
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
  }
  if (keyFileExists) warnIfHardLinked(kfp, "key file", "shared secret", log);
  return kfp;
}
