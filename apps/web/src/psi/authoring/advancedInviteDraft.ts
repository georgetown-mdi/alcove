import {
  CONTACT_AND_LOCATION_FIELD_TYPES,
  DEFAULT_LINKAGE_RULE_SET,
  DEFAULT_PRECISION_FLOOR_SELECTION,
  authoredLinkageFields,
  getDefaultLinkageTerms,
  linkageTermsFromRuleSet,
} from "@alcove/standardization/builtInLinkageTerms";
import { columnValues, inferDateFormat } from "@alcove/standardization/date";
import {
  defaultStepsForType,
  getDefaultStandardization,
} from "@alcove/standardization/builtInStandardization";
import {
  inferMetadataForEveryColumn,
  linkageDateOfBirthColumn,
} from "@alcove/linkage-terms/metadata";
import { INVITATION_LIFETIME_SECONDS } from "@alcove/core/config/invitation";
import { fieldSourceColumnTypes } from "@alcove/standardization/standardization";
import { referencedLinkageFieldNames } from "@alcove/linkage-terms/linkageTermsSchema";

import {
  cleaningSettingsOf,
  transformationWithCleaningSettings,
} from "../standardizationAuthoring";
import { encodeKeyForComparison } from "../linkageComparison";
import { normalizeForEditor } from "../metadataEditing";

import {
  buildAdvancedTerms,
  columnlessConditionField,
} from "./advancedInviteTerms";
import { directionForOutput } from "./advancedInviteTypes";

import type {
  LinkageField,
  LinkageKey,
  LinkageKeyElement,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  Metadata,
  OwnColumnSelection,
} from "@alcove/linkage-terms/metadata";
import type { CSVRow } from "@alcove/csv/file";
import type { PrecisionFloorSelection } from "@alcove/standardization/builtInLinkageTerms";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

import type {
  AdvancedInviteDraft,
  AdvancedInviteSeed,
  DraftKey,
  ProfiledDateInputFormats,
} from "./advancedInviteTypes";

/**
 * The draft-editing operations for the advanced invitation editor: seeding a
 * draft from the inviter's columns, reconciling it against a metadata edit,
 * authoring linkage keys element-by-element (expert tier), and reconstructing
 * a draft from an imported terms document. Pure immutable edits -- no React,
 * no I/O. Building and validating the {@link LinkageTerms} a draft represents
 * are the sibling terms-mapping and validation modules.
 */

/**
 * The default standardization for a metadata/terms pair with the
 * `date_of_birth` pipeline's input format inferred from the operator's own
 * rows, rather than the fixed `MM/DD/YYYY` `getDefaultStandardization`
 * assumes. Needed here because the advanced path and the acceptor's
 * Prepare-data editor always supply an explicit standardization (unlike the
 * quick path, which lets the exchange infer), so without this a non-US date
 * file would silently parse with the wrong format. The format is that of the
 * column the exchange's own inference reads ({@link inferDateInputFormat}),
 * falling back to `MM/DD/YYYY`.
 *
 * The inferred format lives only in the local cleaning steps -- the
 * cross-party terms hold the field, not its cleaning -- so this never moves
 * the agreement bytes.
 */
export function defaultStandardizationForRows(
  metadata: Metadata,
  terms: LinkageTerms,
  rawRows: ReadonlyArray<CSVRow>,
  dateInputFormats?: ProfiledDateInputFormats,
): Standardization {
  return getDefaultStandardization(metadata, terms, {
    dateInputFormat: inferDateInputFormat(metadata, rawRows, dateInputFormats),
  });
}

/**
 * The types whose recommended cleaning the draft holds exactly while an enabled
 * key references the field: the matchable types the default terms declare no
 * field for, {@link CONTACT_AND_LOCATION_FIELD_TYPES} plus the street address
 * types, state and county. A common ID is cleaned whether or not a key reads it
 * ({@link withCommonIdColumnsBound}).
 */
const KEY_GATED_CLEANING_TYPES: ReadonlySet<string> = new Set([
  ...CONTACT_AND_LOCATION_FIELD_TYPES,
  "street_number",
  "street_name",
  "unit",
  "city",
  "state",
  "county",
] satisfies ReadonlyArray<LinkageField["type"]>);

/**
 * The inviter's recommended cleaning: {@link defaultStandardizationForRows}
 * widened past the fields `terms` declare to the
 * {@link KEY_GATED_CLEANING_TYPES} fields that `enabledKeys` reference.
 *
 * Without the widening, a key over one of those fields matches its
 * column RAW while the accepting party cleans the same field from the terms
 * that declare it once the key is on, and the two parties match almost
 * nothing.
 *
 * Gated on the ENABLED keys, not column presence, so a field no enabled key
 * references gets no cleaning and the guided path's cross-party hash does
 * not move; what guarantees a PERSISTED artifact's
 * cleaning matches its terms is the mint chokepoint (`generateInvitation`),
 * not this function.
 */
export function inviterDefaultStandardization(
  metadata: Metadata,
  terms: LinkageTerms,
  enabledKeys: ReadonlyArray<LinkageKey>,
  rawRows: ReadonlyArray<CSVRow> = [],
  dateInputFormats?: ProfiledDateInputFormats,
): Standardization {
  const declared = new Set(terms.linkageFields.map((field) => field.name));
  const referenced = referencedLinkageFieldNames(enabledKeys);
  const widened: LinkageTerms = {
    ...terms,
    linkageFields: [
      ...terms.linkageFields,
      ...authoredLinkageFields(metadata).filter(
        (field) =>
          KEY_GATED_CLEANING_TYPES.has(field.type) &&
          !declared.has(field.name) &&
          referenced.has(field.name),
      ),
    ],
  };
  return defaultStandardizationForRows(
    metadata,
    widened,
    rawRows,
    dateInputFormats,
  );
}

/** The transformations of `standardization` that read a common ID column for a
 * field `importedFields` does not declare: those
 * {@link withCommonIdColumnsBound} generated. */
function generatedCommonIds(
  standardization: Standardization,
  metadata: Metadata,
  importedFields: ReadonlyArray<LinkageField>,
): Standardization {
  const declared = new Set(importedFields.map(({ name }) => name));
  const columns = new Set(
    metadata.filter(isCommonIdColumn).map(({ name }) => name),
  );
  return standardization.filter(
    ({ output, input }) => columns.has(input) && !declared.has(output),
  );
}

/**
 * `standardization` with every `role: linkage` common ID column of `metadata`
 * read by a field, so each is named in the column grid and offered to the keys.
 *
 * Where the terms declare one common ID field and there is one such column,
 * type alone binds them. Otherwise an imported field (`importedFields`) reads
 * only the column `standardization` gives it, and one it gives none stays
 * unbound ({@link commonIdsToBind}), even where one field and one column are
 * left. A generated field no key of `keys` reads counts for nothing here, named
 * by a person or not: it goes where an imported field reads its column.
 *
 * A column no field then reads has a generated one, named `common_id`,
 * `common_id_2` and so on: never a name taken from the column, nor an imported
 * field's.
 */
function withCommonIdColumnsBound(
  standardization: Standardization,
  metadata: Metadata,
  importedFields: ReadonlyArray<LinkageField> = [],
  keys: ReadonlyArray<DraftKey> = [],
): Standardization {
  const imported = importedFields.filter(({ type }) => type === "common_id");
  const columns = metadata.filter(isCommonIdColumn).map(({ name }) => name);
  const keyed = referencedLinkageFieldNames(keys.map(({ key }) => key));
  const placeholders =
    imported.length === 0
      ? []
      : generatedCommonIds(standardization, metadata, importedFields).filter(
          ({ output }) => !keyed.has(output),
        );
  const bound = standardization.filter(
    (transformation) => !placeholders.includes(transformation),
  );
  const read = new Set(bound.map(({ input }) => input));
  const steps = defaultStepsForType("common_id");
  if (imported.length === 1 && columns.length === 1 && !read.has(columns[0])) {
    bound.push({ output: imported[0].name, input: columns[0], steps });
    read.add(columns[0]);
  }
  const taken = new Set([
    ...standardization.map(({ output }) => output),
    ...importedFields.map(({ name }) => name),
  ]);
  const nextName = (): string => {
    let name = "common_id";
    for (let n = 2; taken.has(name); n++) name = `common_id_${n}`;
    taken.add(name);
    return name;
  };
  return [
    ...bound,
    ...columns
      .filter((column) => !read.has(column))
      .map(
        (column) =>
          placeholders.find(({ input }) => input === column) ?? {
            output: nextName(),
            input: column,
            steps,
          },
      ),
  ];
}

