import { ConnectionError } from "@alcove/errors/errors";

import { raceWebRtcAgainstRelays } from "../../connection/relayFallback.ts";

import type {
  ParkedRelay,
  RelayFallbackAdapter,
  RelayFallbackOutcome,
} from "../../connection/relayFallback.ts";
import type { RendezvousRole } from "@alcove/relay-protocol/rendezvousRoles";

/**
 * Two parties whose WebRTC paths fail a set time apart, racing over two real
 * WebSocket relays: at the first, a connection its device has left holds the
 * acceptor's place, and the live acceptor can be met only at the second. Each
 * application's suite drives its own relay client and adapter through it.
 */

/** The waits every party in {@link raceOffsetStarts} runs with. */
export interface OffsetStartWaits {
  startTimeoutMs: number;
  redialIntervalMs: number;
  pairingTimeoutMs: number;
}

/** One side of {@link raceOffsetStarts}. */
export interface OffsetStartParty<Connection> {
  /** Park this side at the relay at `url`, its sockets built by `createSocket`. */
  park: (
    url: string,
    role: RendezvousRole,
    createSocket: () => WebSocket,
    waits: OffsetStartWaits,
  ) => Promise<ParkedRelay>;
  adapter: RelayFallbackAdapter<Connection>;
}

/** What {@link raceOffsetStarts} runs. */
export interface OffsetStarts<Inviter, Acceptor> {
  inviter: OffsetStartParty<Inviter>;
  acceptor: OffsetStartParty<Acceptor>;
  /** The relay a left connection holds, listed first, and the live one. */
  relays: { left: string; live: string };
  /** How long after the inviter's WebRTC path the acceptor's fails; negative
   * for before. */
  acceptorAfterMs: number;
  waits: OffsetStartWaits;
  /** How long a frame takes between a party and a relay. */
  legMs: number;
}

/** A `WebSocket` whose messages and closes take `legMs` in each direction. */
class DelayedWebSocket extends WebSocket {
  private readonly delayed = new Map<unknown, (event: Event) => void>();
  private readonly legMs: number;

  constructor(url: string, legMs: number) {
    super(url);
    this.legMs = legMs;
  }

  override send(data: Parameters<WebSocket["send"]>[0]): void {
    setTimeout(() => super.send(data), this.legMs);
  }

  override close(code?: number, reason?: string): void {
    setTimeout(() => super.close(code, reason), this.legMs);
  }

  override addEventListener(
    type: string,
    listener: unknown,
    options?: boolean | AddEventListenerOptions,
  ): void {
    const call = listener as (event: Event) => void;
    if (type !== "message" && type !== "close") {
      super.addEventListener(type, call, options);
      return;
    }
    const late = (event: Event): void => {
      setTimeout(() => {
        if (this.delayed.get(listener) === late) call(event);
      }, this.legMs);
    };
    this.delayed.set(listener, late);
    super.addEventListener(type, late, options);
  }

  override removeEventListener(type: string, listener: unknown): void {
    const late = this.delayed.get(listener);
    this.delayed.delete(listener);
    super.removeEventListener(
      type,
      late ?? (listener as (event: Event) => void),
    );
  }
}

function whenPaired(relay: ParkedRelay): Promise<void> {
  return new Promise((resolve) => {
    const check = (): void => {
      if (!relay.paired) return;
      remove();
      resolve();
    };
    const remove = relay.onChange(check);
    check();
  });
}

/**
 * Pair both parties, fail their WebRTC paths `acceptorAfterMs` apart, and
 * resolve with how each side's race ended.
 */
export async function raceOffsetStarts<Inviter, Acceptor>({
  inviter,
  acceptor,
  relays,
  acceptorAfterMs,
  waits,
  legMs,
}: OffsetStarts<Inviter, Acceptor>): Promise<
  [
    PromiseSettledResult<RelayFallbackOutcome<Inviter>>,
    PromiseSettledResult<RelayFallbackOutcome<Acceptor>>,
  ]
> {
  const socketTo = (url: string) => () => new DelayedWebSocket(url, legMs);
  const left = await acceptor.park(
    relays.left,
    "acceptor",
    socketTo(relays.left),
    { ...waits, redialIntervalMs: 600_000, pairingTimeoutMs: 600_000 },
  );
  const parkBoth = async <Connection>(
    party: OffsetStartParty<Connection>,
    role: RendezvousRole,
  ) =>
    Promise.all(
      [relays.left, relays.live].map((url) =>
        party.park(url, role, socketTo(url), waits),
      ),
    );
  const inviterRelays = await parkBoth(inviter, "inviter");
  await whenPaired(inviterRelays[0]);
  const acceptorRelays = await parkBoth(acceptor, "acceptor");
  await Promise.all(
    [inviterRelays[1], acceptorRelays[1]].map((relay) => whenPaired(relay)),
  );
  const race = <Connection>(
    role: RendezvousRole,
    parked: Array<ParkedRelay>,
    adapter: RelayFallbackAdapter<Connection>,
    failsAfterMs: number,
  ) =>
    raceWebRtcAgainstRelays(
      {
        role,
        relays: parked,
        startMoveAfterMs: waits.redialIntervalMs,
        openWebRtc: async ({ onPathFailed }) => {
          await new Promise((resolve) => setTimeout(resolve, failsAfterMs));
          onPathFailed("channel-not-opened");
          throw new ConnectionError("no WebRTC path", "transport");
        },
      },
      adapter,
    );
  const ended = await Promise.allSettled([
    race(
      "inviter",
      inviterRelays,
      inviter.adapter,
      Math.max(0, -acceptorAfterMs),
    ),
    race(
      "acceptor",
      acceptorRelays,
      acceptor.adapter,
      Math.max(0, acceptorAfterMs),
    ),
  ]);
  left.close();
  return ended;
}
