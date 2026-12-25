import { useEffect, useState } from "react";

import { Anchor } from "@mantine/core";

import {
  fetchRecurringHandoff,
  handoffCaveats,
} from "@psi/managed/recurringHandoff";
import { accountSigningKeyPlace } from "@psi/receiptsModel";
import { readJobRendezvous } from "@psi/jobClient/workInputClient";

import { CopyableCode } from "@components/CopyableCode";
import { DisclosureSection } from "@components/DisclosureSection";
import { PROJECT_SITE_URL } from "@components/projectLinks";
import styles from "@styles/app.module.css";

import { HANDOFF_SIGNING_IDENTITY_PLACEHOLDER } from "@alcove/printed-run-commands/handoffBindPaths";
import { alcoveVersion } from "@utils/clientConfig";
import { buildImageReference } from "@alcove/printed-run-commands/dockerRunCommand";
import { useConsoleImage } from "@utils/useConsoleImage";

import {
  CRONTAB_ACCOUNT_NOTE,
  CRON_PERCENT_NOTE,
  EXCHANGE_FOLDER_PLACEHOLDER,
  FOLDER_OWNED_BY_IMAGE_ACCOUNT_NOTE,
  PASTED_TEXT_ESCAPING_NOTE,
  bindPathsCaveat,
  handoffInputName,
  runLines,
} from "@recurring/scheduledRunCommand";
import { PodmanLines } from "@recurring/PodmanLines";
import { RunCommandLines } from "@recurring/RunCommandLines";

import { LauncherLines } from "./LauncherLines";

import type { ImageRegistry } from "@alcove/printed-run-commands/alcoveImage";
import type { JobHandoff } from "@alcove/console-job-api/jobHandoff";
import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";
import type { ScheduledRunSource } from "@alcove/printed-run-commands/dockerRunCommand";
import type { ShownRunLines } from "@recurring/scheduledRunCommand";

/** The full CLI reference the panel points at for the recurring-run details. */
const RECURRING_EXCHANGE_DOC_URL = `${PROJECT_SITE_URL}/docs/CLI#recurring-exchange`;

/**
 * The recurring-run hand-off panel, available on every console server-job seat
 * (invite, accept, Direct, and strand recovery) from job creation onward --
 * collapsed until the run completes, absent on a failed or stopped run. It
 * fetches the job's portable,
 * secret-free hand-off from `GET /api/jobs/:jobId/handoff` and lays out exactly
 * what the operator takes from this prototyped run to a scheduled `alcove`
 * command line: the config or command template (the portable values from this run
 * filled in, machine-specific paths shown as placeholders), the key-file copy step
 * for an invitation run, cron and Windows Task Scheduler examples, and the caveats.
 *
 * It is purely informational and never blocks anything: while the fetch is in
 * flight, or if the hand-off is unavailable (a browser run, a forgotten job, any
 * fetch failure), it renders nothing. `collapsible` renders the same body behind an
 * initially-collapsed disclosure whose toggle is the summary -- the null gate still
 * fires first, so an unavailable hand-off leaves no dangling toggle.
 */
