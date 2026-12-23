// What a relay check says a cause means and what to do about it, held here so
// `alcove relay check` and the console that shows its verdict state each
// cause alike. The web app's check of an exchange's relays words each cause
// itself. Contract: docs/spec/CLI_DOCTOR.md, The relay check.

import { partnerCommands, partnerCommandsInline } from "./partnerCommands.ts";
import type { PartnerCommandStep } from "./partnerCommands.ts";

/** A cause's meaning and the change that fixes it. */
export interface RelayCheckWords {
  meaning: string;
  action: string;
  /** Set where `action` asks the partner to run a command. */
  partnerStep?: PartnerCommandStep;
}

const RELAY_NOT_REACHED_STEPS =
  "the relay, or arrange a direct path; waiting longer changes nothing.";

/**
 * What to do about a TURN relay that gave no relay address and whose cause
 * is not reported: its operator is asked to fix it, the partner where the
 * partner runs it, or a direct path is arranged.
 */
export function turnRelayCauseNotReportedAction(
  partnersRelay: boolean,
): string {
  return `Ask ${partnersRelay ? "your partner" : "the relay's operator"} to fix ${RELAY_NOT_REACHED_STEPS}`;
}

/**
 * What a TURN relay that gave no relay candidate means where the gathering
 * reported neither a refused credential nor a relay not reached, each of
 * which has its own words.
 */
export const TURN_RELAY_CAUSE_NOT_REPORTED_MEANING =
  "this relay gave no relay address, and the reason is not reported, so the " +
  "check cannot tell why.";

/** Why a relay keyed by its registrar refuses a run, where a run enrolls there. */
export const RELAY_REFUSES_UNTIL_ENROLLED_AT_REGISTRAR =
  "this relay refuses the credential derived from the exchange's shared " +
  "secret until the exchange's relay key is enrolled at its registrar.";

/** Why the relay an invitation names refuses a run whose key is not enrolled. */
export const INVITATION_RELAY_REFUSES_UNTIL_ENROLLED =
  "This relay refuses the credential derived from the exchange's shared " +
  "secret until the exchange's relay key is enrolled there.";

/** Why a relay of one's own refuses a run whose key is not enrolled. */
export const OWN_RELAY_REFUSES_UNTIL_ENROLLED =
  "A relay that takes enrolled keys refuses the credential derived from " +
  "the exchange's shared secret until the exchange's relay key is enrolled " +
  "there with alcove relay enroll.";

/**
 * What to do about a relay of one's own that holds no key for the exchange:
 * enroll it with `alcove relay enroll`, or, where that command refuses the
 * configuration, first add `enrollNeeds`, what it lacks.
 */
export function ownRelayEnrollAction(enrollNeeds: string | undefined): string {
  return enrollNeeds === undefined
    ? "Enroll this exchange's relay key at the relay's registrar with " +
        "alcove relay enroll, then run this check again."
    : `Add ${enrollNeeds} to the configuration, then enroll this ` +
        "exchange's relay key at the relay's registrar with alcove relay " +
        "enroll and run this check again.";
}

/**
 * What to do about a relay of one's own that holds another key for the
 * exchange: replace it with `alcove relay enroll --replace-relay-key`, or,
 * where that command refuses the configuration, first add `enrollNeeds`.
 */
function ownRelayReplaceKeyAction(enrollNeeds: string | undefined): string {
  return enrollNeeds === undefined
    ? "Register the current key with alcove relay enroll " +
        "--replace-relay-key, then run this check again."
    : `Add ${enrollNeeds} to the configuration, then register the ` +
        "current key at the relay's registrar with alcove relay enroll " +
        "--replace-relay-key and run this check again.";
}

/**
 * The step that asks the partner to enroll the exchange at their relay's
 * registrar, naming the command in this version's words and in 0.9.0-beta.1's,
 * since the partner may run either. `then` is the step after it.
 */
function askPartnerToEnrollRelayKey(then: string): PartnerCommandStep {
  return {
    ask:
      "Ask your partner to enroll this exchange's relay key at their " +
      "relay's registrar with their relay-owner token, which this side " +
      "does not hold",
    commands: partnerCommands("relay enroll", "enroll-relay"),
    then,
  };
}

