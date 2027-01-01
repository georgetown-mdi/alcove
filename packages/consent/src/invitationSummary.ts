import {
  dateFormatComponents,
  DEFAULT_DATE_INPUT_FORMAT,
  DEFAULT_DATE_OUTPUT_FORMAT,
  FAN_OUT_FUNCTION_NAMES,
} from "@alcove/standardization/standardization";
import {
  coalesceSubstitutesConstant,
  CONSENT_VERDICT_PARAM_NAMES,
  gradeElementPipeline,
  parseDateInputDropsEveryRecord,
} from "@alcove/standardization/linkageSatisfiability";
import {
  DEFAULT_MAX_DISPLAY_LENGTH,
  displayText,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { linkageKeyIsLessCertain } from "./lessCertainKey.ts";
import { linkageKeyOneFieldMark } from "./oneFieldKey.ts";
import type { OneFieldKeyMark } from "./oneFieldKey.ts";
import { missingFieldConditionStatement } from "./consentFacts.ts";
import {
  admitsMissingFieldConditionType,
  MISSING_FIELD_CONDITION_TYPE_WORDS,
} from "@alcove/linkage-terms/linkageKeyCondition";
import {
  frozenLookupTable,
  frozenLookupTableEntry,
} from "@alcove/linkage-terms/frozenLookupTable";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { redactAndDisplayPartyIdentity } from "./partyIdentityDisplay.ts";

import {
  AT_LEAST_TWO_CHARACTERS_LABEL,
  declaredParamEntries,
  describedTransformParamEntry,
  isAtLeastTwoCharactersFilter,
  MAX_DISPLAYED_PARAMS,
} from "@alcove/linkage-terms/transformParamDisplay";
import { endpointRequiresRetainedFiles } from "@alcove/exchange-file/invitation";
import type { InvitationToken } from "@alcove/exchange-file/invitation";
import { linkageKeyFieldNames } from "@alcove/linkage-terms/linkageTermsSchema";
import {
  builtInAllowedCharacters,
  builtInRuleChoiceOf,
  linkageKeyIsBuiltIn,
} from "@alcove/standardization/builtInLinkageTerms";
import type { PrecisionFloor } from "@alcove/standardization/builtInLinkageTerms";
import {
  bothSidedDeduplicateRefused,
  declaresNoPayloadColumn,
  deduplicateIsImplementedForStrategy,
  runsSinglePassLink,
  termsResolveCandidateSets,
  withholdsSenderAssociationTable,
} from "@alcove/linkage-terms/linkageTermsPolicy";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { termsDeclareCandidateSet } from "@alcove/linkage-terms/fanOutFunctions";
import type {
  LinkageField,
  LinkageKey,
  LinkageKeyElement,
  LinkageStrategy,
  LinkageTerms,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { Algorithm } from "@alcove/linkage-terms/algorithm";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";

/**
 * Label per linkage-field type. `type` is a schema-validated enum, so the
 * labels render verbatim; the field `name` is partner free text, shown only
 * beside a `common_id` label ({@link fieldLabelsByName}). Typed
 * {@link Displayable} because a label shares display fields with the sanitized
 * fallback in {@link summarizeKey}.
 */
const FIELD_TYPE_LABELS: Record<LinkageField["type"], Displayable> = {
  first_name: displayText`First name`,
  last_name: displayText`Last name`,
  date_of_birth: displayText`Date of birth`,
  ssn: displayText`Social Security number`,
  ssn4: displayText`Last 4 of Social Security number`,
  common_id: displayText`Common ID`,
  phone_number: displayText`Phone number`,
  email_address: displayText`Email address`,
  street_number: displayText`Street number`,
  street_name: displayText`Street name`,
  unit: displayText`Apartment or unit number`,
  city: displayText`City`,
  zip_code: displayText`ZIP code`,
  state: displayText`State`,
  county: displayText`County`,
};

/**
 * Compact label per field type for the per-key one-liner
 * ({@link InvitationKeySummary.headerFields}). `ssn4` keeps "(last 4)" because
 * full SSN versus last 4 is a disclosure difference the acceptor must see.
 */
const COMPACT_FIELD_TYPE_LABELS: Record<LinkageField["type"], Displayable> = {
  first_name: displayText`first name`,
  last_name: displayText`last name`,
  date_of_birth: displayText`date of birth`,
  ssn: displayText`SSN`,
  ssn4: displayText`SSN (last 4)`,
  common_id: displayText`common ID`,
  phone_number: displayText`phone`,
  email_address: displayText`email`,
  street_number: displayText`street number`,
  street_name: displayText`street name`,
  unit: displayText`unit number`,
  city: displayText`city`,
  zip_code: displayText`ZIP`,
  state: displayText`state`,
  county: displayText`county`,
};

/** The compact label of a field of `type`, for text that names the field by
 * its column: it holds none of the terms' own words. */
export function compactFieldTypeLabel(type: LinkageField["type"]): Displayable {
  return COMPACT_FIELD_TYPE_LABELS[type];
}

/** One linkage field's {@link FIELD_TYPE_LABELS} and
 * {@link COMPACT_FIELD_TYPE_LABELS} labels as shown for that field. */
interface FieldLabels {
  full: Displayable;
  compact: Displayable;
}

/**
 * Whether a `common_id` field's name is the words of its type's label, however
 * capitalized or separated (`common_id`, `Common ID`), so a display shows them
 * once.
 */
export function nameRepeatsCommonIdLabel(name: string): boolean {
  return name.toLowerCase().replace(/[ _-]+/g, "") === "commonid";
}

/**
 * A partner's name, already redacted and escaped, in double quotes. A quote
 * inside it is escaped, so the name cannot close its own quotes.
 */
export function inDisplayQuotes(shown: Displayable): Displayable {
  const inner = shown.replaceAll('"', '\\"') as Displayable;
  return displayText`"${inner}"`;
}

/**
 * Each field's labels by field name. A `common_id` label is followed by the
 * field's name, redacted, escaped, and in quotes, since the type alone does not
 * say which ID is meant. The name is left out where it repeats the label, unless
 * a second field's name does too.
 */
export function fieldLabelsByName(
  fields: ReadonlyArray<LinkageField>,
): Map<string, FieldLabels> {
  const severalRepeatTheLabel =
    fields.filter(
      ({ name, type }) =>
        type === "common_id" && nameRepeatsCommonIdLabel(name),
    ).length > 1;
  return new Map(
    fields.map(({ name, type }) => {
      const full = FIELD_TYPE_LABELS[type];
      const compact = COMPACT_FIELD_TYPE_LABELS[type];
      if (
        type !== "common_id" ||
        (nameRepeatsCommonIdLabel(name) && !severalRepeatTheLabel)
      )
        return [name, { full, compact }];
      const shown = inDisplayQuotes(redactAndSanitizeForDisplay(name));
      return [
        name,
        {
          full: displayText`${full} ${shown}`,
          compact: displayText`${compact} ${shown}`,
        },
      ];
    }),
  );
}

/**
 * Label per fuzzy-comparison expansion (a schema-validated enum). Each loosens
 * the match and, under `psi`, widens what is disclosed.
 */
export const FUZZY_COMPARISON_LABELS: Record<
  NonNullable<LinkageKeyElement["generateFuzzyComparisons"]>,
  string
> = {
  transpositions: "two-digit transpositions",
  edit_distances: "single-character edits",
  adjacent_years: "adjacent years",
  adjacent_days: "adjacent days, one day either side",
  day_month_swaps: "day and month exchanged",
};

/**
 * Description of what each transform function does to matching, keyed by its
 * raw `snake_case` name. A name the pipeline does not recognize has no entry
 * and shows as the bare sanitized name. Exported so the coverage test can
 * assert its key set equals {@link STANDARDIZATION_FUNCTION_NAMES} in both
 * directions.
 * @internal
 */
export const TRANSFORM_FUNCTION_GLOSSARY = frozenLookupTable({
  remove_non_ascii:
    "Deletes every character outside the ASCII set before matching. An accented letter, emoji, or symbol is dropped entirely, not simplified.",
  replace_separators_with_spaces:
    "Turns hyphens, dashes, apostrophes (straight or curly), ampersands, slashes, and underscores into spaces before matching.",
  squash_spaces:
    "Turns every run of whitespace, including tabs, line breaks, and non-breaking spaces, into a single space before matching.",
  remove_punctuation: "Removes punctuation and symbols before matching.",
  remove_dashes: "Removes hyphens before matching.",
  trim_whitespace: "Removes leading and trailing spaces before matching.",
  to_upper_case:
    "Upper-cases the value before matching, so values differing only in letter case can match.",
  to_lower_case:
    "Lower-cases the value before matching, so values differing only in letter case can match.",
  remove_accents:
    "Strips accents and diacritics but keeps the base letter, and spells out letters such as sharp s and O-stroke in ASCII, before matching, so accented and unaccented spellings can match.",
  remove_affixes:
    "Removes name titles (Mr., Dr.) from the start and suffixes (Jr., III) from the end of the name before matching, always keeping at least one word.",
  substring:
    "Matches on only part of the value, not the whole value, so more values can match.",
  parse_date:
    "Reformats the date to a canonical form before matching, so dates written in different formats can match.",
  pad_left:
    "Left-pads the value to a fixed length before matching (e.g. zero-filling a short identifier).",
  phonetic:
    "Matches names by a sound-alike code rather than the literal spelling, so different names that sound alike can match.",
  zip3: "Matches on only the first three digits of a five-digit ZIP code, so ZIP codes in the same area can match; any other value is dropped.",
  state_code:
    "Replaces a US state, DC, or territory name with its two-letter postal abbreviation before matching, so a name and its abbreviation can match; any other value is dropped.",
  usps_street_name:
    "Writes a street name's suffix and directionals in their USPS forms before matching, abbreviating or spelling each out by its position, so Main Street North and Main St N can match.",
  gmail_address:
    "Removes dots and a plus tag from a gmail.com or googlemail.com address and writes its domain as gmail.com before matching, so Jane.Doe+news@googlemail.com and janedoe@gmail.com can match; any other address is kept as it is.",
  null_if: "Treats listed values as empty, dropping them from matching.",
  replace_regex:
    "Rewrites the parts of the value matching a pattern before matching.",
  extract_regex:
    "Matches on only the part of the value a pattern captures; a value with no match is dropped.",
  filter_regex:
    "Drops values that do not match a pattern, removing them from matching.",
  split_on:
    "Splits the value into several parts, each able to match " +
    "independently, so a record matches when any one of them does.",
  coalesce:
    "Substitutes a fallback value where an earlier rule left the value empty, " +
    "which can create matches that would not otherwise occur.",
});

/**
 * Description of a `coalesce` that cannot substitute
 * ({@link coalesceSubstitutesConstant} is false): a non-text `default`, a
 * position no emptying rule precedes, or both.
 */
const COALESCE_WITHOUT_SUBSTITUTION_DESCRIPTION =
  "Declares a fallback value but substitutes nothing here: a value is replaced " +
  "only where an earlier rule left it empty, and only by a text default. " +
  "Records pass through this step unchanged.";

/**
 * Description of the one `filter_regex` a display states in plain words
 * ({@link isAtLeastTwoCharactersFilter}), in place of the glossary's.
 */
const AT_LEAST_TWO_CHARACTERS_FILTER_DESCRIPTION = `Keeps only values of ${AT_LEAST_TWO_CHARACTERS_LABEL}, removing shorter values from matching.`;

/** Legal-agreement context, with the partner-controlled free text sanitized. */
export interface InvitationLegalAgreementSummary {
  /** Agreement identifier (e.g. "MOU-2025-0042"), sanitized for display. */
  reference: Displayable;
  /** Stated purpose of the disclosure, sanitized for display; undefined when
   * the agreement states none, which a display shows as
   * {@link LEGAL_AGREEMENT_FIELD_NOT_STATED}. */
  purpose: Displayable | undefined;
  /**
   * ISO 8601 date (YYYY-MM-DD) after which the exchange is refused, sanitized
   * even though the `z.iso` schema already rejects deceptive characters;
   * undefined when the agreement states none, which a display shows as
   * {@link LEGAL_AGREEMENT_FIELD_NOT_STATED}.
   */
  expirationDate: Displayable | undefined;
}

/** What every display shows for a purpose or expiry the agreement does not
 * state. */
export const LEGAL_AGREEMENT_FIELD_NOT_STATED = "Not stated";

/** The optional data columns the inviter declares, with names sanitized. */
interface InvitationPayloadSummary {
  /**
   * Columns the inviter sends for matched records, sanitized. Read
   * {@link sendDeclared} to tell empty from lazy.
   */
  send: Array<Displayable>;
  /**
   * Whether the send set is a declaration (an authored `payload.send`, even if
   * empty) rather than lazy (the inviter sends whatever its metadata
   * discloses). A declared empty send is shown as "(none)", since the acceptor
   * mirrors it into its own `payload.receive`. False as well where
   * `output.shareWithPartner` is clear: no column is transmitted then.
   */
  sendDeclared: boolean;
  /**
   * Columns the inviter requests from the acceptor, sanitized. Read
   * {@link receiveDeclared} to tell empty from lazy.
   */
  receive: Array<Displayable>;
  /**
   * Whether the receive set is a declaration (an authored `payload.receive`,
   * even if empty) rather than lazy. A declared empty receive means the
   * acceptor sends nothing (a stated column is refused at the terms exchange)
   * and is shown as "(none)". Mirrors {@link sendDeclared}.
   */
  receiveDeclared: boolean;
}

/**
 * A transform step reduced to display form: the function name and a bounded,
 * sanitized view of its parameters.
 */
interface InvitationTransformSummary {
  /** Sanitized name of the transform function. */
  function: Displayable;
  /**
   * One sanitized `key: value` string per declared parameter, verdict-bearing
   * ones first ({@link orderedParamEntries}), capped at
   * {@link MAX_DISPLAYED_PARAMS} with a trailing "... N more" entry. Decode
   * refuses parameters this view would misstate. What differs at compile is in
   * docs/spec/TRANSFORM_PARAMETER_BOUNDS.md, "Transform-parameter declared
   * types"; the escape format is in docs/spec/DISPLAY_ESCAPE.md, "Display
   * sanitization escape format".
   */
  params: Array<Displayable>;
  /**
   * Description from {@link TRANSFORM_FUNCTION_GLOSSARY}; absent for an
   * unrecognized name. A `coalesce` that substitutes nothing takes
   * {@link COALESCE_WITHOUT_SUBSTITUTION_DESCRIPTION} instead, and the
   * built-in two-character filter takes
   * {@link AT_LEAST_TWO_CHARACTERS_FILTER_DESCRIPTION}.
   */
  description?: string;
  /**
   * Literal phrase for a `substring` on a name field ("the first 3
   * characters"). Leads the element's detail and suppresses
   * {@link description}. Absent for a date or other reformatted field, a
   * negative or non-integer slice, or another function. Composed through
   * `displayText`, which admits a number but no partner string.
   */
  effect?: Displayable;
}

/**
 * One linkage-key element: its field and any non-default matching rule (a
 * transform or a fuzzy expansion).
 */
interface InvitationKeyElementSummary {
  /**
   * The label for the field's type, with a common ID field's own name
   * ({@link fieldLabelsByName}), or the sanitized raw name when the reference
   * does not resolve.
   */
  fieldLabel: Displayable;
  /**
   * Transform steps applied before hashing, in order; empty when matched as-is.
   */
  transforms: Array<InvitationTransformSummary>;
  /** Plain-language label for the fuzzy-comparison expansion, if any. */
  fuzzyComparison?: string;
  /**
   * Whether today's exchange applies the fuzzy comparison: the verdict of
   * {@link InvitationSummary.fanOutApplied}, since a strategy that resolves
   * no candidate set refuses the expanded element. Meaningful only with
   * `fuzzyComparison`.
   */
  fuzzyComparisonApplied: boolean;
}

/**
 * A linkage key with the ordered elements and rules that decide which records
 * match and, under `psi`, which identifiers are disclosed.
 */
export interface InvitationKeySummary {
  /**
   * Stable identity for per-key UI state across a reorder: the raw key name,
   * which schema validation makes unique (the sanitized {@link name} can
   * collapse). Never rendered; the web browser suite and the CLI suite fail on
   * any non-printable-ASCII output from hostile terms.
   */
  id: string;
  /** The key's name, sanitized for display. */
  name: Displayable;
  /**
   * Whether the key is a built-in one (`linkageKeyIsBuiltIn`), decided by its
   * whole definition. The name of any other key is the partner's own words, so
   * a surface that lists keys by name shows {@link headerFields} beside it.
   */
  builtIn: boolean;
  /** Ordered elements combined to form the key. */
  elements: Array<InvitationKeyElementSummary>;
  /**
   * True when the key declares a swap (two elements matched in either order).
   */
  hasSwap: boolean;
  /**
   * The two swapped elements' field labels, present only when both references
   * resolve to elements with distinct labels. Otherwise absent and the renderer
   * shows a generic note keyed off {@link hasSwap}; an unresolved swap
   * identifier never enters the tuple.
   */
  swap?: [Displayable, Displayable];
  /**
   * The always-visible one-liner of the fields this key matches on: a compact
   * label per element plus a breadth marker where it loosens matching ("last
   * name (partial)"), deduped by the full entry. An unresolved field falls back
   * to its sanitized identifier. Each marker stays on its declared field
   * across a swap, since each element reads its own field on both parties.
   * The either-order note is
   * {@link swapHeaderMarker}. A key with a missing-field condition ends with
   * that field marked as read only for whether it is present
   * (`matchedFieldEntry`).
   */
  headerFields: Array<Displayable>;
  /**
   * Header suffix for a swapped key, present only when {@link hasSwap}: states
   * the either-order match. Fixed copy.
   */
  swapHeaderMarker?: Displayable;
  /**
   * Whether the key matches on nothing beyond a name and a date of birth
   * (`linkageKeyIsLessCertain`, read from the declared field types), so a
   * surface marks it with `LESS_CERTAIN_KEY_COPY` (`consentFacts.ts`).
   */
  lessCertain: boolean;
  /**
   * Header suffix for a key marked {@link lessCertain}, present only then:
   * `LESS_CERTAIN_KEY_COPY.mark` in parentheses, after any
   * {@link swapHeaderMarker}. Fixed copy; the explanation is the same
   * table's.
   */
  lessCertainHeaderMarker?: Displayable;
  /**
   * Set when the key's elements could all read one input column under the
   * default binding (`linkageKeyOneFieldMark`), so a partner could test
   * guessed values of that column against this party's file; undefined
   * otherwise. A surface shows the line `ONE_FIELD_KEY_COPY` (`consentFacts.ts`)
   * has for the mark.
   */
  oneField: OneFieldKeyMark | undefined;
  /**
   * The line stating the key's missing-field condition
   * (`missingFieldConditionStatement`, consentFacts.ts), present only for a
   * key declaring one. Fixed copy naming the field by its type; only a field
   * the terms do not declare, which a parse refuses, is named by its
   * sanitized name.
   */
  condition?: Displayable;
}

/**
 * One line stating a missing-field condition for every key whose
 * {@link InvitationKeySummary.condition} is the same statement.
 */
export interface InvitationConditionLine {
  /** The keys' sanitized names, in the inviter's order. */
  keyNames: Array<Displayable>;
  /**
   * `missingFieldConditionStatement` (consentFacts.ts) worded for the count
   * of {@link keyNames}: for one key, that key's own condition line.
   */
  statement: Displayable;
}

/**
 * A linkage field's label and declared constraints (advisory: the application
 * warns and does not enforce), shown so the acceptor sees every rule on the
 * matched data.
 */
interface InvitationFieldSummary {
  /** Human-readable label for the field's semantic type. */
  label: string;
  /**
   * Descriptions of the declared constraints. `exclude` is summarized as a
   * count. The partner-authored `allowedCharacters` class is held apart in
   * {@link allowedCharacters} so the renderer can bind it in its own element.
   */
  constraints: Array<string>;
  /**
   * The partner-authored `allowedCharacters` class, sanitized, present only
   * when declared and not the built-in terms' own class for the field's type.
   * Held apart from {@link constraints} so a partner cannot
   * place separator text inside it to impersonate the surrounding label.
   * Accepted on a transcription checksum and never vetted (the check is
   * advisory, the library's `withinAllowedCharacters`); the renderer labels it
   * unverified.
   */
  allowedCharacters?: Displayable;
}

/**
 * A display-ready view of the inviter's linkage terms, derived from a decoded
 * {@link InvitationToken}. Every partner-controlled value passes through
 * {@link redactAndSanitizeForDisplay} here, once, so neither acceptance surface
 * re-derives the escaping; the redaction also protects a log line
 * (`consentSurfaceSink`, `apps/cli/src/invitationDisplay.ts`).
 *
 * Fields a partner value can reach are typed {@link Displayable}. The brand
 * does not force a new field to be declared that way, so a runtime test walks a
 * summary built from hostile terms and fails on any string outside printable
 * ASCII. {@link InvitationKeySummary.id} holds the raw key name and is never
 * rendered.
 */
export interface InvitationSummary {
  /**
   * The inviter's self-asserted identity, sanitized, or the absence marker from
   * `partyIdentityDisplay.ts`.
   */
  invitingParty: Displayable;
  /** `psi` reveals matched identifiers; `psi-c` reveals only the count. */
  algorithm: Algorithm;
  /**
   * How the agreed keys are exchanged: `cascade` (default) or `single-pass`.
   * single-pass is disclosure-affecting: the receiver sees matches on less
   * precise keys the cascade would have filtered out, so the renderer always
   * shows it. A schema enum, rendered verbatim.
   */
  linkageStrategy: LinkageStrategy;
  /** Whether the inviter expects to receive the intersection result. */
  inviterReceivesOutput: boolean;
  /** Whether the inviter will share the result with the accepting partner. */
  inviterSharesResult: boolean;
  /**
   * The inviter's declared deduplicate setting: whether several of its records
   * may match one of the accepting party's.
   */
  deduplicate: boolean;
  /**
   * Whether an exchange on these terms applies {@link deduplicate}. False when
   * the named strategy matches no deduplicating cardinality, which acceptance
   * refuses (`assertDeduplicateImplemented`). Not covered: the both-sided pair
   * under a strategy that pairs no `many-to-many`, which an invitation alone
   * cannot answer (see {@link acceptorDeduplicateRefused} and
   * `resolveLinkageCardinality`).
   */
  deduplicateApplied: boolean;
  /**
   * Whether any key's element transforms split one value into several match
   * candidates, the fan-out an element marker names. Read from the agreed terms
   * alone; the inviter's own standardization can fan out a field the terms do
   * not show.
   */
  fansOut: boolean;
  /**
   * Whether the exchange matches on those candidates. True for either linkage
   * strategy under `psi` (docs/spec/FAN_OUT_MATCHING.md, Fan-out runs under both
   * linkage strategies) and under `psi-c` (docs/spec/PSI_C.md, Candidate sets under count-only).
   * Meaningful only with {@link fansOut}.
   */
  fanOutApplied: boolean;
  /**
   * Whether a `deduplicate: true` the ACCEPTING party declares is refused: the
   * inviter declares its own `deduplicate` under a strategy that pairs no
   * both-sided cardinality. Both conditions are the invitation's own, so the
   * consequence is statable before that value is set. The pair is refused at
   * the accept boundary (`assertBothSidedDeduplicateImplemented`) and at the
   * agreed-terms run boundary (`resolveLinkageCardinality`).
   */
  acceptorDeduplicateRefused: boolean;
  /**
   * Whether a key expands one value into several candidates under a
   * `deduplicate` pair whose grouping chains: the terms declare a candidate set
   * the exchange matches on and a `deduplicate`, and the accept boundary takes
   * the pair the other party's `deduplicate` would complete, so one group can
   * hold two records no key links (docs/spec/DEDUPLICATING_MATCHES.md, The `many-to-many`
   * entity closure). False wherever that party cannot set the value, such as a
   * sole-receiver document. Unlike {@link fansOut}, it covers every
   * candidate-set producer (fuzzy comparison, `split_on`). The other
   * party's value is not in these terms, so the sentence this selects is
   * conditional.
   */
  candidateSetChainsGrouping: boolean;
  /**
   * Whether the exchange suppresses the accepting party's half of the
   * matched-pair table, so it learns neither which of its records matched nor
   * how many of the inviter's stand behind one. The verdict of
   * {@link withholdsAcceptorAssociationTable}.
   */
  acceptorTableWithheld: boolean;
  /**
   * The same verdict for the inviting party's half
   * ({@link withholdsInviterAssociationTable}).
   */
  inviterTableWithheld: boolean;
  /** Linkage keys in the inviter's order, with their elements and rules. */
  linkageKeys: Array<InvitationKeySummary>;
  /**
   * The keys' missing-field conditions, one line per distinct statement in
   * order of first appearance, so keys sharing a condition state it once
   * outside the key list ({@link InvitationConditionLine}). Empty where no key
   * states one.
   */
  conditionLines: Array<InvitationConditionLine>;
  /**
   * The unique fields the keys read, as compact labels in order of first
   * appearance, with no breadth markers or grouping. A field only a key's
   * missing-field condition reads is marked as read only for whether it is
   * present (`matchedFieldEntry`). Always visible above the collapsed detail.
   * Each common ID field is an entry of its own, with its name. An unresolved
   * reference falls back to its sanitized name.
   */
  matchedFields: Array<Displayable>;
  /** PII fields involved, each with its label and declared constraints. */
  linkageFields: Array<InvitationFieldSummary>;
  /** The built-in choice the terms are, present only when the keys are one
   * choice's keys whole and the fields they read are the built-in fields
   * ({@link builtInRuleChoiceOf}). */
  builtInRuleChoice?: PrecisionFloor;
  /** Present only when the inviter attached a legal agreement. */
  legalAgreement?: InvitationLegalAgreementSummary;
  /** Present only when the inviter declared payload columns to send or
   * receive. */
  payload?: InvitationPayloadSummary;
  /**
   * The invitation's expiry instant (ISO 8601), if any, sanitized like the
   * agreement dates.
   */
  expires?: Displayable;
  /**
   * Whether the invitation discloses that its exchange keeps every file it
   * writes (retain mode), leaving a permanent transcript. True when the
   * invitation declares `inviterRetainsFiles: true`, or its endpoint has the
   * split inbound/outbound directory pair, which requires retain mode
   * ({@link endpointRequiresRetainedFiles}). One-way: false means neither
   * ground applies, not that the partner deletes files, a claim `CONSENT_FACTS`'
   * `retainedFiles` entry records as one no surface may make. The value is
   * schema-validated, so it needs no sanitize call.
   */
  disclosesRetainedFiles: boolean;
  /**
   * The `path` of a single-directory file-drop endpoint, sanitized for text
   * display only (never an attribute or raw HTML). Advisory: it is the folder's
   * own name only where the inviting console could name the folder.
   */
  connectionPath?: Displayable;
  /**
   * The relay urls a webrtc endpoint names, sanitized, and the registrar
   * address a run enrolls at, when the relay names one. Present only when the
   * endpoint names a relay; a list is empty when none of that kind is named.
   */
  relay?: {
    turn: Array<Displayable>;
    stun: Array<Displayable>;
    websocket?: Displayable;
    registrar?: Displayable;
  };
}

/**
 * Descriptions of a field's declared constraints, in a stable order. `exclude`
 * is reported as a count, not its values. `allowedCharacters` is held apart
 * ({@link allowedCharactersClass}).
 */
function describeConstraints(field: LinkageField): Array<string> {
  const constraints = field.constraints;
  if (constraints === undefined) return [];

  const descriptions: Array<string> = [];
  if ("validOnly" in constraints && constraints.validOnly === true)
    descriptions.push("values must be valid");
  if ("affixesAllowed" in constraints && constraints.affixesAllowed === false)
    descriptions.push("honorifics and suffixes removed");
  const exclude = constraints.exclude ?? [];
  if (exclude.length > 0)
    descriptions.push(
      `${exclude.length} excluded value${exclude.length === 1 ? "" : "s"}`,
    );
  return descriptions;
}

/**
 * The field's `allowedCharacters` class, sanitized, or undefined where it
 * declares none or declares, character for character, the class the built-in
 * terms give its type, which nobody chose. Returned alone, without a system
 * label, so the renderer binds it in its own element and separator text cannot
 * impersonate the label. A crafted class can read
 * differently to a human than the set it admits (a leading `^` negates;
 * `\p{L}`, `[:alpha:]` and `]|\w|[` are opaque), so the renderer labels it
 * partner-supplied and unverified. The check is advisory (the library's
 * `withinAllowedCharacters`).
 */
function allowedCharactersClass(field: LinkageField): Displayable | undefined {
  const constraints = field.constraints;
  if (
    constraints === undefined ||
    !("allowedCharacters" in constraints) ||
    constraints.allowedCharacters === undefined
  )
    return undefined;
  if (constraints.allowedCharacters === builtInAllowedCharacters(field.type))
    return undefined;
  return redactAndSanitizeForDisplay(constraints.allowedCharacters);
}

/**
 * A step's declared params in display order: the ones a consent verdict reads
 * ({@link CONSENT_VERDICT_PARAM_NAMES}) first, then the rest in declaration
 * order. In plain order, the party that authors the transform could push a
 * compensating row (a `parse_date`'s `outputFormat`) past
 * {@link MAX_DISPLAYED_PARAMS} into the overflow marker. The entries come from
 * {@link declaredParamEntries}, so the shown and refused counts agree. The
 * lookup uses the table's read path because the function name is partner free
 * text: `constructor` must answer undefined.
 */
function orderedParamEntries(step: TransformStep): Array<[string, unknown]> {
  const entries = declaredParamEntries(step.params);
  const verdictBearing = new Set<string>(
    frozenLookupTableEntry(CONSENT_VERDICT_PARAM_NAMES, step.function) ?? [],
  );
  return [
    ...entries.filter(([name]) => verdictBearing.has(name)),
    ...entries.filter(([name]) => !verdictBearing.has(name)),
  ];
}

/**
 * The literal slice phrase for a `substring` step, or undefined.
 * `positionalSafe` is true only for a name field's FIRST step, so the slice
 * runs on the unmodified value; a reformatted field (a date) or a substring
 * after a rewriting step would misstate it and falls back to the glossary.
 * Params are partner-controlled `unknown`; only a positive integer `start`
 * yields a literal (the library's `substring` is 1-indexed SQL SUBSTR).
 */
function substringEffect(
  step: TransformStep,
  positionalSafe: boolean,
): Displayable | undefined {
  if (step.function !== "substring" || !positionalSafe) return undefined;
  const start = step.params?.start;
  const length = step.params?.length;
  if (
    typeof start !== "number" ||
    !Number.isInteger(start) ||
    typeof length !== "number" ||
    !Number.isInteger(length) ||
    length < 1
  )
    return undefined;
  if (start === 1)
    return length === 1
      ? displayText`the first character`
      : displayText`the first ${length} characters`;
  if (start > 1)
    return displayText`characters ${start} to ${start + length - 1}`;
  return undefined;
}

/**
 * Reduce one transform step to its display summary. Each parameter entry is
 * sanitized and truncated as a whole, spelled as the document writes it
 * ({@link describedTransformParamEntry}), and the entry count is capped.
 * `positionalSafe` allows a literal slice phrase ({@link substringEffect});
 * `substitutesFallback` is `@alcove/standardization`'s verdict on whether a
 * `coalesce` substitutes where it sits, and picks between its two descriptions.
 */
function summarizeTransform(
  step: TransformStep,
  positionalSafe: boolean,
  substitutesFallback: boolean,
): InvitationTransformSummary {
  const entries = orderedParamEntries(step);
  const shown = entries.slice(0, MAX_DISPLAYED_PARAMS);
  const params = shown.map((entry) =>
    redactAndSanitizeForDisplay(
      describedTransformParamEntry(entry[0], entry[1]),
    ),
  );
  if (entries.length > MAX_DISPLAYED_PARAMS)
    params.push(displayText`... ${entries.length - MAX_DISPLAYED_PARAMS} more`);
  const summary: InvitationTransformSummary = {
    function: redactAndSanitizeForDisplay(step.function),
    params,
  };
  // The literal slice phrase leads where faithful; the glossary is the
  // fallback. The lookup reads the raw function name through the table's read
  // path, so an unmatched partner name answers undefined. A non-substituting
  // coalesce takes its own description so the row never asserts a substitution
  // the header marker declined to name.
  const effect = substringEffect(step, positionalSafe);
  if (effect !== undefined) summary.effect = effect;
  else if (step.function === "coalesce" && !substitutesFallback)
    summary.description = COALESCE_WITHOUT_SUBSTITUTION_DESCRIPTION;
  else if (isAtLeastTwoCharactersFilter(step))
    summary.description = AT_LEAST_TWO_CHARACTERS_FILTER_DESCRIPTION;
  else {
    const glossed = frozenLookupTableEntry(
      TRANSFORM_FUNCTION_GLOSSARY,
      step.function,
    );
    if (glossed !== undefined) summary.description = glossed;
  }
  return summary;
}

// The parse_date factory's default input format (@alcove/standardization): an
// absent inputFormat drops nothing. The output default is
// DEFAULT_DATE_OUTPUT_FORMAT.
const DEFAULT_PARSE_DATE_INPUT = DEFAULT_DATE_INPUT_FORMAT;

/**
 * The breadth marker a `parse_date` step's output layout gets, or undefined
 * when it only reformats between equivalent full layouts or its input format
 * cannot supply a full date.
 *
 * - "any date": the output layout has no date token, so every date collapses
 *   to one constant.
 * - "partial": the output keeps a date token but omits a component its input
 *   contains.
 *
 * A later `substring` run can also collapse every date;
 * {@link elementBreadthMarker} takes that from {@link gradeElementPipeline}. An
 * input format missing a required component drops every record, a narrowing the
 * dead-key advisory reports, so it gets no marker (@alcove/standardization's
 * `parseDateInputDropsEveryRecord`). The returned word is one of two fixed
 * literals.
 */
function parseDateBreadth(
  step: TransformStep,
): "any date" | "partial" | undefined {
  if (step.function !== "parse_date") return undefined;
  // An input format that cannot assemble a full date drops every record (the
  // pipeline's check, which also covers a non-string format). Guarding per step
  // also stops a dead parse_date that a later `coalesce` rescues from being
  // labelled a date collapse; the right marker there is "fallback".
  if (parseDateInputDropsEveryRecord(step.params)) return undefined;
  const rawInput = step.params?.inputFormat;
  const rawOutput = step.params?.outputFormat;
  const input =
    typeof rawInput === "string" ? rawInput : DEFAULT_PARSE_DATE_INPUT;
  const output =
    typeof rawOutput === "string" ? rawOutput : DEFAULT_DATE_OUTPUT_FORMAT;
  // The output is classified in its own context: `YY` in an output format is an
  // unsubstituted literal (the factory fills only YYYY/MM/DD), so "YY" is a
  // constant and "MM/DD/YY" drops the year.
  const outputComponents = dateFormatComponents(output, "output");
  if (outputComponents.size === 0) return "any date";
  const dropsComponent = [...dateFormatComponents(input, "input")].some(
    (component) => !outputComponents.has(component),
  );
  return dropsComponent ? "partial" : undefined;
}

/**
 * Whether the element's transform expands its value into several match
 * candidates: the "multiple" marker, or "not supported" where the strategy
 * refuses.
 */
function declaresFanOut(element: LinkageKeyElement): boolean {
  const functions = new Set((element.transform ?? []).map((s) => s.function));
  return FAN_OUT_FUNCTION_NAMES.some((name) => functions.has(name));
}

/**
 * Transform functions whose output the acceptor's own identifier need not
 * compose, so a later `substring` is not a truncation of the identifier and
 * gets no "partial" (see {@link elementBreadthMarker}). Membership is a policy
 * decision about the consent marker, over the library's schema-validated names.
 */
const LITERAL_CORRESPONDENCE_BREAKING_FUNCTIONS: ReadonlySet<string> = new Set([
  "phonetic",
  "replace_regex",
  "pad_left",
]);

/**
 * The marker for a key element's collapsed-header entry: a single, most salient
 * one (the full rule set is in {@link InvitationKeySummary.elements}).
 * Undefined when the element matches exactly, only canonicalizes, or its
 * pipeline matches nothing (a narrowing the dead-key advisory reports).
 * Ranking, widest first:
 *
 * 1. "multiple" or "not supported": fan-out; `fanOutMatches` picks which, since
 *    a strategy that resolves no candidate set refuses one.
 * 2. A pipeline that matches nothing: no marker.
 * 3. "any date" (a `parse_date` output with no date token, or one a later
 *    `substring` run leaves constant, per {@link gradeElementPipeline}), then
 *    "fallback" (a `coalesce` that substitutes a constant,
 *    {@link coalesceSubstitutesConstant}).
 * 4. "partial" (a truncating `substring`, counted after a routine normalizer
 *    but not after {@link LITERAL_CORRESPONDENCE_BREAKING_FUNCTIONS}, or a
 *    `zip3`), "fuzzy",
 *    "sound-alike" (`phonetic`), then a component-dropping `parse_date`'s
 *    "partial".
 * 5. Rules whose direction is indeterminate: "pattern replacement", "pattern
 *    extraction", "padded slice", then "excludes values" (`filter_regex` or
 *    `null_if`).
 *
 * Known limits: a tier 3 or 4 marker can mask "padded slice" (for `[pad_left,
 * substring, parse_date]` it renders "partial"), which no built-in key set
 * reaches. The date-collapse measurement cannot see a value-dependent drop (a
 * `filter_regex` that passes the probes but drops a real record), so such an
 * element earns "any date".
 */
function elementBreadthMarker(
  element: LinkageKeyElement,
  fanOutMatches: boolean,
): Displayable | undefined {
  const steps = element.transform ?? [];
  const functions = new Set(steps.map((s) => s.function));
  // Tier 1: fan-out outranks every marker below.
  if (declaresFanOut(element))
    return fanOutMatches ? displayText`multiple` : displayText`not supported`;
  // Tier 2: a pipeline that matches nothing gets no marker, per the pipeline's
  // drop verdict (which accounts for a rescuing `coalesce`). The grading also
  // answers tier 3a, off one walk of the steps.
  const grading = gradeElementPipeline(steps);
  if (grading.alwaysDrops()) return undefined;
  // Tier 3a: "any date", the maximal collapse. The whole pipeline is offered at
  // once because the pipeline decides which step ends a maximal substring run.
  const parseDateBreadths = steps.map(parseDateBreadth);
  if (
    parseDateBreadths.includes("any date") ||
    grading.collapsesParsedDateToConstant()
  )
    return displayText`any date`;
  // Tier 3b: "fallback", gated on the library's position-aware predicate so it
  // fires only where the substitution runs.
  if (
    steps.some((step, index) =>
      coalesceSubstitutesConstant(step, steps.slice(0, index)),
    )
  )
    return displayText`fallback`;
  // Tier 4: the coarsening markers, in rank order.
  const truncatesLiteral = steps.some(
    (step, index) =>
      step.function === "substring" &&
      !steps
        .slice(0, index)
        .some((prior) =>
          LITERAL_CORRESPONDENCE_BREAKING_FUNCTIONS.has(prior.function),
        ),
  );
  if (truncatesLiteral || functions.has("zip3")) return displayText`partial`;
  if (element.generateFuzzyComparisons !== undefined) return displayText`fuzzy`;
  if (functions.has("phonetic")) return displayText`sound-alike`;
  if (parseDateBreadths.includes("partial")) return displayText`partial`;
  // Tier 5: the directly-named rules. The rewriting rules rank above "padded
  // slice" because a rewrite between the pad and the slice can dissolve the
  // padding.
  if (functions.has("replace_regex")) return displayText`pattern replacement`;
  if (functions.has("extract_regex")) return displayText`pattern extraction`;
  const slicesPaddedValue = steps.some(
    (step, index) =>
      step.function === "substring" &&
      steps.slice(0, index).some((prior) => prior.function === "pad_left"),
  );
  if (slicesPaddedValue) return displayText`padded slice`;
  // The narrowing-only rules rank last: each substitutes nothing, so "padded
  // slice" stays true beside them.
  if (functions.has("filter_regex") || functions.has("null_if"))
    return displayText`excludes values`;
  return undefined;
}

/**
 * The marker a matched-field entry takes for a field a key reads only through
 * its missing-field condition, which uses whether the field holds a valid
 * value and never the value.
 */
const PRESENCE_ONLY_MARKER = displayText`only whether it is present`;

/** One compact matched-field label with the names of the fields that share it:
 * exactly one for a common ID. */
interface MatchedFieldGroup {
  label: Displayable;
  /** {@link PRESENCE_ONLY_MARKER} where only a key condition reads the fields,
   * then the caller's note on them. */
  marker?: Displayable;
  fields: Array<string>;
}

/** One matched-field label with the input columns its fields read. */
export interface MatchedFieldColumns {
  label: Displayable;
  /**
   * Present where only a key's missing-field condition reads these fields,
   * stating that only whether a value is present is used, and where the caller
   * gave a note on them, which follows.
   */
  marker?: Displayable;
  columns: Array<string>;
}

/**
 * One entry of a matched-on line: `label`, then in parentheses the `details`
 * a surface names for it (such as the input columns it reads) and the
 * entry's `marker`, as "date of birth (dob; only whether it is present)".
 * Every surface listing the fields a key reads composes its entries here.
 */
export function matchedFieldEntry(
  entry: { label: Displayable; marker?: Displayable },
  details: ReadonlyArray<Displayable> = [],
): Displayable {
  let inside: Displayable | undefined;
  for (const detail of details)
    inside = inside === undefined ? detail : displayText`${inside}, ${detail}`;
  if (entry.marker !== undefined)
    inside =
      inside === undefined
        ? entry.marker
        : displayText`${inside}; ${entry.marker}`;
  return inside === undefined
    ? entry.label
    : displayText`${entry.label} (${inside})`;
}

/**
 * The fields the keys read grouped by compact label, in order of first
 * appearance: each label with the names of the fields that share it. A field
 * only a key's missing-field condition reads takes
 * {@link PRESENCE_ONLY_MARKER} and a group of its own, as does a field with a
 * note in `notes`, and each `common_id` field is a group of its own. An
 * unresolved reference falls back to its sanitized name.
 */
function matchedFieldGroups(
  terms: LinkageTerms,
  notes: ReadonlyMap<string, Displayable> = new Map(),
): Array<MatchedFieldGroup> {
  const fieldByName = new Map(
    terms.linkageFields.map((field) => [field.name, field.type]),
  );
  const labels = fieldLabelsByName(terms.linkageFields);
  const elementFields = new Set(
    terms.linkageKeys.flatMap((key) =>
      key.elements.map((element) => element.field),
    ),
  );
  const groups = new Map<string, MatchedFieldGroup>();
  for (const key of terms.linkageKeys) {
    for (const field of linkageKeyFieldNames(key)) {
      const label =
        labels.get(field)?.compact ?? redactAndSanitizeForDisplay(field);
      const note = notes.get(field);
      const marker = elementFields.has(field)
        ? note
        : note === undefined
          ? PRESENCE_ONLY_MARKER
          : displayText`${PRESENCE_ONLY_MARKER}; ${note}`;
      const groupKey = JSON.stringify([
        matchedFieldEntry({ label, marker }),
        fieldByName.get(field) === "common_id" ? field : null,
      ]);
      const group = groups.get(groupKey) ?? {
        label,
        ...(marker !== undefined && { marker }),
        fields: [],
      };
      if (!group.fields.includes(field)) group.fields.push(field);
      groups.set(groupKey, group);
    }
  }
  return [...groups.values()];
}

/**
 * The labels {@link InvitationSummary.matchedFields} lists, each with its
 * marker and the input columns its fields read, given the field-to-column
 * binding of {@link matchedFieldColumns}. A column shared by two fields of one
 * label is listed once; a label whose fields read no column lists none.
 * `notes` holds what to say of a field, by its name.
 * {@link matchedFieldEntry} composes an entry from it.
 */
export function matchedFieldsWithColumns(
  terms: LinkageTerms,
  columnByField: ReadonlyMap<string, string>,
  notes?: ReadonlyMap<string, Displayable>,
): Array<MatchedFieldColumns> {
  return matchedFieldGroups(terms, notes).map(({ label, marker, fields }) => ({
    label,
    ...(marker !== undefined && { marker }),
    columns: [
      ...new Set(
        fields.flatMap((field) => {
          const column = columnByField.get(field);
          return column === undefined ? [] : [column];
        }),
      ),
    ],
  }));
}

/**
 * The words naming the field `key`'s missing-field condition reads, for
 * `missingFieldConditionStatement`, or `undefined` for a key with no
 * condition. Fixed copy by the field's type; only a field the terms do not
 * declare is named by its sanitized name.
 */
function missingFieldConditionWords(
  key: LinkageKey,
  fieldByName: Map<string, LinkageField["type"]>,
): string | undefined {
  if (key.condition === undefined) return undefined;
  const type = fieldByName.get(key.condition.missingField);
  if (type === undefined)
    return redactAndSanitizeForDisplay(key.condition.missingField);
  return admitsMissingFieldConditionType(type)
    ? MISSING_FIELD_CONDITION_TYPE_WORDS[type]
    : COMPACT_FIELD_TYPE_LABELS[type];
}

/**
 * `missingFieldConditionStatement` for display. Its fixed copy runs past the
 * default display cap, and `words` are fixed copy or a name already held to
 * that cap, so the line takes a cap above their sum rather than being cut.
 */
function missingFieldConditionLine(
  words: string,
  algorithm: Algorithm,
  keyCount: number,
): Displayable {
  return redactAndSanitizeForDisplay(
    missingFieldConditionStatement(words, algorithm, keyCount),
    { maxLength: 4 * DEFAULT_MAX_DISPLAY_LENGTH },
  );
}

/**
 * The summary's {@link InvitationConditionLine}s: the conditioned keys grouped
 * by the words their statement names the field with, which with the terms'
 * one algorithm alone set it.
 */
function summarizeConditionLines(
  keys: ReadonlyArray<LinkageKey>,
  fieldByName: Map<string, LinkageField["type"]>,
  algorithm: Algorithm,
): Array<InvitationConditionLine> {
  const keyNamesByWords = new Map<string, Array<Displayable>>();
  for (const key of keys) {
    const words = missingFieldConditionWords(key, fieldByName);
    if (words === undefined) continue;
    const keyNames = keyNamesByWords.get(words) ?? [];
    keyNames.push(redactAndSanitizeForDisplay(key.name));
    keyNamesByWords.set(words, keyNames);
  }
  return [...keyNamesByWords].map(([words, keyNames]) => ({
    keyNames,
    statement: missingFieldConditionLine(words, algorithm, keyNames.length),
  }));
}

/**
 * Reduce one linkage key to its display summary. `fieldByName` maps a field
 * `name` to its semantic type and `fieldLabels` to its labels; an unresolved
 * element or swap reference falls back to the sanitized raw string.
 * `fanOutMatches` is whether the agreed algorithm and strategy match a
 * candidate set.
 */
function summarizeKey(
  key: LinkageKey,
  fields: ReadonlyArray<LinkageField>,
  fieldByName: Map<string, LinkageField["type"]>,
  fieldLabels: ReadonlyMap<string, FieldLabels>,
  fanOutMatches: boolean,
  algorithm: Algorithm,
): InvitationKeySummary {
  const labelForField = (fieldName: string): Displayable =>
    fieldLabels.get(fieldName)?.full ?? redactAndSanitizeForDisplay(fieldName);

  const compactLabelForField = (fieldName: string): Displayable =>
    fieldLabels.get(fieldName)?.compact ??
    redactAndSanitizeForDisplay(fieldName);

  const elements: Array<InvitationKeyElementSummary> = key.elements.map(
    (element) => {
      const type = fieldByName.get(element.field);
      // A character slice reads faithfully only on a free-text name; a date or
      // other reformatted field is canonicalized by a standardization the token
      // does not hold.
      const positionalSafe = type === "first_name" || type === "last_name";
      const steps = element.transform ?? [];
      return {
        fieldLabel: labelForField(element.field),
        // A substring literal is faithful only on a name field's first step,
        // since a later step runs on an already-rewritten value. A coalesce's
        // description depends on the steps before it for the same reason.
        transforms: steps.map((step, stepIndex) =>
          summarizeTransform(
            step,
            positionalSafe && stepIndex === 0,
            coalesceSubstitutesConstant(step, steps.slice(0, stepIndex)),
          ),
        ),
        fuzzyComparison:
          element.generateFuzzyComparisons !== undefined
            ? FUZZY_COMPARISON_LABELS[element.generateFuzzyComparisons]
            : undefined,
        fuzzyComparisonApplied: fanOutMatches,
      };
    },
  );

  const hasSwap = key.swap !== undefined;
  let swap: [Displayable, Displayable] | undefined;
  if (key.swap !== undefined) {
    // A swap names two elements by identifier (`name ?? field`, unique within a
    // key by schema). The note names the fields only when both resolve with
    // distinct labels; otherwise `swap` stays undefined.
    const elementByIdentifier = new Map(
      key.elements.map((element) => [element.name ?? element.field, element]),
    );
    const first = elementByIdentifier.get(key.swap[0]);
    const second = elementByIdentifier.get(key.swap[1]);
    if (first !== undefined && second !== undefined) {
      const firstLabel = labelForField(first.field);
      const secondLabel = labelForField(second.field);
      if (firstLabel !== secondLabel) swap = [firstLabel, secondLabel];
    }
  }

  // The always-visible field one-liner: a compact label per element with its
  // marker, deduped by the full entry so a truncated element does not collapse
  // onto a whole-value one of the same field, then a condition's field, which
  // no element of the key reads.
  const headerFields: Array<Displayable> = [];
  const seenHeaderFields = new Set<string>();
  for (const element of key.elements) {
    const label = compactLabelForField(element.field);
    const marker = elementBreadthMarker(element, fanOutMatches);
    const entry =
      marker !== undefined ? displayText`${label} (${marker})` : label;
    const entryKey = JSON.stringify([
      entry,
      fieldByName.get(element.field) === "common_id" ? element.field : null,
    ]);
    if (seenHeaderFields.has(entryKey)) continue;
    seenHeaderFields.add(entryKey);
    headerFields.push(entry);
  }
  if (key.condition !== undefined)
    headerFields.push(
      matchedFieldEntry({
        label: compactLabelForField(key.condition.missingField),
        marker: PRESENCE_ONLY_MARKER,
      }),
    );

  const swapHeaderMarker = hasSwap
    ? displayText`(matched in either order)`
    : undefined;
  const lessCertain = linkageKeyIsLessCertain(key, fields);
  const conditionWords = missingFieldConditionWords(key, fieldByName);
  const condition =
    conditionWords === undefined
      ? undefined
      : missingFieldConditionLine(conditionWords, algorithm, 1);

  return {
    id: key.name,
    name: redactAndSanitizeForDisplay(key.name),
    builtIn: linkageKeyIsBuiltIn(key, fields),
    elements,
    headerFields,
    hasSwap,
    swap,
    swapHeaderMarker,
    lessCertain,
    lessCertainHeaderMarker: lessCertain
      ? displayText`(less certain)`
      : undefined,
    oneField: linkageKeyOneFieldMark(key, fields),
    ...(condition !== undefined && { condition }),
  };
}

/**
 * Whether the exchange withholds the ACCEPTING party's half of the association
 * table at the wire, leaving it blind to which of its records matched and to
 * the size of any group of the inviter's records behind one.
 *
 * Asks {@link withholdsSenderAssociationTable} about the reading of the
 * invitation's terms that puts the accepting party on the withheld side:
 *
 * - The run is single-pass (`runsSinglePassLink`); a cascade's rounds carry
 *   each party's matched positions as they go (docs/spec/PROTOCOL.md,
 *   Withholding the sender's table from a blind helper), and a count-only run
 *   has no association table to withhold.
 * - The inviter is entitled to output and the accepting party is not, which
 *   makes the accepting party the sender (pinned against `resolveRole` in
 *   `test/invitationSummary.test.ts`).
 * - The invitation declares `payload.receive` present and empty, which mirrors
 *   to the acceptor's empty `payload.send`, held by
 *   `assertPayloadSendDisclosed`. An absent `receive` binds nothing and reads
 *   as disclosure.
 *
 * Deduplication adds no condition (docs/spec/DEDUPLICATING_MATCHES.md, Where the "one" party
 * receives no output). A document no acceptance can reach resolves false:
 * `deriveAcceptedLinkageTerms` refuses it (pinned in the same test).
 */
export function withholdsAcceptorAssociationTable(
  terms: LinkageTerms,
): boolean {
  if (!runsSinglePassLink(terms)) return false;
  if (!terms.output.expectsOutput) return false;
  if (!terms.output.shareWithPartner && (terms.payload?.send?.length ?? 0) > 0)
    return false;
  const requestsNoPayload = declaresNoPayloadColumn(terms.payload?.receive);
  return withholdsSenderAssociationTable(
    terms.output.shareWithPartner,
    !requestsNoPayload,
  );
}

/**
 * Whether the exchange withholds the INVITING party's half of the association
 * table: the mirror of {@link withholdsAcceptorAssociationTable}, with the
 * inviter as the sender. Conditions:
 *
 * - The run is single-pass (`runsSinglePassLink`).
 * - The accepting party is entitled to output and the inviter is not.
 * - The invitation declares an empty `payload.send`, which binds the inviter to
 *   disclosing no column (`assertPayloadSendDisclosed`). An absent `send` binds
 *   nothing and reads as disclosure.
 *
 * Read once for both surfaces: the own-membership fact
 * (`partnerLearnsOwnMembership` / `partnerOwnMembershipWithheld`) and the
 * grouping fact (`partnerReadsDuplicateGrouping` /
 * `partnerDuplicateGroupingWithheld`). Deduplication adds no condition
 * (docs/spec/DEDUPLICATING_MATCHES.md, Where the "one" party receives no output).
 */
export function withholdsInviterAssociationTable(terms: LinkageTerms): boolean {
  if (!runsSinglePassLink(terms)) return false;
  if (terms.output.expectsOutput) return false;
  if (!terms.output.shareWithPartner) return false;
  const disclosesNoPayload = declaresNoPayloadColumn(terms.payload?.send);
  return withholdsSenderAssociationTable(false, !disclosesNoPayload);
}

/**
 * Whether the exchange withholds the PARTNER's half of the association table,
 * read from terms a party wrote for ITSELF, with no invitation between the
 * parties. The same rule ({@link withholdsSenderAssociationTable}), with
 * `output.expectsOutput` as this party's entitlement, `output.shareWithPartner`
 * the partner's, and `payload.receive` what this party takes from the partner.
 * Conditions:
 *
 * - The run is single-pass (`runsSinglePassLink`).
 * - This party is entitled to output and the partner is not;
 *   `validateCompatibility` keeps the two documents from disagreeing on that.
 * - This party declares an empty `payload.receive`, which binds the partner to
 *   sending no column (`validateCompatibility`). An absent `receive` reads as
 *   disclosure.
 *
 * This party's `payload.send` does not enter it. The empty `receive` is checked
 * against the partner's DECLARED `payload.send` alone, so this reading can
 * predict a withheld table for a pair the run refuses before any round
 * (`resolveDirectionDisclosesPayload`, packages/exchange/src/internal/termsRefusals.ts).
 */
export function withholdsPartnerAssociationTable(terms: LinkageTerms): boolean {
  if (!runsSinglePassLink(terms)) return false;
  if (!terms.output.expectsOutput) return false;
  const requestsNoPayload = declaresNoPayloadColumn(terms.payload?.receive);
  return withholdsSenderAssociationTable(
    terms.output.shareWithPartner,
    !requestsNoPayload,
  );
}

/**
 * Stand-in for the other party's `identity` in the accept probe below. The
 * result is discarded, so the value is never displayed or run.
 */
const ACCEPT_PROBE_IDENTITY = "you";

/**
 * Whether the accept boundary takes these terms with the OTHER party's own
 * `deduplicate` set: the accepting party for an invitation, the partner for
 * terms this party wrote. Runs `deriveAcceptedLinkageTerms` rather than
 * restating its rules, so the fact is withheld wherever accept refuses for any
 * reason: a sole-receiver document, a count-only shape, a strategy pairing no
 * both-sided cardinality, or a document mirroring to no acceptable acceptance.
 */
function acceptTakesPartnerDeduplicate(terms: LinkageTerms): boolean {
  try {
    deriveAcceptedLinkageTerms(terms, ACCEPT_PROBE_IDENTITY, true);
    return true;
  } catch {
    return false;
  }
}

/**
 * Build a display-ready {@link InvitationSummary} from an invitation's linkage
 * terms and optional expiry. The parameter is a structural subset of
 * {@link InvitationToken}, so a decoded token and the terms/expiry pair the
 * exchange screen holds without a token are both accepted. Pure: the single
 * tested boundary for sanitizing every partner-controlled string.
 */
export function summarizeInvitation(
  source: Pick<
    InvitationToken,
    "linkageTerms" | "expires" | "connectionEndpoint" | "inviterRetainsFiles"
  >,
): InvitationSummary {
  const terms = source.linkageTerms;

  // The advisory path is partner free text, sanitized like every other partner
  // string; the split pair and non-filedrop endpoints hold no single locator.
  const endpoint = source.connectionEndpoint;
  const connectionPath =
    endpoint?.channel === "filedrop" && endpoint.path !== undefined
      ? redactAndSanitizeForDisplay(endpoint.path)
      : undefined;

  const fieldByName = new Map(
    terms.linkageFields.map((field) => [field.name, field.type]),
  );

  const fieldLabels = fieldLabelsByName(terms.linkageFields);

  // Collapse fields identical for display (same label, constraint phrases and
  // allowed-character class), such as a maiden and a current name both typed
  // `first_name`, but never two `common_id` fields, which can be different IDs.
  // The key is a JSON encoding, since a plain join is not injective when a
  // phrase or class holds the separator.
  const seenFields = new Set<string>();
  const linkageFields: Array<InvitationFieldSummary> = [];
  for (const field of terms.linkageFields) {
    const allowed = allowedCharactersClass(field);
    const summary: InvitationFieldSummary = {
      label: fieldLabels.get(field.name)?.full ?? FIELD_TYPE_LABELS[field.type],
      constraints: describeConstraints(field),
      ...(allowed !== undefined ? { allowedCharacters: allowed } : {}),
    };
    const dedupeKey = JSON.stringify([
      summary.label,
      summary.constraints,
      summary.allowedCharacters ?? null,
      field.type === "common_id" ? field.name : null,
    ]);
    if (seenFields.has(dedupeKey)) continue;
    seenFields.add(dedupeKey);
    linkageFields.push(summary);
  }

  // The unique matched fields, compact and in order of first appearance,
  // derived from the fields the keys read (not the declared field list)
  // through the same label path as the per-key sublines.
  const matchedFields = matchedFieldGroups(terms).map((group) =>
    matchedFieldEntry(group),
  );

  // The consent screen shows the inviter's terms as proposed, not only what
  // today's exchange runs; the *Applied flags report the gap to the renderer.
  //
  // `fanOutMatches` is which fan-out register applies: a combination that
  // matches a candidate set, or one the terms are refused for. It is read from
  // the refusal's own predicates, once, so the markers, key summaries and
  // consent fact follow one verdict.
  const fanOutMatches = termsResolveCandidateSets(terms);
  // Whether the strategy matches the deduplicating cardinality the term asks
  // for, from the refusal's own predicate; a strategy that does not is refused
  // at acceptance.
  const deduplicateApplied = deduplicateIsImplementedForStrategy(
    terms.linkageStrategy,
  );
  // The pair the accepting party's `deduplicate: true` would complete, from the
  // accept boundary's own predicate (`bothSidedDeduplicateRefused`,
  // linkageTermsPolicy.ts).
  const acceptorDeduplicateRefused = bothSidedDeduplicateRefused(
    { ...terms, deduplicate: true },
    terms,
  );
  // The grouping a candidate set makes once both parties deduplicate, read over
  // every producer (`termsDeclareCandidateSet`, fanOutFunctions.ts) rather than
  // the `split_on` half `fansOut` holds, and over the accept boundary's whole
  // verdict, so a sole-receiver document that leaves that party no value to set
  // does not state a disclosure the exchange cannot make.
  const candidateSetChainsGrouping =
    fanOutMatches &&
    terms.deduplicate &&
    acceptTakesPartnerDeduplicate(terms) &&
    termsDeclareCandidateSet(terms);

  const summary: InvitationSummary = {
    invitingParty: redactAndDisplayPartyIdentity(terms.identity),
    algorithm: terms.algorithm,
    linkageStrategy: terms.linkageStrategy,
    inviterReceivesOutput: terms.output.expectsOutput,
    inviterSharesResult: terms.output.shareWithPartner,
    deduplicate: terms.deduplicate,
    deduplicateApplied,
    fansOut: terms.linkageKeys.some((key) => key.elements.some(declaresFanOut)),
    fanOutApplied: fanOutMatches,
    acceptorDeduplicateRefused,
    candidateSetChainsGrouping,
    acceptorTableWithheld: withholdsAcceptorAssociationTable(terms),
    inviterTableWithheld: withholdsInviterAssociationTable(terms),
    linkageKeys: terms.linkageKeys.map((key) =>
      summarizeKey(
        key,
        terms.linkageFields,
        fieldByName,
        fieldLabels,
        fanOutMatches,
        terms.algorithm,
      ),
    ),
    conditionLines: summarizeConditionLines(
      terms.linkageKeys,
      fieldByName,
      terms.algorithm,
    ),
    matchedFields,
    linkageFields,
    // Narrowed to the one value a surface may state, over both grounds for
    // retain mode: the declaration, and an endpoint whose split-directory shape
    // seeds the acceptor's connection (the same predicate, so they cannot
    // drift). The declaration is three-valued; only "declared retain" is a fact
    // about the run, so the other two collapse here.
    disclosesRetainedFiles:
      source.inviterRetainsFiles === true ||
      endpointRequiresRetainedFiles(endpoint),
  };

  const builtInRuleChoice = builtInRuleChoiceOf(terms);
  if (builtInRuleChoice !== undefined)
    summary.builtInRuleChoice = builtInRuleChoice;

  if (terms.legalAgreement !== undefined) {
    const { reference, purpose, expirationDate } = terms.legalAgreement;
    summary.legalAgreement = {
      reference: redactAndSanitizeForDisplay(reference),
      purpose:
        purpose === undefined
          ? undefined
          : redactAndSanitizeForDisplay(purpose),
      expirationDate:
        expirationDate === undefined
          ? undefined
          : redactAndSanitizeForDisplay(expirationDate),
    };
  }

  // The columns the acceptor receives are the inviter's `payload.send`;
  // `receive` (requested from the acceptor) stays the authored list. The send
  // is read only where the inviter shares the result: `runExchange` builds a
  // payload only when the partner is entitled to one, so a count of arriving
  // columns would contradict a screen stating no result arrives.
  const sendDeclared =
    terms.output.shareWithPartner && terms.payload?.send !== undefined;
  const receiveDeclared = terms.payload?.receive !== undefined;
  const send = sendDeclared
    ? (terms.payload?.send ?? []).map((column) => column.name)
    : [];
  const receive = (terms.payload?.receive ?? []).map((column) => column.name);
  if (sendDeclared || receiveDeclared) {
    summary.payload = {
      send: send.map((name) => redactAndSanitizeForDisplay(name)),
      sendDeclared,
      receive: receive.map((name) => redactAndSanitizeForDisplay(name)),
      receiveDeclared,
    };
  }

  if (source.expires !== undefined)
    summary.expires = redactAndSanitizeForDisplay(source.expires);

  if (connectionPath !== undefined) summary.connectionPath = connectionPath;

  if (endpoint?.channel === "webrtc" && endpoint.relay !== undefined)
    summary.relay = {
      turn: (endpoint.relay.turn ?? []).map((url) =>
        redactAndSanitizeForDisplay(url),
      ),
      stun: (endpoint.relay.stun ?? []).map((url) =>
        redactAndSanitizeForDisplay(url),
      ),
      ...(endpoint.relay.websocket !== undefined && {
        websocket: redactAndSanitizeForDisplay(endpoint.relay.websocket),
      }),
      ...(endpoint.relay.registrar !== undefined && {
        registrar: redactAndSanitizeForDisplay(endpoint.relay.registrar),
      }),
    };

  return summary;
}
