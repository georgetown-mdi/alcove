import * as z from "zod";
import { maxCodeUnits } from "./utils/maxCodeUnits";

import type { HandshakeRole } from "./connection/handshakeRole";
import type { PsiRole } from "./exchange/psiRole";
import type { LinkageTerms, Output } from "./config/linkageTermsSchema";
import type { PresentedHostKey } from "./connection/fileSyncConnection";
import {
  parseLinkageTerms,
  safeParseLinkageTerms,
} from "./config/linkageTermsSchema";
import {
  adoptableWithoutPreparing,
  compareTerms,
  localLinkageKeysDifferingFrom,
  partnerRefusalDifferences,
  refusedTermKinds,
  TERMS_DIFFERENCE_KINDS,
  termsAdoptingPartnerTerms,
  termsDifferenceReason,
  termsReceivingPartnerSend,
} from "./linkageTermsNegotiation";
import type {
  TermsBaselines,
  TermsComparison,
  TermsDelta,
  TermsDifferenceKind,
} from "./linkageTermsNegotiation";
import { SHARED_SECRET_REGEX } from "./config/connection";
import type { ConnectionConfig } from "./config/connection";
import {
  MAX_PSI_DECODE_ELEMENTS,
  MAX_RECORD_COUNT,
} from "./connection/frameSize";
import { fromBase64Url, randomBytes, toBase64Url } from "./utils/crypto";
import { isExpired, sharedSecretUnusableError } from "./auth";
import {
  WRAPPED_ROTATION_VALUE_BYTES,
  deriveNextSecret,
  drawRotationValue,
  importRotationValue,
  unwrapRotationValue,
  wrapRotationValue,
} from "./nextSecret";
import type { NextSecretInputs } from "./nextSecret";
import { rawDecodeErrorDescription } from "./utils/describeDecodeError";
import { redactPrivateKeyMaterial } from "./utils/sanitizeErrorForDisplay";
import {
  errorWithPartnerCauseLinks,
  partnerOriginTextList,
} from "./utils/partnerOriginText";
import type { PartnerOriginTextList } from "./utils/partnerOriginText";
import { boundedArray } from "./utils/boundedArray";
import { PROTOCOL_VERSION } from "./versionHello";
import {
  ConnectionError,
  InternalConsistencyError,
  PartnerProtocolRefusalError,
  ProtocolRefusalError,
} from "./errors";
import type { OlderVersionSide } from "./errors";
import { annotate, annotationKey, annotationOf } from "./failureAnnotation";
import {
  receiveParsed,
  parseOrProtocolError,
  type MessageConnection,
} from "./connection/messageConnection";
import {
  boundedWireCertificateSchema,
  boundedWireSuccessionSchema,
} from "./records/signingIdentity";
import {
  connectionAndInners,
  decisionOnlyAbortFrame,
  NEXT_SECRET_STORE_FAILED_ABORT_REASON,
  receiveAfterTerms,
  LOCAL_FAULT_ABORT_REASON,
  type AbortReasonAfterTerms,
} from "./partnerAbortFrame";

import type {
  SigningCertificate,
  SuccessionStatement,
} from "./records/signingIdentity";

// --- Message schemas ---------------------------------------------------------

// Upper bound on the COUNT of partner-supplied abort reasons. A real abort
// holds a handful of reasons or one parse-failure string, so 256 is far above
// any real list. Without the bound, a large array of invalid entries would
// make Zod throw building its error string from every issue. boundedArray
// gates the count before per-element validation.
const MAX_ABORT_REASONS = 256;

// The optional `hostKey` advertisement on the terms message, for cross-party
// host-key reconciliation (docs/spec/SFTP_CONNECTION.md, Cross-party
// fingerprint reconciliation). The bounds below are defense-in-depth, far
// above any real value. hostKeyField is fail-soft: a malformed or over-bound
// advertisement is read as absent, never aborting the linkage, and tagged
// `malformed` (TermsExchangeResult.partnerHostKeyMalformed).
const hostKeyAdvertisement = z.object({
  fingerprint: z.string().check(maxCodeUnits(100)),
  keyType: z.string().check(maxCodeUnits(64)),
});

/**
 * Classification of the partner's fail-soft `hostKey` advertisement after
 * parsing: `value` is the validated host key, present only when the field was on
 * the wire and well-formed; `malformed` is `true` only when the field was
 * present but failed validation. An absent field and a well-formed value both
 * report `malformed: false`, and `value` is `undefined` whenever `malformed` is
 * `true`.
 */
interface HostKeyAdvertisementParse {
  value: PresentedHostKey | undefined;
  malformed: boolean;
}

const hostKeyField = z
  .unknown()
  .optional()
  .transform((raw): HostKeyAdvertisementParse => {
    // No advertisement to classify: an omitted field and an explicit `null`
    // (JSON's representation of "no value") both arrive as the benign
    // no-host-key case, not a malformed attempt to advertise one -- a
    // conforming party that observed no host key omits the field entirely
    // (see the send-side spread in exchangeTerms).
    if (raw === undefined || raw === null)
      return { value: undefined, malformed: false };
    // Present and non-null but failing validation (wrong shape or
    // over-bound) is a malformed advertisement, reachable only from a
    // non-conforming or future-versioned peer.
    const parsed = hostKeyAdvertisement.safeParse(raw);
    return parsed.success
      ? { value: parsed.data, malformed: false }
      : { value: undefined, malformed: true };
  });

/**
 * Classification of the partner's `certificate` advertisement after the
 * bounded wire parse: `value` is the shape-validated certificate, present only
 * when the field was on the wire and within bounds; `malformed` is `true` only
 * when the field was present but failed that parse. An absent field and a
 * well-formed value both report `malformed: false`, and `value` is `undefined`
 * whenever `malformed` is `true`.
 */
interface CertificateAdvertisementParse {
  value: SigningCertificate | undefined;
  malformed: boolean;
}

// Unlike the fail-soft host-key advertisement above, a present-but-invalid
// certificate is reported as malformed for the caller to refuse on: the value
// is the trust anchor a receipt rests on. The bounded wire schema runs at this
// parse, so every partner-controlled field is length-capped before any
// fingerprint or signature work touches it (docs/spec/SIGNED_RECEIPT.md,
// "Signing identity and certificate pinning").
const certificateField = z
  .unknown()
  .optional()
  .transform((raw): CertificateAdvertisementParse => {
    // An omitted field and an explicit `null` (JSON's representation of "no
    // value") are both the benign "this party is not signing" case, not a
    // malformed attempt to advertise a certificate -- a conforming party that
    // will not sign omits the field entirely (see the send-side spread in
    // exchangeTerms).
    if (raw === undefined || raw === null)
      return { value: undefined, malformed: false };
    const parsed = boundedWireCertificateSchema.safeParse(raw);
    return parsed.success
      ? { value: parsed.data, malformed: false }
      : { value: undefined, malformed: true };
  });

/** Classification of the partner's `succession` statement after the bounded
 * wire parse, on the pattern of {@link CertificateAdvertisementParse}. */
interface SuccessionAdvertisementParse {
  value: SuccessionStatement | undefined;
  malformed: boolean;
}

// The partner's succession statement, bounded at this parse as the
// certificate is. A malformed one is reported rather than refused here: it is
// read only where the presented certificate diverges from the pin, and there
// it is refused as that divergence (docs/spec/SIGNED_RECEIPT.md, "The
// succession statement").
const successionField = z
  .unknown()
  .optional()
  .transform((raw): SuccessionAdvertisementParse => {
    if (raw === undefined || raw === null)
      return { value: undefined, malformed: false };
    const parsed = boundedWireSuccessionSchema.safeParse(raw);
    return parsed.success
      ? { value: parsed.data, malformed: false }
      : { value: undefined, malformed: true };
  });

// Each party's declared record count, which rides the terms-exchange envelope
// and feeds the role decision and every derived single-pass bound
// (docs/spec/PROTOCOL.md, "The counts ride the terms exchange"). The
// `.max(MAX_RECORD_COUNT)` bound is what keeps those bounds' products exact,
// not input hygiene, so it is not relaxed without re-deriving them
// (connection/frameSize.ts).
/** @internal exported for the record-count decode-bound test. */
export const recordCountField = z
  .number()
  .int()
  .nonnegative()
  .max(MAX_RECORD_COUNT);

