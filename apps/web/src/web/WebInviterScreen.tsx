import { useEffect, useReducer, useRef, useState } from "react";

import { FIRST_ROWS_LIMIT } from "@alcove/console-job-api/workInputResponses";
import { firstRowsOf } from "@alcove/csv/file";
import { mintExchangeFile } from "@alcove/exchange-file/exchangeFile";

import { generateInvitation, mintedInvitation } from "@psi/invitation";
import {
  sanitizedColumnsAlert,
  unnameableColumnsAlert,
} from "@psi/columnNames";
import { invitationLocation } from "@psi/invitationLocation";

import {
  INITIAL_CSV_DELIMITER_CHOICE,
  resolveCsvDelimiter,
} from "@components/csvDelimiterChoice";
import { triggerBlobDownload } from "@components/blobDownload";

import styles from "@styles/app.module.css";

import { editorFromCsv } from "@psi/inviterEditor";

import {
  START_UNDER_WAY_HOLD,
  reviewValidation,
  spineProblems,
} from "@psi/inviterModel";
import { browserSigner, browserSigningFingerprint } from "@psi/browserSigning";
import { buildAdvancedInvite } from "@psi/authoring/advancedInvite";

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
  availableTransports,
  isCliTransport,
  transportRunMode,
} from "@psi/transportChooser";

import {
  exchangeFilesOptions,
  withRequiredRetain,
} from "@exchange/exchangeFilesModel";

import { createFailureAlert, mintFailureAlert } from "@exchange/mintFailure";
import {
  depositOffer,
  webrtcLocatorFromEndpoint,
} from "@exchange/manageOfferModel";
import {
  draftCanBeMatched,
  readFileAnnouncement,
  unmatchableFileAlert,
} from "@exchange/inviterScreenModel";
import {
  endpointRequestFor,
  exchangeFileInputFor,
  exchangeFileName,
  saveExchangeError,
  saveFieldsFromSftpStep,
  saveRetainsFiles,
} from "@exchange/saveExchangeModel";
import { sampleInviterFile } from "@exchange/sampleData";
import { useRunBlankColumns } from "@exchange/useRunBlankColumns";

import { useBeforeUnloadPrompt } from "@exchange/useUnloadGuard";

import {
  downloadAcceptKit,
  partnerFileHandling,
  stepsSettings,
  termsHoldCreate,
} from "@exchange/createFromSteps";
import { CreateAlertNotice } from "@exchange/CreateAlertNotice";
import { HOSTED_FILE_ASSURANCE } from "@exchange/fileAssurance";
import { InviterSteps } from "@exchange/InviterSteps";
import { SaveExchangeSection } from "@exchange/SaveExchangeSection";
import { YourFileSection } from "@exchange/YourFileSection";
import { inviterRetryOffered } from "@exchange/InviterExchangeSection";
import { mintPlanFor } from "@exchange/mintPlan";
import { onInvitationExpiry } from "@exchange/pendingInvitation";
import { turnTokenSave } from "@exchange/oneOffTurnKey";
import { useHostedSftpRun } from "@exchange/hostedSftpRun";

import {
  EMPTY_HOSTED_SFTP_CONNECTION,
  hostedSftpConnectionErrors,
  hostedSftpCreateHeld,
} from "@exchange/hostedSftpConnection";

import { sftpSignInMethod, sftpSignInStep } from "@exchange/sftpSignIn";
import { useInviterSteps } from "@exchange/useInviterSteps";

