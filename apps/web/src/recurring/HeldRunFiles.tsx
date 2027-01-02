import {
  DownloadRow,
  KEYS_DOWNLOAD_CAVEAT,
  KEYS_DOWNLOAD_LABEL,
  RECEIPT_DOWNLOAD_LABEL,
  RECORD_DOWNLOAD_LABEL,
  RecordPurposeNote,
} from "@exchange/RunSurface";
import { downloadBlob, triggerBlobDownload } from "@components/blobDownload";
import { dateTimeLabel } from "@psi/formatting";
import styles from "@styles/app.module.css";

import {
  KEPT_EARLIER_RECORD_LABEL,
  KEPT_TERMS_FILE_LABEL,
  KEPT_TERMS_FILE_NOTE,
  heldRunNote,
  keptReceipt,
  keptRecordFiles,
} from "./parkedResultsModel";
import { ClearParkedResultsControl } from "./ManagedExchangeDetail";
import { noteHeldFileDownloaded } from "./attendedRuns";

import type { ParkedResultsEntry, RunFileKind } from "@psi/parkedResults";
import type { ExchangeRecordFile } from "@psi/exchangeRecordFiles";
import type { HeldRun } from "./attendedRuns";
import type { ParkedResultsRow } from "./parkedResultsModel";

const FILE_LABELS: Record<RunFileKind, string> = {
  result: "Download result",
  record: RECORD_DOWNLOAD_LABEL,
  keys: KEYS_DOWNLOAD_LABEL,
  receipt: RECEIPT_DOWNLOAD_LABEL,
};

/** Whether any of `runs` has a file that was not downloaded. */
export function anyNotDownloaded(runs: ReadonlyArray<HeldRun>): boolean {
  return runs.some((run) => run.files.some((file) => !file.downloaded));
}

/** One file offered for download. */
interface OfferedFile {
  label: string;
  caveat?: typeof KEYS_DOWNLOAD_CAVEAT;
  fileName: string;
  href?: string;
  /** Fires on the press. Saves the file itself where there is no `href`. */
  onDownload: () => void;
  /** Whether it was downloaded, for a file this is known of. */
  downloaded?: boolean;
}

/** The files `entry` holds, under the labels a finished run offers them by. */
function keptFiles(entry: ParkedResultsEntry): Array<OfferedFile> {
  const record = keptRecordFiles(entry);
  const receipt = keptReceipt(entry);
  const saved = (
    label: string,
    { fileName, content }: ExchangeRecordFile,
    caveat?: OfferedFile["caveat"],
  ): OfferedFile => ({
    label,
    ...(caveat !== undefined && { caveat }),
    fileName,
    onDownload: () =>
      triggerBlobDownload(fileName, content, "application/json"),
  });
  return [
    ...(entry.kind === "results"
      ? [
          {
            label: FILE_LABELS.result,
            fileName: entry.fileName,
            onDownload: () => downloadBlob(entry.fileName, entry.csv),
          },
        ]
      : []),
    ...(record === undefined
      ? []
      : [
          saved(
            record.terms === undefined
              ? FILE_LABELS.record
              : KEPT_EARLIER_RECORD_LABEL,
            record.record,
          ),
          saved(FILE_LABELS.keys, record.keys, KEYS_DOWNLOAD_CAVEAT),
        ]),
    ...(record?.terms === undefined
      ? []
      : [saved(KEPT_TERMS_FILE_LABEL, record.terms)]),
    ...(receipt === undefined
      ? []
      : [
          {
            label: FILE_LABELS.receipt,
            fileName: receipt.fileName,
            onDownload: () => downloadBlob(receipt.fileName, receipt.receipt),
          },
        ]),
  ];
}

/** One run's files under its instant, with what is said of the run. */
function RunFiles({
  when,
  note,
  files,
  until,
}: {
  when: string;
  note: string | undefined;
  files: ReadonlyArray<OfferedFile>;
  /** When the files go, where that is a time. */
  until?: string;
}) {
  return (
    <section className={styles.runFiles} aria-label={when}>
      <p className={styles.dlLabel}>{when}</p>
      {note !== undefined && <p className={styles.small}>{note}</p>}
      {files.map(({ downloaded, ...file }) => (
        <div key={file.label}>
          <DownloadRow {...file} />
          {downloaded !== undefined && (
            <span className={styles.small} role="status">
              {downloaded ? "Downloaded" : ""}
            </span>
          )}
        </div>
      ))}
      {until !== undefined && (
        <p className={`${styles.small} ${styles.sub}`}>Kept until {until}.</p>
      )}
    </section>
  );
}

/**
 * The files of earlier runs, each offered under the label the completion screen
 * gives it: `kept`, the rows of the runs whose files this browser keeps, then
 * `runs`, whose files only this window holds ({@link ./attendedRuns.ts}).
 * Nothing where there are neither. `onClear` adds the clear control, for a page
 * that offers no other.
 */
export function HeldRunFiles({
  runs,
  kept = [],
  onClear,
}: {
  runs: ReadonlyArray<HeldRun>;
  kept?: ReadonlyArray<ParkedResultsRow>;
  onClear?: (() => Promise<void>) | undefined;
}) {
  if (runs.length + kept.length === 0) return null;
  const notDownloaded = anyNotDownloaded(runs);
  const these = kept.length === 0 ? "These files" : "The files below";
  const keptRecords = kept.flatMap(({ entry }) => keptRecordFiles(entry) ?? []);
  const holdsRecord = runs.some((run) =>
    run.files.some(({ kind }) => kind === "record"),
  );
  return (
    <div className={styles.callout}>
      <h2 className={styles.calloutLead}>Files from your runs</h2>
      {kept.map(({ runAt, when, summary, entry, until }) => (
        <RunFiles
          key={runAt}
          when={when}
          note={summary}
          files={keptFiles(entry)}
          until={until}
        />
      ))}
      {runs.length > 0 && (
        <p className={styles.small}>
          {notDownloaded
            ? `${these} are only in this window. Download them before you close or reload it.`
            : `${these} stay here until you close or reload this window.`}
        </p>
      )}
      {runs.map((run) => (
        <RunFiles
          key={run.key}
          when={dateTimeLabel(new Date(run.runAt))}
          note={heldRunNote(run)}
          files={run.files.map(({ kind, fileName, url, downloaded }) => ({
            label: FILE_LABELS[kind],
            ...(kind === "keys" && { caveat: KEYS_DOWNLOAD_CAVEAT }),
            fileName,
            href: url,
            onDownload: () => noteHeldFileDownloaded(run.key, kind),
            downloaded,
          }))}
        />
      ))}
      {(holdsRecord || keptRecords.length > 0) && (
        <RecordPurposeNote
          describeContents={
            holdsRecord || keptRecords.some(({ terms }) => terms === undefined)
          }
        />
      )}
      {keptRecords.some(({ terms }) => terms !== undefined) && (
        <p className={styles.small}>{KEPT_TERMS_FILE_NOTE}</p>
      )}
      {onClear !== undefined && (
        <ClearParkedResultsControl
          onClear={onClear}
          holdsFiles={notDownloaded}
        />
      )}
    </div>
  );
}
