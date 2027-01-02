import {
  InternalConsistencyError,
  LinkageTermsUnsatisfiableError,
  MatchingColumnBlankError,
  OperatorConfigError,
  PeerAbortError,
  causeChainSome,
} from "@alcove/errors/errors";
import {
  classifyFailure,
  isTrustBoundaryFailure,
} from "@alcove/connection/failureClass";
import { breaksRoleTieOnIdentity } from "@alcove/exchange/protocolSetup";
import { describeResolvedRunShape } from "@alcove/exchange/pairTableProjection";
import { exchangeRecordFromFailure } from "@alcove/exchange/failureRecords";
import { getLogger } from "@alcove/untrusted-text/logger";
import { runExchange } from "@alcove/exchange/exchange";
import { settledPartnerWait } from "@alcove/exchange/stepTimeLeft";

import {
  PARTNER_CERTIFICATE_ML_DSA_87_NOT_CHECKED_RUN_NOTICE,
  PARTNER_ML_DSA_87_NOT_CHECKED_RUN_NOTICE,
  finalMessageUnconfirmedRunNotice,
  partnerCertificateFirstContactRunNotice,
  termsDifferenceSlot,
} from "./runWarnings";
import { authenticateExchange } from "./authenticateExchange";
import { browserPsiEngineFactory } from "./workers/psiCryptoWorkerClient";
import { browserRunSigningOptions } from "./browserSigning";
import { openPeerRunConnection } from "./transport/runConnection";
import { raiseHostKeyRefusedAtClose } from "./transport/sftpRefusedHostKeyNotice";
import { signedRunReceipt } from "./signedRunReceipt";
import { withPartnerSecretNotSaved } from "./partnerSecretNotSaved";

import type { DataConnection } from "peerjs";
import type Peer from "peerjs";
import type { PeerCloseOutcome } from "./transport/waitForPeerClose";
import type { RunConnection } from "./transport/runConnection";
import type { WebRtcPathHooks } from "./transport/relayFallback";

import type {
  ExchangeResult,
  PreparedExchange,
} from "@alcove/exchange/exchange";
import type { ProcessState, PsiProgress } from "@alcove/psi/participant";
import type { BuiltExchangeRecord } from "@alcove/records/exchangeRecord";
import type { EntityClusterSummary } from "@alcove/psi/entityClosure";
import type { ExchangeErrorCategory } from "@alcove/cli-contract";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { ImplementedKexSuite } from "@alcove/session/kex";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { PackedEngine } from "@openmined/psi.js/packed";
import type { PinnedCertificateSelfSignature } from "@alcove/exchange/signingChecks";
import type { ResolvedMatching } from "@alcove/linkage-terms/linkageTermsPolicy";
import type { SignedRunReceipt } from "./signedRunReceipt";
import type { SigningKeyHandle } from "@alcove/signing/signingIdentity";

const log = getLogger("exchangeLifecycle");

/**
 * Operator notice for a run that reported its result whose clean close then
 * waited for the peer up to the ceiling without the peer's take signal
 * arriving: this side's exchange finished, but the partner's may not have.
 * The catalog's `final-message-unconfirmed` sentence with this app's remedy,
 * composed raw and escaped once at the display boundary
 * (`apps/web/src/psi/runWarnings.ts`). Names no duration -- the operator
 * does not set or see the ceiling -- and directs the operator to confirm with
 * the partner, since only the partner's result is in doubt.
 */
export const FINAL_FRAME_UNCONFIRMED_WAIT_EXPIRED_WARNING =
  finalMessageUnconfirmedRunNotice("wait-expired");

/**
 * Operator notice for the same run when the close ends because the link went
 * instead -- the peer connection died, the channel was already closed when
 * the wait began, or the run was cancelled mid-wait. A separate message from
 * the one above because delivery is unknowable here: the message may have
 * reached the partner before the link died, or never gone at all. The wording
 * claims neither, and gives the same closing instruction, since the same
 * check resolves it.
 */
export const FINAL_FRAME_UNCONFIRMED_LINK_LOST_WARNING =
  finalMessageUnconfirmedRunNotice("link-lost");

/**
 * What a run tells its operator about each way the clean close's wait for the
 * peer can end ({@link PeerCloseOutcome}). `undefined` means silence by
 * design: the peer's own close is the delivery signal, so that exit has
 * nothing to report; every other exit means the partner's copy is in doubt,
 * and states which kind. A total map, so a new outcome fails to compile here
 * until this layer decides what it says; which notices actually reach an
 * operator is a separate emit gate in each run wiring ({@link
 * runExchangeLifecycle} for a one-shot run and the managed re-run driver for
 * a recurring one, both withholding every notice from a failed or cancelled
 * run).
 */
export const CLOSE_OUTCOME_WARNINGS: Record<
  PeerCloseOutcome,
  string | undefined
