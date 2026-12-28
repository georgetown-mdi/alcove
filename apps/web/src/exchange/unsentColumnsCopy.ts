// What the web app and the console say where a partner stopped the exchange
// over columns this party does not send.

import { quoteTermsValue } from "@alcove/linkage-terms/compatibilityMessage";

/** The most unsent columns an alert names; the rest are counted. */
const UNSENT_COLUMNS_NAMED_MAX = 5;

/**
 * The alert where the partner asked for `columns` alone, which this party's
 * column settings do not send. `reachColumns` is the control that leads back to
 * those settings. The partner's side has stopped too: one on the command line
 * or with a saved exchange starts again as it is, and one that made the
 * invitation in the web app for a single exchange has to make another, which
 * `invitationMayBeSpent` says is possible. `columns` is the partner's text, and
 * `escape` makes a quoted name safe to show where it is not already.
 */
export function unsentColumnsCopy({
  columns,
  sendsUnaskedColumns,
  reachColumns,
  invitationMayBeSpent,
  escape = (text) => text,
}: {
  columns: ReadonlyArray<string>;
  sendsUnaskedColumns: boolean;
  reachColumns: string;
  invitationMayBeSpent: boolean;
  escape?: (text: string) => string;
}): { title: string; message: string } {
  const one = columns.length === 1;
  const pronoun = one ? "it" : "them";
  const remaining = columns.length - UNSENT_COLUMNS_NAMED_MAX;
  const names =
    columns
      .slice(0, UNSENT_COLUMNS_NAMED_MAX)
      .map((name) => escape(quoteTermsValue(name)))
      .join(", ") + (remaining > 0 ? `, and ${remaining} more` : "");
  return {
    title: `Your partner asked for ${one ? "a column" : "columns"} you do not send`,
    message:
      `Your partner asked for ${names}, and your column settings do not send ` +
      `${pronoun}, so your partner stopped this exchange before any linkage ` +
      `key or payload was sent. To send ${pronoun}, ${reachColumns}, set ` +
      `${pronoun} to be sent to your partner, ask your partner to start ` +
      "their side again, and start the exchange. If your file does not have " +
      `${pronoun}, choose a file that does. If you do not want to send ` +
      `${pronoun}, ask your partner to go on without ${pronoun}.` +
      (sendsUnaskedColumns
        ? " You also send a column your partner did not ask for: the columns " +
          "step names it, so set it not to be sent."
        : "") +
      (invitationMayBeSpent
        ? " If your partner made the invitation in the web app for a single " +
          "exchange, that invitation cannot run again: ask for a new one, " +
          `accept it, and set the ${one ? "column" : "columns"} to be sent there.`
        : ""),
  };
}
