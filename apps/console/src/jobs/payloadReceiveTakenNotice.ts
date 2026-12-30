import {
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { WARNING_FINISHED_MESSAGE_FIELD } from "@alcove/console-job-api/relayedNoticeSources";

import type { JobHandoff } from "@alcove/console-job-api/jobHandoff";
import type { RelayEvent } from "@alcove/console-job-api/relayEvent";

/** The CLI warning source an unattended fill rides (docs/spec/CLI_EVENTS.md). */
export const PAYLOAD_RECEIVE_TAKEN_SOURCE = "payloadReceiveTaken";

/** The columns a relayed fill warning names, and how many the run took. */
export interface TakenColumns {
  columns: Array<string>;
  columnCount: number;
}

/**
 * The columns a relayed `payloadReceiveTaken` warning names, or undefined
 * where its `columns` is not a list of strings or its `columnCount` is not a
 * whole number at least that long. The names are as the relay passed them,
 * unescaped (`relayedTakenColumnNames` in `./cliDriver.ts`).
 */
export function relayedTakenColumns(
  event: RelayEvent,
): TakenColumns | undefined {
  const { columns, columnCount } = event;
  if (
    !Array.isArray(columns) ||
    !columns.every((name) => typeof name === "string") ||
    typeof columnCount !== "number" ||
    !Number.isInteger(columnCount) ||
    columnCount < columns.length
  )
    return undefined;
  return { columns, columnCount };
}

/** Whether `message` fits the run view's warning budget once its sink
 * (`appendSanitizedRunWarning` in `@psi/runWarnings`) escapes it. */
function fitsRunViewWarning(message: string): boolean {
  return (
    sanitizeForDisplay(message, { maxLength: Number.POSITIVE_INFINITY })
      .length <= WARNING_MESSAGE_MAX_DISPLAY_LENGTH
  );
}

/** Whether the run the notice is shown on finished, and so received the
 * columns, or only learned of them. */
type TakenOutcome = "finished" | "declared";

/** The notice's words before the column names, and its sentence where it has
 * no names to list. */
const NOTICE_LEAD: Record<TakenOutcome, { names: string; none: string }> = {
  finished: {
    names: "Your partner sent:",
    none: "Your partner sent columns of its own.",
  },
  declared: {
    names: "Your partner declares these columns for you to receive:",
    none: "Your partner declares columns for you to receive.",
  },
};

/** The notice's sentences after the column names, `listed` where it has
 * names to list. */
function noticeTail(
  mode: JobHandoff["mode"],
  outcome: TakenOutcome,
  listed: boolean,
): string {
  if (mode === "zeroSetup")
    return outcome === "finished"
      ? "This quick exchange took what your partner sends, and no " +
          "configuration records the names."
      : "A quick exchange takes the columns your partner sends, and no " +
          "configuration records the names.";
  const recorded =
    outcome === "finished"
      ? "the run took what your partner sends and recorded the names there"
      : `this run recorded ${listed ? "these" : "the"} names there`;
  return (
    `Your alcove.yaml listed no columns to receive, so ${recorded}, under ` +
    "linkage_terms.payload.receive. Later exchanges from that file refuse a " +
    "partner that sends a different list unless you accept the change."
  );
}

/**
 * The console's notice for a run of `mode`, which took `taken`, as the run
 * stands at `outcome`. Composed raw: the run view escapes the whole message
 * once. A double quote in a partner's column name is doubled, so a name cannot
 * fake the end of its quotes. Names past the view's length budget are counted.
 */
export function payloadReceiveTakenConsoleNotice(
  mode: JobHandoff["mode"],
  taken: TakenColumns | undefined,
  outcome: TakenOutcome,
): string {
  const lead = NOTICE_LEAD[outcome];
  if (taken === undefined || taken.columns.length === 0)
    return `${lead.none} ${noticeTail(mode, outcome, false)}`;
  const tail = noticeTail(mode, outcome, true);
  const quoted = taken.columns.map((name) => `"${name.replaceAll('"', '""')}"`);
  const noticeShowing = (shown: number): string => {
    const more = taken.columnCount - shown;
    const names = quoted.slice(0, shown).join(", ");
    return `${lead.names} ${names}${more > 0 ? `, and ${String(more)} more` : ""}. ${tail}`;
  };
  if (fitsRunViewWarning(noticeShowing(quoted.length)))
    return noticeShowing(quoted.length);
  // Below the whole list each added name outgrows the count's lost digit, so
  // the escaped length rises with `shown` and a bisection finds the most that
  // fit.
  let fewest = 1;
  let most = quoted.length - 1;
  while (fewest < most) {
    const middle = Math.ceil((fewest + most) / 2);
    if (fitsRunViewWarning(noticeShowing(middle))) fewest = middle;
    else most = middle - 1;
  }
  return noticeShowing(fewest);
}

/**
 * `event` with the console's notice in place of the CLI's `payloadReceiveTaken`
 * warning; any other event unchanged. The CLI raises it before any column is
 * sent, so `message` says what the partner declares, and
 * {@link WARNING_FINISHED_MESSAGE_FIELD}, for a finished run, what it sent.
 * `columns` is escaped here, its one pass, and dropped where it is not in the
 * CLI's shape.
 */
export function withConsolePayloadReceiveTakenNotice(
  event: RelayEvent,
  mode: JobHandoff["mode"],
): RelayEvent {
  if (event.type !== "warning" || event.source !== PAYLOAD_RECEIVE_TAKEN_SOURCE)
    return event;
  const { columns: _relayed, ...rest } = event;
  const taken = relayedTakenColumns(event);
  return {
    ...rest,
    message: payloadReceiveTakenConsoleNotice(mode, taken, "declared"),
    [WARNING_FINISHED_MESSAGE_FIELD]: payloadReceiveTakenConsoleNotice(
      mode,
      taken,
      "finished",
    ),
    ...(taken !== undefined
      ? { columns: taken.columns.map((name) => sanitizeForDisplay(name)) }
      : {}),
  };
}
