/**
 * What a browser SFTP run states about a dropped connection to the server, in
 * the run warnings of its page. Nothing of it is stored.
 */

import type { SftpReconnectState } from "./browserSsh/browserSftpTransport";

/** Shown while the run connects again, and withdrawn once it has or cannot. */
export const SFTP_RECONNECTING_RUN_NOTICE =
  "The connection to the SFTP server was lost. This page is connecting again. " +
  "You do not need to do anything.";

/** Shown from the first reconnect that succeeds to the end of the run. */
export const SFTP_RECONNECTED_RUN_NOTICE =
  "The connection to the SFTP server was lost during this run. This page " +
  "connected again, and the exchange went on.";

/**
 * The `onReconnect` of one run, for its transport: it raises the first
 * reconnect's notices and is silent about every later one. `onNotice` shows a
 * notice, and `onNoticeWithdrawn` takes it back.
 */
export function sftpReconnectNotices(
  onNotice: (message: string) => void,
  onNoticeWithdrawn: ((message: string) => void) | undefined,
): (state: SftpReconnectState) => void {
  let reconnects = 0;
  return (state) => {
    if (state === "started") reconnects += 1;
    if (reconnects > 1) return;
    if (state === "started") {
      onNotice(SFTP_RECONNECTING_RUN_NOTICE);
      return;
    }
    onNoticeWithdrawn?.(SFTP_RECONNECTING_RUN_NOTICE);
    if (state === "succeeded") onNotice(SFTP_RECONNECTED_RUN_NOTICE);
  };
}
