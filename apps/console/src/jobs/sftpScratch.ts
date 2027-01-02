import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { removeOwnerOnlyTemp } from "@alcove/party-files/fileUtils";
import { windowsAccountFolder } from "@alcove/cli-contract/signing-identity-location";

import {
  JOB_SFTP_CREDENTIAL_DIR_ENV,
  jobDirectory,
  startedByNativeLauncher,
} from "./jobEnv";
import { WORKDIR_MODE, createOwnerOnlyFile } from "./workdir";
import {
  isInterruptedWriteFolder,
  isKeptCredentialEntry,
  recordIfNamed,
  warnCredentialEntryLeft,
} from "./keptCredentials";
import { JobApiConfigError } from "./gate";
import { isPathWithin } from "./pathContainment";
import { isProcessRunning } from "./processRunning";

/**
 * The fixed, container-internal directory a PASTED SFTP credential is
 * materialized to. It is NOT `JOB_DATA_ROOT` and NOT the resolved
 * `JOB_RENDEZVOUS_DIR`, and needs no extra operator mount, so a raw paste
 * works with only the data root mounted. A pasted secret lives at rest only
 * here, as a server-owned 0600 file the CLI child reads as an `@path`, for as
 * long as an `alcove.yaml` names it or this console holds it for a connection
 * or a run ({@link sweepPastedCredentials}). The directory is owner-only
 * (0700). `/run` is the conventional runtime-state location; a tmpfs keeps
 * secrets off disk: docs/spec/SERVER_JOB_CONNECTIONS.md, "A tmpfs for the
 * scratch directory".
 */
export const SFTP_CREDENTIAL_SCRATCH_DIR = "/run/alcove/sftp-credentials";

/** The scratch directory's name in the account's own Alcove folder
 * ({@link windowsAccountFolder}), its default place on Windows. */
const WINDOWS_SCRATCH_DIR_NAME = "sftp-credentials";

/** Resolve the scratch directory from {@link JOB_SFTP_CREDENTIAL_DIR_ENV},
 * falling back on Windows to {@link WINDOWS_SCRATCH_DIR_NAME} in the account's
 * own folder, elsewhere to the fixed container-internal default. */
export function resolveSftpCredentialScratchDir(
  env: NodeJS.ProcessEnv,
): string {
  const configured = jobDirectory(env, "sftpCredentialDir");
  if (configured !== undefined) return configured;
  return process.platform === "win32"
    ? path.win32.join(
        windowsAccountFolder({ environment: env }),
        WINDOWS_SCRATCH_DIR_NAME,
      )
    : SFTP_CREDENTIAL_SCRATCH_DIR;
}

/**
 * Prepare the pasted-credential scratch directory at server start, fail-closed:
 * assert it resolves strictly OUTSIDE every operator mount -- the data root,
 * every rendezvous mount, the secrets mount, and the work-input directory,
 * each in both nesting directions -- create it owner-only, and remove every
 * credential no `alcove.yaml` names ({@link sweepPastedCredentials}), refusing
 * the start where one cannot be removed. A
 * scratch dir coinciding with, nesting under, or containing any of those
 * mounts would expose a pasted secret or be destroyed by the boot sweep, so it
 * refuses the boot. Containment is checked
 * on the realpath twice: BEFORE any directory is created or re-moded (so a
 * symlinked scratch path cannot cause a side effect before the refusal), and
 * again after creation and before the destructive sweep (so a symlink swapped
 * into the scratch path in that window cannot lead the sweep into an operator
 * mount). Called once at boot; a failure propagates as a {@link
 * JobApiConfigError} that refuses startup, matching the console's posture.
 *
 * On Windows several consoles of one account share the directory, so each keeps
 * its credentials in a subdirectory of its own ({@link ownScratchDir}). The
 * directory returned is the shared one: a file anywhere under it is a pasted
 * credential, whichever console wrote it.
 */
