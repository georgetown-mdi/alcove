/**
 * This party's own columns and cleaning under changed terms, a partner's or its
 * own, with the columns the operator chose, and the line the page shows for each
 * field the new keys read (docs/spec/MANAGED_EXCHANGE_RUNS.md, "The columns a
 * terms change matches on").
 *
 * The choices are one state, at most one for each field and in no order: the
 * document is the stored one with all of them made at once. They fit where each
 * field a key reads is then read from the column chosen for it or, with none
 * chosen, from the one it was read from. A column is offered only where the
 * choices with that one among them fit.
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
import { columnSettingsForInput } from "@alcove/standardization/columnSettings";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { missingBlocks } from "@alcove/standardization/columnSettingsToSave";

import { applyDisclosure } from "../metadataEditing";

import {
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
  ManagedDateFormats,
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
  /** Set once the file no longer lets the column be read for the field. Such a
   * choice is only told of, until another is made for the field. */
  cleared?: true;
}

/** `choices` with `choice` in the place of its field's. A new column drops the
 * field's date layout, and a new layout keeps its column. */
export function withManagedFieldChoice(
  choices: ReadonlyArray<ManagedFieldChoice>,
  choice: ManagedFieldChoice,
): Array<ManagedFieldChoice> {
  const held = choices.find(({ field }) => field === choice.field);
  const made =
    choice.column === undefined && held?.cleared !== true
      ? { ...held, ...choice }
      : choice;
  return [...choices.filter((other) => other !== held), made];
}

/** This party's own blocks of the exchange document. */
export type ManagedOwnSide = Pick<ExchangeSpec, "metadata" | "standardization">;

/** The terms choices are made under, the file they are made over, and the
 * document as it is with none made. */
interface ChoiceContext {
  terms: LinkageTerms;
  header: ManagedInputHeader;
  columns: ReadonlySet<string>;
  own: ManagedOwnSide;
  /** The fields a key reads. */
  read: ReadonlySet<string>;
  /** The column each of them is read from under `own`. */
  reads: ReadonlyMap<string, string>;
  /** The columns of a document that declares none, worked out once for the
   * header. */
  inferred: Metadata | undefined;
}

function contextOf(
  before: ExchangeSpec,
  terms: LinkageTerms,
  header: ManagedInputHeader,
  datesAreUnread = false,
): ChoiceContext {
  const own = ownSideWithNoChoice(before, terms, header, datesAreUnread);
  const inferred =
    own.metadata === undefined
      ? managedMetadataOver(undefined, header.columns)
      : undefined;
  return {
    terms,
    header,
    columns: new Set(header.columns),
    own,
    read: fieldsRead(terms),
    reads: columnsRead({ terms, inferred }, own),
    inferred,
  };
}

/** This party's own blocks under `terms`, over the file `header` was read from,
 * before any choice: the stored ones, and the columns a run finds by their
 * names beside them, or for every field where `before` states neither block. */
function ownSideWithNoChoice(
  before: ExchangeSpec,
  terms: LinkageTerms,
  header: ManagedInputHeader,
  datesAreUnread: boolean,
): ManagedOwnSide {
  const { metadata } = before;
  if (metadata === undefined && before.standardization === undefined)
    return {
      metadata: columnsFoundInFile(before, terms, header),
      standardization: undefined,
    };
  const standardization = managedCleaningUnder(before, terms, header);
  return withColumnsFound(
    { metadata, standardization },
    terms,
    header,
    datesAreUnread,
  );
}

/** The columns a run under `terms` that finds every column of the file by its
 * name saves ({@link missingBlocks}). */
function columnsFoundInFile(
  { includeOwnColumns }: ExchangeSpec,
  terms: LinkageTerms,
  { columns }: ManagedInputHeader,
): Metadata {
  const metadata = managedMetadataOver(undefined, columns);
  const { add } = missingBlocks(
    terms,
    {
      stated: {},
      columnNames: columns,
      metadata,
      standardization: getDefaultStandardization(metadata, terms),
      found: { metadata: [], standardization: [] },
    },
    [],
    includeOwnColumns === "all",
  );
  return add.metadata ?? [];
}

