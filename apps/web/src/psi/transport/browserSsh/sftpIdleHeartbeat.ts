import { SFTP_HEARTBEAT_INTERVAL_MS } from "@alcove/core";

/**
 * Keeps an idle browser SFTP session alive past a server's idle timeout: after
 * {@link SFTP_HEARTBEAT_INTERVAL_MS} with no operation in flight, it sends one
 * no-op SFTP command, as the CLI's SFTP adapter does. Basis:
 * docs/spec/TRANSPORT_LIVENESS.md, Browser SFTP transport liveness.
 */
export class SftpIdleHeartbeat {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inFlight = 0;
  private pinging = false;
  private stopped = false;
  private lastActivityAt = Date.now();

  /**
   * Starts the idle window at once. `ping` sends the no-op command; its
   * outcome is discarded, so a failed beat never fails an operation.
   */
  constructor(private readonly ping: () => Promise<unknown>) {
    this.schedule(SFTP_HEARTBEAT_INTERVAL_MS);
  }

  /** An operation that sends requests began. */
  opStarted(): void {
    this.inFlight += 1;
    this.lastActivityAt = Date.now();
  }

  /** An operation {@link opStarted} counted settled. */
  opSettled(): void {
    if (this.inFlight > 0) this.inFlight -= 1;
    this.lastActivityAt = Date.now();
  }

  /** Send no further beat. */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(delayMs: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tick(), Math.max(delayMs, 0));
  }

  private tick(): void {
    if (this.stopped) return;
    if (this.inFlight > 0 || this.pinging) {
      this.schedule(SFTP_HEARTBEAT_INTERVAL_MS);
      return;
    }
    const idleMs = Date.now() - this.lastActivityAt;
    if (idleMs < SFTP_HEARTBEAT_INTERVAL_MS) {
      this.schedule(SFTP_HEARTBEAT_INTERVAL_MS - idleMs);
      return;
    }
    this.pinging = true;
    void this.ping()
      .catch(() => {})
      .finally(() => {
        this.pinging = false;
        this.lastActivityAt = Date.now();
        if (!this.stopped) this.schedule(SFTP_HEARTBEAT_INTERVAL_MS);
      });
  }
}
