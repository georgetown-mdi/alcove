/**
 * What a browser SFTP run states about a dropped connection to the server, as
 * a line of its page that asks nothing of the person. Nothing of it is stored.
 */

import type { SftpReconnectState } from "./browserSsh/browserSftpTransport";

/** Shown while the run connects again, and withdrawn once it has or cannot. */
export const SFTP_RECONNECTING_RUN_NOTICE =
  "The connection to the SFTP server was lost. This page is connecting again.";

/** Shown from the reconnect at which the run starts to sign in for each look at
 * the folder, for the rest of the run. */
export const SFTP_SESSION_PER_POLL_RUN_NOTICE =
  "The SFTP server keeps ending the connection, so this page now signs in " +
  "again when it looks at the folder, and looks less often. The exchange " +
  "goes on, but can take longer.";

/**
 * The `onReconnect` of one run, for its transport: `onNotice` shows
 * {@link SFTP_RECONNECTING_RUN_NOTICE} as each reconnect starts, and
 * `onNoticeWithdrawn` takes it back as that one ends. The one that makes the
 * run sign in for each look leaves {@link SFTP_SESSION_PER_POLL_RUN_NOTICE}.
 */
export function sftpReconnectNotices(
  onNotice: ((message: string) => void) | undefined,
  onNoticeWithdrawn: ((message: string) => void) | undefined,
): (state: SftpReconnectState) => void {
  return (state) => {
    if (state === "started") {
      onNotice?.(SFTP_RECONNECTING_RUN_NOTICE);
      return;
    }
    onNoticeWithdrawn?.(SFTP_RECONNECTING_RUN_NOTICE);
    if (state === "switched") onNotice?.(SFTP_SESSION_PER_POLL_RUN_NOTICE);
  };
}
