import { useEffect, useMemo, useReducer, useRef, useState } from "react";

import { Alert, Anchor } from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";

import { MAX_CSV_FILE_BYTES } from "@alcove/csv/file";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { getLogger } from "@alcove/untrusted-text/logger";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  acceptorDeduplicateRefusal,
  prepareAcceptedInvitation,
} from "@psi/acceptInvitation";
import {
  emptyColumnPositions,
  sanitizedColumnsAlert,
  unnameableColumnsAlert,
} from "@psi/columnNames";
import { cleaningFanOutRefusedUnder } from "@psi/standardizationAuthoring";
import { deleteSftpConnection } from "@psi/jobClient/sftpAuthoringClient";
import { fetchJobRendezvous } from "@psi/jobClient/workInputClient";
import { fetchSignalingServer } from "@psi/jobClient/signalingServerClient";

import {
  INITIAL_CSV_DELIMITER_CHOICE,
  resolveCsvDelimiter,
} from "@components/csvDelimiterChoice";

import { deploymentProfile, isConsoleBuild } from "@utils/clientConfig";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";
import { useRequestGeneration } from "@utils/requestGeneration";

import { CONSOLE_COVERAGE_PENDING_LABEL } from "@components/FieldCoverage";
import { fileRejectionMessage } from "@components/csvIntake";

import {
  ALLOWED_RELAYS_CHANGED_SINCE_CONTINUE,
  allowedRelayLinesError,
  allowedRelaysText,
  parseExchangeAllowedRelayLines,
} from "@psi/transport/relayRestriction";
import {
  receiptsIntentFields,
  receiptsWithField,
  receiptsWithResolvedIdentity,
} from "@psi/receiptsModel";
import {
  runNeedsTurnToken,
  turnProviderTokenProblem,
} from "@psi/transport/providerTurn";
import { NO_TURN_KEY_TEXT } from "@recurring/managedConnectionSettingsModel";
import { ownRelayRead } from "@psi/transport/ownRelaySetting";
import { runDiagnosticsIntentFields } from "@psi/runDiagnosticsModel";
import { runListsRelay } from "@psi/transport/runRelayPlan";
import { seedRows } from "@psi/inviterEditor";

import { ledgerOutcomeOf } from "@psi/ledger";

import {
  FILEDROP_CONNECTION_TUNING,
  SFTP_CONNECTION_TUNING,
  WEBRTC_CONNECTION_TUNING,
  withConnectionTuning,
} from "@console/connectionTuningModel";
import {
  exchangeFilesOptions,
  withRequiredRetain,
} from "@console/exchangeFilesModel";
import { ConsoleAcceptorColumnsStep } from "@console/ConsoleAcceptorColumnsStep";
import { ConsoleAcceptorConsentStep } from "@console/ConsoleAcceptorConsentStep";
import { ConsoleAcceptorReviewStep } from "@console/ConsoleAcceptorReviewStep";
import { acceptedSignalingServer } from "@console/signalingServerModel";
import { acceptorSftpLocator } from "@console/sftpConnectionForm";
import { consoleAcquiredCsv } from "@console/consoleAcquiredCsv";
import { usesSeparateFolders } from "@console/sftpConnectionChoice";

import styles from "@styles/app.module.css";

import { PASTE_INVITATION_FIELD_ID } from "@psi/invitation";

import { sftpRelayForExchange } from "@psi/transport/sftpRelaySetting";

import {
  NEWER_INVITATION_BODY,
  invitationDecodeRefusal,
} from "./invitationDecodeRefusal";
import { consoleAcceptPageReview } from "./consoleAcceptReview";
import { heldInvitationFragment } from "./invitationFile";

import { PRE_RUN_TRUST_FOOTER, settledTrustFooter } from "./trustFooter";

import {
  ACCEPTOR_COLUMNS_LEDGER_FOOTER,
  acceptFoldersMismatch,
  acceptUnsupported,
  acceptorConsentName,
  acceptorConsentReady,
  acceptorDoneLedgerRows,
  acceptorDoneLedgerTag,
  acceptorHowItRunsLabel,
  acceptorLedgerRows,
  acceptorLedgerTag,
  acceptorNameProblem,
  acceptorPartnerResult,
  acceptorRailFacts,
  acceptorRunsAsServerJob,
  acceptorSpine,
  acceptorTransportNote,
  invitingPartyName,
} from "./acceptorModel";
import {
  ACCEPTOR_SCREEN_INITIAL,
  acceptOffersAllowedRelays,
  acceptorConnectionRead,
  acceptorSampleInUse,
  acceptorScreenReducer,
  launchedDefaultRelayOn,
} from "./acceptorScreenModel";
import {
  acceptorCleaningAttention,
  acceptorColumnsEditorState,
  acceptorLaunchPayload,
  acceptorVerdict,
} from "./acceptorColumnsModel";
import {
  acceptorOfferedControls,
  keptConfigurationOf,
} from "./keptConfigurationReviewModel";
import { depositOffer, webrtcLocatorFromEndpoint } from "./manageOfferModel";
import { useBeforeUnloadPrompt, useUnloadGuard } from "./useUnloadGuard";
import { offersSignedReceipts } from "./partnerSignsOfferModel";

import {
  acceptedHostedSftpConnection,
  hostedSftpStartHeld,
} from "./hostedSftpConnection";
import { heldKeysAfterReceipts, readHeldSigningKeys } from "./heldSigningKeys";
import { acceptorHostedSftpValues } from "./AcceptorHostedSftpCard";
import { useHostedSftpRun } from "./hostedSftpRun";

import { AcceptorCleaningStep } from "./AcceptorCleaningStep";
import { AcceptorExchangeSection } from "./AcceptorExchangeSection";
import { TURN_TOKEN_CLEARED_SINCE_CONTINUE } from "./TurnProviderFields";
import { WebAcceptorColumnsStep } from "./WebAcceptorColumnsStep";
import { WebAcceptorConsentStep } from "./WebAcceptorConsentStep";
import { WebAcceptorReviewStep } from "./WebAcceptorReviewStep";
import { WorkShell } from "./WorkShell";
import { createdFromSampleInThisBrowser } from "./sampleInvitationRecord";
import { samplePartnerFile } from "./sampleData";

import { Ledger } from "./Ledger";
import { ManageExchangeOffer } from "./ManageExchangeOffer";
import { RecoveredExchangePanel } from "./RecoveredExchangePanel";
import { TopBar } from "./TopBar";
import { acceptorTimelineSteps } from "./exchangeRun";
import { turnTokenSave } from "./oneOffTurnKey";

import {
  acceptorRetryAllowed,
  useAcceptorExchange,
} from "./useAcceptorExchange";
import {
  formatAcceptorPosition,
  parseAcceptorPosition,
  restorablePosition,
} from "./stepRestore";

import { useFileCoverage } from "./useFileCoverage";
import { useStepHistory } from "./useStepHistory";
import { useSupersedingCsvRead } from "./useSupersedingCsvRead";
import { useWorkingFolderSettings } from "./useWorkingFolderSettings";

import {
  forgetAcceptedInvitation,
  useAcceptedInvitation,
} from "./acceptedInvitation";

import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { HeldSigningKeys } from "./heldSigningKeys";
import type { InvitationDecodeRefusal } from "./invitationDecodeRefusal";
import type { KeptFileReviewState } from "./keptConfigurationReviewModel";

import type {
  AcceptorColumnsSection,
  FieldErrors,
} from "./acceptorScreenModel";
import type {
  AcceptorReviewBlock,
  AcceptorReviewStepProps,
} from "./AcceptorReviewStep";
import type { AcceptorColumnsStepProps } from "./AcceptorColumnsStep";
import type { AcceptorConsentStepProps } from "./AcceptorConsentStep";
import type { AcceptorLaunchSource } from "./useAcceptorExchange";
import type { AcceptorStep } from "./acceptorModel";
import type { AcceptorUnsatisfiedField } from "./acceptorColumnsModel";
import type { CleaningSettings } from "@psi/standardizationAuthoring";
import type { CommittedHostedSftp } from "./hostedSftpRun";
import type { CsvDelimiterChoice } from "@components/csvDelimiterChoice";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { ProfiledJobInput } from "@psi/jobClient/workInputClient";
import type { StandardizationStep } from "@alcove/linkage-terms/standardizationSchema";

import type {
  DepositedConnection,
  ManageOfferChoices,
} from "./manageOfferModel";
import type { FileRejection } from "@mantine/dropzone";
import type { RailStep } from "@psi/rail";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";
import type { SftpEndpointLocator } from "@console/sftpConnectionForm";
import type { TurnProviderText } from "@recurring/managedConnectionSettingsModel";

const log = getLogger("AcceptorScreen");

/**
 * The acceptor's screen for the invitation the address carries
 * ({@link useAcceptedInvitation}). Each invitation gets its own instance, keyed
 * by its encoded token, so a second invitation pasted into the same tab starts
 * over on its own terms and drops everything chosen under the first, a launched
 * run included.
 */
export function AcceptorScreen() {
  const encoded = useAcceptedInvitation();
  return <AcceptorInvitationScreen key={encoded ?? ""} encoded={encoded} />;
}

