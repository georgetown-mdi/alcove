import { displayText } from "@alcove/untrusted-text/sanitizeForDisplay";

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
 * What follows a key's name in a "Matched on" row: nothing for a built-in key,
 * and otherwise the fields it matches on. They are never cut short: the name
 * is free text a partner may have written, and only the fields say what the
 * key uses.
 */
export function matchedOnKeyFields(key: InvitationKeySummary): Displayable {
  return key.builtIn ? displayText`` : displayText` (${keyMatchedFields(key)})`;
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
