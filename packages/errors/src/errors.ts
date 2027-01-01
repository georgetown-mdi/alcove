import {
  annotate,
  annotationKey,
  annotationOf,
  findInCauseChain,
} from "./failureAnnotation.ts";
import type { AnnotationReadOptions } from "./failureAnnotation.ts";

/**
 * Classifies a terminal {@link ConnectionError}, with the CLI exit code in
 * parentheses.
 * - `transport`: the link failed after the transport's own retries; retrying the
 *   exchange is reasonable (69).
 * - `security`: an authentication, replay or ordering check failed; never retry
 *   it silently (77 for `AuthenticationError`).
 * - `usage`: misconfigured or misused, such as a send after close; fix something
 *   before retrying (64, as is a `transport` wrap of a usage fault).
 * - `protocol`: the peer violated the message protocol (76).
 * - `closed`: a local `MessageConnection.close` cancelled a parked operation (69);
 *   a clean remote close stays `transport` (docs/spec/WEBRTC_TRANSPORT.md,
 *   Error handling).
 */
export type ConnectionErrorKind =
  "transport" | "security" | "usage" | "protocol" | "closed";

/** A terminal connection failure, tagged with a {@link ConnectionErrorKind}. */
export class ConnectionError extends Error {
  readonly kind: ConnectionErrorKind;

  constructor(
    message: string,
    kind: ConnectionErrorKind,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ConnectionError";
    this.kind = kind;
  }
}

/**
 * What a transport's `MessageConnection.close` rejects with when it tore
 * down without the peer confirming the last frames it was handed: the partner
 * may or may not have them. Always kind `transport`. A transport subclasses it
 * to give its own message; a wrapping connection passes it through its own
 * close().
 */
export class DeliveryUnconfirmedError extends ConnectionError {
  constructor(message: string) {
    super(message, "transport");
    this.name = "DeliveryUnconfirmedError";
  }
}

/**
 * Extracts a human-readable message from an arbitrary thrown value. The single
 * shared rule for turning an `unknown` error into display text: an `Error`'s
 * `message`, falling back to `String(err)` when that message is empty (so an
 * `Error` with no message yields `"Error"` rather than a blank string), and
 * `String(err)` for any non-`Error` value (so `null`/`undefined` become
 * `"null"`/`"undefined"` rather than throwing on a `.message` dereference).
 */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message || String(err) : String(err);
}

/**
 * Wraps an arbitrary thrown value as a {@link ConnectionError}, passing an
 * existing {@link ConnectionError} through unchanged. Shared by the bridges so
 * every transport classifies a raw transport failure the same way.
 */
export function asConnectionError(
  err: unknown,
  kind: ConnectionErrorKind,
): ConnectionError {
  if (err instanceof ConnectionError) return err;
  return new ConnectionError(errorMessage(err), kind, { cause: err });
}

/**
 * The refusal raised when the two parties' agreed terms name different
 * algorithms at the run boundary (`resolveCountOnlyRun`).
 *
 * A {@link ConnectionError} of kind `protocol`, not {@link UsageError}: this
 * party's own algorithm is its own config, so a divergence means the
 * partner proceeded past the terms-exchange compatibility abort -- a
 * protocol violation, not a local misconfiguration (CLI exit 76, not 64).
 * The message names only the fixed algorithm literals, never partner text.
 */
export class AlgorithmDivergenceError extends ConnectionError {
  constructor(message: string) {
    super(message, "protocol");
    this.name = "AlgorithmDivergenceError";
  }
}

/**
 * The refusal raised when a party asserts a payload disclosure the agreed
 * terms declare no column for (`resolveDirectionDisclosesPayload`).
 *
 * A {@link ConnectionError} of kind `protocol`, not {@link UsageError}: the
 * assertion is held against a pair of documents both parties agreed on, so the
 * contradiction is a process disclosing against the terms it agreed under --
 * the classification `assertNoPayloadReceived` gives the same pair
 * when the column arrives (CLI exit 76, not 64). The constructor takes no
 * argument and holds the message itself, so no call site can compose a value
 * read off either agreed document into what the operator is shown.
 */
export class PayloadDisclosureDivergenceError extends ConnectionError {
  constructor() {
    super(
      "one party's run is set to send payload columns, but the receiving " +
        "party's linkage terms declare an empty payload.receive. No " +
        "association table or payload was sent. To send those columns, " +
        "declare them in the sender's payload.send and the receiver's " +
        "payload.receive, or remove the receiver's payload.receive so the " +
        "next run sets it from the sender's columns. To send none, set the " +
        "sender's input metadata to send no column (is_payload: false, or " +
        "role ignored).",
      "protocol",
    );
    this.name = "PayloadDisclosureDivergenceError";
  }
}