> = {
  "peer-closed": undefined,
  ceiling: FINAL_FRAME_UNCONFIRMED_WAIT_EXPIRED_WARNING,
  "peer-gone": FINAL_FRAME_UNCONFIRMED_LINK_LOST_WARNING,
  "channel-not-open": FINAL_FRAME_UNCONFIRMED_LINK_LOST_WARNING,
  "run-aborted": FINAL_FRAME_UNCONFIRMED_LINK_LOST_WARNING,
};

/** A single rendered stage in the progress UI (a superset of @alcove/exchange's
 * `ExchangeStageDefinition`, adding the UI {@link ProcessState}). */
export interface StageDefinition {
  id: string;
  label: string;
  state: ProcessState;
}

export type { ExchangeErrorCategory } from "@alcove/cli-contract";

/** Maps a lifecycle failure to the {@link ExchangeErrorCategory} the UI
 * shows, for the given `phase`. A trust-boundary failure
 * ({@link isTrustBoundaryFailure} of {@link classifyFailure}: a
 * `security`-kind `ConnectionError`, bare or behind `transport`-kind wraps) --
 * the authenticated key exchange failing closed on a wrong secret, tamper, or
 * replay -- routes on its `kind`, not the handshake step, so a future
 * `security` failure anywhere in the exchange classifies the same way; every
 * other failure is the retryable generic `"exchange"`. (An `"output"`
 * failure is classified at its own call site.) An {@link OperatorConfigError}
 * classifies `"config"` only in the `"prepare"` phase (`acquire`, which runs
 * `prepareForExchange`); the same error type mid-`"run"` -- e.g. a signing
 * run's certificate/terms refusal -- falls through to `"exchange"` instead,
 * since its message is not guaranteed to be local-only there. The CLI's
 * `classifyTerminalError` drops the phase, since its category has to agree
 * with an exit code this alert has no counterpart for. In the alert,
 * `"exchange"` invites a re-run, `"output"` (the exchange succeeded, only
 * local results-file generation failed) never does, `"security"` shows as an
 * authentication failure, and `"config"` shows the message, which names only
 * this party's own configuration; a sibling prepare-phase `UsageError`, whose
 * message can embed partner-influenced values (e.g. the accept side's
 * disclosure check), stays `"exchange"`. {@link
 * LinkageTermsUnsatisfiableError} also classifies `"config"`, for the no-retry
 * affordance only: its message names the agreed terms' key and field names,
 * partner-authored on every accept path, so the alert builder supplies fixed
 * copy instead of rendering it. {@link MatchingColumnBlankError} classifies
 * `"config"` too: its message names this party's own columns. */
function classifyExchangeFailure(
  error: unknown,
  phase: "prepare" | "run",
): ExchangeErrorCategory {
  if (
    phase === "prepare" &&
    (error instanceof OperatorConfigError ||
      error instanceof LinkageTermsUnsatisfiableError ||
      error instanceof MatchingColumnBlankError)
  )
    return "config";
  return isTrustBoundaryFailure(classifyFailure(error))
    ? "security"
    : "exchange";
}

/** The live resources an {@link Acquire} hands the owner on success: the open
 * connection to the partner, whichever transport opened it, with the release
 * of what that transport holds beside it. */
export interface AcquiredExchange extends RunConnection {
  /** The PSI WASM library, resolved already: each acquisition awaits it before
   * it connects, so a load that fails ends the run before any contact with the
   * partner. */
  psi: Promise<PackedEngine>;
  prepared: PreparedExchange;
}

/** The `signal` and stage-reporting hooks an {@link Acquire} uses while it
 * loads/prepares and draws in the peer. Every hook no-ops once `signal`
 * aborts. */
interface AcquireContext {
  signal: AbortSignal;
  /** Take how the clean close's wait for the peer ended, which the open
   * connection reports once it is closed ({@link CLOSE_OUTCOME_WARNINGS}). */
  onCloseOutcome: (outcome: PeerCloseOutcome) => void;
  /** Activate a stage (e.g. "waiting for peer" immediately before a wait). */
  onStage: (stageId: string) => void;
  /** Take a report on the first-round count the check before sending takes
   * (`countFirstRoundValues`), as the run's other PSI progress is taken. */
  onPsiProgress: (progress: PsiProgress) => void;
  /** Emit the full per-exchange stage tree, once, after load/prepare. */
  onStages: (stages: Array<StageDefinition>) => void;
  /** Raise a notice on the run surface, such as the undeclared input columns
   * named after prepare and before the peer is drawn in. */
  onRunNotice: (message: string) => void;
  /** Take back a notice {@link onRunNotice} or {@link onExchangePath} raised
   * that no longer describes the run. */
  onRunNoticeWithdrawn?: (message: string) => void;
  /** State a line about the run, shown as information rather than as a
   * warning: which path carries the exchange, or that the page is connecting
   * again to an SFTP server. */
  onExchangePath: (message: string) => void;
  /** Report that the partner is online over WebRTC, before any connection to
   * it has opened. */
  onPartnerReached: () => void;
}

