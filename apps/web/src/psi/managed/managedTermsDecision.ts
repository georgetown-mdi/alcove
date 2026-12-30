/**
 * The one decision on a partner's changed terms between runs, whether they
 * came in a terms update or were kept from a run: the document
 * accepting them stores, the fields the input file has no column for, and
 * whether they may be accepted (docs/spec/MANAGED_EXCHANGE_RUNS.md, "The
 * columns a terms change matches on").
 */

import { MAX_NAME_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { UsageError } from "@alcove/errors/errors";
import { assertTermsRunnable } from "@alcove/exchange/exchange";
import { canonicalString } from "@alcove/document-schema/canonical";
import { decideLinkageTermsVerdict } from "@alcove/standardization/linkageSatisfiability";
import { matchedFieldColumns } from "@alcove/standardization/standardization";

import {
  managedMetadataOver,
  managedMissingFields,
  managedOwnSideEffects,
  sameManagedInputHeader,
} from "./managedTermsColumns";
import { applyManagedExchangeTermsChange } from "./managedRecordTerms";
import { persistManagedExchangeTermsChange } from "./managedExchangeStore";
import { readManagedInputHeader } from "./managedInputHandle";

import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  ManagedInputHeader,
  ManagedMissingField,
  ManagedOwnSideEffects,
  ManagedTermsColumns,
} from "./managedTermsColumns";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ManagedExchangeRecord } from "./managedExchangeRecord";
import type { ManagedInputSource } from "./managedInputHandle";
import type { ManagedTermsChangeWrite } from "./managedRecordTerms";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

/** A terms change applied between runs, or by a run it cannot continue. */
export type ManagedTermsApplyWrite = Exclude<
  ManagedTermsChangeWrite,
  { scope: "run" }
>;

/** A field the input file has no column for. */
export interface ManagedTermsMissingField extends ManagedMissingField {
  /** The column chosen for it, absent until one is. */
  column?: string;
}

/** What accepting a partner's changed terms does to a saved exchange. */
export interface ManagedTermsDecision {
  write: ManagedTermsApplyWrite;
  /** The document accepting the change stores. */
  exchangeFile: ExchangeSpec;
  /** The cleaning the exchange states now, which the input file's dates were
   * read by. */
  cleaningBefore: Standardization | undefined;
  /** Whether the change cannot be decided on until the input file is read. */
  inputNeeded: boolean;
  /** The fields the file has no column for: each common ID, and one for every
   * other type, since one column supplies each field of a type. A type is
   * optional only where every field of it listed is. */
  missing: ReadonlyArray<ManagedTermsMissingField>;
  /** The file's columns that can be chosen for them. */
  columnChoices: ReadonlyArray<string>;
  /** The column each field a key reads is matched on, by field name. */
  matchedColumns: ReadonlyMap<string, string>;
  /** What else accepting changes on this party's own side, once the input file
   * is read. */
  ownSideEffects?: ManagedOwnSideEffects;
  /** How many keys drop every record by a rule of their own, which no column
   * mends. */
  deadKeyCount: number;
  /** Whether the change may be accepted: the file supplies every key, or the
   * change leaves what is matched on as it was. */
  acceptable: boolean;
}

/** Why an accepted terms change was refused, with nothing written: a key has
 * no column, or the input file is not the one the decision was made over. */
export type ManagedTermsDecisionRefusal = "columns" | "input-changed";

/** Raised where {@link applyManagedTermsDecision} refuses. */
export class ManagedTermsDecisionRefusedError extends Error {
  constructor(
    readonly refusal: ManagedTermsDecisionRefusal,
    options?: { cause: unknown },
  ) {
    super(`the terms change was not applied: ${refusal}`, options);
    this.name = "ManagedTermsDecisionRefusedError";
  }
}

/** Whether `after` matches on something `before` does not: its linkage fields
 * or keys are not the same. */
