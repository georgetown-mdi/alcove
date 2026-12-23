// The remedy of a relay a run uses that would not carry it, or of a failed
// enrollment at the invitation's registrar, as `alcove check --relay` reports
// it in a problem and `alcove relay check` in a check's `remedy`. Contract:
// docs/spec/CLI_EVENTS.md, Remedies, and docs/spec/CLI_DOCTOR.md, The relay
// check.

import type { CheckRemedy } from "@alcove/cli-contract";
import { hasMintedTurnEntry } from "@alcove/connection-settings/connection";
import { InternalConsistencyError } from "@alcove/errors/errors";
import type {
  ConnectionConfig,
  TurnProviderEntry,
} from "@alcove/connection-settings/connection";
import type { RelayCheckWebSocketRelay } from "@alcove/core/relayCheck";
import type { RunTurnServer } from "@alcove/core/relayCredential";
import { WebSocketRelayCloseCode } from "@alcove/relay-protocol/websocketRelayCloseCodes";

import {
  turnRelayOutboundAccess,
  unreachedUrlOutboundAccess,
} from "../outboundAccess";
import { relayRegistrarForRun } from "../relayRegistrar";
import type { RelayCheckEnrollment, TurnAnswerCause } from "./relay";
import type { WebSocketRelayAnswer } from "./websocketRelay";

/** The configuration and key file a check reads, as the operator named them. */
export interface RelayCheckFiles {
  configFile: string;
  keyFile: string;
}

/** What `alcove relay enroll` lacks to enroll a configuration. */
export interface RelayEnrollMissing {
  /** The setting a `changeSetting` remedy names. */
  setting: string;
  /** What to add, as an action names it. */
  words: string;
}

const MINTED_TURN_ENTRY =
  "a connection.turn entry that sets no username or credential";

/**
 * What `alcove relay enroll` lacks to enroll `connection`, which it refuses
 * where {@link relayRegistrarForRun} names no registrar: the
 * `connection.relay_registrar`, with a `connection.turn` entry whose
 * credential is minted where that is missing too. `undefined` where the
 * command enrolls.
 *
 * @throws {InternalConsistencyError} for a `relay_registrar` with no such
 *   entry, which the configuration's load refuses.
 */
export function relayEnrollMissing(
  connection: ConnectionConfig,
): RelayEnrollMissing | undefined {
  if (relayRegistrarForRun(connection) !== undefined) return undefined;
  const webrtc = connection.channel === "webrtc" ? connection : undefined;
  if (webrtc?.relayRegistrar !== undefined)
    throw new InternalConsistencyError(
      "relayEnrollMissing: a relay_registrar with no turn entry whose " +
        "credential a run mints passed the configuration's load",
    );
  return {
    setting: "connection.relay_registrar",
    words: hasMintedTurnEntry(webrtc?.turn)
      ? "connection.relay_registrar"
      : `connection.relay_registrar and ${MINTED_TURN_ENTRY}`,
  };
}

/** What a relay's remedy is decided from beyond the relay and its answer. */
export interface RelayRemedyContext {
  files: RelayCheckFiles;
  /** {@link relayEnrollMissing} of the configuration the check read. */
  enrollMissing: RelayEnrollMissing | undefined;
}

const {
  notEnrolled: NOT_ENROLLED,
  proofRefused: PROOF_REFUSED,
  proofExpired: PROOF_EXPIRED,
  helloTimeout: HELLO_TIMEOUT,
  relayFull: RELAY_FULL,
  goingAway: GOING_AWAY,
  internalError: INTERNAL_ERROR,
} = WebSocketRelayCloseCode;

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
 * `alcove relay enroll` over the context's files, with `--replace-relay-key`
 * where the relay holds another key for the exchange; where the command
 * refuses the configuration, changing the setting it lacks instead.
 */
