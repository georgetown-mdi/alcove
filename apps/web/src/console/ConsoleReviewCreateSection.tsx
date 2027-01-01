import { useState } from "react";

import {
  availableTransports,
  transportChooserCopy,
} from "@psi/transportChooser";
import {
  receiptsHold,
  receiptsProblems,
  signingIdentityDivergence,
  signingKeyInUse,
} from "@psi/receiptsModel";
import { MAKING_SIGNING_KEY } from "@psi/browserSigning";
import { runDiagnosticsProblems } from "@psi/runDiagnosticsModel";
import { runsInPlace } from "@alcove/console-job-api/intentSchemas";

import {
  ReviewCreateSection,
  useTermsIdentity,
} from "@exchange/ReviewCreateSection";
import {
  SPLIT_PAIR_RETAIN_LOCKED_REASON,
  exchangeFilesProblems,
  withRequiredRetain,
} from "@exchange/exchangeFilesModel";
import {
  invitationTransport,
  reviewCreateKeptControls,
} from "@exchange/keptConfigurationSettingsModel";
import { BusyButton } from "@components/BusyButton";
import { CREATE_INVITATION_LABEL } from "@psi/inviterModel";
import { ExchangeFilesCard } from "@exchange/ExchangeFilesCard";

import styles from "@styles/app.module.css";

import {
  COORDINATION_SERVER_LOADING,
  COORDINATION_SERVER_MISSING,
} from "./signalingServerModel";
import {
  ConfigurationSaveWarnings,
  EditedTermsNotice,
} from "./MountedConfigurationCard";
import {
  OPENED_EXCHANGE_CONTINUES,
  OPENED_EXCHANGE_RUNS_IN_PLACE,
  OPENED_SIGNALING_SERVER_UNREADABLE,
  SAVE_CONFIGURATION_LABEL,
  START_OPENED_EXCHANGE_LABEL,
  configurationNotSavedLine,
  configurationSavedLine,
} from "./mountedConfiguration";
import {
  OpenedSharedFolderExposureNotice,
  SharedFolderExposureAnnouncement,
  SharedFolderExposureNotice,
} from "./SharedFolderExposureNotice";
import {
  connectionTuningCapabilitiesFor,
  connectionTuningProblems,
} from "./connectionTuningModel";
import { ConnectionTuningCard } from "./ConnectionTuningCard";
import { KeptConfigurationSettings } from "./KeptConfigurationSettings";
import { OpenedSftpConnection } from "./OpenedSftpConnection";
import { ReceiptsCard } from "./ReceiptsCard";
import { ReopenConfigurationButton } from "./ReopenConfigurationButton";
import { RunDiagnosticsCard } from "./RunDiagnosticsCard";
import { SftpConnectionCard } from "./SftpConnectionCard";
import { SharedSigningKeyWarning } from "./SharedSigningKeyWarning";
import { SignalingServerCard } from "./SignalingServerCard";
import { splitRendezvousRetainProblem } from "./filedropRendezvousChoice";

import type {
  DisclosedSftpServer,
  OpenedChannel,
} from "@alcove/console-job-api/disclosedConfiguration";
import type {
  EditedTermsWarning,
  InPlaceSigningIdentityShown,
} from "./mountedConfiguration";
import type {
  ReceiptsDraft,
  ReceiptsPartnerFingerprint,
} from "@psi/receiptsModel";
import type {
  ReviewCreateGates,
  ReviewCreateStep,
} from "@exchange/ReviewCreateSection";
import type { AskSharedSigningKeys } from "./SharedSigningKeyWarning";
import type { ConfigurationSaveAction } from "./useOpenedConfiguration";
import type { ConnectionTuningDraft } from "./connectionTuningModel";
import type { ExchangeFilesDraft } from "@exchange/exchangeFilesModel";
import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";
import type { KeptConfigurationView } from "@exchange/keptConfigurationSettingsModel";
import type { OpenedSftpEditing } from "./OpenedSftpConnection";
import type { ReactNode } from "react";
import type { RunDiagnosticsDraft } from "@psi/runDiagnosticsModel";
import type { SftpConnectionFormValues } from "./sftpConnectionForm";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";
import type { SignalingServerProjection } from "@alcove/console-job-api/signalingServer";
import type { StatedTerms } from "@psi/inviterModel";
import type { TermsSaveAndMakeAction } from "./MountedConfigurationCard";
import type { Transport } from "@psi/transportChooser";

