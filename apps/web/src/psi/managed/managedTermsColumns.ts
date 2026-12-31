/**
 * This party's own cleaning under a partner's changed terms, and what a terms
 * change reads of the input file (docs/spec/MANAGED_EXCHANGE_RUNS.md, "The
 * columns a terms change matches on"). Pure: the file is read by
 * {@link ./managedInputHandle.ts}, and the decision over the result is
 * {@link ./managedTermsDecision.ts}.
 */

import {
  bestDateInputFormats,
  createDateFormatInferrer,
  statedDateInputFormat,
} from "@alcove/standardization/date";
import {
  dateOfBirthParseSteps,
  getDefaultStandardization,
} from "@alcove/standardization/builtInStandardization";
import {
  inferMetadata,
  linkageDateOfBirthColumn,
} from "@alcove/linkage-terms/metadata";
import {
  matchedFieldColumns,
  runPipeline,
} from "@alcove/standardization/standardization";
import { canonicalString } from "@alcove/document-schema/canonical";
import { linkageKeyFieldNames } from "@alcove/linkage-terms/linkageTermsSchema";
import { partnerBoundTerms } from "@alcove/exchange/linkageTermsNegotiation";

import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  Standardization,
  StandardizationStep,
} from "@alcove/linkage-terms/standardizationSchema";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { Metadata } from "@alcove/linkage-terms/metadata";

/** A field whose dates a terms change matches on, the column it reads them
 * from, and the cleaning that parses them there. */
export interface ManagedDateRead {
  field: string;
  column: string;
  steps: ReadonlyArray<StandardizationStep>;
}

/** The layouts that parse the most of a {@link ManagedDateRead}'s dates, the
 * one its steps state first where it is among them; none where no layout
 * parses any. */
export interface ManagedDateFormats extends ManagedDateRead {
  formats: ReadonlyArray<string>;
}

/** What a terms change reads of the input file: no value of it. */
export interface ManagedInputHeader {
  /** The header's column names, in file order. */
  columns: ReadonlyArray<string>;
  /** The `parse_date` layout of the column dates of birth are matched on,
   * absent where there is none or its values show none. */
  dateInputFormat?: string;
  /** The layouts each date the new terms match on can be read under, once the
   * review reads them. */
  dates?: ReadonlyArray<ManagedDateFormats>;
}

/**
 * The metadata a run over a file with `columns` resolves its columns by: the
 * document's own, or, where it declares none, the one inferred from the header.
 *
 * @throws {UsageError} where it is inferred and a column has no name.
 */
export function managedMetadataOver(
  metadata: Metadata | undefined,
  columns: ReadonlyArray<string>,
): Metadata {
  return metadata ?? inferMetadata([...columns], []);
}

/** Whether a file with `columns` has none of the columns the exchange matches
 * on, so the exchange could not have run over it. */
export function noMatchingColumnIn(
  { metadata, standardization }: ExchangeSpec,
  columns: ReadonlyArray<string>,
): boolean {
  return !(
    managedMetadataOver(metadata, columns).some(
      ({ name, role }) => role === "linkage" && columns.includes(name),
    ) || standardization?.some(({ input }) => columns.includes(input)) === true
  );
}

/** The column of a file with `columns` whose values a terms change reads a
 * date layout from. A column with no name is passed over. */
export function managedDateColumn(
  { metadata }: ExchangeSpec,
  columns: ReadonlyArray<string>,
): string | undefined {
  const named = columns.filter((name) => name !== "");
  return linkageDateOfBirthColumn(managedMetadataOver(metadata, named))?.name;
}

/**
 * The {@link ManagedInputHeader} of a file with `columns`, `datesOf` giving the
 * values of its {@link managedDateColumn}, of which it keeps none. The layout is
 * the one a run infers, except that one the exchange's cleaning states for the
 * column is kept where it reads as many of the values: a day of 12 or under
 * fits two layouts.
 */
export function managedInputHeaderOf(
  exchangeFile: ExchangeSpec,
  columns: ReadonlyArray<string>,
  datesOf: (column: string) => Iterable<string>,
): ManagedInputHeader {
  const column = managedDateColumn(exchangeFile, columns);
  if (column === undefined) return { columns };
  const sample: Array<string> = [];
  const inferrer = createDateFormatInferrer();
  for (const value of datesOf(column)) {
    sample.push(value);
    if (!inferrer.add(value)) break;
  }
  const { format: inferred, scanned, unparsed } = inferrer.result();
  const readUnder = (format: string): number => {
    const steps = dateOfBirthParseSteps(format);
    return sample.filter(
      (value) => value.trim() !== "" && runPipeline(value, steps) !== null,
    ).length;
  };
  const stated = layoutStatedFor(exchangeFile.standardization, column);
  const dateInputFormat =
    stated !== undefined &&
    (inferred === undefined || readUnder(stated) >= scanned - unparsed)
      ? stated
      : inferred;
  return {
    columns,
    ...(dateInputFormat !== undefined && { dateInputFormat }),
  };
}

