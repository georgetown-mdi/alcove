import {
  DownloadRow,
  KEYS_DOWNLOAD_CAVEAT,
  KEYS_DOWNLOAD_LABEL,
  RECEIPT_DOWNLOAD_LABEL,
  RECORD_DOWNLOAD_LABEL,
  RecordPurposeNote,
} from "@exchange/RunSurface";
import { dateTimeLabel } from "@psi/formatting";
import styles from "@styles/app.module.css";

import { ClearParkedResultsControl } from "./ManagedExchangeDetail";
import { heldRunNote } from "./parkedResultsModel";
import { noteHeldFileDownloaded } from "./attendedRuns";

import type { HeldRun } from "./attendedRuns";
import type { RunFileKind } from "@psi/parkedResults";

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

/**
 * The files of earlier runs that only this window holds
 * ({@link ./attendedRuns.ts}), each offered under the label the completion
 * screen gives it, and nothing where there are none. `onClear` adds the clear
 * control, for a page that offers no other.
 */
export function HeldRunFiles({
  runs,
  onClear,
}: {
  runs: ReadonlyArray<HeldRun>;
  onClear?: (() => Promise<void>) | undefined;
}) {
  if (runs.length === 0) return null;
  const notDownloaded = anyNotDownloaded(runs);
  return (
    <div className={styles.callout}>
      <h2 className={styles.calloutLead}>Files from your runs</h2>
      <p className={styles.small}>
        {notDownloaded
          ? "These files are only in this window. Download them before you close or reload it."
          : "These files stay here until you close or reload this window."}
      </p>
      {runs.map((run) => {
        const note = heldRunNote(run);
        const when = dateTimeLabel(new Date(run.runAt));
        return (
          <section key={run.key} aria-label={when}>
            <p className={styles.dlLabel}>{when}</p>
            {note !== undefined && <p className={styles.small}>{note}</p>}
            {run.files.map((file) => (
              <div key={file.kind}>
                <DownloadRow
                  label={FILE_LABELS[file.kind]}
                  {...(file.kind === "keys" && {
                    caveat: KEYS_DOWNLOAD_CAVEAT,
                  })}
                  href={file.url}
                  fileName={file.fileName}
                  onDownload={() => noteHeldFileDownloaded(run.key, file.kind)}
                />
                <span className={styles.small} role="status">
                  {file.downloaded ? "Downloaded" : ""}
                </span>
              </div>
            ))}
          </section>
        );
      })}
      {runs.some((run) => run.files.some(({ kind }) => kind === "record")) && (
        <RecordPurposeNote />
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