/**
 * The refusal raised when a partner presents a `deduplicate` its
 * invitation did not declare
 * (`assertPresentedDeduplicateMatchesInvitation`).
 *
 * A {@link ConnectionError} of kind `protocol`, not {@link UsageError}:
 * the contradiction is between two documents the partner authored (CLI
 * exit 76, not 64). Marked by {@link markStatesItsOwnNextStep} so the CLI's
 * hint-walker suppresses the generic "retry without re-inviting" advisory
 * -- this refusal is terminal against the held invitation and would
 * otherwise loop an unattended recurring exchange.
 */
export class InvitationTermDivergenceError extends ConnectionError {
  constructor(message: string) {
    super(message, "protocol");
    this.name = "InvitationTermDivergenceError";
    markStatesItsOwnNextStep(this);
  }
}

/**
 * Whether `error` or any link in its `cause` chain satisfies `predicate`,
 * read by {@link findInCauseChain}.
 *
 * The single shared rule for asking "is this failure, anywhere under
 * whatever wrapped it, an X?" -- a class or a message fragment. Asking it of
 * the chain rather than of the value handed over keeps the answer right
 * wherever the wrapping happens: a re-raise that replaces the message and
 * keeps the original as its `cause` stays matched. A plain object interposed
 * in the chain does not truncate it; a predicate that cares narrows with its
 * own `instanceof`.
 */
export function causeChainSome(
  error: unknown,
  predicate: (link: object) => boolean,
): boolean {
  return (
    findInCauseChain(error, (link) => predicate(link) || undefined) === true
  );
}

const STATES_OWN_NEXT_STEP = annotationKey<true>("states its own next step");

/**
 * `error`, annotated as stating its own next step, so a front end adds no
 * generic advisory or fixed next step beneath it ({@link statesItsOwnNextStep}).
 */
export function markStatesItsOwnNextStep<E extends object>(error: E): E {
  return annotate(error, STATES_OWN_NEXT_STEP, true);
}

/**
 * Whether `error` states its own next step, annotated by
 * {@link markStatesItsOwnNextStep}. Read along the `cause` chain, so a wrap of
 * such an error still states the step, unless `options.ownOnly` asks for
 * `error` itself.
 */
export function statesItsOwnNextStep(
  error: unknown,
  options: AnnotationReadOptions = {},
): boolean {
  return annotationOf(error, STATES_OWN_NEXT_STEP, options) === true;
}

/**
 * A failure the operator remedies by changing a configuration, an input, or
 * how the operation is invoked, rather than by retrying a transport. This is
 * the public API contract for the 64-vs-69 exit-code split: callers outside
 * the library, the CLI included, check `instanceof UsageError` to
 * distinguish such a problem from a transport failure and exit with 64
 * (EX_USAGE) rather than 69 (EX_UNAVAILABLE).
 *
 * `options.cause` is forwarded to `Error`, so a refusal whose detail does
 * not fit the display boundary's per-link cap can hold that detail as a
 * `cause` link of its own rather than spending the budget its operative
 * sentence and recovery step need (see `sanitizeErrorForDisplay`).
 */
export class UsageError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "UsageError";
  }
}

/**
 * The refusal for accepted linkage terms that mirror to a document the terms
 * schema rejects, whatever the accepting party sets.
 */
export class AcceptedTermsShapeError extends UsageError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AcceptedTermsShapeError";
  }
}

/**
 * Options a bounded-transport refusal takes beyond its summary message.
 *
 * @see {@link FrameSizeExceededError}
 * @see {@link DirectoryListingBoundsError}
 * @see {@link TransportOperationStalledError}
 */
interface TransportRefusalOptions {
  /**
   * Ordered detail fragments, each rendered as a capped cause link of its
   * own: one per party that chose the bytes in it, holding its own
   * first-party label so no bare value renders unexplained. A path, a
   * filename, or any other value a partner, a server, or an unbounded
   * config chose belongs here rather than in the summary -- the display
   * boundary caps each link independently, so a fragment on a link of its
   * own can only ever spend its own budget.
   */
  details?: readonly string[];
}