export function RecurringHandoff({
  jobId,
  collapsible = false,
}: {
  jobId: string;
  collapsible?: boolean;
}) {
  // undefined = still loading; null = unavailable (render nothing).
  const [handoff, setHandoff] = useState<JobHandoff | null | undefined>(
    undefined,
  );
  const [defaultKeyPlace, setDefaultKeyPlace] = useState<string>();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void fetchRecurringHandoff(jobId).then((data) => {
      if (!cancelled) setHandoff(data);
    });
    return () => {
      cancelled = true;
    };
  }, [jobId]);

  const copiesSigningKey = handoff?.usedSigningIdentity === true;
  useEffect(() => {
    if (!copiesSigningKey) return;
    let cancelled = false;
    void readJobRendezvous().then((rendezvous) => {
      if (!cancelled)
        setDefaultKeyPlace(
          rendezvous === undefined ? undefined : defaultKeyPlaceIn(rendezvous),
        );
    });
    return () => {
      cancelled = true;
    };
  }, [jobId, copiesSigningKey]);

  // The registry the console's launcher reached, so the lines name an image
  // the scheduling machine's network is known to allow.
  const consoleImage = useConsoleImage();

  if (handoff === undefined || handoff === null || consoleImage === undefined)
    return null;

  const body = (
    <HandoffBody
      handoff={handoff}
      jobId={jobId}
      registry={consoleImage.registry}
      defaultKeyPlace={defaultKeyPlace}
    />
  );

  if (collapsible)
    return (
      <DisclosureSection
        label="Run this on a schedule"
        open={open}
        onToggle={setOpen}
      >
        {body}
      </DisclosureSection>
    );

  return (
    <section
      className={styles.callout}
      aria-labelledby="recurring-handoff-title"
    >
      <h2 id="recurring-handoff-title">Run this exchange on a schedule</h2>
      {body}
    </section>
  );
}

/** Where the console keeps its default signing key, as the copy step's
 * sentence ends. */
function defaultKeyPlaceIn({
  accountSigningIdentity,
}: JobRendezvousConfig): string {
  return accountSigningIdentity === undefined
    ? "in your working folder"
    : `as ${accountSigningKeyPlace(accountSigningIdentity)}`;
}

/** Which key the copy step means: the default, with where the console keeps it
 * once the console has answered, or the file the operator picked. */
function SigningKeyToCopy({
  defaultKeyPlace,
}: {
  defaultKeyPlace: string | undefined;
}) {
  return (
    <>
      This run signs its receipt with the signing key at the location you chose
      on the console: the default one, or the file you picked in your secrets
      folder.
      {defaultKeyPlace !== undefined &&
        ` The console keeps the default one ${defaultKeyPlace}.`}
    </>
  );
}

/** The hand-off's content -- template, schedule snippets, and caveats -- shared by
 * the default expanded panel (under its own heading) and the collapsible
 * disclosure (under the toggle summary). */
function HandoffBody({
  handoff,
  jobId,
  registry,
  defaultKeyPlace,
}: {
  handoff: JobHandoff;
  jobId: string;
  registry: ImageRegistry;
  /** Where the console keeps its default signing key, as the copy step names
   * it, or undefined while the console has not said. */
  defaultKeyPlace: string | undefined;
}) {
  const source: ScheduledRunSource = {
    argv: handoff.template.argv,
    bindPaths: handoff.bindPaths,
    image: buildImageReference(alcoveVersion(), registry),
  };
  const lines = runLines(source);
  const shown = lines.kind === "shown" ? lines : undefined;
  const notice =
    lines.kind === "withheld" ? lines.notice : lines.dockerLinesNotice;
  const inputName = handoffInputName(handoff.template.argv);

  return (
    <>
      <p className={styles.small}>
        This exchange runs here as a prototype. To run the recurring production
        version, run it from the command line with cron (Linux/macOS) or Task
        Scheduler (Windows).{" "}
        {handoff.template.kind === "workingFolder"
          ? "This exchange's settings are in alcove.yaml in your working " +
            "folder, which the steps below have you copy to the machine that " +
            "will run the schedule."
          : "The settings from this run are filled in below; set the file " +
            "paths for the machine that will run the schedule."}
      </p>
      {notice !== undefined && <p className={styles.small}>{notice}</p>}

      {handoff.launcher !== undefined && (
        <LauncherLines
          launcher={handoff.launcher}
          inputName={inputName}
          credentialPasted={handoff.credentialPasted}
          credentialKept={handoff.credentialKept}
        />
      )}

      {handoff.template.kind === "config" ? (
        <ConfigSteps
          yaml={handoff.template.yaml}
          lines={shown}
          inputName={inputName}
          usedKeyFile={handoff.usedKeyFile}
          keyFileBesideConfiguration={handoff.keyFileBesideConfiguration}
          usedSigningIdentity={handoff.usedSigningIdentity}
          defaultKeyPlace={defaultKeyPlace}
          runFolder={jobId}
        />
      ) : handoff.template.kind === "workingFolder" ? (
        <WorkingFolderSteps
          lines={shown}
          inputName={inputName}
          usedSigningIdentity={handoff.usedSigningIdentity}
          defaultKeyPlace={defaultKeyPlace}
        />
      ) : (
        <CommandSteps lines={shown} inputName={inputName} />
      )}

      {shown !== undefined && <ScheduleLines lines={shown} />}
      {shown !== undefined && <PodmanLines lines={shown} />}

      <Caveats
        handoff={handoff}
        dockerLinesShown={
          shown !== undefined && shown.dockerLinesNotice === undefined
        }
      />

      <p className={styles.small}>
        See the{" "}
        <Anchor
          inherit
          href={RECURRING_EXCHANGE_DOC_URL}
          target="_blank"
          rel="noreferrer"
        >
          recurring exchange reference
        </Anchor>{" "}
        for the full command-line details.
      </p>
    </>
  );
}

