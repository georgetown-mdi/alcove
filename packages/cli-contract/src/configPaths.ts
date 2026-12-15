// How a local path written in an exchange configuration file resolves, for
// the CLI that reads the file and the console that checks the same paths
// before it runs the CLI: a relative path written in the file resolves
// against the folder holding the file, and a path given on the command line
// against the working directory. Node-only, so it is a subpath of its own and
// not part of the package's browser-safe index.

import { statSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";

/** `written` with a leading `~` expanded to the home directory. */
export function expandHomePrefix(written: string): string {
  if (written === "~") return homedir();
  if (written.startsWith("~/")) return path.join(homedir(), written.slice(2));
  if (process.platform === "win32" && written.startsWith("~\\"))
    return path.join(homedir(), written.slice(2));
  return written;
}

/** Whether `written` is a relative path: neither absolute nor `~`-relative. */
export function isFolderRelative(written: string): boolean {
  return !path.isAbsolute(expandHomePrefix(written));
}

/**
 * The folder a relative path written in the configuration file `configFile`
 * resolves against: the folder holding the file as `configFile` names it, a
 * link to the file not followed, and a relative `configFile` taken from
 * `workingDirectory`.
 */
export function configFileFolder(
  configFile: string,
  workingDirectory: string = process.cwd(),
): string {
  return path.dirname(
    path.resolve(workingDirectory, expandHomePrefix(configFile)),
  );
}

/**
 * The absolute path a local path written in a configuration file names: an
 * absolute path, or a `~` path once its `~` is expanded, as written and not
 * normalized, so a `..` after a link is followed by the system as it is for
 * a path given anywhere else; a relative one against `folder`, the folder
 * holding the file ({@link configFileFolder}).
 */
export function resolveWrittenPath(folder: string, written: string): string {
  const expanded = expandHomePrefix(written);
  return path.isAbsolute(expanded) ? expanded : path.resolve(folder, expanded);
}

/**
 * A path given on the command line, relative to `workingDirectory`, as it is
 * written into the configuration file in `folder` so it names the same file:
 * unchanged where it is absolute or `~`-relative or the two folders are one,
 * relative to `folder` where the file lies inside it, else absolute.
 */
export function pathToWrite(
  folder: string,
  given: string,
  workingDirectory: string = process.cwd(),
): string {
  if (!isFolderRelative(given)) return given;
  if (path.resolve(folder) === path.resolve(workingDirectory)) return given;
  const absolute = path.resolve(workingDirectory, given);
  const relative = path.relative(path.resolve(folder), absolute);
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    return absolute;
  return relative;
}

/** The two files a relative path names under the two rules. */
export interface PathRuleConflict {
  /** The path against the configuration file's folder, the one read. */
  inFolder: string;
  /** The path against the working directory, which earlier releases read. */
  inWorkingDirectory: string;
}

function fileIdentity(
  filePath: string,
): { dev: bigint; ino: bigint } | undefined {
  try {
    const stat = statSync(filePath, { bigint: true });
    return { dev: stat.dev, ino: stat.ino };
  } catch {
    return undefined;
  }
}

/**
 * Whether `first` and `second` name one file: the same device and inode where
 * both are there, the same resolved path where either is not.
 */
export function namesSameFile(first: string, second: string): boolean {
  const firstIdentity = fileIdentity(first);
  const secondIdentity = fileIdentity(second);
  if (firstIdentity !== undefined && secondIdentity !== undefined)
    return (
      firstIdentity.dev === secondIdentity.dev &&
      firstIdentity.ino === secondIdentity.ino
    );
  return path.resolve(first) === path.resolve(second);
}

/**
 * Both paths where the relative path `written` names a file or folder against
 * `workingDirectory` and a different one, or none, against `folder`;
 * `undefined` where the two rules agree, `written` is not relative, or nothing
 * is at the working-directory path. For the transition from the
 * working-directory rule, a run stops on a conflict rather than choose.
 */
export function workingDirectoryConflict(
  folder: string,
  written: string,
  workingDirectory: string = process.cwd(),
): PathRuleConflict | undefined {
  if (!isFolderRelative(written)) return undefined;
  const inFolder = path.resolve(folder, written);
  const inWorkingDirectory = path.resolve(workingDirectory, written);
  if (inFolder === inWorkingDirectory) return undefined;
  if (fileIdentity(inWorkingDirectory) === undefined) return undefined;
  if (namesSameFile(inFolder, inWorkingDirectory)) return undefined;
  return { inFolder, inWorkingDirectory };
}
