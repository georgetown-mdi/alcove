import { isTurnProviderEntry } from "@alcove/connection-settings/connection";
import { TURN_PROVIDER_NAMES } from "@alcove/connection-settings/turnProviders";
import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import {
  LATER_TURN_URL_NOT_CONTACTED,
  RELAY_CHECK_BOUND_MS,
  RELAY_CHECK_ENROLLMENT_ID,
  registrarNotContactedReason,
  relayCheckHeadline,
  relayCheckPlan as relayCheckHostPlan,
  TURN_SERVER_NOT_REACHED_CODE,
  turnUrlTransport,
  WEBSOCKET_RELAY_LINE_BELOW,
  webSocketRelayCheckId,
} from "@alcove/core/relayCheck";
import {
  INVITATION_RELAY_REFUSES_UNTIL_ENROLLED,
  OWN_RELAY_REFUSES_UNTIL_ENROLLED,
  ownRelayEnrollAction,
  partnerEnrollRelayKeyWords,
  partnerStepSentence,
  RELAY_REFUSES_UNTIL_ENROLLED_AT_REGISTRAR,
  TURN_RELAY_CAUSE_NOT_REPORTED_MEANING,
  turnRelayCauseNotReportedAction,
  WEBSOCKET_RELAY_NOT_REACHED_ACTION,
  WEBSOCKET_RELAY_NOT_REACHED_MEANING,
  webSocketRelayRefusalWords,
  webSocketRelayUnexpectedMessageWords,
} from "@alcove/core/relayCheckWords";
import { selectRunRelay } from "@alcove/core/relayCredential";
import {
  CLOUDFLARE_TURN_HOST,
  providerTurnEntryToMint,
} from "@alcove/core/turnProvider";
import type {
  ConnectionConfig,
  TurnProviderEntry,
  WebRTCConnectionConfig,
} from "@alcove/connection-settings/connection";
import type {
  RelayCheckContact,
  RelayCheckHeadlineOptions,
  RelayCheckPlan as RelayCheckHostPlan,
  RelayCheckWebSocketRelay,
} from "@alcove/core/relayCheck";
import type { RelayCheckWords } from "@alcove/core/relayCheckWords";
import type {
  RelayCredential,
  RunRelayConnection,
  RunTurnServer,
} from "@alcove/core/relayCredential";
import type { RTCIceServer } from "werift";

import type { ProviderTurnRun } from "../connection/webrtc/providerTurn";
import type { WebSocketRelayDial } from "../connection/webrtc/websocketRelayConnection";
import { turnIceServer } from "../connection/webrtc/weriftPeer";
import type { RelayCandidateAnswer } from "../connection/webrtc/weriftPeer";
import { enrollAtInvitationRelay } from "../invitationRelayEnrollment";
import type { InvitationRelayEnrollment } from "../invitationRelayEnrollment";
import {
  askAboutRelayCertificate,
  type OutboundAccess,
  outboundAccessStep,
  TRUST_THE_NETWORK_CA,
  turnRelayOutboundAccess,
} from "../outboundAccess";
import {
  registrarRemedy,
  turnRelayRemedy,
  webSocketRelayRemedy,
} from "./relayRemedy";
import type {
  RelayCheckFiles,
  RelayEnrollMissing,
  RelayRemedyContext,
  TurnRelayAsked,
} from "./relayRemedy";
import type { DoctorCheckRecord, DoctorReport } from "./verdict";
import { askWebSocketRelay } from "./websocketRelay";
import type {
  WebSocketRelayAnswer,
  WebSocketRelayAsking,
} from "./websocketRelay";

// `alcove relay check`: whether this host reaches the relays a webrtc run
// uses: the TURN relay it allocates on, asked as the run's ICE gathering asks,
// and each WebSocket relay it dials, asked whether it admits the run's proof.
// It contacts exactly the relay hosts a run of the configuration contacts: the
// first TURN url the run lists, every WebSocket relay it dials, and the
// invitation's registrar only where the run enrolls there. It runs only when
// the operator names it. The plan, the host statement and each check's
// headline are composed in core (relayCheck.ts).
// Contract: docs/spec/CLI_DOCTOR.md; operator page: docs/CLI.md, Checking the
// relay of a WebRTC exchange.

export { turnUrlTransport };

/** The refusal of a configuration whose channel is not webrtc. */
export const RELAY_CHECK_WEBRTC_ONLY =
  "relay check applies to a WebRTC exchange only, and this " +
  "configuration's connection is not a webrtc one. Nothing was contacted.";