// Each party's receive ceiling: the most values one PSI set it receives may
// hold, stated on the terms-exchange envelope so the partner holds every set
// it sends to it (docs/spec/PROTOCOL.md, "The receive ceiling"). No party can
// receive more than the protocol's per-set maximum, and a ceiling of no values
// admits no round at all.
/** @internal exported for the receive-ceiling bound tests. */
export const receiveCeilingField = z
  .number()
  .int()
  .min(1)
  .max(MAX_PSI_DECODE_ELEMENTS);

/**
 * The operator-facing diagnosis reported -- and sent to the partner as the
 * abort reason -- when a partner's terms frame states any protocol version
 * but the one the run negotiated. It must stay a fixed literal holding
 * nothing the partner authored, and must read correctly from either side,
 * since both parties report it.
 *
 * @internal exported for the protocol-version check tests.
 */
export const PROTOCOL_VERSION_MISMATCH_MESSAGE =
  "the partner is running an incompatible Alcove version; both parties must " +
  "run the same version";

// The initiator's opening terms frame. Every field beside `linkageTerms` is
// per-party envelope metadata rather than an agreed term, so none of it enters
// the canonical/agreed-terms hash; what each one is for is in
// docs/spec/PROTOCOL.md ("The counts ride the terms exchange", "The receive
// ceiling", "Withholding the sender's table from a blind helper", and
// "Protocol-version reconcile at the terms exchange").
//
// Two optionality choices this schema fixes. `disclosesPayload` is optional
// even though the production caller always passes a definite boolean, and
// the payload-disclosure resolution reads an absent value as an assertion
// of disclosure: a non-conforming peer that omits it can never drive the
// blind path against a helper that needs its table, and against a party
// whose agreed terms declare an empty `payload.receive` it is refused
// before any round, as an asserted disclosure would be. `recordCount` is
// required here because this frame is never an abort, so a missing count
// is a clean decode failure rather than an unenforced assumption, and
// `receiveCeiling` is required for the same reason.
const termsMessage = z.object({
  linkageTerms: z.unknown(),
  recordCount: recordCountField,
  receiveCeiling: receiveCeilingField,
  // Read as `unknown` and optional so every non-matching value reaches
  // checkProtocolVersion rather than throwing a generic parse error; the
  // check refuses an absent version itself, ahead of this parse.
  protocolVersion: z.unknown().optional(),
  save: z.boolean().optional(),
  disclosesPayload: z.boolean().optional(),
  hostKey: hostKeyField,
  certificate: certificateField,
  succession: successionField,
});

/**
 * A terms-exchange abort's reasons as decoded: each reason equal to a
 * {@link termsDifferenceReason} as the term it names, and every other reason
 * as partner-chosen text. `changeNotAccepted` is whether one reason equals
 * {@link TERMS_CHANGE_NOT_ACCEPTED_REASON}; that reason stays in `others`.
 */
interface PartnerAbortReasons {
  differingTerms: TermsDifferenceKind[];
  changeNotAccepted: boolean;
  others: PartnerOriginTextList;
}

const TERMS_DIFFERENCE_BY_REASON: ReadonlyMap<string, TermsDifferenceKind> =
  new Map(
    TERMS_DIFFERENCE_KINDS.map((kind) => [termsDifferenceReason(kind), kind]),
  );

function partnerAbortReasons(reasons: string[]): PartnerAbortReasons {
  const differingTerms: TermsDifferenceKind[] = [];
  const others: string[] = [];
  for (const reason of reasons) {
    const kind = TERMS_DIFFERENCE_BY_REASON.get(reason);
    if (kind === undefined) others.push(reason);
    else if (!differingTerms.includes(kind)) differingTerms.push(kind);
  }
  return {
    differingTerms,
    changeNotAccepted: reasons.includes(TERMS_CHANGE_NOT_ACCEPTED_REASON),
    others: partnerOriginTextList(others),
  };
}

// Branded at the decode, so a reason reaches the operator only behind the
// label errorWithPartnerCauseLinks puts on it (utils/partnerOriginText.ts):
// the reasons are partner-written free text, and a plain `string[]` leaves
// every composition site free to join them into first-party copy, where one
// reason's planted marker or unbounded length spends the display budget the
// sentence beside it needs. A reason naming a differing term is kept as this
// build's own kind instead, and the text is dropped.
const abortReasonsField = boundedArray(
  z.string(),
  MAX_ABORT_REASONS,
  `abortReasons must not exceed ${MAX_ABORT_REASONS} entries`,
)
  .transform(partnerAbortReasons)
  .optional();

// `recordCount` is optional here (unlike message 1) because this frame
// doubles as the responder's abort frame, which holds no role metadata --
// the same reason `save` is not spread onto an abort (see sendTermsAbort). On a
// `proceed` decision the initiator enforces its presence; on an `abort`
// the exchange ends before the count is ever read. `receiveCeiling` is
// optional for the same reason.
const termsWithDecisionMessage = z.object({
  linkageTerms: z.unknown(),
  decision: z.enum(["proceed", "abort"]),
  abortReasons: abortReasonsField,
  recordCount: recordCountField.optional(),
  receiveCeiling: receiveCeilingField.optional(),
  protocolVersion: z.unknown().optional(), // read as unknown; see termsMessage
  save: z.boolean().optional(),
  disclosesPayload: z.boolean().optional(), // per-party payload-intent; see termsMessage
  hostKey: hostKeyField,
  certificate: certificateField,
  succession: successionField,
  // Read as unknown so a missing or malformed value is answered with an abort
  // rather than failing the parse (see nextSecretFromTermsReply).
  responderValue: z.unknown().optional(),
});

const decisionMessage = z.object({
  decision: z.enum(["proceed", "abort"]),
  abortReasons: abortReasonsField,
});

/**
 * Every envelope field each terms-exchange slot admits, read off the schemas
 * above rather than restated, so a field added to one appears here with no second
 * edit. The conformance vectors pin the frames each slot actually emits and hold
 * their union to this, which is what keeps a newly added field from riding the
 * wire with nothing pinning it.
 *
 * @internal exported for the terms-envelope conformance vectors.
 */
export const TERMS_ENVELOPE_FIELDS: Readonly<Record<string, Array<string>>> = {
  "message 1": Object.keys(termsMessage.shape),
  "message 2": Object.keys(termsWithDecisionMessage.shape),
  "message 3": Object.keys(decisionMessage.shape),
};

// The dedicated frame that holds a freshly generated shared secret from the
// initiator to the responder during a both-parties `--save` bootstrap (see
// exchangeBootstrapSecret). The token format is pinned to
// SHARED_SECRET_REGEX -- a base64url-encoded 32-byte value -- so it is
// byte-for-byte the persistent secret that authenticateConnection rotates
// to and saveKeyFile persists; a malformed value is a `protocol`
// ConnectionError on the responder.
const sharedSecretMessage = z.object({
  sharedSecret: z.string().regex(SHARED_SECRET_REGEX),
});

// The abort both slots of the terms exchange throw: a first-party sentence,
// with each of the partner's free-text reasons labelled and bounded on the
// cause links behind it, so a reason can neither delete the sentence nor spend
// another reason's display budget. Where the partner names terms that differ,
// the sentence states them as this party's own comparison of the two terms
// documents words them (`partnerRefusalDifferences`), each value delimited and
// redacted where it is composed, as this party's own refusal is.
const PARTNER_ABORT_MESSAGE =
  "Your partner stopped the exchange at the linkage terms";
const PARTNER_TERMS_REFUSAL_MESSAGE =
  "Your partner stopped the exchange because the linkage terms differ";
const PARTNER_ABORT_REASON_LABEL = "reason your partner gave: ";

/**
 * The error for a partner's abort at the terms exchange. `presented` is the
 * terms this party sent the partner, and `partnerTerms` the partner's, where
 * this party has them.
 */
const partnerAbortError = (
  reasons: PartnerAbortReasons | undefined,
  presented: LinkageTerms,
  partnerTerms: LinkageTerms | undefined,
): ProtocolRefusalError => {
  if (reasons === undefined)
    return new ProtocolRefusalError(PARTNER_ABORT_MESSAGE);
  const message =
    reasons.differingTerms.length === 0
      ? PARTNER_ABORT_MESSAGE
      : `${PARTNER_TERMS_REFUSAL_MESSAGE}: ${partnerRefusalDifferences(
          reasons.differingTerms,
          presented,
          partnerTerms,
        ).join("; ")}`;
  const { cause } = errorWithPartnerCauseLinks(
    message,
    PARTNER_ABORT_REASON_LABEL,
    reasons.others,
  );
  const error = new ProtocolRefusalError(
    message,
    cause === undefined ? undefined : { cause },
  );
  if (reasons.differingTerms.length === 0 && !reasons.changeNotAccepted)
    return error;
  markTermsDifferenceRefusal(error, "partner");
  if (partnerTerms !== undefined)
    markDifferingLocalKeys(error, presented, partnerTerms);
  return error;
};

