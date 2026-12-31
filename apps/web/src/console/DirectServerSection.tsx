import { useId } from "react";

import { Alert, Button, Group, Radio, Stack, Text } from "@mantine/core";
import { IconAlertCircle, IconAlertTriangle } from "@tabler/icons-react";

import {
  SPLIT_PAIR_RETAIN_LOCKED_REASON,
  exchangeFilesProblems,
  withRequiredRetain,
} from "@exchange/exchangeFilesModel";
import {
  consoleSharedFolder,
  consoleSharedFolderPair,
} from "@psi/sharedFolderWords";
import { ExchangeFilesCard } from "@exchange/ExchangeFilesCard";
import { SpokenAlert } from "@components/SpokenAlert";
import { runDiagnosticsProblems } from "@psi/runDiagnosticsModel";

import styles from "@styles/app.module.css";

import {
  FILEDROP_CONNECTION_TUNING,
  SFTP_CONNECTION_TUNING,
  connectionTuningProblems,
} from "./connectionTuningModel";
import {
  SPLIT_RETAIN_REQUIRED_TITLE,
  splitRendezvousRetainProblem,
} from "./filedropRendezvousChoice";
import {
  SharedFolderExposureAnnouncement,
  SharedFolderExposureNotice,
} from "./SharedFolderExposureNotice";
import { ConnectionTuningCard } from "./ConnectionTuningCard";
import { RunDiagnosticsCard } from "./RunDiagnosticsCard";
import { SftpConnectionCard } from "./SftpConnectionCard";
import { directServerBlockedReason } from "./directExchangeModel";
import { quickExchangeSftpRefusal } from "./quickExchangeSftpRefusal";

import type { ConnectionTuningDraft } from "./connectionTuningModel";
import type { DirectTransport } from "./directExchangeModel";
import type { ExchangeFilesDraft } from "@exchange/exchangeFilesModel";
import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";
import type { RunDiagnosticsDraft } from "@psi/runDiagnosticsModel";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";

/**
 * The direct-exchange server step: choose the agreed transport, then author (or
 * confirm) the server both parties settled on out of band. SFTP is authored
 * free-hand -- inviter-style, never prefilled from a partner locator (a direct
 * exchange has no invitation) -- through the shared {@link SftpConnectionCard},
 * with the save-a-file affordance dropped since this flow always runs on the
 * console. Filedrop runs through the console's configured rendezvous mount and
 * is offered only when one is mounted.
 *
 * The host-key fingerprint is captured and pinned here, in the SFTP authoring form,
 * exactly as the inviter path does -- it is not folded into the trust affirmation on
 * the confirm screen, since the fingerprint pin is where the real host-key defense
 * lives.
 */
