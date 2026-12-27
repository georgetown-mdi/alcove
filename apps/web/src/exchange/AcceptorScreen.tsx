import { useEffect, useRef } from "react";

import { Alert, Anchor } from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";

import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";

import { ALLOWED_RELAYS_CHANGED_SINCE_CONTINUE } from "@psi/transport/relayRestriction";
import { CONSOLE_COVERAGE_PENDING_LABEL } from "@components/FieldCoverage";
import { PASTE_INVITATION_FIELD_ID } from "@psi/invitation";
import { cleaningFanOutRefusedUnder } from "@psi/standardizationAuthoring";
import { ledgerOutcomeOf } from "@psi/ledger";
import { sanitizedColumnsAlert } from "@psi/columnNames";
import styles from "@styles/app.module.css";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";

import {
  ACCEPTOR_COLUMNS_LEDGER_FOOTER,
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
  acceptorSpine,
  acceptorTransportNote,
  invitingPartyName,
} from "./acceptorModel";
import { PRE_RUN_TRUST_FOOTER, settledTrustFooter } from "./trustFooter";
import {
  acceptorCleaningAttention,
  acceptorLaunchPayload,
} from "./acceptorColumnsModel";
import { depositOffer, webrtcLocatorFromEndpoint } from "./manageOfferModel";
import { AcceptorCleaningStep } from "./AcceptorCleaningStep";
import { AcceptorExchangeSection } from "./AcceptorExchangeSection";
import { Ledger } from "./Ledger";
import { ManageExchangeOffer } from "./ManageExchangeOffer";
import { NEWER_INVITATION_BODY } from "./invitationDecodeRefusal";
import { TopBar } from "./TopBar";
import { WorkShell } from "./WorkShell";
import { acceptorOfferedControls } from "./keptConfigurationReviewModel";
import { acceptorRetryAllowed } from "./useAcceptorExchange";
import { acceptorTimelineSteps } from "./exchangeRun";
import { forgetAcceptedInvitation } from "./acceptedInvitation";
import { launchedDefaultRelayOn } from "./acceptorScreenModel";
import { turnTokenSave } from "./oneOffTurnKey";
import { useFileCoverage } from "./useFileCoverage";
import { useUnloadGuard } from "./useUnloadGuard";

import type {
  AcceptorLaunch,
  useAcceptorExchange,
} from "./useAcceptorExchange";
import type {
  AcceptorReviewBlock,
  AcceptorReviewStepProps,
} from "./AcceptorReviewStep";
import type {
  AcceptorScreenAction,
  AcceptorScreenState,
  FieldErrors,
} from "./acceptorScreenModel";
import type { ComponentProps, Dispatch, ReactNode } from "react";
import type {
  DepositedConnection,
  ManageOfferChoices,
} from "./manageOfferModel";
import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { AcceptorColumnsStepProps } from "./AcceptorColumnsStep";
import type { AcceptorConsentStepProps } from "./AcceptorConsentStep";
import type { AcceptorDraft } from "./useAcceptorDraft";
import type { AcceptorStep } from "./acceptorModel";
import type { AcceptorUnsatisfiedField } from "./acceptorColumnsModel";
import type { CleaningSettings } from "@psi/standardizationAuthoring";
import type { HostedSftpRun } from "./hostedSftpRun";
import type { InvitationDecodeRefusal } from "./invitationDecodeRefusal";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { ProfiledJobInput } from "@psi/jobClient/workInputClient";
import type { RailStep } from "@psi/rail";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";
import type { StandardizationStep } from "@alcove/linkage-terms/standardizationSchema";

/** What the columns step gives the launch. */
export type AcceptorLaunchPayload = ReturnType<typeof acceptorLaunchPayload>;