/**
 * Which party stopped the exchange over a difference in the linkage terms:
 * `"this-party"` where this party's own comparison refused the partner's
 * terms, `"partner"` where the partner's abort named the terms that differ or
 * stated {@link TERMS_CHANGE_NOT_ACCEPTED_REASON}.
 */
export type TermsDifferenceRefusedBy = "this-party" | "partner";

const TERMS_DIFFERENCE_REFUSED_BY = annotationKey<TermsDifferenceRefusedBy>(
  "terms difference refused by",
);

function markTermsDifferenceRefusal<E extends object>(
  error: E,
  refusedBy: TermsDifferenceRefusedBy,
): E {
  return annotate(error, TERMS_DIFFERENCE_REFUSED_BY, refusedBy);
}

/**
 * Which party stopped the exchange over a difference in the linkage terms,
 * read along `error`'s cause chain, or `undefined` for any other failure. Each
 * app states its own next step for it, since only the app knows which command
 * or control settles the terms with the partner.
 */
export function termsDifferenceRefusedBy(
  error: unknown,
): TermsDifferenceRefusedBy | undefined {
  return annotationOf(error, TERMS_DIFFERENCE_REFUSED_BY);
}

const TERMS_DIFFERENCE_LOCAL_KEYS = annotationKey<ReadonlyArray<string>>(
  "terms difference local keys",
);

function markDifferingLocalKeys<E extends object>(
  error: E,
  local: LinkageTerms,
  partner: LinkageTerms,
): E {
  return annotate(
    error,
    TERMS_DIFFERENCE_LOCAL_KEYS,
    localLinkageKeysDifferingFrom(local, partner),
  );
}

/**
 * The names of this party's own linkage keys its partner does not declare
 * alike, recorded on a refusal over a difference in the linkage terms where
 * this party held both terms documents, or `undefined` where it did not or
 * `error` is no such refusal. Only this party's names are recorded, so an app
 * can tie a refusal to its own columns without quoting the partner's terms.
 */
export function termsDifferenceLocalKeys(
  error: unknown,
): ReadonlyArray<string> | undefined {
  return annotationOf(error, TERMS_DIFFERENCE_LOCAL_KEYS);
}

// --- Terms exchange ----------------------------------------------------------

/**
 * A terms exchange refused because the partner's terms differ from this
 * party's and the difference was not taken on: {@link delta} states how the
 * two differ.
 */
export class TermsChangeRefusedError extends ProtocolRefusalError {
  /** How the partner's terms differ from this party's. */
  readonly delta: TermsDelta;

  constructor(message: string, delta: TermsDelta) {
    super(message);
    this.name = "TermsChangeRefusedError";
    this.delta = delta;
  }
}

/**
 * The abort reason a party sends when it does not take on the partner's
 * changed terms. A fixed literal: the frame is a disclosure to the partner.
 */
export const TERMS_CHANGE_NOT_ACCEPTED_REASON =
  "the partner has not accepted your changed linkage terms";

/**
 * A difference in the partner's terms that this party can take on and run
 * under, handed to {@link TermsChangeOptions.onTermsChange}.
 */
export interface TermsChange {
  /** How the partner's terms differ from this party's. */
  delta: TermsDelta;
  /** The partner's terms as they crossed the wire. */
  partnerTerms: LinkageTerms;
  /** This party's terms with the partner's taken on. */
  adoptedTerms: LinkageTerms;
  /**
   * Whether this run can continue under {@link adoptedTerms}. False where
   * they change a term this run was prepared under -- the linkage fields or
   * keys, the algorithm, the strategy, the output direction, or the version
   * -- which takes a new run, and where the partner's `deduplicate` differs
   * from the value this party holds it to ({@link TermsDelta.partnerDeduplicate}),
   * which only this party's own review of the change can take on.
   */
  continuable: boolean;
}

/**
 * The abort reason a party sends when the current shared secret expired before
 * it stored the next one, at its last point before a store that would leave the
 * partner behind. A fixed literal: the frame is a disclosure to the partner.
 */
export const SHARED_SECRET_EXPIRED_ABORT_REASON =
  "the partner's shared secret expired before the next one was saved";

/**
 * The rotation an authenticated run makes at its terms exchange: the next
 * secret is derived from {@link inputs} and the responder's value, and
 * {@link store} is awaited at this side's point in the store order -- the
 * initiator's before it sends `proceed`, the responder's on reading it
 * (docs/spec/SHARED_SECRET_ROTATION.md). A throw from the store
 * sends the partner {@link NEXT_SECRET_STORE_FAILED_ABORT_REASON} and ends the
 * run with that throw.
 */
export interface TermsRotation {
  /** From `authenticateConnection`'s `nextSecretInputs`. */
  inputs: NextSecretInputs;
  /** Durably store the next shared secret, base64url. */
  store: (nextSecret: string) => void | Promise<void>;
  /**
   * Called on the responder only, with whether the initiator may now hold a
   * next secret this side has not stored: `true` as it sends terms message 2
   * with its value, after which the initiator may store at any point, and
   * `false` on reading an abort in place of `proceed`, which the initiator
   * sends before any store. A caller reads it to tell a run that rotated
   * nobody from one that may have left this side behind.
   */
  partnerMayHoldNextSecret?: (mayHold: boolean) => void;
  /**
   * Called on the initiator only, once, by `runExchange` when the responder's
   * first frame after terms message 3 that is not an abort has arrived through
   * the connection, and awaited before that frame is read: the responder stores
   * before it sends any such frame, so the initiator drops the previous secret
   * it kept (docs/spec/SHARED_SECRET_ROTATION.md, "The previous secret"). The
   * frame proves it only where the AEAD layer opened it. A throw ends the run.
   */
  partnerStored?: () => void | Promise<void>;
  /**
   * A fixed responder value in place of a fresh one.
   *
   * @internal for the terms-envelope conformance vectors only: a fixed value
   * makes the next secret predictable.
   */
  fixedResponderValue?: Uint8Array<ArrayBuffer>;
}

/**
 * A {@link TermsRotation} that drops its reference to the next secret's inputs
 * -- the key-agreement output and the session key among them -- once its
 * store has run, resolved or thrown, or on {@link release} for a run that
 * ended without a store. Reading `inputs` after either throws.
 */
export interface ReleasableTermsRotation extends TermsRotation {
  /** Drop the inputs. Idempotent. */
  release: () => void;
  /** Whether the inputs are still held. */
  holdsInputs: () => boolean;
}

/**
 * Wrap `rotation` so its inputs are released as {@link ReleasableTermsRotation}
 * states. The terms exchange reads them only before its store.
 */
export function releasableTermsRotation(
  rotation: TermsRotation,
): ReleasableTermsRotation {
  const held: { inputs: NextSecretInputs | undefined } = {
    inputs: rotation.inputs,
  };
  const {
    store,
    partnerMayHoldNextSecret,
    partnerStored,
    fixedResponderValue,
  } = rotation;
  const release = (): void => {
    held.inputs = undefined;
  };
  return {
    get inputs(): NextSecretInputs {
      if (held.inputs === undefined)
        throw new InternalConsistencyError(
          "the next shared secret's inputs were read after they were released",
        );
      return held.inputs;
    },
    store: async (nextSecret) => {
      try {
        await store(nextSecret);
      } finally {
        release();
      }
    },
    ...(partnerMayHoldNextSecret !== undefined && { partnerMayHoldNextSecret }),
    ...(partnerStored !== undefined && { partnerStored }),
    ...(fixedResponderValue !== undefined && { fixedResponderValue }),
    release,
    holdsInputs: () => held.inputs !== undefined,
  };
}

