/**
 * The results a scheduled run leaves for the operator's next visit: the pure,
 * IndexedDB-free half of {@link ./parkedResultsStore.ts}, so the shape, the
 * retention rule, and the append are unit-testable in Node with no database.
 *
 * A run with nobody present has no taker for its result file. The run writes the
 * file into the exchange's working folder and leaves only a note of where it went;
 * whenever that grant or write does not hold, it keeps the results CSV here, beside the record it ran from, until the operator
 * returns for it. A run that signed a receipt files it by the same rule in a
 * write of its own, so the receipt and the results can land in different
 * places; the run's entry says where each went. A run's exchange record goes to
 * the folder too, and where the folder did not take it the entry says so; its
 * files are then kept here only on the entry of a completed run whose results
 * are here or in the folder. No file of a run the operator started is kept
 * here: an entry names the files only the window that ran it holds.
 *
 * What this holds at rest is NOT what the managed record and the accounting of
 * disclosures hold. Those hold presence, shape, and aggregate counts; an entry
 * here holds the matched rows themselves -- the identifiers that matched and the
 * payload values the partner disclosed -- unencrypted, readable by any script on
 * the origin and by whoever holds the disk (see
 * docs/SECURITY_DESIGN.md, "Results of a scheduled run at rest").
 *
 * What it keeps is bounded by size as well as by time: a results file above
 * {@link ./resultSizeProjection.ts}'s bound is kept nowhere here, neither parked
 * nor shortened to fit, and the run records the too-large state in its place.
 *
 * Retention is arithmetic over each entry's own run instant rather than a stored
 * expiry or a sweep timer: the store applies {@link retainParkedResults} on every
 * read and every write, so the retention the surface states is the one enforced
 * whether or not any timer fires, and an entry past it is never handed to a
 * caller.
 */

import { MS_PER_DAY } from "@alcove/session/msPerDay";
import { recordFileStamp } from "@alcove/records/recordFileStamp";
import { z } from "zod";

import { parseStoredInstant } from "./managed/managedExchangeRecord";

import type {
  ExchangeRecordFile,
  ExchangeRecordFiles,
} from "./exchangeRecordFiles";
import type { PairTableFactors } from "./resultSizeProjection";
import type { ZodType } from "zod";

/** The single recognized format version for a stored set of parked results. A
 * reader rejects any other value rather than migrating it, the
 * reader-rejects-unknown rule the record and the accounting of disclosures
 * follow (see docs/spec/EXCHANGE_RECORD.md). */
export const PARKED_RESULTS_VERSION = "alcove-parked-results/v2";

/** How long a scheduled run's results stay in this browser, counted from the run
 * itself. The surface states this number and the store enforces exactly it (see
 * {@link retainParkedResults}). */
export const PARKED_RESULTS_RETENTION_DAYS = 30;

/** Why a run that held a working-folder grant did not write its results there:
 * the grant was not one the run could use with nobody present (never taken, not
 * honoured unattended, or revoked), or the write itself did not land. Absent
 * where no grant was held at all, which is the plain case. */
export type ParkedResultsFallback = "ungranted" | "write-failed";

/** A run's record files as kept here. `terms` is the agreed-terms file of a
 * record an earlier version wrote, which holds no terms itself. */
export interface KeptRecordFiles extends ExchangeRecordFiles {
  terms?: ExchangeRecordFile;
}

/** What every entry a run leaves here holds, whatever became of the results.
 *
 * The two declared record counts are the run's own, kept so the next visit can
 * project the size of the result a further run on these terms would produce
 * ({@link ./resultSizeProjection.ts}) before that run happens. They are counts,
 * not row values, and absent where the agreed cardinality puts no product on the
 * pair table. */