// Folds ordered detail fragments into a cause chain, each fragment a capped
// link of its own: the display boundary caps every link separately, so a value
// one party chose can only ever spend the budget of the link it sits alone on.
// The fragments go AHEAD of `tail` -- an existing cause to preserve, like the
// transport error a connect rejected with -- so the renderer's depth bound
// reaches every labeled detail before an opaque terminal cause.
export function chainDetailCauses(
  details: readonly [string, ...string[]],
): Error;
export function chainDetailCauses(
  details: readonly string[],
  tail: unknown,
): unknown;
export function chainDetailCauses(
  details: readonly string[],
  tail?: unknown,
): unknown {
  return details.reduceRight<unknown>(
    (cause, detail) =>
      new Error(detail, cause === undefined ? undefined : { cause }),
    tail,
  );
}

// A refusal's class-uniform recovery step ahead of its ordered detail
// fragments: the step FIRST so the renderer's depth bound reaches it before any
// detail and before whatever the caller chains behind them.
function refusalCauseChain(
  recoveryStep: string,
  details: readonly string[],
): Error {
  return chainDetailCauses([recoveryStep, ...details]);
}

/**
 * A local-configuration fault whose message, and that of any `cause`, contains
 * only this operator's own content, so the web's actionable "config" alert may
 * show it verbatim. The alert
 * keys on this type, not on any {@link UsageError}: a refusal whose message can
 * contain partner-influenced text stays outside it, as `assertPayloadSendDisclosed`
 * does. Membership does not imply phase. Every construction site is enumerated by
 * `apps/cli/test/unit/operatorConfigErrorSites.test.ts` (docs/spec/CLI_EVENTS.md).
 */
export class OperatorConfigError extends UsageError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "OperatorConfigError";
  }
}

/**
 * Why a {@link RoundSetLimitError} refused a set: `"over-set-maximum"`, more
 * values than any receiver admits (`MAX_PSI_DECODE_ELEMENTS`, or for a
 * single-pass set over file-sync `MAX_SINGLE_PASS_SET_ELEMENTS`);
 * `"over-partner-ceiling"`, more than the partner stated on the terms exchange
 * that it can receive; `"uncounted"`, the first-round check could not count
 * the set, the failure being the error's `cause`.
 */
export type RoundSetLimitReason =
  "over-set-maximum" | "over-partner-ceiling" | "uncounted";

/**
 * A set of this party's own too large to send, refused before it is built:
 * before contact, a first round over the protocol's per-set maximum or one
 * whose values could not be counted; after the terms exchange, a first round
 * over the partner's stated receive ceiling or one that could not be counted;
 * in any round, a set over either bound, with the partner sent an abort in its
 * place (docs/spec/LINKAGE_MEMORY.md, "The receive ceiling"). `reason` states
 * which. The message names the count and the bound, and is composed only from
 * counts and fixed constants. One tagged with a failure cause
 * (`set-over-limit`, by `setOverLimitError`, or `single-pass-over-limit`) takes
 * its remedy from each app's remedy map. Marked as stating its own next step
 * ({@link markStatesItsOwnNextStep}): a retry refuses identically, so the
 * CLI's generic retry advisory is suppressed.
 */
export class RoundSetLimitError extends UsageError {
  readonly reason: RoundSetLimitReason;

  constructor(
    message: string,
    reason: RoundSetLimitReason,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "RoundSetLimitError";
    markStatesItsOwnNextStep(this);
    this.reason = reason;
  }
}

/**
 * A partner's PSI set for a linkage key that holds more values than this party
 * can process, with the partner sent an abort: this party's own capacity
 * limit, not a fault in anything the partner sent. It is refused at the first
 * part of a set over this party's receive ceiling (`receivePsiSet`), when this
 * party may have sent sets of its own: its sets of earlier rounds, and a
 * sender's setup for the same round. The message names the count, this party's
 * limit, and the remedy, and is composed only from counts and fixed text.
 * States its own next step ({@link markStatesItsOwnNextStep}): a retry against
 * the same partner input refuses identically, so the CLI's generic retry
 * advisory is suppressed.
 */
export class RoundCapacityError extends UsageError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RoundCapacityError";
    markStatesItsOwnNextStep(this);
  }
}

/**
 * Whether `error` refuses a PSI set of this party's own as too large to send:
 * a {@link RoundSetLimitError}, which refuses identically on every retry and
 * at every window.
 */
export function isSetTooLargeError(
  error: unknown,
): error is RoundSetLimitError {
  return error instanceof RoundSetLimitError;
}

/**
 * This party's input cannot satisfy the agreed linkage terms, graded by
 * `decideLinkageTermsVerdict` and refused by {@link prepareForExchange} before
 * anything is sent; a front end grading earlier uses no threshold of its own.
 * Not an {@link OperatorConfigError}: on the accept path the field and key names it
 * lists come from the partner's invitation, each on a capped cause link of its own.
 */