/** The schedule lines: the image's cron and Task Scheduler lines where every
 * path can be mounted, and the cron line for an installed Alcove. */
function ScheduleLines({ lines }: { lines: ShownRunLines }) {
  const {
    dockerCronLine: cronCommand,
    dockerTaskSchedulerLine: taskSchedulerCommand,
  } = lines;
  const dockerShown = cronCommand !== undefined;
  return (
    <>
      <h3 className={styles.handoffHeading}>
        Schedule it (set the time you agreed on with your partner)
      </h3>
      {cronCommand !== undefined && (
        <>
          <p className={styles.small}>
            cron (Linux/macOS), daily at 2am, running Alcove from its Docker
            image:
          </p>
          <CopyableCode code={cronCommand} ariaLabel="cron schedule line" />
        </>
      )}
      {taskSchedulerCommand !== undefined && (
        <>
          <p className={styles.small}>
            Windows Task Scheduler (in PowerShell), daily at 2am, running Alcove
            from its Docker image:
          </p>
          <CopyableCode
            code={taskSchedulerCommand}
            ariaLabel="Windows Task Scheduler command"
          />
        </>
      )}
      <p className={styles.small}>
        {dockerShown
          ? "If Alcove is installed on the scheduling machine rather than run " +
            "from its image, cron runs it from the exchange folder:"
          : "cron (Linux/macOS), daily at 2am, running an installed Alcove " +
            "from the exchange folder:"}
      </p>
      <CopyableCode
        code={lines.installedCronLine}
        ariaLabel="cron schedule line for an installed Alcove"
      />
      <p className={styles.small}>
        Set {EXCHANGE_FOLDER_PLACEHOLDER} to the folder you saved the files in,
        and /path/to/alcove to where Alcove is installed. The ./ at the end of
        each command is the folder the result goes in: each run writes its
        result there as alcove-results-&lt;time&gt;.csv, with the same time as
        that run&apos;s exchange record alcove-record-&lt;time&gt;.json, and
        adds to exchange.log in that folder. {PASTED_TEXT_ESCAPING_NOTE}{" "}
        {CRON_PERCENT_NOTE} {CRONTAB_ACCOUNT_NOTE}
        {dockerShown &&
          " A scheduled job does not use your shell's PATH, so check that " +
            "/usr/bin/docker is where Docker is installed (command -v docker). " +
            FOLDER_OWNED_BY_IMAGE_ACCOUNT_NOTE}
      </p>
    </>
  );
}

/** The exchange-mode (invitation) steps: save the config, copy the key file, run
 * the exchange command. */
