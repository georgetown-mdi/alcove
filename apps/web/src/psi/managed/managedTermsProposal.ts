/**
 * A partner terms change a managed run did not take on, kept as a local
 * sibling of the record until the operator applies or declines it
 * (docs/spec/MANAGED_EXCHANGE_RUNS.md, "A refused terms change").
 */

import { TermsChangeRefusedError } from "@alcove/exchange/protocolSetup";

import {
  applyManagedTermsDecision,
  managedTermsShortfall,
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

import type {
  ManagedTermsDecision,
  ManagedTermsShortfall,
} from "./managedTermsDecision";
import type { ManagedExchangeRecord } from "./managedExchangeRecord";
import type { ManagedInputHeader } from "./managedTermsColumns";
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

/**
 * The operator answered a terms proposal that is no longer the one stored for
 * the exchange: another tab or a scheduled run applied, declined, or replaced
 * it. Nothing is written.
 */
export class ManagedTermsProposalNotStoredError extends Error {
  constructor() {
    super("the terms shown are no longer the ones stored for this exchange");
    this.name = "ManagedTermsProposalNotStoredError";
  }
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

/** Keep `change`, which an unattended run refused, for the next visit. */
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
 * (the `apply` scope of `applyManagedExchangeTermsChange`), then drop it.
 * `shownProposedAt` is the `proposedAt` of the proposal the operator reviewed;
 * the stored one is read again and applied only where it is that proposal, and
 * only as `decision` shows it, over the input file read through `source` where
 * it was decided over one ({@link applyManagedTermsDecision}). Takes no lock: a
 * run in flight runs the terms it read when it took its lock, and the next run
 * holds the applied ones.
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
 * @throws {ManagedTermsDecisionRefusedError} where a key has no column, or the
 *   input file changed; nothing is written.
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
  const applied = await applyManagedTermsDecision(
    id,
    {
      ...decision,
      write: {
        scope: "apply",
        partnerTerms: stored.partnerTerms,
        columns: decision.write.columns,
      },
    },
    source,
    secretRead,
  );
  await clearManagedExchangeTermsProposal(id);
  return applied;
}

/** Decline a kept proposal: drop it and leave the stored exchange as it is. */
export async function declineManagedTermsProposal(id: string): Promise<void> {
  await clearManagedExchangeTermsProposal(id);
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
  "sent; open this exchange to apply or decline theirs";

/** Why a run did not take on its partner's terms: this exchange could not run
 * under them as it stands ({@link ManagedTermsShortfall}). */
export const TERMS_CHANGE_NOT_SUPPLIED_REASON =
  "this exchange cannot run under your partner's linkage terms as it stands, " +
  "so the run stopped before any linkage key or payload was sent; open this " +
  "exchange to see what theirs need";

/** What an unattended refusal adds when the change could not be kept for the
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

/** Asks the operator of an attended run about a partner's changed terms:
 * whether to take them on, or, with a `shortfall`, only why the run stops. */
export type ManagedTermsChangeAsk = (
  change: TermsChange,
  shortfall: ManagedTermsShortfall | undefined,
) => Promise<boolean>;

/** The record a run in progress reads, and its input file's header. */
export interface ManagedTermsRunInput {
  record: ManagedExchangeRecord;
  header: ManagedInputHeader;
}

/**
 * The `onTermsChange` a managed run hands the library. Attended, it asks
 * `decideTermsChange`: a yes records the partner's terms into the stored
 * exchange before the run continues under them -- as the command line's
 * attended run writes its configuration, or, where the change is one the run
 * cannot continue under, as the `apply` scope writes it, after which the
 * library refuses and the next run holds the new terms. A no refuses and writes
 * nothing. Unattended, it keeps the change for the next visit and refuses, the
 * refusal stating a keep that failed rather than being replaced by it. Each
 * refusal is a `TermsChangeRefusedError` holding the delta, so the run's
 * bookkeeping records it as a terms change. `onTakenOn` is told once the
 * stored exchange holds the partner's terms.
 *
 * Attended, a change this run stops for is weighed over `inputOf`, the run's
 * own input. Where the exchange cannot run under it, `decideTermsChange` is
 * told the reason, and the change is kept and refused whatever the answer: the
 * exchange's page is where a column is chosen for it. Where it can, the
 * take-on writes this party's columns and cleaning over the same header.
 *
 * The take-on compares the stored terms with `expected`
 * ({@link ManagedRunRecordExpectation}): a terms write the operator made
 * during the run is kept, the take-on then writes nothing and the run goes
 * on, and a take-on that lands moves `expected` to the terms it stored.
 */
export function managedTermsChangeHandler(
  expected: ManagedRunRecordExpectation,
  decideTermsChange: ManagedTermsChangeAsk | undefined,
  onTakenOn: () => void = () => undefined,
  now: () => Date = () => new Date(),
  inputOf: () => ManagedTermsRunInput | undefined = () => undefined,
): (change: TermsChange) => Promise<void> {
  const { id } = expected;
  return async (change) => {
    const input = decideTermsChange === undefined ? undefined : inputOf();
    let write = managedTermsChangeWrite(change);
    let shortfall: ManagedTermsShortfall | undefined;
    if (write.scope !== "run" && input !== undefined) {
      shortfall = managedTermsShortfall(input.record, write, input.header);
      write = { ...write, columns: { header: input.header, picks: [] } };
    }
    const accepted = await decideTermsChange?.(change, shortfall);
    if (accepted === undefined || shortfall !== undefined) {
      const reason =
        shortfall === undefined
          ? TERMS_CHANGE_UNATTENDED_REASON
          : TERMS_CHANGE_NOT_SUPPLIED_REASON;
      const keepFailure = await keepManagedTermsProposal(
        id,
        change,
        now(),
      ).then(
        () => undefined,
        (error: unknown) => error,
      );
      throw new TermsChangeRefusedError(
        keepFailure === undefined
          ? reason
          : `${reason}; ${TERMS_CHANGE_NOT_KEPT_REASON}: ` +
              (keepFailure instanceof Error
                ? keepFailure.message
                : String(keepFailure)),
        change.delta,
      );
    }
    if (!accepted)
      throw new TermsChangeRefusedError(
        TERMS_CHANGE_DECLINED_REASON,
        change.delta,
      );
    const written = await persistManagedRunTermsChange(expected, write);
    if (written === undefined) return;
    expected.linkageTerms = written.exchangeFile.linkageTerms;
    onTakenOn();
    // A change an earlier scheduled run kept is answered by this one.
    // Best-effort: a proposal left behind is one the operator can decline.
    await declineManagedTermsProposal(id).catch(() => undefined);
  };
}
