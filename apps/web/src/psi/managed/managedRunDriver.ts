/**
 * The browser wiring of a managed (recurring) exchange re-run: it builds the
 * platform boundary the pure orchestration in {@link ./managedRun.ts} gates,
 * out of the same building blocks the one-shot flows compose -- the
 * rendezvous, the peer message connection, the authenticated handshake,
 * @alcove/exchange's `runExchange`, and the run-outputs builder -- with the durable
 * rotation persist handed to the library's terms exchange as its store, before
 * any payload round (the persist-before-success ordering {@link
 * runManagedRerun} inherits from {@link runManagedExchange}).
 *
 * It reuses the one-shot flows' primitives rather than their hooks: the one-shot
 * `runExchangeLifecycle` bundles the handshake and the data exchange into one
 * unit and stores the next secret only in memory, so a managed re-run cannot
 * drive it directly. The shared primitives it composes
 * ({@link openPeerRunConnection}, {@link authenticateExchange},
 * {@link runExchange}, {@link buildRunOutputs}) are standalone, so this composes
 * them with the rotation interposed and the one-shot flows are untouched.
 *
 * The PSI/handshake role is the side's, mirroring the one-shot flows: the inviter
 * is the responder (it listens), the acceptor the initiator (it dials). The
 * next secret the persist-before-success write advances is the one the
 * library's terms exchange derives; the current stored secret is what
 * authenticates and derives the rendezvous id, fresh this run.
 */

import {
  InternalConsistencyError,
  PeerAbortError,
  UsageError,
  causeChainSome,
} from "@alcove/errors/errors";
import {
  TermsChangeRefusedError,
  breaksRoleTieOnIdentity,
  releasableTermsRotation,
} from "@alcove/exchange/protocolSetup";
import {
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  describeResolvedRunShape,
  projectPairTable,
} from "@alcove/exchange/pairTableProjection";
import {
  exchangeRecordFromFailure,
  exchangeRecordOwedButUnbuilt,
} from "@alcove/exchange/failureRecords";
import { assertFirstRoundWithinSetMaximum } from "@alcove/exchange/firstRoundCapacity";
import { columnValues } from "@alcove/standardization/date";
import { getLogger } from "@alcove/untrusted-text/logger";
import { isPartnerProtocolRefusal } from "@alcove/connection/failureClass";
import { loadPsiBackend } from "@alcove/psi/psiBackend";
import { runExchange } from "@alcove/exchange/exchange";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  HELD_ID_RUN_NOTICE,
  PARTNER_CERTIFICATE_ML_DSA_87_NOT_CHECKED_RUN_NOTICE,
  PARTNER_ML_DSA_87_NOT_CHECKED_RUN_NOTICE,
  SAVED_UNDECLARED_COLUMNS_REMEDY,
  SAVED_WITHOUT_COLUMN_CHOICE_REMEDY,
  partnerCertificatePinnedRunNotice,
  payloadReceiveTakenRunNotice,
  runMayHaveSentNotice,
  termsDifferenceSlot,
  undeclaredColumnsRunNotice,
} from "../runWarnings";
import { buildRunOutputs } from "../runOutputs";
import { signedRunReceipt } from "../signedRunReceipt";

import {
  dropMayHaveSentRun,
  noteMayHaveSentRun,
  noteUnfiledDisclosureRun,
  readUnfiledDisclosures,
} from "../unfiledDisclosureStore";
import { CLOSE_OUTCOME_WARNINGS } from "../exchangeLifecycle";
import { appendDisclosureRecordToStore } from "../disclosureAccountingStore";
import { authenticateExchange } from "../authenticateExchange";
import { browserPsiEngineFactory } from "../workers/psiCryptoWorkerClient";
import { loadWebPsiEngine } from "../webPsiEngine";
import { openPeerRunConnection } from "../transport/runConnection";
import { openRunConnectionWithRelayFallback } from "../transport/relayFallback";
import { raiseHostKeyRefusedAtClose } from "../transport/sftpRefusedHostKeyNotice";
import { waitForIncomingConnection } from "../transport/waitForConnection";

import {
  ManagedExchangeNotStoredError,
  persistManagedRunPartnerSigningPin,
  persistManagedRunPayloadReceiveFill,
} from "./managedExchangeStore";
import { ManagedPartnerDataUnusableError, runManagedRerun } from "./managedRun";
import {
  ManagedTermsChangeTakenOnError,
  declineManagedTermsProposal,
  managedTermsChangeHandler,
} from "./managedTermsProposal";
import {
  PREVIOUS_SECRET_KEPT_RUN_NOTICE,
  managedHealNote,
} from "./managedHealNote";
import { STOPPED_DISCLOSURE_NOT_FILED } from "./managedFailureCopy";
import { loadManagedSigner } from "./managedSigningIdentity";
import { managedInputHeaderOf } from "./managedTermsColumns";
import { managedKeyExchangeRole } from "./managedExchangeRun";
import { managedSentColumnsEditable } from "./managedRecordTerms";
import { noteManagedRunCaller } from "./managedWindowRuns";
import { prepareManagedRerunExchange } from "./managedPreparedExchange";
import { saveManagedRunColumns } from "./managedRunColumns";

import {
  assertManagedProviderTurnTokenSaved,
  assertManagedRendezvousPossible,
  beginManagedRendezvous,
  managedRendezvousPreviousSecret,
  managedRunRelayPlan,
} from "./managedRendezvous";

import {
  MANAGED_SFTP_RECORD_REFUSALS,
  openManagedSftpRunConnection,
} from "./managedSftpRun";
import {
  managedRelayRegistrarForRun,
  registerRotatedManagedRelayKey,
  retryPendingManagedRelayRegistration,
} from "./managedRelayRegistration";
import { managedSftpRunTarget } from "./managedExchangeRecord";

import { acquireValidatedManagedInput } from "./managedInputHandle";

import type {
  BuiltExchangeRecord,
  ExchangeRecord,
} from "@alcove/records/exchangeRecord";
import type { DataConnection } from "peerjs";
import type { ExchangeResult } from "@alcove/exchange/exchange";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { ImplementedKexSuite } from "@alcove/session/kex";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { NextSecretInputs } from "@alcove/session/nextSecret";
import type { PackedEngine } from "@openmined/psi.js/packed";
import type { PartnerColumnsOutcome } from "@alcove/linkage-terms/partnerColumnsNotice";
import type Peer from "peerjs";
import type { PinnedCertificateSelfSignature } from "@alcove/exchange/signingChecks";
import type { RelayRegistrar } from "@alcove/connection-settings/connection";
import type { ResolvedMatching } from "@alcove/linkage-terms/linkageTermsPolicy";
import type { SigningKeyHandle } from "@alcove/signing/signingIdentity";

import type { ObjectUrls, RunOutputs } from "../runOutputs";
import type { PairTableFactors } from "../resultSizeProjection";

