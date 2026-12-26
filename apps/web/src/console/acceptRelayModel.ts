import { TURN_PROVIDER_NAMES } from "@alcove/connection-settings/turnProviders";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { allowedRelaysCoveredKinds } from "@exchange/acceptorScreenModel";

import type {
  ReviewedKeptConfiguration,
  ReviewedRunRelay,
} from "@alcove/cli-contract";
import type { AcceptedSignalingServer } from "./signalingServerModel";
import type { KeptReviewLine } from "@exchange/keptConfigurationReviewModel";

/**
 * What a console WebRTC accept says of the relay its run uses. Over a kept
 * `alcove.yaml` the CLI's review of the invitation states the relays
 * (`runRelays`), and this words them.
 */

type InvitationRelay = AcceptedSignalingServer["signalingServer"]["relay"];

const DIRECT_CONNECTION =
  "The run connects directly to your partner's computer, so a network that " +
  "blocks direct connections on either side stops the exchange from " +
  "connecting.";

/** The end of the sentence stating the run uses the partner's relay: the
 * kinds of relay in it the Allowed relays list, the page's or a kept
 * `alcove.yaml`'s own, can leave out, where it names any. */
function allowedRelaysExceptionClause(
  relay: NonNullable<InvitationRelay>,
  intoKeptFile: boolean,
): string {
  const kinds = allowedRelaysCoveredKinds(relay).map((kind) =>
    kind === "turn" ? "its TURN servers" : "its WebSocket relay",
  );
  return kinds.length === 0
    ? "."
    : `, unless the ${intoKeptFile ? "allowed relays in your alcove.yaml" : "Allowed relays below"} leave out ${kinds.join(" or ")}.`;
}

/** A provider the CLI names, as the page writes it. */
function providerName(provider: string): string {
  return Object.hasOwn(TURN_PROVIDER_NAMES, provider)
    ? TURN_PROVIDER_NAMES[provider as keyof typeof TURN_PROVIDER_NAMES]
    : sanitizeForDisplay(provider);
}

/** The sentence naming the TURN server the run uses. */
function turnLine(
  relay: ReviewedRunRelay,
  partnerNamesTurn: boolean,
): KeptReviewLine {
  if (relay.kind === "turnProvider")
    return [
      `The run uses ${providerName(relay.provider)}'s TURN service, as your alcove.yaml sets` +
        (partnerNamesTurn ? ", not your partner's TURN server." : "."),
    ];
  return [
    relay.namedBy === "invitation"
      ? "The run uses the TURN server your partner named, "
      : "The run uses the TURN server in your alcove.yaml, ",
    { code: sanitizeForDisplay(relay.url) },
    relay.namedBy === "configuration" && partnerNamesTurn
      ? ", not your partner's."
      : ".",
  ];
}

/** The WebSocket relays the run moves to where no other path opens. */
function webSocketLine(
  relays: ReadonlyArray<Exclude<ReviewedRunRelay, { kind: "turnProvider" }>>,
  overTurn: boolean,
): KeptReviewLine {
  return [
    overTurn
      ? " If that does not connect, it uses "
      : "The run connects directly to your partner's computer. If that does " +
        "not connect, it uses ",
    ...relays.flatMap(({ namedBy, url }, index) => [
      index === 0 ? "the WebSocket relay " : ", or the one ",
      namedBy === "invitation"
        ? "your partner named, "
        : "in your alcove.yaml, ",
      { code: sanitizeForDisplay(url) },
    ]),
    ".",
  ];
}

/**
 * The relay a console accept's run uses. `relay` is the invitation's, and
 * `keptConfiguration` the CLI's review of the `alcove.yaml` it is taken into,
 * where there is one. A CLI that states no `runRelays` leaves the page with
 * the invitation's relay alone.
 */
export function acceptRelayLine(
  relay: InvitationRelay,
  keptConfiguration: ReviewedKeptConfiguration | undefined,
): KeptReviewLine {
  const runRelays = keptConfiguration?.runRelays;
  if (runRelays === undefined)
    return [
      relay === undefined
        ? DIRECT_CONNECTION
        : "The run uses the relay your partner named, shown with the terms above" +
          allowedRelaysExceptionClause(relay, keptConfiguration !== undefined),
    ];
  if (runRelays.length === 0)
    return [
      (keptConfiguration?.relayAllowances ?? []).length > 0
        ? "The allowed relays in your alcove.yaml leave out every relay named " +
          `for this exchange. ${DIRECT_CONNECTION}`
        : DIRECT_CONNECTION,
    ];
  const turn = runRelays.find((used) => used.kind !== "websocket");
  const webSocket = runRelays.flatMap((used) =>
    used.kind === "websocket" ? [used] : [],
  );
  return [
    ...(turn === undefined
      ? []
      : turnLine(turn, (relay?.turn ?? []).length > 0)),
    ...(webSocket.length > 0
      ? webSocketLine(webSocket, turn !== undefined)
      : []),
    ...(turn !== undefined && turn.namedBy !== "invitation"
      ? [" Your partner's computer may still use another relay."]
      : []),
  ];
}
