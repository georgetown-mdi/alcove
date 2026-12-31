/**
 * The changes to a saved exchange record's linkage terms: a partner's changed
 * terms, this party's own change to what is matched on, and the columns this
 * party sends.
 */

import {
  inferMetadataForEveryColumn,
  isDisclosedToPartner,
  termsStatingDeclaredPayloadSend,
  undeclaredColumnNames,
} from "@alcove/linkage-terms/metadata";
import {
  matchedFieldColumns,
  withCommonIdAsRowLabel,
} from "@alcove/standardization/standardization";
import { UsageError } from "@alcove/errors/errors";
import { canonicalString } from "@alcove/document-schema/canonical";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { matchingKeyUnavailableReason } from "@alcove/linkage-terms/matchingKeyAvailability";

import { z } from "zod";

import { applyDisclosure } from "../metadataEditing";

import { managedOwnSideUnder } from "./managedTermsFieldChoices";
import { parseManagedExchangeRecord } from "./managedExchangeRecord";
import { recentRunsOf } from "./managedRecordLastRun";

import type { ColumnMetadata, Metadata } from "@alcove/linkage-terms/metadata";
import type { DisclosureChoice } from "../metadataEditing";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ManagedExchangeRecord } from "./managedExchangeRecord";
import type { ManagedFieldChoice } from "./managedTermsFieldChoices";
import type { ManagedInputHeader } from "./managedTermsColumns";
import type { ManagedMatching } from "./managedMatchingEdit";
import type { MatchingKeyUnavailableReason } from "@alcove/linkage-terms/matchingKeyAvailability";
import type { TermsUpdate } from "@alcove/exchange-file/termsUpdate";

/**
 * Record the `payload.receive` a run filled from the partner's declared send
 * set into the record's terms, where they left it unset, so the next run holds
 * the partner to it. Everything else on the record is untouched, and the
 * result is re-validated through the schema. The input record is not mutated.
 *
 * @throws {Error} if the record's terms already state the list.
 * @throws {ZodError} if the resulting record is invalid.
 */
export function applyManagedExchangePayloadReceiveFill(
  record: ManagedExchangeRecord,
  columns: ReadonlyArray<string>,
): ManagedExchangeRecord {
  const terms = record.exchangeFile.linkageTerms;
  if (terms.payload?.receive !== undefined)
    throw new Error("the stored terms already state payload.receive");
  return parseManagedExchangeRecord({
    ...record,
    exchangeFile: {
      ...record.exchangeFile,
      linkageTerms: {
        ...terms,
        payload: {
          ...terms.payload,
          receive: columns.map((name) => ({ name })),
        },
      },
    },
  });
}

/**
 * How a record takes on changed linkage terms. The first three are a partner's,
 * mirroring the writes the command line makes (docs/CLI.md, "When your
 * partner's terms change", and `alcove terms apply`):
 *
 * - `run`: an attended run took the change on at the terms exchange and
 *   continues under `adoptedTerms` (@alcove/exchange's `TermsChange.adoptedTerms`), whose
 *   `payload.receive` follows the partner's send set; the `deduplicate` this
 *   party holds the partner to is left as it was, since the change is not to
 *   it.
 * - `apply`: the operator applied a change a run did not take on -- a stored
 *   proposal, or one the run could not continue under. The terms are derived
 *   from `partnerTerms` as an acceptance derives them, keeping this party's
 *   identity and `deduplicate` and mirroring the partner's `payload.send` into
 *   this party's `payload.receive`, and the partner is held to its stated
 *   `deduplicate`. A `lastRun` recording a refused
 *   terms change is dropped: the change it refused is the one applied, so a
 *   later visit has nothing left to answer.
 * - `update`: the operator applied a partner's terms update, as `alcove
 *   apply` writes one: as `apply` with the update's `linkageTerms`.
 * - `own`: this party changed what the exchange matches on. `matching` replaces
 *   those parts of the terms `before` states. The `deduplicate` it holds the
 *   partner to and a refused terms change stay, since neither is answered here.
 *
 * Every write but a `run`'s that changes what is matched on also sets this
 * party's own cleaning to the new terms, over the input file's `header`
 * ({@link managedCleaningUnder}), and stores the columns chosen.
 *
 * In every scope, a stored `includeMatchingKey` the new terms do not admit
 * (`matchingKeyUnavailableReason`) is dropped with the terms change
 * ({@link matchingKeyTurnedOffBy}), since the config parse refuses the key
 * beside those terms and the operator cannot clear it first.
 */