/** The column each field reads that `standardization` gives a common ID column
 * of `metadata`: what it is for a common ID field to have a column, whatever
 * else of its name reads a column of another type. */
function commonIdColumnsByField(
  metadata: Metadata,
  standardization: Standardization,
): Map<string, string> {
  const columns = new Set(
    metadata.filter(isCommonIdColumn).map(({ name }) => name),
  );
  return new Map(
    standardization
      .filter(({ input }) => columns.has(input))
      .map(({ output, input }) => [output, input]),
  );
}

/** The imported common ID fields a key of `draft` reads that no column is
 * chosen for, and the columns no imported one reads to choose from; no field
 * while there is no such column. */
export function commonIdsToBind({
  standardization,
  metadata,
  importedLinkageFields = [],
  keys,
}: Pick<
  AdvancedInviteDraft,
  "standardization" | "metadata" | "importedLinkageFields" | "keys"
>): { fields: Array<LinkageField>; columns: Array<string> } {
  const imported = importedLinkageFields.filter(
    ({ type }) => type === "common_id",
  );
  const columnOf = commonIdColumnsByField(metadata, standardization);
  const read = new Set(imported.map(({ name }) => columnOf.get(name)));
  const columns = metadata
    .filter((column) => isCommonIdColumn(column) && !read.has(column.name))
    .map(({ name }) => name);
  const keyed = referencedLinkageFieldNames(keys.map(({ key }) => key));
  return {
    fields:
      columns.length === 0
        ? []
        : imported.filter(({ name }) => keyed.has(name) && !columnOf.has(name)),
    columns,
  };
}

/**
 * `draft` with its field `name` of {@link commonIdsToBind} read from `column`,
 * and the default common ID steps. The field generated for that column goes,
 * and the name typed for it, unless a key reads it
 * ({@link withCommonIdColumnsBound}). Each key the choice completes turns on
 * ({@link draftWithCompletedKeysOn}).
 */
export function draftWithCommonIdColumn(
  draft: AdvancedInviteDraft,
  name: string,
  column: string,
): AdvancedInviteDraft {
  const { metadata, importedLinkageFields } = draft;
  const left = commonIdsToBind(draft);
  if (
    !left.fields.some((field) => field.name === name) ||
    !left.columns.includes(column)
  )
    return draft;
  const standardization = withCommonIdColumnsBound(
    [
      ...draft.standardization,
      {
        output: name,
        input: column,
        steps: defaultStepsForType("common_id"),
      },
    ],
    metadata,
    importedLinkageFields,
    draft.keys,
  );
  return draftWithCompletedKeysOn(draft, {
    ...draft,
    standardization,
    commonIdNames: draft.commonIdNames?.filter(
      (entry) =>
        entry.column !== column ||
        standardization.some(({ output }) => output === entry.field),
    ),
  });
}

/** Whether the draft's columns give `key` every field it reads. */
function keyHasItsColumns(
  key: LinkageKey,
  {
    metadata,
    standardization,
    importedLinkageFields,
  }: Pick<
    AdvancedInviteDraft,
    "metadata" | "standardization" | "importedLinkageFields"
  >,
): boolean {
  return keyIsSupplyable(
    key,
    declarableFieldNames(metadata, standardization, importedLinkageFields),
    importedLinkageFields,
    metadata,
  );
}

/**
 * `after`, an edit of `before`, with each key turned on that the edit completes
 * by giving an imported common ID field its column, and the cleaning a
 * key-gated type in such a key needs
 * ({@link draftWithSeededKeyGatedCleaning}). Every other key keeps its state.
 */
function draftWithCompletedKeysOn(
  before: AdvancedInviteDraft,
  after: AdvancedInviteDraft,
): AdvancedInviteDraft {
  const had = commonIdColumnsByField(before.metadata, before.standardization);
  const has = commonIdColumnsByField(after.metadata, after.standardization);
  const given = (after.importedLinkageFields ?? []).filter(
    ({ name, type }) => type === "common_id" && !had.has(name) && has.has(name),
  );
  if (given.length === 0) return after;
  const completed = (key: LinkageKey): boolean => {
    const read = referencedLinkageFieldNames([key]);
    return (
      given.some(({ name }) => read.has(name)) &&
      !keyHasItsColumns(key, before) &&
      keyHasItsColumns(key, after)
    );
  };
  return draftWithSeededKeyGatedCleaning({
    ...after,
    keys: after.keys.map(({ key, enabled }) => ({
      key,
      enabled: enabled || completed(key),
    })),
  });
}

function isCommonIdColumn({ type, role }: Metadata[number]): boolean {
  return type === "common_id" && role === "linkage";
}

/** The keys of a draft key list that are turned on -- the set that decides
 * which fields the emitted terms declare, and so which cleaning the draft may
 * hold. */
function enabledLinkageKeys(keys: ReadonlyArray<DraftKey>): Array<LinkageKey> {
  return keys.filter((entry) => entry.enabled).map((entry) => entry.key);
}

/**
 * The date-of-birth input format the recommended cleaning parses with, for the
 * column @alcove/linkage-terms's {@link linkageDateOfBirthColumn} selects from `metadata` -- the
 * column the exchange infers from -- or `undefined` (the `MM/DD/YYYY` default)
 * when there is no such column or its layout cannot be inferred.
 *
 * Inferred from that column's `rawRows` values or, when `dateInputFormats` is
 * given (the console, which holds no rows), looked up there by the column's
 * name. Either way a retyped column is parsed with its own format, never the
 * format of the column a seed or profile first chose.
 */
export function inferDateInputFormat(
  metadata: Metadata,
  rawRows: ReadonlyArray<CSVRow>,
  dateInputFormats?: ProfiledDateInputFormats,
): string | undefined {
  const dobColumn = linkageDateOfBirthColumn(metadata);
  if (dobColumn === undefined) return undefined;
  return dateInputFormats !== undefined
    ? dateInputFormats.get(dobColumn.name)
    : inferDateFormat(columnValues(rawRows, dobColumn.name));
}

/**
 * The per-column date-of-birth input formats the console's server-side profile
 * reports, inferred here from rows in memory: each column's format as
 * {@link inferDateFormat} reads its values, for every column it infers one for.
 * A seed or reconciliation handed these and no rows equals one handed the rows,
 * whichever column the operator binds as the date of birth.
 */
export function dateInputFormatsForColumns(
  columns: ReadonlyArray<string>,
  rawRows: ReadonlyArray<CSVRow>,
): ProfiledDateInputFormats {
  const formats = new Map<string, string>();
  for (const column of columns) {
    const format = inferDateFormat(columnValues(rawRows, column));
    if (format !== undefined) formats.set(column, format);
  }
  return formats;
}

/**
 * Seed an editor session from the inviter's identity, CSV columns, and parsed
 * rows. Terms are the metadata-aware defaults (`getDefaultLinkageTerms` over
 * {@link inferMetadataForEveryColumn}), so only keys the columns can satisfy are
 * present, all on ({@link offerableDraftKeys}). Calling this again is the
 * "Reset to defaults" action. `rawRows` defaults to empty (yielding the `MM/DD/YYYY`
 * date default); profiled `dateInputFormats`
 * ({@link dateInputFormatsForColumns}) stand in for the rows.
 */