/** `own` with the column a run finds by its name for each field it serves with
 * none ({@link columnSettingsForInput}). Beside stated cleaning, a date of birth
 * is read in the layout that fits its dates. Where these were not read its
 * column is left out, unless `datesAreUnread` says that the caller is to find
 * which dates to read. */
function withColumnsFound(
  own: ManagedOwnSide,
  terms: LinkageTerms,
  header: ManagedInputHeader,
  datesAreUnread: boolean,
): ManagedOwnSide {
  const { metadata, standardization } = own;
  const { found } = columnSettingsForInput(terms, own, header.columns, []);
  const entries = found.standardization.filter(
    (entry) =>
      datesAreUnread ||
      standardization === undefined ||
      statedDateInputFormat(entry.steps ?? []) === undefined ||
      datesRead(header, entry) !== undefined,
  );
  const columns = new Set(entries.map(({ input }) => input));
  return {
    metadata: metadata && [
      ...metadata,
      ...found.metadata.filter(({ name }) => columns.has(name)),
    ],
    standardization: standardization && [
      ...standardization,
      ...entries.map((entry) => {
        const layout = layoutsOf(header, entry).at(0);
        return layout === undefined ? entry : inLayout(entry, layout);
      }),
    ],
  };
}

/** The document with choices made, and the column each field is read from. */
interface ChoicesMade {
  own: ManagedOwnSide;
  reads: ReadonlyMap<string, string>;
  /** Whether each field is read from the column it should be. */
  fits: boolean;
}

/**
 * This party's own blocks once `terms` replace those `before` states: its
 * columns as stored and the cleaning {@link managedCleaningUnder} gives. Over
 * the file `header` was read from, the columns found by their names
 * ({@link ownSideWithNoChoice}) and then `choices` are added. A choice that no
 * longer fits the file is left out, which {@link managedFieldLines} says on its
 * line.
 */
export function managedOwnSideUnder(
  before: ExchangeSpec,
  terms: LinkageTerms,
  header: ManagedInputHeader | undefined,
  choices: ReadonlyArray<ManagedFieldChoice> = [],
): ManagedOwnSide {
  if (header === undefined)
    return {
      metadata: before.metadata,
      standardization: managedCleaningUnder(before, terms, header),
    };
  const context = contextOf(before, terms, header);
  return withChoices(context, fittingChoices(context, choices)).own;
}

/** `choices` with those that no longer fit the file marked cleared, for the
 * next choice to be made beside. One for a field no key reads has no line, and
 * stays as it is for when a key reads the field again. */
export function managedChoicesHeld(
  before: ExchangeSpec,
  terms: LinkageTerms,
  header: ManagedInputHeader,
  choices: ReadonlyArray<ManagedFieldChoice>,
): Array<ManagedFieldChoice> {
  const context = contextOf(before, terms, header);
  const fitting = fittingChoices(context, choices);
  return choices.map((choice) =>
    fitting.includes(choice) || !context.read.has(choice.field)
      ? choice
      : { ...choice, cleared: true },
  );
}

/** Those of `choices` the document can hold over this file: the ones naming a
 * column it has or, where these do not fit together, none that names one. */
function fittingChoices(
  context: ChoiceContext,
  choices: ReadonlyArray<ManagedFieldChoice>,
): Array<ManagedFieldChoice> {
  const possible = choices.filter(
    ({ field, column, cleared }) =>
      cleared === undefined &&
      context.read.has(field) &&
      (column === null
        ? readByConditionsAlone(context.terms, field)
        : column === undefined || context.columns.has(column)),
  );
  return withChoices(context, possible).fits
    ? possible
    : possible.filter(({ column }) => column === undefined);
}

