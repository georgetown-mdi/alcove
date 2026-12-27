import {
  Fragment,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";

import { Alert, Button, Group, Text, VisuallyHidden } from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";

import { FIRST_ROWS_LIMIT } from "@alcove/console-job-api/workInputResponses";
import { UnusableInvitationError } from "@alcove/core/config/unusableInvitation";
import { decodeInvitation } from "@alcove/core/config/invitation";
import { firstRowsOf } from "@alcove/csv/file";
import { mintExchangeFile } from "@alcove/core/config/exchangeFile";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import { transformRefusalIn } from "@alcove/standardization/linkageSatisfiability";

import {
  ConsoleInvitationMintError,
  mintConsoleInvitation,
} from "@psi/jobClient/consoleInvitationClient";
import {
  InvitationFileError,
  NoSignalingAddressError,
  checkInviterSettings,
  generateInvitation,
  generateInvitationOverKeptConfiguration,
  invitationDeclaresRetainedFiles,
  mintedInvitation,
} from "@psi/invitation";
import {
  consoleInvitationMintAlert,
  keptFilesMintNotice,
} from "@console/consoleInvitationModel";
import {
  emptyColumnPositions,
  overlongColumnsAlert,
  overlongCoverageColumns,
  refusedColumnNames,
  sanitizedColumnsAlert,
  savedExchangeColumnRefusalAlert,
  unnameableColumnsAlert,
} from "@psi/columnNames";
import { columnSamplesFromRows } from "@psi/columnSamples";
import { deleteSftpConnection } from "@psi/jobClient/sftpAuthoringClient";
import { depositManagedExchange } from "@psi/managed/managedSftpClientKey";
import { fetchJobRendezvous } from "@psi/jobClient/workInputClient";
import { fetchSftpConnection } from "@psi/jobClient/serverJobExchangeDriver";
import { fetchSignalingServer } from "@psi/jobClient/signalingServerClient";
import { invitationLocation } from "@psi/invitationLocation";

import { alcoveVersion, isConsoleBuild } from "@utils/clientConfig";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";
import { whenDiagnostic } from "@utils/diagnostics";

import {
  INITIAL_CSV_DELIMITER_CHOICE,
  resolveCsvDelimiter,
} from "@components/csvDelimiterChoice";
import {
  coverageProvider,
  useNonEmptyRates,
} from "@components/useNonEmptyRates";
import { CONSOLE_COVERAGE_PENDING_LABEL } from "@components/FieldCoverage";
import { triggerBlobDownload } from "@components/blobDownload";
import { unlinkableFileAlert } from "@components/UnlinkableFileAlert";

import styles from "@styles/app.module.css";

import {
  columnEditKeysAnnouncement,
  demotionNotice,
  editorFromCsv,
  editorReprofiled,
  editorWithAlgorithm,
  editorWithAuthoredDraft,
  editorWithBuiltInKeys,
  editorWithColumnDisclosure,
  editorWithColumnType,
  editorWithCommonIdName,
  editorWithDeduplicate,
  editorWithFieldAdded,
  editorWithFieldCleaningSettings,
  editorWithFieldInput,
  editorWithFieldRemoved,
  editorWithFieldSteps,
  editorWithIncludeMatchingKey,
  editorWithIncludeOwnColumns,
  editorWithKeyEnabled,
  editorWithKeyMoved,
  editorWithLegalAgreement,
  editorWithLifetime,
  editorWithLinkageStrategy,
  editorWithOutputDirection,
  editorWithPrecisionFloorSelection,
  editorWithRecommendedCleaning,
  editorWithTransport,
  guidedKeysAnnouncement,
  metadataLabelingRows,
  resetToRecommended,
  unusedCommonIds,
} from "@psi/inviterEditor";
import { receiptsIntentFields } from "@psi/receiptsModel";
import { runDiagnosticsIntentFields } from "@psi/runDiagnosticsModel";

import { browserSigner, browserSigningFingerprint } from "@psi/browserSigning";
import {
  buildAdvancedInvite,
  commonIdFields,
  commonIdsToBind,
  outputForDirection,
} from "@psi/authoring/advancedInvite";
import {
  cleaningCoverageProblems,
  inviterCleaningAttention,
  inviterRailFacts,
  methodChangeAnnouncement,
  openedTermsStated,
  reviewValidation,
  spineProblems,
} from "@psi/inviterModel";
import { inviterLedgerRows, ledgerOutcomeOf } from "@psi/ledger";
import { matchingKeyWithheldReason } from "@psi/matchingKeyModel";
import { ownColumnsActionable } from "@psi/ownColumnsModel";

import {
  NO_TURN_KEY_TEXT,
  exchangeConnectionRead,
  siteSignalingServerText,
} from "@recurring/managedConnectionSettingsModel";
import {
  allowedRelayLinesError,
  allowedRelaysText,
  parseExchangeAllowedRelayLines,
} from "@psi/transport/relayRestriction";
import { ownRelayRead } from "@psi/transport/ownRelaySetting";
import { readSftpRelaySetting } from "@psi/transport/sftpRelaySetting";
import { runListsRelay } from "@psi/transport/runRelayPlan";
import { runNeedsTurnToken } from "@psi/transport/providerTurn";

import {
  TRANSPORT_RAIL_NOTES,
  availableTransports,
  isCliTransport,
  transportRunMode,
} from "@psi/transportChooser";

import {
  SIGNALING_SERVER_CHANGED_ALERT,
  sameSignalingServer,
  webrtcEndpointForSignalingServer,
} from "@console/signalingServerModel";
import {
  acceptKitEndpointForRendezvous,
  filedropEndpointForRendezvous,
  splitRendezvousRetainProblem,
} from "@console/filedropRendezvousChoice";
import {
  connectionTuningCapabilitiesFor,
  withConnectionTuning,
} from "@console/connectionTuningModel";
import {
  exchangeFilesOptions,
  withRequiredRetain,
} from "@console/exchangeFilesModel";
import {
  sftpEndpointForConnection,
  usesSeparateFolders,
} from "@console/sftpConnectionChoice";
import { consoleAcquiredCsv } from "@console/consoleAcquiredCsv";

import {
  CONFIGURATION_BUSY_HOLD,
  OPENED_SAVED_NOT_STARTED_TITLE,
  OPENED_SETTINGS_UNREADY,
  OPENED_SIGNALING_SERVER_UNREADABLE,
  REOPEN_CONFIGURATION_LABEL,
  SHARED_FOLDER_KEY_STOP,
  SHARED_FOLDER_UNCHECKED_STOP,
  START_UNDER_WAY_HOLD,
  UNCONFIRMED_WRITE_HOLD,
  configurationNotReopenedReason,
  configurationNotSavedLine,
  configurationRewritten,
  configurationSaveShown,
  configurationSaveState,
  connectionSettingsHeldNotice,
  editedTermsWarning,
  inPlaceSigningIdentityShown,
  inPlaceSigningIdentityWithheldReason,
  openedAllowedRelays,
  openedChannel,
  openedPartnerFingerprint,
  openedRelayTurnUrls,
  openedSftpServer,
  openedSharedFolderHoldsKeyFolder,
  openedSharedFolderHoldsWorkingFolder,
  openedSignalingServer,
  openedUnreadableCredentials,
  openedWebrtcEndpoint,
  opensInPlace,
  runWithheldReason,
  runsOpenedConfiguration,
  unsuppliedCredentialWithheldReason,
  withPendingCredentials,
  withSavedConnection,
} from "@console/mountedConfiguration";
import {
  canonicalPartnerBoundTerms,
  editorWithLoadedTerms,
  termsSettingsStatedBy,
} from "@console/loadedConfig";
import {
  configurationHandBack,
  handBackWithoutTerms,
  openedExchangeRun,
  ownChoiceFields,
  ownSettings,
  ownSettingsHeld,
  ownSettingsSave,
} from "@console/configurationHandBack";
import {
  dropSuppliedCredentials,
  fetchMountedConfiguration,
  saveOpenedConfiguration,
  saveOpenedConfigurationSettings,
} from "@psi/jobClient/mountedConfigClient";
import {
  editedSftpServer,
  openedServerChange,
} from "@console/sftpConnectionForm";
import { ConfigurationCheckNotice } from "@console/ConfigurationCheckNotice";
import { MountedConfigurationCard } from "@console/MountedConfigurationCard";
import { OpenedCredentialCard } from "@console/OpenedCredentialCard";
import { OtherSettingsCard } from "@console/OtherSettingsCard";
import { changesSharedFolder } from "@console/otherSettingsModel";
import { fetchConfigurationCheck } from "@psi/jobClient/configurationCheckClient";
import { fetchSharedSigningKeys } from "@psi/jobClient/signingIdentityClient";
import { useOtherSettings } from "@console/useOtherSettings";

import {
  CONSOLE_TERMS_APPLY_IDLE,
  CONSOLE_TERMS_UPDATE_IDLE,
  TERMS_PREVIEW_DELAY_MS,
  TERMS_SAVE_AND_MAKE_IDLE,
  shownTermsPreview,
  termsApplyUpdate,
  termsPreviewSourceOf,
  termsSaveAndMakeAfterSave,
  termsUpdateFileTermsNote,
  termsUpdateOffered,
  termsUpdateSourceShown,
} from "@console/termsUpdateModel";
import {
  applyConsoleTermsUpdate,
  makeConsoleTermsUpdate,
  previewConsoleTermsUpdate,
} from "@psi/jobClient/termsUpdateClient";
import { TermsUpdateApply } from "@console/TermsUpdateApply";
import { TermsUpdateOffer } from "@console/TermsUpdateOffer";

import {
  INVITER_SCREEN_INITIAL,
  INVITER_SPINE_ORDER,
  draftCanBeMatched,
  inviterScreenReducer,
  isInviterSpineStep,
  keysFromOpenedConfiguration,
  openedTermsSaved,
  openedTermsStanding,
  readFileAnnouncement,
  sectionToRestore,
  unconfirmedWriteAlert,
  unmatchableFileAlert,
} from "./inviterScreenModel";
import { acceptKitFileName, buildAcceptKit } from "./acceptKit";
import {
  buildManagedDeposit,
  invitationHistoryEntry,
  webrtcLocatorFromEndpoint,
} from "./manageOfferModel";
import {
  committedMint,
  shareStepStatements,
  sharesInvitationLink,
} from "./keptConfigurationShareStep";
import {
  endpointRequestFor,
  exchangeFileInputFor,
  exchangeFileName,
  liveRunLedgerFooter,
  saveExchangeError,
  saveFieldsFromSftpStep,
  saveRetainsFiles,
} from "./saveExchangeModel";
import {
  invitationTransport,
  keptConfiguration,
  keptTermsShown,
} from "./keptConfigurationSettingsModel";
import {
  mintedAcceptKitExchange,
  mintedOverKeptConfiguration,
} from "./keptConfigurationAcceptKit";
import { sampleInviterFile } from "./sampleData";

import { PRE_RUN_TRUST_FOOTER, partnerResultOf } from "./trustFooter";
import { recordSampleInvitation } from "./sampleInvitationRecord";

import { turnTokenSave, turnTokenToSave } from "./oneOffTurnKey";
import { useBeforeUnloadPrompt, useUnloadGuard } from "./useUnloadGuard";
import { AgreementTab } from "./AgreementTab";
import { WorkShell } from "./WorkShell";

import { CleaningTab } from "./CleaningTab";
import { InviterExchangeSection } from "./InviterExchangeSection";
import { KeptConfigurationTermsStep } from "./KeptConfigurationSettings";
import { KeysTab } from "./KeysTab";
import { Ledger } from "./Ledger";
import { ManageExchangeOffer } from "./ManageExchangeOffer";
import { MatchingSharingSection } from "./MatchingSharingSection";
import { Problems } from "./Problems";
import { RecoveredExchangePanel } from "./RecoveredExchangePanel";
import { ReviewCreateSection } from "./ReviewCreateSection";
import { SamplePartnerFileStatus } from "./SamplePartnerFileStatus";
import { SaveExchangeSection } from "./SaveExchangeSection";
import { TopBar } from "./TopBar";
import { YourFileSection } from "./YourFileSection";
import { timelineSteps } from "./exchangeRun";
import { useConfirmedHostKeyMemory } from "./hostedSftpRun";
import { useHostKeyConfirmation } from "./HostKeyConfirmDialog";

import {
  EMPTY_HOSTED_SFTP_CONNECTION,
  hostedSftpConnectionErrors,
  hostedSftpCreateHeld,
  invitingHostedSftpConnection,
} from "./hostedSftpConnection";

import {
  consoleInvitationRequest,
  inviterServerJobTransport,
} from "./inviterServerJob";
import { useInviterExchange } from "./useInviterExchange";

import {
  RECURRING_SETUP_NOTE,
  arrivedForRecurringSetup,
} from "./recurringSetup";

import {
  ResumeInvitationDropped,
  ResumeInvitationElsewhere,
  ResumeInvitationOffer,
  ResumedInvitationRun,
} from "./ResumeInvitation";
import {
  clearPendingInvitation,
  offerPendingInvitation,
  usePendingInvitationRecord,
} from "./pendingInvitation";
import { useServerRefusalNotice } from "./ServerRefusalNotice";
import { useStepHistory } from "./useStepHistory";
import { useSupersedingCsvRead } from "./useSupersedingCsvRead";
import { useWorkingFolderSettings } from "./useWorkingFolderSettings";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type {
  ConnectionSettingsText,
  ExchangeConnectionRead,
  TurnProviderText,
} from "@recurring/managedConnectionSettingsModel";
import type { AcceptKitEndpoint } from "./acceptKit";
import type { RailStep } from "@psi/rail";

import type {
  CheckedInviterSettings,
  ConnectionEndpointRequest,
  ConsoleInvitationMint,
  GeneratedInvitation,
  InvitationFileFailure,
  InviterRunBasis,
  InviterSettingsInput,
  KeptConfigurationMint,
  OpenedExchangeRun,
} from "@psi/invitation";
import type { AlertContent } from "@components/csvIntake";
import type { CliTransport } from "./saveExchangeModel";
import type { CoverageInput } from "@components/useNonEmptyRates";
import type { CsvDelimiterChoice } from "@components/csvDelimiterChoice";
import type { JobInputSource } from "@psi/jobClient/serverJobExchangeDriver";
import type { ProfiledJobInput } from "@psi/jobClient/workInputClient";
import type { Transport } from "@psi/transportChooser";

import type {
  ChosenTermsUpdateFile,
  ConsoleTermsApplyState,
  ConsoleTermsUpdateState,
  HeldTermsPreview,
  ShownTermsPreview,
  TermsSaveAndMakeState,
} from "@console/termsUpdateModel";
import type {
  ConfigurationSaveState,
  ConfigurationWrite,
} from "@console/mountedConfiguration";
import type { CreateAlert, InviterSpineStep } from "./inviterScreenModel";
import type {
  ManageOfferChoices,
  ManagedDepositInputs,
} from "./manageOfferModel";
import type { AskSharedSigningKeys } from "@console/SharedSigningKeyWarning";
import type { BrowserSigningIdentity } from "@psi/signingIdentityStore";
import type { ColumnSamples } from "@psi/columnSamples";
import type { ConfigurationHandBackAnswer } from "@psi/jobClient/mountedConfigClient";
import type { ConfigurationTerms } from "@console/configurationHandBack";
import type { DisclosureChoice } from "@psi/metadataEditing";
import type { MintedConsoleInvitation } from "@alcove/console-job-api/consoleInvitation";
import type { OtherSettingsSend } from "@console/useOtherSettings";
import type { PageMint } from "./keptConfigurationSettingsModel";
import type { PendingInvitation } from "./pendingInvitation";
import type { Section } from "./stepRestore";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";
import type { SharedSigningKeysAnswer } from "@psi/jobClient/signingIdentityClient";
import type { SignalingServerProjection } from "@alcove/console-job-api/signalingServer";

import type {
  HostedSftpConnectionErrors,
  HostedSftpConnectionValues,
} from "./hostedSftpConnection";

import type { CSVFirstRows, CSVRow } from "@alcove/csv/file";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";
import type { SemanticType } from "@alcove/linkage-terms/semanticType";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import type { TransformRefusal } from "@alcove/standardization/linkageSatisfiability";
import type { WebRTCEndpoint } from "@alcove/core/config/invitation";

/** Stable empty inputs for {@link useNonEmptyRates} before a file is acquired,
 * so the hook's controller is not rebuilt every render on a fresh `[]` identity
 * (the AcceptorScreen lift). */
const EMPTY_ROWS: ReadonlyArray<CSVRow> = [];
const EMPTY_STANDARDIZATION: Standardization = [];

/** Stable "no file yet" coverage input and preview samples, so the coverage hook's
 * provider is not rebuilt every render on a fresh identity before a file is
 * acquired. The empty-rows coverage input drives the hosted worker provider over no
 * rows (an empty coverage), never a console fetch. */
const EMPTY_COVERAGE_INPUT: CoverageInput = {
  kind: "rows",
  rows: EMPTY_ROWS,
};
const EMPTY_COLUMN_SAMPLES: ColumnSamples = new Map();

/** The Connection settings and Allowed relays an invitation took at the
 * press of Create: the text the Connection fields showed and its read, and
 * the relays the list keeps, which the invitation names. */
interface CommittedConnectionSettings {
  values: ConnectionSettingsText;
  read: Extract<ExchangeConnectionRead, { ok: true }>;
  allowedRelays: ReadonlyArray<string> | undefined;
}

/** A save of the opened configuration sent: what the review step shows of
 * it, and the steps' terms it took as the file's, where it took any. */
interface WrittenSave {
  save: ConfigurationSaveState;
  termsTaken: string | undefined;
  /** Why no run may start after the save: it changed the SFTP server, and the
   * credential the console held for this run was for the one before. */
  credentialMissing?: string;
}

const SPINE_LABELS: Record<InviterSpineStep, string> = {
  file: "Your file",
  columns: "Matching & sharing",
  review: "Review & create",
};

/** The notice for a browser read whose column-name sanitation changed any
 * header position; undefined when it changed none. */
function sanitizedNoticeFor(
  positions: ReadonlyArray<number>,
): AlertContent | undefined {
  return positions.length > 0 ? sanitizedColumnsAlert(positions) : undefined;
}

/**
 * The alert for a mint that refused this file. The mint re-parses the retained file
 * and re-checks it, so it fails in the same user-actionable ways the file step gates
 * on; both mint surfaces (create and save) render this one composition, so they
 * cannot state the same refusal in different words. Exhaustive over
 * {@link InvitationFileFailure}, so a new refusal reason cannot reach either surface
 * as the generic "something went wrong".
 */
function invitationFileAlert(failure: InvitationFileFailure): AlertContent {
  switch (failure.kind) {
    case "unreadable":
      return {
        title: "Could not read your file",
        message: sanitizeErrorForDisplay(failure.cause),
      };
    case "unnameable":
      return unnameableColumnsAlert(
        failure.positions,
        failure.sanitizedPositions,
      );
    case "overlong":
      return overlongColumnsAlert(failure.positions);
    case "unlinkable":
      return unlinkableFileAlert(failure.refusal);
  }
}

/**
 * The alert for a mint the transform check refused. Both mint surfaces render this
 * one composition, as they do {@link invitationFileAlert}, and it is exhaustive over
 * {@link TransformRefusal}, so a refusal added there cannot reach either
 * surface as the generic "something went wrong".
 *
 * The words are this app's own and interpolate only what core narrowed for it -- a
 * step label that is a build literal, and two counts -- so an imported terms
 * document, which a partner may have authored, cannot echo a byte of itself here.
 */
function transformRefusalAlert(refusal: TransformRefusal): AlertContent {
  switch (refusal.reason) {
    case "uncompilable-step":
      return {
        title: "A transform step cannot be built",
        message:
          `One transform step (${refusal.stepLabel}) cannot be built from the ` +
          "settings it declares, so the exchange would stop before it matched " +
          "anything. Open that step in your linkage keys or cleaning steps and " +
          "correct its settings, or remove the step.",
      };
    case "too-many-steps":
      return {
        title: "These terms declare too many transform steps",
        message:
          `Your linkage keys and cleaning steps declare ${refusal.declaredSteps} ` +
          `transform steps together, more than the limit of ${refusal.maxSteps}. ` +
          "Reduce the number of linkage keys, key elements, or transform steps " +
          "they declare.",
      };
  }
}

/** The SFTP connection fields' errors, for the fields typed in so far: an
 * empty required field holds the create without an error under it. The two
 * folders show theirs while blank, since choosing separate folders is what
 * makes them required. */
function typedFieldErrors(
  values: HostedSftpConnectionValues,
): HostedSftpConnectionErrors {
  const errors = hostedSftpConnectionErrors(values);
  return Object.fromEntries(
    Object.entries(errors).filter(
      ([field]) =>
        field === "path" ||
        field === "outboundPath" ||
        values[field as keyof HostedSftpConnectionValues]?.trim() !== "",
    ),
  );
}

// Exhaustive over Section (the Record keying enforces it), so a history entry
// restored by Back/Forward is admitted only when it names a live section -- a
// stale entry from before a deploy renamed a section is ignored rather than
// rendered as an empty work column.
const SECTION_SET: Record<Section, true> = {
  file: true,
  columns: true,
  review: true,
  cleaning: true,
  keys: true,
  agreement: true,
  share: true,
  save: true,
};

function isSection(value: string): value is Section {
  return value in SECTION_SET;
}

// The inviter name the sample seeds, so step 1 lands complete without the
// visitor typing one. Plainly a placeholder, consistent with the synthetic data.
const SAMPLE_INVITER_NAME = "Sample County Agency";

/**
 * The inviter's working surface: one console whose top bar walks the three-step
 * required spine while the work column swaps sections in place. The draft
 * seeds from the file the moment it is read (step 1) and every step-2 edit
 * flows through the shared draft model, so the Customize facts and the
 * disclosure ledger track live. Step 3 is the review-and-create step,
 * `ReviewCreateSection`.
 *
 * Its whole state lives in one reducer ({@link inviterScreenReducer}); this
 * component holds the I/O -- the parse, the mint, the save, and the console's
 * fetches -- and reports each outcome to it as an action.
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
    announcement,
    connectionTuning,
    consoleSource,
    createAlert,
    delimiterChoice,
    demoActive,
    editor,
    editorAnnouncement,
    exchangeFiles,
    expertMode,
    intakeAlert,
    invitation,
    inviterAllowedRelays,
    allowedRelaysEdited,
    lastSpineStep,
    loadedConfiguration,
    loadedSftpForm,
    loadedStepsText,
    loadedTermsBaseline,
    loadedTermsFile,
    manageOffer,
    minting,
    mountedConfiguration,
    name,
    openedOwnSettings,
    openedSftpEdit,
    reading,
    receipts,
    browserSigning,
    rendezvous,
    runDiagnostics,
    sanitizedNotice,
    saveAlert,
    saveFields,
    savedExchange,
    saving,
    section,
    sftpInfo,
    sftpSaveFilePreferred,
    sourceFile,
  } = screenState;

  const delimiterResolution = resolveCsvDelimiter(delimiterChoice);
  const csvDelimiter = delimiterResolution.ok
    ? delimiterResolution.delimiter
    : undefined;

  // A file already read is read again by the new delimiter: its rows, columns,
  // and the terms derived from them all come out of the parse, so keeping the
  // previous reading would mint terms for columns the run does not see. A
  // refused choice reads nothing -- the field states the refusal and the intake
  // is closed until it resolves.
  function changeDelimiter(choice: CsvDelimiterChoice) {
    dispatch({ type: "delimiter-chosen", choice });
    const resolution = resolveCsvDelimiter(choice);
    if (!resolution.ok || sourceFile === undefined) return;
    void readFile(sourceFile, resolution.delimiter);
  }

  // Fetch the console's authored SFTP connection once on a console build; one
  // fetch per console serves the session, and the default transport reads its
  // presence (SFTP when authored). The helper resolves to null on any failure or
  // when none is authored, so the SFTP card asks for a connection and Run is
  // held until one is authored.
  useEffect(() => {
    if (!isConsoleBuild() || sftpInfo !== undefined) return;
    let cancelled = false;
    void fetchSftpConnection().then((info) => {
      if (!cancelled) dispatch({ type: "console-sftp-resolved", info });
    });
    return () => {
      cancelled = true;
    };
  }, [sftpInfo]);

  // The coordination server a WebRTC run connects through, read once on a
  // console build and replaced when the operator sets or clears it.
  const [signalingServer, setSignalingServer] = useState<
    SignalingServerProjection | null | undefined
  >(undefined);
  useEffect(() => {
    if (!isConsoleBuild()) return;
    let cancelled = false;
    void fetchSignalingServer().then((server) => {
      if (!cancelled) setSignalingServer((held) => held ?? server);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Each open and each close of the mounted configuration starts a generation,
  // and so does each answer that says the console wrote it and opened it
  // again: a written save, a made update and an applied one. What an action
  // on the opened configuration reached is shown only under the generation it
  // started in; the ref is the one an answer arriving later compares against.
  const configurationGeneration = useRef(0);
  const [shownConfigurationGeneration, setShownConfigurationGeneration] =
    useState(0);
  function nextConfigurationGeneration(): number {
    configurationGeneration.current += 1;
    setShownConfigurationGeneration(configurationGeneration.current);
    return configurationGeneration.current;
  }
  // A start runs the configuration it was chosen on, so it and whatever opens,
  // closes, or rewrites the configuration exclude each other: each is refused
  // while the other is under way. The refs decide, for a handler closed over an
  // earlier render; `minting` and `configurationBusy` hold the controls.
  const startUnderWay = useRef(false);
  const configurationActions = useRef(0);
  const [configurationBusy, setConfigurationBusy] = useState(false);
  async function changeConfiguration(
    action: () => Promise<void>,
  ): Promise<void> {
    if (startUnderWay.current) return;
    configurationActions.current += 1;
    setConfigurationBusy(true);
    try {
      await action();
    } finally {
      configurationActions.current -= 1;
      setConfigurationBusy(configurationActions.current > 0);
    }
  }
  // The console wrote the open configuration's file, which the screen does
  // not read again: a new generation, whose check has yet to answer.
  function markConfigurationRewritten(): void {
    nextConfigurationGeneration();
    dispatch({ type: "opened-configuration-rewritten" });
  }
  // The settings of an alcove.yaml in the working folder, which an invitation
  // made here takes in place of these steps', read each time the operator
  // reaches a step before the run, each time an open configuration's file is
  // opened or written, and when the tab regains focus. A read started on
  // return does not overlap one in flight, and keeps the held answer where it
  // fails.
  const workingFolderSettings = useWorkingFolderSettings(
    isConsoleBuild() && section !== "share",
    section,
    shownConfigurationGeneration,
  );
  // The settings of the open configuration none of the steps' cards edit.
  const otherSettings = useOtherSettings(
    isConsoleBuild() &&
      section === "review" &&
      mountedConfiguration.status === "opened",
    openedChannel(mountedConfiguration),
    workingFolderSettings,
  );
  const otherSettingsBlocked = Object.keys(otherSettings.problems).length > 0;
  // A written save's other settings, and what the page shows of the file as
  // the console opened it again after writing them.
  function otherSettingsWritten(
    answer: ConfigurationHandBackAnswer,
    sent: OtherSettingsSend | undefined,
  ): void {
    if (answer.kind !== "written" || sent === undefined) return;
    otherSettings.onSaved(sent);
    if (answer.reopened !== undefined)
      dispatch({
        type: "opened-configuration-reopened",
        answer: answer.reopened,
      });
  }
  // A terms update the operator pasted, or the file they chose for one, held
  // here rather than in the intake so that opening the configuration again
  // keeps it. Choosing a file empties the field and typing in the field drops
  // the file, so the intake checks and applies one update. Each choice of a
  // file, and each refresh of the list, is numbered, so the file is read and
  // checked again even where its name is the same.
  const [pastedTermsUpdate, setPastedTermsUpdate] = useState("");
  const [chosenTermsUpdateFile, setChosenTermsUpdateFile] = useState<
    ChosenTermsUpdateFile | undefined
  >(undefined);
  const termsUpdateFileChoices = useRef(0);
  const [termsUpdateFilesListed, setTermsUpdateFilesListed] = useState(0);
  // What the update given would change in the opened configuration, held with
  // the update and the configuration generation it was asked for
  // ({@link HeldTermsPreview}).
  const [termsPreview, setTermsPreview] = useState<
    HeldTermsPreview | undefined
  >(undefined);
  function changePastedTermsUpdate(pasted: string): void {
    setPastedTermsUpdate(pasted);
    setChosenTermsUpdateFile(undefined);
  }
  function chooseTermsUpdateFile(fileName: string): void {
    termsUpdateFileChoices.current += 1;
    setChosenTermsUpdateFile({
      name: fileName,
      choice: termsUpdateFileChoices.current,
    });
    setPastedTermsUpdate("");
  }
  function refreshTermsUpdateFiles(): void {
    termsUpdateFileChoices.current += 1;
    const choice = termsUpdateFileChoices.current;
    setChosenTermsUpdateFile((held) =>
      held === undefined ? undefined : { name: held.name, choice },
    );
  }

  // Open the configuration the operator mounted. The read answers here and the
  // reducer decides what it may change, the delimiter included.
  async function openMountedConfiguration(): Promise<void> {
    if (isConsoleBuild()) await dropSuppliedCredentials();
    await rereadMountedConfiguration();
  }
  function openConfigurationAgain(): void {
    void changeConfiguration(openMountedConfiguration);
  }
  // Read the configuration again after the console wrote it, keeping any
  // credential held for the run that follows.
  async function rereadMountedConfiguration(): Promise<void> {
    nextConfigurationGeneration();
    await readMountedConfiguration();
  }
  async function readMountedConfiguration(): Promise<void> {
    otherSettings.reset();
    dispatch({ type: "mounted-configuration-reading" });
    dispatch({
      type: "mounted-configuration-read",
      answer: await fetchMountedConfiguration(),
    });
  }
  // The console applied terms to alcove.yaml, or pinned another certificate in
  // it, for a run this page has left, or found on the file step, so an open
  // file is read again.
  function readAfterRunWrite(): void {
    if (configurationOpenNow() && !writeUnconfirmedNow.current)
      void changeConfiguration(rereadMountedConfiguration);
  }
  // For a run shown when this render's handlers were made: leaving it reads
  // the file, which moves the generation on.
  function readAfterLeftRunWrite(): void {
    if (shownConfigurationGeneration !== configurationGeneration.current)
      readAfterRunWrite();
  }
  // Counts the starts stopped over the signing key check of a changed shared
  // folder, each of which opens the receipts card.
  const [sharedFolderStops, setSharedFolderStops] = useState(0);
  // The signing key check made during a start, which the start and each showing
  // of the review step's warning share, whichever asks first, so the stop and
  // the warning show one answer. The end of the start drops it: a key can be
  // moved at any time, so a later warning asks afresh.
  const startKeyCheck = useRef<{
    question: string;
    answer: Promise<SharedSigningKeysAnswer>;
  }>(undefined);
  function askSharedSigningKeys(
    ...[sharedFolders, identityLocation]: Parameters<AskSharedSigningKeys>
  ): Promise<SharedSigningKeysAnswer> {
    const question = JSON.stringify([
      configurationGeneration.current,
      sharedFolders,
      identityLocation ?? null,
    ]);
    if (startKeyCheck.current?.question === question)
      return startKeyCheck.current.answer;
    const answer = fetchSharedSigningKeys(sharedFolders, identityLocation);
    if (startUnderWay.current) startKeyCheck.current = { question, answer };
    return answer;
  }
  // A write of the opened configuration whose answer did not say whether it
  // was made: until the operator opens the file again, no step's action writes
  // it or runs it. The ref is what a handler closed over an earlier render
  // reads.
  const unconfirmedWrite = unconfirmedWriteAlert(screenState)?.unconfirmedWrite;
  const writeUnconfirmed = unconfirmedWrite !== undefined;
  const writeHeldReason = writeUnconfirmed ? UNCONFIRMED_WRITE_HOLD : undefined;
  const startHeldReason = minting ? START_UNDER_WAY_HOLD : undefined;
  const notReopenedReason =
    unconfirmedWrite === undefined
      ? undefined
      : configurationNotReopenedReason(unconfirmedWrite.read);
  const writeUnconfirmedNow = useRef(writeUnconfirmed);
  useEffect(() => {
    writeUnconfirmedNow.current = writeUnconfirmed;
  }, [writeUnconfirmed]);
  // What the review step shows of the actions on the file goes with it, since
  // the file can hold something else.
  function holdUnconfirmedWrite(write: ConfigurationWrite): void {
    dispatch({ type: "configuration-write-unconfirmed", write });
    setConfigurationSave({ status: "idle" });
    setStartSaveWarnings([]);
    setTermsUpdate(CONSOLE_TERMS_UPDATE_IDLE);
    setTermsSaveAndMake(TERMS_SAVE_AND_MAKE_IDLE);
    setTermsApply((held) => ({ ...held, state: CONSOLE_TERMS_APPLY_IDLE }));
  }

  // Where saving the opened configuration back to the folder stands. Cleared
  // when a configuration is opened or closed, since a save names the file
  // that was open.
  const [configurationSave, setConfigurationSave] =
    useState<ConfigurationSaveState>({ status: "idle" });
  useEffect(() => {
    setConfigurationSave({ status: "idle" });
  }, [mountedConfiguration.status]);

  // What the save a start of the opened configuration makes first warned of,
  // shown with the run, or on the review step where the start then failed.
  const [startSaveWarnings, setStartSaveWarnings] = useState<Array<string>>([]);

  // The opened configuration's own terms, while the steps hold no edit of
  // them. The run then runs the file as written: a save sends none of them
  // unless the operator gave another name, the page checks none of them and
  // shows them in place of the steps' draft, and the CLI judges them against
  // the input.
  const openedStanding = useMemo(
    () =>
      openedTermsStanding({
        acquired,
        editor,
        loadedConfiguration,
        loadedStepsText,
        loadedTermsFile,
        mountedConfiguration,
      }),
    [
      acquired,
      editor,
      loadedConfiguration,
      loadedStepsText,
      loadedTermsFile,
      mountedConfiguration,
    ],
  );
  const openedTermsUnedited = openedStanding?.terms;
  const openedTermsShown = useMemo(
    () =>
      openedTermsUnedited === undefined || editor === undefined
        ? undefined
        : openedTermsStated(openedTermsUnedited, editor),
    [openedTermsUnedited, editor],
  );

  // The hand-back the steps hold now, where the opened configuration is a
  // webrtc one, which the console saves before it runs it in place, or saves
  // back where its run is withheld: what a save sends, and what a written
  // save is compared against to say whether it still holds. An sftp or
  // filedrop one is saved through its own settings instead.
  const saveBackOffered = runWithheldReason(mountedConfiguration) !== undefined;
  const openedRunsInPlace = opensInPlace(mountedConfiguration);
  const handsBackInPlace =
    openedRunsInPlace && openedChannel(mountedConfiguration) === "webrtc";
  const currentHandBack = useMemo(() => {
    if (!handsBackInPlace || editor === undefined) return undefined;
    if (
      openedTermsUnedited === undefined &&
      !reviewValidation(editor).canGenerate
    )
      return undefined;
    return configurationHandBack({
      editor,
      ...(openedTermsUnedited !== undefined
        ? { terms: openedTermsUnedited }
        : {}),
      csvDelimiter,
      receipts,
    });
  }, [handsBackInPlace, editor, openedTermsUnedited, csvDelimiter, receipts]);

  const otherSettingsShown =
    openedRunsInPlace && mountedConfiguration.status === "opened";
  // A webrtc configuration's steps are saved at the start; an edit of its
  // other settings can also be saved on its own, as its run may need one.
  const savesOtherSettingsHere =
    handsBackInPlace &&
    (otherSettings.toSave !== undefined || configurationSave.status !== "idle");

  // Write the settings these steps edit into the opened configuration's file,
  // for a channel the console does not conduct: the save sends what the steps
  // hold, and any edit of the other settings, connection ones among them.
  async function saveConfiguration(): Promise<void> {
    setConfigurationSave({ status: "saving" });
    const written = await writeHandBack({ savesTerms: false });
    setConfigurationSave(written?.save ?? { status: "idle" });
  }
  // The terms a save writes into the opened configuration, where it is made to
  // write them (`savesTerms`): the steps' where the operator changed a term, a
  // column role or a cleaning step, and the file's own under the name typed
  // where only that differs. `saved` is what the first leaves the steps
  // compared against.
  function termsToSave(
    session: InviterEditor,
    savesTerms: boolean,
  ): {
    terms?: ConfigurationTerms;
    saved?: ReturnType<typeof openedTermsSaved>;
  } {
    if (!savesTerms) return {};
    if (openedStanding !== undefined)
      return openedStanding.renamed ? { terms: openedStanding.terms } : {};
    if (!openedTermsFileHeld) return {};
    const terms = buildAdvancedInvite(session.draft);
    return { terms, saved: openedTermsSaved(session, terms) };
  }
  // The steps' own settings, with the terms {@link termsToSave} gives.
  async function writeHandBack({
    savesTerms,
  }: {
    savesTerms: boolean;
  }): Promise<WrittenSave | undefined> {
    if (
      writeUnconfirmedNow.current ||
      currentHandBack === undefined ||
      editor === undefined
    )
      return undefined;
    const sent = currentHandBack;
    const { terms, saved } = termsToSave(editor, savesTerms);
    const generation = configurationGeneration.current;
    const others = otherSettings.toSave;
    const answer = await saveOpenedConfiguration({
      ...(terms !== undefined
        ? { ...sent, ...terms }
        : handBackWithoutTerms(
            sent,
            ownChoiceFields({
              draft: editor.draft,
              sendsTerms: false,
              stepsTerms: sent.linkageTerms,
              fileTerms: loadedConfiguration?.linkageTerms,
            }),
          )),
      ...(others !== undefined ? { otherSettings: others.values } : {}),
    });
    if (answer.kind === "unavailable") return saveUnconfirmed();
    otherSettingsWritten(answer, others);
    return {
      save: configurationSaveState(answer, sent),
      termsTaken: afterSave(answer, saved, generation),
    };
  }
  function saveUnconfirmed(): WrittenSave {
    holdUnconfirmedWrite("save");
    return { save: { status: "idle" }, termsTaken: undefined };
  }
  // A save that wrote the file leaves it to a new check. A written save that
  // sent the terms, of a configuration still the one open when it was sent,
  // moves the terms the steps are compared against to those it wrote, which
  // the console opened again; the terms it took, where it did.
  function afterSave(
    answer: ConfigurationHandBackAnswer,
    savedTerms: ReturnType<typeof openedTermsSaved>,
    generation: number,
  ): string | undefined {
    const onTime = generation === configurationGeneration.current;
    if (configurationRewritten(answer)) markConfigurationRewritten();
    if (
      !onTime ||
      savedTerms === undefined ||
      answer.kind !== "written" ||
      answer.reopenRefusal !== undefined
    )
      return undefined;
    dispatch(savedTerms);
    return savedTerms.baseline;
  }

  // Close the open configuration: it stops being an input here, so the draft
  // falls back to what the file's own headers infer and the reducer drops
  // everything else the load filled, a pasted or chosen terms update included.
  async function closeMountedConfiguration(): Promise<void> {
    nextConfigurationGeneration();
    const dropped = isConsoleBuild() ? dropSuppliedCredentials() : undefined;
    setPastedTermsUpdate("");
    setChosenTermsUpdateFile(undefined);
    otherSettings.reset();
    dispatch({
      type: "loaded-configuration-discarded",
      ...(acquired !== undefined
        ? { editor: editorFromCsv(name, acquired) }
        : {}),
    });
    await dropped;
  }

  // The open configuration's terms over the file the file step holds: the
  // import rebuilds each field's binding against the operator's own columns, so
  // it runs once the file is read and again for the next file read while the
  // configuration is open -- a draft seeded from a file's headers alone would
  // disclose a column the configuration states is kept back. The own-column
  // and matched-key choices go on first, because the import reads them off the
  // draft it rebuilds from. The transport the file's channel selects goes on in
  // the reducer, which holds it.
  useEffect(() => {
    if (
      loadedConfiguration === undefined ||
      editor === undefined ||
      acquired === undefined ||
      loadedTermsFile === acquired
    )
      return;
    const applied = editorWithLoadedTerms(
      editorWithIncludeMatchingKey(
        editorWithIncludeOwnColumns(editor, loadedConfiguration.ownColumns),
        loadedConfiguration.matchingKey,
      ),
      acquired,
      loadedConfiguration,
    );
    dispatch({
      type: "loaded-terms-applied",
      file: acquired,
      editor: applied.editor,
      notApplied: applied.notApplied,
      notCovered: applied.notCovered,
      keysNotSupplied: applied.keysNotSupplied,
    });
  }, [acquired, editor, loadedConfiguration, loadedTermsFile]);

  // Fetch the console's rendezvous mount once on a console build; the mount is
  // boot-static on the server, so one fetch per console serves the session. The
  // helper resolves to `{ configured: false }` on any failure, so the filedrop
  // card stays disabled unless the console confirms a mounted directory.
  useEffect(() => {
    if (!isConsoleBuild() || rendezvous !== undefined) return;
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
    isConsoleBuild(),
    sftpConfigured,
    rendezvousConfigured,
    sftpSaveFilePreferred,
    configurationChannel,
  );
  const invitationMinted = mintedInvitation(invitation);
  const committed = committedMint({
    shareInvitation: invitationMinted,
    shareMintedOverKeptConfiguration: mintedOverKeptConfigurationState,
    saved: savedExchange,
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
  // How the chosen transport runs, from the chooser's own policy: the create
  // branch and the live run both read it.
  const chosenRunMode = transportRunMode(available, transport);
  // The browser exchange's Connection settings, in its transport card on the
  // hosted build: the coordination server, starting from this site's, the
  // switch and the exchange's own relays. Pressing Create commits their text
  // and its read, and the Allowed relays list: the invitation names them and
  // keeps them for the run and a save as a recurring exchange. While it is
  // created and once it exists the fields show the committed values, fixed; a
  // failed create or a start over returns them to the draft as typed.
  const pageProtocol =
    typeof window === "undefined" ? "https:" : window.location.protocol;
  const [siteServer] = useState(() =>
    isConsoleBuild() ? "" : siteSignalingServerText(pageProtocol),
  );
  const [connectionText, setConnectionText] = useState<ConnectionSettingsText>(
    () => ({
      server: siteServer,
      turn: "",
      stun: "",
      websocket: "",
      defaultRelayOn: false,
    }),
  );
  // The exchange's Cloudflare TURN key. Its token is held here alone: the read
  // returns the key id without it, and it is dropped when the run fails or the
  // person leaves the finished run, which offers to save it.
  const [turnKeyText, setTurnKeyText] =
    useState<TurnProviderText>(NO_TURN_KEY_TEXT);
  const changeTurnKey = (change: Partial<TurnProviderText>) =>
    setTurnKeyText((text) => ({ ...text, ...change }));
  const allowedRelayLines =
    parseExchangeAllowedRelayLines(inviterAllowedRelays);
  const connectionRead = exchangeConnectionRead(
    connectionText,
    siteServer,
    pageProtocol,
    turnKeyText,
    allowedRelayLines.ok ? allowedRelayLines.entries : undefined,
  );
  const [committedConnection, setCommittedConnection] =
    useState<CommittedConnectionSettings>();
  const connectionCommitted =
    minting || invitation !== undefined ? committedConnection : undefined;
  const connectionShown = connectionCommitted?.values ?? connectionText;
  const ownRelayShown =
    connectionCommitted !== undefined
      ? connectionCommitted.read.ownRelay
      : connectionRead.ok
        ? connectionRead.ownRelay
        : undefined;
  const connectionSettingsOffered =
    !isConsoleBuild() && transport === "browser";
  // The browser exchange's Allowed relays, set in its transport card on the
  // hosted build where the run lists a relay for them to keep or leave out,
  // or where they hold a list or were edited. Pressing Create commits their
  // parse: the invitation names only the relays they keep and holds the list,
  // which the run and a save as a recurring exchange read. From the press on
  // the field is fixed on the committed list.
  const allowedRelaysOffered =
    !isConsoleBuild() &&
    transport === "browser" &&
    (inviterAllowedRelays !== "" ||
      allowedRelaysEdited ||
      invitation?.allowedRelays !== undefined ||
      turnKeyText.keyId.trim() !== "" ||
      runListsRelay(undefined, {
        readOwn: () => ownRelayRead(ownRelayShown),
        switchedOn: () => connectionShown.defaultRelayOn,
      }));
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
  const stepsTerms = useMemo(
    () =>
      editor === undefined
        ? undefined
        : canonicalPartnerBoundTerms(buildAdvancedInvite(editor.draft)),
    [editor],
  );
  // The steps' terms as the latest render holds them, for a save that finishes
  // in a handler closed over an earlier render.
  const stepsTermsNow = useRef(stepsTerms);
  useEffect(() => {
    stepsTermsNow.current = stepsTerms;
  }, [stepsTerms]);
  const openedTermsFileHeld =
    loadedTermsFile !== undefined && loadedTermsFile === acquired;
  // Whether a start would save terms the partner does not hold. While the
  // steps are as the file filled them, none are saved, though they can differ
  // from a file the open could place only in part.
  const openedTermsEdited =
    editor !== undefined &&
    openedTermsFileHeld &&
    openedStanding === undefined &&
    loadedTermsBaseline !== undefined &&
    stepsTerms !== loadedTermsBaseline;
  // A terms update made from the opened configuration as the file states it,
  // cleared when the configuration is opened again or closed, or the steps'
  // terms change, so a shown update is always the file's; an answer that
  // arrives after such a change is dropped. A save that takes the steps'
  // terms as the file's changes neither, so the update made after it is kept.
  const [termsUpdate, setTermsUpdate] = useState<ConsoleTermsUpdateState>(
    CONSOLE_TERMS_UPDATE_IDLE,
  );
  const termsUpdateGeneration = useRef(0);
  useEffect(() => {
    termsUpdateGeneration.current += 1;
    setTermsUpdate(CONSOLE_TERMS_UPDATE_IDLE);
  }, [mountedConfiguration.status, stepsTerms, openedTermsFileHeld]);
  // A made update may rewrite alcove.yaml, which the console then opens
  // again, so it starts a configuration generation, as an applied update
  // does: a list of changes held from before is dropped and asked for again.
  async function makeTermsUpdate(): Promise<void> {
    if (writeUnconfirmedNow.current) return;
    const generation = termsUpdateGeneration.current;
    setTermsUpdate({ status: "making" });
    const outcome = await makeConsoleTermsUpdate();
    if (outcome.kind === "unconfirmed")
      return holdUnconfirmedWrite("terms-update");
    if (outcome.kind === "made") markConfigurationRewritten();
    if (outcome.kind === "made" && outcome.file.written)
      setTermsUpdateFilesListed((listed) => listed + 1);
    if (generation !== termsUpdateGeneration.current) return;
    setTermsUpdate({ status: "done", outcome });
  }
  // The edited-terms warning's action: check the steps' terms as a start does,
  // save the steps, terms included, then make the update from the saved file.
  // Refused terms are not saved, and the review step shows why. A save that is
  // written and opened again takes the steps' terms as the file's, which clears
  // the warning and shows the update action, and the update is made at once. A
  // save that ends otherwise shows its own state in the warning and makes no
  // update.
  const [termsSaveAndMake, setTermsSaveAndMake] =
    useState<TermsSaveAndMakeState>(TERMS_SAVE_AND_MAKE_IDLE);
  useEffect(() => {
    setTermsSaveAndMake(TERMS_SAVE_AND_MAKE_IDLE);
  }, [mountedConfiguration.status, openedTermsEdited]);
  async function saveAndMakeTermsUpdate(): Promise<void> {
    const offered = termsUpdateOffered(mountedConfiguration, {
      termsEdited: false,
    });
    const source = mintSource();
    if (editor === undefined || source === undefined) return;
    setTermsSaveAndMake({ status: "saving" });
    setStartSaveWarnings([]);
    dispatch({ type: "terms-check-started" });
    const checked = await checkEditedTerms({
      ...stepsSettings(editor, source),
      ...buildAdvancedInvite(editor.draft),
      allowedRelays: undefined,
    });
    if (checked === undefined) {
      setTermsSaveAndMake(TERMS_SAVE_AND_MAKE_IDLE);
      return;
    }
    const written =
      ownSettingsDrafts !== undefined
        ? await writeOwnSettings({ savesTerms: true })
        : await writeHandBack({ savesTerms: true });
    if (written === undefined) {
      setTermsSaveAndMake(TERMS_SAVE_AND_MAKE_IDLE);
      return;
    }
    const notMade = termsSaveAndMakeAfterSave(written.save);
    if (notMade !== undefined) {
      setTermsSaveAndMake(notMade);
      return;
    }
    setConfigurationSave(written.save);
    setTermsSaveAndMake(TERMS_SAVE_AND_MAKE_IDLE);
    if (
      offered &&
      written.termsTaken !== undefined &&
      written.termsTaken === stepsTermsNow.current
    )
      await makeTermsUpdate();
  }
  // A pasted or chosen terms update applied to the opened configuration, with
  // the configuration generation its outcome belongs to. Whether an apply is
  // in flight does not follow the generation: it holds from the start until
  // the answer arrives, across reopens and closes, so no second apply starts.
  // An answer arriving under a later generation is dropped, except an applied
  // one while a configuration is open: the file changed, so it is read again
  // and the outcome belongs to that read. One that does not say whether the
  // update was applied holds the steps whichever generation it arrives in.
  const [termsApply, setTermsApply] = useState<{
    state: ConsoleTermsApplyState;
    generation: number;
  }>({ state: CONSOLE_TERMS_APPLY_IDLE, generation: 0 });
  const [termsApplying, setTermsApplying] = useState(false);
  const termsApplyInFlight = useRef(false);
  const mountedConfigurationStatus = useRef(mountedConfiguration.status);
  useEffect(() => {
    mountedConfigurationStatus.current = mountedConfiguration.status;
  }, [mountedConfiguration.status]);
  const configurationOpenNow = (): boolean =>
    mountedConfigurationStatus.current === "opened" ||
    mountedConfigurationStatus.current === "reading";
  const termsApplyShown: ConsoleTermsApplyState = termsApplying
    ? { status: "applying" }
    : termsApply.generation === shownConfigurationGeneration
      ? termsApply.state
      : CONSOLE_TERMS_APPLY_IDLE;
  // The list and Apply are shown only for the held preview's own update and
  // configuration generation ({@link shownTermsPreview}), and Apply sends the
  // text that preview checked ({@link termsApplyUpdate}). A change to either
  // asks again, and the request for the earlier pair is abandoned, which
  // stops its child. No preview is asked for while an apply runs, since the
  // apply holds the files the preview reads, or while a write is not
  // confirmed, since the console can still be writing.
  const [termsPreviewAsked, setTermsPreviewAsked] = useState(0);
  const configurationOpened = mountedConfiguration.status === "opened";
  useEffect(() => {
    const source = termsUpdateSourceShown(
      chosenTermsUpdateFile,
      pastedTermsUpdate,
    );
    if (
      !configurationOpened ||
      termsApplying ||
      writeUnconfirmed ||
      source === undefined
    )
      return;
    const generation = shownConfigurationGeneration;
    const request = new AbortController();
    const delay = setTimeout(() => {
      void previewConsoleTermsUpdate(
        termsPreviewSourceOf(source),
        request.signal,
      ).then((outcome) => {
        if (!request.signal.aborted)
          setTermsPreview({ source, generation, outcome });
      });
    }, TERMS_PREVIEW_DELAY_MS);
    return () => {
      clearTimeout(delay);
      request.abort();
    };
  }, [
    configurationOpened,
    termsApplying,
    writeUnconfirmed,
    chosenTermsUpdateFile,
    pastedTermsUpdate,
    shownConfigurationGeneration,
    termsPreviewAsked,
  ]);
  // What `alcove check` finds in the opened configuration, asked for once it
  // is open and again in each generation of it. The settings show without
  // waiting for the answer, and one for an earlier generation is dropped, also
  // where it arrives after a write and before the screen renders again.
  const checksConfiguration =
    isConsoleBuild() &&
    configurationOpened &&
    !writeUnconfirmed &&
    !minting &&
    section !== "share";
  useEffect(() => {
    if (!checksConfiguration) return;
    const generation = shownConfigurationGeneration;
    const request = new AbortController();
    void fetchConfigurationCheck(request.signal).then((check) => {
      if (
        !request.signal.aborted &&
        generation === configurationGeneration.current
      )
        dispatch({ type: "opened-configuration-checked", check });
    });
    return () => request.abort();
  }, [checksConfiguration, shownConfigurationGeneration]);
  const termsUpdateSource = termsUpdateSourceShown(
    chosenTermsUpdateFile,
    pastedTermsUpdate,
  );
  const termsPreviewAnswered = shownTermsPreview(
    termsPreview,
    termsUpdateSource,
    shownConfigurationGeneration,
  );
  const termsPreviewShown: ShownTermsPreview =
    writeUnconfirmed && termsPreviewAnswered.status === "checking"
      ? { status: "empty" }
      : termsPreviewAnswered;
  const termsApplyRequest = termsApplyUpdate(termsPreviewShown);
  // A `preview-changed` answer replaces the held list with the one the
  // console's check just listed, in the same update that ends the apply, so
  // Apply is offered again only beside that list. An update not known to be
  // applied stays given, to be checked against the file once it is opened
  // again.
  async function applyTermsUpdate(): Promise<void> {
    if (termsApplyInFlight.current || writeUnconfirmedNow.current) return;
    const source = termsUpdateSource;
    const request = termsApplyRequest;
    if (source === undefined || request === undefined) return;
    termsApplyInFlight.current = true;
    setTermsApplying(true);
    const generation = configurationGeneration.current;
    const outcome = await applyConsoleTermsUpdate(request);
    termsApplyInFlight.current = false;
    const onTime = generation === configurationGeneration.current;
    if (outcome.kind === "preview-changed" && onTime)
      setTermsPreview({
        source,
        generation,
        outcome: { ...outcome, kind: "preview" },
      });
    setTermsApplying(false);
    if (outcome.kind === "unconfirmed")
      return holdUnconfirmedWrite("terms-apply");
    if (outcome.kind !== "applied") {
      if (onTime)
        setTermsApply({ state: { status: "done", outcome }, generation });
      return;
    }
    if (source.kind === "pasted")
      setPastedTermsUpdate((held) => (held === source.update ? "" : held));
    else
      setChosenTermsUpdateFile((held) =>
        held?.choice === source.choice ? undefined : held,
      );
    if (!onTime && !configurationOpenNow()) return;
    setTermsApply({
      state: { status: "done", outcome },
      generation: nextConfigurationGeneration(),
    });
    await readMountedConfiguration();
  }
  // An opened sftp or filedrop configuration's own Save writes the steps' own
  // settings into the file. Starting a run of one, which runs the file in
  // place, saves them first, terms included where they changed. A save waits
  // for terms the review step can build, which the two choices narrowed to
  // the terms are read against.
  const settingsTerms =
    editor === undefined
      ? undefined
      : (openedTermsUnedited?.linkageTerms ?? reviewValidation(editor).terms);
  const stepsOwnChoices =
    editor === undefined
      ? undefined
      : ownChoiceFields({
          draft: editor.draft,
          sendsTerms: true,
          stepsTerms: settingsTerms,
          fileTerms: undefined,
        });
  // The server an opened sftp file names, with the change made to it here.
  const openedServer = openedSftpServer(mountedConfiguration);
  const shownOpenedServer =
    openedServer !== undefined && openedSftpEdit !== undefined
      ? editedSftpServer(openedServer, openedSftpEdit)
      : openedServer;
  const ownSettingsDrafts =
    openedOwnSettings !== undefined &&
    editor !== undefined &&
    (configurationChannel === "sftp" || configurationChannel === "filedrop")
      ? {
          channel: configurationChannel,
          connectionTuning,
          exchangeFiles: withRequiredRetain(
            exchangeFiles,
            usesSeparateFolders(shownOpenedServer),
          ),
          csvDelimiter,
          includeOwnColumns: stepsOwnChoices?.includeOwnColumns,
          includeMatchingKey: stepsOwnChoices?.includeMatchingKey,
          receipts,
        }
      : undefined;
  // An edit of the other settings still to be saved, as a written save is
  // compared against what the steps hold.
  const otherSettingsEdited =
    otherSettings.toSave === undefined ? {} : { otherSettingsEdited: true };
  const currentOwnSettings =
    ownSettingsDrafts === undefined
      ? undefined
      : {
          ...ownSettings(ownSettingsDrafts),
          ...(openedSftpEdit !== undefined ? { connectionEdited: true } : {}),
          ...otherSettingsEdited,
        };
  const ownSettingsSaveHeld =
    ownSettingsDrafts !== undefined &&
    (ownSettingsHeld(ownSettingsDrafts) || settingsTerms === undefined);

  async function saveOwnSettings(): Promise<void> {
    setConfigurationSave({ status: "saving" });
    const written = await writeOwnSettings({ savesTerms: false });
    setConfigurationSave(written?.save ?? { status: "idle" });
  }
  // The steps' own settings, with the terms {@link termsToSave} gives.
  async function writeOwnSettings({
    savesTerms,
  }: {
    savesTerms: boolean;
  }): Promise<WrittenSave | undefined> {
    if (
      writeUnconfirmedNow.current ||
      openedOwnSettings === undefined ||
      ownSettingsDrafts === undefined ||
      editor === undefined ||
      settingsTerms === undefined
    )
      return undefined;
    const { terms, saved } = termsToSave(editor, savesTerms);
    const choices = ownChoiceFields({
      draft: editor.draft,
      sendsTerms: terms !== undefined,
      stepsTerms: settingsTerms,
      fileTerms: loadedConfiguration?.linkageTerms,
    });
    if (choices === undefined) return undefined;
    const sent = ownSettings({
      ...ownSettingsDrafts,
      includeOwnColumns: choices.includeOwnColumns,
      includeMatchingKey: choices.includeMatchingKey,
    });
    const generation = configurationGeneration.current;
    const others = otherSettings.toSave;
    const answer = await saveOpenedConfigurationSettings({
      ...ownSettingsSave(
        openedOwnSettings,
        sent,
        terms,
        receipts,
        openedSftpEdit !== undefined && loadedSftpForm !== undefined
          ? openedServerChange(loadedSftpForm, openedSftpEdit)
          : undefined,
      ),
      ...(others !== undefined ? { otherSettings: others.values } : {}),
    });
    if (answer.kind === "unavailable") return saveUnconfirmed();
    otherSettingsWritten(answer, others);
    const connection =
      answer.kind === "written" ? answer.connection : undefined;
    if (answer.kind === "written")
      dispatch({
        type: "opened-settings-saved",
        settings: sent,
        ...(openedSftpEdit !== undefined ? { sftpEdit: openedSftpEdit } : {}),
        ...(connection !== undefined ? { connection } : {}),
      });
    const credentialMissing =
      connection === undefined
        ? undefined
        : unsuppliedCredentialWithheldReason(
            withSavedConnection(mountedConfiguration, connection),
          );
    return {
      save: configurationSaveState(answer, ownSettings(ownSettingsDrafts)),
      termsTaken: afterSave(answer, saved, generation),
      ...(credentialMissing !== undefined ? { credentialMissing } : {}),
    };
  }
  const openedConfigurationKeysShown = keysFromOpenedConfiguration(screenState);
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

  // The live run starts the moment a live invitation exists (the hook drives
  // the partner exchange right away) and is torn down when the invitation is
  // discarded or the console unmounts. A `save-file` run mode never runs live:
  // its invitation is minted for the save surface, so it is withheld from the
  // hook and `invitation` alone (not the withheld value) proves nothing dials
  // for a saved exchange. A `server-job` run mode runs live too -- the console
  // performs it -- so it drives the hook exactly as `browser` does.
  const runsLive = chosenRunMode !== "save-file";
  // A hosted SFTP run in this tab: the connection typed on its card, this
  // browser's own SFTP relay, and the password, which is kept only in this
  // state and dropped when the run ends. Create takes the connection and the
  // relay; the run reads the password each time it starts.
  const hostedSftpOffered =
    !isConsoleBuild() && transport === "sftp" && chosenRunMode === "browser";
  const [hostedSftpValues, setHostedSftpValues] =
    useState<HostedSftpConnectionValues>(EMPTY_HOSTED_SFTP_CONNECTION);
  const [sftpPassword, setSftpPassword] = useState("");
  const [sftpRelay, setSftpRelay] = useState(readSftpRelaySetting);
  const [committedHostedSftp, setCommittedHostedSftp] = useState<{
    connection: SFTPConnectionConfig;
    relayUrl: string;
  }>();
  // The connection the run signed in over, pinned to the key it checked, for
  // the save to keep.
  const [signedInSftp, setSignedInSftp] = useState<SFTPConnectionConfig>();
  const hostedSftpHeld = hostedSftpCreateHeld(
    hostedSftpValues,
    sftpPassword,
    sftpRelay.kind === "set",
  );
  const hostedSeparateFolders = hostedSftpValues.outboundPath !== undefined;
  // Separate folders turn keeping every exchange file on for the run. The
  // person's own choice stays in `exchangeFiles`, so naming one folder again
  // restores it. A kept alcove.yaml's own connection is its file's.
  const separateFolders =
    transport === "sftp" &&
    (hostedSftpOffered
      ? hostedSeparateFolders
      : keptConfigurationShown === undefined &&
        usesSeparateFolders(shownOpenedServer ?? sftpConnection));
  const runExchangeFiles = withRequiredRetain(exchangeFiles, separateFolders);
  const { confirmPresentedKey, dialog: hostKeyDialog } =
    useHostKeyConfirmation();
  const { onServerRefusalWait, notice: serverRefusalNotice } =
    useServerRefusalNotice();
  const confirmedKeys = useConfirmedHostKeyMemory();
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
  const {
    run,
    outputs,
    rotatedSecret,
    failure,
    runRecord,
    warnings,
    notices,
    jobId,
    reattached,
    reattaching,
    listeningUntil,
    relayWatch,
    tryAgain,
    partnerCertificateAnswered,
    abandonRun,
  } = useInviterExchange({
    invitation: runsLive ? invitation : undefined,
    inviterName: editor?.draft.identity ?? "",
    channel: transport,
    inputSource,
    options: runOptions,
    runDiagnostics: runDiagnosticsFields,
    receipts: receiptsIntentFields(receipts),
    signer: transport === "browser" ? browserSigner(browserSigning) : undefined,
    mountedConfigurationOpened: runsOpenedConfiguration(mountedConfiguration),
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
    turnToken: {
      token: turnKeyText.token,
      dropToken: () => changeTurnKey({ token: "" }),
      saveOffered:
        section === "share" &&
        !demoActive &&
        runNeedsTurnToken(invitationMinted),
    },
    ...(committedHostedSftp !== undefined && {
      hostedSftp: {
        ...committedHostedSftp,
        password: sftpPassword,
        dropPassword: () => setSftpPassword(""),
        confirmPresentedKey,
        onServerRefusalWait,
        confirmedKeys,
        onSignedIn: setSignedInSftp,
      },
    }),
  });

  // The coverage input, unified across builds: the browser's parsed rows on the
  // hosted build, the mounted-file reference on the console (its sweep is a fetch,
  // not parsed rows). Memoized so a standardization edit reuses the provider and
  // only a new file rebuilds it. The console reads no rows -- `acquired.rawRows` is a
  // throwing getter there -- so this never touches it on that path.
  const coverageInput = useMemo<CoverageInput>(() => {
    if (consoleSource !== undefined)
      return {
        kind: "workFile",
        reference: { name: consoleSource.name },
        ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
      };
    if (!isConsoleBuild() && acquired !== undefined)
      return { kind: "rows", rows: acquired.rawRows };
    return EMPTY_COVERAGE_INPUT;
  }, [acquired, consoleSource, csvDelimiter]);

  // The per-column preview samples the Cleaning tab's before/after preview reads:
  // computed from the browser rows on the hosted build, read from the server-side
  // profile on the console. Kept off `acquired.rawRows` on the console for the same
  // reason as the coverage input.
  const columnSamples = useMemo<ColumnSamples>(() => {
    if (consoleSource !== undefined) return consoleSource.columnSamples;
    if (!isConsoleBuild() && acquired !== undefined)
      return columnSamplesFromRows(acquired.rawRows, acquired.columns);
    return EMPTY_COLUMN_SAMPLES;
  }, [acquired, consoleSource]);

  // Full-CSV coverage for the Cleaning tab, the Customize menu's Cleaning-attention
  // value, and the coverage Problems entry -- one sweep shared by all three, lifted
  // to the console so the fact and the create gate render regardless of the active
  // section (the AcceptorScreen lift). The hook must run every render, so it takes
  // stable empty inputs until a file is acquired.
  const {
    rates,
    pending: ratesPending,
    unavailable: ratesUnavailable,
  } = useNonEmptyRates(
    coverageInput,
    editor?.draft.standardization ?? EMPTY_STANDARDIZATION,
    coverageProvider,
  );
  const cleaningAttention = inviterCleaningAttention(
    editor,
    rates,
    ratesUnavailable,
  );
  // The columns whose header the console's coverage sweep refuses over its length,
  // so the unavailable notice names what tripped the bound. Empty off the console:
  // the hosted sweep runs in this browser, under no such bound.
  const coverageRefusedColumns = useMemo(
    () =>
      consoleSource === undefined
        ? []
        : overlongCoverageColumns(
            editor?.draft.standardization ?? EMPTY_STANDARDIZATION,
            consoleSource.columns,
          ),
    [consoleSource, editor],
  );
  const coverageProblems = cleaningCoverageProblems(editor, rates);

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
    // A run of the opened configuration in place may have changed its file,
    // recording a partner's pin, so the steps are read from the file again
    // and the next save is over the bytes the run left. After a write the
    // console did not confirm, that read waits for the operator to open it.
    if (openedRunsInPlace && !writeUnconfirmedNow.current)
      void changeConfiguration(rereadMountedConfiguration);
  }

  // After the partner's changed terms were applied to the mounted
  // configuration, or a run was refused over a file that names another SFTP
  // server: start over, then open the configuration again, so the draft takes
  // what the file now holds and the next run is composed from it rather than
  // from the file this run was refused under.
  function reopenConfiguration() {
    leaveRun();
    void changeConfiguration(rereadMountedConfiguration);
  }

  function leaveRun() {
    // A server-job run the operator is leaving is abandoned: cancel-if-running
    // and DELETE, which also frees the console's single slot for the fresh
    // create. A no-op on a browser run.
    abandonRun();
    setSftpPassword("");
    changeTurnKey({ token: "" });
    dispatch({ type: "started-over" });
    // The coordination server may have changed since this page read it, as
    // a run refused for naming another server reports.
    if (transport === "webrtc")
      void fetchSignalingServer().then(setSignalingServer);
    goTo("review");
  }

  // Deposit a managed-exchange record for this exchange as the inviter: the
  // standing terms plus the secret the completed run rotated to, so the
  // partnership can run again later. The connection block is the signaling
  // server the invitation names, which later runs register at, so a change to
  // this browser's setting since the invitation was created moves nothing.
  // Declining is simply not pressing Manage, so there is no discard path here.
  async function manageExchange(choices: ManageOfferChoices) {
    const minted = mintedInvitation(invitation);
    if (
      minted === undefined ||
      editor === undefined ||
      rotatedSecret === undefined
    )
      return;
    const turnToken = turnTokenSave(minted, turnKeyText.token);
    dispatch({
      type: "manage-offer-started",
      ...(turnToken !== undefined && { turnToken }),
    });
    try {
      const endpoint = minted.connectionEndpoint;
      // An SFTP exchange keeps the connection its run signed in over and the
      // relay it dialed; it uses no relay server and no own relay.
      let carried: Pick<
        ManagedDepositInputs,
        | "connection"
        | "sftpRelayUrl"
        | "allowedRelays"
        | "ownRelay"
        | "defaultRelayOn"
      >;
      if (transport === "sftp") {
        if (committedHostedSftp === undefined || signedInSftp === undefined)
          throw new Error("the run left no SFTP connection to save");
        carried = {
          connection: signedInSftp,
          sftpRelayUrl: committedHostedSftp.relayUrl,
          allowedRelays: undefined,
        };
      } else {
        if (endpoint?.channel !== "webrtc")
          throw new Error("the invitation names no webrtc endpoint");
        carried = {
          connection: webrtcLocatorFromEndpoint({
            channel: "webrtc",
            host: endpoint.host,
            ...(endpoint.port !== undefined ? { port: endpoint.port } : {}),
            ...(endpoint.path !== undefined ? { path: endpoint.path } : {}),
          }),
          allowedRelays: minted.allowedRelays,
          ...(minted.ownRelay !== undefined
            ? { ownRelay: minted.ownRelay }
            : {}),
          defaultRelayOn: minted.defaultRelayOn === true,
        };
      }
      const retiredInvitationSecret = await invitationHistoryEntry(minted);
      const { authorizedKeysLine } = await depositManagedExchange(
        buildManagedDeposit(
          {
            documentParts: {
              side: "inviter",
              linkageTerms: minted.linkageTerms,
              ...(minted.metadata !== undefined
                ? { metadata: minted.metadata }
                : {}),
              ...(minted.standardization !== undefined
                ? { standardization: minted.standardization }
                : {}),
              ...(minted.includeOwnColumns !== undefined
                ? { includeOwnColumns: minted.includeOwnColumns }
                : {}),
              ...(minted.includeMatchingKey !== undefined
                ? { includeMatchingKey: minted.includeMatchingKey }
                : {}),
              ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
            },
            ...carried,
            rotatedSecret,
            retiredInvitationSecret,
            choices,
            ...(outputs?.receipt !== undefined
              ? {
                  signing: {
                    ownFingerprint: outputs.receipt.ownFingerprint,
                    partnerFingerprint: outputs.receipt.partnerFingerprint,
                  },
                }
              : {}),
          },
          Date.now(),
        ),
        turnTokenToSave(carried, turnKeyText.token),
      );
      dispatch({
        type: "manage-offer-deposited",
        ...(turnToken !== undefined && { turnToken }),
        ...(authorizedKeysLine !== undefined && { authorizedKeysLine }),
      });
    } catch (error) {
      console.error(
        "managed exchange deposit failed:",
        error instanceof Error ? error.name : typeof error,
      );
      whenDiagnostic(() =>
        console.error("managed exchange deposit failed (detail):", error),
      );
      // The alert names the column out of the document's own metadata, which is
      // what the refused parse read; a failure no column explains leaves the
      // generic copy standing.
      const refused = refusedColumnNames(minted.metadata);
      dispatch({
        type: "manage-offer-failed",
        refusal:
          refused.length > 0
            ? savedExchangeColumnRefusalAlert(refused)
            : undefined,
      });
    }
  }

  // Apply a section arriving from a browser Back/Forward: set the step state
  // without pushing a new history entry (the browser already moved the cursor).
  // The console stays mounted throughout, so the loaded file, the derived terms,
  // and every in-progress edit survive the transition untouched. A section whose
  // backing state is gone (a `share` entry left behind by a start-over, a
  // `review` entry after a delimiter change dropped the file) clamps to a step
  // that can still render; the settled section is returned so the hook
  // rewrites the dead entry.
  function restoreSection(next: Section): Section {
    const settled = sectionToRestore(
      screenState,
      next,
      isCliTransport(transport),
    );
    dispatch({ type: "section-shown", section: settled });
    return settled;
  }

  const { pushStep } = useStepHistory("file", (step) => {
    if (isSection(step)) return restoreSection(step);
  });

  // The unload guard arms once a file is loaded and disarms once the exchange is
  // finalized -- the invitation minted (a browser run is listening) or the
  // exchange file saved. A console server-job run is NOT armed: leaving the page
  // does not abandon it (the console keeps running it and the recovery panel is
  // the way back), so a prompt would assert a loss that does not happen.
  useUnloadGuard({
    hasFile: acquired !== undefined,
    finalized: invitation !== undefined || savedExchange !== undefined,
    demoActive,
  });
  // From the file on, everything here -- a sample run included, and the
  // results, the record and the offer to keep the exchange after a run -- is
  // held only in this page.
  useAppShellUpdateHold(
    acquired !== undefined ||
      invitation !== undefined ||
      savedExchange !== undefined,
    outputs === undefined && failure === undefined ? "file" : "results",
  );

  // A hosted browser run keeps its invitation in this tab's session storage
  // while it can still be waited on, so a reload offers to wait on it again
  // rather than leave the partner holding a link nothing answers.
  const [pending, setPending] = useState<PendingInvitation>();
  const [pendingElsewhere, setPendingElsewhere] = useState(false);
  const [pendingDropped, setPendingDropped] = useState(false);
  const [resumed, setResumed] = useState<{
    invitation: GeneratedInvitation;
    pending: PendingInvitation;
    signer: BrowserSigningIdentity | undefined;
  }>();
  // The API token of the TURN key a kept invitation names, typed again: the
  // kept entry holds the key id alone.
  const [resumeTurnToken, setResumeTurnToken] = useState("");
  useEffect(() => {
    if (isConsoleBuild()) return;
    let cancelled = false;
    void offerPendingInvitation(new Date()).then((offer) => {
      if (cancelled || offer === undefined) return;
      if (offer.kind === "offer") setPending(offer.pending);
      else if (offer.kind === "dropped-relay-url") setPendingDropped(true);
      else setPendingElsewhere(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  async function checkPendingInvitationAgain() {
    const offer = await offerPendingInvitation(new Date());
    if (offer?.kind === "open-elsewhere") return;
    setPendingElsewhere(false);
    if (offer?.kind === "offer") setPending(offer.pending);
    else if (offer?.kind === "dropped-relay-url") setPendingDropped(true);
  }
  useEffect(() => {
    if (invitation === undefined) return;
    setPending(undefined);
    setPendingElsewhere(false);
    setPendingDropped(false);
    setResumeTurnToken("");
  }, [invitation]);
  // A WebRTC invitation alone: a hosted SFTP run's password is not kept, so a
  // reload has nothing to sign in with.
  const keepsPendingInvitation =
    transport === "browser" && !demoActive && !isConsoleBuild();
  const signingFingerprint =
    transport === "browser"
      ? browserSigningFingerprint(browserSigning)
      : undefined;
  usePendingInvitationRecord({
    invitation: keepsPendingInvitation ? invitationMinted : undefined,
    context: {
      inviterName: editor?.draft.identity ?? "",
      fileName: acquired?.fileName ?? "",
      ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
      ...(signingFingerprint !== undefined ? { signingFingerprint } : {}),
    },
    outputs,
    failure,
  });

  // A hosted invitation minted from the sample is noted in this browser, so
  // the accept screen in another of its tabs offers the sample partner file.
  useEffect(() => {
    const minted = mintedInvitation(invitation);
    if (minted === undefined || !demoActive || isConsoleBuild()) return;
    void recordSampleInvitation(minted.encoded, minted.expires);
  }, [invitation, demoActive]);

  // The live exchange itself, armed exactly where the guard above disarms and
  // held until the run settles: this browser listens from the mint onward,
  // an unload ends the session for BOTH parties, and the app-shell update
  // notice renders its Reload button above this route throughout the run. A
  // server-job run stays out for the same reason it is out above -- the
  // console performs it. A sample-seeded mint (?demo=1 walked to a real mint)
  // starts a real session with a real secret while demoActive is still true,
  // but its partner is ordinarily the same operator's other tab, so losing it
  // is judged not worth an unload prompt.
  useBeforeUnloadPrompt(
    chosenRunMode === "browser" &&
      invitation !== undefined &&
      !demoActive &&
      outputs === undefined &&
      failure === undefined,
  );

  function goTo(next: Section) {
    if (next === section) return;
    dispatch({ type: "section-shown", section: next });
    pushStep(next);
  }

  function applyEditor(next: InviterEditor) {
    dispatch({ type: "editor-applied", editor: next });
  }

  const csvRead = useSupersedingCsvRead();

  // A console build saves no recurring exchange, so it never shows the note.
  const [forRecurringSetup] = useState(
    () => !isConsoleBuild() && arrivedForRecurringSetup(window.location.search),
  );

  // Seed the synthetic sample when the visitor arrived at `?demo=1` (the
  // under-dropzone entry and the lobby link both route here). The param is read
  // once and stripped from the URL with replaceState so a reload or a shared
  // link does not re-seed; replaceState adds no history entry and leaves the
  // step-history integration (which lives in history.state, not the URL) alone.
  // The seed rides the same readFile intake a dropped file does, so the stale-
  // parse guard and every derived-terms path are shared, not forked.
  const seededDemo = useRef(false);
  useEffect(() => {
    if (seededDemo.current) return;
    seededDemo.current = true;
    // The sample seed reads an in-memory File in the browser; the console never
    // reads a file in the browser (its intake is the mounted-directory picker), so
    // the in-place seed is hidden there per the sample-data decision.
    if (isConsoleBuild()) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("demo") !== "1") return;
    params.delete("demo");
    const query = params.toString();
    window.history.replaceState(
      window.history.state,
      "",
      window.location.pathname + (query === "" ? "" : `?${query}`),
    );
    loadSample();
  }, []);

  // Moving between sections replaces the whole work column, so focus is sent
  // to the incoming h1 (they have tabIndex -1) or a screen-reader user is
  // left on a control that no longer exists. Skipped on mount: initial focus
  // stays at the top of the document.
  const headingRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    if (mounted.current) headingRef.current?.querySelector("h1")?.focus();
    mounted.current = true;
  }, [section]);

  // The delimiter is a parameter rather than read off state inside: a re-read
  // fired from the control itself runs with the choice that fired it, not with
  // whatever the state had settled to by the time the read began.
  async function readFile(
    file: File,
    delimiter: string | undefined,
    seed?: { name: string },
  ) {
    // The sample seed has its own inviter name so step 1 lands complete; a
    // real drop keeps whatever the operator typed. Read before the dispatch so
    // the derived editor's identity and the name field agree.
    const identity = seed?.name ?? name;
    dispatch({ type: "read-started", seedName: seed?.name });
    const outcome = await csvRead.read(file, delimiter, (read) => {
      const csv: AcquiredCsv = {
        fileName: file.name,
        sizeBytes: file.size,
        rawRows: read.rows,
        columns: read.columns,
        rowCount: read.rows.length,
      };
      const seeded = editorFromCsv(identity, csv);
      dispatch({
        type: "file-acquired",
        acquired: csv,
        file,
        editor: seeded,
        notice: sanitizedNoticeFor(read.sanitizedPositions),
        alert: draftCanBeMatched(seeded.draft)
          ? undefined
          : unmatchableFileAlert(),
        announcement: readFileAnnouncement(seeded.draft),
      });
    });
    if (outcome.kind === "superseded") return;
    if (outcome.kind === "refused")
      // The refusal names the columns the removal left unnamed, the notice
      // every position the read changed; both apply to the same read.
      dispatch({
        type: "read-discarded",
        alert: unnameableColumnsAlert(
          outcome.emptyPositions,
          outcome.sanitizedPositions,
        ),
        notice: sanitizedNoticeFor(outcome.sanitizedPositions),
      });
    else if (outcome.kind === "failed")
      dispatch({
        type: "read-discarded",
        alert: {
          title: "The file could not be read",
          message: sanitizeErrorForDisplay(outcome.error),
        },
      });
    dispatch({ type: "read-finished" });
  }

  function readFirstRows(): Promise<CSVFirstRows> {
    return Promise.resolve(
      firstRowsOf(
        acquired?.columns ?? [],
        acquired?.rawRows ?? [],
        FIRST_ROWS_LIMIT,
      ),
    );
  }

  // Commit a profiled mounted file (the console picker's "Use this file") as
  // the acquired file. A blank header cell is refused early with the shared
  // unnameable alert (as readFile does), or @alcove/linkage-terms's inferMetadata would throw
  // at seed time and unmount the console. Re-profiling the same committed file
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

  // Load the synthetic inviter sample into the live spine: build the in-memory
  // File and pass it through the same readFile intake a dropped file uses, with
  // a sample inviter name so step 1 lands complete. The mint path stays
  // demo-free -- from here the visitor drives every real step by hand.
  function loadSample() {
    dispatch({
      type: "delimiter-chosen",
      choice: INITIAL_CSV_DELIMITER_CHOICE,
    });
    void readFile(sampleInviterFile(), undefined, {
      name: SAMPLE_INVITER_NAME,
    });
  }

  // Clear the sample back to a fresh exchange: drop the read, the derived terms,
  // and every demo-seeded field in place, and return to step 1. A parse still in
  // flight is discarded (its resolution falls on the floor). Nothing about the
  // demo persists.
  function clearSample() {
    csvRead.discard();
    dispatch({ type: "sample-cleared" });
    goTo("file");
  }

  function updateName(next: string) {
    dispatch({ type: "name-changed", name: next });
  }

  function applyColumnEdit(
    before: InviterEditor,
    result: {
      editor: InviterEditor;
      demotedIdentifiers: Array<string>;
    },
  ) {
    dispatch({
      type: "column-edited",
      editor: result.editor,
      announcement: demotionNotice(result.demotedIdentifiers),
      editorAnnouncement: columnEditKeysAnnouncement(before, result.editor),
    });
  }

  function applyAlgorithm(
    before: InviterEditor,
    algorithm: InviterEditor["draft"]["algorithm"],
  ) {
    const next = editorWithAlgorithm(before, algorithm);
    dispatch({
      type: "column-edited",
      editor: next,
      announcement: methodChangeAnnouncement(
        before,
        next,
        coverageProblems.length,
      ),
      editorAnnouncement: "",
    });
  }

  // The mint's input source, build-aware: the retained browser File on the hosted
  // build (re-parsed at the fail-closed parse boundary), or the console's profiled
  // columns bound directly (the console never reads the file in the browser, so the
  // mint binds the profiled columns without a re-parse; the satisfiability re-check
  // stays columns-based).
  function mintSource():
    { file: File } | { profiledColumns: Array<string> } | undefined {
    if (consoleSource !== undefined)
      return { profiledColumns: consoleSource.columns };
    return sourceFile !== undefined ? { file: sourceFile } : undefined;
  }

  // The settings of the steps, the terms and connection apart, that an
  // invitation is made from and edited terms are checked with.
  function stepsSettings(
    session: InviterEditor,
    source: NonNullable<ReturnType<typeof mintSource>>,
  ): Omit<InviterSettingsInput, "allowedRelays"> {
    return {
      inviterName: session.draft.identity,
      ...source,
      includeOwnColumns: session.draft.includeOwnColumns ?? "none",
      includeMatchingKey: session.draft.includeMatchingKey === true,
      ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
    };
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

  // What the review step says of an invitation, or of the checks of edited
  // terms, that failed.
  function createFailureAlert(error: unknown): CreateAlert {
    // The mint re-parses the retained file, so it can fail in the same
    // user-actionable ways step 1 gates on (the file changed on disk, or its
    // satisfiability shifted with the edited terms); show the same shared
    // alerts rather than a generic failure.
    if (error instanceof InvitationFileError)
      return invitationFileAlert(error.failure);
    if (error instanceof ConsoleInvitationMintError)
      return consoleInvitationMintAlert(error.refusal);
    if (
      error instanceof NoSignalingAddressError ||
      error instanceof UnusableInvitationError
    )
      return {
        title: "Could not create the invitation",
        message: error.message,
      };
    // The tag is read after the class tests rather than before them: the read
    // walks `.cause` links, and an accessor that throws there propagates out
    // of this function, which must not cost a file error its alert.
    const transformRefusal = transformRefusalIn(error);
    // A document the transform check refused: the operator holds the terms and
    // the remedy is an edit, so retrying the same click cannot clear it.
    if (transformRefusal !== undefined)
      return transformRefusalAlert(transformRefusal);
    // Internal and non-user-actionable: a fixed message avoids echoing
    // internals into a secret-bearing flow, the default log states only the
    // error type, and the detail reaches the console only under diagnostic
    // mode.
    console.error(
      "invitation creation failed:",
      error instanceof Error ? error.name : typeof error,
    );
    whenDiagnostic(() =>
      console.error("invitation creation failed (detail):", error),
    );
    return {
      title: "Could not create the invitation",
      message:
        "Something went wrong while creating the invitation. Your terms are unchanged - try again.",
    };
  }

  // The start holds what changes the open configuration from the click until
  // the run begins or the start ends, whatever it awaits in between.
  async function createInvitation(): Promise<void> {
    if (
      startUnderWay.current ||
      configurationActions.current > 0 ||
      writeUnconfirmedNow.current
    )
      return;
    startUnderWay.current = true;
    dispatch({ type: "mint-started" });
    try {
      await mintOrStart();
    } finally {
      startKeyCheck.current = undefined;
      startUnderWay.current = false;
      dispatch({ type: "mint-finished" });
    }
  }

  // Minting binds the invitation to the file's columns through generateInvitation --
  // re-parsing the retained File on the hosted build (the fail-closed parse
  // boundary), or the profiled columns on the console -- so the embedded terms and
  // the satisfiability re-check bind to one view of the file.
  async function mintOrStart(): Promise<void> {
    const source = mintSource();
    if (editor === undefined || source === undefined) return;
    setStartSaveWarnings([]);
    // The Create button is disabled on any open problem; this repeats the gate
    // because spineProblems covers the identifier conflict and coverageProblems
    // the silent-empty coverage, neither of which canGenerate alone captures.
    // Over a kept alcove.yaml, alcove invite takes that file's terms, so the
    // steps' hold nothing and none of theirs is sent. A run of an opened one
    // as written holds nothing either: alcove exchange judges that file.
    const fileTermsRun =
      keptTerms !== undefined || openedTermsUnedited !== undefined;
    if (
      !fileTermsRun &&
      (spineProblems(editor).length > 0 || coverageProblems.length > 0)
    )
      return;
    const validation = reviewValidation(editor);
    if (!fileTermsRun && !validation.canGenerate) return;
    // The create gate holds a refused Allowed relays line; repeated here so no
    // invitation names relays the field does not show.
    if (allowedRelaysOffered && !allowedRelayLines.ok) return;
    if (connectionSettingsOffered && !connectionRead.ok) return;
    const connection =
      connectionSettingsOffered && connectionRead.ok
        ? connectionRead
        : undefined;
    // A save-file run mode seals the terms exactly as the live path does but
    // mints NOTHING here: the code and the config YAML are minted together on
    // the save surface, from the authored locator. Seal, discard any prior
    // saved artifacts, and route to save. A server-job run mode (every console
    // transport) instead mints here and routes to the live run, exactly as the
    // browser path does.
    if (chosenRunMode === "save-file") {
      dispatch({ type: "save-routed", editor });
      goTo("save");
      return;
    }
    const allowedRelaysCommitted =
      allowedRelaysOffered && allowedRelayLines.ok
        ? allowedRelayLines.entries
        : undefined;
    const settings: InviterSettingsInput = {
      ...stepsSettings(editor, source),
      ...(validation.canGenerate ? buildAdvancedInvite(editor.draft) : {}),
      allowedRelays: allowedRelaysCommitted,
      ...(connection?.ownRelay !== undefined
        ? { ownRelay: connection.ownRelay }
        : {}),
      defaultRelayOn: connection?.defaultRelayOn === true,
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
      isConsoleBuild() &&
      !continuesOpenedExchange &&
      keptConfigurationShown !== undefined;
    // An sftp server-job run authors the invitation's endpoint from the
    // authored connection's locator -- the same connectionEndpoint field the
    // save surface's free-text fields feed -- so the partner's CLI meets the
    // console where it will actually connect. A missing connection here means
    // the fetch had not resolved or reported none; refuse rather than mint a
    // code with no rendezvous.
    let connectionEndpoint: ConnectionEndpointRequest | undefined;
    // The accept kit's locator is the SAME value minted into the token, taken
    // from the one place it is built, so the sheet can print back only what the
    // partner's own invitation already contains.
    let kitEndpoint: AcceptKitEndpoint | undefined;
    let location = invitationLocation(connection?.signaling);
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
      // A run of the opened configuration runs its file in place, over the
      // server or shared folders the file names, so the settings on these
      // steps are saved into it first, as an operator edits alcove.yaml before
      // running alcove exchange.
      if (
        transport === "webrtc" &&
        openedWebrtcEndpoint(openedSignalingServer(mountedConfiguration)) ===
          undefined
      ) {
        dispatch({
          type: "mint-failed",
          alert: {
            ...OPENED_SIGNALING_SERVER_UNREADABLE,
            reopensConfiguration: true,
          },
        });
        return;
      }
      const written =
        transport === "webrtc"
          ? await writeHandBack({ savesTerms: true })
          : await writeOwnSettings({ savesTerms: true });
      if (written === undefined || written.save.status !== "saved") {
        if (written === undefined)
          dispatch({
            type: "mint-failed",
            alert: {
              ...OPENED_SETTINGS_UNREADY,
              reopensConfiguration: true,
            },
          });
        else if (written.save.status === "failed")
          dispatch({
            type: "mint-failed",
            alert: {
              title: "Your changes were not saved to alcove.yaml",
              message: configurationNotSavedLine(written.save),
              ...(written.save.reopens === true
                ? { reopensConfiguration: true as const }
                : {}),
            },
          });
        return;
      }
      setStartSaveWarnings(written.save.warnings ?? []);
      // A file the console could not open again is shown as a plain save shows
      // it.
      if (
        written.save.unchanged !== true &&
        changesSharedFolder(otherSettings.toSave?.values)
      ) {
        if (written.save.reopenRefusal !== undefined) {
          setConfigurationSave(written.save);
          return;
        }
        const answered = await askSharedSigningKeys(
          "configuration",
          receipts.identityLocation,
        );
        if (answered.kind !== "answered" || answered.sharedKeys.length > 0) {
          setSharedFolderStops((stops) => stops + 1);
          dispatch({
            type: "mint-failed",
            alert: {
              title: OPENED_SAVED_NOT_STARTED_TITLE,
              message:
                answered.kind === "answered"
                  ? SHARED_FOLDER_KEY_STOP
                  : SHARED_FOLDER_UNCHECKED_STOP,
            },
          });
          return;
        }
        // The save's own answer already shows the file as it is, so the start
        // goes on with no further read between the check and the run.
      } else if (written.save.unchanged !== true)
        await rereadMountedConfiguration();
      if (written.credentialMissing !== undefined) {
        dispatch({
          type: "mint-failed",
          alert: {
            title: OPENED_SAVED_NOT_STARTED_TITLE,
            message: written.credentialMissing,
          },
        });
        return;
      }
    } else if (transport === "webrtc") {
      // The endpoint names the coordination server the console run dials and
      // the relay it uses. The link opens in the web app the server was found
      // through; with no web app there is no link to share (`shareLink`
      // below). The server is read again first: another tab or a console
      // restart may have changed it since this page read it, and the
      // invitation must name the one the run dials.
      if (signalingServer == null) return;
      const current = await fetchSignalingServer();
      if (current === null || !sameSignalingServer(current, signalingServer)) {
        setSignalingServer(current);
        dispatch({
          type: "mint-failed",
          alert: SIGNALING_SERVER_CHANGED_ALERT,
        });
        return;
      }
      const shownEndpoint = webrtcEndpointForSignalingServer(current);
      connectionEndpoint = shownEndpoint;
      if (current.webAppOrigin !== undefined)
        location = { ...location, origin: current.webAppOrigin };
      consoleMint = consoleInvitationMint("webrtc", recordMint, shownEndpoint);
    } else if (transport === "sftp" && hostedSftpOffered) {
      const sftp = invitingHostedSftpConnection(
        hostedSftpValues,
        runExchangeFiles.retainFiles,
      );
      if (sftp === undefined || sftpRelay.kind !== "set" || sftpPassword === "")
        return;
      const located = sftpEndpointForConnection(sftp.server);
      connectionEndpoint = { ...located, relayUrl: sftpRelay.url };
      kitEndpoint = located;
      setCommittedHostedSftp({ connection: sftp, relayUrl: sftpRelay.url });
    } else if (transport === "sftp") {
      if (sftpConnection == null) return;
      const sftpEndpoint = sftpEndpointForConnection(sftpConnection);
      connectionEndpoint = sftpEndpoint;
      kitEndpoint = sftpEndpoint;
    } else if (transport === "filedrop") {
      // The create gate holds a split rendezvous whose retain mode was turned off
      // after the transport was chosen; repeated here because everything past this
      // point is partner-facing -- the minted endpoint and the accept kit's
      // file-handling disclosure -- for a rendezvous the run would refuse.
      if (
        splitRendezvousRetainProblem(rendezvous, exchangeFiles.retainFiles) !==
        undefined
      )
        return;
      // A console filedrop server-job's invitation contains NAMES as its advisory
      // locator -- one, or the split pair -- never the console's absolute paths;
      // the server decides which names those are. The mounts are server-side, so a
      // missing locator means the rendezvous state changed mid-create: refuse
      // rather than mint a code with none.
      const filedropEndpoint = filedropEndpointForRendezvous(rendezvous);
      if (filedropEndpoint === undefined) return;
      connectionEndpoint = filedropEndpoint;
      // The sheet is the one place that CALLS a locator the shared folder's name,
      // so it gets the names only where the console has them; where a locator is
      // the mount point it was bound at, the sheet says nothing rather than
      // asking the partner to match a name that is not the folder's.
      kitEndpoint = acceptKitEndpointForRendezvous(rendezvous);
    }
    // A console SFTP or shared-folder run's invitation is minted by alcove
    // invite over the alcove.yaml the console writes, which names the same
    // connection; a run of the opened configuration sends no invitation.
    if (
      (transport === "sftp" || transport === "filedrop") &&
      isConsoleBuild() &&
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
    setCommittedConnection(
      connection === undefined
        ? undefined
        : {
            values: connectionText,
            read: connection,
            allowedRelays: allowedRelaysCommitted,
          },
    );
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
                ...(signingFingerprint !== undefined
                  ? { inviterSigningFingerprint: signingFingerprint }
                  : {}),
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

  // Mint the invitation code and the CLI config YAML together and trigger the
  // download. The invitation contains the authored sftp/filedrop locator; the
  // YAML is derived from that same minted invitation and the same locator, so
  // the code and the file point at one rendezvous. Re-saving after an edit
  // re-mints both: the atomic savedExchange update replaces the old code and
  // file in one step, so a stale code can never sit beside a new file.
  async function saveExchangeFile() {
    const source = mintSource();
    if (editor === undefined || source === undefined) return;
    if (!isCliTransport(transport)) return;
    const cliTransport: CliTransport = transport;
    if (saveExchangeError(cliTransport, saveFields) !== undefined) return;
    const validation = reviewValidation(editor);
    if (!validation.canGenerate) return;
    dispatch({ type: "save-started" });
    try {
      const minted = await generateInvitation({
        inviterName: editor.draft.identity,
        ...source,
        location: invitationLocation(),
        lifetimeSeconds: editor.draft.lifetimeSeconds,
        ...buildAdvancedInvite(editor.draft),
        includeOwnColumns: editor.draft.includeOwnColumns ?? "none",
        includeMatchingKey: editor.draft.includeMatchingKey === true,
        ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
        connectionEndpoint: endpointRequestFor(cliTransport, saveFields),
        retainsFiles: saveRetainsFiles(cliTransport, saveFields),
        allowedRelays: undefined,
      });
      // Mint the config from the SAME invitation the code came from; a
      // ZodError here (a malformed locator the endpoint schema also rejects)
      // aborts before any download, so a code is never displayed with no file.
      const yaml = mintExchangeFile({
        ...exchangeFileInputFor(cliTransport, saveFields, minted),
        ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
      });
      const fileName = exchangeFileName(new Date());
      triggerBlobDownload(fileName, yaml, "application/yaml");
      dispatch({
        type: "exchange-file-saved",
        saved: { invitation: minted, fileName },
      });
    } catch (error) {
      if (error instanceof InvitationFileError) {
        dispatch({
          type: "save-failed",
          alert: invitationFileAlert(error.failure),
        });
      } else if (error instanceof UnusableInvitationError) {
        dispatch({
          type: "save-failed",
          alert: {
            title: "Could not save the exchange file",
            message: error.message,
          },
        });
      } else {
        // The tag is read after the class test here too, for the reason the
        // create click's handler states.
        const transformRefusal = transformRefusalIn(error);
        if (transformRefusal !== undefined) {
          dispatch({
            type: "save-failed",
            alert: transformRefusalAlert(transformRefusal),
          });
        } else {
          // Internal and non-user-actionable (a schema/encoding fault): a fixed
          // message keeps internals out of a secret-bearing flow, the default
          // log states only the error type, and the detail is diagnostic-gated.
          console.error(
            "exchange file save failed:",
            error instanceof Error ? error.name : typeof error,
          );
          whenDiagnostic(() =>
            console.error("exchange file save failed (detail):", error),
          );
          dispatch({
            type: "save-failed",
            alert: {
              title: "Could not save the exchange file",
              message:
                "Something went wrong while saving. Your terms are unchanged - try again.",
            },
          });
        }
      }
    } finally {
      dispatch({ type: "save-finished" });
    }
  }

  // Write the partner's accept kit to disk through the same blob download the
  // exchange-file save uses. The sheet is composed from the minted exchange
  // and this build's own release version alone: it contains no secret, no
  // invitation token (the partner saves their own copy in the file the
  // accept command names), and nothing else from this machine. The
  // retain-mode flag selects fixed text and a fixed command flag rather than
  // reaching the sheet as a value.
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

  // Inside a Customize tab no spine step is current; the step the operator
  // came from stays navigable like any completed step. The share and save
  // sections have their own rails, so neither is a Customize tab.
  const inTab =
    !isInviterSpineStep(section) && section !== "share" && section !== "save";
  const currentPosition = INVITER_SPINE_ORDER.indexOf(
    isInviterSpineStep(section) ? section : lastSpineStep,
  );
  const steps: Array<RailStep> =
    section === "share"
      ? timelineSteps(run, chosenRunMode === "server-job")
      : INVITER_SPINE_ORDER.map((step, position) => {
          const state =
            !inTab && step === section
              ? "current"
              : position < currentPosition || (inTab && step === lastSpineStep)
                ? "done"
                : "pending";
          return {
            label: SPINE_LABELS[step],
            state,
            onSelect: state === "done" ? () => goTo(step) : undefined,
          };
        });

  // The save surface's static timeline: Save file is current before the save
  // and done after it; the browser never observes the later steps, so Partner
  // accepts, CLI runs, and Results stay pending throughout.
  const saveSteps: Array<RailStep> = [
    {
      label: "Save file",
      state: savedExchange === undefined ? "current" : "done",
    },
    { label: "Partner accepts", state: "pending" },
    { label: "CLI runs", state: "pending" },
    { label: "Results", state: "pending" },
  ];

  const facts = inviterRailFacts(
    editor,
    openedTermsShown === undefined ? cleaningAttention : undefined,
    openedTermsShown,
  ).map((fact) => ({
    ...fact,
    onSelect: editor !== undefined ? () => goTo(fact.target) : undefined,
    current: section === fact.target,
  }));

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
  const problems = openProblems.map((problem) => ({
    label: problem.message,
    key: problem.key,
    onSelect: () => goTo(problem.target),
  }));

  if (resumed !== undefined)
    return (
      <ResumedInvitationRun
        invitation={resumed.invitation}
        inviterName={resumed.pending.inviterName}
        fileName={resumed.pending.fileName}
        {...(resumed.pending.csvDelimiter !== undefined
          ? { csvDelimiter: resumed.pending.csvDelimiter }
          : {})}
        {...(resumed.signer !== undefined ? { signer: resumed.signer } : {})}
        turnToken={resumeTurnToken}
        onTurnTokenChange={setResumeTurnToken}
        onLeave={() => {
          clearPendingInvitation();
          setPending(undefined);
          setResumed(undefined);
          setResumeTurnToken("");
        }}
      />
    );

  return (
    <WorkShell
      topBar={
        section === "share" ? (
          <TopBar
            navLabel="Exchange progress"
            steps={steps}
            transportNote={TRANSPORT_RAIL_NOTES[shareStatements.transport]}
          />
        ) : section === "save" && isCliTransport(transport) ? (
          <TopBar
            navLabel="Exchange progress"
            steps={saveSteps}
            transportNote={TRANSPORT_RAIL_NOTES[shareStatements.transport]}
          />
        ) : (
          <TopBar navLabel="Exchange setup" steps={steps} />
        )
      }
      ledger={
        <Ledger
          tag={sealed ? "Terms finalized" : undefined}
          demoNotice={
            demoActive
              ? {
                  label: "Sample data (synthetic records)",
                  ...(sealed
                    ? {}
                    : {
                        onClear: clearSample,
                        detail: <SamplePartnerFileStatus />,
                      }),
                }
              : undefined
          }
          customize={sealed || keptTerms !== undefined ? undefined : facts}
          rows={inviterLedgerRows(
            keptTerms !== undefined && !sealed ? undefined : editor,
            shareStatements.transport,
            chosenRunMode,
            savedExchange?.invitation.expires ?? invitationMinted?.expires,
            outputs === undefined ? undefined : ledgerOutcomeOf(outputs),
            openedTermsShown?.linkageTerms ?? shareStatements.ledgerTerms,
          ).map((row) => ({
            label: row.label,
            reference: row.reference,
            muted: row.muted,
            shareBar: row.shareBar,
            value: Array.isArray(row.value) ? (
              <>
                {row.value.map((line, index) => (
                  <Fragment key={line}>
                    {index > 0 && <br />}
                    {line}
                  </Fragment>
                ))}
              </>
            ) : (
              row.value
            ),
          }))}
          footer={
            section === "save" && isCliTransport(transport)
              ? PRE_RUN_TRUST_FOOTER
              : liveRunLedgerFooter(
                  chosenRunMode === "server-job",
                  outputs !== undefined,
                  shareStatements.partnerResult ??
                    partnerResultOf({
                      partnerReceives:
                        editor?.draft.outputDirection !== "inviter",
                      countOnly: editor?.draft.algorithm === "psi-c",
                    }),
                )
          }
        />
      }
    >
      <div ref={headingRef}>
        <Problems problems={problems} />
        {section === "file" && forRecurringSetup && (
          <p className={styles.sub}>{RECURRING_SETUP_NOTE}</p>
        )}
        {/* The console's idle entry state (no file acquired): a way back to an
            exchange still running from a prior visit. Renders nothing when there
            is none to recover, and nothing during a start, since it can apply
            a partner's terms to alcove.yaml. */}
        {isConsoleBuild() &&
          section === "file" &&
          acquired === undefined &&
          !minting && (
            <RecoveredExchangePanel
              changeConfiguration={changeConfiguration}
              onTermsApplyUnconfirmed={() =>
                holdUnconfirmedWrite("terms-proposal")
              }
              onConfigurationWritten={readAfterRunWrite}
            />
          )}
        {isConsoleBuild() && section === "file" && (
          <MountedConfigurationCard
            state={mountedConfiguration}
            writeUnconfirmed={writeUnconfirmed}
            sealed={sealed}
            disclosure={runDisclosure}
            heldReason={startHeldReason}
            receipts={receipts}
            onOpen={openConfigurationAgain}
            onClose={() => void changeConfiguration(closeMountedConfiguration)}
          />
        )}
        {section === "file" &&
          invitation === undefined &&
          pending !== undefined && (
            <ResumeInvitationOffer
              pending={pending}
              turnToken={resumeTurnToken}
              onTurnTokenChange={setResumeTurnToken}
              onResume={(resumedOne, signer) =>
                setResumed({ invitation: resumedOne, pending, signer })
              }
              onDiscard={() => {
                clearPendingInvitation();
                setPending(undefined);
                setResumeTurnToken("");
              }}
            />
          )}
        {section === "file" && invitation === undefined && pendingElsewhere && (
          <ResumeInvitationElsewhere
            onCheckAgain={checkPendingInvitationAgain}
          />
        )}
        {section === "file" && invitation === undefined && pendingDropped && (
          <ResumeInvitationDropped />
        )}
        {section === "file" && (
          <YourFileSection
            name={name}
            onNameChange={updateName}
            onFile={(file) => void readFile(file, csvDelimiter)}
            delimiter={delimiterChoice}
            onDelimiterChange={changeDelimiter}
            reading={reading}
            acquired={acquired}
            readFirstRows={readFirstRows}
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
            committed={
              consoleSource !== undefined
                ? { name: consoleSource.name }
                : undefined
            }
            onCommit={commitConsoleFile}
            onInvalidate={() => dispatch({ type: "console-file-voided" })}
            onContinue={() => {
              if (fileReady) goTo("columns");
            }}
            onLoadSample={loadSample}
          />
        )}
        {section === "columns" &&
          editor !== undefined &&
          acquired !== undefined &&
          keptTerms !== undefined && (
            <KeptConfigurationTermsStep
              view={keptTerms}
              onContinue={() => goTo("review")}
            />
          )}
        {section === "columns" &&
          editor !== undefined &&
          acquired !== undefined &&
          keptTerms === undefined && (
            <MatchingSharingSection
              algorithm={editor.draft.algorithm}
              onAlgorithm={(algorithm) => applyAlgorithm(editor, algorithm)}
              direction={editor.draft.outputDirection}
              onDirection={(direction) =>
                applyEditor(editorWithOutputDirection(editor, direction))
              }
              metadata={editor.draft.metadata}
              {...(openedTermsShown !== undefined
                ? { openedTerms: openedTermsShown }
                : {})}
              onColumnType={(columnName: string, type: SemanticType) =>
                applyColumnEdit(
                  editor,
                  editorWithColumnType(editor, acquired, columnName, type),
                )
              }
              onColumnDisclosure={(
                columnName: string,
                choice: DisclosureChoice,
              ) =>
                applyColumnEdit(
                  editor,
                  editorWithColumnDisclosure(
                    editor,
                    acquired,
                    columnName,
                    choice,
                  ),
                )
              }
              commonIds={commonIdFields(editor.draft)}
              unusedCommonIds={unusedCommonIds(editor.draft)}
              onCommonIdName={(fieldName, typed) =>
                applyEditor(editorWithCommonIdName(editor, fieldName, typed))
              }
              ownColumns={
                ownColumnsActionable({
                  algorithm: editor.draft.algorithm,
                  output: outputForDirection(editor.draft.outputDirection),
                })
                  ? (editor.draft.includeOwnColumns ?? "none")
                  : undefined
              }
              ownColumnsMetadata={metadataLabelingRows(editor.draft)}
              onOwnColumns={(choice) =>
                applyEditor(editorWithIncludeOwnColumns(editor, choice))
              }
              matchingKey={{
                chosen: editor.draft.includeMatchingKey === true,
                withheld: matchingKeyWithheldReason({
                  algorithm: editor.draft.algorithm,
                  linkageStrategy: editor.draft.linkageStrategy,
                  output: outputForDirection(editor.draft.outputDirection),
                }),
              }}
              onMatchingKey={(chosen) =>
                applyEditor(editorWithIncludeMatchingKey(editor, chosen))
              }
              announcement={announcement}
              onContinue={() => goTo("review")}
            />
          )}
        {section === "review" &&
          editor !== undefined &&
          acquired !== undefined && (
            <>
              <ReviewCreateSection
                editor={editor}
                {...(openedTermsShown !== undefined
                  ? { openedTerms: openedTermsShown }
                  : {})}
                csv={acquired}
                problems={openProblems}
                minting={minting}
                sftpConnection={sftpConnection}
                signalingServer={signalingServer}
                onSignalingServer={setSignalingServer}
                openedChannel={configurationChannel}
                openedSftpServer={shownOpenedServer}
                {...(openedServer !== undefined &&
                loadedSftpForm !== undefined &&
                ownSettingsDrafts !== undefined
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
                configurationGeneration={shownConfigurationGeneration}
                askSharedSigningKeys={askSharedSigningKeys}
                sharedFolderStops={sharedFolderStops}
                openedSignalingServer={openedSignalingServer(
                  mountedConfiguration,
                )}
                openedRelayTurnUrls={openedRelayTurnUrls(mountedConfiguration)}
                openedAllowedRelays={openedAllowedRelays(mountedConfiguration)}
                loadedSftpForm={loadedSftpForm}
                sftpSaveFilePreferred={sftpSaveFilePreferred}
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
                          settings={unreadableCredentials.settings}
                          supplied={unreadableCredentials.supplied}
                          onSupplied={(supplied) =>
                            dispatch({
                              type: "opened-credentials-supplied",
                              supplied,
                            })
                          }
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
                        <>
                          <TermsUpdateOffer
                            state={termsUpdate}
                            held={writeUnconfirmed}
                            starting={minting}
                            fileTermsNote={termsUpdateFileTermsNote(
                              mountedConfiguration,
                            )}
                            onMake={() =>
                              void changeConfiguration(makeTermsUpdate)
                            }
                            onReopen={openConfigurationAgain}
                          />
                          <TermsUpdateApply
                            state={termsApplyShown}
                            heldReason={writeHeldReason ?? startHeldReason}
                            starting={minting}
                            preview={termsPreviewShown}
                            chosenFile={chosenTermsUpdateFile?.name}
                            onChooseFile={chooseTermsUpdateFile}
                            onRefreshFiles={refreshTermsUpdateFiles}
                            filesListedAgain={termsUpdateFilesListed}
                            pasted={pastedTermsUpdate}
                            onPastedChange={changePastedTermsUpdate}
                            onApply={() =>
                              void changeConfiguration(applyTermsUpdate)
                            }
                            onReopen={openConfigurationAgain}
                            onPreviewAgain={() => {
                              setTermsPreview(undefined);
                              setTermsPreviewAsked((asked) => asked + 1);
                            }}
                          />
                        </>
                      ),
                    }
                  : {})}
                connectionSettingsHeld={connectionSettingsHeldNotice(
                  mountedConfiguration,
                )}
                termsSaveAndMake={{
                  state: termsSaveAndMake,
                  disabled:
                    minting ||
                    writeUnconfirmed ||
                    openProblems.length > 0 ||
                    otherSettingsBlocked ||
                    configurationSave.status === "saving" ||
                    termsUpdate.status === "making" ||
                    (ownSettingsDrafts !== undefined
                      ? ownSettingsSaveHeld
                      : currentHandBack === undefined),
                  savesOwnSettings: ownSettingsDrafts !== undefined,
                  onSaveAndMake: () =>
                    void changeConfiguration(saveAndMakeTermsUpdate),
                  onReopen: openConfigurationAgain,
                  reopenHeld: minting,
                }}
                {...(createAlert !== undefined ? { startSaveWarnings } : {})}
                configurationSave={configurationSaveShown(
                  configurationSave,
                  currentOwnSettings ??
                    (currentHandBack && {
                      ...currentHandBack,
                      ...otherSettingsEdited,
                    }),
                )}
                {...(otherSettingsShown
                  ? {
                      otherSettings: (
                        <OtherSettingsCard otherSettings={otherSettings} />
                      ),
                      otherSettingsBlocked,
                      savesOtherSettings: savesOtherSettingsHere,
                    }
                  : {})}
                {...(saveBackOffered || savesOtherSettingsHere
                  ? {
                      termsNotSaved: saveBackOffered && openedTermsEdited,
                      configurationSaveHeld:
                        minting ||
                        writeUnconfirmed ||
                        otherSettingsBlocked ||
                        termsSaveAndMake.status === "saving",
                      onSaveConfiguration: () =>
                        void changeConfiguration(saveConfiguration),
                      onReopenConfiguration: openConfigurationAgain,
                    }
                  : {})}
                {...(ownSettingsDrafts !== undefined
                  ? {
                      onSaveConfiguration: () =>
                        void changeConfiguration(saveOwnSettings),
                      onReopenConfiguration: openConfigurationAgain,
                      savesOwnSettings: true,
                      configurationSaveHeld:
                        minting ||
                        writeUnconfirmed ||
                        ownSettingsSaveHeld ||
                        otherSettingsBlocked ||
                        termsSaveAndMake.status === "saving",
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
                partnerFingerprint={openedPartnerFingerprint(
                  mountedConfiguration,
                )}
                onReceipts={(draft) =>
                  dispatch({ type: "receipts-chosen", draft })
                }
                browserSigning={browserSigning}
                browserSigningFixed={minting || invitation !== undefined}
                onBrowserSigning={(choice) =>
                  dispatch({ type: "browser-signing-chosen", choice })
                }
                onLifetime={(seconds) =>
                  applyEditor(editorWithLifetime(editor, seconds))
                }
                onTransport={(next) =>
                  dispatch({
                    type: "transport-chosen",
                    editor: editorWithTransport(editor, next),
                  })
                }
                onAuthorConnection={authorSftpConnection}
                onClearConnection={clearSftpConnection}
                onUseCliForSftp={() => {
                  dispatch({
                    type: "save-fields-changed",
                    fields: saveFieldsFromSftpStep(
                      saveFields,
                      hostedSftpValues,
                      runExchangeFiles.retainFiles,
                    ),
                  });
                  dispatch({
                    type: "sftp-save-file-preferred",
                    preferred: true,
                  });
                }}
                onRunHereForSftp={() =>
                  dispatch({
                    type: "sftp-save-file-preferred",
                    preferred: false,
                  })
                }
                {...(hostedSftpOffered
                  ? {
                      hostedSftp: {
                        values: hostedSftpValues,
                        errors: typedFieldErrors(hostedSftpValues),
                        password: sftpPassword,
                        held: hostedSftpHeld,
                        fixed: minting || invitation !== undefined,
                        onChange: (
                          change: Partial<HostedSftpConnectionValues>,
                        ) =>
                          setHostedSftpValues((values) => ({
                            ...values,
                            ...change,
                          })),
                        onPasswordChange: setSftpPassword,
                        onRelayChange: setSftpRelay,
                      },
                    }
                  : {})}
                onReset={() =>
                  dispatch({
                    type: "editor-replaced",
                    editor: resetToRecommended(editor, acquired),
                    announcement: "Reset to the default settings.",
                  })
                }
                onCreate={() => void createInvitation()}
                onNavigate={goTo}
                {...(connectionSettingsOffered
                  ? {
                      connectionSettings: {
                        values: connectionShown,
                        errors:
                          connectionCommitted !== undefined || connectionRead.ok
                            ? {}
                            : connectionRead.errors,
                        ownRelay: ownRelayShown,
                        fixed: connectionCommitted !== undefined,
                        onChange: (change: Partial<ConnectionSettingsText>) =>
                          setConnectionText((text) => ({ ...text, ...change })),
                        turnKey: {
                          values: turnKeyText,
                          onChange: changeTurnKey,
                        },
                      },
                    }
                  : {})}
                {...(allowedRelaysOffered
                  ? {
                      allowedRelays:
                        connectionCommitted !== undefined
                          ? {
                              value: allowedRelaysText(
                                connectionCommitted.allowedRelays,
                              ),
                              error: undefined,
                              fixed: true,
                              onChange: () => undefined,
                            }
                          : {
                              value: inviterAllowedRelays,
                              error: allowedRelayLinesError(allowedRelayLines),
                              fixed: false,
                              onChange: (value: string) =>
                                dispatch({
                                  type: "allowed-relays-changed",
                                  value,
                                }),
                            },
                    }
                  : {})}
              />
              {createAlert !== undefined && (
                <Alert
                  role="alert"
                  color="error"
                  title={createAlert.title}
                  icon={<IconAlertCircle />}
                  mt="md"
                >
                  <span style={{ whiteSpace: "pre-line" }}>
                    {createAlert.message}
                  </span>
                  {notReopenedReason !== undefined && (
                    <Text size="sm" mt="xs" className={styles.wrapLongText}>
                      {notReopenedReason}
                    </Text>
                  )}
                  {createAlert.reopensConfiguration === true && (
                    <Group mt="sm">
                      <Button
                        variant="default"
                        loading={unconfirmedWrite?.read.status === "reading"}
                        onClick={openConfigurationAgain}
                      >
                        {REOPEN_CONFIGURATION_LABEL}
                      </Button>
                    </Group>
                  )}
                </Alert>
              )}
            </>
          )}
        {section === "cleaning" &&
          editor !== undefined &&
          acquired !== undefined &&
          keptTerms === undefined && (
            <CleaningTab
              editor={editor}
              columnSamples={columnSamples}
              expertMode={expertMode}
              rates={rates}
              pending={ratesPending}
              coverageUnavailable={ratesUnavailable}
              coverageRefusedColumns={coverageRefusedColumns}
              onFieldSteps={(output, fieldSteps) =>
                applyEditor(editorWithFieldSteps(editor, output, fieldSteps))
              }
              onFieldCleaningSettings={(output, settings) =>
                applyEditor(
                  editorWithFieldCleaningSettings(editor, output, settings),
                )
              }
              onFieldInput={(output, input) =>
                applyEditor(editorWithFieldInput(editor, output, input))
              }
              onFieldAdded={(type) =>
                applyEditor(editorWithFieldAdded(editor, type))
              }
              onFieldRemoved={(output) =>
                applyEditor(editorWithFieldRemoved(editor, output))
              }
              onResetCleaning={() =>
                dispatch({
                  type: "editor-replaced",
                  editor: editorWithRecommendedCleaning(editor, acquired),
                  announcement: "Cleaning reset to the default steps.",
                })
              }
              cleaningError={
                openedTermsUnedited === undefined
                  ? reviewValidation(editor).errors.standardization
                  : undefined
              }
              coveragePendingLabel={
                consoleSource !== undefined
                  ? CONSOLE_COVERAGE_PENDING_LABEL
                  : undefined
              }
              onBack={() => goTo("review")}
            />
          )}
        {section === "keys" &&
          editor !== undefined &&
          acquired !== undefined &&
          keptTerms === undefined && (
            <KeysTab
              editor={editor}
              keysFromOpenedConfiguration={openedConfigurationKeysShown}
              csv={acquired}
              expertMode={expertMode}
              onExpertMode={(on) =>
                dispatch({ type: "expert-mode-chosen", expertMode: on })
              }
              onPrecisionFloorSelection={(selection) => {
                const reseeded = editorWithPrecisionFloorSelection(
                  editor,
                  selection,
                );
                if (reseeded === editor) return;
                dispatch({
                  type: "editor-replaced",
                  editor: reseeded,
                  announcement: guidedKeysAnnouncement(reseeded),
                });
              }}
              onUseBuiltInRules={() => {
                const guided = editorWithBuiltInKeys(editor, acquired);
                if (guided === editor) return;
                dispatch({
                  type: "editor-replaced",
                  editor: guided,
                  announcement: guidedKeysAnnouncement(guided),
                });
              }}
              onKeyEnabled={(index, enabled) =>
                applyEditor(editorWithKeyEnabled(editor, index, enabled))
              }
              onKeyMoved={(index, offset) => {
                const moved = editorWithKeyMoved(editor, index, offset);
                if (moved === editor) return;
                const key = moved.draft.keys[index + offset];
                dispatch({
                  type: "editor-replaced",
                  editor: moved,
                  announcement: `Moved ${sanitizeForDisplay(key.key.name)} to position ${index + offset + 1} of ${moved.draft.keys.length}. Keys earlier in the list match first.`,
                });
              }}
              onAuthoredDraft={(draft) =>
                applyEditor(editorWithAuthoredDraft(editor, draft))
              }
              onStrategy={(strategy) =>
                applyEditor(editorWithLinkageStrategy(editor, strategy))
              }
              onDeduplicate={(deduplicate) =>
                applyEditor(editorWithDeduplicate(editor, deduplicate))
              }
              onImport={(loaded) =>
                // The import box's own status region announces the outcome.
                dispatch({
                  type: "editor-replaced",
                  editor: loaded,
                  announcement: "",
                })
              }
              keysError={
                openedTermsUnedited === undefined
                  ? reviewValidation(editor).errors.keys
                  : undefined
              }
              announce={(message) =>
                dispatch({ type: "editor-announced", announcement: message })
              }
              onBack={() => goTo("review")}
            />
          )}
        {section === "agreement" &&
          editor !== undefined &&
          keptTerms === undefined && (
            <AgreementTab
              editor={editor}
              validation={
                openedTermsUnedited === undefined
                  ? reviewValidation(editor)
                  : { ...reviewValidation(editor), errors: {} }
              }
              onAgreement={(agreement) =>
                applyEditor(editorWithLegalAgreement(editor, agreement))
              }
              onBack={() => goTo("review")}
            />
          )}
        {section === "share" && invitation !== undefined && (
          <>
            <InviterExchangeSection
              invitation={invitation}
              inviterName={editor?.draft.identity ?? ""}
              run={run}
              outputs={outputs}
              failure={failure}
              runRecord={runRecord}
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
              serverJob={chosenRunMode === "server-job"}
              continuesOpenedExchange={continuesOpenedExchange}
              relayCheckOffered={
                chosenRunMode === "server-job" &&
                shareStatements.transport === "webrtc"
              }
              jobId={jobId}
              reattached={reattached}
              reattaching={reattaching}
              peerWindowBody={shareStatements.peerWindowBody}
              listeningUntil={listeningUntil}
              relayWatch={relayWatch}
              resumableAfterReload={keepsPendingInvitation}
              {...(committedHostedSftp !== undefined && transport === "sftp"
                ? {
                    runSecret: {
                      kind: "sftp-password",
                      value: sftpPassword,
                      onChange: setSftpPassword,
                    },
                  }
                : {})}
              {...(runNeedsTurnToken(invitationMinted)
                ? {
                    runSecret: {
                      kind: "turn-token",
                      value: turnKeyText.token,
                      onChange: (token: string) => changeTurnKey({ token }),
                    },
                  }
                : {})}
              onTryAgain={tryAgain}
              onStartOver={startOver}
              onReplaceInvitation={startOver}
              onReopenConfiguration={reopenConfiguration}
              changeConfiguration={changeConfiguration}
              onTermsApplied={readAfterLeftRunWrite}
              onTermsApplyUnconfirmed={() =>
                holdUnconfirmedWrite("terms-proposal")
              }
              onPartnerCertificateAnswered={(outcome) => {
                partnerCertificateAnswered(outcome);
                if (outcome !== "pin-changed") readAfterLeftRunWrite();
              }}
              onAbandon={abandonRun}
              serverRefusalNotice={serverRefusalNotice}
            />
            {/* The manage offer is for a run in this tab, over webrtc or
                over SFTP through a relay, and is skippable: leaving it
                untouched keeps the exchange one-off. It appears once the
                exchange completes and holds the secret it rotated to. The
                sample demo is excluded: a standing record of synthetic terms
                armed with a real secret is not a partnership to manage. */}
            {(transport === "browser" ||
              (transport === "sftp" && signedInSftp !== undefined)) &&
              outputs !== undefined &&
              rotatedSecret !== undefined &&
              failure === undefined &&
              !demoActive && (
                <ManageExchangeOffer
                  status={manageOffer.status}
                  refusal={manageOffer.refusal}
                  sftp={transport === "sftp"}
                  turnToken={
                    manageOffer.turnToken ??
                    turnTokenSave(invitationMinted, turnKeyText.token)
                  }
                  {...(manageOffer.status === "deposited" &&
                    manageOffer.authorizedKeysLine !== undefined && {
                      authorizedKeysLine: manageOffer.authorizedKeysLine,
                    })}
                  signs={outputs.receipt !== undefined}
                  onManage={(choices) => void manageExchange(choices)}
                />
              )}
          </>
        )}
        {section === "save" && isCliTransport(transport) && (
          <SaveExchangeSection
            transport={transport}
            fields={saveFields}
            saved={savedExchange}
            saving={saving}
            alert={saveAlert}
            onFields={(fields) =>
              dispatch({ type: "save-fields-changed", fields })
            }
            onSave={() => void saveExchangeFile()}
            onBack={() => goTo("review")}
          />
        )}
        <VisuallyHidden>
          <p aria-live="polite" aria-atomic="true">
            {editorAnnouncement}
          </p>
        </VisuallyHidden>
        {hostKeyDialog}
      </div>
    </WorkShell>
  );
}
