import { useEffect, useReducer, useRef, useState } from "react";

import { useNavigate } from "@tanstack/react-router";

import {
  MAKING_SIGNING_KEY,
  PARTNER_SIGNS_RECEIPT_OFF_PROBLEM,
} from "@psi/browserSigning";
import {
  acceptFoldersMismatch,
  acceptUnsupported,
} from "@exchange/acceptorModel";
import {
  acceptorOfferedControls,
  keptConfigurationOf,
} from "@exchange/keptConfigurationReviewModel";
import { emptyColumnPositions, unnameableColumnsAlert } from "@psi/columnNames";
import {
  exchangeFilesOptions,
  withRequiredRetain,
} from "@exchange/exchangeFilesModel";
import {
  forgetAcceptedInvitation,
  useAcceptedInvitation,
} from "@exchange/acceptedInvitation";
import {
  heldKeysAfterReceipts,
  readHeldSigningKeys,
} from "@exchange/heldSigningKeys";
import {
  receiptsHold,
  receiptsIntentFields,
  receiptsProblems,
  receiptsWithField,
  receiptsWithResolvedIdentity,
  signingIdentityDivergence,
} from "@psi/receiptsModel";
import {
  useAcceptorDraft,
  useAcceptorLaunch,
} from "@exchange/useAcceptorDraft";
import { AcceptorScreen } from "@exchange/AcceptorScreen";
import { acceptOffersAllowedRelays } from "@exchange/acceptorScreenModel";
import { deleteSftpConnection } from "@psi/jobClient/sftpAuthoringClient";
import { fetchJobRendezvous } from "@psi/jobClient/workInputClient";
import { fetchMountedConfiguration } from "@psi/jobClient/mountedConfigClient";
import { fetchSignalingServer } from "@psi/jobClient/signalingServerClient";
import { heldInvitationFragment } from "@exchange/invitationFile";
import { offersSignedReceipts } from "@exchange/partnerSignsOfferModel";
import { runDiagnosticsIntentFields } from "@psi/runDiagnosticsModel";
import { useInvitationRead } from "@exchange/useInvitationRead";
import { useRequestGeneration } from "@utils/requestGeneration";

import { RecoveredExchangePanel } from "./RecoveredExchangePanel";
import { consoleAcceptPageReview } from "./consoleAcceptReview";
import { useWorkingFolderSettings } from "./useWorkingFolderSettings";

import {
  CONFIGURATION_BUSY_HOLD,
  fileNotOpenedLine,
} from "./mountedConfiguration";
import {
  CONSOLE_ACCEPTOR_SCREEN_INITIAL,
  consoleAcceptorScreenReducer,
} from "./consoleAcceptorScreenModel";
import {
  FILEDROP_CONNECTION_TUNING,
  SFTP_CONNECTION_TUNING,
  WEBRTC_CONNECTION_TUNING,
  withConnectionTuning,
} from "./connectionTuningModel";
import { ConsoleAcceptorColumnsStep } from "./ConsoleAcceptorColumnsStep";
import { ConsoleAcceptorConsentStep } from "./ConsoleAcceptorConsentStep";
import { ConsoleAcceptorExchangeSection } from "./ConsoleAcceptorExchangeSection";
import { ConsoleAcceptorReviewStep } from "./ConsoleAcceptorReviewStep";
import { acceptedSignalingServer } from "./signalingServerModel";
import { acceptorSftpLocator } from "./sftpConnectionForm";
import { allowedRelaysCoveredKinds } from "./acceptRelayModel";
import { handOverEditedRun } from "./editedRunHandover";
import { profiledCsv } from "./consoleAcquiredCsv";
import { useConsoleAcceptorExchange } from "./useConsoleAcceptorExchange";
import { usesSeparateFolders } from "./sftpConnectionChoice";