interface ParkedRunEntry {
  /** ISO 8601 UTC instant of the run, taken from the run's own bookkeeping stamp
   * so this entry and the run history name the same moment. */
  runAt: string;
  /** The two counts the run declared at the terms exchange, where their product
   * is what bounds its pair table ({@link PairTableFactors}). */
  pairTableFactors?: PairTableFactors;
  /** Why the working folder does not hold both the run's exchange record and its
   * verification keys, where the run built them and the folder did not take
   * them. */
  recordNotWritten?: ParkedResultsFallback;
  /** Set where the accounting of disclosures refused the run's record, so no
   * surface says that it holds the disclosure. */
  disclosureNotFiled?: true;
  /** What a completed scheduled run says of the columns and cleaning it saved
   * in the exchange or could not save (`./managed/managedRunColumns.ts`). A
   * line names columns of the input, so it is raw text, escaped where it is
   * shown. */
  columnNotes?: ReadonlyArray<string>;
}

/** Where a scheduled run's signed receipt went: into the granted folder, or
 * kept here. */
export type RunReceiptDelivery =
  | { kind: "written"; fileName: string; directoryName: string }
  | { kind: "kept"; fileName: string; receipt: Blob };

/** Where the granted folder took a run's exchange record and its keys, held by
 * an entry whose results the folder refused: the record's file name and the
 * folder's own name. */
export interface RunRecordWritten {
  fileName: string;
  directoryName: string;
}

/** One scheduled run with no results file that signed a receipt: a count-only
 * run, or one whose agreed terms give this party no output. */
export interface RunReceiptOnly extends ParkedRunEntry {
  kind: "receipt";
  receipt: RunReceiptDelivery;
}

/** One scheduled run's results, waiting for the operator. */
export interface ParkedRunResults extends ParkedRunEntry {
  kind: "results";
  /** The name the download is offered under, stamped so repeated downloads
   * accumulate rather than collide ({@link runResultsFileName}). */
  fileName: string;
  /** The results CSV, exactly as an attended run's download would hold it. */
  csv: Blob;
  /** How many rows the results table has, where the run reported it. */
  matchedRecordCount?: number;
  /** Why the working folder did not take these results, where one was
   * held ({@link ParkedResultsFallback}). */
  fallback?: ParkedResultsFallback;
  /** Where the run's signed receipt went, where it signed one. */
  receipt?: RunReceiptDelivery;
  /** The run's exchange record and its verification keys, where the folder did
   * not take them both and this browser stored them. With the input the keys can
   * show which rows matched, so only this shape and {@link WrittenRunResults},
   * whose results are kept, have this field. */
  recordFiles?: KeptRecordFiles;
  /** Where the folder took the run's record, though not its results. */
  recordWritten?: RunRecordWritten;
}

/** One scheduled run's results as written into the folder the operator granted.
 * The rows are in that folder and nothing of them is kept here: this entry is the
 * note that says where they went, so the operator's next visit can say it. It
 * holds the run's record files where the folder did not take them both. */
export interface WrittenRunResults extends ParkedRunEntry {
  kind: "written";
  /** The name the results were written under. */
  fileName: string;
  /** The granted folder's own name, as the picker reported it -- the leaf, not a
   * path: a directory handle discloses no path to the app. */
  directoryName: string;
  /** How many rows the results table has, where the run reported it. */
  matchedRecordCount?: number;
  /** Where the run's signed receipt went, where it signed one. */
  receipt?: RunReceiptDelivery;
  /** As {@link ParkedRunResults.recordFiles}. */
  recordFiles?: ExchangeRecordFiles;
}

/** A scheduled run whose results this browser would not store: the run itself
 * completed, rotated, and filed its disclosure, and the rows are gone. The state
 * is kept so the operator meets it at the next visit instead of finding nothing
 * where results should be. */
export interface RefusedRunResults extends ParkedRunEntry {
  kind: "storage-refused";
  /** Where the run's signed receipt went, where it signed one and this
   * browser stored the receipt or the note of it. */
  receipt?: RunReceiptDelivery;
  /** Set where the run signed a receipt that was to be kept here and this
   * browser would not store it either, so it is gone with the results. */
  receiptNotKept?: true;
  /** As {@link ParkedRunResults.recordWritten}. */
  recordWritten?: RunRecordWritten;
}

