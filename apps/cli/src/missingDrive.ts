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

/** What happened to a folder on `drive`, to follow a capital or a colon. */
export function noDriveFact(drive: string): string {
  return `this session has no drive ${drive}.`;
}

/** What to do about {@link noDriveFact}. */
export const NO_DRIVE_STEP =
  "use the folder's network path, such as \\\\server\\share\\folder, since a " +
  "scheduled task does not have the drives you connected; or reconnect the " +
  "drive.";