/** How {@link exchangeTerms} treats partner terms that differ from its own. */
export interface TermsChangeOptions {
  /**
   * The `deduplicate` this party holds the partner to. A partner stating
   * another value is a change that cannot continue the run
   * ({@link TermsChange.continuable}). Undefined holds the partner to none.
   */
  expectedPartnerDeduplicate?: boolean;
  /**
   * Called when the partner's terms differ from this party's in a way taking
   * on the partner's terms resolves, before this party's decision is sent and
   * so before any key or data moves. Resolves to the terms this party runs
   * under; a throw refuses the exchange with
   * {@link TERMS_CHANGE_NOT_ACCEPTED_REASON}, and so does a change that is not
   * {@link TermsChange.continuable}, whatever this returns. Omitted, every
   * difference is refused as a {@link TermsChangeRefusedError}.
   */
  onTermsChange?: (change: TermsChange) => Promise<LinkageTerms>;
}

export interface TermsExchangeResult {
  partnerTerms: LinkageTerms;
  /**
   * The terms this party agreed under: its own, or the partner's it took on
   * through {@link TermsChangeOptions.onTermsChange}.
   */
  localTerms: LinkageTerms;
  /**
   * Non-fatal observations from this terms exchange, for the caller to
   * report at the run boundary (runExchange hands each to its `onWarning`,
   * which the CLI puts on both stderr and the machine-readable warning
   * event). Display text, holding no `Error` of its own: any
   * partner-controlled fragment is escaped where it is composed. Currently
   * the terms-compatibility warnings (`validateCompatibility`).
   */
  warnings: string[];
  /**
   * The partner's declared dataset record count, read off the terms message
   * envelope (beside its `linkageTerms`, not inside them) -- its row count times
   * the fan-out factor its own standardization declares. Feeds {@link resolveRole}
   * and the single-pass PSI element bounds; because it rides the terms exchange,
   * no separate count exchange is needed. Always present on a successful exchange
   * (a partner that omits it fails the exchange as a non-conforming peer).
   */
  partnerRecordCount: number;
  /**
   * The most values one PSI set the partner receives may hold, as it stated on
   * the terms message envelope: every set this party sends it is held to this
   * (docs/spec/PROTOCOL.md, "The receive ceiling"). Always present on a
   * successful exchange, within 1 and `MAX_PSI_DECODE_ELEMENTS`.
   */
  partnerReceiveCeiling: number;
  /**
   * Whether the partner advertised zero-setup `--save` intent on this terms
   * exchange. `false` outside the save flow (the partner omitted the field).
   * The caller uses it to decide whether to establish a shared secret and which
   * post-exchange notice to emit; it never affects whether the terms are agreed on.
   */
  partnerSaveIntent: boolean;
  /**
   * Whether the partner advertised that it will disclose payload (a
   * metadata column disclosed to us) on this terms exchange. `undefined`
   * when omitted, which the single-pass withhold gate treats as "discloses
   * payload" (do not withhold), so a missing advertisement never blinds a
   * helper that needs its table. Consumed only by that gate (see
   * {@link resolveRole}'s caller in exchange.ts and
   * `withholdsSenderAssociationTable` in link.ts); never affects agreement.
   */
  partnerDisclosesPayload: boolean | undefined;
  /**
   * The SFTP host key the partner advertised observing on its side of the
   * rendezvous (fingerprint + key type), or `undefined` when the partner
   * observed none, or advertised a malformed/over-bound value (read as
   * absent; see the fail-soft `hostKeyField` schema). The caller reconciles
   * it against its own observed key (see
   * {@link reconcileHostKeyFingerprints}); it never affects agreement. When
   * the value was dropped as malformed, {@link partnerHostKeyMalformed} is
   * `true`, distinguishing that case from an absence.
   */
  partnerHostKey: PresentedHostKey | undefined;
  /**
   * Whether the partner's host-key advertisement was present on the wire
   * but failed the fail-soft validation, as distinct from being absent.
   * `true` only for a present-but-rejected value; `false` both when the
   * partner advertised a well-formed key and when it advertised none at
   * all. {@link partnerHostKey} is `undefined` whenever this is `true`. It
   * is a diagnostic signal only -- a malformed advertisement is reachable
   * only from a non-conforming or future-versioned peer, never affects
   * agreement, and never aborts -- so a caller logs it at a low level (the
   * CLI logs it at debug; see apps/cli/src/protocol.ts).
   */
  partnerHostKeyMalformed: boolean;
  /**
   * The self-signed certificate the partner presented for the receipt step,
   * shape-validated against the bounded wire schema, or `undefined` when the
   * partner presented none (it is not signing) or presented a value that
   * failed that parse. The caller resolves the pin from it -- matching a
   * configured `signing.partner_fingerprint`, or adopting the presented
   * fingerprint on a first authenticated contact -- and refuses the run when a
   * party that will sign gets no certificate. When the value was dropped as
   * malformed, {@link partnerCertificateMalformed} is `true`, distinguishing
   * that case from an absence.
   */
  partnerCertificate: SigningCertificate | undefined;
  /**
   * Whether the partner's certificate advertisement was present on the wire
   * but failed the bounded wire parse, as distinct from being absent. `true`
   * only for a present-but-rejected value; `false` both when the partner
   * presented a well-formed certificate and when it presented none at all.
   * {@link partnerCertificate} is `undefined` whenever this is `true`. Unlike
   * the host-key advertisement's fail-soft twin this is not a diagnostic
   * only: a run that will sign refuses on it, because the dropped value is
   * the trust anchor the receipt rests on.
   */
  partnerCertificateMalformed: boolean;
  /**
   * The succession statement the partner presented beside its certificate,
   * shape-validated against the bounded wire schema, or `undefined` when it
   * presented none or one that failed that parse. Read only where the
   * certificate diverges from the pin on file.
   */
  partnerSuccession: SuccessionStatement | undefined;
  /** Whether the partner's succession statement was present on the wire and
   * failed the bounded wire parse, as distinct from being absent. */
  partnerSuccessionMalformed: boolean;
}

/** What the responder's abort in the message-2 slot states beside its reasons:
 * its terms and the negotiated protocol version. */
export interface ResponderAbortSlot {
  linkageTerms: LinkageTerms;
  protocolVersion: number;
}

/**
 * Best-effort delivery of an abort decision to the partner. The send is
 * wrapped so a transport failure coinciding with the abort condition is
 * swallowed: the partner falls back to its own receive timeout, and the
 * caller's subsequent throw -- which holds the real diagnostic -- is
 * always what shows. Pass `slot` when aborting from the responder's
 * message-2 slot, which must still hold `linkageTerms`; omit it for the
 * initiator's decision-only frame.
 *
 * The negotiated protocol version is the one envelope field that the
 * responder's abort states, and the `save` intent is not; which fields an
 * abort frame holds and why: docs/spec/PROTOCOL.md ("Protocol-version reconcile
 * at the terms exchange").
 *
 * For an abort inside the terms exchange only, which the partner reads under
 * the static frame cap; past it, {@link sendAbort}. `abortReasons` is written
 * by the calling code: the frame is a disclosure to the partner like any
 * other.
 *
 * @internal exported for the terms-envelope vectors.
 */
export async function sendTermsAbort(
  conn: MessageConnection,
  abortReasons: string[],
  slot?: ResponderAbortSlot,
): Promise<void> {
  for (const aborted of connectionAndInners(conn))
    connectionsAborted.add(aborted);
  try {
    await conn.send(
      slot !== undefined
        ? {
            linkageTerms: slot.linkageTerms,
            decision: "abort",
            abortReasons,
            protocolVersion: slot.protocolVersion,
          }
        : decisionOnlyAbortFrame(abortReasons),
    );
  } catch {
    /* swallow: see doc comment */
  }
}

/**
 * Best-effort delivery of a decision-only abort past the terms exchange, as
 * {@link sendTermsAbort} delivers one. The one reason is typed to
 * `ABORT_REASONS_AFTER_TERMS` (partnerAbortFrame.ts), so the read gate floor
 * computed over that list admits every frame this sends.
 *
 * Exported for the refusals that fire past the terms exchange, which
 * `runExchange` applies to the terms {@link exchangeTerms} returned: the
 * invitation-term binding (`assertPresentedDeduplicateMatchesInvitation`)
 * and the receipt bindings (`assertReceiptBindingsOrAbort`), the latter
 * again at the signature swap. Each is one-sided, so without the abort the
 * partner waits out its peer-inactivity budget.
 */
export async function sendAbort(
  conn: MessageConnection,
  abortReasons: readonly [AbortReasonAfterTerms],
): Promise<void> {
  await sendTermsAbort(conn, [...abortReasons]);
}