export function seedAdvancedInvite(
  identity: string,
  columns: Array<string>,
  rawRows: ReadonlyArray<CSVRow> = [],
  dateInputFormats?: ProfiledDateInputFormats,
): { draft: AdvancedInviteDraft; seed: AdvancedInviteSeed } {
  // Normalized so the collapsed disclosure control opens on a faithful diagonal
  // (an inferred identifier column is not silently disclosed). Normalization only
  // re-derives isPayload from role, so the offerable key set -- which
  // getDefaultLinkageTerms derives from the `role: linkage` column TYPES -- is
  // unchanged by it.
  const metadata = normalizeForEditor(inferMetadataForEveryColumn(columns, []));
  const terms = getDefaultLinkageTerms(identity, metadata);
  return {
    draft: {
      identity,
      lifetimeSeconds: INVITATION_LIFETIME_SECONDS,
      // The default is the symmetric both-receive exchange, matching the quick
      // path and getDefaultLinkageTerms' output.
      outputDirection: "both",
      // Taken from the recommended terms (psi / no-dedup), so a fresh draft opens
      // on the identifier-revealing algorithm and one-to-one matching; a
      // deduplicating exchange is chosen at the control rather than defaulted to.
      algorithm: terms.algorithm,
      deduplicate: terms.deduplicate,
      // The default strategy (`cascade`).
      linkageStrategy: terms.linkageStrategy,
      metadata,
      ...seededKeysAndCleaning(identity, metadata, rawRows, dateInputFormats),
    },
    seed: { terms, metadata, columns },
  };
}

/**
 * The keys, cleaning and built-in rule choice a new invitation's draft
 * starts with for `metadata` ({@link seedAdvancedInvite}): the built-in keys
 * these columns supply at {@link DEFAULT_PRECISION_FLOOR_SELECTION}, all on,
 * and the recommended per-type cleaning, with the date-of-birth format
 * inferred from the rows. authoredLinkageFields over that cleaning reproduces
 * the one-field-per-type set, except that it holds a field for each common ID
 * column, which no built-in key reads. The built terms filter it to the fields
 * the enabled keys reference, which is getDefaultLinkageTerms' field set, so
 * the terms equal the quick path's (the inferred format lives only in the local
 * steps, which the terms do not hold).
 */
function seededKeysAndCleaning(
  identity: string,
  metadata: Metadata,
  rawRows: ReadonlyArray<CSVRow>,
  dateInputFormats: ProfiledDateInputFormats | undefined,
): Pick<
  AdvancedInviteDraft,
  "keys" | "standardization" | "precisionFloorSelection"
> {
  const keys = newInvitationKeys(identity, metadata);
  return {
    standardization: withCommonIdColumnsBound(
      inviterDefaultStandardization(
        metadata,
        getDefaultLinkageTerms(identity, metadata),
        enabledLinkageKeys(keys),
        rawRows,
        dateInputFormats,
      ),
      metadata,
    ),
    keys,
    precisionFloorSelection: DEFAULT_PRECISION_FLOOR_SELECTION,
  };
}

/**
 * What the guided key list offers for `metadata` under `selection`: the
 * built-in keys that selection picks and the columns can supply, ON. Each
 * entry's `enabled` is the flag a key arrives with when first offered;
 * {@link reconcileKeys} keeps the operator's own flag for a key already in the
 * draft.
 */
function offerableDraftKeys(
  identity: string,
  metadata: Metadata,
  selection: PrecisionFloorSelection,
): Array<DraftKey> {
  return linkageTermsFromRuleSet(
    DEFAULT_LINKAGE_RULE_SET,
    identity,
    metadata,
    selection,
  ).linkageKeys.map((key) => ({ key, enabled: true }));
}

/** The keys a new invitation for `metadata` starts with
 * ({@link seededKeysAndCleaning}). */
function newInvitationKeys(
  identity: string,
  metadata: Metadata,
): Array<DraftKey> {
  return offerableDraftKeys(
    identity,
    metadata,
    DEFAULT_PRECISION_FLOOR_SELECTION,
  );
}

/**
 * Whether the built-in catalog offers `draft` any key at its built-in rule
 * choice: false for a draft whose columns supply none of the keys that
 * selection picks, and for a draft built from a terms document.
 */
export function draftHasOfferedKeys(draft: AdvancedInviteDraft): boolean {
  return (
    draft.precisionFloorSelection !== undefined &&
    offerableDraftKeys(
      draft.identity,
      draft.metadata,
      draft.precisionFloorSelection,
    ).length > 0
  );
}

/** `offered` in its own order, each key `prevKeys` already lists keeping the
 * enabled flag set on it there. Matched by the canonical encoding, as
 * {@link reconcileKeys} matches. */
function offeredKeysKeepingFlags(
  prevKeys: ReadonlyArray<DraftKey>,
  offered: Array<DraftKey>,
): Array<DraftKey> {
  const flagByEncoding = new Map<string, boolean>();
  for (const entry of prevKeys) {
    const encoded = encodeKeyForComparison(entry.key);
    if (encoded !== null) flagByEncoding.set(encoded, entry.enabled);
  }
  return offered.map((entry) => {
    const encoded = encodeKeyForComparison(entry.key);
    const enabled = encoded === null ? undefined : flagByEncoding.get(encoded);
    return enabled === undefined ? entry : { ...entry, enabled };
  });
}

/** `draft` with `keys` in place of its own, and the cleaning a phone, email or
 * ZIP key holds following them. */
function draftWithKeys(
  draft: AdvancedInviteDraft,
  keys: Array<DraftKey>,
): AdvancedInviteDraft {
  return {
    ...draft,
    keys,
    standardization: keyGatedCleaningForKeys(
      draft.standardization,
      draft.metadata,
      draft.identity,
      enabledLinkageKeys(keys),
    ),
  };
}

/**
 * Reseed the guided keys from the built-in catalog at `selection`: every key
 * it picks that these columns supply, in the catalog's order. A key the list
 * already shows keeps the enabled flag set on it, and a key the selection adds
 * arrives ON.
 *
 * For the guided list only: the inviter session refuses it on a key set
 * written in the expert editor or loaded from a terms document
 * (`editorWithPrecisionFloorSelection`).
 */
export function draftWithPrecisionFloorSelection(
  draft: AdvancedInviteDraft,
  selection: PrecisionFloorSelection,
): AdvancedInviteDraft {
  return draftWithKeys(
    { ...draft, precisionFloorSelection: selection },
    offeredKeysKeepingFlags(
      draft.keys,
      offerableDraftKeys(draft.identity, draft.metadata, selection),
    ),
  );
}

/**
 * Whether a new invitation for `draft`'s columns would start with any
 * built-in key: whether {@link draftWithBuiltInKeys} has anything to replace
 * the keys with.
 */
export function draftOffersBuiltInKeys(draft: AdvancedInviteDraft): boolean {
  return draftHasOfferedKeys({
    ...draft,
    precisionFloorSelection: DEFAULT_PRECISION_FLOOR_SELECTION,
  });
}

/**
 * Replace the draft's keys, fields and cleaning with those a new invitation
 * starts with for its current columns ({@link seededKeysAndCleaning}): the
 * way back to the guided list from keys written in the expert editor or
 * loaded from a terms document. An imported document's field declarations
 * and the names typed for common IDs go with the keys; the columns and the
 * rest of the settings stay. Returns `draft` itself where the columns supply
 * no built-in key ({@link draftOffersBuiltInKeys}).
 */
export function draftWithBuiltInKeys(
  draft: AdvancedInviteDraft,
  rawRows: ReadonlyArray<CSVRow> = [],
  dateInputFormats?: ProfiledDateInputFormats,
): AdvancedInviteDraft {
  if (!draftOffersBuiltInKeys(draft)) return draft;
  const {
    importedLinkageFields: _importedLinkageFields,
    commonIdNames: _commonIdNames,
    ...kept
  } = draft;
  return {
    ...kept,
    ...seededKeysAndCleaning(
      draft.identity,
      draft.metadata,
      rawRows,
      dateInputFormats,
    ),
  };
}

/** Whether every key `draft` lists is one the built-in catalog declares,
 * whatever its order: true of a guided list, reordered or not, and false once
 * a key was added or changed in the expert editor. */
export function draftKeysAreBuiltIn(draft: AdvancedInviteDraft): boolean {
  const catalog = new Set(
    DEFAULT_LINKAGE_RULE_SET.linkageKeys.map((key) =>
      encodeKeyForComparison(key),
    ),
  );
  return draft.keys.every((entry) => {
    const encoded = encodeKeyForComparison(entry.key);
    return encoded !== null && catalog.has(encoded);
  });
}