export function setupSftpCredentialScratchDir(
  scratchDir: string,
  dataRoot: string,
  rendezvousDirs: ReadonlyArray<string>,
  secretsDir?: string,
  inputDir?: string,
): string {
  const resolved = path.resolve(scratchDir);
  const exclusions = scratchExclusions(
    dataRoot,
    rendezvousDirs,
    secretsDir,
    inputDir,
  );
  assertScratchOutside(resolved, exclusions);
  assertScratchOutside(intendedRealpath(resolved), exclusions);
  try {
    fs.mkdirSync(resolved, { recursive: true, mode: WORKDIR_MODE });
    fs.chmodSync(resolved, WORKDIR_MODE);
  } catch (error) {
    throw scratchFsError(resolved, "created", error);
  }
  assertScratchOutside(intendedRealpath(resolved), exclusions);
  try {
    sweepFolder(resolved, dataRoot, [], (_name, error) => {
      throw error;
    });
  } catch (error) {
    throw scratchFsError(resolved, "swept", error);
  }
  return resolved;
}

/** Where this console writes its credentials: on Windows a subdirectory of the
 * scratch directory named by its process id, elsewhere the directory itself. */
function ownScratchDir(scratchDir: string): string {
  return process.platform === "win32"
    ? path.join(scratchDir, String(process.pid))
    : scratchDir;
}

/**
 * Materialize a pasted credential value to a server-owned file under
 * `scratchDir` ({@link ownScratchDir}) with a server-generated name, readable
 * by this account alone, returning its absolute path. The value is written and
 * then dropped: the caller holds it only between request parse and this write.
 * A failed write removes what it wrote ({@link createOwnerOnlyFile}), and the
 * next sweep is the safety check for any residue.
 */
export function materializeSftpCredential(
  scratchDir: string,
  value: string,
): string {
  const folder = ownScratchDir(scratchDir);
  fs.mkdirSync(folder, { recursive: true, mode: WORKDIR_MODE });
  const filePath = path.join(folder, crypto.randomUUID());
  createOwnerOnlyFile(filePath, value);
  return filePath;
}

/** Delete a materialized credential file. Idempotent (a missing file is not an
 * error), so it is safe to call on clear, delete, or a re-author that replaces a
 * prior pasted credential. */
export function removeSftpCredentialFile(filePath: string): void {
  fs.rmSync(filePath, { force: true });
}

/**
 * A resolved directory the scratch dir must stay OUTSIDE, paired with the human
 * label a rejection names.
 */
interface ScratchExclusion {
  dir: string;
  label: string;
}

/** Where the scratch directory can go, in the remedies that name its setting.
 * The sweep deletes the files in it, but for the credentials and the signing
 * key {@link isKeptCredentialEntry} keeps. */
const SCRATCH_DIR_PLACE =
  "used for nothing else (not the one with your signing key) and outside " +
  "your working, shared, secrets, and input folders";

/** The label of the data root in a {@link ScratchExclusion}. */
const WORKING_FOLDER_LABEL = "your working folder";

/**
 * The operator mounts the scratch directory must resolve strictly outside: the
 * data root, every configured rendezvous mount (one on a single-mount console,
 * both legs on a split-provisioned console), and -- when configured -- the
 * secrets mount and the work-input directory. Each is added both as its lexical
 * resolve and as the real place it is or would be made in ({@link
 * intendedRealpath}), so a symlinked mount is caught too. Duplicates are dropped.
 */
function scratchExclusions(
  dataRoot: string,
  rendezvousDirs: ReadonlyArray<string>,
  secretsDir: string | undefined,
  inputDir: string | undefined,
): Array<ScratchExclusion> {
  const exclusions: Array<ScratchExclusion> = [];
  const add = (dir: string, label: string): void => {
    const resolved = path.resolve(dir);
    for (const form of new Set([resolved, intendedRealpath(resolved)]))
      exclusions.push({ dir: form, label });
  };
  add(dataRoot, WORKING_FOLDER_LABEL);
  for (const rendezvousDir of rendezvousDirs)
    add(rendezvousDir, "the shared folder");
  if (secretsDir !== undefined) add(secretsDir, "the secrets folder");
  if (inputDir !== undefined) add(inputDir, "your input folder");
  return exclusions;
}

/**
 * Refuse a scratch path that is, contains, or is contained by any excluded mount.
 * Both nesting directions are rejected: a scratch inside an excluded dir would
 * expose the pasted secret through it, and an excluded dir inside the scratch would
 * be destroyed by the boot sweep. Names the excluded directory's label only, never
 * a path. On the native install the operator picks the working folder and leaves
 * the scratch directory alone, so there the remedy is another working folder.
 */
