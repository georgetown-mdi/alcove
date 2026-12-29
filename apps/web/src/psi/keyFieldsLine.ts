import {
  DISPLAY_TRUNCATION_MARKER,
  displayText,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { inDisplayQuotes } from "@alcove/core/consent/invitationSummary";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { InvitationKeySummary } from "@alcove/core/consent/invitationSummary";

/**
 * The fields a linkage key matches on, in plain words, with any either-order
 * mark. Read from core's field labels, which quote a common ID's name, never
 * from the partner-authored key name.
 */
function keyMatchedFields(key: InvitationKeySummary): Displayable {
  return joinedParts([
    joinedParts(key.headerFields, displayText` - `),
    key.swapHeaderMarker,
  ]);
}

/**
 * One key of a "Matched on" row: a built-in key's name alone, and any other
 * key's name in quotes followed by the fields it matches on. That name is free
 * text a partner may have written, in the form of a field list too, so the
 * quotes show where it ends. `nameBudget` cuts a long name to that many
 * characters; the fields are never cut.
 */
export function matchedOnKeyText(
  key: InvitationKeySummary,
  nameBudget?: number,
): Displayable {
  const name =
    nameBudget === undefined ? key.name : cutKeyName(key, nameBudget);
  return key.builtIn
    ? name
    : displayText`${inDisplayQuotes(name)} (${keyMatchedFields(key)})`;
}

/** The key's name in at most `budget` characters, the truncation marker
 * included. It is escaped again from the raw name, so the cut never falls
 * inside an escape. */
function cutKeyName(key: InvitationKeySummary, budget: number): Displayable {
  if (key.name.length <= budget) return key.name;
  return redactAndSanitizeForDisplay(key.id, {
    maxLength: budget - DISPLAY_TRUNCATION_MARKER.length,
  });
}

/**
 * The fields a linkage key matches on with any either-order and less-certain
 * marks: the line the terms panel shows under each key's name.
 */
export function keyFieldsLine(key: InvitationKeySummary): Displayable {
  return joinedParts([keyMatchedFields(key), key.lessCertainHeaderMarker]);
}

function joinedParts(
  parts: ReadonlyArray<Displayable | undefined>,
  separator = displayText` `,
): Displayable {
  return parts
    .filter((part) => part !== undefined)
    .reduce(
      (line, part, index) =>
        index === 0 ? part : displayText`${line}${separator}${part}`,
      displayText``,
    );
}
