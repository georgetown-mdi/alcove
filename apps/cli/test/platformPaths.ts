import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

let parentFollowsLinks: boolean | undefined;

/**
 * Whether this system applies a `..` after a linked folder in the folder the
 * link leads to, as macOS and Linux do, rather than dropping the link's name
 * from the text first, as Windows does. Decided once by opening such a path.
 *
 * @internal test-only helper
 */
export function parentSegmentFollowsLinks(): boolean {
  if (parentFollowsLinks !== undefined) return parentFollowsLinks;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-link-parent-"));
  try {
    fs.mkdirSync(path.join(root, "target", "sub"), { recursive: true });
    fs.mkdirSync(path.join(root, "links"));
    fs.writeFileSync(path.join(root, "target", "marker"), "");
    fs.symlinkSync(
      path.join(root, "target", "sub"),
      path.join(root, "links", "link"),
    );
    parentFollowsLinks = fs.existsSync(
      `${path.join(root, "links", "link")}${path.sep}..${path.sep}marker`,
    );
    return parentFollowsLinks;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/**
 * The folder `<link>/..` opens, where `link` is a link to the folder
 * `target`: `target`'s parent where the system follows the link first
 * ({@link parentSegmentFollowsLinks}), else the folder holding `link`.
 *
 * @internal test-only helper
 */
export function parentThroughLink(link: string, target: string): string {
  return path.dirname(parentSegmentFollowsLinks() ? target : link);
}

/**
 * A local path as a command line printed for copying shows it. Off Windows:
 * bare where every character is one a POSIX shell leaves alone, else
 * single-quoted. On Windows: double-quoted unless it is a plain word.
 *
 * @internal test-only helper
 */
export function pathAsShellWord(localPath: string): string {
  if (process.platform === "win32")
    return /^[\w-]+$/.test(localPath)
      ? localPath
      : `"${localPath.replaceAll('"', '""')}"`;
  return /^[\w@+:,./-]+$/.test(localPath)
    ? localPath
    : `'${localPath.replaceAll("'", "'\\''")}'`;
}

/**
 * A shared folder's path as a run opens it and as messages name it: with
 * forward slashes, which Windows accepts too, whatever the configuration
 * writes.
 *
 * @internal test-only helper
 */
export function sharedFolderAsOpened(folder: string): string {
  return path.sep === "\\" ? folder.replaceAll("\\", "/") : folder;
}

/**
 * The whole stdout of an `alcove check` report of `lines`, split at newlines:
 * on Windows one more line follows them.
 *
 * @internal test-only helper
 */
export function checkStdoutLines(...lines: string[]): string[] {
  return process.platform === "win32"
    ? [...lines, "Write access to folders was not checked.", ""]
    : [...lines, ""];
}

/**
 * The absolute path this platform maps a POSIX-shaped fixture path to: the
 * path itself off Windows, and the same directories under the current drive on
 * it (`/mnt/share` -> `C:\mnt\share`).
 *
 * A `file://` URL naming no drive has no Windows path at all, so a fixture
 * spelling one inline states a POSIX-only fact. Nothing in these fixtures
 * exists on disk -- the connection builders only parse -- so the drive the
 * current directory sits on is an arbitrary but stable choice.
 *
 * @internal test-only helper
 */
export function platformAbsolutePath(posixPath: string): string {
  return path.resolve(posixPath);
}

/**
 * A `file://` URL naming {@link platformAbsolutePath}'s result, in the form
 * this platform's URL-to-path mapping accepts.
 *
 * @internal test-only helper
 */
export function platformFileUrl(posixPath: string): URL {
  return pathToFileURL(platformAbsolutePath(posixPath));
}

/**
 * A local path as the display sanitizer renders it: unchanged off Windows,
 * and with every separator doubled on it, since the escape doubles a literal
 * backslash so that an escape it emits cannot be spelled by a value's own
 * bytes (docs/spec/DISPLAY_ESCAPE.md, Display sanitization escape format).
 *
 * An assertion that a message names a path compares against this rather than
 * the path itself: the raw form is what the operator typed, the escaped form
 * is what the message shows. A message the composition site marks as the
 * operator's own is the exception -- that sink renders the path as they typed
 * it, so its assertion takes the path itself.
 *
 * @internal test-only helper
 */
export function pathAsDisplayed(localPath: string): string {
  return localPath.replaceAll("\\", "\\\\");
}

/**
 * The same directory as {@link platformFileUrl}, spelled with the `localhost`
 * authority a `file://` URL also permits.
 *
 * @internal test-only helper
 */
export function platformLocalhostFileUrl(posixPath: string): URL {
  return new URL(`file://localhost${platformFileUrl(posixPath).pathname}`);
}
