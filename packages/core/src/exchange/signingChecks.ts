import {
  OperatorConfigError,
  markStatesItsOwnNextStep,
} from "@alcove/errors/errors";
import {
  annotate,
  annotationKey,
  annotationOf,
} from "@alcove/errors/failureAnnotation";
import { reasonTermsCannotStateIdentity } from "@alcove/linkage-terms/linkageTermsSchema";
import { partnerPinIsPresent } from "../config/signing.ts";
import {
  partnerCommandsInline,
  partnerFingerprintCommands,
} from "@alcove/failure-causes/partnerCommands";
import {
  CERTIFICATE_DIVERGENCE_ABORT_REASON,
  PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
  PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
  PARTNER_CERTIFICATE_UNAUTHORIZED_IDENTITY_ABORT_REASON,
  PARTNER_CERTIFICATE_UNREADABLE_ABORT_REASON,
  PARTNER_CERTIFICATE_UNRECORDED_ABORT_REASON,
  PARTNER_CERTIFICATE_UNVERIFIED_ABORT_REASON,
  UNNAMED_PARTY_ABORT_REASON,
  sendAbort,
  type AbortReasonAfterTerms,
} from "@alcove/connection/partnerAbortFrame";
import { ReceiptVerificationError } from "../records/signedReceipt.ts";
import {
  boundedWireCertificateSchema,
  certificateAuthorizesIdentity,
  checkCertificateSelfSignature,
  computeCertificateFingerprint,
  matchesPinnedFingerprint,
  verifyPartnerSuccession,
  withPartnerCertificateCondition,
} from "../records/signingIdentity.ts";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  PartnerPredecessor,
  SigningConfig,
  SigningMode,
} from "../config/signing.ts";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { MlDsa87Support } from "../records/mlDsa87.ts";
import type {
  CertificateBody,
  PartnerCertificateCondition,
  SignatureCheck,
  SigningCertificate,
  SuccessionStatement,
} from "../records/signingIdentity.ts";

// The receipt-signing checks an exchange applies: the config gates run before
// it starts, the receipt bindings held at the terms exchange and again at the
// signature swap, and the terms-time resolution of the partner's certificate pin.

// The web app's signing control, as its labels read (SignedReceiptCard in
// apps/web/src/exchange), for a remedy whose partner may be a web party.
const WEB_SIGNING_TURNED_ON =
  "'Sign a receipt' turned on under 'Signed receipt'";

/**
 * Where each application shows a party its own fingerprint, for a remedy that
 * asks the partner for theirs: a clause, lowercase, with no closing stop.
 */
export const WHERE_A_PARTNER_FINDS_ITS_FINGERPRINT =
  "the web app shows it under 'Signed receipt', and the command line prints " +
  `it with ${partnerCommandsInline(partnerFingerprintCommands())}`;

/**
 * Refuse a `signing.mode` the exchange has no run path for, before it
 * runs. Allowlists `certificate` (signs and swaps a dual-signed receipt)
 * and `none`; `session-derived` and any other value would otherwise
 * complete the exchange and leave the operator the ordinary unsigned
 * record with no signal that the receipt it asked for was never produced.
 * An {@link OperatorConfigError}: `signing` is always this party's own
 * config, never adopted from the partner.
 */
export function assertSigningModeImplemented(
  mode: SigningMode | undefined,
): void {
  if (mode === undefined || mode === "none" || mode === "certificate") return;
  throw new OperatorConfigError(
    'this signing.mode is not supported: only "certificate" produces a ' +
      'receipt, and "session-derived" is not built. Set signing.mode to ' +
      '"certificate" to sign receipts, or to "none" to run unsigned.',
  );
}

/**
 * Refuse a `certificate`-mode exchange that pins no partner fingerprint and
 * cannot establish one, before it runs. A run that signs in band presents and
 * reads a certificate at the terms exchange, so a first authenticated contact
 * pins there ({@link resolvePartnerCertificateOrAbort}) and needs no pin on
 * file. A run that does not sign in band -- one holding no session key, and so
 * no authenticated setup step to present a certificate on -- has no such
 * route: it would reach a signature swap that rejects unconditionally on an
 * absent pin, after this party's data had crossed, keeping at most the
 * self-attested record of that disclosure
 * ({@link exchangeRecordFromFailure}). An {@link OperatorConfigError}:
 * `signing` is always this party's own config. Scoped to `certificate`
 * mode; `none` and an absent block need no pin.
 *
 * @param signsInBand Whether this run presents and reads a certificate at the
 *   terms exchange, which is the signing identity and session key
 *   {@link runExchange} holds.
 */
