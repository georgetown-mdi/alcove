/**
 * This party's own columns and cleaning under a partner's changed terms, with
 * the columns the operator chose, and the line the review shows for each field
 * the new keys read (docs/spec/MANAGED_EXCHANGE_RUNS.md, "The columns a terms
 * change matches on").
 *
 * A choice writes the one field it is for. It is taken only where every other
 * field is then read from the column it was, and is otherwise not offered.
 */

import {
  fieldSourceColumnTypes,
  matchedFieldColumns,
} from "@alcove/standardization/standardization";
import {
  inferMetadataForEveryColumn,
  isDisclosedToPartner,
} from "@alcove/linkage-terms/metadata";
import {
  statedDateInputFormat,
  withDateInputFormat,
} from "@alcove/standardization/date";
import { MAX_NAME_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { canonicalString } from "@alcove/document-schema/canonical";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";

import { applyDisclosure } from "../metadataEditing";

import {
  changesMatching,
  fieldsRead,
  managedCleaningUnder,
  managedMetadataOver,
} from "./managedTermsColumns";

import type { ColumnMetadata, Metadata } from "@alcove/linkage-terms/metadata";
import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  ManagedDateRead,
  ManagedInputHeader,
} from "./managedTermsColumns";
import type {
  Standardization,
  StandardizationTransformation,
} from "@alcove/linkage-terms/standardizationSchema";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { SemanticType } from "@alcove/linkage-terms/semanticType";

/** What the operator chose for one field. */
export interface ManagedFieldChoice {
  field: string;
  /** The column to read it from, `null` for none; absent where only the date
   * layout was chosen. */
  column?: string | null;
  /** The layout its dates are written in. */
  dateInputFormat?: string;
}

/** Whether an exchange can store a choice of column for one field alone. One
 * that stores neither its columns nor its cleaning finds both from the file at
 * each run, and an entry of either would stop that for every other field. */
export function managedColumnsChoosable({
  metadata,
  standardization,
}: ExchangeSpec): boolean {
  return metadata !== undefined || standardization !== undefined;
}

/** `choices` with `choice` made last. A new column drops the field's date
 * layout, and a new layout keeps its column. */
export function withManagedFieldChoice(
  choices: ReadonlyArray<ManagedFieldChoice>,
  choice: ManagedFieldChoice,
): Array<ManagedFieldChoice> {
  const held = choices.find(({ field }) => field === choice.field);
  return [
    ...choices.filter((other) => other !== held),
    choice.column === undefined ? { ...held, ...choice } : choice,
  ];
}

/** This party's own blocks of the exchange document. */
export type ManagedOwnSide = Pick<ExchangeSpec, "metadata" | "standardization">;

/** The terms a choice is made under, and the file it is made over. */
interface ChoiceContext {
  terms: LinkageTerms;
  header: ManagedInputHeader;
}

/**
 * This party's own blocks once `terms` replace those `before` states: its
 * columns as stored and the cleaning {@link managedCleaningUnder} gives, then,
 * over the file `header` was read from, each of `choices` in order. A choice
 * the document cannot hold is passed over.
 */
export function managedOwnSideUnder(
  before: ExchangeSpec,
  terms: LinkageTerms,
  header: ManagedInputHeader | undefined,
  choices: ReadonlyArray<ManagedFieldChoice> = [],
): ManagedOwnSide {
  const own: ManagedOwnSide = {
    metadata: before.metadata,
    standardization: managedCleaningUnder(before, terms, header),
  };
  if (header === undefined || !changesMatching(before.linkageTerms, terms))
    return own;
  const context = { terms, header };
  return choices.reduce(
    (held, choice) => withChoice(context, held, choice) ?? held,
    own,
  );
}

/** `own` with `choice` made, or `undefined` where it cannot be stored as
 * made. */
function withChoice(
  context: ChoiceContext,
  own: ManagedOwnSide,
  choice: ManagedFieldChoice,
): ManagedOwnSide | undefined {
  const { terms, header } = context;
  const field = terms.linkageFields.find(({ name }) => name === choice.field);
  if (field === undefined) return undefined;
  if (choice.column === null)
    return readByConditionsAlone(terms, field.name)
      ? withoutColumn(context, own, field).own
      : undefined;
  const readFrom = columnsRead(context, own).get(field.name);
  const column = choice.column ?? readFrom;
  if (column === undefined || !header.columns.includes(column))
    return undefined;
  const chosen = choice.dateInputFormat;
  if (column === readFrom) {
    if (chosen === undefined) return own;
    const entry = entryOf(own, field);
    if (entry === undefined || !layoutsOf(header, entry).includes(chosen))
      return undefined;
    return { ...own, standardization: withEntry(own, inLayout(entry, chosen)) };
  }
  if (own.standardization === undefined)
    return firstReading(
      context,
      own,
      columnsBinding(context, own, field, column),
      field,
      column,
    );
  const moved = movedEntry(context, own, field, column);
  const layouts = layoutsOf(header, moved);
  const layout =
    chosen !== undefined && layouts.includes(chosen) ? chosen : layouts.at(0);
  const standardization = withEntry(
    own,
    layout === undefined ? moved : inLayout(moved, layout),
  );
  return firstReading(
    context,
    own,
    columnsBinding(context, own, field, column).map((candidate) => ({
      ...candidate,
      standardization,
    })),
    field,
    column,
  );
}

