/**
 * The one decision on a partner's changed terms, whether they came in a terms
 * update, were kept from a run, or stop an attended run: the document accepting
 * them stores, the fields the input file has no column for, and whether they
 * may be accepted (docs/spec/MANAGED_EXCHANGE_RUNS.md, "The columns a terms
 * change matches on").
 */

import { assertTermsRunnable } from "@alcove/exchange/exchange";
import { decideLinkageTermsVerdict } from "@alcove/standardization/linkageSatisfiability";
import { matchedFieldColumns } from "@alcove/standardization/standardization";

import {
  changesMatching,
  fieldsRead,
  managedMetadataOver,
  sameManagedInputHeader,
} from "./managedTermsColumns";
import { applyManagedExchangeTermsChange } from "./managedRecordTerms";
import { persistManagedExchangeTermsChange } from "./managedExchangeStore";
import { readManagedInputHeader } from "./managedInputHandle";

import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LinkageField } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ManagedExchangeRecord } from "./managedExchangeRecord";
import type { ManagedInputHeader } from "./managedTermsColumns";
import type { ManagedInputSource } from "./managedInputHandle";
import type { ManagedTermsChangeWrite } from "./managedRecordTerms";
import type { UnsatisfiedFieldColumn } from "@alcove/standardization/linkageSatisfiability";

/** A terms change applied between runs, or by a run it cannot continue. */
export type ManagedTermsApplyWrite = Exclude<
  ManagedTermsChangeWrite,
  { scope: "run" }
>;

/** What accepting a partner's changed terms does to a saved exchange. */
export interface ManagedTermsDecision {
  write: ManagedTermsApplyWrite;
  /** The document the exchange holds. */
  before: ExchangeSpec;
  /** The document accepting the change stores. */
  exchangeFile: ExchangeSpec;
  /** Whether the change cannot be decided on until the input file is read. */
  inputNeeded: boolean;
  /** The fields a run would refuse the input file for, each beside the column
   * the exchange reads it from, where it names one. */
  missing: ReadonlyArray<UnsatisfiedFieldColumn>;
  /** The fields only a key's condition reads that have no column. A run counts
   * every record as lacking them, so they do not keep the change from being
   * accepted. */
  withoutColumn: ReadonlyArray<LinkageField>;
  /** Whether the change may be accepted: a run under it takes the input file,
   * or it leaves what is matched on as it was. */
  acceptable: boolean;
}

/** Why an accepted terms change was refused, with nothing written: a run would
 * not take the input file under it, or the file is not the one the decision was
 * made over. */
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

/**
 * Decide on `write` over `record`, and over the input file's `header` once it is
 * read, which a change of what is matched on needs. Nothing is written.
 *
 * @throws {UsageError} where the record cannot take the terms, or a run under
 *   them would refuse before it sends anything.
 * @throws {ZodError} where the resulting record is invalid.
 */
export function decideManagedTermsChange(
  record: ManagedExchangeRecord,
  write: ManagedTermsApplyWrite,
  header?: ManagedInputHeader,
): ManagedTermsDecision {
  const before = record.exchangeFile;
  const decided: ManagedTermsApplyWrite =
    header === undefined ? write : { ...write, header };
  const { exchangeFile } = applyManagedExchangeTermsChange(record, decided);
  const { linkageTerms, metadata, standardization } = exchangeFile;
  assertTermsRunnable(linkageTerms, exchangeFile);
  const matching = changesMatching(before.linkageTerms, linkageTerms);
  const decision = {
    write: decided,
    before,
    exchangeFile,
    inputNeeded: matching && header === undefined,
    missing: [],
    withoutColumn: [],
    acceptable: !matching,
  };
  if (!matching || header === undefined) return decision;
  const resolved = managedMetadataOver(metadata, header.columns);
  const { fullySatisfied, unsatisfiedFieldColumns } = decideLinkageTermsVerdict(
    [...header.columns],
    linkageTerms,
    standardization,
    resolved,
  );
  const read = fieldsRead(linkageTerms);
  const missing = unsatisfiedFieldColumns.filter(({ field }) =>
    read.has(field.name),
  );
  const matched = matchedFieldColumns(resolved, linkageTerms, standardization);
  return {
    ...decision,
    missing,
    withoutColumn: linkageTerms.linkageFields.filter(
      (field) =>
        read.has(field.name) &&
        !matched.has(field.name) &&
        !missing.some((unsupplied) => unsupplied.field === field),
    ),
    acceptable: fullySatisfied,
  };
}

/** A {@link ManagedTermsDecision}, or why there is none: the exchange cannot
 * take the terms. */
export type ManagedTermsWeighed =
  | { decision: ManagedTermsDecision; error?: undefined }
  | { decision?: undefined; error: unknown };

/** Whether the terms `weighed` is for may be accepted. */
export function managedTermsAcceptable({
  decision,
}: ManagedTermsWeighed): boolean {
  return decision?.acceptable === true;
}

/** {@link decideManagedTermsChange}, its refusal given as `error`. */
export function weighManagedTermsChange(
  ...change: Parameters<typeof decideManagedTermsChange>
): ManagedTermsWeighed {
  try {
    return { decision: decideManagedTermsChange(...change) };
  } catch (error) {
    return { error };
  }
}

/**
 * Store the change `decision` shows, terms and cleaning in one write. Where the
 * decision was made over the input file, the file is read again through `source`
 * first. The write lands only while the stored record holds
 * `expectedSharedSecret` and the change to it is still the one shown, and, with
 * `proposedAt`, while the kept proposal it answers is still stored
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
  { acceptable, before, exchangeFile, write }: ManagedTermsDecision,
  source: ManagedInputSource | undefined,
  expectedSharedSecret: string,
  proposedAt?: string,
): Promise<ManagedExchangeRecord> {
  if (!acceptable) throw new ManagedTermsDecisionRefusedError("columns");
  if (write.header !== undefined) {
    if (source === undefined)
      throw new ManagedTermsDecisionRefusedError("input-changed");
    const header = await readManagedInputHeader(source, before).catch(
      (cause: unknown) => {
        throw new ManagedTermsDecisionRefusedError("input-changed", { cause });
      },
    );
    if (!sameManagedInputHeader(header, write.header))
      throw new ManagedTermsDecisionRefusedError("input-changed");
  }
  return persistManagedExchangeTermsChange(
    id,
    write,
    expectedSharedSecret,
    exchangeFile,
    proposedAt,
  );
}
