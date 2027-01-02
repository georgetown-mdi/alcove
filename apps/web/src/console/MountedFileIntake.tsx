import { useState } from "react";

import { ChosenFileDelimiterField } from "@components/CsvDelimiterField";
import { resolveCsvDelimiter } from "@components/csvDelimiterChoice";

import { ConsoleSampleData } from "./ConsoleSampleData";
import { ServerFilePicker } from "./ServerFilePicker";

import type {
  ProfiledJobInput,
  WorkInputReference,
} from "@psi/jobClient/workInputClient";
import type { CsvDelimiterChoice } from "@components/csvDelimiterChoice";

/**
 * The console's file intake on the create screen's file step. The browser never
 * reads the file: {@link ServerFilePicker} offers the working folder's files,
 * and the console profiles the chosen one by the delimiter given here, which
 * the run it composes then reads it by. Changing the delimiter voids a file
 * already committed, so Continue is withheld until the operator confirms the
 * file the new choice reads.
 */
export function MountedFileIntake({
  delimiter,
  onDelimiterChange,
  committed,
  onCommit,
  onInvalidate,
}: {
  /** How the file separates its fields. */
  delimiter: CsvDelimiterChoice;
  onDelimiterChange: (choice: CsvDelimiterChoice) => void;
  /** The file the screen holds, whose row the picker marks. */
  committed: WorkInputReference | undefined;
  /** Take a profiled file (the picker's "Use this file"). */
  onCommit: (profile: ProfiledJobInput) => void;
  /** Drop the committed file and the terms derived from it: the delimiter
   * moved, so its columns are not the ones the run reads. */
  onInvalidate: () => void;
}) {
  const [samplesAdded, setSamplesAdded] = useState(0);
  return (
    <>
      <ServerFilePicker
        committed={committed}
        delimiter={resolveCsvDelimiter(delimiter)}
        delimiterControl={(fileChosen) => (
          <ChosenFileDelimiterField
            choice={delimiter}
            onChange={onDelimiterChange}
            fileChosen={fileChosen}
          />
        )}
        refreshKey={samplesAdded}
        onUse={onCommit}
        onInvalidate={onInvalidate}
      />
      {committed === undefined && (
        <ConsoleSampleData
          onAdded={() => setSamplesAdded((count) => count + 1)}
        />
      )}
    </>
  );
}