/**
 * A partner step as one sentence: the `action` text a `--json` verdict states.
 * The commands are in the sentence, so a reader of that text alone has them.
 */
export function partnerStepSentence(step: PartnerCommandStep): string {
  if (step.commands.length === 0) return `${step.ask}. Then ${step.then}`;
  return (
    `${step.ask}: they run ${partnerCommandsInline(step.commands)}. ` +
    `Then ${step.then}`
  );
}

/** The words of a cause that asks the partner to enroll the exchange. */
export function partnerEnrollRelayKeyWords(
  meaning: string,
  then: string,
): RelayCheckWords {
  const partnerStep = askPartnerToEnrollRelayKey(then);
  return { meaning, action: partnerStepSentence(partnerStep), partnerStep };
}

const WEBSOCKET_RELAY_RETRY = "then run this check again.";

/** What a WebSocket relay that was not reached means. */
export const WEBSOCKET_RELAY_NOT_REACHED_MEANING =
  "nothing on this host reached this url as an Alcove WebSocket relay: the " +
  "network blocked it, nothing answered at that address and path, or the " +
  "connection closed before the relay answered the proof.";

/** What to do about a WebSocket relay that was not reached. */
export const WEBSOCKET_RELAY_NOT_REACHED_ACTION =
  "Check that this host can reach the relay and that the url names its " +
  `address and path, ${WEBSOCKET_RELAY_RETRY}`;

/**
 * What to do about a url that may not name an Alcove WebSocket relay: check
 * it, or ask the partner whose invitation names it.
 */
function checkUrlNamesWebSocketRelayAction(fromInvitation: boolean): string {
  return fromInvitation
    ? "Ask your partner whether the url their invitation names is an " +
        `Alcove WebSocket relay, ${WEBSOCKET_RELAY_RETRY}`
    : `Check that the url names an Alcove WebSocket relay, ${WEBSOCKET_RELAY_RETRY}`;
}

/** A WebSocket relay that answered the proof with a message it does not send. */
export function webSocketRelayUnexpectedMessageWords(
  fromInvitation: boolean,
): RelayCheckWords {
  return {
    meaning:
      "the relay answered the proof with a message an Alcove WebSocket " +
      "relay does not send at that point, so the url may not name an " +
      "Alcove WebSocket relay.",
    action: checkUrlNamesWebSocketRelayAction(fromInvitation),
  };
}

/** What a WebSocket relay's refusal of the proof is read against. */
export interface WebSocketRelayRefusalContext {
  /** The relay is the one the partner's invitation names, not one's own. */
  fromInvitation: boolean;
  /** A run enrolls at the invitation's registrar on this relay's account. */
  enrollsAtInvitationRegistrar: boolean;
  /** The relay is the invitation's, dialed under the exchange id it names. */
  partnersUnderInvitationExchangeId: boolean;
  /** The enrollment made before the check failed, and a run enrolls there on
   * this relay's account. */
  enrollmentFailed: boolean;
  /** A 4005 came after a proof made again on the relay's own clock. */
  proofRemadeOnRelayClock?: boolean;
  /**
   * What `alcove relay enroll` lacks to enroll this side's configuration, as
   * an action names it; absent where it enrolls.
   */
  enrollNeeds?: string;
}

/** Whether the partner runs the relay `context` describes, so is the one asked. */
function partnersRelay(context: WebSocketRelayRefusalContext): boolean {
  return (
    context.fromInvitation ||
    context.enrollsAtInvitationRegistrar ||
    context.partnersUnderInvitationExchangeId
  );
}

/**
 * What a WebSocket relay's refusal of the hello with `closeCode` means, and
 * what to do (docs/spec/CLI_DOCTOR.md, The relay check, the WebSocket relay
 * outcomes).
 */
