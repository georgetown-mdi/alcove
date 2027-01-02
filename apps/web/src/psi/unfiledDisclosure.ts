/**
 * The note a run leaves when its disclosure record never reached the exchange's
 * accounting of disclosures: the pure half of {@link ./unfiledDisclosureStore.ts}.
 * The append is best-effort, so a scheduled run with nobody present leaves this
 * note for the next visit. A run also notes, just before it sends its payload,
 * that it may have sent, and drops that entry once its record is filed, so a
 * run whose tab closed in between leaves it
 * (docs/spec/EXCHANGE_RECORD.md, "A run that is killed"). The note sits in the disclosure store under a key of its
 * own, and keeps one retained exchange record per unfiled run where the run
 * built one (docs/spec/MANAGED_DISCLOSURE_ACCOUNTING.md,
 * "A run whose record was not filed").
 */

import { z } from "zod";

import {
  declaresLaterFormatVersion,
  migrateOnRead,
} from "@alcove/document-schema/formatMigration";
import { parseExchangeRecord } from "@alcove/records/exchangeRecord";

import type { FormatMigrations } from "@alcove/document-schema/formatMigration";
import type { ReadExchangeRecord } from "@alcove/records/exchangeRecord";
import type { ZodType } from "zod";

/** The format version this build writes for a stored note; a reader migrates an
 * earlier version {@link UNFILED_DISCLOSURE_MIGRATIONS} leads from and refuses
 * any other value. */
export const UNFILED_DISCLOSURE_VERSION = "alcove-unfiled-disclosure/v4";

/**
 * The note's migrations, run in memory at every read. It is audit state: it
 * stands for runs the accounting is short, so a version this build can move
 * forward is read rather than discarded. A step moves the note and never a
 * retained record, which is migrated on its own read. A migrated note is
 * written at the current version by its next write, never by a read.
 *
 * The step from v2 moves the version alone: a v2 note was written before the
 * exchange-record reset at release 0.9.0, so its retained records are ones this
 * build refuses, and the note reads as runs whose records cannot be filed. The
 * step from v3 moves the version alone too: v4 adds an entry's `mayHaveSent`,
 * which no v3 entry holds.
 */
export const UNFILED_DISCLOSURE_MIGRATIONS: FormatMigrations<string> =
  Object.freeze({
    fileName: "The note of runs missing from the accounting of disclosures",
    versionField: "version",
    current: UNFILED_DISCLOSURE_VERSION,
    steps: Object.freeze([
      Object.freeze({
        from: "alcove-unfiled-disclosure/v2",
        to: "alcove-unfiled-disclosure/v3",
        migrate: (document: Record<string, unknown>) => document,
      }),
      Object.freeze({
        from: "alcove-unfiled-disclosure/v3",
        to: "alcove-unfiled-disclosure/v4",
        migrate: (document: Record<string, unknown>) => document,
      }),
    ]),
    unchangedStatement: "The stored note was not changed.",
    failureRemedy:
      "Keep the exchange in this browser: the note is the only record of " +
      "those runs.",
  });

/** The second element of the note's key. */
const UNFILED_DISCLOSURE_KEY_PART = "unfiled";

/**
 * Where one exchange's note sits in the disclosure store: an array key of the
 * record id and a fixed part. An array key equals no string key, so a note
 * collides with no exchange's accounting whatever the id is.
 */
export function unfiledDisclosureKey(id: string): [string, string] {
  return [id, UNFILED_DISCLOSURE_KEY_PART];
}

/** The id of the exchange whose note is stored under `key`, or `undefined`
 * where `key` is not one {@link unfiledDisclosureKey} makes. */
export function unfiledDisclosureKeyExchange(
  key: IDBValidKey,
): string | undefined {
  if (!Array.isArray(key) || key.length !== 2) return undefined;
  const [id, part] = key;
  return typeof id === "string" && part === UNFILED_DISCLOSURE_KEY_PART
    ? id
    : undefined;
}

/**
 * One run whose disclosure record never reached the accounting, as it sits at
 * rest. The retained record is not validated here, so a record a later format
 * refuses keeps its stored bytes ({@link unfiledDisclosuresOf}).
 */
export interface StoredUnfiledDisclosure {
  /** ISO-8601 instant the entry was noted, during the run. */
  at: string;
  /** The run's own exchange record, retained so the append can be retried;
   * absent where the run built none. */
  record?: unknown;
  /** Set on the entry a run notes just before it sends its payload: the run
   * may have sent, and the entry does not say that it did. Holds no record. */
  mayHaveSent?: true;
}

/** One exchange's unfiled runs, oldest first. */
export interface StoredUnfiledDisclosures {
  version: typeof UNFILED_DISCLOSURE_VERSION;
  entries: ReadonlyArray<StoredUnfiledDisclosure>;
}

const storedSchema: ZodType<StoredUnfiledDisclosures> = z
  .object({
    version: z.literal(UNFILED_DISCLOSURE_VERSION),
    entries: z.array(
      z.union([
        z
          .object({ at: z.iso.datetime(), record: z.unknown().optional() })
          .strict(),
        z
          .object({ at: z.iso.datetime(), mayHaveSent: z.literal(true) })
          .strict(),
      ]),
    ),
  })
  .strict();

