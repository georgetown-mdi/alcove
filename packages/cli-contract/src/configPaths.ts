// How a local path written in an exchange configuration file resolves, for
// the CLI that reads the file and the console that checks the same paths
// before it runs the CLI: a relative path written in the file is joined to
// the folder holding the file, and a path given on the command line to the
// working directory. A path is joined as text and handed to the system
// unchanged: only the system resolves a `..`, since it follows a link before
// it applies one. Node-only, so it is a subpath of its own and not part of
// the package's browser-safe index.

import { lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";

import { unusablePathForm } from "./windowsPathForms.ts";

export * from "./windowsPathForms.ts";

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

/** The names of `text` between its separators. */
function segmentsOf(text: string): string[] {
  return text.split(process.platform === "win32" ? /[\\/]/ : /\//);
}

/** Whether `text` has a `..` segment. */
function hasParentSegment(text: string): boolean {
  return segmentsOf(text).includes("..");
}

/**
 * Whether the relative path `text`, read from the folder it is relative to,
 * goes above that folder at some `..`, as text with no link followed.
 */
function climbsAboveStart(text: string): boolean {
  let depth = 0;
  for (const segment of segmentsOf(text)) {
    if (segment === "..") depth -= 1;
    else if (segment !== "" && segment !== ".") depth += 1;
    if (depth < 0) return true;
  }
  return false;
}

/** `folder` and `name` joined as text with one separator, nothing collapsed. */
function appendName(folder: string, name: string): string {
  const separated = folder.endsWith("/") || folder.endsWith(path.sep);
  return separated ? `${folder}${name}` : `${folder}${path.sep}${name}`;
}

/**
 * `relative` placed under `base`: resolved where neither holds a `..`
 * segment, which is exact there, else the two joined as text with nothing
 * collapsed.
 */
function joinAsWritten(base: string, relative: string): string {
  if (!hasParentSegment(base) && !hasParentSegment(relative))
    return path.resolve(base, relative);
  return appendName(base, relative);
}

/**
 * The file `name` in the folder `folder`. Off Windows a `..` in `folder` is
 * left in place, since the system follows a link before it applies one;
 * Windows applies it to the text first.
 */
export function pathInFolder(
  folder: string,
  name: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "win32") return path.win32.join(folder, name);
  return hasParentSegment(folder)
    ? appendName(folder, name)
    : path.posix.join(folder, name);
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
 * The file `name` in the folder holding `filePath`, joined as text so a `..`
 * in `filePath` is left for the system to resolve; `name` alone where
 * `filePath` is in the working directory.
 */
export function besideFile(filePath: string, name: string): string {
  const folder = path.dirname(filePath);
  return folder === "." ? name : appendName(folder, name);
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

/** What {@link pathToSave} writes for a path given on the command line. */
export interface PathToSave {
  /** The path as the configuration file writes it. */
  written: string;
  /**
   * Whether the file lies outside the configuration's folder, so `written`
   * is not relative to it and is not portable to another machine or a container.
   */
  outsideFolder: boolean;
  /**
   * Whether the file lies inside the folder but `written` goes above the
   * folder before it comes back in, such as `../cfg/id.json` for a folder
   * named `cfg`, so it is not found once the folder is renamed or mounted
   * under another name. Decided from the text alone.
   */
  climbsAboveFolder: boolean;
}

/**
 * The path from `folder` to `text`, as the names between them, where `folder`
 * is one of `text`'s ancestors by file identity ({@link namesSameFile}); the
 * nearest such ancestor, `text` read as written with no `..` collapsed.
 * Undefined where none is.
 */
function remainderBelow(folder: string, text: string): string[] | undefined {
  const names: string[] = [];
  let current = text;
  for (;;) {
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    names.unshift(path.basename(current));
    current = parent;
    if (namesSameFile(folder, current)) return names;
  }
}

/** The most links Linux follows to open one path; macOS follows 32. */
const MAX_LINK_HOPS = 40;

/**
 * Where the link at `linkPath` points, as a path to look up: an absolute
 * target as is, a relative one placed in the real folder holding the link.
 * Undefined where `linkPath` is not a link.
 */
function linkTarget(linkPath: string): string | undefined {
  try {
    if (!lstatSync(linkPath).isSymbolicLink()) return undefined;
    const target = readlinkSync(linkPath);
    if (path.isAbsolute(target)) return target;
    return joinAsWritten(realpathSync.native(path.dirname(linkPath)), target);
  } catch {
    return undefined;
  }
}

/**
 * Where the system finds `absolutePath`: its real path, a final link
 * followed; where it is not there, the real path of its deepest ancestor that
 * is, joined to the names below it. A link whose target is not there is
 * followed to where that target would be, up to Linux's bound of hops
 * ({@link MAX_LINK_HOPS}); past it, as for a loop, the path is not found.
 * Undefined where a `..` is among the names below the deepest ancestor, since
 * the system cannot open such a path.
 */
function realLocation(absolutePath: string, hops = 0): string | undefined {
  const names: string[] = [];
  let current = absolutePath;
  for (;;) {
    try {
      const real = realpathSync.native(current);
      if (names.includes("..")) return undefined;
      return path.join(real, ...names);
    } catch {
      const target = linkTarget(current);
      if (target !== undefined) {
        if (hops >= MAX_LINK_HOPS || names.includes("..")) return undefined;
        const followed = realLocation(target, hops + 1);
        return followed === undefined
          ? undefined
          : path.join(followed, ...names);
      }
      const parent = path.dirname(current);
      if (parent === current) return undefined;
      names.unshift(path.basename(current));
      current = parent;
    }
  }
}

/** `location` relative to `folder`, where it lies strictly below it. */
function relativeBelow(folder: string, location: string): string | undefined {
  const relative = path.relative(folder, location);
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
 * written into the configuration file in `folder` so it names the same file.
 * The text the configuration would read is taken (a relative path joined to
 * `workingDirectory`, a `~/` path expanded, an absolute one as is), and where
 * the system finds it ({@link realLocation}) decides whether the file lies
 * inside `folder`, not the shape of the text.
 *
 * Inside, the path is written relative to `folder`: a relative path as given
 * where `workingDirectory` is `folder` ({@link namesSameFile}); else the part
 * of the text below its nearest ancestor that is `folder` by file identity,
 * any `..` kept; else the file's real location below `folder`'s. Outside, the
 * joined text is written for a relative path, each `..` kept, and a `~/` or
 * absolute path as given. A path written inside that goes above `folder` and
 * back in is kept, and {@link PathToSave.climbsAboveFolder} states it. A path
 * that begins as a drive-relative path ({@link unusablePathForm}) is not kept
 * as given but built below `folder`; off Windows, where `C:id.json` names a
 * file of that name, it is written with `./` in front, so the load takes it
 * for that file. Any other
 * form the load refuses, such as `C:\data\id.json`, is kept as given for the
 * caller to refuse.
 */
export function pathToSave(
  folder: string,
  given: string,
  workingDirectory: string = process.cwd(),
): PathToSave {
  const relativeGiven = isFolderRelative(given);
  const text = relativeGiven
    ? joinAsWritten(workingDirectory, given)
    : expandHomePrefix(given);
  const fileLocation = realLocation(text);
  const folderLocation = realLocation(anchoredPath(folder));
  const realBelow =
    fileLocation === undefined || folderLocation === undefined
      ? undefined
      : relativeBelow(folderLocation, fileLocation);
  if (realBelow === undefined)
    return {
      written: relativeGiven ? text : given,
      outsideFolder: true,
      climbsAboveFolder: false,
    };
  const keptAsGiven =
    relativeGiven &&
    unusablePathForm(given) !== "driveRelative" &&
    namesSameFile(folder, workingDirectory);
  const built = (
    remainderBelow(folder, text) ?? realBelow.split(path.sep)
  ).join("/");
  const written = keptAsGiven
    ? given
    : unusablePathForm(built) === undefined
      ? built
      : `./${built}`;
  return {
    written,
    outsideFolder: false,
    climbsAboveFolder: climbsAboveStart(written),
  };
}

/** {@link pathToSave}'s written path alone. */
export function pathToWrite(
  folder: string,
  given: string,
  workingDirectory: string = process.cwd(),
): string {
  return pathToSave(folder, given, workingDirectory).written;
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
 * working-directory rule, a run reads the folder's file and warns of a
 * conflict.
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
