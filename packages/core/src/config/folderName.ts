/**
 * The shape of a single folder name: the name an invitation gives a shared
 * folder, and the single path segment the console admits as a mounted file
 * or browse entry. No filesystem import, so the browser bundle reads it too.
 */

/** The longest folder name, in UTF-16 code units. */
export const MAX_FOLDER_NAME_LENGTH = 255;

// C0 controls (which include NUL) and DEL.
const FOLDER_NAME_CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

/**
 * Whether `name` is a single folder name: no `/` or `\`, not `.` or `..`, no
 * control character, 1 to {@link MAX_FOLDER_NAME_LENGTH} code units, so a
 * name never holds part of a path.
 */
export function isBareFolderName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= MAX_FOLDER_NAME_LENGTH &&
    name !== "." &&
    name !== ".." &&
    !name.includes("/") &&
    !name.includes("\\") &&
    !FOLDER_NAME_CONTROL_CHARACTER.test(name)
  );
}

/**
 * The last non-empty part of a directory path on either separator, or the
 * empty string where it has none (the filesystem root), so a Windows path
 * reduces as a POSIX one does.
 */
export function lastPathSegment(dirPath: string): string {
  return (
    dirPath
      .split(/[/\\]+/)
      .filter((part) => part.length > 0)
      .at(-1) ?? ""
  );
}