export function assertCertificateModePinsPartner(
  signing: SigningConfig | undefined,
  signsInBand: boolean,
): void {
  if (signing?.mode !== "certificate") return;
  if (signsInBand) return;
  if (partnerPinIsPresent(signing.partnerFingerprint)) return;
  throw new OperatorConfigError(
    "this exchange signs receipts (signing.mode: certificate) but has no " +
      "partner fingerprint, and this run cannot get one because it does not " +
      "use an authenticated connection. It would send your data and then " +
      "stop with no result and no receipt, keeping at most the exchange " +
      "record of that disclosure, or nothing where record writing is off. " +
      "Run this exchange over an authenticated connection, whose first run " +
      "records your partner's fingerprint, or accept an invitation that " +
      "states it, or set signing.partner_fingerprint by hand, or set " +
      'signing.mode to "none" to run unsigned.',
  );
}

/**
 * Refuse a `certificate`-mode exchange whose own agreed terms name no
 * party, before it runs. A certificate is trusted by the identity its
 * holder used in the agreed terms, so an unnamed party has nothing for
 * its partner to authorize the certificate against. Held to the resolved
 * `localTerms`, not the identity argument {@link prepareForExchange}
 * takes, since that is what the run puts on the wire. The partner's half
 * is decided at the terms exchange, by
 * {@link assertSignedReceiptNamesBothParties}. An {@link OperatorConfigError}.
 */
export function assertCertificateModeNamesLocalParty(
  signing: SigningConfig | undefined,
  localTerms: LinkageTerms,
): void {
  if (signing?.mode !== "certificate") return;
  if (localTerms.identity !== undefined) return;
  throw new OperatorConfigError(
    "this exchange signs receipts (signing.mode: certificate) but your " +
      "linkage terms name no identity, and a signed receipt names both " +
      "parties. Set linkage_terms.identity to your name, or pass --identity " +
      'where the command takes it, or set signing.mode to "none" to run ' +
      "unsigned.",
  );
}

/**
 * Refuse a run that will sign a receipt when either party's agreed terms
 * hold no identity: a certificate is trusted by the identity its holder
 * used in the agreed terms, so an unnamed party has nothing for the pin to
 * authorize. Called at two points over the same pair -- the terms
 * exchange, before the bootstrap frame or any key or payload moves, and
 * the signature swap itself. A {@link ReceiptVerificationError}: the
 * failing binding may be the partner's, not this party's config. Returns
 * the two names it held to being present.
 */
export function assertSignedReceiptNamesBothParties(
  localTerms: LinkageTerms,
  partnerTerms: LinkageTerms,
): { local: string; partner: string } {
  if (localTerms.identity !== undefined && partnerTerms.identity !== undefined)
    return { local: localTerms.identity, partner: partnerTerms.identity };
  throw new ReceiptVerificationError(
    "a signed receipt names both parties, and " +
      (localTerms.identity === undefined
        ? partnerTerms.identity === undefined
          ? "neither party's agreed terms name an identity"
          : "your agreed terms name none"
        : "your partner's agreed terms name none") +
      ". Set linkage_terms.identity on both sides (in the web app, 'Your " +
      `name or agency', with ${WEB_SIGNING_TURNED_ON}), or run without ` +
      "receipt signing.",
  );
}

/**
 * Refuse a run whose own signing certificate does not authorize the
 * identity in this party's agreed terms: a certificate bound to
 * any other name signs a receipt that verifies nowhere, including its own
 * `receipt verify`. Applied at the terms exchange, before any linkage key
 * or payload row crosses, and again at the swap
 * ({@link assertReceiptBindingsOrAbort}). An {@link OperatorConfigError},
 * not {@link ReceiptVerificationError}: both disagreeing values are this
 * party's own, nothing partner-controlled. The message names both values,
 * last, after the remedy.
 *
 * A certificate bound to a label a terms document cannot state
 * ({@link reasonTermsCannotStateIdentity}, @alcove/linkage-terms/linkageTermsSchema)
 * takes a message of its own: no terms document can name that label, so the
 * remedy above is one its holder cannot perform, and the exit is a re-key
 * under a label the terms admit followed by a re-pin at every partner. It
 * names no part of the label, for the reason that predicate gives.
 * @internal
 */
export function assertLocalCertificateAuthorizesAgreedIdentity(
  certificate: CertificateBody,
  agreedIdentity: string,
): void {
  if (certificateAuthorizesIdentity(certificate, agreedIdentity)) return;
  const unstatable = reasonTermsCannotStateIdentity(certificate.identity);
  if (unstatable !== undefined)
    throw new OperatorConfigError(
      "your signing certificate is bound to a name linkage terms cannot " +
        `hold (${unstatable}), so your partner cannot accept it. Create a ` +
        "new signing identity with 'alcove identity fingerprint --force " +
        "--identity' under a name linkage_terms.identity can hold, then have " +
        "every partner pin the new fingerprint. The agreed terms name " +
        `"${agreedIdentity}".`,
    );
  throw new OperatorConfigError(
    "your signing certificate is bound to a name other than the identity " +
      "in your agreed linkage terms, so your partner would refuse it. Set " +
      "linkage_terms.identity to the name on the certificate, or sign " +
      "with an identity bound to the name in the agreed terms. The " +
      `certificate is bound to "${certificate.identity}"; the agreed terms ` +
      `name "${agreedIdentity}".`,
  );
}

