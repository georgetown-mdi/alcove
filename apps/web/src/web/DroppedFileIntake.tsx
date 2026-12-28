import { useState } from "react";

import { Anchor, Text } from "@mantine/core";
import { Dropzone } from "@mantine/dropzone";
import { MAX_CSV_FILE_BYTES } from "@alcove/csv/file";
import { getLogger } from "@alcove/untrusted-text/logger";

import {
  CSV_DELIMITER_LOCAL_NOTICE,
  CsvDelimiterField,
} from "@components/CsvDelimiterField";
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
  const [rejectionMessage, setRejectionMessage] = useState<string>();
  const maxMb = MAX_CSV_FILE_BYTES / 1024 ** 2;
  function handleReject(rejections: Array<FileRejection>) {
    setRejectionMessage(
      fileRejectionMessage(rejections, { maxMb, noun: "csv", log }),
    );
  }
  const delimiterUsable = resolveCsvDelimiter(delimiter).ok;
  return (
    <>
      <CsvDelimiterField
        choice={delimiter}
        onChange={onDelimiterChange}
        disabled={reading}
        note={CSV_DELIMITER_LOCAL_NOTICE}
      />
      <Dropzone
        className={styles.dropzone}
        disabled={!delimiterUsable}
        onDrop={(files) => {
          setRejectionMessage(undefined);
          const file = files.at(0);
          if (file !== undefined) onFile(file);
        }}
        onReject={handleReject}
        accept={["text/plain", "text/csv", "application/vnd.ms-excel"]}
        maxSize={MAX_CSV_FILE_BYTES}
        multiple={false}
        loading={reading}
        aria-label="Your data file"
        mt="md"
      >
        <p>
          <strong>Drag your CSV here, or select to browse</strong>
        </p>
        <p className={styles.dropzoneMax}>(Max file size: {maxMb} MB)</p>
      </Dropzone>
      {rejectionMessage !== undefined && (
        <Text role="alert" c="error" size="sm" mt="xs">
          {rejectionMessage}
        </Text>
      )}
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