/** The document with all of `choices` made at once. */
function withChoices(
  context: ChoiceContext,
  choices: ReadonlyArray<ManagedFieldChoice>,
): ChoicesMade {
  const { terms, own, read, reads } = context;
  const wanted = new Map<string, string | undefined>(
    [...read].map((name) => [name, reads.get(name)]),
  );
  for (const { field, column } of choices)
    if (column !== undefined) wanted.set(field, column ?? undefined);
  const moved = terms.linkageFields.filter(
    ({ name }) => read.has(name) && wanted.get(name) !== reads.get(name),
  );
  const standardization = cleaningWith(context, choices, wanted);
  return withNoneFound(
    context,
    moved.length === 0
      ? { own: { ...own, standardization }, reads, fits: true }
      : readingFrom(context, standardization, wanted, moved),
    new Set(
      choices.flatMap(({ field, column }) => (column === null ? [field] : [])),
    ),
  );
}

/** `made` with each column a run would find by its name for a field of `none`,
 * which the person says the file lacks, declared as not matched on. */
function withNoneFound(
  context: ChoiceContext,
  made: ChoicesMade,
  none: ReadonlySet<string>,
): ChoicesMade {
  const { metadata } = made.own;
  if (none.size === 0 || metadata === undefined) return made;
  const { found } = columnSettingsForInput(
    context.terms,
    made.own,
    context.header.columns,
    [],
  );
  const columns = new Set(
    found.standardization
      .filter(({ output }) => none.has(output))
      .map(({ input }) => input),
  );
  if (columns.size === 0) return made;
  const declared = found.metadata.filter(({ name }) => columns.has(name));
  return withNoneFound(
    context,
    {
      ...made,
      own: {
        ...made.own,
        metadata: [...metadata, ...declared.map(notMatchedOn)],
      },
    },
    none,
  );
}

/** The cleaning with `choices` made: the entry of each field read from another
 * column goes with it, and one read from none is dropped. */
function cleaningWith(
  context: ChoiceContext,
  choices: ReadonlyArray<ManagedFieldChoice>,
  wanted: ReadonlyMap<string, string | undefined>,
): Standardization | undefined {
  const { terms, header, own, reads } = context;
  if (own.standardization === undefined) return undefined;
  const chosen = new Map(choices.map((choice) => [choice.field, choice]));
  return terms.linkageFields.reduce((cleaning, field): Standardization => {
    const choice = chosen.get(field.name);
    if (choice === undefined) return cleaning;
    const column = wanted.get(field.name);
    const moves = column !== reads.get(field.name);
    if (column === undefined)
      return moves
        ? cleaning.filter(({ output }) => output !== field.name)
        : cleaning;
    const entry = moves
      ? movedEntry(context, wanted, field, column)
      : entryOf(own, field);
    if (entry === undefined) return cleaning;
    const layouts = layoutsOf(header, entry);
    const layout =
      layouts.find((name) => name === choice.dateInputFormat) ??
      (moves ? layouts.at(0) : undefined);
    return withEntry(
      cleaning,
      layout === undefined ? entry : inLayout(entry, layout),
    );
  }, own.standardization);
}

/**
 * The stored columns, changed as little as lets each field be read from the
 * column `wanted` gives it, beside `standardization`. Whether a column is sent
 * stays as it is. A document that declares no columns takes none.
 *
 * Each column a field moves to is tried in the forms {@link formsOf} gives, the
 * next one only where a field is still read wrongly; and a column a field moves
 * from is no longer matched on where a field would still be read from it.
 */
