import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { isSpreadsheetFileError } from "@alcove/csv/spreadsheetFile";

import { decideManagedTermsChange } from "@psi/managed/managedTermsDecision";
import { emptyColumnPositions } from "@psi/columnNames";
import { readManagedInputHeader } from "@psi/managed/managedInputHandle";
import { storedWorkingDirectoryUsable } from "@psi/managed/managedWorkingDirectory";
import { whenDiagnostic } from "@utils/diagnostics";

import {
  NEW_COLUMNS_FILE_UNREADABLE_TEXT,
  unnamedInputColumnText,
} from "./managedTermsUpdateModel";

import type {
  ManagedInputHeader,
  ManagedTermsColumnPick,
} from "@psi/managed/managedTermsColumns";
import type {
  ManagedTermsApplyWrite,
  ManagedTermsDecision,
} from "@psi/managed/managedTermsDecision";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedInputSource } from "@psi/managed/managedInputHandle";

/** A read of the input file: the source it was read through, and what it held,
 * or what to say of a file that could not be read. */
interface InputRead {
  source: ManagedInputSource;
  header: ManagedInputHeader | undefined;
  failure: string | undefined;
  /** Set where the file was read and `failure` is a fault in its header. */
  headerFault?: true;
}

async function readInput(
  source: ManagedInputSource,
  { csvDelimiter, metadata, standardization }: ExchangeSpec,
): Promise<InputRead> {
  try {
    const header = await readManagedInputHeader(
      source,
      csvDelimiter,
      standardization,
    );
    // An exchange that declares no columns takes them from the header, where
    // each needs a name.
    const unnamed = emptyColumnPositions(header.columns).at(0);
    if (metadata === undefined && unnamed !== undefined)
      return {
        source,
        header: undefined,
        failure: unnamedInputColumnText(unnamed),
        headerFault: true,
      };
    return header.columns.length > 0
      ? { source, header, failure: undefined }
      : {
          source,
          header: undefined,
          failure: NEW_COLUMNS_FILE_UNREADABLE_TEXT,
        };
  } catch (error) {
    whenDiagnostic(() => console.error(error));
    return {
      source,
      header: undefined,
      failure: isSpreadsheetFileError(error)
        ? (error as Error).message
        : NEW_COLUMNS_FILE_UNREADABLE_TEXT,
    };
  }
}

/** A review of a partner's changed terms in progress. */
export interface ManagedTermsReview {
  /** What accepting the terms does as things stand, or `undefined` where the
   * exchange cannot take them. */
  decision: ManagedTermsDecision | undefined;
  /** Why it cannot. */
  error: unknown;
  /** The input file's columns, where the change needs them and it was read. */
  header: ManagedInputHeader | undefined;
  /** Where the header was read, for the read again at Accept. */
  source: ManagedInputSource | undefined;
  /** Whether the folder's file is still being read. */
  reading: boolean;
  /** Read a file the operator chose; absent where none is needed, while the
   * folder's file is being read, or where that file can be used. */
  choose: ((file: File) => Promise<void>) | undefined;
  /** What to say of the file that could not be used: a chosen one, or, before
   * one is chosen, the folder's where its header is at fault. */
  inputFailure: string | undefined;
  /** Match `field` on `column`, or on none where that is empty. */
  pick: (field: string, column: string) => void;
  /** Read the input file again. */
  reread: () => Promise<void>;
}

/**
 * Review `write` over `record` (`decideManagedTermsChange`), reading the input
 * file where the change needs it: `input.csv` in the exchange's folder, or,
 * where that cannot be used, a file the operator chooses. The folder's file is
 * read again each time the window gains focus, and its grant is queried, never
 * asked for. The choices last as long as the review is mounted, so mount one
 * for each change.
 */
export function useManagedTermsReview(
  record: ManagedExchangeRecord,
  write: ManagedTermsApplyWrite,
): ManagedTermsReview {
  const { exchangeFile } = record;
  const directory = record.workingDirectoryHandle;
  const [picks, setPicks] = useState<ReadonlyArray<ManagedTermsColumnPick>>([]);
  const [folderRead, setFolderRead] = useState<InputRead>();
  const [chosenRead, setChosenRead] = useState<InputRead>();
  const latest = useRef(0);

  const unread = useMemo(() => decide(record, write), [record, write]);
  const needed = unread.decision?.inputNeeded === true;
  const folder =
    needed && storedWorkingDirectoryUsable(directory) ? directory : undefined;

  const readFolder = useCallback(async (): Promise<void> => {
    if (folder === undefined) return;
    latest.current += 1;
    const started = latest.current;
    const read = await readInput(
      { kind: "folder", directory: folder, attendance: "unattended" },
      exchangeFile,
    );
    if (started === latest.current) setFolderRead(read);
  }, [folder, exchangeFile]);

  useEffect(() => {
    if (folder === undefined) return;
    const read = () => void readFolder();
    read();
    window.addEventListener("focus", read);
    return () => {
      latest.current += 1;
      window.removeEventListener("focus", read);
    };
  }, [folder, readFolder]);

  const inFolder = folder === undefined ? undefined : folderRead;
  const read = inFolder?.header !== undefined ? inFolder : chosenRead;
  const header = needed ? read?.header : undefined;
  const reviewed = useMemo(
    () =>
      header === undefined ? unread : decide(record, write, { header, picks }),
    [unread, record, write, header, picks],
  );
  const reading = folder !== undefined && folderRead === undefined;
  return {
    ...reviewed,
    header,
    source: header === undefined ? undefined : read?.source,
    reading,
    choose:
      !needed || reading || inFolder?.header !== undefined
        ? undefined
        : async (file) =>
            setChosenRead(
              await readInput({ kind: "file", file }, exchangeFile),
            ),
    inputFailure:
      chosenRead === undefined && inFolder?.headerFault === true
        ? inFolder.failure
        : chosenRead?.failure,
    pick: (field, column) =>
      setPicks((current) => [
        ...current.filter((pick) => pick.field !== field),
        ...(column === "" ? [] : [{ field, column }]),
      ]),
    reread: async () => {
      await readFolder();
      if (chosenRead !== undefined)
        setChosenRead(await readInput(chosenRead.source, exchangeFile));
    },
  };
}

function decide(
  ...change: Parameters<typeof decideManagedTermsChange>
): Pick<ManagedTermsReview, "decision" | "error"> {
  try {
    return { decision: decideManagedTermsChange(...change), error: undefined };
  } catch (error) {
    whenDiagnostic(() => console.error(error));
    return { decision: undefined, error };
  }
}
