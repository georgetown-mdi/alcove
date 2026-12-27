import { useMemo, useState } from "react";

import {
  Button,
  Group,
  NativeSelect,
  Radio,
  Stack,
  Text,
  VisuallyHidden,
} from "@mantine/core";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { buildAdvancedTerms } from "@psi/authoring/advancedInvite";

import { isConsoleBuild } from "@utils/clientConfig";
import { useDeferredAnnouncement } from "@components/useDeferredAnnouncement";
import { useOnlineStatus } from "@components/useOnlineStatus";

import { AllowedRelaysField } from "@components/AllowedRelaysField";
import { CREATED_INVITATION_ALLOWED_RELAYS_SCOPE } from "@psi/transport/relayRestriction";

import { LIFETIME_CHOICES, expiryLabel } from "@psi/formatting";
import { MAKING_SIGNING_KEY, browserSigningProblem } from "@psi/browserSigning";
import { answersRows, inviterCreateStatus } from "@psi/inviterModel";
import {
  availableTransports,
  transportChooserCopy,
  transportRunMode,
} from "@psi/transportChooser";
import {
  receiptsHold,
  signingIdentityDivergence,
  signingKeyInUse,
} from "@psi/receiptsModel";
import { runDiagnosticsProblems } from "@psi/runDiagnosticsModel";
import { runsInPlace } from "@alcove/console-job-api/intentSchemas";

import {
  CONFIGURATION_TERMS_NOT_SAVED,
  CREATE_INVITATION_LABEL,
  OPENED_ALLOWED_RELAYS_ONLY,
  OPENED_EXCHANGE_CONTINUES,
  OPENED_EXCHANGE_RUNS_IN_PLACE,
  OPENED_NO_ALLOWED_RELAYS,
  OPENED_SIGNALING_SERVER_NOTE,
  OPENED_SIGNALING_SERVER_UNREADABLE,
  REOPEN_CONFIGURATION_LABEL,
  START_OPENED_EXCHANGE_LABEL,
  configurationNotSavedLine,
  configurationSavedLine,
} from "@console/mountedConfiguration";
import {
  COORDINATION_SERVER_LOADING,
  COORDINATION_SERVER_MISSING,
} from "@console/signalingServerModel";
import {
  ConfigurationSaveWarnings,
  EditedTermsNotice,
} from "@console/MountedConfigurationCard";
import {
  OpenedSharedFolderExposureNotice,
  SharedFolderExposureNotice,
} from "@console/SharedFolderExposureNotice";
import {
  SPLIT_PAIR_RETAIN_LOCKED_REASON,
  exchangeFilesProblems,
  withRequiredRetain,
} from "@console/exchangeFilesModel";
import {
  connectionTuningCapabilitiesFor,
  connectionTuningProblems,
} from "@console/connectionTuningModel";
import { ConnectionTuningCard } from "@console/ConnectionTuningCard";
import { ExchangeFilesCard } from "@console/ExchangeFilesCard";
import { OpenedSftpConnection } from "@console/OpenedSftpConnection";
import { ReceiptsCard } from "@console/ReceiptsCard";
import { RelayCheckPanel } from "@console/RelayCheckPanel";
import { RunDiagnosticsCard } from "@console/RunDiagnosticsCard";
import { SftpConnectionCard } from "@console/SftpConnectionCard";
import { SharedSigningKeyWarning } from "@console/SharedSigningKeyWarning";
import { SignalingServerCard } from "@console/SignalingServerCard";
import { splitRendezvousRetainProblem } from "@console/filedropRendezvousChoice";
import styles from "@styles/app.module.css";

import {
  invitationTransport,
  reviewCreateKeptControls,
} from "./keptConfigurationSettingsModel";
import { ALLOWED_RELAYS_GUIDE_URL } from "./userGuide";
import { DefaultRelayNotice } from "./DefaultRelayNotice";
import { ExchangeConnectionSettings } from "./ExchangeConnectionSettings";
import { HostedSftpConnectionFields } from "./HostedSftpConnectionFields";
import { KeptConfigurationSettings } from "./KeptConfigurationSettings";
import { SftpRelaySetting } from "./SftpRelaySetting";
import { SignedReceiptCard } from "./SignedReceiptCard";

