import { SFTP_HEARTBEAT_INTERVAL_MS } from "@alcove/core/connection/transportOperationBounds";

/**
 * The SFTP adapter's session liveness figures; the heartbeat itself is core's
 * `SftpHeartbeat`:
 * docs/spec/TRANSPORT_LIVENESS.md#sftp-session-heartbeat-and-tcp-keepalive.
 */

/** Milliseconds between beats, core's figure. */
export { SFTP_HEARTBEAT_INTERVAL_MS };

/**
 * Idle milliseconds before TCP keepalive probes start on the SFTP socket
 * (`setKeepAlive`'s initial delay). It keeps NAT state warm but does not reset
 * the server's SFTP idle timer, so it does not replace core's `SftpHeartbeat`.
 */
export const SFTP_TCP_KEEPALIVE_DELAY_MS = 30_000;