/** `own` reading `field` from no column, or the column read in its place where
 * a document cannot say that. */
function withoutColumn(
  context: ChoiceContext,
  own: ManagedOwnSide,
  field: LinkageField,
): { own?: ManagedOwnSide; readInstead?: string } {
  const readFrom = columnsRead(context, own).get(field.name);
  if (readFrom === undefined) return { own };
  const standardization = own.standardization?.filter(
    ({ output }) => output !== field.name,
  );
  const candidates = [
    own.metadata,
    ...(own.metadata === undefined ? [] : [unmatched(own.metadata, readFrom)]),
  ].map((metadata): ManagedOwnSide => ({ metadata, standardization }));
  const found = firstReading(context, own, candidates, field, undefined);
  if (found !== undefined) return { own: found };
  const readInstead = columnsRead(context, candidates[candidates.length - 1]);
  return { readInstead: readInstead.get(field.name) ?? readFrom };
}

/** The first of `candidates` that reads `field` from `column` and every other
 * field a key reads from the column `own` does. */
function firstReading(
  context: ChoiceContext,
  own: ManagedOwnSide,
  candidates: ReadonlyArray<ManagedOwnSide>,
  field: LinkageField,
  column: string | undefined,
): ManagedOwnSide | undefined {
  const before = columnsRead(context, own);
  return candidates.find((candidate) => {
    const after = columnsRead(context, candidate);
    return [...fieldsRead(context.terms)].every(
      (name) =>
        after.get(name) === (name === field.name ? column : before.get(name)),
    );
  });
}

function columnsRead(
  { terms, header }: ChoiceContext,
  { metadata, standardization }: ManagedOwnSide,
): Map<string, string> {
  return matchedFieldColumns(
    managedMetadataOver(metadata, header.columns),
    terms,
    standardization,
  );
}

/** The forms `own` can take to read `field` from `column`, the one that changes
 * least first. Whether a column is sent stays as it is in each. A document that
 * declares no columns takes none. */
function columnsBinding(
  context: ChoiceContext,
  own: ManagedOwnSide,
  field: LinkageField,
  column: string,
): Array<ManagedOwnSide> {
  const { metadata, standardization } = own;
  if (metadata === undefined) return standardization === undefined ? [] : [own];
  const declared = metadata.find(({ name }) => name === column);
  const type = sourceTypeOf(context, own, field, column) ?? field.type;
  const matchedAs = (as: ColumnMetadata["type"]): ManagedOwnSide => ({
    standardization,
    metadata:
      declared === undefined
        ? [
            ...metadata,
            { name: column, type: as, role: "linkage", isPayload: false },
          ]
        : metadata.map((entry) =>
            entry === declared ? matchedOn({ ...entry, type: as }) : entry,
          ),
  });
  const forms = [
    ...(declared === undefined || declared.role === "linkage" ? [own] : []),
    matchedAs(type),
    ...(declared === undefined ? [] : [matchedAs(declared.type)]),
  ];
  // An undeclared column is declared where that changes nothing else, so the
  // stored columns name each one matched on.
  if (declared === undefined) forms.reverse();
  if (standardization !== undefined) return forms;
  const readFrom = columnsRead(context, own).get(field.name);
  return readFrom === undefined
    ? forms
    : [
        ...forms,
        ...forms.map((form) => ({
          ...form,
          metadata: unmatched(form.metadata ?? [], readFrom),
        })),
      ];
}

function matchedOn(column: ColumnMetadata): ColumnMetadata {
  return applyDisclosure(
    column,
    isDisclosedToPartner(column) ? "match-sent" : "match",
  );
}

/** `metadata` with the column `name` no longer matched on, sent as before. */
function unmatched(metadata: Metadata, name: string): Metadata {
  return metadata.map((column) =>
    column.name === name
      ? applyDisclosure(
          column,
          isDisclosedToPartner(column) ? "payload" : "ignored",
        )
      : column,
  );
}