/**
 * Refuse a run whose own signing certificate a partner on this build would
 * refuse as one the wire format does not admit, before the terms exchange
 * puts it on the wire: the bounded wire parse the partner applies
 * ({@link boundedWireCertificateSchema}) is held to the certificate here
 * first. The identity file's own parse is unbounded, as the operator's
 * document, so a certificate it admits can fail the partner's. An
 * {@link OperatorConfigError}: the certificate is this party's own.
 *
 * A partner on an earlier build that reads only v1 certificates still refuses
 * a v2 one at the terms exchange; that refusal reaches this party as the
 * partner's abort (docs/spec/SIGNED_RECEIPT.md, "Limits").
 */
export function assertPartnerReadsLocalCertificate(
  certificate: SigningCertificate,
): void {
  if (boundedWireCertificateSchema.safeParse(certificate).success) return;
  throw new OperatorConfigError(
    "your signing certificate is one your partner's run cannot read, so " +
      "this run stopped before sending your linkage terms or any data. Its " +
      "identity is longer than linkage terms admit, or the certificate is " +
      "damaged. Make a new signing " +
      "identity with 'alcove identity fingerprint --force', then have every " +
      "partner pin the new fingerprint.",
  );
}

/**
 * Hold the two receipt bindings that follow from the agreed terms alone --
 * both parties named ({@link assertSignedReceiptNamesBothParties}) and
 * this party's own certificate authorizing the name under which it agreed on
 * the terms ({@link assertLocalCertificateAuthorizesAgreedIdentity}) --
 * sending the partner a best-effort abort before either refusal propagates.
 * Applied at
 * the terms exchange and again at the signature swap, over the same three
 * values, so the two points cannot drift into different predicates or
 * abort reasons. Returns the two names.
 *
 * @internal exported for the swap-side abort test, which cannot reach this
 *   point through `runExchange`: the terms-exchange application refuses
 *   the same inputs first.
 */
export async function assertReceiptBindingsOrAbort(
  conn: MessageConnection,
  localTerms: LinkageTerms,
  partnerTerms: LinkageTerms,
  certificate: CertificateBody,
): Promise<{ local: string; partner: string }> {
  let namedParties: { local: string; partner: string };
  try {
    namedParties = assertSignedReceiptNamesBothParties(
      localTerms,
      partnerTerms,
    );
  } catch (err) {
    await sendAbort(conn, [UNNAMED_PARTY_ABORT_REASON]);
    throw err;
  }
  try {
    assertLocalCertificateAuthorizesAgreedIdentity(
      certificate,
      namedParties.local,
    );
  } catch (err) {
    await sendAbort(conn, [CERTIFICATE_DIVERGENCE_ABORT_REASON]);
    throw err;
  }
  return namedParties;
}

/**
 * The step each check failure of a partner certificate names on a first
 * contact, after the literal {@link PARTNER_CERTIFICATE_REFUSAL_MESSAGES}
 * registers for it: no pin is on file yet, so the step sets one.
 */
const FIRST_CONTACT_CHECK_FAILURE_STEPS = {
  unverified:
    "Their signing identity is damaged. Ask your partner to make a new one " +
    "and send you only its fingerprint, and set signing.partner_fingerprint " +
    "to it.",
  unauthorizedIdentity:
    "Ask your partner to sign with the certificate bound to the identity in " +
    "their terms, or to set that identity to the name their certificate holds.",
} as const;

/**
 * The step each check failure names where a pin is on file, after the literal
 * {@link PARTNER_CERTIFICATE_REFUSAL_MESSAGES} registers for it. The pin is
 * unchanged and no step sets one: the partner fixes its own signing identity,
 * and a new one that passes both checks reaches the divergent refusal on the
 * next run. A display layer tells this path from a first contact by finding
 * the step in the failure text.
 */
export const PINNED_PARTNER_CERTIFICATE_CHECK_FAILURE_STEPS = {
  unverified:
    "Their signing identity is damaged. The pin on file is unchanged. Ask " +
    "your partner to make a new signing identity, then run the exchange again.",
  unauthorizedIdentity:
    "The pin on file is unchanged. Ask your partner to sign with the " +
    "certificate bound to the identity in their terms, then run the exchange " +
    "again.",
} as const;

