// A partner parked on its next receive is read for an abort frame (see
// `sendAbort`) before the frame is parsed as the one awaited, so it reports
// that the partner ended the exchange, not a schema or decode failure.
import {
  OPTIONAL_CONNECTION_MEMBERS,
  parseOrProtocolError,
} from "./messageConnection.ts";
import {
  ConnectionError,
  PartnerProtocolRefusalError,
  PeerAbortError,
} from "@alcove/errors/errors";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";

import type {
  MessageConnection,
  OptionalConnectionMember,
} from "./messageConnection.ts";

/**
 * The reason a party puts on the abort it sends the partner in place of a set
 * of its own over `MAX_PSI_DECODE_ELEMENTS` (`MAX_SINGLE_PASS_SET_ELEMENTS`
 * for a single-pass set over file-sync) or the partner's stated receive
 * ceiling. A first round the party could not count sends
 * `PSI_SET_REFUSED_ABORT_REASON` instead. A fixed literal, like every abort
 * reason (see `sendAbort`).
 */
export const PSI_SET_TOO_LARGE_ABORT_REASON = "a PSI set is too large to send";

/**
 * The reason a party puts on the abort it sends the partner when its first
 * round, checked against the partner's stated receive ceiling after the terms
 * exchange, refused for any cause other than its size, and when a list of
 * matches it would send is over the bound the partner holds that list to. It
 * states only that the party refused to send.
 */
export const PSI_SET_REFUSED_ABORT_REASON =
  "a PSI set was refused before sending";

/**
 * The abort reason a party sends when the partner's set for a linkage key is
 * larger than this party can process, at the first part of the set
 * (`receivePsiSet`). A fixed literal, as every abort reason must be (see
 * `sendAbort`).
 */
export const PARTNER_SET_OVER_CAPACITY_ABORT_REASON =
  "the partner cannot process a set as large as the one you send for a linkage key";

/**
 * The abort reason a PSI receiver sends when it refuses the partner's
 * response for its length: an element count other than the request's, or
 * more bytes than the request (`abortOnResponseLengthRefusal`). A fixed
 * literal, as every abort reason must be (see `sendAbort`).
 */
export const PSI_RESPONSE_LENGTH_ABORT_REASON =
  "the partner refused a PSI response that is not the length of its request";

/**
 * The abort reason a party sends when its write of the next shared secret
 * failed: the initiator as terms message 3, and the responder as its first
 * frame after it, which the initiator reads past the terms exchange
 * (docs/spec/SHARED_SECRET_ROTATION.md, "The rotation at the terms
 * exchange"). A fixed literal, as every abort reason must be (see
 * `sendAbort`).
 */
export const NEXT_SECRET_STORE_FAILED_ABORT_REASON =
  "the partner could not save the next shared secret";

/**
 * The abort reason an initiator sends when `TermsRotation.partnerStored`
 * throws, as it did on an older build whose drop of the previous shared
 * secret failed. The next secret is saved by then, so it is not
 * {@link NEXT_SECRET_STORE_FAILED_ABORT_REASON}. A fixed literal, as every
 * abort reason must be (see `sendAbort`).
 */
export const PREVIOUS_SECRET_DROP_FAILED_ABORT_REASON =
  "the partner could not remove its previous shared secret";

/**
 * The abort reason a party sends when a fault of its own ends the run past the
 * terms exchange and no authenticated abort marker is armed to say so
 * (`sendLocalFaultAbort`). A fixed literal, as every abort reason must be (see
 * `sendAbort`): it states nothing of what the fault was.
 */
export const LOCAL_FAULT_ABORT_REASON = "the partner's run stopped on a fault";

/**
 * The abort reason a party sends when it could not record the payload
 * receive list the first run filled: its own failure, not the partner's.
 */
export const PAYLOAD_RECEIVE_UNRECORDED_ABORT_REASON =
  "a party could not record the payload columns it receives";

/**
 * The abort reason a party sends when its operator declines the payload
 * columns the partner's terms declare it sends, on a run that holds no list of
 * the columns it receives (`RunExchangeOptions.onPayloadReceiveFill`).
 */
export const PAYLOAD_RECEIVE_NOT_ACCEPTED_REASON =
  "the partner has not accepted the payload columns you send";

/**
 * The abort reason a party sends when asking about the payload columns failed
 * rather than being answered.
 */
export const PAYLOAD_RECEIVE_UNCONFIRMED_ABORT_REASON =
  "a party could not confirm the payload columns it receives";