/** The type `column` is known to hold for `field`: the field's own, or the one
 * its values are derived from. A column another field reads whole is of that
 * field's type. */
function sourceTypeOf(
  context: ChoiceContext,
  own: ManagedOwnSide,
  field: LinkageField,
  column: string,
): SemanticType | undefined {
  const read = columnsRead(context, own);
  const known = new Set<SemanticType | undefined>([
    own.metadata?.find(({ name }) => name === column)?.type ??
      inferMetadataForEveryColumn([column], []).at(0)?.type,
    ...context.terms.linkageFields
      .filter(({ name }) => name !== field.name && read.get(name) === column)
      .map(({ type }) => type),
  ]);
  return fieldSourceColumnTypes(field.type)
    .reverse()
    .find((type) => known.has(type));
}

/** The cleaning of `field` in `own`, reading `column` instead. Built-in steps
 * that suit the old column's type and not the new one's become the ones that
 * do. A field read uncleaned stays so, and one read from nothing gets the
 * built-in cleaning. */
function movedEntry(
  context: ChoiceContext,
  own: ManagedOwnSide,
  field: LinkageField,
  column: string,
): StandardizationTransformation {
  const type = sourceTypeOf(context, own, field, column);
  const entry = entryOf(own, field);
  if (entry === undefined)
    return columnsRead(context, own).has(field.name)
      ? { output: field.name, input: column }
      : builtInEntry(context.terms, field, column, type ?? field.type);
  const moved = { ...entry, input: column };
  if (type === undefined) return moved;
  const steps = canonicalString(entry.steps ?? []);
  const builtIn = fieldSourceColumnTypes(field.type).some(
    (from) =>
      from !== type &&
      canonicalString(
        builtInEntry(context.terms, field, column, from).steps ?? [],
      ) === steps,
  );
  return builtIn
    ? {
        ...moved,
        steps: builtInEntry(context.terms, field, column, type).steps,
      }
    : moved;
}

/** The built-in cleaning of `field` read from `column` as one of `type`, or an
 * entry that only binds the two where there is none. */
function builtInEntry(
  terms: LinkageTerms,
  field: LinkageField,
  column: string,
  type: SemanticType,
): StandardizationTransformation {
  return (
    getDefaultStandardization(
      [{ name: column, type, role: "linkage", isPayload: false }],
      { ...terms, linkageFields: [field] },
    ).at(0) ?? { output: field.name, input: column }
  );
}

function entryOf(
  { standardization }: ManagedOwnSide,
  { name }: LinkageField,
): StandardizationTransformation | undefined {
  return standardization?.find(({ output }) => output === name);
}

/** The cleaning of `own` with `entry` in the place of its field's, or last. */
function withEntry(
  { standardization = [] }: ManagedOwnSide,
  entry: StandardizationTransformation,
): Standardization {
  return standardization.some(({ output }) => output === entry.output)
    ? standardization.map((held) =>
        held.output === entry.output ? entry : held,
      )
    : [...standardization, entry];
}

function inLayout(
  entry: StandardizationTransformation,
  layout: string,
): StandardizationTransformation {
  const steps = entry.steps ?? [];
  return statedDateInputFormat(steps) === layout
    ? entry
    : { ...entry, steps: withDateInputFormat(steps, layout) };
}

/** The layouts the file's dates fit, where `entry` reads them. */
function layoutsOf(
  { dates }: ManagedInputHeader,
  { output, input }: StandardizationTransformation,
): ReadonlyArray<string> {
  return (
    dates?.find(({ field, column }) => field === output && column === input)
      ?.formats ?? []
  );
}

/** The fields a key matches on, its condition aside. */
function readByConditionsAlone(
  { linkageKeys }: LinkageTerms,
  field: string,
): boolean {
  return !linkageKeys.some(({ elements }) =>
    elements.some((element) => element.field === field),
  );
}

/** The dates of birth the new terms match on that the file has a column for,
 * and how each is read with its own choice of layout left out. */
export function managedDateReads(
  before: ExchangeSpec,
  terms: LinkageTerms,
  header: ManagedInputHeader,
  choices: ReadonlyArray<ManagedFieldChoice> = [],
): Array<ManagedDateRead> {
  const read = fieldsRead(terms);
  return terms.linkageFields.flatMap((field): Array<ManagedDateRead> => {
    if (field.type !== "date_of_birth" || !read.has(field.name)) return [];
    const own = managedOwnSideUnder(
      before,
      terms,
      { ...header, dates: undefined },
      choices.map((choice) =>
        choice.field === field.name && choice.column !== undefined
          ? { field: field.name, column: choice.column }
          : choice,
      ),
    );
    const column = columnsRead({ terms, header }, own).get(field.name);
    if (column === undefined || !header.columns.includes(column)) return [];
    const steps =
      own.standardization === undefined
        ? builtInEntry(terms, field, column, field.type).steps
        : entryOf(own, field)?.steps;
    return steps === undefined || statedDateInputFormat(steps) === undefined
      ? []
      : [{ field: field.name, column, steps }];
  });
}