function ConfigSteps({
  yaml,
  lines,
  inputName,
  usedKeyFile,
  keyFileBesideConfiguration,
  usedSigningIdentity,
  defaultKeyPlace,
  runFolder,
}: {
  yaml: string;
  lines: ShownRunLines | undefined;
  inputName: string;
  usedKeyFile: boolean;
  keyFileBesideConfiguration: boolean;
  usedSigningIdentity: boolean;
  defaultKeyPlace: string | undefined;
  /** The name of this run's own folder in the console's working directory. */
  runFolder: string;
}) {
  return (
    <ol className={styles.handoffSteps}>
      <li>
        <p className={styles.handoffStepLabel}>
          Save this as alcove.yaml in a folder on the scheduling machine
        </p>
        <CopyableCode code={yaml} ariaLabel="alcove.yaml configuration" />
      </li>
      <InputStep inputName={inputName} />
      {usedKeyFile && (
        <li>
          <p className={styles.handoffStepLabel}>
            Copy the shared secret into that folder
          </p>
          <p className={styles.small}>
            {keyFileBesideConfiguration
              ? "This run used the .alcove.key beside alcove.yaml in your " +
                "working folder and wrote its new shared secret back to that " +
                "file."
              : "This run writes its shared secret to .alcove.key in the " +
                `folder ${runFolder} in your working folder, ` +
                "which discarding the run deletes."}{" "}
            Copy that file into the same folder as alcove.yaml, readable only by
            you (chmod 600 on Linux/macOS). The secret rotates at each run's
            terms exchange, before any data moves: a run that failed after that
            point has usually rotated it, and a run refused at the terms
            exchange leaves it unchanged. Take your copy from the file as it
            stands after your last run here, never from an earlier one.
          </p>
        </li>
      )}
      {usedSigningIdentity && (
        <li>
          <p className={styles.handoffStepLabel}>
            Copy your signing key into that folder
          </p>
          <p className={styles.small}>
            <SigningKeyToCopy defaultKeyPlace={defaultKeyPlace} /> Copy that
            key&apos;s file to the scheduling machine, readable only by you
            (chmod 600 on Linux/macOS), and set signing.identity_file to where
            you put it - the path in the configuration above is a placeholder.
            Copy it; do not run alcove identity fingerprint there to make a new
            one. That mints a different key with a different fingerprint, and
            your partner has pinned the old one.
          </p>
        </li>
      )}
      {lines !== undefined && (
        <li>
          <p className={styles.handoffStepLabel}>Run the exchange</p>
          <RunCommandLines
            lines={lines}
            ariaLabel="recurring exchange command"
          />
          {usedSigningIdentity && (
            <p className={styles.small}>
              Each scheduled run writes its own timestamped receipt into the
              folder it runs in, beside its result, so the schedule accumulates
              a trail rather than overwriting one file.
            </p>
          )}
        </li>
      )}
    </ol>
  );
}

/** The steps for a run over the working folder's alcove.yaml and .alcove.key,
 * which the CLI keeps current: copy them, and run the exchange command on
 * them. */
