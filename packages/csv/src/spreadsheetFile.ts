import { UsageError } from "@alcove/errors/errors";

const SAVE_AS_CSV =
  "save it as CSV from the program it came from (in Excel: File, Save As, CSV)";

const CHECK_LEADING_ZEROS =
  "open the saved file in a text editor and check that ID numbers and ZIP " +
  "codes still have their leading zeros.";

/** What is wrong with a data file refused by a spreadsheet's name, with no
 * period so a title can take it as it stands. */
export const SPREADSHEET_FILE_FINDING = "That file is a spreadsheet, not a CSV";

/** What to do about {@link SPREADSHEET_FILE_FINDING}. */
export const SPREADSHEET_FILE_STEP = `S${SAVE_AS_CSV.slice(1)}. Then ${CHECK_LEADING_ZEROS}`;

/** The refusal of a data file by a spreadsheet's name. */
export const SPREADSHEET_FILE_MESSAGE = `${SPREADSHEET_FILE_FINDING}. ${SPREADSHEET_FILE_STEP}`;

/** What is wrong with a data file refused by its first bytes, which a zip file
 * and some spreadsheets share, with no period. */
export const SPREADSHEET_OR_ZIP_FILE_FINDING =
  "That file is a spreadsheet or a zip file, not a CSV";

/** What to do about {@link SPREADSHEET_OR_ZIP_FILE_FINDING}. */
export const SPREADSHEET_OR_ZIP_FILE_STEP =
  "If it is a zip file, extract the CSV from it. If it is a spreadsheet, " +
  `${SAVE_AS_CSV}, then ${CHECK_LEADING_ZEROS}`;

/** The refusal of a data file by its first bytes. */
export const SPREADSHEET_OR_ZIP_FILE_MESSAGE = `${SPREADSHEET_OR_ZIP_FILE_FINDING}. ${SPREADSHEET_OR_ZIP_FILE_STEP}`;

const SPREADSHEET_FILE_NAME = /\.(?:xlsx|xls|xlsm|xlsb|ods|numbers)$/i;

/** Whether `name` has a spreadsheet's extension. */
export function isSpreadsheetFileName(name: string): boolean {
  return SPREADSHEET_FILE_NAME.test(name);
}

/** The first bytes of a zip (xlsx, xlsm, xlsb, ods, numbers, and any other
 * zip) and of an OLE compound file (xls, and a password-protected xlsx). No
 * text file starts with either. */
const SPREADSHEET_SIGNATURES: ReadonlyArray<ReadonlyArray<number>> = [
  [0x50, 0x4b, 0x03, 0x04],
  [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
];

/** The bytes {@link hasSpreadsheetSignature} needs to decide. */
export const SPREADSHEET_SIGNATURE_BYTES = Math.max(
  ...SPREADSHEET_SIGNATURES.map((signature) => signature.length),
);

/** Whether a file that starts with `head` starts as a spreadsheet does. */
export function hasSpreadsheetSignature(head: ReadonlyArray<number>): boolean {
  return SPREADSHEET_SIGNATURES.some((signature) =>
    signature.every((byte, index) => head[index] === byte),
  );
}

const BYTES_ERROR_NAME = "SpreadsheetFileError";
const NAME_ERROR_NAME = "SpreadsheetNameError";

/** A CSV read of a source whose first bytes are a spreadsheet's or a zip
 * file's. A {@link UsageError}, so the CLI reports bad input (exit 64). */
export class SpreadsheetFileError extends UsageError {
  constructor() {
    super(SPREADSHEET_OR_ZIP_FILE_MESSAGE);
    this.name = BYTES_ERROR_NAME;
  }
}

/** A CSV read of a browser `File` with a spreadsheet's name. */
export class SpreadsheetNameError extends UsageError {
  constructor() {
    super(SPREADSHEET_FILE_MESSAGE);
    this.name = NAME_ERROR_NAME;
  }
}

/** Whether `error` is a {@link SpreadsheetFileError}, by its name, which is
 * what survives the post from a parse worker. */
export function isSpreadsheetFileError(error: unknown): boolean {
  return error instanceof Error && error.name === BYTES_ERROR_NAME;
}

/** Whether `error` is a {@link SpreadsheetNameError}, by its name. */
export function isSpreadsheetNameError(error: unknown): boolean {
  return error instanceof Error && error.name === NAME_ERROR_NAME;
}