// The connections an abort frame was sent on, so a run's own refusal and the
// teardown of the run it ended do not send two: the partner stops at the first,
// and never reads the second, which close() then waits on.
const connectionsAborted = new WeakSet<MessageConnection>();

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
  if (connectionsAborted.has(conn)) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    sendAbort(conn, [LOCAL_FAULT_ABORT_REASON]),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, maxWaitMs);
    }),
  ]);
  clearTimeout(timer);
}

// The lenient probe that extracts ONLY `protocolVersion` from a raw terms
// frame, read before the strict envelope parse; docs/spec/PROTOCOL.md
// ("Protocol-version reconcile at the terms exchange") states the ordering
// guarantee this exists for. A non-object frame, or one holding no version,
// probes to `undefined`, which the reconcile refuses on the same terms as a
// foreign value; `.catch` covers the non-object case.
const protocolVersionProbe = z
  .object({ protocolVersion: z.unknown().optional() })
  .catch({ protocolVersion: undefined });

/**
 * Read the partner's advertised protocol version from a raw terms frame
 * without requiring the whole envelope to parse (see
 * {@link protocolVersionProbe}), so {@link checkProtocolVersion} can
 * diagnose a version skew even when a sibling field would fail the strict
 * parse. Returns `undefined` for a frame that holds no version, that is
 * not an object, or whose `protocolVersion` read throws -- a throwing
 * getter degrades to the same "no readable version" outcome (pinned by
 * the "throwing protocolVersion getter" test), which the reconcile
 * refuses.
 *
 * @internal exported for the throwing-getter probe test.
 */
export function probeProtocolVersion(rawData: unknown): unknown {
  // A throwing `protocolVersion` getter escapes the schema's `.catch` (which only
  // handles validation failures), so degrade a thrown read to `undefined` here --
  // the same "no readable version" outcome as a garbled or absent value.
  try {
    return protocolVersionProbe.parse(rawData).protocolVersion;
  } catch {
    return undefined;
  }
}

/**
 * Fail-closed check of the partner's stated protocol version against
 * `expected`, the version the run negotiated. Only that version proceeds;
 * every other outcome best-effort sends the partner the abort, so it too
 * fails with the named cause rather than a receive timeout, and throws
 * {@link PROTOCOL_VERSION_MISMATCH_MESSAGE}. What "every other outcome"
 * covers, and why an absent version is among them: docs/spec/PROTOCOL.md
 * ("Protocol-version reconcile at the terms exchange").
 *
 * Pass `slot` when checking from the responder's message-2 slot, whose abort
 * frame holds `linkageTerms`; omit it for the initiator's decision-only abort.
 */
async function checkProtocolVersion(
  conn: MessageConnection,
  partnerVersion: unknown,
  expected: number,
  slot?: ResponderAbortSlot,
): Promise<void> {
  if (partnerVersion === expected) return;
  await sendTermsAbort(conn, [PROTOCOL_VERSION_MISMATCH_MESSAGE], slot);
  throw new PartnerProtocolRefusalError(PROTOCOL_VERSION_MISMATCH_MESSAGE, {
    olderVersion: olderVersionThan(partnerVersion, expected),
  });
}

// The version integer only rises, so a partner's integer orders against the
// expected one; any other value does not.
function olderVersionThan(
  partnerVersion: unknown,
  expected: number,
): OlderVersionSide {
  if (typeof partnerVersion !== "number" || !Number.isInteger(partnerVersion))
    return "unknown";
  return partnerVersion < expected ? "partner" : "this-party";
}

/** The diagnostics a comparison refuses on: the partner decides what this
 * party sends, so the sent direction is not among them. */
function refusalsOf(comparison: TermsComparison): string[] {
  return [
    ...comparison.delta.otherTerms,
    ...(comparison.partnerDeduplicateMessage === undefined
      ? []
      : [comparison.partnerDeduplicateMessage]),
    ...(comparison.receivedMessage === undefined
      ? []
      : [comparison.receivedMessage]),
  ];
}

/** The baselines {@link compareTerms} holds the partner to for `options`. */
function baselinesOf(options: TermsChangeOptions | undefined): TermsBaselines {
  return { partnerDeduplicate: options?.expectedPartnerDeduplicate };
}

/**
 * Settle a comparison that refuses: offer the change to `onTermsChange` where
 * `adopted` resolves it, and otherwise refuse. Returns the terms this party
 * runs under and the comparison that holds for them. `abortTerms` is the
 * responder's own terms, which its abort frame holds.
 */
async function settleTermsChange(params: {
  conn: MessageConnection;
  localTerms: LinkageTerms;
  partnerTerms: LinkageTerms;
  comparison: TermsComparison;
  adopted: LinkageTerms | undefined;
  options: TermsChangeOptions | undefined;
  abortTerms: ResponderAbortSlot | undefined;
}): Promise<{ terms: LinkageTerms; comparison: TermsComparison }> {
  const { conn, localTerms, partnerTerms, comparison, adopted, abortTerms } =
    params;
  const onTermsChange = params.options?.onTermsChange;
  // The partner is sent the terms that differ, not this party's wording of
  // them: it words the same difference from its own side.
  const refuse = async (): Promise<never> => {
    await sendTermsAbort(
      conn,
      refusedTermKinds(comparison).map(termsDifferenceReason),
      abortTerms,
    );
    throw markDifferingLocalKeys(
      markTermsDifferenceRefusal(
        new TermsChangeRefusedError(
          `linkage terms are incompatible: ${refusalsOf(comparison).join("; ")}`,
          comparison.delta,
        ),
        "this-party",
      ),
      localTerms,
      partnerTerms,
    );
  };
  if (
    onTermsChange === undefined ||
    adopted === undefined ||
    refusalsOf(compareTerms(adopted, partnerTerms)).length > 0
  )
    return refuse();
  const continuable =
    adoptableWithoutPreparing(localTerms, adopted) &&
    comparison.delta.partnerDeduplicate === undefined;
  let terms: LinkageTerms;
  try {
    terms = await onTermsChange({
      delta: comparison.delta,
      partnerTerms,
      adoptedTerms: adopted,
      continuable,
    });
  } catch (err) {
    await sendTermsAbort(conn, [TERMS_CHANGE_NOT_ACCEPTED_REASON], abortTerms);
    throw err;
  }
  const settled = compareTerms(terms, partnerTerms);
  if (!continuable || refusalsOf(settled).length > 0) return refuse();
  return { terms, comparison: settled };
}

/**
 * Refuse with {@link SHARED_SECRET_EXPIRED_ABORT_REASON} where the current
 * secret has expired: each side checks at its last point before a store that
 * would leave the partner behind. `abortTerms` as for {@link sendTermsAbort}.
 */
async function refuseIfSecretExpired(
  conn: MessageConnection,
  expires: string | undefined,
  abortTerms: ResponderAbortSlot | undefined,
): Promise<void> {
  if (expires === undefined || !isExpired(expires, Date.now())) return;
  await sendTermsAbort(conn, [SHARED_SECRET_EXPIRED_ABORT_REASON], abortTerms);
  throw sharedSecretUnusableError({
    kind: "shared-secret-unusable",
    problem: "expired",
    expires,
    stage: "before-next-saved",
  });
}

/** Await `rotation.store`, telling the partner when it fails. */
async function storeNextSecret(
  conn: MessageConnection,
  rotation: TermsRotation,
  nextSecret: string,
): Promise<void> {
  try {
    await rotation.store(nextSecret);
  } catch (err) {
    await sendAbort(conn, [NEXT_SECRET_STORE_FAILED_ABORT_REASON]);
    throw err;
  }
}

/**
 * The initiator's reading of the responder's value on a proceeding terms
 * message 2: the next secret where this run rotates, `undefined` where it does
 * not. Every refusal sends an abort, before anything is stored.
 */