/**
 * Role-specific acquisition: load/prepare locally, then draw in the peer and
 * open the connection to it (last step), returning the live resources. The
 * only role difference in the lifecycle. Must be atomic: a failure inside
 * acquisition tears down anything it built (e.g. `peer.destroy()`) before
 * rejecting, so the owner's teardown latch only ever covers a
 * successfully-returned connection.
 */
export type Acquire = (context: AcquireContext) => Promise<AcquiredExchange>;

/**
 * Open the connection over the PeerJS channel a one-shot acquisition drew in.
 * The broker socket drops on the first inbound frame while the data channel
 * stays open for the exchange, and an abort while the channel opens closes it
 * at once. Atomic, as {@link Acquire} requires: a failed open closes the
 * channel and disconnects the peer before it rejects.
 */
export function openOneShotPeerConnection(
  peer: Peer,
  conn: DataConnection,
  context: Pick<AcquireContext, "signal" | "onCloseOutcome"> &
    Pick<WebRtcPathHooks, "onPathFailed"> & { partnerOpenedChannel?: boolean },
): Promise<RunConnection> {
  return openPeerRunConnection(peer, conn, {
    signal: context.signal,
    onCloseOutcome: context.onCloseOutcome,
    dropBrokerOnFirstFrame: true,
    closeChannelOnAbort: true,
    ...(context.onPathFailed !== undefined && {
      onPathFailed: context.onPathFailed,
    }),
    ...(context.partnerOpenedChannel === true && {
      partnerOpenedChannel: true,
    }),
  });
}

/** The two exchange-record downloads: the record and its private verification
 * keys, offered as separate files (mirroring the CLI's two-file split) so the
 * record can be handed to an auditor without the keys. */
export interface RecordDownloads {
  /** The record (JSON: commitments, a governance summary, and both parties'
   * full terms, never matched data). */
  recordUrl: string;
  /** Download filename for {@link recordUrl}, timestamped per exchange so
   * repeated downloads in one session accumulate an audit trail rather than
   * collide (mirrors the CLI's timestamped default path). */
  recordFileName: string;
  /** The private verification keys (JSON: per-commitment salts only, no matched
   * data). Kept private -- with the record they can open the commitments. */
  keysUrl: string;
  /** Download filename for {@link keysUrl}, paired with {@link recordFileName}
   * (same timestamp stem, `.keys.json` suffix). */
  keysFileName: string;
}

/** A signed run's receipt download and the fingerprints it is signed under. */
export interface ReceiptDownloads {
  receiptUrl: string;
  /** `alcove-receipt-<time>.json`, stamped as the record's files are. */
  receiptFileName: string;
  ownFingerprint: string;
  partnerFingerprint: string;
}

/** Fields common to all three shapes of {@link ExchangeOutputs}. */
interface ExchangeOutputsBase {
  /** The exchange-record downloads (the shareable record plus its private
   * verification keys), present or absent as a whole. Absent only when building
   * the record failed (the exchange still succeeded and the result, if any,
   * remains available; see {@link ExchangeResult.audit}). Offered to a receiver
   * and a helper alike -- the helper's record is produced even though it does not
   * bind the result table. */
  record?: RecordDownloads;
  /** The signed receipt, on a run that signed one. */
  receipt?: ReceiptDownloads;
  /** The key-exchange suite the run's handshake completed on: the
   * authentication result's on an in-browser run, the CLI's `result` event's
   * on a console run (docs/spec/CLI_EVENTS.md). Absent where a console run's
   * event names none this build implements. */
  keyExchangeSuite?: ImplementedKexSuite;
}

/** The name a result download is saved under where its outputs state none: an
 * in-browser run's result, which has no file of its own. */
export const RESULT_DOWNLOAD_NAME = "results.csv";

/** A receiver's outputs: the matched results file (CSV), plus the optional record
 * downloads. */
interface ReceivedExchangeOutputs extends ExchangeOutputsBase {
  kind: "matched";
  /** The matched results (CSV), as an object URL the UI exposes as a download. */
  resultsUrl: string;
  /** The name the result download is saved under: a console run's result file
   * name, `alcove-results-<time>.csv`. Absent for an in-browser run, whose
   * download takes {@link RESULT_DOWNLOAD_NAME}. */
  resultFileName?: string;
  /** Whether the partner sent any column with the matched rows. Absent for a
   * console run, whose result event does not say. */
  partnerSentColumns?: boolean;
  /** How the entity closure grouped this result's pairs
   * ({@link ExchangeResult.entityClusters}): present on a `many-to-many` run this party holds
   * the table and rounds for, absent under every other cardinality (whose clusters
   * follow from the table's own shape) and on the `single-pass` SENDER, which holds
   * neither. A server job holds the result on the console and reads no table here,
   * so its summary comes from the CLI's `result` event (docs/spec/CLI_EVENTS.md). */
  entityClusters?: EntityClusterSummary;
}

