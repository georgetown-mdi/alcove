import Papa from "papaparse";

import type { LocalFile } from "papaparse";

import {
  CSV_DELIMITER_DETECT,
  DEFAULT_CSV_DELIMITER,
  separatorInSingleColumn,
} from "./csvDelimiter.ts";
import {
  decodedCSVTextSource,
  withoutCRMarks,
} from "./internal/csvTextSource.ts";
import type { CSVRowEnd } from "./internal/csvTextSource.ts";
import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import { stripNameControlChars } from "@alcove/untrusted-text/nameControls";

/**
 * Per-logical-line byte ceiling for the streamed CSV reads ({@link loadCSVFile}
 * and {@link loadCSVColumnSample}). PapaParse buffers a whole logical line
 * before yielding a chunk, so a no-newline file, an enormous field or a huge
 * header fails fast instead. Lines are counted by LF and CR alone, whatever
 * the delimiter. Operator-local robustness, not a partner-reachable bound
 * (docs/spec/PARSED_INPUT_BOUNDS.md#csv-read-single-line-byte-ceiling).
 */
export const CSV_LINE_BYTE_CEILING = 8 * 1024 * 1024;

/**
 * The error a {@link CSV_LINE_BYTE_CEILING} trip raises, so a caller can tell it
 * from a parse fault by `instanceof`. The message names only the ceiling, never
 * file content or a path.
 */
export class CsvLineByteCeilingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CsvLineByteCeilingError";
  }
}

/** The one message every {@link CSV_LINE_BYTE_CEILING} trip raises. */
function singleLineCeilingError(byteCeiling: number): CsvLineByteCeilingError {
  return new CsvLineByteCeilingError(
    `CSV input exceeded the ${byteCeiling}-byte single-line limit before a ` +
      "line terminator; the file may be malformed (no newline) or hold an " +
      "oversized header or field",
  );
}

/**
 * The error a row-level parse fault raises: at least one row PapaParse produced
 * differs from the file's own. A {@link UsageError}, so the CLI reports bad
 * input (exit 64). The message gives PapaParse's fault description and the row
 * number, never a cell value or a path.
 * @internal
 */
export class CsvRowParseError extends UsageError {
  constructor(message: string) {
    super(message);
    this.name = "CsvRowParseError";
  }
}

/**
 * The PapaParse error codes that are not a row-level fault, as an allowlist, so
 * a code a later PapaParse adds fails closed. `UndetectableDelimiter` is emitted
 * for a single-column CSV and an empty input, and changes no row.
 */
const BENIGN_CSV_PARSE_ERROR_CODES: ReadonlySet<string> = new Set([
  "UndetectableDelimiter",
]);

/**
 * The refusal for one row-level parse fault. `error.row` is PapaParse's 0-based
 * data-row index counted from the start of the file, so it is reported 1-based;
 * a fault with no row is named without a position. Where the header `columns`
 * read as one column with a separator in it, the separator is the fault: a
 * comma in a value then splits its row.
 */
function rowParseFaultError(
  error: Papa.ParseError,
  columns: ReadonlyArray<string>,
): CsvRowParseError {
  const separator = separatorInSingleColumn(columns);
  if (separator !== undefined)
    return new CsvRowParseError(
      `CSV parse failed: the file's fields are separated by "${separator}", ` +
        "and it was read with another delimiter. Set the CSV delimiter to " +
        `"${separator}", or to \`${CSV_DELIMITER_DETECT}\`, and try again.`,
    );
  const position =
    typeof error.row === "number" ? `data row ${error.row + 1}` : "a data row";
  return new CsvRowParseError(
    `CSV parse failed at ${position}: ${error.message} (${error.code}). The ` +
      "rows this file yields would differ from the rows it contains, so the " +
      "read refuses rather than return them; correct the input file. An " +
      "unterminated quote, or a row whose field count differs from the " +
      "header, is the usual cause.",
  );
}

/**
 * Reject if the leading line of a browser `File` exceeds `byteCeiling`: a File
 * has no `data` events for {@link guardStreamLineByteCeiling} to scan. Reads up
 * to the first LF or CR, skipped when the file is within the ceiling. A giant
 * field in a later row is bounded by the web intake cap
 * (`MAX_CSV_FILE_BYTES`). Inert for a Node stream or a string.
 *
 * @internal exported for the unit tests.
 */
