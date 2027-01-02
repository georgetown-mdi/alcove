import { useMemo, useReducer, useRef, useState } from "react";

import { MAX_CSV_FILE_BYTES } from "@alcove/csv/file";
import { getLogger } from "@alcove/untrusted-text/logger";

import {
  INITIAL_CSV_DELIMITER_CHOICE,
  resolveCsvDelimiter,
} from "@components/csvDelimiterChoice";
import {
  runNeedsTurnToken,
  turnProviderTokenProblem,
} from "@psi/transport/providerTurn";
import { NO_TURN_KEY_TEXT } from "@recurring/managedConnectionSettingsModel";
import { browserSigningProblem } from "@psi/browserSigning";
import { deploymentProfile } from "@utils/clientConfig";
import { fileRejectionMessage } from "@components/csvIntake";
import { ownRelayRead } from "@psi/transport/ownRelaySetting";
import { prepareAcceptedInvitation } from "@psi/acceptInvitation";
import { runListsRelay } from "@psi/transport/runRelayPlan";
import { unnameableColumnsAlert } from "@psi/columnNames";

import {
  acceptedHostedSftpConnection,
  hostedSftpStartHeld,
} from "@exchange/hostedSftpConnection";
import {
  useAcceptorDraft,
  useAcceptorLaunch,
} from "@exchange/useAcceptorDraft";
import { AcceptorScreen } from "@exchange/AcceptorScreen";
import { acceptOffersAllowedRelays } from "@exchange/acceptorScreenModel";
import { acceptorRetryAllowed } from "@exchange/useAcceptorExchange";
import { offersSignedReceipts } from "@exchange/partnerSignsOfferModel";
import { readHeldSigningKeys } from "@exchange/heldSigningKeys";
import { samplePartnerFile } from "@exchange/sampleData";
import { useAcceptedInvitation } from "@exchange/acceptedInvitation";
import { useBeforeUnloadPrompt } from "@exchange/useUnloadGuard";
import { useHostedSftpRun } from "@exchange/hostedSftpRun";
import { useInvitationRead } from "@exchange/useInvitationRead";

import {
  WEB_ACCEPTOR_SCREEN_INITIAL,
  acceptorConnectionRead,
  acceptorSampleInUse,
  launchedDefaultRelayOn,
  webAcceptorScreenReducer,
} from "./webAcceptorScreenModel";
import { AcceptorSaveOffer } from "./AcceptorSaveOffer";
import { TURN_TOKEN_CLEARED_SINCE_CONTINUE } from "./TurnProviderFields";
import { WebAcceptorColumnsStep } from "./WebAcceptorColumnsStep";
import { WebAcceptorConsentStep } from "./WebAcceptorConsentStep";
import { WebAcceptorExchangeSection } from "./WebAcceptorExchangeSection";
import { WebAcceptorReviewStep } from "./WebAcceptorReviewStep";
import { acceptorHostedSftpValues } from "./AcceptorHostedSftpCard";
import { createdFromSampleInThisBrowser } from "./sampleInvitationRecord";
import { useSupersedingCsvRead } from "./useSupersedingCsvRead";
import { useWebAcceptorExchange } from "./useWebAcceptorExchange";

import type { AcceptorHostedSftpEntries } from "./AcceptorHostedSftpCard";
import type { AcceptorLaunchPayload } from "@exchange/AcceptorScreen";
import type { BrowserSigningChoice } from "@psi/browserSigning";
import type { CommittedHostedSftp } from "@exchange/hostedSftpRun";
import type { CsvDelimiterChoice } from "@components/csvDelimiterChoice";
import type { FileRejection } from "@mantine/dropzone";
import type { HeldSigningKeys } from "@exchange/heldSigningKeys";
import type { TurnProviderText } from "@recurring/managedConnectionSettingsModel";

const log = getLogger("AcceptorScreen");

const MAX_FILE_MB = MAX_CSV_FILE_BYTES / 1024 ** 2;

/** What the person had chosen when the consent gate passed. */
interface AcceptedValues {
  name: string;
  deduplicate: boolean;
}

