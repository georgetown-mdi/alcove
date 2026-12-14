import { CopyableCode } from "@components/CopyableCode";
import styles from "@styles/app.module.css";

import {
  CRONTAB_ACCOUNT_NOTE,
  CRON_PERCENT_NOTE,
  PASTED_TEXT_ESCAPING_NOTE,
} from "@recurring/scheduledRunCommand";
import { OPERATOR_USER_FLAG } from "@psi/containerAccount";
import { PodmanLines } from "@recurring/PodmanLines";
import { sameMachineCredentialStep } from "@psi/managed/recurringHandoff";

import type { HandoffSameMachineLines } from "@jobContract/jobHandoff";

/**
 * The hand-off's commands for a schedule on the console's own machine, as the
 * server composed them: the image over the folders the console mounts,
 * mounted at the same paths, so the working folder's files run as they stand.
 */
export function SameMachineLines({
  lines,
  inputName,
}: {
  lines: HandoffSameMachineLines;
  inputName: string;
}) {
  const { posix, windows, placeholders, volumes, inputFolder, credential } =
    lines;
  return (
    <>
      <h3 className={styles.handoffHeading}>Or schedule it on this machine</h3>
      <p className={styles.small}>
        To run the schedule on the machine the console runs on, use these
        commands instead of copying the files. They mount your folders where the
        console mounts them, so alcove.yaml and .alcove.key run from your
        working folder
        {credential === undefined
          ? " as they are, with no path to change."
          : "."}{" "}
        Each run reads {inputName} from{" "}
        {inputFolder ? "your input folder" : "your working folder"} and writes
        its result and exchange.log to your working folder.
        {placeholders.length > 0 &&
          " The console was started without the location of some folders on " +
            `this machine, so the commands show ${placeholders.join(", ")} ` +
            "in their place. Replace each with that folder's path."}
        {volumes.length > 0 &&
          ` The commands mount the ${volumes.length > 1 ? "volumes" : "volume"} ` +
            `${volumes.join(", ")} as the console does. Keep ` +
            `${volumes.length > 1 ? "them" : "it"} while the schedule runs.`}
      </p>
      {credential !== undefined && (
        <p className={styles.small}>{sameMachineCredentialStep(credential)}</p>
      )}
      {posix !== undefined && (
        <>
          <p className={styles.small}>Linux or macOS, with Docker:</p>
          <CopyableCode
            code={posix.runCommand}
            ariaLabel="exchange command on this machine"
          />
          <p className={styles.small}>cron, daily at 2am:</p>
          <CopyableCode
            code={posix.cronLine}
            ariaLabel="cron schedule line on this machine"
          />
          <PodmanLines lines={posix} />
          <p className={styles.small}>
            {placeholders.length > 0 &&
              `${PASTED_TEXT_ESCAPING_NOTE} ${CRON_PERCENT_NOTE} `}
            {CRONTAB_ACCOUNT_NOTE} If you started the console without{" "}
            {OPERATOR_USER_FLAG}, leave it out of the Docker command and cron
            line, so the run writes files as the console does.
          </p>
        </>
      )}
      {windows !== undefined && (
        <>
          <p className={styles.small}>Windows (in PowerShell):</p>
          <CopyableCode
            code={windows.runCommand}
            ariaLabel="Windows exchange command on this machine"
          />
          <p className={styles.small}>
            Windows Task Scheduler (in PowerShell), daily at 2am:
          </p>
          <CopyableCode
            code={windows.taskSchedulerLine}
            ariaLabel="Windows Task Scheduler command on this machine"
          />
        </>
      )}
    </>
  );
}