/**
 * Parse a value read from the note's key, migrated in memory where it is at an
 * earlier version, `raw` left as it is. Rejects any other `version`, an
 * unknown key, or an entry with no instant, and looks inside no retained
 * record.
 *
 * @param migrations the note's migrations; this build's by default.
 * @throws {FormatMigrationError} if the note's migration fails.
 * @throws {ZodError} if the value is not a stored note this build recognizes.
 */
export function parseStoredUnfiledDisclosures(
  raw: unknown,
  migrations: FormatMigrations<string> = UNFILED_DISCLOSURE_MIGRATIONS,
): StoredUnfiledDisclosures {
  return storedSchema.parse(migrateOnRead(raw, migrations));
}

/** Whether `raw`, a value read from the note's key, declares a note version
 * later than this build's: a note a later build wrote, which this page being
 * behind explains, never a damaged one. */
export function storedNoteAheadOfThisBuild(raw: unknown): boolean {
  return declaresLaterFormatVersion(raw, UNFILED_DISCLOSURE_MIGRATIONS);
}

/** The retained record's binding nonce, or `undefined`, read without
 * validating the record. */
function bindingNonceOf(record: unknown): string | undefined {
  if (record === null || typeof record !== "object") return undefined;
  const nonce = (record as Record<string, unknown>)["bindingNonce"];
  return typeof nonce === "string" ? nonce : undefined;
}

/** Whether `entry` is already noted, matched on its record's binding nonce or,
 * with no record, on its instant and on whether it says only that the run may
 * have sent. */
function alreadyNoted(
  entries: ReadonlyArray<StoredUnfiledDisclosure>,
  entry: StoredUnfiledDisclosure,
): boolean {
  const nonce = bindingNonceOf(entry.record);
  if (nonce === undefined)
    return entries.some(
      (noted) =>
        noted.at === entry.at &&
        noted.record === undefined &&
        noted.mayHaveSent === entry.mayHaveSent,
    );
  return entries.some((noted) => bindingNonceOf(noted.record) === nonce);
}

/**
 * Note one unfiled run, in run order; a missing note starts one. Noting the
 * same run twice is a no-op (docs/spec/EXCHANGE_RECORD.md, "Record fields"), so
 * the count of entries not marked `mayHaveSent` is the number of runs known to
 * be missing from the accounting.
 */
export function noteUnfiledDisclosure(
  current: StoredUnfiledDisclosures | undefined,
  entry: StoredUnfiledDisclosure,
): StoredUnfiledDisclosures {
  if (current === undefined)
    return { version: UNFILED_DISCLOSURE_VERSION, entries: [entry] };
  if (alreadyNoted(current.entries, entry)) return current;
  return {
    version: UNFILED_DISCLOSURE_VERSION,
    entries: [...current.entries, entry],
  };
}

/**
 * The note without the entry a run left at `at` saying that it may have sent,
 * every other entry as stored, or `undefined` when nothing is left, so the
 * store removes the key.
 */
export function withoutMayHaveSentRun(
  stored: StoredUnfiledDisclosures,
  at: string,
): StoredUnfiledDisclosures | undefined {
  const entries = stored.entries.filter(
    (entry) => entry.mayHaveSent !== true || entry.at !== at,
  );
  if (entries.length === 0) return undefined;
  return { version: UNFILED_DISCLOSURE_VERSION, entries };
}

/** One unfiled run as the next visit reads it. */
export interface UnfiledDisclosure {
  /** The record's own `createdAt` where one was retained and admitted,
   * otherwise the instant the shortfall was noted. */
  at: string;
  /** The retained record, where the run built one and this build admits it;
   * without it the entry cannot be filed. */
  record?: ReadExchangeRecord;
  /** Set where a record for this run is stored and this build's record format
   * refuses it, so the UI does not claim nothing was kept. */
  unreadableRecordRetained?: true;
  /** Set where the run may have sent and left its entry: it did not finish, or
   * could not clear it. The entry settles neither whether the run sent nor
   * whether its record was saved: a surface never states it as a run that
   * disclosed. */
  mayHaveSent?: true;
}

/**
 * The stored note's entries as the next visit reads them, oldest first, each
 * retained record validated through @alcove/records's {@link parseExchangeRecord}. A
 * refused record leaves the entry with no record, marked retained but
 * unreadable; the stored bytes are untouched, since only a write prunes an
 * entry.
 */
export function unfiledDisclosuresOf(
  stored: StoredUnfiledDisclosures,
): Array<UnfiledDisclosure> {
  return stored.entries.map((entry) => {
    if (entry.mayHaveSent === true) return { at: entry.at, mayHaveSent: true };
    if (entry.record === undefined) return { at: entry.at };
    try {
      const record = parseExchangeRecord(entry.record);
      return { at: record.createdAt, record };
    } catch {
      return { at: entry.at, unreadableRecordRetained: true };
    }
  });
}

/**
 * The note left after the runs whose binding nonces `filed` holds were appended
 * to the accounting, or `undefined` when nothing is left, so the store removes
 * the key. An entry that was not filed stays exactly as stored.
 */
export function unfiledDisclosuresAfterFiling(
  stored: StoredUnfiledDisclosures,
  filed: ReadonlySet<string>,
): StoredUnfiledDisclosures | undefined {
  const entries = stored.entries.filter((entry) => {
    const nonce = bindingNonceOf(entry.record);
    return nonce === undefined || !filed.has(nonce);
  });
  if (entries.length === 0) return undefined;
  return { version: UNFILED_DISCLOSURE_VERSION, entries };
}
