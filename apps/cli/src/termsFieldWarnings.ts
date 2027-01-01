/**
 * What `alcove terms apply` warns of in the terms it is asked to write: each
 * field the next run would read with no cleaning, because the
 * configuration states its own `standardization` and that does not name it.
 */

import { inDisplayQuotes } from "@alcove/consent/invitationSummary";
import {
  PART_NOT_SHOWN,
  withoutAskingPartner,
} from "@alcove/consent/termsChangeSummary";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import { matchedFieldColumns } from "@alcove/standardization/standardization";
import {
  displayText,
  firstPartyNote,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { CLEANING_DOC_URL } from "./docLinks";
import { withinPartBound } from "./termsSummary";

/** The parts of a configuration that decide how a field is read. */
type ConfiguredColumns = Pick<ExchangeSpec, "metadata" | "standardization">;

/** A field read with no cleaning, and the column `metadata` gives it, absent
 * where the configuration has no `metadata`. */
type FieldReadAsTyped = Pick<LinkageField, "name" | "type"> & {
  column: string | undefined;
};

/** What a run infers where the configuration has no `metadata` and the file
 * has a column for every field. */
function oneColumnForEachType(terms: LinkageTerms): Metadata {
  return [...new Set(terms.linkageFields.map(({ type }) => type))].map(
    (type) => ({ name: type, type, role: "linkage", isPayload: false }),
  );
}

/**
 * The fields of `terms` a linkage key reads that a run reads with no
 * cleaning, bound to their columns as the run binds them. A field
 * `configured` gives no column is not one: the run finds its column by name
 * and cleans it, or stops (`columnSettingsForInput`).
 */
function fieldsReadAsTyped(
  terms: LinkageTerms,
  { metadata, standardization }: ConfiguredColumns,
): FieldReadAsTyped[] {
  if (standardization === undefined) return [];
  const cleaned = new Set(standardization.map(({ output }) => output));
  const columns = matchedFieldColumns(
    metadata ?? oneColumnForEachType(terms),
    terms,
    standardization,
  );
  return terms.linkageFields
    .filter(({ name }) => columns.has(name) && !cleaned.has(name))
    .map(({ name, type }) => ({
      name,
      type,
      column: metadata === undefined ? undefined : columns.get(name),
    }));
}

/** What `alcove terms apply` warns of, a sentence for each field and then what
 * to do; empty where it warns of none. */
export interface TermsFieldWarnings {
  /** Every sentence, as the terminal shows them. */
  shown: Displayable[];
  /** The sentences as the JSON holds them, within its bound. */
  output: Displayable[];
}

const inQuotes = (name: string): Displayable =>
  inDisplayQuotes(redactAndSanitizeForDisplay(name));

function readAsTypedSentence({
  name,
  type,
  column,
}: FieldReadAsTyped): Displayable {
  const how =
    column === undefined
      ? displayText`as typed, no cleaning, where your file has a column of type ${redactAndSanitizeForDisplay(type)}`
      : displayText`from your column ${inQuotes(column)} as typed, no cleaning`;
  return displayText`With these terms, your next exchange reads linkage field ${inQuotes(name)} ${how}, because the standardization block of your configuration does not name it.`;
}

const HOW_TO_CLEAN = firstPartyNote(
  "A value written differently, such as with other capitals, punctuation or " +
    "date layout, may then not match. To clean a field, add an entry for it " +
    "to that block: its name as output, its column as input, and its steps. " +
    `See ${CLEANING_DOC_URL}`,
);

/**
 * The warnings on writing `after` into a configuration that states
 * `configured` and runs under `before`. A field a run under `before` already
 * reads the same way is left out: the change does not bring it.
 */
export function termsFieldWarnings(
  configured: ConfiguredColumns,
  before: LinkageTerms,
  after: LinkageTerms,
): TermsFieldWarnings {
  const already = fieldsReadAsTyped(before, configured);
  const sentences = fieldsReadAsTyped(after, configured)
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
  return sentences.length === 0
    ? { shown: [], output: [] }
    : {
        shown: [...sentences, HOW_TO_CLEAN],
        output: withinPartBound(
          sentences,
          withoutAskingPartner(PART_NOT_SHOWN),
          [HOW_TO_CLEAN],
        ),
      };
}
