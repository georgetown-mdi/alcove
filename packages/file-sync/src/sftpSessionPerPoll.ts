/**
 * When an SFTP run stops holding one session and signs in for each look at the
 * folder instead, and how often it looks from then on:
 * docs/spec/SFTP_SESSION_RECOVERY.md, "The switch to a session for each poll".
 */

/**
 * Whether a run that has lost `lost` sessions to the server, of the `allowed`
 * it may lose, lets its session go between polls from then on. Asked as each
 * loss is counted. A run allowed none ends at its first instead.
 */
export function switchesToSessionPerPoll(
  lost: number,
  allowed: number,
): boolean {
  return allowed > 0 && lost >= allowed;
}

/**
 * Milliseconds between two looks until the key exchange is done: within the 30
 * seconds a partner on an earlier release gives each step of it, and a partner
 * without a lock file gives a hello it found at entry, with time left for a
 * sign-in.
 */
export const SWITCHED_POLL_INTERVAL_BEFORE_KEY_EXCHANGE_MS = 20_000;

/**
 * Milliseconds between two looks after that: within the 60 seconds a partner
 * that is closing waits for its last file to be read, with time left for a
 * sign-in and the read.
 */
export const SWITCHED_POLL_INTERVAL_MS = 45_000;

// A wait is given at least this many looks before its limit ends it.
const LOOKS_WITHIN_INACTIVITY_LIMIT = 4;

/** The interval between two looks of a run that has switched. */
export function switchedPollIntervalMs(run: {
  /** The interval the run was given, which is never shortened. */
  readonly configuredMs: number;
  readonly inactivityLimitMs: number;
  readonly keyExchangeDone: boolean;
}): number {
  const interval = run.keyExchangeDone
    ? SWITCHED_POLL_INTERVAL_MS
    : SWITCHED_POLL_INTERVAL_BEFORE_KEY_EXCHANGE_MS;
  return Math.max(
    run.configuredMs,
    Math.min(interval, run.inactivityLimitMs / LOOKS_WITHIN_INACTIVITY_LIMIT),
  );
}
