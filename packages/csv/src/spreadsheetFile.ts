import { UsageError } from "@alcove/errors/errors";

/** What is wrong with a spreadsheet given as the data file, with no period so
 * a title can take it as it stands. */
export const SPREADSHEET_FILE_FINDING = "That file is a spreadsheet, not a CSV";

/** What to do about {@link SPREADSHEET_FILE_FINDING}. */
export const SPREADSHEET_FILE_STEP =
  "Save it as CSV from the program it came from (in Excel: File, Save As, " +
  "CSV), and check in the saved file that ID numbers and ZIP codes still " +
  "show their leading zeros.";

/** The whole refusal of a spreadsheet given as the data file. */
export const SPREADSHEET_FILE_MESSAGE = `${SPREADSHEET_FILE_FINDING}. ${SPREADSHEET_FILE_STEP}`;

const SPREADSHEET_FILE_NAME = /\.(?:xlsx|xls|xlsm|xlsb|ods|numbers)$/i;

/** Whether `name` has a spreadsheet's extension. */
export function isSpreadsheetFileName(name: string): boolean {
  return SPREADSHEET_FILE_NAME.test(name);
}

/** The first bytes of a zip (xlsx, xlsm, xlsb, ods, numbers) and of an OLE
 * compound file (xls, and a password-protected xlsx). No text file starts with
 * either. */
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

const SPREADSHEET_ERROR_NAME = "SpreadsheetFileError";

/** A read of a spreadsheet as a CSV. A {@link UsageError}, so the CLI reports
 * bad input (exit 64). */
export class SpreadsheetFileError extends UsageError {
  constructor() {
    super(SPREADSHEET_FILE_MESSAGE);
    this.name = SPREADSHEET_ERROR_NAME;
  }
}

/** Whether `error` is a {@link SpreadsheetFileError}, by its name, which is
 * what survives the post from a parse worker. */
export function isSpreadsheetFileError(error: unknown): boolean {
  return error instanceof Error && error.name === SPREADSHEET_ERROR_NAME;
}