async function nextSecretFromTermsReply(
  conn: MessageConnection,
  responderValue: unknown,
  rotation: TermsRotation | undefined,
): Promise<string | undefined> {
  if (rotation === undefined) {
    if (responderValue === undefined) return undefined;
    await sendTermsAbort(conn, [
      "partner sent a next-secret value on an exchange with no key exchange",
    ]);
    throw new PartnerProtocolRefusalError(
      "the partner sent a value for a next shared secret on an exchange that " +
        "ran no key exchange",
    );
  }
  let wrapped: Uint8Array<ArrayBuffer> | undefined;
  try {
    if (typeof responderValue === "string")
      wrapped = fromBase64Url(responderValue);
  } catch {
    wrapped = undefined;
  }
  if (wrapped?.length !== WRAPPED_ROTATION_VALUE_BYTES) {
    await sendTermsAbort(conn, [
      "partner omitted a readable next-secret value",
    ]);
    throw new PartnerProtocolRefusalError(
      "the partner's reply to the terms did not include a readable value for " +
        "the next shared secret",
    );
  }
  const { sessionKey, keyAgreementOutput, initiatorValue } = rotation.inputs;
  const value = await unwrapRotationValue(sessionKey, "responder", wrapped);
  if (value === undefined) {
    await sendTermsAbort(conn, [
      "partner's next-secret value failed to unwrap",
    ]);
    throw new ConnectionError(
      "the partner's value for the next shared secret failed its integrity " +
        "check",
      "security",
    );
  }
  return deriveNextSecret(keyAgreementOutput, initiatorValue, value);
}

/**
 * The responder's value and the next secret, drawn once it has agreed on the
 * terms and its secret has not expired.
 */
async function responderNextSecret(
  rotation: TermsRotation,
): Promise<{ nextSecret: string; wrapped: string }> {
  const { sessionKey, keyAgreementOutput, initiatorValue } = rotation.inputs;
  const value =
    rotation.fixedResponderValue === undefined
      ? await drawRotationValue()
      : await importRotationValue(rotation.fixedResponderValue);
  return {
    nextSecret: await deriveNextSecret(
      keyAgreementOutput,
      initiatorValue,
      value.bytes,
    ),
    wrapped: toBase64Url(
      await wrapRotationValue(sessionKey, "responder", value),
    ),
  };
}

/**
 * Exchange {@link LinkageTerms} with a partner over an established
 * connection, validate compatibility, and obtain agreement from both parties to
 * proceed.
 *
 * The three-message protocol mirrors the sequencing of the handshake:
 *   1. Initiator  -> Responder : `{ linkageTerms, recordCount, receiveCeiling, protocolVersion }`
 *   2. Responder  -> Initiator : `{ linkageTerms, recordCount, receiveCeiling, decision, protocolVersion }`
 *   3. Initiator  -> Responder : `{ decision }`
 *
 * If either party finds the terms incompatible, it sends `decision: "abort"`
 * with its reasons and this function throws. A party refuses on the columns it
 * receives and on every other term, never on the columns it sends, which are
 * the partner's to take on; where `termsChange` offers a way to take on the
 * partner's terms, a difference is offered there first
 * ({@link TermsChangeOptions}). The responder takes on every term and sends the
 * terms it took on as its message 2; the initiator can then differ only in
 * the columns it receives. On success, returns the partner's
 * validated terms, its record count, and any non-fatal warnings (e.g. a `date`
 * mismatch). Call {@link resolveRole} afterwards to determine each party's PSI
 * role -- it is a local computation over the counts exchanged here, with no
 * further messages.
 *
 * Each optional argument below is a per-party envelope advertisement, none of
 * which affects whether the terms are agreed on. Passing `undefined` omits the
 * field entirely rather than sending a default, so a party with nothing to
 * advertise leaves the wire format unchanged. What each one is consumed for:
 * docs/spec/PROTOCOL.md ("The counts ride the terms exchange" for
 * `localRecordCount`, "The receive ceiling" for `localReceiveCeiling`, which
 * is always sent, "Withholding the sender's table from a blind helper" for
 * `localDisclosesPayload`, "Protocol-version reconcile at the terms exchange"
 * for the protocol version each side states) and
 * docs/SECURITY_DESIGN.md for `localSaveIntent` and the host-key
 * reconciliation `localHostKey` feeds.
 *
 * No width rides the envelope: the per-key candidate widths every derived
 * single-pass bound reads are a function of the agreed terms, which both
 * parties hold once this exchange returns, so each derives the other's
 * without a further field or round-trip (`declaredEffectiveKeyCount`,
 * fanOutFunctions.ts).
 *
 * The partner's host-key advertisement is fail-soft: a present-but-malformed
 * value is dropped (read as no host key) rather than aborting, and the drop is
 * reported via {@link TermsExchangeResult.partnerHostKeyMalformed} so a caller
 * can tell a non-conforming peer from one that observed no host key. The
 * partner's certificate is not: a present-but-malformed value is dropped and
 * reported via {@link TermsExchangeResult.partnerCertificateMalformed}, which
 * a caller that will sign refuses on. `localCertificate` is passed only by a
 * party that will sign a receipt on this run, so a party that will not sign
 * puts no certificate on the wire. `localSuccession` goes beside it, and only
 * beside it; the partner's is reported as the certificate is, through
 * {@link TermsExchangeResult.partnerSuccessionMalformed}.
 *
 * `rotation` is passed on an authenticated run, and only there: the responder
 * then sends its wrapped value on a proceeding message 2, and each side stores
 * the next secret at its point in the store order ({@link TermsRotation}).
 * Without it the initiator refuses a message 2 holding that value.
 *
 * Each side states a protocol version and refuses a partner frame stating
 * another: with `rotation`, the one the key exchange's hellos selected
 * (`rotation.inputs.negotiatedProtocolVersion`); without it, a run with no key
 * exchange, `unkeyedProtocolVersion`, the version the file-sync rendezvous
 * hellos selected, or {@link PROTOCOL_VERSION} where nothing selected one.
 */