export function DirectServerSection({
  transport,
  onTransport,
  sftpConnection,
  rendezvous,
  exchangeFiles,
  separateFolders,
  onExchangeFiles,
  connectionTuning,
  onConnectionTuning,
  runDiagnostics,
  onRunDiagnostics,
  onAuthorConnection,
  onClearConnection,
  onContinue,
  onBack,
}: {
  transport: DirectTransport;
  onTransport: (transport: DirectTransport) => void;
  /** The console's authored SFTP connection, or null when none is set up yet. */
  sftpConnection: SftpConnectionProjection | null;
  /** The console's rendezvous mount, or undefined before it resolves. */
  rendezvous: JobRendezvousConfig | undefined;
  /** The operator's file-handling choices, authored here because both parties
   * settle them out of band alongside the server itself. */
  exchangeFiles: ExchangeFilesDraft;
  /** Whether the SFTP connection reads from one folder and writes to another,
   * which turns keeping every exchange file on for the run, `exchangeFiles`
   * keeping the operator's own choice. */
  separateFolders: boolean;
  onExchangeFiles: (draft: ExchangeFilesDraft) => void;
  /** The operator's connection-tuning choices, authored here for the same reason
   * the file-handling ones are. */
  connectionTuning: ConnectionTuningDraft;
  onConnectionTuning: (draft: ConnectionTuningDraft) => void;
  /** The operator's per-run diagnostic and recovery choices. Authored here, with
   * the other pre-run cards, because the sweep is a decision about the very
   * directory this step determines. */
  runDiagnostics: RunDiagnosticsDraft;
  onRunDiagnostics: (draft: RunDiagnosticsDraft) => void;
  onAuthorConnection: (connection: SftpConnectionProjection) => void;
  onClearConnection: () => void;
  onContinue: () => void;
  onBack: () => void;
}) {
  const blockedReasonId = useId();
  const rendezvousConfigured = rendezvous?.configured === true;
  const sharedFolderProblem = rendezvous?.problem;
  const onWindows = rendezvous?.onWindows === true;
  const sftpReady = sftpConnection != null;
  const transportReady =
    transport === "sftp" ? sftpReady : rendezvousConfigured;
  // The SFTP session mode applies only where a session exists, so the tuning card
  // withholds it on the shared-directory transport.
  const tuningCapabilities =
    transport === "sftp" ? SFTP_CONNECTION_TUNING : FILEDROP_CONNECTION_TUNING;
  // The console's two mounts are provisioning the operator never authors here,
  // so the split precondition is asked at the step's exit, where the mounts and
  // the retain choice are both known.
  const splitDirectoryProblem =
    transport === "filedrop"
      ? splitRendezvousRetainProblem(rendezvous, exchangeFiles.retainFiles)
      : undefined;
  // A value either card's run would refuse is a form problem here, on the step
  // that authors it, rather than a run that fails at rendezvous. The two cards
  // block separately so the sentence below names the one to open.
  const blockedReason = directServerBlockedReason({
    transport,
    transportReady,
    sharedFolderProblem,
    exchangeFilesProblems: exchangeFilesProblems(
      withRequiredRetain(exchangeFiles, separateFolders),
    ),
    connectionTuningProblems: connectionTuningProblems(
      connectionTuning,
      tuningCapabilities,
    ),
    runDiagnosticsProblems: runDiagnosticsProblems(runDiagnostics),
    splitDirectoryBlocked: splitDirectoryProblem !== undefined,
  });
  const canContinue = blockedReason === undefined;
  // The SFTP card states job create's refusal of a saved connection; the step
  // offers no way toward a run it would refuse.
  const connectionRefused =
    transport === "sftp" &&
    quickExchangeSftpRefusal(sftpConnection) !== undefined;

  return (
    <Stack gap="lg">
      <div>
        <h1 tabIndex={-1}>The agreed server</h1>
        <Text size="sm" c="dimmed">
          You and your partner agreed on a server out of band. Set it up here;
          your partner sets up the same server on their own console.
        </Text>
      </div>

      <Radio.Group
        label="How the exchange connects"
        value={transport}
        onChange={(value) =>
          onTransport(value === "filedrop" ? "filedrop" : "sftp")
        }
      >
        <Stack gap="xs" mt="xs">
          <Radio value="sftp" label="An SFTP server" />
          <Radio
            value="filedrop"
            disabled={!rendezvousConfigured}
            label={
              rendezvousConfigured
                ? "A shared folder on this console"
                : sharedFolderProblem !== undefined
                  ? "A shared folder (this console's shared folders cannot be used)"
                  : "A shared folder (no shared folder is mounted on this console)"
            }
            description={transport === "sftp" ? sharedFolderProblem : undefined}
          />
        </Stack>
      </Radio.Group>

      <SharedFolderExposureAnnouncement
        chosen={transport === "filedrop"}
        rendezvous={rendezvous}
      />
      {transport === "sftp" ? (
        <SftpConnectionCard
          connection={sftpConnection}
          onWindows={onWindows}
          probeCeremony="direct"
          directExchange
          onAuthored={onAuthorConnection}
          onCleared={onClearConnection}
        />
      ) : rendezvousConfigured ? (
        <>
          <Text size="sm">
            {/* Named only where the console can name the shared folder: a mount
                point names the container's layout, not the operator's folder. */}
            {rendezvous.split === true ? (
              <>
                Runs through {consoleSharedFolderPair(onWindows)}: it reads your
                partner&apos;s files out of one and writes yours into the other.{" "}
                {rendezvous.folderName !== undefined &&
                rendezvous.outboundFolderName !== undefined ? (
                  <>
                    You read from{" "}
                    <span className={styles.mono}>{rendezvous.folderName}</span>{" "}
                    and write to{" "}
                    <span className={styles.mono}>
                      {rendezvous.outboundFolderName}
                    </span>
                    .{" "}
                  </>
                ) : null}
                Point your partner&apos;s console at the same two folders, the
                other way round.
              </>
            ) : (
              <>
                {rendezvous.folderName === undefined ? (
                  <>Runs through {consoleSharedFolder(onWindows)}.</>
                ) : (
                  <>
                    Runs through the shared folder{" "}
                    <span className={styles.mono}>{rendezvous.folderName}</span>{" "}
                    on this console.
                  </>
                )}{" "}
                Point your partner&apos;s console at the same shared folder.
              </>
            )}
          </Text>
          <SharedFolderExposureNotice
            rendezvous={rendezvous}
            mintsInvitation={false}
          />
        </>
      ) : (
        <Alert
          role="note"
          color="info"
          icon={<IconAlertCircle aria-hidden />}
          title={
            sharedFolderProblem !== undefined
              ? "The shared folders cannot be used"
              : "No shared folder is mounted"
          }
        >
          {/* The console's own reason wins where it has one: an incoherent
              pair of mounts reports itself unconfigured, and the generic
              sentence would send an operator who already mounted two folders to
              add a third. */}
          {sharedFolderProblem ??
            "This console has no shared folder mounted, so a shared-folder exchange cannot run here. Choose SFTP, or mount a shared folder and start the console again."}
        </Alert>
      )}

      <ExchangeFilesCard
        draft={exchangeFiles}
        retainRequiredReason={
          separateFolders ? SPLIT_PAIR_RETAIN_LOCKED_REASON : undefined
        }
        onChange={onExchangeFiles}
      />

      <ConnectionTuningCard
        draft={connectionTuning}
        capabilities={tuningCapabilities}
        onChange={onConnectionTuning}
      />

      <RunDiagnosticsCard draft={runDiagnostics} onChange={onRunDiagnostics} />

      {splitDirectoryProblem !== undefined && (
        <SpokenAlert
          color="error"
          icon={<IconAlertTriangle aria-hidden />}
          title={SPLIT_RETAIN_REQUIRED_TITLE}
        >
          {splitDirectoryProblem}
        </SpokenAlert>
      )}

      <Group>
        {!connectionRefused && (
          <Button
            className={styles.wrapLabel}
            onClick={onContinue}
            disabled={!canContinue}
            aria-describedby={canContinue ? undefined : blockedReasonId}
          >
            Continue to confirm and start
          </Button>
        )}
        <Button variant="default" onClick={onBack}>
          Back
        </Button>
      </Group>
      {/* Mounted whether or not it currently has content, so a reason that
          appears mid-session is an empty -> non-empty transition assistive tech
          announces, rather than a region mounting with its text already set. */}
      <Text id={blockedReasonId} size="sm" c="dimmed" role="status">
        {connectionRefused ? undefined : blockedReason}
      </Text>
    </Stack>
  );
}