/** The refusal of a webrtc configuration that lists no relay. */
export const RELAY_CHECK_NO_RELAY =
  "this configuration lists no relay: no connection.turn entry, no " +
  "connection.websocket_relay, and no turn or websocket url in " +
  "connection.invitation_relay, so there is no relay to check. Nothing was " +
  "contacted.";

/**
 * The refusal of a webrtc configuration that lists a WebSocket relay and no
 * `role`, which the proof the relay takes names.
 */
export const RELAY_CHECK_ROLE_REQUIRED =
  "this webrtc connection has no `role`, and the proof a WebSocket relay " +
  "takes names this side's role. Set `role: inviter` or `role: acceptor` on " +
  "the connection block. Nothing was contacted.";

/**
 * The refusal of a webrtc configuration whose every relay url
 * `allowed_relays` leaves out, naming them; raw, escaped where shown.
 * `mintedBy` names the provider asked for a TURN credential first, the one
 * host contacted.
 */
export function relayCheckAllLeftOutMessage(
  leftOut: ReadonlyArray<string>,
  mintedBy?: TurnProviderEntry["provider"],
): string {
  return (
    `connection.allowed_relays leaves out every relay url this configuration ` +
    `lists (${leftOut.join(", ")}), so a run contacts no relay and there is ` +
    "none to check. " +
    (mintedBy === undefined
      ? "Nothing was contacted."
      : `Only ${TURN_PROVIDER_NAMES[mintedBy]} was contacted, for the TURN ` +
        "credential.")
  );
}

/**
 * The TURN url the check asks, with what it presents there and the setting
 * the configuration writes it at.
 */
export interface RelayCheckTarget extends RelayCheckContact, TurnRelayAsked {
  iceServer: RTCIceServer;
}

/** A TURN url listed after the one a run allocates on. */
export interface RelayCheckLaterUrl extends RunTurnServer {
  /** The provider whose answer listed the url, where a mint did. */
  mintedBy?: TurnProviderEntry["provider"];
}

/**
 * Core's plan, with what the check presents to the TURN url it asks and to
 * each WebSocket relay, one dial for each, in the plan's order.
 */
export interface RelayCheckPlan extends RelayCheckHostPlan {
  contacted?: RelayCheckTarget;
  notContacted: RelayCheckLaterUrl[];
  websocketDials: WebSocketRelayDial[];
}

/**
 * Ask one relay for a relay address, resolving whether a relay candidate was
 * gathered by the time gathering ended or `signal` aborted, with the error
 * codes the gathering reported (`gatherRelayCandidate` in the CLI's werift
 * peer).
 */
export type RelayCandidateGathering = (
  server: RTCIceServer,
  signal: AbortSignal,
) => Promise<RelayCandidateAnswer>;

export type { RelayCandidateAnswer };

/**
 * The connection the check applies to, refusing one it does not: one that is
 * not webrtc, one that lists no relay a run contacts, and one that lists a
 * WebSocket relay and no role.
 * Each is decided from the configuration alone, so it runs before a provider
 * entry is minted: the entry the run mints (`providerTurnEntryToMint`) counts
 * as a relay, and a provider entry `allowed_relays` leaves out is named by
 * its host. Run again on the minted connection with `mintedBy` set, it
 * decides from the urls the provider's answer named.
 *
 * @throws {UsageError} for each refusal above.
 */
export function relayCheckConnection(
  connection: ConnectionConfig,
  mintedBy?: TurnProviderEntry["provider"],
): WebRTCConnectionConfig {
  if (connection.channel !== "webrtc")
    throw new UsageError(RELAY_CHECK_WEBRTC_ONLY);
  const { turn, turnLeftOut, websocket, websocketLeftOut } =
    selectRunRelay(connection);
  const minted = providerTurnEntryToMint(connection) !== undefined;
  if ((turn ?? []).length === 0 && (websocket ?? []).length === 0 && !minted) {
    // No url-bearing TURN entry is kept, so a provider entry goes unminted
    // only because `allowed_relays` leaves out its host.
    const providerLeftOut = (connection.turn ?? []).some(isTurnProviderEntry);
    const leftOut = [
      ...(turnLeftOut ?? []).map((relay) => relay.url),
      ...(providerLeftOut ? [CLOUDFLARE_TURN_HOST] : []),
      ...(websocketLeftOut ?? []).map((relay) => relay.url),
    ];
    throw new UsageError(
      leftOut.length === 0
        ? RELAY_CHECK_NO_RELAY
        : relayCheckAllLeftOutMessage(leftOut, mintedBy),
    );
  }
  if ((websocket ?? []).length > 0 && connection.role === undefined)
    throw new UsageError(RELAY_CHECK_ROLE_REQUIRED);
  return connection;
}