/** A scheduled run whose results were larger than this browser keeps
 * ({@link MAX_PARKED_RESULT_BYTES}). Nothing of the results is here: they are
 * kept whole or not at all, never shortened to fit. The run itself completed,
 * rotated, and filed its disclosure; what the operator's next visit meets is this
 * state, what the file weighed, and the remedy for the folder outcome that
 * preceded it. */
export interface TooLargeRunResults extends ParkedRunEntry {
  kind: "too-large";
  /** The size of the results file that was not kept, in bytes, so the state names
   * what it weighed against the bound. */
  resultBytes: number;
  /** How many rows the results table had, where the run reported it. */
  matchedRecordCount?: number;
  /** Why the working folder did not take these results, where one was
   * held ({@link ParkedResultsFallback}); the remedy this state names is the
   * one for it. */
  fallback?: ParkedResultsFallback;
  /** Where the run's signed receipt went, where it signed one: it is kept
   * here whatever the results weighed. */
  receipt?: RunReceiptDelivery;
  /** As {@link ParkedRunResults.recordWritten}. */
  recordWritten?: RunRecordWritten;
}

/** A run that left neither results nor a receipt here and whose exchange record
 * the working folder did not take whole: a scheduled run, or one the operator
 * started in an earlier version of the app and left the page of. */
export interface RunRecordNotWritten extends ParkedRunEntry {
  kind: "record-not-written";
  recordNotWritten: ParkedResultsFallback;
  /** Set where the run stopped after it sent, rather than completing. */
  stopped?: true;
  /** Set where the operator started the run and left its page. */
  attended?: true;
}

/** A completed scheduled run that left nothing here but what it says of its
 * columns. */
export interface RunColumnNotes extends ParkedRunEntry {
  kind: "column-notes";
  columnNotes: ReadonlyArray<string>;
}

/** A completed run the operator started in an earlier version of the app and
 * left the page of, whose results or signed receipt nothing kept: the working
 * folder did not take them, or none was held. The entry says so and holds
 * nothing of the files. This version reads the shape and does not write it. */
export interface RunFilesNotKept extends ParkedRunEntry {
  kind: "files-not-kept";
  /** This entry holds no count. */
  pairTableFactors?: never;
  /** This entry says nothing of the run's columns. */
  columnNotes?: never;
  /** Set where the run built a results file that was not kept. */
  resultsNotKept?: true;
  /** Set where the run signed a receipt that was not kept. */
  receiptNotKept?: true;
  /** Why the working folder did not take them, where one was held
   * ({@link ParkedResultsFallback}): the results' own cause where both are
   * missing. */
  fallback?: ParkedResultsFallback;
}

/** The files a run can leave a person to download. */
export const RUN_FILE_KINDS = ["result", "record", "keys", "receipt"] as const;

/** One of {@link RUN_FILE_KINDS}. */
export type RunFileKind = (typeof RUN_FILE_KINDS)[number];

/** A run the operator started whose named files only the window that ran it
 * holds, until they are downloaded: the working folder did not take them, or
 * none was held. The entry holds nothing of the files. */
export interface RunFilesNotDownloaded extends ParkedRunEntry {
  kind: "files-not-downloaded";
  /** This entry holds no count. */
  pairTableFactors?: never;
  /** {@link files} names the record and its keys. */
  recordNotWritten?: never;
  /** This entry says nothing of the accounting. */
  disclosureNotFiled?: never;
  /** The run's own page says what it saved of its columns. */
  columnNotes?: never;
  /** The files, in {@link RUN_FILE_KINDS} order. */
  files: ReadonlyArray<RunFileKind>;
  /** Why the working folder did not take them, where one was held
   * ({@link ParkedResultsFallback}). */
  fallback?: ParkedResultsFallback;
  /** Set where the run stopped after it sent, rather than completing. */
  stopped?: true;
}

