import { ConnectionError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";

import type logLibrary from "loglevel";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { RendezvousRole } from "@alcove/relay-protocol/rendezvousRoles";

/**
 * The fallback from WebRTC to the WebSocket relay
 * (docs/spec/WEBRTC_TRANSPORT.md, Falling back to the WebSocket relay): the
 * relays a run lists are dialed and parked as the rendezvous starts, and this
 * side's start goes to them only once the WebRTC path has failed or the
 * partner has started there. The first path to open carries the exchange.
 * Both applications race through this one implementation, so a CLI party and
 * a browser party follow one set of rules on the wire; each supplies its own
 * transports and display through a {@link RelayFallbackAdapter}
 * (apps/cli/src/connection/webrtc/relayFallback.ts,
 * apps/web/src/psi/transport/relayFallback.ts).
 */

/**
 * How long a relay that has not started waits before it dials again after a
 * close that calls for it (docs/spec/WEBSOCKET_RELAY.md, Dialing again), and
 * how long an inviter's start goes unanswered on one relay before it moves to
 * another holding the partner's start (docs/spec/WEBRTC_TRANSPORT.md, Falling
 * back to the WebSocket relay). An arbitrary working value.
 */
export const RELAY_REDIAL_INTERVAL_MS = 5_000;

/**
 * A failure of the path to the partner that a fallback starts on:
 * - `channel-not-opened`: the channel-open budget expired;
 * - `connection-failed`: the channel failed before it opened, as when the
 *   peer connection reports ICE failure;
 * - `signaling-unreachable`: a registration with the coordination server
 *   failed with no refusal from it, or its socket dropped once registered.
 */
export type WebRtcPathFailure =
  "channel-not-opened" | "connection-failed" | "signaling-unreachable";

/** Which path carries a run's exchange. */
export type ExchangePath =
  { kind: "webrtc" } | { kind: "websocket-relay"; url: string };

/** The open connection a fallback race resolves with, and the path under it. */
export interface RelayFallbackOutcome<Connection> {
  connection: Connection;
  path: ExchangePath;
}

/**
 * A WebSocket relay the run dialed and holds this side's start on: a socket
 * with its hello sent, which each application's relay transport parks
 * (apps/cli/src/connection/webrtc/websocketRelayConnection.ts,
 * apps/web/src/psi/transport/websocketRelayConnection.ts).
 */
export interface ParkedRelay {
  /** The relay's address. */
  readonly url: string;
  /** Whether the relay has paired this side with its partner on the socket held now. */
  readonly paired: boolean;
  /** Whether the partner's start has reached this side on that pairing. */
  readonly partnerStarted: boolean;
  /**
   * Whether a pairing here has ended because the partner did not answer this
   * side's start within its wait. It stays true through later pairings.
   */
  readonly unanswered: boolean;
  /**
   * Why the relay ended before the exchange started on it, once it has. It
   * stays undefined after {@link close}.
   */
  readonly failure: ConnectionError | undefined;
  /**
   * Call `listener` after each change of `paired`, `partnerStarted` or
   * `failure`, until {@link close}. Returns the call that removes it.
   */
  onChange(listener: () => void): () => void;
  /**
   * Send this side's start, behind the hello on a socket that has not opened
   * yet and on every socket dialed after it, and resolve with the connection
   * once the partner's start has arrived. Each call returns the same promise.
   *
   * @throws {ConnectionError} with the relay's {@link failure}, or of kind
   *   `closed` after {@link close}.
   */
  start(): Promise<MessageConnection>;
  /**
   * Stop dialing and close the socket: with 1000 while this side's start has
   * not been sent on it, and with 4000 once it has, since a partner that has
   * read the start may hold a started connection that must not take the close
   * for delivery. Does nothing once {@link start} has resolved, as the
   * connection then owns the socket, or once the relay has failed.
   */
  close(): void;
}

/** What {@link raceWebRtcAgainstRelays} races. */
export interface RelayFallbackRace<Connection> {
  /** This side's rendezvous role, which decides where its start is sent. */
  role: RendezvousRole;
  /** The run's relays, parked, in the order the run lists them. */
  relays: ReadonlyArray<ParkedRelay>;
  /**
   * Open the WebRTC path. `signal` aborts it when the run is interrupted or
   * the race abandons it, and `onPathFailed` takes each failure of the path
   * to the partner while the open goes on.
   */
  openWebRtc: (hooks: {
    signal: AbortSignal;
    onPathFailed: (failure: WebRtcPathFailure) => void;
  }) => Promise<Connection>;
  /** The run's interrupt. */
  signal?: AbortSignal;
  /** In place of {@link RELAY_REDIAL_INTERVAL_MS}; tests only. */
  startMoveAfterMs?: number;
}

/** What an application supplies to race its own transports. */
export interface RelayFallbackAdapter<Connection> {
  /** Where the race's lines are logged. */
  log: Pick<logLibrary.Logger, "debug" | "info">;
  /** The connection the race resolves with for a relay that opened. */
  fromRelay: (connection: MessageConnection) => Connection;
  /** Close a connection that opened after another path carried the exchange. */
  closeUnused: (connection: Connection) => void;
  /** Whether a failure of either path fails the run while the other could
   * still open: a WebRTC failure even after a path failure, or a relay's. */
  isFatal: (error: unknown) => boolean;
  /** Whether a relay's failure is the run's once both paths have failed, ahead
   * of any other relay's and of WebRTC's. */
  isRunFailure: (relayFailure: ConnectionError) => boolean;
  /** A relay's address as a logged line shows it. */
  displayUrl: (url: string) => string;
  /** The WebRTC failure the relays can still recover from, as logged. */
  describeWebRtcFailure: (error: unknown) => string;
  /** A relay's refusal as the line logged for it shows it. */
  displayRefusal: (refusal: ConnectionError) => string;
}

/**
 * Race the WebRTC path against the parked relays, and resolve with the first
 * to open, closing every other.
 *
 * This side sends its start on the first WebRTC path failure or on the
 * partner's start on any relay, which also abandons WebRTC. An inviter sends
 * it on one paired relay, the first the partner's start arrived on or else
 * the first paired in list order, and moves it to the next by that rule when
 * that relay fails. It also moves it, closing that relay first, while the
 * partner's start waits on another relay and that relay's pairing has ended or
 * has left this side's start unanswered for {@link RELAY_REDIAL_INTERVAL_MS}; a
 * pairing that ended with this side's start unanswered moves it to any other
 * paired relay. An acceptor sends it on every relay that is or becomes paired.
 *
 * @throws the WebRTC failure when it is not a path failure or the adapter
 *   takes it as fatal; a relay's failure the adapter takes as fatal; once both
 *   paths have failed, a relay's failure where the adapter takes it as the
 *   run's, the partner did not answer there or WebRTC was abandoned, and
 *   otherwise the WebRTC failure; a `closed` {@link ConnectionError} on the
 *   run's interrupt.
 */
export function raceWebRtcAgainstRelays<Connection>(
  race: RelayFallbackRace<Connection>,
  adapter: RelayFallbackAdapter<Connection>,
): Promise<RelayFallbackOutcome<Connection>> {
  return new FallbackRace(race, adapter).outcome;
}

class FallbackRace<Connection> {
  private readonly race: RelayFallbackRace<Connection>;
  private readonly adapter: RelayFallbackAdapter<Connection>;

  readonly outcome: Promise<RelayFallbackOutcome<Connection>>;

  private settled = false;
  private startSent = false;
  private pathFailed = false;
  private webRtcEnded = false;
  private webRtcError: unknown;
  private abandoned = false;
  private chosen: ParkedRelay | undefined;
  /** Runs while {@link chosen} is paired, from this side's start on that pairing. */
  private answerTimer: ReturnType<typeof setTimeout> | undefined;
  private answerOverdue = false;
  private readonly started = new Set<ParkedRelay>();
  private readonly dropped = new Set<ParkedRelay>();
  private readonly abandon = new AbortController();
  private readonly removeListeners: Array<() => void> = [];
  private resolve!: (outcome: RelayFallbackOutcome<Connection>) => void;
  private reject!: (error: unknown) => void;
  private readonly onAbort = (): void =>
    this.fail(
      new ConnectionError("the WebRTC rendezvous was cancelled", "closed"),
    );

  constructor(
    race: RelayFallbackRace<Connection>,
    adapter: RelayFallbackAdapter<Connection>,
  ) {
    this.race = race;
    this.adapter = adapter;

    this.outcome = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
    const { signal } = race;
    if (signal?.aborted) {
      this.onAbort();
      return;
    }
    signal?.addEventListener("abort", this.onAbort, { once: true });
    for (const relay of race.relays)
      this.removeListeners.push(
        relay.onChange(() => this.onRelayChange(relay)),
      );
    race
      .openWebRtc({
        signal:
          signal === undefined
            ? this.abandon.signal
            : AbortSignal.any([signal, this.abandon.signal]),
        onPathFailed: (failure) => this.onPathFailed(failure),
      })
      .then(
        (connection) => this.onWebRtcOpen(connection),
        (err: unknown) => this.onWebRtcFailed(err),
      );
    for (const relay of race.relays) this.onRelayChange(relay);
  }

  private onPathFailed(failure: WebRtcPathFailure): void {
    this.pathFailed = true;
    this.adapter.log.debug(`the WebRTC path reported a failure (${failure})`);
    this.sendStart();
  }

  private sendStart(): void {
    if (this.settled || this.startSent) return;
    this.startSent = true;
    this.adapter.log.info(
      this.abandoned
        ? "the exchange partner started the exchange on the WebSocket relay, " +
            "so this side starts it there and stops trying WebRTC"
        : "no WebRTC connection has opened yet, so this side also offers " +
            "the exchange on the WebSocket relay",
    );
    this.advance();
  }

  /** Send this side's start wherever its role sends it now. */
  private advance(): void {
    if (this.settled || !this.startSent) return;
    const live = this.race.relays.filter((relay) => this.isLive(relay));
    if (this.race.role === "acceptor") {
      for (const relay of live)
        if (relay.paired && !this.started.has(relay)) this.startOn(relay);
      return;
    }
    const chosen = this.chosen;
    if (chosen !== undefined && this.isLive(chosen)) {
      this.timeAnswer(chosen);
      if (chosen.partnerStarted || (chosen.paired && !this.answerOverdue))
        return;
      const others = live.filter((relay) => relay !== chosen);
      const next =
        others.find((relay) => relay.partnerStarted) ??
        (!chosen.paired && chosen.unanswered
          ? others.find((relay) => relay.paired)
          : undefined);
      if (next === undefined) return;
      // The chosen relay would send the start again on re-pairing: close it
      // first, so one live relay at a time holds the inviter's start.
      const ended = chosen.paired ? "was not answered" : "ended";
      this.dropped.add(chosen);
      chosen.close();
      this.adapter.log.debug(
        "the pairing on the WebSocket relay at " +
          `${this.adapter.displayUrl(chosen.url)} ${ended}, so this side ` +
          `starts on the one at ${this.adapter.displayUrl(next.url)}`,
      );
    }
    const pick =
      live.find((relay) => relay.partnerStarted) ??
      live.find((relay) => relay.paired);
    if (pick === undefined) return;
    this.chosen = pick;
    this.stopTimingAnswer();
    this.startOn(pick);
    this.timeAnswer(pick);
  }

  /** Time the partner's answer on the pairing `chosen` has now, if any. */
  private timeAnswer(chosen: ParkedRelay): void {
    if (!chosen.paired) {
      this.stopTimingAnswer();
      return;
    }
    this.answerTimer ??= setTimeout(() => {
      this.answerOverdue = true;
      this.advance();
    }, this.race.startMoveAfterMs ?? RELAY_REDIAL_INTERVAL_MS);
  }

  private stopTimingAnswer(): void {
    clearTimeout(this.answerTimer);
    this.answerTimer = undefined;
    this.answerOverdue = false;
  }

  /** Whether a relay can still carry the exchange: not failed, and not closed by this race. */
  private isLive(relay: ParkedRelay): boolean {
    return relay.failure === undefined && !this.dropped.has(relay);
  }

  private startOn(relay: ParkedRelay): void {
    this.started.add(relay);
    relay.start().then(
      (connection) =>
        this.onRelayOpen(relay, this.adapter.fromRelay(connection)),
      () => this.onRelayChange(relay),
    );
  }

  private onRelayChange(relay: ParkedRelay): void {
    if (this.settled || this.dropped.has(relay)) return;
    if (relay.partnerStarted && relay.failure === undefined) {
      this.abandonWebRtc();
      this.sendStart();
    }
    this.advance();
    if (relay.failure !== undefined) {
      this.adapter.log.debug(
        `the WebSocket relay at ${this.adapter.displayUrl(relay.url)} ended ` +
          "before the exchange started on it",
      );
      if (this.adapter.isFatal(relay.failure)) this.fail(relay.failure);
      else this.endIfExhausted();
    }
  }

  private abandonWebRtc(): void {
    if (this.abandoned || this.webRtcEnded) return;
    this.abandoned = true;
    this.abandon.abort();
  }

  private onRelayOpen(relay: ParkedRelay, connection: Connection): void {
    if (this.settled) {
      this.adapter.closeUnused(connection);
      return;
    }
    this.abandonWebRtc();
    this.finish({
      connection,
      path: { kind: "websocket-relay", url: relay.url },
    });
  }

  private onWebRtcOpen(connection: Connection): void {
    this.webRtcEnded = true;
    if (this.settled) {
      this.adapter.closeUnused(connection);
      return;
    }
    this.finish({ connection, path: { kind: "webrtc" } });
  }

  private onWebRtcFailed(err: unknown): void {
    this.webRtcEnded = true;
    if (this.settled) return;
    if (this.abandoned) {
      this.endIfExhausted();
      return;
    }
    if (
      !this.pathFailed ||
      this.adapter.isFatal(err) ||
      this.race.signal?.aborted === true
    ) {
      this.fail(err);
      return;
    }
    this.webRtcError = err;
    this.adapter.log.debug(
      `${this.adapter.describeWebRtcFailure(err)}; the exchange can still ` +
        "start on the WebSocket relay",
    );
    this.sendStart();
    this.endIfExhausted();
  }

  /**
   * Fail once neither path can open: WebRTC has ended and every relay has
   * failed. The run fails with a relay's failure the adapter takes as the
   * run's, or else with one of a partner that did not answer there, or else
   * with the WebRTC failure, or, where WebRTC was abandoned, with the first
   * relay this side started on. The others are logged.
   */
  private endIfExhausted(): void {
    if (this.settled || !this.webRtcEnded) return;
    if (this.race.relays.some((relay) => this.isLive(relay))) return;
    const refusals = this.race.relays.flatMap((relay) =>
      relay.failure === undefined ? [] : [relay.failure],
    );
    const relayFailure =
      [...this.started].find((relay) => relay.failure !== undefined)?.failure ??
      refusals[0];
    const primary =
      refusals.find(this.adapter.isRunFailure) ??
      refusals.find(partnerDidNotAnswerAtRelay) ??
      (this.abandoned ? relayFailure : (this.webRtcError ?? relayFailure));
    if (this.webRtcError !== undefined && this.webRtcError !== primary)
      this.adapter.log.info(
        this.adapter.describeWebRtcFailure(this.webRtcError),
      );
    for (const refusal of refusals)
      if (refusal !== primary)
        this.adapter.log.info(this.adapter.displayRefusal(refusal));
    this.fail(primary);
  }

  private finish(outcome: RelayFallbackOutcome<Connection>): void {
    this.end();
    this.adapter.log.info(
      outcome.path.kind === "webrtc"
        ? "the exchange runs over the WebRTC connection"
        : "the exchange runs over the WebSocket relay at " +
            this.adapter.displayUrl(outcome.path.url),
    );
    this.resolve(outcome);
  }

  private fail(error: unknown): void {
    if (this.settled) return;
    this.end();
    this.reject(error);
  }

  private end(): void {
    this.settled = true;
    this.stopTimingAnswer();
    this.race.signal?.removeEventListener("abort", this.onAbort);
    for (const remove of this.removeListeners.splice(0)) remove();
    for (const relay of this.race.relays) relay.close();
    if (!this.webRtcEnded) this.abandon.abort();
  }
}

/** Whether `error` ended a wait at a WebSocket relay that paired this side with
 * a partner that did not answer this side's start. */
export function partnerDidNotAnswerAtRelay(error: unknown): boolean {
  const cause = failureCauseOf(error);
  return (
    cause?.kind === "relay-connection-failed" &&
    cause.failure === "partner-not-started"
  );
}