/** A non-receiving helper's outputs: no results file, only the optional record
 * downloads. The exchange withheld the result table from this party (its agreed
 * terms give it no output; `ExchangeResult.associationTable` is undefined), so the
 * UI shows that it contributed to the match but receives no result table, rather
 * than an empty CSV that looks like a zero-match run. */
interface WithheldExchangeOutputs extends ExchangeOutputsBase {
  kind: "withheld";
}

/** A count-only (`psi-c`) receiver's outputs: the intersection size, and no results
 * file -- that run produces no matched pairing for anyone to download, so there is
 * nothing withheld from this party either. The count is the run's whole result
 * (`ExchangeResult.intersectionCount`), which is why it is its own case rather than
 * a receiver with an empty CSV or a helper that got nothing. */
interface CountOnlyExchangeOutputs extends ExchangeOutputsBase {
  kind: "counted";
  intersectionCount: number;
  /** Whether the count arrived as the PARTNER's report rather than as a figure this
   * party computed (`countIsPartnerReported` in `@alcove/exchange`). The sender seat of
   * a both-entitled count-only run reads a number it cannot check, so the UI shows
   * the trust-contingent caveat; the receiver computed its own and does
   * not. */
  countReportedByPartner: boolean;
}

/** The downloadable artifacts produced after a successful exchange: each is an
 * object URL the UI exposes as a download with a timestamped filename. The matched
 * result is present XOR withheld XOR counted, so the cases are a discriminated union
 * over `kind` rather than independent optionals -- the invalid states ("both a result
 * and withheld", "neither") are unrepresentable, and an unhandled fourth outcome is
 * a compile error rather than a case silently rendered as one of the others. */
export type ExchangeOutputs =
  ReceivedExchangeOutputs | WithheldExchangeOutputs | CountOnlyExchangeOutputs;

/** What a completed in-browser run hands its owner beside the outputs: the
 * next shared secret the run's terms exchange derived, which both parties hold
 * and which replaces the invitation's secret for any later run of the same
 * partnership. A one-shot owner that saves nothing drops it with the run; the
 * hand-off to a managed exchange deposits it. */
export interface RunCompletion {
  rotatedSecret: string;
}

/** Pure output-generation step: build the local results file plus the
 * exchange-record artifacts (record + verification keys) from the exchange result
 * and return their URLs. May throw (classified as `"output"`); runs inside the
 * owner after the exchange and before teardown. `TOutputs` lets an owner return
 * a widened {@link ExchangeOutputs} (extra owner-local fields such as a matched
 * count) and receive the same type back in `onResult` without a cast. `receipt`
 * is the run's signed receipt, on a run that signed one. */
export type GenerateOutput<TOutputs extends ExchangeOutputs = ExchangeOutputs> =
  (
    result: ExchangeResult,
    prepared: PreparedExchange,
    receipt?: SignedRunReceipt,
  ) => TOutputs;

/** A failed run as the lifecycle reports it to its owner. */
export interface ExchangeFailure {
  category: ExchangeErrorCategory;
  error: unknown;
  /** The self-attested record of a run that had already sent this party's
   * payload: the one the library hands back on a run that then failed
   * ({@link exchangeRecordFromFailure}), or a completed run's own when
   * building its local outputs threw. Absent when the run owed no record or
   * the library could not build one (docs/spec/EXCHANGE_RECORD.md, When a
   * record is owed). */
  record?: BuiltExchangeRecord;
}

/** The record the library attached to a failed run, if any. Guarded because the
 * lookup walks the error's `cause` chain, and a throwing accessor there must
 * not replace the run's own failure. */
function recordFromFailure(error: unknown): BuiltExchangeRecord | undefined {
  try {
    return exchangeRecordFromFailure(error);
  } catch (lookupFailure) {
    log.error(
      "reading a failed run's exchange record from its error failed:",
      lookupFailure,
    );
    return undefined;
  }
}

/** Options for {@link runExchangeLifecycle}. */
interface RunExchangeLifecycleOptions<
  TOutputs extends ExchangeOutputs = ExchangeOutputs,
