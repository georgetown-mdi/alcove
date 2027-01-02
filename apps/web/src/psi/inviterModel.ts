/**
 * The inviter spine's own view model: the quiet facts the Customize menu shows,
 * the problems each step raises, what holds Create back, and the answers table
 * the review step renders. The editor it reads is `inviterEditor`. No React.
 */

import {
  COUNT_ONLY_DECLARED_STRATEGY_STATEMENT,
  COUNT_ONLY_DISCLOSURE_STATEMENT,
} from "@alcove/consent/consentFacts";
import {
  LEGAL_AGREEMENT_FIELD_NOT_STATED,
  summarizeInvitation,
} from "@alcove/consent/invitationSummary";
import {
  LEGAL_AGREEMENT_LABELS,
  LINKAGE_STRATEGY_OPTION_COPY,
  MATCHING_METHOD_LABELS,
  OWN_DUPLICATE_MATCHES,
  RESULTS_DIRECTION_LABELS,
} from "@alcove/consent/termsSettingLabels";
import {
  authoredLinkageFields,
  precisionFloorLabel,
} from "@alcove/standardization/builtInLinkageTerms";
import {
  disclosedColumnNames,
  payloadSendStatedFromMetadata,
  termsStatingDeclaredPayloadSend,
} from "@alcove/linkage-terms/metadata";
import { referencedLinkageFieldNames } from "@alcove/linkage-terms/linkageTermsSchema";
import { runsSinglePassLink } from "@alcove/linkage-terms/linkageTermsPolicy";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { isolatedColumnName } from "@components/ColumnName";

import {
  blankColumnsProblem,
  blankFieldStates,
  columnsMatchedOn,
  notAllowedBlank,
  sweptBlankColumns,
} from "./blankColumns";
import { builtInCleaningMatch, isBuiltInCleaning } from "./builtInCleaning";

import {
  COMMON_ID_COLUMN_NOT_CHOSEN_MESSAGE,
  buildAdvancedInvite,
  buildAdvancedTerms,
  commonIdNames,
  commonIdsToBind,
  inferDateInputFormat,
  validateAdvancedInvite,
} from "./authoring/advancedInvite";

import { DUPLICATE_MATCHES_LABEL } from "./deduplicateChoice";

import { directionForOutput } from "./authoring/advancedInviteTypes";
import { firstProblemNamed } from "./firstProblemNamed";

import {
  LINKAGE_STRATEGY_LABEL,
  SINGLE_PASS_TERMS_STATEMENT,
} from "./linkageStrategyChoice";

import { SEMANTIC_TYPE_LABELS } from "./metadataEditing";

import { OFFLINE_EXCHANGE_REASON } from "./offlineExchangeGate";

import {
  MAKING_SIGNING_KEY,
  NO_SIGNING_IDENTITY_PROBLEM,
  SIGNED_RECEIPT_EFFECT,
} from "./browserSigning";

import {
  IDENTITY_MISSING_PROBLEM,
  UNNAMED_PARTY_PROBLEM,
} from "./receiptsModel";

import { SWEEP_UNCONFIRMED_PROBLEM } from "./runDiagnosticsModel";

import {
  HIGHEST_PRECISION_UNAVAILABLE_PROBLEM,
  highestPrecisionHeldWithoutRules,
  identifierProblem,
  identifiersStoppedSending,
  metadataLabelingRows,
  seedRows,
  stoppedSendingNotice,
} from "./inviterEditor";

import { MATCHING_METHOD_LABEL, countedNoun } from "./formatting";

import type {
  AdvancedField,
  AdvancedInviteDraft,
  AdvancedValidation,
} from "./authoring/advancedInvite";

import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { BlankFieldState } from "./blankColumns";
import type { BlankMatchingColumn } from "@alcove/failure-causes/failureCause";
import type { FieldValueCoverage } from "@alcove/standardization/fieldCoverage";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

import type { AcquiredCsv, InviterEditor } from "./inviterEditor";

import type { HeldReason } from "./heldReason";

/** One quiet fact for the Customize menu; `target` is the tab the
 * fact's label opens. `tone` colors the fact only when the surface needs
 * attention (a failing cleaning pipeline); never conveyed by color alone. */
interface InviterRailFact {
  label: string;
  fact?: string;
  tone?: "attention";
  target: Extract<SpineTarget, "cleaning" | "keys" | "agreement">;
}

/**
 * The Cleaning tab's Customize-menu attention state, from the effective
 * standardization and the full-CSV coverage. A field is "failing" when a run
 * would stop over it ({@link draftBlankFieldStates}). Invalid authored steps are NOT counted here -- {@link
 * validateAdvancedInvite} reports those, so counting them here would
 * double-report. `rates` is null before the first sweep settles, contributing
 * no failing fields.
 */
