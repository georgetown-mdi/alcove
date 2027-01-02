import logLibrary from "loglevel";

import { formatCount } from "@alcove/failure-causes/formatCount";
import { NO_MATCH_ADVICE } from "@alcove/exchange/noMatchAdvice";
import { shownPath, shownWholePath } from "@alcove/party-files/commandLine";

/** Where this party's result went, as the output stage left it. */
export type ResultDelivery =
  | { kind: "file"; matchedRows: number; path: string }
  | { kind: "stdout"; matchedRows: number }
  | { kind: "count"; intersectionCount: number; reportedByPartner: boolean }
  | { kind: "withheld" };

/** What became of the exchange record this run was asked for. */
export type RecordDelivery =
  | { kind: "written"; path: string }
  | { kind: "disabled" }
  | { kind: "notWritten" };

/** The facts {@link describeExchangeOutcome} states, every path absolute. */
export interface ExchangeOutcomeFacts {
  result: ResultDelivery;
  record: RecordDelivery;
  /**
   * The key file the rotated shared secret was saved to, or `undefined` when
   * this run rotated none.
   */
  rotatedKeyFilePath: string | undefined;
}

const records = (count: number): string =>
  `${formatCount(count)} ${count === 1 ? "record" : "records"}`;

function resultClause(result: ResultDelivery): string {
  switch (result.kind) {
    case "file":
      return (
        `${records(result.matchedRows)} matched, result written to ` +
        shownPath(result.path)
      );
    case "stdout":
      return (
        `${records(result.matchedRows)} matched, result written to ` +
        "standard output"
      );
    case "count":
      // The sender seat's count arrived over the partner's count-report leg
      // rather than from a round it ran, so its line says whose figure it is
      // where the number is read, not only at consent time. The receiver seat
      // computed its own count, so the caveat would be false there.
      return result.reportedByPartner
        ? `your partner reported ${records(result.intersectionCount)} in ` +
            "common (only your partner computed this count; Alcove does not " +
            "check it against a run of its own), no result file (count only)"
        : `${records(result.intersectionCount)} in common, no result file ` +
            "(count only)";
    case "withheld":
      return "no result file for you under the agreed terms";
  }
}

function recordClause(record: RecordDelivery): string {
  switch (record.kind) {
    case "written":
      return `exchange record written to ${shownPath(record.path)}`;
    case "disabled":
      return "no exchange record (--no-record)";
    case "notWritten":
      return "exchange record not written";
  }
}

/**
 * The one line a completed exchange ends with: how many records matched, where
 * the result and the exchange record are, and whether the shared secret
 * rotated. Each path is the operator's own and is escaped for display here.
 */
export function describeExchangeOutcome(facts: ExchangeOutcomeFacts): string {
  const key =
    facts.rotatedKeyFilePath === undefined
      ? "no shared secret was rotated"
      : "shared secret rotated and saved to " +
        shownPath(facts.rotatedKeyFilePath);
  return (
    `exchange complete: ${resultClause(facts.result)}; ` +
    `${recordClause(facts.record)}; ${key}`
  );
}

/** A completed exchange's result that did not get where it goes. */
export interface UndeliveredResult {
  destination: "folder" | "stdout";
  /**
   * What `--save` would have written after the result; the key file only where
   * the partner saves too. `undefined` for a run without `--save`.
   */
  unsavedSetup: "configuration" | "configuration-and-key" | undefined;
}

/** What a run a signal stopped says of a result it did not deliver. */
export function undeliveredResultNotice(
  undelivered: UndeliveredResult,
): string {
  const { destination, unsavedSetup } = undelivered;
  const happened =
    destination === "folder"
      ? "The exchange completed, but its result was not saved."
      : "The exchange completed, but not all of its result was written to " +
        "standard output.";
  const setup =
    unsavedSetup === undefined
      ? ""
      : unsavedSetup === "configuration"
        ? " The configuration --save asks for was not saved either."
        : " The configuration and key file --save asks for were not saved " +
          "either, and your partner may have saved theirs. Before you set up " +
          "a recurring exchange, confirm with your partner what each side " +
          "saved.";
  return (
    `${happened}${setup} Do not run it again before you agree that with your ` +
    "partner: a new run sends your data again."
  );
}

/** What a stopped run says of a temp file of its result, or the folder made for
 * it, that it could not confirm removed. `path` is absolute. */
export function leftoverTempFileNotice(path: string): string {
  return (
    "What this run had written of its result may still be in the output " +
    `folder and can hold matched rows: ${shownWholePath(path)}. Delete it.`
  );
}

/** Whether this party's result says that nothing matched. A party that received
 * no result to count does not know. */
export function knownToMatchNothing(result: ResultDelivery): boolean {
  const count =
    result.kind === "file" || result.kind === "stdout"
      ? result.matchedRows
      : result.kind === "count"
        ? result.intersectionCount
        : undefined;
  return count === 0;
}

/**
 * The warning a completed run logs when nothing matched, or `undefined` when
 * something did or this party received no result to count.
 */
export function zeroMatchWarning(result: ResultDelivery): string | undefined {
  if (!knownToMatchNothing(result)) return undefined;
  return `no records matched. ${NO_MATCH_ADVICE}`;
}

/**
 * The writer a command hands `runProtocol` for its outcome line: the
 * command's unfiltered `writePlainLine`, so the line reaches stderr or the
 * `--log-file` at every `--log-level` but `silent`, which writes nothing.
 */
export function outcomeLineWriter(
  log: { getLevel(): number },
  writePlainLine: (line: string) => void,
): (line: string) => void {
  return (line) => {
    if (log.getLevel() < logLibrary.levels.SILENT) writePlainLine(line);
  };
}