/** The layout the cleaning of `column` in `cleaning` first states. */
function layoutStatedFor(
  cleaning: Standardization | undefined,
  column: string,
): string | undefined {
  return statedDateInputFormat(
    (cleaning ?? [])
      .filter(({ input }) => input === column)
      .flatMap(({ steps }) => steps ?? []),
  );
}

/** The {@link ManagedDateFormats} of `read` over the `values` of its column,
 * among the usual layouts and those `exchangeFile` states for any field. */
export function managedDateFormatsOf(
  { standardization }: ExchangeSpec,
  read: ManagedDateRead,
  values: Iterable<string>,
): ManagedDateFormats {
  const stated = (standardization ?? []).flatMap(
    ({ steps }) => statedDateInputFormat(steps ?? []) ?? [],
  );
  return { ...read, formats: bestDateInputFormats(read.steps, values, stated) };
}

/** Whether two reads of the input file found the same columns and the same
 * date layouts. */
export function sameManagedInputHeader(
  a: ManagedInputHeader,
  b: ManagedInputHeader,
): boolean {
  return (
    a.dateInputFormat === b.dateInputFormat &&
    JSON.stringify([a.columns, a.dates ?? []]) ===
      JSON.stringify([b.columns, b.dates ?? []])
  );
}

/** Whether `after` matches on something `before` does not, or the reverse: its
 * linkage fields or keys are not the same. */
export function changesMatching(
  before: LinkageTerms,
  after: LinkageTerms,
): boolean {
  const matching = (terms: LinkageTerms) => {
    const { linkageFields, linkageKeys } = partnerBoundTerms(terms);
    return canonicalString({ linkageFields, linkageKeys });
  };
  return matching(before) !== matching(after);
}

/**
 * The cleaning the document `before` states once `terms` replace its own, or
 * `undefined` where it states none.
 *
 * An entry is kept as it is while its field keeps its name and type, and is
 * dropped otherwise. With `header`, a field the keys start to read and no kept
 * entry cleans gets the built-in cleaning of the column a run would read it
 * from: beside stated cleaning, a run matches on a field it does not state
 * uncleaned.
 */
export function managedCleaningUnder(
  before: ExchangeSpec,
  terms: LinkageTerms,
  header: ManagedInputHeader | undefined,
): Standardization | undefined {
  const { standardization, metadata, linkageTerms } = before;
  if (standardization === undefined || !changesMatching(linkageTerms, terms))
    return standardization;
  const typeBefore = typesByField(linkageTerms);
  const typeNow = typesByField(terms);
  const sameField = (name: string) =>
    typeNow.has(name) && typeNow.get(name) === typeBefore.get(name);
  const kept = standardization.filter(({ output }) => sameField(output));
  if (header === undefined) return kept;
  const cleaned = new Set(kept.map(({ output }) => output));
  const readBefore = fieldsRead(linkageTerms);
  const readNow = fieldsRead(terms);
  const added = getDefaultStandardization(
    managedMetadataOver(metadata, header.columns),
    terms,
    header,
  ).filter(
    ({ output }) =>
      !cleaned.has(output) &&
      readNow.has(output) &&
      !(sameField(output) && readBefore.has(output)),
  );
  return [...kept, ...added];
}

/**
 * The column name each of `fields` is found by, in a file with `columns` and
 * under `terms`, where a run takes its columns from the file. A field with no
 * such name is left out: one whose type another field a key reads has too,
 * since a name tells only the type, and one whose name would take a column from
 * another field.
 */
export function columnNamesFound(
  terms: LinkageTerms,
  columns: ReadonlyArray<string>,
  fields: ReadonlyArray<LinkageField>,
): Map<string, string> {
  const read = fieldsRead(terms);
  const readUnder = (names: ReadonlyArray<string>) =>
    matchedFieldColumns(
      managedMetadataOver(undefined, names),
      terms,
      undefined,
    );
  const before = readUnder(columns);
  const alone = fields.filter(
    ({ name, type }) =>
      !terms.linkageFields.some(
        (other) =>
          other.name !== name && other.type === type && read.has(other.name),
      ),
  );
  const after = readUnder([...columns, ...alone.map(({ type }) => type)]);
  if ([...before].some(([name, column]) => after.get(name) !== column))
    return new Map();
  return new Map(
    alone
      .filter(({ name, type }) => after.get(name) === type)
      .map(({ name, type }) => [name, type]),
  );
}

function typesByField({ linkageFields }: LinkageTerms): Map<string, string> {
  return new Map(linkageFields.map(({ name, type }) => [name, type]));
}

/** The fields a key of `terms` reads, for matching or in its condition. */
export function fieldsRead({ linkageKeys }: LinkageTerms): Set<string> {
  return new Set(linkageKeys.flatMap(linkageKeyFieldNames));
}
