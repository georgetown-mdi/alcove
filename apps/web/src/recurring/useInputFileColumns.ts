import { useEffect, useState } from "react";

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
}

/** The names in `source`'s header, or `undefined` where it has none or cannot
 * be read. */
async function columnsOf(
  source: ManagedInputSource,
  delimiter: string | undefined,
): Promise<ReadonlyArray<string> | undefined> {
  try {
    const columns = await readManagedInputColumns(source, delimiter);
    return columns.length > 0 ? columns : undefined;
  } catch (error) {
    whenDiagnostic(() => console.error(error));
    return undefined;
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
 * the header is read ({@link readManagedInputColumns}).
 */
export function useInputFileColumns(
  record: Pick<
    ManagedExchangeRecord,
    "exchangeFile" | "workingDirectoryHandle"
  >,
  enabled: boolean,
): InputFileColumns {
  const delimiter = record.exchangeFile.csvDelimiter;
  const directory = record.workingDirectoryHandle;
  const folder =
    enabled && storedWorkingDirectoryUsable(directory) ? directory : undefined;
  const [folderRead, setFolderRead] = useState<{
    folder: FileSystemDirectoryHandle;
    delimiter: string | undefined;
    columns: ReadonlyArray<string> | undefined;
  }>();
  const [chosenRead, setChosenRead] = useState<{
    delimiter: string | undefined;
    columns: ReadonlyArray<string> | undefined;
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
      ).then((columns) => {
        if (started === latest)
          setFolderRead({ folder: source, delimiter, columns });
      });
    }
    const readFolder = () => read(folder);
    readFolder();
    window.addEventListener("focus", readFolder);
    return () => {
      latest += 1;
      window.removeEventListener("focus", readFolder);
    };
  }, [folder, delimiter]);

  const settled =
    folder !== undefined &&
    folderRead?.folder === folder &&
    folderRead.delimiter === delimiter
      ? folderRead
      : undefined;
  if (!enabled || (folder !== undefined && settled === undefined))
    return { columns: undefined, choose: undefined, chosenUnreadable: false };
  if (settled?.columns !== undefined)
    return {
      columns: settled.columns,
      choose: undefined,
      chosenUnreadable: false,
    };
  const chosen = chosenRead?.delimiter === delimiter ? chosenRead : undefined;
  return {
    columns: chosen?.columns,
    choose: async (file) => {
      const columns = await columnsOf({ kind: "file", file }, delimiter);
      setChosenRead({ delimiter, columns });
    },
    chosenUnreadable: chosen !== undefined && chosen.columns === undefined,
  };
}