> {
  acquire: Acquire;
  /** This party's PSI handshake role where it is fixed before the connection
   * opens (WebRTC: the inviter is the `"initiator"`, the acceptor the
   * `"responder"`). The same role drives the pre-exchange authenticated key
   * exchange. A connection whose rendezvous assigns the role
   * ({@link RunConnection.handshakeRole}) is run in that role instead, and an
   * owner of one omits this. */
  exchangeRole?: HandshakeRole;
  /** The invitation's shared secret (base64url), fed to the authenticated key
   * exchange the owner runs against `mc` before `runExchange`. Both peers
   * must hold the same value; a mismatch fails the handshake closed and never
   * reaches the PSI exchange. */
  sharedSecret: string;
  /** The invitation's `expires` (ISO 8601), if present, threaded
   * alongside `sharedSecret` into the authenticated key exchange so the
   * library's pre- and post-handshake expiry guards evaluate it -- an
   * invitation that lapses before or during the handshake fails closed before
   * any PSI frame. Undefined for an unbounded credential, leaving the guards
   * no-op. */
  expires?: string;
  /** This party's signing identity. Given, the run signs a receipt with the
   * partner, adopting the certificate the partner presents at the terms
   * exchange unless {@link partnerFingerprint} pins one; absent, it signs
   * nothing. */
  signer?: SigningKeyHandle;
  /** The inviter's signing fingerprint the accepted invitation states, which
   * a signing acceptor pins: the terms exchange refuses any other
   * certificate. Unused without {@link signer}. */
  partnerFingerprint?: string;
  signal: AbortSignal;
  generateOutput: GenerateOutput<TOutputs>;
  onStages: (stages: Array<StageDefinition>) => void;
  onStage: (stageId: string) => void;
  onResult: (outputs: TOutputs, completion: RunCompletion) => void;
  onError: (failure: ExchangeFailure) => void;
  /** A non-fatal, operator-relevant notice raised mid-run. Two sources, arriving
   * at opposite ends of the run: the deduplicating cardinality and the pair-table
   * projection, raised right after the terms resolve and before the first round,
   * composed by the library ({@link describeResolvedRunShape}); and the clean
   * close ending on any exit that has no delivery signal rather than on the
   * peer's close ({@link CLOSE_OUTCOME_WARNINGS}), which is raised only on a
   * run that reported its result. Optional: an owner with no warning sink omits
   * it and the notice is dropped. Never a terminal; the run still ends in
   * exactly one `onResult`/`onError`, and a notice raised during teardown
   * arrives after that one. */
  onWarning?: (message: string) => void;
  /** A notice raised through {@link onWarning} or {@link onNotice} that no
   * longer describes the run, such as a wait it has come out of. Optional. */
  onWarningWithdrawn?: (message: string) => void;
  /** A line about the run that asks nothing of the operator: which path carries
   * the exchange, that the page is connecting again to an SFTP server, that
   * a first signed run took the partner's certificate
   * ({@link partnerCertificateFirstContactRunNotice}), or that the two
   * parties' terms have different dates.
   * Optional: an owner that omits it gets the line through {@link onWarning},
   * so it is never dropped. */
  onNotice?: (message: string) => void;
  /** What the two parties' agreed `deduplicate` values resolved to, reported
   * once the terms are agreed on and before the first round -- the earliest point
   * that can name it, since each party's value comes from its own document. It
   * is a neutral statement of the run's own terms rather than a notice, so it
   * goes to its own slot and the owner states it as run status. Optional: an
   * owner that states nothing before completion omits it. */
  onResolvedMatching?: (matching: ResolvedMatching) => void;
  /** Where each PSI crypto operation stands, reported as it starts and again as
   * it settles, for an owner showing a live progress line through the minutes
   * one of them can run. Optional. */
  onPsiProgress?: (progress: PsiProgress) => void;
  /** The partner is online over WebRTC and no connection to it has opened
   * yet. Not called for a partner met only at a WebSocket relay or over SFTP.
   * Optional. */
  onPartnerReached?: () => void;
  /** The partner's progress through its current crypto operation while this
   * party waits for it, an integer from 0 to 100, or `undefined` when the
   * figure no longer applies. Optional. */
  onPartnerProgress?: (percent: number | undefined) => void;
  /** Whether this party is waiting on a partner that sends no progress, as
   * over SFTP. Optional. */
  onPartnerWait?: (waiting: boolean) => void;
}