export class LinkageTermsUnsatisfiableError extends UsageError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "LinkageTermsUnsatisfiableError";
  }
}

/**
 * A column of this party's own input that the agreed keys match on has no
 * value in any row, refused before anything is sent. Not a
 * {@link LinkageTermsUnsatisfiableError}: the terms are satisfiable, so the
 * remedy is the input file or the setting that allows the column to be blank,
 * never a renegotiation with the partner.
 */
export class MatchingColumnBlankError extends UsageError {
  constructor(message: string) {
    super(message);
    this.name = "MatchingColumnBlankError";
  }
}

/**
 * An authored standardization that contradicts its own linkage terms, found by
 * `validateStandardizationAgainstTerms` in {@link prepareForExchange}. Its message
 * contains only the author's content: an acceptor's standardization is derived from
 * the adopted terms and never reaches this throw (pinned in
 * linkageSatisfiability.test.ts).
 */
export class StandardizationTermsError extends OperatorConfigError {
  constructor(message: string) {
    super(message);
    this.name = "StandardizationTermsError";
  }
}

/**
 * A standardization step naming a function this build does not recognize, raised
 * where the step is compiled. Deterministic in the terms, so a {@link UsageError}
 * (exit 64) rather than the retryable 69. Not an {@link OperatorConfigError}: an
 * element transform comes from the partner's invitation on the accept path.
 */
export class UnknownStandardizationFunctionError extends UsageError {
  constructor(message: string) {
    super(message);
    this.name = "UnknownStandardizationFunctionError";
  }
}

/**
 * The peer's hello advertised a `lockless_rendezvous` or `retain_files` setting
 * different from this party's. Both are bilateral with no negotiation
 * (docs/spec/FILE_SYNC_MODES.md, Bilateral configuration), so both parties fail fast and
 * the cleanup paths leave both hellos in place. It is not marked
 * {@link markStatesItsOwnNextStep}: detection precedes the handshake, so there
 * is no advisory to suppress (pinned in errors.test.ts).
 */
export class BilateralModeMismatchError extends UsageError {
  constructor(message: string) {
    super(message);
    this.name = "BilateralModeMismatchError";
  }
}

/**
 * A retain-mode run refused at start-up because its outbound directory holds
 * only hellos that no partner answered. An earlier run of this party's may have
 * left them, or a partner that reads and writes that one directory may be
 * waiting on them. The fields let an app state its own remedy; both names are
 * raw, for the display sink to escape.
 */
export class UnfinishedHelloAtEntryError extends UsageError {
  /** The outbound directory. */
  readonly folder: string;
  /** Each hello's file name; at least one. */
  readonly fileNames: ReadonlyArray<string>;
  /** Those of {@link fileNames} under an id this party writes, which no run
   * ignores whatever their age. */
  readonly ownFileNames: ReadonlyArray<string>;
  /** The youngest hello's age in milliseconds, negative where the server's
   * clock is ahead. */
  readonly youngestAgeMs: number;
  /**
   * The age in milliseconds past which a run ignores every one of them, or
   * undefined where some are refused whatever their age.
   */
  readonly ignoredPastAgeMs: number | undefined;
  constructor(
    message: string,
    options: ErrorOptions & {
      folder: string;
      fileNames: ReadonlyArray<string>;
      ownFileNames: ReadonlyArray<string>;
      youngestAgeMs: number;
      ignoredPastAgeMs: number | undefined;
    },
  ) {
    super(message, { cause: options.cause });
    this.name = "UnfinishedHelloAtEntryError";
    this.folder = options.folder;
    this.fileNames = options.fileNames;
    this.ownFileNames = options.ownFileNames;
    this.youngestAgeMs = options.youngestAgeMs;
    this.ignoredPastAgeMs = options.ignoredPastAgeMs;
  }
}

/**
 * A run refused at start-up because its directories hold exchange files of
 * another run: files no waiting partner writes, or more than one hello. A run
 * that is still closing may yet delete its own among them. The fields let an
 * app state its own remedy; every name is raw, for the display sink to escape.
 */
export class OtherRunFilesAtEntryError extends UsageError {
  /** The directories read, one or two. An empty one is the login directory. */
  readonly folders: ReadonlyArray<string>;
  /**
   * Each refused file's name, then any hello's beside them; at least one. A
   * run that starts once only the refused files are gone takes that hello for
   * its partner's.
   */
  readonly fileNames: ReadonlyArray<string>;
  /**
   * The age in milliseconds past which a run ignores every one of them, or
   * undefined where age clears none.
   */
  readonly ignoredPastAgeMs: number | undefined;
  constructor(
    message: string,
    options: ErrorOptions & {
      folders: ReadonlyArray<string>;
      fileNames: ReadonlyArray<string>;
      ignoredPastAgeMs: number | undefined;
    },
  ) {
    super(message, { cause: options.cause });
    this.name = "OtherRunFilesAtEntryError";
    this.folders = options.folders;
    this.fileNames = options.fileNames;
    this.ignoredPastAgeMs = options.ignoredPastAgeMs;
  }
}