export type ManagedTermsChangeWrite =
  | { scope: "run"; adoptedTerms: LinkageTerms; partnerTerms: LinkageTerms }
  | ({ scope: "apply"; partnerTerms: LinkageTerms } & ManagedTermsOverInput)
  | ({ scope: "update"; update: TermsUpdate } & ManagedTermsOverInput)
  | ManagedOwnTermsWrite;

/** This party's own change, made to the document `before`. */
export type ManagedOwnTermsWrite = {
  scope: "own";
  before: ExchangeSpec;
  matching: ManagedMatching;
} & ManagedTermsOverInput;

/** What a write between runs is made over beside the new terms: what was
 * read of the input file, and this party's own choices over it. */
export interface ManagedTermsOverInput {
  header?: ManagedInputHeader;
  choices?: ReadonlyArray<ManagedFieldChoice>;
}

/**
 * Record changed linkage terms into the record's exchange file
 * ({@link ManagedTermsChangeWrite}); the connection, secret, and bookkeeping
 * are untouched. The result is
 * re-validated through the schema, and the input record is not mutated.
 *
 * @throws {UsageError} for an `apply` or `update` on a record whose terms
 *   name no identity for this party, or name one the terms cannot hold, or
 *   whose partner terms @alcove/standardization's `deriveAcceptedLinkageTerms` refuses.
 * @throws {ZodError} if the resulting record is invalid.
 */
export function applyManagedExchangeTermsChange(
  record: ManagedExchangeRecord,
  write: ManagedTermsChangeWrite,
): ManagedExchangeRecord {
  const current = record.exchangeFile;
  let exchangeFile: ExchangeSpec;
  if (write.scope === "run") {
    exchangeFile = { ...current, linkageTerms: write.adoptedTerms };
  } else if (write.scope === "own") {
    exchangeFile = withTermsOverInput(
      current,
      { ...current.linkageTerms, ...write.matching },
      write,
    );
  } else {
    const partnerTerms =
      write.scope === "update" ? write.update.linkageTerms : write.partnerTerms;
    const identity = current.linkageTerms.identity;
    if (identity === undefined)
      throw new UsageError(
        "this exchange's terms name no identity for this party, so your " +
          "partner's terms cannot be applied to it. Re-invite your partner.",
      );
    exchangeFile = {
      ...withTermsOverInput(
        current,
        deriveAcceptedLinkageTerms(
          partnerTerms,
          identity,
          current.linkageTerms.deduplicate,
        ),
        write,
      ),
      expectedPartnerDeduplicate: partnerTerms.deduplicate,
    };
  }
  if (
    exchangeFile.includeMatchingKey === true &&
    matchingKeyUnavailableReason(exchangeFile.linkageTerms) !== undefined
  )
    delete exchangeFile.includeMatchingKey;
  const next: ManagedExchangeRecord = { ...record, exchangeFile };
  if (
    write.scope !== "run" &&
    write.scope !== "own" &&
    record.lastRun?.failureKind === "terms-change"
  ) {
    next.recentRuns = [...recentRunsOf(record)];
    delete next.lastRun;
  }
  return parseManagedExchangeRecord(next);
}

/** `document` under `linkageTerms`, its columns and cleaning set to them. */
function withTermsOverInput(
  document: ExchangeSpec,
  linkageTerms: LinkageTerms,
  { header, choices }: ManagedTermsOverInput,
): ExchangeSpec {
  const { metadata, standardization } = managedOwnSideUnder(
    document,
    linkageTerms,
    header,
    choices,
  );
  return {
    ...document,
    linkageTerms,
    ...(metadata !== undefined ? { metadata } : {}),
    ...(standardization !== undefined ? { standardization } : {}),
  };
}

/**
 * Whether two exchange documents hold the same terms, this party's own columns
 * and cleaning, and the settings a terms change writes beside them: everything
 * a review of the change shows, whatever else the documents hold.
 */