/**
 * The five refusals the terms-time pin resolution raises, by the condition the
 * partner's certificate met, each holding the abort reason its refusal sends
 * the partner and the message it raises to this party's operator.
 *
 * Both are fixed literals holding no byte from the partner's frame. The abort
 * reason reads correctly from either side -- the frame is a disclosure to the
 * partner like any other, so none of them names a fingerprint, a certificate
 * field, or any other value. The message states that the run stopped before
 * any linkage key or payload row was sent (`absent`'s, in plainer words, that
 * none of this party's data was), which is what the refusal buys over
 * the same failure at the signature swap, and then names its own next step,
 * but for `divergent`'s, which is the opening of the message
 * {@link divergentPartnerCertificateMessage}, or
 * {@link replacedPartnerCertificateMessage}, completes with both fingerprints,
 * and for the two check failures', which are the opening of a message that
 * adds the step for its path ({@link refusePartnerCertificate}).
 *
 * Keyed on the vocabulary the swap's own refusals use
 * (PARTNER_CERTIFICATE_MISMATCH_OBSERVED, records/signingIdentity.ts), so one
 * name means one condition wherever it is raised and a key here that no
 * condition matches does not compile. Partial: nothing is pinned yet at the
 * terms exchange, so `unpinned` has no refusal here.
 */
const PARTNER_CERTIFICATE_REFUSALS = {
  unreadable: {
    abortReason: PARTNER_CERTIFICATE_UNREADABLE_ABORT_REASON,
    message:
      "your partner presented a signing certificate this version of Alcove " +
      "cannot read. The run stopped before any linkage key or payload row " +
      "was sent. Ask your partner to check that you both run the same " +
      "Alcove version. If the versions match, their signing identity is " +
      "damaged: ask them to make a new one and send you only its " +
      "fingerprint, and set signing.partner_fingerprint to it. Or set " +
      'signing.mode to "none" to run unsigned.',
  },
  absent: {
    abortReason: PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
    message:
      "your partner does not sign receipts, and this exchange does " +
      "(signing.mode: certificate), so the run stopped before any of your " +
      "data was sent. Ask your partner to sign receipts " +
      '(signing.mode "certificate" with a signing identity of their own on ' +
      `the command line, or ${WEB_SIGNING_TURNED_ON} in the web app), or ` +
      'set signing.mode to "none" to run without a receipt.',
  },
  unverified: {
    abortReason: PARTNER_CERTIFICATE_UNVERIFIED_ABORT_REASON,
    message:
      "your partner's signing certificate does not verify under its own key, " +
      "so the run stopped before any linkage key or payload row was sent.",
  },
  unauthorizedIdentity: {
    abortReason: PARTNER_CERTIFICATE_UNAUTHORIZED_IDENTITY_ABORT_REASON,
    message:
      "your partner's signing certificate is bound to a name other than the " +
      "identity in their agreed linkage terms. The run stopped before any " +
      "linkage key or payload row was sent.",
  },
  divergent: {
    abortReason: PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
    message:
      "your partner's signing certificate is not the one pinned in " +
      "signing.partner_fingerprint. The run stopped before any linkage key " +
      "or payload row was sent, and the pin on file is unchanged.",
  },
} as const satisfies Partial<
  Record<
    PartnerCertificateCondition,
    { abortReason: AbortReasonAfterTerms; message: string }
  >
>;

/**
 * The five terms-time pin refusals by what the partner's certificate did, so a
 * display layer composing its own remedy copy for one of them identifies it
 * from the literal core raised rather than from a fragment of it: each raised
 * message is its literal whole, but for `divergent`, `unverified` and
 * `unauthorizedIdentity`, whose raised messages start with it
 * ({@link divergentPartnerCertificateMessage}, and the step each check
 * failure adds for its path). The remedies
 * these messages name are configuration-file edits, which is the right
 * instruction for the command line and not one every seat's operator can take.
 *
 * Keyed rather than listed: a consumer's own copy is declared over this union,
 * so a refusal added to the table is a compile error there rather than a case
 * that falls through to the message it cannot act on.
 */
export const PARTNER_CERTIFICATE_REFUSAL_MESSAGES = Object.fromEntries(
  Object.entries(PARTNER_CERTIFICATE_REFUSALS).map(([condition, refusal]) => [
    condition,
    refusal.message,
  ]),
) as {
  [
    K in keyof typeof PARTNER_CERTIFICATE_REFUSALS
  ]: (typeof PARTNER_CERTIFICATE_REFUSALS)[K]["message"];
};

/** `K` unchanged, refusing any key the swap's condition vocabulary does not
 * hold: a projection whose keys widened to `string` fails this constraint,
 * rather than typing a consumer's copy table over `string`. */
type PartnerCertificateConditionKey<K extends PartnerCertificateCondition> = K;

/** Which of the five refusals {@link PARTNER_CERTIFICATE_REFUSAL_MESSAGES}
 * holds: the condition the terms-time pin resolution refused on. */
