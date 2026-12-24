import { nameRepeatsCommonIdLabel } from "@alcove/core/consent/invitationSummary";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { SEMANTIC_TYPE_LABELS } from "../metadataEditing";

import type { LinkageField } from "@alcove/linkage-terms/linkageTermsSchema";

/**
 * The label a linkage field takes in the expert key editor's field choices:
 * its type label, qualified by its name only when the two differ (a named common
 * ID, or an imported custom-named field). The name is sanitized, as it may not be a safe type
 * token.
 */
export function linkageFieldLabel(field: LinkageField): string {
  return field.name === field.type ||
    (field.type === "common_id" && nameRepeatsCommonIdLabel(field.name))
    ? SEMANTIC_TYPE_LABELS[field.type]
    : `${SEMANTIC_TYPE_LABELS[field.type]} (${sanitizeForDisplay(field.name)})`;
}
