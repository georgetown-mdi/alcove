/**
 * A partner terms change a managed run did not take on, kept as a local
 * sibling of the record until the operator applies or declines it
 * (docs/spec/MANAGED_EXCHANGE_RUNS.md, "A refused terms change").
 */

import { TermsChangeRefusedError } from "@alcove/exchange/protocolSetup";

import {
  applyManagedTermsDecision,
  managedTermsAcceptable,
  weighManagedTermsChange,
} from "./managedTermsDecision";
import {
  clearManagedExchangeTermsProposal,
  getManagedLocalState,
  recordManagedExchangeTermsProposal,
} from "./managedLocalState";
import {
  getManagedExchange,
  persistManagedRunTermsChange,
} from "./managedExchangeStore";
import { ManagedTermsProposalNotStoredError } from "./managedLocalStateShape";

import type {
  ManagedTermsDecision,
  ManagedTermsRunInput,
  ManagedTermsWeighed,
} from "./managedTermsDecision";
import type { ManagedExchangeRecord } from "./managedExchangeRecord";
import type { ManagedInputSource } from "./managedInputHandle";
import type { ManagedRunRecordExpectation } from "./managedExchangeStore";
import type { ManagedTermsChangeWrite } from "./managedRecordTerms";
import type { ManagedTermsProposal } from "./managedLocalStateShape";
import type { TermsChange } from "@alcove/exchange/protocolSetup";
import type { TermsDelta } from "@alcove/exchange/linkageTermsNegotiation";

/**
 * A run whose operator took on partner terms that it could not
 * continue under: the stored exchange holds them, and the library refused this
 * run, which was prepared under the terms they replace. Nothing about the
 * exchange failed; the next run holds the new terms.
 */
export class ManagedTermsChangeTakenOnError extends Error {
  constructor(options: { cause: unknown }) {
    super(
      "your partner's linkage terms were saved to this exchange; they differ " +
        "from the terms this run was prepared under, so it stopped before " +
        "any linkage key or payload was sent",
      options,
    );
    this.name = "ManagedTermsChangeTakenOnError";
  }
}

const answeredRefusals = new WeakSet<TermsChangeRefusedError>();

/** Whether `error` refuses an attended run's terms change whose question no
 * stop had answered: it stays a terms change where a stop follows. */
export function termsChangeAnswered(error: unknown): boolean {
  return (
    error instanceof TermsChangeRefusedError && answeredRefusals.has(error)
  );
}

/** The proposal a run refusing `change` at `at` keeps: the partner's terms and
 * how they differ, each part of the delta present where the library states it.
 */
export function managedTermsProposalFor(
  change: Pick<TermsChange, "delta" | "partnerTerms">,
  at: Date,
): ManagedTermsProposal {
  const {
    received,
    sent,
    partnerDeduplicate,
    partnerDeduplicateOn,
    otherTerms,
  } = change.delta;
  return {
    proposedAt: at.toISOString(),
    partnerTerms: change.partnerTerms,
    delta: {
      ...(received !== undefined
        ? { received: { added: received.added, removed: received.removed } }
        : {}),
      ...(sent !== undefined
        ? { sent: { added: sent.added, removed: sent.removed } }
        : {}),
      ...(partnerDeduplicate !== undefined
        ? {
            partnerDeduplicate: {
              expected: partnerDeduplicate.expected,
              presented: partnerDeduplicate.presented,
            },
          }
        : {}),
      ...(partnerDeduplicateOn ? { partnerDeduplicateOn } : {}),
      otherTerms,
    },
  };
}

/** A kept proposal's delta in the library's shape, for the display every front
 * end shares. */
export function managedTermsProposalDelta(
  proposal: ManagedTermsProposal,
): TermsDelta {
  const { partnerDeduplicateOn } = proposal.delta;
  return {
    received: proposal.delta.received,
    sent: proposal.delta.sent,
    partnerDeduplicate: proposal.delta.partnerDeduplicate,
    ...(partnerDeduplicateOn ? { partnerDeduplicateOn } : {}),
    otherTerms: proposal.delta.otherTerms,
  };
}

/** Keep `change`, which a run refused, for the next visit. */
async function keepManagedTermsProposal(
  id: string,
  change: TermsChange,
  at: Date,
): Promise<void> {
  await recordManagedExchangeTermsProposal(
    id,
    managedTermsProposalFor(change, at),
  );
}