import {
  INVITER_RESET_STATEMENT,
  ResetToDefaultsButton,
} from "./ResetToDefaultsButton";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type {
  ConnectionSettingsText,
  ExchangeConnectionErrors,
} from "@recurring/managedConnectionSettingsModel";
import type { SpineProblem, SpineTarget, StatedTerms } from "@psi/inviterModel";
import type { BrowserSigningChoice } from "@psi/browserSigning";
import type { OwnRelay } from "@psi/transport/ownRelaySetting";
import type { Transport } from "@psi/transportChooser";
import type { TurnKeyEntry } from "./ExchangeConnectionSettings";

import type {
  ConfigurationSaveState,
  EditedTermsWarning,
  InPlaceSigningIdentityShown,
} from "@console/mountedConfiguration";
import type {
  DisclosedSftpServer,
  OpenedChannel,
} from "@alcove/console-job-api/disclosedConfiguration";
import type {
  ReceiptsDraft,
  ReceiptsPartnerFingerprint,
} from "@psi/receiptsModel";
import type { AskSharedSigningKeys } from "@console/SharedSigningKeyWarning";
import type { ConnectionTuningDraft } from "@console/connectionTuningModel";
import type { ExchangeFilesDraft } from "@console/exchangeFilesModel";
import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";
import type { OpenedSftpEditing } from "@console/OpenedSftpConnection";
import type { RunDiagnosticsDraft } from "@psi/runDiagnosticsModel";
import type { SftpConnectionFormValues } from "@console/sftpConnectionForm";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";
import type { SftpRelayRead } from "@psi/transport/sftpRelaySetting";
import type { SignalingServerProjection } from "@alcove/console-job-api/signalingServer";
import type { TermsSaveAndMakeAction } from "@console/MountedConfigurationCard";

import type { ReactNode } from "react";

import type {
  HostedSftpConnectionErrors,
  HostedSftpConnectionValues,
} from "./hostedSftpConnection";
import type { KeptConfigurationView } from "./keptConfigurationSettingsModel";

/**
 * Step 3 of the inviter spine: the review-time decisions (lifetime and
 * transport), the check-your-answers restatement of the whole
 * proposal, and the create action -- the point of no return whose copy
 * says so. The transport chooser offers the live-browser exchange and the two
 * command-line transports (SFTP and a shared directory); its copy comes from
 * {@link transportChooserCopy}, which reflects whether the deployment runs a
 * shared-directory or SFTP exchange here (the console) or saves an
 * exchange file for the command-line tool. On a console build, choosing SFTP
 * shows the authored connection's locator under the card: the exchange runs here
 * through that connection, and the connection material stays on the console.
 * On a hosted build, choosing SFTP shows this browser's SFTP relay and the
 * connection fields, for a run in this tab. The console also offers WebRTC,
 * run here through the coordination server set under its card.
 */
