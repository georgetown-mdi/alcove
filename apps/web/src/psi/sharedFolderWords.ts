/**
 * How the console's texts name its shared folders and how to give it one. A
 * console on Windows is always the native install, which has no container to
 * mount a folder into: it takes its shared folders from settings.
 */

/** What starts a Windows console with one shared folder, as the words after
 * "start the console again with". */
export const WINDOWS_SHARED_FOLDER_SETTING =
  "JOB_RENDEZVOUS_DIR set to a folder both parties can reach";

/** The same for separate inbound and outbound folders. */
export const WINDOWS_SHARED_FOLDER_PAIR_SETTINGS =
  "JOB_RENDEZVOUS_DIR set to the folder your partner writes into and " +
  "JOB_RENDEZVOUS_OUTBOUND_DIR set to the one you write into";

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
