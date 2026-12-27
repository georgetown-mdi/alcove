import { useEffect, useReducer, useState } from "react";

import { Group, Text } from "@mantine/core";

import { decodeInvitation } from "@alcove/core/config/invitation";

import {
  checkInviterSettings,
  generateInvitation,
  generateInvitationOverKeptConfiguration,
  invitationDeclaresRetainedFiles,
  mintedInvitation,
} from "@psi/invitation";
import {
  emptyColumnPositions,
  sanitizedColumnsAlert,
  unnameableColumnsAlert,
} from "@psi/columnNames";
import { deleteSftpConnection } from "@psi/jobClient/sftpAuthoringClient";
import { fetchJobRendezvous } from "@psi/jobClient/workInputClient";
import { fetchSftpConnection } from "@psi/jobClient/serverJobExchangeDriver";
import { fetchSignalingServer } from "@psi/jobClient/signalingServerClient";
import { invitationLocation } from "@psi/invitationLocation";
import { keptFilesMintNotice } from "@console/consoleInvitationModel";
import { mintConsoleInvitation } from "@psi/jobClient/consoleInvitationClient";

import { alcoveVersion } from "@utils/clientConfig";

import { resolveCsvDelimiter } from "@components/csvDelimiterChoice";
import { triggerBlobDownload } from "@components/blobDownload";

import styles from "@styles/app.module.css";

import { editorFromCsv, editorReprofiled } from "@psi/inviterEditor";
import { receiptsIntentFields } from "@psi/receiptsModel";
import { runDiagnosticsIntentFields } from "@psi/runDiagnosticsModel";

import {
  buildAdvancedInvite,
  commonIdsToBind,
} from "@psi/authoring/advancedInvite";
import { reviewValidation, spineProblems } from "@psi/inviterModel";

import {
  availableTransports,
  isCliTransport,
  transportRunMode,
} from "@psi/transportChooser";

import {
  SIGNALING_SERVER_CHANGED_ALERT,
  sameSignalingServer,
} from "@console/signalingServerModel";
import {
  connectionTuningCapabilitiesFor,
  withConnectionTuning,
} from "@console/connectionTuningModel";
import {
  exchangeFilesOptions,
  withRequiredRetain,
} from "@console/exchangeFilesModel";
import { consoleAcquiredCsv } from "@console/consoleAcquiredCsv";
import { usesSeparateFolders } from "@console/sftpConnectionChoice";

import {
  CONFIGURATION_BUSY_HOLD,
  connectionSettingsHeldNotice,
  editedTermsWarning,
  inPlaceSigningIdentityShown,
  inPlaceSigningIdentityWithheldReason,
  openedChannel,
  openedPartnerFingerprint,
  openedSftpServer,
  openedSharedFolderHoldsKeyFolder,
  openedSharedFolderHoldsWorkingFolder,
  openedSignalingServer,
  openedUnreadableCredentials,
  runWithheldReason,
  runsOpenedConfiguration,
  unsuppliedCredentialWithheldReason,
  withPendingCredentials,
} from "@console/mountedConfiguration";
import {
  ReopenConfigurationButton,
  RunBehindReviewContext,
} from "@console/ReopenConfigurationButton";
import { ConfigurationCheckNotice } from "@console/ConfigurationCheckNotice";
import { ConsoleReviewCreateSection } from "@console/ConsoleReviewCreateSection";
import { MountedConfigurationCard } from "@console/MountedConfigurationCard";
import { MountedFileIntake } from "@console/MountedFileIntake";
import { OpenedCoordinationServer } from "@console/OpenedCoordinationServer";
import { OpenedCredentialCard } from "@console/OpenedCredentialCard";
import { OtherSettingsCard } from "@console/OtherSettingsCard";
import { TermsUpdateSteps } from "@console/TermsUpdateSteps";
import { openedExchangeRun } from "@console/configurationHandBack";
import { termsSettingsStatedBy } from "@console/loadedConfig";
import { termsUpdateOffered } from "@console/termsUpdateModel";
import { useOpenedConfiguration } from "@console/useOpenedConfiguration";

import {
  INVITER_SCREEN_INITIAL,
  draftCanBeMatched,
  inviterScreenReducer,
  readFileAnnouncement,
  unmatchableFileAlert,
} from "./inviterScreenModel";
import { acceptKitFileName, buildAcceptKit } from "./acceptKit";
import {
  committedMint,
  shareStepStatements,
  sharesInvitationLink,
} from "./keptConfigurationShareStep";
import {
  invitationTransport,
  keptConfiguration,
  keptTermsShown,
} from "./keptConfigurationSettingsModel";
import {
  mintedAcceptKitExchange,
  mintedOverKeptConfiguration,
} from "./keptConfigurationAcceptKit";
import { createFailureAlert } from "./mintFailure";

import { stepsSettings, termsHoldCreate } from "./createFromSteps";
import { APPLIANCE_FILE_ASSURANCE } from "./fileAssurance";
import { CreateAlertNotice } from "./CreateAlertNotice";
import { InviterExchangeSection } from "./InviterExchangeSection";
import { InviterSteps } from "./InviterSteps";
import { KeptConfigurationTermsStep } from "./KeptConfigurationSettings";
import { RecoveredExchangePanel } from "./RecoveredExchangePanel";
import { YourFileSection } from "./YourFileSection";
import { mintPlanFor } from "./mintPlan";