function assertScratchOutside(
  scratch: string,
  exclusions: Array<ScratchExclusion>,
): void {
  for (const { dir, label } of exclusions) {
    const holdsScratch = isPathWithin(dir, scratch, "at-or-under");
    if (
      holdsScratch &&
      label === WORKING_FOLDER_LABEL &&
      startedByNativeLauncher()
    )
      throw new JobApiConfigError(
        "Alcove keeps its own credential folder inside the working folder " +
          "above. Pick or make another folder for the exchange, and run " +
          "alcove serve in it",
      );
    if (holdsScratch || isPathWithin(scratch, dir, "at-or-under"))
      throw new JobApiConfigError(
        "the pasted-credential scratch directory must resolve strictly " +
          `outside ${label}; set ${JOB_SFTP_CREDENTIAL_DIR_ENV} to a ` +
          `directory ${SCRATCH_DIR_PLACE}`,
      );
  }
}

/** Whether the scratch directory is, holds or is inside `dataRoot`, which a
 * start on `dataRoot` refuses ({@link setupSftpCredentialScratchDir}). */
export function overlapsScratchDir(
  scratchDir: string,
  dataRoot: string,
): boolean {
  const scratch = path.resolve(scratchDir);
  const forms = [scratch, intendedRealpath(scratch)];
  return scratchExclusions(dataRoot, [], undefined, undefined).some(({ dir }) =>
    forms.some(
      (form) =>
        isPathWithin(dir, form, "at-or-under") ||
        isPathWithin(form, dir, "at-or-under"),
    ),
  );
}

/**
 * Resolve where a `mkdir -p` of `target` would land, following any LIVE symlinked
 * ancestor, WITHOUT creating anything: the realpath of `target` if it exists,
 * otherwise the realpath of its nearest existing ancestor with the non-existent
 * tail re-appended. Only live (resolvable) symlinks are followed -- a dangling
 * symlink component throws in `realpathSync`, so reconstruction falls back to
 * re-appending it as a plain tail segment, and the subsequent `mkdirSync` of
 * `target` then fails closed on that dangling component, creating nothing. Lets the
 * boot containment check run on the true resolved path before any directory is
 * created or re-moded.
 */
