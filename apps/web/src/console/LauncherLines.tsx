import { CopyableCode } from "@components/CopyableCode";
import styles from "@styles/app.module.css";

import {
  LAUNCHER_CRON_NOTE,
  launcherIntro,
  launcherLines,
  launcherNetworkShareNote,
  launcherPastedCredentialNote,
} from "./launcherLinesModel";

import type {
  HandoffKeptCredential,
  HandoffLauncher,
} from "@alcove/console-job-api/jobHandoff";

/**
 * The launcher that started the console, run once by hand and from a
 * scheduler over the same folders. Renders nothing for an input name a
 * command line cannot show.
 */
export function LauncherLines({
  launcher,
  inputName,
  credentialPasted,
  credentialKept,
}: {
  launcher: HandoffLauncher;
  inputName: string;
  credentialPasted: boolean;
  credentialKept?: HandoffKeptCredential;
}) {
  const lines = launcherLines(launcher, inputName);
  if (lines === undefined) return null;
  return (
    <>
      <h3 className={styles.handoffHeading}>Schedule it on this machine</h3>
      <p className={styles.small}>{launcherIntro(inputName)}</p>
      {credentialPasted && (
        <p className={styles.small}>
          {launcherPastedCredentialNote(credentialKept)}
        </p>
      )}
      {lines.platform === "posix" ? (
        <>
          <p className={styles.small}>Run it once:</p>
          <CopyableCode
            code={lines.runCommand}
            ariaLabel="launcher exchange command"
          />
          <p className={styles.small}>cron, daily at 2am:</p>
          <CopyableCode
            code={lines.cronLine}
            ariaLabel="launcher cron schedule line"
          />
          <p className={styles.small}>{LAUNCHER_CRON_NOTE}</p>
        </>
      ) : (
        <>
          <p className={styles.small}>Run it once (in PowerShell):</p>
          <CopyableCode
            code={lines.runCommand}
            ariaLabel="launcher exchange command"
          />
          <p className={styles.small}>
            Windows Task Scheduler (in PowerShell), daily at 2am:
          </p>
          <CopyableCode
            code={lines.taskSchedulerLine}
            ariaLabel="launcher Task Scheduler command"
          />
          {lines.networkShare && (
            <p className={styles.small}>
              {launcherNetworkShareNote(lines.mappedDrive, launcher.volumeName)}
            </p>
          )}
        </>
      )}
      <h3 className={styles.handoffHeading}>Or run it on another machine</h3>
    </>
  );
}