function readingFrom(
  context: ChoiceContext,
  standardization: Standardization | undefined,
  wanted: ReadonlyMap<string, string | undefined>,
  moved: ReadonlyArray<LinkageField>,
): ChoicesMade {
  const { own, read, reads } = context;
  const inUse = new Set(wanted.values());
  const left = new Set(
    moved
      .flatMap(({ name }) => reads.get(name) ?? [])
      .filter((column) => !inUse.has(column)),
  );
  const forms = new Map(
    own.metadata === undefined
      ? []
      : [...new Set(moved.flatMap(({ name }) => wanted.get(name) ?? []))].map(
          (column) => [
            column,
            formsOf(context, standardization, wanted, moved, column),
          ],
        ),
  );
  const unmatched = new Set<string>();
  const made = (): ChoicesMade => {
    const metadata = own.metadata && declaring(own.metadata, forms, unmatched);
    const after = columnsRead(context, { metadata, standardization });
    return {
      own: { metadata, standardization },
      reads: after,
      fits: [...read].every((name) => after.get(name) === wanted.get(name)),
    };
  };
  const nextForm = (column: string | undefined): boolean => {
    const rest = column === undefined ? undefined : forms.get(column);
    if (rest === undefined || rest.length < 2) return false;
    rest.shift();
    return true;
  };
  let tried = made();
  const changedFor = (name: string): boolean => {
    const from = tried.reads.get(name);
    const to = wanted.get(name);
    if (from === to) return false;
    if (from !== undefined && left.delete(from)) {
      unmatched.add(from);
      return true;
    }
    return nextForm(from) || nextForm(to);
  };
  while (!tried.fits) {
    if (![...read].some(changedFor)) return tried;
    tried = made();
  }
  for (const column of [...unmatched]) {
    unmatched.delete(column);
    const kept = made();
    if (kept.fits) tried = kept;
    else unmatched.add(column);
  }
  return tried;
}

function columnsRead(
  { terms, inferred }: Pick<ChoiceContext, "terms" | "inferred">,
  { metadata, standardization }: ManagedOwnSide,
): Map<string, string> {
  return matchedFieldColumns(
    metadata ?? inferred ?? [],
    terms,
    standardization,
  );
}

/** How the document can declare `column` for the `moved` fields it is `wanted`
 * for, the form that changes least first; `undefined` is not to declare it. A
 * column no one declared is declared where that changes nothing else, so the
 * stored columns name each one matched on. A field `standardization` has no
 * entry for finds its column by the type declared, so that type suits it. */
function formsOf(
  context: ChoiceContext,
  standardization: Standardization | undefined,
  wanted: ReadonlyMap<string, string | undefined>,
  moved: ReadonlyArray<LinkageField>,
  column: string,
): Array<ColumnMetadata | undefined> {
  const declared = context.own.metadata?.find(({ name }) => name === column);
  const readHere = (field: LinkageField) => wanted.get(field.name) === column;
  const byType = context.terms.linkageFields.filter(
    (field) =>
      readHere(field) && entryOf({ standardization }, field) === undefined,
  );
  const typed = [
    ...new Set(
      moved
        .filter(readHere)
        .map(
          (field) => sourceTypeOf(context, wanted, field, column) ?? field.type,
        ),
    ),
  ].map((type) =>
    matchedOn({
      ...(declared ?? { name: column, role: "linkage", isPayload: false }),
      type,
    }),
  );
  const forms =
    declared === undefined
      ? [...typed, undefined]
      : declared.role === "linkage"
        ? [declared, ...typed]
        : [...typed, matchedOn(declared)];
  return forms.filter((form) =>
    byType.every(
      ({ type }) =>
        form !== undefined && fieldSourceColumnTypes(type).includes(form.type),
    ),
  );
}

/** `metadata` with the first of each column's `forms`, and the `unmatched`
 * columns no longer matched on. */
function declaring(
  metadata: Metadata,
  forms: ReadonlyMap<string, ReadonlyArray<ColumnMetadata | undefined>>,
  unmatched: ReadonlySet<string>,
): Metadata {
  const named = new Set(metadata.map(({ name }) => name));
  return [
    ...metadata.map((column) =>
      unmatched.has(column.name)
        ? notMatchedOn(column)
        : (forms.get(column.name)?.at(0) ?? column),
    ),
    ...[...forms].flatMap(([name, [form]]) =>
      form === undefined || named.has(name) ? [] : [form],
    ),
  ];
}

