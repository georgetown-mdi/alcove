import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { isSpreadsheetFileError } from "@alcove/csv/spreadsheetFile";

import {
  managedChoicesHeld,
  managedDateReads,
  managedDatesUnread,
  managedFieldLines,
  withManagedFieldChoice,
} from "@psi/managed/managedTermsFieldChoices";
import {
  managedTermsAcceptable,
  weighManagedTermsChange,
} from "@psi/managed/managedTermsDecision";
import { emptyColumnPositions } from "@psi/columnNames";
import { managedFieldCounts } from "@psi/managed/managedFieldCounts";
import { readManagedInputForReview } from "@psi/managed/managedInputHandle";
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
  ManagedFieldCount,
  ManagedFirstRecords,
} from "@psi/managed/managedFieldCounts";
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
  /** The records of the same read, where `header` is set and they could be
   * read. */
  records?: ManagedFirstRecords;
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
    const { header, records } = await readManagedInputForReview(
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
      ? { source, header, records, failure: undefined }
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

/** A review of changed terms in progress: what taking them on does as things
 * stand, or why the exchange cannot take them. */
export type ManagedTermsReview = ManagedTermsWeighed & {
  /** The decision where it may be accepted: what decides both whether the
   * control taking the terms on is shown and whether the lead names it. */
  offered: ManagedTermsDecision | undefined;
  /** The input file's columns, where the change needs them and it was read. */
  header: ManagedInputHeader | undefined;
  /** Each field the new keys read and its column, once the file is read. */
  lines: ReadonlyArray<ManagedFieldLine>;
  /** The count of usable values of each of them that has one, by the field's
   * name: of the column and the date format its line shows. */
  counts: ReadonlyMap<string, ManagedFieldCount>;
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
 * the change can be accepted: a read is started whenever the dates held lack
 * one the choices need, and one that ends without the dates the choices then
 * need is dropped and made again.
 *
 * This party's `own` change needs the file whatever it changes, and is made
 * again at each edit: its choices are held where the edits are, and set through
 * `onChoices`. An edit makes no read of its own, but for the dates it lacks.
 */
export function useManagedTermsReview(
  record: ManagedExchangeRecord,
  write: ManagedTermsApplyWrite,
  onChoices?: (choices: ReadonlyArray<ManagedFieldChoice>) => void,
): ManagedTermsReview {
  const { exchangeFile } = record;
  const own = write.scope === "own" ? write : undefined;
  const directory = record.workingDirectoryHandle;
  const [folderRead, setFolderRead] = useState<InputRead>();
  const [chosenRead, setChosenRead] = useState<InputRead>();
  const [chosenHere, setChosenHere] = useState<
    ReadonlyArray<ManagedFieldChoice>
  >([]);
  const choices = own === undefined ? chosenHere : (own.choices ?? NO_CHOICES);
  // What a read under way is for: the last change and the last choices made,
  // the last read, and the last file chosen.
  const latestWrite = useRef(write);
  const latestChoices = useRef(choices);
  useLayoutEffect(() => {
    latestWrite.current = write;
    latestChoices.current = choices;
  }, [write, choices]);
  const writeRead = own === undefined ? write : undefined;
  const latest = useRef(0);
  const latestChosen = useRef(0);
  const chosenSource = useRef<ManagedInputSource>(undefined);

  const unread = useMemo(() => weigh(record, write), [record, write]);
  const needed = own !== undefined || unread.decision?.inputNeeded === true;
  const folder =
    needed && storedWorkingDirectoryUsable(directory) ? directory : undefined;

  /** Read `source` until the dates read are those the last choices need, or
   * the read is `superseded`. */
  const readForChoices = useCallback(
    async (
      source: ManagedInputSource,
      superseded: () => boolean,
    ): Promise<InputRead> => {
      const lastMade = (): ManagedTermsApplyWrite => ({
        ...(writeRead ?? latestWrite.current),
        choices: latestChoices.current,
      });
      for (;;) {
        const [writeFor, choicesFor] = [
          latestWrite.current,
          latestChoices.current,
        ];
        const read = await readInput(source, record, lastMade());
        if (
          superseded() ||
          (writeFor === latestWrite.current &&
            choicesFor === latestChoices.current) ||
          read.header === undefined ||
          !datesLacking(record, lastMade(), read.header)
        )
          return read;
      }
    },
    [record, writeRead],
  );

  const readFolder = useCallback(async (): Promise<void> => {
    if (folder === undefined) return;
    latest.current += 1;
    const started = latest.current;
    const superseded = () => started !== latest.current;
    const read = await readForChoices(
      { kind: "folder", directory: folder, attendance: "unattended" },
      superseded,
    );
    if (!superseded()) setFolderRead(read);
  }, [folder, readForChoices]);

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
  const records = header === undefined ? undefined : read?.records;
  const reviewed = useMemo(
    () =>
      header === undefined
        ? unread
        : weigh(record, { ...write, choices }, header),
    [unread, record, write, choices, header],
  );
  const { decision } = reviewed;
  // The keys being written may not be ones an exchange can hold yet, and their
  // fields still have lines.
  const matching = own?.matching;
  const terms = useMemo(
    () =>
      matching === undefined
        ? decision?.exchangeFile.linkageTerms
        : { ...exchangeFile.linkageTerms, ...matching },
    [matching, decision, exchangeFile],
  );
  const lines = useMemo(
    () =>
      header === undefined || terms === undefined
        ? []
        : linesOf(exchangeFile, terms, header, choices),
    [exchangeFile, terms, header, choices],
  );
  const counts = useMemo(
    () =>
      header === undefined || decision === undefined || records === undefined
        ? new Map<string, ManagedFieldCount>()
        : managedFieldCounts(
            decision.exchangeFile,
            header,
            records,
            managedDatesUnread(
              decision.before,
              decision.exchangeFile.linkageTerms,
              header,
              choices,
              matching === undefined,
            ),
          ),
    [decision, header, records, choices, matching],
  );
  const readChosen = async (source: ManagedInputSource): Promise<void> => {
    latestChosen.current += 1;
    chosenSource.current = source;
    const started = latestChosen.current;
    const superseded = () => started !== latestChosen.current;
    const chosen = await readForChoices(source, superseded);
    if (!superseded()) setChosenRead(chosen);
  };
  const reread = async (): Promise<void> => {
    await readFolder();
    if (chosenSource.current !== undefined)
      await readChosen(chosenSource.current);
  };
  const datesUnread = decision?.datesUnread === true;
  useEffect(() => {
    if (datesUnread) void reread();
  }, [datesUnread, choices, header]);
  const folderUnread = folder !== undefined && folderRead === undefined;
  return {
    ...reviewed,
    offered: managedTermsAcceptable(reviewed) ? reviewed.decision : undefined,
    header,
    lines,
    counts,
    pick: (choice) => {
      if (terms === undefined || header === undefined) return;
      const next = withManagedFieldChoice(
        managedChoicesHeld(exchangeFile, terms, header, latestChoices.current),
        choice,
      );
      latestChoices.current = next;
      (onChoices ?? setChosenHere)(next);
    },
    source: header === undefined ? undefined : read?.source,
    reading: folderUnread || datesUnread,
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

const NO_CHOICES: ReadonlyArray<ManagedFieldChoice> = [];

/** The lines of `terms`; none while a key holds a value that cannot be
 * compared with another. */
function linesOf(
  ...change: Parameters<typeof managedFieldLines>
): Array<ManagedFieldLine> {
  try {
    return managedFieldLines(...change);
  } catch (error) {
    whenDiagnostic(() => console.error(error));
    return NO_LINES;
  }
}

const NO_LINES: Array<ManagedFieldLine> = [];

/** Whether `header` lacks the dates of a column the choices of `write` match
 * dates of birth on. */
function datesLacking(
  record: ManagedExchangeRecord,
  write: ManagedTermsApplyWrite,
  header: ManagedInputHeader,
): boolean {
  return (
    weighManagedTermsChange(record, write, header).decision?.datesUnread ===
    true
  );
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