export type PartnerCertificateRefusalKind = PartnerCertificateConditionKey<
  keyof typeof PARTNER_CERTIFICATE_REFUSAL_MESSAGES
>;

/**
 * Send the partner the abort `condition` calls for and return the refusal to
 * raise for it, marked {@link markStatesItsOwnNextStep} per instance on the
 * convention `TransportWriteIndeterminateError` (`./errors.ts`) states: an
 * error is marked exactly when it holds its own next step, and each of these
 * messages ends in one. The mark suppresses the CLI's generic advisory and lets
 * a display layer show the message instead of fixed copy -- which is what
 * keeps a divergent pin from being reported as an ordinary failed partner
 * check.
 *
 * The mark is per instance rather than on {@link ReceiptVerificationError}: the
 * receipt step raises that class for a signature that does not verify too, and
 * that message prescribes no step of its own.
 *
 * Returning the refusal rather than raising it leaves the `throw` at the call
 * site, so the branch that refused reads whole. The abort goes first and is
 * best effort: the refusal is one-sided, so without that frame a peer deriving
 * no refusal of its own waits out its peer-inactivity budget.
 *
 * The refusal also holds the condition it refused on, on the vocabulary the
 * swap's own refusals use, so one name means one condition at both points. All
 * five fire before this party's payload crosses, so none of them reaches a
 * record build; holding them to the one vocabulary is what keeps that true of
 * the names rather than of where they happen to be raised.
 */
async function refusePartnerCertificate(
  conn: MessageConnection,
  condition: Exclude<PartnerCertificateRefusalKind, "divergent">,
  pinOnFile = false,
): Promise<ReceiptVerificationError> {
  const { abortReason, message } = PARTNER_CERTIFICATE_REFUSALS[condition];
  await sendAbort(conn, [abortReason]);
  const step =
    condition === "unverified" || condition === "unauthorizedIdentity"
      ? (pinOnFile
          ? PINNED_PARTNER_CERTIFICATE_CHECK_FAILURE_STEPS
          : FIRST_CONTACT_CHECK_FAILURE_STEPS)[condition]
      : undefined;
  return withPartnerCertificateCondition(
    markStatesItsOwnNextStep(
      new ReceiptVerificationError(
        step === undefined ? message : `${message} ${step}`,
      ),
    ),
    condition,
  );
}

/** The two fingerprints a `divergent` refusal met: the pin on file and the
 * fingerprint of the certificate the partner presented. */
export interface DivergentPartnerCertificate {
  pinned: string;
  presented: string;
}

const DIVERGENT_PARTNER_CERTIFICATE =
  annotationKey<DivergentPartnerCertificate>("divergent partner certificate");

/**
 * The command-line message of a `divergent` refusal: the fixed literal
 * {@link PARTNER_CERTIFICATE_REFUSAL_MESSAGES} registers, both fingerprints,
 * the check with the partner that comes first, the one step that trusts the
 * presented certificate, bound to its fingerprint, where the partner changed
 * signing identity, and the step where they did not. Both values are digests
 * this party derived or holds, so the message holds no partner-authored text.
 */
export function divergentPartnerCertificateMessage({
  pinned,
  presented,
}: DivergentPartnerCertificate): string {
  return (
    `${PARTNER_CERTIFICATE_REFUSALS.divergent.message} Pinned fingerprint: ` +
    `${pinned}. Presented fingerprint: ${presented}. Before you change the ` +
    "pin, ask your partner for their fingerprint " +
    `(${WHERE_A_PARTNER_FINDS_ITS_FINGERPRINT}) and check it against the ` +
    "presented one. " +
    "If they changed signing identity and the presented fingerprint is " +
    "theirs, trust it with " +
    `'alcove config set signing.partner_fingerprint=${presented}', giving it the ` +
    "same --config-file if this run was given one, and run the exchange " +
    "again. If they did not change it, keep the pin and ask them to sign " +
    "with the identity whose fingerprint is pinned, then run the exchange again."
  );
}

/**
 * The sentence a `divergent` refusal's message holds, after the fixed literal,
 * where the presented certificate is the one `signing.partner_predecessor`
 * records ({@link replacedPartnerCertificateMessage}), so a display layer
 * composing its own copy tells that case from the message text.
 */
export const REPLACED_PARTNER_CERTIFICATE_SENTENCE =
  "Your partner presented the signing certificate they replaced, which " +
  "signing.partner_predecessor records.";

/**
 * The command-line message of a `divergent` refusal whose presented
 * certificate is the one a verified succession replaced: the fixed literal,
 * {@link REPLACED_PARTNER_CERTIFICATE_SENTENCE}, the date of the move, both
 * fingerprints, the step that sends the partner back to its current identity,
 * and then the trust step, for a partner that went back on purpose. The date
 * is this party's own schema-checked `replaced_on`, and the fingerprints are
 * digests, so the message holds no partner-authored text.
 */
