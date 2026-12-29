/**
 * Idle milliseconds before TCP keepalive probes start on the SFTP socket
 * (`setKeepAlive`'s initial delay). It keeps NAT state warm but does not reset
 * the server's SFTP idle timer, so it does not replace @alcove/file-sync's `SftpHeartbeat`:
 * docs/spec/TRANSPORT_LIVENESS.md#sftp-session-heartbeat-and-tcp-keepalive.
 */
export const SFTP_TCP_KEEPALIVE_DELAY_MS = 30_000;
