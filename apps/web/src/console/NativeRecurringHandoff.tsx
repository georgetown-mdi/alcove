import { useEffect, useState } from "react";

import { operatorSuppliedText } from "@alcove/untrusted-text/operatorSuppliedText";
import { renderOperatorSuppliedText } from "@alcove/untrusted-text/sanitizeForDisplay";

import { CopyableCode } from "@components/CopyableCode";
import { NewTabLink } from "@components/NewTabLink";
import { PROJECT_SITE_URL } from "@components/projectLinks";
import styles from "@styles/app.module.css";

import { handoffInputName } from "@recurring/scheduledRunCommand";
import { nativeRunLines } from "@recurring/nativeRunLines";
import { readJobRendezvous } from "@psi/jobClient/workInputClient";

import type { JobHandoff } from "@alcove/console-job-api/jobHandoff";
import type { ReactNode } from "react";
import type { ShownNativeRunLines } from "@recurring/nativeRunLines";

const NATIVE_SCHEDULE_DOC_URL = `${PROJECT_SITE_URL}/docs/NATIVE_INSTALL#run-it-on-a-schedule`;

const SCHEDULING_DOC_URL = `${PROJECT_SITE_URL}/docs/CLI#scheduling-the-run`;

/** Whether the working folder is the console's shared folder too, asked only
 * where `wanted`: undefined until the console answers, and false where it does
 * not say so. */
function useSharesWorkingFolder(wanted: boolean): boolean | undefined {
  const [shares, setShares] = useState<boolean>();
  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    void readJobRendezvous().then((rendezvous) => {
      if (!cancelled) setShares(rendezvous?.hasOwnSharedFolder === false);
    });
    return () => {
      cancelled = true;
    };
  }, [wanted]);
  return wanted ? shares : false;
}

/**
 * The recurring hand-off's content on the native Windows install: the
 * installed `alcove` command and the Task Scheduler line, both over the
 * working folder where it is, and what is left for the operator to do.
 */
export function NativeRecurringHandoff({
  handoff,
  workingFolder,
}: {
  handoff: JobHandoff;
  workingFolder: string;
}) {
  const quick = handoff.template.kind === "command";
  const sharesWorkingFolder = useSharesWorkingFolder(
    quick && handoff.channel === "filedrop",
  );
  if (sharesWorkingFolder === undefined) return null;
  const { argv } = handoff.template;
  const lines = nativeRunLines(
    { argv, bindPaths: handoff.bindPaths },
    { workingFolder, sharesWorkingFolder },
  );
  const inputName = handoffInputName(argv);

  return (
    <>
      <p className={styles.small}>
        You can schedule this exchange on this computer. Leave its files where
        they are, in your working folder,{" "}
        <span className={styles.mono}>
          {renderOperatorSuppliedText(operatorSuppliedText(workingFolder))}
        </span>
        .
      </p>
      <ol className={styles.handoffSteps}>
        <li>
          <p className={styles.handoffStepLabel}>
            Replace {inputName} before each run
          </p>
          <p className={styles.small}>
            Each run reads {inputName} in that folder, so save the current data
            there under that name.
          </p>
        </li>
        {lines.kind === "shown" ? (
          <NativeRunSteps
            lines={lines}
            signed={handoff.usedSigningIdentity}
            sftp={handoff.channel === "sftp"}
          />
        ) : (
          <li>
            <p className={styles.handoffStepLabel}>Run and schedule it</p>
            <p className={styles.small}>{lines.notice}</p>
          </li>
        )}
      </ol>
      <h3 className={styles.handoffHeading}>Before you schedule it</h3>
      <ul className={styles.small}>
        {nativeCaveats(handoff).map((caveat) => (
          <li key={caveat}>{caveat}</li>
        ))}
        <li>
          The task runs only while you are signed in to Windows. To change that,
          or if the task does not start, see{" "}
          <NewTabLink inherit href={NATIVE_SCHEDULE_DOC_URL}>
            Run it on a schedule
          </NewTabLink>
          .
        </li>
      </ul>
      <p className={styles.small}>
        To run it on another computer, see{" "}
        <NewTabLink inherit href={SCHEDULING_DOC_URL}>
          Scheduling the run
        </NewTabLink>
        .
      </p>
    </>
  );
}

/** The steps holding the lines: the paths to fill in where there are any, the
 * command, and the task. */
function NativeRunSteps({
  lines,
  signed,
  sftp,
}: {
  lines: ShownNativeRunLines;
  signed: boolean;
  sftp: boolean;
}) {
  const { runCommand, task, placeholders } = lines;
  return (
    <>
      {placeholders.length > 0 && (
        <li>
          <p className={styles.handoffStepLabel}>
            Put your own paths in the lines below
          </p>
          <p className={styles.small}>
            {sftp
              ? "Save each SFTP password or key in a file only you can read. " +
                "In each line below, put that file's full path in place of "
              : "In each line below, put your shared folder's full path in " +
                "place of "}
            <Placeholders paths={placeholders} />. In a path, write a ` before
            each $ or `.
          </p>
        </li>
      )}
      <li>
        <p className={styles.handoffStepLabel}>Check the command</p>
        <p className={styles.small}>
          Each run uses this command. To run it yourself, open PowerShell in
          your working folder and paste it:
        </p>
        <CopyableCode code={runCommand} ariaLabel="exchange command" />
      </li>
      <li>
        <p className={styles.handoffStepLabel}>
          Make the scheduled task (set the time you agreed on with your partner)
        </p>
        {"notice" in task ? (
          <p className={styles.small}>{task.notice}</p>
        ) : (
          <>
            <p className={styles.small}>
              Paste this line in PowerShell, signed in to Windows as you are
              now. It makes a Task Scheduler task that runs the exchange daily
              at 2am. For 2pm, change AddHours(2) to AddHours(14).
            </p>
            <CopyableCode
              code={task.line}
              ariaLabel="Windows Task Scheduler command"
            />
          </>
        )}
        <p className={styles.small}>
          Each run saves its result{signed && " and its signed receipt"} in your
          working folder and adds to exchange.log there.
        </p>
      </li>
    </>
  );
}

function Placeholders({ paths }: { paths: ReadonlyArray<string> }): ReactNode {
  return paths.map((path, index) => (
    <span key={path}>
      {index > 0 && " and "}
      <span className={styles.mono}>{path}</span>
    </span>
  ));
}

/** What to know before scheduling, for the kinds of exchange it applies to. */
function nativeCaveats(handoff: JobHandoff): Array<string> {
  const quick = handoff.template.kind === "command";
  const caveats: Array<string> = [];
  if (quick)
    caveats.push(
      "A quick exchange has no shared secret, so the server or shared folder " +
        "is all that protects it.",
    );
  else if (!handoff.usedKeyFile)
    caveats.push(
      "The shared secret is in the Vault secret that key_store in alcove.yaml " +
        "names. To check that your account can sign in to that Vault, run " +
        "alcove doctor key-store in your working folder.",
    );
  if (!quick && handoff.credentialPasted && !handoff.credentialKept)
    caveats.push(
      "The console did not keep the SFTP password or key you pasted. Save it " +
        "in a file only you can read, and name that file in alcove.yaml.",
    );
  caveats.push(
    "If you already have a task named alcove exchange, put another name after " +
      "-TaskName.",
  );
  return caveats;
}
