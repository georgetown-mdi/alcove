/**
 * Where a command-line `alcove.yaml` and `.alcove.key` land among the stored
 * records when no stored record holds their secret, decided without the store
 * (docs/spec/MANAGED_EXCHANGE_RECORD.md, "Importing the key file beside a
 * configuration"). The store makes the decision here inside its own
 * transaction, on the records it read there.
 *
 * A pair holds no record id, so after the secret the one thing naming its
 * stored record is the agreed terms and `side` ({@link findRecordsByTermsAndSide}).
 * Two exchanges can share both, so a record found that way is offered to the
 * operator and the pair lands in it only on their word.
 */

import {
  managedSftpRunTarget,
  runnableManagedExchange,
  sameSftpAccountRelayAndPins,
} from "./managedExchangeRecord";
import { findRecordsByTermsAndSide } from "./managedLiveCopyMatch";

import type {
  ManagedExchangeRecord,
  ManagedSftpRunTarget,
} from "./managedExchangeRecord";
import type { ManagedCopyOrder } from "./managedCopyOrder";
import type { ManagedSignInChange } from "./managedSignInChange";

/** What a stored record an import may land in holds: a configuration only, or
 * a secret of its own. */
export type ManagedStoredCopyState = "configuration-only" | "runs-here";

/** A stored record an import names for the operator to take the import into,
 * with its label (empty when the operator named nothing) and what the import
 * does to the sign-in saved for it. */
export interface ManagedStoredCopy extends ManagedSignInChange {
  id: string;
  label: string;
  state: ManagedStoredCopyState;
  /** The SFTP connection the exchange held when the question was made, absent
   * where it does not run over SFTP here. */
  sftpTarget?: ManagedSftpRunTarget;
  /** Which copy is newer, where the two rotation histories decide it
   * ({@link ./managedCopyOrder.ts}); absent where they do not. */
  order?: ManagedCopyOrder;
}

/** The stored record the operator chose, as the question named it, with what
 * the question said of its saved sign-in. */
export type ManagedChosenCopy = Pick<ManagedStoredCopy, "id" | "sftpTarget"> &
  ManagedSignInChange;

/** The stored record an import replaces, and what the reconciliation that
 * chose it read there: the write refuses where the record holds another secret
 * or SFTP account, relay or server key, or where it does to the saved sign-in
 * what the question did not say. */
export interface ManagedReplaceTarget extends ManagedSignInChange {
  id: string;
  /** Absent where the record holds a configuration only. */
  sharedSecret?: string;
  /** Absent where the record does not run over SFTP here. */
  sftpTarget?: ManagedSftpRunTarget;
}

/** What a pair import asks of the reconciliation beyond the pair itself: the
 * operator's answer to a {@link ManagedStoredCopy} named to them. */
export interface ManagedPairImportOptions {
  /** The stored record the operator chose to take the pair into. */
  into?: ManagedChosenCopy;
  /** The stored records the operator chose to install the pair beside. */
  besideIds?: ReadonlyArray<string>;
}

/**
 * Where a pair lands, once no stored record holds its secret:
 *
 * - `"complete"` -- lay the pair over the configuration-only record the
 *   operator chose.
 * - `"replace"` -- replace the runnable record the operator chose, over what
 *   it holds here ({@link ManagedReplaceTarget}), a write the store makes under
 *   that record's run lock, outside this decision.
 * - `"stored-copy"` -- `copies` may be its exchange; nothing lands until the
 *   operator answers.
 * - `"chosen-copy-changed"` -- the record the operator chose can no longer
 *   take the pair ({@link chosenStoredCopy}).
 * - `"no-match"` -- the pair installs as a new record.
 */
export type ManagedPairTarget =
  | { kind: "complete"; into: ManagedExchangeRecord }
  | ({ kind: "replace" } & ManagedReplaceTarget)
  | { kind: "stored-copy"; copies: ReadonlyArray<ManagedStoredCopy> }
  | { kind: "chosen-copy-changed" }
  | { kind: "no-match" };

/** Which {@link ManagedStoredCopyState} `record` is in. */
function storedCopyState(
  record: ManagedExchangeRecord,
): ManagedStoredCopyState {
  return runnableManagedExchange(record) ? "runs-here" : "configuration-only";
}

/** `record` as an import's question names it. */
export function managedStoredCopy(
  record: ManagedExchangeRecord,
): ManagedStoredCopy {
  const sftpTarget = managedSftpRunTarget(record);
  return {
    id: record.id,
    label: record.label,
    state: storedCopyState(record),
    ...(sftpTarget !== undefined ? { sftpTarget } : {}),
  };
}

/** `record` as the import replacing it reads it, with what the question `said`
 * of its saved sign-in: nothing, where it is absent. */
export function managedReplaceTarget(
  record: ManagedExchangeRecord,
  said: ManagedSignInChange = {},
): ManagedReplaceTarget {
  const { id, sharedSecret } = record;
  const { signInRemoved, signInKeptForNewServerKey } = said;
  const sftpTarget = managedSftpRunTarget(record);
  return {
    id,
    ...(sharedSecret !== undefined ? { sharedSecret } : {}),
    ...(sftpTarget !== undefined ? { sftpTarget } : {}),
    ...(signInRemoved !== undefined ? { signInRemoved } : {}),
    ...(signInKeptForNewServerKey !== undefined
      ? { signInKeptForNewServerKey }
      : {}),
  };
}

/**
 * The one of `records` the operator chose for `imported`, or `undefined` where
 * the answer no longer holds: it is gone, has other agreed terms or another
 * side, or signs in to another SFTP account, through another relay or with
 * other pinned server keys than when the question was made.
 */
export function chosenStoredCopy(
  records: Iterable<ManagedExchangeRecord>,
  imported: ManagedExchangeRecord,
  into: ManagedChosenCopy,
): ManagedExchangeRecord | undefined {
  return findRecordsByTermsAndSide(records, imported).find(
    (record) =>
      record.id === into.id &&
      sameSftpAccountRelayAndPins(
        into.sftpTarget,
        managedSftpRunTarget(record),
      ),
  );
}

/**
 * Decide where `imported` lands among `records`, the stored records none of
 * which holds its secret, in store order. `options.into` lands the pair in the
 * record the operator chose, provided the answer still holds
 * ({@link chosenStoredCopy}), and without it every such record not in `options.besideIds` is named.
 */
export function decideCommandLinePairTarget(
  records: Iterable<ManagedExchangeRecord>,
  imported: ManagedExchangeRecord,
  options: ManagedPairImportOptions = {},
): ManagedPairTarget {
  if (options.into !== undefined) {
    const chosen = chosenStoredCopy(records, imported, options.into);
    if (chosen === undefined) return { kind: "chosen-copy-changed" };
    return runnableManagedExchange(chosen)
      ? { kind: "replace", ...managedReplaceTarget(chosen, options.into) }
      : { kind: "complete", into: chosen };
  }
  const copies = findRecordsByTermsAndSide(
    records,
    imported,
    options.besideIds,
  );
  if (copies.length === 0) return { kind: "no-match" };
  return {
    kind: "stored-copy",
    copies: copies.map(managedStoredCopy),
  };
}