export function replacedPartnerCertificateMessage(
  { pinned, presented }: DivergentPartnerCertificate,
  replacedOn: string,
): string {
  return (
    `${PARTNER_CERTIFICATE_REFUSALS.divergent.message} ` +
    `${REPLACED_PARTNER_CERTIFICATE_SENTENCE} Your configuration records it ` +
    `as replaced on ${replacedOn}. Pinned fingerprint: ${pinned}. Presented ` +
    `fingerprint: ${presented}. Ask your partner to sign with their current ` +
    "signing identity, the one whose fingerprint is pinned, then run the " +
    "exchange again. The replaced identity's signatures are only as strong as P-256. If they tell you they went back to the replaced identity on " +
    "purpose, trust it with " +
    `'alcove config set signing.partner_fingerprint=${presented}', giving it the ` +
    "same --config-file if this run was given one."
  );
}

/**
 * The two fingerprints of the `divergent` refusal `error`, or a link of its
 * `cause` chain, raised; `undefined` for any other failure. A display layer
 * shows both and binds its trust step to `presented`.
 */
export function divergentPartnerCertificate(
  error: unknown,
): DivergentPartnerCertificate | undefined {
  return annotationOf(error, DIVERGENT_PARTNER_CERTIFICATE);
}

/**
 * Send the partner the `divergent` abort and return the refusal to raise.
 * `replacedOn` is the date `signing.partner_predecessor` records where the
 * presented certificate is that predecessor, and selects only the message.
 */
async function refuseDivergentPartnerCertificate(
  conn: MessageConnection,
  divergence: DivergentPartnerCertificate,
  replacedOn: string | undefined,
): Promise<ReceiptVerificationError> {
  await sendAbort(conn, [PARTNER_CERTIFICATE_REFUSALS.divergent.abortReason]);
  return annotate(
    withPartnerCertificateCondition(
      markStatesItsOwnNextStep(
        new ReceiptVerificationError(
          replacedOn === undefined
            ? divergentPartnerCertificateMessage(divergence)
            : replacedPartnerCertificateMessage(divergence, replacedOn),
        ),
      ),
      "divergent",
    ),
    DIVERGENT_PARTNER_CERTIFICATE,
    Object.freeze({ ...divergence }),
  );
}

/**
 * Inputs to {@link resolvePartnerCertificateOrAbort}: what the terms exchange
 * read off the partner's envelope, this party's configured pin, and the
 * callback that records a freshly adopted one.
 */
export interface PartnerCertificateResolution {
  /** The partner's presented certificate, shape-validated by the bounded wire
   * schema, or `undefined` when it presented none or presented a value that
   * failed that parse. */
  partnerCertificate: SigningCertificate | undefined;
  /** Whether that value was present on the wire and failed the bounded parse. */
  partnerCertificateMalformed: boolean;
  /** The configured `signing.partner_fingerprint`, absent on a first contact. */
  pinnedFingerprint: string | undefined;
  /** The configured `signing.partner_predecessor`. Read only to word the
   * refusal of a certificate other than the pin; never accepted. */
  partnerPredecessor?: PartnerPredecessor;
  /** The identity under which the partner agreed on the terms, which a
   * certificate adopted on a first contact, or presented in place of the pin,
   * has to authorize: the swap verifies the presented
   * certificate against this same name, so a fingerprint pinned against any
   * other one names a party whose receipts this exchange refuses. */
  partnerAgreedIdentity: string;
  /** Called with a freshly adopted fingerprint and how the adopted
   * certificate's self-signatures were checked, at the moment of adoption and
   * before the run goes on. A caller persists the value here rather than after
   * the run, so a run that pins and then fails mid-round does not re-pin blind
   * on the next attempt. Awaited, so a throw or a rejected promise stops the
   * run, having sent the partner an abort and disclosed no linkage key or
   * payload row. */
  onPartnerCertificatePinned?: PartnerCertificatePinRecorder;
  /** The succession statement the partner presented beside its certificate,
   * shape-validated by the bounded wire schema, or `undefined` when it
   * presented none or one that failed that parse. */
  partnerSuccession?: SuccessionStatement;
  /** Whether that statement was present on the wire and failed the bounded
   * parse. */
  partnerSuccessionMalformed?: boolean;
  /** Records the move a verified succession made, before the run goes on. */
  onPartnerCertificateMoved?: PartnerCertificateMoveRecorder;
  /** Tells the operator of a move no caller recorded. */
  onPartnerCertificateMoveUnrecorded?: PartnerCertificateMoveUnrecordedNotice;
  /** What this runtime does with ML-DSA-87; the process's probes by default. */
  mlDsa87?: MlDsa87Support;
}

/**
 * How the terms exchange checked the self-signatures of the partner
 * certificate it adopted or moved the pin to: each one verified, or the ECDSA
 * one verified and the ML-DSA-87 one went unchecked, since this runtime does
 * not verify ML-DSA-87 (docs/spec/SIGNED_RECEIPT.md, "Limits").
 */
