/**
 * The pure orchestration of a managed (recurring) exchange re-run -- the attended
 * path: launch a run from a stored record, reconnecting to the partner without a
 * new invitation, completing through the durable rotate-and-persist path. The
 * platform operations are injected: the pre-connection checks (expiry, then
 * input), the side dispatch, the phase assembly into {@link runManagedExchange},
 * and the `lastRun` classification of a runner-owned failure ({@link
 * rerunFailureLastRun}, written best-effort). No broker, no WASM: both are wired
 * for real in {@link ./managedRunDriver.ts}.
 *
 * The normative shape is docs/spec/MANAGED_EXCHANGE_RECORD.md; the rationale is
 * in docs/notes/managed-exchange-design.md. This module holds three constraints
 * from it: the record's local `side` dispatches the run, never `connection.role`;
 * the input is acquired per run through `acquireInput`, never read from the
 * record; and the pre-connection checks run in order inside the run+rotate lock
 * -- expiry of the record as stored, then input -- before any
 * connection. Persist-before-success is {@link runManagedExchange}'s; this module
 * only supplies the phases it gates.
 */

import {
  InternalConsistencyError,
  LinkageTermsUnsatisfiableError,
  OtherRunFilesAtEntryError,
  PeerAbortError,
  ReceiptVerificationError,
  RoundCapacityError,
  changedHostKeyOf,
  isSetTooLargeError,
} from "@alcove/errors/errors";
import {
  PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
  divergentPartnerCertificate,
} from "@alcove/exchange/signingChecks";
import {
  PSI_SET_REFUSED_ABORT_REASON,
  PSI_SET_TOO_LARGE_ABORT_REASON,
} from "@alcove/connection/partnerAbortFrame";
import {
  TermsChangeRefusedError,
  termsDifferenceRefusedBy,
} from "@alcove/exchange/protocolSetup";
import {
  classifyFailure,
  isPartnerProtocolRefusal,
  isPartnerStopAtMatchingStart,
  isShardStalled,
  isTrustBoundaryFailure,
} from "@alcove/connection/failureClass";
import { MAX_NAME_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";

import { failureCauseOf } from "@alcove/failure-causes/failureCause";

import {
  PartnerSecretNotSavedError,
  withPartnerSecretNotSaved,
} from "../partnerSecretNotSaved";
import {
  ProviderTurnMintError,
  turnKeyFailureOf,
} from "../transport/providerTurn";
import { blankColumnsStoppedOver } from "../blankColumns";
import { browserSftpSignInFailure } from "../transport/browserSsh/browserSftpSignInRefusal";
import { failedWithDefaultRelayOff } from "../transport/iceGathering";
import { hasRecoveryHint } from "../authenticateExchange";
import { isPartnerNoShow } from "../transport/waitForConnection";
import { serverExcessErrorIn } from "../transport/browserSsh/browserSshErrors";

import {
  ManagedExchangeExpiredError,
  managedExchangeLapsed,
} from "./managedExpiry";
import {
  ManagedExchangeHeldError,
  ManagedExchangeNotRunnableError,
  managedKeyExchangeRole,
  runManagedExchange,
} from "./managedExchangeRun";
import {
  ManagedExchangeSecretChangedError,
  recordManagedExchangeLastRun,
} from "./managedExchangeStore";
import {
  ManagedInputError,
  managedInputFailureKind,
} from "./managedInputGuard";
import {
  ManagedTermsChangeTakenOnError,
  termsChangeAnswered,
} from "./managedTermsProposal";
import { RotationPersistError, failedRun, missedRun } from "./managedRunRotate";
import { ManagedExchangeLockUnavailableError } from "./managedExchangeLock";
import { ManagedRelayRegistrationError } from "./managedRelayRegistration";
import { ManagedRunStoppedError } from "./managedWindowRuns";
import { ManagedSigningIdentityMissingError } from "./managedSigningIdentity";
import { managedSftpRunTarget } from "./managedExchangeRecord";

import type { BrowserSftpSignInFailure } from "../transport/browserSsh/browserSftpSignInRefusal";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { RoundSetLimitError } from "@alcove/errors/errors";

import type {
  ManagedChangedServerKey,
  ManagedExchangeFailureKind,
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
  ManagedMatchedRecords,
  RunnableManagedExchangeRecord,
  TooLargeReading,
} from "./managedExchangeRecord";
import type {
  ManagedExchangeRunResult,
  ManagedRunSecretUsed,
} from "./managedExchangeRun";
import type { ManagedExchangeLockOptions } from "./managedExchangeLock";

/** The platform operations a re-run injects, each the wiring the pure
 * orchestration cannot own. Split so the run's decisions and ordering are
 * testable without a broker, a database, or WASM. */
interface ManagedRerunSeams<TInput, THandshake, TExchange> {
  /**
   * Acquire and validate the input file BEFORE any connection: read it from the
   * working folder (attended may prompt once) or take the re-selected file, then
   * reject a missing file, a gone permission, or a column shape the standing terms
   * cannot satisfy as a benign {@link ManagedInputError}. Its contents are never
   * taken from the record. Its result feeds the handshake, so the connection is
   * unreachable until this passes. Receives the record as read inside the
   * run+rotate lock, whose terms the input is validated against.
   */
  acquireInput: (current: RunnableManagedExchangeRecord) => Promise<TInput>;
  /**
   * Open the run's connection, authenticate the partner, and yield the value
   * the data exchange consumes. Receives the acquired input, the start of the
   * key exchange to await, with the handshake role the connection assigned,
   * once the partner has connected and before the key exchange starts,
   * whatever the run's role -- it ends a run a stop came first for, and writes
   * a responder's rotation-in-flight marker -- and the record as read inside
   * the run+rotate lock, whose secret it authenticates with and whose side it
   * dispatches on. The side dispatch and the fresh peer-id derivation live
   * here (see {@link ./managedRendezvous.ts}); this module only guarantees it
   * runs after the pre-connection checks and inside the run+rotate lock.
   */
  handshake: (
    input: TInput,
    beginKeyExchange: (role?: HandshakeRole) => Promise<void>,
    current: RunnableManagedExchangeRecord,
  ) => Promise<THandshake>;
  /** Run the data exchange. Receives the handshake's output value, the
   * durable rotation write, which it hands the library's terms exchange as the
   * store of the next secret with the secrets the key exchange used, the
   * report the library's terms exchange makes of whether the partner may hold a
   * next secret this side has not stored
   * (`TermsRotation.partnerMayHoldNextSecret`), and the durable removal of
   * the previous secret (`TermsRotation.partnerStored`). */
  dataExchange: (
    handshake: THandshake,
    persistNextSecret: (
      nextSecret: string,
      secretUsed?: ManagedRunSecretUsed,
    ) => Promise<void>,
    partnerMayHoldNextSecret: (mayHold: boolean) => void,
    partnerStored: () => Promise<void>,
  ) => Promise<TExchange>;
  /** How many records the completed exchange matched, kept on its run entry;
   * `undefined` where its output gives this party no count. */
  matchedRecords?: (exchange: TExchange) => ManagedMatchedRecords | undefined;
}

/** How a re-run launches, plus the clock. `attendance` is the run path (attended
 * may prompt for a gone permission; unattended never), passed through to
 * `acquireInput` by the wiring; the pure orchestration only needs the record and
 * the clock. */
export interface ManagedRerunOptions {
  /** The clock, injected so a test can pin the expiry check and the bookkeeping
   * stamp. Defaults to `Date.now`. */
  now?: () => number;
  /**
   * Lock acquisition discipline. The attended re-run sets `ifAvailable` so a lock
   * already held by a scheduled run or another tab raises the benign "already
   * running elsewhere" state ({@link ManagedExchangeLockUnavailableError}) instead
   * of waiting; the default (queue) is also a valid single-writer discipline.
   */
  lock?: ManagedExchangeLockOptions;
  /**
   * Whether the run's owner has cancelled it (the driver passes the run signal's
   * `aborted`). Read only when classifying a failed run's bookkeeping, so a
   * teardown-provoked error on an operator-cancelled run records `"cancelled"`
   * rather than a transport fault. Defaults to never-cancelled.
   */
  aborted?: () => boolean;
  /**
   * The run's own controller, whose signal ends the run. Given, the run is
   * listed in this window's runs once it takes the lock
   * ({@link ./managedWindowRuns.ts}), which can stop it while it waits for its
   * partner: a stop aborts this controller with a
   * {@link ManagedRunStoppedError}, which the run raises in place of whatever
   * the abort cut, recording nothing. A failure of the checks before the
   * handshake is raised and recorded as itself.
   */
  stop?: AbortController;
  /**
   * Called once when the data exchange begins -- the phase boundary past which
   * payload could have flowed. The run's own failure bookkeeping reads that
   * boundary ({@link rerunFailureLastRun}), and a caller classifying the failure
   * for display needs the same value: a state whose copy tells the operator
   * nothing left this device is accurate only before this boundary (see
   * {@link benignRerunOutcome}). Optional: omit it if never classifying a
   * failure.
   */
  onDataExchangeStart?: () => void;
  /**
   * Called with the secret the run last stored: the one it read under the lock,
   * then the one its rotation stored. It is the secret the run's own failure
   * stamp is conditioned on, so a caller writing that failure's evidence later
   * conditions its write on the same one.
   */
  onStoredSecret?: (secret: string) => void;
}

/**
 * Launch a managed exchange re-run from a stored record.
 * {@link runManagedExchange} takes the single-writer lock and makes the
 * pre-connection checks inside it, in order:
 *
 * 1. **Expiry.** The record is read again under the lock, and a lapsed
 *    `expires` on that copy (as of `now`) raises a
 *    {@link ManagedExchangeExpiredError}; no `lastRun` is written (no run
 *    happened, and the record already holds the lapse). The caller's `record`
 *    supplies only the id: its own `expires` may predate a rotation or a
 *    re-install.
 * 2. **The input.** The input is acquired and validated before the handshake
 *    opens any connection (a {@link ManagedInputError} has the `"input"` or
 *    `"terms-shortfall"` tier).
 *
 * The lock is held across the handshake, the durable rotation persist, the
 * data exchange, and the success it records.
 *
 * The lock's own unavailability ({@link ManagedExchangeLockUnavailableError}: a
 * run is already in progress in another tab) propagates for the caller to show
 * as the benign "already running elsewhere" state. A handshake or data-exchange
 * failure is stamped into the record's `lastRun` best-effort
 * ({@link rerunFailureLastRun}) and then propagates unchanged. A bound that
 * lapses mid-run -- after the pre-connection check but before the handshake
 * completes -- fails the handshake through `@alcove/session`'s own expiry
 * guards and is re-mapped to the same {@link ManagedExchangeExpiredError} the
 * pre-connection check raises ({@link remapLapsedRunFailure}).
 *
 * @throws {ManagedExchangeExpiredError} if the stored secret has lapsed -- before
 *   any input read or connection, or during the run (re-mapped from the
 *   handshake's own expiry failure).
 * @throws {ManagedExchangeNotRunnableError} if the record read under the lock
 *   is gone, does not validate, or holds a configuration only, before any
 *   input is read or connection attempted; or if the record is gone as the key
 *   exchange is about to start, where nothing was sent in it.
 * @throws {ManagedExchangeHeldError} if the record read under the lock holds a
 *   setting no run can use; nothing was read, connected, or recorded.
 * @throws {ManagedInputError} if the input guard rejects (a missing file, a gone
 *   permission, or an unsatisfiable column shape); no connection was attempted.
 * @throws {ManagedExchangeLockUnavailableError} if a run is already in progress in
 *   another same-origin context.
 * @throws {RotationPersistError} if the rotation write fails after the handshake.
 * @throws {ManagedRunStoppedError} if a stop through `options.stop` ended the
 *   run before its key exchange started; nothing is recorded.
 */
export async function runManagedRerun<TInput, THandshake, TExchange>(
  record: ManagedExchangeRecord,
  seams: ManagedRerunSeams<TInput, THandshake, TExchange>,
  options: ManagedRerunOptions = {},
): Promise<ManagedExchangeRunResult<TExchange>> {
  const now = options.now ?? Date.now;
  // Stamped before the first check this run makes, and stated by every
  // bookkeeping write below and inside runManagedExchange, so a success another
  // context stamps while this run is in flight is not overwritten by this run's
  // failure (docs/spec/MANAGED_EXCHANGE_RUNS.md, "Recording a run outcome").
  const runStartedAtMs = now();

  // Whether the data exchange began before the failure, captured at the phase
  // boundary runManagedExchange marks. Read by the classification below (see
  // rerunFailureLastRun) and passed to the caller via onDataExchangeStart.
  let dataExchangeStarted = false;
  // The record the run used, once the lock is granted; the expiry re-map reads
  // it, since the bound the handshake enforced is that record's.
  let current: RunnableManagedExchangeRecord | undefined;
  // The secret the run last stored: the one it read under the lock, then the
  // one its rotation stored at the terms exchange.
  let storedSecret: string | undefined;
  // Whether this run's rotation stored the next secret at the terms exchange.
  const rotation = { stored: false };
  // Whether the handshake phase began. A failure before it is this run's own,
  // a stop asked or not, unless it is the stop's own abort reason.
  const phase = { handshakeBegan: false };
  // The role the run's key exchange began in, once it has.
  let keyExchangeRole: HandshakeRole | undefined;

  // The input guard, the single-writer lock, the persist-before-success rotation,
  // and the data exchange are runManagedExchange's, wired to this record's seams.
  try {
    return await runManagedExchange<TInput, THandshake, TExchange>({
      record: { id: record.id },
      runStartedAtMs,
      acquireInput: (read) => {
        current = read;
        storedSecret = read.sharedSecret;
        options.onStoredSecret?.(read.sharedSecret);
        // Checked on the stored copy before the input is read or any connection
        // opens: a lapsed bound means no run happened, so no lastRun is written.
        if (managedExchangeLapsed(read, now()))
          // expires is defined here: managedExchangeLapsed returns true only
          // when it is set.
          throw new ManagedExchangeExpiredError(read.expires as string);
        return seams.acquireInput(read);
      },
      handshake: async (input, beginKeyExchange, read) => {
        phase.handshakeBegan = true;
        return seams.handshake(
          input,
          async (assigned) => {
            keyExchangeRole = managedKeyExchangeRole(read, assigned);
            await beginKeyExchange(keyExchangeRole);
          },
          read,
        );
      },
      dataExchange: (
        handshake,
        persistNextSecret,
        partnerMayHoldNextSecret,
        partnerStored,
      ) =>
        seams.dataExchange(
          handshake,
          async (nextSecret, secretUsed) => {
            await persistNextSecret(nextSecret, secretUsed);
            storedSecret = nextSecret;
            options.onStoredSecret?.(nextSecret);
            rotation.stored = true;
          },
          partnerMayHoldNextSecret,
          partnerStored,
        ),
      ...(seams.matchedRecords !== undefined
        ? { matchedRecords: seams.matchedRecords }
        : {}),
      onDataExchangeStart: () => {
        dataExchangeStarted = true;
        options.onDataExchangeStart?.();
      },
      ...(options.lock !== undefined ? { lock: options.lock } : {}),
      ...(options.stop !== undefined ? { stop: options.stop } : {}),
      now,
    });
  } catch (caught) {
    // The role the key exchange began in names this side's place in the store
    // order, the side's own where a webrtc handshake named none. A managed
    // run's store is its save, so what it stored it also kept.
    const role =
      keyExchangeRole ??
      (current !== undefined && managedSftpRunTarget(current) === undefined
        ? managedKeyExchangeRole(current)
        : undefined);
    const error =
      role === undefined
        ? caught
        : withPartnerSecretNotSaved(
            caught,
            role,
            rotation.stored,
            rotation.stored,
          );
    // A stop is honored only before the rotation-in-flight marker, so a
    // failure from the handshake phase after one is the stop's, whatever the
    // teardown raised. Before that phase only the stop's own reason is.
    const stopReason: unknown = options.stop?.signal.reason;
    const stopRequested = stopReason instanceof ManagedRunStoppedError;
    if (stopRequested && (phase.handshakeBegan || error === stopReason))
      throw stopReason;
    // A bound that lapsed mid-run remaps to the same benign expiry (see
    // remapLapsedRunFailure).
    const lapsed = remapLapsedRunFailure(error, current ?? record, now());
    if (lapsed !== undefined) throw lapsed;
    // Everything rerunFailureLastRun does not own (see its doc) is stamped here.
    // A stop's abort does not make this run's own failure a cancel.
    const lastRun = rerunFailureLastRun(
      error,
      now(),
      !stopRequested && (options.aborted?.() ?? false),
      dataExchangeStarted,
    );
    if (lastRun !== undefined) {
      // Best-effort: a failed write here must never replace the run's own
      // failure. Made after the lock released, so it is stamped only over the
      // secret the run last stored: a re-invite landing since keeps the record
      // it left.
      try {
        await recordManagedExchangeLastRun(
          record.id,
          lastRun,
          runStartedAtMs,
          storedSecret,
        );
      } catch {
        // Swallowed: the original failure still reaches the caller on the rethrow.
      }
    }
    throw error;
  }
}

/**
 * Re-map a run failure caused by the bound lapsing MID-RUN -- after the
 * pre-connection expiry check passed but before the handshake completed -- to
 * the benign {@link ManagedExchangeExpiredError}, or `undefined` when the
 * failure is not that case. The expiry guards throw errors marked as
 * stating their own next step (the mark survives the security re-wrap; see
 * {@link hasRecoveryHint}); the re-map additionally requires the record's bound
 * has in fact lapsed by `now`, since the mark alone also covers a
 * malformed-secret error (which cannot arise here: a stored secret is
 * regex-validated on every read).
 *
 * {@link InternalConsistencyError} is excluded by type: the single-pass reply-
 * cap safety check also raises it mid-data-exchange, coinciding with a bound
 * lapsing during a long run as readily as with a real expiry, and re-mapping it
 * would report a defect in Alcove as a benign expiry that a fresh invitation
 * cannot fix. A set too large to send ({@link isSetTooLargeError}) is excluded
 * the same way: it holds the mark too, and a fresh invitation leaves the set it
 * refused as large. So is a partner's set too large for this browser
 * ({@link RoundCapacityError}), for the same reason.
 */
export function remapLapsedRunFailure(
  error: unknown,
  record: Pick<ManagedExchangeRecord, "expires">,
  now: number,
): ManagedExchangeExpiredError | undefined {
  if (error instanceof InternalConsistencyError) return undefined;
  if (isSetTooLargeError(error)) return undefined;
  if (error instanceof RoundCapacityError) return undefined;
  if (!hasRecoveryHint(error)) return undefined;
  if (!managedExchangeLapsed(record, now)) return undefined;
  // expires is defined here: managedExchangeLapsed returns true only when it is
  // set.
  return new ManagedExchangeExpiredError(record.expires as string);
}

/** What a set-too-large refusal found about the set it refused, read off
 * the reason the refusal states. */
export function tooLargeReadingOf(error: RoundSetLimitError): TooLargeReading {
  switch (error.reason) {
    case "uncounted":
      return { setUncounted: true };
    case "over-partner-ceiling":
      return { tooLargeBound: "partner-ceiling" };
    case "over-set-maximum":
      return {};
  }
}

// The partner's abort in place of a set of its own over the ceiling this
// browser stated on the terms exchange: the same partner input refuses the same
// way at every window.
function isPartnerOverCeilingAbort(error: unknown): boolean {
  return (
    error instanceof PeerAbortError &&
    error.partnerReason === PSI_SET_TOO_LARGE_ABORT_REASON
  );
}

// The partner's abort in place of its first set, refused for any cause other
// than its size: its own run refuses the same way at every window.
function isPartnerRefusedSetAbort(error: unknown): boolean {
  return (
    error instanceof PeerAbortError &&
    error.partnerReason === PSI_SET_REFUSED_ABORT_REASON
  );
}

// The partner's abort over this party's signing certificate: its run refuses
// the same way at every window until one side changes how it signs.
function isPartnerRefusedCertificate(error: unknown): boolean {
  return failureCauseOf(error)?.kind === "partner-refused-certificate";
}

// A file with this side's own name in the exchange folder, found as the run
// started or while it waited: no partner was met either way.
function isSharedNameFailure(error: unknown): boolean {
  const cause = failureCauseOf(error);
  return (
    cause?.kind === "shared-name-at-entry" ||
    (cause?.kind === "partner-never-arrived" && cause.sharedName === true)
  );
}

// This run's refusal of the data channel the partner opened: the partner's
// software opens it the same way at every run.
export function isPartnerChannelNotReliable(error: unknown): boolean {
  return failureCauseOf(error)?.kind === "partner-channel-not-reliable";
}

// Each refusal's message is its registered literal, or, for a divergent
// certificate, starts with it and states both fingerprints after it.
const OWN_PARTNER_CERTIFICATE_REFUSALS: ReadonlyArray<string> = Object.values(
  PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
);

/**
 * Whether `error` is this run's own refusal of the certificate the partner
 * presented, raised at the terms exchange: the same certificate refuses the
 * same way at every run. Identified by the literal the library raised, as the
 * one-off exchange's copy identifies it.
 */
export function isRefusedPartnerCertificate(error: unknown): boolean {
  return ownPartnerCertificateRefusal(error) !== undefined;
}

/** Whether `error` refused a signing certificate, either party's refusal of
 * the other's: the same certificates refuse the same way at every run. */
export function isSigningCertificateRefusal(error: unknown): boolean {
  return (
    isPartnerRefusedCertificate(error) || isRefusedPartnerCertificate(error)
  );
}

// That refusal of a partner that presented no certificate: a re-invite meets
// the same refusal, so its remedy is the partner signing again or this
// exchange signing nothing.
function isPartnerStoppedSigning(error: unknown): boolean {
  return (
    ownPartnerCertificateRefusal(error) ===
    PARTNER_CERTIFICATE_REFUSAL_MESSAGES.absent
  );
}

function ownPartnerCertificateRefusal(error: unknown): string | undefined {
  for (let link = error; link instanceof Error; link = link.cause) {
    if (!(link instanceof ReceiptVerificationError)) continue;
    const { message } = link;
    const refusal = OWN_PARTNER_CERTIFICATE_REFUSALS.find((literal) =>
      message.startsWith(literal),
    );
    if (refusal !== undefined) return refusal;
  }
  return undefined;
}

/**
 * A run whose exchange completed, and whose result could not be built because
 * this party refused the partner's data (`cause`, a refusal
 * {@link isPartnerProtocolRefusal} reads). It is a class of its own since the
 * same refusal raised before completion says nothing of what a new run sends.
 */
export class ManagedPartnerDataUnusableError extends Error {
  constructor(options: { cause: unknown }) {
    super(
      "the exchange completed, but the partner's data could not be used",
      options,
    );
    this.name = "ManagedPartnerDataUnusableError";
  }
}

/**
 * The `lastRun` bookkeeping for a failed run the runner (not the critical
 * section) classifies, or `undefined` for a failure whose bookkeeping is owned
 * elsewhere or absent by design:
 *
 * - {@link ManagedInputError} and {@link RotationPersistError}: already
 *   recorded best-effort inside the critical section.
 * - {@link LinkageTermsUnsatisfiableError} before the data exchange began:
 *   records `terms-shortfall` here, since this refusal comes from the
 *   pre-connection prepare rather than the input guard.
 * - {@link ManagedExchangeExpiredError} and
 *   {@link ManagedExchangeLockUnavailableError}: unrecorded -- no run began,
 *   and the record's own `expires` already holds the lapse.
 * - {@link ManagedRelayRegistrationError}: unrecorded -- the run stopped
 *   before connecting, and the record's pending registration already holds
 *   what failed.
 * - {@link ManagedTermsChangeTakenOnError}: unrecorded -- the operator took on
 *   the partner's changed terms, which the stored exchange now holds, so
 *   nothing failed that a later visit has to answer.
 * - {@link ManagedExchangeSecretChangedError}: unrecorded -- the rotation
 *   write's safety check found the secret the run began from replaced, so the
 *   record is the replacing write's.
 * - {@link ManagedRunStoppedError}: unrecorded -- this window stopped the run
 *   before its key exchange started, for the operator, for an operation that
 *   needed its lock, or as its exchange was removed, so nothing failed and the
 *   partner saw no key exchange.
 * - {@link ManagedExchangeHeldError}: unrecorded -- the record holds a setting
 *   no run can use, which its page and row read from it.
 * - {@link ManagedExchangeNotRunnableError}: records `custody-unreadable` --
 *   the stored copy the run would rotate could not be used, refused before
 *   the input or any connection, and it refuses the same way at the next run.
 *   One found removed as the key exchange is about to start is refused with
 *   the channel open, and leaves no record to stamp.
 * - {@link ManagedSigningIdentityMissingError}: records
 *   `signing-identity-missing` -- the run stopped before connecting, and it
 *   stops the same way until the identity is loaded here.
 * - {@link ManagedPartnerDataUnusableError}: records `partner-data-unusable`,
 *   ahead of the `aborted` check: a teardown cannot raise it, and `cancelled`
 *   would lose the warning that a new run sends this party's records again.
 * - A changed SFTP server key ({@link changedServerKeyOf}): records
 *   `sftp-server-key-changed` wherever the run met it, ahead of the trust
 *   boundary the refusal also is, since it says nothing of the partner.
 * - {@link ProviderTurnMintError} for no saved token or a refused token or
 *   key id: records `turn-provider-credential` with its
 *   {@link turnKeyFailureOf} -- the run stopped before connecting, and it
 *   stops the same way until the setting changes. Any other mint failure
 *   falls through to `transport`.
 *
 * Everything else is this run's to stamp, as
 * docs/spec/MANAGED_EXCHANGE_RUNS.md, "The failure kinds", sets out for
 * each kind; a no-show records the `missed` outcome ({@link missedRun}). Among
 * the constraints on the order and the guards:
 *
 * - The refusals read before the `aborted` check are ones a teardown cannot
 *   raise. A `TermsChangeRefusedError` records `terms-change`, or `cancelled`
 *   with `stoppedAtTerms` where `aborted`, which covers a question a stop
 *   withdrew; one
 *   {@link termsChangeAnswered} holds for records `terms-change` either way.
 *   {@link isPartnerProtocolRefusal} is read after the `aborted` check, since a
 *   stopped run's teardown can cut a frame short and raise that refusal.
 * - {@link isPartnerStopAtMatchingStart} is read before
 *   {@link isPartnerProtocolRefusal}, which holds for it too.
 * - {@link isPartnerStoppedSigning} is read before
 *   {@link isRefusedPartnerCertificate}, which holds for it too.
 * - `terms-shortfall`, `auth`, `missed`, `shared-name`, `other-run-files`,
 *   `file-handling-mismatch`, `sftp-connections-refused`, `sftp-sign-in`,
 *   `sftp-sign-in-key-unusable`, `sftp-sign-in-missing`, and
 *   `no-direct-connection` require
 *   `!dataExchangeStarted`: each tells the operator nothing left this device.
 *   Past it, each records `transport`.
 *
 * Every outcome here is `failed` apart from `missed`.
 */
export function rerunFailureLastRun(
  error: unknown,
  at: number,
  aborted: boolean,
  dataExchangeStarted: boolean,
): ManagedExchangeLastRun | undefined {
  if (
    error instanceof ManagedExchangeExpiredError ||
    error instanceof ManagedExchangeLockUnavailableError ||
    error instanceof ManagedInputError ||
    error instanceof RotationPersistError ||
    error instanceof ManagedRelayRegistrationError ||
    error instanceof ManagedTermsChangeTakenOnError ||
    error instanceof ManagedExchangeSecretChangedError ||
    error instanceof ManagedExchangeHeldError ||
    error instanceof ManagedRunStoppedError
  )
    return undefined;
  if (error instanceof ManagedExchangeNotRunnableError)
    return failedRun(at, "failed", "custody-unreadable");
  if (error instanceof ManagedSigningIdentityMissingError)
    return failedRun(at, "failed", "signing-identity-missing");
  if (error instanceof ManagedPartnerDataUnusableError)
    return failedRun(at, "failed", "partner-data-unusable");
  const changedServerKey = changedServerKeyOf(error, dataExchangeStarted);
  if (changedServerKey !== undefined)
    return {
      ...failedRun(at, "failed", "sftp-server-key-changed"),
      changedServerKey,
    };
  if (error instanceof ProviderTurnMintError && !error.retryable) {
    const turnKeyFailure = turnKeyFailureOf(error);
    return {
      ...failedRun(at, "failed", "turn-provider-credential"),
      ...(turnKeyFailure !== undefined && { turnKeyFailure }),
    };
  }
  if (error instanceof LinkageTermsUnsatisfiableError && !dataExchangeStarted)
    return failedRun(at, "failed", "terms-shortfall");
  const blankColumns = blankColumnsStoppedOver(error);
  if (blankColumns !== undefined && !dataExchangeStarted) {
    const named = blankColumns.filter(
      ({ name }) => name.length <= MAX_NAME_LENGTH,
    );
    return {
      ...failedRun(at, "failed", "matching-column-blank"),
      ...(named.length > 0 && { blankColumns: named }),
    };
  }
  if (isPartnerNoShow(error) && !dataExchangeStarted) return missedRun(at);
  if (isSharedNameFailure(error) && !dataExchangeStarted)
    return failedRun(at, "failed", "shared-name");
  if (error instanceof OtherRunFilesAtEntryError && !dataExchangeStarted)
    return {
      ...failedRun(at, "failed", "other-run-files"),
      ...(error.ignoredPastAgeMs !== undefined && {
        filesIgnoredPastAgeMs: error.ignoredPastAgeMs,
      }),
    };
  if (isSetTooLargeError(error))
    return {
      ...failedRun(at, "failed", "too-large"),
      ...tooLargeReadingOf(error),
    };
  if (error instanceof TermsChangeRefusedError)
    return aborted && !termsChangeAnswered(error)
      ? { ...failedRun(at, "failed", "cancelled"), stoppedAtTerms: true }
      : failedRun(at, "failed", "terms-change");
  if (error instanceof RoundCapacityError || isPartnerOverCeilingAbort(error))
    return {
      ...failedRun(at, "failed", "partner-set-too-large"),
      refusedInRound: true,
    };
  if (isPartnerRefusedSetAbort(error))
    return {
      ...failedRun(at, "failed", "partner-refused-set"),
      refusedInRound: true,
    };
  if (error instanceof PartnerSecretNotSavedError)
    return failedRun(at, "failed", "partner-storage");
  if (termsDifferenceRefusedBy(error) === "partner")
    return failedRun(at, "failed", "partner-refused-terms");
  if (isPartnerRefusedCertificate(error))
    return failedRun(at, "failed", "partner-refused-certificate");
  if (isPartnerChannelNotReliable(error))
    return failedRun(at, "failed", "partner-channel-not-reliable");
  if (isPartnerStoppedSigning(error))
    return failedRun(at, "failed", "partner-stopped-signing");
  if (isRefusedPartnerCertificate(error)) {
    const partnerCertificate = divergentPartnerCertificate(error);
    return {
      ...failedRun(at, "failed", "refused-partner-certificate"),
      ...(partnerCertificate !== undefined && {
        partnerCertificate: {
          pinned: partnerCertificate.pinned,
          presented: partnerCertificate.presented,
        },
      }),
    };
  }
  if (aborted) return failedRun(at, "failed", "cancelled");
  if (isPartnerStopAtMatchingStart(error))
    return failedRun(at, "failed", "partner-stop-at-matching-start");
  if (isPartnerProtocolRefusal(error))
    return failedRun(at, "failed", "partner-protocol-refusal");
  if (isTrustBoundaryFailure(classifyFailure(error)) && !dataExchangeStarted)
    return failedRun(at, "failed", "auth");
  if (failureCauseOf(error)?.kind === "partner-stopped-responding")
    return failedRun(at, "failed", "partner-stopped-responding");
  if (isShardStalled(error)) return failedRun(at, "failed", "shard-stalled");
  if (failureCauseOf(error)?.kind === "message-write-unconfirmed")
    return failedRun(at, "failed", "message-write-unconfirmed");
  if (failureCauseOf(error)?.kind === "sftp-sessions-cut-off")
    return failedRun(at, "failed", "sftp-sessions-cut-off");
  if (serverExcessErrorIn(error) !== undefined)
    return failedRun(at, "failed", "sftp-server-sent-too-much");
  if (
    failureCauseOf(error)?.kind === "sftp-connections-refused" &&
    !dataExchangeStarted
  )
    return failedRun(at, "failed", "sftp-connections-refused");
  const signInFailure = browserSftpSignInFailure(error);
  if (signInFailure !== undefined && !dataExchangeStarted)
    return failedRun(at, "failed", SIGN_IN_FAILURE_KINDS[signInFailure]);
  const cause = failureCauseOf(error);
  if (cause?.kind === "file-handling-mismatch" && !dataExchangeStarted)
    return {
      ...failedRun(at, "failed", "file-handling-mismatch"),
      fileHandling: {
        setting: cause.setting,
        thisSideOn: cause.thisSideOn,
        ...(cause.separateFolders !== undefined && {
          separateFolders: cause.separateFolders,
        }),
      },
    };
  return {
    ...(cause?.kind === "no-direct-connection" && !dataExchangeStarted
      ? {
          ...failedRun(at, "failed", "no-direct-connection"),
          noDirectConnectionRelay: cause.relay,
        }
      : failedRun(at, "failed", "transport")),
    ...(failedWithDefaultRelayOff(error) && { defaultRelayOff: true as const }),
  };
}

/**
 * The changed SFTP server key `error` stopped a run over, as the record keeps
 * it, or `undefined` for any other failure. A run that had connected under a
 * saved key first, or whose data exchange had started, may have sent data.
 */
export function changedServerKeyOf(
  error: unknown,
  dataExchangeStarted: boolean,
): ManagedChangedServerKey | undefined {
  const changed = changedHostKeyOf(error);
  if (changed === undefined) return undefined;
  return {
    saved: [...changed.pinned],
    presented: changed.presented,
    ...((changed.acceptedBefore || dataExchangeStarted) && {
      acceptedBefore: true as const,
    }),
  };
}

/** The failure kind each way a sign-in fails is recorded as. */
const SIGN_IN_FAILURE_KINDS: Readonly<
  Record<BrowserSftpSignInFailure, ManagedExchangeFailureKind>
> = {
  refused: "sftp-sign-in",
  "server-ended": "sftp-sign-in",
  ended: "sftp-sign-in",
  "key-unusable": "sftp-sign-in-key-unusable",
  missing: "sftp-sign-in-missing",
};

/** The benign outcomes a surface classifies without attack framing. When each
 * one that is a recorded kind is met: docs/spec/MANAGED_EXCHANGE_RUNS.md,
 * "The failure kinds". `"relay-registration"` is met before connecting, once
 * the registrar did not confirm a pending registration, and `"stopped"` before
 * the rotation-in-flight marker, once this window stopped the run. */
export type BenignRerunOutcome =
  | "expired"
  | "custody-unreadable"
  | "input"
  | "terms-shortfall"
  | "matching-column-blank"
  | "already-running"
  | "missed"
  | "shared-name"
  | "sftp-server-key-changed"
  | "too-large"
  | "partner-set-too-large"
  | "partner-refused-set"
  | "partner-storage"
  | "partner-refused-terms"
  | "partner-refused-certificate"
  | "partner-channel-not-reliable"
  | "refused-partner-certificate"
  | "partner-stopped-signing"
  | "signing-identity-missing"
  | "partner-protocol-refusal"
  | "partner-data-unusable"
  | "relay-registration"
  | "stopped";

/** Classify a launch failure into the benign outcome it holds, or `undefined`
 * for a failure that is not one of these states (a handshake failure, a storage
 * failure, a data-exchange drop), which the caller exposes through the generic
 * path. Keeps the benign-state checks in one place so a surface cannot mis-order
 * or omit one.
 *
 * `"missed"` is the wait for the partner's runner having spent its whole budget
 * with nobody arriving, and it
 * stays out of the transport bucket since no handshake ran and none of this
 * party's records left this device.
 *
 * `"custody-unreadable"` is read before the input state because the run refuses
 * in that order (see {@link ./managedExchangeRun.ts}), and it is read off the
 * error rather than the record's stamp: the failure that raises it takes the
 * record's own evidence with it, so
 * reading from the record alone would fall through to the retryable transport
 * tier -- offering a retry for a permanent local problem.
 *
 * `"input"` and `"terms-shortfall"` are split by remedy (see
 * docs/spec/MANAGED_EXCHANGE_RUNS.md, "The failure kinds"): putting the file
 * back clears `"input"`;
 * `"terms-shortfall"` refuses identically until the file or the standing terms
 * change. Both read their kind from {@link managedInputFailureKind}, matching
 * the stamp {@link rerunFailureLastRun} records for the same failure.
 *
 * `dataExchangeStarted` (from {@link ManagedRerunOptions.onDataExchangeStart})
 * gates every outcome whose copy tells the operator nothing left this device:
 * `"missed"`, `"shared-name"`, `"terms-shortfall"`, and
 * `"matching-column-blank"` share the guard their
 * bookkeeping counterpart applies in {@link rerunFailureLastRun}, so the state a surface
 * shows and the outcome the record holds cannot disagree.
 * `"custody-unreadable"` is guarded here alone, since its stamp is always
 * written for a refusal made before the key exchange. A failure delivered past the
 * boundary is not a benign outcome here and falls through to the caller's
 * generic transport path. `"too-large"` is ungated: its copy states no
 * non-disclosure, and the refusal's own message says what was sent.
 *
 * This guard classifies off THIS run's live error. A surface classifying off
 * the record's stored bookkeeping instead ({@link ./managedFailureTiers.ts})
 * applies the same boundary at its own read site
 * ({@link ../../recurring/managedRunLaunchModel.ts}).
 */
export function benignRerunOutcome(
  error: unknown,
  dataExchangeStarted: boolean,
): BenignRerunOutcome | undefined {
  if (error instanceof ManagedExchangeExpiredError) return "expired";
  if (changedHostKeyOf(error) !== undefined) return "sftp-server-key-changed";
  if (error instanceof ManagedExchangeNotRunnableError && !dataExchangeStarted)
    return "custody-unreadable";
  if (error instanceof ManagedInputError && !dataExchangeStarted)
    return managedInputFailureKind(error.rejection);
  if (error instanceof LinkageTermsUnsatisfiableError && !dataExchangeStarted)
    return "terms-shortfall";
  if (blankColumnsStoppedOver(error) !== undefined && !dataExchangeStarted)
    return "matching-column-blank";
  if (error instanceof ManagedExchangeLockUnavailableError)
    return "already-running";
  if (isPartnerNoShow(error) && !dataExchangeStarted) return "missed";
  if (isSharedNameFailure(error) && !dataExchangeStarted) return "shared-name";
  if (isSetTooLargeError(error)) return "too-large";
  if (error instanceof RoundCapacityError || isPartnerOverCeilingAbort(error))
    return "partner-set-too-large";
  if (isPartnerRefusedSetAbort(error)) return "partner-refused-set";
  if (error instanceof PartnerSecretNotSavedError) return "partner-storage";
  if (termsDifferenceRefusedBy(error) === "partner")
    return "partner-refused-terms";
  if (isPartnerRefusedCertificate(error)) return "partner-refused-certificate";
  if (isPartnerChannelNotReliable(error)) return "partner-channel-not-reliable";
  if (isPartnerStoppedSigning(error)) return "partner-stopped-signing";
  if (isRefusedPartnerCertificate(error)) return "refused-partner-certificate";
  if (error instanceof ManagedSigningIdentityMissingError)
    return "signing-identity-missing";
  if (error instanceof ManagedPartnerDataUnusableError)
    return "partner-data-unusable";
  if (isPartnerProtocolRefusal(error)) return "partner-protocol-refusal";
  if (error instanceof ManagedRelayRegistrationError)
    return "relay-registration";
  if (error instanceof ManagedRunStoppedError) return "stopped";
  return undefined;
}

export { ManagedExchangeExpiredError, ManagedInputError };
export { ManagedExchangeLockUnavailableError, RotationPersistError };
export { ManagedExchangeNotRunnableError, ManagedRelayRegistrationError };
