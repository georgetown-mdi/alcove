import { UsageError } from "@alcove/errors/errors";
import { streamCSVRows } from "@alcove/csv/file";
import { PackedCSVRows } from "@alcove/csv/packedRows";
import { getLogger } from "@alcove/untrusted-text/logger";

import { checkInputFiles, checkInputRecords } from "./inputHeapCheck";
import { openInputSource } from "./util/dataIo";

/**
 * Load and parse a CSV input into raw rows and column names -- the one loader
 * every command that reads an exchange INPUT goes through (`invite`, `accept`,
 * `exchange`, `zero-setup`), so the data-level gate below cannot be forgotten at a
 * call site. `input` is a file path or `-` for stdin; the caller gates stdin via
 * `allowStdin` because the commands sharing this loader differ on it -- `invite`,
 * `exchange`, and `zero-setup` support `-`, and `accept` rejects it unless
 * `--consent-to-terms` skips the confirmation prompt that otherwise owns stdin.
 * Defaults to stdin disabled so the shared loader never enables it
 * unconditionally. `csvDelimiter` is the field-delimiter choice the party made
 * for this run, from its `--csv-delimiter` or its configuration; omitted, the
 * read takes a comma.
 * `runsExchange` says the command goes on to run an exchange over these rows,
 * whose memory is then checked: an input that cannot fit this process's heap is
 * refused, and one that may not fit is read with a warning
 * (`checkInputRecords`), for a file before its rows are held and for stdin or a
 * pipe after the read. The read alone is not checked: it holds the rows outside
 * the heap ({@link PackedCSVRows}).
 *
 * A row-level parse fault rejects inside `streamCSVRows` (a `CsvRowParseError`,
 * which is a `UsageError` -> exit 64). A dataset with no data rows is refused
 * here, before any exchange work, since it is not a parse failure and every
 * stage downstream would otherwise accept it as a real, if empty, run (see the
 * thrown message below); the refusal is unconditional rather than a warning.
 *
 * `record verify` does NOT come through here: its result CSV is legitimately
 * empty for a zero-match exchange.
 *
 * A header that lost a control character at the parse
 * (`CSVParseMeta.sanitizedColumnPositions`, `packages/csv/src/file.ts`) is reported
 * here as a warning rather than a refusal, so the CLI operator is told what the
 * web intake seats tell theirs. The line names the 1-based column positions and
 * never the header itself: printing the name would put the removed characters
 * back into the diagnostic.
 * Those positions are returned as `sanitizedColumnPositions` too: the empty-name
 * refusal downstream (`inferMetadata`) states the removal as the cause of a name
 * the removal emptied only when the caller hands it this list.
 */
export async function loadInputRows(
  input: string,
  {
    allowStdin = false,
    csvDelimiter,
    runsExchange = false,
  }: {
    allowStdin?: boolean;
    csvDelimiter?: string;
    runsExchange?: boolean;
  } = {},
): Promise<{
  rawRows: PackedCSVRows;
  columns: string[];
  sanitizedColumnPositions: Array<number>;
}> {
  const checked =
    !runsExchange ||
    (await checkInputFiles([input], { runsExchange, csvDelimiter }));
  const rawRows = new PackedCSVRows();
  const { columns, sanitizedColumnPositions } = await streamCSVRows(
    openInputSource(input, { allowStdin }),
    (rows, names) => rawRows.append(rows, names),
    undefined,
    csvDelimiter,
  );
  if (rawRows.length === 0)
    throw new UsageError(
      `${describeInputSource(input)} has no data rows. An exchange over an ` +
        "empty dataset writes an empty result indistinguishable from a real " +
        "non-match, so it is refused here; check the export that produced the " +
        "file.",
    );
  if (!checked) checkInputRecords(rawRows.length, { runsExchange });
  warnSanitizedColumns(sanitizedColumnPositions);
  return { rawRows, columns, sanitizedColumnPositions };
}

/**
 * Tell the operator which column positions lost a control character at the
 * parse, or say nothing when none did. Shared by every CLI read of an operator
 * CSV -- the loader below and `init`'s bounded inference read -- so no seat
 * authors a config or runs an exchange on a changed name silently. The logger is
 * built at warn time rather than held at module scope so it binds the level and
 * sink the command handler installed.
 *
 * The line states the collision case rather than claiming the name kept is the
 * rest of the header: where the removal leaves two columns sharing one name, the
 * parser numbers the later one (`name`, `name_1`), which is neither position's
 * header and can be the untouched column's.
 *
 * What it says about disclosure is bounded by what this read reaches: the names
 * it derives from the header, which are the matching name and the sent name
 * where the exchange takes that from the header. A name declared outside the
 * header -- a linkage field, an explicit metadata block -- is not read from the
 * header at all, and the name shape is what refuses it: a document declaring
 * such a name fails to parse, naming the field. A standardization `input` or
 * `output` is outside that shape, so the line names it as the one declared name
 * no refusal reaches. It names no remedy: this read serves every CLI path,
 * including an accept whose declared names are the partner's invitation and a
 * zero-setup run with no configuration at all, so no one document is the
 * operator's to edit.
 */
export function warnSanitizedColumns(positions: ReadonlyArray<number>): void {
  if (positions.length === 0) return;
  const plural = positions.length > 1;
  getLogger("input").info(
    `column${plural ? "s" : ""} ${positions.join(", ")} of your CSV input ` +
      `had ${plural ? "names that held" : "a name that held"} invisible ` +
      `control characters, a class that includes the text-direction ones. ` +
      `The characters are ` +
      `gone from every name ` +
      `this read takes from the header: the ` +
      `name${plural ? "s" : ""} matched on, and the ` +
      `name${plural ? "s" : ""} sent to your partner where the exchange ` +
      `takes ${plural ? "them" : "it"} from the header. This read does not ` +
      `change a name declared outside the header: a linkage terms name or a ` +
      `metadata column name that holds these characters is refused when the ` +
      `document is read, and a standardization input or output name is not ` +
      `held to that rule. ` +
      `Where that left two columns with the same name, the later one was ` +
      `numbered to keep the two apart. Check that ` +
      `${plural ? "those columns" : "the column"} still ` +
      `${plural ? "read" : "reads"} the way your file names ` +
      `${plural ? "them" : "it"}; if not, edit the header row and run again.`,
  );
}

/** Name an input in a refusal message: a path as given, or stdin as what it is. */
export function describeInputSource(input: string): string {
  return input === "-" ? "the CSV read from stdin" : `the CSV input ${input}`;
}
