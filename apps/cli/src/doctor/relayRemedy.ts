// The remedy of a relay a run uses that would not carry it, or of a failed
// enrollment at the invitation's registrar, as `alcove check --relay` reports
// it in a problem and `alcove relay check` in a check's `remedy`. Contract:
// docs/spec/CLI_EVENTS.md, Remedies, and docs/spec/CLI_DOCTOR.md, The relay
// check.

import type { CheckRemedy } from "@alcove/cli-contract";
import type {
  RelayCheckWebSocketRelay,
  RunTurnServer,
  TurnProviderEntry,
} from "@alcove/core";
import { WebSocketRelayCloseCode } from "@alcove/core/websocket-relay";

import {
  turnRelayOutboundAccess,
  unreachedUrlOutboundAccess,
} from "../outboundAccess";
import type { RelayCheckEnrollment, TurnAnswerCause } from "./relay";
import type { WebSocketRelayAnswer } from "./websocketRelay";

/** The configuration and key file a check reads, as the operator named them. */
export interface RelayCheckFiles {
  configFile: string;
  keyFile: string;
}

const { notEnrolled: NOT_ENROLLED, proofRefused: PROOF_REFUSED } =
  WebSocketRelayCloseCode;

export const REGISTRAR_SETTING = "connection.invitation_relay.registrar";

/** The setting a WebSocket relay a run dials is written at. */
export function webSocketRelaySetting(
  relay: Pick<RelayCheckWebSocketRelay, "source">,
): string {
  return relay.source === "invitation"
    ? "connection.invitation_relay.websocket"
    : "connection.websocket_relay";
}

/**
 * `alcove relay enroll` over `files`, with `--replace-relay-key` where the
 * relay holds another key for the exchange.
 */
function relayEnrollCommand(
  files: RelayCheckFiles,
  replaceRelayKey = false,
): CheckRemedy {
  return {
    kind: "runCommand",
    command: [
      "alcove",
      "relay",
      "enroll",
      ...(replaceRelayKey ? ["--replace-relay-key"] : []),
      "--config-file",
      files.configFile,
      "--key-file",
      files.keyFile,
    ],
  };
}

/**
 * Asking the partner about a relay setting the invitation named, else
 * changing one's own.
 */
function settingRemedy(setting: string, fromInvitation: boolean): CheckRemedy {
  return fromInvitation
    ? { kind: "askPartner", setting }
    : { kind: "changeSetting", setting };
}

/**
 * The remedy of a failed enrollment at the invitation's registrar: opening
 * outbound access to a registrar this host made no connection to, else
 * asking the partner, whose invitation names it.
 */
export function registrarRemedy(
  outcome: Extract<RelayCheckEnrollment["outcome"], { kind: "failed" }>,
): CheckRemedy {
  const { unreachable } = outcome;
  return unreachable?.failure === "no-connection"
    ? {
        kind: "openOutboundAccess",
        host: unreachable.host,
        port: unreachable.port,
        protocol: "tcp",
      }
    : { kind: "askPartner", setting: REGISTRAR_SETTING };
}

/** The TURN url a run allocates on, where its configuration writes it. */
export interface TurnRelayAsked {
  server: RunTurnServer;
  /** The provider that minted the url's credential, where one did. */
  mintedBy?: TurnProviderEntry["provider"];
  setting: string;
  /** `turnServerEnrollsAtInvitationRegistrar` for this url. */
  enrollsAtInvitationRegistrar: boolean;
}

/**
 * The remedy of the TURN relay a run allocates on, given the cause of an
 * answer that gave no relay address. A relay not reached is remedied by
 * opening outbound access to it: its answer does not tell a host name that
 * did not resolve from no answer. A relay of one's own that refused the
 * credential derived from the shared secret is remedied by enrolling the
 * exchange there, unless a run enrolls on its url's account at the
 * invitation's registrar, which the partner is asked about.
 */
export function turnRelayRemedy(
  asked: TurnRelayAsked,
  cause: Exclude<TurnAnswerCause, "gathered">,
  files: RelayCheckFiles,
): CheckRemedy {
  const { server, mintedBy, setting, enrollsAtInvitationRegistrar } = asked;
  const fromInvitation = server.source === "invitation";
  switch (cause) {
    case "notReached":
      return (
        turnRelayOutboundAccess(server.url) ??
        settingRemedy(setting, fromInvitation)
      );
    case "credentialRefused":
      if (server.credential !== undefined || mintedBy !== undefined)
        return settingRemedy(setting, fromInvitation);
      return fromInvitation || enrollsAtInvitationRegistrar
        ? { kind: "askPartner", setting }
        : relayEnrollCommand(files);
    case "causeNotReported":
      return settingRemedy(setting, fromInvitation);
  }
}

/**
 * The remedy of a WebSocket relay a run dials, given an answer other than an
 * admission. A relay this host made no connection to is remedied by opening
 * outbound access to it. A relay of one's own that holds no key for the
 * exchange is remedied by enrolling it there, and one that holds another key
 * by replacing that key. Where its url is the invitation's WebSocket relay's
 * and a run enrolls at the invitation's registrar or dials it under the
 * exchange id the invitation names, a relay holding no key is the partner's
 * to ask about, as the invitation's own relay is.
 */
export function webSocketRelayRemedy(
  relay: Pick<
    RelayCheckWebSocketRelay,
    | "source"
    | "url"
    | "enrollsAtInvitationRegistrar"
    | "partnersUnderInvitationExchangeId"
  >,
  answer: Exclude<WebSocketRelayAnswer, { outcome: "admitted" }>,
  files: RelayCheckFiles,
): CheckRemedy {
  const setting = webSocketRelaySetting(relay);
  const fromInvitation = relay.source === "invitation";
  switch (answer.outcome) {
    case "not_reached":
      return (
        unreachedUrlOutboundAccess(relay.url, answer.failure) ??
        settingRemedy(setting, fromInvitation)
      );
    case "not_admitted":
      if (answer.closeCode === NOT_ENROLLED)
        return fromInvitation ||
          relay.enrollsAtInvitationRegistrar ||
          relay.partnersUnderInvitationExchangeId
          ? { kind: "askPartner", setting }
          : relayEnrollCommand(files);
      if (!fromInvitation && answer.closeCode === PROOF_REFUSED)
        return relayEnrollCommand(files, true);
      return settingRemedy(setting, fromInvitation);
    case "certificate_not_verified":
    case "unexpected_message":
      return settingRemedy(setting, fromInvitation);
  }
}
