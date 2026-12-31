/**
 * The pure model behind the inviter spine: seeding the draft from the read
 * file and applying the edits each step offers. No React, no I/O. The draft is
 * the AdvancedInvite model's ({@link AdvancedInviteDraft}); every derivation
 * and edit goes through the same seed/reconcile helpers that model is tested
 * on.
 */

import {
  PRECISION_FLOORS,
  authoredLinkageFields,
  precisionFloorLabel,
} from "@alcove/standardization/builtInLinkageTerms";
import {
  derivedFieldSteps,
  unusedCommonIdColumns,
  withCommonIdAsRowLabel,
} from "@alcove/standardization/standardization";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { isolatedColumnName } from "@components/ColumnName";

import {
  buildAdvancedInvite,
  commonIdsToBind,
  draftFromTerms,
  draftHasOfferedKeys,
  draftOffersBuiltInKeys,
  draftWithBuiltInKeys,
  draftWithCommonIdColumn,
  draftWithCommonIdName,
  draftWithConfigurationCleaning,
  draftWithFieldAdded,
  draftWithKeyEnabled,
  draftWithPrecisionFloorSelection,
  draftWithRecommendedCleaning,
  gradeAuthoredKeys,
  keyIsSupplyable,
  seedAdvancedInvite,
  setDraftMetadata,
  setDraftMetadataKeepingKeys,
  suppliableFieldNames,
  validateAdvancedInvite,
  withCommonIdNamesMoved,
} from "./authoring/advancedInvite";

import {
  hasMultipleIdentifiers,
  setColumnDisclosure,
  setColumnType,
  withIdentifiersNotSent,
} from "./metadataEditing";
import { SAVE_AND_MAKE_TERMS_UPDATE_LABEL } from "./termsUpdateLabels";
import { transformationWithCleaningSettings } from "./standardizationAuthoring";
import { withBlankColumnAllowed } from "./blankColumns";

import { LIFETIME_CHOICES } from "./formatting";

import type {
  AdvancedInviteDraft,
  AdvancedInviteSeed,
  AuthoredKeyGrade,
  CleaningNotLoaded,
  DraftKey,
  DraftLegalAgreement,
  OutputDirection,
  ProfiledDateInputFormats,
} from "./authoring/advancedInvite";