/**
 * Apply the partner terms of the proposal stored for the exchange
 * (the `apply` scope of `applyManagedExchangeTermsChange`), and drop it in the
 * same transaction. `shownProposedAt` is the `proposedAt` of the proposal the
 * operator reviewed; the stored one is applied only where it is that proposal,
 * when it is read here and again at the write, and only as `decision` shows it,
 * over the input file read through `source` where it was decided over one
 * ({@link applyManagedTermsDecision}). Takes no lock: a run in flight runs the
 * terms it read when it took its lock, and the next run holds the applied ones.
 *
 * The proposal is kept beside the secret the record held when it was read, so
 * the write compares the stored secret with that one: a run's rotation or a
 * re-invite landing between the read and the write drops the proposal with the
 * secret it replaces, and the apply refuses rather than reviving it.
 *
 * @throws {ManagedTermsProposalNotStoredError} where no proposal, or another
 *   one, is stored; nothing is written.
 * @throws {ManagedExchangeSecretChangedError} where the stored secret changed
 *   since the proposal was read; nothing is written.
 * @throws {ManagedTermsDecisionRefusedError} where the input file does not supply
 *   the terms, or changed; nothing is written.
 * @throws {ManagedExchangeTermsNotShownError} where the stored exchange
 *   changed since the decision; nothing is written.
 * @throws {UsageError} where the stored terms cannot take the partner's.
 * @throws {ZodError} if the resulting record is invalid; nothing is written.
 */
export async function applyManagedTermsProposal(
  id: string,
  shownProposedAt: string,
  decision: ManagedTermsDecision,
  source?: ManagedInputSource,
): Promise<ManagedExchangeRecord> {
  const secretRead = (await getManagedExchange(id))?.sharedSecret;
  const stored = (await getManagedLocalState(id))?.termsProposal;
  if (secretRead === undefined || stored?.proposedAt !== shownProposedAt)
    throw new ManagedTermsProposalNotStoredError();
  return applyManagedTermsDecision(
    id,
    {
      ...decision,
      write: {
        scope: "apply",
        partnerTerms: stored.partnerTerms,
        header: decision.write.header,
        choices: decision.write.choices,
      },
    },
    source,
    secretRead,
    shownProposedAt,
  );
}

/**
 * Decline a kept proposal: drop it and leave the stored exchange as it is.
 * `shownProposedAt` is the `proposedAt` of the one the operator reviewed; omit
 * it where a run settled the terms, which answers whichever is stored.
 *
 * @throws {ManagedTermsProposalNotStoredError} where another one is stored,
 *   which is kept.
 */
export async function declineManagedTermsProposal(
  id: string,
  shownProposedAt?: string,
): Promise<void> {
  await clearManagedExchangeTermsProposal(id, shownProposedAt);
}

/** Why a run did not take on its partner's terms: the operator
 * declined at the prompt. */
export const TERMS_CHANGE_DECLINED_REASON =
  "you declined your partner's linkage terms, so the run stopped " +
  "before any linkage key or payload was sent and this exchange was not changed";

/** Why a run did not take on its partner's terms: a scheduled run had
 * nobody to ask. */
export const TERMS_CHANGE_UNATTENDED_REASON =
  "your partner's linkage terms and yours differ and a scheduled run cannot " +
  "ask you about them, so it stopped before any linkage key or payload was " +
  "sent; open this exchange to review theirs";

/** Why a run did not take on its partner's terms: this exchange could not run
 * under them over the input file. */
export const TERMS_CHANGE_NOT_SUPPLIED_REASON =
  "this exchange cannot use your partner's linkage terms with your input " +
  "file, so the run stopped before any linkage key or payload was sent; open " +
  "this exchange to see what theirs need";

/** Why a run did not take on its partner's terms: the stored exchange changed
 * after its operator was asked, so what they accepted was not saved. */
export const TERMS_CHANGE_NOT_SAVED_REASON =
  "this exchange changed after you were asked about your partner's linkage " +
  "terms, so theirs were not saved and the run stopped before any linkage key " +
  "or payload was sent; open this exchange to review theirs";

/** What a refusal adds when the change could not be kept for the
 * next visit. */
export const TERMS_CHANGE_NOT_KEPT_REASON =
  "their terms could not be kept for your next visit";

/**
 * The write an accepted `change` makes to the stored exchange: the `run`
 * scope where the run continues under the change, the `apply` scope where it
 * cannot.
 */
export function managedTermsChangeWrite(
  change: Pick<TermsChange, "adoptedTerms" | "continuable" | "partnerTerms">,
): ManagedTermsChangeWrite {
  return change.continuable
    ? {
        scope: "run",
        adoptedTerms: change.adoptedTerms,
        partnerTerms: change.partnerTerms,
      }
    : { scope: "apply", partnerTerms: change.partnerTerms };
}

/** Asks the operator of an attended run about a partner's changed terms.
 * `weighed` is given where the run stops for the change: whether to take the
 * terms on where it may be accepted ({@link managedTermsAcceptable}), and
 * otherwise only why the run stops. `kept` is whether the change is already
 * stored for the exchange's page, which only one that may not be accepted is.
 * `input` is what the run read, which the change is described against. */
export type ManagedTermsChangeAsk = (
  change: TermsChange,
  weighed: ManagedTermsWeighed | undefined,
  kept: boolean,
  input: ManagedTermsRunInput | undefined,
) => Promise<boolean>;