export type PinnedCertificateSelfSignature = Exclude<SignatureCheck, "failed">;

/** Records a fingerprint adopted on a first authenticated contact. */
export type PartnerCertificatePinRecorder = (
  fingerprint: string,
  selfSignature: PinnedCertificateSelfSignature,
) => void | Promise<void>;

/** Tells the operator of a {@link PartnerCertificateMove} no caller recorded;
 * `successorSelfSignature` is how the successor's self-signatures were
 * checked. */
export type PartnerCertificateMoveUnrecordedNotice = (
  move: PartnerCertificateMove,
  successorSelfSignature: PinnedCertificateSelfSignature,
) => void;

/** The two fingerprints of a pin a verified succession moved: the
 * predecessor's, which is the pin on file, and the successor's, which the run
 * continues with. */
export interface PartnerCertificateMove {
  predecessor: string;
  successor: string;
}

/**
 * Records a {@link PartnerCertificateMove} where the caller keeps the pin,
 * replacing it only where the value on file is still `move.predecessor`.
 * `successorSelfSignature` is how the successor's self-signatures were
 * checked. Resolves to whether it recorded the move; a throw or a rejected
 * promise counts as not recorded.
 */
export type PartnerCertificateMoveRecorder = (
  move: PartnerCertificateMove,
  successorSelfSignature: PinnedCertificateSelfSignature,
) => boolean | Promise<boolean>;

/**
 * The command-line message for a verified succession no caller recorded:
 * the run continues with the successor, the pin on file is unchanged, and the
 * step that records the move, bound to the successor's fingerprint. Both
 * values are digests this party derived, so the message contains no
 * partner-authored text.
 */
export function partnerCertificateMoveUnrecordedMessage({
  predecessor,
  successor,
}: PartnerCertificateMove): string {
  return (
    "your partner's signing certificate changed, and their pinned " +
    "certificate signed a statement naming the new one, so this run " +
    "continues with it. The pin on file is unchanged. " +
    `Pinned fingerprint: ${predecessor}. New ` +
    `fingerprint: ${successor}. To record the change, run 'alcove config ` +
    `set signing.partner_fingerprint=${successor}', giving it the same ` +
    "--config-file if this run was given one."
  );
}

/**
 * Hand a verified succession's move to the caller's recorder, and tell the
 * operator where none recorded it. A recorder that throws counts as one that
 * did not record: the statement has authenticated the successor, so a failure
 * to record the move does not stop the run (docs/spec/SIGNED_RECEIPT.md,
 * "Where the moved pin cannot be recorded").
 */
async function recordPartnerCertificateMove(
  resolution: PartnerCertificateResolution,
  move: PartnerCertificateMove,
  successorSelfSignature: PinnedCertificateSelfSignature,
): Promise<void> {
  let recorded = false;
  try {
    recorded =
      (await resolution.onPartnerCertificateMoved?.(
        Object.freeze({ ...move }),
        successorSelfSignature,
      )) === true;
  } catch {
    recorded = false;
  }
  if (!recorded)
    resolution.onPartnerCertificateMoveUnrecorded?.(
      Object.freeze({ ...move }),
      successorSelfSignature,
    );
}

/**
 * Hold a presented partner certificate to the two checks any certificate a pin
 * could name has to pass: its self-signature verifies under its own key, and it
 * authorizes the identity under which the partner agreed on the terms, which
 * the swap holds it to. A certificate failing either can never sign a receipt
 * this exchange accepts, so a pin naming it is one no run could satisfy. Run
 * before a first contact adopts the fingerprint and before a certificate other
 * than the pin is refused with the step that trusts it, so a failure withholds
 * that step. Sends the partner the failed check's abort and raises its refusal,
 * whose step is the pinned one where `pinOnFile`.
 *
 * @returns how the certificate's self-signatures were checked.
 * @throws {ReceiptVerificationError}
 */
async function assertPartnerCertificatePinnableOrAbort(
  conn: MessageConnection,
  partnerCertificate: SigningCertificate,
  resolution: PartnerCertificateResolution,
  pinOnFile: boolean,
): Promise<PinnedCertificateSelfSignature> {
  const selfSignature = await checkCertificateSelfSignature(
    partnerCertificate,
    resolution.mlDsa87,
  );
  if (selfSignature === "failed")
    throw await refusePartnerCertificate(conn, "unverified", pinOnFile);
  if (
    !certificateAuthorizesIdentity(
      partnerCertificate,
      resolution.partnerAgreedIdentity,
    )
  )
    throw await refusePartnerCertificate(
      conn,
      "unauthorizedIdentity",
      pinOnFile,
    );
  return selfSignature;
}