import type { BackToEditing } from "./useOpenedConfiguration";
import type { HeldSigningKeys } from "@exchange/heldSigningKeys";
import type { KeptFileReviewState } from "@exchange/keptConfigurationReviewModel";
import type { ProfiledJobInput } from "@psi/jobClient/workInputClient";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";
import type { SftpEndpointLocator } from "./sftpConnectionForm";

/**
 * The console's accept screen for the invitation the address names
 * ({@link useAcceptedInvitation}). Each invitation gets its own instance, keyed
 * by that fragment, so a second invitation opened in the same tab starts over on
 * its own terms and drops everything chosen under the first, a launched run
 * included.
 */
export function ConsoleAcceptorScreen() {
  const encoded = useAcceptedInvitation();
  return <ConsoleInvitationScreen key={encoded ?? ""} encoded={encoded} />;
}

/**
 * {@link AcceptorScreen} as the console runs it: its CLI reviews the invitation,
 * the file is one in the working folder, and the console conducts the exchange
 * with the settings chosen here.
 */
function ConsoleInvitationScreen({ encoded }: { encoded: string | undefined }) {
  const [state, dispatch] = useReducer(
    consoleAcceptorScreenReducer,
    CONSOLE_ACCEPTOR_SCREEN_INITIAL,
  );
  const {
    committedName,
    connectionTuning,
    consoleSource,
    fileUnread,
    decode,
    exchangeFiles,
    heldSignalingServer,
    launched,
    receipts,
    rendezvous,
    runDiagnostics,
    sftpInfo,
    step,
  } = state;
  const draft = useAcceptorDraft(state, dispatch);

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

  // The console decodes nothing: the page shows its CLI's review, the start
  // page's or one of the token, or the refusal.
  useInvitationRead(
    encoded,
    async (fragment) => {
      const reviewed = await consoleAcceptPageReview(fragment);
      if (reviewed.kind === "refused")
        return () => {
          // One the console did not check stays for a reload to ask again.
          if (reviewed.incomplete !== true) forgetAcceptedInvitation();
          dispatch({ type: "decode-refused", refusal: reviewed.refusal });
        };
      const { invitation } = reviewed;
      // Learn the rendezvous state before revealing the terms so the review step
      // decides a filedrop accept's runnability with the mount known, rather
      // than flashing "unavailable" while a fetch settles.
      const mounted = await fetchJobRendezvous();
      // Likewise the coordination server the console holds, which decides the
      // address a WebRTC accept shows and dials.
      const held =
        invitation.endpoint.channel === "webrtc"
          ? await fetchSignalingServer()
          : null;
      // The CLI's review answers for a kept alcove.yaml, which may name a key of
      // its own.
      const keys: HeldSigningKeys =
        offersSignedReceipts(invitation) &&
        keptConfigurationOf(invitation) === undefined
          ? await readHeldSigningKeys(true)
          : { kind: "none" };
      return () => {
        setHeldKeys(keys);
        dispatch({
          type: "invitation-decoded",
          invitation,
          rendezvous: mounted,
          heldSignalingServer: held,
        });
      };
    },
    (refusal) => dispatch({ type: "decode-refused", refusal }),
  );

  const invitation = decode.status === "ready" ? decode.invitation : undefined;
  const endpoint = invitation?.endpoint;
  const channel = endpoint?.channel;
  // An accept whose endpoint this console cannot run ({@link acceptUnsupported}):
  // a WebRTC accept needs a coordination server address the console can hold,
  // and a file-drop accept a mounted shared folder. Shown at the review step
  // BEFORE consent or intake, so the operator meets a block naming where it CAN
  // run rather than a doomed run.
  const unsupported =
    endpoint !== undefined
      ? acceptUnsupported(endpoint, rendezvous ?? { configured: false })
      : undefined;
  // A file-drop accept whose mounted folders are not the kind the invitation
  // names: warned of beside the folders it runs on, not refused.
  const foldersMismatch =
    invitation !== undefined
      ? acceptFoldersMismatch(
          invitation.endpoint,
          rendezvous ?? { configured: false },
          invitation.terms.inviterRetainsFiles === true,
        )
      : undefined;

  // The coordination server a WebRTC accept dials, shown read-only at the review
  // step and set on the console when the run starts.
  const acceptSignaling =
    endpoint?.channel === "webrtc"
      ? acceptedSignalingServer(endpoint, heldSignalingServer)
      : undefined;

  // The accepted SFTP endpoint (stable across renders once decode is ready), or
  // undefined for every other accept. The partner-supplied locator narrows to ONLY
  // the credential-free host, port, and directories, so nothing but the locator
  // reaches the connection surface.
  const acceptSftpEndpoint =
    endpoint?.channel === "sftp" ? endpoint : undefined;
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

  // Over an alcove.yaml kept in the working folder, the CLI's review states what
  // accepting changes in it, and that file's settings govern the run.
  const keptConfiguration =
    invitation !== undefined ? keptConfigurationOf(invitation) : undefined;
  // The kept file's identity and deduplicate, read on entering the review and
  // consent steps and on a return to the tab.
  const keptFileSettings = useWorkingFolderSettings(
    keptConfiguration !== undefined &&
      (step === "review" || step === "consent"),
    step,
  );
  // Whether the review step offers signed receipts, and whether that offer is
  // standing without a yes, which holds Continue there and Start after it, so
  // an exchange the partner refuses never uses the invitation up.
  const partnerSigns =
    invitation !== undefined && offersSignedReceipts(invitation);
  const signedReceiptsOn =
    keptConfiguration === undefined && receipts.mode === "certificate";
  const signingNotTaken = partnerSigns && !signedReceiptsOn;
  // What of the receipts settings holds Start, where the page offers them.
  const receiptsOffered =
    invitation !== undefined && acceptorOfferedControls(invitation).receipts;
  const receiptsHeldOn = receiptsOffered
    ? receiptsHold(receipts, committedName, makingSigningKey)
    : undefined;
  const signingProblem = !receiptsOffered
    ? undefined
    : signingNotTaken
      ? PARTNER_SIGNS_RECEIPT_OFF_PROBLEM
      : receiptsHeldOn === "making-key"
        ? MAKING_SIGNING_KEY
        : signingIdentityDivergence(receipts, committedName);
  // A file picked in the receipts settings signs whether or not a key is at the
  // default place.
  const keyFilePicked = receipts.identityLocation !== undefined;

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
    dispatch({
      type: "receipts-chosen",
      draft: receiptsWithField(receipts, "mode", on ? "certificate" : "none"),
    });
  }

  // Commit the Allowed relays. Where the step named the console's signing key,
  // that key signs; a key file picked on the last step stays the one that signs.
  function commitReview() {
    dispatch({ type: "review-continued" });
    if (signingNotTaken && keyFilePicked) turnSignedReceipts(true);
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
  }

  // Commit a mounted file the console picker read to the consent step. A blank
  // header cell is refused early with the shared unnameable alert, and the file
  // held before goes too -- @alcove/linkage-terms's inferMetadata would otherwise
  // throw when the columns-step editor seeds and unmount the console. The commit
  // seeds that editor from the profile's column NAMES rather than from file
  // content. `acquired` stays unset until the consent gate
  // passes, so the columns step is still gated on "Accept and continue".
  function commitConsoleAcceptFile(profile: ProfiledJobInput) {
    const emptyPositions = emptyColumnPositions(profile.columns);
    if (emptyPositions.length > 0) {
      dispatch({ type: "console-file-voided", failed: true });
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

  // The profile was committed and the columns seeded via the picker, so there is
  // no browser parse behind the consent gate: build the acquired shape from the
  // profile (rows withheld) and advance.
  function acceptCommittedFile(name: string) {
    if (consoleSource === undefined) return;
    dispatch({
      type: "console-accept-committed",
      name,
      csvDelimiter: draft.csvDelimiter,
      acquired: profiledCsv(consoleSource),
    });
    draft.goToStep("columns");
  }

  // The SFTP session mode applies only where a session exists, so the tuning card
  // withholds it on a shared-directory accept, and a WebRTC accept, which checks
  // no folder and handles no exchange files, offers neither the check interval
  // nor the file-handling settings.
  const tuningCapabilities =
    channel === "sftp"
      ? SFTP_CONNECTION_TUNING
      : channel === "webrtc"
        ? WEBRTC_CONNECTION_TUNING
        : FILEDROP_CONNECTION_TUNING;
  const fileSyncAccept = channel !== "webrtc";
  // The console passes a split pair to `alcove accept` with `--retain-files`
  // (acceptConnectionArgv), so retain mode is on whatever the file-handling
  // card holds. The accept's own channel decides which pair: a filedrop accept
  // runs over the console's mounts, an SFTP accept over its saved connection.
  const splitPairAccept =
    channel === "filedrop"
      ? rendezvous?.split === true
      : channel === "sftp" && usesSeparateFolders(sftpConnection);
  const runExchangeFiles = withRequiredRetain(exchangeFiles, splitPairAccept);
  const launch = useAcceptorLaunch(state, () => {
    if (consoleSource === undefined) return undefined;
    // The file-handling and connection-tuning choices as they stood at launch,
    // fixed into the launch alongside the edits so a later edit to either card
    // cannot retune a run already going.
    const options = withConnectionTuning(
      fileSyncAccept ? exchangeFilesOptions(runExchangeFiles) : undefined,
      connectionTuning,
      tuningCapabilities,
    );
    return {
      // The console's mounted-file reference: no content transits the browser.
      inputSource: { kind: "workFile", name: consoleSource.name },
      defaultRelayOn: false,
      ...(options !== undefined ? { options } : {}),
      runDiagnostics: runDiagnosticsIntentFields(
        fileSyncAccept
          ? runDiagnostics
          : { ...runDiagnostics, sweepExchangeFiles: false },
      ),
      receipts: receiptsIntentFields(receipts),
      ...(acceptSignaling !== undefined
        ? { signalingServer: acceptSignaling }
        : {}),
    };
  });
  const exchange = useConsoleAcceptorExchange(launch);

  // From a stopped run whose way on is the file. Only the create screen edits
  // and runs a file as it is, so once the file opened the run is left for that
  // screen, with what was read and the input file. The run stays where the
  // file did not open, or where this screen shows another run or step by then.
  const navigate = useNavigate();
  const stoppedRun = step === "launched" ? exchange.failure : undefined;
  const stoppedRunNow = useRef(stoppedRun);
  useEffect(() => {
    stoppedRunNow.current = stoppedRun;
    return () => {
      stoppedRunNow.current = undefined;
    };
  });
  const [readingFile, setReadingFile] = useState(false);
  const backToEditing: BackToEditing = async (label) => {
    if (stoppedRun === undefined || consoleSource === undefined) return;
    setReadingFile(true);
    const answer = await fetchMountedConfiguration();
    setReadingFile(false);
    if (stoppedRunNow.current !== stoppedRun) return;
    if (answer.kind !== "opened") return fileNotOpenedLine(answer, label);
    handOverEditedRun({
      answer,
      file: consoleSource,
      delimiter: draft.delimiterChoice,
    });
    exchange.abandonRun();
    void navigate({ to: "/exchange" });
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

  return (
    <AcceptorScreen
      encoded={encoded}
      state={state}
      dispatch={dispatch}
      draft={draft}
      exchange={exchange}
      launch={launch}
      serverJob
      // Over a kept alcove.yaml that file's own marks govern the run.
      offersBlankColumns={keptConfiguration === undefined}
      watchesOtherRun={exchange.reattached !== undefined}
      // A way back to an exchange still running from a prior visit. Renders
      // nothing when there is none to recover.
      reviewNotice={<RecoveredExchangePanel />}
      reviewStep={(shared) => (
        <ConsoleAcceptorReviewStep
          {...shared}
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
          keyFilePicked={keyFilePicked}
          signingFixed={launched !== undefined}
          onSignedReceipts={turnSignedReceipts}
        />
      )}
      unsupported={unsupported}
      relaysOffered={
        endpoint !== undefined &&
        acceptOffersAllowedRelays(
          endpoint,
          draft.allowedRelays.kept,
          (relay) => allowedRelaysCoveredKinds(relay).length > 0,
        )
      }
      onReviewContinued={commitReview}
      consentStep={(shared) => (
        <ConsoleAcceptorConsentStep
          {...shared}
          committedFile={consoleSource}
          onUseFile={commitConsoleAcceptFile}
          onFileVoided={(failed) =>
            dispatch({ type: "console-file-voided", failed })
          }
          fileUnread={fileUnread}
          delimiter={draft.delimiterResolution}
          onDelimiterChoice={draft.setDelimiterChoice}
          keptFileSettings={keptFileSettings}
          // Past the unsupported gate, so a doomed accept does not show it.
          confirmSharedFolder={
            channel === "filedrop" && unsupported === undefined
          }
          rendezvous={rendezvous}
          foldersMismatch={foldersMismatch}
        />
      )}
      file={{ chosen: consoleSource !== undefined, consoleSource }}
      onAccepted={({ name }) => acceptCommittedFile(name)}
      columnsStep={(shared, accepted) => (
        <ConsoleAcceptorColumnsStep
          {...shared}
          invitation={accepted}
          committedName={committedName}
          partnerSigns={partnerSigns}
          rendezvous={rendezvous}
          sftpLocator={acceptSftpLocator}
          sftpConnection={sftpConnection}
          sftpConnectionMissing={sftpConnectionMissing}
          onAuthorConnection={authorSftpConnection}
          onClearConnection={clearSftpConnection}
          splitPair={splitPairAccept}
          exchangeFiles={exchangeFiles}
          onExchangeFiles={(chosen) =>
            dispatch({ type: "exchange-files-chosen", draft: chosen })
          }
          tuningCapabilities={tuningCapabilities}
          connectionTuning={connectionTuning}
          onConnectionTuning={(chosen) =>
            dispatch({ type: "connection-tuning-chosen", draft: chosen })
          }
          runDiagnostics={runDiagnostics}
          onRunDiagnostics={(chosen) =>
            dispatch({ type: "run-diagnostics-chosen", draft: chosen })
          }
          receipts={receipts}
          onReceipts={(chosen) => {
            setHeldKeys((held) => heldKeysAfterReceipts(held, chosen));
            dispatch({ type: "receipts-chosen", draft: chosen });
          }}
          keptFileKey={keptFileKey}
          receiptsProblems={
            receiptsHeldOn === "settings"
              ? receiptsProblems(receipts, committedName)
              : []
          }
          signingProblem={signingProblem}
          onMakingSigningKey={setMakingSigningKey}
        />
      )}
      signingHeld={
        signingNotTaken ||
        receiptsHeldOn !== undefined ||
        signingProblem !== undefined
      }
      // An accepted SFTP exchange must not start until the operator has authored
      // a connection (with the required host-key fingerprint).
      prepareStart={() =>
        sftpConnectionMissing
          ? undefined
          : (payload) => dispatch({ type: "exchange-launched", ...payload })
      }
      runStep={(shared) => (
        <ConsoleAcceptorExchangeSection
          {...shared}
          jobId={exchange.jobId}
          reattached={exchange.reattached}
          reattaching={exchange.reattaching}
          peerTimeoutMs={launch?.options?.peerTimeoutMs}
          backToEditing={backToEditing}
          readHeldReason={readingFile ? CONFIGURATION_BUSY_HOLD : undefined}
          onPartnerCertificateAnswered={exchange.partnerCertificateAnswered}
        />
      )}
    />
  );
}