/**
 * Single owner of the per-exchange lifecycle for both roles. Acquires the
 * resource (the role's only difference, via `acquire`), runs the exchange, and
 * guarantees teardown regardless of where a failure lands or whether an unmount
 * aborts mid-flight.
 *
 * Guarantees:
 * - **Teardown always runs, exactly once, and never throws.** It is a
 *   run-once latch: even when two triggers race (a wait timeout and an
 *   unmount-abort), the effect runs once. A teardown-only failure is logged and
 *   raises no alert -- the results are available and there is nothing for the
 *   operator to act on.
 * - **The exchange-vs-output distinction survives.** A failure from
 *   acquire/open/run is `"exchange"`, except a failure the library
 *   classifier reads as a trust-boundary failure, behind transport wraps or
 *   bare, which is `"security"` so the UI shows an authentication failure
 *   rather than a retryable transport drop; a `generateOutput` throw (the exchange already
 *   succeeded) is `"output"`; a teardown-only throw raises neither.
 * - **A failure after this party's payload send keeps the record.** Both a
 *   run failure the library attached a record to and an `"output"` failure of a
 *   completed run report it on {@link ExchangeFailure.record}, so the owner
 *   can still offer it for download.
 * - **The broker socket drops on the first inbound frame** on the PeerJS
 *   path, while the data channel stays open for the exchange: armed by
 *   {@link openOneShotPeerConnection} inside `acquire`. Best-effort: a throw in
 *   that listener cannot fail the exchange.
 * - **Abort tears down in any phase.** An abort while the connection
 *   opens is `acquire`'s to tear down; after that the owner closes the
 *   connection regardless of phase; an in-flight `runExchange` then rejects with
 *   a `closed` ConnectionError and lands in the same latched teardown. Every
 *   owner-driven hook no-ops once aborted, so no setState fires after unmount on
 *   any path (success, progress, or error).
 */
export async function runExchangeLifecycle<
  TOutputs extends ExchangeOutputs = ExchangeOutputs,