/**
 * The abort reason a party sends when the caller's step after the terms
 * exchange (`RunExchangeOptions.onTermsExchanged`) threw.
 */
export const TERMS_EXCHANGED_STEP_FAILED_ABORT_REASON =
  "a party could not complete its step after the terms exchange";

/**
 * The abort reason a party sends when the partner presented a `deduplicate`
 * other than the one the invitation this party accepted declared.
 */
export const INVITATION_DEDUPLICATE_DIVERGENCE_ABORT_REASON =
  "partner presented a deduplicate its invitation did not declare";

/**
 * The abort reason a party sends when the two parties' payload-disclosure
 * assertions do not resolve against the agreed terms.
 */
export const PAYLOAD_DISCLOSURE_DIVERGENCE_ABORT_REASON =
  "a party asserts a payload disclosure the agreed linkage terms declare no column for";

/**
 * The abort reason a party sends when a signed receipt would name both
 * parties and one side's agreed terms name no identity.
 */
export const UNNAMED_PARTY_ABORT_REASON =
  "a signed receipt names both parties and one side's agreed terms name no identity";

/**
 * The abort reason a party sends when its own signing certificate does not
 * authorize the identity under which it agreed on the terms.
 */
export const CERTIFICATE_DIVERGENCE_ABORT_REASON =
  "a signing certificate does not authorize the identity under which its holder agreed on the terms";

/**
 * The abort reason a party sends when it could not record the partner
 * fingerprint it pinned on a first contact: its own failure, not the
 * partner's.
 */
export const PARTNER_CERTIFICATE_UNRECORDED_ABORT_REASON =
  "a party could not record the fingerprint it pinned on this first contact";

/** The abort reason for a partner certificate the wire format does not admit. */
export const PARTNER_CERTIFICATE_UNREADABLE_ABORT_REASON =
  "a party presented a signing certificate the wire format does not admit";

/** The abort reason for a signing run whose partner presented no certificate. */
export const PARTNER_CERTIFICATE_ABSENT_ABORT_REASON =
  "a party signs receipts and its partner presented no signing certificate";

/** The abort reason for a partner certificate that fails its self-signature. */
export const PARTNER_CERTIFICATE_UNVERIFIED_ABORT_REASON =
  "a party presented a signing certificate that does not verify under its own key";

/**
 * The abort reason for a partner certificate that does not authorize the
 * identity in the partner's agreed terms.
 */
export const PARTNER_CERTIFICATE_UNAUTHORIZED_IDENTITY_ABORT_REASON =
  "a party presented a signing certificate that does not authorize the identity under which its holder agreed on the terms";

/** The abort reason for a partner certificate other than the one pinned. */
export const PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON =
  "a party presented a signing certificate that is not the one its partner pinned";

/**
 * Every reason a party can put on an abort past the terms exchange. Each entry
 * is a single string literal, so its type is that literal and `sendAbort`
 * refuses at compile time any reason not listed here.
 */
export const ABORT_REASONS_AFTER_TERMS = [
  PSI_SET_TOO_LARGE_ABORT_REASON,
  PSI_SET_REFUSED_ABORT_REASON,
  PARTNER_SET_OVER_CAPACITY_ABORT_REASON,
  PSI_RESPONSE_LENGTH_ABORT_REASON,
  NEXT_SECRET_STORE_FAILED_ABORT_REASON,
  PREVIOUS_SECRET_DROP_FAILED_ABORT_REASON,
  LOCAL_FAULT_ABORT_REASON,
  PAYLOAD_RECEIVE_UNRECORDED_ABORT_REASON,
  PAYLOAD_RECEIVE_NOT_ACCEPTED_REASON,
  PAYLOAD_RECEIVE_UNCONFIRMED_ABORT_REASON,
  TERMS_EXCHANGED_STEP_FAILED_ABORT_REASON,
  INVITATION_DEDUPLICATE_DIVERGENCE_ABORT_REASON,
  PAYLOAD_DISCLOSURE_DIVERGENCE_ABORT_REASON,
  UNNAMED_PARTY_ABORT_REASON,
  CERTIFICATE_DIVERGENCE_ABORT_REASON,
  PARTNER_CERTIFICATE_UNRECORDED_ABORT_REASON,
  PARTNER_CERTIFICATE_UNREADABLE_ABORT_REASON,
  PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
  PARTNER_CERTIFICATE_UNVERIFIED_ABORT_REASON,
  PARTNER_CERTIFICATE_UNAUTHORIZED_IDENTITY_ABORT_REASON,
  PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
] as const;

