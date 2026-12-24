import { nameRepeatsCommonIdLabel } from "@alcove/core/consent/invitationSummary";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { SEMANTIC_TYPE_LABELS } from "../metadataEditing";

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