function matchedOn(column: ColumnMetadata): ColumnMetadata {
  return applyDisclosure(
    column,
    isDisclosedToPartner(column) ? "match-sent" : "match",
  );
}

/** `column` no longer matched on, sent as before. */
function notMatchedOn(column: ColumnMetadata): ColumnMetadata {
  return applyDisclosure(
    column,
    isDisclosedToPartner(column) ? "payload" : "ignored",
  );
}

/** The type `column` is known to hold for `field`: the field's own, or the one
 * its values are derived from. A column another field reads whole is of that
 * field's type. */
function sourceTypeOf(
  { terms, own }: ChoiceContext,
  wanted: ReadonlyMap<string, string | undefined>,
  field: LinkageField,
  column: string,
): SemanticType | undefined {
  const known = new Set<SemanticType | undefined>([
    own.metadata?.find(({ name }) => name === column)?.type ??
      inferMetadataForEveryColumn([column], []).at(0)?.type,
    ...terms.linkageFields
      .filter(({ name }) => name !== field.name && wanted.get(name) === column)
      .map(({ type }) => type),
  ]);
  return fieldSourceColumnTypes(field.type)
    .reverse()
    .find((type) => known.has(type));
}

/** The stored cleaning of `field`, reading `column` instead. Built-in steps
 * that suit the old column's type and not the new one's become the ones that
 * do. A field read uncleaned stays so, and one read from nothing gets the
 * built-in cleaning. */
