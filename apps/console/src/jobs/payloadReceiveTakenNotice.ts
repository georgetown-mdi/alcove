import { WARNING_FINISHED_MESSAGE_FIELD } from "@alcove/console-job-api/relayedNoticeSources";
import { partnerColumnsNotice } from "@alcove/linkage-terms/partnerColumnsNotice";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import type { JobHandoff } from "@alcove/console-job-api/jobHandoff";
import type { PartnerColumnsOutcome } from "@alcove/linkage-terms/partnerColumnsNotice";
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

/** The notice's sentence where it has no names to list. */
const NO_NAMES_LEAD: Record<PartnerColumnsOutcome, string> = {
  finished: "Your partner sent columns of its own.",
  declared: "Your partner declares columns for you to receive.",
};

/** The notice's sentences after the column names, `listed` where it has
 * names to list. */
function noticeTail(
  mode: JobHandoff["mode"],
  outcome: PartnerColumnsOutcome,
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
 * once. How the names are listed: {@link partnerColumnsNotice}.
 */
export function payloadReceiveTakenConsoleNotice(
  mode: JobHandoff["mode"],
  taken: TakenColumns | undefined,
  outcome: PartnerColumnsOutcome,
): string {
  return taken === undefined || taken.columns.length === 0
    ? `${NO_NAMES_LEAD[outcome]} ${noticeTail(mode, outcome, false)}`
    : partnerColumnsNotice(
        taken.columns,
        outcome,
        noticeTail(mode, outcome, true),
        taken.columnCount,
      );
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