function changesMatching(before: LinkageTerms, after: LinkageTerms): boolean {
  const matching = ({ linkageFields, linkageKeys }: LinkageTerms) =>
    canonicalString({ linkageFields, linkageKeys });
  return matching(before) !== matching(after);
}

/**
 * Decide on `write` over `record`, with the input file's header and the
 * operator's choices in `columns` once the file is read. Nothing is written.
 *
 * The file is needed where the change moves what is matched on, and where the
 * exchange declares no columns of its own, so that what it sends can be shown.
 *
 * @throws {UsageError} where the record cannot take the terms, or a run under
 *   them would refuse before it sends anything.
 * @throws {ZodError} where the resulting record is invalid.
 */
export function decideManagedTermsChange(
  record: ManagedExchangeRecord,
  write: ManagedTermsApplyWrite,
  columns?: ManagedTermsColumns,
): ManagedTermsDecision {
  const before = record.exchangeFile;
  const decided: ManagedTermsApplyWrite = { ...write };
  if (columns === undefined) delete decided.columns;
  else decided.columns = columns;
  const { exchangeFile } = applyManagedExchangeTermsChange(record, decided);
  const { linkageTerms, metadata, standardization } = exchangeFile;
  assertTermsRunnable(linkageTerms, exchangeFile);
  const cleaningBefore = before.standardization;
  const matching = changesMatching(before.linkageTerms, linkageTerms);
  if (columns === undefined) {
    const inputNeeded = matching || metadata === undefined;
    return {
      write: decided,
      exchangeFile,
      cleaningBefore,
      inputNeeded,
      missing: [],
      columnChoices: [],
      matchedColumns: matchedFieldColumns(
        metadata ?? [],
        linkageTerms,
        standardization,
      ),
      deadKeyCount: 0,
      acceptable: !inputNeeded,
    };
  }
  const { header, picks } = columns;
  const inFile = new Set(header.columns);
  const unpicked =
    picks.length === 0
      ? exchangeFile
      : applyManagedExchangeTermsChange(record, {
          ...decided,
          columns: { header, picks: [] },
        }).exchangeFile;
  const seen = new Set<string>();
  const missing = managedMissingFields(linkageTerms, unpicked, header).flatMap(
    (unsupplied): Array<ManagedTermsMissingField> => {
      const { field } = unsupplied;
      if (field.type !== "common_id") {
        if (seen.has(field.type)) return [];
        seen.add(field.type);
      }
      const column = picks
        .filter((pick) => pick.field === field.name)
        .at(-1)?.column;
      return [
        column !== undefined && inFile.has(column)
          ? { ...unsupplied, column }
          : unsupplied,
      ];
    },
  );
  const matchedIn = (document: ExchangeSpec) =>
    matchedFieldColumns(
      managedMetadataOver(document.metadata, header),
      document.linkageTerms,
      document.standardization,
    );
  const supplying = new Set(matchedIn(unpicked).values());
  const verdict = decideLinkageTermsVerdict(
    [...header.columns],
    linkageTerms,
    standardization,
    metadata,
  );
  return {
    write: decided,
    exchangeFile,
    cleaningBefore,
    inputNeeded: false,
    missing,
    columnChoices: [...inFile].filter(
      (name) =>
        name.length > 0 &&
        name.length <= MAX_NAME_LENGTH &&
        !supplying.has(name),
    ),
    matchedColumns: matchedIn(exchangeFile),
    ownSideEffects: managedOwnSideEffects(before, exchangeFile, header),
    deadKeyCount: verdict.deadKeys.length,
    acceptable:
      !matching ||
      (verdict.fullySatisfied &&
        missing.every(
          ({ column, optional }) => optional || column !== undefined,
        )),
  };
}

/** Why a run in progress does not take on its partner's changed terms: fields
 * its input file has no column for, keys that drop every record, or a rule the
 * terms break. */