/** One of {@link ABORT_REASONS_AFTER_TERMS}. */
export type AbortReasonAfterTerms = (typeof ABORT_REASONS_AFTER_TERMS)[number];

// The fixed reasons a partner's abort past the terms exchange is matched
// against: those a PSI round sends, the two failed saves of a rotation, the
// two certificate refusals a party fixes by turning signing on or by its
// partner re-pinning, and the refusal of a certificate the partner's version
// cannot read.
const KEPT_ABORT_REASONS: ReadonlyArray<AbortReasonAfterTerms> = [
  PSI_SET_TOO_LARGE_ABORT_REASON,
  PSI_SET_REFUSED_ABORT_REASON,
  PARTNER_SET_OVER_CAPACITY_ABORT_REASON,
  PSI_RESPONSE_LENGTH_ABORT_REASON,
  NEXT_SECRET_STORE_FAILED_ABORT_REASON,
  PREVIOUS_SECRET_DROP_FAILED_ABORT_REASON,
  LOCAL_FAULT_ABORT_REASON,
  PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
  PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
  PARTNER_CERTIFICATE_UNREADABLE_ABORT_REASON,
];

/**
 * What a party states when its partner stopped because it could not read
 * this party's signing certificate. A run on this build checks its own
 * certificate against the parse a partner on this build applies before
 * sending it, so such a refusal comes from a partner on another version of
 * Alcove, for example one that reads only version 1 certificates and refuses a
 * version 2 one.
 */
export const PARTNER_CANNOT_READ_CERTIFICATE_MESSAGE =
  "Your partner stopped the exchange because their version of Alcove " +
  "cannot read your signing certificate. Ask your partner to run the same " +
  "Alcove version as you, then run again.";

/**
 * The abort frame `sendAbort` sends past the terms exchange: the decision and
 * its reasons, and nothing else.
 */
export function decisionOnlyAbortFrame(abortReasons: string[]): {
  decision: "abort";
  abortReasons: string[];
} {
  return { decision: "abort", abortReasons };
}

/**
 * The most bytes an abort frame a party sends past the terms exchange takes:
 * the decision-only frame with the longest of {@link ABORT_REASONS_AFTER_TERMS},
 * as the UTF-8 JSON every transport sends it in. A read gate derived for a
 * smaller frame is held at or above it, so the abort is read rather than
 * refused.
 */
export const MAX_ABORT_FRAME_AFTER_TERMS_BYTES = Math.max(
  ...ABORT_REASONS_AFTER_TERMS.map(
    (reason) =>
      new TextEncoder().encode(JSON.stringify(decisionOnlyAbortFrame([reason])))
        .byteLength,
  ),
);

/**
 * Whether a raw received frame is an abort decision, read off the `decision`
 * discriminant alone.
 */
export function isPartnerAbortFrame(frame: unknown): boolean {
  return (
    typeof frame === "object" &&
    frame !== null &&
    (frame as { decision?: unknown }).decision === "abort"
  );
}

// The one kept abort reason an abort frame states, as this build's own
// constant, or undefined for any other frame: the frame's text is never kept.
function keptAbortReasonOf(frame: unknown): string | undefined {
  const reasons = (frame as { abortReasons?: unknown }).abortReasons;
  if (!Array.isArray(reasons) || reasons.length !== 1) return undefined;
  return KEPT_ABORT_REASONS.find((reason) => reason === reasons[0]);
}

/**
 * Raises {@link PeerAbortError} where `frame` is the partner's abort decision,
 * and returns otherwise. The abort's reasons are partner-written text, compared
 * only against {@link KEPT_ABORT_REASONS}; the error's `partnerReason` holds
 * this build's own constant where one matches, so the error holds no partner
 * byte. A refusal of this party's certificate as absent or divergent also
 * holds its catalog cause, `partner-refused-certificate`, and states that
 * cause's sentence; one as unreadable states
 * {@link PARTNER_CANNOT_READ_CERTIFICATE_MESSAGE} and holds no cause.
 */
export function throwIfPartnerAbort(frame: unknown): void {
  if (!isPartnerAbortFrame(frame)) return;
  const reason = keptAbortReasonOf(frame);
  if (reason === PARTNER_CERTIFICATE_UNREADABLE_ABORT_REASON)
    throw new PeerAbortError(
      undefined,
      reason,
      PARTNER_CANNOT_READ_CERTIFICATE_MESSAGE,
    );
  const certificate =
    reason === PARTNER_CERTIFICATE_ABSENT_ABORT_REASON
      ? "absent"
      : reason === PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON
        ? "divergent"
        : undefined;
  if (certificate === undefined) throw new PeerAbortError(undefined, reason);
  const cause = { kind: "partner-refused-certificate", certificate } as const;
  throw markFailureCause(
    new PeerAbortError(undefined, reason, failureCauseSentence(cause)),
    cause,
  );
}