import type {
  LinkageField,
  LinkageKey,
  LinkageStrategy,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { CSVRow } from "@alcove/csv/file";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { PrecisionFloorSelection } from "@alcove/standardization/builtInLinkageTerms";
import type { SemanticType } from "@alcove/linkage-terms/semanticType";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

import type { DisclosureChoice } from "./metadataEditing";

import type { CleaningSettings } from "./standardizationAuthoring";

import type { OwnColumnsChoice } from "./ownColumnsModel";

import type { Transport } from "./transportChooser";

/** The read file the spine works over: identity for the file card plus the
 * parsed rows and columns every derivation binds to. `rowCount` is the file's
 * row total, held explicitly so display surfaces do not read `rawRows.length`
 * (the console acquires only a server-side profile, not the rows).
 * `dateInputFormats` holds the per-column date-of-birth layouts a profile
 * inferred ({@link dateInputFormatsForColumns}), set only by sources that
 * profile without rows (the console); absent, each derivation infers the
 * layout from the rows. */
export interface AcquiredCsv {
  fileName: string;
  sizeBytes: number;
  rawRows: Array<CSVRow>;
  columns: Array<string>;
  rowCount: number;
  dateInputFormats?: ProfiledDateInputFormats;
  /** True when this shape holds no rows -- the console acquires a server-side
   * profile, not the file, so `rawRows` is a throwing getter there. The draft
   * reconciliations read rows only to infer the date-of-birth format, which the
   * console supplies in `dateInputFormats`, so a rows-withheld shape contributes an
   * empty row set to those helpers ({@link seedRows}) rather than reading the
   * getter. */
  rowsWithheld?: boolean;
}

/** The rows the draft reconciliations feed to the seed/standardization helpers,
 * whose only use of rows is date-of-birth format inference. A rows-withheld
 * console shape ({@link AcquiredCsv.rowsWithheld}) contributes an empty set,
 * since its `dateInputFormats` were already profiled; a hosted shape contributes
 * its parsed rows. Exported so the expert-mode terms import/export -- the one
 * other `rawRows` consumer -- reads through the same guard. */
export function seedRows(csv: AcquiredCsv): Array<CSVRow> {
  return csv.rowsWithheld === true ? [] : csv.rawRows;
}

/** An editing session over the read file: the live draft and the fixed seed it
 * derived from ({@link seedAdvancedInvite}). Once `sealed`, every mutator in
 * this module returns the session unchanged -- the terms a partner is
 * consenting to can never drift from what was minted. `keysAuthored` marks
 * the key set as author-controlled (an expert edit or an import): a later
 * column edit reconciles the metadata and standardization but leaves the
 * keys untouched. */
export interface InviterEditor {
  draft: AdvancedInviteDraft;
  seed: AdvancedInviteSeed;
  sealed?: boolean;
  keysAuthored?: boolean;
  /** The transport chosen at Review & create ({@link Transport}); defaults to
   * `browser` until the chooser sets it. Survives a trip into a Customize tab
   * and reflects into the ledger and the review answers. */
  transport?: Transport;
}

/** Seal the session at create time; see {@link InviterEditor.sealed}. */
export function sealEditor(editor: InviterEditor): InviterEditor {
  return { ...editor, sealed: true };
}

/** Reopen the session -- the "start over with a fresh invitation" recovery
 * after a failed run. Every input survives (a failure never clears what the
 * operator authored); only the seal lifts, and the invitation it certified is
 * discarded by the caller, so the next create mints a fresh secret. */
export function unsealEditor(editor: InviterEditor): InviterEditor {
  if (editor.sealed !== true) return editor;
  const { sealed: _sealed, ...unsealed } = editor;
  return unsealed;
}

/** Seed the editing session from the read file: default terms derive from
 * the file as soon as it is read. */
export function editorFromCsv(
  inviterName: string,
  csv: AcquiredCsv,
): InviterEditor {
  return seedAdvancedInvite(
    inviterName,
    csv.columns,
    seedRows(csv),
    csv.dateInputFormats,
  );
}

/** Fold a later name edit into the draft without disturbing the derived
 * terms; the identity only labels the terms, it never changes which keys the
 * columns can produce. */
export function editorWithIdentity(
  editor: InviterEditor,
  identity: string,
): InviterEditor {
  if (editor.sealed === true) return editor;
  return { ...editor, draft: { ...editor.draft, identity } };
}

/** Set the invitation lifetime step 3 offers ({@link LIFETIME_CHOICES}). */
export function editorWithLifetime(
  editor: InviterEditor,
  lifetimeSeconds: number,
): InviterEditor {
  if (editor.sealed === true) return editor;
  return { ...editor, draft: { ...editor.draft, lifetimeSeconds } };
}

/** Set who receives the matched results. */
export function editorWithOutputDirection(
  editor: InviterEditor,
  outputDirection: OutputDirection,
): InviterEditor {
  if (editor.sealed === true) return editor;
  return { ...editor, draft: { ...editor.draft, outputDirection } };
}

/** Set the transport the exchange runs over ({@link Transport}), chosen at
 * Review & create. Editor state so it survives a Customize-tab trip and drives
 * both Create's branch and the ledger/answers How-it-runs rows. */
export function editorWithTransport(
  editor: InviterEditor,
  transport: Transport,
): InviterEditor {
  if (editor.sealed === true) return editor;
  return { ...editor, transport };
}

/** Replace the whole draft -- the expert key editor's change channel. Marks
 * the key set author-controlled, so later column edits stop reconciling it
 * away ({@link InviterEditor.keysAuthored}). */
export function editorWithAuthoredDraft(
  editor: InviterEditor,
  draft: AdvancedInviteDraft,
): InviterEditor {
  if (editor.sealed === true) return editor;
  return { ...editor, draft, keysAuthored: true };
}

/** Enable or disable the key at `index` in the guided list, keeping a phone,
 * email or ZIP cleaning attached to its key (see {@link draftWithKeyEnabled}). */
export function editorWithKeyEnabled(
  editor: InviterEditor,
  index: number,
  enabled: boolean,
): InviterEditor {
  if (editor.sealed === true) return editor;
  return {
    ...editor,
    draft: draftWithKeyEnabled(editor.draft, index, enabled),
  };
}

/** Choose the built-in rules the guided keys are drawn
 * with, reseeding them from the built-in catalog
 * ({@link draftWithPrecisionFloorSelection}). Returns the session unchanged
 * where its keys were written in the expert editor or loaded from a document
 * ({@link InviterEditor.keysAuthored}): no floor selected those, and reseeding
 * would replace them. */
export function editorWithPrecisionFloorSelection(
  editor: InviterEditor,
  selection: PrecisionFloorSelection,
): InviterEditor {
  if (editor.sealed === true || editor.keysAuthored === true) return editor;
  return {
    ...editor,
    draft: draftWithPrecisionFloorSelection(editor.draft, selection),
  };
}

/** Whether Matching keys offers {@link editorWithBuiltInKeys}: a new
 * invitation for the session's columns would start with a built-in key. */
export function editorOffersBuiltInKeys(editor: InviterEditor): boolean {
  return draftOffersBuiltInKeys(editor.draft);
}

/** Whether Matching keys shows the action that runs
 * {@link editorWithBuiltInKeys}: wherever it withholds the built-in rule
 * choice -- keys written in Expert authoring, loaded from a document, or
 * stated by an opened configuration (`keysFromOpenedConfiguration`,
 * `@console/consoleInviterScreenModel`) -- and the columns supply a built-in key. */
export function editorOffersUseBuiltInRules(
  editor: InviterEditor,
  keysFromOpenedConfiguration: boolean,
): boolean {
  return (
    (editor.keysAuthored === true || keysFromOpenedConfiguration) &&
    editorOffersBuiltInKeys(editor)
  );
}

/** Replace keys written in the expert editor or loaded from a document, with
 * their fields and cleaning, by those a new invitation starts with for the
 * session's columns ({@link draftWithBuiltInKeys}), returning the session to
 * the guided list: the built-in rule choice applies again, and
 * a later column edit reconciles the keys. Returns the session unchanged
 * where the columns supply no built-in key ({@link editorOffersBuiltInKeys}). */
export function editorWithBuiltInKeys(
  editor: InviterEditor,
  csv: AcquiredCsv,
): InviterEditor {
  if (editor.sealed === true || !editorOffersBuiltInKeys(editor)) return editor;
  const { keysAuthored: _keysAuthored, ...guided } = editor;
  return {
    ...guided,
    draft: draftWithBuiltInKeys(
      editor.draft,
      seedRows(csv),
      csv.dateInputFormats,
    ),
  };
}

/** What the confirm before {@link editorWithBuiltInKeys} states. */
export const USE_BUILT_IN_RULES_STATEMENT =
  "Replace your keys, fields, and cleaning with the built-in ones? This " +
  "cannot be undone.";

/** What the confirm before expert authoring's Remove all keys states, asked
 * only where the list holds a key that is not a built-in key
 * (`draftKeysAreBuiltIn`). */
export const REMOVE_ALL_KEYS_STATEMENT =
  "The keys you added, changed, or loaded from a document are lost. This " +
  "cannot be undone.";

/** The most precise floor, which Matching keys labels Highest precision. */
const HIGHEST_PRECISION: PrecisionFloorSelection = {
  floor: PRECISION_FLOORS[0],
};

/** The description of the Highest precision choice while
 * {@link highestPrecisionUnavailable} disables it. */
export const HIGHEST_PRECISION_UNAVAILABLE_REASON =
  "Needs stronger identifiers in your file, such as an SSN, ZIP code, or " +
  "phone number.";

/** {@link HIGHEST_PRECISION_UNAVAILABLE_REASON} as a sentence naming the
 * choice. */
const HIGHEST_PRECISION_NEEDS =
  `${precisionFloorLabel(HIGHEST_PRECISION.floor)} ` +
  HIGHEST_PRECISION_UNAVAILABLE_REASON.charAt(0).toLowerCase() +
  HIGHEST_PRECISION_UNAVAILABLE_REASON.slice(1);

/** The key error while {@link highestPrecisionHeldWithoutRules}: Matching keys
 * states the reason beside the choice, and the Problems list names the way
 * out. */
export const HIGHEST_PRECISION_UNAVAILABLE_PROBLEM = `${HIGHEST_PRECISION_NEEDS} Choose broader matching, or set a column's type or use so your file supplies one of these.`;

/** Whether the session's columns, as their types and roles stand now, supply
 * none of the rules Highest precision selects. Matching keys disables that
 * choice while this holds, and enables it again once a column edit supplies
 * one. */
export function highestPrecisionUnavailable(editor: InviterEditor): boolean {
  return !draftHasOfferedKeys({
    ...editor.draft,
    precisionFloorSelection: HIGHEST_PRECISION,
  });
}

/** Whether Highest precision stays chosen on a guided list it leaves empty
 * while broader matching would list rules ({@link highestPrecisionUnavailable}).
 * The choice does not move on its own: the list refills once the columns
 * supply one of its rules. */
export function highestPrecisionHeldWithoutRules(
  editor: InviterEditor,
): boolean {
  return (
    editor.keysAuthored !== true &&
    editor.draft.precisionFloorSelection?.floor === HIGHEST_PRECISION.floor &&
    highestPrecisionUnavailable(editor) &&
    editorOffersBuiltInKeys(editor)
  );
}

/** The (i) beside Built-in rules: its accessible name, what it shows, and the
 * link that follows. */
export const BUILT_IN_RULES_INFO = {
  label: "About the built-in rules",
  explanation:
    "Highest precision pairs a name or date of birth with an SSN, ZIP code, " +
    "or phone number. Published studies of similar rules suggest no more " +
    "than 1 in 100 of its matches are wrong. Broader matching adds rules " +
    "that find more people, with a few more wrong matches.",
  linkText: "How the rules were chosen",
} as const;

/** The description of the Built-in rules choice an invitation starts at. */
export const DEFAULT_BUILT_IN_RULES_NOTE = "The default.";

/** The (i) beside the key list: its accessible name and the short forms the
 * built-in key names use. */
export const KEY_NAME_SHORTHAND_INFO = {
  label: "What the key names mean",
  explanation:
    "FN and LN are the first and last name, and FN1, FN3, LN3, or LN4 the " +
    "first 1, 3, or 4 letters of one. DOB is the date of birth, and YOB + " +
    "MOB its year and month. SSN4 is the last four digits of the SSN. ZIP5 " +
    "is the ZIP code, and ZIP3 its first three digits. soundex(FN) and " +
    "soundex(LN) match names that sound alike, swap(LN, FN) the two names " +
    "in either order, and split(LN) any one part of a last name with " +
    "several parts.",
} as const;

/** What Matching keys tells the reader of a key marked less certain to do to
 * leave it out: turn off the checkbox on its row, or, for keys an opened
 * configuration states, change them with the partner through a terms update
 * made on the console's review step. */
export const MATCHING_KEYS_LESS_CERTAIN_REMEDY = {
  checkbox: "To leave one out, turn off its checkbox.",
  openedConfiguration:
    "To leave them out, turn off their checkboxes, and on the review step " +
    `choose ${SAVE_AND_MAKE_TERMS_UPDATE_LABEL}. Then send the update to ` +
    "your partner.",
} as const;

/** Whether the listed keys are the built-in ones a precision floor selected,
 * not keys written in Expert authoring or held by an opened configuration. */
export function keysAreBuiltIn(
  editor: InviterEditor,
  keysFromOpenedConfiguration = false,
): boolean {
  return (
    editor.keysAuthored !== true &&
    !keysFromOpenedConfiguration &&
    editor.draft.precisionFloorSelection !== undefined
  );
}

/** What the key list's help says about its order: the bands the floor
 * selects, in the order the built-in keys list them, or for keys no floor
 * selected, only that they are tried in the order listed. */
export function keyOrderHelp(
  editor: InviterEditor,
  keysFromOpenedConfiguration = false,
): string {
  const selection = editor.draft.precisionFloorSelection;
  if (
    !keysAreBuiltIn(editor, keysFromOpenedConfiguration) ||
    selection === undefined
  )
    return (
      "Records are matched on these keys, tried in the order listed, and " +
      "earlier keys match first."
    );
  const lead =
    "Records are matched on these keys, tried in order, and earlier keys " +
    "match first.";
  return selection.floor === HIGHEST_PRECISION.floor
    ? `${lead} The built-in keys are the highest-precision rules only.`
    : `${lead} The built-in keys list the highest-precision rules first, ` +
        "then the rules broader matching adds.";
}

/** What a screen reader hears after a built-in rule choice
 * reseeds the guided keys: how many the list shows and how many are on, and
 * for an empty list, why. */
export function guidedKeysAnnouncement(editor: InviterEditor): string {
  const count = editor.draft.keys.length;
  if (count === 0)
    return highestPrecisionHeldWithoutRules(editor)
      ? `The key list shows no built-in rules. ${HIGHEST_PRECISION_NEEDS}`
      : "The key list shows no built-in rules. Your file's columns supply " +
          "none of them.";
  const on = enabledKeys(editor.draft).length;
  return (
    `The key list shows ${String(count)} built-in ` +
    `${count === 1 ? "rule" : "rules"} your file supplies, ` +
    `${on === count ? "all" : String(on)} turned on.`
  );
}

/** What a screen reader hears about the key list after a column edit: why the
 * list is empty where the edit leaves Highest precision chosen over it
 * ({@link highestPrecisionHeldWithoutRules}), and nothing otherwise. */
export function columnEditKeysAnnouncement(
  before: InviterEditor,
  after: InviterEditor,
): string {
  return !highestPrecisionHeldWithoutRules(before) &&
    highestPrecisionHeldWithoutRules(after)
    ? guidedKeysAnnouncement(after)
    : "";
}

/** Move the key at `index` one place earlier (`-1`) or later (`+1`); a move
 * past either end is a no-op. Key order is match order, so this is the guided
 * list's reorder control. */
export function editorWithKeyMoved(
  editor: InviterEditor,
  index: number,
  offset: -1 | 1,
): InviterEditor {
  if (editor.sealed === true) return editor;
  const target = index + offset;
  if (target < 0 || target >= editor.draft.keys.length) return editor;
  const keys = [...editor.draft.keys];
  [keys[index], keys[target]] = [keys[target], keys[index]];
  return { ...editor, draft: { ...editor.draft, keys } };
}

/** What a screen reader hears once the key at `index` of `keys` was moved
 * there. */
export function keyMovedAnnouncement(
  keys: ReadonlyArray<DraftKey>,
  index: number,
): string {
  return (
    `Moved ${sanitizeForDisplay(keys[index].key.name)} to position ` +
    `${index + 1} of ${keys.length}. Keys earlier in the list match first.`
  );
}

/** Set how the agreed keys are exchanged (cascade or single-pass). */
export function editorWithLinkageStrategy(
  editor: InviterEditor,
  linkageStrategy: LinkageStrategy,
): InviterEditor {
  if (editor.sealed === true) return editor;
  return { ...editor, draft: { ...editor.draft, linkageStrategy } };
}

/** Attach, edit, or (with `undefined`) detach the legal agreement. */
export function editorWithLegalAgreement(
  editor: InviterEditor,
  legalAgreement: DraftLegalAgreement | undefined,
): InviterEditor {
  if (editor.sealed === true) return editor;
  return { ...editor, draft: { ...editor.draft, legalAgreement } };
}

/** Load an imported, validated terms document into the session, keeping the
 * inviter's own columns, lifetime, and own-columns choice -- all three are
 * per-party and local, so no terms document states them and an import leaves
 * them where the operator set them. An unsupplyable imported key arrives
 * disabled, never dropped ({@link draftFromTerms}). Imported
 * keys are author-controlled.
 *
 * `metadata` is the column set the import binds against and the draft opens
 * on, for a caller holding roles the file's headers alone do not give -- a
 * configuration opened from the console's mount. The seed's own inference is
 * the default, and stays the grid's reset anchor either way. Count-only terms
 * open the draft with each `role: identifier` column not sent; a common ID
 * that labels the rows is known only once the cleaning is loaded, so
 * {@link editorWithConfigurationCleaning} sets that one. */
export function editorWithImportedTerms(
  editor: InviterEditor,
  csv: AcquiredCsv,
  terms: LinkageTerms,
  metadata: Metadata = editor.seed.metadata,
): InviterEditor {
  if (editor.sealed === true) return editor;
  return {
    ...editor,
    draft: draftFromTerms(
      terms,
      {
        ...editor.seed,
        metadata:
          terms.algorithm === "psi-c"
            ? withIdentifiersNotSent(metadata, metadata)
            : metadata,
      },
      editor.draft.lifetimeSeconds,
      seedRows(csv),
      csv.dateInputFormats,
      editor.draft,
    ),
    keysAuthored: true,
  };
}

/** Set one cleaned field's ordered steps. */
export function editorWithFieldSteps(
  editor: InviterEditor,
  output: string,
  steps: AdvancedInviteDraft["standardization"][number]["steps"],
): InviterEditor {
  if (editor.sealed === true) return editor;
  return {
    ...editor,
    draft: {
      ...editor.draft,
      standardization: editor.draft.standardization.map((transformation) =>
        transformation.output === output
          ? { ...transformation, steps }
          : transformation,
      ),
    },
  };
}

/** Set one cleaned field's shared-value limit and last-name rule, removing
 * either one `settings` leaves out. */
export function editorWithFieldCleaningSettings(
  editor: InviterEditor,
  output: string,
  settings: CleaningSettings,
): InviterEditor {
  if (editor.sealed === true) return editor;
  return {
    ...editor,
    draft: {
      ...editor.draft,
      standardization: editor.draft.standardization.map((transformation) =>
        transformation.output === output
          ? transformationWithCleaningSettings(transformation, settings)
          : transformation,
      ),
    },
  };
}

/** Rebind a cleaned field to a different input column. A field bound to a
 * column it is derived from (`ssn4` from an `ssn` column) takes the default
 * steps that derive it, since steps written for its own type could emit the
 * whole source value. The name typed for a common ID moves with it, and one no
 * column is chosen for takes `input` ({@link draftWithCommonIdColumn}). */
export function editorWithFieldInput(
  editor: InviterEditor,
  output: string,
  input: string,
): InviterEditor {
  if (editor.sealed === true) return editor;
  if (commonIdsToBind(editor.draft).fields.some(({ name }) => name === output))
    return {
      ...editor,
      draft: draftWithCommonIdColumn(editor.draft, output, input),
    };
  const rebound = editor.draft.standardization.map((transformation) =>
    transformation.output === output
      ? { ...transformation, input }
      : transformation,
  );
  const fieldType = authoredLinkageFields(editor.draft.metadata, rebound).find(
    (field) => field.name === output,
  )?.type;
  const columnType = editor.draft.metadata.find(
    (column) => column.name === input,
  )?.type;
  const steps =
    fieldType === undefined || columnType === undefined
      ? undefined
      : derivedFieldSteps(fieldType, columnType);
  return {
    ...editor,
    draft: withCommonIdNamesMoved(editor.draft, {
      ...editor.draft,
      standardization:
        steps === undefined
          ? rebound
          : rebound.map((transformation) =>
              transformation.output === output
                ? { ...transformation, steps }
                : transformation,
            ),
    }),
  };
}

/**
 * Load a configuration's `standardization` block onto a just-imported draft
 * ({@link draftWithConfigurationCleaning}); an absent block leaves the draft's
 * cleaning as the import built it. On a count-only draft the record identifier
 * the loaded keys and cleaning leave is then set not sent
 * ({@link withIdentifiersNotSent}). Returns each transformation that did not
 * load, so the caller names it rather than dropping it unseen.
 */
export function editorWithConfigurationCleaning(
  editor: InviterEditor,
  standardization: Standardization | undefined,
): { editor: InviterEditor; notLoaded: Array<CleaningNotLoaded> } {
  if (editor.sealed === true) return { editor, notLoaded: [] };
  const { draft, notLoaded } =
    standardization === undefined
      ? { draft: editor.draft, notLoaded: [] }
      : draftWithConfigurationCleaning(editor.draft, standardization);
  return {
    editor: { ...editor, draft: draftWithCountOnlyIdentifiersNotSent(draft) },
    notLoaded,
  };
}

/** A count-only draft with its record identifier not sent
 * ({@link withIdentifiersNotSent}); any other draft as it is. */
function draftWithCountOnlyIdentifiersNotSent(
  draft: AdvancedInviteDraft,
): AdvancedInviteDraft {
  if (draft.algorithm !== "psi-c") return draft;
  return {
    ...draft,
    metadata: withIdentifiersNotSent(
      draft.metadata,
      metadataLabelingRows(draft),
    ),
  };
}

/**
 * Load terms and a configuration's cleaning pasted into the import box,
 * bound against the columns as the operator has set them, so a column edit
 * made before the paste holds across it.
 */
export function editorWithPastedConfiguration(
  editor: InviterEditor,
  csv: AcquiredCsv,
  terms: LinkageTerms,
  standardization: Standardization | undefined,
): { editor: InviterEditor; notLoaded: Array<CleaningNotLoaded> } {
  return editorWithConfigurationCleaning(
    editorWithImportedTerms(editor, csv, terms, editor.draft.metadata),
    standardization,
  );
}

/** Remove an authored same-typed field's transformation. Not offered for a
 * common ID, whose column's type or use is what adds and removes its field. */
export function editorWithFieldRemoved(
  editor: InviterEditor,
  output: string,
): InviterEditor {
  if (editor.sealed === true) return editor;
  return {
    ...editor,
    draft: {
      ...editor.draft,
      standardization: editor.draft.standardization.filter(
        (transformation) => transformation.output !== output,
      ),
    },
  };
}

/** Append a same-typed field via the shared {@link draftWithFieldAdded}. */
export function editorWithFieldAdded(
  editor: InviterEditor,
  type: LinkageField["type"],
): InviterEditor {
  if (editor.sealed === true) return editor;
  return { ...editor, draft: draftWithFieldAdded(editor.draft, type) };
}

/** Set the matching algorithm. Ungated -- the exchange honors both members -- so
 * the built terms hold it as authored; a count-only draft outside the shape a
 * count-only run admits blocks generation at {@link validateAdvancedInvite}.
 * Choosing count-only sets the record identifier not sent
 * ({@link withIdentifiersNotSent}), and choosing `psi` again leaves it not
 * sent; any other column still marked to send blocks generation. */
export function editorWithAlgorithm(
  editor: InviterEditor,
  algorithm: AdvancedInviteDraft["algorithm"],
): InviterEditor {
  if (editor.sealed === true) return editor;
  return {
    ...editor,
    draft: draftWithCountOnlyIdentifiersNotSent({ ...editor.draft, algorithm }),
  };
}

/** Set which of this party's own input columns its result file holds beside the
 * partner's values. `"none"` drops the field rather than storing a value for
 * it, so an operator who turns the setting back off leaves a draft
 * indistinguishable from one that never set it -- the config key's own absent
 * state. */
export function editorWithIncludeOwnColumns(
  editor: InviterEditor,
  choice: OwnColumnsChoice,
): InviterEditor {
  if (editor.sealed === true) return editor;
  if (choice === "none") {
    const { includeOwnColumns: _dropped, ...draft } = editor.draft;
    return { ...editor, draft };
  }
  return { ...editor, draft: { ...editor.draft, includeOwnColumns: choice } };
}

/** Set whether this party's result file ends with the `matched_on_key`
 * column. Off drops the field, as {@link editorWithIncludeOwnColumns} drops
 * `"none"`, so a draft turned back off matches one that never set it. */
export function editorWithIncludeMatchingKey(
  editor: InviterEditor,
  chosen: boolean,
): InviterEditor {
  if (editor.sealed === true) return editor;
  if (!chosen) {
    const { includeMatchingKey: _dropped, ...draft } = editor.draft;
    return { ...editor, draft };
  }
  return { ...editor, draft: { ...editor.draft, includeMatchingKey: true } };
}

/** Set whether this party's `column` may hold no value in any row. Off drops
 * it, as {@link editorWithIncludeMatchingKey} does. */
export function editorWithBlankColumnAllowed(
  editor: InviterEditor,
  column: string,
  allowed: boolean,
): InviterEditor {
  if (editor.sealed === true) return editor;
  const { allowedBlankColumns: current, ...draft } = editor.draft;
  const next = withBlankColumnAllowed(current, column, allowed);
  return {
    ...editor,
    draft: next === undefined ? draft : { ...draft, allowedBlankColumns: next },
  };
}

/** Set the whole list of this party's columns that may hold no value in any
 * row, undefined for none. */
export function editorWithAllowedBlankColumns(
  editor: InviterEditor,
  columns: Array<string> | undefined,
): InviterEditor {
  if (editor.sealed === true) return editor;
  const { allowedBlankColumns: _replaced, ...draft } = editor.draft;
  return {
    ...editor,
    draft:
      columns === undefined
        ? draft
        : { ...draft, allowedBlankColumns: columns },
  };
}

/** Set input deduplication. Ungated, as {@link editorWithAlgorithm}: the built
 * terms hold it as authored. */
export function editorWithDeduplicate(
  editor: InviterEditor,
  deduplicate: boolean,
): InviterEditor {
  if (editor.sealed === true) return editor;
  return { ...editor, draft: { ...editor.draft, deduplicate } };
}

/** Restore the recommended cleaning for the current metadata and the keys the
 * draft has turned on -- the cleaning error boundary's recovery, scoped to the
 * cleaning alone. Reading the enabled keys is what keeps the reset from minting
 * a phone, email, street address, ZIP, state or county pipeline whose keys are
 * off, which the terms this draft emits would declare no field for. */
export function editorWithRecommendedCleaning(
  editor: InviterEditor,
  csv: AcquiredCsv,
): InviterEditor {
  if (editor.sealed === true) return editor;
  return {
    ...editor,
    draft: draftWithRecommendedCleaning(
      editor.draft,
      seedRows(csv),
      csv.dateInputFormats,
    ),
  };
}

/** The draft's metadata as its run labels the result's rows: a common ID
 * column that is the file's only ID and that no enabled key matches on is the
 * record identifier there. */
export function metadataLabelingRows(draft: AdvancedInviteDraft): Metadata {
  const { linkageTerms, metadata, standardization } =
    buildAdvancedInvite(draft);
  return withCommonIdAsRowLabel(
    metadata,
    metadata.map((column) => column.name),
    linkageTerms,
    standardization,
  );
}

/** The columns set to Common ID that no enabled key uses. Empty for a draft with
 * no keys at all, whose validation error already says to add one. */
export function unusedCommonIds(draft: AdvancedInviteDraft): Array<string> {
  if (draft.keys.length === 0) return [];
  const { linkageTerms, metadata, standardization } =
    buildAdvancedInvite(draft);
  return unusedCommonIdColumns(metadata, linkageTerms, standardization);
}

/** The fields a key element may reference, in offer order -- the authored
 * field set, so a second same-typed field is offerable. */
export function declaredFieldsFor(
  draft: AdvancedInviteDraft,
): Array<LinkageField> {
  return authoredLinkageFields(draft.metadata, draft.standardization);
}

/**
 * A per-key verdict for the expert editor's badges: @alcove/standardization's
 * `LinkageKeyFitness`, so a badge reads what the Generate gate, the mint, and
 * the run boundary all grade the key at. Its three outcomes -- `satisfiable`,
 * `unsatisfiable` (an element references a field the columns cannot produce), and
 * `dead` (the columns produce every element field, but an element's declared
 * cleaning can never yield a value) -- are documented on that type. An
 * `unsatisfiable` verdict names the first field the columns cannot produce.
 */
export type KeyVerdict = AuthoredKeyGrade;

/** The per-key verdict function behind the expert editor's badges
 * ({@link KeyVerdict}). Grades every draft key at once, in declaration order, so
 * the badge index is the draft index. No verdict for a key that lacks only
 * common IDs with a column to choose: the Cleaning tab asks for them. A key
 * lacking more names the first field no choice supplies. */
export function keySatisfiabilityFor(
  editor: InviterEditor,
): (index: number) => KeyVerdict | undefined {
  const grades = gradeAuthoredKeys(
    editor.draft.metadata,
    editor.draft.standardization,
    editor.seed.columns,
    editor.draft.keys.map((entry) => entry.key),
  );
  const names = suppliableFieldNames(editor.draft);
  const { keys, importedLinkageFields, metadata } = editor.draft;
  return (index) => {
    const grade = grades[index];
    if (grade.fitness !== "unsatisfiable") return grade;
    const { key } = keys[index];
    if (keyIsSupplyable(key, names, importedLinkageFields, metadata))
      return undefined;
    const missingField =
      key.elements.find(({ field }) => !names.has(field))?.field ??
      key.condition?.missingField ??
      grade.missingField;
    return { ...grade, missingField };
  };
}

/** Discard every edit and re-derive the recommended draft from the file,
 * keeping only the inviter's name -- step 3's "Reset to defaults". */
export function resetToRecommended(
  editor: InviterEditor,
  csv: AcquiredCsv,
): InviterEditor {
  if (editor.sealed === true) return editor;
  return editorFromCsv(editor.draft.identity, csv);
}

/** Reconcile an existing session onto a re-profiled file whose column set is
 * unchanged: the authored draft (keys, cleaning, disclosure, transport) is kept and
 * the profile-derived date-of-birth formats are threaded back through the keep-keys
 * reconciliation ({@link setDraftMetadataKeepingKeys}), so a re-profile refreshes the
 * file's facts without discarding the operator's customizations. A sealed session is
 * returned unchanged -- its terms are locked. The caller reseeds instead when the
 * columns changed. */
export function editorReprofiled(
  editor: InviterEditor,
  csv: AcquiredCsv,
): InviterEditor {
  if (editor.sealed === true) return editor;
  return {
    ...editor,
    draft: setDraftMetadataKeepingKeys(
      editor.draft,
      editor.draft.metadata,
      seedRows(csv),
      csv.dateInputFormats,
    ),
  };
}

/** The result of a step-2 column edit: the reconciled session plus any
 * identifier columns the single-identifier rule demoted, for the caller to
 * announce. */
interface ColumnEditResult {
  editor: InviterEditor;
  demotedIdentifiers: Array<string>;
}

function withMetadata(
  editor: InviterEditor,
  csv: AcquiredCsv,
  metadata: AdvancedInviteDraft["metadata"],
  demotedIdentifiers: Array<string>,
): ColumnEditResult {
  return {
    editor: {
      ...editor,
      // Reconcile the standardization on every metadata edit, so a column retype
      // re-derives its cleaning and can never leave a stale transformation minting
      // a name/type-mismatched field into the agreed terms. The keysAuthored guard
      // protects only the authored/imported KEY set from the template-driven key
      // reconciliation (setDraftMetadata), never the standardization.
      draft: (editor.keysAuthored === true
        ? setDraftMetadataKeepingKeys
        : setDraftMetadata)(
        editor.draft,
        metadata,
        seedRows(csv),
        csv.dateInputFormats,
      ),
    },
    demotedIdentifiers,
  };
}

/** Apply the "Type" select: retype a column, letting the draft reconcile its
 * offerable keys and cleaning against the new metadata. */
export function editorWithColumnType(
  editor: InviterEditor,
  csv: AcquiredCsv,
  columnName: string,
  type: SemanticType,
): ColumnEditResult {
  if (editor.sealed === true) return { editor, demotedIdentifiers: [] };
  const { metadata, demotedIdentifiers } = setColumnType(
    editor.draft.metadata,
    columnName,
    type,
  );
  return withMetadata(editor, csv, metadata, demotedIdentifiers);
}

/** Apply the "How it is used" select: change a column's disclosure choice. */
export function editorWithColumnDisclosure(
  editor: InviterEditor,
  csv: AcquiredCsv,
  columnName: string,
  choice: DisclosureChoice,
): ColumnEditResult {
  if (editor.sealed === true) return { editor, demotedIdentifiers: [] };
  const { metadata, demotedIdentifiers } = setColumnDisclosure(
    editor.draft.metadata,
    columnName,
    choice,
  );
  return withMetadata(editor, csv, metadata, demotedIdentifiers);
}

/** Name the common ID field `name` as its control in the column grid reads
 * ({@link draftWithCommonIdName}). */
export function editorWithCommonIdName(
  editor: InviterEditor,
  name: string,
  typed: string,
): InviterEditor {
  if (editor.sealed === true) return editor;
  return { ...editor, draft: draftWithCommonIdName(editor.draft, name, typed) };
}

/**
 * What step 2's polite region says about a {@link ColumnEditResult}'s demoted
 * identifiers. The names are the operator's own CSV headers going into a string
 * sink, so they hold the isolation as characters, the treatment every other
 * column-name sink on the step gives them. Displacing more than one column puts
 * the names in one text block with the separators and the sentence after them;
 * what the isolation does not contain there is stated on `@components/ColumnName`
 * and driven in test/browser/inviterSharing.test.ts.
 */
export function demotionNotice(demoted: ReadonlyArray<string>): string {
  if (demoted.length === 0) return "";
  return `${demoted.map(isolatedColumnName).join(", ")} changed to ignored - only one column can be the record identifier.`;
}

/** The record identifier columns `before` sends and `after` keeps but no
 * longer sends: what choosing count-only stopped sending
 * ({@link editorWithAlgorithm}). Both are the draft's columns as
 * {@link metadataLabelingRows} gives them. */
export function identifiersStoppedSending(
  before: Metadata,
  after: Metadata,
): Array<string> {
  return after
    .filter(
      (column) =>
        column.role === "identifier" &&
        !column.isPayload &&
        before.some(
          (prior) =>
            prior.name === column.name &&
            prior.role === "identifier" &&
            prior.isPayload,
        ),
    )
    .map((column) => column.name);
}

/** What step 2's polite region says about {@link identifiersStoppedSending},
 * the names isolated as {@link demotionNotice} isolates them. */
export function stoppedSendingNotice(names: ReadonlyArray<string>): string {
  if (names.length === 0) return "";
  return `${names.map(isolatedColumnName).join(", ")} ${
    names.length === 1 ? "is" : "are"
  } no longer sent to your partner.`;
}

/** The linkage keys the draft currently authors, in order. */
export function enabledKeys(draft: AdvancedInviteDraft): Array<LinkageKey> {
  return draft.keys.filter((entry) => entry.enabled).map((entry) => entry.key);
}

/** Whether the metadata sits in the two-identifier state the single-identifier
 * rule forbids -- the work column's Problems entry for step 2. */
export function identifierProblem(draft: AdvancedInviteDraft): boolean {
  return hasMultipleIdentifiers(draft.metadata);
}