interface InviterCleaningAttention {
  /** Whether the Cleaning tab needs attention: a failing field, a common ID
   * field with no column chosen, or coverage unavailable. */
  needsAttention: boolean;
  /** The number of failing fields, for the "N field(s) failing" value. */
  failingFieldCount: number;
  /** The Customize-menu fact string: undefined (em-dash) when no attention is
   * needed, else the value -- the failing-field count, the count of common ID
   * fields with no column chosen, or the coverage-unavailable state. */
  railValue: string | undefined;
}

/** {@link blankFieldStates} of the draft's cleaning, under the draft's names
 * for its fields. */
export function draftBlankFieldStates(
  draft: AdvancedInviteDraft,
  rates: ReadonlyMap<string, FieldValueCoverage> | null,
): Map<string, BlankFieldState> {
  if (rates === null) return new Map();
  const { linkageTerms, metadata, standardization } =
    buildAdvancedInvite(draft);
  return blankFieldStates({
    terms: linkageTerms,
    metadata,
    standardization,
    allowedBlankColumns: draft.allowedBlankColumns,
    rates,
    cleaning: draft.standardization,
    termsNames: commonIdNames(draft),
  });
}

/** The types the draft's fields are declared with, by field name. */
function draftFieldTypes(
  draft: AdvancedInviteDraft,
): ReadonlyMap<string, LinkageField["type"]> {
  return new Map(
    authoredLinkageFields(draft.metadata, draft.standardization).map(
      (field) => [field.name, field.type],
    ),
  );
}

/** The columns of the file a key turned on reads that the sweep `rates` found
 * no value in ({@link sweptBlankColumns}), allowed ones included. */
export function draftBlankColumns(
  editor: InviterEditor,
  rates: ReadonlyMap<string, FieldValueCoverage> | null,
): Array<BlankMatchingColumn> {
  if (rates === null) return [];
  const { linkageTerms, metadata, standardization } = buildAdvancedInvite(
    editor.draft,
  );
  // The sweep counts a common ID field under the draft's name for it, and the
  // terms name it as typed.
  const typed = commonIdNames(editor.draft);
  return sweptBlankColumns({
    terms: linkageTerms,
    metadata,
    standardization,
    rates: new Map(
      [...rates].map(([name, rate]) => [typed.get(name) ?? name, rate]),
    ),
  });
}

/** The columns of the file a key turned on reads ({@link columnsMatchedOn}). */
function draftColumnsMatchedOn(draft: AdvancedInviteDraft): Set<string> {
  const { linkageTerms, metadata, standardization } =
    buildAdvancedInvite(draft);
  return columnsMatchedOn({
    terms: linkageTerms,
    metadata,
    standardization,
  });
}

/** The columns the draft allows to be blank that a key turned on reads: the
 * ones the columns step shows as allowed and an invitation takes. */
export function draftAllowedBlankColumns(
  draft: AdvancedInviteDraft,
): Array<string> | undefined {
  if (draft.allowedBlankColumns === undefined) return undefined;
  const read = draftColumnsMatchedOn(draft);
  const kept = draft.allowedBlankColumns.filter((name) => read.has(name));
  return kept.length === 0 ? undefined : kept;
}

/** The `columns` a run stopped over that a key turned on still reads. */
export function draftStoppedColumns(
  draft: AdvancedInviteDraft,
  columns: ReadonlyArray<BlankMatchingColumn>,
): Array<BlankMatchingColumn> {
  const read = draftColumnsMatchedOn(draft);
  return columns.filter(({ name }) => read.has(name));
}

/** The Problems entries of a screen that offers the "May be blank" checkbox:
 * one per blank column not allowed to be. `offersLastFourType` is
 * {@link blankColumnsStep}'s. */
export function blankColumnProblems(
  editor: InviterEditor | undefined,
  rates: ReadonlyMap<string, FieldValueCoverage> | null,
  offersLastFourType = false,
): Array<SpineProblem> {
  if (editor === undefined) return [];
  return notAllowedBlank(
    draftBlankColumns(editor, rates),
    editor.draft.allowedBlankColumns,
  ).map((column) => ({
    key: column.name,
    message: blankColumnsProblem([column], offersLastFourType),
    target: "columns",
  }));
}

/**
 * Derive the Cleaning tab's attention state from the session's standardization,
 * the full-CSV coverage, and whether the coverage sweep failed for good. A
 * field a run would stop over ({@link draftBlankFieldStates}) is failing. No
 * file, or a null (pending) rate map, raises nothing -- coverage is not yet
 * known, not a collapse. A common ID field with no column
 * chosen ({@link commonIdsToBind}) raises attention, and so does a
 * `coverageUnavailable` sweep over a loaded file, each with no failing count.
 */