import {
  LIVE_INVITATION_KEPT,
  SAVED_INVITATION_KEPT,
  SAVED_INVITATION_REPLACED,
  SAVED_LATE_REPLACED,
  SEPARATOR_PROBLEM,
  WEB_INVITER_SCREEN_INITIAL,
  webInviterScreenReducer,
} from "./webInviterScreenModel";
import {
  RECURRING_SETUP_NOTE,
  arrivedForRecurringSetup,
} from "./recurringSetup";
import { DroppedFileIntake } from "./DroppedFileIntake";
import { ManageExchangeOffer } from "./ManageExchangeOffer";
import { SamplePartnerFileStatus } from "./SamplePartnerFileStatus";
import { WebInviterExchangeSection } from "./WebInviterExchangeSection";
import { WebReviewCreateSection } from "./WebReviewCreateSection";
import { recordSampleInvitation } from "./sampleInvitationRecord";
import { useResumableInvitation } from "./useResumableInvitation";
import { useSupersedingCsvRead } from "./useSupersedingCsvRead";
import { useWebInviterExchange } from "./useWebInviterExchange";

import type {
  ConnectionSettingsText,
  ExchangeConnectionRead,
  TurnProviderText,
} from "@recurring/managedConnectionSettingsModel";
import type { AcceptKitEndpoint } from "@exchange/acceptKit";
import type { AcquiredCsv } from "@psi/inviterEditor";

import type {
  ConnectionEndpointRequest,
  GeneratedInvitation,
} from "@psi/invitation";
import type { AlertContent } from "@components/csvIntake";
import type { CliTransport } from "@exchange/saveExchangeModel";
import type { CsvDelimiterChoice } from "@components/csvDelimiterChoice";
import type { FileChoice } from "@components/FileDropzone";

import type {
  DepositedConnection,
  ManageOfferChoices,
} from "@exchange/manageOfferModel";

import type {
  HostedSftpConnectionErrors,
  HostedSftpConnectionValues,
} from "@exchange/hostedSftpConnection";

import type { CSVFirstRows } from "@alcove/csv/file";

/** The Connection settings and Allowed relays an invitation took at the
 * press of Create: the text the Connection fields showed and its read, and
 * the relays the list keeps, which the invitation names. */
interface CommittedConnectionSettings {
  values: ConnectionSettingsText;
  read: Extract<ExchangeConnectionRead, { ok: true }>;
  allowedRelays: ReadonlyArray<string> | undefined;
}

/** The notice for a browser read whose column-name sanitation changed any
 * header position; undefined when it changed none. */
