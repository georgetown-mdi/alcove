import {
  SPREADSHEET_FILE_MESSAGE,
  isSpreadsheetFileName,
} from "@alcove/csv/spreadsheetFile";

import type { FileRejection } from "@mantine/dropzone";

/** The types, each with its file names' endings, that every control taking a
 * person's data file accepts. A browser on Windows with Excel reports a CSV as
 * Excel's own type. */
export const DATA_FILE_TYPES = {
  "text/csv": [".csv"],
  "text/plain": [".txt"],
  "application/vnd.ms-excel": [],
};

/** {@link DATA_FILE_TYPES} as a file input's `accept` attribute. */
export const DATA_FILE_ACCEPT = Object.entries(DATA_FILE_TYPES)
  .flat(2)
  .join(",");

const REJECTED_FILE_KINDS = {
  csv: { wrongType: "not a supported file type", choose: "a CSV file" },
  json: { wrongType: "not a JSON file", choose: "a .json file" },
} as const;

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
    /** Whether the dropzone takes the party's data file, so a drop refused
     * for its type, of spreadsheet names alone, is told how to make a CSV. */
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
    rejections.every(
      (rejection) =>
        rejection.errors.some((error) => error.code === "file-invalid-type") &&
        isSpreadsheetFileName(rejection.file.name),
    )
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