import type {
  ManagedExchangeRunResult,
  ManagedRunSecretUsed,
} from "./managedExchangeRun";
import type {
  ManagedMatchedRecords,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type { RunAbortMarker, RunConnection } from "../transport/runConnection";
import type { BrowserHostKeyTrustDeps } from "../transport/browserSsh/browserHostKeyTrust";
import type { DefaultRelayRefusal } from "../transport/defaultRelayRefusal";
import type { GivenSftpSignIn } from "./managedSftpRun";
import type { ManagedInputSource } from "./managedInputHandle";
import type { ManagedRerunOptions } from "./managedRun";
import type { ManagedRunRecordExpectation } from "./managedExchangeStore";
import type { ManagedTermsChangeAsk } from "./managedTermsProposal";
import type { ManagedTermsRunInput } from "./managedTermsDecision";
import type { OnServerRefusalWait } from "../transport/serverRefusalRetry";
import type { PeerCloseOutcome } from "../transport/waitForPeerClose";
import type { StoredRotation } from "./managedRunRotate";

const log = getLogger("managedRunDriver");

/** What the input phase yields to the handshake: the prepared exchange bound to
 * this run's freshly-read rows, before any connection, and the document it was
 * prepared from. */
interface ManagedRerunInput {
  prepared: ReturnType<typeof prepareManagedRerunExchange>;
  exchangeFile: ExchangeSpec;
}

/** The held value the handshake phase hands the data exchange through the lock:
 * the open message connection, the resolved PSI library, the prepared exchange,
 * the run connection whose transport the teardown releases, and what the data
 * exchange reads off the record the handshake ran. */
interface ManagedRerunCarried {
  /** The AEAD-wrapped connection {@link authenticateExchange} returned. */
  mc: MessageConnection;
  psiLibrary: PackedEngine;
  runConnection: RunConnection;
  prepared: ReturnType<typeof prepareManagedRerunExchange>;
  /** The document `prepared` was made from, which the save of the run's columns
   * compares the stored one with. */
  preparedFrom: ExchangeSpec;
  exchangeRole: HandshakeRole;
  csvDelimiter: RunnableManagedExchangeRecord["exchangeFile"]["csvDelimiter"];
  /** Whether the run is over SFTP, which the heal note reads. */
  overSftp: boolean;
  /** The relay key registration this run owes its relay's registrar once the
   * data exchange ends, when it relays through the exchange's own relay: the
   * record's pre-rotation secret, held for the run only, signs the
   * registration of the rotated one. */
  relayRegistration?: {
    registrar: RelayRegistrar;
    preRotationSecret: string;
  };
  /** What the terms exchange derives the next secret from, until the data
   * exchange takes it into the rotation it hands the library
   * ({@link takeNextSecretInputs}). */
  nextSecretInputs?: NextSecretInputs;
  /** The next secret and the age limit stored with it, once the terms
   * exchange has stored it: a run that stopped before its store registers no
   * rotated relay key. */
  storedRotation?: StoredRotation;
  /** The terms the run read when it took the lock, which its own terms writes
   * compare the stored terms with. */
  linkageTerms: LinkageTerms;
  /** Which of its secrets each side's key exchange used, which the rotation
   * write reads. */
  secretUsed: ManagedRunSecretUsed;
  /** The key-exchange suite the handshake completed on, which the outputs
   * name. */
  kexSuite: ImplementedKexSuite;
  /** What the run signs its receipt with, and the session key the signature
   * swap binds to, where the exchange signs. */
  signing?: { signer: SigningKeyHandle; sessionKey: Uint8Array<ArrayBuffer> };
  /** The partner certificate fingerprint the record pinned when the run took
   * the lock, absent where none is pinned yet. */
  partnerFingerprint?: string;
}

/** How a re-run reads its input this run, and how it is attended. `source` is the
 * per-run input (the working folder or a re-selected file); the wiring reads and
 * validates it through {@link acquireValidatedManagedInput} before any
 * connection. */
export interface ManagedRunDriverConfig {
  /** The stored record to run. The run re-reads it by `id` inside the
   * run+rotate lock and runs THAT copy: its `side` dispatches the rendezvous,
   * its `sharedSecret` authenticates and derives the peer id, and its
   * `exchangeFile` supplies the terms and the connection block (the acceptor
   * dials the signaling server it saved, the inviter registers at its own; see
   * {@link beginManagedRendezvous}). */
  record: RunnableManagedExchangeRecord;
  /** The per-run input source: read from the working folder (attended may
   * prompt once for a gone permission), or an operator-re-selected file. Its
   * contents are never taken from the record. */
  source: ManagedInputSource;
  /** Cancels the rendezvous, the connection, and the exchange. It
   * reaches the exchange by closing the run's open connection, which is what
   * ends the waits the partner holds (see {@link runManagedExchangeInBrowser}). */
  signal: AbortSignal;
  /** The object-URL boundary the outputs are built through -- `window.URL` in the
   * app, a recording fake in tests. */
  urls: ObjectUrls;
  /** Injected clock and lock discipline (the attended path sets `lock.ifAvailable`
   * so a run already in progress elsewhere shows the benign state), plus the
   * `onDataExchangeStart` phase-boundary report a caller classifying the failure
   * for display reads. */
  options?: ManagedRerunOptions;
  /** How long this run waits for the partner's runner before giving up on it as
   * a no-show, overriding the flows' shared human-timescale ceiling. A scheduled
   * run sets it so its wait ends at the agreed window's close: reaching the close
   * as a no-show is what the window's own bookkeeping reads, whereas cutting the
   * wait with the run's abort signal would record the operator's cancellation
   * instead ({@link ./managedRun.ts}, `rerunFailureLastRun`). Absent, both flows
   * keep their default budget. */
  peerWaitTimeoutMs?: number;
  /** A non-fatal, operator-relevant notice raised mid-run, among them:
   * an earlier run that left its note that it may have
   * sent ({@link runMayHaveSentNotice});
   * the deduplicating cardinality and the pair-table projection the agreed terms
   * resolved to ({@link describeResolvedRunShape}); a file
   * of the partner's an SFTP run ignored for its age
   * ({@link PARTNER_FILE_TOO_OLD_RUN_NOTICE}); a changed host key an SFTP run
   * met as it closed ({@link raiseHostKeyRefusedAtClose}); the clean
   * close ending on an exit with no delivery signal ({@link CLOSE_OUTCOME_WARNINGS});
   * a partner certificate a first signed run pinned whose ML-DSA-87 signature
   * this browser could not check
   * ({@link PARTNER_CERTIFICATE_ML_DSA_87_NOT_CHECKED_RUN_NOTICE});
   * the columns or cleaning a completed run used and did not save
   * ({@link saveManagedRunColumns});
   * a disclosure that could not be filed, on the run that completed
   * ({@link DISCLOSURE_NOT_FILED_WARNING}) or the run that stopped after sending
   * ({@link STOPPED_DISCLOSURE_NOT_FILED_WARNING}); and a disclosure whose record
   * could not be built at all, on those same two runs
   * ({@link DISCLOSURE_RECORD_UNBUILT_WARNING},
   * {@link STOPPED_DISCLOSURE_RECORD_UNBUILT_WARNING}). Optional: a caller with no notice
   * surface omits it and all are dropped. Never a terminal -- the run still settles
   * exactly once, and a notice from the teardown's close can arrive after it. */
  onWarning?: (message: string) => void;
  /** A notice raised through {@link onWarning} or {@link onNotice} that no
   * longer describes the run, such as a wait it has come out of. Optional: a
   * caller with no notice surface omits it. */
  onWarningWithdrawn?: (message: string) => void;
  /** A line about the run that asks nothing of the operator: which path carries
   * the exchange, that the run is connecting again to an SFTP server, the
   * receive list the run filled from the partner's declared columns
   * ({@link payloadReceiveTakenRunNotice}), the partner's certificate a first
   * signed run pinned ({@link partnerCertificatePinnedRunNotice}), the columns
   * and cleaning a completed run saved ({@link saveManagedRunColumns}), or that
   * the two parties' terms have different dates.
   * Optional: a caller that omits it gets the line through {@link onWarning}. */
  onNotice?: (message: string) => void;
  /** Each line a completed run raises, through {@link onNotice} or
   * {@link onWarning} too, on the columns and cleaning it saved or could not
   * save ({@link saveManagedRunColumns}). A scheduled run keeps them for the
   * next visit. Optional: an attended run shows them as it does any other and
   * omits it. */
  onColumnsNote?: (message: string) => void;
  /** The partner is online over WebRTC and no connection to it has opened
   * yet. Not called for a partner met only at a WebSocket relay or over SFTP.
   * Optional: a scheduled run has nobody reading it and omits it. */
  onPartnerReached?: () => void;
  /** What the two parties' agreed `deduplicate` values resolved to, reported
   * once the terms are agreed on and before the first round. It states the run's
   * own terms rather than raising a notice, so an attended re-run shows it as
   * run status. Optional: an unattended run has nobody reading it as it goes
   * and omits it, and its own record holds the same three afterwards. */
  onResolvedMatching?: (matching: ResolvedMatching) => void;
  /** The two record counts this run declared at the terms exchange, reported once
   * the terms are agreed on and before the first round, and only where the agreed
   * cardinality makes the pair table their product (`projectPairTable` in
   * `@alcove/exchange`). An unattended run keeps them beside what it leaves, so the
   * next visit can project how large a result a further run on these terms would
   * produce ({@link ../resultSizeProjection.ts}). Optional: an attended run has the
   * operator present when its own result arrives and omits it. */
  onPairTableFactors?: (factors: PairTableFactors) => void;
  /** The exchange record the run built, with its private verification keys: once at most, on a run that completed or one that stopped
   * after it sent. It is reported once the accounting has taken it or refused
   * it, which `filed` says, and before the run settles, so a caller writes it to
   * the working folder afterwards. Optional: a caller with no folder omits it,
   * and the keys are dropped. */
  onDisclosureRecord?: OnDisclosureRecord;
  /** The exchange with the partner has ended, completed or not: what is left
   * of the run is this party's own closing steps, which an abort would only cut
   * short. Not called on a run that ended before the data exchange. */
  onExchangeEnded?: () => void;
  /** What the run's enrollment at the default relay came to, once it ends:
   * the refusal where it failed, `undefined` where it confirmed. Optional: an
   * attended run shows the refusal as a notice and omits it, and a scheduled
   * run keeps it on the record. */
  onDefaultRelayEnrollment?: (refusal: DefaultRelayRefusal | undefined) => void;
  /** Asks the operator whether to take on the partner's changed linkage terms
   * the terms exchange met, before any linkage key or payload moves: true takes
   * them on, false declines. An attended run supplies it. Omitted -- a
   * scheduled run, with nobody to ask -- the run refuses the change and keeps
   * it for the next visit to apply or decline
   * ({@link ./managedTermsProposal.ts}). */
  decideTermsChange?: ManagedTermsChangeAsk;
  /** What the operator gave to sign in to the SFTP server with, and the
   * server it is for. Omitted, the run signs in with what this browser
   * remembers
   * ({@link openManagedSftpRunConnection}). */
  sftpSignIn?: GivenSftpSignIn;
  /** Asks the operator whether to trust an SFTP server key the exchange has
   * no pin for, on an exchange that runs over SFTP. An attended run supplies
   * it. Omitted -- a scheduled run -- a record with no pin is refused before
   * it dials ({@link openManagedSftpRunConnection}). */
  confirmPresentedKey?: BrowserHostKeyTrustDeps["confirmPresentedKey"];
  /** Shows the wait before an SFTP run connects again to a server that refused
   * the relay's connection. An attended run supplies it. Omitted -- a scheduled
   * run, which its schedule tries again -- a refusal ends the run
   * ({@link openManagedSftpRunConnection}). */
  onServerRefusalWait?: OnServerRefusalWait;
}

/**
 * Run a managed exchange re-run to completion in the browser, returning the run
 * outputs and the `succeeded` `lastRun` this run stamped. Composes the
 * pre-connection checks, the side-dispatched rendezvous, the authenticated
 * handshake, the durable rotation persist, the PSI exchange, and the outputs
 * into {@link runManagedRerun}.
 *
 * The benign pre-run states (a lapsed `expires`, an input problem, a run already
 * in progress elsewhere) and the storage tier reject before or without a
 * completed exchange; the caller classifies them through
 * {@link benignRerunOutcome}. A handshake or data-exchange failure propagates
 * unchanged for the caller's generic failure path; a data-exchange failure past
 * this party's payload send files its disclosure first
 * ({@link fileTerminatedDisclosure}).
 *
 * Each call is one run with its own stop: a controller that `config.signal`
 * aborts too, and that a stop made in this window aborts while the run waits
 * for its partner ({@link ./managedWindowRuns.ts}). A run stopped while it
 * waits raises `ManagedRunStoppedError` and records nothing; one that
 * `config.signal` cuts later fails, and is recorded as `cancelled`, except where
 * the person's answer to a terms question is what refuses it
 * ({@link ./managedRun.ts}).
 */
export function runManagedExchangeInBrowser(
  config: ManagedRunDriverConfig,
): Promise<ManagedExchangeRunResult<RunOutputs>> {
  // The owner's abort is forwarded past the run's end too: the close drains
  // after the run yields its outputs, and a cancel still has to cut it.
  const stop = new AbortController();
  noteManagedRunCaller(stop, config.signal);
  const forwardOwnerAbort = () => stop.abort(config.signal.reason);
  if (config.signal.aborted) forwardOwnerAbort();
  else
    config.signal.addEventListener("abort", forwardOwnerAbort, { once: true });
  const signal = stop.signal;
  const {
    record,
    source,
    urls,
    onWarning,
    onWarningWithdrawn,
    onNotice,
    onColumnsNote,
    onPartnerReached,
    onResolvedMatching,
    onPairTableFactors,
    onDisclosureRecord,
    onExchangeEnded,
    onDefaultRelayEnrollment,
    peerWaitTimeoutMs,
    decideTermsChange,
    sftpSignIn,
    confirmPresentedKey,
    onServerRefusalWait,
  } = config;

  // Two gates on the delivery warnings of this run's close. This run's own
  // outputs must be built: each speaks for a completed exchange, and the failed
  // handshake's teardown drains a close whose wait ends the same way, on a run
  // that has already shown something stronger. And the run must still be live:
  // a cancelled run's teardown ends its close the same way too, and a partner
  // notice on a run the operator stopped is noise.
  let builtOutputs = false;
  const emitCloseWarning = (outcome: PeerCloseOutcome) => {
    const warning = CLOSE_OUTCOME_WARNINGS[outcome];
    if (warning === undefined || !builtOutputs || signal.aborted) return;
    onWarning?.(warning);
  };

  // The run notice sink, which takes the live gate alone. The outputs gate
  // above belongs to the delivery warnings: a notice raised before the first round speaks for
  // the run itself, so holding it until the outputs exist would put it after the
  // exchange it describes, and dropping it on a run that failed would lose it on
  // exactly the run whose resolved shape has to be readable afterwards.
  const emitRunNotice = (message: string) => {
    if (signal.aborted) return;
    onWarning?.(message);
  };
  const withdrawRunNotice = (message: string) => {
    if (!signal.aborted) onWarningWithdrawn?.(message);
  };
  // What the run states that asks nothing of the operator.
  const emitRunInformation = (message: string) => {
    if (signal.aborted) return;
    (onNotice ?? onWarning)?.(message);
  };
  const emitPartnerReached = () => {
    if (!signal.aborted) onPartnerReached?.();
  };

  // How the operator's cancel reaches the exchange itself: @alcove/connection's
  // MessageConnection takes no signal, so closing the connection is the only
  // lever that rejects a receive parked for a duration the partner chooses. The
  // run's single-writer lock spans the payload exchange, so a partner that
  // stalls holds the record's lock until this close cuts the wait.
  let openTransport:
    { runConnection: RunConnection; mc: MessageConnection } | undefined;
  // The abort marker the run's end writes: from the key exchange until the
  // exchange itself completes, or the partner ends it.
  let liveAbortMarker: RunAbortMarker | undefined;
  const tellPartnerRunEnded = async (): Promise<void> => {
    await liveAbortMarker?.write();
  };
  const cutRunOnCancel = () => {
    if (openTransport === undefined) return;
    // The close first ends the run's waits, so no further message starts, and
    // then waits for the write.
    void tellPartnerRunEnded();
    void teardown(openTransport.runConnection, openTransport.mc);
  };
  signal.addEventListener("abort", cutRunOnCancel);

  // The input file as a terms change reads it, held for the question an
  // attended run asks.
  let termsInput: ManagedTermsRunInput | undefined;

  // The registrar this run registers at, decided before it connects.
  let runRegistrar: RelayRegistrar | undefined;

  return runManagedRerun<ManagedRerunInput, ManagedRerunCarried, RunOutputs>(
    record,
    {
      // The input is acquired and its columns validated against the standing terms
      // BEFORE any connection; its contents are never taken from the record. The
      // acquired rows ride the same single parse the column guard ran on, so the
      // input is read and parsed exactly once per run.
      acquireInput: async (current) => {
        await reportRunsThatMayHaveSent(current);
        const acquired = await acquireValidatedManagedInput(
          current.exchangeFile,
          source,
        );
        if (decideTermsChange !== undefined)
          termsInput = {
            record: current,
            header: managedInputHeaderOf(
              current.exchangeFile,
              acquired.columns,
              (column) => columnValues(acquired.rows, column),
            ),
          };
        const prepared = prepareManagedRerunExchange(
          current.exchangeFile,
          acquired.rows,
          acquired.columns,
        );
        await assertFirstRoundWithinSetMaximum(prepared, { signal });
        if ((prepared.undeclaredColumns ?? []).length > 0) {
          const undeclaredNotice = undeclaredColumnsRunNotice(
            prepared,
            managedSentColumnsEditable(current.exchangeFile)
              ? SAVED_UNDECLARED_COLUMNS_REMEDY
              : SAVED_WITHOUT_COLUMN_CHOICE_REMEDY,
          );
          if (undeclaredNotice !== undefined) emitRunNotice(undeclaredNotice);
        }
        return { prepared, exchangeFile: current.exchangeFile };
      },
      // Inside the lock: open the side-dispatched rendezvous, authenticate the
      // partner, and yield the rotated secret plus the held exchange resources.
      handshake: async (input, beginKeyExchange, current) => {
        const sftpRun = managedSftpRunTarget(current) !== undefined;
        if (sftpSignIn !== undefined && !sftpRun)
          throw new UsageError(MANAGED_SFTP_RECORD_REFUSALS["not-sftp"]);
        if (!sftpRun) assertManagedRendezvousPossible(current);
        // The identity is read before any contact, so a key this browser no
        // longer holds is named here rather than at the partner's refusal.
        const signer = await loadManagedSigner(current);
        // Loaded before any contact too, so a load that fails ends the run
        // with neither secret rotated.
        const { library: psiLibrary } = await loadPsiBackend(
          { loadWasm: loadWebPsiEngine },
          { isNode: false },
        );
        const previousSharedSecret = sftpRun
          ? undefined
          : await prepareWebRtcRun(current);
        const runConnection = sftpRun
          ? await openManagedSftpRunConnection(current, {
              signal,
              onRunNotice: emitRunNotice,
              onRunInformation: emitRunInformation,
              onRunNoticeWithdrawn: withdrawRunNotice,
              ...(peerWaitTimeoutMs !== undefined && { peerWaitTimeoutMs }),
              ...(sftpSignIn !== undefined && { given: sftpSignIn }),
              ...(confirmPresentedKey !== undefined && {
                confirmPresentedKey,
              }),
              ...(onServerRefusalWait !== undefined && {
                onServerRefusalWait,
              }),
            })
          : await openWebRtcRun(current, previousSharedSecret);
        // Closure-scoped so the catch's teardown closes whatever the try last
        // assigned: the opened connection, or the AEAD wrapper over it once the
        // handshake has produced it.
        let mc = runConnection.connection;
        try {
          openTransport = { runConnection, mc };
          // An sftp run's role is assigned in the exchange's folders; a webrtc
          // run's follows its side.
          const exchangeRole = managedKeyExchangeRole(
            current,
            runConnection.handshakeRole,
          );
          // A cancel that landed while the channel was opening fired the
          // listener above with nothing yet to close, and an aborted signal
          // never fires it again, so the state is read once here.
          if (signal.aborted) cutRunOnCancel();
          // Past this point no stop is honored, whatever the role, and a
          // responder's rotation-in-flight marker is durable before the key
          // exchange can rotate anything.
          await beginKeyExchange(exchangeRole);
          // current.expires stays enforced at the handshake and at the terms
          // exchange's commit points, covering a bound that lapses between the
          // pre-connection expiry check and here; the orchestration re-maps that
          // failure to the benign expiry state (see runManagedRerun).
          const auth = await authenticateExchange(
            mc,
            exchangeRole,
            current.sharedSecret,
            current.expires,
            current.rotationHistory,
            current.previousSharedSecret === undefined
              ? undefined
              : {
                  sharedSecret: current.previousSharedSecret,
                  ...(current.previousExpires !== undefined && {
                    expires: current.previousExpires,
                  }),
                },
          );
          // From here the run uses the AEAD-wrapped connection: the exchange
          // runs on it, and a cancel or teardown closes it, which closes the
          // opened connection beneath it.
          mc = auth.connection;
          openTransport = { runConnection, mc };
          // From the key exchange to the exchange's end, a fault or a cancel
          // tells a waiting sftp partner at once, as the one-off run does.
          await runConnection.abortMarker?.arm(auth.sessionKey, exchangeRole);
          liveAbortMarker = runConnection.abortMarker;
          const carried: ManagedRerunCarried = {
            mc,
            psiLibrary,
            runConnection,
            prepared: input.prepared,
            preparedFrom: input.exchangeFile,
            exchangeRole,
            csvDelimiter: current.exchangeFile.csvDelimiter,
            overSftp: sftpRun,
            linkageTerms: current.exchangeFile.linkageTerms,
            nextSecretInputs: auth.nextSecretInputs,
            secretUsed: auth.secretUsed,
            kexSuite: auth.kexSuite,
            ...(signer !== undefined && {
              signing: { signer, sessionKey: auth.sessionKey },
            }),
            ...(current.exchangeFile.signing?.partnerFingerprint !==
              undefined && {
              partnerFingerprint:
                current.exchangeFile.signing.partnerFingerprint,
            }),
            ...(runRegistrar !== undefined && {
              relayRegistration: {
                registrar: runRegistrar,
                preRotationSecret: current.sharedSecret,
              },
            }),
          };
          return carried;
        } catch (error) {
          // The handshake failed after the channel opened but before the data
          // exchange: tear down so a failed run never leaks a registered peer or
          // an open channel. Started, not awaited: awaiting the drain here would
          // hold the single-writer lock over this record for a duration the
          // partner picks (see {@link teardown}), so the failure below is what
          // the run reports; the drain still runs to completion on its own.
          void teardown(runConnection, mc);
          void raiseHostKeyRefusedAtClose(runConnection, error, emitRunNotice);
          throw error;
        }
      },
      // Run the PSI exchange, whose terms exchange makes the durable rotation
      // write, file the disclosure on either exit, build the outputs, and tear
      // down regardless of outcome. A rotated relay key is registered on either
      // exit too, once stored, while the run still holds the lock and the
      // pre-rotation secret.
      dataExchange: async (
        carried,
        persistNextSecret,
        partnerMayHoldNextSecret,
        partnerStored,
      ) => {
        const termsTakenOnRef: { current: boolean } = { current: false };
        const expected: ManagedRunRecordExpectation = {
          id: record.id,
          linkageTerms: carried.linkageTerms,
        };
        // A heal is stated once both sides saved the next secret: on the
        // responder at its own save, on the initiator once the partner's
        // frame shows it saved, whether or not the previous secret is then
        // removed.
        const healNote = managedHealNote(carried.secretUsed, carried.overSftp);
        const stateHeal = (): void => {
          if (healNote !== undefined) emitRunNotice(healNote);
        };
        const previousSecretKept = { current: false };
        const rotation = releasableTermsRotation({
          inputs: takeNextSecretInputs(carried),
          store: async (nextSecret) => {
            carried.storedRotation = await persistNextSecret(
              nextSecret,
              carried.secretUsed,
            );
            if (carried.exchangeRole === "responder") stateHeal();
          },
          partnerMayHoldNextSecret,
          ...(carried.exchangeRole === "initiator" && {
            partnerStored: async () => {
              try {
                await partnerStored();
              } catch (error) {
                // A removed exchange's secrets were erased with its record.
                if (!(error instanceof ManagedExchangeNotStoredError)) {
                  previousSecretKept.current = true;
                  log.warn(
                    `managed exchange ${record.id}: the previous shared secret ` +
                      `was not removed (${sanitizeErrorForDisplay(error)})`,
                  );
                }
              }
              stateHeal();
            },
          }),
        });
        let exchangeCompleted = false;
        // What the run ended on, unless it completed.
        let runFailure: unknown;
        // The instant of the entry this run leaves before it sends, until the
        // run's own record or outcome settles it.
        let mayHaveSentAt: string | undefined;
        // The columns this run took from the partner, told once the run has
        // ended and it is known whether they came. Told past the run's cancel
        // too, since the stored list stands.
        let takenColumns: ReadonlyArray<string> | undefined;
        const tellTakenColumns = (outcome: PartnerColumnsOutcome): void => {
          if (takenColumns === undefined) return;
          const notice = payloadReceiveTakenRunNotice(takenColumns, outcome);
          takenColumns = undefined;
          (onNotice ?? onWarning)?.(notice);
        };
        const takeMayHaveSentAt = (): string | undefined => {
          const at = mayHaveSentAt;
          mayHaveSentAt = undefined;
          return at;
        };
        try {
          const result = await runExchange(
            carried.mc,
            carried.exchangeRole,
            carried.prepared,
            {
              psiLibrary: carried.psiLibrary,
              psiEngineFactory: browserPsiEngineFactory(),
              rotation,
              breakRoleTieOnIdentity: breaksRoleTieOnIdentity(
                carried.runConnection.channel ?? "webrtc",
              ),
              // The SFTP server key this party checked, advertised only inside
              // the authenticated terms exchange and reconciled against the
              // partner's view.
              ...(carried.runConnection.observedHostKey !== undefined && {
                observedHostKey: carried.runConnection.observedHostKey,
                onHostKeyDivergence: emitRunNotice,
                onPartnerHostKeyMalformed: () =>
                  log.debug("the partner advertised a malformed SFTP host key"),
              }),
              // A signing run checks the partner's certificate against the
              // stored pin, or on a first contact stores the one it adopts
              // before going on, and tells it past the run's cancel, since
              // the write has been made. A failed write stops the run.
              ...(carried.signing !== undefined && {
                ...carried.signing,
                ...(carried.partnerFingerprint !== undefined && {
                  partnerFingerprint: carried.partnerFingerprint,
                }),
                onPartnerCertificatePinned: async (
                  fingerprint: string,
                  selfSignature: PinnedCertificateSelfSignature,
                ) => {
                  await persistManagedRunPartnerSigningPin(
                    record.id,
                    fingerprint,
                  );
                  (onNotice ?? onWarning)?.(
                    partnerCertificatePinnedRunNotice(fingerprint),
                  );
                  if (selfSignature === "ml-dsa-87-not-checked")
                    onWarning?.(
                      PARTNER_CERTIFICATE_ML_DSA_87_NOT_CHECKED_RUN_NOTICE,
                    );
                },
                onPartnerMlDsa87NotChecked: () =>
                  emitRunNotice(PARTNER_ML_DSA_87_NOT_CHECKED_RUN_NOTICE),
              }),
              ...termsDifferenceSlot(emitRunInformation),
              // What the agreed terms resolved to, reported here as for every
              // other seat: a re-run is where an unnoticed widening of the match
              // matters most, since the terms are a standing record. The
              // resolved pair goes to the status slot, on every run; the
              // deduplicating cardinality and the pair-table projection are
              // notices and take this wiring's notice slot, where the shape
              // raises them. The library composes each and raises none -- a
              // front end's discretion (docs/spec/DEDUPLICATING_MATCHES.md,
              // "The both-sided expansion has no ceiling of its own").
              onProtocolConfirmed: (_partnerTerms, _resolvedRole, runShape) => {
                const { localDeduplicate, partnerDeduplicate, cardinality } =
                  runShape;
                if (!signal.aborted)
                  onResolvedMatching?.({
                    localDeduplicate,
                    partnerDeduplicate,
                    cardinality,
                  });
                const projection = projectPairTable(runShape);
                if (projection !== undefined && !signal.aborted)
                  onPairTableFactors?.({
                    local: projection.localDeclaredRecordCount,
                    partner: projection.partnerRecordCount,
                  });
                const { cardinalityNotice, pairTableAdvisory } =
                  describeResolvedRunShape(runShape);
                for (const notice of [cardinalityNotice, pairTableAdvisory])
                  if (notice !== undefined) emitRunNotice(notice);
              },
              // Record the receive list this run fills from the partner's
              // declared send set into the stored terms before any key or
              // payload moves, and keep which columns were taken for the
              // notice at the run's end; a failed write stops the run.
              // Terms the operator wrote during the run are kept, and the run
              // goes on without the notice.
              onPayloadReceiveFilled: async (columns) => {
                const written = await persistManagedRunPayloadReceiveFill(
                  expected,
                  columns,
                );
                if (written === undefined) return;
                expected.linkageTerms = written.exchangeFile.linkageTerms;
                takenColumns = columns;
              },
              // The partner's changed terms, met before any key or payload
              // moves: taken on or refused here, never left to the generic
              // mismatch refusal.
              onTermsChange: managedTermsChangeHandler(
                expected,
                decideTermsChange,
                () => {
                  termsTakenOnRef.current = true;
                },
                undefined,
                () => termsInput,
                signal,
              ),
              beforePayloadSend: async () => {
                mayHaveSentAt = new Date().toISOString();
                await noteRunMayHaveSent(record.id, mayHaveSentAt);
              },
            },
          );
          exchangeCompleted = true;
          liveAbortMarker = undefined;
          onExchangeEnded?.();
          tellTakenColumns("finished");
          // The disclosure has happened, so its record is appended BEFORE the
          // outputs are built and reported: nobody takes an unattended run's
          // completion download, an attended run's tab can close on it, and a
          // local step throwing past this point must not cost a completed run
          // its entry. Awaited, unlike the teardown below: a local write of
          // bounded duration, not a wait the partner's peer picks.
          await appendDisclosure(
            record.id,
            result,
            takeMayHaveSentAt(),
            onWarning,
            onDisclosureRecord,
          );
          if (previousSecretKept.current)
            emitRunNotice(PREVIOUS_SECRET_KEPT_RUN_NOTICE);
          // Terms agreed on with the partner leave nothing a kept proposal could
          // still take on. Best-effort: a proposal left behind is one the
          // operator can still decline.
          await declineManagedTermsProposal(record.id).catch(() => undefined);
          const receipt =
            result.signedReceipt === undefined
              ? undefined
              : await signedRunReceipt(
                  result.signedReceipt,
                  carried.exchangeRole,
                );
          const outputs: RunOutputs = {
            ...buildRunOutputs(
              result,
              carried.prepared,
              urls,
              carried.csvDelimiter,
              receipt,
            ),
            keyExchangeSuite: carried.kexSuite,
          };
          builtOutputs = true;
          if (!signal.aborted) {
            const { information, warnings } = await saveManagedRunColumns({
              id: record.id,
              read: carried.preparedFrom,
              prepared: carried.prepared,
              matchedRecords: matchedRecordsOf(outputs)?.count,
            });
            information.forEach(emitRunInformation);
            warnings.forEach(emitRunNotice);
            for (const note of [...information, ...warnings])
              onColumnsNote?.(note);
          }
          return outputs;
        } catch (error) {
          runFailure = error;
          if (!exchangeCompleted) onExchangeEnded?.();
          tellTakenColumns("declared");
          // A cancel told the partner in cutRunOnCancel, and the partner's own
          // abort is not echoed.
          if (
            liveAbortMarker !== undefined &&
            causeChainSome(error, (link) => link instanceof PeerAbortError)
          )
            liveAbortMarker = undefined;
          if (!signal.aborted) await tellPartnerRunEnded();
          await fileTerminatedDisclosure(
            record.id,
            error,
            takeMayHaveSentAt(),
            onWarning,
            onDisclosureRecord,
          );
          if (exchangeCompleted && isPartnerProtocolRefusal(error))
            throw new ManagedPartnerDataUnusableError({ cause: error });
          // The library refuses a change it cannot continue under even once the
          // stored exchange took it on; that run's account is the new terms.
          throw termsTakenOnRef.current &&
            error instanceof TermsChangeRefusedError
            ? new ManagedTermsChangeTakenOnError({ cause: error })
            : error;
        } finally {
          rotation.release();
          // Started, not awaited: the clean close inside it waits for the peer
          // to take the final frame, up to its ceiling. Awaiting it would
          // withhold this run's outputs -- and the success bookkeeping behind
          // them -- for a duration the partner picks, so the drain runs on its
          // own while the outputs go to the caller.
          void teardown(carried.runConnection, carried.mc);
          void raiseHostKeyRefusedAtClose(
            carried.runConnection,
            runFailure,
            emitRunNotice,
          );
          await registerRotatedKey(carried);
        }
      },
      matchedRecords: matchedRecordsOf,
    },
    {
      ...config.options,
      // The abort probe the failure bookkeeping classifies "cancelled" on: an
      // operator-torn-down run is recorded as cancelled, not a transport fault.
      aborted: () => signal.aborted,
      stop,
    },
  ).finally(() => {
    signal.removeEventListener("abort", cutRunOnCancel);
  });

  /** Tell the operator, before any contact, of each earlier run whose note
   * that it may have sent still stands, until a run that completed or failed is
   * recorded after it; the exchange's page shows it until the operator removes
   * it. A missed window does not count, since it can be stamped with no run
   * made. This run holds the lock, so none of them is still going in this
   * browser. */
  async function reportRunsThatMayHaveSent(
    current: RunnableManagedExchangeRecord,
  ): Promise<void> {
    const noted = await readUnfiledDisclosures(current.id);
    if (noted.kind !== "unfiled") return;
    const { lastRun } = current;
    const lastRunAt =
      lastRun?.outcome === "succeeded" || lastRun?.outcome === "failed"
        ? Date.parse(lastRun.at)
        : Number.NaN;
    for (const { at, mayHaveSent } of noted.disclosures)
      if (mayHaveSent === true && !(Date.parse(at) <= lastRunAt))
        emitRunNotice(runMayHaveSentNotice(at));
  }

  /** A webrtc run's steps before it dials, returning the secret it also looks
   * for the partner under. A registration the registrar did not confirm is
   * retried after every local refusal, the missing provider TURN token
   * included, and before any contact with the partner, so a relay holding a
   * key this run cannot mint under stops the run while the shared secret is
   * still unchanged. */
  async function prepareWebRtcRun(
    current: RunnableManagedExchangeRecord,
  ): Promise<string | undefined> {
    await assertManagedProviderTurnTokenSaved(current);
    runRegistrar = managedRelayRegistrarForRun(current);
    if (runRegistrar !== undefined)
      await retryPendingManagedRelayRegistration(current, runRegistrar, {
        signal,
      });
    const previousSharedSecret = managedRendezvousPreviousSecret(
      current,
      Date.now(),
    );
    if (previousSharedSecret !== undefined)
      log.info(
        "the record holds the shared secret from before an earlier run, " +
          "so this run also looks for the partner under that secret",
      );
    return previousSharedSecret;
  }

  /** Open a webrtc run's connection: the side-dispatched rendezvous over the
   * run's relay plan, falling back to its WebSocket relays. */
  async function openWebRtcRun(
    current: RunnableManagedExchangeRecord,
    previousSharedSecret: string | undefined,
  ): Promise<RunConnection> {
    const previousOption =
      previousSharedSecret !== undefined ? { previousSharedSecret } : {};
    const relayPlan = await managedRunRelayPlan(current, {
      signal,
      onRunNotice: emitRunNotice,
      ...(onDefaultRelayEnrollment !== undefined && {
        onDefaultRelayEnrollment,
      }),
      ...previousOption,
    });
    return openRunConnectionWithRelayFallback({
      role: current.side,
      sharedSecret: current.sharedSecret,
      ...previousOption,
      relays: relayPlan.websocketRelays,
      ...((previousSharedSecret !== undefined ||
        current.rotationInFlightSince !== undefined) && {
        afterCutRotation: true,
      }),
      signal,
      ...(peerWaitTimeoutMs !== undefined && {
        pairingTimeoutMs: peerWaitTimeoutMs,
      }),
      onCloseOutcome: emitCloseWarning,
      onExchangePath: emitRunInformation,
      openWebRtc: async ({ signal: webRtcSignal, onPathFailed }) => {
        let heldSince: number | undefined;
        const acquisition = await beginManagedRendezvous(current, {
          relayPlan,
          signal: webRtcSignal,
          onIdHeld: () => {
            heldSince = Date.now();
            emitRunNotice(HELD_ID_RUN_NOTICE);
          },
          onIdFreed: () => withdrawRunNotice(HELD_ID_RUN_NOTICE),
          onPathFailed,
          onPartnerReached: emitPartnerReached,
          ...previousOption,
          ...(peerWaitTimeoutMs !== undefined ? { peerWaitTimeoutMs } : {}),
        });
        let peer: Peer;
        let conn: DataConnection;
        try {
          if (acquisition.side === "inviter") {
            peer = acquisition.peer;
            const heldMs = heldSince === undefined ? 0 : Date.now() - heldSince;
            conn = await waitForIncomingConnection(peer, {
              signal: webRtcSignal,
              onPathFailed,
              onPartnerReached: emitPartnerReached,
              ...(peerWaitTimeoutMs !== undefined
                ? { timeoutMs: Math.max(1, peerWaitTimeoutMs - heldMs) }
                : {}),
            });
          } else {
            peer = acquisition.peer;
            conn = acquisition.conn;
          }
        } catch (error) {
          acquisition.peer.destroy();
          throw error;
        }
        // A failed open hard-closes the raw channel and frees the broker
        // id before it rejects. The signal is what lets a cancel cut the
        // clean close's wait for the peer, on this teardown and on the
        // data exchange's: without it the wait stands until the peer
        // takes the final frame or the ceiling expires, a duration the
        // peer chooses.
        return openPeerRunConnection(peer, conn, {
          onCloseOutcome: emitCloseWarning,
          signal: webRtcSignal,
          dropBrokerOnFirstFrame: true,
          onPathFailed,
          partnerOpenedChannel: acquisition.side === "inviter",
        });
      },
    });
  }

  /** Register the rotated relay key a run owes its registrar; the run's
   * cancel ends the retries, never the attempt it meets. Never throws: a
   * failure is logged and raised as a notice, unescaped since each notice
   * sink escapes what it shows. A cancelled run drops the notice, so the
   * record's pending registration, which the next run retries, is what the
   * exchange's page states afterwards. */
  async function registerRotatedKey(
    carried: ManagedRerunCarried,
  ): Promise<void> {
    if (
      carried.relayRegistration === undefined ||
      carried.storedRotation === undefined
    )
      return;
    const result = await registerRotatedManagedRelayKey(
      {
        id: record.id,
        ...carried.relayRegistration,
        rotatedSecret: carried.storedRotation.sharedSecret,
        maxAgeDays: carried.storedRotation.tokenMaxAgeDays ?? null,
      },
      { cancel: signal },
    );
    if (result.kind === "failed") {
      log.error(
        "managed re-run:",
        sanitizeForDisplay(result.message, {
          maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
        }),
      );
      emitRunNotice(result.message);
    }
  }
}

/** How many records a completed run matched, as its outputs give it to this
 * party: the rows of its result table, or the count of a count-only run. */
export function matchedRecordsOf(
  outputs: RunOutputs,
): ManagedMatchedRecords | undefined {
  switch (outputs.kind) {
    case "matched":
      return outputs.matchedRecordCount === undefined
        ? undefined
        : { count: outputs.matchedRecordCount };
    case "counted":
      return {
        count: outputs.intersectionCount,
        ...(outputs.countReportedByPartner && { reportedByPartner: true }),
      };
    case "withheld":
      return undefined;
  }
}

/** Takes the record a run built, and whether the accounting of disclosures
 * took it ({@link ManagedRunDriverConfig.onDisclosureRecord}). */
type OnDisclosureRecord = (audit: BuiltExchangeRecord, filed: boolean) => void;

/** The notice a run raises when its disclosure could not be filed: the exchange
 * itself completed and its results stand, but this browser holds no record of what
 * it disclosed, and the remedy -- downloading the record offered beside the results
 * -- is available only while the completion surface is open. */
export const DISCLOSURE_NOT_FILED_WARNING =
  "This run's disclosure record could not be saved to this exchange's accounting of disclosures. Your results are complete. Download the record file below if you need to keep an account of this disclosure.";

/** The notice a completed run raises when the record of its disclosure could not
 * be built, so nothing reached the accounting to be saved. It offers no download,
 * unlike the failed filing above -- the build produced no record file to offer --
 * and says nothing of the results: it is raised before they are built, so a run
 * that then fails to build them raises it too. What is left to do is record the
 * disclosure outside this browser. */
export const DISCLOSURE_RECORD_UNBUILT_WARNING =
  "This run sent your columns, and no record of it could be built, so this exchange's accounting of disclosures has no entry for it. Note this run's time and partner if you keep an account of disclosures.";

/** The notice a run that stopped after sending raises when its disclosure could
 * not be filed. It names no file, since the driver keeps none: an attended run
 * shows where its record files are in place of the last sentence
 * (`stoppedRunNotFiledWarning`, `../../recurring/attendedFolderWriteModel.ts`). */
export const STOPPED_DISCLOSURE_NOT_FILED_WARNING = `${STOPPED_DISCLOSURE_NOT_FILED} Note this run's time and partner if you keep an account of disclosures.`;

/** The notice a run that stopped after sending raises when the record of that
 * disclosure could not be built, so nothing reached the accounting to be saved.
 * It names no download and no destination: the build produced nothing to offer
 * and nothing was written, and what is left to do is record the disclosure
 * outside this browser. */
export const STOPPED_DISCLOSURE_RECORD_UNBUILT_WARNING =
  "This run sent your columns and then stopped, and no record of it could be built, so this exchange's accounting of disclosures has no entry for it. Note this run's time and partner if you keep an account of disclosures.";

/**
 * Note that this run may have sent, just before it sends its payload, so a tab
 * closed before the run files its record leaves that for the next visit and the
 * next run (docs/spec/EXCHANGE_RECORD.md, "A run that is killed"). A note that
 * cannot be saved is logged, and the run goes on.
 */
async function noteRunMayHaveSent(id: string, at: string): Promise<void> {
  try {
    await noteMayHaveSentRun(id, at);
  } catch (error) {
    log.warn(
      `managed exchange ${id}: the note that this run is about to send data ` +
        `could not be saved (${sanitizeErrorForDisplay(error)}). The run goes ` +
        "on. If its tab is closed before it ends, nothing here says that data " +
        "may have gone out.",
    );
  }
}

/** Drop the entry {@link noteRunMayHaveSent} left, for a run that filed its
 * record or ended owing none. It is a write of its own, after the filing, so a
 * note that cannot be written never costs the run its record. A failure is
 * logged, so it does not replace the run's outcome. */
async function dropRunMayHaveSent(
  id: string,
  at: string | undefined,
): Promise<void> {
  if (at === undefined) return;
  try {
    await dropMayHaveSentRun(id, at);
  } catch (error) {
    log.warn(
      `managed exchange ${id}: the note that this run was about to send data ` +
        `could not be removed (${sanitizeErrorForDisplay(error)}). If it was ` +
        "saved, the exchange's page goes on showing this run as one that may " +
        "have sent data.",
    );
  }
}

/**
 * Note the disclosure this run made and could not file, so the exchange's own
 * page reports the shortfall at the next visit. The notices above reach whoever
 * is present; an unattended run has nobody, and this is what it leaves instead
 * ({@link ../unfiledDisclosureStore.ts}).
 *
 * The record is passed where the run built one, so the next visit can file the
 * entry it retains; a run that built none is noted by its instant alone, which
 * no later filing recovers. Awaited, like the append it stands in for: a local
 * write of bounded duration, and the run must not report its outputs before the
 * shortfall is durable.
 *
 * It replaces the entry the run left at `mayHaveSentAt` before it sent, which
 * stands where this one could not be stored.
 *
 * Never throws, so it cannot cost the run an outcome the disclosure has already
 * made moot. Where the fact reached neither the store nor the fallback flag, the
 * diagnostic log is the only place left to state it.
 */
async function noteUnfiledDisclosure(
  id: string,
  record: ExchangeRecord | undefined,
  mayHaveSentAt: string | undefined,
): Promise<void> {
  const noted = await noteUnfiledDisclosureRun(
    id,
    record,
    new Date().toISOString(),
    mayHaveSentAt,
  );
  if (noted === "nowhere")
    log.error(
      "managed re-run: this browser stored nothing standing for a disclosure that could not be filed",
    );
}

/**
 * Append this run's self-attested exchange record to the exchange's accounting
 * of disclosures. Best-effort by design: the exchange has already happened, so a
 * failed append can neither undo it nor make the run a failure -- it raises the
 * notice instead, and notes the shortfall for the next visit
 * ({@link noteUnfiledDisclosure}). An exchange removed while it ran keeps no
 * accounting to be short an entry, so its record goes to the caller as not
 * filed, with no notice and no note.
 *
 * A result with no audit appends nothing and raises
 * {@link DISCLOSURE_RECORD_UNBUILT_WARNING} instead: the exchange disclosed,
 * the library could not build the record for it, and the accounting stays short
 * an entry with the library's own warning going to the operator log, which an
 * unattended run discards. The notice is raised here rather than from the
 * completion surface, which a run whose outputs also fail to build never
 * reaches. The shortfall is noted for that run too, holding no record, since
 * the accounting is short an entry either way.
 */
async function appendDisclosure(
  id: string,
  result: Pick<ExchangeResult, "audit" | "recordOwedButUnbuilt">,
  mayHaveSentAt: string | undefined,
  onWarning: ((message: string) => void) | undefined,
  onDisclosureRecord: OnDisclosureRecord | undefined,
): Promise<void> {
  const { audit } = result;
  if (audit === undefined) {
    if (result.recordOwedButUnbuilt) {
      onWarning?.(DISCLOSURE_RECORD_UNBUILT_WARNING);
      await noteUnfiledDisclosure(id, undefined, mayHaveSentAt);
    } else await dropRunMayHaveSent(id, mayHaveSentAt);
    return;
  }
  try {
    const stored = await appendDisclosureRecordToStore(id, audit.record);
    if (stored === "removed") {
      onDisclosureRecord?.(audit, false);
      return;
    }
  } catch (error) {
    log.error("managed re-run: filing the disclosure record failed:", error);
    onWarning?.(DISCLOSURE_NOT_FILED_WARNING);
    onDisclosureRecord?.(audit, false);
    await noteUnfiledDisclosure(id, audit.record, mayHaveSentAt);
    return;
  }
  onDisclosureRecord?.(audit, true);
  await dropRunMayHaveSent(id, mayHaveSentAt);
}

/**
 * File the disclosure a run that FAILED had already made. The record-owed region
 * opens at this party's payload send, so the library hands the run's
 * self-attested record back on the failure rather than discarding it, and the
 * entry lands in the accounting on the same terms a completed run's does -- an
 * operator cancelling a run, or a transport drop cutting one, does not undo the
 * payload frames the transport already holds (docs/spec/EXCHANGE_RECORD.md,
 * When a record is owed). The entry states which it is through the record's own
 * `outcome`.
 *
 * A failure that carries no record files nothing, which covers all three ways one
 * arrives: the run stopped before the region opened, so nothing was disclosed;
 * the library could not build the record for a disclosure that did occur; or
 * the exchange completed and a local step past it threw, whose record the
 * completed path has already filed. The library tells the middle case from the
 * other two, and that case raises {@link
 * STOPPED_DISCLOSURE_RECORD_UNBUILT_WARNING}: the accounting is short an entry
 * for a disclosure that happened, and the library's own warning at the failed
 * build goes to the operator log, which an unattended run discards. The other
 * two raise nothing, since neither leaves the accounting missing anything.
 *
 * Best-effort, as the completed path's append is: the run is failing, so a failed
 * append can neither undo the disclosure nor make the outcome worse, and the run
 * still reports its own failure. A failed append does raise
 * {@link STOPPED_DISCLOSURE_NOT_FILED_WARNING} beside that failure, since the
 * accounting is what an unattended run leaves behind and nobody would otherwise
 * learn it is missing a disclosure that happened. The loss also goes to the
 * diagnostic log, and to the note the next visit reads
 * ({@link noteUnfiledDisclosure}) -- on the unbuilt-record arm as well, where the
 * accounting is short an entry with no record to retain. An exchange removed
 * while it ran gets no note, and where the run built a record no notice either,
 * as on the completed path; the unbuilt-record notice is still raised.
 *
 * Both questions are asked of the failure's `cause` chain and both are guarded, so
 * a throwing accessor -- an error whose own chain raises while the library
 * walks it -- cannot replace the run's failure. That throw takes the log alone
 * and no notice: what it leaves unknown is whether a record was owed at all,
 * which either notice would assert; the entry the run left before it sent
 * stands, since it asserts neither.
 */
async function fileTerminatedDisclosure(
  id: string,
  error: unknown,
  mayHaveSentAt: string | undefined,
  onWarning: ((message: string) => void) | undefined,
  onDisclosureRecord: OnDisclosureRecord | undefined,
): Promise<void> {
  let audit: BuiltExchangeRecord | undefined;
  let owedButUnbuilt = false;
  try {
    audit = exchangeRecordFromFailure(error);
    if (audit === undefined)
      owedButUnbuilt = exchangeRecordOwedButUnbuilt(error);
  } catch (failure) {
    log.error(
      "managed re-run: reading a stopped run's disclosure record from its failure failed:",
      failure,
    );
    return;
  }
  if (audit === undefined) {
    if (owedButUnbuilt) {
      onWarning?.(STOPPED_DISCLOSURE_RECORD_UNBUILT_WARNING);
      await noteUnfiledDisclosure(id, undefined, mayHaveSentAt);
    } else await dropRunMayHaveSent(id, mayHaveSentAt);
    return;
  }
  try {
    const stored = await appendDisclosureRecordToStore(id, audit.record);
    if (stored === "removed") {
      onDisclosureRecord?.(audit, false);
      return;
    }
  } catch (failure) {
    log.error(
      "managed re-run: filing a stopped run's disclosure record failed:",
      failure,
    );
    onWarning?.(STOPPED_DISCLOSURE_NOT_FILED_WARNING);
    onDisclosureRecord?.(audit, false);
    await noteUnfiledDisclosure(id, audit.record, mayHaveSentAt);
    return;
  }
  onDisclosureRecord?.(audit, true);
  await dropRunMayHaveSent(id, mayHaveSentAt);
}

/** `carried`'s next-secret inputs, removed from it: the rotation the data
 * exchange builds from them is then their one holder, and it releases them
 * once its store has run or the exchange has ended. */
function takeNextSecretInputs(carried: ManagedRerunCarried): NextSecretInputs {
  const inputs = carried.nextSecretInputs;
  if (inputs === undefined)
    throw new InternalConsistencyError(
      "the next shared secret's inputs were taken twice in one run",
    );
  delete carried.nextSecretInputs;
  return inputs;
}

/**
 * Tear down the run's live resources: release the transport (on the PeerJS
 * path, free the broker id of a run that no frame reached), then drain and
 * close the message connection.
 * Never throws -- a teardown fault must not clobber a more accurate outcome --
 * which is what lets both the failed handshake and the data exchange start it
 * without awaiting it.
 *
 * The disconnect is issued FIRST: neither call site awaits this, so the run's
 * outcome resolves and the single-writer lock releases while the drain is still
 * parked on the close ceiling. Disconnecting first only bounds, not removes, the
 * resulting window: the broker frees the registration in its own socket-close
 * handler one round trip later, and a retry inside that window is refused as
 * taken (docs/spec/WEBRTC_TRANSPORT.md). `disconnect()` drops only the signaling
 * socket and leaves the data channel standing, so the close behind it still
 * waits for the peer to take the final frame (pinned in
 * test/browser/webrtcCloseDelivery.test.ts).
 *
 * Do NOT reach for `peer.destroy()` here: it routes through the abrupt
 * `RTCPeerConnection.close()`, which discards buffered outbound data and would
 * drop that frame.
 */
async function teardown(
  runConnection: RunConnection,
  mc: MessageConnection,
): Promise<void> {
  // A marker written on a fault or a cancel has already decided; otherwise
  // the close would wait out the marker's grace before ending the session.
  runConnection.abortMarker?.seal();
  try {
    runConnection.release();
  } catch (error) {
    log.error(
      "managed re-run teardown: releasing the transport failed:",
      error,
    );
  }
  try {
    await mc.close();
  } catch (error) {
    log.error("managed re-run teardown: closing the connection failed:", error);
  }
}
