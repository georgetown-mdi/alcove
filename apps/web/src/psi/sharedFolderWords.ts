/**
 * How the console's texts name its shared folders. A console on Windows is
 * always the native install, which has no container to mount a folder into.
 */

/** The console's one shared folder, as a sentence names it. */
export function consoleSharedFolder(onWindows: boolean): string {
  return onWindows
    ? "this console's shared folder"
    : "the shared folder mounted on this console";
}

/** The console's inbound and outbound folders, as a sentence names them. */
export function consoleSharedFolderPair(onWindows: boolean): string {
  return onWindows
    ? "this console's two shared folders"
    : "the two shared folders mounted on this console";
}