/**
 * Swap in a freshly-edited column metadata and reconcile the draft's
 * standardization against it ({@link reconcileStandardization}), leaving the
 * list of linkage keys as it is. The metadata edit for an authored or imported key
 * set, where the template-driven {@link reconcileKeys} must not run -- it
 * would silently drop keys the operator authored or imported. The
 * standardization is still reconciled, so a column retype cannot leave a
 * stale transformation declaring a field whose type no longer matches its
 * column. A key stays on or off as it is, except one the edit completes
 * ({@link draftWithCompletedKeysOn}).
 */
export function setDraftMetadataKeepingKeys(
  draft: AdvancedInviteDraft,
  metadata: Metadata,
  rawRows: ReadonlyArray<CSVRow> = [],
  dateInputFormats?: ProfiledDateInputFormats,
): AdvancedInviteDraft {
  return draftWithCompletedKeysOn(draft, {
    ...draft,
    metadata,
    standardization: withCommonIdColumnsBound(
      reconcileStandardization(
        draft.standardization,
        draft.metadata,
        metadata,
        draft.identity,
        enabledLinkageKeys(draft.keys),
        rawRows,
        dateInputFormats,
      ),
      metadata,
      draft.importedLinkageFields,
      draft.keys,
    ),
  });
}

/**
 * Re-derive the editor's draft for a new column metadata: recomputes the
 * offerable key set ({@link offerableDraftKeys}) and reconciles it with the
 * current draft ({@link reconcileKeys}) -- offerable keys keep their enabled
 * flag and position, newly-offerable keys arrive at the offer's flag and
 * place, and keys no longer offerable drop. Reconciles the standardization
 * against the RECONCILED key set (not the draft's previous one), so a
 * key-gated type's cleaning follows the keys the edit leaves enabled. The
 * authored key set instead drives {@link setDraftMetadataKeepingKeys}, which
 * skips this template reconciliation.
 *
 * The reconciled cleaning then passes through
 * {@link keyGatedCleaningForKeys}, the same withdrawal
 * {@link draftWithKeyEnabled} runs when a key is turned off by hand: an
 * edit to a backbone column can drop an enabled key, and its cleaning
 * would otherwise outlive the key that minted it as an orphan card in the
 * data-prep workbench.
 */
export function setDraftMetadata(
  draft: AdvancedInviteDraft,
  metadata: Metadata,
  rawRows: ReadonlyArray<CSVRow> = [],
  dateInputFormats?: ProfiledDateInputFormats,
): AdvancedInviteDraft {
  const keys = reconcileKeys(
    draft.keys,
    offerableDraftKeys(
      draft.identity,
      metadata,
      draft.precisionFloorSelection ?? DEFAULT_PRECISION_FLOOR_SELECTION,
    ),
  );
  const enabledKeys = enabledLinkageKeys(keys);
  return {
    ...draft,
    metadata,
    keys,
    standardization: withCommonIdColumnsBound(
      keyGatedCleaningForKeys(
        reconcileStandardization(
          draft.standardization,
          draft.metadata,
          metadata,
          draft.identity,
          enabledKeys,
          rawRows,
          dateInputFormats,
        ),
        metadata,
        draft.identity,
        enabledKeys,
      ),
      metadata,
      draft.importedLinkageFields,
      keys,
    ),
  };
}

/**
 * Turn the key at `index` on or off and bring the cleaning a key-gated type
 * holds with it: a phone, email, street address, ZIP, state or county field
 * has its recommended pipeline exactly while an enabled key references it.
 * Turning on a key over such a field creates its cleaning (the data-prep
 * workbench's card appears with the key); turning off the last key over it
 * withdraws it.
 *
 * Only that type-named cleaning moves -- a transformation an imported
 * document's field name owns is never withdrawn this way -- and any other
 * type's cleaning is retained across a disable so re-enabling restores what
 * the operator authored.
 *
 * Custom steps on a key-gated type's transformation are discarded when its
 * key goes off and the recommended pipeline is re-derived when it comes back
 * on, because the accepting party derives that same pipeline from the terms
 * and a step only one side runs matches nothing.
 */
export function draftWithKeyEnabled(
  draft: AdvancedInviteDraft,
  index: number,
  enabled: boolean,
): AdvancedInviteDraft {
  return draftWithKeys(
    draft,
    draft.keys.map((entry, at) =>
      at === index ? { ...entry, enabled } : entry,
    ),
  );
}

/** Whether `transformation` is the cleaning an enabled key over a
 * {@link KEY_GATED_CLEANING_TYPES} field mints: bound to a `role: linkage`
 * column of such a type and named for that type, which is the field name the
 * built-in keys reference. Read from the input column rather than the output
 * name alone, so a field an imported document named for a type it is not
 * (declarations name and type fields independently) is not mistaken for it. */
function isKeyGatedTypeCleaning(
  transformation: Standardization[number],
  columnByName: ReadonlyMap<string, Metadata[number]>,
): boolean {
  const column = columnByName.get(transformation.input);
  return (
    column !== undefined &&
    column.role === "linkage" &&
    KEY_GATED_CLEANING_TYPES.has(column.type) &&
    transformation.output === column.type
  );
}

/** The standardization the enabled keys imply for the key-gated types:
 * `standardization` with such cleaning no enabled key references dropped, then
 * the recommended pipeline seeded for whatever the enabled keys do reference
 * ({@link seededKeyGatedCleaning}). */
function keyGatedCleaningForKeys(
  standardization: Standardization,
  metadata: Metadata,
  identity: string,
  enabledKeys: ReadonlyArray<LinkageKey>,
): Standardization {
  const columnByName = new Map(metadata.map((column) => [column.name, column]));
  const referenced = referencedLinkageFieldNames(enabledKeys);
  const kept = standardization.filter(
    (transformation) =>
      !isKeyGatedTypeCleaning(transformation, columnByName) ||
      referenced.has(transformation.output),
  );
  return seededKeyGatedCleaning(kept, metadata, identity, enabledKeys);
}

/**
 * `standardization` with the recommended pipeline added for each
 * {@link KEY_GATED_CLEANING_TYPES} field an enabled key references and no
 * transformation yet produces, derived exactly as the seed derives it
 * ({@link inviterDefaultStandardization}), so the key cleans its column the
 * way the accepting party -- deriving from the same terms -- cleans its own.
 *
 * Purely additive: never drops or rewrites a transformation the draft
 * already holds. Two of the three doors into such a key pass through here
 * -- the guided list's checkbox ({@link draftWithKeyEnabled}) and the
 * expert key editor ({@link draftWithSeededKeyGatedCleaning}); an imported
 * document reaches the same steps through its own reconstruction
 * ({@link standardizationForImportedTerms}), binding the document's field
 * names instead.
 */
function seededKeyGatedCleaning(
  standardization: Standardization,
  metadata: Metadata,
  identity: string,
  enabledKeys: ReadonlyArray<LinkageKey>,
): Standardization {
  const columnByName = new Map(metadata.map((column) => [column.name, column]));
  const produced = new Set(
    standardization.map((transformation) => transformation.output),
  );
  const additions = inviterDefaultStandardization(
    metadata,
    getDefaultLinkageTerms(identity, metadata),
    enabledKeys,
  ).filter(
    (transformation) =>
      isKeyGatedTypeCleaning(transformation, columnByName) &&
      !produced.has(transformation.output),
  );
  return additions.length === 0
    ? standardization
    : [...standardization, ...additions];
}

/**
 * Reconcile the draft's standardization against a freshly-edited metadata,
 * the standardization analogue of {@link reconcileKeys}. A transformation is
 * kept when its input column is still present, `role: linkage`, and of the
 * same semantic type it had before the edit, and dropped when its column was
 * removed, re-roled off linkage, or retyped -- so a stale transformation
 * never cleans a column the pipeline would refuse to bind, nor declares a field
 * whose type no longer matches its column. The type change is read from
 * `prevMetadata` versus `metadata`, not from the transformation's `output`
 * name, so a field named unlike its type is judged by its column alone. A
 * semantic type the kept set no longer covers gains the recommended default
 * cleaning. With no edits this returns the unchanged default standardization.
 */