export function webSocketRelayRefusalWords(
  closeCode: number,
  context: WebSocketRelayRefusalContext,
): RelayCheckWords {
  switch (closeCode) {
    case 4003: {
      const meaning =
        "the relay holds no key for this exchange, so it refuses the " +
        "proof a run presents until the exchange's relay key is enrolled " +
        "there." +
        (context.enrollmentFailed
          ? " The likely cause is the failed enrollment above."
          : "");
      if (context.enrollsAtInvitationRegistrar)
        return {
          meaning,
          action:
            "Run this check again. If the relay still holds no key, ask " +
            "your partner whether the relay registrar their invitation " +
            "names is up, since either of you enrolling the exchange there " +
            "lets the relay admit it.",
        };
      if (context.fromInvitation || context.partnersUnderInvitationExchangeId)
        return partnerEnrollRelayKeyWords(meaning, "run this check again.");
      return { meaning, action: ownRelayEnrollAction(context.enrollNeeds) };
    }
    case 4004: {
      const meaning =
        "the relay holds a key for this exchange other than the one this " +
        "side's shared secret derives, so it refuses the proof a run " +
        "presents.";
      if (context.enrollsAtInvitationRegistrar)
        return {
          meaning,
          action:
            "Ask your partner to have the operator of the relay registrar " +
            "their invitation names replace the key it holds for this " +
            "exchange with the current one, then run this check again.",
        };
      if (context.fromInvitation || context.partnersUnderInvitationExchangeId) {
        const partnerStep: PartnerCommandStep = {
          ask:
            "Ask your partner to replace the key their relay holds for this " +
            "exchange with the current one, at their relay's registrar with " +
            "their relay-owner token, which this side does not hold",
          commands: partnerCommands(
            "relay enroll",
            "enroll-relay",
            "--replace-relay-key",
          ),
          then: "run this check again.",
        };
        return {
          meaning,
          action: partnerStepSentence(partnerStep),
          partnerStep,
        };
      }
      return { meaning, action: ownRelayReplaceKeyAction(context.enrollNeeds) };
    }
    case 4005:
      return context.proofRemadeOnRelayClock === true
        ? {
            meaning:
              "the relay refused the proof a run presents as expired twice, " +
              "the second time a proof made on the relay's own clock, so " +
              "this computer's clock is not the cause.",
            action:
              "Run this check again. If the relay refuses the proof the " +
              `same way, ${
                partnersRelay(context)
                  ? "ask your partner to check the relay and the exchange's " +
                    "enrollment at its registrar."
                  : "check the relay and the exchange's enrollment at its " +
                    "registrar."
              }`,
          }
        : {
            meaning:
              "the relay refused the proof a run presents as expired " +
              "without stating its own clock, so the proof could not be " +
              "made again on that clock, and this computer's clock and the " +
              "relay's may differ by more than five minutes.",
            action:
              `Correct this computer's clock, ${WEBSOCKET_RELAY_RETRY} If ` +
              "the relay refuses the proof the same way, ask " +
              (partnersRelay(context)
                ? "your partner to have the relay's operator check its clock."
                : "the relay's operator to check its clock."),
          };
    case 4007:
      return {
        meaning:
          "the relay received no proof from this side within 10 seconds of " +
          "the connection opening, so something on the path may be slow or " +
          "holding messages back.",
        action:
          "Check the network path to the relay, including any proxy, " +
          WEBSOCKET_RELAY_RETRY,
      };
    case 4008:
      return {
        meaning:
          "the relay is serving as many exchanges as it allows, so it " +
          "refuses a run that arrives now.",
        action: "Run this check again later.",
      };
    case 1011:
      return {
        meaning: "the relay could not check the proof a run presents.",
        action: partnersRelay(context)
          ? "Ask your partner to have the relay's operator check its key " +
            `table, ${WEBSOCKET_RELAY_RETRY}`
          : "Ask the relay's operator to check its key table, " +
            WEBSOCKET_RELAY_RETRY,
      };
    case 1001:
      return {
        meaning: "the relay is shutting down.",
        action: "Run this check again once the relay is back.",
      };
    default:
      return {
        meaning:
          "the relay refused a message this side sent before it admitted " +
          "the proof, so it may not be an Alcove WebSocket relay.",
        action: checkUrlNamesWebSocketRelayAction(context.fromInvitation),
      };
  }
}