function WorkingFolderSteps({
  lines,
  inputName,
  usedSigningIdentity,
  defaultKeyPlace,
}: {
  lines: ShownRunLines | undefined;
  inputName: string;
  usedSigningIdentity: boolean;
  defaultKeyPlace: string | undefined;
}) {
  return (
    <ol className={styles.handoffSteps}>
      <li>
        <p className={styles.handoffStepLabel}>
          Copy alcove.yaml and .alcove.key from your working folder into a
          folder on the scheduling machine
        </p>
        <p className={styles.small}>
          These two files are this exchange&apos;s configuration as your last
          run left it. alcove.yaml holds its settings, and your partner&apos;s
          fingerprint once a run has recorded it. .alcove.key holds the shared
          secret, which each run replaces at its terms exchange, before any data
          moves: a run that failed after that point has usually replaced it, and
          a run refused at the terms exchange leaves it unchanged. Copy both as
          they stand after your last run here, never an earlier copy, and keep
          .alcove.key readable only by you (chmod 600 on Linux/macOS).
        </p>
      </li>
      <InputStep inputName={inputName} />
      {usedSigningIdentity && (
        <li>
          <p className={styles.handoffStepLabel}>
            Copy your signing key to the scheduling machine, outside that folder
          </p>
          <p className={styles.small}>
            <SigningKeyToCopy defaultKeyPlace={defaultKeyPlace} /> Copy that
            key&apos;s file to the scheduling machine, readable only by you
            (chmod 600 on Linux/macOS). In the Docker command and every Docker
            schedule line below, replace {HANDOFF_SIGNING_IDENTITY_PLACEHOLDER}{" "}
            after src= with the real path of that copy, and leave the dst= path
            as it is. Then set signing.identity_file in alcove.yaml to{" "}
            {HANDOFF_SIGNING_IDENTITY_PLACEHOLDER}, the path the command mounts
            it at. If you run an installed Alcove instead, set
            signing.identity_file to the real path of the copy. Copy the key; do
            not run alcove identity fingerprint there to make a new one. That
            mints a different key with a different fingerprint, and your partner
            has pinned the old one.
          </p>
        </li>
      )}
      {lines !== undefined && (
        <li>
          <p className={styles.handoffStepLabel}>Run the exchange</p>
          <RunCommandLines
            lines={lines}
            ariaLabel="recurring exchange command"
          />
          {usedSigningIdentity && (
            <p className={styles.small}>
              Each scheduled run writes its own timestamped receipt into the
              folder it runs in, beside its result, so the schedule accumulates
              a trail rather than overwriting one file.
            </p>
          )}
        </li>
      )}
    </ol>
  );
}

/** The step naming the input file the command reads from the folder. */
function InputStep({ inputName }: { inputName: string }) {
  return (
    <li>
      <p className={styles.handoffStepLabel}>
        Put your input file in that folder as {inputName}
      </p>
      <p className={styles.small}>
        Each run reads {inputName} from the folder, so replace it with the
        current data before the next scheduled run.
      </p>
    </li>
  );
}

/** The zero-setup (Direct) steps: put the input in place and run the single
 * command; no key file. */
function CommandSteps({
  lines,
  inputName,
}: {
  lines: ShownRunLines | undefined;
  inputName: string;
}) {
  return (
    <>
      <ol className={styles.handoffSteps}>
        <li>
          <p className={styles.handoffStepLabel}>
            Make a folder for this exchange on the scheduling machine
          </p>
        </li>
        <InputStep inputName={inputName} />
      </ol>
      {lines !== undefined && (
        <>
          <h3 className={styles.handoffHeading}>
            Run this command on the scheduling machine
          </h3>
          <RunCommandLines
            lines={lines}
            ariaLabel="recurring quick exchange command"
          />
        </>
      )}
      <p className={styles.small}>
        A quick exchange has no shared secret, so the server or shared folder is
        all that protects it. It infers the linkage terms from your file on each
        run, so there is no key file to copy. To save a configuration, with the
        server&apos;s host-key fingerprint, for later alcove exchange runs, add
        --save the first time you run it.
      </p>
    </>
  );
}

/** The all-modes caveats ({@link handoffCaveats}), and the paths the Docker
 * lines mount when they are shown. */
function Caveats({
  handoff,
  dockerLinesShown,
}: {
  handoff: JobHandoff;
  dockerLinesShown: boolean;
}) {
  const caveats = handoffCaveats(handoff);
  if (dockerLinesShown && handoff.bindPaths.length > 0)
    caveats.push(bindPathsCaveat(handoff.bindPaths));
  return (
    <>
      <h3 className={styles.handoffHeading}>Before you schedule it</h3>
      <ul className={styles.small}>
        {caveats.map((caveat) => (
          <li key={caveat}>{caveat}</li>
        ))}
      </ul>
    </>
  );
}