import {
  consoleInvitationRequest,
  inviterServerJobTransport,
} from "./inviterServerJob";
import { useInviterExchange } from "./useInviterExchange";

import { useInviterSteps } from "./useInviterSteps";

import type { AcceptKitEndpoint } from "./acceptKit";

import type {
  CheckedInviterSettings,
  ConnectionEndpointRequest,
  ConsoleInvitationMint,
  InviterRunBasis,
  InviterSettingsInput,
  KeptConfigurationMint,
  OpenedExchangeRun,
} from "@psi/invitation";
import type { CsvDelimiterChoice } from "@components/csvDelimiterChoice";
import type { JobInputSource } from "@psi/jobClient/serverJobExchangeDriver";
import type { ProfiledJobInput } from "@psi/jobClient/workInputClient";
import type { Transport } from "@psi/transportChooser";

import type { InvitationFile } from "./createFromSteps";
import type { MintedConsoleInvitation } from "@alcove/console-job-api/consoleInvitation";
import type { PageMint } from "./keptConfigurationSettingsModel";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";
import type { SignalingServerProjection } from "@alcove/console-job-api/signalingServer";

import type { WebRTCEndpoint } from "@alcove/core/config/invitation";

/**
 * The console's create screen: {@link InviterSteps} with the steps of an
 * exchange the console runs, from the `alcove.yaml` in the working folder or
 * from these steps.
 *
 * Its state lives in one reducer ({@link inviterScreenReducer}); this component
 * holds the I/O -- the fetches from the console, the mint and the start -- and
 * reports each outcome to it as an action.
 */