/**
 * The accept screen's working surface, which both apps share. It shows the
 * decoded invitation's terms, captures explicit consent and a name, takes the
 * acceptor's file behind the consent gate, confirms its columns, and follows
 * the run. An invitation the app cannot run is stopped at the review step,
 * before consent or intake, in a state that names what it cannot run.
 *
 * {@link acceptorConsentName} (the shared `commitAcceptance` gate) governs the
 * consent step's submit BOTH as its disabled state and as a re-check inside the
 * handler. The review, consent and column-confirmation views are each drawn by
 * the app they run in.
 *
 * Each app holds the state in {@link acceptorScreenReducer} and the
 * I/O that is its own -- the decode, the file, the launch -- and passes in what
 * differs: its three steps, how it takes the file, and what holds the start.
 */
export function AcceptorScreen({
  encoded,
  state,
  dispatch,
  draft,
  exchange,
  launch,
  serverJob,
  reviewNotice,
  reviewStep,
  unsupported,
  relaysOffered,
  settingsReadable = true,
  startReturnedText = ALLOWED_RELAYS_CHANGED_SINCE_CONTINUE,
  onReviewContinued,
  consentStep,
  file,
  onAccepted,
  columnsStep,
  signingNotTaken,
  prepareStart,
  tokenCleared = false,
  onStartReturned,
  onRunLeft,
  runSecret,
  onTryAgainWithDefaultRelay,
  serverRefusalNotice,
  hostedSftp: { run: hostedSftpRun, signedIn: signedInSftp } = {},
  turnToken = "",
  dialog,
}: {
  /** The encoded invitation, or on the console the fragment naming the
   * invitation it holds; `""` where the address held none, or `undefined`
   * while the address is still being read. */
  encoded: string | undefined;
  state: AcceptorScreenState;
  dispatch: Dispatch<AcceptorScreenAction>;
  draft: AcceptorDraft;
  exchange: ReturnType<typeof useAcceptorExchange>;
  launch: AcceptorLaunch | undefined;
  /** Whether the app's accepts run as server jobs on the console rather than
   * in the browser: the one signal behind the "How it runs" ledger row and the
   * settled footer's "encrypted locally in your browser" claim. */
  serverJob: boolean;
  /** What the app shows above the review step, before the invitation is read
   * too. */
  reviewNotice?: ReactNode;
  reviewStep: (step: AcceptorReviewStepProps) => ReactNode;
  /** Why the app cannot run this invitation; undefined where it can. */
  unsupported?: Omit<AcceptorReviewBlock, "color"> | undefined;
  /** Whether the review step offers Allowed relays. */
  relaysOffered: boolean;
  /** Whether the app's own settings on the review step read, which holds
   * Continue where they do not. */
  settingsReadable?: boolean;
  /** Why Start returned to the review step. */
  startReturnedText?: string;
  /** Commit what the review step holds. */
  onReviewContinued: () => void;
  consentStep: (step: AcceptorConsentStepProps) => ReactNode;
  /** This party's file as the app takes it. */
  file: {
    chosen: boolean;
    /** The console's profiled mounted file; undefined off the console. */
    consoleSource?: ProfiledJobInput | undefined;
    /** Present while the sample partner file is in use, with the way to clear
     * it where it still can be. */
    sample?: { onClear?: () => void } | undefined;
  };
  /** Take the chosen file in once the consent gate has passed, committing the
   * name and this party's duplicate-matching value it passed with. */
  onAccepted: (passed: { name: string; deduplicate: boolean }) => void;
  columnsStep: (
    step: AcceptorColumnsStepProps,
    invitation: AcceptableInvitation,
  ) => ReactNode;
  /** Whether the partner signs and this side's signed receipt is off, which
   * holds the start. */
  signingNotTaken: boolean;
  /** Fix what only this app's run needs, and return the start itself, or
   * undefined where the app holds it. */
  prepareStart: () => ((payload: AcceptorLaunchPayload) => void) | undefined;
  /** Whether a token the run needs was cleared by an earlier run, which
   * returns the start to the review step. */
  tokenCleared?: boolean;
  onStartReturned?: (tokenCleared: boolean) => void;
  /** Drop what the app held for the run being left. */
  onRunLeft?: () => void;
  onTryAgainWithDefaultRelay?: () => void;
  /** The SFTP connection a run in this browser signed in over, which a save as
   * recurring keeps. */
  hostedSftp?: {
    run?: HostedSftpRun | undefined;
    signedIn?: SFTPConnectionConfig | undefined;
  };
  /** The API token typed for the exchange's TURN key, which a save as recurring
   * offers to keep. */
  turnToken?: string;
  /** What the app asks over whichever step is shown. */
  dialog?: ReactNode;
} & Pick<
  ComponentProps<typeof AcceptorExchangeSection>,
  "runSecret" | "serverRefusalNotice"
>) {
  const {
    acceptorDeduplicate,
    acceptorName,
    acquired,
    allowedRelaysChangedAtStart,
    columnsSection,
    columnsState,
    committedAllowedRelays,
    committedCsvDelimiter,
    committedDeduplicate,
    committedName,
    consented,
    decode,
    fieldErrors,
    launched,
    manageOffer,
    parseAlert,
    sanitizedColumnPositions,
    step,
  } = state;
  const { allowedRelays, deduplicateRefusal, editorState, goToStep, verdict } =
    draft;
  const { run, outputs, rotatedSecret, failure, abandonRun } = exchange;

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
  // an endpoint the app cannot run, or an invitation whose terms no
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

  // The review step's Continue: commit its Allowed relays and move on, or stay
  // where a line is refused. The reducer reads the same text this render
  // parsed, so the two cannot disagree.
  function continueFromReview() {
    if (!allowedRelays.readable || !settingsReadable) return;
    onReviewContinued();
    goToStep("consent");
  }

  // "Accept and continue": re-check the consent gate in the handler (not the
  // disabled state alone), show the mockup's inline errors when a submit slips
  // past it, then have the app take the file in behind the gate. Only a clean
  // commit advances to the confirm-columns step.
  function acceptAndContinue() {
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
    // The shape of the name the run would adopt, re-checked here for the same
    // reason the consent gate is: the disabled state alone is not the refusal.
    const nameProblem = nameOffered
      ? acceptorNameProblem(acceptorName)
      : undefined;
    if (name === undefined || nameProblem !== undefined || !file.chosen) {
      const nextErrors: FieldErrors = {};
      // A name containing a control character needs no entry here: the field
      // renders that refusal live, for every keystroke rather than this submit.
      if (name === undefined && nameOffered && acceptorName.trim() === "")
        nextErrors.name = "Enter your name or agency.";
      if (!file.chosen) nextErrors.file = true;
      dispatch({ type: "consent-refused", errors: nextErrors });
      return;
    }

    // The duplicate-matching value is taken beside the name, before the app can
    // await a parse: its control stays enabled meanwhile, so a value read later
    // could differ from what was on screen at consent time.
    onAccepted({ name, deduplicate: acceptorDeduplicate });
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
  const linkageTerms = terms?.linkageTerms;
  // Over an alcove.yaml kept in the console's working folder, that file's
  // settings, not this page's controls, govern the run, so `offered` withholds
  // them.
  const offered = ready
    ? acceptorOfferedControls(decode.invitation)
    : undefined;
  // The ledger's "How it runs" phrasing, from the accepted endpoint's run mode.
  const howItRuns = ready
    ? acceptorHowItRunsLabel(decode.invitation.endpoint, serverJob)
    : "";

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
    hasFile: file.chosen,
    finalized: launched !== undefined,
    demoActive: file.sample !== undefined,
  });

  // A run a busy create re-attached to says nothing of this screen's own
  // invitation, so however that run ends the invitation stays for a reload.
  const watchesOtherRun = exchange.reattached !== undefined;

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
    consoleSource: file.consoleSource,
    csvDelimiter:
      acquired !== undefined ? committedCsvDelimiter : draft.csvDelimiter,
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
            ? acceptorTransportNote(decode.invitation.endpoint, serverJob)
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
          file.sample !== undefined
            ? { label: "Sample data (synthetic records)", ...file.sample }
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
            ? settledTrustFooter(serverJob, acceptorPartnerResult(terms))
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
    draft.delimiterResolution.ok;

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
    // Defense in depth behind the disabled launch button: what the app holds
    // the start on, its connection above all, is read again here, where the run
    // takes it.
    const start = prepareStart();
    if (start === undefined) return;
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
    // which commits it again. Likewise for a token an earlier run cleared.
    if (committedAllowedRelays === undefined || tokenCleared) {
      onStartReturned?.(tokenCleared);
      // An ended run's launch fixes the review step's fields, the token's too.
      if (tokenCleared) dispatch({ type: "launch-discarded" });
      dispatch({ type: "start-held-for-allowed-relays" });
      goToStep("review");
      return;
    }
    start(acceptorLaunchPayload(editorState));
    goToStep("launched");
  };

  // The config-failure recovery: discard the launch (which aborts the run via the
  // hook's effect cleanup and resets it) and return to the confirm-columns step
  // with every column-step input intact, where the acceptor fixes its settings.
  const leaveRunFor = (returnStep: AcceptorStep) => {
    // A server-job accept the operator is leaving is abandoned by design:
    // cancel-if-running and DELETE, which frees the console's single slot for
    // the re-launch. A no-op on a browser accept.
    abandonRun();
    onRunLeft?.();
    dispatch({ type: "launch-discarded" });
    goToStep(returnStep);
  };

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
        defaultRelayOn: launchedDefaultRelayOn(state, launched),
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
        typedToken: turnToken,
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
      offered?.allowedRelays === false ? undefined : allowedRelays.marked,
    ...(offered?.allowedRelays !== false && relaysOffered
      ? {
          allowedRelays: {
            value: allowedRelays.fieldText,
            error: allowedRelays.error,
            fixed: allowedRelays.fixed,
            onChange: (value) =>
              dispatch({ type: "allowed-relays-changed", value }),
            startReturned: allowedRelaysChangedAtStart
              ? startReturnedText
              : undefined,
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
    delimiterChoice: draft.delimiterChoice,
    onDelimiterChoice: draft.setDelimiterChoice,
    fileMissing: fieldErrors.file === true,
    parseAlert,
    sanitizedNotice,
    pairRefused: pairRefusal !== undefined,
    ready: consentGateReady,
    onAccept: acceptAndContinue,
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
        {step === "review" && reviewNotice}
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
          reviewStep(reviewStepProps(decode.invitation))}
        {decode.status === "ready" &&
          step === "consent" &&
          consentStep(consentStepProps(decode.invitation))}
        {decode.status === "ready" &&
          step === "columns" &&
          columnsSection === "columns" &&
          columnsStepProps !== undefined &&
          columnsStep(columnsStepProps, decode.invitation)}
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
              {...(file.consoleSource !== undefined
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
              runRecord={exchange.runRecord}
              runWarnings={exchange.warnings}
              runNotices={exchange.notices}
              serverJob={serverJob}
              peerTimeoutMs={launch?.options?.peerTimeoutMs}
              jobId={exchange.jobId}
              reattached={exchange.reattached}
              reattaching={exchange.reattaching}
              {...(runSecret !== undefined ? { runSecret } : {})}
              onTryAgain={exchange.tryAgain}
              onTryAgainWithDefaultRelay={
                onTryAgainWithDefaultRelay ?? exchange.tryAgain
              }
              onFixColumns={() => leaveRunFor("columns")}
              onChangeConnectionSettings={() => leaveRunFor("review")}
              onPartnerCertificateAnswered={exchange.partnerCertificateAnswered}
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
              !serverJob &&
              file.sample === undefined &&
              launched !== undefined &&
              outputs !== undefined &&
              rotatedSecret !== undefined &&
              failure === undefined && (
                <ManageExchangeOffer
                  status={manageOffer.status}
                  refusal={manageOffer.refusal}
                  sftp={decode.invitation.endpoint.channel === "sftp"}
                  turnToken={
                    manageOffer.turnToken ?? turnTokenSave(launched, turnToken)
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
      {dialog}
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