export function inviterCleaningAttention(
  editor: InviterEditor | undefined,
  rates: ReadonlyMap<string, FieldValueCoverage> | null,
  coverageUnavailable: boolean,
): InviterCleaningAttention {
  const states =
    editor === undefined ? [] : draftBlankFieldStates(editor.draft, rates);
  const failingFieldCount = [...states.values()].filter(
    (state) => state === "stops",
  ).length;
  const toBind =
    editor === undefined ? 0 : commonIdsToBind(editor.draft).fields.length;
  const unavailable = editor !== undefined && coverageUnavailable;
  return {
    needsAttention: failingFieldCount > 0 || toBind > 0 || unavailable,
    failingFieldCount,
    railValue:
      failingFieldCount > 0
        ? `${countedNoun(failingFieldCount, "field")} failing`
        : toBind > 0
          ? `${countedNoun(toBind, "field")} ${toBind === 1 ? "needs" : "need"} a column`
          : unavailable
            ? "Coverage unavailable"
            : undefined,
  };
}

/** The terms, column roles and cleaning the summary restates: the draft's, or
 * those of an opened configuration the steps left unchanged
 * ({@link openedTermsStated}). */
export interface StatedTerms {
  linkageTerms: LinkageTerms;
  metadata: Metadata;
  standardization: Standardization;
}

function draftStatedTerms({ draft }: InviterEditor): StatedTerms {
  return {
    linkageTerms: buildAdvancedTerms(draft),
    metadata: draft.metadata,
    standardization: draft.standardization,
  };
}

/**
 * What the run of an opened configuration states, from the blocks its file
 * holds (`opened`): the columns it sends come from its `metadata` where it
 * shares results, as the terms exchange states them. A block the file leaves
 * out is read from the input, as `editor`'s unedited draft reads it.
 */
export function openedTermsStated(
  opened: Pick<StatedTerms, "linkageTerms"> & Partial<StatedTerms>,
  editor: InviterEditor,
): StatedTerms {
  const metadata = opened.metadata ?? editor.draft.metadata;
  return {
    linkageTerms: termsStatingDeclaredPayloadSend(
      opened.linkageTerms,
      metadata,
    ),
    metadata,
    standardization: opened.standardization ?? editor.draft.standardization,
  };
}

/** The cleaning summary ("3 fields") shared by the Customize fact and the
 * check-your-answers row, so the two surfaces cannot disagree. */
function cleaningFact({ standardization }: StatedTerms): string {
  return countedNoun(standardization.length, "field");
}

/** Whether each field `stated` cleans has the cleaning Alcove fills in for it
 * and its column, and each field a key reads is cleaned. Which columns are used
 * is not a matter of cleaning, so a column left out changes nothing here. */
function cleaningIsFilledIn(
  csv: AcquiredCsv,
  { linkageTerms, metadata, standardization }: StatedTerms,
): boolean {
  const cleaned = new Map(
    standardization.map((entry) => [entry.output, entry]),
  );
  const read = referencedLinkageFieldNames(linkageTerms.linkageKeys);
  return authoredLinkageFields(metadata, standardization)
    .filter(({ name }) => cleaned.has(name) || read.has(name))
    .every(({ name, type }) => {
      const cleaning = cleaned.get(name);
      const column = metadata.find((each) => each.name === cleaning?.input);
      return isBuiltInCleaning(
        builtInCleaningMatch(type, cleaning ?? {}, {
          columnType: column?.type,
          dateInputFormat:
            column?.type === "date_of_birth"
              ? inferDateInputFormat(
                  [column],
                  seedRows(csv),
                  csv.dateInputFormats,
                )
              : undefined,
        }),
      );
    });
}

/** The key-count summary ("2 keys") shared by the Customize fact and the
 * check-your-answers row. */
function keysFact({ linkageTerms }: StatedTerms): string {
  return countedNoun(linkageTerms.linkageKeys.length, "key");
}

/** What the keys were selected with: the built-in rule choice
 * in the library's words, the ones the quick exchange's confirm step uses, or that no
 * rule choice selected keys written in Expert authoring or loaded from a
 * document. */
function rulesSelectedFact(editor: InviterEditor): string {
  const selection = editor.draft.precisionFloorSelection;
  if (editor.keysAuthored === true || selection === undefined)
    return "Keys written in expert authoring or loaded from a document";
  return precisionFloorLabel(selection.floor);
}

/**
 * The Customize group's quiet facts, read live from the draft: cleaning
 * pipeline count, authored key count, and the agreement reference. Undefined
 * facts render as the em-dash "nothing yet" mark. When cleaning coverage is
 * failing ({@link inviterCleaningAttention}), the Cleaning fact is coloured as
 * information and names the failing-field count instead, matching the acceptor.
 * `stated` replaces the draft's terms where the run takes an opened
 * configuration's.
 */
export function inviterRailFacts(
  editor: InviterEditor | undefined,
  attention?: InviterCleaningAttention,
  stated: StatedTerms | undefined = editor && draftStatedTerms(editor),
): Array<InviterRailFact> {
  const cleaningAttention =
    editor !== undefined && attention?.needsAttention === true;
  return [
    {
      label: "Cleaning",
      fact:
        stated === undefined
          ? undefined
          : cleaningAttention
            ? attention.railValue
            : cleaningFact(stated),
      tone: cleaningAttention ? "attention" : undefined,
      target: "cleaning",
    },
    {
      label: "Matching keys",
      fact: stated === undefined ? undefined : keysFact(stated),
      target: "keys",
    },
    {
      label: "Legal agreement",
      fact: stated?.linkageTerms.legalAgreement?.reference,
      target: "agreement",
    },
  ];
}

