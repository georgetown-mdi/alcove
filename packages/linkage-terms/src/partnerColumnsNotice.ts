import {
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { redactPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

/** Whether the run a notice of the partner's columns is shown on finished, and
 * so received them, or only learned of them. */
export type PartnerColumnsOutcome = "finished" | "declared";

const NOTICE_LEAD: Record<PartnerColumnsOutcome, string> = {
  finished: "Your partner sent:",
  declared: "Your partner declares these columns for you to receive:",
};

/** Whether `message` fits the budget of the sink that shows it
 * (`appendSanitizedRunWarning` in `@psi/runWarnings`) once it is escaped. */
function fitsWarning(message: string): boolean {
  return (
    sanitizeForDisplay(message, { maxLength: Number.POSITIVE_INFINITY })
      .length <= WARNING_MESSAGE_MAX_DISPLAY_LENGTH
  );
}

/**
 * The web app's and the console's notice of the columns a run took from its
 * partner: the names, as the run stands at `outcome`, and then `tail`. Composed
 * raw, for the one escape of the sink that shows it.
 *
 * Each name is redacted by itself before the names are joined, so a
 * private-key marker in one reaches no other. A double quote in a name is
 * doubled, so a name cannot fake the end of its quotes. A list too long for the
 * sink's budget ends at a whole name, with the number left out of
 * `columnCount`, which counts every column taken where `columns` names only
 * some. `columns` holds at least one name.
 */
export function partnerColumnsNotice(
  columns: readonly string[],
  outcome: PartnerColumnsOutcome,
  tail: string,
  columnCount: number = columns.length,
): string {
  const quoted = columns.map(
    (name) => `"${redactPrivateKeyMaterial(name).replaceAll('"', '""')}"`,
  );
  const noticeShowing = (shown: number): string => {
    const more = columnCount - shown;
    const names = quoted.slice(0, shown).join(", ");
    return `${NOTICE_LEAD[outcome]} ${names}${more > 0 ? `, and ${String(more)} more` : ""}. ${tail}`;
  };
  if (fitsWarning(noticeShowing(quoted.length)))
    return noticeShowing(quoted.length);
  // Below the whole list each added name outgrows the count's lost digit, so
  // the escaped length rises with `shown` and a bisection finds the most that
  // fit.
  let fewest = 1;
  let most = quoted.length - 1;
  while (fewest < most) {
    const middle = Math.ceil((fewest + most) / 2);
    if (fitsWarning(noticeShowing(middle))) fewest = middle;
    else most = middle - 1;
  }
  return noticeShowing(fewest);
}
