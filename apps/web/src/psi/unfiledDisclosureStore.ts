/**
 * The IndexedDB layer over the note a run leaves when its disclosure record
 * never reached the accounting of disclosures: the same disclosure store the
 * accounting sits in, under the note's own key ({@link unfiledDisclosureKey}).
 * The shape, the key, and the merge rule are the pure
 * {@link ./unfiledDisclosure.ts}'s; this module is only the platform half, so it
 * is exercised against real Chromium rather than in the Node unit project.
 *
 * Three operations, one per state the shortfall can be in: note it as the run
 * ends, read it at the next visit, and file the retained records once the store
 * takes them. Two more keep the entry a run notes just before it sends: note
 * that it may have sent, and drop that entry once the run has filed its record,
 * where it owes none, or once the operator has checked the run; a run that
 * notes that it could not file drops the entry in that same transaction. The
 * filing is the append the run would have made -- the accounting's own pure
 * append, idempotent on the record's binding nonce -- so a retry that reaches
 * the store twice cannot inflate the count of disclosures.
 *
 * Filing what the note retained writes the note and the accounting in ONE
 * transaction, so an entry cannot be dropped from the note without landing in
 * the accounting.
 *
 * Where the note cannot be written -- storage full, an open that does not
 * complete, or a stored note this build cannot read, which a write leaves exactly
 * as it sits -- the fact falls back to the localStorage flag
 * ({@link ./unfiledDisclosureFlag.ts}), which keeps the exchange id alone. That
 * is the limit of what is recoverable: a run named only by that flag has no
 * record left to file.
 *
 * A deleted managed exchange takes its note with it, in the same one-step delete
 * transaction (see {@link ./managed/managedExchangeStore.ts}), and a write here
 * that finds the exchange deleted stores nothing.
 */

import { FormatMigrationError } from "@alcove/document-schema/formatMigration";
import { getLogger } from "@alcove/untrusted-text/logger";
import { parseExchangeRecord } from "@alcove/records/exchangeRecord";

import {
  MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
  isManagedExchangeStored,
  runTransaction,
  writeWhileStored,
} from "./managed/managedExchangeStore";
import {
  accountingEntry,
  appendToStoredDisclosureAccounting,
  parseDisclosureAccounting,
} from "./disclosureAccounting";
import {
  clearUnfiledExchangeFlag,
  flagUnfiledExchange,
} from "./unfiledDisclosureFlag";
import {
  noteUnfiledDisclosure,
  parseStoredUnfiledDisclosures,
  storedNoteAheadOfThisBuild,
  unfiledDisclosureKey,
  unfiledDisclosuresAfterFiling,
  unfiledDisclosuresOf,
  withoutMayHaveSentRun,
} from "./unfiledDisclosure";

import type {
  ExchangeRecord,
  ReadExchangeRecord,
} from "@alcove/records/exchangeRecord";
import type {
  SiblingStoreTransaction,
  StoredExchangeWrite,
} from "./managed/managedExchangeStore";
import type {
  StoredUnfiledDisclosures,
  UnfiledDisclosure,
} from "./unfiledDisclosure";
import type { StoredDisclosureAccounting } from "./disclosureAccounting";

const log = getLogger("unfiledDisclosureStore");

/**
 * How reading one exchange's note turned out. The states are distinct because
 * what the operator is owed differs: a note that could not be OBTAINED is a
 * condition of the store and says nothing about what is at rest, while a value
 * obtained and refused says a run went unfiled and that this build cannot read
 * which one. Neither may render as "nothing is missing", which only `"none"`
 * states.
 */
export type UnfiledDisclosureRead =
  /** The stored value could not be obtained: the database did not open, or the
   * read transaction did not complete (see
   * {@link ./managed/managedExchangeStore.ts} for what makes an open fail).
   * Nothing is known about what is stored. */
  | { kind: "unavailable" }
  /** The store was read and holds no note for this exchange: every run that
   * disclosed filed its entry, or what was noted has been filed since. */
  | { kind: "none" }
  /** The noted runs, oldest first, at least one. A run holding a record can be
   * filed; one holding none cannot, and one marked `mayHaveSent` is not known
   * to have disclosed (see {@link unfiledDisclosuresOf}). */
  | { kind: "unfiled"; disclosures: ReadonlyArray<UnfiledDisclosure> }
  /** A stored value this build refuses: a run of this exchange was noted as
   * unfiled, and which run it was cannot be read. The bytes are left exactly as
   * they sit -- the note is the only thing standing for that disclosure.
   * `migrationFailure` is the refusal where a migration failed, its message
   * naming the versions and the cause, and is absent for damage. */
  | { kind: "unreadable"; migrationFailure?: FormatMigrationError }
  /** A stored note this build refuses whose version is later than this
   * build's: a run went unfiled, and the build that wrote the note names it.
   * This page is behind, and reloading is the recovery. */
  | { kind: "stale-page" };

/** Where a run that could not be filed was recorded, so a caller with no notice
 * sink still reports the outcome to the diagnostic log. */
