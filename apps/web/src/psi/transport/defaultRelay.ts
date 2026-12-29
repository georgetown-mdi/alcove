/**
 * The default relay a build names (`VITE_DEFAULT_RELAY_TURN_URL`,
 * `VITE_DEFAULT_RELAY_REGISTRAR_URL` and, optionally,
 * `VITE_DEFAULT_RELAY_WEBSOCKET_URL` and `VITE_DEFAULT_RELAY_STUN_URL`), in
 * use where the build turns it on (`VITE_DEFAULT_RELAY_MODE=on`) or the
 * exchange's switch does (./defaultRelaySwitch.ts). In use, an invitation
 * names it, its registrar, its WebSocket relay and its STUN url, and every
 * browser run whose allowed relays keep its TURN url lists its STUN url, and
 * its TURN url and its WebSocket relay
 * url beside any relay the invitation or the exchange's own relay names,
 * the last two once the run has enrolled its relay key at the relay's
 * registrar without a token (`enrollRelayKeyWithinWait` in @alcove/relay), right
 * before it connects. The key and the exchange id it is enrolled under both
 * derive from the run's current shared secret. Switched off, a run lists each
 * of the three urls only where the invitation it accepted, or the exchange's
 * own relay, names that url, and enrolls only where one of them names the
 * TURN url.
 */

import {
  MAX_RELAY_LOCATOR_URLS,
  turnUrlIsAllowed,
  webSocketRelayUrlIsAllowed,
} from "@alcove/connection-settings/connection";
import { enrollRelayKeyWithinWait } from "@alcove/relay/relayRegistrarClient";
import { getLogger } from "@alcove/untrusted-text/logger";

import { defaultRelayBuild } from "@utils/clientConfig";

import {
  defaultRelayNotEnrolledNotice,
  defaultRelayPreviousNotEnrolledNotice,
  defaultRelayRefusal,
} from "./defaultRelayRefusal";

import type {
  DefaultRelayBuild,
  DefaultRelaySetting,
} from "@utils/clientConfig";
import type { DefaultRelayRefusal } from "./defaultRelayRefusal";
import type { RelayLocator } from "./rendezvous";
import type { RelayUrls } from "./ownRelaySetting";

const log = getLogger("defaultRelay");

/**
 * The default relay an exchange uses: the build's where the build turns it
 * on, or offers it switched off and the exchange's switch, `switchedOn`, is
 * on; none otherwise.
 */
export function defaultRelayInUse(
  build: () => DefaultRelayBuild = defaultRelayBuild,
  switchedOn: () => boolean = () => false,
): DefaultRelaySetting | undefined {
  const offer = build();
  if (offer.kind === "none") return undefined;
  return offer.kind === "on" || switchedOn() ? offer.relay : undefined;
}

/**
 * The default relay the build names, whether or not an exchange uses it:
 * none where the build names none.
 */
export function defaultRelayOffered(
  build: () => DefaultRelayBuild = defaultRelayBuild,
): DefaultRelaySetting | undefined {
  const offer = build();
  return offer.kind === "none" ? undefined : offer.relay;
}

/**
 * The STUN url a run and an invitation both leave out: the offered default
 * relay's, where `allowedRelays` leave out its TURN url, whichever relay
 * names it and whether or not the exchange uses that relay. None otherwise.
 */
export function stunUrlLeftOut(
  offered: DefaultRelaySetting | undefined,
  allowedRelays: ReadonlyArray<string> | undefined,
): string | undefined {
  return offered?.stunUrl !== undefined &&
    !turnUrlIsAllowed(offered.turnUrl, allowedRelays)
    ? offered.stunUrl
    : undefined;
}

// The part of `defaultRelay` that `relay`, an invitation's or the exchange's
// own, names, service by service: none where it does not name the TURN url,
// since the TURN url is what a run enrolls for, and the WebSocket relay url
// and the STUN url each only where it names that url too.
function defaultRelayNamedBy(
  relay: RelayUrls | undefined,
  defaultRelay: DefaultRelaySetting,
): DefaultRelaySetting | undefined {
  if (!(relay?.turn ?? []).includes(defaultRelay.turnUrl)) return undefined;
  const { websocketUrl, stunUrl, ...turnAndRegistrar } = defaultRelay;
  return {
    ...turnAndRegistrar,
    ...(websocketUrl !== undefined &&
      relay?.websocket === websocketUrl && { websocketUrl }),
    ...(stunUrl !== undefined &&
      (relay?.stun ?? []).includes(stunUrl) && { stunUrl }),
  };
}