/**
 * An inbound file over {@link MAX_FRAME_SIZE_BYTES}, refused at the transport read
 * layer (the pre-`get()` size check and each adapter's per-read cap) before it is
 * held in memory. A {@link UsageError}, so the poller stops instead of re-reading
 * it. The class-wide next step takes a cause link of its own; call sites pass a
 * message with no terminal punctuation and every value someone else chose as a
 * `details` fragment (docs/spec/DISPLAY_REDACTION.md).
 */
export class FrameSizeExceededError extends UsageError {
  constructor(message: string, options?: TransportRefusalOptions) {
    super(message, {
      cause: refusalCauseChain(
        `Confirm the shared folder is dedicated to a single exchange and ` +
          `contact your partner, who may be sending a malformed or ` +
          `oversized frame.`,
        options?.details ?? [],
      ),
    });
    this.name = "FrameSizeExceededError";
    markStatesItsOwnNextStep(this);
  }
}

/**
 * A directory listing over its entry-count or filename-length bound, refused while
 * the adapter enumerates it, before the listing is held in memory. Its figures are
 * in `@alcove/file-sync/transportOperationBounds`, enforced by the CLI adapters and the
 * browser SFTP transport. Classified, marked and composed as
 * {@link FrameSizeExceededError} is; call sites pass the
 * directory path and the offending entry name as `details` fragments.
 */
export class DirectoryListingBoundsError extends UsageError {
  constructor(message: string, options?: TransportRefusalOptions) {
    super(message, {
      cause: refusalCauseChain(
        `Confirm the shared folder is dedicated to a single exchange ` +
          `between exactly two parties and holds no other files; clear any ` +
          `foreign entries or use a fresh folder.`,
        options?.details ?? [],
      ),
    });
    this.name = "DirectoryListingBoundsError";
    markStatesItsOwnNextStep(this);
  }
}

/**
 * A server-driven transport operation that made no progress within its liveness
 * bound: a hung or progress-free `list()`, `get()` or `createExclusive()` on the
 * SFTP adapter (`apps/cli/src/connection/sftpLivenessGuard.ts`) or the browser
 * SFTP transport. Classified, marked and composed as
 * {@link FrameSizeExceededError} is, but its
 * next step is a retry, since the server may recover. Call sites pass how the
 * operation stalled, its path, and any server message as `details` fragments.
 */
export class TransportOperationStalledError extends UsageError {
  constructor(message: string, options?: TransportRefusalOptions) {
    super(message, {
      cause: refusalCauseChain(
        `Verify the transport endpoint is reachable and the peer is still ` +
          `running, then retry.`,
        options?.details ?? [],
      ),
    });
    this.name = "TransportOperationStalledError";
    markStatesItsOwnNextStep(this);
  }
}

/**
 * A failed check on this implementation's own state: two derivations of one
 * quantity disagreeing, an exhaustiveness branch reached, or a precondition its
 * own callers guarantee broken. The library and CLI guards throw it rather than
 * a plain `Error` (`scripts/check-internal-fault-throws.mjs`). The CLI exits
 * 70, not 64 or the retried 69, and supplies the next step beneath an unmarked
 * instance (docs/spec/CLI_EVENTS.md, The internal-fault code).
 */
export class InternalConsistencyError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "InternalConsistencyError";
  }
}

/**
 * The failure of a PSI operation whose worker reported no progress for its
 * timeout (`shardStalledError`, `@alcove/psi/shardedPsiEngine`). Classified
 * as any unrecognized error is, so a run stopped on it is retried; its class
 * is what lets a front end name the cause ({@link isShardStalled}).
 */
export class ShardStalledError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ShardStalledError";
  }
}

/**
 * A refusal by the partner or the agreed terms: incompatible terms or protocol
 * version, a partner abort, or a frame or payload this party cannot read. A retry
 * reaches the same refusal; the CLI exits 76 (docs/WHEN_A_RUN_FAILS.md, Exit codes).
 * A plain `Error`, so the web's alerts and the event category treat it as one.
 */
export class ProtocolRefusalError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ProtocolRefusalError";
  }
}