>(options: RunExchangeLifecycleOptions<TOutputs>): Promise<void> {
  const {
    acquire,
    exchangeRole,
    sharedSecret,
    expires,
    signer,
    partnerFingerprint,
    signal,
    generateOutput,
    onStages,
    onStage,
    onResult,
    onError,
    onWarning,
    onWarningWithdrawn,
    onNotice,
    onResolvedMatching,
    onPsiProgress,
    onPartnerReached,
    onPartnerProgress,
    onPartnerWait,
  } = options;

  // Every owner-driven React callback is a no-op once the signal aborts, so an
  // unmount that lands in the same tick as a resolving stage/result/error
  // cannot setState on an unmounted component.
  const ifLive =
    <TArgs extends Array<unknown>>(fn: (...args: TArgs) => void) =>
    (...args: TArgs) => {
      if (!signal.aborted) fn(...args);
    };
  const aborted = () => signal.aborted;
  const emitStages = ifLive(onStages);
  const emitStage = ifLive(onStage);
  let reportedResult = false;
  const emitResult = ifLive((outputs: TOutputs, completion: RunCompletion) => {
    reportedResult = true;
    onResult(outputs, completion);
  });
  const emitError = ifLive(onError);
  // Two gates guard emitWarning, the close's delivery warning, raised during
  // teardown: the live gate, which also silences a cancelled run's teardown
  // close (it ends without a delivery signal the same way a finished run's
  // can); and the reportedResult gate, since the notice claims the exchange
  // finished ("Your own results are complete") -- not true of a run that
  // failed, which has already told the operator something stronger through
  // onError.
  const emitWarning = ifLive((message: string) => {
    if (reportedResult) onWarning?.(message);
  });
  // The run notice sink, gated on `signal` alone. The reportedResult gate
  // above is specific to the delivery warning: a notice raised before the first
  // round speaks for the run the operator is watching right now, so gating it
  // on a result not yet reached would hold it until after the exchange it
  // describes, or drop it entirely on a run that fails -- exactly the run
  // whose resolved shape the operator most needs to read.
  const emitRunNotice = ifLive((message: string) => onWarning?.(message));
  const withdrawRunNotice = ifLive((message: string) =>
    onWarningWithdrawn?.(message),
  );
  // What the run states that asks nothing of the operator.
  const emitRunInformation = ifLive((message: string) =>
    (onNotice ?? onWarning)?.(message),
  );
  const emitResolvedMatching = ifLive((matching: ResolvedMatching) =>
    onResolvedMatching?.(matching),
  );
  const partnerWait = settledPartnerWait(
    ifLive((waiting: boolean) => onPartnerWait?.(waiting)),
  );
  const emitPsiProgress = ifLive((progress: PsiProgress) => {
    if (progress.state === "started") partnerWait.end();
    onPsiProgress?.(progress);
  });
  const emitPartnerProgress = ifLive((percent: number | undefined) =>
    onPartnerProgress?.(percent),
  );

  let acquired: AcquiredExchange;
  try {
    acquired = await acquire({
      signal,
      onCloseOutcome: (outcome) => {
        const warning = CLOSE_OUTCOME_WARNINGS[outcome];
        if (warning !== undefined) emitWarning(warning);
      },
      onStage: emitStage,
      onStages: emitStages,
      onPsiProgress: emitPsiProgress,
      onRunNotice: emitRunNotice,
      onRunNoticeWithdrawn: withdrawRunNotice,
      onExchangePath: emitRunInformation,
      onPartnerReached: ifLive(() => onPartnerReached?.()),
    });
  } catch (error) {
    // acquire is atomic: it has already torn down anything it built, so there is
    // nothing here for the owner to release. On abort, emitError no-ops. This is
    // the PREPARE phase: acquire runs prepareForExchange, so a prepare-phase
    // OperatorConfigError -- the type whose message is composed only of this
    // party's own configuration -- classifies as the actionable "config" alert
    // rather than the generic retryable "exchange" one; a plain load/transport
    // failure -- and every other prepare-phase UsageError -- stays "exchange".
    emitError({ category: classifyExchangeFailure(error, "prepare"), error });
    return;
  }

  const {
    connection: mc,
    release,
    psi,
    prepared,
    observedHostKey,
    abortMarker,
  } = acquired;
  // The AEAD wrapper over `mc` once the handshake has produced it; closing it
  // closes `mc` beneath it.
  let secure: MessageConnection | undefined;

  // Run-once teardown latch (stronger than idempotent): the effect runs exactly
  // once even if the function is invoked twice by a timeout/abort race, and it
  // never throws, so it cannot clobber a more accurate alert.
  let toreDown = false;
  // What the run ended on, unless it completed.
  let runFailure: unknown;
  const teardown = async () => {
    if (toreDown) return;
    toreDown = true;
    void raiseHostKeyRefusedAtClose(acquired, runFailure, emitRunNotice);
    // A marker written on a fault or a cancel has already decided; otherwise
    // the close would wait out the marker's grace before ending the session.
    abortMarker?.seal();
    try {
      // Flushing close: waits for the peer to take the final outbound frame
      // and detaches the transport listeners. On a run that reported its
      // result, a wait that ends on anything but the peer's close raises the
      // matching operator warning through emitWarning (the acquire context's
      // onCloseOutcome), which is why teardown can emit after the run's
      // terminal event; a failed or cancelled run drains the same close
      // without that warning.
      await (secure ?? mc).close();
    } catch (err) {
      log.error("teardown: closing the connection failed:", err);
    }
    // Released after the close, which may still have the final frame in
    // flight on its ceiling path (the send/close delivery contract; see
    // docs/spec/WEBRTC_TRANSPORT.md and the Connection interface in the
    // library): the PeerJS release frees the broker id and leaves the data
    // channel alive, never destroying the peer.
    try {
      release();
    } catch (err) {
      log.error("teardown: releasing the transport failed:", err);
    }
  };

  // Already aborted between acquire resolving and here: addEventListener would
  // never fire post-abort, so tear down what acquire handed us and leave.
  if (signal.aborted) {
    await teardown();
    return;
  }
  const role = acquired.handshakeRole ?? exchangeRole;
  if (role === undefined) {
    await teardown();
    emitError({
      category: "exchange",
      error: new InternalConsistencyError(
        "the run has no handshake role: its connection assigned none and its owner fixed none",
      ),
    });
    return;
  }
  // Whether the run's end now writes the abort marker: from the key exchange
  // until the exchange itself completes, or the partner ends it.
  let abortMarkerLive = false;
  const tellPartnerRunEnded = async (): Promise<void> => {
    if (abortMarkerLive) await abortMarker?.write();
  };
  const onAbort = () => {
    // The close first ends the run's waits, so no further message starts, and
    // then waits for the write.
    void tellPartnerRunEnded();
    void teardown();
  };
  signal.addEventListener("abort", onAbort, { once: true });

  // A one-shot run stores nothing: the next secret the terms exchange derives
  // is held here for the owner, which deposits it only where the operator
  // keeps the exchange.
  let rotatedSecret: string | undefined;
  try {
    // Authenticate the peer before any PSI frame is sent: the P-256 key exchange
    // fails closed on a wrong secret or tampered/malformed frame, so an
    // unauthenticated peer never reaches runExchange. The exchange runs on the
    // AEAD-wrapped connection it returns. A trust failure, or a failure of the
    // wrap mid-exchange, is a security-kind ConnectionError, routed by the
    // catch below to the distinct authentication-failure alert.
    const authenticated = await authenticateExchange(
      mc,
      role,
      sharedSecret,
      expires,
    );
    secure = authenticated.connection;
    if (abortMarker !== undefined) {
      await abortMarker.arm(authenticated.sessionKey, role);
      abortMarkerLive = true;
    }
    const psiLibrary = await psi;
    const result = await runExchange(secure, role, prepared, {
      psiLibrary,
      breakRoleTieOnIdentity: breaksRoleTieOnIdentity(
        acquired.channel ?? "webrtc",
      ),
      // Advertised only inside the authenticated terms exchange, which every
      // run here is; the partner's view is reconciled against it.
      ...(observedHostKey !== undefined && {
        observedHostKey,
        onHostKeyDivergence: emitRunNotice,
        onPartnerHostKeyMalformed: () =>
          log.debug("the partner advertised a malformed SFTP host key"),
      }),
      rotation: {
        inputs: authenticated.nextSecretInputs,
        store: (nextSecret) => {
          rotatedSecret = nextSecret;
        },
      },
      ...browserRunSigningOptions(
        signer,
        authenticated.sessionKey,
        partnerFingerprint,
      ),
      // A one-off run keeps no pin, so a first contact is told, never
      // recorded.
      ...(signer !== undefined && {
        onPartnerCertificatePinned: (
          fingerprint: string,
          selfSignature: PinnedCertificateSelfSignature,
        ) => {
          emitRunInformation(
            partnerCertificateFirstContactRunNotice(fingerprint),
          );
          if (selfSignature === "ml-dsa-87-not-checked")
            emitRunNotice(PARTNER_CERTIFICATE_ML_DSA_87_NOT_CHECKED_RUN_NOTICE);
        },
        onPartnerMlDsa87NotChecked: () =>
          emitRunNotice(PARTNER_ML_DSA_87_NOT_CHECKED_RUN_NOTICE),
      }),
      // Run the PSI masking in Web Workers off the UI thread, so the tab stays
      // responsive and the WebRTC peer keepalives keep firing during a round.
      // runExchange disposes this engine on every exchange-end path
      // (success, error, abort), which terminates the workers -- no leak. psiLibrary
      // above stays the in-process fallback the library requires; each worker
      // loads its own.
      psiEngineFactory: browserPsiEngineFactory(),
      onStage: emitStage,
      ...termsDifferenceSlot(emitRunInformation),
      // What the agreed terms resolved to, named for the operator after the
      // terms exchange and before the first round, the earliest point that can
      // name it. The resolved pair goes to the status slot, since it states the
      // run's own terms and is reported on every run; the deduplicating
      // cardinality and the pair-table projection are notices, and take the
      // slot this seat's transport warnings take. The library composes each and
      // raises none -- the advisory is a front end's discretion
      // (docs/spec/DEDUPLICATING_MATCHES.md, The both-sided expansion has no
      // ceiling of its own) -- and the owning hook escapes what it folds.
      onProtocolConfirmed: (_partnerTerms, _resolvedRole, runShape) => {
        const { localDeduplicate, partnerDeduplicate, cardinality } = runShape;
        emitResolvedMatching({
          localDeduplicate,
          partnerDeduplicate,
          cardinality,
        });
        const { cardinalityNotice, pairTableAdvisory } =
          describeResolvedRunShape(runShape);
        for (const notice of [cardinalityNotice, pairTableAdvisory])
          if (notice !== undefined) emitRunNotice(notice);
      },
      ...(onPsiProgress !== undefined
        ? { onPsiProgress: emitPsiProgress }
        : {}),
      ...(onPartnerProgress !== undefined
        ? { onPartnerProgress: emitPartnerProgress }
        : {}),
      ...(onPartnerWait !== undefined
        ? { onPartnerWait: partnerWait.report }
        : {}),
    });
    abortMarkerLive = false;
    acquired.onExchangeCompleted?.();
    // The privacy-sensitive exchange has succeeded here. A failure building the
    // local results file is an "output" failure, never an "exchange" one, so the
    // user is not told to re-run a PSI exchange that in fact already completed.
    let outputs: TOutputs;
    try {
      const receipt =
        result.signedReceipt === undefined
          ? undefined
          : await signedRunReceipt(result.signedReceipt, role);
      outputs = {
        ...generateOutput(result, prepared, receipt),
        keyExchangeSuite: authenticated.kexSuite,
      };
    } catch (error) {
      runFailure = error;
      emitError({
        category: "output",
        error,
        ...(result.audit !== undefined ? { record: result.audit } : {}),
      });
      return;
    }
    // Every authenticated run that returns has stored its next secret.
    if (rotatedSecret === undefined)
      throw new InternalConsistencyError(
        "the exchange completed without a next shared secret",
      );
    emitResult(outputs, { rotatedSecret });
  } catch (caught) {
    runFailure = caught;
    // As the CLI does: a run that ends past the key exchange tells a waiting
    // partner at once, a cancel in onAbort, and never echoes the partner's own
    // abort.
    if (
      abortMarkerLive &&
      causeChainSome(caught, (link) => link instanceof PeerAbortError)
    )
      abortMarkerLive = false;
    if (!aborted()) await tellPartnerRunEnded();
    const record = recordFromFailure(caught);
    // A failed run hands its owner no next secret, so this side kept none
    // even where the terms exchange stored one here.
    const error = withPartnerSecretNotSaved(
      caught,
      role,
      rotatedSecret !== undefined,
      false,
    );
    emitError({
      category: classifyExchangeFailure(error, "run"),
      error,
      ...(record !== undefined ? { record } : {}),
    });
  } finally {
    partnerWait.end();
    signal.removeEventListener("abort", onAbort);
    await teardown();
  }
}
