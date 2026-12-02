import { Anchor } from "@mantine/core";

import { CopyableCode } from "@components/CopyableCode";
import { PROJECT_SITE_URL } from "@components/projectLinks";
import styles from "@styles/app.module.css";

import {
  CRONTAB_ACCOUNT_NOTE,
  EXCHANGE_FOLDER_PLACEHOLDER,
  INSTALLED_ALCOVE_PLACEHOLDER,
} from "./scheduledRunCommand";
import { PodmanLines } from "./PodmanLines";

import type { ShownScheduledRunLines } from "./managedCronExportModel";

/** The guide's rules for editing the lines: quoting a pasted path, the
 * scheduler's PATH, and the Docker lines' account option. */
const EDITING_SCHEDULED_LINES_DOC_URL = `${PROJECT_SITE_URL}/docs/MANAGED_EXCHANGE#editing-the-scheduled-lines`;

/**
 * The schedule lines of a managed exchange's command-line export: the image's
 * cron and Task Scheduler lines where every path can be mounted, the cron line
 * for an installed Alcove, and what to set in them, with the rest of the rules
 * for editing them in the guide.
 */
export function ScheduledRunLinesView({
  lines,
}: {
  lines: ShownScheduledRunLines;
}) {
  const dockerShown = lines.dockerCronLine !== undefined;
  return (
    <>
      {lines.dockerCronLine !== undefined && (
        <>
          <p className={styles.small}>
            cron (Linux/macOS), {lines.schedule}, running Alcove from its Docker
            image:
          </p>
          <CopyableCode
            code={lines.dockerCronLine}
            ariaLabel="cron schedule line"
          />
        </>
      )}
      {lines.dockerTaskSchedulerLine !== undefined && (
        <>
          <p className={styles.small}>
            Windows Task Scheduler (in PowerShell), {lines.schedule}, running
            Alcove from its Docker image:
          </p>
          <CopyableCode
            code={lines.dockerTaskSchedulerLine}
            ariaLabel="Windows Task Scheduler command"
          />
        </>
      )}
      <p className={styles.small}>
        {dockerShown
          ? "If Alcove is installed on the scheduling machine rather than run " +
            "from its image, cron runs it from the exchange folder:"
          : `cron (Linux/macOS), ${lines.schedule}, running an installed ` +
            "Alcove from the exchange folder:"}
      </p>
      <CopyableCode
        code={lines.installedCronLine}
        ariaLabel="cron schedule line for an installed Alcove"
      />
      <p className={styles.small}>
        Set {EXCHANGE_FOLDER_PLACEHOLDER} to the folder holding the files, and{" "}
        {INSTALLED_ALCOVE_PLACEHOLDER} to where Alcove is installed.{" "}
        {CRONTAB_ACCOUNT_NOTE} For a path with special characters
        {dockerShown && ", and for the Docker lines"}, see{" "}
        <Anchor
          inherit
          href={EDITING_SCHEDULED_LINES_DOC_URL}
          target="_blank"
          rel="noreferrer"
        >
          Editing the scheduled lines
        </Anchor>
        .
      </p>
      <PodmanLines lines={lines} />
      {lines.scheduleNote !== undefined && (
        <p className={styles.small}>{lines.scheduleNote}</p>
      )}
      {lines.bindPathsCaveat !== undefined && (
        <p className={styles.small}>{lines.bindPathsCaveat}</p>
      )}
    </>
  );
}
