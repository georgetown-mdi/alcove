// How a local path written in an exchange configuration file resolves, for
// the CLI that reads the file and the console that checks the same paths
// before it runs the CLI: a relative path written in the file resolves
// against the folder holding the file, and a path given on the command line
// against the working directory. Node-only, so it is a subpath of its own and
// not part of the package's browser-safe index.

import { lstatSync, realpathSync, statSync } from "node:fs";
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

/** Whether `text` has a `..` segment. */
function hasParentSegment(text: string): boolean {
  const separators = process.platform === "win32" ? /[\\/]/ : /\//;
  return text.split(separators).includes("..");
}

/**
 * `relative` placed under `base`. Where either holds a `..` segment the two
 * are joined as text, and the result is left as joined where a `..` follows a
 * link, because the system follows a link before it applies a `..` and
 * collapsing the `..` first names another file. Otherwise the text and the
 * system agree, and the result is normalized.
 */
function joinAsWritten(base: string, relative: string): string {
  if (!hasParentSegment(base) && !hasParentSegment(relative))
    return path.resolve(base, relative);
  const separated = base.endsWith("/") || base.endsWith(path.sep);
  const joined = separated
    ? `${base}${relative}`
    : `${base}${path.sep}${relative}`;
  return path.isAbsolute(joined) && parentSegmentsFollowNoLink(joined)
    ? path.resolve(joined)
    : joined;
}

/**
 * `filePath` with its `..` segments settled by the system: the real path of
 * its folder joined to its name, so a path that text collapsing would turn into
 * another file names the file the system opens. A path with no `..` segment is
 * resolved as text, and one whose folder is not there is too.
 */
export function settledPath(filePath: string): string {
  if (!hasParentSegment(filePath)) return path.resolve(filePath);
  try {
    return path.join(
      realpathSync.native(path.dirname(filePath)),
      path.basename(filePath),
    );
  } catch {
    return path.resolve(filePath);
  }
}

/**
 * Whether no `..` segment of the absolute path `absolute` follows a link, so
 * collapsing it as text names the file the system opens.
 */
function parentSegmentsFollowNoLink(absolute: string): boolean {
  const { root } = path.parse(absolute);
  const separators = process.platform === "win32" ? /[\\/]/ : /\//;
  const segments = absolute
    .slice(root.length)
    .split(separators)
    .filter((segment) => segment !== "" && segment !== ".");
  let current = root;
  for (const [index, segment] of segments.entries()) {
    if (segment === "..") {
      current = path.dirname(current);
      continue;
    }
    current = path.join(current, segment);
    if (segments[index + 1] !== "..") continue;
    try {
      if (lstatSync(current).isSymbolicLink()) return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
    }
  }
  return true;
}

/**
 * The folder a relative path written in the configuration file `configFile`
 * resolves against: the folder holding the file as `configFile` names it, a
 * link to the file not followed, and a relative `configFile` taken from
 * `workingDirectory`. A `..` in `configFile` that follows a link is left for the
 * system to follow.
 */
export function configFileFolder(
  configFile: string,
  workingDirectory: string = process.cwd(),
): string {
  const expanded = expandHomePrefix(configFile);
  return path.dirname(
    path.isAbsolute(expanded)
      ? hasParentSegment(expanded) && !parentSegmentsFollowNoLink(expanded)
        ? expanded
        : path.resolve(expanded)
      : joinAsWritten(workingDirectory, expanded),
  );
}

/**
 * The absolute path a local path written in a configuration file names: an
 * absolute path, or a `~` path once its `~` is expanded, as written and not
 * normalized, so a `..` after a link is followed by the system as it is for
 * a path given anywhere else; a relative one against `folder`, the folder
 * holding the file ({@link configFileFolder}), joined to it as written.
 */
export function resolveWrittenPath(folder: string, written: string): string {
  const expanded = expandHomePrefix(written);
  return path.isAbsolute(expanded) ? expanded : joinAsWritten(folder, expanded);
}

/**
 * A path given on the command line, relative to `workingDirectory`, as it is
 * written into the configuration file in `folder` so it names the same file:
 * unchanged where it is absolute or `~`-relative or the two folders are one,
 * relative to `folder` where the file lies inside it, else absolute. A path
 * whose `..` segment follows a link is written absolute and not normalized,
 * so the system follows its links the same way from any folder. A `folder`
 * with a `..` segment is taken as its real path.
 */
export function pathToWrite(
  folder: string,
  given: string,
  workingDirectory: string = process.cwd(),
): string {
  if (!isFolderRelative(given)) return given;
  let base = path.resolve(folder);
  if (hasParentSegment(folder)) {
    try {
      base = realpathSync.native(folder);
    } catch {
      return joinAsWritten(workingDirectory, given);
    }
  }
  if (base === path.resolve(workingDirectory)) return given;
  if (hasParentSegment(given)) {
    const joined = joinAsWritten(workingDirectory, given);
    if (!parentSegmentsFollowNoLink(joined)) return joined;
  }
  const absolute = path.resolve(workingDirectory, given);
  const relative = path.relative(base, absolute);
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
 * Whether `first` and `second` name one file: the same device and inode where
 * both are there; else the same real folder and name; else, where a folder is
 * not there either, the same resolved text.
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
    return path.resolve(first) === path.resolve(second);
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