// A frame this party refused, as opposed to a connection closed or lost.
function isFrameRefusal(error: unknown): boolean {
  return (
    error instanceof ConnectionError &&
    (error.kind === "security" || error.kind === "protocol")
  );
}

/**
 * `error`, or the partner's abort in its place where `error` is `ended`, the
 * failure that ended `conn`, and the abort had arrived before it. Reads and
 * drops the queued frames ahead of the abort, so it is for a run that is over.
 * Each frame passes the checks of `conn`'s layers, and one that fails them
 * ends the reading: a layer's {@link PartnerProtocolRefusalError}, or its
 * `security` or `protocol` `ConnectionError`, is returned, and any other
 * failure returns `error`. Nothing is read where `conn` is still open (`ended`
 * undefined), or where `ended` is itself a `security` or `protocol`
 * `ConnectionError`, which returns `error`.
 */
export async function partnerAbortOrConnectionEnd(
  conn: MessageConnection,
  ended: Error | undefined,
  error: unknown,
): Promise<unknown> {
  if (ended === undefined || error !== ended || isFrameRefusal(ended))
    return error;
  while (conn.nextQueuedMessageBytes?.() !== undefined) {
    let frame: unknown;
    try {
      frame = await conn.receive();
    } catch (refusal) {
      return refusal instanceof PartnerProtocolRefusalError ||
        isFrameRefusal(refusal)
        ? refusal
        : error;
    }
    try {
      throwIfPartnerAbort(frame);
    } catch (abort) {
      return abort;
    }
  }
  return error;
}

/**
 * Parses a frame received past the terms exchange: a partner's abort raises
 * {@link PeerAbortError} (see {@link throwIfPartnerAbort}), and anything else
 * is parsed strictly, a frame that fails the schema raising a `protocol`
 * `ConnectionError`.
 *
 * @param schema - The schema the awaited frame is parsed under.
 * @param frame - The frame as received.
 */
export function parseAfterTerms<T>(
  schema: { parse(value: unknown): T },
  frame: unknown,
): T {
  throwIfPartnerAbort(frame);
  return parseOrProtocolError(schema, frame);
}

// Every member of MessageConnection, the optional ones from their table, so a
// member added there and not forwarded by afterFirstFrameNotAbort fails to
// compile here.
const REQUIRED_CONNECTION_MEMBERS = {
  send: true,
  receive: true,
  close: true,
} as const satisfies Record<
  Exclude<keyof MessageConnection, OptionalConnectionMember>,
  true
>;
const FORWARDED_CONNECTION_MEMBERS = [
  ...Object.keys(REQUIRED_CONNECTION_MEMBERS),
  ...Object.keys(OPTIONAL_CONNECTION_MEMBERS),
];

// Each connection connectionLayer built, mapped to the connection under it.
const innerOfLayer = new WeakMap<MessageConnection, MessageConnection>();

/**
 * A layer over `conn` that replaces `members` and forwards every other member
 * `conn` implements, bound to `conn`. An abort sent on the layer counts as
 * sent on `conn` ({@link connectionAndInners}).
 */
export function connectionLayer(
  conn: MessageConnection,
  members: Partial<MessageConnection>,
): MessageConnection {
  const forwarded: Record<string, unknown> = {};
  for (const name of FORWARDED_CONNECTION_MEMBERS) {
    const member = (conn as unknown as Record<string, unknown>)[name];
    if (typeof member === "function") forwarded[name] = member.bind(conn);
  }
  const layer = {
    ...(forwarded as unknown as MessageConnection),
    ...members,
  };
  innerOfLayer.set(layer, conn);
  return layer;
}

/** `conn`, then each connection under it that {@link connectionLayer} wraps. */
export function connectionAndInners(
  conn: MessageConnection,
): MessageConnection[] {
  const chain = [conn];
  for (
    let inner = innerOfLayer.get(conn);
    inner !== undefined;
    inner = innerOfLayer.get(inner)
  )
    chain.push(inner);
  return chain;
}