export async function assertLeadingLineWithinByteCeiling(
  file: LocalFile,
  byteCeiling: number,
): Promise<void> {
  const source = file as Partial<{
    size: number;
    slice: (
      start: number,
      end: number,
    ) => {
      arrayBuffer: () => Promise<ArrayBuffer>;
    };
  }>;
  if (typeof source.size !== "number" || typeof source.slice !== "function")
    return;
  if (source.size <= byteCeiling) return;

  // Read a first window, then at most one more read to the ceiling.
  const limit = byteCeiling + 1;
  const window = 256 * 1024;
  // Ignores RFC 4180 quoting: a quoted newline counts as a terminator, so a
  // valid file is never rejected, and a quoted field full of newlines is left
  // to MAX_CSV_FILE_BYTES. 0x0a/0x0d never occur inside a UTF-8 sequence.
  const hasTerminator = (bytes: Uint8Array): boolean =>
    bytes.indexOf(0x0a) !== -1 || bytes.indexOf(0x0d) !== -1;
  const head = new Uint8Array(
    await source.slice(0, Math.min(window, limit)).arrayBuffer(),
  );
  if (hasTerminator(head)) return;
  if (limit > window) {
    const tail = new Uint8Array(
      await source.slice(window, limit).arrayBuffer(),
    );
    if (hasTerminator(tail)) return;
  }
  throw singleLineCeilingError(byteCeiling);
}

/**
 * The Node-stream members the ceiling guard and cleanup use, duck-typed so this package
 * imports no `node:stream` into the web bundle.
 */
type StreamSource = {
  on?: (event: "data", listener: (chunk: Uint8Array | string) => void) => void;
  removeListener?: (
    event: "data",
    listener: (chunk: Uint8Array | string) => void,
  ) => void;
  destroy?: (error?: Error) => void;
};

/**
 * Bound a single logical line on a Node stream: count bytes since the last LF
 * or CR across `data` events, and destroy the source with
 * {@link singleLineCeilingError} past `byteCeiling`, which PapaParse reports
 * through its `error` callback. Returns a detach function. Inert for a source
 * without `on`.
 *
 * Ignores RFC 4180 quoting, so a valid file is never rejected; a quoted field
 * holding embedded newlines is not bounded here
 * (docs/spec/PARSED_INPUT_BOUNDS.md#csv-read-single-line-byte-ceiling).
 *
 * @internal exported for the unit tests.
 */
export function guardStreamLineByteCeiling(
  source: StreamSource,
  byteCeiling: number,
): () => void {
  if (typeof source.on !== "function") return () => undefined;
  let run = 0;
  let tripped = false;
  const onData = (chunk: Uint8Array | string): void => {
    if (tripped) return;
    const buf =
      typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk;
    // Check the run at each terminator and at the unterminated tail, so an
    // overflow before a later terminator in the same chunk still trips.
    let from = 0;
    let lf = -2;
    let cr = -2;
    while (from < buf.length) {
      if (lf !== -1 && lf < from) lf = buf.indexOf(0x0a, from);
      if (cr !== -1 && cr < from) cr = buf.indexOf(0x0d, from);
      const term = lf === -1 ? cr : cr === -1 ? lf : Math.min(lf, cr);
      if (term === -1) {
        run += buf.length - from;
        break;
      }
      run += term - from;
      if (run > byteCeiling) break;
      run = 0;
      from = term + 1;
    }
    if (run > byteCeiling) {
      tripped = true;
      source.destroy?.(singleLineCeilingError(byteCeiling));
    }
  };
  source.on("data", onData);
  return () => source.removeListener?.("data", onData);
}

/** A CSV source opened for one PapaParse read. */
interface OpenCSV {
  input: LocalFile;
  rowEnd: CSVRowEnd;
  delimiter: string;
  /** Whether the text read so far holds marks {@link withoutCRMarks} removes. */
  hasCRMarks: () => boolean;
  /** Detaches the ceiling guard, stops the decoded read, and destroys a Node
   * source, which PapaParse's teardown does not close. */
  release: () => void;
}

/**
 * Open `file` for one PapaParse read: attach the line-ceiling guard and decode
 * its bytes as UTF-8 ({@link decodedCSVTextSource}). One of `onOpen` and
 * `onError` is called, `onOpen` once the file's row end and delimiter are known.
 * The source is listened to before this returns.
 */
