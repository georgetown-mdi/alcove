import { useEffect, useRef, useState } from "react";

import { Alert, Anchor, Button, Text, TextInput } from "@mantine/core";
import { IconAlertCircle, IconInfoCircle } from "@tabler/icons-react";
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

import { isConsoleBuild } from "@utils/clientConfig";

import { fileCardMeta } from "@psi/formatting";

import { ConsoleSampleData } from "@console/ConsoleSampleData";
import { ServerFilePicker } from "@console/ServerFilePicker";
import styles from "@styles/app.module.css";

import { APPLIANCE_FILE_ASSURANCE, FILE_ASSURANCE_LINE } from "./fileAssurance";
import { SampleCsvLinks } from "./SampleCsvLinks";

import type {
  ProfiledJobInput,
  WorkInputReference,
} from "@psi/jobClient/workInputClient";
import type { AcquiredCsv } from "@psi/inviterEditor";
import type { AlertContent } from "@components/csvIntake";
import type { CSVFirstRows } from "@alcove/csv/file";
import type { CsvDelimiterChoice } from "@components/csvDelimiterChoice";
import type { FileRejection } from "@mantine/dropzone";

const log = getLogger("YourFileSection");

/**
 * Step 1 of the inviter spine: the inviter's name and file. Presentational --
 * the host owns the parse and the draft; this section renders the intake
 * surface and gates Continue on a name and a linkable file.
 *
 * The intake surface is deployment-specific. The hosted build reads the file in
 * the browser through a dropzone (file card once read, recommended-terms callout
 * when the file can back an exchange). The console never reads the file in the
 * browser: it renders {@link ServerFilePicker} over the operator-mounted
 * work-input directory, and the file-assurance line and sample-data copy say so.
 *
 * Both surfaces offer the delimiter control: the hosted build reads the dropped
 * file by it, and the console hands it to the picker, which profiles the mounted
 * file by it and passes it to the run the console composes. Changing it voids a
 * file already committed on the console, so Continue is withheld until the
 * operator confirms the file the new choice reads.
 */
