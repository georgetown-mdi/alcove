import { useState } from "react";

import { ChosenFileDelimiterField } from "@components/CsvDelimiterField";
import { resolveCsvDelimiter } from "@components/csvDelimiterChoice";

import { ConsoleSampleData } from "./ConsoleSampleData";
import { ServerFilePicker } from "./ServerFilePicker";

import type { CsvDelimiterChoice } from "@components/csvDelimiterChoice";
import type { ProfiledJobInput } from "@psi/jobClient/workInputClient";

/**
 * The console's file intake on the create screen's file step. The browser never
 * reads the file: {@link ServerFilePicker} offers the working folder's files,
 * and the console profiles the chosen one by the delimiter given here, which
 * the run it composes then reads it by. Changing the delimiter voids a file
 * already committed and reads it again by the new choice.
 */
export function MountedFileIntake({
  delimiter,
  onDelimiterChange,
  committed,
  onCommit,
  onInvalidate,
  onReading,
}: {
  /** How the file separates its fields. */
  delimiter: CsvDelimiterChoice;
  onDelimiterChange: (choice: CsvDelimiterChoice) => void;
  /** The file the screen holds. */
  committed: ProfiledJobInput | undefined;
  /** Take the file selected, once read. */
  onCommit: (profile: ProfiledJobInput) => void;
  /** Drop the committed file and the terms derived from it: the delimiter
   * moved, so its columns are not the ones the run reads, or the file selected
   * after it cannot be read. */
  onInvalidate: () => void;
  /** Whether a selected file is being read. */
  onReading: (reading: boolean) => void;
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
        onReading={onReading}
      />
      {committed === undefined && (
        <ConsoleSampleData
          onAdded={() => setSamplesAdded((count) => count + 1)}
        />
      )}
    </>
  );
}