function openCSVSource(
  file: LocalFile,
  byteCeiling: number,
  delimiter: string | undefined,
  onOpen: (csv: OpenCSV) => void,
  onError: (error: unknown) => void,
): void {
  const source = file as StreamSource;
  const text = decodedCSVTextSource(
    file,
    delimiter === CSV_DELIMITER_DETECT
      ? DETECTED_CSV_DELIMITERS.join("")
      : (delimiter ?? DEFAULT_CSV_DELIMITER),
  );
  const detachGuard = guardStreamLineByteCeiling(source, byteCeiling);
  const release = (): void => {
    detachGuard();
    text.release();
    source.destroy?.();
  };
  const onEarlyError = (error: unknown): void => {
    release();
    onError(error);
  };
  text.on("error", onEarlyError);
  text.open((rowEnd, leading) => {
    text.removeListener("error", onEarlyError);
    onOpen({
      // PapaParse picks its stream reader by the source's shape, not its type.
      input: text as unknown as LocalFile,
      rowEnd,
      delimiter: papaParseDelimiter(delimiter, rowEnd, leading),
      hasCRMarks: () => text.hasCRMarks,
      release,
    });
  });
}

/**
 * A parsed CSV row keyed by column name. A present column is a `string` and a
 * missing one `undefined`: a short row omits its trailing columns.
 */
export type CSVRow = Record<string, string | undefined>;

/**
 * PapaParse's {@link Papa.ParseMeta} plus the 1-based positions of the header
 * columns whose name lost a control character ({@link sanitizingHeaderTransform}).
 * Kept on `meta` so it travels wherever the header does, the web parse worker
 * included.
 */
export interface CSVParseMeta extends Papa.ParseMeta {
  sanitizedColumnPositions: Array<number>;
}

/**
 * Read one column from a {@link CSVRow} by name, or `undefined` when the row
 * omits it. An own-property check, so a column named after an
 * `Object.prototype` member (`toString`, `constructor`, ...) never reads the
 * inherited function. Every by-name row read goes through here.
 */
export function readRowColumn(row: CSVRow, column: string): string | undefined {
  return Object.hasOwn(row, column) ? row[column] : undefined;
}

/** The delimiters {@link CSV_DELIMITER_DETECT} chooses from, PapaParse's own. */
const DETECTED_CSV_DELIMITERS = [
  ",",
  "\t",
  "|",
  ";",
  Papa.RECORD_SEP,
  Papa.UNIT_SEP,
];

/**
 * Set one column of a {@link CSVRow} by name, as an own property whatever the
 * name is: a plain assignment to `__proto__` keeps no value. Every by-name row
 * write goes through here.
 */
export function setRowColumn(row: CSVRow, column: string, cell: string): void {
  if (column === "__proto__")
    Object.defineProperty(row, column, {
      value: cell,
      configurable: true,
      enumerable: true,
      writable: true,
    });
  else row[column] = cell;
}

/**
 * The `delimiter` handed to PapaParse: {@link DEFAULT_CSV_DELIMITER} when none
 * was chosen, and for {@link CSV_DELIMITER_DETECT} the one PapaParse finds in
 * `leading`, the start of the file. A named character is used alone, so a read
 * never disagrees with the write.
 */
function papaParseDelimiter(
  delimiter: string | undefined,
  rowEnd: CSVRowEnd,
  leading: string,
): string {
  if (delimiter !== CSV_DELIMITER_DETECT)
    return delimiter ?? DEFAULT_CSV_DELIMITER;
  // A blank CRLF line is one PapaParse skips only once it holds no CR.
  return Papa.parse(leading.replaceAll("\r\n", "\n"), {
    delimiter: "",
    delimitersToGuess: DETECTED_CSV_DELIMITERS,
    newline: rowEnd,
    preview: 1,
    skipEmptyLines: true,
  }).meta.delimiter;
}

/**
 * The header transform every read applies: each name goes through
 * {@link stripNameControlChars}, and the 1-based position of a changed name is
 * appended to `strippedPositions`. At the parse boundary, so rows are keyed by
 * the cleaned name and every reader sends the partner the same string
 * (docs/spec/PARSED_INPUT_BOUNDS.md#csv-header-sanitation-at-ingestion). A name
 * stripped to empty or onto another name meets the existing refusals.
 */
