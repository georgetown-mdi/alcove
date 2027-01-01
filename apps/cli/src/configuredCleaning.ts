/**
 * What changed terms do to the `standardization` block of a configuration, and
 * the words for it: the entries `alcove terms apply` removes or replaces, and
 * the ones `alcove terms update` warns of.
 */

import {
  compactFieldTypeLabel,
  inDisplayQuotes,
} from "@alcove/consent/invitationSummary";
import {
  quoted,
  shown,
  shownSentence,
  withoutAskingPartner,
} from "@alcove/consent/termsChangeSummary";
import type { Shown } from "@alcove/consent/termsChangeSummary";
import { changedPartnerBoundTerms } from "@alcove/exchange/linkageTermsNegotiation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import {
  cleaningChangeUnder,
  fieldsCleanedAsAnotherType,
} from "@alcove/standardization/cleaningUnderTerms";
import type {
  CleaningChange,
  CleaningEntryChange,
} from "@alcove/standardization/cleaningUnderTerms";
import type { StatedColumnSettings } from "@alcove/standardization/columnSettings";
import { statedDateInputFormat } from "@alcove/standardization/date";
import {
  displayText,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { CLEANING_DOC_URL } from "./docLinks";

/** A name from the terms or the configuration, escaped, cut and in quotes. */
export const nameInQuotes = (name: string): Displayable =>
  inDisplayQuotes(redactAndSanitizeForDisplay(name));

/**
 * What writing `after` over the terms `before` changes in the cleaning
 * `configured` states ({@link cleaningChangeUnder}), or `undefined` where it
 * changes none. Terms that match on the same fields and keys change none.
 */
export function configuredCleaningChange(
  configured: StatedColumnSettings,
  before: LinkageTerms,
  after: LinkageTerms,
): CleaningChange | undefined {
  const changed = changedPartnerBoundTerms(before, after);
  return changed.includes("linkageFields") || changed.includes("linkageKeys")
    ? cleaningChangeUnder(configured, before, after)
    : undefined;
}

/** What happens to the entry for the field `name`. */
function entryChangeLine(
  name: Shown,
  { type, hadField, replacement }: CleaningEntryChange,
): Shown {
  const why =
    type === undefined
      ? shown`The new terms do not have linkage field ${name}`
      : hadField
        ? shown`Linkage field ${name} has another type in the new terms`
        : shown`Your current terms do not have linkage field ${name}`;
  const entry = shown`${why}, so its entry in your standardization block is`;
  if (type === undefined || replacement === undefined)
    return shown`${entry} removed.`;
  const cleaning = { words: compactFieldTypeLabel(type), cut: false };
  const replaced = shown`${entry} replaced by the built-in cleaning for ${cleaning}, from your column ${quoted(replacement.input)}.`;
  const layout = statedDateInputFormat(replacement.steps ?? []);
  return layout === undefined
    ? replaced
    : shown`${replaced} Its dates are read as ${quoted(layout)}. If yours are in another layout, set input_format in that entry.`;
}

/** {@link entryChangeLine}, saying so where part of it is not shown. The
 * partner is asked for the rest only where what is cut is the name of a field
 * the terms have: a name neither set of terms has, the column and the layout
 * are this party's own. */
function entryChangeSentence(change: CleaningEntryChange): Displayable {
  const name = quoted(change.field);
  const sentence = shownSentence(entryChangeLine(name, change));
  const inTerms = change.hadField || change.type !== undefined;
  return name.cut && inTerms ? sentence : withoutAskingPartner(sentence);
}

/** What `change` does to the cleaning, a sentence for each entry. */
export function cleaningChangeSentences(
  change: CleaningChange | undefined,
): Displayable[] {
  if (change === undefined) return [];
  return [
    ...change.entries.map(entryChangeSentence),
    ...(change.standardization === undefined
      ? [
          displayText`Your standardization block then has no entry left and is removed, so your next exchange cleans each field with the built-in cleaning for its type.`,
        ]
      : []),
  ];
}

/**
 * The warning on the fields of `terms` that `standardization`, the block of the
 * configuration named `shownConfig`, cleans as another type
 * ({@link fieldsCleanedAsAnotherType}), or `undefined` where there is none.
 */
export function cleanedAsAnotherTypeWarning(
  standardization: Standardization | undefined,
  terms: LinkageTerms,
  shownConfig: Displayable,
): string | undefined {
  const fields = fieldsCleanedAsAnotherType(standardization ?? [], terms);
  if (fields.length === 0) return undefined;
  return [
    ...fields.map(
      ({ name, type, cleanedAs }) =>
        displayText`The standardization block of ${shownConfig} cleans linkage field ${nameInQuotes(name)}, whose type is ${compactFieldTypeLabel(type)}, with the built-in cleaning for ${compactFieldTypeLabel(cleanedAs)}.`,
    ),
    displayText`If you changed a field's type, give its entry the steps for the new type before your next exchange. Or remove the whole block, and each field gets the built-in cleaning for its type. See ${sanitizeForDisplay(CLEANING_DOC_URL)}`,
  ].join("\n");
}