export type UnfiledDisclosureNote =
  /** In the disclosure store, beside the accounting, with the run's record
   * retained where the run built one. */
  | "noted"
  /** In the localStorage flag alone: the note could not be written, so the
   * exchange is named and the run's record is gone. */
  | "flagged"
  /** Nowhere, and nothing is owed: the exchange was removed, and everything this
   * browser held for it went with it. */
  | "removed"
  /** Nowhere. Both refused, so nothing in this browser stands for the
   * disclosure. */
  | "nowhere";

/** What {@link writeStoredNote} hands the decision it wraps: the note's stored
 * value, beside the store both keys live in and the transaction's `readEach`. */
interface NoteTransaction extends SiblingStoreTransaction {
  raw: unknown;
}

/** Hand the note's stored value to `decide` where the exchange is still stored,
 * in one transaction ({@link writeWhileStored}), so a write `decide` issues from
 * the value it read joins that transaction and is requested through to OS
 * writeback before this resolves.
 *
 * @throws if the database does not open, if `decide` throws -- the
 *   transaction aborts and nothing is written -- or if the transaction does not
 *   complete. */
function writeStoredNote(
  id: string,
  decide: (context: NoteTransaction) => void,
): Promise<StoredExchangeWrite> {
  return writeWhileStored(
    id,
    MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
    ({ store, readEach }) =>
      readEach([store.get(unfiledDisclosureKey(id))], ([raw]) =>
        decide({ raw, store, readEach }),
      ),
  );
}

/** The note a write merges its entry into, or `undefined` where nothing is
 * stored.
 *
 * @throws where a value is stored that this build cannot read, which fails the
 *   write rather than replacing those bytes: they are the only thing standing for
 *   the runs they name, and the caller falls back to the flag instead. */
function noteToMergeInto(raw: unknown): StoredUnfiledDisclosures | undefined {
  if (raw === undefined) return undefined;
  try {
    return parseStoredUnfiledDisclosures(raw);
  } catch (error) {
    throw new Error(
      "a note this build cannot read is already stored for this exchange",
      { cause: error },
    );
  }
}

/** The entry the accounting would hold for the record, or `undefined` for one its
 * reader refuses. A refused record is retained nowhere: the append would refuse it too,
 * so retaining it would offer a retry that cannot land, and what is at rest stays
 * structurally what the reader admits. */
function retainable(record: ExchangeRecord | undefined): unknown {
  if (record === undefined) return undefined;
  try {
    return accountingEntry(record);
  } catch {
    return undefined;
  }
}

/**
 * Note that a run of this exchange disclosed and its record was not filed, so
 * the next visit reads the shortfall whether or not anybody was present for the
 * notice the run raised.
 *
 * The run's record is retained with the note where the run built one and the
 * reader admits it, which is what lets the next visit file the entry. A run that
 * built none leaves its instant alone: nothing can be appended for it later, and
 * the surface states that rather than offering a retry that would do nothing.
 *
 * A note already stored that this build cannot read fails the write, its stored
 * bytes untouched: they are the only thing standing for the runs they name, so
 * this run's fact takes the fallback rather than replacing them.
 *
 * `mayHaveSentAt` is the instant of the entry this run left before it sent
 * ({@link noteMayHaveSentRun}), which this entry replaces in the same
 * transaction; a write that fails leaves it standing.
 *
 * Total, and never throws: the run has already disclosed and is not made a
 * failure by a note that could not be written, so a note the store did not take
 * falls back to the localStorage flag and the return value says where the fact
 * landed. An exchange removed in the meantime leaves neither the note nor the
 * flag, except where the database does not say that it is gone: the flag then
 * stands, holding the exchange id alone.
 */
export async function noteUnfiledDisclosureRun(
  id: string,
  record: ExchangeRecord | undefined,
  at: string,
  mayHaveSentAt?: string,
): Promise<UnfiledDisclosureNote> {
  const retained = retainable(record);
  const entry = { at, ...(retained === undefined ? {} : { record: retained }) };
  try {
    const outcome = await writeStoredNote(id, ({ raw, store }) => {
      const stored = noteToMergeInto(raw);
      const others =
        stored === undefined || mayHaveSentAt === undefined
          ? stored
          : withoutMayHaveSentRun(stored, mayHaveSentAt);
      store.put(noteUnfiledDisclosure(others, entry), unfiledDisclosureKey(id));
    });
    return outcome === "removed" ? "removed" : "noted";
  } catch (error) {
    log.error("noting an unfiled disclosure in the store failed:", error);
    const flagged = await flagUnfiledExchange(id);
    // Asked after the flag is written: a removal that commits later clears the
    // flag itself, so the two leave none in either order.
    if (await exchangeRemoved(id)) {
      await clearUnfiledExchangeFlag(id);
      return "removed";
    }
    return flagged ? "flagged" : "nowhere";
  }
}

/** Whether the store answers that no exchange is stored under `id`. A store
 * that does not answer is no evidence of a removal, so it reads as `false`. */
async function exchangeRemoved(id: string): Promise<boolean> {
  try {
    return !(await isManagedExchangeStored(id));
  } catch {
    return false;
  }
}