/**
 * The `onTermsChange` a managed run hands the library. Attended, it asks
 * `decideTermsChange`: a yes records the partner's terms into the stored
 * exchange before the run continues under them -- as the command line's
 * attended run writes its configuration, or, where the change is one the run
 * cannot continue under, as the `apply` scope writes it, after which the
 * library refuses and the next run holds the new terms. A no refuses and writes
 * nothing. Unattended, it keeps the change for the next visit and refuses, the
 * refusal stating a keep that failed rather than being replaced by it. Each
 * refusal is a `TermsChangeRefusedError` holding the delta. `onTakenOn` is told
 * once the stored exchange holds the partner's terms.
 *
 * `stop` is the run's stop signal, read as each question is answered. Where no
 * stop was asked by then, {@link termsChangeAnswered} holds for the refusal,
 * which is recorded as a terms change whatever follows. One whose question a
 * stop withdrew is recorded as cancelled. An unattended one is recorded as a
 * terms change, or as cancelled where the run was stopped
 * ({@link ./managedRun.ts}).
 *
 * Attended, a change this run stops for is weighed over `inputOf`, the run's
 * own input. One that may not be accepted is kept for the exchange's page
 * before the question, so a closed tab loses nothing, and refused, whatever the
 * answer. Otherwise the take-on writes this party's cleaning over the same
 * header.
 *
 * The take-on compares the stored terms with `expected`
 * ({@link ManagedRunRecordExpectation}): a terms write the operator made
 * during the run is kept, the take-on then writes nothing and the run goes
 * on, and a take-on that lands moves `expected` to the terms it stored. One the
 * run stops for is also written only as it was weighed, and where it is not
 * written it is kept and refused as a blocked one is.
 */
export function managedTermsChangeHandler(
  expected: ManagedRunRecordExpectation,
  decideTermsChange: ManagedTermsChangeAsk | undefined,
  onTakenOn: () => void = () => undefined,
  now: () => Date = () => new Date(),
  inputOf: () => ManagedTermsRunInput | undefined = () => undefined,
  stop?: AbortSignal,
): (change: TermsChange) => Promise<void> {
  const { id } = expected;
  /** Keep `change`; what the store refused it with, where it did. */
  const keep = (change: TermsChange): Promise<unknown> =>
    keepManagedTermsProposal(id, change, now()).then(
      () => undefined,
      (error: unknown) => error,
    );
  /** Call as soon as a question is answered: a stop asked by then is what
   * answered it. */
  const answeredBeforeStop = (): boolean => stop?.aborted !== true;
  const refusal = (
    { delta }: TermsChange,
    reason: string,
    keepFailure: unknown,
    answered: boolean,
  ): TermsChangeRefusedError => {
    const refused = new TermsChangeRefusedError(
      keepFailure === undefined
        ? reason
        : `${reason}; ${TERMS_CHANGE_NOT_KEPT_REASON}: ` +
            (keepFailure instanceof Error
              ? keepFailure.message
              : String(keepFailure)),
      delta,
    );
    if (answered) answeredRefusals.add(refused);
    return refused;
  };
  return async (change) => {
    const input = decideTermsChange === undefined ? undefined : inputOf();
    let write = managedTermsChangeWrite(change);
    let weighed: ManagedTermsWeighed | undefined;
    if (write.scope !== "run" && decideTermsChange !== undefined) {
      weighed =
        input === undefined
          ? { error: new Error("the run's input was not read") }
          : weighManagedTermsChange(
              input.record,
              { ...write, atRun: true },
              input.header,
            );
      if (weighed.decision !== undefined) write = weighed.decision.write;
    }
    const blocked = weighed !== undefined && !managedTermsAcceptable(weighed);
    if (decideTermsChange === undefined || blocked) {
      const reason = blocked
        ? TERMS_CHANGE_NOT_SUPPLIED_REASON
        : TERMS_CHANGE_UNATTENDED_REASON;
      const keepFailure = await keep(change);
      let answered = false;
      if (decideTermsChange !== undefined) {
        await decideTermsChange(
          change,
          weighed,
          keepFailure === undefined,
          input,
        );
        answered = answeredBeforeStop();
      }
      throw refusal(change, reason, keepFailure, answered);
    }
    const takeOn = await decideTermsChange(change, weighed, false, input);
    const answered = answeredBeforeStop();
    if (!takeOn)
      throw refusal(change, TERMS_CHANGE_DECLINED_REASON, undefined, answered);
    const written = await persistManagedRunTermsChange(
      expected,
      write,
      weighed?.decision?.exchangeFile,
    );
    if (written === undefined) {
      if (write.scope === "run") return;
      throw refusal(
        change,
        TERMS_CHANGE_NOT_SAVED_REASON,
        await keep(change),
        answered,
      );
    }
    expected.linkageTerms = written.exchangeFile.linkageTerms;
    onTakenOn();
    // A change an earlier run kept is answered by this one.
    // Best-effort: a proposal left behind is one the operator can decline.
    await declineManagedTermsProposal(id).catch(() => undefined);
  };
}