export function ReviewCreateSection({
  editor,
  csv,
  problems,
  minting,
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
  openedSignalingServer,
  openedRelayTurnUrls = [],
  openedAllowedRelays,
  loadedSftpForm,
  sftpSaveFilePreferred,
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
  browserSigning,
  browserSigningFixed = false,
  onBrowserSigning,
  onLifetime,
  onTransport,
  onAuthorConnection,
  onClearConnection,
  onUseCliForSftp,
  onRunHereForSftp,
  hostedSftp,
  onReset,
  onCreate,
  onNavigate,
  configurationSave,
  startSaveWarnings,
  onSaveConfiguration,
  savesOwnSettings = false,
  termsNotSaved = false,
  configurationSaveHeld = false,
  otherSettings,
  otherSettingsBlocked = false,
  savesOtherSettings = false,
  onReopenConfiguration,
  allowedRelays,
  connectionSettings,
  keptConfiguration,
  openedTerms,
}: {
  editor: InviterEditor;
  csv: AcquiredCsv;
  problems: ReadonlyArray<SpineProblem>;
  minting: boolean;
  /** The effective SFTP connection locator, fetched once on a console build (and
   * updated when the operator authors or clears one); undefined before the fetch
   * resolves (or off a console), null when none is effective. */
  sftpConnection: SftpConnectionProjection | null | undefined;
  /** The coordination server a WebRTC run connects through, as the console
   * holds it: undefined before the fetch resolves (or off a console), null
   * when none is set. */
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
  /** Counts the starts stopped over the signing key check of a changed shared
   * folder, each of which opens {@link ReceiptsCard}. */
  sharedFolderStops?: number;
  /** The coordination server address that configuration names, shown in
   * place of the console's own server, which its run does not use. */
  openedSignalingServer?: string;
  /** The TURN urls that configuration's run relays through, shown beside its
   * coordination server; empty where it names none. */
  openedRelayTurnUrls?: ReadonlyArray<string>;
  /** That configuration's `connection.allowed_relays`, shown beside its
   * relays and not edited here; undefined where it states none. */
  openedAllowedRelays?: ReadonlyArray<string>;
  /** The connection form a configuration opened from the mounted folder seeds,
   * forwarded to the SFTP card for the case where no connection is authored yet. */
  loadedSftpForm?: SftpConnectionFormValues;
  /** Whether the operator chose, on the hosted build, to run SFTP through
   * their own command-line tool (save-a-file) instead of in this tab. */
  sftpSaveFilePreferred: boolean;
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
  /** The console's rendezvous provisioning, or undefined before it resolves (or
   * off a console). The filedrop card runs here when it reports a mount and renders
   * disabled with the console's own reason when it does not; a split pair also
   * brings the retain-mode precondition into this step's create gate. Off a console
   * build it is unused (filedrop saves a file). */
  rendezvous: JobRendezvousConfig | undefined;
  /** The operator's file-handling choices for a file-sync run the console
   * conducts, or an SFTP run in this tab, which takes keeping the files
   * alone. */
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
  /** Whether a browser run signs a receipt, and with which identity: the
   * hosted build's signed-receipt card, on the browser transport. */
  browserSigning?: BrowserSigningChoice;
  /** Whether the identity is fixed on what a minted invitation states, so the
   * card shows it and offers no change. */
  browserSigningFixed?: boolean;
  onBrowserSigning?: (choice: BrowserSigningChoice) => void;
  onLifetime: (seconds: number) => void;
  onTransport: (transport: Transport) => void;
  /** An in-app authored connection landed (its credential-free projection). */
  onAuthorConnection: (connection: SftpConnectionProjection) => void;
  /** The operator cleared the authored connection. */
  onClearConnection: () => void;
  /** The operator chose the hosted build's save-a-file alternative for SFTP. */
  onUseCliForSftp: () => void;
  /** The operator undid that choice to run SFTP in this tab. */
  onRunHereForSftp: () => void;
  /** The hosted build's SFTP run in this tab, shown in the SFTP card: the
   * connection fields, the password, and this browser's SFTP relay. Absent
   * where SFTP does not run in this tab. */
  hostedSftp?: {
    values: HostedSftpConnectionValues;
    errors: HostedSftpConnectionErrors;
    password: string;
    /** Why Create holds the run, naming the relay or the first field to
     * fill in or correct; undefined once all are set. */
    held: string | undefined;
    fixed: boolean;
    onChange: (change: Partial<HostedSftpConnectionValues>) => void;
    onPasswordChange: (password: string) => void;
    onRelayChange: (setting: SftpRelayRead) => void;
  };
  onReset: () => void;
  onCreate: () => void;
  onNavigate: (target: SpineTarget) => void;
  /** Where saving the opened configuration back to the folder stands, beside
   * {@link onSaveConfiguration}. */
  configurationSave?: ConfigurationSaveState;
  /** What the save of a start that then failed warned of. */
  startSaveWarnings?: ReadonlyArray<string>;
  /** Save the settings these steps edit into the opened configuration's file.
   * Offered where that configuration withholds the run ({@link runWithheld}),
   * since a run hands back its own configuration, and for an opened sftp or
   * filedrop configuration ({@link savesOwnSettings}). */
  onSaveConfiguration?: () => void;
  /** The save writes an sftp or filedrop configuration's own settings through
   * its settings save, which its saved copy states. */
  savesOwnSettings?: boolean;
  /** The steps hold terms the opened file does not, and the save leaves them
   * out: a written save says so after its saved line. */
  termsNotSaved?: boolean;
  /** The save cannot be sent yet: the steps hold a setting it cannot write,
   * which its card reports as a problem, or the edited-terms warning's own
   * save is running. */
  configurationSaveHeld?: boolean;
  /** The opened configuration's settings no card here edits
   * (`OtherSettingsCard`). */
  otherSettings?: ReactNode;
  /** One of them holds a value a save cannot send. */
  otherSettingsBlocked?: boolean;
  /** A save of them is offered, or was made, on a configuration whose steps
   * are otherwise saved only at the start. */
  savesOtherSettings?: boolean;
  /** Open the configuration again, offered beside a save refused over a file
   * that changed since it was opened. */
  onReopenConfiguration?: () => void;
  /** The hosted browser exchange's Allowed relays, shown in the browser
   * transport card: the text the field shows, its error, and whether it is
   * fixed on the list the press of Create took. A line the field refuses
   * holds the create. Absent where the field is not offered. */
  allowedRelays?: {
    value: string;
    error: string | undefined;
    fixed: boolean;
    onChange: (text: string) => void;
  };
  /** The hosted browser exchange's Connection settings, shown in the browser
   * transport card: the values the fields show, their errors, and whether they
   * are fixed on what a created invitation took. A value a field refuses
   * holds the create. Absent where they are not offered. */
  connectionSettings?: {
    values: ConnectionSettingsText;
    errors: ExchangeConnectionErrors;
    ownRelay: OwnRelay | undefined;
    fixed: boolean;
    onChange: (change: Partial<ConnectionSettingsText>) => void;
    turnKey: TurnKeyEntry;
  };
  /** What the page read of an `alcove.yaml` in the console's working
   * folder, which an invitation made here is made over: its settings stand
   * in for the transport choice, the connection cards, and the run settings
   * cards. Undefined where the folder holds none. */
  keptConfiguration?: KeptConfigurationView;
  /** The opened configuration's terms, which the proposal restates in place of
   * the steps' while the steps leave them unchanged. */
  openedTerms?: StatedTerms;
}) {
  const consoleBuild = isConsoleBuild();
  const online = useOnlineStatus();
  const [makingSigningKey, setMakingSigningKey] = useState(false);
  // Derived from the draft here rather than passed in: the signing name is a
  // function of the terms this step is restating.
  const currentTerms = useMemo(
    () => buildAdvancedTerms(editor.draft),
    [editor.draft],
  );
  // The name this party signs under, read off the built terms rather than the
  // typed draft: the terms state a normalized form of what was typed, and that
  // form is what the certificate is bound to, what the partner authorizes
  // against, and what the run's own refusal compares. Terms stating no name at
  // all read as empty, which is what an unnamed exchange is held over.
  const termsIdentity = currentTerms.identity ?? "";
  const sftpConfigured = sftpConnection != null;
  const rendezvousConfigured = rendezvous?.configured === true;
  const available = availableTransports(
    consoleBuild,
    sftpConfigured,
    rendezvousConfigured,
    sftpSaveFilePreferred,
    openedChannel,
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
  const browserDisabled = disabledFor("browser");
  const sftpDisabled = disabledFor("sftp");
  const filedropDisabled = disabledFor("filedrop");
  const webrtcOffered = available.options.some(
    (option) => option.transport === "webrtc",
  );
  const webrtcDisabled = disabledFor("webrtc");
  const sftpAuthoringRequired =
    available.options.find((option) => option.transport === "sftp")
      ?.authoringRequired === true;
  const {
    browserLabel,
    browserDescription,
    filedropLabel,
    filedropDescription,
    sftpLabel,
    sftpDescription,
    webrtcLabel,
    webrtcDescription,
    capabilityNote,
  } = transportChooserCopy(
    consoleBuild,
    sftpConfigured,
    rendezvousConfigured,
    sftpSaveFilePreferred,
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
  const hostedSftpShown = transport === "sftp" ? hostedSftp : undefined;
  const hostedSftpHeld = hostedSftpShown?.held;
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
        ? openedSignalingServer === undefined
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
        browser: browserDescription,
        sftp: sftpDescription,
        filedrop: filedropDescription,
        webrtc: webrtcDescription,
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
  // The console conducts the run there, so its settings cards are offered
  // there: a browser exchange has no shared directory, and a save-a-file
  // transport hands the settings to the operator's own command line. The SFTP
  // run in this tab takes the file-handling card alone.
  const consoleRun =
    consoleBuild &&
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
  // A combination core refuses is a form problem here, before the invitation is
  // sealed, rather than a job that fails at composition or at rendezvous.
  const exchangeFilesBlocked =
    fileSyncRun &&
    connectionSettingsEditable &&
    exchangeFilesProblems(withRequiredRetain(exchangeFiles, separateFolders))
      .length > 0;
  const runDiagnosticsBlocked =
    fileSyncRun && runDiagnosticsProblems(runDiagnostics).length > 0;
  const receiptsHeldOn = exchangeFilesOffered
    ? receiptsHold(receipts, termsIdentity, makingSigningKey)
    : undefined;
  // Read only where this console or this browser conducts the run: a
  // save-a-file transport signs nothing here.
  const offeredSigning =
    !consoleBuild && transport === "browser" ? browserSigning : undefined;
  const identityDivergence = exchangeFilesOffered
    ? receiptsHeldOn === "making-key"
      ? MAKING_SIGNING_KEY
      : signingIdentityDivergence(receipts, termsIdentity)
    : offeredSigning !== undefined
      ? browserSigningProblem(offeredSigning, termsIdentity, makingSigningKey)
      : undefined;
  const tuningCapabilities = connectionTuningCapabilitiesFor(transport);
  const connectionTuningBlocked =
    connectionSettingsEditable &&
    connectionTuningProblems(connectionTuning, tuningCapabilities).length > 0;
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
  // A create that begins a live run cannot succeed with no network: this browser
  // listens for the partner from the mint onward, and a console server-job run
  // dials from the console. A save-a-file create connects to nothing -- it
  // seals the terms and hands an exchange file to the command line -- so it
  // stays available offline. Only the offline direction is gated: being online
  // is no promise the partner is there (see @utils/networkStatus).
  const offlineBlocked =
    !online && transportRunMode(available, transport) !== "save-file";
  // A list the run would not take is a form problem here, before the
  // invitation names any relay.
  const allowedRelaysBlocked =
    transport === "browser" &&
    allowedRelays !== undefined &&
    allowedRelays.error !== undefined;
  const connectionSettingsBlocked =
    transport === "browser" &&
    connectionSettings !== undefined &&
    Object.keys(connectionSettings.errors).length > 0;
  const createStatus = inviterCreateStatus(
    {
      runWithheld,
      configurationBusy,
      transportUnavailable,
      offlineBlocked,
      connectionIncomplete,
      hostedSftpHeld,
      coordinationServerHeld,
      connectionSettingsBlocked,
      allowedRelaysBlocked,
      splitDirectoryProblem,
      exchangeFilesBlocked,
      connectionTuningBlocked,
      runDiagnosticsBlocked,
      receiptsBlocked: receiptsHeldOn === "settings",
      otherSettingsBlocked,
      signingIdentityDivergence: identityDivergence,
      problemCount: problems.length,
    },
    continuesOpenedExchange ? "start" : "create",
  );
  // A mint already under way is the one hold with nothing to say: the button
  // holds it as its own loading state.
  const canCreate = createStatus.ready && !minting;
  // Voiced when the create gate flips either way; deferred so a blocked state
  // present when the section mounts still announces.
  const readiness = useDeferredAnnouncement(createStatus.announcement);
  const saveOffered =
    (runWithheld !== undefined || savesOwnSettings || savesOtherSettings) &&
    onSaveConfiguration !== undefined;
  const configurationSaving = configurationSave?.status === "saving";
  const saveReopenRefused =
    configurationSave?.status === "saved" &&
    configurationSave.reopenRefusal !== undefined;
  return (
    <>
      <p className={styles.eyebrow}>Step 3 of 3</p>
      <h1 tabIndex={-1}>Review &amp; create</h1>
      {makesInvitation && (
        <>
          <NativeSelect
            label="Invitation duration"
            description="How long this invitation can be accepted before it expires."
            value={String(editor.draft.lifetimeSeconds)}
            data={LIFETIME_CHOICES.map((choice) => ({
              value: String(choice.seconds),
              label: choice.label,
            }))}
            onChange={(event) => onLifetime(Number(event.currentTarget.value))}
          />
          <p className={`${styles.small} ${styles.sub}`}>
            Shared now, it expires{" "}
            <span className={styles.mono}>
              {expiryLabel(editor.draft.lifetimeSeconds, new Date())}
            </span>
            .
          </p>
        </>
      )}
      {controls && (
        <fieldset className={styles.fieldset}>
          <legend>How will this exchange run?</legend>
          <div
            className={
              transport === "browser"
                ? `${styles.radioCard} ${styles.radioCardSelected}`
                : styles.radioCard
            }
          >
            <Radio
              name="transport"
              checked={transport === "browser"}
              disabled={browserDisabled}
              onChange={() => onTransport("browser")}
              label={browserLabel}
              description={browserDescription}
            />
            {transport === "browser" && makesInvitation && (
              <>
                {connectionSettings !== undefined && (
                  <>
                    <ExchangeConnectionSettings
                      text={connectionSettings.values}
                      errors={connectionSettings.errors}
                      fixed={connectionSettings.fixed}
                      onChange={connectionSettings.onChange}
                      turnKey={connectionSettings.turnKey}
                      showServer
                    />
                    <DefaultRelayNotice
                      ownRelay={connectionSettings.ownRelay}
                      switchedOn={connectionSettings.values.defaultRelayOn}
                    />
                  </>
                )}
                {allowedRelays !== undefined && (
                  <AllowedRelaysField
                    value={allowedRelays.value}
                    error={allowedRelays.error}
                    fixed={allowedRelays.fixed}
                    liveError
                    onChange={allowedRelays.onChange}
                    scope={CREATED_INVITATION_ALLOWED_RELAYS_SCOPE}
                    guideUrl={ALLOWED_RELAYS_GUIDE_URL}
                    mt="md"
                  />
                )}
              </>
            )}
          </div>
          <div
            className={
              transport === "sftp"
                ? `${styles.radioCard} ${styles.radioCardSelected}`
                : styles.radioCard
            }
          >
            <Radio
              name="transport"
              checked={transport === "sftp"}
              disabled={sftpDisabled}
              onChange={() => onTransport("sftp")}
              label={sftpLabel}
              description={sftpDescription}
            />
            {shownSftpServer !== undefined && (
              <OpenedSftpConnection
                server={shownSftpServer}
                {...(openedSftpEditing !== undefined
                  ? { editing: openedSftpEditing }
                  : {})}
                credentials={openedCredentials}
              />
            )}
            {transport === "sftp" &&
              consoleBuild &&
              !sftpDisabled &&
              shownSftpServer === undefined && (
                <SftpConnectionCard
                  connection={sftpConnection ?? null}
                  loadedForm={loadedSftpForm}
                  probeCeremony="exchange"
                  onAuthored={onAuthorConnection}
                  onCleared={onClearConnection}
                />
              )}
            {transport === "sftp" &&
              !consoleBuild &&
              makesInvitation &&
              (hostedSftp === undefined ? (
                sftpSaveFilePreferred && (
                  <Group mt="xs">
                    <Button
                      variant="default"
                      size="xs"
                      className={styles.wrapLabel}
                      onClick={onRunHereForSftp}
                    >
                      Run it in this browser instead
                    </Button>
                  </Group>
                )
              ) : (
                <Stack gap="md" mt="xs">
                  {!hostedSftp.fixed && (
                    <SftpRelaySetting onChange={hostedSftp.onRelayChange} />
                  )}
                  <HostedSftpConnectionFields
                    values={hostedSftp.values}
                    errors={hostedSftp.errors}
                    onChange={hostedSftp.onChange}
                    password={hostedSftp.password}
                    onPasswordChange={hostedSftp.onPasswordChange}
                    fixed={hostedSftp.fixed}
                  />
                  {!hostedSftp.fixed && (
                    <Group>
                      <Button
                        variant="default"
                        size="xs"
                        className={styles.wrapLabel}
                        onClick={onUseCliForSftp}
                      >
                        Run it in my own command-line tool instead
                      </Button>
                    </Group>
                  )}
                </Stack>
              ))}
          </div>
          <div
            className={
              transport === "filedrop"
                ? `${styles.radioCard} ${styles.radioCardSelected}`
                : styles.radioCard
            }
          >
            <Radio
              name="transport"
              checked={transport === "filedrop"}
              disabled={filedropDisabled}
              onChange={() => onTransport("filedrop")}
              label={filedropLabel}
              description={filedropDescription}
            />
            {transport === "filedrop" &&
              consoleRun &&
              (runsOpenedSharedFolders ? (
                <OpenedSharedFolderExposureNotice
                  holdsWorkingFolder={openedSharedFolderHoldsWorkingFolder}
                />
              ) : (
                <SharedFolderExposureNotice
                  rendezvous={rendezvous}
                  mintsInvitation
                />
              ))}
          </div>
          {webrtcOffered && (
            <div
              className={
                transport === "webrtc"
                  ? `${styles.radioCard} ${styles.radioCardSelected}`
                  : styles.radioCard
              }
            >
              <Radio
                name="transport"
                checked={transport === "webrtc"}
                disabled={webrtcDisabled}
                onChange={() => onTransport("webrtc")}
                label={webrtcLabel}
                description={webrtcDescription}
              />
              {showsOpenedServer && openedSignalingServer !== undefined && (
                <Stack gap="xs" mt="xs">
                  <Text size="sm">
                    Connects through{" "}
                    <span className={styles.mono}>
                      {sanitizeForDisplay(openedSignalingServer)}
                    </span>
                    .
                  </Text>
                  {openedRelayTurnUrls.length > 0 && (
                    <Text size="sm">
                      Relays through{" "}
                      <span className={styles.mono}>
                        {sanitizeForDisplay(openedRelayTurnUrls.join(", "))}
                      </span>{" "}
                      when a direct connection fails.
                    </Text>
                  )}
                  {openedAllowedRelays !== undefined &&
                    (openedAllowedRelays.length > 0 ? (
                      <Text size="sm">
                        Allowed relays:{" "}
                        <span className={styles.mono}>
                          {sanitizeForDisplay(openedAllowedRelays.join(", "))}
                        </span>
                        . {OPENED_ALLOWED_RELAYS_ONLY}
                      </Text>
                    ) : (
                      <Text size="sm">{OPENED_NO_ALLOWED_RELAYS}</Text>
                    ))}
                  <Text size="sm" c="dimmed">
                    {OPENED_SIGNALING_SERVER_NOTE}
                  </Text>
                  {openedRelayTurnUrls.length > 0 && <RelayCheckPanel />}
                </Stack>
              )}
              {transport === "webrtc" &&
                !webrtcDisabled &&
                !showsOpenedServer && (
                  <SignalingServerCard
                    server={signalingServer}
                    onSet={(server) => onSignalingServer?.(server)}
                    onCleared={() => onSignalingServer?.(null)}
                  />
                )}
            </div>
          )}
          <p className={`${styles.small} ${styles.sub}`}>{capabilityNote}</p>
        </fieldset>
      )}
      {kept !== undefined && <KeptConfigurationSettings view={kept} />}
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
      {hostedSftpShown !== undefined && (
        <ExchangeFilesCard
          draft={exchangeFiles}
          retainRequiredReason={retainRequiredReason}
          retainOnly
          fixed={hostedSftpShown.fixed}
          onChange={onExchangeFiles}
        />
      )}
      {offeredSigning !== undefined && (
        <SignedReceiptCard
          choice={offeredSigning}
          fixed={browserSigningFixed}
          partyName={termsIdentity}
          onMakingKey={setMakingSigningKey}
          onChoice={(choice) => onBrowserSigning?.(choice)}
        />
      )}
      {/* Over a kept alcove.yaml the file's terms are listed above, and the
          steps' terms, which this table restates, are not the invitation's. */}
      {kept === undefined && (
        <>
          <h2>Exchange proposal</h2>
          <p className={`${styles.small} ${styles.sub}`}>
            {continuesOpenedExchange
              ? "Check every term before you start the exchange. Once it starts, you cannot change its terms."
              : makesInvitation
                ? "Check every term before you create the invitation. After you create it, you cannot change its terms."
                : "Check every term before you save your changes."}
          </p>
          <div className={styles.tableScroll}>
            <table className={`${styles.dataTable} ${styles.answers}`}>
              <caption className={styles.visuallyHidden}>
                {continuesOpenedExchange
                  ? "Check your answers before starting the exchange"
                  : makesInvitation
                    ? "Check your answers before creating the invitation"
                    : "Check your answers before saving your changes"}
              </caption>
              <tbody>
                {answersRows(
                  editor,
                  csv,
                  transport,
                  transportRunMode(available, transport),
                  {
                    makesInvitation,
                    statesTransport: controls,
                    ...(openedTerms !== undefined
                      ? { stated: openedTerms }
                      : {}),
                  },
                ).map((row) => (
                  <tr key={row.label}>
                    <th scope="row">{row.label}</th>
                    <td className={row.mono === true ? styles.mono : undefined}>
                      {row.value}
                      {row.notes?.map((note, index) => (
                        <div
                          key={index}
                          className={`${styles.small} ${styles.sub}`}
                        >
                          {note.keyNames !== undefined && (
                            <ul>
                              {note.keyNames.map((name, nameIndex) => (
                                <li key={nameIndex}>{name}</li>
                              ))}
                            </ul>
                          )}
                          <p>{note.statement}</p>
                        </div>
                      ))}
                    </td>
                    <td className={styles.answersChange}>
                      {row.changeTarget !== undefined ? (
                        <button
                          type="button"
                          className={styles.stepLink}
                          onClick={() =>
                            onNavigate(row.changeTarget as SpineTarget)
                          }
                        >
                          Change
                          <span className={styles.visuallyHidden}>
                            {" "}
                            {row.label.toLowerCase()}
                          </span>
                        </button>
                      ) : row.setAbove === true ? (
                        <span className={styles.setAbove}>
                          Set above on this step
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <VisuallyHidden>
        <p role="status" aria-live="polite" aria-atomic="true">
          {readiness}
        </p>
      </VisuallyHidden>
      {saveOffered && (
        <div className={styles.workFoot}>
          <Button
            disabled={problems.length > 0 || configurationSaveHeld}
            loading={configurationSaving}
            onClick={onSaveConfiguration}
          >
            Save changes to alcove.yaml
          </Button>
          <p
            role="status"
            className={
              configurationSave?.status === "failed" || saveReopenRefused
                ? `${styles.statusLine} ${styles.statusLineDanger}`
                : `${styles.statusLine} ${styles.statusLineOk}`
            }
          >
            {configurationSave?.status === "saved"
              ? configurationSavedLine(
                  configurationSave,
                  runWithheld === undefined || savesOwnSettings,
                ) + (termsNotSaved ? ` ${CONFIGURATION_TERMS_NOT_SAVED}` : "")
              : configurationSave?.status === "failed"
                ? configurationNotSavedLine(configurationSave)
                : ""}
          </p>
          {((configurationSave?.status === "failed" &&
            configurationSave.reopens === true) ||
            saveReopenRefused) &&
            onReopenConfiguration !== undefined && (
              <Button
                variant="default"
                disabled={minting}
                onClick={onReopenConfiguration}
              >
                {REOPEN_CONFIGURATION_LABEL}
              </Button>
            )}
        </div>
      )}
      <ConfigurationSaveWarnings
        warnings={
          configurationSave?.status === "saved"
            ? configurationSave.warnings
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
      <div className={styles.workFoot}>
        <Button disabled={!canCreate} loading={minting} onClick={onCreate}>
          {makesInvitation
            ? CREATE_INVITATION_LABEL
            : START_OPENED_EXCHANGE_LABEL}
        </Button>
        <ResetToDefaultsButton
          variant="default"
          disabled={minting}
          resets={INVITER_RESET_STATEMENT}
          onReset={onReset}
        />
        <p
          className={
            canCreate
              ? `${styles.statusLine} ${styles.statusLineOk}`
              : `${styles.statusLine} ${styles.statusLineDanger}`
          }
        >
          {createStatus.statusLine}
        </p>
      </div>
    </>
  );
}