export function sameManagedTermsDocument(
  a: ExchangeSpec,
  b: ExchangeSpec,
): boolean {
  const comparable = (document: ExchangeSpec): string => {
    const {
      linkageTerms,
      metadata,
      standardization,
      expectedPartnerDeduplicate,
      includeMatchingKey,
    } = document;
    return asStored({
      linkageTerms,
      metadata,
      standardization,
      expectedPartnerDeduplicate,
      includeMatchingKey,
    });
  };
  return comparable(a) === comparable(b);
}

/** Whether two sets of terms are the same but for the columns they send and
 * receive, which a save of the columns sent and a run set too. */
export function sameTermsBesideColumns(
  { payload: _a, ...a }: LinkageTerms,
  { payload: _b, ...b }: LinkageTerms,
): boolean {
  return asStored(a) === asStored(b);
}

/** One text for each value the store holds: a member stated as undefined is one
 * not stated. */
function asStored(value: object): string {
  // eslint-disable-next-line no-restricted-properties -- text this call serialized itself
  const stored: unknown = JSON.parse(JSON.stringify(value));
  return canonicalString(stored);
}

/**
 * Why a terms change turned off the matched-key column, or `undefined` where
 * it did not: `before` asked for the column and `after`, the document
 * {@link applyManagedExchangeTermsChange} wrote, does not, because its terms
 * leave this party no key to name.
 */
export function matchingKeyTurnedOffBy(
  before: ExchangeSpec,
  after: ExchangeSpec,
): MatchingKeyUnavailableReason | undefined {
  if (before.includeMatchingKey !== true || after.includeMatchingKey === true)
    return undefined;
  return matchingKeyUnavailableReason(after.linkageTerms);
}

/**
 * Why `write` would turn off `record`'s matched-key column
 * ({@link matchingKeyTurnedOffBy}), or `undefined` where it would not. A
 * write {@link applyManagedExchangeTermsChange} refuses turns nothing off:
 * its refusal is reported where the write is made.
 */
export function matchingKeyTurnedOffByWrite(
  record: ManagedExchangeRecord,
  write: ManagedTermsChangeWrite,
): MatchingKeyUnavailableReason | undefined {
  if (record.exchangeFile.includeMatchingKey !== true) return undefined;
  let applied: ManagedExchangeRecord;
  try {
    applied = applyManagedExchangeTermsChange(record, write);
  } catch (error) {
    if (error instanceof UsageError || error instanceof z.ZodError)
      return undefined;
    throw error;
  }
  return matchingKeyTurnedOffBy(record.exchangeFile, applied.exchangeFile);
}

/**
 * Whether the operator can choose which of this party's own columns an
 * exchange sends: the document declares its columns (`metadata`), and its
 * terms send the partner payload columns at all -- not a count-only exchange,
 * and not one whose `output` gives the partner no result.
 */
export function managedSentColumnsEditable(
  exchangeFile: ExchangeSpec,
): boolean {
  const { algorithm, output } = exchangeFile.linkageTerms;
  return (
    exchangeFile.metadata !== undefined &&
    algorithm !== "psi-c" &&
    output.shareWithPartner
  );
}

/**
 * The document's columns as the choice of what is sent takes them, each with
 * whether it is sent as stored. A column stored as `role: linkage` that no
 * linkage key reads is, here only, the record identifier where the run labels
 * the result's rows by it (a common ID that is the only declared ID), and else
 * a payload or ignored column. An ID column the document does not declare is
 * not seen. Empty where the document declares no columns.
 */
export function managedMetadataForSending(
  exchangeFile: ExchangeSpec,
): Metadata {
  const { metadata, linkageTerms, standardization } = exchangeFile;
  if (metadata === undefined) return [];
  const matched = new Set(
    matchedFieldColumns(metadata, linkageTerms, standardization).values(),
  );
  return withCommonIdAsRowLabel(
    metadata,
    metadata.map((column) => column.name),
    linkageTerms,
    standardization,
  ).map((column) =>
    column.role === "linkage" && !matched.has(column.name)
      ? applyDisclosure(
          column,
          isDisclosedToPartner(column) ? "payload" : "ignored",
        )
      : column,
  );
}