export async function exchangeTerms(
  conn: MessageConnection,
  handshakeRole: HandshakeRole,
  localTerms: LinkageTerms,
  localRecordCount: number,
  localSaveIntent?: boolean,
  localHostKey?: PresentedHostKey,
  localDisclosesPayload?: boolean,
  localCertificate?: SigningCertificate,
  termsChange?: TermsChangeOptions,
  localReceiveCeiling: number = MAX_PSI_DECODE_ELEMENTS,
  rotation?: TermsRotation,
  unkeyedProtocolVersion?: number,
  localSuccession?: SuccessionStatement,
): Promise<TermsExchangeResult> {
  const protocolVersion =
    rotation === undefined
      ? (unkeyedProtocolVersion ?? PROTOCOL_VERSION)
      : rotation.inputs.negotiatedProtocolVersion;
  const abortSlot: ResponderAbortSlot = {
    linkageTerms: localTerms,
    protocolVersion,
  };
  // Spread into the outgoing terms frame only when this party is saving, so a
  // non-save exchange sends no `save` field at all.
  const saveField = localSaveIntent === true ? { save: true } : {};
  // Likewise the observed host key: spread only when this party observed one, so
  // a party with nothing to advertise sends no `hostKey` field at all.
  const hostKeyField =
    localHostKey !== undefined ? { hostKey: localHostKey } : {};
  // The payload-intent advertisement: spread when the caller supplies it
  // (the production caller always does, as a definite boolean), so both a
  // payload-disclosing and a no-payload party holds an explicit flag the
  // partner's single-pass withhold gate reads. Omitted only by a caller
  // that passes nothing (test helpers that do not exercise the withhold
  // path); an omitted flag is read by the gate as "discloses payload" (do
  // not withhold). See the schema comment.
  const disclosesPayloadField =
    localDisclosesPayload !== undefined
      ? { disclosesPayload: localDisclosesPayload }
      : {};
  // Likewise this party's own signing certificate: spread only when this run
  // will sign a receipt, so an unsigned exchange -- and every path holding no
  // session key -- sends no `certificate` field at all.
  const certificateFieldSpread =
    localCertificate === undefined
      ? {}
      : {
          certificate: localCertificate,
          ...(localSuccession !== undefined && { succession: localSuccession }),
        };

  if (handshakeRole === "initiator") {
    await conn.send({
      linkageTerms: localTerms,
      recordCount: localRecordCount,
      receiveCeiling: localReceiveCeiling,
      protocolVersion,
      ...saveField,
      ...disclosesPayloadField,
      ...hostKeyField,
      ...certificateFieldSpread,
    });

    // Message 2: receive partner's terms + decision. Raw receive so the
    // protocol version is read from the lenient probe and checked before
    // the strict parse: a malformed sibling field on this frame must not
    // throw the parse before the skew is diagnosed, which would strand the
    // responder awaiting our message 3 with no abort sent (see
    // protocolVersionProbe / checkProtocolVersion).
    const rawMsg = await conn.receive();

    // Fail-closed protocol-version check first -- before the strict parse
    // and before any terms are weighed. A version skew is the root cause,
    // so its diagnosis wins over a record-count, terms, or sibling-field
    // parse difference the mismatch might also produce. A conforming
    // responder states the negotiated version whether it proceeds or aborts
    // (see sendTermsAbort), so an abort passes the check and reports its own
    // reasons at the decision check below.
    await checkProtocolVersion(
      conn,
      probeProtocolVersion(rawMsg),
      protocolVersion,
    );

    let msg: z.infer<typeof termsWithDecisionMessage>;
    try {
      msg = parseOrProtocolError(termsWithDecisionMessage, rawMsg);
    } catch (parseErr) {
      await sendTermsAbort(conn, ["partner terms reply failed to parse"]);
      throw parseErr;
    }

    if (msg.decision === "abort") {
      const abortTerms = safeParseLinkageTerms(msg.linkageTerms);
      throw partnerAbortError(
        msg.abortReasons,
        localTerms,
        abortTerms.success ? abortTerms.data : undefined,
      );
    }

    // A `proceed` frame always holds the partner's record count (only the
    // abort frame omits it; see termsWithDecisionMessage). Its absence here
    // is a non-conforming or version-mismatched peer -- the count feeds
    // role resolution and the single-pass element bounds, so a missing one
    // is a protocol failure, not something to default.
    if (msg.recordCount === undefined) {
      await sendTermsAbort(conn, ["partner omitted record count"]);
      throw new PartnerProtocolRefusalError(
        "partner omitted record count on terms exchange",
      );
    }
    if (msg.receiveCeiling === undefined) {
      await sendTermsAbort(conn, ["partner omitted receive ceiling"]);
      throw new PartnerProtocolRefusalError(
        "partner omitted receive ceiling on terms exchange",
      );
    }

    const nextSecret = await nextSecretFromTermsReply(
      conn,
      msg.responderValue,
      rotation,
    );

    let partnerTerms: LinkageTerms;
    try {
      partnerTerms = parseLinkageTerms(msg.linkageTerms);
    } catch (parseErr) {
      await sendTermsAbort(conn, ["partner linkage terms failed to parse"]);
      // These terms are partner-controlled, so the description holds partner
      // bytes: Zod's `invalid_key` code on the bounded `z.record` key in
      // `transform.params` (a string bounded at MAX_NAME_LENGTH) places the
      // offending raw key verbatim into the issue path. It composes raw and is
      // escaped once by sanitizeErrorForDisplay where this error is rendered
      // (CONTRIBUTING.md, Operator-facing escaping), so bidi-override,
      // zero-width and homoglyph bytes reach the operator as escapes.
      //
      // Redacted here rather than at that sink because the responder joins this
      // description with the other compatibility errors, and the sink's
      // fail-closed dangling rule past an unredacted planted marker would take
      // the errors behind it with it.
      throw new ProtocolRefusalError(
        "partner linkage terms failed to parse: " +
          redactPrivateKeyMaterial(rawDecodeErrorDescription(parseErr)),
      );
    }

    // The responder has already taken on any other term it would change, so
    // what is left for this party to take on is the columns it receives.
    let agreed = {
      terms: localTerms,
      comparison: compareTerms(
        localTerms,
        partnerTerms,
        baselinesOf(termsChange),
      ),
    };
    if (refusalsOf(agreed.comparison).length > 0)
      agreed = await settleTermsChange({
        conn,
        localTerms,
        partnerTerms,
        comparison: agreed.comparison,
        adopted:
          agreed.comparison.delta.otherTerms.length === 0
            ? termsReceivingPartnerSend(localTerms, partnerTerms)
            : undefined,
        options: termsChange,
        abortTerms: undefined,
      });

    // The initiator stores first: `proceed` then proves it holds the next
    // secret, and every refusal above came before the store.
    if (rotation !== undefined && nextSecret !== undefined) {
      await refuseIfSecretExpired(conn, rotation.inputs.expires, undefined);
      await storeNextSecret(conn, rotation, nextSecret);
    }

    await conn.send({ decision: "proceed" });

    return {
      partnerTerms,
      localTerms: agreed.terms,
      warnings: agreed.comparison.warnings,
      partnerRecordCount: msg.recordCount,
      partnerReceiveCeiling: msg.receiveCeiling,
      partnerSaveIntent: msg.save === true,
      partnerDisclosesPayload: msg.disclosesPayload,
      partnerHostKey: msg.hostKey.value,
      partnerHostKeyMalformed: msg.hostKey.malformed,
      partnerCertificate: msg.certificate.value,
      partnerCertificateMalformed: msg.certificate.malformed,
      partnerSuccession: msg.succession.value,
      partnerSuccessionMalformed: msg.succession.malformed,
    };
  } else {
    // Message 1: receive partner's terms. Raw receive + inline parse (rather
    // than receiveParsed) so a malformed frame can be answered with an
    // abort-with-reasons message before we throw, rather than stranding the
    // initiator until its receive timeout.
    const rawData = await conn.receive();

    let partnerTerms: LinkageTerms;
    // Placeholder overwritten by the parse below; only read on the success path,
    // which requires `recordCount` (message 1's schema makes it mandatory, so a
    // missing count is caught as a parse error before this value is returned).
    let partnerRecordCount = 0;
    let partnerReceiveCeiling = 0;
    let partnerSaveIntent = false;
    let partnerDisclosesPayload: boolean | undefined;
    let partnerHostKey: PresentedHostKey | undefined;
    let partnerHostKeyMalformed = false;
    let partnerCertificate: SigningCertificate | undefined;
    let partnerCertificateMalformed = false;
    let partnerSuccession: SuccessionStatement | undefined;
    let partnerSuccessionMalformed = false;
    // Read the version from the lenient probe before the strict parse, so
    // the check below runs on the peer's version even when
    // `termsMessage.parse` throws -- whether on the linkage terms (a
    // version skew is the likely cause) or on any other envelope field a
    // future version might reshape (see protocolVersionProbe).
    const partnerProtocolVersion: unknown = probeProtocolVersion(rawData);
    let parseError: string | undefined;
    try {
      const parsed = termsMessage.parse(rawData);
      partnerRecordCount = parsed.recordCount;
      partnerReceiveCeiling = parsed.receiveCeiling;
      partnerSaveIntent = parsed.save === true;
      partnerDisclosesPayload = parsed.disclosesPayload;
      partnerHostKey = parsed.hostKey.value;
      partnerHostKeyMalformed = parsed.hostKey.malformed;
      partnerCertificate = parsed.certificate.value;
      partnerCertificateMalformed = parsed.certificate.malformed;
      partnerSuccession = parsed.succession.value;
      partnerSuccessionMalformed = parsed.succession.malformed;
      partnerTerms = parseLinkageTerms(parsed.linkageTerms);
    } catch (parseErr) {
      // The description holds the partner-controlled Zod issue path (the
      // `invalid_key`/bounded-`z.record`-key path included), composed raw for
      // the sink to escape and redacted here -- see the parse-error note in the
      // initiator branch above.
      parseError = redactPrivateKeyMaterial(
        rawDecodeErrorDescription(parseErr),
      );
    }

    // Fail-closed protocol-version check first: a version skew is the root
    // cause, so its diagnosis wins over a terms parse/compat error the same
    // mismatch would otherwise show. The abort holds localTerms (the
    // responder's message-2 slot always does).
    await checkProtocolVersion(
      conn,
      partnerProtocolVersion,
      protocolVersion,
      abortSlot,
    );

    if (parseError !== undefined) {
      const errors = [`partner linkage terms failed to parse: ${parseError}`];
      await sendTermsAbort(conn, errors, abortSlot);
      throw new ProtocolRefusalError(
        `linkage terms are incompatible: ${errors.join("; ")}`,
      );
    }

    let agreed = {
      terms: localTerms,
      comparison: compareTerms(
        localTerms,
        partnerTerms!,
        baselinesOf(termsChange),
      ),
    };
    if (refusalsOf(agreed.comparison).length > 0)
      agreed = await settleTermsChange({
        conn,
        localTerms,
        partnerTerms: partnerTerms!,
        comparison: agreed.comparison,
        adopted: termsAdoptingPartnerTerms(localTerms, partnerTerms!),
        options: termsChange,
        abortTerms: abortSlot,
      });

    let rotationReply: { nextSecret: string; wrapped: string } | undefined;
    if (rotation !== undefined) {
      await refuseIfSecretExpired(conn, rotation.inputs.expires, abortSlot);
      rotationReply = await responderNextSecret(rotation);
      rotation.partnerMayHoldNextSecret?.(true);
    }

    await conn.send({
      linkageTerms: agreed.terms,
      decision: "proceed",
      recordCount: localRecordCount,
      receiveCeiling: localReceiveCeiling,
      protocolVersion,
      ...saveField,
      ...disclosesPayloadField,
      ...hostKeyField,
      ...certificateFieldSpread,
      ...(rotationReply !== undefined && {
        responderValue: rotationReply.wrapped,
      }),
    });

    const msg = await receiveParsed(conn, decisionMessage);
    if (msg.decision === "abort") {
      // The initiator sends its abort before any store of its own.
      rotation?.partnerMayHoldNextSecret?.(false);
      throw partnerAbortError(msg.abortReasons, agreed.terms, partnerTerms!);
    }

    // `proceed` shows the initiator already holds the next secret, so this
    // store runs with no expiry check, whatever this side's clock reads.
    if (rotation !== undefined && rotationReply !== undefined)
      await storeNextSecret(conn, rotation, rotationReply.nextSecret);

    return {
      partnerTerms: partnerTerms!,
      localTerms: agreed.terms,
      warnings: agreed.comparison.warnings,
      partnerRecordCount,
      partnerReceiveCeiling,
      partnerSaveIntent,
      partnerDisclosesPayload,
      partnerHostKey,
      partnerHostKeyMalformed,
      partnerCertificate,
      partnerCertificateMalformed,
      partnerSuccession,
      partnerSuccessionMalformed,
    };
  }
}

