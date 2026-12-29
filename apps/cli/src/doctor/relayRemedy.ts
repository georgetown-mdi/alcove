// The remedy of a relay a run uses that would not carry it, or of a failed
// enrollment at the invitation's registrar, as `alcove check --relay` reports
// it in a problem and `alcove relay check` in a check's `remedy`. Contract:
// docs/spec/CLI_STDOUT_LINES.md, Remedies, and docs/spec/CLI_DOCTOR.md, The
// relay check.

import type { CheckRemedy } from "@alcove/cli-contract";
import { hasMintedTurnEntry } from "@alcove/connection-settings/connection";
import { InternalConsistencyError } from "@alcove/errors/errors";
import type {
  ConnectionConfig,
  TurnProviderEntry,
} from "@alcove/connection-settings/connection";
import type { RelayCheckWebSocketRelay } from "@alcove/relay/relayCheck";
import type { RunTurnServer } from "@alcove/relay/relayCredential";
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
    setting: RELAY_REGISTRAR_SETTING,
    words: hasMintedTurnEntry(webrtc?.turn)
      ? RELAY_REGISTRAR_SETTING
      : `${RELAY_REGISTRAR_SETTING} and ${MINTED_TURN_ENTRY}`,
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

/** The setting naming the registrar `alcove relay enroll` enrolls at. */
export const RELAY_REGISTRAR_SETTING = "connection.relay_registrar";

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
 * Asking the partner about the setting of a relay they run, else changing
 * one's own.
 */
function settingRemedy(
  setting: string,
  partnerRunsRelay: boolean,
): CheckRemedy {
  return partnerRunsRelay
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
  /** The partner runs the relay, as the plan states. */
  partnerRunsRelay: boolean;
}

/**
 * The remedy of the TURN relay a run allocates on, given why it gave no relay
 * address. A relay not reached gets outbound access alone, since its answer
 * does not tell a host name that did not resolve from no answer. A refused
 * username and credential, the entry's own or a provider's, is remedied at
 * that entry whoever runs the relay.
 */
export function turnRelayRemedy(
  asked: TurnRelayAsked,
  cause: Exclude<TurnAnswerCause, "gathered">,
  context: RelayRemedyContext,
): CheckRemedy {
  const { server, mintedBy, setting, partnerRunsRelay } = asked;
  switch (cause) {
    case "notReached":
      return (
        turnRelayOutboundAccess(server.url) ??
        settingRemedy(setting, partnerRunsRelay)
      );
    case "credentialRefused":
      if (server.credential !== undefined || mintedBy !== undefined)
        return { kind: "changeSetting", setting };
      return partnerRunsRelay
        ? { kind: "askPartner", setting }
        : relayEnrollRemedy(context);
    case "causeNotReported":
      return partnerRunsRelay
        ? { kind: "askPartner", setting }
        : { kind: "askRelayOperator" };
  }
}

/**
 * The remedy of a WebSocket relay a run dials, given an answer that is not an
 * admission. The partner is asked about the keys of a relay they run, held on
 * their account or not replaceable without a token. A proof made on the
 * relay's own clock and refused as expired is not this clock's fault, so
 * whoever runs the relay is asked.
 */
export function webSocketRelayRemedy(
  relay: Pick<RelayCheckWebSocketRelay, "source" | "url" | "partnerRunsRelay">,
  answer: Exclude<WebSocketRelayAnswer, { outcome: "admitted" }>,
  context: RelayRemedyContext,
): CheckRemedy {
  const setting = webSocketRelaySetting(relay);
  const { partnerRunsRelay } = relay;
  const askWhoRunsIt: CheckRemedy = partnerRunsRelay
    ? { kind: "askPartner", setting }
    : { kind: "askRelayOperator" };
  switch (answer.outcome) {
    case "not_reached":
      return (
        unreachedUrlOutboundAccess(relay.url, answer.failure) ??
        settingRemedy(setting, partnerRunsRelay)
      );
    case "not_admitted":
      switch (answer.closeCode) {
        case NOT_ENROLLED:
        case PROOF_REFUSED:
          return partnerRunsRelay
            ? { kind: "askPartner", setting }
            : relayEnrollRemedy(context, answer.closeCode === PROOF_REFUSED);
        case PROOF_EXPIRED:
          return answer.proofRemadeOnRelayClock === true
            ? askWhoRunsIt
            : { kind: "fixClock" };
        case HELLO_TIMEOUT:
          return { kind: "checkNetworkPath" };
        case RELAY_FULL:
        case GOING_AWAY:
          return { kind: "runAgainLater" };
        case INTERNAL_ERROR:
          return askWhoRunsIt;
        default:
          return settingRemedy(setting, partnerRunsRelay);
      }
    case "certificate_not_verified":
      return { kind: "trustCertificateAuthority" };
    case "unexpected_message":
      return settingRemedy(setting, partnerRunsRelay);
  }
}
