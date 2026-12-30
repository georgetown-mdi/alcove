import { useEffect, useState } from "react";

import {
  isSpreadsheetFileError,
  isSpreadsheetNameError,
} from "@alcove/csv/spreadsheetFile";

import { managedNewFileColumns } from "@psi/managed/managedRecordTerms";
import { readManagedInputColumns } from "@psi/managed/managedInputHandle";
import { storedWorkingDirectoryUsable } from "@psi/managed/managedWorkingDirectory";
import { whenDiagnostic } from "@utils/diagnostics";

import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedInputSource } from "@psi/managed/managedInputHandle";

/** The column names of a saved exchange's input file, as far as this page has
 * read one. */
export interface InputFileColumns {
  /** The header's names, or `undefined` where no file has been read. */
  columns: ReadonlyArray<string> | undefined;
  /** Read a file the operator chose; absent where the working folder's file is
   * read, or is being read. */
  choose: ((file: File) => Promise<void>) | undefined;
  /** Whether the last chosen file could not be read. */
  chosenUnreadable: boolean;
  /** What to say of the last chosen file, where it was refused as a
   * spreadsheet or a zip file. */
  chosenRefusal: string | undefined;
  /** Whether the names are a chosen file's, and the exchange declared all of
   * them when it was chosen. */
  chosenHadNoNewColumns: boolean;
}

/** The names in `source`'s header, or `undefined` where it has none or cannot
 * be read. */
async function columnsOf(
  source: ManagedInputSource,
  delimiter: string | undefined,
): Promise<{
  columns: ReadonlyArray<string> | undefined;
  refusal: string | undefined;
}> {
  try {
    const columns = await readManagedInputColumns(source, delimiter);
    return {
      columns: columns.length > 0 ? columns : undefined,
      refusal: undefined,
    };
  } catch (error) {
    whenDiagnostic(() => console.error(error));
    return {
      columns: undefined,
      refusal:
        isSpreadsheetFileError(error) || isSpreadsheetNameError(error)
          ? (error as Error).message
          : undefined,
    };
  }
}

/**
 * The column names of the input file in `record`'s working folder, and, where
 * that folder or its file cannot be read, of a file the operator chooses. Reads
 * nothing unless `enabled`.
 *
 * The folder's file is read again each time the window gains focus, so a file
 * replaced while the page is open is the one listed. That read queries the
 * folder's grant and never asks for it, so it raises no permission dialog. Only
 * the header is read ({@link readManagedInputColumns}). The names last read for
 * an exchange stay until a newer read of its folder settles.
 */
export function useInputFileColumns(
  record: Pick<
    ManagedExchangeRecord,
    "id" | "exchangeFile" | "workingDirectoryHandle"
  >,
  enabled: boolean,
): InputFileColumns {
  const { id } = record;
  const delimiter = record.exchangeFile.csvDelimiter;
  const directory = record.workingDirectoryHandle;
  const folder =
    enabled && storedWorkingDirectoryUsable(directory) ? directory : undefined;
  const [folderRead, setFolderRead] = useState<{
    id: string;
    columns: ReadonlyArray<string> | undefined;
  }>();
  const [chosenRead, setChosenRead] = useState<{
    id: string;
    delimiter: string | undefined;
    columns: ReadonlyArray<string> | undefined;
    hadNoNewColumns: boolean;
    refusal: string | undefined;
  }>();

  useEffect(() => {
    if (folder === undefined) return;
    let latest = 0;
    function read(source: FileSystemDirectoryHandle) {
      latest += 1;
      const started = latest;
      void columnsOf(
        { kind: "folder", directory: source, attendance: "unattended" },
        delimiter,
      ).then(({ columns }) => {
        if (started === latest) setFolderRead({ id, columns });
      });
    }
    const readFolder = () => read(folder);
    readFolder();
    window.addEventListener("focus", readFolder);
    return () => {
      latest += 1;
      window.removeEventListener("focus", readFolder);
    };
  }, [id, folder, delimiter]);

  const read =
    folder !== undefined && folderRead?.id === id ? folderRead : undefined;
  const none = {
    columns: undefined,
    choose: undefined,
    chosenUnreadable: false,
    chosenRefusal: undefined,
    chosenHadNoNewColumns: false,
  };
  if (!enabled) return none;
  if (read?.columns !== undefined) return { ...none, columns: read.columns };
  const chosen =
    chosenRead?.id === id && chosenRead.delimiter === delimiter
      ? chosenRead
      : undefined;
  const reading = folder !== undefined && read === undefined;
  return {
    columns: chosen?.columns,
    choose: reading
      ? undefined
      : async (file) => {
          const { columns, refusal } = await columnsOf(
            { kind: "file", file },
            delimiter,
          );
          setChosenRead({
            id,
            delimiter,
            columns,
            refusal,
            hadNoNewColumns:
              columns !== undefined &&
              managedNewFileColumns(record.exchangeFile, columns).length === 0,
          });
        },
    chosenUnreadable: chosen !== undefined && chosen.columns === undefined,
    chosenRefusal: chosen?.refusal,
    chosenHadNoNewColumns: chosen?.hadNoNewColumns ?? false,
  };
}