// --- Shared-secret bootstrap -------------------------------------------------

/**
 * Establish a fresh persistent shared secret in-band, for a zero-setup
 * exchange in which both parties passed `--save`. Both ends return the same
 * value, which the caller persists to its key file as the basis for future
 * recurring exchanges. The frame's placement, its format, and what protects
 * it are in docs/spec/SHARED_SECRET_ROTATION.md
 * ("The zero-setup bootstrap frame").
 *
 * Call this only when both parties advertised save intent (see
 * {@link exchangeTerms}); calling it otherwise leaves one party sending a
 * frame the other never reads, or awaiting one never sent.
 *
 * @returns the established shared secret, identical on both sides.
 */
export async function exchangeBootstrapSecret(
  conn: MessageConnection,
  handshakeRole: HandshakeRole,
): Promise<string> {
  if (handshakeRole === "initiator") {
    const sharedSecret = toBase64Url(randomBytes(32));
    await conn.send({ sharedSecret });
    return sharedSecret;
  }
  const msg = await receiveAfterTerms(conn, sharedSecretMessage);
  return msg.sharedSecret;
}

// --- Count-only report leg ---------------------------------------------------

// The count-only round's report frame, over which the receiver reports its
// tally to the sender. The bound the caller supplies as `maxCount`, and what
// it does and does not buy, are in docs/spec/PSI_C.md ("Count reporting
// and entitlement").
const countReportMessage = (maxCount: number) =>
  z.object({ intersectionCount: recordCountField.max(maxCount) });

/**
 * Whether a count-only (`psi-c`) round's tally travels from the receiver
 * to the sender: exactly when both parties' agreed terms entitle them to
 * output.
 *
 * Symmetric in its arguments: each party calls it with the same agreed
 * pair (its own entitlement plus the partner's, cross-validated by
 * `validateCompatibility`), so the receiver's decision to send and the
 * sender's decision to await are always the same verdict. Why the frame is
 * suppressed entirely in the one-sided case rather than sent empty:
 * docs/spec/PSI_C.md ("Count reporting and entitlement").
 */
export function reportsCountToSender(
  localExpectsOutput: boolean,
  partnerExpectsOutput: boolean,
): boolean {
  return localExpectsOutput && partnerExpectsOutput;
}

/**
 * Send the count-only round's tally to the sender. Called by the RECEIVER, and only
 * when {@link reportsCountToSender} holds.
 */
export async function sendCountReport(
  conn: MessageConnection,
  intersectionCount: number,
): Promise<void> {
  await conn.send({ intersectionCount });
}

/**
 * Receive the count-only round's tally. Called by the SENDER, and only when
 * {@link reportsCountToSender} holds.
 *
 * @param maxCount The largest count this exchange could legitimately produce --
 *   the smaller of the two parties' record counts, both authenticated session state
 *   from the terms exchange. A larger figure is a protocol violation, not a result.
 */
export async function receiveCountReport(
  conn: MessageConnection,
  maxCount: number,
): Promise<number> {
  const message = await receiveAfterTerms(conn, countReportMessage(maxCount));
  return message.intersectionCount;
}

// --- Role resolution ---------------------------------------------------------

/**
 * The two parties' `identity` names from the agreed terms, which break an
 * equal-count role tie in {@link resolveRole} on a channel where
 * {@link breaksRoleTieOnIdentity} holds.
 */
export interface RoleTieIdentities {
  /** This party's own `identity`, absent when it supplied none. */
  readonly local: string | undefined;
  /** The partner's `identity` as its terms stated it, absent when it supplied none. */
  readonly partner: string | undefined;
}

/**
 * Whether an equal-count role tie on `channel` is broken on the two parties'
 * `identity` names before the handshake role. On file-sync and SFTP the
 * handshake role follows which party arrives first; on WebRTC the connection's
 * own role fixes it, so the tie stays with the handshake initiator there.
 */
export function breaksRoleTieOnIdentity(
  channel: ConnectionConfig["channel"],
): boolean {
  switch (channel) {
    case "sftp":
    case "filedrop":
      return true;
    case "webrtc":
      return false;
  }
}

// The work-minimizing PSI role assignment for two both-output parties, from
// their exchanged declared counts, derived in docs/spec/PROTOCOL.md ("Role
// resolution and work minimization"). Both parties run this over the same
// inputs, so the tie-break has to be deterministic rather than merely
// work-neutral, or the two would resolve to the same role. The names compare
// by UTF-16 code unit, never by locale, so both machines order them alike.
function pickRole(
  localCount: number,
  partnerCount: number,
  handshakeRole: HandshakeRole,
  tieIdentities: RoleTieIdentities | undefined,
): PsiRole {
  if (localCount < partnerCount) return "receiver";
  if (localCount > partnerCount) return "sender";
  const local = tieIdentities?.local;
  const partner = tieIdentities?.partner;
  if (local !== undefined && partner !== undefined && local !== partner)
    return local < partner ? "receiver" : "sender";
  return handshakeRole === "initiator" ? "receiver" : "sender";
}

/**
 * Determine this party's PSI role from the declared record counts already
 * exchanged.
 *
 * A pure local computation with no connection I/O: both parties' declared
 * counts ride the terms exchange (see {@link exchangeTerms}), so once terms
 * are agreed on, each party holds its own count and the partner's, and the
 * role follows without a further message.
 *
 * The rule both branches implement is docs/spec/PROTOCOL.md ("Role resolution
 * and work minimization"). The counts still ride the terms exchange in the
 * one-sided case, where the role does not consume them but the single-pass
 * element bounds do (see exchange.ts, psiElementBounds).
 *
 * Call this after a successful {@link exchangeTerms}, whose
 * {@link TermsExchangeResult.partnerRecordCount} supplies
 * `partnerRecordCount`.
 *
 * @param tieIdentities Given, an equal-count tie makes the party whose
 *   `identity` sorts first the receiver, and falls to the handshake role only
 *   when either name is absent or the two are equal. Omitted, the tie goes to
 *   the handshake initiator.
 */
export function resolveRole(
  handshakeRole: HandshakeRole,
  localOutput: Output,
  partnerOutput: Output,
  localRecordCount: number,
  partnerRecordCount: number,
  tieIdentities?: RoleTieIdentities,
): PsiRole {
  // One-sided output: the party that expects output is the receiver regardless
  // of the counts -- it is the only party that learns the result.
  if (localOutput.expectsOutput && !partnerOutput.expectsOutput)
    return "receiver";
  if (!localOutput.expectsOutput && partnerOutput.expectsOutput)
    return "sender";

  // Both expect output: the assignment is free, so minimize total work.
  return pickRole(
    localRecordCount,
    partnerRecordCount,
    handshakeRole,
    tieIdentities,
  );
}
