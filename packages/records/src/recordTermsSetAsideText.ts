import { displayText } from "@alcove/untrusted-text/sanitizeForDisplay";

import type { AgreedTermsHalf } from "./agreedTerms.ts";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";

// What both verifiers say of an exchange record holding terms this build cannot
// read: whose they are, what was therefore not compared, and what to do.

const READ_ELSEWHERE = displayText`Another version of Alcove may have written them, or they were changed. Check the record with the version of Alcove that wrote it.`;

/** What `halves` being set aside means for the record they were read from, or
 * `undefined` where none was. */
export function recordTermsSetAsideSentence(
  halves: ReadonlyArray<AgreedTermsHalf> | undefined,
): Displayable | undefined {
  if (halves === undefined || halves.length === 0) return undefined;
  const local = halves.includes("localTerms");
  const partner = halves.includes("partnerTerms");
  const unread =
    local && partner
      ? displayText`This version of Alcove cannot read either party's terms in the record, so the names, the agreement and the columns the record states were not compared with them.`
      : local
        ? displayText`This version of Alcove cannot read the terms of the party that wrote the record, so that party's name, the agreement and the columns the record states were not compared with them.`
        : displayText`This version of Alcove cannot read the partner's terms in the record, so the partner's name and the columns the record states were not compared with them.`;
  return displayText`${unread} ${READ_ELSEWHERE}`;
}
