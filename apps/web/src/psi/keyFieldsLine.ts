import type { InvitationKeySummary } from "@alcove/core/consent/invitationSummary";

/**
 * The fields a linkage key matches on, in plain words, with any either-order
 * mark. Read from core's field labels, which quote a common ID's name, never
 * from the partner-authored key name.
 */
export function keyMatchedFields(key: InvitationKeySummary): string {
  return joinedParts([key.headerFields.join(" - "), key.swapHeaderMarker]);
}

/**
 * {@link keyMatchedFields} with any less-certain mark: the line the terms
 * panel shows under each key's name.
 */
export function keyFieldsLine(key: InvitationKeySummary): string {
  return joinedParts([keyMatchedFields(key), key.lessCertainHeaderMarker]);
}

function joinedParts(parts: ReadonlyArray<string | undefined>): string {
  return parts.filter((part) => part !== undefined).join(" ");
}