/**
 * `conn` with `hook` awaited once, when the first received frame that is not
 * a partner's abort decision arrives, before that frame is returned. Every
 * other member is forwarded unchanged. A throw from `hook` rejects that
 * receive.
 */
export function afterFirstFrameNotAbort(
  conn: MessageConnection,
  hook: () => void | Promise<void>,
): MessageConnection {
  let pending = true;
  return connectionLayer(conn, {
    receive: async (timeoutMs?: number) => {
      const frame = await conn.receive(timeoutMs);
      if (pending && !isPartnerAbortFrame(frame)) {
        pending = false;
        await hook();
      }
      return frame;
    },
  });
}

/**
 * Receives the next frame past the terms exchange and parses it as
 * {@link parseAfterTerms} does.
 */
export async function receiveAfterTerms<T>(
  conn: MessageConnection,
  schema: { parse(value: unknown): T },
): Promise<T> {
  return parseAfterTerms(schema, await conn.receive());
}

/**
 * Best-effort delivery of the abort frame `frame`, recording that `conn` and
 * each connection under it have been sent one. A transport failure coinciding
 * with the abort condition is swallowed: the partner falls back to its own
 * receive timeout, and the caller's subsequent throw -- which holds the real
 * diagnostic -- is always what shows.
 */
export async function sendAbortFrame(
  conn: MessageConnection,
  frame: unknown,
): Promise<void> {
  for (const aborted of connectionAndInners(conn))
    connectionsAborted.add(aborted);
  try {
    await conn.send(frame);
  } catch {
    /* swallow: see doc comment */
  }
}

/**
 * Best-effort delivery of a decision-only abort past the terms exchange, as
 * {@link sendAbortFrame} delivers one. The one reason is typed to
 * {@link ABORT_REASONS_AFTER_TERMS}, so the read gate floor computed over that
 * list admits every frame this sends.
 *
 * Exported for the refusals that fire past the terms exchange, which
 * `runExchange` applies to the terms `exchangeTerms` returned: the
 * invitation-term binding (`assertPresentedDeduplicateMatchesInvitation`)
 * and the receipt bindings (`assertReceiptBindingsOrAbort`), the latter
 * again at the signature swap. Each is one-sided, so without the abort the
 * partner waits out its peer-inactivity budget.
 *
 * Ends the longer wait through a partner's PSI step first: the send waits on
 * the partner, and one that has gone would hold the caller's refusal that long.
 */
export async function sendAbort(
  conn: MessageConnection,
  abortReasons: readonly [AbortReasonAfterTerms],
): Promise<void> {
  conn.setPartnerStepWait?.(undefined);
  await sendAbortFrame(conn, decisionOnlyAbortFrame([...abortReasons]));
}

/**
 * Runs `step`, and where it throws or rejects, sends the partner `reason` as
 * {@link sendAbort} does before the failure propagates. What propagates is
 * always the error `step` raised, whatever becomes of the abort. A `reason`
 * function picks the reason from that error, and sends no abort where it
 * returns `undefined`.
 */
export async function abortOnFailure<T>(
  conn: MessageConnection,
  reason:
    | AbortReasonAfterTerms
    | ((err: unknown) => AbortReasonAfterTerms | undefined),
  step: () => T | Promise<T>,
): Promise<T> {
  try {
    return await step();
  } catch (err) {
    try {
      const abortReason = typeof reason === "function" ? reason(err) : reason;
      if (abortReason !== undefined) await sendAbort(conn, [abortReason]);
    } catch {
      /* swallow: see doc comment */
    }
    throw err;
  }
}

// The connections an abort frame was sent on, so a run's own refusal and the
// teardown of the run it ended do not send two: the partner stops at the first,
// and never reads the second, which close() then waits on.
const connectionsAborted = new WeakSet<MessageConnection>();

/** Whether an abort frame was sent on `conn` or on a layer over it. */
export function abortSentOn(conn: MessageConnection): boolean {
  return connectionsAborted.has(conn);
}

/**
 * Tells a partner parked past the terms exchange that a fault ended this party's
 * run, unless an abort frame already did. Waits for the write at most `maxWaitMs`,
 * since a send waits on the partner reading this party's last message, and a
 * partner that has gone never will. Best-effort, as {@link sendAbort} is.
 */
export async function sendLocalFaultAbort(
  conn: MessageConnection,
  maxWaitMs: number,
): Promise<void> {
  if (abortSentOn(conn)) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    sendAbort(conn, [LOCAL_FAULT_ABORT_REASON]),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, maxWaitMs);
    }),
  ]);
  clearTimeout(timer);
}