/** The Review & create value of the Legal agreement row while none is
 * attached. */
export const NO_LEGAL_AGREEMENT = "None (optional)";

/** A console section a Problems entry or a Change link can navigate to: a spine
 * step or a Customize tab. */
export type SpineTarget =
  "file" | "columns" | "review" | "cleaning" | "keys" | "agreement";

/** The section that owns each validation field, so a Problems entry can link
 * to where the fix lives. */
const FIELD_TARGETS: Record<AdvancedField, SpineTarget> = {
  identity: "file",
  output: "columns",
  payload: "columns",
  fieldName: "columns",
  keys: "keys",
  standardization: "cleaning",
  lifetime: "review",
  legalReference: "agreement",
  legalPurpose: "agreement",
  legalExpiration: "agreement",
};

/** One entry in the work column's Problems block: the message and the section
 * that can resolve it. `key` is a stable per-entry render key for entries whose
 * messages may repeat (two same-typed failing fields bound to one column);
 * absent, the message is the key. `notFilledIn` marks a value still to be
 * filled in, in place of one that was refused. */
export interface SpineProblem {
  message: string;
  target: SpineTarget;
  key?: string;
  notFilledIn?: true;
}

/** Validate the draft for the create gate -- the AdvancedInvite model's own
 * validation over the console's session. A key list emptied only because
 * Highest precision stays chosen ({@link highestPrecisionHeldWithoutRules})
 * names that choice rather than Expert authoring: broader matching lists
 * rules for these columns. */
export function reviewValidation(
  editor: InviterEditor,
  now: Date = new Date(),
): AdvancedValidation {
  const validation = validateAdvancedInvite(editor.draft, editor.seed, now, {
    keysAuthored: editor.keysAuthored === true,
  });
  if (!highestPrecisionHeldWithoutRules(editor)) return validation;
  return {
    ...validation,
    errors: {
      ...validation.errors,
      keys: HIGHEST_PRECISION_UNAVAILABLE_PROBLEM,
    },
  };
}

/**
 * The work column's Problems entries for a failing cleaning pipeline: one per
 * field a run would stop over ({@link draftBlankFieldStates}), de-duplicated by
 * field name (the same key
 * {@link inviterCleaningAttention} counts by, so the rail count and the entry
 * count agree). Each entry names the field's safe semantic-type label -- never
 * the partner-controlled field name -- plus the input column when the draft
 * authors more than one field of that type. File-dependent (needs the
 * full-CSV coverage), so it lives beside {@link spineProblems} rather than
 * inside {@link validateAdvancedInvite}; the console merges the two. Empty
 * before a file is read, before the first sweep settles, or when nothing
 * collapses.
 */
export function cleaningCoverageProblems(
  editor: InviterEditor | undefined,
  rates: ReadonlyMap<string, FieldValueCoverage> | null,
): Array<SpineProblem> {
  if (editor === undefined || rates === null) return [];
  const typeByName = draftFieldTypes(editor.draft);
  const authoredPerType = new Map<LinkageField["type"], number>();
  for (const transformation of editor.draft.standardization) {
    const type = typeByName.get(transformation.output);
    if (type !== undefined)
      authoredPerType.set(type, (authoredPerType.get(type) ?? 0) + 1);
  }
  const seen = new Set<string>();
  const problems: Array<SpineProblem> = [];
  const states = draftBlankFieldStates(editor.draft, rates);
  for (const transformation of editor.draft.standardization) {
    if (states.get(transformation.output) !== "stops") continue;
    if (seen.has(transformation.output)) continue;
    seen.add(transformation.output);
    const type = typeByName.get(transformation.output);
    if (type === undefined) continue;
    const label =
      (authoredPerType.get(type) ?? 0) > 1
        ? `"${SEMANTIC_TYPE_LABELS[type]}" (from ${transformation.input})`
        : `"${SEMANTIC_TYPE_LABELS[type]}"`;
    problems.push({
      key: transformation.output,
      message: `Cleaning: ${label} produces no value in any row`,
      target: "cleaning",
    });
  }
  return problems;
}

/**
 * The work column's Problems block as an error summary: the single-identifier
 * conflict (which only inference can seed) plus every validation error, each
 * pointing at the section that owns the fix. Empty when the draft can mint.
 */