function reconcileStandardization(
  prev: Standardization,
  prevMetadata: Metadata,
  metadata: Metadata,
  identity: string,
  enabledKeys: ReadonlyArray<LinkageKey>,
  rawRows: ReadonlyArray<CSVRow>,
  dateInputFormats?: ProfiledDateInputFormats,
): Standardization {
  const columnByName = new Map(metadata.map((column) => [column.name, column]));
  const prevTypeByName = new Map(
    prevMetadata.map((column) => [column.name, column.type]),
  );
  const kept = prev.filter((transformation) => {
    const column = columnByName.get(transformation.input);
    if (column === undefined || column.role !== "linkage") return false;
    const prevType = prevTypeByName.get(transformation.input);
    return prevType === undefined || prevType === column.type;
  });
  // Typed by the field each transformation declares rather than its input
  // column, so an ssn4 field derived from an ssn column covers ssn4, not ssn.
  const fieldTypeByOutput = (standardization: Standardization) =>
    new Map(
      authoredLinkageFields(metadata, standardization).map((field) => [
        field.name,
        field.type,
      ]),
    );
  const keptFieldTypes = fieldTypeByOutput(kept);
  const coveredTypes = new Set(
    kept
      .map((transformation) => keptFieldTypes.get(transformation.output))
      .filter((type) => type !== undefined),
  );
  // Default cleaning for a present type the kept set does not cover. Derived the
  // same way the seed is (inviterDefaultStandardization over the metadata's default
  // terms), so a newly-typed column gains exactly the recommended per-type pipeline
  // -- including the row-inferred date format for a column just retyped to
  // date_of_birth. A column retyped to a key-gated type gains one
  // only once such a key is enabled: the widening reads the enabled keys, so a
  // routine retype on an authored or imported draft cannot grow its cleaning by a
  // pipeline whose output that draft's terms declare nothing for.
  const fullDefault = inviterDefaultStandardization(
    metadata,
    getDefaultLinkageTerms(identity, metadata),
    enabledKeys,
    rawRows,
    dateInputFormats,
  );
  const defaultFieldTypes = fieldTypeByOutput(fullDefault);
  const additions = fullDefault.filter((transformation) => {
    const type = defaultFieldTypes.get(transformation.output);
    return type !== undefined && !coveredTypes.has(type);
  });
  return [...kept, ...additions];
}

/**
 * `draft` with the recommended cleaning for its columns and the keys it has
 * turned on ({@link inviterDefaultStandardization}). A common ID field, which
 * that cleaning does not state, keeps its own name and column.
 */
export function draftWithRecommendedCleaning(
  draft: AdvancedInviteDraft,
  rawRows: ReadonlyArray<CSVRow>,
  dateInputFormats?: ProfiledDateInputFormats,
): AdvancedInviteDraft {
  const { metadata, identity } = draft;
  const commonIds = draft.standardization.filter(({ input }) =>
    metadata.some(
      (column) => column.name === input && isCommonIdColumn(column),
    ),
  );
  const names = new Set(commonIds.map(({ output }) => output));
  return {
    ...draft,
    standardization: [
      ...inviterDefaultStandardization(
        metadata,
        getDefaultLinkageTerms(identity, metadata),
        enabledLinkageKeys(draft.keys),
        rawRows,
        dateInputFormats,
      ).filter(({ output }) => !names.has(output)),
      ...commonIds.map(({ output, input }) => ({
        output,
        input,
        steps: defaultStepsForType("common_id"),
      })),
    ],
  };
}

/** Reconcile the draft's keys against a freshly-derived offer
 * ({@link offerableDraftKeys}): keys that remain offered keep their order
 * and enabled flag (replaced with the fresh template); a newly-offered key
 * arrives at its offered flag, placed above the first kept key the offer
 * lists after it, so the list keeps the catalog's cascade order.
 *
 * A draft key is matched to an offer by the canonical encoding
 * ({@link encodeKeyForComparison}), not by NAME, so a key that merely
 * borrows an offer's name cannot inherit that offer's enabled flag. A key
 * matching no offer drops.
 *
 * An offer left unmatched by such a drop is RE-OFFERED, OFF, in the dropped
 * entry's own place -- rather than at the offer's own flag and position --
 * whenever the dropped entry held the offer's name: that name is what the
 * operator saw beside the checkbox, so a shape mismatch under it is treated
 * as a departure from the offer, not a fresh one, and must not silently turn
 * a key the operator disabled back on. An offer no dropped entry named is
 * new and arrives at the offer's own flag and place. */
function reconcileKeys(
  prevKeys: Array<DraftKey>,
  offerable: Array<DraftKey>,
): Array<DraftKey> {
  const offerableByEncoding = new Map<string, DraftKey>();
  for (const entry of offerable) {
    const encoded = encodeKeyForComparison(entry.key);
    if (encoded !== null) offerableByEncoding.set(encoded, entry);
  }
  const offerFor = prevKeys.map((entry) => {
    const encoded = encodeKeyForComparison(entry.key);
    return encoded === null ? undefined : offerableByEncoding.get(encoded);
  });
  const matched = new Set(offerFor.filter((offer) => offer !== undefined));
  const droppedNames = new Set(
    prevKeys
      .filter((_, at) => offerFor[at] === undefined)
      .map((entry) => entry.key.name),
  );
  const reofferByName = new Map(
    offerable
      .filter(
        (entry) => !matched.has(entry) && droppedNames.has(entry.key.name),
      )
      .map((entry) => [entry.key.name, entry] as const),
  );
  const offerRank = new Map(offerable.map((entry, at) => [entry, at]));
  const placed: Array<{ entry: DraftKey; rank: number }> = [];
  const reoffered = new Set<DraftKey>();
  prevKeys.forEach((entry, at) => {
    const offer = offerFor[at];
    if (offer !== undefined) {
      placed.push({
        entry: { key: offer.key, enabled: entry.enabled },
        rank: offerRank.get(offer) ?? offerable.length,
      });
      return;
    }
    const reoffer = reofferByName.get(entry.key.name);
    if (reoffer === undefined || reoffered.has(reoffer)) return;
    reoffered.add(reoffer);
    placed.push({
      entry: { key: reoffer.key, enabled: false },
      rank: offerRank.get(reoffer) ?? offerable.length,
    });
  });
  offerable.forEach((entry, rank) => {
    if (matched.has(entry) || reoffered.has(entry)) return;
    const above = placed.findIndex((kept) => kept.rank > rank);
    if (above === -1) placed.push({ entry, rank });
    else placed.splice(above, 0, { entry, rank });
  });
  return placed.map(({ entry }) => entry);
}

/** The field names a metadata/standardization pair can declare -- the universe
 * {@link buildAdvancedTerms} draws its `linkageFields` from
 * (`authoredLinkageFields`). A key element whose `field` is absent from this
 * set dangles: the built terms would reference an undeclared field, which
 * `safeParseLinkageTerms`'s referential-integrity refine rejects. A common ID
 * field of `importedFields` with no column is left out, though a column of
 * another type gives its name a field. */
export function declarableFieldNames(
  metadata: Metadata,
  standardization: Standardization,
  importedFields: ReadonlyArray<LinkageField> = [],
): Set<string> {
  const names = new Set(
    authoredLinkageFields(metadata, standardization).map((field) => field.name),
  );
  const columned = commonIdColumnsByField(metadata, standardization);
  for (const { name, type } of importedFields)
    if (type === "common_id" && !columned.has(name)) names.delete(name);
  return names;
}

/** What the recommended per-type cleaning gives a field of `type` (see
 * {@link cleaningOf}). {@link defaultStandardizationForRows} over terms
 * declaring that one field, covering a {@link KEY_GATED_CLEANING_TYPES} type
 * as well as a default one. `undefined` when these columns supply no
 * `role: linkage` column of the type. The date-of-birth format is the
 * `MM/DD/YYYY` default (no rows are threaded here). */
function recommendedCleaningForType(
  metadata: Metadata,
  identity: string,
  type: LinkageField["type"],
): CleaningOf | undefined {
  const transformation = defaultStandardizationForRows(
    metadata,
    {
      ...getDefaultLinkageTerms(identity, metadata),
      linkageFields: [{ name: type, type }],
    },
    [],
  ).at(0);
  return transformation === undefined ? undefined : cleaningOf(transformation);
}

/** The part of a transformation that is the field's cleaning rather than its
 * binding: the steps, the shared-value limit and the last-name rule. */
