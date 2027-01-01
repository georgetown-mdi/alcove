/**
 * The fields a run reads with no cleaning, because its configuration states a
 * `standardization` block that does not clean them, and the words for it. What
 * a run shows and what `alcove terms apply` warns of both come from here.
 */

import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import { matchedFieldColumns } from "@alcove/standardization/standardization";
import type { StatedColumnSettings } from "@alcove/standardization/columnSettings";
import { displayText } from "@alcove/untrusted-text/sanitizeForDisplay";

/** What a field read with no cleaning is said to be read as. */
export const AS_TYPED = displayText`as typed, no cleaning`;

/** How to have such a field cleaned, in a sentence that follows one naming the
 * `standardization` block. */
export const HOW_TO_CLEAN =
  "A value written differently, such as with other capitals, punctuation or " +
  "date layout, may then not match. To clean a field, give it an entry in " +
  "that block: its name as output, its column as input, and its steps.";

/** A field read with no cleaning. */
export type FieldReadAsTyped = Pick<LinkageField, "name" | "type"> & {
  /** The column it is read from, absent where the configuration names none. */
  column: string | undefined;
  /** Whether the block names the field, in an entry with no steps. */
  named: boolean;
};

/** What a run infers where the configuration has no `metadata` and the file
 * has a column for every field. */
function oneColumnForEachType(terms: LinkageTerms): Metadata {
  return [...new Set(terms.linkageFields.map(({ type }) => type))].map(
    (type) => ({ name: type, type, role: "linkage", isPayload: false }),
  );
}

/**
 * The fields of `terms` a linkage key reads that a run reads with no cleaning,
 * bound to their columns as the run binds them. `standardization` is the
 * configuration's own block, with the entries a run added for the columns it
 * found by name where it is asked of a run; without the block, a run cleans by
 * the defaults and there is none. A field the blocks give no column is not one:
 * the run finds its column by name and cleans it, or stops
 * (`columnSettingsForInput`).
 */
export function fieldsReadAsTyped(
  terms: LinkageTerms,
  { metadata, standardization }: StatedColumnSettings,
): FieldReadAsTyped[] {
  if (standardization === undefined) return [];
  const entries = new Map(
    standardization.map((entry) => [entry.output, entry]),
  );
  const columns = matchedFieldColumns(
    metadata ?? oneColumnForEachType(terms),
    terms,
    standardization,
  );
  return terms.linkageFields
    .filter(
      ({ name }) =>
        columns.has(name) && (entries.get(name)?.steps ?? []).length === 0,
    )
    .map(({ name, type }) => ({
      name,
      type,
      column:
        entries.get(name)?.input ??
        (metadata === undefined ? undefined : columns.get(name)),
      named: entries.has(name),
    }));
}