export function spineProblems(
  editor: InviterEditor | undefined,
  now: Date = new Date(),
): Array<SpineProblem> {
  if (editor === undefined) return [];
  const problems: Array<SpineProblem> = [];
  if (identifierProblem(editor.draft))
    problems.push({
      message: "Choose a single record identifier",
      target: "columns",
    });
  const { errors } = reviewValidation(editor, now);
  for (const [field, message] of Object.entries(errors)) {
    problems.push({
      message,
      target:
        message === COMMON_ID_COLUMN_NOT_CHOSEN_MESSAGE
          ? "cleaning"
          : FIELD_TARGETS[field as AdvancedField],
      ...(field === "legalReference" &&
      editor.draft.legalAgreement?.reference.trim() === ""
        ? { notFilledIn: true as const }
        : {}),
    });
  }
  return problems;
}

/** The review step's action where it leads to an invitation. In the console it
 * runs `alcove invite`, then `alcove exchange`, over the working folder's
 * `alcove.yaml` as written. */
export const CREATE_INVITATION_LABEL = "Create invitation";

/** Why another try of a stopped run, and what closes, opens again, or rewrites
 * the opened configuration, are held while an exchange is being started or an
 * invitation created. */
export const START_UNDER_WAY_HOLD =
  "Wait until the exchange has started or the invitation is created. If " +
  "neither happens, the review step says why.";

/** What the review step's action does: create the invitation
 * (`CREATE_INVITATION_LABEL`), or start an opened configuration's exchange
 * (`START_OPENED_EXCHANGE_LABEL`). */
export type InviterCreateAction = "create" | "start";

const BEFORE_ACTION: Record<InviterCreateAction, string> = {
  create: "before you can create.",
  start: "before you can start the exchange.",
};

/** The sentence a live region speaks for `count` problems the work column lists
 * above the step heading, read apart from that list; `first` is the message of
 * the first of them. */
export function problemsAboveAnnouncement(
  count: number,
  action: InviterCreateAction = "create",
  first?: string,
): string {
  return `${count === 1 ? "A problem" : `${count} problems`} above must be resolved ${BEFORE_ACTION[action]}${firstProblemNamed(count, first)}`;
}

/** The `listed` problems that step 2's region for edits speaks of: all but the
 * `blankColumns` entries among them ({@link blankColumnProblems}), which that
 * step speaks from a region of their own. */
export function problemsWithoutBlankColumns(
  listed: ReadonlyArray<SpineProblem>,
  blankColumns: ReadonlyArray<SpineProblem>,
): Array<SpineProblem> {
  return listed.filter((problem) => !blankColumns.includes(problem));
}

/**
 * What step 2's polite region says of the problems an edit there raised: how
 * many of `listed` are not among `listedBefore`, and the first of those, or ""
 * where there are none. The list renders above the step heading, out of view
 * of the choice that added to it. `listedBefore` is the messages listed before
 * the edit, undefined where there is no edit to speak of.
 */
export function raisedProblemsAnnouncement(
  listedBefore: ReadonlyArray<string> | undefined,
  listed: ReadonlyArray<SpineProblem>,
  action: InviterCreateAction = "create",
): string {
  const raised = problemsRaised(listedBefore, listed);
  return raised.length === 0
    ? ""
    : problemsAboveAnnouncement(raised.length, action, raised[0].message);
}

/** The line step 2 shows under its table for the problems
 * {@link raisedProblemsAnnouncement} speaks of, which the list above the step
 * heading states in full, or "" where there are none. */
export function raisedProblemsPointer(
  listedBefore: ReadonlyArray<string> | undefined,
  listed: ReadonlyArray<SpineProblem>,
): string {
  const { length } = problemsRaised(listedBefore, listed);
  return length === 0
    ? ""
    : `Your last change caused ${length === 1 ? "a problem" : `${length} problems`}. See Problems at the top of this page.`;
}

function problemsRaised(
  listedBefore: ReadonlyArray<string> | undefined,
  listed: ReadonlyArray<SpineProblem>,
): Array<SpineProblem> {
  return listedBefore === undefined
    ? []
    : listed.filter(({ message }) => !listedBefore.includes(message));
}

/** What step 2's polite region says of the matching method changing: the
 * identifier columns the change stopped sending, or "". */
export function methodChangeNotice(
  before: InviterEditor,
  after: InviterEditor,
): string {
  return stoppedSendingNotice(
    identifiersStoppedSending(
      metadataLabelingRows(before.draft),
      metadataLabelingRows(after.draft),
    ),
  );
}

/** What holds the create on the review step, in the reading order of the screen
 * itself: the blocker no edit here clears, then the transport's own setup, the
 * cards below it, and the spine's outstanding problems last. */