export function YourFileSection({
  name,
  onNameChange,
  onFile,
  delimiter,
  onDelimiterChange,
  reading,
  acquired,
  readFirstRows,
  linkable,
  usesDefaults,
  alert,
  notice,
  committed,
  onWindows,
  onCommit,
  onInvalidate,
  onContinue,
  onLoadSample,
}: {
  name: string;
  onNameChange: (name: string) => void;
  /** The dropped or selected file; the host parses it. Hosted build only. */
  onFile: (file: File) => void;
  /** How this party's file separates its fields: the delimiter the hosted build
   * reads the dropped file by, and the one the console profiles and runs its
   * mounted file by. */
  delimiter: CsvDelimiterChoice;
  onDelimiterChange: (choice: CsvDelimiterChoice) => void;
  reading: boolean;
  acquired: AcquiredCsv | undefined;
  /** The first rows of {@link acquired}. Hosted build only -- the console's
   * picker asks its server for them. */
  readFirstRows: () => Promise<CSVFirstRows>;
  /** Whether the step can be left: the read file can back at least one matching
   * key or holds a common ID, or a kept alcove.yaml states the keys. */
  linkable: boolean;
  /** Whether the terms start from built-in keys: not where a kept alcove.yaml
   * states them, nor where the file builds none. */
  usesDefaults: boolean;
  alert: AlertContent | undefined;
  /** An advisory about the read file the operator should see but need not act on
   * before continuing -- the boundary's column-name sanitation. Rendered beside
   * {@link alert}, which is the refusal slot. */
  notice: AlertContent | undefined;
  /** The file committed to the host on the console (its profiled reference), so the
   * picker marks its row; unused off the console. */
  committed?: WorkInputReference;
  /** Whether the console runs on Windows; false off the console. */
  onWindows: boolean;
  /** Commit a profiled console file to the host (the picker's "Use this file");
   * unused off the console. */
  onCommit?: (profile: ProfiledJobInput) => void;
  /** Drop the committed console file and the terms derived from it: the delimiter
   * moved, so its columns are not the ones the run reads. Unused off the console. */
  onInvalidate?: () => void;
  onContinue: () => void;
  /** Seed the synthetic sample into this exchange in place. Hosted build only --
   * the console cannot read an in-browser file, so it writes the sample into its
   * folder. */
  onLoadSample: () => void;
}) {
  const consoleBuild = isConsoleBuild();
  const [samplesAdded, setSamplesAdded] = useState(0);
  const assuranceLine = consoleBuild
    ? APPLIANCE_FILE_ASSURANCE
    : FILE_ASSURANCE_LINE;
  const alertRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (alert !== undefined) alertRef.current?.focus();
  }, [alert]);

  const [rejectionMessage, setRejectionMessage] = useState<string>();
  const maxMb = MAX_CSV_FILE_BYTES / 1024 ** 2;
  function handleReject(rejections: Array<FileRejection>) {
    setRejectionMessage(
      fileRejectionMessage(rejections, { maxMb, noun: "csv", log }),
    );
  }

  // A delimiter the rule refuses reads nothing: the intake closes and Continue
  // is withheld, rather than a file being read by a delimiter nobody chose.
  const delimiterResolution = resolveCsvDelimiter(delimiter);
  const delimiterUsable = delimiterResolution.ok;
  const ready =
    name.trim().length > 0 &&
    acquired !== undefined &&
    linkable &&
    delimiterUsable &&
    !reading;
  return (
    <>
      <p className={styles.eyebrow}>Step 1 of 3</p>
      <h1 tabIndex={-1}>Your file</h1>
      <TextInput
        withAsterisk
        required
        label="Your name or agency"
        description="Recorded in the invitation's linkage terms so your partner can identify you"
        value={name}
        maxLength={200}
        onChange={(event) => onNameChange(event.currentTarget.value)}
      />
      {consoleBuild ? (
        <>
          <CsvDelimiterField
            choice={delimiter}
            onChange={onDelimiterChange}
            note={CSV_DELIMITER_LOCAL_NOTICE}
          />
          <ServerFilePicker
            committed={committed}
            onWindows={onWindows}
            delimiter={delimiterResolution}
            refreshKey={samplesAdded}
            onUse={(profile) => onCommit?.(profile)}
            onInvalidate={() => onInvalidate?.()}
          />
          {acquired === undefined && (
            <ConsoleSampleData
              onAdded={() => setSamplesAdded((count) => count + 1)}
            />
          )}
        </>
      ) : (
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
      )}
      {assuranceLine !== undefined && (
        <p className={`${styles.small} ${styles.sub}`}>{assuranceLine}</p>
      )}
      {alert !== undefined && (
        <Alert
          role="alert"
          color="error"
          title={alert.title}
          icon={<IconAlertCircle />}
          mt="md"
          ref={alertRef}
          tabIndex={-1}
        >
          {/* sanitizeErrorForDisplay separates a cause chain with newlines;
              pre-line preserves them (its documented rendering contract). */}
          <span style={{ whiteSpace: "pre-line" }}>{alert.message}</span>
        </Alert>
      )}
      {notice !== undefined && (
        <Alert
          color="info"
          title={notice.title}
          icon={<IconInfoCircle aria-hidden />}
          mt="md"
        >
          <span style={{ whiteSpace: "pre-line" }}>{notice.message}</span>
        </Alert>
      )}
      {acquired !== undefined && usesDefaults && (
        <div className={styles.callout}>
          <p className={styles.calloutLead}>Using defaults</p>
          <p className={styles.small}>
            To change the data cleaning steps or matching keys, or to attach an
            agreement, use the Customize list in the This exchange panel before
            you create the invitation.
          </p>
        </div>
      )}
      <div className={styles.workFoot}>
        <Button disabled={!ready} onClick={onContinue}>
          Continue to matching &amp; sharing
        </Button>
        <p
          className={
            ready
              ? `${styles.statusLine} ${styles.statusLineOk}`
              : styles.statusLine
          }
        >
          {ready
            ? "Ready to continue."
            : !delimiterUsable
              ? "Enter a field separator your file uses to proceed."
              : "A name and a file are needed to proceed."}
        </p>
      </div>
    </>
  );
}