/**
 * The web app's accept screen for the invitation the address carries
 * ({@link useAcceptedInvitation}). Each invitation gets its own instance, keyed
 * by its encoded token, so a second invitation pasted into the same tab starts
 * over on its own terms and drops everything chosen under the first, a launched
 * run included.
 */
export function WebAcceptorScreen() {
  const encoded = useAcceptedInvitation();
  return <WebInvitationScreen key={encoded ?? ""} encoded={encoded} />;
}

/**
 * {@link AcceptorScreen} as the web app runs it: the token is decoded, the file
 * read and the exchange run in this browser, over WebRTC or over SFTP through a
 * relay, and a finished one can be saved as recurring.
 */
function WebInvitationScreen({ encoded }: { encoded: string | undefined }) {
  const [state, dispatch] = useReducer(
    webAcceptorScreenReducer,
    WEB_ACCEPTOR_SCREEN_INITIAL,
  );
  const {
    acceptedFile,
    acceptorConnection,
    acquired,
    browserSigning,
    committedAllowedRelays,
    committedName,
    decode,
    file,
    launched,
    parsing,
    relayTurnedOnForRetry,
    step,
  } = state;
  const sampleInUse = acceptorSampleInUse(state);
  const draft = useAcceptorDraft(state, dispatch);
  const { allowedRelays, csvDelimiter, goToStep } = draft;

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
  const [changingConnection, setChangingConnection] = useState(false);
  // The review step's Connection settings, read as its Allowed relays are and
  // fixed with them once a launch exists.
  const connectionRead = acceptorConnectionRead(
    acceptorConnection,
    turnKeyText,
    allowedRelays.typed,
  );
  const draftOwnRelay =
    launched !== undefined
      ? launched.ownRelay
      : connectionRead.ok
        ? connectionRead.ownRelay
        : undefined;
  const draftSwitchedOn =
    launched !== undefined
      ? launchedDefaultRelayOn(state, launched)
      : acceptorConnection.defaultRelayOn;

  // The token is decoded in prepareAcceptedInvitation, and it arrives ONLY in
  // the fragment, which never reaches the server.
  useInvitationRead(
    encoded,
    async (token) => {
      const invitation = await prepareAcceptedInvitation(token, {
        profile: deploymentProfile(),
      });
      // The token does not state whether its inviter used the sample, so
      // only this browser's own record of its sample invitations can.
      const sampleOffered = await createdFromSampleInThisBrowser(token);
      const keys: HeldSigningKeys = offersSignedReceipts(invitation)
        ? await readHeldSigningKeys(false)
        : { kind: "none" };
      return () => {
        setHeldKeys(keys);
        dispatch({
          type: "invitation-decoded",
          invitation,
          sampleOffered,
        });
      };
    },
    (refusal) => dispatch({ type: "decode-refused", refusal }),
  );

  // A hosted SFTP accept runs in this browser through an SFTP relay: the one
  // entered on the columns step beside the account, otherwise the invitation's.
  // A relay leads to one server, so an entered one is held here for this
  // invitation alone and never stored.
  const hostedSftpEndpoint =
    decode.status === "ready" && decode.invitation.endpoint.channel === "sftp"
      ? decode.invitation.endpoint
      : undefined;
  const [hostedSftpAccount, setHostedSftpAccount] =
    useState<AcceptorHostedSftpEntries>({
      username: "",
      hostKeyFingerprint: "",
      relayUrl: undefined,
    });
  const hostedSftp = useHostedSftpRun();
  const sftpRelayUrl =
    hostedSftpAccount.relayUrl ?? hostedSftpEndpoint?.relayUrl;
  const hostedSftpValues =
    hostedSftpEndpoint === undefined
      ? undefined
      : acceptorHostedSftpValues(hostedSftpEndpoint, hostedSftpAccount);
  const hostedSftpHeld =
    hostedSftpValues === undefined
      ? undefined
      : hostedSftpStartHeld(
          hostedSftpValues,
          hostedSftp.signIn,
          sftpRelayUrl !== undefined,
        );

  // Whether the review step offers signed receipts, and whether that offer is
  // standing without a yes, which holds Continue there and Start after it, so
  // an exchange the partner refuses never uses the invitation up.
  const partnerSigns =
    decode.status === "ready" && offersSignedReceipts(decode.invitation);
  const signedReceiptsOn = browserSigning.kind === "on";
  const signingNotTaken = partnerSigns && !signedReceiptsOn;
  const signingProblem = browserSigningProblem(
    browserSigning,
    committedName,
    makingSigningKey,
    partnerSigns,
  );
  const chooseSigning = (choice: BrowserSigningChoice) =>
    dispatch({ type: "browser-signing-chosen", choice });

  // Commit the Connection settings with the Allowed relays. Where the step
  // named a signing key this browser has, that key signs; among several, the
  // last step asks which.
  function commitReview() {
    const turnProvider = draftOwnRelay?.provider;
    dispatch({
      type: "review-continued",
      ...(turnProvider !== undefined && { turnProvider }),
    });
    setTurnTokenClearedAtStart(false);
    if (signingNotTaken && heldKeys.kind === "browser")
      chooseSigning({
        kind: "on",
        identity:
          heldKeys.identities.length === 1 ? heldKeys.identities[0] : undefined,
      });
  }

  const csvRead = useSupersedingCsvRead();

  function handleReject(rejections: Array<FileRejection>) {
    dispatch({
      type: "file-rejected",
      message: fileRejectionMessage(rejections, {
        maxMb: MAX_FILE_MB,
        noun: "csv",
        dataFile: true,
        log,
      }),
    });
  }

  // Choose the sample partner file through the same intake a dropped file
  // uses, read by commas as the sample is written.
  function chooseSample() {
    draft.setDelimiterChoice(INITIAL_CSV_DELIMITER_CHOICE);
    dispatch({
      type: "file-selected",
      file: samplePartnerFile(),
      sample: true,
    });
  }

  // What passed the consent gate for the read under way.
  const acceptedValues = useRef<AcceptedValues>(undefined);

  // A read under way goes on by the new delimiter. A refused choice ends it,
  // and the person accepts again: read as they type, the file would open the
  // next step at the first letter of "tab".
  function changeDelimiter(choice: CsvDelimiterChoice) {
    draft.setDelimiterChoice(choice);
    if (!parsing) return;
    const resolution = resolveCsvDelimiter(choice);
    if (resolution.ok && acceptedValues.current !== undefined) {
      void readAcceptedFile(acceptedValues.current, resolution.delimiter);
      return;
    }
    csvRead.discard();
    dispatch({ type: "parse-finished" });
  }

  // Read the file the consent gate admitted, in this browser, and store the
  // rows for the columns step and the run.
  async function readAcceptedFile(
    passed: AcceptedValues,
    delimiter: string | undefined,
  ) {
    if (file === undefined) return;
    acceptedValues.current = passed;
    dispatch({ type: "parse-started" });
    const outcome = await csvRead.read(file, delimiter, (read) => {
      // Store the parsed CSV (not discard it) and seed the columns-step editor from
      // its columns; the verdict and launch payload derive from this state. Commit
      // the gate-checked name and this party's own deduplicate value here, so the
      // run records and presents what passed the gate even if either control is
      // later edited.
      dispatch({
        type: "file-accepted",
        ...passed,
        csvDelimiter: delimiter,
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
          message: outcome.message,
        },
      });
    dispatch({ type: "parse-finished" });
  }

  const firstLaunch = useAcceptorLaunch(state, () =>
    launched === undefined || acceptedFile === undefined
      ? undefined
      : {
          defaultRelayOn: launched.defaultRelayOn,
          ...(launched.ownRelay !== undefined
            ? { ownRelay: launched.ownRelay }
            : {}),
          ...(launched.signer !== undefined ? { signer: launched.signer } : {}),
        },
  );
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

  const exchange = useWebAcceptorExchange({
    launch,
    turnToken: {
      token: turnKeyText.token,
      dropToken: () => setTurnToken(""),
      saveOffered:
        step === "launched" && !sampleInUse && runNeedsTurnToken(launched),
    },
    hostedSftp: hostedSftp.run && {
      ...hostedSftp.run,
      saveOffered:
        step === "launched" &&
        !sampleInUse &&
        state.manageOffer.status !== "deposited",
    },
  });

  // The live exchange itself, armed exactly where the screen's own guard
  // disarms and held until the run settles: this seat dials on launch, an
  // unload ends the session for BOTH parties, and the app-shell update notice
  // renders its Reload button above this route throughout the run. A sample run
  // stays out as the inviter's does: its partner is ordinarily this operator's
  // other tab.
  useBeforeUnloadPrompt(
    !sampleInUse &&
      launched !== undefined &&
      exchange.outputs === undefined &&
      exchange.failure === undefined,
  );

  // The connection and relay the SFTP card gives a run; undefined while the
  // card is not ready, and where the invitation is not over SFTP.
  function readHostedSftpCard(): CommittedHostedSftp | undefined {
    if (
      hostedSftpValues === undefined ||
      hostedSftpHeld !== undefined ||
      sftpRelayUrl === undefined ||
      decode.status !== "ready"
    )
      return undefined;
    const connection = acceptedHostedSftpConnection(
      hostedSftpValues,
      decode.invitation.terms,
    );
    return (
      connection && {
        connection,
        relayUrl: sftpRelayUrl,
        relayEntered: hostedSftpAccount.relayUrl !== undefined,
      }
    );
  }

  // A hosted SFTP accept's connection and relay are fixed here for the run, and
  // hold it where either is not ready.
  function prepareStart() {
    const hostedRun = readHostedSftpCard();
    if (hostedSftpEndpoint !== undefined && hostedRun === undefined)
      return undefined;
    return (payload: AcceptorLaunchPayload) => {
      hostedSftp.commit(hostedRun);
      dispatch({ type: "exchange-launched", ...payload });
    };
  }

  // The browser's Back leads from a run to the SFTP card, so a retry reads the
  // card again, and returns to it where it is not ready.
  function tryAgain(onFixColumns: () => void) {
    if (hostedSftpEndpoint !== undefined) {
      const hostedRun = readHostedSftpCard();
      if (hostedRun === undefined) {
        onFixColumns();
        return;
      }
      hostedSftp.commit(hostedRun);
    }
    exchange.tryAgain();
  }

  return (
    <AcceptorScreen
      encoded={encoded}
      state={state}
      dispatch={dispatch}
      draft={draft}
      exchange={exchange}
      launch={launch}
      serverJob={false}
      reviewStep={(shared) => (
        <WebAcceptorReviewStep
          {...shared}
          takenIntoSaved={takenIntoSaved}
          onTakenIntoSaved={() => setTakenIntoSaved(true)}
          savedExchangeOffered={savedExchangeOffered}
          onSavedExchangeOffered={setSavedExchangeOffered}
          connectionSettings={{
            values: acceptorConnection,
            errors: connectionRead.ok ? {} : connectionRead.errors,
            ownRelay: draftOwnRelay,
            switchedOn: draftSwitchedOn,
            fixed: allowedRelays.fixed,
            relaysReadable:
              allowedRelays.fixed ||
              (connectionRead.ok && allowedRelays.readable),
            startsOpen: changingConnection,
            onChange: (change) =>
              dispatch({ type: "connection-settings-changed", change }),
            turnKey: { values: turnKeyText, onChange: changeTurnKey },
          }}
          partnerSigns={partnerSigns}
          signedReceiptsOn={signedReceiptsOn}
          heldKeys={heldKeys}
          browserSigning={browserSigning}
          signingFixed={launched !== undefined}
          onBrowserSigning={chooseSigning}
          onSignedReceipts={(on) =>
            chooseSigning(
              on ? { kind: "on", identity: undefined } : { kind: "off" },
            )
          }
        />
      )}
      relaysOffered={
        !takenIntoSaved &&
        decode.status === "ready" &&
        acceptOffersAllowedRelays(
          decode.invitation.endpoint,
          allowedRelays.kept || turnKeyText.keyId.trim() !== "",
          (invitationRelay) =>
            runListsRelay(invitationRelay, {
              readOwn: () => ownRelayRead(draftOwnRelay),
              switchedOn: () => draftSwitchedOn,
            }),
        )
      }
      settingsReadable={allowedRelays.fixed || connectionRead.ok}
      startReturnedText={
        turnTokenClearedAtStart ? TURN_TOKEN_CLEARED_SINCE_CONTINUE : undefined
      }
      onReviewContinued={commitReview}
      consentStep={(shared) => (
        <WebAcceptorConsentStep
          {...shared}
          onDelimiterChoice={changeDelimiter}
          file={file}
          onFile={(chosen) => dispatch({ type: "file-selected", file: chosen })}
          onReject={handleReject}
          parsing={parsing}
          maxMb={MAX_FILE_MB}
          rejectionMessage={state.rejectionMessage}
          sampleOffered={state.sampleOffered}
          onChooseSample={chooseSample}
          delimiter={draft.delimiterResolution}
        />
      )}
      file={{
        chosen: file !== undefined,
        sample: sampleInUse
          ? acquired === undefined && !parsing
            ? { onClear: () => dispatch({ type: "sample-cleared" }) }
            : {}
          : undefined,
      }}
      onAccepted={(passed) => void readAcceptedFile(passed, csvDelimiter)}
      offersBlankColumns
      columnsStep={(shared) => (
        <WebAcceptorColumnsStep
          {...shared}
          hostedSftp={
            hostedSftpEndpoint === undefined
              ? undefined
              : {
                  card: {
                    endpoint: hostedSftpEndpoint,
                    account: hostedSftpAccount,
                    signIn: hostedSftp.signIn,
                    onAccountChange: (change) =>
                      setHostedSftpAccount((account) => ({
                        ...account,
                        ...change,
                      })),
                    onSignInChange: hostedSftp.setSignIn,
                  },
                  held: hostedSftpHeld,
                }
          }
          browserSigning={browserSigning}
          committedName={committedName}
          partnerSigns={partnerSigns}
          keysNamedOnReview={heldKeys.kind !== "none"}
          signingProblem={signingProblem}
          onMakingSigningKey={setMakingSigningKey}
          onBrowserSigning={chooseSigning}
        />
      )}
      signingHeld={signingProblem !== undefined}
      prepareStart={prepareStart}
      tokenCleared={
        runNeedsTurnToken(committedAllowedRelays) &&
        turnProviderTokenProblem(turnKeyText.token) !== undefined
      }
      onStartReturned={setTurnTokenClearedAtStart}
      onRunLeft={() => setTurnToken("")}
      runStep={(shared, onChangeConnectionSettings) => (
        <WebAcceptorExchangeSection
          {...shared}
          onTryAgain={() => tryAgain(shared.onFixColumns)}
          runRecord={exchange.runRecord}
          onChangeConnectionSettings={() => {
            setChangingConnection(true);
            onChangeConnectionSettings();
          }}
          runSecret={
            runNeedsTurnToken(launched)
              ? {
                  kind: "turn-token",
                  value: turnKeyText.token,
                  onChange: setTurnToken,
                }
              : hostedSftp.run !== undefined
                ? {
                    kind: "sftp-sign-in",
                    value: hostedSftp.signIn,
                    onChange: hostedSftp.setSignIn,
                    username: {
                      value: hostedSftpAccount.username,
                      onChange: (username) =>
                        setHostedSftpAccount((account) => ({
                          ...account,
                          username,
                        })),
                    },
                  }
                : undefined
          }
          onTryAgainWithDefaultRelay={() => {
            if (
              acceptorRetryAllowed(launch?.invitation.terms.expires, new Date())
            )
              dispatch({ type: "default-relay-turned-on-for-retry" });
          }}
          serverRefusalNotice={hostedSftp.serverRefusalNotice}
        />
      )}
      saveOffer={
        <AcceptorSaveOffer
          state={state}
          dispatch={dispatch}
          exchange={exchange}
          hostedSftp={hostedSftp}
          turnToken={turnKeyText.token}
        />
      }
      dialog={hostedSftp.hostKeyDialog}
    />
  );
}