export interface InviterCreateGates {
  /** Why an open configuration withholds the run, `undefined` where none does:
   * one on a channel the console does not conduct. Already a complete sentence
   * naming the channel and both remedies, used as-is. */
  runWithheld: string | undefined;
  /** Why the start waits while the console opens, closes, saves, or updates
   * the configuration, `undefined` while it does none of these. Already a
   * complete sentence, used as-is. */
  configurationBusy: string | undefined;
  /** Why the chosen transport's card is disabled, `undefined` where it is not:
   * one chosen before a configuration on another channel was opened. The
   * card's own description, used as-is. */
  transportUnavailable: string | undefined;
  /** The device reports no network and the chosen transport begins a live run
   * (a save-a-file transport connects to nothing, so it is never held). */
  offlineBlocked: boolean;
  /** An SFTP exchange chosen to run here has no connection authored yet. */
  connectionIncomplete: boolean;
  /** Why an SFTP exchange run in this browser cannot be created yet, naming
   * the relay or the first field to fill in or correct, `undefined` when it
   * can. Already a complete sentence, used as-is. */
  hostedSftpHeld: HeldReason | undefined;
  /** Why a WebRTC exchange chosen to run here cannot be created yet, with no
   * coordination server set or with the choice withheld, `undefined` when
   * neither. Already a complete sentence, used as-is. */
  coordinationServerHeld: string | undefined;
  /** Whether the browser exchange's Connection settings hold a value a field
   * refuses. */
  connectionSettingsBlocked: boolean;
  /** Whether the browser exchange's Allowed relays hold a line the field
   * refuses. */
  allowedRelaysBlocked: boolean;
  /** Whether the opened configuration's relay fields hold a value a save
   * cannot send. */
  openedRelayBlocked: boolean;
  /** Why the split rendezvous and the retain choice disagree, `undefined` when
   * they do not. Already a complete, remedy-naming sentence, used as-is. */
  splitDirectoryProblem: string | undefined;
  /** What the file-handling card holds that a run refuses. */
  exchangeFilesProblems: ReadonlyArray<string>;
  /** What the connection-tuning card holds that a run refuses. */
  connectionTuningProblems: ReadonlyArray<string>;
  /** What the diagnostics-and-recovery card waits for, an unconfirmed sweep. */
  runDiagnosticsProblems: ReadonlyArray<string>;
  /** What the receipts card holds that a run refuses. */
  receiptsProblems: ReadonlyArray<string>;
  /** Whether the opened configuration's other settings hold a value a save
   * cannot send. */
  otherSettingsBlocked: boolean;
  /** Why the signing identity and the name these terms state diverge, in the
   * console's own words, or undefined when they agree or nothing signs. Already
   * a complete sentence naming both values and both remedies, used as-is: the
   * receipts card holds neither remedy, so the operator meets it here. On a
   * browser run, why its signed receipt cannot start
   * (`browserSigningProblem`). While the missing key is being made, the line
   * saying so (`MAKING_SIGNING_KEY`). */
  signingIdentityDivergence: string | undefined;
  /** How many spine problems the draft holds; they are named last because the
   * cards above are collapsed disclosures whose own notice is invisible until
   * opened, while a spine problem is already listed in the work column. */
  problemCount: number;
  /** The message of the first of them, as the work column lists it. */
  firstProblem?: string | undefined;
  /** Whether each of them is a value not filled in yet. */
  problemsNotFilledIn?: boolean;
}

/** The create gate and the two sentences that state it: what the step shows
 * beside the button, and what it announces to assistive tech at the button. */
type InviterCreateStatus = {
  /** The visible line under the create action. */
  statusLine: string;
  /** The live-region sentence, which names the action in full because it is read
   * apart from the button it sits beside. */
  announcement: string;
} & (
  | /** Every gate is clear, which is what the create action enables on. */
    { ready: true }
  | {
      ready: false;
      /** Whether the line says what is still to be done, or what was
       * refused. */
      kind: HeldReason["kind"];
    }
);

function heldCreate(
  statusLine: string,
  announcement: string,
  kind: HeldReason["kind"] = "refused",
): InviterCreateStatus {
  return { ready: false, statusLine, kind, announcement };
}

/** The signing and settings-card problems that are a step not taken yet. */
const PROBLEMS_NOT_FILLED_IN: ReadonlySet<string> = new Set([
  IDENTITY_MISSING_PROBLEM,
  MAKING_SIGNING_KEY,
  NO_SIGNING_IDENTITY_PROBLEM,
  SWEEP_UNCONFIRMED_PROBLEM,
  UNNAMED_PARTY_PROBLEM,
]);

/** The kind of a hold on settings-card or signing `problems`: waiting where
 * each is a step not taken yet. */
export function problemsKind(
  problems: ReadonlyArray<string>,
): HeldReason["kind"] {
  return problems.every((problem) => PROBLEMS_NOT_FILLED_IN.has(problem))
    ? "waiting"
    : "refused";
}

/** The cards that hold the create on their own problems, in the screen's
 * order, by what each one's settings are called. */
const CARD_PROBLEMS = [
  ["exchangeFilesProblems", "file-handling"],
  ["connectionTuningProblems", "connection-tuning"],
  ["runDiagnosticsProblems", "diagnostics-and-recovery"],
  ["receiptsProblems", "receipts-and-record-keeping"],
] as const;

