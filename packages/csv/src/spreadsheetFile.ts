import { UsageError } from "@alcove/errors/errors";

/** What is wrong with a spreadsheet given as the data file, with no period so
 * a title can take it as it stands. */
export const SPREADSHEET_FILE_FINDING = "That file is a spreadsheet, not a CSV";

/** {@link SPREADSHEET_FILE_FINDING} where the bytes are a zip's and no name
 * says it is a spreadsheet. */
export const SPREADSHEET_OR_ZIP_FILE_FINDING =
  "That file is a spreadsheet or a zip file, not a CSV";

/** What to do about either finding. */
export const SPREADSHEET_FILE_STEP =
  "Save it as CSV from the program it came from (in Excel: File, Save As, " +
  "CSV). Then open the saved file in a text editor and check that ID numbers " +
  "and ZIP codes still have their leading zeros.";

/** The whole refusal of a spreadsheet given as the data file. */
export const SPREADSHEET_FILE_MESSAGE = `${SPREADSHEET_FILE_FINDING}. ${SPREADSHEET_FILE_STEP}`;

/** The whole refusal under {@link SPREADSHEET_OR_ZIP_FILE_FINDING}. */
export const SPREADSHEET_OR_ZIP_FILE_MESSAGE = `${SPREADSHEET_OR_ZIP_FILE_FINDING}. ${SPREADSHEET_FILE_STEP}`;

const SPREADSHEET_FILE_NAME = /\.(?:xlsx|xls|xlsm|xlsb|ods|numbers)$/i;

/** Whether `name` has a spreadsheet's extension. */
export function isSpreadsheetFileName(name: string): boolean {
  return SPREADSHEET_FILE_NAME.test(name);
}

/** The first bytes of a zip (xlsx, xlsm, xlsb, ods, numbers, and any other
 * zip) and of an OLE compound file (xls, and a password-protected xlsx). No
 * text file starts with either. */
const ZIP_SIGNATURE: ReadonlyArray<number> = [0x50, 0x4b, 0x03, 0x04];
const OLE_SIGNATURE: ReadonlyArray<number> = [
  0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1,
];

/** The bytes {@link spreadsheetSignature} needs to decide. */
export const SPREADSHEET_SIGNATURE_BYTES = Math.max(
  ZIP_SIGNATURE.length,
  OLE_SIGNATURE.length,
);

/** Which signature a file that starts with `head` has, if either. */
export function spreadsheetSignature(
  head: ReadonlyArray<number>,
): "zip" | "ole" | undefined {
  const starts = (signature: ReadonlyArray<number>): boolean =>
    signature.every((byte, index) => head[index] === byte);
  if (starts(ZIP_SIGNATURE)) return "zip";
  return starts(OLE_SIGNATURE) ? "ole" : undefined;
}

const SPREADSHEET_ERROR_NAME = "SpreadsheetFileError";

/** A read of a spreadsheet, or a zip file, as a CSV. A {@link UsageError}, so
 * the CLI reports bad input (exit 64). */
export class SpreadsheetFileError extends UsageError {
  constructor({ orZip = false }: { orZip?: boolean } = {}) {
    super(orZip ? SPREADSHEET_OR_ZIP_FILE_MESSAGE : SPREADSHEET_FILE_MESSAGE);
    this.name = SPREADSHEET_ERROR_NAME;
  }
}

/** Whether `error` is a {@link SpreadsheetFileError}, by its name, which is
 * what survives the post from a parse worker. */
export function isSpreadsheetFileError(error: unknown): boolean {
  return error instanceof Error && error.name === SPREADSHEET_ERROR_NAME;
}

/** Whether `error` is a {@link SpreadsheetFileError} that could not tell a
 * spreadsheet from a zip file, by its message, which survives that post too. */
export function isSpreadsheetOrZipFileError(error: unknown): boolean {
  return (
    isSpreadsheetFileError(error) &&
    (error as Error).message === SPREADSHEET_OR_ZIP_FILE_MESSAGE
  );
}