/**
 * Which party runs the older version in a version mismatch: `"unknown"` where
 * the partner's version cannot be ordered against this build's.
 */
export type OlderVersionSide = "this-party" | "partner" | "unknown";

/**
 * A {@link ProtocolRefusalError} raised where this party refuses what the
 * partner sent as not following the exchange protocol: a frame, payload, PSI
 * setup or response it cannot read or that breaks a protocol rule, a required
 * field missing, or another protocol or wire-format version. Any other refusal
 * -- the partner's own abort, a refusal over the linkage terms -- is a plain
 * {@link ProtocolRefusalError}, as is a refusal where the fault could be either
 * party's.
 */
export class PartnerProtocolRefusalError extends ProtocolRefusalError {
  /** Set for a version mismatch only: which party runs the older version. */
  readonly olderVersion: OlderVersionSide | undefined;

  constructor(
    message: string,
    options?: ErrorOptions & { olderVersion?: OlderVersionSide | undefined },
  ) {
    super(message, options);
    this.name = "PartnerProtocolRefusalError";
    this.olderVersion = options?.olderVersion;
  }
}

/**
 * A write torn by a session drop whose outcome the transport cannot determine:
 * the operation rejects, and whether the peer holds the file is unknown
 * (docs/spec/SFTP_SESSION_RECOVERY.md). {@link FileSyncMessageLoop}'s send path, which
 * must not reuse a name the peer may have consumed, tells it apart from a
 * determined failure. A plain `Error`, so the poll loop reschedules
 * (`packages/file-sync/test/fileSyncConnection.test.ts`); only an instance
 * whose message states the recovery is marked {@link markStatesItsOwnNextStep}.
 */
export class TransportWriteIndeterminateError extends Error {
  constructor(message: string, options: { cause: unknown }) {
    super(message, options);
    this.name = "TransportWriteIndeterminateError";
  }
}

const WRITE_MAY_HAVE_ARRIVED = annotationKey<true>("write may have arrived");

/**
 * `error`, marked as the rejection of a write that may have reached the
 * partner, for a sender that rethrows the transport's own error and so keeps
 * its class and message.
 */
export function markWriteMayHaveArrived<E extends object>(error: E): E {
  return annotate(error, WRITE_MAY_HAVE_ARRIVED, true);
}

/**
 * Whether `error` or any link in its `cause` chain is a
 * {@link TransportWriteIndeterminateError} or is marked by
 * {@link markWriteMayHaveArrived}: a send's rejection reaches callers wrapped
 * by `MessageConnection.send` and by the message loop.
 */
export function isTransportWriteIndeterminate(error: unknown): boolean {
  return (
    annotationOf(error, WRITE_MAY_HAVE_ARRIVED) === true ||
    causeChainSome(
      error,
      (link) => link instanceof TransportWriteIndeterminateError,
    )
  );
}

/**
 * The abort reason an in-flight {@link FileSyncConnection} wait rejects with when
 * the connection closes mid-rendezvous or mid-send. A plain `Error`, so the CLI
 * exits 69 rather than the 64 of a misconfiguration; consumers should not catch it
 * by type. It states no next step.
 */
export class ConnectionClosedError extends Error {
  constructor(message = "connection closed during wait") {
    super(message);
    this.name = "ConnectionClosedError";
  }
}

/**
 * The peer terminated the exchange, signalled by a verified file-sync abort marker
 * or by its abort frame at a receive past the terms exchange
 * (`throwIfPartnerAbort`), so the waiting party fails fast. A `transport`
 * {@link ConnectionError}, so the {@link asConnectionError} wraps pass it through
 * and the catch's echo gate recognizes it; the CLI reads the class and exits 76.
 * Its message is fixed and contains no partner bytes.
 */
export class PeerAbortError extends ConnectionError {
  /**
   * The fixed reason the abort stated, as this build's own constant: a PSI
   * round's (`PSI_SET_TOO_LARGE_ABORT_REASON` and its siblings), the
   * responder's failed store of the next shared secret
   * (`NEXT_SECRET_STORE_FAILED_ABORT_REASON`), the initiator's failed drop
   * of the previous one (`PREVIOUS_SECRET_DROP_FAILED_ABORT_REASON`), or a
   * refusal of this party's certificate as absent, other than the one pinned,
   * or one the partner's version cannot read
   * (`PARTNER_CERTIFICATE_ABSENT_ABORT_REASON`,
   * `PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON`,
   * `PARTNER_CERTIFICATE_UNREADABLE_ABORT_REASON`), all in
   * `packages/connection/src/partnerAbortFrame.ts`; undefined for any other abort.
   */
  readonly partnerReason: string | undefined;