export function InviterScreen() {
  const [screenState, dispatch] = useReducer(
    inviterScreenReducer,
    INVITER_SCREEN_INITIAL,
  );
  const {
    acceptKitExchange,
    keptFilesNotice,
    mintedOverKeptConfiguration: mintedOverKeptConfigurationState,
    acquired,
    connectionTuning,
    consoleSource,
    createAlert,
    delimiterChoice,
    editor,
    exchangeFiles,
    intakeAlert,
    invitation,
    loadedConfiguration,
    loadedSftpForm,
    loadedTermsFile,
    minting,
    mountedConfiguration,
    name,
    openedSftpEdit,
    reading,
    receipts,
    rendezvous,
    runDiagnostics,
    sanitizedNotice,
    sftpInfo,
  } = screenState;

  const delimiterResolution = resolveCsvDelimiter(delimiterChoice);
  const csvDelimiter = delimiterResolution.ok
    ? delimiterResolution.delimiter
    : undefined;

  function changeDelimiter(choice: CsvDelimiterChoice) {
    dispatch({ type: "delimiter-chosen", choice });
  }

  // Fetch the console's authored SFTP connection once; one fetch per console
  // serves the session, and the default transport reads its presence (SFTP when
  // authored). The helper resolves to null on any failure or when none is
  // authored, so the SFTP card asks for a connection and Run is held until one
  // is authored.
  useEffect(() => {
    if (sftpInfo !== undefined) return;
    let cancelled = false;
    void fetchSftpConnection().then((info) => {
      if (!cancelled) dispatch({ type: "console-sftp-resolved", info });
    });
    return () => {
      cancelled = true;
    };
  }, [sftpInfo]);

  // The coordination server a WebRTC run connects through, read once and
  // replaced when the operator sets or clears it.
  const [signalingServer, setSignalingServer] = useState<
    SignalingServerProjection | null | undefined
  >(undefined);
  useEffect(() => {
    let cancelled = false;
    void fetchSignalingServer().then((server) => {
      if (!cancelled) setSignalingServer((held) => held ?? server);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const {
    askSharedSigningKeys,
    changeConfiguration,
    closeConfiguration,
    configurationBusy,
    configurationGeneration,
    configurationSave,
    holdUnconfirmedWrite,
    openConfiguration,
    openedRelay,
    openedRelayBlocked,
    openedRunsInPlace,
    openedServer,
    openedTermsEdited,
    openedTermsShown,
    openedTermsUnedited,
    otherSettings,
    otherSettingsBlocked,
    readAfterLeftRunWrite,
    readAfterRunWrite,
    reopening,
    notReopenedReason,
    rereadAfterOwnRun,
    rereadConfiguration,
    retryHeldReason,
    retryRun,
    runRewrites,
    runStart,
    saveBeforeStart,
    sharedFolderStops,
    shownOpenedServer,
    startHeldReason,
    startSaveWarnings,
    supplyCredential,
    supplyHeldReason,
    termsApplyHeldReason,
    termsSaveAndMake,
    termsUpdate,
    workingFolderSettings,
    writeHeldReason,
    writeUnconfirmed,
  } = useOpenedConfiguration({
    state: screenState,
    dispatch,
    csvDelimiter,
    editedTermsCheck,
  });

  // Fetch the console's rendezvous mount once; the mount is boot-static on the
  // server, so one fetch per console serves the session. The helper resolves to
  // `{ configured: false }` on any failure, so the filedrop card stays disabled
  // unless the console confirms a mounted directory.
  useEffect(() => {
    if (rendezvous !== undefined) return;
    let cancelled = false;
    void fetchJobRendezvous().then((config) => {
      if (!cancelled) dispatch({ type: "console-rendezvous-resolved", config });
    });
    return () => {
      cancelled = true;
    };
  }, [rendezvous]);

  const sftpConnection =
    sftpInfo === undefined ? undefined : sftpInfo.connection;
  const sftpConfigured = sftpConnection != null;
  const rendezvousConfigured = rendezvous?.configured === true;
  const configurationChannel = openedChannel(mountedConfiguration);
  const available = availableTransports(
    true,
    sftpConfigured,
    rendezvousConfigured,
    false,
    configurationChannel,
  );
  const invitationMinted = mintedInvitation(invitation);
  const committed = committedMint({
    shareInvitation: invitationMinted,
    shareMintedOverKeptConfiguration: mintedOverKeptConfigurationState,
    saved: undefined,
  });
  const pageMint: PageMint | undefined =
    committed.invitation === undefined
      ? undefined
      : { mintedOverKeptConfiguration: committed.mintedOverKeptConfiguration };
  // An opened configuration's flow already runs from the file.
  const keptConfigurationShown =
    mountedConfiguration.status === "opened"
      ? undefined
      : keptConfiguration(workingFolderSettings, pageMint);
  // An invitation made over a kept alcove.yaml runs on the file's channel,
  // as the folder's last read lists it, before the mint and through the run.
  const transport = invitationTransport({
    kept: keptConfigurationShown,
    chosen: editor?.transport,
    fallback: available.defaultTransport,
  });
  const chosenRunMode = transportRunMode(available, transport);
  // A console run of the opened configuration continues the exchange it set
  // up, under the key file beside it on the server, so it sends no invitation.
  const continuesOpenedExchange =
    runsOpenedConfiguration(mountedConfiguration) &&
    runWithheldReason(mountedConfiguration) === undefined &&
    chosenRunMode === "server-job";
  const keptTerms = keptTermsShown({
    kept: keptConfigurationShown,
    continuesOpenedExchange,
  });
  // A signed console run in place whose file signs with another identity
  // than the card's is withheld.
  const signingWithheld =
    chosenRunMode === "server-job"
      ? inPlaceSigningIdentityWithheldReason(mountedConfiguration, receipts)
      : undefined;
  // The credentials an opened sftp file names that its run cannot read,
  // which the review step asks for under the server the file names.
  const standingConfiguration = withPendingCredentials(
    mountedConfiguration,
    openedSftpEdit,
  );
  const unreadableCredentials = openedUnreadableCredentials(
    standingConfiguration,
  );
  const inPlaceSigningIdentity =
    chosenRunMode === "server-job"
      ? inPlaceSigningIdentityShown(mountedConfiguration, receipts)
      : undefined;

  // The console reads the mounted file, so a server-job run holds only a REFERENCE
  // (the opaque name), never the content.
  const inputSource: JobInputSource | undefined =
    consoleSource !== undefined
      ? { kind: "workFile", name: consoleSource.name }
      : undefined;

  // Separate folders turn keeping every exchange file on for the run. The
  // person's own choice stays in `exchangeFiles`, so naming one folder again
  // restores it. A kept alcove.yaml's own connection is its file's.
  const separateFolders =
    transport === "sftp" &&
    keptConfigurationShown === undefined &&
    usesSeparateFolders(shownOpenedServer ?? sftpConnection);
  const runExchangeFiles = withRequiredRetain(exchangeFiles, separateFolders);
  // Which tuning controls the chosen transport can hold: the SFTP session mode
  // applies only where a session exists.
  const tuningCapabilities = connectionTuningCapabilitiesFor(transport);
  // The tuning options the run holds, resolved from both authored drafts in one
  // place: the run and the partner's accept kit read the same block, so the
  // sheet cannot describe a file-handling regime the run does not have. A
  // WebRTC run handles no files, so it takes the tuning alone.
  const runOptions = withConnectionTuning(
    transport === "webrtc" ? undefined : exchangeFilesOptions(runExchangeFiles),
    connectionTuning,
    tuningCapabilities,
  );
  const shareStatements = shareStepStatements({
    invitation: committed.invitation,
    mintedOverKeptConfiguration: committed.mintedOverKeptConfiguration,
    pageTransport: transport,
    runMode: chosenRunMode,
    pagePeerTimeoutMs: runOptions?.peerTimeoutMs,
  });
  // Nor has it a shared folder to clear before it starts.
  const runDiagnosticsFields = runDiagnosticsIntentFields(
    transport === "webrtc"
      ? { ...runDiagnostics, sweepExchangeFiles: false }
      : runDiagnostics,
  );
  // The live run starts the moment an invitation exists (the hook has the
  // console start the exchange right away) and is torn down when the
  // invitation is discarded or the screen unmounts.
  const {
    run,
    outputs,
    failure,
    ownRunStopped,
    warnings,
    notices,
    jobId,
    reattached,
    reattaching,
    tryAgain,
    partnerCertificateAnswered,
    abandonRun,
    releaseRun,
  } = useInviterExchange({
    invitation,
    inviterName: editor?.draft.identity ?? "",
    channel: transport,
    inputSource,
    options: runOptions,
    runDiagnostics: runDiagnosticsFields,
    receipts: receiptsIntentFields(receipts),
    mountedConfigurationOpened: runsOpenedConfiguration(mountedConfiguration),
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
  });

  const { coverage, coverageProblems, goTo } = useInviterSteps({
    state: screenState,
    dispatch,
    csvDelimiter,
    savesFile: false,
    runEnded: outputs !== undefined || failure !== undefined,
  });

  // The operator authored an SFTP connection in-console (its credential-free
  // projection): hold it. The connection lives in console memory until it is cleared;
  // the browser holds only the locator. A freshly authored server is a
  // different shared folder, so any sweep confirmation is re-asked.
  function authorSftpConnection(connection: SftpConnectionProjection) {
    dispatch({ type: "sftp-connection-authored", connection });
  }

  // Clear the authored connection: forget it on the console and locally, so the
  // card returns to the authoring empty state.
  function clearSftpConnection() {
    dispatch({ type: "sftp-connection-cleared" });
    void deleteSftpConnection();
  }

  // The failure alerts' "start over with a fresh invitation" and the share
  // screen's "replace this invitation": the seal lifts with every input
  // intact, the invitation is discarded (the hook aborts a waiting run and
  // drops the run state), and the operator lands back on Review & create,
  // where the next create mints a fresh secret.
  function startOver() {
    leaveRun();
    rereadAfterOwnRun();
  }

  // After the partner's changed terms were applied to the mounted
  // configuration, or a run was refused over a file that names another SFTP
  // server: start over, then open the configuration again, so the draft takes
  // what the file now holds and the next run is composed from it rather than
  // from the file this run was refused under.
  function reopenConfiguration() {
    leaveRun();
    rereadConfiguration();
  }

  // The same from the review step, which opens the file as its other buttons
  // do. Only this screen's own stopped run is discarded: one the page lost may
  // still be going, and one a busy create re-attached to is another exchange's.
  function leaveRunAndOpenConfiguration() {
    if (!ownRunStopped) releaseRun();
    leaveRun();
    openConfiguration();
  }

  function leaveRun() {
    // A server-job run the operator is leaving is abandoned: cancel-if-running
    // and DELETE, which also frees the console's single slot for the fresh
    // create.
    abandonRun();
    dispatch({ type: "started-over" });
    // The coordination server may have changed since this page read it, as
    // a run refused for naming another server reports.
    if (transport === "webrtc")
      void fetchSignalingServer().then(setSignalingServer);
    goTo("review");
  }

  // Commit a profiled mounted file (the console picker's "Use this file") as
  // the acquired file. A blank header cell is refused early with the shared
  // unnameable alert, or @alcove/linkage-terms's inferMetadata would throw at
  // seed time and unmount the console. Re-profiling the same committed file
  // keeps the authored draft when its columns are unchanged and only refreshes
  // the profile-derived facts; otherwise it reseeds from the profile.
  function commitConsoleFile(profile: ProfiledJobInput) {
    const stripped = profile.sanitizedColumnPositions;
    const emptyPositions = emptyColumnPositions(profile.columns);
    const notice =
      stripped.length > 0 ? sanitizedColumnsAlert(stripped) : undefined;
    if (emptyPositions.length > 0) {
      dispatch({
        type: "read-discarded",
        alert: unnameableColumnsAlert(emptyPositions, stripped),
        notice,
      });
      return;
    }
    const csv = consoleAcquiredCsv({
      fileName: profile.name,
      sizeBytes: profile.sizeBytes,
      columns: profile.columns,
      rowCount: profile.rowCount,
      dateInputFormats: profile.dateInputFormats,
    });
    const reseed = (reseedAnnouncement?: string) => {
      const seeded = editorFromCsv(name, csv);
      dispatch({
        type: "console-file-seeded",
        source: profile,
        delimiter: csvDelimiter,
        acquired: csv,
        editor: seeded,
        notice,
        alert: draftCanBeMatched(seeded.draft)
          ? undefined
          : unmatchableFileAlert(),
        // A kept or opened alcove.yaml states the terms, and no Problem is
        // shown.
        announcement:
          keptTerms === undefined && loadedConfiguration === undefined
            ? readFileAnnouncement(seeded.draft, reseedAnnouncement)
            : reseedAnnouncement,
      });
    };
    if (
      editor !== undefined &&
      editor.sealed !== true &&
      consoleSource !== undefined &&
      consoleSource.name === profile.name
    ) {
      const columnsUnchanged =
        consoleSource.columns.length === profile.columns.length &&
        consoleSource.columns.every(
          (column, index) => column === profile.columns[index],
        );
      if (columnsUnchanged) {
        dispatch({
          type: "console-file-reprofiled",
          source: profile,
          delimiter: csvDelimiter,
          acquired: csv,
          editor: editorReprofiled(editor, csv),
          notice,
          announcement:
            "Re-profiled with the file's current contents; your customizations are unchanged.",
        });
        return;
      }
      reseed(
        "The file's columns changed, so your customizations were reset to the defaults.",
      );
      return;
    }
    reseed();
  }

  function updateName(next: string) {
    dispatch({ type: "name-changed", name: next });
  }

  // The console profiled the file's columns and the mint binds them, since the
  // browser never reads the file; the satisfiability re-check stays
  // columns-based.
  function mintSource(): InvitationFile | undefined {
    return consoleSource === undefined
      ? undefined
      : { profiledColumns: consoleSource.columns };
  }

  // Terms the steps changed get an invitation's checks before a save writes
  // them into the opened configuration. A refusal is shown on the review step
  // and gives undefined.
  async function checkEditedTerms(
    settings: InviterSettingsInput,
  ): Promise<CheckedInviterSettings | undefined> {
    try {
      return await checkInviterSettings(settings);
    } catch (error) {
      dispatch({ type: "mint-failed", alert: createFailureAlert(error) });
      return undefined;
    }
  }

  // The check of the steps' terms the edited-terms warning's save waits for.
  function editedTermsCheck(): (() => Promise<boolean>) | undefined {
    const source = mintSource();
    if (editor === undefined || source === undefined) return undefined;
    const settings: InviterSettingsInput = {
      ...stepsSettings(editor, source, csvDelimiter),
      ...buildAdvancedInvite(editor.draft),
      allowedRelays: undefined,
    };
    return async () => (await checkEditedTerms(settings)) !== undefined;
  }

  // The console's mint of an invitation: the run's settings, as the run
  // states them, go to POST /api/jobs/invitation, whose alcove invite child
  // writes the key file and prints the token. A WebRTC one names the
  // endpoint this page showed.
  function consoleInvitationMint(
    channel: Exclude<Transport, "browser">,
    onMinted: (minted: MintedConsoleInvitation) => void,
    endpoint?: WebRTCEndpoint,
  ): ConsoleInvitationMint {
    return async (prepared) => {
      if (inputSource === undefined)
        throw new Error("no input source for the console invitation");
      const minted = await mintConsoleInvitation(
        consoleInvitationRequest({
          prepared,
          inputSource,
          transport: inviterServerJobTransport(channel, {
            ...(endpoint !== undefined ? { connectionEndpoint: endpoint } : {}),
          }),
          options: runOptions,
          runDiagnostics: runDiagnosticsFields,
          receipts: receiptsIntentFields(receipts),
          ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
        }),
      );
      onMinted(minted);
      return minted;
    };
  }

  // Over a kept alcove.yaml the request states the input and the lifetime
  // alone: the file decides everything else.
  function keptConfigurationMint(
    channel: Exclude<Transport, "browser">,
    onMinted: (minted: MintedConsoleInvitation) => void,
  ): KeptConfigurationMint {
    return async (lifetimeSeconds) => {
      if (consoleSource === undefined)
        throw new Error("no input source for the console invitation");
      const minted = await mintConsoleInvitation({
        channel,
        side: "inviter",
        inputFile: { name: consoleSource.name },
        lifetimeSeconds,
      });
      onMinted(minted);
      return minted;
    };
  }

  // Minting binds the invitation to the file's columns through generateInvitation,
  // so the embedded terms and the satisfiability re-check bind to one view of the
  // file.
  async function mintOrStart(): Promise<void> {
    const source = mintSource();
    if (editor === undefined || source === undefined) return;
    // Over a kept alcove.yaml, alcove invite takes that file's terms, so the
    // steps' hold nothing and none of theirs is sent. A run of an opened one
    // as written holds nothing either: alcove exchange judges that file.
    const fileTermsRun =
      keptTerms !== undefined || openedTermsUnedited !== undefined;
    if (!fileTermsRun && termsHoldCreate(editor, coverageProblems)) return;
    const settings: InviterSettingsInput = {
      ...stepsSettings(editor, source, csvDelimiter),
      ...(reviewValidation(editor).canGenerate
        ? buildAdvancedInvite(editor.draft)
        : {}),
      allowedRelays: undefined,
    };
    // A run of the opened configuration runs under the key file beside it, as
    // alcove exchange runs that file, so nothing mints an invitation for it:
    // alcove invite refuses a folder whose key file is already there. The
    // file's own terms are left to alcove exchange to check.
    let openedRun: OpenedExchangeRun | undefined;
    if (continuesOpenedExchange && openedTermsUnedited !== undefined)
      openedRun = openedExchangeRun({
        editor,
        terms: openedTermsUnedited,
        columns: acquired?.columns ?? [],
      });
    else if (continuesOpenedExchange) {
      const checked = await checkEditedTerms(settings);
      if (checked === undefined) return;
      openedRun = { ...checked, continuesOpenedExchange: true };
    }
    // An invitation made over a kept alcove.yaml takes the file's transport
    // and connection, so none of this page's is read or checked for it.
    const overKeptConfiguration =
      !continuesOpenedExchange && keptConfigurationShown !== undefined;
    let connectionEndpoint: ConnectionEndpointRequest | undefined;
    let kitEndpoint: AcceptKitEndpoint | undefined;
    let location = invitationLocation();
    let consoleMint: ConsoleInvitationMint | undefined;
    let keptMint: KeptConfigurationMint | undefined;
    const mintReport: { minted?: MintedConsoleInvitation } = {};
    const recordMint = (minted: MintedConsoleInvitation) => {
      mintReport.minted = minted;
    };
    if (overKeptConfiguration && transport !== "browser") {
      keptMint = keptConfigurationMint(transport, recordMint);
    } else if (
      transport !== "browser" &&
      continuesOpenedExchange &&
      openedRunsInPlace
    ) {
      if (!(await saveBeforeStart(transport))) return;
    } else {
      // The console's invitation must name the coordination server its run
      // dials. The server is read again first: another tab or a console
      // restart may have changed it since this page read it.
      let current = signalingServer;
      if (transport === "webrtc") {
        if (signalingServer == null) return;
        current = await fetchSignalingServer();
        if (
          current === null ||
          !sameSignalingServer(current, signalingServer)
        ) {
          setSignalingServer(current);
          dispatch({
            type: "mint-failed",
            alert: SIGNALING_SERVER_CHANGED_ALERT,
          });
          return;
        }
      }
      const plan = mintPlanFor({
        transport,
        signalingServer: current,
        hostedSftp: undefined,
        sftpConnection,
        rendezvous,
        retainFiles: runExchangeFiles.retainFiles,
      });
      if (plan === undefined) return;
      if (plan.transport !== "browser")
        connectionEndpoint = plan.connectionEndpoint;
      if (plan.transport === "webrtc") {
        // The link opens in the web app the server was found through; with no
        // web app there is no link to share (`shareLink` below).
        if (plan.linkOrigin !== undefined)
          location = { ...location, origin: plan.linkOrigin };
        consoleMint = consoleInvitationMint(
          "webrtc",
          recordMint,
          plan.connectionEndpoint,
        );
      } else if (plan.transport !== "browser") kitEndpoint = plan.kitEndpoint;
    }
    // A console SFTP or shared-folder run's invitation is minted by alcove
    // invite over the alcove.yaml the console writes, which names the same
    // connection; a run of the opened configuration sends no invitation.
    if (
      (transport === "sftp" || transport === "filedrop") &&
      !continuesOpenedExchange &&
      !overKeptConfiguration
    )
      consoleMint = consoleInvitationMint(transport, recordMint);
    // One value behind both partner-facing statements of the mode -- the
    // token's declaration and the accept kit's file-handling disclosure --
    // derived by the rule the mint applies: the options block the run itself
    // holds, ORed with the endpoint's own shape. Gated on a file-sync endpoint
    // because retain mode is a file-sync setting; a webrtc mint declares
    // nothing.
    const declaresRetainedFiles = invitationDeclaresRetainedFiles({
      connectionEndpoint,
      retainsFiles:
        connectionEndpoint !== undefined && runOptions?.retainFiles === true,
    });
    try {
      const minted: InviterRunBasis =
        openedRun !== undefined
          ? openedRun
          : keptMint !== undefined
            ? await generateInvitationOverKeptConfiguration({
                mint: keptMint,
                location,
                lifetimeSeconds: editor.draft.lifetimeSeconds,
                columns: consoleSource?.columns ?? [],
              })
            : await generateInvitation({
                ...settings,
                location,
                lifetimeSeconds: editor.draft.lifetimeSeconds,
                ...(connectionEndpoint !== undefined
                  ? { connectionEndpoint }
                  : {}),
                retainsFiles: declaresRetainedFiles,
                ...(consoleMint !== undefined ? { mint: consoleMint } : {}),
              });
      // The bilateral file-handling choices are captured beside the locator:
      // the lockless rendezvous from the options block the run itself holds
      // rather than from the raw toggles -- retain mode's implication of it
      // included -- and retain mode from the value the token declares, so the
      // sheet cannot state a mode the partner's invitation does not. A mint
      // over a kept alcove.yaml takes all of them from what it reported.
      const consoleMinted = mintReport.minted;
      dispatch({
        type: "invitation-minted",
        editor,
        invitation: minted,
        acceptKitExchange: mintedAcceptKitExchange({
          pageExchange:
            kitEndpoint === undefined
              ? undefined
              : {
                  endpoint: kitEndpoint,
                  retainFiles: declaresRetainedFiles,
                  locklessRendezvous: runOptions?.locklessRendezvous === true,
                },
          mint:
            consoleMinted === undefined
              ? undefined
              : {
                  ...consoleMinted,
                  token: await decodeInvitation(consoleMinted.token),
                },
          rendezvous,
        }),
        keptFilesNotice: keptFilesMintNotice(consoleMinted?.filesKept ?? []),
        mintedOverKeptConfiguration:
          consoleMinted !== undefined &&
          mintedOverKeptConfiguration(consoleMinted.filesKept),
      });
      goTo("share");
    } catch (error) {
      dispatch({ type: "mint-failed", alert: createFailureAlert(error) });
    }
  }

  // Write the partner's accept kit to disk through a blob download. The sheet
  // is composed from the minted exchange and this build's own release version
  // alone: it contains no secret, no invitation token (the partner saves their
  // own copy in the file the accept command names), and nothing else from this
  // machine. The retain-mode flag selects fixed text and a fixed command flag
  // rather than reaching the sheet as a value.
  function downloadAcceptKit() {
    if (acceptKitExchange === undefined) return;
    triggerBlobDownload(
      acceptKitFileName(new Date()),
      buildAcceptKit({
        ...acceptKitExchange,
        version: alcoveVersion(),
      }),
      "text/plain",
    );
  }

  // Over a kept alcove.yaml, or an opened one, the CLI decides whether the
  // file's terms can be matched against the input, so the columns hold nothing
  // here, before the mint or after it.
  const overKeptFile =
    keptTerms !== undefined || loadedConfiguration !== undefined;
  const linkable =
    editor !== undefined && (overKeptFile || draftCanBeMatched(editor.draft));
  const fileReady = name.trim().length > 0 && linkable;
  const sealed = editor?.sealed === true;

  // What an open configuration's notices read from the draft. Absent until a
  // file is read.
  const runDisclosure =
    editor === undefined
      ? undefined
      : loadedTermsFile !== undefined && loadedTermsFile === acquired
        ? {
            termsSettingsStated: termsSettingsStatedBy(editor),
            commonIdsWithoutColumn: commonIdsToBind(editor.draft).fields.map(
              ({ name: field }) => field,
            ),
          }
        : {};

  // The coverage problem is file-dependent (the full-CSV sweep), so it lives
  // beside the draft-validation spineProblems rather than inside it; merged here
  // so the work-column Problems block, the create gate, and its status line all
  // see one problem list. Over a kept alcove.yaml the steps' terms are not the
  // invitation's, and an opened one's stand as written until the steps change
  // them, so neither raises any.
  const openProblems =
    sealed || keptTerms !== undefined || openedTermsUnedited !== undefined
      ? []
      : [...spineProblems(editor), ...coverageProblems];

  return (
    <InviterSteps
      state={screenState}
      dispatch={dispatch}
      goTo={goTo}
      runMode={chosenRunMode}
      run={run}
      outputs={outputs}
      coverage={coverage}
      coverageProblems={coverageProblems}
      openProblems={openProblems}
      shareStatements={shareStatements}
      openedTermsShown={openedTermsShown}
      openedTermsUnedited={openedTermsUnedited !== undefined}
      keptTermsStep={
        keptTerms !== undefined ? (
          <KeptConfigurationTermsStep
            view={keptTerms}
            onContinue={() => goTo("review")}
          />
        ) : undefined
      }
      fileStep={
        <>
          {/* The console's idle entry state (no file acquired): a way back to an
            exchange still running from a prior visit. Renders nothing when there
            is none to recover, and nothing during a start, since it can apply
            a partner's terms to alcove.yaml. */}
          {acquired === undefined && !minting && (
            <RecoveredExchangePanel
              rewrites={runRewrites}
              onTermsApplyUnconfirmed={() =>
                holdUnconfirmedWrite("terms-proposal")
              }
              onPartnerCertificateUnconfirmed={() =>
                holdUnconfirmedWrite("partner-certificate")
              }
              onConfigurationWritten={readAfterRunWrite}
            />
          )}
          <MountedConfigurationCard
            state={mountedConfiguration}
            onWindows={rendezvous?.onWindows === true}
            writeUnconfirmed={writeUnconfirmed}
            sealed={sealed}
            disclosure={runDisclosure}
            heldReason={startHeldReason}
            receipts={receipts}
            onOpen={openConfiguration}
            onClose={closeConfiguration}
          />
          <YourFileSection
            name={name}
            onNameChange={updateName}
            intake={
              <MountedFileIntake
                delimiter={delimiterChoice}
                onDelimiterChange={changeDelimiter}
                committed={
                  consoleSource !== undefined
                    ? { name: consoleSource.name }
                    : undefined
                }
                onCommit={commitConsoleFile}
                onInvalidate={() => dispatch({ type: "console-file-voided" })}
              />
            }
            assuranceLine={APPLIANCE_FILE_ASSURANCE}
            delimiter={delimiterChoice}
            reading={reading}
            acquired={acquired}
            linkable={linkable}
            usesDefaults={
              !overKeptFile &&
              editor !== undefined &&
              editor.draft.keys.length > 0
            }
            // Beside an acquired file the one alert is that its columns cannot
            // be matched.
            alert={
              overKeptFile && acquired !== undefined ? undefined : intakeAlert
            }
            notice={sanitizedNotice}
            onContinue={() => {
              if (fileReady) goTo("columns");
            }}
          />
        </>
      }
      reviewStep={(step) => (
        <RunBehindReviewContext
          value={
            sealed
              ? {
                  held:
                    failure === undefined ||
                    (ownRunStopped && failure.category === "output"),
                  discardedJob: ownRunStopped ? jobId : undefined,
                  leaveAndReopen: leaveRunAndOpenConfiguration,
                }
              : undefined
          }
        >
          <ConsoleReviewCreateSection
            {...step}
            onCreate={() => void runStart(mintOrStart)}
            {...(openedTermsShown !== undefined
              ? { openedTerms: openedTermsShown }
              : {})}
            sftpConnection={sftpConnection}
            signalingServer={signalingServer}
            onSignalingServer={setSignalingServer}
            openedChannel={configurationChannel}
            openedSftpServer={shownOpenedServer}
            {...(openedServer !== undefined &&
            loadedSftpForm !== undefined &&
            configurationSave?.savesOwnSettings === true
              ? {
                  openedSftpEditing: {
                    opened: loadedSftpForm,
                    edited: openedSftpEdit,
                    fileMethod: openedServer.credentialMethod,
                    onEdit: (edited) =>
                      dispatch({ type: "opened-sftp-edited", edited }),
                  },
                }
              : {})}
            openedSharedFolderHoldsWorkingFolder={openedSharedFolderHoldsWorkingFolder(
              mountedConfiguration,
            )}
            openedSharedFolderHoldsKeyFolder={openedSharedFolderHoldsKeyFolder(
              mountedConfiguration,
            )}
            configurationGeneration={configurationGeneration}
            askSharedSigningKeys={askSharedSigningKeys}
            sharedFolderStops={sharedFolderStops}
            {...(openedSignalingServer(mountedConfiguration) !== undefined
              ? {
                  openedCoordinationServer: (
                    <OpenedCoordinationServer
                      configuration={mountedConfiguration}
                      relay={openedRelay}
                      otherSettings={otherSettings}
                      configurationGeneration={configurationGeneration}
                    />
                  ),
                  openedRelayBlocked,
                }
              : {})}
            loadedSftpForm={loadedSftpForm}
            runWithheld={
              writeHeldReason ??
              runWithheldReason(mountedConfiguration) ??
              signingWithheld ??
              unsuppliedCredentialWithheldReason(standingConfiguration)
            }
            configurationBusy={
              configurationBusy ? CONFIGURATION_BUSY_HOLD : undefined
            }
            {...(unreadableCredentials !== undefined
              ? {
                  openedCredentials: (
                    <OpenedCredentialCard
                      server={openedSftpServer(mountedConfiguration)}
                      settings={unreadableCredentials.settings}
                      supplied={unreadableCredentials.supplied}
                      onWindows={rendezvous?.onWindows === true}
                      onSupply={supplyCredential}
                      heldReason={supplyHeldReason}
                    />
                  ),
                }
              : {})}
            configurationCheck={
              <ConfigurationCheckNotice
                state={mountedConfiguration}
                context={{
                  receipts,
                  onReviewStep: true,
                }}
              />
            }
            continuesOpenedExchange={continuesOpenedExchange}
            editedTermsWarning={editedTermsWarning(mountedConfiguration, {
              termsEdited: openedTermsEdited,
              continuesOpenedExchange,
            })}
            {...(termsUpdateOffered(mountedConfiguration, {
              termsEdited: openedTermsEdited,
            })
              ? {
                  termsUpdateOffer: (
                    <TermsUpdateSteps
                      update={termsUpdate}
                      configuration={mountedConfiguration}
                      writeHeldReason={writeHeldReason}
                      startHeldReason={startHeldReason}
                      applyHeldReason={termsApplyHeldReason}
                      changeConfiguration={changeConfiguration}
                      onReopen={openConfiguration}
                    />
                  ),
                }
              : {})}
            connectionSettingsHeld={connectionSettingsHeldNotice(
              mountedConfiguration,
            )}
            termsSaveAndMake={{
              ...termsSaveAndMake,
              disabled: openProblems.length > 0 || termsSaveAndMake.disabled,
            }}
            {...(createAlert !== undefined ? { startSaveWarnings } : {})}
            configurationSave={configurationSave}
            {...(openedRunsInPlace
              ? {
                  otherSettings: (
                    <OtherSettingsCard otherSettings={otherSettings} />
                  ),
                  otherSettingsBlocked,
                }
              : {})}
            rendezvous={rendezvous}
            {...(keptConfigurationShown !== undefined
              ? { keptConfiguration: keptConfigurationShown }
              : {})}
            exchangeFiles={exchangeFiles}
            separateFolders={separateFolders}
            onExchangeFiles={(draft) =>
              dispatch({ type: "exchange-files-chosen", draft })
            }
            connectionTuning={connectionTuning}
            onConnectionTuning={(draft) =>
              dispatch({ type: "connection-tuning-chosen", draft })
            }
            runDiagnostics={runDiagnostics}
            onRunDiagnostics={(draft) =>
              dispatch({ type: "run-diagnostics-chosen", draft })
            }
            receipts={receipts}
            inPlaceSigningIdentity={inPlaceSigningIdentity}
            partnerFingerprint={openedPartnerFingerprint(mountedConfiguration)}
            onReceipts={(draft) => dispatch({ type: "receipts-chosen", draft })}
            onAuthorConnection={authorSftpConnection}
            onClearConnection={clearSftpConnection}
          />
          {createAlert !== undefined && (
            <CreateAlertNotice alert={createAlert}>
              {notReopenedReason !== undefined && (
                <Text size="sm" mt="xs" className={styles.wrapLongText}>
                  {notReopenedReason}
                </Text>
              )}
              {createAlert.reopensConfiguration === true && (
                <Group mt="sm">
                  <ReopenConfigurationButton
                    loading={reopening}
                    onReopen={openConfiguration}
                  />
                </Group>
              )}
            </CreateAlertNotice>
          )}
        </RunBehindReviewContext>
      )}
      shareStep={
        invitation !== undefined && (
          <InviterExchangeSection
            invitation={invitation}
            inviterName={editor?.draft.identity ?? ""}
            run={run}
            outputs={outputs}
            failure={failure}
            runRecord={undefined}
            warnings={warnings}
            notices={notices}
            partnerAcceptsByCli={
              isCliTransport(shareStatements.transport) ||
              shareStatements.transport === "webrtc"
            }
            shareLink={sharesInvitationLink({
              transport: shareStatements.transport,
              mintedOverKeptConfiguration:
                committed.mintedOverKeptConfiguration,
              deepLink: invitationMinted?.deepLink,
              pageOrigin: window.location.origin,
            })}
            webAppPartner={shareStatements.transport === "webrtc"}
            onDownloadAcceptKit={
              acceptKitExchange === undefined ? undefined : downloadAcceptKit
            }
            {...(keptFilesNotice !== undefined ? { keptFilesNotice } : {})}
            startSaveWarnings={startSaveWarnings}
            serverJob
            continuesOpenedExchange={continuesOpenedExchange}
            relayCheckOffered={shareStatements.transport === "webrtc"}
            jobId={jobId}
            reattached={reattached}
            reattaching={reattaching}
            peerWindowBody={shareStatements.peerWindowBody}
            onTryAgain={() => retryRun(tryAgain)}
            tryAgainHeldReason={retryHeldReason}
            onStartOver={startOver}
            onReplaceInvitation={startOver}
            onReopenConfiguration={reopenConfiguration}
            reopenHeldReason={startHeldReason}
            rewrites={runRewrites}
            onTermsApplied={readAfterLeftRunWrite}
            onTermsApplyUnconfirmed={() =>
              holdUnconfirmedWrite("terms-proposal")
            }
            onPartnerCertificateAnswered={(outcome) => {
              partnerCertificateAnswered(outcome);
              if (outcome !== "pin-changed") readAfterLeftRunWrite();
            }}
            onPartnerCertificateUnconfirmed={() =>
              holdUnconfirmedWrite("partner-certificate")
            }
            onAbandon={abandonRun}
          />
        )
      }
    />
  );
}