export type ManagedTermsShortfall =
  | {
      kind: "columns";
      missing: ReadonlyArray<LinkageField>;
      /** Set where the terms can be applied without a column for them. */
      optional?: true;
    }
  | { kind: "dead-keys" }
  | { kind: "not-runnable"; cause: UsageError };

/**
 * Why `write` cannot be accepted over `record` and the input file with
 * `header`, no column being chosen for it, or `undefined` where it can. A
 * change of what is matched on that leaves an optional field without a column
 * is a shortfall too: only the review offers the column and says what follows
 * without one.
 */
export function managedTermsShortfall(
  record: ManagedExchangeRecord,
  write: ManagedTermsApplyWrite,
  header: ManagedInputHeader,
): ManagedTermsShortfall | undefined {
  let decision: ManagedTermsDecision;
  try {
    decision = decideManagedTermsChange(record, write, { header, picks: [] });
  } catch (error) {
    if (error instanceof UsageError)
      return { kind: "not-runnable", cause: error };
    throw error;
  }
  const fieldsOf = (missing: ReadonlyArray<ManagedTermsMissingField>) =>
    missing.map(({ field }) => field);
  const needed = decision.missing.filter(({ optional }) => !optional);
  if (!decision.acceptable)
    return needed.length > 0
      ? { kind: "columns", missing: fieldsOf(needed) }
      : { kind: "dead-keys" };
  return decision.missing.length > needed.length &&
    changesMatching(
      record.exchangeFile.linkageTerms,
      decision.exchangeFile.linkageTerms,
    )
    ? { kind: "columns", missing: fieldsOf(decision.missing), optional: true }
    : undefined;
}

/** The header `source` holds at the time of the call, or the failure to read
 * one. */
async function headerNow(
  source: ManagedInputSource | undefined,
  csvDelimiter: string | undefined,
  cleaning: Standardization | undefined,
): Promise<{ header?: ManagedInputHeader; cause?: unknown }> {
  if (source === undefined) return {};
  try {
    return {
      header: await readManagedInputHeader(source, csvDelimiter, cleaning),
    };
  } catch (cause) {
    return { cause };
  }
}

/**
 * Store the change `decision` shows, terms, cleaning, and columns in one
 * write. Where the decision was made over the input file, the file is read
 * again through `source` first. The write lands only while the stored record
 * holds `expectedSharedSecret` and the change to it is still the one shown, and,
 * with `proposedAt`, while the kept proposal it answers is still stored
 * ({@link persistManagedExchangeTermsChange}).
 *
 * @throws {ManagedTermsDecisionRefusedError} where the change may not be
 *   accepted, or the file is not the one it was decided over; nothing is
 *   written.
 * @throws {ManagedExchangeSecretChangedError} where the stored secret changed;
 *   nothing is written.
 * @throws {ManagedExchangeTermsNotShownError} where the stored exchange
 *   changed; nothing is written.
 * @throws {ManagedTermsProposalNotStoredError} where the proposal of
 *   `proposedAt` is not the one stored; nothing is written.
 */
export async function applyManagedTermsDecision(
  id: string,
  decision: ManagedTermsDecision,
  source: ManagedInputSource | undefined,
  expectedSharedSecret: string,
  proposedAt?: string,
): Promise<ManagedExchangeRecord> {
  if (!decision.acceptable)
    throw new ManagedTermsDecisionRefusedError("columns");
  const { columns } = decision.write;
  if (columns !== undefined) {
    const { header, cause } = await headerNow(
      source,
      decision.exchangeFile.csvDelimiter,
      decision.cleaningBefore,
    );
    if (header === undefined || !sameManagedInputHeader(header, columns.header))
      throw new ManagedTermsDecisionRefusedError("input-changed", { cause });
  }
  return persistManagedExchangeTermsChange(
    id,
    decision.write,
    expectedSharedSecret,
    decision.exchangeFile,
    proposedAt,
  );
}