function intendedRealpath(target: string): string {
  const tail: Array<string> = [];
  let current = target;
  for (;;) {
    try {
      const real = fs.realpathSync.native(current);
      return tail.length === 0 ? real : path.join(real, ...tail);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...tail);
      tail.unshift(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Wrap a scratch-directory filesystem failure as the typed {@link
 * JobApiConfigError} the boot expects, naming the (server-side, non-secret)
 * scratch path, the errno, and the override that relocates it. The override is
 * named because the reader who meets this most is the one the path and errno
 * leave nowhere to go: a console run as an account other than the one the
 * image built the default directory for, where the default under root-owned
 * `/run` cannot be created, every operator mount is excluded, and this variable
 * is the only thing left that moves it.
 */
function scratchFsError(
  scratchPath: string,
  action: string,
  error: unknown,
): JobApiConfigError {
  const code =
    error instanceof Error && "code" in error
      ? String((error as NodeJS.ErrnoException).code)
      : "unknown";
  return new JobApiConfigError(
    messageWithOperatorText`the pasted-credential scratch directory ${operatorSuppliedText(
      scratchPath,
    )} could not be ${action} (${code}); set ${JOB_SFTP_CREDENTIAL_DIR_ENV} to a directory the account this server runs as can create, ${SCRATCH_DIR_PLACE}`,
  );
}

/**
 * Whose directory `name`, a directory in the scratch directory, is: another
 * running console's, one to sweep (this console's or an ended one's), or none a
 * console made. Only Windows makes any, each named by a process id. An id
 * Windows has since given to another program counts as running, so what a
 * console left under it waits for a later sweep.
 */
function consoleDirOwner(name: string): "running" | "swept" | "none" {
  if (process.platform !== "win32" || !/^[1-9]\d*$/.test(name)) return "none";
  const pid = Number(name);
  return pid === process.pid || !isProcessRunning(pid) ? "swept" : "running";
}

/** Record each credential in `folder`, another running console's, that the
 * `alcove.yaml` in `dataRoot` names. It deletes nothing there. */
function recordRunningConsoleDir(folder: string, dataRoot: string): void {
  for (const entry of entriesOf(folder)) {
    try {
      if (!entry.isDirectory())
        recordIfNamed(path.join(folder, entry.name), dataRoot);
    } catch (error) {
      warnCredentialEntryLeft(entry.name, error);
    }
  }
}

/**
 * Remove from the scratch directory every pasted credential that no
 * `alcove.yaml` may still name ({@link isKeptCredentialEntry}) and that is not
 * one of `held`, the files this console uses now, with the subdirectories this
 * empties, and the folder an interrupted write left
 * ({@link isInterruptedWriteFolder}). Any other directory no console made, such
 * as a volume's `lost+found`, is left alone, and in another running console's
 * nothing is deleted ({@link consoleDirOwner}). It runs at the server's start,
 * at its stop, and wherever the console lets go of a credential. A missing or
 * unreadable directory is a no-op. It never throws: an entry it cannot handle
 * is logged and left for the next sweep.
 */
export function sweepPastedCredentials(
  scratchDir: string,
  dataRoot: string,
  held: ReadonlyArray<string> = [],
): void {
  sweepFolder(scratchDir, dataRoot, held, warnCredentialEntryLeft);
}

/** {@link sweepPastedCredentials} of `folder`, giving `unhandled` each entry
 * that threw. `ownsDirectories` is false below the scratch directory, where a
 * console has none of its own. */
function sweepFolder(
  folder: string,
  dataRoot: string,
  held: ReadonlyArray<string>,
  unhandled: (name: string, error: unknown) => void,
  ownsDirectories = true,
): void {
  for (const entry of entriesOf(folder)) {
    const entryPath = path.join(folder, entry.name);
    try {
      if (!entry.isDirectory()) {
        if (!isKeptCredentialEntry(entryPath, dataRoot, held))
          fs.rmSync(entryPath, { force: true });
      } else if (isInterruptedWriteFolder(entry.name)) {
        removeInterruptedWriteFolder(entryPath);
      } else if (ownsDirectories) {
        const owner = consoleDirOwner(entry.name);
        if (owner === "running") recordRunningConsoleDir(entryPath, dataRoot);
        if (owner !== "swept") continue;
        sweepFolder(entryPath, dataRoot, held, unhandled, false);
        if (fs.readdirSync(entryPath).length === 0) fs.rmdirSync(entryPath);
      }
    } catch (error) {
      unhandled(entry.name, error);
    }
  }
}

/** Remove the folder an interrupted write left at `folder`. One that holds
 * another file too stays with that file, logged as an entry left: it refuses
 * no start, unlike a file that cannot be deleted. */
function removeInterruptedWriteFolder(folder: string): void {
  try {
    removeOwnerOnlyTemp(folder);
  } catch (error) {
    // POSIX allows either code for a folder that is not empty.
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
    warnCredentialEntryLeft(path.basename(folder), error);
  }
}

function entriesOf(dir: string): Array<fs.Dirent> {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/**
 * How long a file in the scratch directory can last: `account` on a native
 * install, where it is the account's own folder; `mount` in a container whose
 * directory is on a mount of its own; `container` where it goes with the
 * container, on the container's own filesystem or in memory. An unreadable
 * mount table (`mountTable`, the text of `/proc/self/mountinfo`) is
 * `container`, the answer that warns.
 */
export function pastedCredentialPlace(
  scratchDir: string,
  mountTable: () => string = () =>
    fs.readFileSync("/proc/self/mountinfo", "utf8"),
): "account" | "mount" | "container" {
  if (process.platform !== "linux") return "account";
  let lines: Array<string>;
  try {
    lines = mountTable().split("\n");
  } catch {
    return "container";
  }
  const target = intendedRealpath(path.resolve(scratchDir));
  let holding = { point: "/", type: "" };
  for (const line of lines) {
    const [mount, filesystem = ""] = line.split(" - ");
    const point = mount
      .split(" ")
      .at(4)
      ?.replace(/\\([0-7]{3})/g, (_match, octal: string) =>
        String.fromCharCode(parseInt(octal, 8)),
      );
    if (
      point !== undefined &&
      point.length >= holding.point.length &&
      isPathWithin(point, target, "at-or-under")
    )
      holding = { point, type: filesystem.split(" ")[0] };
  }
  return holding.point === "/" || ["tmpfs", "ramfs"].includes(holding.type)
    ? "container"
    : "mount";
}