/**
 * The review step's create gate with both of its sentences, derived together
 * so the button's enabled state, the line beside it, and the announcement
 * cannot disagree -- a gate reachable by only one of the three is
 * unrepresentable here. The visible line and the announcement differ in
 * wording alone: the line sits beside an action that names itself, the
 * announcement is read on its own.
 *
 * The chain follows the screen's reading order: an operator working down it
 * meets the first unresolved card first. Three gates are not cleared on this
 * step: the open configuration's channel, whose remedies are the command line
 * and closing it on the file step; the offline one; and the signing-identity
 * divergence, whose two remedies are the name on the file step and a re-key at
 * the command line. Both sentences name the step's `action`.
 */
export function inviterCreateStatus(
  gates: InviterCreateGates,
  action: InviterCreateAction = "create",
): InviterCreateStatus {
  const before = BEFORE_ACTION[action];
  if (gates.runWithheld !== undefined)
    return heldCreate(gates.runWithheld, gates.runWithheld);
  if (gates.configurationBusy !== undefined)
    return heldCreate(
      gates.configurationBusy,
      gates.configurationBusy,
      "waiting",
    );
  if (gates.transportUnavailable !== undefined)
    return heldCreate(gates.transportUnavailable, gates.transportUnavailable);
  if (gates.offlineBlocked)
    return heldCreate(
      OFFLINE_EXCHANGE_REASON,
      OFFLINE_EXCHANGE_REASON,
      "waiting",
    );
  if (gates.connectionIncomplete)
    return heldCreate(
      "Set up the SFTP connection above to continue.",
      `Set up the SFTP connection above ${before}`,
      "waiting",
    );
  if (gates.hostedSftpHeld !== undefined)
    return heldCreate(
      gates.hostedSftpHeld.line,
      gates.hostedSftpHeld.line,
      gates.hostedSftpHeld.kind,
    );
  if (gates.coordinationServerHeld !== undefined)
    return heldCreate(
      gates.coordinationServerHeld,
      gates.coordinationServerHeld,
      "waiting",
    );
  if (gates.connectionSettingsBlocked)
    return heldCreate(
      "Resolve the connection settings above to continue.",
      `Resolve the connection settings above ${before}`,
    );
  if (gates.allowedRelaysBlocked)
    return heldCreate(
      "Resolve the allowed relays above to continue.",
      `Resolve the allowed relays above ${before}`,
    );
  if (gates.openedRelayBlocked)
    return heldCreate(
      "Correct the relay settings above to continue.",
      `Correct the relay settings above ${before}`,
    );
  if (gates.splitDirectoryProblem !== undefined)
    return heldCreate(gates.splitDirectoryProblem, gates.splitDirectoryProblem);
  const card = CARD_PROBLEMS.find(([field]) => gates[field].length > 0);
  if (card !== undefined) {
    const [field, settings] = card;
    const first = firstProblemNamed(gates[field].length, gates[field][0]);
    return heldCreate(
      `Resolve the ${settings} settings above to continue.${first}`,
      `Resolve the ${settings} settings above ${before}${first}`,
      problemsKind(gates[field]),
    );
  }
  if (gates.otherSettingsBlocked)
    return heldCreate(
      "Correct the other settings in alcove.yaml above to continue.",
      `Correct the other settings in alcove.yaml above ${before}`,
    );
  if (gates.signingIdentityDivergence !== undefined)
    return heldCreate(
      gates.signingIdentityDivergence,
      gates.signingIdentityDivergence,
      problemsKind([gates.signingIdentityDivergence]),
    );
  if (gates.problemCount > 0)
    return heldCreate(
      `Resolve ${gates.problemCount === 1 ? "the problem" : `the ${gates.problemCount} problems`} above to continue.${firstProblemNamed(gates.problemCount, gates.firstProblem)}`,
      problemsAboveAnnouncement(gates.problemCount, action, gates.firstProblem),
      gates.problemsNotFilledIn === true ? "waiting" : "refused",
    );
  return action === "start"
    ? {
        ready: true,
        statusLine: "Ready to start.",
        announcement: "Ready to start the exchange.",
      }
    : {
        ready: true,
        statusLine: "Ready to create.",
        announcement: "Ready to create the invitation.",
      };
}

/** A disclosure stated under a check-your-answers row's value, in the words
 * the partner's terms panel states it. `keyNames` are the keys a missing-field
 * condition line covers, sanitized for display. */
interface AnswersNote {
  statement: string;
  keyNames?: ReadonlyArray<string>;
}

/** One check-your-answers row: the term, its display value, the disclosures
 * stated under it, and the section its Change link navigates to, absent for a
 * setting of step 3 itself. */
interface AnswersRow {
  label: string;
  value: string;
  mono?: boolean;
  notes?: ReadonlyArray<AnswersNote>;
  changeTarget?: SpineTarget;
}

/**
 * The disclosures the partner's terms panel (`InvitationTerms`) states for
 * `terms`, grouped by the review row each sits under: what a count-only run
 * reveals under the matching method, the strategy note under the linkage
 * strategy, and the missing-field condition lines under the keys.
 */