/**
 * What the check contacts for `connection` ({@link relayCheckHostPlan}), with
 * what it presents to the first TURN url, the entry's static pair or else the
 * credential the run mints, and to each WebSocket relay, the run's dial
 * (`webSocketRelayDialsFor`). `minted` is the mint `connection` holds, if
 * any, which names the provider of a first TURN url it minted, and `written`
 * the connection as its configuration writes it, before that mint, which
 * names the setting of the first TURN url.
 *
 * @throws {Error} if the connection lists no relay, which
 *   {@link relayCheckConnection} refuses first, or if `websocketDials` is not
 *   one dial for each WebSocket relay of the plan, in its order.
 */
export function relayCheckPlan(
  connection: RunRelayConnection,
  runRelayCredential: RelayCredential | undefined,
  websocketDials: WebSocketRelayDial[] = [],
  minted?: Pick<ProviderTurnRun, "provider" | "servers">,
  written: RunRelayConnection = connection,
): RelayCheckPlan {
  const plan = relayCheckHostPlan(connection);
  if (
    websocketDials.length !== plan.websocket.length ||
    plan.websocket.some(
      (relay, index) => websocketDials[index]?.url !== relay.url,
    )
  )
    throw new InternalConsistencyError(
      "relayCheckPlan: the WebSocket relay dials are not the plan's relays",
    );
  const { contacted, notContacted, ...rest } = plan;
  const mintedBy =
    contacted === undefined ? undefined : mintedByOf(contacted.server, minted);
  return {
    ...rest,
    notContacted: notContacted.map((server) => {
      const laterMintedBy = mintedByOf(server, minted);
      return laterMintedBy === undefined
        ? server
        : { ...server, mintedBy: laterMintedBy };
    }),
    ...(contacted !== undefined && {
      contacted: {
        ...contacted,
        iceServer: turnIceServer(contacted.server, runRelayCredential),
        setting: turnSetting(written, contacted.server, mintedBy),
        ...(mintedBy !== undefined && { mintedBy }),
      },
    }),
    websocketDials,
  };
}

/** `base`, with `[index]` where `index` names an entry of the list. */
function listSetting(base: string, index: number): string {
  return index === -1 ? base : `${base}[${index}]`;
}

/** The setting the TURN `server` a run allocates on is written at. */
function turnSetting(
  connection: RunRelayConnection,
  server: RunTurnServer,
  mintedBy: TurnProviderEntry["provider"] | undefined,
): string {
  if (server.source === "invitation")
    return listSetting(
      "connection.invitation_relay.turn",
      (connection.invitationRelay?.turn ?? []).indexOf(server.url),
    );
  return listSetting(
    "connection.turn",
    (connection.turn ?? []).findIndex((entry) =>
      isTurnProviderEntry(entry)
        ? entry.provider === mintedBy
        : mintedBy === undefined && entry.url === server.url,
    ),
  );
}

// The provider that minted `server`, where `minted` lists it with the same
// credential.
function mintedByOf(
  server: RunTurnServer,
  minted: Pick<ProviderTurnRun, "provider" | "servers"> | undefined,
): TurnProviderEntry["provider"] | undefined {
  return minted?.servers.some(
    (mintedServer) =>
      mintedServer.url === server.url &&
      mintedServer.username === server.username &&
      mintedServer.credential === server.credential,
  ) === true
    ? minted.provider
    : undefined;
}

/**
 * The record of `check`, its summary the headline core composes from the
 * check's own `--json` fields.
 */
function withHeadline(
  check: Omit<DoctorCheckRecord, "summary">,
  options?: RelayCheckHeadlineOptions,
): DoctorCheckRecord {
  const summary = relayCheckHeadline(check, options);
  if (summary === undefined)
    throw new InternalConsistencyError(
      `the relay check composed no headline for its ${check.id} check`,
    );
  return { ...check, summary };
}

/** The id of the enrollment's check line. */
export const ENROLLMENT_CHECK_ID = RELAY_CHECK_ENROLLMENT_ID;

/**
 * The enrollment the check made at the invitation relay's registrar before
 * it asked the relay. Never cancelled: the check passes no signal.
 */
export interface RelayCheckEnrollment {
  registrar: string;
  outcome: Exclude<InvitationRelayEnrollment, { kind: "cancelled" }>;
}

/**
 * Enroll at `registrar` as a run does before it dials
 * ({@link enrollAtInvitationRelay}): one attempt without a token, under the
 * run's wait.
 */
