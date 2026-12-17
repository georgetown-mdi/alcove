// The leading Windows path forms: a drive letter and a colon, with or without
// a separator after it, and a single leading separator. Each agrees with how
// Node's `path.win32` parses the path's root (the test file holds that).

/**
 * Whether `value` begins with a Windows drive letter and a separator (`C:\`
 * or `C:/`). The URL parser takes `C:` for a one-letter scheme, so a command
 * that tells a URL from a path asks this first.
 */
export function isWindowsDrivePath(value: string): boolean {
  return /^[a-z]:[\\/]/i.test(value);
}

/**
 * Whether `value` begins with a drive letter and a colon and no separator
 * (`C:in.csv`), which Windows reads from that drive's current folder.
 */
export function isWindowsDriveRelativePath(value: string): boolean {
  return /^[a-z]:(?![\\/])/i.test(value);
}

/**
 * Whether `value` begins with one separator and not two (`\data\in.csv`),
 * which Windows reads from the root of the current drive. A `\\server\share`
 * path is not one.
 */
export function isWindowsRootRelativePath(value: string): boolean {
  return /^[\\/](?![\\/])/.test(value);
}

/** A leading form {@link unusablePathForm} finds. */
export type UnusablePathForm = "drive" | "driveRelative" | "rootRelative";

/**
 * The leading form of `written`, a path read from a configuration file, that
 * cannot name the file it means on `platform`, else undefined. Off Windows, a
 * drive path or a drive-relative one is not absolute, so it would be joined to
 * the configuration's folder. On Windows, a drive-relative or root-relative
 * path depends on the drive's current folder, which the configuration's folder
 * does not set.
 */
export function unusablePathForm(
  written: string,
  platform: NodeJS.Platform = process.platform,
): UnusablePathForm | undefined {
  if (isWindowsDriveRelativePath(written)) return "driveRelative";
  if (platform === "win32")
    return isWindowsRootRelativePath(written) ? "rootRelative" : undefined;
  return isWindowsDrivePath(written) ? "drive" : undefined;
}
