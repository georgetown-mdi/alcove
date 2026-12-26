import { TURN_PROVIDER_NAMES } from "@alcove/connection-settings/turnProviders";
import { providerTurnEntryToMint } from "@alcove/core/turnProvider";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import { selectRunRelay } from "@alcove/core/relayCredential";

import { allowedRelaysCoveredKinds } from "@exchange/acceptorScreenModel";

import type { AcceptedSignalingServer } from "./signalingServerModel";
import type { KeptReviewLine } from "@exchange/keptConfigurationReviewModel";
import type { ReviewedKeptConfiguration } from "@alcove/cli-contract";
import type { RunRelayConnection } from "@alcove/core/relayCredential";
import type { WorkingFolderSettingsAnswer } from "@psi/jobClient/workingFolderSettingsClient";

/**
 * What a console WebRTC accept says of the relay its run uses. Over a kept
 * `alcove.yaml` that names relays of its own, as `alcove config show` lists
 * them, the run's relay is chosen by core's own rule
 * (docs/spec/RELAY_CREDENTIALS.md, "The invitation's relay locator").
 */

type InvitationRelay = AcceptedSignalingServer["signalingServer"]["relay"];
type OwnRelays = Pick<RunRelayConnection, "turn" | "websocketRelay">;

const DIRECT_CONNECTION =
  "run connects directly to your partner's computer, so a network that " +
  "blocks direct connections on either side stops the exchange from " +
  "connecting.";

const TURN_SETTING = /^connection\.turn\[\d+\]\.(url|provider)$/;

function isTurnProvider(
  value: string,
): value is keyof typeof TURN_PROVIDER_NAMES {
  return Object.hasOwn(TURN_PROVIDER_NAMES, value);
}

/** The relays the kept file names itself, or undefined where it names none. */
function ownRelaysOf(
  settings: Extract<WorkingFolderSettingsAnswer, { kind: "shown" }>["settings"],
): OwnRelays | undefined {
  const turn: NonNullable<OwnRelays["turn"]> = [];
  let websocketRelay: string | undefined;
  for (const { key, value } of settings) {
    if (typeof value !== "string") continue;
    if (key === "connection.websocket_relay") websocketRelay = value;
    const kind = TURN_SETTING.exec(key)?.[1];
    if (kind === "url") turn.push({ url: value });
    if (kind === "provider" && isTurnProvider(value))
      turn.push({ provider: value, keyId: "", apiToken: "" });
  }
  if (turn.length === 0 && websocketRelay === undefined) return undefined;
  return {
    ...(turn.length > 0 && { turn }),
    ...(websocketRelay !== undefined && { websocketRelay }),
  };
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

/** The TURN server the run uses, or undefined where it uses none. */
function turnLine(
  connection: RunRelayConnection,
  turn: ReturnType<typeof selectRunRelay>["turn"],
): KeptReviewLine | undefined {
  const partners = connection.invitationRelay?.turn ?? [];
  const provider = providerTurnEntryToMint(connection);
  if (provider !== undefined)
    return [
      `The run uses ${TURN_PROVIDER_NAMES[provider.provider]}'s TURN service, as your alcove.yaml sets` +
        (partners.length > 0
          ? ", rather than your partner's TURN server."
          : "."),
    ];
  const server = turn?.at(0);
  if (server === undefined) return undefined;
  if (server.source === "invitation")
    return [
      "The run uses the TURN server your partner named, ",
      { code: sanitizeForDisplay(server.url) },
      ".",
    ];
  return [
    "The run uses the TURN server in your alcove.yaml, ",
    { code: sanitizeForDisplay(server.url) },
    partners.length > 0 && !partners.includes(server.url)
      ? ", rather than your partner's."
      : ".",
  ];
}

/** The WebSocket relays the run moves to where no other path opens. */
function webSocketLine(
  relays: NonNullable<ReturnType<typeof selectRunRelay>["websocket"]>,
  overTurn: boolean,
): KeptReviewLine {
  return [
    overTurn
      ? " If that does not connect, it uses "
      : "The run connects directly to your partner's computer. If that does " +
        "not connect, it uses ",
    ...relays.flatMap(({ source, url }, index) => [
      index === 0 ? "the WebSocket relay " : ", or the one ",
      source === "own" ? "in your alcove.yaml, " : "your partner named, ",
      { code: sanitizeForDisplay(url) },
    ]),
    ".",
  ];
}

/**
 * The relay a console accept's run uses: `relay`, the invitation's, taken into
 * the kept `alcove.yaml` where there is one, whose own relays `settings`
 * lists. Where the page holds no listing of that file, the line says what the
 * run does either way.
 */
export function acceptRelayLine(
  relay: InvitationRelay,
  keptConfiguration: ReviewedKeptConfiguration | undefined,
  settings: WorkingFolderSettingsAnswer | undefined,
): KeptReviewLine {
  if (keptConfiguration === undefined)
    return [`The ${invitationRelayClause(relay, false)}`];
  if (settings?.kind !== "shown")
    return [
      "If your alcove.yaml names a relay of its own, the run can use that " +
        `one. Otherwise, the ${invitationRelayClause(relay, true)}`,
    ];
  const own = ownRelaysOf(settings.settings);
  if (own === undefined) return [`The ${invitationRelayClause(relay, true)}`];
  const connection: RunRelayConnection = {
    ...own,
    ...(relay !== undefined && { invitationRelay: relay }),
    ...(keptConfiguration.allowedRelays !== undefined && {
      allowedRelays: [...keptConfiguration.allowedRelays],
    }),
  };
  const { turn, websocket = [] } = selectRunRelay(connection);
  const overTurn = turnLine(connection, turn);
  if (overTurn === undefined && websocket.length === 0)
    return [
      "The allowed relays in your alcove.yaml leave out every relay named " +
        `for this exchange. The ${DIRECT_CONNECTION}`,
    ];
  return [
    ...(overTurn ?? []),
    ...(websocket.length > 0
      ? webSocketLine(websocket, overTurn !== undefined)
      : []),
  ];
}