  /**
   * @param message - The account of the stop where the reason states one
   *   (a catalog cause's sentence); a generic one by default.
   */
  constructor(
    options?: ErrorOptions,
    partnerReason?: string,
    message = "Your partner stopped the exchange. Contact them; if " +
      "their run failed, it shows the reason.",
  ) {
    super(message, "transport", options);
    this.name = "PeerAbortError";
    this.partnerReason = partnerReason;
    annotate(this, STATES_OWN_NEXT_STEP, true);
  }
}

/**
 * An authentication failure: the key exchange rejected the shared secret or
 * the peer, the SFTP server presented a host key other than the pinned
 * one, or the WebRTC coordination server presented a TLS certificate that
 * did not verify. A retry against the same secret or the same server
 * reaches the same refusal, so the CLI gives this class `EX_NOPERM` (77)
 * rather than the retryable 69 (see docs/WHEN_A_RUN_FAILS.md, Exit codes).
 *
 * A {@link ConnectionError} of kind `"security"`, so a consumer classifying
 * on the kind still treats it as a trust-boundary failure. Not every
 * `security`-kind failure is one: a tampered frame on an authenticated
 * channel, or a partner receipt that does not verify, is a plain
 * `ConnectionError`.
 */
export class AuthenticationError extends ConnectionError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, "security", options);
    this.name = "AuthenticationError";
  }
}

/**
 * A dedicated error kind for the receipt step so the CLI can report a
 * failed partner-signature or fingerprint-pin check as a security event
 * distinct from a plain transport drop. It is a {@link ConnectionError} of
 * kind `"security"`, marking it as a trust-boundary failure a consumer must
 * not silently retry. The CLI's exit-code mapping reads the class and
 * yields 76 (EX_PROTOCOL): the partner's certificate or signature was
 * refused, not this party's configuration, and a retry meets the same
 * partner.
 */
export class ReceiptVerificationError extends ConnectionError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, "security", options);
    this.name = "ReceiptVerificationError";
  }
}

/** A server's key that matches none of the pinned ones: the two sides of the
 * comparison a {@link HostKeyRefusedError} refused over. */
export interface ChangedHostKey {
  /** The pinned fingerprints, at least one. */
  pinned: ReadonlyArray<string>;
  /** The fingerprint of the key the server presented. */
  presented: string;
  /** Whether the server had presented a pinned key on an earlier connection
   * of the same run, so the run may have signed in and sent files. */
  acceptedBefore: boolean;
}

/**
 * The SFTP server presented a host key this side's check refused, at a run's
 * first connection or later in it. A caller that retries or absorbs a failed
 * file operation ends the run on this one instead.
 */
export class HostKeyRefusedError extends AuthenticationError {
  /** Set where the key was read and matched no pin; absent where nothing was
   * pinned or the key could not be read. */
  readonly changedKey?: ChangedHostKey;

  constructor(
    message: string,
    options?: ErrorOptions & { changedKey?: ChangedHostKey },
  ) {
    super(message, options);
    this.name = "HostKeyRefusedError";
    if (options?.changedKey !== undefined) this.changedKey = options.changedKey;
  }
}

/** The changed server key `error` was refused over, wherever in its cause
 * chain the refusal is; `undefined` for any other failure. */
export function changedHostKeyOf(error: unknown): ChangedHostKey | undefined {
  return findInCauseChain(error, (link) =>
    link instanceof HostKeyRefusedError ? link.changedKey : undefined,
  );
}

/**
 * The key exchange failed because the peer connected with an older copy of
 * this exchange's secrets: its history proof matched the verifier of a secret
 * this side retired (docs/spec/SHARED_SECRET_ROTATION.md, "The rotation
 * history"). The match bounds how old the peer's copy is and proves nothing
 * more.
 */
export class PartnerCopyBehindError extends AuthenticationError {
  /** The position of the matched verifier: the peer's copy is at most this
   * many rotations behind this side's. */
  readonly rotationsBehindAtMost: number;