function sanitizedNoticeFor(
  positions: ReadonlyArray<number>,
): AlertContent | undefined {
  return positions.length > 0 ? sanitizedColumnsAlert(positions) : undefined;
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

// The inviter name the sample seeds, so step 1 lands complete without the
// visitor typing one. Plainly a placeholder, consistent with the synthetic data.
const SAMPLE_INVITER_NAME = "Sample County Agency";

/**
 * The web app's create screen: {@link InviterSteps} with the steps of an
 * exchange this browser runs, over WebRTC or over SFTP through a relay, or saves
 * as a file for the command-line tool.
 *
 * What the steps hold lives in one reducer ({@link webInviterScreenReducer}); this
 * component holds the settings and secrets of a run in this tab and the I/O --
 * the parse, the mint and the save -- and reports each outcome to the reducer
 * as an action.
 */
export function WebInviterScreen() {
  const [screenState, dispatch] = useReducer(
    webInviterScreenReducer,
    WEB_INVITER_SCREEN_INITIAL,
  );
  const {
    acceptKitExchange,
    acquired,
    allowedRelaysEdited,
    browserSigning,
    createAlert,
    delimiterChoice,
    demoActive,
    editor,
    exchangeFiles,
    fileChoice,
    intakeAlert,
    invitation,
    inviterAllowedRelays,
    manageOffer,
    minting,
    name,
    reading,
    sanitizedNotice,
    saveAlert,
    saveFields,
    saveTerms,
    savedExchange,
    savedReplaced,
    saving,
    section,
    sftpSaveFilePreferred,
    sourceFile,
  } = screenState;

  const delimiterResolution = resolveCsvDelimiter(delimiterChoice);
  const csvDelimiter = delimiterResolution.ok
    ? delimiterResolution.delimiter
    : undefined;

  // The file chosen last, whether its read has landed, is under way or failed.
  const chosenFile = useRef<File>(undefined);
  // When the last read ended, set in the same render as what it found.
  const [fileReadAt, setFileReadAt] = useState<number>();

  // The chosen file is read again by the new delimiter: its rows, columns, and
  // the terms derived from them all come out of the parse, so keeping the
  // previous reading would mint terms for columns the run does not see. A
  // refused choice ends a read under way, and the intake is closed until the
  // choice resolves, which reads the file.
  function changeDelimiter(choice: CsvDelimiterChoice) {
    dispatch({ type: "delimiter-chosen", choice });
    const resolution = resolveCsvDelimiter(choice);
    if (!resolution.ok) {
      if (!reading) return;
      csvRead.discard();
      dispatch({ type: "read-abandoned" });
    } else if (chosenFile.current !== undefined)
      void readFile(chosenFile.current, resolution.delimiter);
  }

  const available = availableTransports(
    false,
    false,
    false,
    sftpSaveFilePreferred,
  );
  const transport = editor?.transport ?? available.defaultTransport;
  // How the chosen transport runs, from the chooser's own policy: the create
  // branch and the live run both read it.
  const chosenRunMode = transportRunMode(available, transport);
  const invitationMinted = mintedInvitation(invitation);
  // The browser exchange's Connection settings, in its transport card: the
  // coordination server, starting from this site's, the switch and the
  // exchange's own relays. Pressing Create commits their text and its read, and
  // the Allowed relays list: the invitation names them and keeps them for the
  // run and a save as a recurring exchange. While it is created and once it
  // exists the fields show the committed values, fixed; a failed create or a
  // start over returns them to the draft as typed.
  const pageProtocol =
    typeof window === "undefined" ? "https:" : window.location.protocol;
  const [siteServer] = useState(() => siteSignalingServerText(pageProtocol));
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
  const connectionSettingsOffered = transport === "browser";
  // The browser exchange's Allowed relays, set in its transport card where the
  // run lists a relay for them to keep or leave out, or where they hold a list
  // or were edited. Pressing Create commits their parse: the invitation names
  // only the relays they keep and holds the list, which the run and a save as a
  // recurring exchange read. From the press on the field is fixed on the
  // committed list.
  const allowedRelaysOffered =
    transport === "browser" &&
    (inviterAllowedRelays !== "" ||
      allowedRelaysEdited ||
      invitation?.allowedRelays !== undefined ||
      turnKeyText.keyId.trim() !== "" ||
      runListsRelay(undefined, {
        readOwn: () => ownRelayRead(ownRelayShown),
        switchedOn: () => connectionShown.defaultRelayOn,
      }));
  // A hosted SFTP run in this tab: the connection typed on its card, this
  // browser's own SFTP relay, and what it signs in with. Create takes the
  // connection and the relay.
  const hostedSftpOffered = transport === "sftp" && chosenRunMode === "browser";
  const [hostedSftpValues, setHostedSftpValues] =
    useState<HostedSftpConnectionValues>(EMPTY_HOSTED_SFTP_CONNECTION);
  const {
    signIn: sftpSignIn,
    setSignIn: setSftpSignIn,
    dropSignIn: dropSftpSignIn,
    commit: commitHostedSftp,
    run: hostedSftpRun,
    signedIn: signedInSftp,
    signedInWith: signedInWithSftp,
    hostKeyDialog,
    serverRefusalNotice,
  } = useHostedSftpRun();
  const [ownSftpRelay, setOwnSftpRelay] = useState(readSftpRelaySetting);
  const hostedSftpHeld = hostedSftpCreateHeld(
    hostedSftpValues,
    sftpSignIn,
    ownSftpRelay.kind === "set",
  );
  // Separate folders turn keeping every exchange file on for the run. The
  // person's own choice stays in `exchangeFiles`, so naming one folder again
  // restores it.
  const separateFolders =
    hostedSftpOffered && hostedSftpValues.outboundPath !== undefined;
  const runExchangeFiles = withRequiredRetain(exchangeFiles, separateFolders);
  // One block behind the run and the partner's accept kit, so the sheet cannot
  // describe a file-handling regime the run does not have.
  const runOptions = exchangeFilesOptions(runExchangeFiles);
  // The live run starts the moment a live invitation exists (the hook drives
  // the partner exchange right away) and is torn down when the invitation is
  // discarded or the screen unmounts. A `save-file` run mode never runs live:
  // its invitation is minted for the save surface, so it is withheld from the
  // hook.
  const {
    run,
    outputs,
    rotatedSecret,
    failure,
    runRecord,
    warnings,
    notices,
    listeningUntil,
    relayWatch,
    tryAgain,
    abandonRun,
  } = useWebInviterExchange({
    invitation: chosenRunMode === "browser" ? invitation : undefined,
    inviterName: editor?.draft.identity ?? "",
    channel: transport,
    options: runOptions,
    signer: transport === "browser" ? browserSigner(browserSigning) : undefined,
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
    turnToken: {
      token: turnKeyText.token,
      dropToken: () => changeTurnKey({ token: "" }),
      saveOffered:
        section === "share" &&
        !demoActive &&
        runNeedsTurnToken(invitationMinted),
    },
    hostedSftp: hostedSftpRun && {
      ...hostedSftpRun,
      saveOffered:
        section === "share" &&
        !demoActive &&
        manageOffer.status !== "deposited",
    },
  });

  const { coverage, coverageProblems, goTo } = useInviterSteps({
    state: screenState,
    dispatch,
    csvDelimiter,
    savesFile: isCliTransport(transport) && saveTerms !== undefined,
    fileSaved: savedExchange !== undefined,
    demoActive,
    offersBlankColumns: true,
    runEnded: outputs !== undefined || failure !== undefined,
  });

  const runBlankColumns = useRunBlankColumns(failure, acquired);

  function dropRunSecrets() {
    dropSftpSignIn();
    changeTurnKey({ token: "" });
  }

  // The failure alerts' "start over with a fresh invitation" and the share
  // screen's "replace this invitation": the seal lifts with every input
  // intact, the invitation is discarded (the hook aborts a waiting run and
  // drops the run state), and the person lands back on Review & create,
  // where the next create mints a fresh secret.
  function startOver() {
    abandonRun();
    dropRunSecrets();
    dispatch({ type: "started-over" });
    goTo("review");
  }

  // An SFTP exchange keeps the connection its run signed in over and the relay
  // it dialed; it uses no relay server and no own relay. The relay a WebRTC
  // invitation names is this party's own, which the record holds among its
  // relay settings, so the connection leaves it out.
  function depositedConnection(
    minted: GeneratedInvitation,
  ): DepositedConnection {
    if (transport === "sftp") {
      if (hostedSftpRun === undefined || signedInSftp === undefined)
        throw new Error("the run left no SFTP connection to save");
      return {
        connection: signedInSftp,
        sftpRelayUrl: hostedSftpRun.relayUrl,
        allowedRelays: undefined,
      };
    }
    const endpoint = minted.connectionEndpoint;
    if (endpoint?.channel !== "webrtc")
      throw new Error("the invitation names no webrtc endpoint");
    return {
      connection: webrtcLocatorFromEndpoint({
        channel: "webrtc",
        host: endpoint.host,
        ...(endpoint.port !== undefined ? { port: endpoint.port } : {}),
        ...(endpoint.path !== undefined ? { path: endpoint.path } : {}),
      }),
      allowedRelays: minted.allowedRelays,
      ...(minted.ownRelay !== undefined ? { ownRelay: minted.ownRelay } : {}),
      defaultRelayOn: minted.defaultRelayOn === true,
    };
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
    await depositOffer(
      {
        runSettings: minted,
        typedToken: turnKeyText.token,
        signedInWith: signedInWithSftp,
        invitation: minted,
        metadata: minted.metadata,
        compose: () => ({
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
            ...(minted.allowedBlankColumns !== undefined
              ? { allowedBlankColumns: minted.allowedBlankColumns }
              : {}),
            ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
          },
          ...depositedConnection(minted),
        }),
        rotatedSecret,
        choices,
        receipt: outputs?.receipt,
      },
      dispatch,
    );
  }

  const keepsPendingInvitation =
    (transport === "browser" || hostedSftpOffered) && !demoActive;
  const signingFingerprint =
    transport === "browser"
      ? browserSigningFingerprint(browserSigning)
      : undefined;
  const { resumeNotices, resumedRun } = useResumableInvitation({
    offered: true,
    invitation,
    onResumed: dropRunSecrets,
    record: {
      invitation: keepsPendingInvitation ? invitationMinted : undefined,
      context: {
        inviterName: editor?.draft.identity ?? "",
        fileName: acquired?.fileName ?? "",
        ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
        ...(signingFingerprint !== undefined ? { signingFingerprint } : {}),
        ...(transport === "sftp" && hostedSftpRun !== undefined
          ? { hostedSftp: hostedSftpRun }
          : {}),
      },
      outputs,
      failure,
    },
  });

  // An invitation minted from the sample is noted in this browser, so the
  // accept screen in another of its tabs offers the sample partner file.
  useEffect(() => {
    const minted = mintedInvitation(invitation);
    if (minted === undefined || !demoActive) return;
    void recordSampleInvitation(minted.encoded, minted.expires);
  }, [invitation, demoActive]);

  const [lapsedInvitation, setLapsedInvitation] = useState<typeof invitation>();
  useEffect(() => {
    const minted = mintedInvitation(invitation);
    if (minted === undefined) return;
    return onInvitationExpiry(minted.expires, () =>
      setLapsedInvitation(invitation),
    );
  }, [invitation]);

  // The live exchange itself, armed exactly where the unload guard of
  // `useInviterSteps` disarms and held until the run settles: this browser
  // listens from the mint onward, an unload ends the session for BOTH parties,
  // and the app-shell update notice renders its Reload button above this route
  // throughout the run. A sample-seeded mint (?demo=1 walked to a real mint)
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

  const csvRead = useSupersedingCsvRead();

  const [forRecurringSetup] = useState(() =>
    arrivedForRecurringSetup(window.location.search),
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

  // The delimiter is a parameter rather than read off state inside: a re-read
  // fired from the control itself runs with the choice that fired it, not with
  // whatever the state had settled to by the time the read began.
  async function readFile(
    file: File,
    delimiter: string | undefined,
    from: { seedName?: string; fileChoice?: FileChoice } = {},
  ) {
    // The sample seed has its own inviter name so step 1 lands complete; a
    // real drop keeps whatever the operator typed. Read before the dispatch so
    // the derived editor's identity and the name field agree.
    const identity = from.seedName ?? name;
    chosenFile.current = file;
    dispatch({ type: "read-started", ...from });
    const outcome = await csvRead.read(file, delimiter, (read) => {
      const csv: AcquiredCsv = {
        fileName: file.name,
        sizeBytes: file.size,
        rawRows: read.rows,
        columns: read.columns,
        rowCount: read.rows.length,
      };
      const seeded = editorFromCsv(identity, csv);
      setFileReadAt(performance.now());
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
    if (outcome.kind !== "accepted") setFileReadAt(performance.now());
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
          message: outcome.message,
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
      seedName: SAMPLE_INVITER_NAME,
    });
  }

  // Clear the sample back to a fresh exchange: drop the read, the derived terms,
  // and every demo-seeded field in place, and return to step 1. A parse still in
  // flight is discarded (its resolution falls on the floor). Nothing about the
  // demo persists.
  function clearSample() {
    csvRead.discard();
    chosenFile.current = undefined;
    dispatch({ type: "sample-cleared" });
    goTo("file");
  }

  function updateName(next: string) {
    dispatch({ type: "name-changed", name: next });
  }

  // Pressing Create once starts one create: the ref refuses a second press a
  // render has not yet disabled, and `minting` holds the controls until it ends.
  const createUnderWay = useRef(false);
  async function create(): Promise<void> {
    if (createUnderWay.current) return;
    createUnderWay.current = true;
    dispatch({ type: "mint-started" });
    try {
      await mintOrRouteToSave();
    } finally {
      createUnderWay.current = false;
      dispatch({ type: "mint-finished" });
    }
  }

  // Minting binds the invitation to the file's columns through
  // generateInvitation, which re-parses the retained File (the fail-closed parse
  // boundary), so the embedded terms and the satisfiability re-check bind to one
  // view of the file.
  async function mintOrRouteToSave(): Promise<void> {
    if (editor === undefined || sourceFile === undefined) return;
    if (!delimiterResolution.ok) return;
    if (termsHoldCreate(editor, coverageProblems)) return;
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
    // saved artifacts, and route to save.
    if (chosenRunMode === "save-file") {
      dispatch({ type: "save-routed", editor });
      goTo("save");
      return;
    }
    const allowedRelaysCommitted =
      allowedRelaysOffered && allowedRelayLines.ok
        ? allowedRelayLines.entries
        : undefined;
    const location = invitationLocation(connection?.signaling);
    let connectionEndpoint: ConnectionEndpointRequest | undefined;
    let kitEndpoint: AcceptKitEndpoint | undefined;
    const plan = mintPlanFor({
      transport,
      signalingServer: undefined,
      hostedSftp: hostedSftpOffered
        ? {
            values: hostedSftpValues,
            relay: ownSftpRelay,
            signInReady: sftpSignInStep(sftpSignIn) === undefined,
          }
        : undefined,
      sftpConnection: undefined,
      rendezvous: undefined,
      retainFiles: runExchangeFiles.retainFiles,
    });
    if (plan === undefined) return;
    if (plan.transport === "sftp") {
      ({ connectionEndpoint, kitEndpoint } = plan);
      if (plan.hostedSftp !== undefined) commitHostedSftp(plan.hostedSftp);
    }
    const { retainsFiles, acceptKitExchange: pageAcceptKitExchange } =
      partnerFileHandling({ connectionEndpoint, kitEndpoint, runOptions });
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
      const minted = await generateInvitation({
        ...stepsSettings(editor, { file: sourceFile }, csvDelimiter),
        ...buildAdvancedInvite(editor.draft),
        allowedRelays: allowedRelaysCommitted,
        ...(connection?.ownRelay !== undefined
          ? { ownRelay: connection.ownRelay }
          : {}),
        defaultRelayOn: connection?.defaultRelayOn === true,
        location,
        lifetimeSeconds: editor.draft.lifetimeSeconds,
        ...(connectionEndpoint !== undefined ? { connectionEndpoint } : {}),
        retainsFiles,
        ...(signingFingerprint !== undefined
          ? { inviterSigningFingerprint: signingFingerprint }
          : {}),
      });
      dropUnusedSftpSignIn();
      dispatch({
        type: "invitation-minted",
        editor,
        invitation: minted,
        acceptKitExchange: pageAcceptKitExchange,
      });
      goTo("share");
    } catch (error) {
      dispatch({ type: "mint-failed", alert: createFailureAlert(error) });
    }
  }

  // A sign-in given on the SFTP card, then left for another way of running, is
  // of no use to the invitation created, and is dropped with its creation.
  function dropUnusedSftpSignIn() {
    if (!hostedSftpOffered) dropSftpSignIn();
  }

  // Mint the invitation code and the CLI config YAML together and trigger the
  // download. The invitation contains the authored sftp/filedrop locator; the
  // YAML is derived from that same minted invitation and the same locator, so
  // the code and the file point at one rendezvous. Re-saving after an edit
  // re-mints both: the atomic savedExchange update replaces the old code and
  // file in one step, so a stale code can never sit beside a new file.
  async function saveExchangeFile() {
    if (editor === undefined || sourceFile === undefined) return;
    if (!isCliTransport(transport)) return;
    const cliTransport: CliTransport = transport;
    if (saveExchangeError(cliTransport, saveFields) !== undefined) return;
    if (!reviewValidation(editor).canGenerate) return;
    dispatch({ type: "save-started" });
    try {
      const minted = await generateInvitation({
        ...stepsSettings(editor, { file: sourceFile }, csvDelimiter),
        ...buildAdvancedInvite(editor.draft),
        location: invitationLocation(),
        lifetimeSeconds: editor.draft.lifetimeSeconds,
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
      dropUnusedSftpSignIn();
      dispatch({
        type: "exchange-file-saved",
        terms: saveTerms,
        saved: { invitation: minted, fileName },
      });
    } catch (error) {
      dispatch({ type: "save-failed", alert: mintFailureAlert(error, "save") });
    } finally {
      dispatch({ type: "save-finished" });
    }
  }

  const linkable = editor !== undefined && draftCanBeMatched(editor.draft);
  const fileReady = name.trim().length > 0 && linkable;
  const sealed = editor?.sealed === true;
  const invitationReplacedByCreate =
    invitation !== undefined &&
    invitation !== lapsedInvitation &&
    outputs === undefined &&
    (failure === undefined || inviterRetryOffered(invitation, failure)) &&
    chosenRunMode !== "save-file";
  const startHeldReason = minting ? START_UNDER_WAY_HOLD : undefined;
  // The coverage problem is file-dependent (the full-CSV sweep), so it lives
  // beside the draft-validation spineProblems rather than inside it; merged here
  // so the work-column Problems block, the create gate, and its status line all
  // see one problem list.
  // The file step states a refused separator beside its field.
  const separatorHolds =
    !delimiterResolution.ok &&
    editor !== undefined &&
    section !== "file" &&
    section !== "share" &&
    section !== "save";
  const openProblems = [
    ...(separatorHolds ? [SEPARATOR_PROBLEM] : []),
    ...(sealed ? [] : [...spineProblems(editor), ...coverageProblems]),
  ];
  if (resumedRun !== undefined) return resumedRun;

  return (
    <InviterSteps
      state={screenState}
      dispatch={dispatch}
      goTo={goTo}
      runMode={chosenRunMode}
      run={run}
      outputs={outputs}
      coverage={coverage}
      offersBlankColumns
      runBlankColumns={runBlankColumns}
      coverageProblems={coverageProblems}
      openProblems={openProblems}
      shareStatements={{ transport }}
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
      fileStep={
        <>
          {forRecurringSetup && (
            <p className={styles.sub}>{RECURRING_SETUP_NOTE}</p>
          )}
          {resumeNotices}
          <YourFileSection
            name={name}
            onNameChange={updateName}
            intake={
              <DroppedFileIntake
                delimiter={delimiterChoice}
                onDelimiterChange={changeDelimiter}
                fileChosen={
                  acquired !== undefined || reading || intakeAlert !== undefined
                }
                reading={reading}
                acquired={acquired}
                readFrom={fileChoice}
                onFile={(file, choice) =>
                  void readFile(file, csvDelimiter, { fileChoice: choice })
                }
                readFirstRows={readFirstRows}
                onLoadSample={loadSample}
              />
            }
            assuranceLine={HOSTED_FILE_ASSURANCE}
            delimiter={delimiterChoice}
            reading={reading}
            acquired={acquired}
            linkable={linkable}
            usesDefaults={editor !== undefined && editor.draft.keys.length > 0}
            alert={intakeAlert}
            fileChoice={fileChoice}
            fileReadAt={fileReadAt}
            notice={sanitizedNotice}
            onContinue={() => {
              if (fileReady) goTo("columns");
            }}
          />
        </>
      }
      reviewStep={(step) => (
        <>
          <WebReviewCreateSection
            {...step}
            onCreate={() => void create()}
            notice={
              invitationReplacedByCreate
                ? LIVE_INVITATION_KEPT
                : savedExchange !== undefined
                  ? SAVED_INVITATION_KEPT
                  : savedReplaced
                    ? SAVED_INVITATION_REPLACED
                    : undefined
            }
            sftpSaveFilePreferred={sftpSaveFilePreferred}
            exchangeFiles={exchangeFiles}
            separateFolders={separateFolders}
            onExchangeFiles={(draft) =>
              dispatch({ type: "exchange-files-chosen", draft })
            }
            browserSigning={browserSigning}
            browserSigningFixed={minting || invitation !== undefined}
            onBrowserSigning={(choice) =>
              dispatch({ type: "browser-signing-chosen", choice })
            }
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
                    signIn: sftpSignIn,
                    held: hostedSftpHeld,
                    fixed: minting || invitation !== undefined,
                    onChange: (change: Partial<HostedSftpConnectionValues>) =>
                      setHostedSftpValues((values) => ({
                        ...values,
                        ...change,
                      })),
                    onSignInChange: setSftpSignIn,
                    ownRelay: ownSftpRelay,
                    onRelayChange: setOwnSftpRelay,
                  },
                }
              : {})}
            {...(connectionSettingsOffered
              ? {
                  connectionSettings: {
                    values: connectionShown,
                    siteServer,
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
            <CreateAlertNotice alert={createAlert} />
          )}
        </>
      )}
      shareStep={
        invitation !== undefined && (
          <>
            <WebInviterExchangeSection
              invitation={invitation}
              inviterName={editor?.draft.identity ?? ""}
              run={run}
              outputs={outputs}
              failure={failure}
              runRecord={runRecord}
              warnings={warnings}
              notices={notices}
              partnerAcceptsByCli={isCliTransport(transport)}
              onDownloadAcceptKit={
                acceptKitExchange === undefined
                  ? undefined
                  : () => downloadAcceptKit(acceptKitExchange)
              }
              listeningUntil={listeningUntil}
              relayWatch={relayWatch}
              resumableAfterReload={keepsPendingInvitation}
              {...(hostedSftpRun !== undefined && transport === "sftp"
                ? {
                    runSecret: {
                      kind: "sftp-sign-in",
                      value: sftpSignIn,
                      onChange: setSftpSignIn,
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
              onTryAgain={() => {
                if (!createUnderWay.current) tryAgain();
              }}
              tryAgainHeldReason={startHeldReason}
              onStartOver={startOver}
              onReplaceInvitation={startOver}
              reopenHeldReason={startHeldReason}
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
                  signedInWith={
                    signedInWithSftp && sftpSignInMethod(signedInWithSftp)
                  }
                  signInSaved={manageOffer.signInSaved}
                  onStoreUnavailable={dropSftpSignIn}
                  turnToken={
                    manageOffer.turnToken ??
                    turnTokenSave(invitationMinted, turnKeyText.token)
                  }
                  signs={outputs.receipt !== undefined}
                  onManage={(choices) => void manageExchange(choices)}
                />
              )}
          </>
        )
      }
      saveStep={
        isCliTransport(transport) ? (
          <SaveExchangeSection
            transport={transport}
            notice={savedReplaced ? SAVED_LATE_REPLACED : undefined}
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
        ) : undefined
      }
      savedExchange={section === "save" ? savedExchange : undefined}
      dialog={hostKeyDialog}
    />
  );
}