function sanitizingHeaderTransform(
  strippedPositions: Array<number>,
): (header: string, index: number) => string {
  return (header, index) => {
    const stripped = stripNameControlChars(header);
    if (stripped !== header) strippedPositions.push(index + 1);
    return stripped;
  };
}

/**
 * The names the first row that is not blank gives the columns. PapaParse applies
 * {@link sanitizingHeaderTransform} and numbers a repeated name, on a header in
 * the file's first row; a header below a blank line is taken as it is.
 */
function columnNames(
  header: Array<string>,
  isFirstRow: boolean,
  strippedPositions: Array<number>,
): Array<string> {
  if (!isFirstRow) return header;
  const { meta } = Papa.parse(Papa.unparse([header], { quotes: true }), {
    header: true,
    delimiter: DEFAULT_CSV_DELIMITER,
    newline: "\n",
    transformHeader: sanitizingHeaderTransform(strippedPositions),
  });
  return meta.fields ?? [];
}

/** Reject a header with a cell that is not text: the parse malfunctioned. */
function assertHeaderIsText(header: ReadonlyArray<unknown>): void {
  if (header.some((name) => typeof name !== "string"))
    throw new InternalConsistencyError(
      "CSV header parsed to a non-string column; the file could not be " +
        "read correctly",
    );
}

/** One chunk of a CSV read. */
interface CSVChunk {
  rows: Array<CSVRow>;
  /** The header's columns, empty until the header is read. */
  columns: Array<string>;
  /** The first row-level fault of the chunk. */
  fault: Papa.ParseError | undefined;
  /** End the read after this chunk. */
  stop: () => void;
}

/** Turns the cells PapaParse reads into rows keyed by column name. */
class CSVRowReader {
  columns: Array<string> = [];
  readonly sanitizedColumnPositions: Array<number> = [];
  private readonly csv: OpenCSV;
  private rowsRead = 0;
  private dataRows = 0;

  constructor(csv: OpenCSV) {
    this.csv = csv;
  }

  read(parsed: ReadonlyArray<Array<string>>): Pick<CSVChunk, "rows" | "fault"> {
    const rows: Array<CSVRow> = [];
    let fault: Papa.ParseError | undefined;
    for (const cells of parsed) {
      const isFirstRow = this.rowsRead++ === 0;
      if (this.columns.length === 0) assertHeaderIsText(cells);
      this.restoreCells(cells);
      if (cells.length === 1 && cells[0] === "") continue;
      if (this.columns.length === 0) {
        this.columns = columnNames(
          cells,
          isFirstRow,
          this.sanitizedColumnPositions,
        );
        continue;
      }
      if (cells.length !== this.columns.length)
        fault ??= fieldCountFault(
          this.columns.length,
          cells.length,
          this.dataRows,
        );
      this.dataRows += 1;
      const row: CSVRow = {};
      const held = Math.min(cells.length, this.columns.length);
      for (let at = 0; at < held; at++)
        setRowColumn(row, this.columns[at], cells[at]);
      rows.push(row);
    }
    return { rows, fault };
  }

  /** Give `cells` the text the file holds: PapaParse reads a CRLF file by LF,
   * which leaves a CR at the end of each row. */
  private restoreCells(cells: Array<string>): void {
    const last = cells.length - 1;
    if (this.csv.rowEnd === "\n" && cells[last].endsWith("\r"))
      cells[last] = cells[last].slice(0, -1);
    if (!this.csv.hasCRMarks()) return;
    for (let at = 0; at <= last; at++) cells[at] = withoutCRMarks(cells[at]);
  }
}

/** PapaParse's own fault for a row whose cells the header does not match,
 * which it raises only where it keys the rows itself. */
function fieldCountFault(
  expected: number,
  parsed: number,
  row: number,
): Papa.ParseError {
  const many = parsed > expected;
  return {
    type: "FieldMismatch",
    code: many ? "TooManyFields" : "TooFewFields",
    message:
      `Too ${many ? "many" : "few"} fields: expected ${expected} fields ` +
      `but parsed ${parsed}`,
    row,
  };
}

