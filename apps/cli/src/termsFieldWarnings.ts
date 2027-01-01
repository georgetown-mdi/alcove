/**
 * What `alcove terms apply` warns of in the terms it is asked to write: each
 * field the next run would read with no cleaning, because the
 * configuration states its own `standardization` and that does not clean it.
 */

import {
  PART_NOT_SHOWN,
  withoutAskingPartner,
} from "@alcove/consent/termsChangeSummary";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { StatedColumnSettings } from "@alcove/standardization/columnSettings";
import {
  displayText,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { configuredCleaningChange, nameInQuotes } from "./configuredCleaning";
import { CLEANING_DOC_URL } from "./docLinks";
import { AS_TYPED, fieldsReadAsTyped, HOW_TO_CLEAN } from "./fieldsReadAsTyped";
import type { FieldReadAsTyped } from "./fieldsReadAsTyped";
import { withinPartBound } from "./termsSummary";

/** What `alcove terms apply` warns of, a sentence for each field and then what
 * to do; empty where it warns of none. */
export interface TermsFieldWarnings {
  /** Every sentence, as the terminal shows them. */
  shown: Displayable[];
  /** The sentences as the JSON holds them, within its bound. */
  output: Displayable[];
}

function readAsTypedSentence({
  name,
  type,
  column,
  named,
}: FieldReadAsTyped): Displayable {
  const how =
    column === undefined
      ? displayText`${AS_TYPED}, where your file has a column of type ${redactAndSanitizeForDisplay(type)}`
      : displayText`from your column ${nameInQuotes(column)} ${AS_TYPED}`;
  const why = named
    ? displayText`gives it no steps`
    : displayText`does not name it`;
  return displayText`With these terms, your next exchange reads linkage field ${nameInQuotes(name)} ${how}, because the standardization block of your configuration ${why}.`;
}

/**
 * The warnings on writing `after` into a configuration that states
 * `configured` and runs under `before`. A field a run under `before` already
 * reads the same way is left out: the change does not bring it. The next run
 * reads the cleaning the write leaves ({@link configuredCleaningChange}), so an
 * entry for a new field is added after it.
 */
export function termsFieldWarnings(
  configured: StatedColumnSettings,
  before: LinkageTerms,
  after: LinkageTerms,
): TermsFieldWarnings {
  const already = fieldsReadAsTyped(before, configured);
  const cleaning = configuredCleaningChange(configured, before, after);
  const next =
    cleaning === undefined
      ? configured
      : { ...configured, standardization: cleaning.standardization };
  const sentences = fieldsReadAsTyped(after, next)
    .filter(
      (field) =>
        !already.some(
          ({ name, type, column }) =>
            name === field.name &&
            type === field.type &&
            column === field.column,
        ),
    )
    .map(readAsTypedSentence);
  const whatToDo = displayText`${sanitizeForDisplay(HOW_TO_CLEAN)} Add the entry after you apply these terms. See ${sanitizeForDisplay(CLEANING_DOC_URL)}`;
  return sentences.length === 0
    ? { shown: [], output: [] }
    : {
        shown: [...sentences, whatToDo],
        output: withinPartBound(
          sentences,
          withoutAskingPartner(PART_NOT_SHOWN),
          [whatToDo],
        ),
      };
}
