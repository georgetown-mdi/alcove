import {
  SPREADSHEET_FILE_MESSAGE,
  isSpreadsheetFileName,
} from "@alcove/csv/spreadsheetFile";

import type { FileRejection } from "@mantine/dropzone";

const REJECTED_FILE_KINDS = {
  csv: { wrongType: "not a supported file type", choose: "a CSV file" },
  json: { wrongType: "not a JSON file", choose: "a .json file" },
} as const;

/**
 * A data-file dropzone's `validator`. The MIME type that admits a CSV on Windows
 * is also an .xls file's, so the type alone lets a spreadsheet through.
 */
export function refuseSpreadsheetFile(
  file: File,
): { code: string; message: string } | null {
  return isSpreadsheetFileName(file.name)
    ? { code: "spreadsheet-file", message: SPREADSHEET_FILE_MESSAGE }
    : null;
}

/**
 * What a dropzone says when it refuses a drop, which it otherwise only marks
 * with a reject icon. The rejection codes go to `log`, never the file's name,
 * which can itself be sensitive.
 */
export function fileRejectionMessage(
  rejections: ReadonlyArray<FileRejection>,
  {
    maxMb,
    noun,
    dataFile = false,
    log,
  }: {
    /** The dropzone's `maxSize` bound, in MB. */
    maxMb: number;
    noun: keyof typeof REJECTED_FILE_KINDS;
    /** Whether the dropzone takes the party's data file, so a drop of
     * spreadsheets alone is told how to make a CSV of one. */
    dataFile?: boolean;
    log: { warn: (...args: Array<unknown>) => void };
  },
): string {
  const codes = new Set(
    rejections.flatMap((rejection) =>
      rejection.errors.map((error) => error.code),
    ),
  );
  log.warn(`rejected ${rejections.length} file(s):`, [...codes]);
  if (
    dataFile &&
    rejections.length > 0 &&
    rejections.every((rejection) => isSpreadsheetFileName(rejection.file.name))
  )
    return SPREADSHEET_FILE_MESSAGE;
  const kind = REJECTED_FILE_KINDS[noun];
  const reasons: Array<string> = [];
  if (codes.has("file-too-large"))
    reasons.push(`larger than the ${maxMb} MB maximum`);
  if (codes.has("file-invalid-type") || reasons.length === 0)
    reasons.push(kind.wrongType);
  const message = `That file is ${reasons.join(" and ")}. Choose ${kind.choose} under ${maxMb} MB.`;
  return noun === "csv" &&
    codes.has("file-too-large") &&
    !codes.has("file-invalid-type")
    ? `${message} The command-line tool takes larger files.`
    : message;
}

/**
 * A titled operator-facing alert -- a read failure, an unlinkable/unnameable
 * file, or a coverage advisory. The intake surfaces set this shape into their
 * error/warning state and render it through a shared alert slot; the helpers that
 * compose the messages ({@link unlinkableFileAlert}, {@link unnameableColumnsAlert})
 * return it. A structural `{ title, message }` with no component or role
 * coupling, so leaf helpers can depend on it without pulling in the component
 * layer.
 */
export interface AlertContent {
  title: string;
  message: string;
}