  /**
   * @param mayHaveStartedAgain whether this side cannot rule out that the
   *   matched secret is the one of the invitation both sides began with, which
   *   a partner that starts again on that invitation connects with. The message
   *   then names that partner first; it is no proof that the partner did.
   */
  constructor(rotationsBehindAtMost: number, mayHaveStartedAgain = false) {
    super(
      mayHaveStartedAgain
        ? "The other side used a shared secret your side has replaced. If " +
            "your partner confirms they started again with the same " +
            "invitation, you need a new one. If they ran an older key file or " +
            "saved exchange, have them run the newest. If they confirm " +
            "neither, treat this as a compromise and re-invite."
        : "The other side connected with an older copy of this exchange, no " +
            `more than ${rotationsBehindAtMost} ` +
            (rotationsBehindAtMost === 1 ? "rotation" : "rotations") +
            " behind yours, such as an older copy of your partner's key file " +
            "or saved exchange. Ask your partner to run from their newest " +
            "copy; if they did not restore or copy one, treat this as a " +
            "compromise and re-invite.",
    );
    this.name = "PartnerCopyBehindError";
    this.rotationsBehindAtMost = rotationsBehindAtMost;
    annotate(this, STATES_OWN_NEXT_STEP, true);
  }
}

/**
 * The key exchange failed and the peer showed, with a behind notice made under
 * the verifier of this side's current secret, that it holds a newer copy of
 * this exchange: one that retired the secret this side runs on.
 */
export class LocalCopyBehindError extends AuthenticationError {
  constructor() {
    super(
      "This copy of the exchange is older than the one on the other side. " +
        "Run from your newest copy of this exchange, or ask your partner for " +
        "a new invitation.",
    );
    this.name = "LocalCopyBehindError";
    annotate(this, STATES_OWN_NEXT_STEP, true);
  }
}

const PEER_WAIT_TIMED_OUT = annotationKey<true>("peer wait timed out");

/**
 * Tags an error as "this party waited its full budget for the partner and
 * the partner never came": the rendezvous peer-wait timeouts and the
 * key-exchange handshake timeout. It is an annotation rather than a
 * subclass so it adds a machine-readable identity without changing
 * either error's message (both are pinned exactly by existing tests) or
 * its `instanceof` classification, which the CLI's 64-vs-69 exit-code
 * split reads.
 *
 * It is not {@link PeerAbortError}'s {@link statesItsOwnNextStep}, whose
 * meaning is the unrelated "suppress the CLI's generic advisory". A
 * tagged error asserts only the local fact that the wait expired, never
 * a reason for the partner's absence. A consumer that knows more about
 * the run (the CLI knows whether this run swept the shared folder at
 * entry) combines that with this tag to offer a likely cause; the tag
 * alone never holds one.
 *
 * Not applied to the joiner-sentinel timeout, which is a different
 * failure -- the partner did arrive and then stalled mid-arrival --
 * already holding its own specific diagnosis and next step.
 */
export function markPeerWaitTimeout<E extends object>(error: E): E {
  return annotate(error, PEER_WAIT_TIMED_OUT, true);
}

/**
 * Whether `error`, or anything in its `cause` chain, holds the
 * {@link markPeerWaitTimeout} tag.
 */
export function isPeerWaitTimeout(error: unknown): boolean {
  return annotationOf(error, PEER_WAIT_TIMED_OUT) === true;
}

const PSI_LIBRARY_FAILURE = annotationKey<true>("PSI library failure");

/**
 * Tags a failure the PSI library raised while it handled a frame, the one
 * failure the PSI frame boundary reports as the partner's frame failing to
 * decode (`decodePsiBinaryFrame`, `packages/psi/src/internal/psiBinaryFrame.ts`). Every other
 * failure crosses that boundary unchanged, so a fault on this party's machine,
 * a step stopped on connection loss, or a refusal the engine names keeps its
 * own message.
 *
 * An annotation rather than a subclass, on {@link markPeerWaitTimeout}'s
 * reasoning, and because the library throws errors of its own classes.
 * Returns what to throw: `error` itself, tagged, or, for a thrown value that
 * is not an object, an `Error` holding it as its `cause`.
 *
 * The PSI worker boundary carries an error as its message alone, so the tag
 * rides its reply as a field of its own and is re-applied to the rebuilt
 * error on the host side (`@alcove/psi/psiWorkerEngine`).
 */
export function markPsiLibraryFailure(error: unknown): object {
  const failure =
    typeof error === "object" && error !== null
      ? error
      : new Error("the PSI library failed", { cause: error });
  return annotate(failure, PSI_LIBRARY_FAILURE, true);
}

/**
 * Whether `error` itself holds the {@link markPsiLibraryFailure} tag. Read off
 * the value handed over rather than its `cause` chain, unlike
 * {@link isPeerWaitTimeout}: a wrapper holding a tagged cause has a message of
 * its own.
 */
export function isPsiLibraryFailure(error: unknown): boolean {
  return annotationOf(error, PSI_LIBRARY_FAILURE, { ownOnly: true }) === true;
}