/** How the dates of one line are read. */
export interface ManagedLineDates {
  /** The layout a run reads them under. */
  format: string;
  /** The layouts that read them as well, that one included; none where no date
   * was found in the column. */
  formats: ReadonlyArray<string>;
  /** Whether the document can hold another of them. */
  choosable: boolean;
}

/** One field the new keys read, and where the file supplies it. */
export interface ManagedFieldLine {
  field: LinkageField;
  /** The column a run reads it from, in the file or not. */
  column: string | undefined;
  inFile: boolean;
  /** Whether the change adds it, or it had no column in the file before any
   * choice. */
  toCheck: boolean;
  /** The file's columns it can be read from. */
  columnChoices: ReadonlyArray<string>;
  /** Whether the file has a column {@link columnChoices} leaves out. */
  columnsLeftOut: boolean;
  /** For a field only a key's condition reads: whether "not in my file" can be
   * chosen, or the column that would be read in its place. */
  notInFile?: { offered: true } | { readInstead: string };
  dates?: ManagedLineDates;
  /** Whether the column labelled the result's records until it was chosen
   * here. */
  labelledRecords: boolean;
}

/** The lines of a change to `terms`, over the file `header` was read from, with
 * `choices` made. */
export function managedFieldLines(
  before: ExchangeSpec,
  terms: LinkageTerms,
  header: ManagedInputHeader,
  choices: ReadonlyArray<ManagedFieldChoice> = [],
): Array<ManagedFieldLine> {
  const context = { terms, header };
  const read = fieldsRead(terms);
  const readBefore = fieldsRead(before.linkageTerms);
  const typeBefore = new Map(
    before.linkageTerms.linkageFields.map(({ name, type }) => [name, type]),
  );
  const own = managedOwnSideUnder(before, terms, header, choices);
  const columns = columnsRead(context, own);
  const unchosen = columnsRead(
    context,
    managedOwnSideUnder(before, terms, header),
  );
  const inFile = new Set(header.columns);
  const nameable = header.columns.filter(
    (name) => name !== "" && name.length <= MAX_NAME_LENGTH,
  );
  return terms.linkageFields
    .filter(({ name }) => read.has(name))
    .map((field): ManagedFieldLine => {
      const { name } = field;
      const others = managedOwnSideUnder(
        before,
        terms,
        header,
        choices.filter((choice) => choice.field !== name),
      );
      const column = columns.get(name);
      const columnBefore = unchosen.get(name);
      const columnChoices = nameable.filter(
        (candidate) =>
          withChoice(context, others, { field: name, column: candidate }) !==
          undefined,
      );
      const none = readByConditionsAlone(terms, name)
        ? withoutColumn(context, others, field)
        : undefined;
      const dates = datesOf(context, own, field, column);
      return {
        field,
        column,
        inFile: column !== undefined && inFile.has(column),
        toCheck:
          !readBefore.has(name) ||
          typeBefore.get(name) !== field.type ||
          columnBefore === undefined ||
          !inFile.has(columnBefore),
        columnChoices,
        columnsLeftOut: header.columns.some(
          (candidate) => candidate !== "" && !columnChoices.includes(candidate),
        ),
        ...(none !== undefined && {
          notInFile:
            none.readInstead === undefined
              ? { offered: true as const }
              : { readInstead: none.readInstead },
        }),
        ...(dates !== undefined && { dates }),
        labelledRecords:
          column !== columnBefore &&
          before.metadata?.find((declared) => declared.name === column)
            ?.role === "identifier",
      };
    });
}

function datesOf(
  { terms, header }: ChoiceContext,
  own: ManagedOwnSide,
  field: LinkageField,
  column: string | undefined,
): ManagedLineDates | undefined {
  const formats = header.dates?.find(
    (read) => read.field === field.name && read.column === column,
  )?.formats;
  if (column === undefined || formats === undefined) return undefined;
  const entry = entryOf(own, field);
  const format = statedDateInputFormat(
    (own.standardization === undefined
      ? builtInEntry(terms, field, column, field.type)
      : entry
    )?.steps ?? [],
  );
  if (format === undefined) return undefined;
  return own.standardization === undefined
    ? { format: formats.at(0) ?? format, formats, choosable: false }
    : { format, formats, choosable: true };
}