/**
 * The default relay a run uses. `in-use`: {@link defaultRelayInUse} names
 * it. `invited`: the build offers it switched off, the exchange has not
 * turned it on, and the invitation the run accepted names its TURN url, so
 * the run uses that url as one in use; `relay` names the WebSocket relay url
 * and the STUN url each only where the invitation names that url too.
 * `own`: as `invited`, but where the invitation does not name its TURN url
 * and the exchange's own relay does; `relay` names the WebSocket relay url
 * and the STUN url each only where that relay names that url too. `off`:
 * the build offers it switched off
 * and the run does not use its TURN url, including where the invitation or
 * the own relay names only its WebSocket relay url, which the run lists as
 * it lists any other WebSocket relay; `relay` is the one left out. `none`:
 * the build names none.
 */
export type DefaultRelayForRun =
  | { kind: "in-use" | "invited" | "own" | "off"; relay: DefaultRelaySetting }
  | { kind: "none" };

/** The {@link DefaultRelayForRun} of a run whose accepted invitation names
 * `invitationRelay`, which an inviter's own run passes as `undefined`, and
 * whose exchange's own relay is `ownRelay`. */
export function defaultRelayForRun(
  invitationRelay: RelayUrls | undefined,
  build: () => DefaultRelayBuild = defaultRelayBuild,
  switchedOn: () => boolean = () => false,
  ownRelay?: RelayUrls,
): DefaultRelayForRun {
  const offer = build();
  if (offer.kind === "none") return { kind: "none" };
  const inUse = defaultRelayInUse(() => offer, switchedOn);
  if (inUse !== undefined) return { kind: "in-use", relay: inUse };
  const invited = defaultRelayNamedBy(invitationRelay, offer.relay);
  if (invited !== undefined) return { kind: "invited", relay: invited };
  const own = defaultRelayNamedBy(ownRelay, offer.relay);
  return own !== undefined
    ? { kind: "own", relay: own }
    : { kind: "off", relay: offer.relay };
}

/**
 * How long a dial waits for its enrollment at the default relay's registrar
 * before it connects without the relay. An arbitrary working value, raised on
 * request: a registrar that is up answers with one HTTPS request, a few
 * network round trips, which fits well inside it even on a slow link, and a
 * registrar that is down or slow costs a dial no more than this.
 */
export const DEFAULT_RELAY_DIAL_WAIT_MS = 3_000;

/** What the default relay's enrollment reads from its surroundings, and where
 * it reports a failure: injectable for tests. */
export interface DefaultRelayDependencies {
  /** The default relay in use; {@link defaultRelayInUse} when unset. */
  setting?: () => DefaultRelaySetting | undefined;
  /** The bounded enrollment; @alcove/relay's {@link enrollRelayKeyWithinWait}. */
  enroll?: typeof enrollRelayKeyWithinWait;
  /** Cancels the enrollment and the wait for it. */
  signal?: AbortSignal;
  /** How long a dial waits; {@link DEFAULT_RELAY_DIAL_WAIT_MS} when unset. */
  dialWaitMs?: number;
  /** Receives {@link defaultRelayNotEnrolledNotice} when the enrollment
   * fails, and {@link defaultRelayPreviousNotEnrolledNotice} when only
   * the enrollment under `previousSharedSecret` does. */
  onRunNotice?: (message: string) => void;
  /** Receives what the enrollment under the current secret came to, once it
   * ends: the refusal where it failed, `undefined` where it confirmed.
   * Nothing where it was cancelled. */
  onDefaultRelayEnrollment?: (refusal: DefaultRelayRefusal | undefined) => void;
  /** A managed acceptor's previous secret, which the run also waits for its
   * partner under: where the run uses the default relay's WebSocket relay
   * url, the key and exchange id it derives are enrolled too, at the same
   * time. */
  previousSharedSecret?: string;
}

/**
 * The relay an invitation names: `ownRelay`, followed by the TURN url of
 * `defaultRelay`, the one in use ({@link defaultRelayInUse}), when it is set
 * and `allowedRelays` keeps it, once, and only where the locator has room for
 * it under {@link MAX_RELAY_LOCATOR_URLS}. Where `ownRelay` names no WebSocket
 * relay, the result names the default relay's when it names one and
 * `allowedRelays` keeps it. Where the result names either default url, it
 * also names the default relay's registrar, where a command-line party enrolls
 * without a token. Where it names the default TURN url, it also names the
 * default relay's STUN url, when the build names one, after the own relay's,
 * once, and only where the STUN list has room for it. Where `allowedRelays`
 * leaves the TURN url of `offeredRelay`, the relay the build names whether
 * or not one is in use ({@link stunUrlLeftOut}), out, the result also leaves
 * out its STUN url, whichever relay names it and with none in use too. A new
 * invitation and a managed re-invite both name it this way; with none in
 * use, the result is `ownRelay` less that STUN url.
 */
