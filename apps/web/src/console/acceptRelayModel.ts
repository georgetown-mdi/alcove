import { TURN_PROVIDER_NAMES } from "@alcove/connection-settings/turnProviders";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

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
  "run connects directly to your partner's computer. If a network blocks " +
  "that connection, the exchange can connect only through a relay your " +
  "partner's computer uses.";

/** The kinds of relay a relay locator names that the Allowed relays list
 * can leave out, in the order the accept notice names them. */
export function allowedRelaysCoveredKinds(
  relay: { turn?: ReadonlyArray<string>; websocket?: string } | undefined,
): ReadonlyArray<"turn" | "websocket"> {
  return [
    ...((relay?.turn?.length ?? 0) > 0 ? (["turn"] as const) : []),
    ...(relay?.websocket !== undefined ? (["websocket"] as const) : []),
  ];
}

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

/** What the run does with the invitation's relay alone, after "The ". */
function invitationRelayClause(
  relay: InvitationRelay,
  intoKeptFile: boolean,
): string {
  return relay === undefined
    ? DIRECT_CONNECTION
    : "run uses the relay your partner named, shown with the terms above" +
        allowedRelaysExceptionClause(relay, intoKeptFile);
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
 * where there is one. Where that CLI states no `runRelays`, the line says what
 * the run does either way.
 */
export function acceptRelayLine(
  relay: InvitationRelay,
  keptConfiguration: ReviewedKeptConfiguration | undefined,
): KeptReviewLine {
  if (keptConfiguration === undefined)
    return [`The ${invitationRelayClause(relay, false)}`];
  const { runRelays, allowedRelays } = keptConfiguration;
  if (runRelays === undefined)
    return [
      "If your alcove.yaml names a relay of its own, the run can use that " +
        `one. Otherwise, the ${invitationRelayClause(relay, true)}`,
    ];
  if (runRelays.length === 0)
    return [
      `The ${DIRECT_CONNECTION}` +
        (allowedRelays === undefined
          ? ""
          : " If you expected this run to use a relay, check the allowed " +
            "relays in your alcove.yaml."),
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
    ...(turn?.namedBy === "invitation"
      ? []
      : [" Your partner's computer may still use another relay."]),
  ];
}
