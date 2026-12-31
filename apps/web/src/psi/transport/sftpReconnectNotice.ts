/**
 * What a browser SFTP run states about a dropped connection to the server, as
 * a line of its page that asks nothing of the person. Nothing of it is stored.
 */

import type { SftpReconnectState } from "./browserSsh/browserSftpTransport";

/** Shown while the run connects again, and withdrawn once it has or cannot. */
export const SFTP_RECONNECTING_RUN_NOTICE =
  "The connection to the SFTP server was lost. This page is connecting again.";

/**
 * The `onReconnect` of one run, for its transport: `onNotice` shows
 * {@link SFTP_RECONNECTING_RUN_NOTICE} as each reconnect starts, and
 * `onNoticeWithdrawn` takes it back as that one ends.
 */
export function sftpReconnectNotices(
  onNotice: ((message: string) => void) | undefined,
  onNoticeWithdrawn: ((message: string) => void) | undefined,
): (state: SftpReconnectState) => void {
  return (state) => {
    if (state === "started") onNotice?.(SFTP_RECONNECTING_RUN_NOTICE);
    else onNoticeWithdrawn?.(SFTP_RECONNECTING_RUN_NOTICE);
  };
}