/**
 * The console's review step: {@link ReviewCreateSection} with the connection
 * its server runs over, the run's settings cards, and what it shows of a
 * configuration open from the working folder. Choosing SFTP shows the
 * authored connection's locator under the card: the exchange runs here
 * through that connection, and the connection material stays on the console.
 * WebRTC runs here through the coordination server set under its card.
 */
export function ConsoleReviewCreateSection({
  sftpConnection,
  signalingServer,
  onSignalingServer,
  openedChannel,
  openedSftpServer,
  openedSftpEditing,
  openedSharedFolderHoldsWorkingFolder = false,
  openedSharedFolderHoldsKeyFolder = false,
  configurationGeneration,
  askSharedSigningKeys,
  sharedFolderStops,
  openedCoordinationServer,
  openedRelayBlocked = false,
  loadedSftpForm,
  runWithheld,
  configurationBusy,
  configurationCheck,
  continuesOpenedExchange = false,
  editedTermsWarning,
  termsSaveAndMake,
  termsUpdateOffer,
  openedCredentials,
  connectionSettingsHeld,
  rendezvous,
  exchangeFiles,
  separateFolders = false,
  onExchangeFiles,
  connectionTuning,
  onConnectionTuning,
  runDiagnostics,
  onRunDiagnostics,
  receipts,
  inPlaceSigningIdentity,
  partnerFingerprint,
  onReceipts,
  onAuthorConnection,
  onClearConnection,
  configurationSave,
  startSaveWarnings,
  otherSettings,
  otherSettingsBlocked = false,
  keptConfiguration,
  ...step
}: ReviewCreateStep & {
  /** The effective SFTP connection locator, fetched once (and updated when
   * the operator authors or clears one); undefined before the fetch resolves,
   * null when none is effective. */
  sftpConnection: SftpConnectionProjection | null | undefined;
  /** The coordination server a WebRTC run connects through, as the console
   * holds it: undefined before the fetch resolves, null when none is
   * set. */
  signalingServer?: SignalingServerProjection | null;
  /** The operator set or cleared the coordination server. */
  onSignalingServer?: (server: SignalingServerProjection | null) => void;
  /** The channel of a configuration open from the mounted folder, the only
   * transport offered while it is open; a webrtc or sftp one runs in place.
   * Undefined where none is open. */
  openedChannel?: OpenedChannel;
  /** The SFTP server an opened sftp configuration names, any unsaved edit of
   * it included, shown in place of the connection card, since its run connects
   * there whatever the console holds. */
  openedSftpServer?: DisclosedSftpServer;
  /** That connection's edit; absent where the page saves none. */
  openedSftpEditing?: OpenedSftpEditing;
  /** Whether a shared folder an opened filedrop configuration names is or
   * holds the working folder, as the console judged it; its run is warned
   * of before Start. */
  openedSharedFolderHoldsWorkingFolder?: boolean;
  /** Whether one of those folders is or holds the folder of the console's
   * default signing key, which the receipts card warns of. */
  openedSharedFolderHoldsKeyFolder?: boolean;
  /** Passed to {@link SharedSigningKeyWarning}, which asks again when it
   * changes. */
  configurationGeneration?: number;
  /** Passed to it too: how it asks. */
  askSharedSigningKeys?: AskSharedSigningKeys;
  /** Counts the starts stopped over what was found of a changed shared
   * folder, each of which opens {@link ReceiptsCard}. */
  sharedFolderStops?: number;
  /** The coordination server that configuration names and its relays
   * (`OpenedCoordinationServer`), shown in place of the console's own server,
   * which its run does not use. Absent where it names none that can be
   * read. */
  openedCoordinationServer?: ReactNode;
  /** Its relay fields hold a value a save cannot send. */
  openedRelayBlocked?: boolean;
  /** The connection form a configuration opened from the mounted folder seeds,
   * forwarded to the SFTP card for the case where no connection is authored yet. */
  loadedSftpForm?: SftpConnectionFormValues;
  /** Why the configuration opened from the mounted folder withholds the run,
   * undefined where nothing withholds it (`runWithheldReason`). */
  runWithheld?: string;
  /** Why the start waits for the console to finish with the configuration,
   * undefined where it does not. */
  configurationBusy?: string | undefined;
  /** What `alcove check` found in the opened configuration
   * (`ConfigurationCheckNotice`). */
  configurationCheck?: ReactNode;
  /** Whether the run continues the exchange the opened configuration set up,
   * under the key file beside it, so the start action makes no invitation. */
  continuesOpenedExchange?: boolean;
  /** The warning that the opened configuration's terms were changed here,
   * which the partner does not hold (`editedTermsWarning`). Undefined where
   * there is nothing to warn of. */
  editedTermsWarning?: EditedTermsWarning;
  /** The offer to make a terms update from the opened configuration, shown
   * beneath that warning; absent where it is not offered. */
  termsUpdateOffer?: ReactNode;
  /** The prompts for the credentials an opened sftp configuration names that
   * the run cannot read, shown under the server it names. */
  openedCredentials?: ReactNode;
  /** The edited-terms warning's action that saves the steps' terms and then
   * makes a terms update, shown where the warning offers it. */
  termsSaveAndMake?: TermsSaveAndMakeAction;
  /** Why the file-handling and connection-tuning cards take no edits, standing
   * in for them: the opened configuration's connection block is saved as the
   * file states it (`connectionSettingsHeldNotice`). Undefined where the
   * cards edit the run's connection. */
  connectionSettingsHeld?: string;
  /** The console's rendezvous provisioning, or undefined before it
   * resolves. The filedrop card runs here when it reports a mount and renders
   * disabled with the console's own reason when it does not; a split pair also
   * brings the retain-mode precondition into this step's create gate. */
  rendezvous: JobRendezvousConfig | undefined;
  /** The operator's file-handling choices for a file-sync run. */
  exchangeFiles: ExchangeFilesDraft;
  /** Whether the SFTP connection set up here reads from one folder and writes
   * to another, which turns keeping every exchange file on for the run and
   * fixes that control, `exchangeFiles` keeping the operator's own choice. */
  separateFolders?: boolean;
  onExchangeFiles: (draft: ExchangeFilesDraft) => void;
  /** The operator's connection-tuning choices for the same run, offered on the
   * same transports as the file-handling card. */
  connectionTuning: ConnectionTuningDraft;
  onConnectionTuning: (draft: ConnectionTuningDraft) => void;
  /** The operator's per-run diagnostic and recovery choices for the same run,
   * offered on the same transports the two cards above are. */
  runDiagnostics: RunDiagnosticsDraft;
  onRunDiagnostics: (draft: RunDiagnosticsDraft) => void;
  /** The operator's receipt-signing and retention choices for the same run,
   * offered on the same transports the three cards above are. */
  receipts: ReceiptsDraft;
  /** The identity a signed run of an opened configuration in place signs
   * with, which the receipts card shows. */
  inPlaceSigningIdentity?: InPlaceSigningIdentityShown;
  /** The partner fingerprint the run holds from the opened configuration,
   * which the receipts card shows. */
  partnerFingerprint?: ReceiptsPartnerFingerprint;
  onReceipts: (draft: ReceiptsDraft) => void;
  /** An in-app authored connection landed (its credential-free projection). */
  onAuthorConnection: (connection: SftpConnectionProjection) => void;
  /** The operator cleared the authored connection. */
  onClearConnection: () => void;
  /** The save of the settings these steps edit into the opened
   * configuration's file, undefined where it is not offered. */
  configurationSave?: ConfigurationSaveAction | undefined;
  /** What the save of a start that then failed warned of. */
  startSaveWarnings?: ReadonlyArray<string>;
  /** The opened configuration's settings no card here edits
   * (`OtherSettingsCard`). */
  otherSettings?: ReactNode;
  /** One of them holds a value a save cannot send. */
  otherSettingsBlocked?: boolean;
  /** What the page read of an `alcove.yaml` in the console's working
   * folder, which an invitation made here is made over: its settings stand
   * in for the transport choice, the connection cards, and the run settings
   * cards. Undefined where the folder holds none. */
  keptConfiguration?: KeptConfigurationView;
  /** The opened configuration's terms, which the proposal restates in place of
   * the steps' while the steps leave them unchanged. */
  openedTerms?: StatedTerms;
}) {
  const { editor, problems, minting } = step;
  const [makingSigningKey, setMakingSigningKey] = useState(false);
  const termsIdentity = useTermsIdentity(editor);
  const sftpConfigured = sftpConnection != null;
  const rendezvousConfigured = rendezvous?.configured === true;
  const available = availableTransports(
    true,
    sftpConfigured,
    rendezvousConfigured,
    false,
    openedChannel,
    rendezvous?.hasOwnSharedFolder === true,
  );
  const openedRunsInPlace =
    openedChannel !== undefined && runsInPlace(openedChannel);
  // An opened configuration makes no invitation, whether this step runs it or
  // withholds the run, so the step offers no invitation duration.
  const makesInvitation = !continuesOpenedExchange && runWithheld === undefined;
  const transport = invitationTransport({
    kept: keptConfiguration,
    chosen: editor.transport,
    fallback: available.defaultTransport,
  });
  const disabledFor = (candidate: Transport): boolean =>
    available.options.find((option) => option.transport === candidate)
      ?.disabled === true;
  const sftpDisabled = disabledFor("sftp");
  const webrtcDisabled = disabledFor("webrtc");
  const sftpAuthoringRequired =
    available.options.find((option) => option.transport === "sftp")
      ?.authoringRequired === true;
  const chooserCopy = transportChooserCopy(
    true,
    sftpConfigured,
    rendezvousConfigured,
    false,
    {
      ...(rendezvous?.split === true ? { split: true } : {}),
      ...(rendezvous?.problem !== undefined
        ? { problem: rendezvous.problem }
        : {}),
      ...(rendezvous?.onWindows === true ? { onWindows: true } : {}),
    },
    openedChannel,
  );
  // An sftp exchange chosen to run here cannot be created until a connection is
  // set up: block the seal and say so, rather than minting a code with no
  // rendezvous.
  const connectionAuthoringIncomplete =
    transport === "sftp" && sftpAuthoringRequired;
  // Likewise a WebRTC exchange with no coordination server to name.
  // A run of an opened configuration in place dials the server its file names,
  // whatever the console holds.
  const showsOpenedServer =
    openedRunsInPlace && transport === "webrtc" && !webrtcDisabled;
  // A run of an opened sftp configuration connects to the server its file
  // names, so that server is shown in place of the connection card.
  const shownSftpServer =
    openedChannel === "sftp" && transport === "sftp" && !sftpDisabled
      ? openedSftpServer
      : undefined;
  // A run of an opened filedrop configuration uses the folders its file
  // names, not the ones mounted on this console.
  const runsOpenedSharedFolders =
    openedChannel === "filedrop" && transport === "filedrop";
  const coordinationServerUnset =
    transport !== "webrtc" || webrtcDisabled
      ? undefined
      : showsOpenedServer
        ? openedCoordinationServer === undefined
          ? OPENED_SIGNALING_SERVER_UNREADABLE.message
          : undefined
        : signalingServer === undefined
          ? COORDINATION_SERVER_LOADING
          : signalingServer === null
            ? COORDINATION_SERVER_MISSING
            : undefined;
  // A card disabled after it was chosen, as by opening a configuration on
  // another channel, holds the create with the card's own reason.
  const transportCardDisabled = !disabledFor(transport)
    ? undefined
    : {
        browser: chooserCopy.browserDescription,
        sftp: chooserCopy.sftpDescription,
        filedrop: chooserCopy.filedropDescription,
        webrtc: chooserCopy.webrtcDescription,
      }[transport];
  // An invitation made over a kept alcove.yaml takes that file's transport,
  // connection, and settings, so the file's values stand in for their
  // controls and nothing is held back on them.
  const {
    kept,
    controls,
    connectionIncomplete,
    coordinationServerHeld,
    transportUnavailable,
  } = reviewCreateKeptControls({
    keptConfiguration,
    makesInvitation,
    connectionIncomplete: connectionAuthoringIncomplete,
    coordinationServerHeld: coordinationServerUnset,
    transportUnavailable: transportCardDisabled,
    rendezvous,
  });
  // The console conducts the run, so its settings cards are offered here.
  const consoleRun =
    transport !== "browser" &&
    available.options.find((option) => option.transport === transport)
      ?.runMode === "server-job";
  const exchangeFilesOffered = consoleRun && controls;
  // A WebRTC run has no folder whose files these settings handle.
  const fileSyncRun = exchangeFilesOffered && transport !== "webrtc";
  const connectionSettingsEditable =
    exchangeFilesOffered && connectionSettingsHeld === undefined;
  const retainRequiredReason = separateFolders
    ? SPLIT_PAIR_RETAIN_LOCKED_REASON
    : undefined;
  // A combination the library refuses is a form problem here, before the
  // invitation is sealed, rather than a job that fails at composition or at
  // rendezvous.
  const refusedFileHandling =
    fileSyncRun && connectionSettingsEditable
      ? exchangeFilesProblems(
          withRequiredRetain(exchangeFiles, separateFolders),
        )
      : [];
  const receiptsHeldOn = exchangeFilesOffered
    ? receiptsHold(receipts, termsIdentity, makingSigningKey)
    : undefined;
  const identityDivergence = exchangeFilesOffered
    ? receiptsHeldOn === "making-key"
      ? MAKING_SIGNING_KEY
      : signingIdentityDivergence(receipts, termsIdentity)
    : undefined;
  const tuningCapabilities = connectionTuningCapabilitiesFor(transport);
  const refusedTuning = connectionSettingsEditable
    ? connectionTuningProblems(connectionTuning, tuningCapabilities)
    : [];
  // The rendezvous and the retain-mode toggle are decided in separate places, so
  // a console provisioned with two filedrop mounts can outlive the retain
  // choice it required: hold the create here, where both are known, rather than
  // minting a partner-facing accept kit for a rendezvous the run would then
  // refuse. Separate folders on SFTP turn retain mode on themselves
  // (`separateFolders`). An opened filedrop file's own folder pair is the
  // file's, which the save refuses to leave without retain mode.
  const splitDirectoryProblem =
    !fileSyncRun || runsOpenedSharedFolders || transport === "sftp"
      ? undefined
      : splitRendezvousRetainProblem(rendezvous, exchangeFiles.retainFiles);
  const gates: ReviewCreateGates = {
    runWithheld,
    configurationBusy,
    transportUnavailable,
    connectionIncomplete,
    hostedSftpHeld: undefined,
    coordinationServerHeld,
    connectionSettingsBlocked: false,
    allowedRelaysBlocked: false,
    openedRelayBlocked,
    splitDirectoryProblem,
    exchangeFilesProblems: refusedFileHandling,
    connectionTuningProblems: refusedTuning,
    runDiagnosticsProblems: fileSyncRun
      ? runDiagnosticsProblems(runDiagnostics)
      : [],
    receiptsProblems:
      receiptsHeldOn === "settings"
        ? receiptsProblems(receipts, termsIdentity)
        : [],
    otherSettingsBlocked,
    signingIdentityDivergence: identityDivergence,
  };
  const saveState = configurationSave?.state;
  const saveReopenRefused =
    saveState?.status === "saved" && saveState.reopenRefusal !== undefined;
  return (
    <ReviewCreateSection
      {...step}
      transport={transport}
      available={available}
      chooserCopy={chooserCopy}
      gates={gates}
      makesInvitation={makesInvitation}
      continuesOpenedExchange={continuesOpenedExchange}
      signsReceipt={exchangeFilesOffered && receipts.mode === "certificate"}
      createLabel={
        makesInvitation ? CREATE_INVITATION_LABEL : START_OPENED_EXCHANGE_LABEL
      }
      transportSettings={
        <>
          {shownSftpServer !== undefined && (
            <OpenedSftpConnection
              server={shownSftpServer}
              onWindows={rendezvous?.onWindows === true}
              {...(openedSftpEditing !== undefined
                ? { editing: openedSftpEditing }
                : {})}
              credentials={openedCredentials}
            />
          )}
          {transport === "sftp" &&
            !sftpDisabled &&
            shownSftpServer === undefined && (
              <SftpConnectionCard
                connection={sftpConnection ?? null}
                onWindows={rendezvous?.onWindows === true}
                loadedForm={loadedSftpForm}
                probeCeremony="exchange"
                onAuthored={onAuthorConnection}
                onCleared={onClearConnection}
              />
            )}
          <SharedFolderExposureAnnouncement
            chosen={
              transport === "filedrop" && consoleRun && !runsOpenedSharedFolders
            }
            rendezvous={rendezvous}
          />
          {transport === "filedrop" &&
            consoleRun &&
            !runsOpenedSharedFolders && (
              <SharedFolderExposureNotice
                rendezvous={rendezvous}
                mintsInvitation
              />
            )}
          {showsOpenedServer && openedCoordinationServer}
          {transport === "webrtc" && !webrtcDisabled && !showsOpenedServer && (
            <SignalingServerCard
              server={signalingServer}
              onSet={(server) => onSignalingServer?.(server)}
              onCleared={() => onSignalingServer?.(null)}
            />
          )}
        </>
      }
      {...(kept !== undefined
        ? { keptSettings: <KeptConfigurationSettings view={kept} /> }
        : {})}
      settingsCards={
        <>
          {exchangeFilesOffered && (
            <>
              {connectionSettingsEditable ? (
                <>
                  {fileSyncRun && (
                    <ExchangeFilesCard
                      draft={exchangeFiles}
                      retainRequiredReason={retainRequiredReason}
                      onChange={onExchangeFiles}
                    />
                  )}
                  <ConnectionTuningCard
                    draft={connectionTuning}
                    capabilities={tuningCapabilities}
                    onChange={onConnectionTuning}
                  />
                </>
              ) : (
                <p className={`${styles.small} ${styles.sub}`}>
                  {connectionSettingsHeld}
                </p>
              )}
              <RunDiagnosticsCard
                draft={runDiagnostics}
                sweepOffered={fileSyncRun}
                onChange={onRunDiagnostics}
              />
              <ReceiptsCard
                draft={receipts}
                identity={termsIdentity}
                runSyncsSharedFolder={transport === "filedrop"}
                rendezvous={rendezvous}
                openedFolderHoldsKeyFolder={
                  runsOpenedSharedFolders
                    ? openedSharedFolderHoldsKeyFolder
                    : undefined
                }
                maxAgeOffered={connectionSettingsEditable}
                inPlaceSigningIdentity={inPlaceSigningIdentity}
                partnerFingerprint={partnerFingerprint}
                onMakingKey={setMakingSigningKey}
                sharedFolderStops={sharedFolderStops}
                onChange={onReceipts}
              />
            </>
          )}
          {otherSettings}
        </>
      }
      beforeCreate={
        <>
          {configurationSave !== undefined && (
            <div className={styles.workFoot}>
              <BusyButton
                disabled={problems.length > 0 || configurationSave.held}
                busy={saveState?.status === "saving"}
                onClick={configurationSave.onSave}
              >
                {SAVE_CONFIGURATION_LABEL}
              </BusyButton>
              <p
                role="status"
                className={
                  saveState?.status === "failed" || saveReopenRefused
                    ? `${styles.statusLine} ${styles.statusLineDanger}`
                    : `${styles.statusLine} ${styles.statusLineOk}`
                }
              >
                {saveState?.status === "saved"
                  ? configurationSavedLine(
                      saveState,
                      runWithheld === undefined ||
                        configurationSave.savesOwnSettings,
                    ) +
                    (configurationSave.termsNotSaved !== undefined
                      ? ` ${configurationSave.termsNotSaved}`
                      : "")
                  : saveState?.status === "failed"
                    ? configurationNotSavedLine(saveState)
                    : ""}
              </p>
              {((saveState?.status === "failed" &&
                saveState.reopens === true) ||
                saveReopenRefused) && (
                <ReopenConfigurationButton
                  held={minting}
                  onReopen={configurationSave.onReopen}
                />
              )}
            </div>
          )}
          <ConfigurationSaveWarnings
            warnings={
              saveState?.status === "saved"
                ? saveState.warnings
                : startSaveWarnings
            }
          />
          <div role="status">{configurationCheck}</div>
          <EditedTermsNotice
            warning={editedTermsWarning}
            {...(termsSaveAndMake !== undefined
              ? { saveAndMake: termsSaveAndMake }
              : {})}
          />
          {termsUpdateOffer}
          {continuesOpenedExchange && (
            <p className={styles.small}>
              {openedRunsInPlace && transport === openedChannel
                ? OPENED_EXCHANGE_RUNS_IN_PLACE
                : OPENED_EXCHANGE_CONTINUES}
            </p>
          )}
          {consoleRun &&
            transport === "filedrop" &&
            runsOpenedSharedFolders && (
              <OpenedSharedFolderExposureNotice
                holdsWorkingFolder={openedSharedFolderHoldsWorkingFolder}
              />
            )}
          {consoleRun && transport === "filedrop" && (
            <SharedSigningKeyWarning
              sharedFolders={
                kept !== undefined
                  ? "keptConfiguration"
                  : runsOpenedSharedFolders
                    ? "configuration"
                    : "console"
              }
              signingKey={signingKeyInUse(receipts, rendezvous)}
              fingerprint={receipts.ownFingerprint}
              configurationGeneration={configurationGeneration}
              ask={askSharedSigningKeys}
            />
          )}
        </>
      }
    />
  );
}
