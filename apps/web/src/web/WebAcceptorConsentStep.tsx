import { useRef } from "react";

import { Anchor, Button } from "@mantine/core";

import { MAX_CSV_FILE_BYTES, loadCSVFirstRows } from "@alcove/csv/file";
import { FIRST_ROWS_LIMIT } from "@alcove/console-job-api/workInputResponses";

import { ChosenFileDelimiterField } from "@components/CsvDelimiterField";
import { DATA_FILE_TYPES } from "@components/csvIntake";
import { FileDropzone } from "@components/FileDropzone";
import { FirstRows } from "@components/FirstRows";
import { byteSizeLabel } from "@psi/formatting";
import { focusHeadingWhenGone } from "@components/focusWhenGone";
import styles from "@styles/app.module.css";

import { AcceptorConsentStep } from "@exchange/AcceptorConsentStep";
import { HOSTED_FILE_ASSURANCE } from "@exchange/fileAssurance";

import type {
  CsvDelimiterChoice,
  CsvDelimiterResolution,
} from "@components/csvDelimiterChoice";
import type { AcceptorConsentStepProps } from "@exchange/AcceptorConsentStep";
import type { FileRejection } from "@mantine/dropzone";

/**
 * The web app's consent step: {@link AcceptorConsentStep} with the file dropped
 * or chosen in this browser, which reads it once the consent gate passes.
 */
export function WebAcceptorConsentStep({
  file,
  onFile,
  onReject,
  parsing,
  maxMb,
  rejectionMessage,
  sampleOffered,
  onChooseSample,
  delimiter,
  onDelimiterChoice,
  ...step
}: AcceptorConsentStepProps & {
  file: File | undefined;
  onFile: (file: File) => void;
  onReject: (rejections: Array<FileRejection>) => void;
  /** Whether the chosen file is being read. */
  parsing: boolean;
  /** The largest file taken, in megabytes. */
  maxMb: number;
  /** Why the dropzone turned a file away. */
  rejectionMessage: string | undefined;
  /** Whether this browser made the invitation from the sample data. */
  sampleOffered: boolean;
  onChooseSample: () => void;
  delimiter: CsvDelimiterResolution;
  onDelimiterChoice: (choice: CsvDelimiterChoice) => void;
}) {
  const csvDelimiter = delimiter.ok ? delimiter.delimiter : undefined;
  // Opens the dropzone's file picker from the filecard's "Choose a different
  // file" button.
  const openFilePicker = useRef<() => void>(null);
  return (
    <AcceptorConsentStep
      {...step}
      parsing={parsing}
      fileAssurance={HOSTED_FILE_ASSURANCE}
      fileMissingText="A file is needed before the exchange can be set up. Drag one into the box above, or select it to browse."
      intake={
        <>
          <FileDropzone
            label="Your data file"
            chosenName={file?.name}
            prompt="Drag your CSV here, or select to browse"
            maxMb={maxMb}
            disabled={!delimiter.ok}
            openRef={openFilePicker}
            onFile={onFile}
            refusal={rejectionMessage}
            onReject={onReject}
            accept={DATA_FILE_TYPES}
            maxSize={MAX_CSV_FILE_BYTES}
            loading={parsing}
            mt="md"
          />
          {sampleOffered && file === undefined && (
            <p className={`${styles.small} ${styles.sub}`}>
              You created this invitation from sample data in this browser.{" "}
              <Anchor
                inherit
                component="button"
                type="button"
                ref={focusHeadingWhenGone}
                onClick={onChooseSample}
              >
                Use the sample partner file
              </Anchor>{" "}
              to accept it.
            </p>
          )}
          {file !== undefined && (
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
                  {file.name}
                </div>
                <div className={`${styles.fileMeta} ${styles.mono}`}>
                  {byteSizeLabel(file.size)}
                </div>
              </div>
              <Button
                variant="subtle"
                size="compact-sm"
                ml="auto"
                onClick={() => openFilePicker.current?.()}
              >
                Choose a different file
              </Button>
            </div>
          )}
          <ChosenFileDelimiterField
            choice={step.delimiterChoice}
            onChange={onDelimiterChoice}
            fileChosen={file !== undefined}
          />
          {file !== undefined && delimiter.ok && (
            <FirstRows
              file={file}
              csvDelimiter={csvDelimiter}
              readRows={() =>
                loadCSVFirstRows(file, FIRST_ROWS_LIMIT, csvDelimiter)
              }
            />
          )}
        </>
      }
    />
  );
}