/**
 * Drive a PapaParse read of `csv`, handing each chunk's rows to `onChunk`, and
 * release it. The one runner behind every read here, so they parse identically.
 * What `onChunk` throws ends the read and rejects it.
 *
 * Inline, never `worker: true`: PapaParse's own worker broke the header parse
 * in the production web bundle once, and no test drives it in that bundle.
 * {@link assertHeaderIsText} is the safety check.
 *
 * {@link CSVRowReader} keys the rows, not PapaParse, which would take a blank
 * line that ends in CRLF for a row, or for the header, and which keeps a list
 * of its own under the name `__parsed_extra`.
 *
 * Rows are read in the `chunk` callback: `complete` sees only the final chunk
 * or nothing. Of `meta`, only `fields` and `sanitizedColumnPositions` are
 * whole-file; the rest is the final chunk's.
 */
function parseOpenCSV(
  csv: OpenCSV,
  onChunk: (chunk: CSVChunk) => void,
): Promise<CSVParseMeta> {
  return new Promise((resolve, reject) => {
    let meta: Papa.ParseMeta | undefined;
    let failed = false;
    const reader = new CSVRowReader(csv);

    Papa.parse<Array<string>>(csv.input, {
      worker: false,
      delimiter: csv.delimiter,
      newline: csv.rowEnd,
      chunk: (results, parser) => {
        meta = results.meta;
        try {
          const { rows, fault } = reader.read(results.data);
          onChunk({
            rows,
            columns: reader.columns,
            fault:
              results.errors.find(
                (error) => !BENIGN_CSV_PARSE_ERROR_CODES.has(error.code),
              ) ?? fault,
            stop: () => parser.abort(),
          });
        } catch (error) {
          failed = true;
          parser.abort();
          csv.release();
          reject(error as Error);
        }
      },
      complete: () => {
        csv.release();
        // The abort above already settled the promise.
        if (failed) return;
        // PapaParse yields at least one chunk for any input, even an empty file.
        if (meta === undefined) {
          reject(
            new InternalConsistencyError(
              "CSV parse completed without producing a chunk",
            ),
          );
          return;
        }
        resolve(
          Object.assign(meta, {
            fields: reader.columns,
            sanitizedColumnPositions: reader.sanitizedColumnPositions,
          }),
        );
      },
      error: (error) => {
        // A ceiling trip arrives here as a read error.
        csv.release();
        reject(error);
      },
    });
  });
}

/** Open `file` and drive {@link parseOpenCSV} over it. */
function parseCSVSource(
  file: LocalFile,
  byteCeiling: number,
  delimiter: string | undefined,
  onChunk: (chunk: CSVChunk) => void,
): Promise<CSVParseMeta> {
  return new Promise((resolve, reject) => {
    openCSVSource(
      file,
      byteCeiling,
      delimiter,
      (csv) => void parseOpenCSV(csv, onChunk).then(resolve, reject),
      reject,
    );
  });
}

/**
 * Hand a chunk's rows to `consumeChunk`, or refuse the whole read on its first
 * row-level fault: PapaParse parses on past a fault with values dropped or
 * shifted.
 */
function refusingFaults(
  consumeChunk: (rows: Array<CSVRow>, columns: Array<string>) => void,
): (chunk: CSVChunk) => void {
  return ({ rows, columns, fault }) => {
    if (fault !== undefined) throw rowParseFaultError(fault, columns);
    consumeChunk(rows, columns);
  };
}

/**
 * Maximum size, in bytes, of a file the console intake dropzones accept -- 200 MiB.
 *
 * This is a browser-memory bound, not a parser bound: {@link loadCSVFile}
 * accumulates across PapaParse chunks, so the cap is set against what a browser
 * tab can read, parse, and hold for the exchange. The dominant cost is the parsed
 * row array, retained for the whole exchange: measured through this path in
 * headless Chromium, a 200 MiB file peaks at 2.0 to 3.3 GB resident in the
 * renderer depending on row shape, the many-short-cells shape costing most. What
 * sets the value is the 256 MiB WebRTC frame envelope: the narrowest measured row
 * shape reaches it near 245 MiB. Every bound derived from this one moves with it
 * -- the WebRTC per-string cap, the parked-result bound, the job-intent input
 * length and the job body cap. The measurements, the row shapes they bracket,
 * that chain, and why this intake budget is distinct from the comparison-step
 * memory: `docs/spec/LINKAGE_MEMORY.md`.
 *
 * No-silent-truncation is the invariant that matters here, and it is
 * pinned directly by a multi-chunk correctness test
 * (`apps/web/test/browser/loadCSVFile.test.ts`), not by holding the cap below the chunk
 * size. Each intake dropzone passes this constant through as `maxSize` rather
 * than a stale literal.
 */