export async function enrollBeforeRelayCheck(
  registrar: string,
  sharedSecret: string,
  fetch: typeof globalThis.fetch | undefined,
): Promise<RelayCheckEnrollment> {
  const outcome = await enrollAtInvitationRelay(
    registrar,
    sharedSecret,
    fetch === undefined ? {} : { fetch },
  );
  if (outcome.kind === "cancelled")
    throw new InternalConsistencyError(
      "the relay check's enrollment was cancelled with no signal to cancel it",
    );
  return { registrar, outcome };
}

const ENROLLMENT_FAILED_MEANING =
  "the registrar did not record this exchange's relay key. A run makes " +
  "this same enrollment just before it connects, because it uses a TURN " +
  "relay or a WebSocket relay that your partner's invitation names.";

const ENROLLMENT_FAILED_CONSEQUENCE =
  "A run goes on without this enrollment, but the relay your partner's " +
  "invitation names refuses the run's credential until either of you " +
  "enrolls the exchange there.";

/** What to do about a failed enrollment. */
export const ENROLLMENT_FAILED_ACTION =
  "Run this check again. If the enrollment keeps failing, ask your partner " +
  "whether the relay registrar their invitation names is up. " +
  ENROLLMENT_FAILED_CONSEQUENCE;

function capitalized(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** `access`'s step as a sentence that ends by running the check again. */
function outboundAccessAction(access: OutboundAccess): string {
  return `${capitalized(outboundAccessStep(access))}, ${RUN_AGAIN}`;
}

/**
 * `access`'s step at a relay of one's own, whose url may be what is wrong:
 * where this host already has that access, checking the url's address and
 * port, then running the check again.
 */
function ownRelayOutboundAccessAction(access: OutboundAccess): string {
  return (
    `${capitalized(outboundAccessStep(access))}. If this host already ` +
    "has that access, check that the url names the relay's address " +
    `and port, ${RUN_AGAIN}`
  );
}

/** What to do about a failed enrollment, by its {@link registrarRemedy}. */
function enrollmentFailedAction(
  outcome: Extract<RelayCheckEnrollment["outcome"], { kind: "failed" }>,
): string {
  const remedy = registrarRemedy(outcome);
  return remedy.kind === "openOutboundAccess"
    ? `${outboundAccessAction(remedy)} ${ENROLLMENT_FAILED_CONSEQUENCE}`
    : ENROLLMENT_FAILED_ACTION;
}

/**
 * The check line of the enrollment. A failed one is a `warn`: the enrollment
 * serves the relay a run allocates on, whose own line has the consequence.
 */
function enrollmentCheckRecord(
  enrollment: RelayCheckEnrollment,
): DoctorCheckRecord {
  const { registrar, outcome } = enrollment;
  if (outcome.kind === "enrolled")
    return withHeadline({
      id: ENROLLMENT_CHECK_ID,
      status: "ok",
      registrar,
      ...(outcome.lapsesAt !== null && { lapses_at: outcome.lapsesAt }),
    });
  return withHeadline(
    {
      id: ENROLLMENT_CHECK_ID,
      status: "warn",
      meaning: ENROLLMENT_FAILED_MEANING,
      action: enrollmentFailedAction(outcome),
      registrar,
      remedy: registrarRemedy(outcome),
    },
    { registrarAnswer: outcome.detail },
  );
}

/** The check line of a registrar a run of the configuration does not enroll at. */
function registrarNotContactedRecord(plan: RelayCheckPlan): DoctorCheckRecord {
  const registrar = plan.registrar?.url;
  if (registrar === undefined)
    throw new InternalConsistencyError(
      "registrarNotContactedRecord: the configuration names no registrar",
    );
  return withHeadline({
    id: ENROLLMENT_CHECK_ID,
    status: "skipped",
    meaning:
      "a run of this configuration does not enroll at this registrar, " +
      `because ${registrarNotContactedReason(plan)}, so the check does ` +
      "not contact it.",
    registrar,
  });
}

/**
 * The enrollment made before the check where a run enrolls on `target`'s
 * account, and so where its outcome bears on that url; a run that dials the
 * invitation's WebSocket relay enrolls for that relay alone.
 */
function enrollmentCovering(
  target: RelayCheckContact,
  enrollment: RelayCheckEnrollment | undefined,
): RelayCheckEnrollment | undefined {
  return target.enrollsAtInvitationRegistrar ? enrollment : undefined;
}

function causeNotReportedMeaning(
  target: RelayCheckContact,
  runEnrollment: RelayCheckEnrollment | undefined,
): string {
  const { server } = target;
  const meaning = TURN_RELAY_CAUSE_NOT_REPORTED_MEANING;
  if (server.credential !== undefined) return meaning;
  const enrollment = enrollmentCovering(target, runEnrollment);
  if (enrollment !== undefined)
    return enrollment.outcome.kind === "enrolled"
      ? meaning
      : `${meaning} The likely cause is the failed enrollment ` +
          `above: ${RELAY_REFUSES_UNTIL_ENROLLED_AT_REGISTRAR}`;
  if (server.source === "invitation")
    return `${meaning} ${INVITATION_RELAY_REFUSES_UNTIL_ENROLLED}`;
  return `${meaning} ${OWN_RELAY_REFUSES_UNTIL_ENROLLED}`;
}

/** The error codes of a TURN relay refusing the credential (RFC 8656). */
export const TURN_CREDENTIAL_REFUSED_CODES: ReadonlyArray<number> = [401, 441];

export { TURN_SERVER_NOT_REACHED_CODE };

const RUN_AGAIN = "then run this check again.";

/**
 * What a TURN relay that refused the credential the check presented means.
 * `enrollMissing` is what `alcove relay enroll` lacks to enroll the
 * configuration, where it does.
 */
function credentialRefusedWords(
  target: RelayCheckTarget,
  runEnrollment: RelayCheckEnrollment | undefined,
  enrollMissing: RelayEnrollMissing | undefined,
): RelayCheckWords {
  const { server, mintedBy } = target;
  if (mintedBy !== undefined) {
    const name = TURN_PROVIDER_NAMES[mintedBy];
    return {
      meaning:
        "the relay answered and refused the username and credential " +
        `${name} minted for this check, as it mints them for a run.`,
      action:
        `Check the connection.turn entry with provider: ${mintedBy}, and ` +
        `the TURN key its key_id names in your ${name} account, ${RUN_AGAIN}`,
    };
  }
  if (server.credential !== undefined)
    return {
      meaning:
        "the relay answered and refused the username and credential the " +
        "check presented, the ones a run presents there.",
      action: `Check the username and credential configured for this relay, ${RUN_AGAIN}`,
    };
  const refused =
    "the relay answered and refused the credential derived from the " +
    "exchange's shared secret, the one a run presents there.";
  const enrollment = enrollmentCovering(target, runEnrollment);
  if (enrollment !== undefined)
    return enrollment.outcome.kind === "enrolled"
      ? {
          meaning:
            `${refused} The enrollment above succeeded, so the cause is at ` +
            "the relay.",
          action:
            "Run this check again. If the relay still refuses the " +
            "credential, ask your partner whether the relay their " +
            "invitation names is working.",
        }
      : {
          meaning:
            `${refused} The likely cause is the failed enrollment above: ` +
            RELAY_REFUSES_UNTIL_ENROLLED_AT_REGISTRAR,
          action:
            "Run this check again. If the relay still refuses the " +
            "credential, ask your partner whether the relay registrar " +
            "their invitation names is up, since either of you enrolling " +
            "the exchange there lets the relay accept it.",
        };
  if (server.source === "invitation")
    return partnerEnrollRelayKeyWords(
      `${refused} ${INVITATION_RELAY_REFUSES_UNTIL_ENROLLED}`,
      "run this check again.",
    );
  return {
    meaning: `${refused} ${OWN_RELAY_REFUSES_UNTIL_ENROLLED}`,
    action: ownRelayEnrollAction(enrollMissing?.words),
  };
}

/**
 * What a TURN relay this host did not reach means. The step is opening
 * outbound access to it, and at a relay of one's own, checking its url too,
 * each before running the check again.
 */
function serverNotReachedWords(target: RelayCheckTarget): RelayCheckWords {
  const { transport, server } = target;
  const access = turnRelayOutboundAccess(server.url);
  const checkUrl =
    "Check that this host can reach the relay and that the url names " +
    `its address and port, ${RUN_AGAIN}`;
  const reach =
    access === undefined
      ? checkUrl
      : server.source === "invitation"
        ? outboundAccessAction(access)
        : ownRelayOutboundAccessAction(access);
  return transport === "tls"
    ? {
        meaning:
          "nothing on this host reached this relay, or the relay presented " +
          "a TLS certificate that does not verify on this host; the two are " +
          "reported alike, so the check cannot tell which.",
        action: `${reach} If this network intercepts TLS, ${TRUST_THE_NETWORK_CA}.`,
      }
    : {
        meaning:
          "nothing on this host reached this relay: the network blocked " +
          "it, or nothing answered at that address and port.",
        action: reach,
      };
}

/**
 * What a TURN relay's answer to the gathering says: it gave a relay address
 * (`gathered`), refused the credential (`credentialRefused`), was not reached
 * (`notReached`), or gave none and named no cause the check reports
 * (`causeNotReported`). Only the numeric codes are read: the event's text is
 * the relay's.
 */
export type TurnAnswerCause =
  "gathered" | "credentialRefused" | "notReached" | "causeNotReported";

/** The {@link TurnAnswerCause} of `answer`. */
export function turnAnswerCause(answer: RelayCandidateAnswer): TurnAnswerCause {
  if (answer.gathered) return "gathered";
  const { errorCodes } = answer;
  if (errorCodes.some((code) => TURN_CREDENTIAL_REFUSED_CODES.includes(code)))
    return "credentialRefused";
  if (errorCodes.includes(TURN_SERVER_NOT_REACHED_CODE)) return "notReached";
  return "causeNotReported";
}

/**
 * What the gathering's error codes say about a relay that gave no relay
 * candidate, or `undefined` where they name no cause the check reports.
 */
function turnFailureWords(
  target: RelayCheckTarget,
  answer: RelayCandidateAnswer,
  enrollment: RelayCheckEnrollment | undefined,
  enrollMissing: RelayEnrollMissing | undefined,
): RelayCheckWords | undefined {
  switch (turnAnswerCause(answer)) {
    case "credentialRefused":
      return credentialRefusedWords(target, enrollment, enrollMissing);
    case "notReached":
      return serverNotReachedWords(target);
    default:
      return undefined;
  }
}

/**
 * The check record of the relay a run allocates on, given what it answered
 * the gathering, the enrollment made before it was asked, if any, and
 * whether the run also dials a WebSocket relay.
 */
function relayCheckRecord(
  target: RelayCheckTarget,
  answer: RelayCandidateAnswer,
  context: RelayRemedyContext,
  boundMs: number = RELAY_CHECK_BOUND_MS,
  enrollment?: RelayCheckEnrollment,
  dialsWebSocketRelay = false,
): DoctorCheckRecord {
  const id = "turn_1";
  const { server, transport } = target;
  const cause = turnAnswerCause(answer);
  if (cause === "gathered")
    return withHeadline({ id, status: "ok", url: server.url, transport });
  const remedy = turnRelayRemedy(target, cause, context);
  const words = turnFailureWords(
    target,
    answer,
    enrollment,
    context.enrollMissing,
  ) ?? {
    meaning: causeNotReportedMeaning(target, enrollment),
    action: turnRelayCauseNotReportedAction(
      server.source === "invitation" || target.enrollsAtInvitationRegistrar,
    ),
  };
  const withLineBelow = (text: string): string =>
    dialsWebSocketRelay ? `${text} ${WEBSOCKET_RELAY_LINE_BELOW}` : text;
  const partnerStep =
    words.partnerStep === undefined
      ? undefined
      : { ...words.partnerStep, then: withLineBelow(words.partnerStep.then) };
  return withHeadline(
    {
      id,
      status: "fail",
      meaning: words.meaning,
      action:
        partnerStep === undefined
          ? withLineBelow(words.action)
          : partnerStepSentence(partnerStep),
      ...(partnerStep === undefined ? {} : { partnerStep }),
      url: server.url,
      transport,
      ...(cause === "notReached" && { outcome: "not_reached" as const }),
      ...(cause === "credentialRefused" && {
        outcome: "not_admitted" as const,
      }),
      remedy,
    },
    { boundMs },
  );
}

const LATER_URL_NOT_CONTACTED_MEANING =
  `a run of this configuration does not contact this relay: ` +
  `${LATER_TURN_URL_NOT_CONTACTED}, so the check does not ask it.`;

/** What to do about a later url the check did not contact. */
export const NOT_CONTACTED_ACTION =
  "If this relay should be the one a run allocates on, list it first under " +
  "connection.turn and run this check again.";

/**
 * Why a run does not contact a later url a provider's answer listed. It
 * takes no action: a provider entry names no url to reorder.
 */
export function laterMintedUrlNotContactedMeaning(
  provider: TurnProviderEntry["provider"],
): string {
  return (
    `a run of this configuration does not contact this relay: ` +
    `${LATER_TURN_URL_NOT_CONTACTED}, and it lists another url from ` +
    `${TURN_PROVIDER_NAMES[provider]}'s answer first, so the check does not ` +
    "ask it."
  );
}

function laterUrlRecord(
  server: RelayCheckLaterUrl,
  index: number,
): DoctorCheckRecord {
  const id = `turn_${index + 2}`;
  return withHeadline({
    id,
    status: "skipped",
    ...(server.mintedBy === undefined
      ? {
          meaning: LATER_URL_NOT_CONTACTED_MEANING,
          action: NOT_CONTACTED_ACTION,
        }
      : { meaning: laterMintedUrlNotContactedMeaning(server.mintedBy) }),
    url: server.url,
    transport: turnUrlTransport(server.url),
  });
}

/** What a WebSocket relay's refusal of the proof means, and what to do. */
function webSocketRefusalWords(
  relay: RelayCheckWebSocketRelay,
  refusal: Extract<WebSocketRelayAnswer, { outcome: "not_admitted" }>,
  enrollment: RelayCheckEnrollment | undefined,
  enrollMissing: RelayEnrollMissing | undefined,
): RelayCheckWords {
  return webSocketRelayRefusalWords(refusal.closeCode, {
    ...(enrollMissing !== undefined && { enrollNeeds: enrollMissing.words }),
    fromInvitation: relay.source === "invitation",
    enrollsAtInvitationRegistrar: relay.enrollsAtInvitationRegistrar,
    partnersUnderInvitationExchangeId: relay.partnersUnderInvitationExchangeId,
    enrollmentFailed:
      enrollment !== undefined &&
      enrollment.outcome.kind !== "enrolled" &&
      relay.enrollsAtInvitationRegistrar,
    ...(refusal.proofRemadeOnRelayClock !== undefined && {
      proofRemadeOnRelayClock: refusal.proofRemadeOnRelayClock,
    }),
  });
}

const WEBSOCKET_NOT_REACHED_MEANING = WEBSOCKET_RELAY_NOT_REACHED_MEANING;

const WEBSOCKET_NOT_REACHED_ACTION = WEBSOCKET_RELAY_NOT_REACHED_ACTION;

/**
 * What to do about an invitation's WebSocket relay whose host name did not
 * resolve or that gave no answer: opening outbound access fixes neither.
 */
const ASK_PARTNER_ABOUT_RELAY =
  "Ask your partner whether the relay their invitation names is up and its " +
  `url is right, ${RUN_AGAIN}`;

/**
 * The check record of the WebSocket relay at `position` (from 1) a run dials,
 * given what the relay answered and the enrollment made before it was asked,
 * if any.
 */
function webSocketRelayCheckRecord(
  relay: RelayCheckWebSocketRelay,
  position: number,
  answer: WebSocketRelayAnswer,
  context: RelayRemedyContext,
  boundMs: number = RELAY_CHECK_BOUND_MS,
  enrollment?: RelayCheckEnrollment,
): DoctorCheckRecord {
  const id = webSocketRelayCheckId(position);
  const { url } = relay;
  if (answer.outcome === "admitted")
    return withHeadline({ id, status: "ok", url, outcome: "admitted" });
  const remedy = webSocketRelayRemedy(relay, answer, context);
  switch (answer.outcome) {
    case "not_admitted":
      return withHeadline({
        id,
        status: "fail",
        ...webSocketRefusalWords(
          relay,
          answer,
          enrollment,
          context.enrollMissing,
        ),
        url,
        outcome: "not_admitted",
        close_code: answer.closeCode,
        remedy,
      });
    case "certificate_not_verified":
      return withHeadline({
        id,
        status: "fail",
        meaning:
          "the relay presented a TLS certificate that does not verify on " +
          "this host, as one does where the network intercepts TLS.",
        action:
          `If this network intercepts TLS, ${TRUST_THE_NETWORK_CA}, ` +
          `${RUN_AGAIN} Otherwise ${askAboutRelayCertificate(
            relay.source === "invitation" ||
              relay.enrollsAtInvitationRegistrar ||
              relay.partnersUnderInvitationExchangeId,
          )}`,
        url,
        outcome: "certificate_not_verified",
        remedy,
      });
    case "unexpected_message":
      return withHeadline({
        id,
        status: "fail",
        ...webSocketRelayUnexpectedMessageWords(relay.source === "invitation"),
        url,
        outcome: "unexpected_message",
        remedy,
      });
    case "not_reached": {
      const reach =
        remedy.kind === "openOutboundAccess"
          ? relay.source === "invitation"
            ? outboundAccessAction(remedy)
            : ownRelayOutboundAccessAction(remedy)
          : remedy.kind === "askPartner"
            ? ASK_PARTNER_ABOUT_RELAY
            : WEBSOCKET_NOT_REACHED_ACTION;
      return withHeadline(
        {
          id,
          status: "fail",
          meaning: answer.certificateNotChecked
            ? `${WEBSOCKET_NOT_REACHED_MEANING} This run has Node's ` +
              "environment proxying turned on, so the relay's TLS " +
              "certificate was not checked."
            : WEBSOCKET_NOT_REACHED_MEANING,
          action: answer.certificateNotChecked
            ? `${reach} If a proxy intercepts TLS, ${TRUST_THE_NETWORK_CA}.`
            : reach,
          url,
          outcome: "not_reached",
          remedy,
        },
        { boundMs },
      );
    }
  }
}

/**
 * What the relays of a plan answered: the TURN relay a run allocates on,
 * where the plan contacts one, and each WebSocket relay, in the plan's order.
 */
export interface RelayAnswers {
  turn?: RelayCandidateAnswer;
  websocket: WebSocketRelayAnswer[];
}

/**
 * Ask the relay a run allocates on and every WebSocket relay it dials, at
 * once and under the one bound.
 */
export async function askRelays(
  plan: RelayCheckPlan,
  gather: RelayCandidateGathering,
  boundMs: number = RELAY_CHECK_BOUND_MS,
  askWebSocket: WebSocketRelayAsking = askWebSocketRelay,
): Promise<RelayAnswers> {
  const bound = new AbortController();
  const timer = setTimeout(() => bound.abort(), boundMs);
  try {
    const { contacted } = plan;
    const [turn, websocket] = await Promise.all([
      contacted === undefined
        ? undefined
        : gather(contacted.iceServer, bound.signal),
      Promise.all(
        plan.websocketDials.map((dial) => askWebSocket(dial, bound.signal)),
      ),
    ]);
    return { ...(turn !== undefined && { turn }), websocket };
  } finally {
    clearTimeout(timer);
    bound.abort();
  }
}

/** What {@link runRelayCheck} is handed beside the plan and the gathering. */
export interface RunRelayCheckOptions {
  /** The files the check read, which a `runCommand` remedy names. */
  files: RelayCheckFiles;
  /** `relayEnrollMissing` of the configuration the check read. */
  enrollMissing: RelayEnrollMissing | undefined;
  boundMs?: number;
  /**
   * The enrollment made before the requests, present exactly where the
   * plan's registrar is contacted.
   */
  enrollment?: RelayCheckEnrollment;
  askWebSocket?: WebSocketRelayAsking;
}

/**
 * Ask the relays of `plan` ({@link askRelays}) and report them after the
 * registrar's line, if the configuration names a registrar: the TURN relay's
 * line, a `skipped` line for each later TURN url, then each WebSocket relay's
 * line. Each `fail` or `warn` line has its remedy.
 */
export async function runRelayCheck(
  plan: RelayCheckPlan,
  gather: RelayCandidateGathering,
  options: RunRelayCheckOptions,
): Promise<DoctorReport> {
  const {
    files,
    enrollMissing,
    boundMs = RELAY_CHECK_BOUND_MS,
    enrollment,
    askWebSocket = askWebSocketRelay,
  } = options;
  const context: RelayRemedyContext = { files, enrollMissing };
  if ((plan.registrar?.contacted === true) !== (enrollment !== undefined))
    throw new InternalConsistencyError(
      "runRelayCheck: an enrollment is given exactly where a run enrolls",
    );
  const answers = await askRelays(plan, gather, boundMs, askWebSocket);
  const { contacted } = plan;
  const registrarRecords =
    enrollment !== undefined
      ? [enrollmentCheckRecord(enrollment)]
      : plan.registrar !== undefined
        ? [registrarNotContactedRecord(plan)]
        : [];
  const turnRecords =
    contacted === undefined || answers.turn === undefined
      ? []
      : [
          relayCheckRecord(
            contacted,
            answers.turn,
            context,
            boundMs,
            enrollment,
            plan.websocket.length > 0,
          ),
          ...plan.notContacted.map(laterUrlRecord),
        ];
  return {
    mode: "relay",
    checks: [
      ...registrarRecords,
      ...turnRecords,
      ...plan.websocket.map((relay, index) => {
        const answer = answers.websocket[index];
        if (answer === undefined)
          throw new InternalConsistencyError(
            "runRelayCheck: a WebSocket relay was not asked",
          );
        return webSocketRelayCheckRecord(
          relay,
          index + 1,
          answer,
          context,
          boundMs,
          enrollment,
        );
      }),
    ],
  };
}
