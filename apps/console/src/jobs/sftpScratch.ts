import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { windowsAccountFolder } from "@alcove/cli-contract/signing-identity-location";

import {
  JOB_SFTP_CREDENTIAL_DIR_ENV,
  jobDirectory,
  startedByNativeLauncher,
} from "./jobEnv";
import { WORKDIR_MODE, createOwnerOnlyFile } from "./workdir";
import { JobApiConfigError } from "./gate";
import { isPathWithin } from "./pathContainment";
import { isProcessRunning } from "./processRunning";

/**
 * The fixed, container-internal directory a PASTED SFTP credential is
 * materialized to. It is NOT `JOB_DATA_ROOT` and NOT the resolved
 * `JOB_RENDEZVOUS_DIR`, and needs no extra operator mount, so a raw paste
 * works with only the data root mounted. A pasted secret lives at rest only
 * here, as a server-owned 0600 file the CLI child reads as an `@path`, for as
 * long as the authored connection holds it: clearing or replacing the
 * connection deletes it, and it outlasts every run and every deleted exchange
 * in between. The directory is owner-only (0700) and swept clean
 * at server start, so a credential orphaned by a restart never lingers --
 * unlike a workdir, an SSH credential must not inherit the "lingers until
 * deleted" behavior. `/run` is the conventional runtime-state location; a
 * tmpfs keeps secrets off disk: docs/spec/SERVER_JOB_CONNECTIONS.md,
 * "A tmpfs for the scratch directory".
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
 * each in both nesting directions -- create it owner-only, and SWEEP any
 * credential a prior run orphaned. A scratch dir coinciding with, nesting
 * under, or containing any of those mounts would expose a pasted secret or be
 * destroyed by the boot sweep, so it refuses the boot. Containment is checked
 * on the realpath twice: BEFORE any directory is created or re-moded (so a
 * symlinked scratch path cannot cause a side effect before the refusal), and
 * again after creation and before the destructive sweep (so a symlink swapped
 * into the scratch path in that window cannot lead the sweep into an operator
 * mount). Called once at boot; a failure propagates as a {@link
 * JobApiConfigError} that refuses startup, matching the console's posture.
 *
 * On Windows several consoles of one account share the directory, so each keeps
 * its credentials in a subdirectory of its own ({@link ownScratchDir}), and the
 * sweep leaves a running console's ({@link belongsToRunningConsole}). The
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
  assertScratchOutside(realpathIfPresent(resolved), exclusions);
  try {
    sweepScratchDir(resolved);
  } catch (error) {
    throw scratchFsError(resolved, "swept", error);
  }
  if (process.platform !== "win32") return resolved;
  const own = ownScratchDir(resolved);
  try {
    fs.mkdirSync(own);
  } catch (error) {
    throw scratchFsError(own, "created", error);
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
 * Remove this console's own subdirectory of the scratch directory
 * ({@link ownScratchDir}) and every credential in it, as the server stops.
 * Elsewhere than on Windows it does nothing: the container takes the directory
 * with it.
 */
export function removeOwnSftpCredentialScratchDir(scratchDir: string): void {
  if (process.platform !== "win32") return;
  fs.rmSync(ownScratchDir(scratchDir), { recursive: true, force: true });
}

/**
 * Materialize a pasted credential value to a server-owned file under
 * `scratchDir` ({@link ownScratchDir}) with a server-generated name, readable
 * by this account alone, returning its absolute path. The value is written and
 * then dropped: the caller holds it only between request parse and this write.
 * A failed write removes what it wrote ({@link createOwnerOnlyFile}), and the
 * boot sweep is the safety check for any residue.
 */
export function materializeSftpCredential(
  scratchDir: string,
  value: string,
): string {
  const filePath = path.join(ownScratchDir(scratchDir), crypto.randomUUID());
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

/** The label of the data root in a {@link ScratchExclusion}. */
const WORKING_FOLDER_LABEL = "your working folder";

/**
 * The operator mounts the scratch directory must resolve strictly outside: the
 * data root, every configured rendezvous mount (one on a single-mount console,
 * both legs on a split-provisioned console), and -- when configured -- the
 * secrets mount and the work-input directory. Each is added both as its lexical
 * resolve and, when it exists, its realpath, so a symlinked mount is caught too.
 * Duplicates are dropped.
 */
function scratchExclusions(
  dataRoot: string,
  rendezvousDirs: ReadonlyArray<string>,
  secretsDir: string | undefined,
  inputDir: string | undefined,
): Array<ScratchExclusion> {
  const exclusions: Array<ScratchExclusion> = [];
  const add = (dir: string, label: string): void => {
    for (const form of new Set([path.resolve(dir), realpathIfPresent(dir)]))
      exclusions.push({ dir: form, label });
  };
  add(dataRoot, WORKING_FOLDER_LABEL);
  for (const rendezvousDir of rendezvousDirs)
    add(rendezvousDir, "the shared folder");
  if (secretsDir !== undefined) add(secretsDir, "the secrets mount");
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
          "directory outside every mounted folder",
      );
  }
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
    `the pasted-credential scratch directory ${scratchPath} could not be ` +
      `${action} (${code}); set ${JOB_SFTP_CREDENTIAL_DIR_ENV} to a directory ` +
      "the account this server runs as can create, outside every mounted " +
      "folder",
  );
}

/** Canonicalize `dir` to its realpath, or its lexical resolve when it does not
 * yet exist (the data root is created lazily on the first job). */
function realpathIfPresent(dir: string): string {
  const resolved = path.resolve(dir);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

/**
 * Whether `name`, an entry of the scratch directory, is the subdirectory of
 * another console that is still running. An id Windows has since given to
 * another program counts as running, so what a console left under it waits for
 * a later start's sweep.
 */
function belongsToRunningConsole(name: string): boolean {
  if (process.platform !== "win32" || !/^[1-9]\d*$/.test(name)) return false;
  const pid = Number(name);
  return pid !== process.pid && isProcessRunning(pid);
}

/** Remove every entry directly under the scratch directory except a running
 * console's own ({@link belongsToRunningConsole}). A missing or
 * unreadable directory is a no-op -- the create step is the one that must
 * succeed. */
function sweepScratchDir(dir: string): void {
  let names: Array<string>;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names)
    if (!belongsToRunningConsole(name))
      fs.rmSync(path.join(dir, name), { recursive: true, force: true });
}