/** One entry of a managed exchange's parked results. */
export type ParkedResultsEntry =
  | ParkedRunResults
  | WrittenRunResults
  | RefusedRunResults
  | TooLargeRunResults
  | RunReceiptOnly
  | RunRecordNotWritten
  | RunColumnNotes
  | RunFilesNotKept
  | RunFilesNotDownloaded;

/** One managed exchange's parked results, oldest run first. */
export interface ParkedResults {
  version: typeof PARKED_RESULTS_VERSION;
  entries: ReadonlyArray<ParkedResultsEntry>;
}

const pairTableFactorsSchema: ZodType<PairTableFactors> = z
  .object({ local: z.int().min(0), partner: z.int().min(0) })
  .strict();

const fallbackSchema: ZodType<ParkedResultsFallback> = z.enum([
  "ungranted",
  "write-failed",
]);

// A Blob has no structure Zod can describe, so the check is the runtime brand
// itself: a value read back from the store is the Blob structured clone
// rebuilt, and anything else is a stored value this reader refuses.
const blobSchema = z.custom<Blob>((value) => value instanceof Blob);

const receiptDeliverySchema: ZodType<RunReceiptDelivery> = z.discriminatedUnion(
  "kind",
  [
    z
      .object({
        kind: z.literal("written"),
        fileName: z.string().min(1),
        directoryName: z.string().min(1),
      })
      .strict(),
    z
      .object({
        kind: z.literal("kept"),
        fileName: z.string().min(1),
        receipt: blobSchema,
      })
      .strict(),
  ],
);

const recordWrittenSchema: ZodType<RunRecordWritten> = z
  .object({ fileName: z.string().min(1), directoryName: z.string().min(1) })
  .strict();

const recordFileSchema: ZodType<ExchangeRecordFile> = z
  .object({ fileName: z.string().min(1), content: z.string().min(1) })
  .strict();

const recordFilesFields = { record: recordFileSchema, keys: recordFileSchema };

const recordFilesSchema: ZodType<ExchangeRecordFiles> = z
  .object(recordFilesFields)
  .strict();

const keptRecordFilesSchema: ZodType<KeptRecordFiles> = z
  .object({ ...recordFilesFields, terms: recordFileSchema.optional() })
  .strict();

/** The fields every entry holds, spread into each shape below: the union is
 * `.strict()` shape by shape, so a shared base has to be spread rather than
 * extended. */
const uncountedRunEntryFields = {
  runAt: z.iso.datetime(),
  recordNotWritten: fallbackSchema.optional(),
  disclosureNotFiled: z.literal(true).optional(),
};

const columnNotesSchema = z.array(z.string().min(1)).min(1);

/** {@link uncountedRunEntryFields}, the declared record counts and the lines on
 * the run's columns, which every shape but `files-not-kept` and
 * `files-not-downloaded` may hold. */
const runEntryFields = {
  ...uncountedRunEntryFields,
  pairTableFactors: pairTableFactorsSchema.optional(),
  columnNotes: columnNotesSchema.optional(),
};

