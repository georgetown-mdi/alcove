import { useState } from "react";

import { Anchor } from "@mantine/core";
import { MAX_CSV_FILE_BYTES } from "@alcove/csv/file";
import { getLogger } from "@alcove/untrusted-text/logger";

import {
  CSV_DELIMITER_LOCAL_NOTICE,
  CsvDelimiterField,
} from "@components/CsvDelimiterField";
import { FileDropzone } from "@components/FileDropzone";
import { FirstRows } from "@components/FirstRows";
import { fileRejectionMessage } from "@components/csvIntake";
import { resolveCsvDelimiter } from "@components/csvDelimiterChoice";

import { fileCardMeta } from "@psi/formatting";

import styles from "@styles/app.module.css";

import { SampleCsvLinks } from "@exchange/SampleCsvLinks";

import type { AcquiredCsv } from "@psi/inviterEditor";
import type { CSVFirstRows } from "@alcove/csv/file";
import type { CsvDelimiterChoice } from "@components/csvDelimiterChoice";
import type { FileRejection } from "@mantine/dropzone";

const log = getLogger("DroppedFileIntake");

/**
 * The web app's file intake on the create screen's file step: the browser reads
 * the dropped or selected file by the delimiter given here, and the file card
 * and its first rows show what was read. The host owns the parse.
 */
export function DroppedFileIntake({
  delimiter,
  onDelimiterChange,
  reading,
  acquired,
  onFile,
  readFirstRows,
  onLoadSample,
}: {
  /** How the file separates its fields. A choice the rule refuses closes the
   * intake, rather than a file being read by a delimiter nobody chose. */
  delimiter: CsvDelimiterChoice;
  onDelimiterChange: (choice: CsvDelimiterChoice) => void;
  reading: boolean;
  acquired: AcquiredCsv | undefined;
  /** The dropped or selected file; the host parses it. */
  onFile: (file: File) => void;
  /** The first rows of {@link acquired}. */
  readFirstRows: () => Promise<CSVFirstRows>;
  /** Seed the synthetic sample into this exchange in place. */
  onLoadSample: () => void;
}) {
  const [refusal, setRefusal] = useState<{
    message: string;
    /** The file the page held when it refused another. */
    held: AcquiredCsv | undefined;
  }>();
  // A file taken in any way since then, the sample among them, ends it.
  if (
    refusal !== undefined &&
    acquired !== undefined &&
    acquired !== refusal.held
  )
    setRefusal(undefined);
  const maxMb = MAX_CSV_FILE_BYTES / 1024 ** 2;
  function handleReject(rejections: Array<FileRejection>) {
    setRefusal({
      message: fileRejectionMessage(rejections, { maxMb, noun: "csv", log }),
      held: acquired,
    });
  }
  const delimiterUsable = resolveCsvDelimiter(delimiter).ok;
  return (
    <>
      <CsvDelimiterField
        choice={delimiter}
        onChange={onDelimiterChange}
        note={CSV_DELIMITER_LOCAL_NOTICE}
      />
      <FileDropzone
        label="Your data file"
        chosenName={acquired?.fileName}
        prompt="Drag your CSV here, or select to browse"
        maxMb={maxMb}
        disabled={!delimiterUsable}
        onFile={(file) => {
          setRefusal(undefined);
          onFile(file);
        }}
        refusal={refusal?.message}
        onReject={handleReject}
        accept={["text/plain", "text/csv", "application/vnd.ms-excel"]}
        maxSize={MAX_CSV_FILE_BYTES}
        loading={reading}
        mt="md"
      />
      {acquired === undefined && (
        <p className={`${styles.small} ${styles.sub}`}>
          Use sample data:{" "}
          <Anchor
            inherit
            component="button"
            type="button"
            onClick={onLoadSample}
          >
            load it into this exchange
          </Anchor>
          . You can also <SampleCsvLinks />.
        </p>
      )}
      {acquired !== undefined && (
        <>
          <div className={styles.fileCard}>
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden="true"
            >
              <path d="M13 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9z" />
              <path d="M13 3v6h6" />
            </svg>
            <div>
              <div className={`${styles.fileName} ${styles.mono}`}>
                {acquired.fileName}
              </div>
              <div className={`${styles.fileMeta} ${styles.mono}`}>
                {fileCardMeta(acquired.rowCount, acquired.sizeBytes)}
              </div>
            </div>
          </div>
          {delimiterUsable && !reading && (
            <FirstRows file={acquired} readRows={readFirstRows} />
          )}
        </>
      )}
    </>
  );
}
