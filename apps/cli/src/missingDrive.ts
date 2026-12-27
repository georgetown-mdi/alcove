// A drive letter a user connected to a network folder exists only in that
// user's signed-in session, so a scheduled task of the same account has no such
// drive, and a folder on it reads as one that does not exist.

import fs from "node:fs";

/** Whether a drive's root, such as `V:\`, is there; a test replaces `exists`.
 * Any failure but `ENOENT` counts as there. */
export const driveRoots = {
  exists(root: string): boolean {
    try {
      fs.statSync(root);
      return true;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code !== "ENOENT";
    }
  },
};

/**
 * The drive, as `V:`, that `folderPath` starts with and this session does not
 * have. Undefined for a drive that is there, a path with no drive letter, and
 * every path outside Windows.
 */
export function missingDrive(folderPath: string): string | undefined {
  if (process.platform !== "win32") return undefined;
  const drive = /^[A-Za-z]:/.exec(folderPath)?.[0].toUpperCase();
  if (drive === undefined || driveRoots.exists(`${drive}\\`)) return undefined;
  return drive;
}

/** What happened to a path on `drive`: a sentence starting in lower case, for
 * use after a label or through `sentenceStart`. */
export function noDriveFact(drive: string): string {
  return `this session has no drive ${drive}.`;
}

// How a path in a network folder is written, by what the operator changes: a
// folder, a file in one, or the folder's file:// URL.
const NETWORK_PATHS = {
  folder: ["a network folder", "\\\\server\\share\\folder"],
  file: ["a file in a network folder", "\\\\server\\share\\folder\\file"],
  url: ["a network folder", "file://server/share/folder"],
} as const;

/** What to do about {@link noDriveFact}, for a `named` path written in
 * `source` where the caller knows what wrote it. */
export function noDriveStep(
  named: keyof typeof NETWORK_PATHS,
  source?: string,
): string {
  const [what, example] = NETWORK_PATHS[named];
  const within = source === undefined ? "" : ` in ${source}`;
  return (
    `check the drive letter${within}. For ${what}, use its network path, ` +
    `such as ${example}, which also works in a scheduled task.`
  );
}