export function invitationRelayWithDefault(
  ownRelay: RelayUrls | undefined,
  defaultRelay: DefaultRelaySetting | undefined,
  allowedRelays: ReadonlyArray<string> | undefined,
  offeredRelay: DefaultRelaySetting | undefined = defaultRelay,
): RelayUrls | undefined {
  const stunLeftOut = stunUrlLeftOut(offeredRelay, allowedRelays);
  if (defaultRelay === undefined) return withoutStunUrl(ownRelay, stunLeftOut);
  const relay = withDefaultWebSocketRelay(
    ownRelay,
    defaultRelay,
    allowedRelays,
  );
  const registrar = { registrar: defaultRelay.registrarUrl };
  const withoutTurn =
    defaultRelay.websocketUrl !== undefined &&
    relay?.websocket === defaultRelay.websocketUrl
      ? { ...relay, ...registrar }
      : relay;
  if (!turnUrlIsAllowed(defaultRelay.turnUrl, allowedRelays))
    return withoutStunUrl(withoutTurn, stunLeftOut);
  const turn = relay?.turn ?? [];
  if (turn.includes(defaultRelay.turnUrl))
    return withDefaultStun({ ...relay, ...registrar }, defaultRelay);
  if (turn.length >= MAX_RELAY_LOCATOR_URLS) return withoutTurn;
  return withDefaultStun(
    { ...relay, turn: [...turn, defaultRelay.turnUrl], ...registrar },
    defaultRelay,
  );
}

// `relay` less `stunUrl`, with no `stun` key where that leaves the list
// empty.
function withoutStunUrl(
  relay: RelayUrls | undefined,
  stunUrl: string | undefined,
): RelayUrls | undefined {
  if (relay?.stun === undefined || stunUrl === undefined) return relay;
  if (!relay.stun.includes(stunUrl)) return relay;
  const { stun, ...rest } = relay;
  const kept = stun.filter((url) => url !== stunUrl);
  return kept.length > 0 ? { ...rest, stun: kept } : rest;
}

// `relay` naming the default relay's STUN url after its own, where the build
// names one and the STUN list has room for it.
function withDefaultStun(
  relay: RelayUrls,
  defaultRelay: DefaultRelaySetting,
): RelayUrls {
  const { stunUrl } = defaultRelay;
  const stun = relay.stun ?? [];
  if (
    stunUrl === undefined ||
    stun.includes(stunUrl) ||
    stun.length >= MAX_RELAY_LOCATOR_URLS
  )
    return relay;
  return { ...relay, stun: [...stun, stunUrl] };
}

// `relay` naming the default WebSocket relay where it names none of its own,
// the build names one and `allowedRelays` keeps it.
function withDefaultWebSocketRelay(
  relay: RelayUrls | undefined,
  defaultRelay: DefaultRelaySetting,
  allowedRelays: ReadonlyArray<string> | undefined,
): RelayUrls | undefined {
  const websocket = defaultRelay.websocketUrl;
  if (
    relay?.websocket !== undefined ||
    websocket === undefined ||
    !webSocketRelayUrlIsAllowed(websocket, allowedRelays)
  )
    return relay;
  return { ...relay, websocket };
}

// The STUN urls a run lists: `stun` once each, the default relay's `stunUrl`
// last where the allowed relays keep its TURN url.
function runStunUrls(
  stun: ReadonlyArray<string>,
  stunUrl: string | undefined,
  turnKept: boolean,
): Array<string> {
  if (!turnKept || stunUrl === undefined) return [...new Set(stun)];
  return [...new Set(stun)].filter((url) => url !== stunUrl).concat(stunUrl);
}

/** What {@link relayWithDefaultForRun} lists once the default relay is added. */
export interface RelayWithDefault {
  /** The relay the run's peer connection gathers against; none when absent. */
  relay?: RelayLocator;
  /** The default relay's WebSocket relay url, where the build names one, the
   * allowed relays keep it and the run's enrollment there confirmed. */
  defaultWebSocketRelay?: string;
  /** The same url, where the run's enrollment there under its previous
   * secret confirmed. */
  defaultWebSocketRelayUnderPrevious?: string;
}