export const MAX_CSV_FILE_BYTES = 200 * 1024 ** 2;

/**
 * Parse a CSV file to its complete row set, accumulated across every chunk.
 * Rejects on a read error, a ceiling trip, or a row-level fault
 * ({@link CsvRowParseError}), so the resolved `errors` are empty.
 * The streaming counterpart that retains nothing is {@link streamCSVRows}.
 *
 * `delimiter` defaults to a comma; {@link CSV_DELIMITER_DETECT} detects one.
 * Of `meta`, only `fields` and `sanitizedColumnPositions` are whole-file.
 */
export async function loadCSVFile(
  file: LocalFile,
  byteCeiling: number = CSV_LINE_BYTE_CEILING,
  delimiter?: string,
): Promise<
  Omit<Papa.ParseResult<CSVRow>, "meta"> & {
    meta: CSVParseMeta;
  }
> {
  await assertLeadingLineWithinByteCeiling(file, byteCeiling);
  const data: Array<CSVRow> = [];
  const meta = await parseCSVSource(
    file,
    byteCeiling,
    delimiter,
    refusingFaults((rows) => {
      // A loop, not a spread-push, which can overflow the stack on a large
      // chunk.
      for (const row of rows) data.push(row);
    }),
  );
  return { data, errors: [], meta };
}

/**
 * Stream a CSV file to `consumeChunk`, retaining nothing, so peak memory is one
 * chunk; for server passes over CLI-scale inputs. `consumeChunk` also receives
 * the header columns. Parses and rejects exactly as {@link loadCSVFile}. The
 * faulting chunk never reaches `consumeChunk`, but earlier chunks have, so a
 * consumer with side effects discards its state on a rejection.
 */
export async function streamCSVRows(
  file: LocalFile,
  consumeChunk: (rows: Array<CSVRow>, columns: Array<string>) => void,
  byteCeiling: number = CSV_LINE_BYTE_CEILING,
  delimiter?: string,
): Promise<{
  columns: Array<string>;
  sanitizedColumnPositions: Array<number>;
}> {
  await assertLeadingLineWithinByteCeiling(file, byteCeiling);
  const meta = await parseCSVSource(
    file,
    byteCeiling,
    delimiter,
    refusingFaults(consumeChunk),
  );
  return {
    columns: meta.fields ?? [],
    sanitizedColumnPositions: meta.sanitizedColumnPositions,
  };
}

/** The first rows of a CSV: the header's columns, and each row's cells in
 * column order, `""` where the row holds none. */
export interface CSVFirstRows {
  columns: Array<string>;
  rows: Array<Array<string>>;
}

/** The first `rowLimit` of `rows` as {@link CSVFirstRows}. */
export function firstRowsOf(
  columns: ReadonlyArray<string>,
  rows: ReadonlyArray<CSVRow>,
  rowLimit: number,
): CSVFirstRows {
  return {
    columns: [...columns],
    rows: rows
      .slice(0, rowLimit)
      .map((row) => columns.map((column) => readRowColumn(row, column) ?? "")),
  };
}

/**
 * The text of a CSV up to the end of its `rowCount`th row, the header counted
 * and blank lines not, or all of it where it has fewer rows, opened to be read
 * as the file is. The source is read no further.
 */
async function readCSVHead(
  file: LocalFile,
  rowCount: number,
  delimiter: string | undefined,
  byteCeiling: number,
): Promise<OpenCSV> {
  await assertLeadingLineWithinByteCeiling(file, byteCeiling);
  return new Promise((resolve, reject) => {
    const read = (csv: OpenCSV): void => {
      const chunks: Array<string> = [];
      let rows = 0;
      let headEnd: number | undefined;
      // Registered before PapaParse's listener, so a row's text is held by the
      // time the row is stepped.
      (csv.input as StreamSource).on?.("data", (chunk) =>
        chunks.push(chunk as string),
      );

      Papa.parse<Array<string>>(csv.input, {
        worker: false,
        skipEmptyLines: true,
        delimiter: csv.delimiter,
        newline: csv.rowEnd,
        step: ({ data, meta }, parser) => {
          // A blank line that ends in CRLF.
          if (csv.rowEnd === "\n" && data.length === 1 && data[0] === "\r")
            return;
          rows += 1;
          if (rows < rowCount) return;
          headEnd = meta.cursor;
          parser.abort();
        },
        complete: () => {
          csv.release();
          resolve({
            ...csv,
            input: chunks.join("").slice(0, headEnd) as unknown as LocalFile,
          });
        },
        error: (error) => {
          csv.release();
          reject(error);
        },
      });
    };
    openCSVSource(file, byteCeiling, delimiter, read, reject);
  });
}