/**
 * The acceptor's pre-columns working surface. It decodes the invitation it is
 * given (failing closed before anything renders), reviews the partner's
 * terms, captures explicit consent and a name, and takes the acceptor's file --
 * then commits it behind the consent gate (parsing it in the browser on the hosted
 * build, or referencing the profiled mounted file on the console build) and hands
 * off to the confirm-columns step. On the console, an invitation whose endpoint
 * this console cannot run -- no accept channel is console-runnable today -- is
 * stopped at the review step, before consent or intake, in a state that names
 * what it cannot run.
 *
 * {@link acceptorConsentName} (the shared `commitAcceptance` gate) governs the
 * consent step's submit BOTH as its disabled state and as a re-check inside the
 * handler. The review, consent and column-confirmation views are each drawn by
 * the app they run in.
 *
 * Its whole state lives in one reducer ({@link acceptorScreenReducer}); this
 * component holds the I/O -- the decode, the parse, the launch, and the
 * console's fetches -- and reports each outcome to it as an action.
 */
function AcceptorInvitationScreen({
  encoded,
}: {
  /** The encoded invitation, or on the console the fragment naming the
   * invitation it holds ({@link consoleAcceptPageReview}); `""` where the
   * address held none, or `undefined` while the address is still being
   * read. */
  encoded: string | undefined;
}) {
  const consoleBuild = isConsoleBuild();
  const [screenState, dispatch] = useReducer(
    acceptorScreenReducer,
    ACCEPTOR_SCREEN_INITIAL,
  );
  const {
    acceptedFile,
    acceptorAllowedRelays,
    acceptorConnection,
    acceptorDeduplicate,
    acceptorName,
    acquired,
    allowedRelaysChangedAtStart,
    allowedRelaysEdited,
    columnsSection,
    columnsState,
    committedAllowedRelays,
    committedCsvDelimiter,
    committedDeduplicate,
    committedName,
    connectionTuning,
    consoleSource,
    consented,
    decode,
    exchangeFiles,
    fieldErrors,
    file,
    heldSignalingServer,
    launched,
    manageOffer,
    parseAlert,
    parsing,
    receipts,
    browserSigning,
    rejectionMessage,
    relayTurnedOnForRetry,
    rendezvous,
    runDiagnostics,
    sampleOffered,
    sanitizedColumnPositions,
    sftpInfo,
    step,
  } = screenState;
  const sampleInUse = acceptorSampleInUse(screenState);

  // How this party's own file is read and its own result file written. Local
  // component state rather than reducer state: the consent gate resolves it to
  // a character, and only that character reaches the parse and the run.
  const [delimiterChoice, setDelimiterChoice] = useState<CsvDelimiterChoice>(
    INITIAL_CSV_DELIMITER_CHOICE,
  );
  // Whether the invitation was taken into a saved exchange on the review
  // step, which then offers nothing more for it.
  const [takenIntoSaved, setTakenIntoSaved] = useState(false);
  // Whether a saved exchange is offered for this invitation, which holds back
  // the signed-receipts offer for a new one until the person chooses.
  const [savedExchangeOffered, setSavedExchangeOffered] = useState(false);
  const [makingSigningKey, setMakingSigningKey] = useState(false);
  // The signing keys the review step names in place of the offer to a partner
  // who signs.
  const [heldKeys, setHeldKeys] = useState<HeldSigningKeys>({ kind: "none" });
  // The fingerprint of the signing key the review step made for a kept
  // alcove.yaml, to show. What the file then does about receipts is the CLI's
  // answer, which `keptFileReview` says the page has, waits for, or lacks.
  const [keptFileKey, setKeptFileKey] = useState<string>();
  const [keptFileReview, setKeptFileReview] =
    useState<KeptFileReviewState>("current");
  const keptFileReviews = useRequestGeneration();
  const delimiterResolution = resolveCsvDelimiter(delimiterChoice);
  const csvDelimiter = delimiterResolution.ok
    ? delimiterResolution.delimiter
    : undefined;
  // The review step's Allowed relays. Before a launch they follow the typed
  // text: while it parses the terms mark the invitation's TURN urls by it, and
  // while it does not the field shows its error and the terms mark nothing.
  // Once a launch exists the field is fixed on the list that launch took, the
  // list the run and a later save as recurring both keep, and the marks follow
  // it.
  const allowedRelayLines = parseExchangeAllowedRelayLines(
    acceptorAllowedRelays,
  );
  const allowedRelaysFixed = launched !== undefined;
  const allowedRelaysError = allowedRelaysFixed
    ? undefined
    : allowedRelayLinesError(allowedRelayLines);
  const allowedRelaysFieldText = allowedRelaysFixed
    ? allowedRelaysText(launched.allowedRelays)
    : acceptorAllowedRelays;
  const markedAllowedRelays = allowedRelaysFixed
    ? launched.allowedRelays
    : allowedRelayLines.ok
      ? allowedRelayLines.entries
      : undefined;
  // The exchange's Cloudflare TURN key. Its token is held here alone: no action
  // or launch includes it, and it is dropped when the run fails or the person
  // leaves the finished run, which offers to save it.
  const [turnKeyText, setTurnKeyText] =
    useState<TurnProviderText>(NO_TURN_KEY_TEXT);
  const setTurnToken = (token: string) =>
    setTurnKeyText((text) => ({ ...text, token }));
  const changeTurnKey = (change: Partial<TurnProviderText>) => {
    setTurnKeyText((text) => ({ ...text, ...change }));
    // Another key voids what Continue committed, as any setting here does.
    if (change.keyId !== undefined)
      dispatch({ type: "connection-settings-changed", change: {} });
  };
  // Whether Start returned here for a token an earlier run cleared, until the
  // next Continue.
  const [turnTokenClearedAtStart, setTurnTokenClearedAtStart] = useState(false);
  // The review step's Connection settings on a browser WebRTC accept, read
  // the same way and fixed with Allowed relays once a launch exists.
  const connectionRead = acceptorConnectionRead(
    acceptorConnection,
    turnKeyText,
    allowedRelayLines.ok ? allowedRelayLines.entries : undefined,
  );
  const draftOwnRelay = allowedRelaysFixed
    ? launched.ownRelay
    : connectionRead.ok
      ? connectionRead.ownRelay
      : undefined;
  const draftSwitchedOn = allowedRelaysFixed
    ? launchedDefaultRelayOn(screenState, launched)
    : acceptorConnection.defaultRelayOn;

  // The decode of the invitation shown, aborted once another replaces it.
  const invitationRead = useRef<AbortController>(undefined);

  // Open the invitation once, failing closed: an empty fragment, a bad
  // checksum/schema, an expired token, or an endpoint this build cannot drive
  // lands on the focused error alert, and the tab's kept copy of a refused
  // token is removed; only a valid invitation reaches the review step. The
  // hosted build decodes the token in prepareAcceptedInvitation, and it
  // arrives ONLY in the fragment, which never reaches the server. The console
  // decodes nothing: the page shows its CLI's review, the start page's or
  // one of the token, or the refusal (consoleAcceptPageReview). Aborted on
  // unmount so a resolving decode does not setState after teardown.
  useEffect(() => {
    if (encoded === undefined) return;
    if (encoded === "") {
      dispatch({ type: "decode-refused", refusal: { kind: "noToken" } });
      return;
    }
    const controller = new AbortController();
    invitationRead.current = controller;
    void (async () => {
      try {
        let invitation: AcceptableInvitation;
        if (consoleBuild) {
          const reviewed = await consoleAcceptPageReview(encoded);
          if (reviewed.kind === "refused") {
            if (controller.signal.aborted) return;
            // One the console did not check stays for a reload to ask again.
            if (reviewed.incomplete !== true) forgetAcceptedInvitation();
            dispatch({ type: "decode-refused", refusal: reviewed.refusal });
            return;
          }
          invitation = reviewed.invitation;
        } else
          invitation = await prepareAcceptedInvitation(encoded, {
            profile: deploymentProfile(),
          });
        // Learn the rendezvous state before revealing the terms so the review step
        // decides a console filedrop accept's runnability with the mount known,
        // rather than flashing "unavailable" while a fetch settles.
        const rvz = consoleBuild
          ? await fetchJobRendezvous()
          : { configured: false };
        // Likewise the coordination server the console holds, which decides
        // the address a console WebRTC accept shows and dials.
        const held =
          consoleBuild && invitation.endpoint.channel === "webrtc"
            ? await fetchSignalingServer()
            : null;
        // The token does not state whether its inviter used the sample, so
        // only this browser's own record of its sample invitations can.
        const createdFromSample =
          !consoleBuild && (await createdFromSampleInThisBrowser(encoded));
        // The CLI's review answers for a kept alcove.yaml, which may name a
        // key of its own.
        const keys: HeldSigningKeys =
          offersSignedReceipts(invitation) &&
          keptConfigurationOf(invitation) === undefined
            ? await readHeldSigningKeys(consoleBuild)
            : { kind: "none" };
        if (!controller.signal.aborted) {
          setHeldKeys(keys);
          dispatch({
            type: "invitation-decoded",
            invitation,
            rendezvous: rvz,
            heldSignalingServer: held,
            sampleOffered: createdFromSample,
          });
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        forgetAcceptedInvitation();
        dispatch({
          type: "decode-refused",
          refusal: invitationDecodeRefusal(error),
        });
      }
    })();
    return () => controller.abort();
  }, [encoded, consoleBuild]);

  // A console accept whose endpoint this console cannot run
  // ({@link acceptUnsupported}): a WebRTC accept needs a coordination server
  // address the console can hold, and a file-drop accept a mounted shared
  // folder. Shown at the review step BEFORE consent or intake, so the operator
  // meets a block naming where it CAN run rather than a doomed run. Off the
  // console every admitted endpoint runs in the browser, so this is undefined
  // there.
  const unsupported =
    consoleBuild && decode.status === "ready"
      ? acceptUnsupported(
          decode.invitation.endpoint,
          rendezvous ?? { configured: false },
        )
      : undefined;
  // A console file-drop accept whose mounted folders are not the kind the
  // invitation names: warned of beside the folders it runs on, not refused.
  const foldersMismatch =
    consoleBuild && decode.status === "ready"
      ? acceptFoldersMismatch(
          decode.invitation.endpoint,
          rendezvous ?? { configured: false },
          decode.invitation.terms.inviterRetainsFiles === true,
        )
      : undefined;

  // The coordination server a console WebRTC accept dials, shown read-only at
  // the review step and set on the console when the run starts.
  const acceptSignaling =
    consoleBuild &&
    decode.status === "ready" &&
    decode.invitation.endpoint.channel === "webrtc"
      ? acceptedSignalingServer(decode.invitation.endpoint, heldSignalingServer)
      : undefined;

  // Whether the pair this party's own `deduplicate` makes with the invitation's
  // is one the run refuses -- read at the seat, from the same boundary the run
  // resolves the cardinality at, so the operator meets it before any key or
  // payload moves rather than mid-exchange. Held across renders on the decoded
  // token and this party's value: the answer derives a terms document and
  // resolves a cardinality over partner-supplied terms, which only those two
  // inputs change.
  const deduplicateRefusal = useMemo(
    () =>
      decode.status === "ready"
        ? acceptorDeduplicateRefusal(
            decode.invitation.terms.linkageTerms,
            acceptorDeduplicate,
          )
        : undefined,
    [decode, acceptorDeduplicate],
  );
  // The pair's own refusal, which the operator resolves by clearing its side:
  // it renders beside that control and holds Continue. A refusal of the derived
  // terms is nothing at this seat can resolve, so it blocks the step below
  // instead.
  const pairRefusal =
    deduplicateRefusal?.scope === "pair"
      ? deduplicateRefusal.message
      : undefined;
  // Whether the control stands somewhere other than the value the consent gate
  // committed, which is the value the run presents. Only meaningful past that
  // gate: the columns step and the launch, the two places it is read.
  const deduplicateChangedAfterConsent =
    acceptorDeduplicate !== committedDeduplicate;
  // What stops this accept at the review step, in place of the Continue control:
  // an endpoint this console cannot run, or an invitation whose terms no
  // acceptance can run at all -- the mirror the schema refuses, which would
  // otherwise abort the launch after the operator had chosen a file.
  const reviewBlock: AcceptorReviewBlock | undefined =
    unsupported !== undefined
      ? { ...unsupported, color: "warn" }
      : deduplicateRefusal?.scope === "terms"
        ? {
            title: "Cannot accept this invitation",
            message: deduplicateRefusal.message,
            color: "error",
          }
        : undefined;

  // The accepted SFTP endpoint (stable across renders once decode is ready), or
  // undefined for every other accept. The partner-supplied locator narrows to ONLY
  // the credential-free host, port, and directories, so nothing but the locator
  // reaches the connection surface.
  const acceptSftpEndpoint =
    consoleBuild &&
    decode.status === "ready" &&
    decode.invitation.endpoint.channel === "sftp"
      ? decode.invitation.endpoint
      : undefined;
  const acceptSftpLocator: SftpEndpointLocator | undefined =
    acceptSftpEndpoint === undefined
      ? undefined
      : acceptorSftpLocator(acceptSftpEndpoint);

  // Start unauthored for a console SFTP accept: a prior in-app connection is NOT
  // assumed valid for this partner, so the operator authors fresh, pre-filled from
  // THIS invitation's locator, and the console forgets the held one and any pasted
  // credential. Fires once per mount; Try again re-runs within the mount, so it
  // keeps the connection. Keyed on the stable endpoint, not the locator object.
  useEffect(() => {
    if (acceptSftpEndpoint === undefined || sftpInfo !== undefined) return;
    dispatch({ type: "accept-sftp-endpoint-resolved" });
    void deleteSftpConnection();
  }, [acceptSftpEndpoint, sftpInfo]);

  // The effective SFTP connection. `sftpConnection` is undefined while the accept
  // SFTP endpoint is still unknown, null when unauthored.
  const sftpConnection =
    sftpInfo === undefined ? undefined : sftpInfo.connection;
  // An accepted SFTP exchange is blocked from launch until a connection (authored,
  // containing the required host-key fingerprint) is effective. True while the accept
  // endpoint resolves too, so launch stays fail-closed until then.
  const sftpConnectionMissing =
    acceptSftpLocator !== undefined && sftpConnection == null;

  // A hosted SFTP accept runs in this browser through an SFTP relay: this
  // browser's own where one is set, otherwise the invitation's. The account is
  // typed on the columns step.
  const hostedSftpEndpoint =
    !consoleBuild &&
    decode.status === "ready" &&
    decode.invitation.endpoint.channel === "sftp"
      ? decode.invitation.endpoint
      : undefined;
  const [hostedSftpAccount, setHostedSftpAccount] = useState({
    username: "",
    hostKeyFingerprint: "",
  });
  const {
    password: sftpPassword,
    setPassword: setSftpPassword,
    ownRelay: ownSftpRelay,
    setOwnRelay: setOwnSftpRelay,
    commit: commitHostedSftp,
    run: hostedSftpRun,
    signedIn: signedInSftp,
    hostKeyDialog,
    serverRefusalNotice,
  } = useHostedSftpRun();
  const sftpRelay = sftpRelayForExchange(
    hostedSftpEndpoint?.relayUrl,
    () => ownSftpRelay,
  );
  const hostedSftpValues =
    hostedSftpEndpoint === undefined
      ? undefined
      : acceptorHostedSftpValues(hostedSftpEndpoint, hostedSftpAccount);
  const hostedSftpHeld =
    hostedSftpValues === undefined
      ? undefined
      : hostedSftpStartHeld(hostedSftpValues, sftpPassword, sftpRelay);

  // On the review step, move focus to the terms heading once the decode resolves
  // to ready, to the block when this accept cannot go on from here, to the
  // Allowed relays notice when Start returned here, or to the error alert once
  // it resolves to error, so a screen-reader user is taken to the revealed
  // terms, the block, the notice, or the failure rather than left on the
  // spinner. The consent and columns steps own their own heading focus below.
  const termsHeadingRef = useRef<HTMLHeadingElement>(null);
  const reviewBlockRef = useRef<HTMLDivElement>(null);
  const allowedRelaysChangedRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const reviewBlockShown = reviewBlock !== undefined;
  useEffect(() => {
    if (step !== "review") return;
    if (decode.status === "ready") {
      const readyFocus = allowedRelaysChangedAtStart
        ? allowedRelaysChangedRef
        : termsHeadingRef;
      (reviewBlockShown ? reviewBlockRef : readyFocus).current?.focus();
    } else if (decode.status === "error") errorRef.current?.focus();
  }, [decode.status, step, reviewBlockShown, allowedRelaysChangedAtStart]);

  // Moving to the consent step replaces the work column, so focus is sent to the
  // incoming h1 (it has tabIndex -1) or a screen-reader user is left on a control
  // that no longer exists. Skipped on mount and on the review step (the decode effect
  // owns its focus); the columns, cleaning, and launched surfaces each focus their
  // own heading on entry, so this effect covers only the consent step.
  const stepHeadingRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    if (mounted.current && step === "consent")
      stepHeadingRef.current?.querySelector("h1")?.focus();
    mounted.current = true;
  }, [step]);

  const csvRead = useSupersedingCsvRead();

  // Apply a position arriving from a browser Back/Forward: set the step and its
  // sub-section without pushing a new history entry (the browser already moved
  // the cursor). The console stays mounted, so the loaded file, the confirmed
  // columns, and every in-progress edit survive the transition untouched. A
  // token naming no live step (a stale entry from before a deploy renamed one)
  // is ignored rather than rendered as an empty work column. A position whose
  // backing state is gone (a `launched` entry left behind by a back-to-columns
  // recovery, a later step after an edit to the review's Allowed relays, or the
  // columns step after another file was chosen) clamps to a step that can
  // still render; the settled token is returned so the hook rewrites the dead
  // entry.
  function restorePosition(token: string): string | void {
    const settled = restorablePosition(token, {
      hasLaunch: launched !== undefined,
      reviewCommitted: committedAllowedRelays !== undefined,
      hasAcquired: acquired !== undefined,
    });
    const place = parseAcceptorPosition(settled);
    if (place === undefined) return;
    dispatch({ type: "step-shown", ...place });
    return settled;
  }

  const { pushStep } = useStepHistory("review", restorePosition);

  // Move to a new step and its sub-section, pushing a history entry so Back
  // returns here. Every in-console step transition routes through this.
  function goToStep(
    nextStep: AcceptorStep,
    nextColumnsSection: AcceptorColumnsSection = "columns",
  ) {
    if (nextStep === step && nextColumnsSection === columnsSection) return;
    dispatch({
      type: "step-shown",
      step: nextStep,
      columnsSection: nextColumnsSection,
    });
    pushStep(formatAcceptorPosition(nextStep, nextColumnsSection));
  }

  // The review step's Continue: commit its Allowed relays and move on, or stay
  // where a line is refused. The reducer reads the same text this render
  // parsed, so the two cannot disagree. Where the step named a signing key this
  // side has, that key signs; among several, the last step asks which. A key
  // file picked on the console's last step stays the one that signs.
  function continueFromReview() {
    if (!allowedRelayLines.ok || (!allowedRelaysFixed && !connectionRead.ok))
      return;
    const turnProvider = draftOwnRelay?.provider;
    dispatch({
      type: "review-continued",
      ...(turnProvider !== undefined && { turnProvider }),
    });
    setTurnTokenClearedAtStart(false);
    if (signingNotTaken && keyFilePicked) turnSignedReceipts(true);
    if (signingNotTaken && heldKeys.kind === "browser")
      dispatch({
        type: "browser-signing-chosen",
        choice: {
          kind: "on",
          identity:
            heldKeys.identities.length === 1
              ? heldKeys.identities[0]
              : undefined,
        },
      });
    // Filled in with signing already on too, or the last step would ask the
    // console to make or read the key.
    if (!keyFilePicked && heldKeys.kind === "console") {
      const signed = receiptsWithField(receipts, "mode", "certificate");
      dispatch({
        type: "receipts-chosen",
        draft:
          signed.ownFingerprint !== undefined
            ? signed
            : receiptsWithResolvedIdentity(
                signed,
                heldKeys.key.fingerprint,
                heldKeys.key.boundIdentity,
              ),
      });
    }
    goToStep("consent");
  }

  /** Ask the console to review the invitation again over the kept
   * alcove.yaml. A page opened from an invitation link asks for the reference
   * its own review was held under. An answer to an earlier request, or one that
   * comes once the page shows another invitation, is dropped. */
  async function reviewKeptFileAgain() {
    if (decode.status !== "ready" || decode.invitation.source !== "reviewed")
      return;
    const request = keptFileReviews.next();
    setKeptFileReview("asking");
    const reviewed = await consoleAcceptPageReview(
      heldInvitationFragment(decode.invitation.invitationReference),
    );
    if (!keptFileReviews.isCurrent(request)) return;
    if (reviewed.kind === "refused" && reviewed.incomplete === true) {
      setKeptFileReview("unanswered");
      return;
    }
    setKeptFileReview("current");
    if (reviewed.kind === "ready") {
      dispatch({
        type: "invitation-reviewed-again",
        invitation: reviewed.invitation,
      });
      return;
    }
    forgetAcceptedInvitation();
    dispatch({ type: "decode-refused", refusal: reviewed.refusal });
  }

  /** Set the signed receipt from the review step, as the last step's receipts
   * setting does. */
  function turnSignedReceipts(on: boolean) {
    if (consoleBuild)
      dispatch({
        type: "receipts-chosen",
        draft: receiptsWithField(receipts, "mode", on ? "certificate" : "none"),
      });
    else
      dispatch({
        type: "browser-signing-chosen",
        choice: on ? { kind: "on", identity: undefined } : { kind: "off" },
      });
  }

  const maxMb = MAX_CSV_FILE_BYTES / 1024 ** 2;
  function handleReject(rejections: Array<FileRejection>) {
    dispatch({
      type: "file-rejected",
      message: fileRejectionMessage(rejections, { maxMb, noun: "csv", log }),
    });
  }

  // Choose the sample partner file through the same intake a dropped file
  // uses, read by commas as the sample is written.
  function chooseSample() {
    setDelimiterChoice(INITIAL_CSV_DELIMITER_CHOICE);
    dispatch({
      type: "file-selected",
      file: samplePartnerFile(),
      sample: true,
    });
  }

  // Commit a profiled mounted file (the console picker's "Use this file") to the
  // consent step. A blank header cell is refused early with the shared unnameable
  // alert -- @alcove/linkage-terms's inferMetadata would otherwise throw when the columns-step editor
  // seeds and unmount the console. The commit seeds that editor from the profile's
  // column NAMES, which the operator already saw in the picker's confirm panel
  // rather than from file content. `acquired` stays unset until the consent gate
  // passes, so the columns step is still gated on "Accept and continue".
  function commitConsoleAcceptFile(profile: ProfiledJobInput) {
    const emptyPositions = emptyColumnPositions(profile.columns);
    if (emptyPositions.length > 0) {
      dispatch({
        type: "unnameable-columns-refused",
        positions: profile.sanitizedColumnPositions,
        alert: unnameableColumnsAlert(
          emptyPositions,
          profile.sanitizedColumnPositions,
        ),
      });
      return;
    }
    dispatch({ type: "console-file-committed", source: profile });
  }

  // "Accept and continue": re-check the consent gate in the handler (not the
  // disabled state alone), show the mockup's inline errors when a submit slips
  // past it, then commit the file behind the gate. On the hosted build the file is
  // parsed here (the browser holds the rows); on the console it is already
  // profiled, so the acquired shape is built from the committed profile (no rows,
  // no parse). Only a clean commit advances to the confirm-columns step.
  async function acceptAndContinue() {
    if (decode.status !== "ready") return;
    // The pair the run refuses, re-checked in the handler for the same reason
    // the consent gate is: browser history can restore this step past the review
    // step's disabled Continue, and committing there would fix a value no run
    // takes. Read from the same refusal the button's disabled state is, so a
    // submit that reaches this handler meets exactly what the step shows.
    if (pairRefusal !== undefined) return;
    // Over a kept alcove.yaml the page offers no name field, so consent alone
    // passes the gate and no name is committed.
    const nameOffered = acceptorOfferedControls(decode.invitation).name;
    const name = nameOffered
      ? acceptorConsentName({ consented, name: acceptorName })
      : consented
        ? ""
        : undefined;
    // Read beside `name`, before the parse below can await: the checkbox stays
    // enabled while a parse is in flight, so a value read after the await could
    // differ from what was on screen at consent time.
    const deduplicate = acceptorDeduplicate;
    // The shape of the name the run would adopt, re-checked here for the same
    // reason the consent gate is: the disabled state alone is not the refusal.
    const nameProblem = nameOffered
      ? acceptorNameProblem(acceptorName)
      : undefined;
    const fileChosen = consoleBuild
      ? consoleSource !== undefined
      : file !== undefined;
    if (name === undefined || nameProblem !== undefined || !fileChosen) {
      const nextErrors: FieldErrors = {};
      // A name containing a control character needs no entry here: the field
      // renders that refusal live, for every keystroke rather than this submit.
      if (name === undefined && nameOffered && acceptorName.trim() === "")
        nextErrors.name = "Enter your name or agency.";
      if (!fileChosen) nextErrors.file = true;
      dispatch({ type: "consent-refused", errors: nextErrors });
      return;
    }

    if (consoleBuild) {
      // The console reads the file itself: the profile was committed and
      // the columns seeded via the picker, so there is no browser parse behind the
      // gate. Build the acquired shape from the profile (rows withheld) and advance,
      // committing the gate-checked name and deduplicate value for the reason the
      // hosted branch below states.
      if (consoleSource === undefined) return;
      dispatch({
        type: "console-accept-committed",
        name,
        csvDelimiter,
        acquired: consoleAcquiredCsv({
          fileName: consoleSource.name,
          sizeBytes: consoleSource.sizeBytes,
          columns: consoleSource.columns,
          rowCount: consoleSource.rowCount,
          dateInputFormats: consoleSource.dateInputFormats,
        }),
      });
      goToStep("columns");
      return;
    }

    // Narrows `file` for the hosted parse below (the `fileChosen` boolean does not).
    if (file === undefined) return;
    dispatch({ type: "parse-started" });
    const outcome = await csvRead.read(file, csvDelimiter, (read) => {
      // Store the parsed CSV (not discard it) and seed the columns-step editor from
      // its columns; the verdict and launch payload derive from this state. Commit
      // the gate-checked name and this party's own deduplicate value here, so the
      // run records and presents what passed the gate even if either control is
      // later edited.
      dispatch({
        type: "file-accepted",
        name,
        deduplicate,
        csvDelimiter,
        positions: read.sanitizedPositions,
        file,
        acquired: {
          fileName: file.name,
          sizeBytes: file.size,
          columns: read.columns,
          rawRows: read.rows,
          rowCount: read.rows.length,
        },
      });
      goToStep("columns");
    });
    if (outcome.kind === "superseded") return;
    if (outcome.kind === "refused")
      dispatch({
        type: "unnameable-columns-refused",
        positions: outcome.sanitizedPositions,
        alert: unnameableColumnsAlert(
          outcome.emptyPositions,
          outcome.sanitizedPositions,
        ),
      });
    else if (outcome.kind === "failed")
      dispatch({
        type: "parse-failed",
        alert: {
          title: "Could not read your file",
          message: sanitizeErrorForDisplay(outcome.error),
        },
      });
    dispatch({ type: "parse-finished" });
  }

  // What the read removed from this file's header, stated on the intake step as
  // well as the columns step: a read that also left a column unnamed refuses
  // there, and the columns step that otherwise holds the notice is never reached.
  const sanitizedNotice =
    sanitizedColumnPositions.length > 0
      ? sanitizedColumnsAlert(sanitizedColumnPositions)
      : undefined;

  const ready = decode.status === "ready";
  const terms = ready ? decode.invitation.terms : undefined;
  // Over an alcove.yaml kept in the console's working folder, the CLI's
  // review states what accepting changes in it, and that file's settings,
  // not this page's controls, govern the run, so `offered` withholds them.
  const keptConfiguration = ready
    ? keptConfigurationOf(decode.invitation)
    : undefined;
  const offered = ready
    ? acceptorOfferedControls(decode.invitation)
    : undefined;
  // The kept file's identity and deduplicate, read on entering the review and
  // consent steps and on a return to the tab.
  const keptFileSettings = useWorkingFolderSettings(
    consoleBuild &&
      keptConfiguration !== undefined &&
      (step === "review" || step === "consent"),
    step,
  );
  // Whether the review step offers signed receipts, and whether that offer is
  // standing without a yes, which holds Continue there and Start after it, so
  // an exchange the partner refuses never uses the invitation up.
  const partnerSigns = ready && offersSignedReceipts(decode.invitation);
  const signedReceiptsOn =
    keptConfiguration === undefined &&
    (consoleBuild
      ? receipts.mode === "certificate"
      : browserSigning.kind === "on");
  const signingNotTaken = partnerSigns && !signedReceiptsOn;
  // A file picked in the console's receipts settings signs whether or not a key
  // is at the default place.
  const keyFilePicked = receipts.identityLocation !== undefined;
  // Whether this accept runs as a server job on the console (a console file-drop)
  // rather than in the browser: the one signal behind the "How it runs" ledger row
  // and the settled footer's "encrypted locally in your browser" claim.
  const acceptServerJob =
    ready && acceptorRunsAsServerJob(decode.invitation.endpoint, consoleBuild);
  // The ledger's "How it runs" phrasing, from the accepted endpoint's run mode: a
  // console single-directory file-drop accept runs on the console (the shared
  // directory), every other admitted accept in this browser.
  const howItRuns = ready
    ? acceptorHowItRunsLabel(decode.invitation.endpoint, consoleBuild)
    : "";
  // Whether the consent step asks the operator to confirm the shared folder: a
  // runnable console file-drop accept, past the unsupported gate, so a doomed accept
  // does not show it.
  const confirmSharedFolder =
    ready &&
    acceptServerJob &&
    unsupported === undefined &&
    decode.invitation.endpoint.channel === "filedrop";
  // The SFTP session mode applies only where a session exists, so the tuning card
  // withholds it on a shared-directory accept, and a WebRTC accept, which checks
  // no folder and handles no exchange files, offers neither the check interval
  // nor the file-handling settings.
  const acceptChannel = ready ? decode.invitation.endpoint.channel : undefined;
  const tuningCapabilities =
    acceptChannel === "sftp"
      ? SFTP_CONNECTION_TUNING
      : acceptChannel === "webrtc"
        ? WEBRTC_CONNECTION_TUNING
        : FILEDROP_CONNECTION_TUNING;
  const fileSyncAccept = acceptChannel !== "webrtc";
  // The console passes a split pair to `alcove accept` with `--retain-files`
  // (acceptConnectionArgv), so retain mode is on whatever the file-handling
  // card holds. The accept's own channel decides which pair: a filedrop accept
  // runs over the console's mounts, an SFTP accept over its saved connection.
  const splitPairAccept =
    acceptServerJob &&
    (acceptChannel === "filedrop"
      ? rendezvous?.split === true
      : acceptChannel === "sftp" && usesSeparateFolders(sftpConnection));
  const runExchangeFiles = withRequiredRetain(exchangeFiles, splitPairAccept);
  const linkageTerms = terms?.linkageTerms;

  // The effective { metadata, standardization } the verdict and launch both consume,
  // derived from the columns-step state in one place (see
  // acceptorColumnsEditorState). Undefined until a file is acquired. Memoized on
  // its inputs: the coverage sweep restarts on a new standardization, whose result
  // renders this screen again, and the step editors key their rows by step
  // identity, so a fresh object each render would sweep without end and remount
  // every row.
  const editorState = useMemo(
    () =>
      columnsState !== undefined &&
      acquired !== undefined &&
      linkageTerms !== undefined
        ? acceptorColumnsEditorState(
            columnsState,
            linkageTerms,
            seedRows(acquired),
            acquired.dateInputFormats,
          )
        : undefined,
    [columnsState, acquired, linkageTerms],
  );
  const verdict =
    editorState !== undefined &&
    acquired !== undefined &&
    linkageTerms !== undefined
      ? acceptorVerdict(acquired.columns, linkageTerms, editorState)
      : undefined;

  // The run's launch, assembled once when the columns step commits: the decoded
  // invitation, the committed name, the acquired CSV, and the edited spec. Keyed
  // on `launched` so the run hook restarts only on a fresh launch, not on every
  // render. `launched` is set only when `acquired`, the ready decode, and the
  // committed name all exist (launchExchange gates on the verdict), so the guard
  // just narrows their types.
  const firstLaunch = useMemo(() => {
    if (
      launched === undefined ||
      decode.status !== "ready" ||
      acquired === undefined
    )
      return undefined;
    // The run's input source: the console's mounted-file reference (no content
    // transits the browser), or the hosted browser File the server-job inline path
    // reads. The WebRTC path uses the retained rows and never reads it.
    const inputSource: AcceptorLaunchSource | undefined =
      consoleSource !== undefined
        ? { kind: "workFile", name: consoleSource.name }
        : acceptedFile !== undefined
          ? { kind: "inline", file: acceptedFile }
          : undefined;
    if (inputSource === undefined) return undefined;
    // The file-handling and connection-tuning choices as they stood at launch,
    // fixed into the launch alongside the edits so a later edit to either card
    // cannot retune a run already going.
    const options = withConnectionTuning(
      fileSyncAccept ? exchangeFilesOptions(runExchangeFiles) : undefined,
      connectionTuning,
      tuningCapabilities,
    );
    return {
      invitation: decode.invitation,
      acceptorName: committedName,
      rawRows: seedRows(acquired),
      columns: acquired.columns,
      edits: launched.edits,
      inputSource,
      deduplicate: launched.deduplicate,
      allowedRelays: launched.allowedRelays,
      ...(launched.ownRelay !== undefined
        ? { ownRelay: launched.ownRelay }
        : {}),
      defaultRelayOn: launched.defaultRelayOn,
      ...(options !== undefined ? { options } : {}),
      runDiagnostics: runDiagnosticsIntentFields(
        fileSyncAccept
          ? runDiagnostics
          : { ...runDiagnostics, sweepExchangeFiles: false },
      ),
      receipts: receiptsIntentFields(receipts),
      ...(launched.signer !== undefined ? { signer: launched.signer } : {}),
      ...(committedCsvDelimiter !== undefined
        ? { csvDelimiter: committedCsvDelimiter }
        : {}),
      ...(acceptSignaling !== undefined
        ? { signalingServer: acceptSignaling }
        : {}),
    };
    // `launched` is the launch key: it is set once, from the same render that
    // fixes the acquired CSV, its input source, the committed name, and the ready
    // decode, so keying the memo on it alone cannot go stale.
  }, [launched]);
  // A second try with the site's relay server turned on is the first launch
  // with that one choice changed, and nothing else read again: the invitation,
  // the terms consented to, the name and the rows are the ones it held.
  const launch = useMemo(
    () =>
      firstLaunch !== undefined && relayTurnedOnForRetry
        ? { ...firstLaunch, defaultRelayOn: true }
        : firstLaunch,
    [firstLaunch, relayTurnedOnForRetry],
  );

  const {
    run,
    outputs,
    rotatedSecret,
    failure,
    runRecord,
    warnings: runWarnings,
    notices: runNotices,
    jobId,
    reattached,
    reattaching,
    tryAgain,
    partnerCertificateAnswered,
    abandonRun,
  } = useAcceptorExchange({
    launch,
    turnToken: {
      token: turnKeyText.token,
      dropToken: () => setTurnToken(""),
      saveOffered:
        step === "launched" && !sampleInUse && runNeedsTurnToken(launched),
    },
    hostedSftp: hostedSftpRun,
  });

  // Only the invitation outlives a reload; the review, the consent, the file,
  // a run and its results are held only in this page.
  useAppShellUpdateHold(
    encoded !== undefined && encoded !== "",
    outputs === undefined && failure === undefined ? "file" : "results",
  );

  // The unload guard arms once the acceptor's file is chosen -- a browser drop on
  // the hosted build, or a committed mounted-file profile on the console -- and
  // disarms once the exchange is launched (a browser run is dialing). A console
  // server-job accept is NOT armed: leaving the page does not abandon it (the
  // console keeps running it and the recovery panel is the way back), so a
  // prompt would assert a loss that does not happen.
  useUnloadGuard({
    hasFile: file !== undefined || consoleSource !== undefined,
    finalized: launched !== undefined,
    demoActive: sampleInUse,
  });

  // The live exchange itself, armed exactly where the guard above disarms and
  // held until the run settles: this seat dials on launch, an unload ends the
  // session for BOTH parties, and the app-shell update notice renders its Reload
  // button above this route throughout the run. A server-job accept stays out for
  // the same reason it is out above -- the console conducts it instead. A
  // sample run stays out as the inviter's does: its partner is ordinarily this
  // operator's other tab.
  useBeforeUnloadPrompt(
    !acceptServerJob &&
      !sampleInUse &&
      launched !== undefined &&
      outputs === undefined &&
      failure === undefined,
  );

  // A run a busy create re-attached to says nothing of this screen's own
  // invitation, so however that run ends the invitation stays for a reload.
  const watchesOtherRun = reattached !== undefined;

  // A completed exchange has spent the invitation, so a reload need not find it.
  useEffect(() => {
    if (outputs !== undefined && !watchesOtherRun) forgetAcceptedInvitation();
  }, [outputs, watchesOtherRun]);

  // A failure no run on this invitation can follow -- no retry, and no return to
  // the columns step -- leaves nothing for a reload to resume. A run this page
  // lost has not failed.
  useEffect(() => {
    if (
      failure === undefined ||
      failure.connectionLost === true ||
      watchesOtherRun
    )
      return;
    const relaunchable =
      failure.retry === "offered" ||
      failure.changeSftpConnection === true ||
      (failure.category === "config" && failure.settingsCannotResolve !== true);
    if (
      !relaunchable ||
      !acceptorRetryAllowed(launch?.invitation.terms.expires, new Date())
    )
      forgetAcceptedInvitation();
  }, [failure, launch, watchesOtherRun]);

  // One sweep for the Cleaning tab and the Customize menu's Cleaning-attention
  // value. The console sweeps from "Use this file", before consent, by the live
  // delimiter; once the file is accepted it sweeps by the committed one, as the
  // run reads the file.
  const {
    columnSamples,
    rates,
    ratesPending,
    ratesUnavailable,
    coverageRefusedColumns,
  } = useFileCoverage({
    acquired,
    consoleSource,
    csvDelimiter: acquired !== undefined ? committedCsvDelimiter : csvDelimiter,
    standardization: editorState?.standardization,
  });
  const cleaningAttention =
    editorState !== undefined && verdict !== undefined
      ? acceptorCleaningAttention(
          editorState.standardization,
          rates,
          ratesUnavailable,
        )
      : undefined;

  const spineSteps: Array<RailStep> =
    step === "launched"
      ? []
      : acceptorSpine(step).map((entry) => ({
          label: entry.label,
          state: entry.state,
          onSelect: entry.navigable ? () => goToStep(entry.step) : undefined,
        }));

  const customizeFacts = (
    offered?.cleaning === false
      ? []
      : acceptorRailFacts(cleaningAttention?.railValue)
  ).map((fact) => ({
    ...fact,
    // The Cleaning tab is reachable only once a file is acquired (the
    // columns step exists). Selecting it navigates the columns
    // sub-section, as InviterScreen mounts its CleaningTab.
    onSelect:
      editorState !== undefined && step === "columns"
        ? () => goToStep("columns", "cleaning")
        : undefined,
    current: step === "columns" && columnsSection === "cleaning",
  }));

  const topBar =
    step === "launched" ? (
      <TopBar
        navLabel="Exchange progress"
        steps={acceptorTimelineSteps(run)}
        transportNote={
          decode.status === "ready"
            ? acceptorTransportNote(decode.invitation.endpoint, consoleBuild)
            : "Browser"
        }
      />
    ) : (
      <TopBar navLabel="Accept an invitation" steps={spineSteps} />
    );

  // The ledger settles once the exchange completes: the tag names who it was
  // agreed with, the rows relabel past tense with the actual outcome, and the
  // footer states what was sent and how. Until then it mirrors the partner's
  // proposal, with the columns step's local-only footer swapped in.
  const settled = outputs !== undefined;
  const ledger =
    terms === undefined ? undefined : (
      <Ledger
        tag={
          settled
            ? acceptorDoneLedgerTag(invitingPartyName(terms))
            : acceptorLedgerTag(invitingPartyName(terms))
        }
        demoNotice={
          sampleInUse
            ? {
                label: "Sample data (synthetic records)",
                ...(acquired === undefined && !parsing
                  ? { onClear: () => dispatch({ type: "sample-cleared" }) }
                  : {}),
              }
            : undefined
        }
        customize={step === "launched" ? undefined : customizeFacts}
        rows={
          settled && launched !== undefined
            ? acceptorDoneLedgerRows(
                terms,
                ledgerOutcomeOf(outputs),
                launched.edits.metadata,
                howItRuns,
              )
            : // From the confirm-columns step onward the live metadata governs what
              // leaves this browser, so the send row names exactly that; before a
              // file exists (`editorState` undefined) the row forward-references the
              // confirm-columns step.
              acceptorLedgerRows(terms, howItRuns, editorState?.metadata)
        }
        footer={
          settled
            ? settledTrustFooter(acceptServerJob, acceptorPartnerResult(terms))
            : step === "columns"
              ? ACCEPTOR_COLUMNS_LEDGER_FOOTER
              : PRE_RUN_TRUST_FOOTER
        }
      />
    );

  // The name field's live inline refusal: a control character in the name the run
  // would adopt as this party's identity, named at the field the operator can fix
  // rather than showing up as an opaque failure once the exchange is under way.
  const nameOffered = offered?.name !== false;
  const nameProblem = nameOffered
    ? acceptorNameProblem(acceptorName)
    : undefined;
  // A delimiter the rule refuses holds the gate: the file is read the moment
  // the gate passes, so the choice must resolve before it does.
  const consentGateReady =
    (nameOffered
      ? acceptorConsentReady({
          consented,
          name: acceptorName,
        })
      : consented) &&
    nameProblem === undefined &&
    delimiterResolution.ok;

  const changeMetadata = (next: Metadata) =>
    dispatch({ type: "metadata-changed", metadata: next });
  const remapColumn = (
    { type, field }: Pick<AcceptorUnsatisfiedField, "type" | "field">,
    columnName: string,
  ) =>
    dispatch({
      type: "column-remapped",
      semanticType: type,
      ...(field !== undefined ? { field } : {}),
      column: columnName,
    });
  // The cleaning tab authors steps for a field, whose input column the live
  // standardization names; an authored override records the two together.
  const setFieldSteps = (output: string, steps: Array<StandardizationStep>) => {
    const input = editorState?.standardization.find(
      (transformation) => transformation.output === output,
    )?.input;
    if (input === undefined) return;
    dispatch({ type: "field-steps-changed", output, input, steps });
  };
  const setFieldInput = (output: string, column: string) =>
    dispatch({ type: "field-input-changed", output, column });
  const setFieldCleaningSettings = (
    output: string,
    settings: CleaningSettings,
  ) => dispatch({ type: "field-cleaning-settings-changed", output, settings });
  const resetColumns = () => dispatch({ type: "columns-reset" });
  const launchExchange = () => {
    if (verdict === undefined || editorState === undefined) return;
    // Defense in depth behind the disabled launch button: an accepted SFTP
    // exchange must not start until the operator has authored a connection (with
    // the required host-key fingerprint).
    if (sftpConnectionMissing) return;
    // The same for a hosted SFTP accept, whose connection and relay are fixed
    // here for the run.
    let hostedRun: CommittedHostedSftp | undefined;
    if (hostedSftpValues !== undefined && decode.status === "ready") {
      const connection = acceptedHostedSftpConnection(
        hostedSftpValues,
        decode.invitation.terms,
      );
      if (
        hostedSftpHeld !== undefined ||
        connection === undefined ||
        (sftpRelay.kind !== "own" && sftpRelay.kind !== "invitation")
      )
        return;
      hostedRun = { connection, relayUrl: sftpRelay.url };
    }
    // The same, for a pair the run refuses: the review step disables its own
    // Continue, but browser history can restore a later step with the refused
    // value still set, and a launch under it aborts at the terms exchange.
    if (deduplicateRefusal !== undefined) return;
    // And for a control the operator moved after consenting: the run presents
    // the committed value, so it starts only while the terms step shows that
    // same value.
    if (deduplicateChangedAfterConsent) return;
    // And for a signed receipt turned off again under a partner who signs.
    if (signingNotTaken) return;
    // And for Allowed relays with no commit behind them, as an edit since the
    // review step's Continue leaves them: the field is on the review step,
    // which commits it again.
    // Likewise for a TURN key whose token an earlier run cleared.
    const turnTokenCleared =
      runNeedsTurnToken(committedAllowedRelays) &&
      turnProviderTokenProblem(turnKeyText.token) !== undefined;
    if (committedAllowedRelays === undefined || turnTokenCleared) {
      setTurnTokenClearedAtStart(turnTokenCleared);
      // An ended run's launch fixes the review step's fields, the token's too.
      if (turnTokenCleared) dispatch({ type: "launch-discarded" });
      dispatch({ type: "start-held-for-allowed-relays" });
      goToStep("review");
      return;
    }
    commitHostedSftp(hostedRun);
    dispatch({
      type: "exchange-launched",
      ...acceptorLaunchPayload(editorState),
    });
    goToStep("launched");
  };

  // The operator authored an in-console SFTP connection to the partner's server
  // (its credential-free projection): hold it so launch unblocks. The connection
  // material -- credential and host-key fingerprint -- lives in console memory,
  // until cleared, replaced, an SFTP invitation is opened, or the console
  // restarts; the browser holds only the locator. A freshly
  // authored server is a different shared folder, so any sweep
  // confirmation is re-asked.
  const authorSftpConnection = (connection: SftpConnectionProjection) =>
    dispatch({ type: "sftp-connection-authored", connection });

  // Clear the authored connection: forget it on the console and locally, so the
  // card returns to the authoring prompt and launch re-blocks.
  const clearSftpConnection = () => {
    dispatch({ type: "sftp-connection-cleared" });
    void deleteSftpConnection();
  };

  // The config-failure recovery: discard the launch (which aborts the run via the
  // hook's effect cleanup and resets it) and return to the confirm-columns step
  // with every column-step input intact, where the acceptor fixes its settings.
  const leaveRunFor = (returnStep: AcceptorStep) => {
    // A server-job accept the operator is leaving is abandoned by design:
    // cancel-if-running and DELETE, which frees the console's single slot for
    // the re-launch. A no-op on a browser accept.
    abandonRun();
    setTurnToken("");
    dispatch({ type: "launch-discarded" });
    goToStep(returnStep);
  };
  const backToColumns = () => leaveRunFor("columns");

  // Deposit a managed-exchange record for this exchange as the acceptor: this
  // party's perspective of the terms, its authored metadata and standardization,
  // and the secret the completed run rotated to, so the same partnership can run
  // again later. The connection composes from the INVITATION's endpoint, since
  // the acceptor's rendezvous is the inviter's signaling location, not this
  // browser's. expectedPartnerDeduplicate persists the token's declared
  // `deduplicate` so a managed re-run fails closed on a diverging partner (see
  // docs/spec/MANAGED_EXCHANGE_RECORD.md). Declining is simply not pressing
  // Manage.
  async function manageExchange(choices: ManageOfferChoices) {
    // A run in this browser rotated the secret, so the invitation is one this
    // browser decoded.
    if (
      decode.status !== "ready" ||
      decode.invitation.source !== "decoded" ||
      launched === undefined ||
      rotatedSecret === undefined
    )
      return;
    const { token: invitationToken, endpoint } = decode.invitation;
    // An SFTP exchange keeps the connection its run signed in over and the
    // relay it dialed; it uses no relay server and no own relay.
    let carried: DepositedConnection;
    if (endpoint.channel === "webrtc")
      carried = {
        connection: webrtcLocatorFromEndpoint(endpoint),
        allowedRelays: launched.allowedRelays,
        ...(launched.ownRelay !== undefined
          ? { ownRelay: launched.ownRelay }
          : {}),
        defaultRelayOn: launchedDefaultRelayOn(screenState, launched),
      };
    else if (
      endpoint.channel === "sftp" &&
      hostedSftpRun !== undefined &&
      signedInSftp !== undefined
    )
      carried = {
        connection: signedInSftp,
        sftpRelayUrl: hostedSftpRun.relayUrl,
        allowedRelays: undefined,
      };
    else return;
    await depositOffer(
      {
        runSettings: launched,
        typedToken: turnKeyText.token,
        invitation: invitationToken,
        metadata: launched.edits.metadata,
        compose: () => ({
          documentParts: {
            side: "acceptor",
            linkageTerms: deriveAcceptedLinkageTerms(
              invitationToken.linkageTerms,
              committedName,
              launched.deduplicate,
            ),
            metadata: launched.edits.metadata,
            standardization: launched.edits.standardization,
            expectedPartnerDeduplicate:
              invitationToken.linkageTerms.deduplicate,
            ...(committedCsvDelimiter !== undefined
              ? { csvDelimiter: committedCsvDelimiter }
              : {}),
          },
          ...carried,
        }),
        rotatedSecret,
        choices,
        receipt: outputs?.receipt,
      },
      dispatch,
    );
  }

  const cleaningResetKey =
    editorState?.standardization
      .map(
        (transformation) => `${transformation.output}=${transformation.input}`,
      )
      .join(",") ?? "";

  const reviewStepProps = (
    invitation: AcceptableInvitation,
  ): AcceptorReviewStepProps => ({
    invitation,
    headingRef: termsHeadingRef,
    ...(offered?.duplicateMatching !== false
      ? {
          acceptorDeduplicate: {
            value: acceptorDeduplicate,
            onChange: (deduplicate) =>
              dispatch({ type: "deduplicate-chosen", deduplicate }),
          },
        }
      : {}),
    pairRefusal,
    markedAllowedRelays:
      offered?.allowedRelays === false ? undefined : markedAllowedRelays,
    ...(!takenIntoSaved &&
    offered?.allowedRelays !== false &&
    acceptOffersAllowedRelays(
      invitation.endpoint,
      consoleBuild,
      allowedRelaysFieldText !== "" ||
        allowedRelaysEdited ||
        turnKeyText.keyId.trim() !== "",
      (invitationRelay) =>
        runListsRelay(invitationRelay, {
          readOwn: () => ownRelayRead(draftOwnRelay),
          switchedOn: () => draftSwitchedOn,
        }),
    )
      ? {
          allowedRelays: {
            value: allowedRelaysFieldText,
            error: allowedRelaysError,
            fixed: allowedRelaysFixed,
            onChange: (value) =>
              dispatch({ type: "allowed-relays-changed", value }),
            startReturned: !allowedRelaysChangedAtStart
              ? undefined
              : turnTokenClearedAtStart
                ? TURN_TOKEN_CLEARED_SINCE_CONTINUE
                : ALLOWED_RELAYS_CHANGED_SINCE_CONTINUE,
            startReturnedRef: allowedRelaysChangedRef,
          },
        }
      : {}),
    block: reviewBlock,
    blockRef: reviewBlockRef,
    onContinue: continueFromReview,
  });
  const consentStepProps = (
    invitation: AcceptableInvitation,
  ): AcceptorConsentStepProps => ({
    invitation,
    consented,
    onConsent: (chosen) =>
      dispatch({ type: "consent-chosen", consented: chosen }),
    name: acceptorName,
    nameError: fieldErrors.name ?? nameProblem,
    onName: (name) => dispatch({ type: "name-changed", name }),
    delimiterChoice,
    onDelimiterChoice: setDelimiterChoice,
    parsing,
    fileMissing: fieldErrors.file === true,
    parseAlert,
    sanitizedNotice,
    pairRefused: pairRefusal !== undefined,
    ready: consentGateReady,
    onAccept: () => void acceptAndContinue(),
  });
  const columnsStepProps: AcceptorColumnsStepProps | undefined =
    acquired !== undefined &&
    columnsState !== undefined &&
    editorState !== undefined &&
    verdict !== undefined &&
    linkageTerms !== undefined
      ? {
          linkageTerms,
          columns: acquired.columns,
          sanitizedColumnPositions,
          columnsState,
          editorState,
          verdict,
          deduplicatePairRefused: pairRefusal !== undefined,
          deduplicateChangedAfterConsent,
          onMetadataChange: changeMetadata,
          onRemap: remapColumn,
          onReset: resetColumns,
          onLaunch: launchExchange,
          onBack: () => goToStep("consent"),
        }
      : undefined;

  return (
    <WorkShell topBar={ready ? topBar : undefined} ledger={ledger}>
      <div ref={stepHeadingRef}>
        {/* The console's idle entry state (no token accepted yet -- the review
            step, before consent and file): a way back to an exchange still running
            from a prior visit. Renders nothing when there is none to recover. */}
        {consoleBuild && step === "review" && <RecoveredExchangePanel />}
        {/* No live role: the decode runs once on mount, so this sentence is
            initial page content that no later change reaches, and the settle
            moves focus to the terms, the block, or the error alert. */}
        {decode.status === "pending" && <p>Reading your invitation...</p>}
        {decode.status === "error" && (
          <>
            <h1>Accept an invitation</h1>
            <Alert
              role="alert"
              color="error"
              icon={<IconAlertCircle aria-hidden />}
              title="Cannot accept this invitation"
              ref={errorRef}
              tabIndex={-1}
              style={{ whiteSpace: "pre-line" }}
            >
              <DecodeRefusalBody refusal={decode.refusal} />
            </Alert>
          </>
        )}
        {decode.status === "ready" &&
          step === "review" &&
          (consoleBuild ? (
            <ConsoleAcceptorReviewStep
              {...reviewStepProps(decode.invitation)}
              keptFileReview={keptFileReview}
              keptFileSettings={keptFileSettings}
              keptFileKey={keptFileKey}
              onKeptFileKey={(fingerprint) => {
                setKeptFileKey(fingerprint);
                void reviewKeptFileAgain();
              }}
              onReviewAgain={() => void reviewKeptFileAgain()}
              signalingServer={acceptSignaling}
              rendezvous={rendezvous}
              partnerSigns={partnerSigns}
              signedReceiptsOn={signedReceiptsOn}
              heldKeys={heldKeys}
              receipts={receipts}
              signingFixed={launched !== undefined}
              onSignedReceipts={turnSignedReceipts}
            />
          ) : (
            <WebAcceptorReviewStep
              {...reviewStepProps(decode.invitation)}
              takenIntoSaved={takenIntoSaved}
              onTakenIntoSaved={() => setTakenIntoSaved(true)}
              savedExchangeOffered={savedExchangeOffered}
              onSavedExchangeOffered={setSavedExchangeOffered}
              connectionSettings={{
                values: acceptorConnection,
                errors: connectionRead.ok ? {} : connectionRead.errors,
                ownRelay: draftOwnRelay,
                switchedOn: draftSwitchedOn,
                fixed: allowedRelaysFixed,
                relaysReadable:
                  allowedRelaysFixed ||
                  (connectionRead.ok && allowedRelayLines.ok),
                onChange: (change) =>
                  dispatch({ type: "connection-settings-changed", change }),
                turnKey: { values: turnKeyText, onChange: changeTurnKey },
              }}
              partnerSigns={partnerSigns}
              signedReceiptsOn={signedReceiptsOn}
              heldKeys={heldKeys}
              browserSigning={browserSigning}
              signingFixed={launched !== undefined}
              onBrowserSigning={(choice) =>
                dispatch({ type: "browser-signing-chosen", choice })
              }
              onSignedReceipts={turnSignedReceipts}
            />
          ))}
        {decode.status === "ready" &&
          step === "consent" &&
          (consoleBuild ? (
            <ConsoleAcceptorConsentStep
              {...consentStepProps(decode.invitation)}
              committedFile={consoleSource?.name}
              onUseFile={commitConsoleAcceptFile}
              onFileVoided={() => dispatch({ type: "console-file-voided" })}
              delimiter={delimiterResolution}
              keptFileSettings={keptFileSettings}
              confirmSharedFolder={confirmSharedFolder}
              rendezvous={rendezvous}
              foldersMismatch={foldersMismatch}
            />
          ) : (
            <WebAcceptorConsentStep
              {...consentStepProps(decode.invitation)}
              file={file}
              onFile={(chosen) =>
                dispatch({ type: "file-selected", file: chosen })
              }
              onReject={handleReject}
              maxMb={maxMb}
              rejectionMessage={rejectionMessage}
              sampleOffered={sampleOffered}
              onChooseSample={chooseSample}
              delimiter={delimiterResolution}
            />
          ))}
        {decode.status === "ready" &&
          step === "columns" &&
          columnsSection === "columns" &&
          columnsStepProps !== undefined &&
          (consoleBuild ? (
            <ConsoleAcceptorColumnsStep
              {...columnsStepProps}
              invitation={decode.invitation}
              committedName={committedName}
              partnerSigns={partnerSigns}
              signingNotTaken={signingNotTaken}
              rendezvous={rendezvous}
              sftpLocator={acceptSftpLocator}
              sftpConnection={sftpConnection}
              sftpConnectionMissing={sftpConnectionMissing}
              onAuthorConnection={authorSftpConnection}
              onClearConnection={clearSftpConnection}
              splitPair={splitPairAccept}
              exchangeFiles={exchangeFiles}
              onExchangeFiles={(draft) =>
                dispatch({ type: "exchange-files-chosen", draft })
              }
              tuningCapabilities={tuningCapabilities}
              connectionTuning={connectionTuning}
              onConnectionTuning={(draft) =>
                dispatch({ type: "connection-tuning-chosen", draft })
              }
              runDiagnostics={runDiagnostics}
              onRunDiagnostics={(draft) =>
                dispatch({ type: "run-diagnostics-chosen", draft })
              }
              receipts={receipts}
              onReceipts={(draft) => {
                setHeldKeys((held) => heldKeysAfterReceipts(held, draft));
                dispatch({ type: "receipts-chosen", draft });
              }}
              keptFileKey={keptFileKey}
              makingSigningKey={makingSigningKey}
              onMakingSigningKey={setMakingSigningKey}
            />
          ) : (
            <WebAcceptorColumnsStep
              {...columnsStepProps}
              hostedSftp={
                hostedSftpEndpoint === undefined
                  ? undefined
                  : {
                      card: {
                        endpoint: hostedSftpEndpoint,
                        account: hostedSftpAccount,
                        password: sftpPassword,
                        relay: sftpRelay,
                        onAccountChange: (change) =>
                          setHostedSftpAccount((account) => ({
                            ...account,
                            ...change,
                          })),
                        onPasswordChange: setSftpPassword,
                        onRelayChange: setOwnSftpRelay,
                      },
                      held: hostedSftpHeld,
                    }
              }
              browserSigning={browserSigning}
              committedName={committedName}
              partnerSigns={partnerSigns}
              keysNamedOnReview={heldKeys.kind !== "none"}
              makingSigningKey={makingSigningKey}
              onMakingSigningKey={setMakingSigningKey}
              onBrowserSigning={(choice) =>
                dispatch({ type: "browser-signing-chosen", choice })
              }
            />
          ))}
        {decode.status === "ready" &&
          step === "columns" &&
          columnsSection === "cleaning" &&
          acquired !== undefined &&
          editorState !== undefined &&
          verdict !== undefined &&
          linkageTerms !== undefined && (
            <AcceptorCleaningStep
              declaredFields={linkageTerms.linkageFields}
              metadata={editorState.metadata}
              standardization={editorState.standardization}
              columnSamples={columnSamples}
              rates={rates}
              ratesPending={ratesPending}
              coverageUnavailable={ratesUnavailable}
              coverageRefusedColumns={coverageRefusedColumns}
              cleaningResetKey={cleaningResetKey}
              withholdFanOut={cleaningFanOutRefusedUnder(linkageTerms)}
              {...(consoleSource !== undefined
                ? { coveragePendingLabel: CONSOLE_COVERAGE_PENDING_LABEL }
                : {})}
              onFieldSteps={setFieldSteps}
              onFieldInput={setFieldInput}
              onFieldCleaningSettings={setFieldCleaningSettings}
              onReset={resetColumns}
              onBack={() => goToStep("columns")}
            />
          )}
        {decode.status === "ready" && step === "launched" && (
          <>
            <AcceptorExchangeSection
              invitation={decode.invitation}
              run={run}
              outputs={outputs}
              failure={failure}
              runRecord={runRecord}
              runWarnings={runWarnings}
              runNotices={runNotices}
              serverJob={acceptServerJob}
              peerTimeoutMs={launch?.options?.peerTimeoutMs}
              jobId={jobId}
              reattached={reattached}
              reattaching={reattaching}
              {...(hostedSftpRun !== undefined
                ? {
                    runSecret: {
                      kind: "sftp-password",
                      value: sftpPassword,
                      onChange: setSftpPassword,
                    },
                  }
                : {})}
              {...(runNeedsTurnToken(launched)
                ? {
                    runSecret: {
                      kind: "turn-token",
                      value: turnKeyText.token,
                      onChange: setTurnToken,
                    },
                  }
                : {})}
              onTryAgain={tryAgain}
              onTryAgainWithDefaultRelay={() => {
                if (
                  acceptorRetryAllowed(
                    launch?.invitation.terms.expires,
                    new Date(),
                  )
                )
                  dispatch({ type: "default-relay-turned-on-for-retry" });
              }}
              onFixColumns={backToColumns}
              onChangeConnectionSettings={() => leaveRunFor("review")}
              onPartnerCertificateAnswered={partnerCertificateAnswered}
              onAbandon={abandonRun}
              serverRefusalNotice={serverRefusalNotice}
            />
            {/* The manage offer is for a run in this tab, over the
                invitation's webrtc endpoint or over SFTP through a relay, and
                is skippable: leaving it untouched keeps the exchange one-off.
                It appears once the exchange completes and holds the secret it
                rotated to. A console run keeps that secret in the working
                folder instead. A sample run is excluded, as on the inviter's
                side. */}
            {(decode.invitation.endpoint.channel === "webrtc" ||
              (decode.invitation.endpoint.channel === "sftp" &&
                signedInSftp !== undefined)) &&
              !acceptServerJob &&
              !sampleInUse &&
              launched !== undefined &&
              outputs !== undefined &&
              rotatedSecret !== undefined &&
              failure === undefined && (
                <ManageExchangeOffer
                  status={manageOffer.status}
                  refusal={manageOffer.refusal}
                  sftp={decode.invitation.endpoint.channel === "sftp"}
                  turnToken={
                    manageOffer.turnToken ??
                    turnTokenSave(launched, turnKeyText.token)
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
      </div>
      {hostKeyDialog}
    </WorkShell>
  );
}

const PASTE_INVITATION_HREF = `/quick#${PASTE_INVITATION_FIELD_ID}`;

/**
 * The body of the alert a refused decode shows: one plain remedy for a link
 * that holds no invitation, arrived damaged, holds an invitation a newer
 * Alcove made, or cannot be read, with the decoder's own description behind a
 * disclosure; a readable invitation this page refuses keeps the message that
 * states its remedy.
 */
function DecodeRefusalBody({ refusal }: { refusal: InvitationDecodeRefusal }) {
  switch (refusal.kind) {
    case "noToken":
      return (
        <>
          No invitation was found in this link.{" "}
          <Anchor href={PASTE_INVITATION_HREF} inherit>
            Paste the invitation on the start page
          </Anchor>{" "}
          instead.
        </>
      );
    case "damaged":
      return (
        <>
          This link looks incomplete or changed in transit. Copy the whole link
          from your partner&apos;s message again and{" "}
          <Anchor href={PASTE_INVITATION_HREF} inherit>
            paste it on the start page
          </Anchor>
          , or ask your partner to send it again.
          <DecodeRefusalDetail detail={refusal.detail} />
        </>
      );
    case "newer":
      return (
        <>
          {NEWER_INVITATION_BODY}
          <DecodeRefusalDetail detail={refusal.detail} />
        </>
      );
    case "unreadable":
      return (
        <>
          This invitation could not be read. Ask your partner to send a new one.
          <DecodeRefusalDetail detail={refusal.detail} />
        </>
      );
    case "refused":
    case "console":
      return <>{refusal.message}</>;
  }
}

function DecodeRefusalDetail({ detail }: { detail: string }) {
  return (
    <details className={styles.small}>
      <summary>Technical detail</summary>
      {detail}
    </details>
  );
}