type CleaningOf = Pick<
  Standardization[number],
  "steps" | "maxPeoplePerValue" | "nullIfLastName"
>;

/** The cleaning of `transformation`, leaving an absent limit or rule absent. */
function cleaningOf(transformation: Standardization[number]): CleaningOf {
  return {
    steps: transformation.steps ?? [],
    ...cleaningSettingsOf(transformation),
  };
}

/**
 * Append a linkage field of `type` bound to its first free `role: linkage`
 * column, holding the type's cleaning: the first field's own steps,
 * shared-value limit and last-name rule (including any the operator edited)
 * when the draft already declares one of that type, else the recommended
 * cleaning ({@link recommendedCleaningForType}).
 *
 * The name is the type's own, suffixed `_2`, `_3`, ... only to step past a
 * name the draft already produces -- a first field named `_2` would display
 * as the second of a pair whose first does not exist.
 *
 * A type with no free column returns the draft unchanged.
 */
export function draftWithFieldAdded(
  draft: AdvancedInviteDraft,
  type: LinkageField["type"],
): AdvancedInviteDraft {
  const bound = new Set(draft.standardization.map((t) => t.input));
  const freeColumn = draft.metadata
    .filter((column) => column.role === "linkage" && column.type === type)
    .map((column) => column.name)
    .find((column) => !bound.has(column));
  if (freeColumn === undefined) return draft;
  const typeByOutput = new Map(
    authoredLinkageFields(draft.metadata, draft.standardization).map(
      (field) => [field.name, field.type],
    ),
  );
  const sibling = draft.standardization.find(
    (transformation) => typeByOutput.get(transformation.output) === type,
  );
  const base = sibling?.output ?? type;
  const taken = new Set(draft.standardization.map((t) => t.output));
  let output = base;
  for (let n = 2; taken.has(output); n++) output = `${base}_${n}`;
  return {
    ...draft,
    standardization: [
      ...draft.standardization,
      {
        output,
        input: freeColumn,
        ...(sibling !== undefined
          ? cleaningOf(sibling)
          : (recommendedCleaningForType(draft.metadata, draft.identity, type) ??
            cleaningOf({ output, input: freeColumn }))),
      },
    ],
  };
}

/** Whether the inviter's columns can supply every field `key` reads: each
 * element's `field` is declarable ({@link declarableFieldNames}), and so is its
 * condition's field or it has a {@link columnlessConditionField}, from
 * `importedFields` (the draft's {@link AdvancedInviteDraft.importedLinkageFields})
 * or the built-in fields, where `metadata` holds no linkage column of its type.
 * A key that is not supplyable dangles the built terms,
 * so the import disables it ({@link draftFromTerms}) and
 * {@link validateAdvancedInvite} messages it distinctly from a draft whose keys
 * were merely turned off. */
export function keyIsSupplyable(
  key: LinkageKey,
  declarable: ReadonlySet<string>,
  importedFields: ReadonlyArray<LinkageField> | undefined,
  metadata: Metadata,
): boolean {
  return (
    key.elements.every((element) => declarable.has(element.field)) &&
    (key.condition === undefined ||
      declarable.has(key.condition.missingField) ||
      columnlessConditionField(
        key.condition.missingField,
        importedFields,
        metadata,
      ) !== undefined)
  );
}

// --- Expert key / element authoring ------------------------------------------
//
// Pure immutable edits over the draft's linkage keys, the tested boundary the
// expert-mode UI drives. Field references are chosen by the caller from the
// declared field list (the metadata-derived offerable set), so a key authored
// through these is referentially valid by construction; the core schema's
// referential-integrity refines remain the single validation source.

/**
 * `draft` with the recommended pipeline seeded for every
 * {@link KEY_GATED_CLEANING_TYPES} field its enabled keys reference and
 * nothing cleans yet ({@link seededKeyGatedCleaning}), returned by reference
 * when there is nothing to add.
 *
 * A key over a key-gated type's synthesized field is schema-valid and passes
 * the mint (which asserts cleaning names declared fields, not that a
 * declared field is cleaned), so without this the party would match its
 * column RAW while the accepting party matches the cleaned value.
 *
 * Seeding rather than warning keeps the expert door at the guided door's and
 * the import's behavior. Only the seeding is shared: an expert edit never
 * WITHDRAWS a pipeline the way the guided list's checkbox does -- a pipeline the
 * enabled keys stop referencing is reconciled away only at the mint
 * (`standardizationForTerms`).
 */
function draftWithSeededKeyGatedCleaning(
  draft: AdvancedInviteDraft,
): AdvancedInviteDraft {
  const standardization = seededKeyGatedCleaning(
    draft.standardization,
    draft.metadata,
    draft.identity,
    enabledLinkageKeys(draft.keys),
  );
  return standardization === draft.standardization
    ? draft
    : { ...draft, standardization };
}

/** Replace the linkage key at `keyIndex` by applying `fn` to it, seeding the
 * cleaning a key-gated type the edit newly references needs
 * ({@link draftWithSeededKeyGatedCleaning}). The basis for every expert key edit
 * (rename, swap, and -- via {@link updateElementAt} -- the element edits), so both
 * the immutable update and that reconciliation live in one place. */
export function updateKeyAt(
  draft: AdvancedInviteDraft,
  keyIndex: number,
  fn: (key: LinkageKey) => LinkageKey,
): AdvancedInviteDraft {
  return draftWithSeededKeyGatedCleaning({
    ...draft,
    keys: draft.keys.map((entry, i) =>
      i === keyIndex ? { ...entry, key: fn(entry.key) } : entry,
    ),
  });
}

/** Drop a key's `swap` when either target no longer names one of its element
 * identifiers (`name ?? field`) -- e.g. after the targeted element is removed or
 * its alias/field is edited. Without this an orphaned swap target lingers in the
 * draft and blocks Generate (the schema's swap-target refine rejects it) with a
 * key-list error rather than the swap control simply clearing; pruning keeps the
 * control and the data consistent. Returns the key unchanged when the swap (if
 * any) still resolves, so it never perturbs a valid key's identity. */
function pruneStaleSwap(key: LinkageKey): LinkageKey {
  if (key.swap === undefined) return key;
  const ids = new Set(key.elements.map((el) => el.name ?? el.field));
  if (key.swap.every((target) => ids.has(target))) return key;
  const next = { ...key };
  delete next.swap;
  return next;
}

/** Apply `fn` to one element of one key (field, alias, transform, or fuzzy). A
 * field or alias edit changes the element's identifier, so a now-orphaned swap is
 * pruned (see {@link pruneStaleSwap}). */
export function updateElementAt(
  draft: AdvancedInviteDraft,
  keyIndex: number,
  elementIndex: number,
  fn: (element: LinkageKeyElement) => LinkageKeyElement,
): AdvancedInviteDraft {
  return updateKeyAt(draft, keyIndex, (key) =>
    pruneStaleSwap({
      ...key,
      elements: key.elements.map((el, i) => (i === elementIndex ? fn(el) : el)),
    }),
  );
}

/** Append a new, enabled linkage key with a unique name and a single element
 * referencing `fieldName` (chosen by the caller from the declared fields, so the
 * key is referentially valid and non-empty by construction). The key arrives
 * enabled, so a `fieldName` of a key-gated type is cleaned from the moment it is
 * keyed ({@link draftWithSeededKeyGatedCleaning}). */
export function addKey(
  draft: AdvancedInviteDraft,
  fieldName: string,
): AdvancedInviteDraft {
  const name = uniqueKeyName(
    "New key",
    new Set(draft.keys.map((entry) => entry.key.name)),
  );
  const key: LinkageKey = { name, elements: [{ field: fieldName }] };
  return draftWithSeededKeyGatedCleaning({
    ...draft,
    keys: [...draft.keys, { key, enabled: true }],
  });
}

/** Remove the linkage key at `index`. */
export function removeKey(
  draft: AdvancedInviteDraft,
  index: number,
): AdvancedInviteDraft {
  return { ...draft, keys: draft.keys.filter((_, i) => i !== index) };
}

/** Remove every linkage key, leaving the rest of the draft as it is. */
export function removeAllKeys(draft: AdvancedInviteDraft): AdvancedInviteDraft {
  return { ...draft, keys: [] };
}

