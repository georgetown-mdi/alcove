/**
 * What changed terms do to the `standardization` block of a configuration, and
 * the words for it: the entries `alcove terms apply` removes or replaces, and
 * the ones `alcove terms update` warns of.
 */

import {
  compactFieldTypeLabel,
  inDisplayQuotes,
} from "@alcove/consent/invitationSummary";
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

function entryChangeSentence({
  field,
  type,
  hadField,
  replacement,
}: CleaningEntryChange): Displayable {
  const name = nameInQuotes(field);
  const why =
    type === undefined
      ? displayText`The new terms do not have linkage field ${name}`
      : hadField
        ? displayText`Linkage field ${name} has another type in the new terms`
        : displayText`Your current terms do not have linkage field ${name}`;
  const entry = displayText`${why}, so its entry in your standardization block is`;
  if (type === undefined || replacement === undefined)
    return displayText`${entry} removed.`;
  const replaced = displayText`${entry} replaced by the built-in cleaning for ${compactFieldTypeLabel(type)}, from your column ${nameInQuotes(replacement.input)}.`;
  const layout = statedDateInputFormat(replacement.steps ?? []);
  return layout === undefined
    ? replaced
    : displayText`${replaced} Its dates are read as ${nameInQuotes(layout)}. If yours are in another layout, set input_format in that entry.`;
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
