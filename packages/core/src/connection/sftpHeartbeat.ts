import { unrefTimer } from "@alcove/connection-settings/promise";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { SFTP_HEARTBEAT_INTERVAL_MS } from "./transportOperationBounds.ts";

/**
 * Keeps an idle SFTP session alive past a server's idle timeout with a periodic
 * no-op SFTP command, for both the CLI's SFTP adapter and the web app's browser
 * SFTP transport:
 * docs/spec/TRANSPORT_LIVENESS.md#sftp-session-heartbeat-and-tcp-keepalive.
 */

/** Minimal logger the heartbeat needs: keepalive traffic is trace-only. */
export interface SftpHeartbeatLog {
  /** Records one beat's outcome. */
  trace: (message: string) => void;
}

/** What an {@link SftpHeartbeat} beats with and logs to. */
export interface SftpHeartbeatOptions {
  /**
   * Issues the no-op keepalive command (a bounded `realpath(".")`). Its outcome
   * never reaches the exchange.
   */
  ping: () => Promise<unknown>;
  /** Where each beat's outcome is logged at trace; without it, it is dropped. */
  log?: SftpHeartbeatLog;
}

/**
 * A self-rescheduling keepalive for one SFTP session. The transport brackets
 * its server-driven operations with {@link opStarted}/{@link opSettled}, and
 * the heartbeat pings only after a full idle interval with nothing in flight,
 * so a beat never takes a session-loss rejection from a real operation. Its
 * timer does not hold a Node process open.
 */
export class SftpHeartbeat {
  private readonly ping: () => Promise<unknown>;
  private readonly log: SftpHeartbeatLog | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastActivityAt = 0;
  private inFlight = 0;
  private pinging = false;
  private stopped = false;
  // Bumped by every start()/stop(); a ping or operation settling under an older
  // epoch is ignored, so it cannot touch a later session's state.
  private epoch = 0;

  constructor(options: SftpHeartbeatOptions) {
    this.ping = options.ping;
    this.log = options.log;
  }

  /**
   * Arm the heartbeat after a successful connect, with a fresh idle window and
   * the prior session's counters dropped. Idempotent across reconnects.
   */
  start(): void {
    this.stopped = false;
    this.epoch += 1;
    this.pinging = false;
    this.inFlight = 0;
    this.lastActivityAt = Date.now();
    this.schedule(SFTP_HEARTBEAT_INTERVAL_MS);
  }

  /**
   * A server-driven operation began. Returns the epoch token the matching
   * {@link opSettled} must present.
   */
  opStarted(): number {
    this.inFlight += 1;
    this.lastActivityAt = Date.now();
    return this.epoch;
  }

  /**
   * A server-driven operation settled. A `token` from an older epoch is
   * ignored.
   */
  opSettled(token: number): void {
    if (token !== this.epoch) return;
    if (this.inFlight > 0) this.inFlight -= 1;
    this.lastActivityAt = Date.now();
  }

  /**
   * Stop the heartbeat on a terminal path, so no pending tick or ping
   * reschedules. Safe when never started and when repeated.
   */
  stop(): void {
    this.stopped = true;
    this.epoch += 1;
    this.pinging = false;
    this.inFlight = 0;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(delayMs: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tick(), Math.max(delayMs, 0));
    unrefTimer(this.timer);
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
    this.sendPing();
  }

  private sendPing(): void {
    this.pinging = true;
    const epoch = this.epoch;
    void this.ping()
      .then(() => this.log?.trace("SFTP keepalive sent"))
      .catch((err: unknown) =>
        this.log?.trace(
          `SFTP keepalive failed: ${sanitizeErrorForDisplay(err)}`,
        ),
      )
      .finally(() => {
        if (epoch !== this.epoch) return;
        this.pinging = false;
        this.lastActivityAt = Date.now();
        if (!this.stopped) this.schedule(SFTP_HEARTBEAT_INTERVAL_MS);
      });
  }
}