/** Append an element referencing `fieldName` to the key at `keyIndex`. When that
 * field already identifies an element in the key, the new element is given a
 * distinct alias so the key keeps the unique element identifiers the schema
 * requires. */
export function addElement(
  draft: AdvancedInviteDraft,
  keyIndex: number,
  fieldName: string,
): AdvancedInviteDraft {
  return updateKeyAt(draft, keyIndex, (key) => {
    // An element's identifier is its alias if set, else its field name (the
    // same `name ?? field` the schema requires unique within a key). A new
    // element starts as a bare field reference, so when that field already
    // identifies an element here, give the new one a distinct alias --
    // otherwise two same-field elements would share an identifier, which
    // Mantine's swap control throws on, crashing the editor before the
    // validation message can show.
    const ids = new Set(key.elements.map((el) => el.name ?? el.field));
    const element: LinkageKeyElement = { field: fieldName };
    if (ids.has(fieldName)) {
      let n = 2;
      let alias = `${fieldName}_${n}`;
      while (ids.has(alias)) alias = `${fieldName}_${++n}`;
      element.name = alias;
    }
    return { ...key, elements: [...key.elements, element] };
  });
}

/** Remove the element at `elementIndex` from the key at `keyIndex`. A key must
 * keep at least one element (the schema's `.min(1)`); the caller gates the remove
 * control so the last element cannot be removed. */
export function removeElement(
  draft: AdvancedInviteDraft,
  keyIndex: number,
  elementIndex: number,
): AdvancedInviteDraft {
  return updateKeyAt(draft, keyIndex, (key) =>
    pruneStaleSwap({
      ...key,
      elements: key.elements.filter((_, i) => i !== elementIndex),
    }),
  );
}

/** Move an element within its key by one position (-1 earlier, +1 later).
 * Element order is significant -- elements are concatenated and hashed in order --
 * so this is a real matching change, not cosmetic. An out-of-range move is a
 * no-op. */
export function moveElement(
  draft: AdvancedInviteDraft,
  keyIndex: number,
  elementIndex: number,
  direction: -1 | 1,
): AdvancedInviteDraft {
  return updateKeyAt(draft, keyIndex, (key) => {
    const target = elementIndex + direction;
    if (target < 0 || target >= key.elements.length) return key;
    const elements = [...key.elements];
    [elements[elementIndex], elements[target]] = [
      elements[target],
      elements[elementIndex],
    ];
    return { ...key, elements };
  });
}

/** A name not already in `taken`, preferring `base` then `base 2`, `base 3`, ...
 * Keeps authored key names unique (the schema rejects duplicates). Bounded by the
 * taken-set size: among `base` and `base 2..base (size+2)` there are `taken.size + 2`
 * distinct candidates against `taken.size` taken names, so at least two are always
 * free and the loop always returns. */
function uniqueKeyName(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; n <= taken.size + 2; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  // Unreachable given the pigeonhole bound above; encode that as a check rather
  // than return a candidate that could itself collide if the bound ever regressed.
  throw new Error("uniqueKeyName exhausted its candidate range");
}

// --- Import ------------------------------------------------------------------

/**
 * Reconstruct the importer's local standardization for an imported terms
 * document. Standardization is per-party and never travels in the token, so
 * the imported {@link LinkageTerms} hold the field declarations
 * (`linkageFields`) but not the column binding that produced them; this
 * rebuilds a binding the inviter's own columns can satisfy, the import-time
 * analogue of the workbench's `addFieldForType`.
 *
 * Starts from the full per-type default ({@link defaultStandardizationForRows}
 * over the seed's default terms), then adds a binding for each imported field
 * the default does not already declare (an extra same-type field, or a
 * {@link KEY_GATED_CLEANING_TYPES} field), reusing that type's recommended
 * cleaning (its steps and shared-value limit). Each such field binds only to a free `role: linkage` column
 * -- never `identifier`- or `payload`-roled -- so a crafted document cannot
 * auto-bind a column the operator did not mark for matching.
 *
 * The base is the unwidened default rather than
 * {@link inviterDefaultStandardization}: the widening would claim a key-gated
 * type's first column ahead of the loop below, leaving an imported field the
 * document named otherwise (`cell_phone` for a `phone_number` column) with
 * nothing free to bind. The reconstructed binding is local and never enters
 * the token. Common ID fields are left to {@link withCommonIdColumnsBound}.
 * {@link buildAdvancedTerms} re-declares the imported fields via
 * {@link AdvancedInviteDraft.importedLinkageFields}, so field order and any
 * declared-but-unreferenced field are preserved. A custom per-field
 * `constraint` is the one facet not held -- it is re-stamped to the type
 * default and caught fail-closed at the import door
 * ({@link importedConstraintDivergenceMessage}).
 *
 * Fail-closed: a field with no free `role: linkage` column left gets no
 * transformation and stays undeclared, so a key referencing only
 * reconstructed fields is satisfiable while one still referencing the
 * undeclared field cannot generate. An import declaring only the single
 * default field per type reconstructs the seed's default standardization
 * byte-for-byte.
 */
function standardizationForImportedTerms(
  metadata: Metadata,
  defaultTerms: LinkageTerms,
  terms: LinkageTerms,
  rawRows: ReadonlyArray<CSVRow>,
  dateInputFormats?: ProfiledDateInputFormats,
): Standardization {
  const base = defaultStandardizationForRows(
    metadata,
    defaultTerms,
    rawRows,
    dateInputFormats,
  );
  // The recommended cleaning each imported field's type gets, keyed by field
  // name. Derived from the default standardization over the IMPORTED terms (not the
  // seed's), so it covers every imported field's type -- including a
  // `KEY_GATED_CLEANING_TYPES` type the inviter has columns for but no seeded
  // key uses, which the seed's default terms (and so `base`) do not hold -- and
  // bakes in the row-inferred date format. The input columns it picks collide on the
  // first per type; only the cleaning is read here, and the distinct columns are
  // assigned below.
  const cleaningByField = new Map(
    defaultStandardizationForRows(
      metadata,
      terms,
      rawRows,
      dateInputFormats,
    ).map((transformation) => [
      transformation.output,
      cleaningOf(transformation),
    ]),
  );
  // The default-named field each type already binds; only the EXTRA same-typed
  // fields (first_name_2, ...) need a reconstructed binding.
  const baseOutputs = new Set(
    base.map((transformation) => transformation.output),
  );
  // Columns already bound -- by the default base, then by each extra added below --
  // so every reconstructed same-typed field takes its OWN column, never doubling up.
  const boundColumns = new Set(
    base.map((transformation) => transformation.input),
  );

  const extras: Standardization = [];
  for (const field of terms.linkageFields) {
    if (baseOutputs.has(field.name) || field.type === "common_id") continue;
    // First of two fail-closed gates that leave a field undeclared. Here the default
    // standardization over the imported terms emitted no transformation for this
    // field at all -- its type has no `role: linkage` column, or no default cleaning
    // pipeline -- so there is no binding to reconstruct. (The second gate is the
    // `freeColumn === undefined` check below: steps exist, but no `role: linkage`
    // column is free.) Reading the steps here (rather than a separate `.has()` probe)
    // also narrows them to a defined array for the push below.
    const cleaning = cleaningByField.get(field.name);
    if (cleaning === undefined) continue;
    // Bind only to a `role: linkage` column -- one the operator designated for
    // matching. An imported terms document is attacker-influenceable (any
    // schema-valid document is accepted on import), so a crafted document declaring
    // an extra same-typed field must not be able to auto-bind it to a column the
    // operator roled `identifier` (row-identifier) or `payload` (sent-to-partner)
    // and so hash that column's value into a PSI key without consent. The same
    // rule holds on every path: @alcove/standardization's `resolveFieldColumns` binds only a
    // `role: linkage` column, and the workbench's `addFieldForType` /
    // `columnsForType` likewise offer only linkage columns. An extra field with no
    // free `linkage` column stays undeclared (fail-closed); the operator
    // establishes the binding by roling the column `linkage` and binding it in the
    // workbench. The default base's first-column-per-type binding comes from the
    // same core rule, so it too binds only `role: linkage` columns.
    const freeColumn = metadata.find(
      (column) =>
        column.type === field.type &&
        column.role === "linkage" &&
        !boundColumns.has(column.name),
    );
    if (freeColumn === undefined) continue;
    boundColumns.add(freeColumn.name);
    extras.push({
      output: field.name,
      input: freeColumn.name,
      ...cleaning,
    });
  }
  return withCommonIdColumnsBound(
    [...base, ...extras],
    metadata,
    terms.linkageFields,
  );
}