function movedEntry(
  context: ChoiceContext,
  wanted: ReadonlyMap<string, string | undefined>,
  field: LinkageField,
  column: string,
): StandardizationTransformation {
  const type = sourceTypeOf(context, wanted, field, column);
  const entry = entryOf(context.own, field);
  if (entry === undefined)
    return context.reads.has(field.name)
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

/** `cleaning` with `entry` in the place of its field's, or last. */
function withEntry(
  cleaning: Standardization,
  entry: StandardizationTransformation,
): Standardization {
  return cleaning.some(({ output }) => output === entry.output)
    ? cleaning.map((held) => (held.output === entry.output ? entry : held))
    : [...cleaning, entry];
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
const layoutsOf = (
  header: ManagedInputHeader,
  entry: StandardizationTransformation,
): ReadonlyArray<string> => datesRead(header, entry)?.formats ?? [];

/** What was read of the dates `entry` reads, where they were. */
const datesRead = (
  { dates }: ManagedInputHeader,
  { output, input }: StandardizationTransformation,
): ManagedDateFormats | undefined =>
  dates?.find(({ field, column }) => field === output && column === input);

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
  const context = contextOf(
    before,
    terms,
    { ...header, dates: undefined },
    true,
  );
  const fitting = fittingChoices(context, choices).map(
    ({ field, column }): ManagedFieldChoice => ({ field, column }),
  );
  const { own, reads } = withChoices(context, fitting);
  return terms.linkageFields.flatMap((field): Array<ManagedDateRead> => {
    if (field.type !== "date_of_birth") return [];
    const column = reads.get(field.name);
    if (column === undefined || !context.columns.has(column)) return [];
    const steps =
      own.standardization === undefined
        ? builtInEntry(terms, field, column, field.type).steps
        : entryOf(own, field)?.steps;
    return steps === undefined || statedDateInputFormat(steps) === undefined
      ? []
      : [{ field: field.name, column, steps }];
  });
}

/** The fields with a choice whose column's dates `header` was read without, or,
 * with `chosenAlone` false, every field whose dates it was read without. */
export function managedDatesUnread(
  before: ExchangeSpec,
  terms: LinkageTerms,
  header: ManagedInputHeader,
  choices: ReadonlyArray<ManagedFieldChoice> = [],
  chosenAlone = true,
): Array<string> {
  return managedDateReads(before, terms, header, choices)
    .filter(
      ({ field, column }) =>
        (!chosenAlone || choices.some((choice) => choice.field === field)) &&
        header.dates?.some(
          (held) => held.field === field && held.column === column,
        ) !== true,
    )
    .map(({ field }) => field);
}

/** How the dates of one line are read. */
export interface ManagedLineDates {
  /** The layout a run reads them under. */
  format: string;
  /** The layouts that read the most of them: none where no one layout reads
   * enough of the column, and without `format` where that one reads fewer. */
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
  /** What the operator chose for it, where that still fits the file. */
  chosen: ManagedFieldChoice | undefined;
  /** The column (`null` for none) or date layout chosen for it earlier that no
   * longer fits the file. */
  cleared?: { column: string | null } | { dateInputFormat: string };
  /** The file's columns it can be read from. */
  columnChoices: ReadonlyArray<string>;
  /** Whether the file has a column {@link columnChoices} leaves out. */
  columnsLeftOut: boolean;
  /** For a field only a key's condition reads: whether "not in my file" can be
   * chosen, or the column that would be read in its place. */
  notInFile?: { offered: true } | { readInstead: string };
  dates?: ManagedLineDates;
  /** Whether keys read it only to check that it is missing. */
  conditionOnly: boolean;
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
  const context = contextOf(before, terms, header);
  const fitting = fittingChoices(context, choices);
  const { own, reads } = withChoices(context, fitting);
  const readBefore = fieldsRead(before.linkageTerms);
  const typeBefore = new Map(
    before.linkageTerms.linkageFields.map(({ name, type }) => [name, type]),
  );
  const nameable = header.columns.filter(
    (name) => name !== "" && name.length <= MAX_NAME_LENGTH,
  );
  return terms.linkageFields
    .filter(({ name }) => context.read.has(name))
    .map((field): ManagedFieldLine => {
      const { name } = field;
      const withColumn = (choice: string | null): ChoicesMade =>
        withChoices(
          context,
          withManagedFieldChoice(fitting, { field: name, column: choice }),
        );
      const column = reads.get(name);
      const columnBefore = context.reads.get(name);
      const chosen = fitting.find((choice) => choice.field === name);
      const columnChoices = nameable.filter(
        (candidate) => withColumn(candidate).fits,
      );
      const conditionOnly = readByConditionsAlone(terms, name);
      const none = conditionOnly ? withColumn(null) : undefined;
      const readInstead = none?.reads.get(name) ?? column;
      const dates = datesOf(context, own, field, column);
      const cleared = clearedOf(
        choices.find((choice) => choice.field === name),
        chosen,
        dates,
      );
      return {
        field,
        column,
        inFile: column !== undefined && context.columns.has(column),
        toCheck:
          !readBefore.has(name) ||
          typeBefore.get(name) !== field.type ||
          columnBefore === undefined ||
          !context.columns.has(columnBefore),
        chosen,
        ...(cleared !== undefined && { cleared }),
        columnChoices,
        columnsLeftOut: header.columns.some(
          (candidate) => candidate !== "" && !columnChoices.includes(candidate),
        ),
        ...(none?.fits === true
          ? { notInFile: { offered: true as const } }
          : none !== undefined &&
            readInstead !== undefined && { notInFile: { readInstead } }),
        ...(dates !== undefined && { dates }),
        conditionOnly,
        labelledRecords:
          column !== columnBefore &&
          context.own.metadata?.find((declared) => declared.name === column)
            ?.role === "identifier",
      };
    });
}

/** What of `choice` is not among the choices made: its column where it is not
 * `chosen`, or its date layout where the column's dates no longer fit it. */
function clearedOf(
  choice: ManagedFieldChoice | undefined,
  chosen: ManagedFieldChoice | undefined,
  dates: ManagedLineDates | undefined,
): ManagedFieldLine["cleared"] {
  if (choice?.column !== undefined && chosen === undefined)
    return { column: choice.column };
  const layout = choice?.dateInputFormat;
  return layout === undefined ||
    dates === undefined ||
    dates.formats.includes(layout)
    ? undefined
    : { dateInputFormat: layout };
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