function answersDisclosures(terms: LinkageTerms): {
  matchingMethod: Array<AnswersNote>;
  linkageStrategy: Array<AnswersNote>;
  keys: Array<AnswersNote>;
} {
  return {
    matchingMethod:
      terms.algorithm === "psi-c"
        ? [{ statement: COUNT_ONLY_DISCLOSURE_STATEMENT }]
        : [],
    linkageStrategy: runsSinglePassLink(terms)
      ? [{ statement: SINGLE_PASS_TERMS_STATEMENT }]
      : terms.linkageStrategy === "single-pass"
        ? [{ statement: COUNT_ONLY_DECLARED_STRATEGY_STATEMENT }]
        : [],
    keys: summarizeInvitation({ linkageTerms: terms }).conditionLines.map(
      (line) => ({ statement: line.statement, keyNames: line.keyNames }),
    ),
  };
}

/** Each value of the attached agreement, or one row saying none is attached. */
function legalAgreementRows({
  legalAgreement,
}: LinkageTerms): Array<AnswersRow> {
  if (legalAgreement === undefined)
    return [
      {
        label: "Legal agreement",
        value: NO_LEGAL_AGREEMENT,
        changeTarget: "agreement",
      },
    ];
  const { reference, purpose, expirationDate } = legalAgreement;
  return [
    {
      label: LEGAL_AGREEMENT_LABELS.reference,
      value: reference,
      mono: true,
      changeTarget: "agreement",
    },
    {
      label: LEGAL_AGREEMENT_LABELS.purpose,
      value: purpose ?? LEGAL_AGREEMENT_FIELD_NOT_STATED,
      changeTarget: "agreement",
    },
    {
      label: LEGAL_AGREEMENT_LABELS.expirationDate,
      value: expirationDate ?? LEGAL_AGREEMENT_FIELD_NOT_STATED,
      mono: expirationDate !== undefined,
      changeTarget: "agreement",
    },
  ];
}

/** The check-your-answers table: the full proposal restated before the point
 * of no return, each row's Change link navigating to the spine step or
 * Customize tab that owns the term. Step 3's own settings are not restated,
 * apart from a signed receipt (`signsReceipt`), which can stop the exchange.
 * `stated` replaces the draft's terms where the run takes an opened
 * configuration's. */
export function answersRows(
  editor: InviterEditor,
  csv: AcquiredCsv,
  {
    signsReceipt = false,
    stated = draftStatedTerms(editor),
  }: {
    signsReceipt?: boolean;
    stated?: StatedTerms;
  } = {},
): Array<AnswersRow> {
  const terms = stated.linkageTerms;
  const sent = payloadSendStatedFromMetadata(terms)
    ? disclosedColumnNames(stated.metadata)
    : [];
  const disclosures = answersDisclosures(terms);
  return [
    {
      label: "Your name or agency",
      value: editor.draft.identity,
      changeTarget: "file",
    },
    {
      label: "Your file",
      value: `${sanitizeForDisplay(csv.fileName)} - ${countedNoun(csv.rowCount, "row")}`,
      mono: true,
      changeTarget: "file",
    },
    {
      label: MATCHING_METHOD_LABEL,
      value: MATCHING_METHOD_LABELS[terms.algorithm],
      notes: disclosures.matchingMethod,
      changeTarget: "columns",
    },
    {
      label: "Results go to",
      value: RESULTS_DIRECTION_LABELS[directionForOutput(terms.output)],
      changeTarget: "columns",
    },
    {
      label: "Columns shared",
      value: sent.length > 0 ? sent.map(isolatedColumnName).join(", ") : "None",
      mono: sent.length > 0,
      changeTarget: "columns",
    },
    {
      label: "Cleaning",
      value: `${cleaningFact(stated)}, ${
        cleaningIsFilledIn(csv, stated)
          ? "filled in from your file"
          : "set by you"
      }`,
      changeTarget: "cleaning",
    },
    {
      label: "Matching keys",
      value: runsSinglePassLink(terms)
        ? keysFact(stated)
        : `${keysFact(stated)}, tried in order`,
      notes: disclosures.keys,
      changeTarget: "keys",
    },
    {
      label: LINKAGE_STRATEGY_LABEL,
      value: LINKAGE_STRATEGY_OPTION_COPY[terms.linkageStrategy].label,
      notes: disclosures.linkageStrategy,
      changeTarget: "keys",
    },
    {
      label: "Rules selected",
      value: rulesSelectedFact(editor),
      changeTarget: "keys",
    },
    {
      label: DUPLICATE_MATCHES_LABEL,
      value:
        OWN_DUPLICATE_MATCHES[terms.deduplicate ? "allowed" : "notAllowed"],
      changeTarget: "keys",
    },
    ...legalAgreementRows(terms),
    ...(signsReceipt
      ? [
          {
            label: "Signed receipt",
            value: "On",
            notes: [{ statement: SIGNED_RECEIPT_EFFECT }],
          },
        ]
      : []),
  ];
}