/**
 * Read a CSV's header and its first `rowLimit` rows, stopping the read once it
 * holds them. They are the columns and rows {@link loadCSVFile} gives. A
 * row-level fault after them is not reported; one within them rejects.
 */
export async function loadCSVFirstRows(
  file: LocalFile,
  rowLimit: number,
  delimiter?: string,
  byteCeiling: number = CSV_LINE_BYTE_CEILING,
): Promise<CSVFirstRows> {
  // The text is cut after the last row wanted and parsed on its own:
  // PapaParse's `preview` counts blank lines, and a chunk's faults cover rows
  // past the limit.
  const head = await readCSVHead(file, rowLimit + 1, delimiter, byteCeiling);
  const data: Array<CSVRow> = [];
  const { fields } = await parseOpenCSV(
    head,
    refusingFaults((rows) => {
      for (const row of rows) data.push(row);
    }),
  );
  return firstRowsOf(fields ?? [], data, rowLimit);
}

/**
 * Read a CSV's header plus a bounded sample of one column's non-empty values,
 * stopping as soon as `sampleLimit` values are collected or `selectColumn`
 * (called once the full header lands) returns `undefined`. Resolving the column
 * in the same pass lets it read a non-rewindable stdin. Bounded by
 * `sampleLimit` and the single-line `byteCeiling`.
 *
 * With `sampleLimit` set to {@link inferDateFormat}'s scan cap, the sample is the
 * exact prefix a full-column scan sees (inferDateInputFormat.test.ts). Rejects
 * a byte-ceiling breach and a read error as {@link loadCSVFile} does, but does
 * not refuse a row-level parse fault.
 */
export function loadCSVColumnSample(
  file: LocalFile,
  selectColumn: (columns: Array<string>) => string | undefined,
  sampleLimit: number,
  byteCeiling: number = CSV_LINE_BYTE_CEILING,
  delimiter?: string,
): Promise<CSVColumnSample> {
  const read = (): Promise<CSVColumnSample> =>
    readCSVColumnSample(
      file,
      selectColumn,
      sampleLimit,
      byteCeiling,
      delimiter,
    );
  // A Node stream is opened synchronously so the parse's listeners attach
  // before the stream can emit an error; a File's leading line is bounded first.
  if (typeof (file as StreamSource).on === "function") return read();
  return assertLeadingLineWithinByteCeiling(file, byteCeiling).then(read);
}

type CSVColumnSample = {
  columns: Array<string>;
  sanitizedColumnPositions: Array<number>;
  sampledColumn: string | undefined;
  sample: Array<string>;
};

async function readCSVColumnSample(
  file: LocalFile,
  selectColumn: (columns: Array<string>) => string | undefined,
  sampleLimit: number,
  byteCeiling: number,
  delimiter: string | undefined,
): Promise<CSVColumnSample> {
  let target: string | undefined;
  const sample: Array<string> = [];
  const meta = await parseCSVSource(
    file,
    byteCeiling,
    delimiter,
    ({ rows, columns, stop }) => {
      if (target === undefined) {
        // Wait for a non-empty header: a long one spans several chunks.
        if (columns.length === 0) return;
        target = selectColumn(columns);
        if (target === undefined) {
          // Nothing to sample.
          stop();
          return;
        }
      }
      for (const row of rows) {
        const value = readRowColumn(row, target);
        if (value === undefined || value.trim() === "") continue;
        sample.push(value);
        if (sample.length >= sampleLimit) {
          stop();
          return;
        }
      }
    },
  );
  return {
    columns: meta.fields ?? [],
    sanitizedColumnPositions: meta.sanitizedColumnPositions,
    sampledColumn: target,
    sample,
  };
}
