/**
 * The one decision on a saved exchange's changed terms, whether a partner's came
 * in a terms update, were kept from a run, or stop an attended run, or this
 * party changed them itself: the document taking them on stores, the fields the
 * input file has no column for, and whether they may be accepted
 * (docs/spec/MANAGED_EXCHANGE_RUNS.md, "The columns a terms change matches on").
 */

import {
  disclosedColumnNames,
  missingDeclaredPayloadColumns,
  payloadSendStatedFromMetadata,
} from "@alcove/linkage-terms/metadata";
import { assertTermsRunnable } from "@alcove/exchange/exchange";
import { columnSettingsForInput } from "@alcove/standardization/columnSettings";
import { columnSending } from "@alcove/consent/termsChangeSummary";
import { decideLinkageTermsVerdict } from "@alcove/standardization/linkageSatisfiability";
import { matchedFieldColumns } from "@alcove/standardization/standardization";
import { termsTakenOnByRun } from "@alcove/exchange/protocolSetup";

import {
  changesMatching,
  fieldsRead,
  managedMetadataOver,
  sameManagedInputHeader,
} from "./managedTermsColumns";
import { applyManagedExchangeTermsChange } from "./managedRecordTerms";
import { managedDatesUnread } from "./managedTermsFieldChoices";
import { persistManagedExchangeTermsChange } from "./managedExchangeStore";
import { prepareManagedRerunExchange } from "./managedPreparedExchange";
import { readManagedInputHeader } from "./managedInputHandle";

import type {
  ManagedTermsChangeWrite,
  ManagedTermsOverInput,
} from "./managedRecordTerms";
import type { ColumnSending } from "@alcove/consent/termsChangeSummary";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LinkageField } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ManagedExchangeRecord } from "./managedExchangeRecord";
import type { ManagedInputHeader } from "./managedTermsColumns";
import type { ManagedInputSource } from "./managedInputHandle";
import type { TermsChange } from "@alcove/exchange/protocolSetup";
import type { UnsatisfiedFieldColumn } from "@alcove/standardization/linkageSatisfiability";

/** The record a run in progress reads, and its input file's header. */
export interface ManagedTermsRunInput {
  record: ManagedExchangeRecord;
  header: ManagedInputHeader;
}

/** A terms change applied between runs, or by a run it cannot continue. */
export type ManagedTermsApplyWrite = Exclude<
  ManagedTermsChangeWrite,
  { scope: "run" }
>;

/** Two documents of a saved exchange a terms change is shown between. */
export interface ManagedTermsChanged {
  /** What the change is made over, and this party's choices over it. */
  write: ManagedTermsOverInput | ManagedTermsApplyWrite;
  /** The document the exchange holds. */
  before: ExchangeSpec;
  /** The document accepting the change stores. */
  exchangeFile: ExchangeSpec;
}

/** What taking changed terms on does to a saved exchange. */
export interface ManagedTermsDecision extends ManagedTermsChanged {
  write: ManagedTermsApplyWrite;
  /** Whether the change cannot be decided on until the input file is read. */
  inputNeeded: boolean;
  /** Whether the dates of a column the operator chose are still to be read. */
  datesUnread: boolean;
  /** The fields a run would refuse the input file for, each beside the column
   * the exchange reads it from, where it names one. */
  missing: ReadonlyArray<UnsatisfiedFieldColumn>;
  /** The columns the exchange declares as sent that the input file does not
   * hold, which a run refuses it for too. */
  missingSent: ReadonlyArray<string>;
  /** The fields only a key's condition reads that a run finds no column for. It
   * counts every record as lacking them, so they do not keep the change from
   * being accepted. */
  withoutColumn: ReadonlyArray<LinkageField>;
  /** Whether the change may be taken on: a run under it takes the input file,
   * or it is a partner's and leaves what is matched on as it was. */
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
 * read, which a change of what is matched on needs, and any change of this
 * party's own. Nothing is written.
 *
 * A change is acceptable over a header only once the resulting document and the
 * header's columns pass the run's own preparation
 * ({@link prepareManagedRerunExchange}). It is given no row, and every column is
 * allowed to be blank, since only a row could show that one is not.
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
  const { linkageTerms } = exchangeFile;
  assertTermsRunnable(linkageTerms, exchangeFile);
  const own = write.scope === "own";
  const matching = own || changesMatching(before.linkageTerms, linkageTerms);
  const decision = {
    write: decided,
    before,
    exchangeFile,
    inputNeeded: matching && header === undefined,
    datesUnread: false,
    missing: [],
    missingSent: [],
    withoutColumn: [],
    acceptable: !matching,
  };
  if (!matching || header === undefined) return decision;
  const { metadata, standardization } = columnSettingsForInput(
    linkageTerms,
    exchangeFile,
    header.columns,
    [],
  );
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
  const missingSent = missingDeclaredPayloadColumns(resolved, header.columns);
  const datesUnread =
    managedDatesUnread(before, linkageTerms, header, write.choices, !own)
      .length > 0;
  const acceptable = fullySatisfied && missingSent.length === 0 && !datesUnread;
  if (acceptable)
    prepareManagedRerunExchange(
      { ...exchangeFile, allowedBlankColumns: [...header.columns] },
      [],
      [...header.columns],
    );
  const matched = matchedFieldColumns(resolved, linkageTerms, standardization);
  return {
    ...decision,
    datesUnread,
    missing,
    missingSent,
    withoutColumn: linkageTerms.linkageFields.filter(
      (field) =>
        read.has(field.name) &&
        !matched.has(field.name) &&
        !missing.some((unsupplied) => unsupplied.field === field),
    ),
    acceptable,
  };
}

/** What a run that goes on under `change` changes in the exchange it read,
 * shown as the command line's run shows the same change. It is not what
 * accepting writes: a partner's own duplicate setting, which the run keeps no
 * record of, is stated too. */
export function managedRunTermsChanged(
  { record, header }: ManagedTermsRunInput,
  change: Pick<TermsChange, "adoptedTerms" | "partnerTerms">,
): ManagedTermsChanged {
  const before = record.exchangeFile;
  return {
    write: { header },
    before,
    exchangeFile: {
      ...before,
      linkageTerms: termsTakenOnByRun(change),
      expectedPartnerDeduplicate: change.partnerTerms.deduplicate,
    },
  };
}

/** The columns of this party's that taking the terms on starts or stops
 * sending the partner, and those it sends either way. The choice of columns
 * stays as stored, and the terms' `output` and algorithm decide whether a run
 * sends them. */
export function managedSendingChange({
  before,
  exchangeFile,
  write,
}: ManagedTermsChanged): ColumnSending {
  const sentUnder = ({ linkageTerms, metadata }: ExchangeSpec) =>
    payloadSendStatedFromMetadata(linkageTerms)
      ? disclosedColumnNames(
          managedMetadataOver(metadata, write.header?.columns ?? []),
        )
      : [];
  return columnSending(sentUnder(before), sentUnder(exchangeFile));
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
 * Store the change `decision` shows, terms, columns and cleaning in one write.
 * Where the decision was made over the input file, the file is read again
 * through `source` first. The write lands only while the stored record holds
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
    const shown = write.header;
    const header = await readManagedInputHeader(
      source,
      before,
      () => shown.dates ?? [],
    ).catch((cause: unknown) => {
      throw new ManagedTermsDecisionRefusedError("input-changed", { cause });
    });
    if (!sameManagedInputHeader(header, shown))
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