function relayEnrollRemedy(
  context: RelayRemedyContext,
  replaceRelayKey = false,
): CheckRemedy {
  const { files, enrollMissing } = context;
  if (enrollMissing !== undefined)
    return { kind: "changeSetting", setting: enrollMissing.setting };
  return {
    kind: "runCommand",
    command: [
      "alcove",
      "relay",
      "enroll",
      ...(replaceRelayKey ? ["--replace-relay-key"] : []),
      `--config-file=${files.configFile}`,
      `--key-file=${files.keyFile}`,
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
 * exchange there ({@link relayEnrollRemedy}), unless a run enrolls on its
 * url's account at the invitation's registrar, which the partner is asked
 * about. A relay that gave no address and no cause is remedied by asking its
 * operator, or the partner where the invitation named it or a run enrolls at
 * the invitation's registrar on its url's account.
 */
export function turnRelayRemedy(
  asked: TurnRelayAsked,
  cause: Exclude<TurnAnswerCause, "gathered">,
  context: RelayRemedyContext,
): CheckRemedy {
  const { server, mintedBy, setting, enrollsAtInvitationRegistrar } = asked;
  const fromInvitation = server.source === "invitation";
  const partnersRelay = fromInvitation || enrollsAtInvitationRegistrar;
  switch (cause) {
    case "notReached":
      return (
        turnRelayOutboundAccess(server.url) ??
        settingRemedy(setting, fromInvitation)
      );
    case "credentialRefused":
      if (server.credential !== undefined || mintedBy !== undefined)
        return settingRemedy(setting, fromInvitation);
      return partnersRelay
        ? { kind: "askPartner", setting }
        : relayEnrollRemedy(context);
    case "causeNotReported":
      return partnersRelay
        ? { kind: "askPartner", setting }
        : { kind: "askRelayOperator" };
  }
}

/**
 * The remedy of a WebSocket relay a run dials, given an answer other than an
 * admission. A relay this host made no connection to is remedied by opening
 * outbound access to it. A relay of one's own that holds no key for the
 * exchange is remedied by enrolling it there, and one that holds another key
 * by replacing that key ({@link relayEnrollRemedy}). Where its url is the
 * invitation's WebSocket relay's and a run enrolls at the invitation's
 * registrar or dials it under the exchange id the invitation names, either
 * is the partner's to ask about, as at the invitation's own relay: the key
 * is held on the partner's account, or at a registrar where an enrollment
 * without a token cannot replace it. A certificate that does not verify is
 * remedied by trusting the certificate authority of the network that
 * intercepts TLS, at either relay. Every other refusal takes the step
 * `webSocketRelayRefusalWords` names for its close code.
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
  context: RelayRemedyContext,
): CheckRemedy {
  const setting = webSocketRelaySetting(relay);
  const fromInvitation = relay.source === "invitation";
  const partnersRelay =
    fromInvitation ||
    relay.enrollsAtInvitationRegistrar ||
    relay.partnersUnderInvitationExchangeId;
  switch (answer.outcome) {
    case "not_reached":
      return (
        unreachedUrlOutboundAccess(relay.url, answer.failure) ??
        settingRemedy(setting, fromInvitation)
      );
    case "not_admitted":
      switch (answer.closeCode) {
        case NOT_ENROLLED:
        case PROOF_REFUSED:
          return partnersRelay
            ? { kind: "askPartner", setting }
            : relayEnrollRemedy(context, answer.closeCode === PROOF_REFUSED);
        case PROOF_EXPIRED:
          return answer.proofRemadeOnRelayClock === true
            ? { kind: "runAgainLater" }
            : { kind: "fixClock" };
        case HELLO_TIMEOUT:
          return { kind: "checkNetworkPath" };
        case RELAY_FULL:
        case GOING_AWAY:
          return { kind: "runAgainLater" };
        case INTERNAL_ERROR:
          return partnersRelay
            ? { kind: "askPartner", setting }
            : { kind: "askRelayOperator" };
        default:
          return settingRemedy(setting, fromInvitation);
      }
    case "certificate_not_verified":
      return { kind: "trustCertificateAuthority" };
    case "unexpected_message":
      return settingRemedy(setting, fromInvitation);
  }
}
