import { useMemo, useState } from "react";

import { Alert } from "@mantine/core";

import { BusyButton } from "@components/BusyButton";
import { DisclosureSection } from "@components/DisclosureSection";
import { NewTabLink } from "@components/NewTabLink";
import { PROJECT_SITE_URL } from "@components/projectLinks";
import { RunCommandLines } from "@components/RunCommandLines";
import { triggerBlobDownload } from "@components/blobDownload";

import { exportManagedCronFiles } from "@psi/managed/managedExchangeExport";
import { getManagedExchange } from "@psi/managed/managedExchangeStore";

import styles from "@styles/app.module.css";

import {
  RUN_IN_FLIGHT_EXPORT_NOTE,
  defaultRelayLeftOutNote,
  identityFileExportNote,
  invitationRegistrarExportLine,
  managedCronExportPanelState,
  sftpPlaceholderExportNote,
  stunExportLine,
  turnProviderTokenExportNote,
} from "./managedCronExportModel";
import { ScheduledRunLinesView } from "./ScheduledRunLinesView";

import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ShownScheduledRunLines } from "./managedCronExportModel";

/** The key file's custody rules, cited rather than restated here. */
const KEY_FILE_SECURITY_DOC_URL = `${PROJECT_SITE_URL}/docs/SECURITY_DESIGN#key-file-security`;

/**
 * The command-line export panel on a managed exchange's detail surface, beside the
 * backup panel and collapsed until the operator opens it: the files that run a
 * browser-run recurring exchange under `alcove exchange` and the host's own
 * scheduler (docs/MANAGED_EXCHANGE.md, "Exporting to the command line").
 *
 * Downloads `alcove.yaml` (no secret) and `alcove.key` (a plaintext credential)
 * as two separate files rather than one archive, and writes nothing: the stored
 * exchange stays runnable here, and its backup marker is left as it was.
 */