const entrySchema: ZodType<ParkedResultsEntry> = z.discriminatedUnion("kind", [
  z
    .object({
      ...runEntryFields,
      kind: z.literal("results"),
      fileName: z.string().min(1),
      csv: blobSchema,
      matchedRecordCount: z.int().min(0).optional(),
      fallback: fallbackSchema.optional(),
      receipt: receiptDeliverySchema.optional(),
      recordFiles: keptRecordFilesSchema.optional(),
      recordWritten: recordWrittenSchema.optional(),
    })
    .strict(),
  z
    .object({
      ...runEntryFields,
      kind: z.literal("written"),
      fileName: z.string().min(1),
      directoryName: z.string().min(1),
      matchedRecordCount: z.int().min(0).optional(),
      receipt: receiptDeliverySchema.optional(),
      recordFiles: recordFilesSchema.optional(),
    })
    .strict(),
  z
    .object({
      ...runEntryFields,
      kind: z.literal("receipt"),
      receipt: receiptDeliverySchema,
    })
    .strict(),
  z
    .object({
      ...runEntryFields,
      kind: z.literal("storage-refused"),
      receipt: receiptDeliverySchema.optional(),
      receiptNotKept: z.literal(true).optional(),
      recordWritten: recordWrittenSchema.optional(),
    })
    .strict(),
  z
    .object({
      ...runEntryFields,
      kind: z.literal("too-large"),
      resultBytes: z.int().min(0),
      matchedRecordCount: z.int().min(0).optional(),
      fallback: fallbackSchema.optional(),
      receipt: receiptDeliverySchema.optional(),
      recordWritten: recordWrittenSchema.optional(),
    })
    .strict(),
  z
    .object({
      ...runEntryFields,
      kind: z.literal("record-not-written"),
      recordNotWritten: fallbackSchema,
      stopped: z.literal(true).optional(),
      attended: z.literal(true).optional(),
    })
    .strict(),
  z
    .object({
      ...runEntryFields,
      kind: z.literal("column-notes"),
      columnNotes: columnNotesSchema,
    })
    .strict(),
  z
    .object({
      ...uncountedRunEntryFields,
      kind: z.literal("files-not-kept"),
      resultsNotKept: z.literal(true).optional(),
      receiptNotKept: z.literal(true).optional(),
      fallback: fallbackSchema.optional(),
    })
    .strict(),
  z
    .object({
      runAt: z.iso.datetime(),
      kind: z.literal("files-not-downloaded"),
      files: z.array(z.enum(RUN_FILE_KINDS)).min(1),
      fallback: fallbackSchema.optional(),
      stopped: z.literal(true).optional(),
    })
    .strict(),
]);

const parkedResultsSchema: ZodType<ParkedResults> = z
  .object({
    version: z.literal(PARKED_RESULTS_VERSION),
    entries: z.array(entrySchema),
  })
  .strict();

/**
 * Parse and validate a value read from the parked-results store. Rejects an
 * unrecognized `version`, an unknown key, or an entry that is not a valid entry,
 * rather than loading it -- so a corrupted or app-upgrade-invalidated value shows
 * as a read failure rather than silently offering a shorter, false set of
 * results.
 *
 * @throws {ZodError} if the value is not a valid set of parked results.
 */
export function parseParkedResults(raw: unknown): ParkedResults {
  return parkedResultsSchema.parse(raw);
}

/** The instant an entry's results stop being offered and are removed: its run
 * instant plus {@link PARKED_RESULTS_RETENTION_DAYS}. `NaN` for a run instant
 * this reader cannot place on the clock, which {@link retainParkedResults} drops
 * rather than keeps. */
export function parkedResultsExpiryMs(entry: ParkedResultsEntry): number {
  return (
    parseStoredInstant(entry.runAt) + PARKED_RESULTS_RETENTION_DAYS * MS_PER_DAY
  );
}

/**
 * The entries still inside the retention at `now`, oldest first. Applied on every
 * read and every write of the store, so what is stated is what is enforced: an
 * entry past the retention is neither offered nor kept, and no sweep timer has to
 * have fired for that to hold.
 *
 * An entry whose run instant does not place on the clock is dropped: it can be
 * held to no retention at all, and keeping content at rest that nothing bounds is
 * the one outcome this rule exists to prevent.
 */
export function retainParkedResults(
  results: ParkedResults,
  now: number,
): ParkedResults {
  const entries = results.entries.filter(
    (entry) => parkedResultsExpiryMs(entry) > now,
  );
  return entries.length === results.entries.length
    ? results
    : { version: PARKED_RESULTS_VERSION, entries };
}

/**
 * Add one run's entry, returning the result; a missing set starts one. Entries
 * stay in run order.
 *
 * Parking the same run twice replaces the earlier entry, matched on the run
 * instant: a retried write cannot leave two entries for one run, and a refusal
 * recorded after a failed park stands in place of that run's results rather than
 * beside them.
 */
