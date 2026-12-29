/**
 * One browser SFTP run's wait for its partner, kept apart from the run
 * connection so a caller can set it without loading the SSH client.
 */

import { DEFAULT_PEER_TIMEOUT_MS } from "@alcove/connection-settings/waitDefaults";

import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

/**
 * `connection` with this run's wait for the partner set to `waitMs`. Where
 * the files are kept, a partner's first file older than
 * `ignore_files_older_than_ms` is taken for an earlier exchange's, and unset
 * that age is this side's wait. So the age is the longer of `waitMs` and the
 * connection's own wait: a partner that began waiting before a shortened run
 * did is still met. A first accept waives the age for the youngest file
 * (`meetYoungestPartnerHello`, ./sftpRunConnection.ts).
 */
export function withRunPeerWait(
  connection: SFTPConnectionConfig,
  waitMs: number,
): SFTPConnectionConfig {
  const { options } = connection;
  return {
    ...connection,
    options: {
      ...options,
      peerTimeoutMs: waitMs,
      ...(options?.retainFiles === true && {
        ignoreFilesOlderThanMs:
          options.ignoreFilesOlderThanMs ??
          Math.max(options.peerTimeoutMs ?? DEFAULT_PEER_TIMEOUT_MS, waitMs),
      }),
    },
  };
}
