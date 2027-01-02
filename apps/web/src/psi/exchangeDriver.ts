import { runExchangeLifecycle } from "./exchangeLifecycle";

import type {
  Acquire,
  ExchangeFailure,
  ExchangeOutputs,
  GenerateOutput,
  RunCompletion,
  StageDefinition,
} from "./exchangeLifecycle";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";
import type { PsiProgress } from "@alcove/psi/participant";
import type { ResolvedMatching } from "@alcove/linkage-terms/linkageTermsPolicy";
import type { RunConfiguration } from "@alcove/console-job-api/runConfiguration";
import type { ShownStepProgress } from "@alcove/exchange/stepTimeLeft";
import type { SigningKeyHandle } from "@alcove/signing/signingIdentity";

/** What a driver hands over beside a run's outputs: the in-browser driver the
 * whole {@link RunCompletion}, the server-job driver when the run finished,
 * where the console said. */
export type DriverCompletion = Partial<RunCompletion> & { finishedAt?: Date };

/** The typed lifecycle events a driver emits over a single run, plus the run's
 * {@link AbortSignal}. This is the whole surface a consumer sees: a driver runs
 * an exchange and reports progress, the result, or a categorized failure, and
 * the consumer cancels through the existing signal. Transport-blind by design
 * -- it names no peer connection, PSI library, or exchange result, only the
 * event vocabulary the lifecycle already speaks -- so a driver that POSTs a
 * server intent and maps a server event stream satisfies it exactly as the
 * in-browser WebRTC driver does.
 *
 * `TOutputs` is the owner-widened {@link ExchangeOutputs} the consumer receives
 * back in `onResult` (the console passes its `RunOutputs`), matching how the
 * lifecycle already threads the type through. */
export interface ExchangeDriverEvents<
  TOutputs extends ExchangeOutputs = ExchangeOutputs,
> {
  /** Cancellation stays on the existing per-run signal the consumer owns; a
   * driver observes it and tears down in any phase. There is no second cancel
   * path. */
  signal: AbortSignal;
  /** The full per-run stage tree, emitted once. */
  onStages: (stages: Array<StageDefinition>) => void;
  /** Activate a stage by id as the run advances through it. `at` is when the
   * run reached it, given by a driver that replays a run's past stages; without
   * it, the stage is reached as this is called. */
  onStage: (stageId: string, at?: Date) => void;
  /** The run succeeded: the owner-widened outputs and, from the in-browser
   * driver, the {@link RunCompletion} holding the next secret its terms
   * exchange derived. A console-conducted run passes no secret, since the
   * command line keeps it, and passes when the run finished, which a replay of
   * a finished run would otherwise lose. */
  onResult: (outputs: TOutputs, completion?: DriverCompletion) => void;
  /** The run failed, tagged with the category that decides the consumer's
   * recovery affordance, and holding the run's exchange record where the
   * in-browser driver has one to offer. The server-job driver sets no record:
   * the console holds that run's pair, and the seat asks for it. */
  onError: (failure: ExchangeFailure) => void;
  /** A non-fatal, operator-relevant notice raised mid-run: the server-job
   * driver forwards each relay `warning` event's message (e.g. the CLI's
   * cross-party host-key divergence notice), and the in-browser driver raises
   * the resolved-cardinality, pair-table, and clean-close notices
   * {@link runExchangeLifecycle} raises at the post-terms, pre-round boundary.
   * Optional -- a consumer with no warning surface omits it -- and never
   * terminal: the run still ends in exactly one `onResult`/`onError`, though a
   * teardown notice can arrive after it. */
  onWarning?: (message: string | MessageWithOperatorText) => void;
  /** A notice raised through {@link onWarning} or {@link onNotice} that no
   * longer describes the run, such as a wait it has come out of. Raised by the
   * in-browser driver alone. Optional. */
  onWarningWithdrawn?: (message: string) => void;
  /** A line about the run that asks nothing of the operator, passed here
   * instead of {@link onWarning}: from the server-job driver, a relayed CLI
   * line the CLI logs at information level (`isRelayedInformationSource`), and
   * from the in-browser driver, which path carries the exchange, that the
   * page is connecting again to an SFTP server, that a first signed run took
   * the partner's certificate, or that the two parties' terms have different
   * dates. Optional: a consumer that omits it gets the line through
   * `onWarning`, so it is never dropped. */
  onNotice?: (message: string | MessageWithOperatorText) => void;
  /** A notice whose words wait for the run's end, handed over as it arrives in
   * the words that are true however the run ends, for a consumer that may
   * lose the run before then. A run that ends hands the notice to
   * {@link onNotice}, and the consumer then drops this one. Raised by the
   * server-job driver alone. Optional. */
  onHeldNotice?: (message: string | MessageWithOperatorText) => void;
  /** What the two parties' agreed `deduplicate` values resolved to, reported
   * once by the in-browser driver at the post-terms, pre-round boundary
   * {@link runExchangeLifecycle} names it at, so the consumer states the pair on
   * the running screen rather than waiting for the result. Optional -- a
   * consumer that states it only at completion omits it -- and never terminal.
   * A console-conducted run takes the pair off its terminal result event
   * instead (`serverJobExchangeDriver`), the only relayed frame that holds
   * it. */
  onResolvedMatching?: (matching: ResolvedMatching) => void;
  /** Where each PSI crypto operation stands, reported by the in-browser driver
   * as one starts and again as it settles, so the consumer can show live
   * figures through the minutes an operation over a large set can run. Optional
   * on both sides -- a consumer with no progress line omits it, and a
   * console-conducted run reports {@link onOwnProgress} instead -- and never
   * terminal. */
  onPsiProgress?: (progress: PsiProgress) => void;
  /** What the CLI's live line states of this party's own step, or `undefined`
   * once the step ends. Reported by the console driver alone, from the CLI's
   * `ownProgress` event. Optional on both sides and never terminal. */
  onOwnProgress?: (shown: ShownStepProgress | undefined) => void;
  /** The run was stopped after it began to send, and is closing its connection
   * and writing its exchange record before it ends. Reported by the console
   * driver alone, from the CLI's `finishingRecord` event. Optional on both
   * sides and never terminal. */
  onFinishingRecord?: () => void;
  /** Which `alcove.yaml` the run uses, as the console states it of the job
   * this run created, before any of that job's events.
   * Reported for a console run alone. Optional, and never terminal. */
  onRunConfiguration?: (configuration: RunConfiguration) => void;
  /** The partner is online and no connection to it has opened yet. Reported by
   * the in-browser driver over WebRTC, and by the console driver from the CLI's
   * `partnerReached` event. Optional on both sides and never terminal. */
  onPartnerReached?: () => void;
  /** The partner's progress through its current crypto operation while this
   * party waits for it, an integer from 0 to 100, or `undefined` when the
   * figure no longer applies. Reported by the in-browser driver from the
   * library and by the console driver from the CLI's `partnerProgress` event.
   * Optional on both sides and never terminal. */
  onPartnerProgress?: (percent: number | undefined) => void;
  /** Whether this party is waiting on a partner that sends no progress, as
   * over SFTP. Reported by the in-browser driver alone. Optional on both sides
   * and never terminal. */
  onPartnerWait?: (waiting: boolean) => void;
}