/**
 * The relay a browser run dials with: `relay`, the exchange's own and the
 * invitation's (`relayForRun`), then the build's default relay once one
 * attempt to enroll the run's key at its registrar confirms, within
 * {@link DEFAULT_RELAY_DIAL_WAIT_MS}: its TURN url, and its WebSocket relay
 * url as `defaultWebSocketRelay`, each where the run uses it and
 * `allowedRelays` keeps it. A same-key repeat confirms. Otherwise the
 * default relay's TURN url is left out, even where the invitation names it,
 * and the run dials with the rest. A refused, unreachable or unanswered
 * enrollment shows {@link defaultRelayNotEnrolledNotice}, stating why and
 * the wait the registrar asked for, through `onRunNotice`, once, before this
 * returns; a cancelled one shows nothing. The default relay's STUN url, where
 * the build names one, follows the run's other STUN urls, once, wherever
 * `allowedRelays` keeps its TURN url, whatever the enrollment came to, since
 * a STUN request takes no key. Leaving the STUN url out where `allowedRelays`
 * leaves the TURN url out is `relayPlanForRun`'s, on `relay`.
 * A default relay neither of whose urls the run uses and `allowedRelays`
 * keeps is not enrolled at (docs/spec/RELAY_CREDENTIALS.md, "Enrolling at a default
 * relay"); unset keeps both.
 *
 * With `previousSharedSecret`, where the run uses the WebSocket relay url,
 * that secret's key and exchange id are enrolled in a second request sent at
 * the same time, each request's failure detail repeating neither request's
 * key or id, and its failure beside a confirmed current enrollment shows
 * {@link defaultRelayPreviousNotEnrolledNotice}. Its confirmation lists
 * the WebSocket relay url under that secret; the TURN url is listed by the
 * current secret's enrollment alone, since the run's relay credential is
 * minted from that secret.
 */
export async function relayWithDefaultForRun(
  sharedSecret: string,
  relay: RelayLocator | undefined,
  allowedRelays: ReadonlyArray<string> | undefined,
  dependencies: DefaultRelayDependencies = {},
): Promise<RelayWithDefault> {
  const unchanged = relay !== undefined ? { relay } : {};
  const setting = (dependencies.setting ?? defaultRelayInUse)();
  if (setting === undefined) return unchanged;
  const { turnUrl, websocketUrl } = setting;
  const turnKept = turnUrlIsAllowed(turnUrl, allowedRelays);
  const websocketKept =
    websocketUrl !== undefined &&
    webSocketRelayUrlIsAllowed(websocketUrl, allowedRelays);
  if (!turnKept && !websocketKept) return unchanged;
  const enroll = dependencies.enroll ?? enrollRelayKeyWithinWait;
  const enrollUnder = (secret: string, otherSecrets: ReadonlyArray<string>) =>
    enroll(
      {
        registrarUrl: setting.registrarUrl,
        sharedSecret: secret,
        otherSecrets,
      },
      {
        waitMs: dependencies.dialWaitMs ?? DEFAULT_RELAY_DIAL_WAIT_MS,
        ...(dependencies.signal !== undefined && {
          signal: dependencies.signal,
        }),
      },
    );
  const previousSecret = websocketKept
    ? dependencies.previousSharedSecret
    : undefined;
  const [enrollment, previousEnrollment] = await Promise.all([
    enrollUnder(
      sharedSecret,
      previousSecret === undefined ? [] : [previousSecret],
    ),
    previousSecret === undefined
      ? undefined
      : enrollUnder(previousSecret, [sharedSecret]),
  ]);
  if (enrollment.kind === "failed") {
    log.warn(
      `the default relay's registrar did not enroll this exchange ` +
        `(${enrollment.detail}), so this run connects without it`,
    );
    const refusal = defaultRelayRefusal(enrollment);
    dependencies.onRunNotice?.(defaultRelayNotEnrolledNotice(refusal));
    dependencies.onDefaultRelayEnrollment?.(refusal);
  } else if (enrollment.kind === "enrolled")
    dependencies.onDefaultRelayEnrollment?.(undefined);
  if (previousEnrollment?.kind === "failed" && enrollment.kind === "enrolled") {
    log.warn(
      `the default relay's registrar did not enroll this exchange under ` +
        `the previous secret (${previousEnrollment.detail})`,
    );
    dependencies.onRunNotice?.(
      defaultRelayPreviousNotEnrolledNotice(
        defaultRelayRefusal(previousEnrollment),
      ),
    );
  }
  const enrolled = enrollment.kind === "enrolled";
  const others = (relay?.turn ?? []).filter((url) => url !== turnUrl);
  const turn = enrolled && turnKept ? [...others, turnUrl] : others;
  const stun = runStunUrls(relay?.stun ?? [], setting.stunUrl, turnKept);
  return {
    ...(turn.length + stun.length > 0 && { relay: { turn, stun } }),
    ...(enrolled &&
      websocketKept && {
        defaultWebSocketRelay: websocketUrl,
      }),
    ...(previousEnrollment?.kind === "enrolled" &&
      websocketKept && {
        defaultWebSocketRelayUnderPrevious: websocketUrl,
      }),
  };
}
