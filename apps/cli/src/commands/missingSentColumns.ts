import {
  OperatorConfigError,
  SentColumnsMissingError,
} from "@alcove/errors/errors";
import { singleColumnDelimiterClause } from "@alcove/csv/csvDelimiter";
import { missingSentColumnsPhrase } from "@alcove/linkage-terms/metadata";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";

import { describeInputSource } from "../inputRows";
import { refuseWrongSeparator } from "./linkagePreflight";

/**
 * What `prepare` returns. Where it refuses an input without a column the
 * configuration sends, a file whose header shows the wrong separator is refused
 * for that, and any other with the file's name and how to stop sending the
 * column, plus the separator clause where the header read as one column.
 */
export function namingFileWithoutSentColumns<T>(
  run: { input: string; columns: readonly string[]; configFile?: string },
  prepare: () => T,
): T {
  try {
    return prepare();
  } catch (error) {
    if (!(error instanceof SentColumnsMissingError)) throw error;
    refuseWrongSeparator(run.columns);
    throw fileWithoutSentColumns(run, error.missing);
  }
}

function fileWithoutSentColumns(
  {
    input,
    columns,
    configFile,
  }: { input: string; columns: readonly string[]; configFile?: string },
  missing: readonly string[],
): OperatorConfigError {
  const [them, entries] =
    missing.length > 1 ? ["them", "their entries"] : ["it", "its entry"];
  const clause = singleColumnDelimiterClause(columns);
  const runAgain = clause === "" ? "Run again" : "Otherwise, run again";
  const message = messageWithOperatorText`${operatorSuppliedText(
    describeInputSource(input),
  )} lacks ${missingSentColumnsPhrase(missing)}. ${clause}${runAgain} with the file that has ${them}. To stop sending ${them}, set is_payload: false on ${entries} in the metadata block of ${operatorSuppliedText(
    configFile ?? "the configuration",
  )}.`;
  return keepOperatorSuppliedText(
    new OperatorConfigError(message.text),
    message,
  );
}
