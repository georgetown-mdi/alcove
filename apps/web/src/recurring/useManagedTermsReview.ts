import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { isSpreadsheetFileError } from "@alcove/csv/spreadsheetFile";

import {
  managedDateReads,
  managedFieldLines,
  withManagedFieldChoice,
} from "@psi/managed/managedTermsFieldChoices";
import {
  managedTermsAcceptable,
  weighManagedTermsChange,
} from "@psi/managed/managedTermsDecision";
import { emptyColumnPositions } from "@psi/columnNames";
import { readManagedInputHeader } from "@psi/managed/managedInputHandle";
import { storedWorkingDirectoryUsable } from "@psi/managed/managedWorkingDirectory";
import { whenDiagnostic } from "@utils/diagnostics";

import {
  NEW_COLUMNS_FILE_UNREADABLE_TEXT,
  unnamedInputColumnText,
} from "./managedTermsUpdateModel";

import type {
  ManagedFieldChoice,
  ManagedFieldLine,
} from "@psi/managed/managedTermsFieldChoices";
import type {
  ManagedTermsApplyWrite,
  ManagedTermsDecision,
  ManagedTermsWeighed,
} from "@psi/managed/managedTermsDecision";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedInputHeader } from "@psi/managed/managedTermsColumns";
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

/** Read the input for `write`, with the dates of each column its lines match
 * dates of birth on. */
async function readInput(
  source: ManagedInputSource,
  record: ManagedExchangeRecord,
  write: ManagedTermsApplyWrite,
): Promise<InputRead> {
  const { exchangeFile } = record;
  try {
    const header = await readManagedInputHeader(
      source,
      exchangeFile,
      (columnsRead) => {
        const { decision } = weighManagedTermsChange(
          record,
          write,
          columnsRead,
        );
        return decision === undefined
          ? []
          : managedDateReads(
              exchangeFile,
              decision.exchangeFile.linkageTerms,
              columnsRead,
              write.choices,
            );
      },
    );
    // An exchange that declares no columns takes them from the header, where
    // each needs a name.
    const unnamed = emptyColumnPositions(header.columns).at(0);
    if (exchangeFile.metadata === undefined && unnamed !== undefined)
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

/** A review of a partner's changed terms in progress: what accepting them does
 * as things stand, or why the exchange cannot take them. */
export type ManagedTermsReview = ManagedTermsWeighed & {
  /** The decision where it may be accepted: what decides both whether the
   * control taking the terms on is shown and whether the lead names it. */
  offered: ManagedTermsDecision | undefined;
  /** The input file's columns, where the change needs them and it was read. */
  header: ManagedInputHeader | undefined;
  /** Each field the new keys read and its column, once the file is read. */
  lines: ReadonlyArray<ManagedFieldLine>;
  /** Choose the column or the date format of one line. */
  pick: (choice: ManagedFieldChoice) => void;
  /** Where the header was read, for the read again at Accept. */
  source: ManagedInputSource | undefined;
  /** Whether the folder's file, or the dates of a chosen column, are still
   * being read. */
  reading: boolean;
  /** Read a file the operator chose; absent where none is needed, while the
   * folder's file is being read, or where that file can be used. */
  choose: ((file: File) => Promise<void>) | undefined;
  /** What to say of the file that could not be used: a chosen one, or, before
   * one is chosen, the folder's where its header is at fault. */
  inputFailure: string | undefined;
  /** Read the input file again. */
  reread: () => Promise<void>;
};

/**
 * Review `write` over `record` (`weighManagedTermsChange`), reading the input
 * file where the change needs it: `input.csv` in the exchange's folder, or,
 * where that cannot be used, a file the operator chooses. The folder's file is
 * read again each time the window gains focus, and its grant is queried, never
 * asked for. A column chosen for a date of birth is read for its layouts before
 * the change can be accepted.
 */
export function useManagedTermsReview(
  record: ManagedExchangeRecord,
  write: ManagedTermsApplyWrite,
): ManagedTermsReview {
  const directory = record.workingDirectoryHandle;
  const [folderRead, setFolderRead] = useState<InputRead>();
  const [chosenRead, setChosenRead] = useState<InputRead>();
  const [choices, setChoices] = useState<ReadonlyArray<ManagedFieldChoice>>([]);
  // What a read under way is for: the last choices made, and the last read.
  const latestChoices = useRef(choices);
  const latest = useRef(0);
  const latestChosen = useRef(0);

  const unread = useMemo(() => weigh(record, write), [record, write]);
  const needed = unread.decision?.inputNeeded === true;
  const folder =
    needed && storedWorkingDirectoryUsable(directory) ? directory : undefined;

  const readFolder = useCallback(async (): Promise<void> => {
    if (folder === undefined) return;
    latest.current += 1;
    const started = latest.current;
    const read = await readInput(
      { kind: "folder", directory: folder, attendance: "unattended" },
      record,
      { ...write, choices: latestChoices.current },
    );
    if (started === latest.current) setFolderRead(read);
  }, [folder, record, write]);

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
      header === undefined
        ? unread
        : weigh(record, { ...write, choices }, header),
    [unread, record, write, choices, header],
  );
  const { decision } = reviewed;
  const lines = useMemo(
    () =>
      header === undefined || decision === undefined
        ? []
        : managedFieldLines(
            decision.before,
            decision.exchangeFile.linkageTerms,
            header,
            choices,
          ),
    [decision, header, choices],
  );
  const readChosen = async (source: ManagedInputSource): Promise<void> => {
    latestChosen.current += 1;
    const started = latestChosen.current;
    const chosen = await readInput(source, record, {
      ...write,
      choices: latestChoices.current,
    });
    if (started === latestChosen.current) setChosenRead(chosen);
  };
  const reread = async (): Promise<void> => {
    await readFolder();
    if (chosenRead !== undefined) await readChosen(chosenRead.source);
  };
  const folderUnread = folder !== undefined && folderRead === undefined;
  return {
    ...reviewed,
    offered: managedTermsAcceptable(reviewed) ? reviewed.decision : undefined,
    header,
    lines,
    pick: (choice) => {
      const next = withManagedFieldChoice(latestChoices.current, choice);
      latestChoices.current = next;
      setChoices(next);
      if (
        header !== undefined &&
        weigh(record, { ...write, choices: next }, header).decision
          ?.datesUnread === true
      )
        void reread();
    },
    source: header === undefined ? undefined : read?.source,
    reading: folderUnread || decision?.datesUnread === true,
    choose:
      !needed || folderUnread || inFolder?.header !== undefined
        ? undefined
        : (file) => readChosen({ kind: "file", file }),
    inputFailure:
      chosenRead === undefined && inFolder?.headerFault === true
        ? inFolder.failure
        : chosenRead?.failure,
    reread,
  };
}

function weigh(
  ...change: Parameters<typeof weighManagedTermsChange>
): ManagedTermsWeighed {
  const weighed = weighManagedTermsChange(...change);
  whenDiagnostic(() => {
    if (weighed.decision === undefined) console.error(weighed.error);
  });
  return weighed;
}