export function ManagedCronExportPanel({
  record,
  runInFlight,
}: {
  record: RunnableManagedExchangeRecord;
  /** Whether a run of this exchange is in flight in any context this browser profile
   * can see -- the host's own run, a second tab's, or the scheduled runtime's. The
   * download stays offered, with a note ({@link RUN_IN_FLIGHT_EXPORT_NOTE}). */
  runInFlight: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const state = useMemo(() => managedCronExportPanelState(record), [record]);
  const invitationRegistrarLine =
    state.kind === "exportable"
      ? invitationRegistrarExportLine(state.composed.connection)
      : undefined;
  const defaultRelayNote =
    state.kind === "exportable"
      ? defaultRelayLeftOutNote(state.composed)
      : undefined;
  const sftpNote = sftpPlaceholderExportNote(record);
  const turnTokenNote = turnProviderTokenExportNote(record);

  function downloadFiles() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    void exportManagedCronFiles(record.id, {
      readRecord: getManagedExchange,
      download: triggerBlobDownload,
    })
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  }

  return (
    <div className={styles.callout}>
      <DisclosureSection
        label="Run this from the command line"
        summary={
          state.kind === "refused"
            ? "Not available for this exchange"
            : undefined
        }
        open={open}
        onToggle={setOpen}
        headingOrder={2}
      >
        {state.kind === "refused" ? (
          <>
            <p className={styles.small}>
              This exchange cannot run from the command line, so there is
              nothing to download here.
            </p>
            <p className={styles.small} style={{ whiteSpace: "pre-line" }}>
              {state.reason}
            </p>
          </>
        ) : (
          <>
            <p className={styles.small}>
              To run this exchange on a schedule from the command line, follow
              these steps and copy the folder to the machine that will run it.
              These are the files the command line runs from, not a backup.
            </p>
            <ol className={styles.handoffSteps}>
              <li>
                <p className={styles.handoffStepLabel}>
                  Download the two files into one folder
                </p>
                <ul className={styles.small}>
                  <li>
                    <span className={styles.mono}>
                      {state.composed.config.fileName}
                    </span>{" "}
                    - the agreed terms and the connection settings, with no
                    secret.
                  </li>
                  <li>
                    <span className={styles.mono}>
                      {state.composed.key.fileName}
                    </span>{" "}
                    - this exchange&apos;s shared secret, in plain text.
                  </li>
                </ul>
                <p className={styles.small}>
                  Keep the key file where only you can read it and never send it
                  unencrypted. See{" "}
                  <NewTabLink inherit href={KEY_FILE_SECURITY_DOC_URL}>
                    Key file security
                  </NewTabLink>
                  .
                </p>
                {sftpNote !== undefined && (
                  <p className={styles.small}>{sftpNote}</p>
                )}
                {turnTokenNote !== undefined && (
                  <p className={styles.small}>{turnTokenNote}</p>
                )}
                {state.composed.signingIdentityFile !== undefined && (
                  <p className={styles.small}>
                    {identityFileExportNote(state.composed.signingIdentityFile)}
                  </p>
                )}
                {failed && (
                  <Alert
                    role="alert"
                    color="error"
                    title="Could not export the command-line files"
                    mb="sm"
                  >
                    This export did not finish, so one or both files may be
                    missing. Check your browser&apos;s downloads and download
                    again.
                  </Alert>
                )}
                <BusyButton mt="sm" onClick={downloadFiles} busy={busy}>
                  Download {state.composed.config.fileName} and{" "}
                  {state.composed.key.fileName}
                </BusyButton>
                {runInFlight && (
                  <p className={styles.small}>{RUN_IN_FLIGHT_EXPORT_NOTE}</p>
                )}
              </li>
              {state.lines.kind === "withheld" ? (
                <li>
                  <p className={styles.handoffStepLabel}>Run it there</p>
                  <p className={styles.small}>{state.lines.notice}</p>
                </li>
              ) : (
                <ShownRunSteps
                  lines={state.lines}
                  fromAgreedSchedule={state.fromAgreedSchedule}
                />
              )}
            </ol>
            <h3 className={styles.handoffHeading}>Before you schedule it</h3>
            <ul className={styles.small}>
              <li>
                {stunExportLine(
                  state.composed.connection,
                  state.composed.config.fileName,
                )}
              </li>
              {defaultRelayNote !== undefined && <li>{defaultRelayNote}</li>}
              {invitationRegistrarLine !== undefined && (
                <li>{invitationRegistrarLine}</li>
              )}
              <li>
                {state.fromAgreedSchedule
                  ? "These files hold no schedule: " +
                    (state.lines.kind === "shown"
                      ? "the cron entry or scheduled task above uses the " +
                        "agreed one."
                      : "set the cron entry or scheduled task to the agreed " +
                        "one.") +
                    " Each run waits for your partner until the window " +
                    "closes, then stops."
                  : "These files hold no schedule: set the cron entry or " +
                    "scheduled task to the window your partner expects."}
              </li>
            </ul>
          </>
        )}
      </DisclosureSection>
    </div>
  );
}

/** The steps after the download where the lines are shown: put the input file
 * in the folder, run the command, and schedule it. */
function ShownRunSteps({
  lines,
  fromAgreedSchedule,
}: {
  lines: ShownScheduledRunLines;
  fromAgreedSchedule: boolean;
}) {
  return (
    <>
      <li>
        <p className={styles.handoffStepLabel}>
          Put your input file in that folder
        </p>
        <p className={styles.small}>
          The command reads input.csv from its folder and writes each result
          there as alcove-results-&lt;time&gt;.csv. Name your file to match, or
          change the name in the command.
        </p>
      </li>
      <li>
        <p className={styles.handoffStepLabel}>Run it there</p>
        {lines.dockerLinesNotice !== undefined && (
          <p className={styles.small}>{lines.dockerLinesNotice}</p>
        )}
        <RunCommandLines lines={lines} ariaLabel="exchange command" />
      </li>
      <li>
        <p className={styles.handoffStepLabel}>
          {fromAgreedSchedule
            ? "Schedule it (set the folder)"
            : "Schedule it (adjust the times and the folder)"}
        </p>
        <ScheduledRunLinesView lines={lines} />
      </li>
    </>
  );
}