/** Build an editor draft from imported, validated {@link LinkageTerms}.
 * identity, output direction, algorithm, deduplicate, linkage strategy, the
 * optional legal agreement, and every linkage key (all enabled) come from
 * the imported terms; the column metadata stays the inviter's own
 * (`seed.metadata`), since terms hold no per-party column binding. The local
 * standardization is reconstructed from the imported field declarations
 * against the inviter's columns ({@link standardizationForImportedTerms});
 * a field no column can satisfy stays undeclared rather than silently
 * mis-bound.
 *
 * `includeOwnColumns` and `includeMatchingKey` are passed in like
 * `lifetimeSeconds`: each is per-party and local, held by no terms document, so
 * an import keeps the operator's own setting instead of resetting it. */
export function draftFromTerms(
  terms: LinkageTerms,
  seed: AdvancedInviteSeed,
  lifetimeSeconds: number = INVITATION_LIFETIME_SECONDS,
  rawRows: ReadonlyArray<CSVRow> = [],
  dateInputFormats?: ProfiledDateInputFormats,
  includeOwnColumns?: OwnColumnSelection,
  includeMatchingKey?: true,
): AdvancedInviteDraft {
  const standardization = standardizationForImportedTerms(
    seed.metadata,
    seed.terms,
    terms,
    rawRows,
    dateInputFormats,
  );
  // Disable -- but keep -- any imported key the reconstructed binding cannot
  // supply: it would otherwise block the WHOLE import behind a
  // referential-integrity failure even when other keys are satisfiable.
  // Disabling lets the satisfiable subset generate while the key stays
  // visible, its "no column for" badge readable in the expert key editor, to
  // re-enable once a matching column exists. Disable-and-show, not silent drop.
  const columns = {
    metadata: seed.metadata,
    standardization,
    importedLinkageFields: terms.linkageFields,
  };
  return {
    // An imported document that names nobody seeds an empty name field for the
    // operator to fill, which is what an unnamed draft is here.
    identity: terms.identity ?? "",
    lifetimeSeconds,
    outputDirection: directionForOutput(terms.output),
    algorithm: terms.algorithm,
    deduplicate: terms.deduplicate,
    // Reflect the imported strategy so the control shows it and an export
    // round-trips it. Adopted as-is: the run honors the strategy whichever
    // value it holds.
    linkageStrategy: terms.linkageStrategy,
    legalAgreement:
      terms.legalAgreement !== undefined
        ? {
            reference: terms.legalAgreement.reference,
            purpose: terms.legalAgreement.purpose ?? "",
            expirationDate: terms.legalAgreement.expirationDate ?? "",
            expirationDateIncomplete: false,
          }
        : undefined,
    metadata: seed.metadata,
    standardization,
    ...(includeOwnColumns !== undefined ? { includeOwnColumns } : {}),
    ...(includeMatchingKey !== undefined ? { includeMatchingKey } : {}),
    // Hold the imported field declaration so buildAdvancedTerms re-emits it
    // faithfully (order + declared-but-unreferenced fields + a benign empty
    // `constraints: {}`); see AdvancedInviteDraft.importedLinkageFields.
    importedLinkageFields: terms.linkageFields,
    keys: terms.linkageKeys.map((key) => ({
      key,
      enabled: keyHasItsColumns(key, columns),
    })),
  };
}

/** A transformation of a configuration's `standardization` block that did not
 * load onto the draft, and why: the terms declare no field named by its
 * `output`, the file has no column named by its `input`, that column is not
 * used to match, that column's type is not one the field's declared type
 * (`fieldType`) may be read from, or the column's type fits but the field's
 * name makes the build declare another type (`builtType`) for it. Or, with no
 * `input`, a common ID field nothing gives a column ({@link commonIdsToBind}). */
export type CleaningNotLoaded =
  | { output: string; reason: "column-not-stated" }
  | ({ output: string; input: string } & (
      | { reason: "no-field" | "no-column" | "not-matching" }
      | { reason: "other-type"; fieldType: LinkageField["type"] }
      | {
          reason: "other-name";
          fieldType: LinkageField["type"];
          builtType: LinkageField["type"] | undefined;
        }
    ));

/** The type {@link buildAdvancedTerms} declares for the field `transformation`
 * cleans from `column`, by the same `authoredLinkageFields` derivation, or
 * `undefined` where it declares none. Derived over that one column so no
 * other column's default field can share the output's name. */
function builtFieldType(
  column: Metadata[number],
  transformation: Standardization[number],
): LinkageField["type"] | undefined {
  return authoredLinkageFields([column], [transformation]).find(
    (field) => field.name === transformation.output,
  )?.type;
}

/**
 * Load a configuration's `standardization` block onto a draft just built by
 * {@link draftFromTerms}: a transformation binds its declared field to its
 * `input` column with its steps, and a field the block does not name is cleaned
 * with no steps, shared-value limit or last-name rule.
 *
 * A transformation binds only a `role: linkage` column from which the built
 * terms keep the type the document declares for its field
 * ({@link builtFieldType}): the column's own type, or for a default-named
 * field the type the CLI derives from it, such as `ssn4` from an `ssn`
 * column, keeping the block's own steps. It may bind a column another field
 * already cleans from, which the reconstruction never does on its own: a
 * fan-out field cleaned beside its plain one from the same column. A common ID
 * field the block does not name keeps to {@link withCommonIdColumnsBound}. Each
 * key is on where the result supplies every field it reads.
 */
export function draftWithConfigurationCleaning(
  draft: AdvancedInviteDraft,
  standardization: Standardization,
): { draft: AdvancedInviteDraft; notLoaded: Array<CleaningNotLoaded> } {
  const fields =
    draft.importedLinkageFields ??
    authoredLinkageFields(draft.metadata, draft.standardization);
  const notLoaded: Array<CleaningNotLoaded> = [];
  const loaded = new Map<string, Standardization[number]>();
  for (const transformation of standardization) {
    const { output, input } = transformation;
    const field = fields.find((declared) => declared.name === output);
    const column = draft.metadata.find((candidate) => candidate.name === input);
    if (field === undefined)
      notLoaded.push({ output, input, reason: "no-field" });
    else if (column === undefined)
      notLoaded.push({ output, input, reason: "no-column" });
    else if (column.role !== "linkage")
      notLoaded.push({ output, input, reason: "not-matching" });
    else if (!fieldSourceColumnTypes(field.type).includes(column.type))
      notLoaded.push({
        output,
        input,
        reason: "other-type",
        fieldType: field.type,
      });
    else {
      const builtType = builtFieldType(column, transformation);
      if (builtType !== field.type)
        notLoaded.push({
          output,
          input,
          reason: "other-name",
          fieldType: field.type,
          builtType,
        });
      else loaded.set(output, transformation);
    }
  }

  const named = new Set(standardization.map(({ output }) => output));
  const generated = generatedCommonIds(
    draft.standardization,
    draft.metadata,
    fields,
  );
  const cleaned = draft.standardization.map(
    (transformation) =>
      loaded.get(transformation.output) ??
      (named.has(transformation.output) || generated.includes(transformation)
        ? transformation
        : transformationWithCleaningSettings(
            { ...transformation, steps: [] },
            {},
          )),
  );
  const present = new Set(cleaned.map(({ output }) => output));
  const next = withCommonIdColumnsBound(
    [
      ...cleaned,
      ...[...loaded.values()].filter(({ output }) => !present.has(output)),
    ],
    draft.metadata,
    draft.importedLinkageFields,
    draft.keys,
  );

  const loadedDraft = { ...draft, standardization: next };
  const keys = draft.keys.map(({ key }) => ({
    key,
    enabled: keyHasItsColumns(key, loadedDraft),
  }));
  return {
    draft: { ...loadedDraft, keys },
    notLoaded,
  };
}