/** A per-channel exchange driver: a `run` that conducts one exchange and
 * emits the typed lifecycle events, cancellable through the run's signal. The
 * consumer constructs a driver from its channel-specific inputs, then calls
 * `run` once per attempt (a retry constructs a fresh signal and calls `run`
 * again). Construction-time inputs are the driver's own concern and never appear
 * here, so a second driver -- one with no peer connection, built against this
 * same interface in a sibling module -- is a drop-in for the consumer. */
export interface ExchangeDriver<
  TOutputs extends ExchangeOutputs = ExchangeOutputs,
> {
  run: (events: ExchangeDriverEvents<TOutputs>) => Promise<void>;
}

/** The in-browser WebRTC pieces a {@link createBrowserExchangeDriver} binds at
 * construction: everything the underlying {@link runExchangeLifecycle} needs
 * that is NOT a run-time event or the run's signal. These are browser-driver
 * internals -- `acquire` draws in the peer and loads the PSI library,
 * `generateOutput` builds the local result files -- and are absent from
 * {@link ExchangeDriver} by design, so the contract holds for a driver that has
 * neither. */
interface BrowserExchangeDriverConfig<
  TOutputs extends ExchangeOutputs = ExchangeOutputs,
> {
  acquire: Acquire;
  /** The handshake role where it is fixed before the connection opens; a
   * driver whose connection's rendezvous assigns it omits this
   * ({@link runExchangeLifecycle}). */
  exchangeRole?: HandshakeRole;
  sharedSecret: string;
  expires?: string;
  /** This party's signing identity, on a run that signs a receipt. */
  signer?: SigningKeyHandle;
  /** The inviter's signing fingerprint the accepted invitation states, which
   * a signing run pins ({@link runExchangeLifecycle}). */
  partnerFingerprint?: string;
  generateOutput: GenerateOutput<TOutputs>;
}

/** Build the in-browser WebRTC {@link ExchangeDriver} by wrapping
 * {@link runExchangeLifecycle}: `run` forwards the run's signal and the
 * lifecycle events straight through alongside the construction-time WebRTC
 * pieces, so its behavior is identical to calling `runExchangeLifecycle`
 * directly. */
export function createBrowserExchangeDriver<
  TOutputs extends ExchangeOutputs = ExchangeOutputs,
>(config: BrowserExchangeDriverConfig<TOutputs>): ExchangeDriver<TOutputs> {
  const {
    acquire,
    exchangeRole,
    sharedSecret,
    expires,
    signer,
    partnerFingerprint,
    generateOutput,
  } = config;
  return {
    run: ({
      signal,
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
    }) =>
      runExchangeLifecycle<TOutputs>({
        acquire,
        exchangeRole,
        sharedSecret,
        expires,
        ...(signer !== undefined && { signer }),
        ...(partnerFingerprint !== undefined && { partnerFingerprint }),
        generateOutput,
        signal,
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
      }),
  };
}