export function appendParkedResults(
  current: ParkedResults | undefined,
  entry: ParkedResultsEntry,
): ParkedResults {
  const entries = current?.entries ?? [];
  const sameRun = (stored: ParkedResultsEntry) => stored.runAt === entry.runAt;
  return {
    version: PARKED_RESULTS_VERSION,
    entries: entries.some(sameRun)
      ? entries.map((stored) => (sameRun(stored) ? entry : stored))
      : [...entries, entry],
  };
}

/** Add what the completed scheduled run at `runAt` says of its columns to the
 * entry it left, or as an entry of its own where it left none. */
export function withColumnNotes(
  current: ParkedResults | undefined,
  runAt: string,
  columnNotes: ReadonlyArray<string>,
): ParkedResults {
  const left = current?.entries.find(
    (
      stored,
    ): stored is Exclude<
      ParkedResultsEntry,
      RunFilesNotKept | RunFilesNotDownloaded
    > =>
      stored.runAt === runAt &&
      stored.kind !== "files-not-kept" &&
      stored.kind !== "files-not-downloaded",
  );
  return appendParkedResults(current, {
    ...(left ?? { kind: "column-notes", runAt }),
    columnNotes,
  });
}

/** The set without the files-not-downloaded entry of the run at `runAt`, or
 * `undefined` where nothing is left. */
export function withoutRunFilesNote(
  current: ParkedResults,
  runAt: string,
): ParkedResults | undefined {
  const entries = current.entries.filter(
    (stored) =>
      stored.kind !== "files-not-downloaded" || stored.runAt !== runAt,
  );
  return entries.length === 0
    ? undefined
    : { version: PARKED_RESULTS_VERSION, entries };
}

/** How many characters of the exchange's label reach the results file name. The
 * label's own cap is 120 characters; with the fixed prefix and the run stamp
 * beside it, a name built from all of them approaches a filesystem's limit on one
 * path component. */
const MAX_RESULTS_FILE_LABEL_CHARS = 40;

/** The exchange's label as a file-name fragment, for the results file and the
 * backup a scheduled run writes: ASCII letters and digits, every other run of
 * characters reduced to one hyphen. A label reduces to the empty string where
 * it holds none of those, and the name then omits the fragment rather than
 * standing a bare hyphen in for it. The reduction is also what keeps a path
 * separator or a traversal segment out of a name that reaches a real
 * filesystem through the granted folder. */
export function exchangeLabelFileFragment(label: string): string {
  return label
    .replace(/[^A-Za-z0-9]+/g, "-")
    .slice(0, MAX_RESULTS_FILE_LABEL_CHARS)
    .replace(/^-+|-+$/g, "");
}

/**
 * The name a run's results file takes: the exchange's own label and the instant
 * the run's files are stamped with ({@link ./managed/managedWorkingDirectory.ts},
 * `runFilesStamp`), made filesystem-safe the same way the record files are
 * ({@link ./exchangeRecordFiles.ts}). It names the file both ways the results can
 * reach the operator, so two runs collide neither in the working folder nor
 * in the downloads folder a parked copy lands in, and an operator who granted one
 * folder to two exchanges reads whose results a file holds off its name.
 *
 * Two runs at the same millisecond, or two exchanges whose labels reduce to the
 * same fragment and run at it, still name one file; the later write takes it.
 */
export function runResultsFileName(label: string, stampedAt: string): string {
  const slug = exchangeLabelFileFragment(label);
  const stamp = recordFileStamp(stampedAt);
  return `alcove-results-${slug === "" ? "" : `${slug}-`}${stamp}.csv`;
}

/** The name a run's signed receipt takes, stamped like its results
 * file ({@link runResultsFileName}) so the two sort together. */
export function runReceiptFileName(label: string, stampedAt: string): string {
  const slug = exchangeLabelFileFragment(label);
  const stamp = recordFileStamp(stampedAt);
  return `alcove-receipt-${slug === "" ? "" : `${slug}-`}${stamp}.json`;
}
