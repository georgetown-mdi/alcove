// How a local path written in an exchange configuration file resolves, for
// the CLI that reads the file and the console that checks the same paths
// before it runs the CLI: a relative path written in the file is joined to
// the folder holding the file, and a path given on the command line to the
// working directory. A path is joined as text and handed to the system
// unchanged: only the system resolves a `..`, since it follows a link before
// it applies one. Node-only, so it is a subpath of its own and not part of
// the package's browser-safe index.

import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";

/**
 * `written` with a leading `~` expanded to the home directory, the rest
 * joined to it as {@link joinAsWritten} joins it.
 */
export function expandHomePrefix(written: string): string {
  if (written === "~") return homedir();
  if (
    written.startsWith("~/") ||
    (process.platform === "win32" && written.startsWith("~\\"))
  )
    return joinAsWritten(homedir(), written.slice(2));
  return written;
}

/** Whether `written` is a relative path: neither absolute nor `~`-relative. */
export function isFolderRelative(written: string): boolean {
  return !path.isAbsolute(expandHomePrefix(written));
}

/** Whether `text` has a `..` segment. */
function hasParentSegment(text: string): boolean {
  const separators = process.platform === "win32" ? /[\\/]/ : /\//;
  return text.split(separators).includes("..");
}

/**
 * `relative` placed under `base`: resolved where neither holds a `..`
 * segment, which is exact there, else the two joined as text with nothing
 * collapsed.
 */
function joinAsWritten(base: string, relative: string): string {
  if (!hasParentSegment(base) && !hasParentSegment(relative))
    return path.resolve(base, relative);
  const separated = base.endsWith("/") || base.endsWith(path.sep);
  return separated ? `${base}${relative}` : `${base}${path.sep}${relative}`;
}

/**
 * `filePath` made absolute against `workingDirectory` as {@link
 * joinAsWritten} joins it: a path with a `..` segment keeps it, for the
 * system to resolve.
 */
export function anchoredPath(
  filePath: string,
  workingDirectory: string = process.cwd(),
): string {
  if (!path.isAbsolute(filePath))
    return joinAsWritten(workingDirectory, filePath);
  return hasParentSegment(filePath) ? filePath : path.resolve(filePath);
}

/** The real path of `filePath`'s folder joined to its name, if the folder is there. */
function folderRealPathAndName(filePath: string): string | undefined {
  try {
    return path.join(
      realpathSync.native(path.dirname(filePath)),
      path.basename(filePath),
    );
  } catch {
    return undefined;
  }
}

/**
 * `filePath` with its `..` segments settled by the system: the real path of
 * its folder joined to its name. A path with no `..` segment is resolved as
 * text, and one whose folder is not there is left as {@link anchoredPath}
 * makes it.
 */
export function settledPath(filePath: string): string {
  if (!hasParentSegment(filePath)) return path.resolve(filePath);
  return folderRealPathAndName(filePath) ?? anchoredPath(filePath);
}

/**
 * The folder a relative path written in the configuration file `configFile`
 * resolves against: the folder holding the file as `configFile` names it, a
 * link to the file not followed, and a relative `configFile` joined to
 * `workingDirectory` ({@link anchoredPath}).
 */
export function configFileFolder(
  configFile: string,
  workingDirectory: string = process.cwd(),
): string {
  return path.dirname(
    anchoredPath(expandHomePrefix(configFile), workingDirectory),
  );
}

/**
 * The absolute path a local path written in a configuration file names: an
 * absolute path, or a `~` path once its `~` is expanded, as written; a
 * relative one joined to `folder`, the folder holding the file
 * ({@link configFileFolder}). Nothing is collapsed: the system resolves
 * each `..` as it opens the path.
 */
export function resolveWrittenPath(folder: string, written: string): string {
  const expanded = expandHomePrefix(written);
  return path.isAbsolute(expanded) ? expanded : joinAsWritten(folder, expanded);
}

/** `file` relative to `folder` where it lies inside it, else undefined. */
function relativeInside(folder: string, file: string): string | undefined {
  const relative = path.relative(folder, file);
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    return undefined;
  return relative;
}

/**
 * A path given on the command line, relative to `workingDirectory`, as it is
 * written into the configuration file in `folder` so it names the same file,
 * with no `..` segment: relative to `folder` where the file lies inside it,
 * else absolute. An absolute or `~` path is kept as given. Where the path or
 * `folder` has a `..` segment, both are settled by the system first
 * ({@link settledPath}); where its folder is not there to settle, the path is
 * written absolute as given.
 */
export function pathToWrite(
  folder: string,
  given: string,
  workingDirectory: string = process.cwd(),
): string {
  if (!isFolderRelative(given)) {
    const expanded = expandHomePrefix(given);
    return hasParentSegment(expanded) ? settledPath(expanded) : given;
  }
  const joined = joinAsWritten(workingDirectory, given);
  if (!hasParentSegment(folder) && !hasParentSegment(joined)) {
    if (path.resolve(folder) === path.resolve(workingDirectory)) return given;
    return relativeInside(path.resolve(folder), joined) ?? joined;
  }
  const file = folderRealPathAndName(joined);
  if (file === undefined) return joined;
  let base: string;
  try {
    base = realpathSync.native(folder);
  } catch {
    return file;
  }
  return relativeInside(base, file) ?? file;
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
 * both are there; else the same real folder and name; else, where a folder is
 * not there either, the same path as {@link anchoredPath} makes each.
 */
export function namesSameFile(first: string, second: string): boolean {
  const firstIdentity = fileIdentity(first);
  const secondIdentity = fileIdentity(second);
  if (firstIdentity !== undefined && secondIdentity !== undefined)
    return (
      firstIdentity.dev === secondIdentity.dev &&
      firstIdentity.ino === secondIdentity.ino
    );
  const firstReal = folderRealPathAndName(first);
  const secondReal = folderRealPathAndName(second);
  if (firstReal === undefined || secondReal === undefined)
    return anchoredPath(first) === anchoredPath(second);
  return firstReal === secondReal;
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
  const inFolder = resolveWrittenPath(folder, written);
  const inWorkingDirectory = resolveWrittenPath(workingDirectory, written);
  if (fileIdentity(inWorkingDirectory) === undefined) return undefined;
  if (namesSameFile(inFolder, inWorkingDirectory)) return undefined;
  return { inFolder, inWorkingDirectory };
}
