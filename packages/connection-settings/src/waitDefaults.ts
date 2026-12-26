/**
 * How long a parked receive waits with nothing arriving from a partner that
 * has sent a still-working frame before the run ends. A working value measured
 * only in part in a real browser: docs/spec/WEBRTC_TRANSPORT.md, "The wait
 * through a partner's PSI step".
 */
export const PARTNER_SILENCE_BOUND_MS = 120_000;

/**
 * Default arrival budget when `peerTimeoutMs` is unset: how long this side
 * waits for the partner to arrive.
 */
export const DEFAULT_PEER_TIMEOUT_MS = 1000 * 60 * 60;

/**
 * Default peer-inactivity budget when `inactivityTimeoutMs` is unset: how long
 * one wait on a present peer or one transport operation may take. Also the
 * fallback for {@link fromEventConnection}'s inactivity deadline.
 */
export const DEFAULT_PEER_INACTIVITY_TIMEOUT_MS = 1000 * 60 * 60;

/**
 * The `sftp` channel's poll interval, in milliseconds, when `pollIntervalMs` is
 * unset. Not sub-second: a faster cadence can trip an SFTP server's anti-flood
 * protection and drop the connection (seen at 100 ms).
 */
export const DEFAULT_SFTP_POLLING_FREQUENCY_MS = 5000;

/**
 * The `filedrop` channel's poll interval, in milliseconds, when
 * `pollIntervalMs` is unset. A working value set from the measured step cost;
 * see docs/spec/FILE_SYNC_RUN.md#poll-interval-and-step-pace.
 */
export const DEFAULT_FILEDROP_POLLING_FREQUENCY_MS = 250;

/**
 * The poll interval a file-based `channel` takes when `pollIntervalMs` is
 * unset; exported so the CLI's config template and the console pre-fill the
 * value the run applies.
 */
export function defaultPollingFrequencyMs(
  channel: "sftp" | "filedrop",
): number {
  return channel === "filedrop"
    ? DEFAULT_FILEDROP_POLLING_FREQUENCY_MS
    : DEFAULT_SFTP_POLLING_FREQUENCY_MS;
}