/**
 * The columns of an input file with the header `fileColumns` that the document
 * does not declare, each as an entry declaring it unsent, with the type setup
 * infers from its name. A column a standardization transform reads is matched
 * on while undeclared, so its entry has `role: linkage` and it is offered no
 * send choice ({@link sentColumnChoiceOffered}). An unnamed column has no entry.
 */
export function managedNewFileColumns(
  exchangeFile: ExchangeSpec,
  fileColumns: ReadonlyArray<string>,
): Metadata {
  const undeclared = undeclaredColumnNames(
    fileColumns,
    exchangeFile.metadata ?? [],
  ).filter((name) => name.length > 0);
  const matched = new Set(
    (exchangeFile.standardization ?? []).map(({ input }) => input),
  );
  // Names a read already kept, so no sanitized positions are stated.
  return inferMetadataForEveryColumn([...new Set(undeclared)], []).map(
    (column) =>
      applyDisclosure(column, matched.has(column.name) ? "match" : "ignored"),
  );
}

/**
 * Whether a column's send choice is the operator's to change here: a payload,
 * ignored, or record identifier column, as {@link managedMetadataForSending}
 * gives its role. One used to match is sent or not as stored.
 */
export function sentColumnChoiceOffered(column: ColumnMetadata): boolean {
  return (
    column.role === "payload" ||
    column.role === "ignored" ||
    column.role === "identifier"
  );
}

/**
 * The disclosure a `stored` column whose choice is offered takes when it is or
 * is not chosen to send: a record identifier, as `shown`, keeps the role it is
 * stored with, `identifier` or a common ID's `linkage`, and any other column is
 * sent as payload or ignored.
 */
function sentColumnDisclosure(
  stored: ColumnMetadata,
  shown: ColumnMetadata,
  sent: boolean,
): DisclosureChoice {
  if (shown.role !== "identifier") return sent ? "payload" : "ignored";
  if (stored.role === "linkage") return sent ? "match-sent" : "match";
  return sent ? "identifier-sent" : "identifier";
}

/**
 * Set whether each column `changes` names is sent to the partner, leaving
 * every other column as it is. The terms' `payload.send` is restated from the
 * edited metadata (`termsStatingDeclaredPayloadSend`), so the next run and a
 * terms update state the new set. The connection, secret, and bookkeeping are
 * untouched; the input record is not mutated.
 *
 * `newColumns` names the input file's columns the operator was shown as not
 * declared. One `changes` sends is declared first
 * ({@link managedNewFileColumns}); the rest stay undeclared.
 *
 * @throws {UsageError} where the exchange offers no column choice
 *   ({@link managedSentColumnsEditable}) or `changes` names a column it does
 *   not offer ({@link sentColumnChoiceOffered}).
 * @throws {ZodError} if the resulting record is invalid.
 */
export function applyManagedExchangeSentColumns(
  record: ManagedExchangeRecord,
  changes: ReadonlyMap<string, boolean>,
  newColumns: ReadonlyArray<string> = [],
): ManagedExchangeRecord {
  const current = record.exchangeFile;
  if (!managedSentColumnsEditable(current) || current.metadata === undefined)
    throw new UsageError(
      "this exchange's terms send your partner no columns, so there is no " +
        "column choice to change",
    );
  const added = managedNewFileColumns(current, newColumns).filter(
    (column) => changes.get(column.name) === true,
  );
  const offered = new Map(
    [...managedMetadataForSending(current), ...added]
      .filter(sentColumnChoiceOffered)
      .map((column) => [column.name, column]),
  );
  if ([...changes.keys()].some((name) => !offered.has(name)))
    throw new UsageError(
      "a changed column is one used to match, or one this exchange does not " +
        "declare; reload the page and choose again",
    );
  const metadata = [...current.metadata, ...added].map((column) => {
    const shown = offered.get(column.name);
    const sent = changes.get(column.name);
    return shown === undefined || sent === undefined
      ? column
      : applyDisclosure(column, sentColumnDisclosure(column, shown, sent));
  });
  return parseManagedExchangeRecord({
    ...record,
    exchangeFile: {
      ...current,
      metadata,
      linkageTerms: termsStatingDeclaredPayloadSend(
        current.linkageTerms,
        metadata,
      ),
    },
  });
}