/**
 * Note, just before a run of this exchange sends its payload, that it may have
 * sent at `at`: what a run whose tab closes before it files its record leaves
 * (docs/spec/EXCHANGE_RECORD.md, "A run that is killed"). Requested through to
 * OS writeback before this resolves, so the entry is at rest before the send.
 * Nothing is written for an exchange that has been removed.
 *
 * @throws if the database does not open, if a note this build cannot read is
 *   stored, or if the transaction does not complete. Nothing is written.
 */
export async function noteMayHaveSentRun(
  id: string,
  at: string,
): Promise<void> {
  await writeStoredNote(id, ({ raw, store }) => {
    store.put(
      noteUnfiledDisclosure(noteToMergeInto(raw), { at, mayHaveSent: true }),
      unfiledDisclosureKey(id),
    );
  });
}

/**
 * Drop the entry {@link noteMayHaveSentRun} left at `at`, for a run that filed
 * its record or ended owing none, or for the operator who has checked a run
 * that has ended. Where no such entry is stored, nothing is written.
 *
 * @throws as {@link noteMayHaveSentRun} does.
 */
export async function dropMayHaveSentRun(
  id: string,
  at: string,
): Promise<void> {
  await writeStoredNote(id, ({ raw, store }) => {
    const stored = noteToMergeInto(raw);
    if (stored === undefined) return;
    const left = withoutMayHaveSentRun(stored, at);
    if (left?.entries.length === stored.entries.length) return;
    if (left === undefined) store.delete(unfiledDisclosureKey(id));
    else store.put(left, unfiledDisclosureKey(id));
  });
}

/** The state a note's stored value is in ({@link UnfiledDisclosureRead}). */
function classifyStoredNote(raw: unknown): UnfiledDisclosureRead {
  if (raw === undefined) return { kind: "none" };
  let stored: StoredUnfiledDisclosures;
  try {
    stored = parseStoredUnfiledDisclosures(raw);
  } catch (error) {
    if (storedNoteAheadOfThisBuild(raw)) return { kind: "stale-page" };
    return error instanceof FormatMigrationError
      ? { kind: "unreadable", migrationFailure: error }
      : { kind: "unreadable" };
  }
  const disclosures = unfiledDisclosuresOf(stored);
  return disclosures.length === 0
    ? { kind: "none" }
    : { kind: "unfiled", disclosures };
}

/**
 * Read the runs this exchange noted as unfiled and classify the outcome.
 *
 * Total: every failure classifies rather than rejecting, so a caller renders an
 * outcome rather than catching one.
 */
export async function readUnfiledDisclosures(
  id: string,
): Promise<UnfiledDisclosureRead> {
  try {
    return await runTransaction<UnfiledDisclosureRead>(
      MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
      "readonly",
      ({ store }) => {
        const read: IDBRequest<unknown> = store(
          MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
        ).get(unfiledDisclosureKey(id));
        return () => classifyStoredNote(read.result);
      },
    );
  } catch {
    return { kind: "unavailable" };
  }
}

/**
 * File the records the note retained into this exchange's accounting of
 * disclosures, and drop from the note every run that landed there.
 *
 * One transaction over both keys: the accounting is read, appended to, and
 * written back beside the note's own write, so a run cannot be dropped from the
 * note without its entry being in the accounting. The append is the accounting's
 * own, idempotent on the record's binding nonce, so filing a run the accounting
 * already holds resolves without a second entry. Each record is filed as the
 * note retained it, and the accounting's earlier entries are written back as
 * stored, so no past exchange record is rewritten.
 *
 * A run whose record cannot be read -- none was retained, or the record format
 * has moved past it -- stays noted: there is nothing to append for it, and
 * dropping it would retract a true statement that the accounting is short an
 * entry.
 *
 * @throws if the database does not open, if the accounting stored for this
 *   exchange is one this build refuses -- the same refusal a run's own append
 *   takes, so the note stands until that accounting is recovered -- or if the
 *   transaction does not complete. Nothing is written in any of those cases.
 */
export async function fileUnfiledDisclosures(id: string): Promise<void> {
  await writeStoredNote(id, ({ raw, store, readEach }) => {
    if (raw === undefined) return;
    const stored = parseStoredUnfiledDisclosures(raw);
    readEach([store.get(id)], ([current]) => {
      const filed = new Set<string>();
      // Refuses as a run's own append does, even where nothing is fileable.
      if (current !== undefined) parseDisclosureAccounting(current);
      let accounting: StoredDisclosureAccounting | undefined;
      for (const entry of stored.entries) {
        if (entry.record === undefined) continue;
        let record: ReadExchangeRecord;
        try {
          record = parseExchangeRecord(entry.record);
        } catch {
          continue;
        }
        accounting = appendToStoredDisclosureAccounting(
          accounting ?? current,
          entry.record,
        );
        filed.add(record.bindingNonce);
      }
      if (filed.size === 0 || accounting === undefined) return;
      store.put(accounting, id);
      const left = unfiledDisclosuresAfterFiling(stored, filed);
      if (left === undefined) store.delete(unfiledDisclosureKey(id));
      else store.put(left, unfiledDisclosureKey(id));
    });
  });
}