/**
 * Resolve the partner certificate fingerprint this run verifies its receipt
 * against, from the certificate the partner presented on the terms exchange.
 * A configured pin governs when one is on file; otherwise this is the first
 * authenticated contact and the presented certificate's fingerprint is adopted
 * and handed to the caller to record. The resolved value is what the signature
 * swap checks the presented certificate against, so one value governs both
 * points.
 *
 * Five outcomes refuse, each sending the partner a best-effort abort first --
 * the refusal is one-sided, so without the frame a peer deriving no refusal of
 * its own waits out its peer-inactivity budget. A certificate the wire format
 * does not admit, no certificate at all, a certificate that on a first contact
 * or in place of the pin either does not verify under its own key or does not
 * authorize the identity under which the partner agreed on the terms
 * ({@link assertPartnerCertificatePinnableOrAbort}), and a certificate passing
 * both that diverges from the pin are each a {@link ReceiptVerificationError}: the disagreeing value is the
 * partner's, not this party's config. All five fire at the terms exchange,
 * before the bootstrap frame and before any linkage key or payload row moves.
 *
 * A sixth outcome ends the run without being a refusal of the partner: an
 * `onPartnerCertificatePinned` that throws or rejects, which is a caller that
 * could not record the adopted pin. It sends its own abort and propagates the caller's
 * error unchanged.
 *
 * A certificate diverging from the pin is taken instead where the partner
 * presented a succession statement whose five checks all hold
 * ({@link verifyPartnerSuccession}): the run continues with the successor's
 * fingerprint, handing the move to `onPartnerCertificateMoved` to record, and
 * the pin on file is changed only by that caller. A statement that fails any
 * check, or that failed the bounded parse, is refused as a divergence.
 *
 * A divergent certificate that is the one `partnerPredecessor` records is
 * refused the same way, with the same abort reason and annotation; only the
 * message differs, telling the operator to send the partner back to its
 * current identity ({@link replacedPartnerCertificateMessage}).
 *
 * @returns the fingerprint the signature swap verifies against.
 * @throws {ReceiptVerificationError}
 * @internal
 */
export async function resolvePartnerCertificateOrAbort(
  conn: MessageConnection,
  resolution: PartnerCertificateResolution,
): Promise<string> {
  const { partnerCertificate, pinnedFingerprint } = resolution;
  if (resolution.partnerCertificateMalformed) {
    throw await refusePartnerCertificate(conn, "unreadable");
  }
  if (partnerCertificate === undefined) {
    throw await refusePartnerCertificate(conn, "absent");
  }
  if (partnerPinIsPresent(pinnedFingerprint)) {
    // Constant time over the decoded digest bytes, and a malformed configured
    // pin fails it rather than matching (matchesPinnedFingerprint). The
    // presented certificate's own self-signature is not checked here: the
    // fingerprint covers the body alone, so the swap is where the signature
    // beside that body is weighed.
    if (await matchesPinnedFingerprint(partnerCertificate, pinnedFingerprint))
      return pinnedFingerprint;
    const succession =
      resolution.partnerSuccession === undefined ||
      resolution.partnerSuccessionMalformed === true
        ? undefined
        : await verifyPartnerSuccession({
            statement: resolution.partnerSuccession,
            presented: partnerCertificate,
            pinnedFingerprint,
            partnerAgreedIdentity: resolution.partnerAgreedIdentity,
            ...(resolution.mlDsa87 !== undefined && {
              mlDsa87: resolution.mlDsa87,
            }),
          });
    if (succession?.verified === true) {
      await recordPartnerCertificateMove(
        resolution,
        {
          predecessor: succession.predecessor,
          successor: succession.successor,
        },
        succession.successorSelfSignature,
      );
      return succession.successor;
    }
    await assertPartnerCertificatePinnableOrAbort(
      conn,
      partnerCertificate,
      resolution,
      true,
    );
    const predecessor = resolution.partnerPredecessor;
    const presentsPredecessor =
      predecessor !== undefined &&
      (await matchesPinnedFingerprint(
        partnerCertificate,
        predecessor.fingerprint,
      ));
    throw await refuseDivergentPartnerCertificate(
      conn,
      {
        pinned: pinnedFingerprint,
        presented: await computeCertificateFingerprint(partnerCertificate),
      },
      presentsPredecessor ? predecessor.replacedOn : undefined,
    );
  }
  const selfSignature = await assertPartnerCertificatePinnableOrAbort(
    conn,
    partnerCertificate,
    resolution,
    false,
  );
  const adopted = await computeCertificateFingerprint(partnerCertificate);
  try {
    await resolution.onPartnerCertificatePinned?.(adopted, selfSignature);
  } catch (err) {
    await sendAbort(conn, [PARTNER_CERTIFICATE_UNRECORDED_ABORT_REASON]);
    throw err;
  }
  return adopted;
}
