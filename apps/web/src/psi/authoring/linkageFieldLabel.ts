import {
  fieldLabelsByName,
  nameRepeatsCommonIdLabel,
} from "@alcove/consent/invitationSummary";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { SEMANTIC_TYPE_LABELS } from "../metadataEditing";

import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { LinkageField } from "@alcove/linkage-terms/linkageTermsSchema";

import type { CommonIdNames } from "./commonIdFieldName";

/**
 * The label a linkage field takes in the expert key editor's field choices:
 * its type label, qualified by its name only when the two differ (a common ID
 * named in `names`, or an imported custom-named field). The name is sanitized,
 * as it may not be a safe type token.
 */
export function linkageFieldLabel(
  { name, type }: LinkageField,
  names?: CommonIdNames,
): string {
  const shown = type === "common_id" ? (names?.get(name) ?? name) : name;
  return shown === type ||
    (type === "common_id" && nameRepeatsCommonIdLabel(shown))
    ? SEMANTIC_TYPE_LABELS[type]
    : `${SEMANTIC_TYPE_LABELS[type]} (${sanitizeForDisplay(shown)})`;
}

/**
 * What tells each field of `fields` from the others where one is shown on its
 * own, by its name there: its type label, and for a common ID also its name as
 * consent shows it (`fieldLabelsByName`), under the one `names` gives it. The
 * labels are escaped, so a caller shows them as they are.
 */
export function fieldLabels(
  fields: ReadonlyArray<LinkageField>,
  names?: CommonIdNames,
): Map<string, Displayable> {
  const shown = ({ name }: LinkageField) => names?.get(name) ?? name;
  const byShownName = fieldLabelsByName(
    fields
      .filter(({ type }) => type === "common_id")
      .map((field) => ({ ...field, name: shown(field) })),
  );
  return new Map(
    fields.map((field) => [
      field.name,
      (field.type === "common_id"
        ? byShownName.get(shown(field))?.full
        : undefined) ?? sanitizeForDisplay(SEMANTIC_TYPE_LABELS[field.type]),
    ]),
  );
}
