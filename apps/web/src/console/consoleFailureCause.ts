// The console's remedy for each cause in the failure-cause catalog, for a
// run the console's server conducted through the command-line tool. The
// catalog's sentence states what happened (failureCauseSentence); this map
// names the console control or step that applies, never the CLI flag the CLI's
// own remedy names, except in a command the operator runs in the working
// folder. Total over FailureCauseKind, so a cause the catalog adds fails to
// compile here until bound.

import {
  BOTH_FILES_LAST_FOUR_STEP,
  CLEAN_DIRECTORY_RESTART_REMEDY,
  COORDINATION_SERVER_CONNECTION_FAILED_REMEDY,
  FOLDER_CHANGE_KEYS,
  FOLDER_UNUSED_CHECK,
  KEPT_FILES_STEP,
  MATCHES_OVER_LIMIT_REMEDY,
  OLDER_KEY_FILE_NO_SHOW_REMEDY,
  ONE_FOLDER_AGAINST_TWO,
  PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
  PARTNER_CONNECTION_CLOSED_REMEDY,
  PARTNER_FOLDERS_MAY_DIFFER,
  PARTNER_LEFT_BEFORE_START_REMEDY,
  PARTNER_STOPPED_AT_MATCHING_REMEDY,
  PARTNER_STOPPED_RESPONDING_REMEDY,
  RELAY_GETS_ROUND_IT,
  SFTP_CONNECTIONS_REFUSED_REMEDY,
  SFTP_LOCK_FILE_NOT_CREATED_REMEDY,
  SFTP_SESSIONS_CUT_OFF_REMEDY,
  UNREAD_MESSAGES_OVER_LIMIT_REMEDY,
  failureCauseSentence,
  relayConnectionFailedRemedy,
  relayProofExpiredRemedy,
  relayRegistrarUnreachableRemedy,
  setOverLimitRemedy,
  singlePassOverLimitRemedy,
  turnCredentialNotMintedRemedy,
} from "@alcove/failure-causes/failureCause";
import { CONSOLE_MOUNT_POINTS } from "@alcove/printed-run-commands/containerMountPoints";
import { TURN_PROVIDER_NAMES } from "@alcove/connection-settings/turnProviders";

import {
  BLANK_COLUMN_LABEL,
  blankColumnsStep,
  blankColumnsTitle,
} from "@psi/blankColumns";
import {
  COORDINATION_SERVER_CONNECTION_FAILED_TITLE,
  NO_DIRECT_CONNECTION_TITLE,
  PARTNER_CHANNEL_NOT_RELIABLE_TITLE,
  RELAY_CONNECTION_FAILED_TITLE,
  RELAY_KEY_NOT_REGISTERED_TITLE,
  RELAY_KEY_REFUSED_TITLE,
  RELAY_PROOF_EXPIRED_TITLE,
  RENAME_REFUSED_TITLE,
  SFTP_CONNECTIONS_REFUSED_TITLE,
  SFTP_LOCK_FILE_NOT_CREATED_TITLE,
  SFTP_SESSIONS_CUT_OFF_TITLE,
  SFTP_SIGN_IN_REFUSED_TITLE,
  UNREAD_MESSAGES_OVER_LIMIT_TITLE,
  ownRelayTakesNoMessage,
  turnCredentialNotMintedTitle,
  turnKeyRefusedTitle,
} from "@exchange/webFailureRemedy";
import { SFTP_FILE_HANDLING_MISMATCH_TITLE } from "@psi/transport/browserSftpFileHandlingMismatch";
import { SFTP_FOLDER_UNUSABLE_TITLE } from "@psi/transport/browserSftpFolderError";

import {
  EXCHANGE_FILES_HEADING,
  LOCKLESS_RENDEZVOUS_LABEL,
  PEER_ID_LABEL,
  RETAIN_FILES_LABEL,
  WRITE_WITHOUT_RENAMING_LABEL,
} from "@exchange/exchangeFilesModel";
import {
  PARTNER_CONNECTION_CLOSED_TITLE,
  PARTNER_STOPPED_RESPONDING_TITLE,
  PARTNER_STOP_AT_MATCHING_START_TITLE,
  sameNameAfterLeftoverStep,
  sameNameStep,
  tooLargeFailureTitle,
} from "@psi/managed/managedFailureCopy";
import {
  RUN_DIAGNOSTICS_HEADING,
  SWEEP_CONTROL_LABEL,
} from "@psi/runDiagnosticsModel";
import { SIGNING_IDENTITY_LOCATION_HEADING } from "@psi/receiptsModel";

import {
  CONNECTION_TUNING_HEADING,
  IGNORE_FILES_OLDER_THAN_LABEL,
  INACTIVITY_TIMEOUT_LABEL,
  PEER_TIMEOUT_LABEL,
} from "./connectionTuningModel";
import {
  DISCARD_AND_OPEN_THE_CONFIGURATION,
  GO_BACK_TO_EDITING,
  NEWER_KEY_FILE_REMEDY,
  NEWER_KEY_FILE_TITLE,
  START_OPENED_EXCHANGE_LABEL,
  newInvitationFromConfigurationStep,
} from "./mountedConfiguration";
import {
  EDIT_CONNECTION_LABEL,
  READ_FINGERPRINT_LABEL,
} from "./sftpConnectionForm";
import { RUN_SIGNED, consoleStartOverStep } from "./partnerCertificateRefusal";
import {
  moveOutOfWorkingFolderStep,
  upperFirst,
} from "./consoleInvitationModel";
import { RELAY_CHECK_OPEN_LABEL } from "./relayCheckModel";

import type {
  FailureCause,
  FailureCauseKind,
  FailureCauseOfKind,
  InactivityWait,
} from "@alcove/failure-causes/failureCause";
import type { RunConfiguration } from "@alcove/console-job-api/runConfiguration";

import type { ExchangeSeat } from "@exchange/exchangeRun";

/** A catalog cause as the console states it: a title, and its remedy. */
interface ConsoleFailureRemedy {
  title: string;
  remedy: string;
  /** Set where the remedy names Start over beside a failure that offers Try
   * again (`FailureContent.freshInvitationBesideRetry`). */
  freshInvitationBesideRetry?: true;
  /** Set where the remedy's settings are on the screen the run started from
   * (`FailureContent.connectionMayResolve`). */
  connectionMayResolve?: true;
  /** Set where the remedy opens the run's files again
   * (`FailureContent.opensFilesAgain`). */
  opensFilesAgain?: true;
}

/** What a remedy needs to know about the run beyond the cause's own facts. Try
 * again and Start over both read an opened `alcove.yaml` again. */
interface ConsoleRunContext extends RunConfiguration {
  /** This side set a name for itself under the exchange-files card. */
  readonly thisSideNamed?: boolean;
  /** The run cleared leftover files at entry in delete mode, not retain mode. */
  readonly deleteModeSweep?: boolean;
  /** This screen's settings had the run keep its exchange files. */
  readonly retainFiles?: boolean;
  /** The screen that ran the exchange; the inviter's where unset. */
  readonly seat?: ExchangeSeat;
  /** The page that shows the failure holds the run's input columns, so its own
   * controls for them are in reach. */
  readonly columnsShown?: boolean;
  /** The start page shows the failure, of a run it found. */
  readonly onStartPage?: boolean;
}

const PICK_PINNED_IDENTITY = `copy its file into your secrets folder and choose it under '${SIGNING_IDENTITY_LOCATION_HEADING}'`;

const WAIT_SETTING =
  `"${PEER_TIMEOUT_LABEL}" under ${CONNECTION_TUNING_HEADING} sets how ` +
  "long to wait.";

// The clause a plain no-show on a shared folder gains when this side set a
// name: a partner that arrived second with the same name refuses this side's
// file at entry and writes nothing, so this side waits with no file to report.
const SET_NAMES_DIFFER_CLAUSE = `If both sides set a name under "${EXCHANGE_FILES_HEADING}", check that the names differ.`;

// The line a swept run's peer-wait timeout leads its remedy with, on either
// side: the second side to clear files at entry deletes the first side's, so
// the second times out at the rendezvous and the first in the key exchange.
const BOTH_SWEPT_LINE =
  "If your partner also cleared leftover files when starting, one of you " +
  "may have removed the other's files. Both of you turn off " +
  `"${SWEEP_CONTROL_LABEL}" before the next run.`;

const HANDSHAKE_TIMEOUT_TITLE = "Your partner did not answer";

const INACTIVITY_LIMIT_TITLES = {
  message: "Your partner went silent",
  delivery: "Your partner stopped taking messages",
  "file-operation": "A file operation got no answer",
} as const;

// A wait no setting bounds, with no `limit`, is not lengthened by one, so its
// step names none.
const inactivityRemedy = ({
  wait,
  limit,
  replacesMatchingWait,
  unconfirmedHello,
}: Omit<
  FailureCauseOfKind<"inactivity-limit-reached">,
  "kind" | "wait" | "waitedMs"
> & {
  readonly wait: InactivityWait | "key-exchange";
}): string => {
  if (unconfirmedHello === true)
    return (
      "Try again, and remove the hello file found at start from the shared " +
      "folder only if this happens again."
    );
  if (limit === undefined)
    return "Ask your partner whether their run stopped, then try again.";
  const setting = `"${INACTIVITY_TIMEOUT_LABEL}" under ${CONNECTION_TUNING_HEADING}`;
  const lengthen =
    limit === "setting-under-record-counts"
      ? `clear ${setting}, or set it to a longer wait`
      : `set ${setting} to a longer wait`;
  const lengthenAndRetry =
    `${lengthen}, then try again` +
    (replacesMatchingWait === true
      ? ". The value applies during matching too, so set it at least as long " +
        "as matching takes."
      : ".");
  switch (wait) {
    case "message":
      return (
        "Ask your partner to check their run for an error. If they are still " +
        `working on a large dataset, ${lengthenAndRetry}`
      );
    case "key-exchange":
      return (
        "Ask your partner whether their run stopped. If your partner or the " +
        `server is only slow, ${lengthenAndRetry}`
      );
    case "delivery":
    case "file-operation":
      return `If your partner or the server is only slow, ${lengthenAndRetry}`;
  }
};

/** The step the generic filedrop failure message ends with. */
export const SHARED_FOLDER_SYNC_STEP =
  "Check that the shared folder is in place and syncing, then try again.";

/** What a connection-borne failure usually is. */
export const TEMPORARY_CONNECTION_PROBLEM =
  "a temporary connection problem rather than an issue with your data";

// The check a run on a shared location ends with, before the retry.
const sharedLocationCheck = (
  channel: "filedrop" | "sftp" | "webrtc" | undefined,
): string =>
  channel === "filedrop"
    ? "Check that you and your partner use the same shared folder and that " +
      `it is syncing: ${ONE_FOLDER_AGAINST_TWO}. Then try again.`
    : channel === "sftp"
      ? "Check that you and your partner use the same server and folder: " +
        `${ONE_FOLDER_AGAINST_TWO}. Then try again.`
      : "Check that your partner has started their side, then try again.";

const SHARED_NAME_TITLE = "Both sides may be using the same name";

const CHANGE_THIS_NAME = `change "${PEER_ID_LABEL}" under "${EXCHANGE_FILES_HEADING}"`;

const SHARED_NAME_REMEDY = `${sameNameStep(CHANGE_THIS_NAME)}, then run again.`;

// The report beside the alert lists the files. The sweep is refused in retain
// mode and over files an exchange kept. A run over a kept alcove.yaml takes the
// mode from that file, and the start page shows neither the mode nor the
// control, so each takes the removal, which either mode allows.
const leftoverFilesStep = (
  { keptFiles }: { readonly keptFiles?: true },
  { retainFiles, keptConfiguration, onStartPage }: ConsoleRunContext,
): string => {
  if (keptFiles === true) return KEPT_FILES_STEP;
  return retainFiles === true ||
    keptConfiguration === true ||
    onStartPage === true
    ? `${FOLDER_UNUSED_CHECK} Then delete the listed files and run again.`
    : `${FOLDER_UNUSED_CHECK} Then turn on "${SWEEP_CONTROL_LABEL}" under ` +
        `"${RUN_DIAGNOSTICS_HEADING}", and run again before your partner starts.`;
};

// An earlier invitation's files stay in the working folder, where alcove
// invite refuses to create the next one over them.
const NEW_INVITATION_STEP =
  "Ask your partner for a new invitation, or start over, " +
  `${moveOutOfWorkingFolderStep()}, and create one for your partner to ` +
  "accept.";

const keyFileUnusable = (
  cause: FailureCauseOfKind<"key-file-unusable">,
  { openedConfiguration }: ConsoleRunContext,
): ConsoleFailureRemedy => {
  // alcove invite refuses to write over whatever is at .alcove.key.
  const orWhereLost = (
    step: string,
    { lost = "you no longer have that key file", occupied = false } = {},
  ) => ({
    remedy:
      openedConfiguration !== undefined
        ? `${step} If ${lost}, ` +
          (occupied ? "move .alcove.key out of your working folder and " : "") +
          newInvitationFromConfigurationStep(true)
        : `${step} If ${lost}: ${NEW_INVITATION_STEP}`,
    freshInvitationBesideRetry: true as const,
  });
  switch (cause.problem) {
    case "missing":
      return {
        title: "Your working folder has no .alcove.key",
        ...orWhereLost(
          "Put this exchange's .alcove.key, not an older copy, back beside " +
            "alcove.yaml, then try again.",
        ),
      };
    case "not-a-file":
      return {
        title: "The .alcove.key in your working folder is not a file",
        ...orWhereLost(
          "Put this exchange's key file, not an older copy, in its place, " +
            "then try again.",
          { occupied: true },
        ),
      };
    case "malformed":
      return {
        title:
          "The .alcove.key in your working folder is not a usable key file",
        ...orWhereLost(
          "Repair it, then try again. Do not put an older copy in its place.",
          { lost: "you cannot repair it", occupied: true },
        ),
      };
    case "unreadable":
      return {
        title: "The .alcove.key in your working folder cannot be read",
        remedy:
          cause.accessRefused === true
            ? "Give the account the console runs as permission to read it, " +
              "then try again."
            : "Check that the disk or share holding your working folder is " +
              "available, then try again.",
      };
    case "newer":
      return { title: NEWER_KEY_FILE_TITLE, remedy: NEWER_KEY_FILE_REMEDY };
  }
};

const IN_WORKING_FOLDER_CONFIGURATION = "in your working folder's alcove.yaml";

// Whether the screen showing the failure opens the run's files itself, as a
// run's own screen does on either side.
const opensFilesHere = ({
  quickExchange,
  onStartPage,
}: ConsoleRunContext): boolean =>
  quickExchange !== true && onStartPage !== true;

const openTheFiles = (context: ConsoleRunContext): string =>
  opensFilesHere(context)
    ? GO_BACK_TO_EDITING
    : DISCARD_AND_OPEN_THE_CONFIGURATION;

// For a remedy that offers a retry too, beside which the other pages offer no
// control for the files.
const opensFilesBesideRetry = (
  context: ConsoleRunContext,
): Pick<ConsoleFailureRemedy, "opensFilesAgain"> =>
  opensFilesHere(context) ? { opensFilesAgain: true } : {};

// A retry of a run the console set up is refused once alcove.yaml changes, so
// that run takes the edited file by opening it.
const afterFileEdit = (
  context: ConsoleRunContext,
  openedStep: "try again" | "start over" = "try again",
): string =>
  context.openedConfiguration !== undefined
    ? openedStep
    : openTheFiles(context);

const opensEditedFile = (
  context: ConsoleRunContext,
): Pick<ConsoleFailureRemedy, "opensFilesAgain"> =>
  context.openedConfiguration !== undefined
    ? {}
    : opensFilesBesideRetry(context);

// An invitation made or accepted over a file already in the working folder
// runs on that file's connection, whatever the page's own is.
const takesTheFilesConnection = ({
  keptConfiguration,
}: ConsoleRunContext): boolean => keptConfiguration === true;

const IN_THE_FILES_CONNECTION = `under connection.server ${IN_WORKING_FOLDER_CONFIGURATION}`;

const inTheRunsConnection = (context: ConsoleRunContext): string =>
  takesTheFilesConnection(context)
    ? IN_THE_FILES_CONNECTION
    : "in the SFTP connection";

const sftpSignIn = (
  credential: FailureCauseOfKind<"sftp-sign-in-refused">["credential"],
  context: ConsoleRunContext,
): string => {
  // alcove.yaml normally names the secret's file, so no step reads as asking
  // for the secret itself there.
  if (takesTheFilesConnection(context)) {
    const username = `the username ${IN_THE_FILES_CONNECTION}`;
    switch (credential) {
      case undefined:
        return `${username} and that a password or private key file is named there`;
      case "password-and-key":
        return `${username} and the files the password and private key are read from`;
      case "password":
      case "key":
        return (
          `${username} and the file the ` +
          `${credential === "key" ? "private key" : "password"} is read from`
        );
    }
  }
  const secret =
    credential === "key"
      ? "private key"
      : credential === "password"
        ? "password"
        : "credentials";
  return `the username and ${secret} in the SFTP connection`;
};

// Whether the way back this run's screen shows leads to its connection. A new
// invitation is refused over the files the first one left, and a retry over a
// kept alcove.yaml edited since, so either run changes its connection by
// opening the files.
const wayBackReachesConnection = (context: ConsoleRunContext): boolean =>
  !takesTheFilesConnection(context) &&
  (context.seat === "acceptor" ||
    context.openedConfiguration !== undefined ||
    context.quickExchange === true);

const opensFilesAgain = (
  context: ConsoleRunContext,
): Pick<ConsoleFailureRemedy, "opensFilesAgain"> =>
  wayBackReachesConnection(context) ? {} : { opensFilesAgain: true };

const USABLE_COORDINATION_SERVER =
  "a coordination server this console can use, such as the one the public " +
  "Alcove web app names";

const CHOOSE_EDIT_CONNECTION = `choose "${EDIT_CONNECTION_LABEL}" on the Review & create step`;

const openTheFilesAndEdit = (context: ConsoleRunContext): string =>
  `${openTheFiles(context)}, then ${CHOOSE_EDIT_CONNECTION}`;

const toChangeTheConnection = (context: ConsoleRunContext): string =>
  `To change the connection, ${openTheFilesAndEdit(context)}.`;

// For a cause the same connection may get past on a later run.
const runAgainOrChange = (context: ConsoleRunContext): string =>
  `${openTheFiles(context)}. To change the connection, ` +
  `${CHOOSE_EDIT_CONNECTION}.`;

// `check`, then a retry, then the way back to the connection where it is what
// was wrong.
const checkThenRetryOrChange = (
  check: string,
  context: ConsoleRunContext,
): Omit<ConsoleFailureRemedy, "title"> => {
  const retry = `${check}, then try again.`;
  if (takesTheFilesConnection(context))
    return {
      remedy: `${retry} If you correct alcove.yaml, ${openTheFiles(context)}.`,
      ...opensFilesBesideRetry(context),
    };
  if (wayBackReachesConnection(context))
    return { remedy: retry, connectionMayResolve: true };
  return {
    remedy: `${retry} ${toChangeTheConnection(context)}`,
    ...opensFilesBesideRetry(context),
  };
};

// A quick exchange holds no alcove.yaml, so its own alert has the checkboxes
// (DirectRunSection). A run of an invitation left an alcove.yaml in the working
// folder, and opening it shows its columns.
const consoleMatchingColumnBlank = (
  { columns }: FailureCauseOfKind<"matching-column-blank">,
  context: ConsoleRunContext,
): ConsoleFailureRemedy => {
  const {
    openedConfiguration,
    keptConfiguration,
    quickExchange,
    seat,
    columnsShown = false,
  } = context;
  const title = blankColumnsTitle(columns);
  // Each party's own file sets a quick exchange's terms; the terms of any
  // other run were in the invitation.
  const bothFiles = columns.some(({ lastFourOnly }) => lastFourOnly === true)
    ? ` ${BOTH_FILES_LAST_FOUR_STEP}`
    : "";
  const [these, each] =
    columns.length === 1
      ? ["this column", "it"]
      : ["these columns", "each of them"];
  const tick = `tick "${BLANK_COLUMN_LABEL}"`;
  if (quickExchange === true)
    return {
      title,
      remedy:
        (columnsShown
          ? `Correct the input file, or ${tick} below, then try again.`
          : "Correct the input file, then run the quick exchange again. If " +
            `${these} may be blank, ${tick} where that run stops.`) + bothFiles,
    };
  const reopensHere = columnsShown && openedConfiguration !== undefined;
  if (
    columnsShown &&
    !reopensHere &&
    seat === "acceptor" &&
    keptConfiguration !== true
  )
    return { title, remedy: blankColumnsStep(columns) };
  return {
    title,
    remedy:
      `Correct the input file, then try again. If ${these} may be blank, ` +
      (reopensHere ? "start over" : openTheFiles(context)) +
      `, then ${tick} beside ${each} on the Matching & sharing step.`,
    ...(reopensHere
      ? { freshInvitationBesideRetry: true as const }
      : opensFilesBesideRetry(context)),
  };
};

// The console's CLI processes take NODE_EXTRA_CA_CERTS from the console's own
// environment, which docker run sets on a container.
const consoleInterceptedTlsStep = (interceptor: string): string =>
  `If ${interceptor} intercepts TLS, start the console again with ` +
  "NODE_EXTRA_CA_CERTS set to the path of its certificate authority's file " +
  "(in a container, add -v /path/to/ca.pem:/etc/alcove/ca.pem:ro --env " +
  "NODE_EXTRA_CA_CERTS=/etc/alcove/ca.pem to your docker run command)";

const MEMORY_SHORTFALL_TITLE =
  "This device does not have enough memory for this exchange";

// The console's CLI processes take NODE_OPTIONS from its own environment.
const consoleMemoryShortfall = (
  cause: FailureCauseOfKind<"memory-shortfall">,
): ConsoleFailureRemedy => {
  switch (cause.check) {
    case "own-input":
      return {
        title: MEMORY_SHORTFALL_TITLE,
        remedy:
          "Start the console again with " +
          `NODE_OPTIONS=--max-old-space-size=${cause.suggestedHeapMiB} set ` +
          "in its environment (in a container, add it with --env to your " +
          "docker run command), then try again.",
      };
    case "partner-message":
      return {
        title: MEMORY_SHORTFALL_TITLE,
        remedy:
          "Run the console on a computer with more memory or, in a " +
          "container, with a larger docker run --memory.",
      };
  }
};

const IGNORED_HELLO_TITLE = "Your partner's hello file may have been ignored";

const IGNORED_HELLO_REMEDY =
  "If the file this run ignored was your partner's current one, raise " +
  `"${IGNORE_FILES_OLDER_THAN_LABEL}" under ${CONNECTION_TUNING_HEADING}, ` +
  `or give both sides the same "${PEER_TIMEOUT_LABEL}".`;

const KEEP_FILES_CONTROL = `"${RETAIN_FILES_LABEL}" under "${EXCHANGE_FILES_HEADING}"`;

// One wording for both installs: a container mounts its folders, and a native
// one names them in its settings.
const ONE_SHARED_FOLDER_STEP =
  "start the console again without its outbound folder (the " +
  `${CONSOLE_MOUNT_POINTS.outboundSharedFolder} mount, or ` +
  "JOB_RENDEZVOUS_OUTBOUND_DIR)";
const TWO_SHARED_FOLDERS_STEP =
  "start the console again with the folder they write to at " +
  `${CONSOLE_MOUNT_POINTS.sharedFolder} and yours at ` +
  `${CONSOLE_MOUNT_POINTS.outboundSharedFolder} (or in JOB_RENDEZVOUS_DIR ` +
  "and JOB_RENDEZVOUS_OUTBOUND_DIR)";

// Two folders need "Keep every exchange file", so the side without it uses one.
// The folders are the form's over SFTP, the console's own over a shared folder,
// and the file's where the run took its connection from one that no form shows.
const keptFilesMismatchRemedy = (
  {
    thisSideOn,
    channel,
    separateFolders,
  }: FailureCauseOfKind<"file-handling-mismatch">,
  context: ConsoleRunContext,
): Omit<ConsoleFailureRemedy, "title"> => {
  const layout = !thisSideOn
    ? "one"
    : separateFolders === true
      ? "two"
      : "one-kept";
  if (
    context.keptConfiguration === true ||
    (context.openedConfiguration !== undefined &&
      channel === "filedrop" &&
      layout !== "one-kept")
  ) {
    const change = {
      one:
        `${PARTNER_FOLDERS_MAY_DIFFER["this-side-one"]} Ask them to change ` +
        "back to one and not keep the files, or change your working folder's " +
        `alcove.yaml: ${FOLDER_CHANGE_KEYS["to-two"]}`,
      two:
        `${PARTNER_FOLDERS_MAY_DIFFER["this-side-two"]} Ask them to use two ` +
        "as well, or change your working folder's alcove.yaml: " +
        FOLDER_CHANGE_KEYS["to-one"],
      "one-kept":
        "Ask your partner to keep them too, or remove retain_files from your " +
        "working folder's alcove.yaml, and lockless_rendezvous with it unless " +
        "your partner sets that",
    }[layout];
    return {
      remedy: `${change}. Then ${afterFileEdit(context)}.`,
      ...opensEditedFile(context),
    };
  }
  const shared = channel === "filedrop";
  // A file that keeps its files states the lockless rendezvous too, which the
  // form then holds on; a form filled from scratch follows the first control.
  const turnOffKeeping =
    context.openedConfiguration !== undefined
      ? `turn off ${KEEP_FILES_CONTROL}, and "${LOCKLESS_RENDEZVOUS_LABEL}" ` +
        "with it unless your partner uses that"
      : `turn off ${KEEP_FILES_CONTROL}`;
  switch (layout) {
    case "one-kept":
      return {
        remedy:
          `Ask your partner to keep them too, or ${turnOffKeeping}. Then try ` +
          "again.",
      };
    case "two":
      return {
        remedy:
          `${PARTNER_FOLDERS_MAY_DIFFER["this-side-two"]} Ask them to use two ` +
          "as well, or " +
          (shared
            ? ONE_SHARED_FOLDER_STEP
            : "choose Use one folder in the SFTP connection") +
          ` and ${turnOffKeeping}. Then ` +
          (shared ? "run the exchange again." : "try again."),
      };
    case "one":
      return {
        remedy:
          `${PARTNER_FOLDERS_MAY_DIFFER["this-side-one"]} Ask them to change ` +
          "back to one and not keep the files, or " +
          (shared
            ? `${TWO_SHARED_FOLDERS_STEP} and turn on ${KEEP_FILES_CONTROL}. ` +
              "If they use one, turn that on alone. Then run the exchange again."
            : "choose Use separate folders in the SFTP connection. If they " +
              `use one, turn on ${KEEP_FILES_CONTROL} instead. Then try again.`),
      };
  }
};

// After a cut rotation the relay may hold the partner's key, so no step
// replaces it (docs/spec/WEBSOCKET_RELAY.md, "A one-sided allocation").
const CONSOLE_RELAY_KEY_REFUSED_REMEDIES = {
  "not-enrolled":
    "Enroll the exchange at the relay's registrar by running alcove relay " +
    "enroll in the working folder, or ask whoever runs the relay to register " +
    "its key, then try again.",
  "other-key":
    "Register this exchange's current key by running alcove relay enroll " +
    "--replace-relay-key in the working folder, or ask whoever runs the " +
    "relay to replace the key it holds, then try again.",
  "other-key-after-rotation":
    "Leave the relay's key in place. If the next run does not reach your " +
    "partner, ask your partner for a new invitation.",
} as const;

// The review step of an opened configuration edits the relays its file names.
// Only the inviter's screens have that step.
const OPEN_THE_RELAY_FIELDS =
  'choose "Start over", go to the Review & create step, and';

const editsRelaysOnThePage = ({
  seat,
  openedConfiguration,
}: ConsoleRunContext): boolean =>
  openedConfiguration !== undefined && seat !== "acceptor";

const REPLACE_REGISTRAR_KEY_STEP =
  "run alcove relay enroll --replace-relay-key in the working folder, enter " +
  "the relay-owner token when asked, then";

const relayKeyNotRegisteredRemedy = (
  { failure }: FailureCauseOfKind<"relay-key-not-registered">,
  context: ConsoleRunContext,
): string => {
  switch (failure) {
    case "other-key":
    case "key-not-kept":
      return (
        "Until the registrar holds this exchange's current key, the relay " +
        `refuses your runs: ${REPLACE_REGISTRAR_KEY_STEP} try again.`
      );
    case "request-refused":
      if (editsRelaysOnThePage(context))
        return (
          `${upperFirst(OPEN_THE_RELAY_FIELDS)} check the relay registrar. ` +
          "Once it is corrected and saved to alcove.yaml, " +
          `${REPLACE_REGISTRAR_KEY_STEP} choose "${START_OPENED_EXCHANGE_LABEL}".`
        );
      return (
        `Check connection.relay_registrar ${IN_WORKING_FOLDER_CONFIGURATION}. ` +
        `Once it is corrected, ${REPLACE_REGISTRAR_KEY_STEP} ` +
        `${afterFileEdit(context)}.`
      );
    case "not-confirmed":
      return (
        "Nothing was sent to your partner. Try again once the registrar " +
        "answers."
      );
  }
};

// For a relay the partner's invitation named, where the operator holds no
// relay-owner token to enroll with.
const CONSOLE_INVITATION_RELAY_KEY_REFUSED_REMEDIES = {
  "not-enrolled":
    "The relay came from your partner's invitation. Ask your partner to " +
    "enroll the exchange at its registrar, or to send a new invitation, then " +
    "try again.",
  "other-key":
    "The relay came from your partner's invitation. Ask your partner to have " +
    "the key it holds for this exchange replaced with the current one, or to " +
    "send a new invitation, then try again.",
} as const;

const OWN_RELAY_SETTINGS = {
  turn: "connection.turn",
  websocket: "connection.websocket_relay",
} as const;

const noDirectConnectionOpened = (
  relay: Exclude<
    FailureCauseOfKind<"no-direct-connection">["relay"],
    "left-out"
  >,
): string =>
  relay === "none"
    ? `${RELAY_GETS_ROUND_IT} Ask your partner to turn one on, then try ` +
      `again. If they cannot, ${OPEN_THE_RELAY_FIELDS} choose "Set a relay". ` +
      "They need no new invitation."
    : `Choose "${RELAY_CHECK_OPEN_LABEL}". If it fails, ` +
      `${OPEN_THE_RELAY_FIELDS} correct the relay. Otherwise, ask your ` +
      "partner to use a relay, then try again.";

// The relay check has a control on the inviter's screens alone. The accepting
// side turns on a relay first, as in the other apps, and the CLI takes a new
// invitation into the same alcove.yaml, relay included.
const noDirectConnection = (
  { relay }: FailureCauseOfKind<"no-direct-connection">,
  context: ConsoleRunContext,
): ConsoleFailureRemedy => {
  const { seat, openedConfiguration } = context;
  const title = NO_DIRECT_CONNECTION_TITLE;
  if (relay !== "left-out" && editsRelaysOnThePage(context))
    return {
      title,
      remedy: noDirectConnectionOpened(relay),
      freshInvitationBesideRetry: true,
    };
  // Follows the edit of alcove.yaml, after a comma.
  const useTheEdit =
    openedConfiguration !== undefined
      ? "then try again"
      : opensFilesHere(context)
        ? `then ${GO_BACK_TO_EDITING}`
        : DISCARD_AND_OPEN_THE_CONFIGURATION;
  if (relay === "turn" || relay === "websocket")
    return {
      title,
      remedy:
        (seat === "acceptor"
          ? "Run alcove relay check in your working folder. "
          : `Choose "${RELAY_CHECK_OPEN_LABEL}". `) +
        `If it fails, correct ${OWN_RELAY_SETTINGS[relay]} in alcove.yaml, ` +
        `${useTheEdit}. Otherwise, ask your partner to use a relay, then try ` +
        "again" +
        (seat === "acceptor" ? " or accept their new invitation." : "."),
      ...opensEditedFile(context),
    };
  const ownRelay =
    relay === "left-out"
      ? "add your relay's host to connection.allowed_relays in alcove.yaml"
      : `set connection.turn ${IN_WORKING_FOLDER_CONFIGURATION}`;
  return {
    title,
    remedy:
      (relay === "none" ? `${RELAY_GETS_ROUND_IT} ` : "") +
      (seat === "acceptor"
        ? `${upperFirst(ownRelay)}, ${useTheEdit}. Start ` +
          "when your partner does. If they send a new invitation, accept it " +
          "instead; it uses this relay."
        : `Ask your partner to ${relay === "none" ? "turn one on" : "use a relay"}, ` +
          "then try again. If they " +
          `cannot, ${ownRelay}, ${useTheEdit}. They need no ` +
          "new invitation."),
    ...opensEditedFile(context),
  };
};

// The run's settings came from a file of the operator's, opened or already in
// the working folder, rather than from the console's steps.
const usesOperatorsFile = ({
  openedConfiguration,
  keptConfiguration,
}: ConsoleRunContext): boolean =>
  openedConfiguration !== undefined || keptConfiguration === true;

// One wording for both installs: a native one has nothing to mount.
const CREATE_THE_FOLDER = "Create the folder (in a container, mount it)";

const folderMissingRemedy = (
  code: FailureCauseOfKind<"folder-missing">["code"],
  context: ConsoleRunContext,
): string => {
  if (!usesOperatorsFile(context))
    return code === "ENOENT"
      ? "Check that the shared folder is in place, and mounted if the " +
          "console runs in a container, then try again."
      : "Check that the shared folder is a folder rather than a file, " +
          "then try again.";
  if (code !== "ENOENT")
    return (
      `Correct the path ${IN_WORKING_FOLDER_CONFIGURATION} so it names a ` +
      `folder, then ${afterFileEdit(context)}.`
    );
  return context.openedConfiguration !== undefined
    ? `${CREATE_THE_FOLDER}, or correct its path ` +
        `${IN_WORKING_FOLDER_CONFIGURATION}, then try again.`
    : `${CREATE_THE_FOLDER}, then try again. If its path is wrong, ` +
        `correct it ${IN_WORKING_FOLDER_CONFIGURATION}, then ` +
        `${openTheFiles(context)}.`;
};

const partnerNeverArrived = (
  {
    channel,
    sharedName,
    ignoredHello,
  }: FailureCauseOfKind<"partner-never-arrived">,
  { thisSideNamed, deleteModeSweep, openedConfiguration }: ConsoleRunContext,
): ConsoleFailureRemedy => {
  if (sharedName === true)
    return {
      title: SHARED_NAME_TITLE,
      remedy:
        ignoredHello === undefined
          ? SHARED_NAME_REMEDY
          : `${SHARED_NAME_REMEDY} ${IGNORED_HELLO_REMEDY}`,
    };
  const check = `${sharedLocationCheck(channel)} `;
  if (ignoredHello !== undefined)
    return {
      title: IGNORED_HELLO_TITLE,
      remedy: check + IGNORED_HELLO_REMEDY,
    };
  const names =
    thisSideNamed === true && channel !== "webrtc"
      ? `${SET_NAMES_DIFFER_CLAUSE} `
      : "";
  const swept =
    deleteModeSweep === true && channel !== "webrtc"
      ? `${BOTH_SWEPT_LINE} `
      : "";
  // A run the console set up uses the secret its invitation just made, so
  // only an opened file's key file can be an older copy.
  const olderKeyFile =
    channel === "webrtc" && openedConfiguration?.keyStoreNamed === false
      ? ` ${OLDER_KEY_FILE_NO_SHOW_REMEDY}`
      : "";
  return {
    title: "Your partner did not arrive",
    remedy: swept + check + names + WAIT_SETTING + olderKeyFile,
  };
};

/**
 * The title and remedy for each cause kind; `undefined` binds a kind whose
 * failure the console states in other copy of its own.
 */
const CONSOLE_FAILURE_REMEDIES: {
  readonly [K in FailureCauseKind]:
    | ((
        cause: FailureCauseOfKind<K>,
        context: ConsoleRunContext,
      ) => ConsoleFailureRemedy)
    | undefined;
} = {
  "partner-never-arrived": partnerNeverArrived,
  "folder-missing": ({ code }, context) => ({
    title: "The shared folder is not available",
    remedy: folderMissingRemedy(code, context),
    ...(usesOperatorsFile(context) ? opensEditedFile(context) : {}),
  }),
  "relay-registrar-unreachable": (cause) => ({
    title: "The relay registrar could not be reached",
    remedy: relayRegistrarUnreachableRemedy(cause),
  }),
  // Met only before the run connects: one a completed run could not make is a
  // warning, which holds no cause.
  "relay-key-not-registered": (cause, context) => ({
    title: RELAY_KEY_NOT_REGISTERED_TITLE,
    remedy: relayKeyNotRegisteredRemedy(cause, context),
    ...(cause.failure !== "request-refused"
      ? {}
      : editsRelaysOnThePage(context)
        ? { freshInvitationBesideRetry: true as const }
        : opensEditedFile(context)),
  }),
  "partner-stopped-responding": () => ({
    title: PARTNER_STOPPED_RESPONDING_TITLE,
    remedy: PARTNER_STOPPED_RESPONDING_REMEDY,
  }),
  "set-over-limit": (cause) => ({
    title: tooLargeFailureTitle(
      cause.limit === "uncounted"
        ? { setUncounted: true }
        : cause.limit === "partner-ceiling"
          ? { tooLargeBound: "partner-ceiling" }
          : {},
    ),
    remedy: setOverLimitRemedy(cause),
  }),
  "single-pass-over-limit": (cause) => ({
    title:
      cause.limit === "distinct-values"
        ? tooLargeFailureTitle({})
        : "This exchange is too large to try all keys at once",
    remedy: singlePassOverLimitRemedy(cause),
  }),
  "matches-over-limit": () => ({
    title: "This exchange found more matches than it can send",
    remedy: MATCHES_OVER_LIMIT_REMEDY,
  }),
  "shared-secret-unusable": ({ problem }) => ({
    title:
      problem === "expired"
        ? "This invitation can no longer be used"
        : "This invitation's shared secret is not valid",
    remedy: NEW_INVITATION_STEP,
  }),
  "key-file-unusable": keyFileUnusable,
  // Stated by the failed partner check's own copy (runFailure.ts).
  "partner-not-verified": undefined,
  "partner-stopped-at-matching": () => ({
    title: PARTNER_STOP_AT_MATCHING_START_TITLE,
    remedy: PARTNER_STOPPED_AT_MATCHING_REMEDY,
  }),
  "partner-refused-certificate": ({ certificate }, { seat = "inviter" }) =>
    certificate === "absent"
      ? {
          title: "Your partner signs receipts",
          remedy:
            `To sign too, ${consoleStartOverStep(seat, RUN_SIGNED)}. Or ask ` +
            "your partner to stop signing receipts for this exchange, then " +
            `${consoleStartOverStep(seat)}.`,
        }
      : {
          title: "Your partner has a different fingerprint for you",
          remedy:
            "If you still have the key they pinned, " +
            `${consoleStartOverStep(seat, PICK_PINNED_IDENTITY)}. If you ` +
            "changed signing keys, their run stopped too and shows them " +
            "the fingerprint you presented: check it with them (it is under " +
            "'Your fingerprint'), and once they trust it on their side, " +
            "choose Try again.",
        },
  "message-write-unconfirmed": () => ({
    title: "A message may or may not have reached your partner",
    remedy: CLEAN_DIRECTORY_RESTART_REMEDY,
  }),
  "shared-name-at-entry": (cause, context) => ({
    title: "Files from an earlier run may be in the folder",
    remedy: `${leftoverFilesStep(cause, context)} ${sameNameAfterLeftoverStep(CHANGE_THIS_NAME)}`,
  }),
  "other-run-files-at-entry": (cause, context) => ({
    title: "Files from another run are in the way",
    remedy: leftoverFilesStep(cause, context),
    connectionMayResolve: true,
  }),
  // A swept run's is consoleSweptHandshakeTimeout's.
  "key-exchange-timed-out": ({ atInactivityLimit, unconfirmedHello }) => ({
    title: HANDSHAKE_TIMEOUT_TITLE,
    remedy: inactivityRemedy({
      wait: "key-exchange",
      ...(atInactivityLimit === true ? { limit: "setting" } : {}),
      ...(unconfirmedHello === true ? { unconfirmedHello } : {}),
    }),
  }),
  "inactivity-limit-reached": (cause) => ({
    title: INACTIVITY_LIMIT_TITLES[cause.wait],
    remedy: inactivityRemedy(cause),
  }),
  "rename-refused": () => ({
    title: RENAME_REFUSED_TITLE,
    remedy:
      "If the server does not allow renames, turn on " +
      `"${WRITE_WITHOUT_RENAMING_LABEL}" under "${EXCHANGE_FILES_HEADING}", ` +
      "then try again.",
  }),
  "unread-messages-over-limit": () => ({
    title: UNREAD_MESSAGES_OVER_LIMIT_TITLE,
    remedy: UNREAD_MESSAGES_OVER_LIMIT_REMEDY,
  }),
  "coordination-server-connection-failed": () => ({
    title: COORDINATION_SERVER_CONNECTION_FAILED_TITLE,
    remedy: COORDINATION_SERVER_CONNECTION_FAILED_REMEDY,
  }),
  "role-taken": () => ({
    title: "Another connection holds this side's role",
    remedy:
      "Stop any other run of this exchange on this side, and check with " +
      "your partner that one of you created the invitation and the other " +
      "accepted it, then try again.",
  }),
  "coordination-key-refused": (_cause, context) => ({
    title: "The coordination server refused the API key",
    remedy: usesOperatorsFile(context)
      ? `Set connection.server.key ${IN_WORKING_FOLDER_CONFIGURATION} to ` +
        "the API key this coordination server takes, then " +
        `${afterFileEdit(context, "start over")}.`
      : context.seat === "acceptor"
        ? // The accepting console takes the server the invitation names.
          "Ask your partner for an invitation that names " +
          `${USABLE_COORDINATION_SERVER}. Before you accept it, ` +
          `${moveOutOfWorkingFolderStep()}.`
        : `Start over, ${moveOutOfWorkingFolderStep()}, set ` +
          `${USABLE_COORDINATION_SERVER}, then create a fresh invitation.`,
    ...(usesOperatorsFile(context) ? opensFilesAgain(context) : {}),
  }),
  "coordination-certificate-unverified": ({ check }) => ({
    title:
      check === "failed"
        ? "The coordination server's certificate was not trusted"
        : COORDINATION_SERVER_CONNECTION_FAILED_TITLE,
    remedy:
      check === "failed"
        ? `${consoleInterceptedTlsStep("this network")}; otherwise ask ` +
          "whoever runs the coordination server to check that its " +
          "certificate is current and issued for its address."
        : `${consoleInterceptedTlsStep("a proxy on this network")}; ` +
          "otherwise check that this computer can reach the coordination " +
          "server, then try again.",
  }),
  "partner-left-before-start": () => ({
    title: "Your partner left before the exchange started",
    remedy: PARTNER_LEFT_BEFORE_START_REMEDY,
  }),
  "partner-connection-closed": () => ({
    title: PARTNER_CONNECTION_CLOSED_TITLE,
    remedy: PARTNER_CONNECTION_CLOSED_REMEDY,
  }),
  "no-direct-connection": noDirectConnection,
  // The console's cards set no provider TURN key: a run reaches one only
  // from an alcove.yaml it opened or kept.
  "turn-key-refused": ({ provider, status }, context) => ({
    title: turnKeyRefusedTitle(provider),
    remedy:
      status === 404
        ? `Check that the key_id ${IN_WORKING_FOLDER_CONFIGURATION} is the ` +
          `id of a TURN key in your ${TURN_PROVIDER_NAMES[provider]} ` +
          `account, then ${afterFileEdit(context)}.`
        : `Check that the api_token ${IN_WORKING_FOLDER_CONFIGURATION}, or ` +
          "the file it names, holds the API token of the TURN key set as " +
          `key_id there, then ${afterFileEdit(context)}.`,
    ...opensEditedFile(context),
  }),
  "turn-credential-not-minted": (cause) => ({
    title: turnCredentialNotMintedTitle(cause.provider),
    remedy: turnCredentialNotMintedRemedy(cause),
  }),
  "relay-key-refused": ({ state, relaySource }) => ({
    title: RELAY_KEY_REFUSED_TITLE,
    remedy:
      relaySource === "invitation" && state !== "other-key-after-rotation"
        ? CONSOLE_INVITATION_RELAY_KEY_REFUSED_REMEDIES[state]
        : CONSOLE_RELAY_KEY_REFUSED_REMEDIES[state],
  }),
  "relay-proof-expired": (cause) => ({
    title: RELAY_PROOF_EXPIRED_TITLE,
    remedy: relayProofExpiredRemedy(cause),
  }),
  "relay-connection-failed": (cause) => ({
    title: RELAY_CONNECTION_FAILED_TITLE,
    remedy: ownRelayTakesNoMessage(cause)
      ? "Ask whoever runs the relay if this exchange's WebSocket relay url " +
        "is right, then try again."
      : relayConnectionFailedRemedy(cause),
  }),
  "partner-channel-not-reliable": () => ({
    title: PARTNER_CHANNEL_NOT_RELIABLE_TITLE,
    remedy: PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
  }),
  // A connection the console authors is saved with the server's key, so only
  // an opened or kept alcove.yaml reaches this.
  "sftp-host-key-not-pinned": (_cause, context) => ({
    title: "The SFTP server's key is not saved",
    ...opensFilesBesideRetry(context),
    remedy:
      `${upperFirst(openTheFiles(context))}. On the Review & create step, ` +
      `choose "${EDIT_CONNECTION_LABEL}", then "${READ_FINGERPRINT_LABEL}". ` +
      "Confirm the fingerprint with the server's administrator before you " +
      "use it, then start the exchange.",
  }),
  // The command-line tool runs with no terminal here, so it never asks
  // whether to trust a key, and reads none to ask about.
  "sftp-host-key-not-trusted": undefined,
  "sftp-host-key-not-read": undefined,
  "sftp-host-key-changed": (_cause, context) => ({
    title: "The SFTP server's key does not match",
    remedy: takesTheFilesConnection(context)
      ? "Confirm the new fingerprint with whoever runs the server before " +
        "you accept it. If the server's administrator confirms the key was " +
        "changed, set host_key_fingerprint " +
        `${IN_THE_FILES_CONNECTION} to the new fingerprint, then ` +
        `${openTheFiles(context)}.`
      : wayBackReachesConnection(context)
        ? "Confirm the new fingerprint with whoever runs the server before " +
          "you accept it. If the server's administrator confirms the key was " +
          "changed, enter the new fingerprint in the SFTP connection, then " +
          "run the exchange again."
        : "Confirm the new fingerprint with whoever runs the server before " +
          "you accept it. If the server's administrator confirms the key was " +
          `changed, ${openTheFilesAndEdit(context)} and enter the new ` +
          "fingerprint.",
    ...opensFilesAgain(context),
  }),
  "sftp-server-not-ssh": (cause, context) => {
    const title = "The SFTP server did not identify itself";
    if (cause.answer === "closed-unanswered")
      return {
        title,
        remedy:
          "The usual cause is a firewall that admits only listed addresses: " +
          "ask whoever administers the server whether this computer's " +
          "address may reach the SFTP port, then try again.",
      };
    return {
      title,
      ...checkThenRetryOrChange(
        `Check the host and port ${inTheRunsConnection(context)}, and that ` +
          "no proxy stands in front of the server",
        context,
      ),
    };
  },
  "sftp-connections-refused": () => ({
    title: SFTP_CONNECTIONS_REFUSED_TITLE,
    remedy: SFTP_CONNECTIONS_REFUSED_REMEDY,
  }),
  "sftp-sessions-cut-off": () => ({
    title: SFTP_SESSIONS_CUT_OFF_TITLE,
    remedy: SFTP_SESSIONS_CUT_OFF_REMEDY,
  }),
  "sftp-server-unreachable": ({ failure }, context) => ({
    title: "The SFTP server could not be reached",
    ...checkThenRetryOrChange(
      failure === "name-not-resolved"
        ? `Check the spelling of the host name ${inTheRunsConnection(context)}, ` +
            "and that this computer can look it up"
        : `Check the host and port ${inTheRunsConnection(context)}, and that ` +
            "this computer's network lets it connect there",
      context,
    ),
  }),
  "sftp-sign-in-refused": ({ credential }, context) => ({
    title: SFTP_SIGN_IN_REFUSED_TITLE,
    remedy: takesTheFilesConnection(context)
      ? `Check ${sftpSignIn(credential, context)}. Once they are correct, ` +
        `${openTheFiles(context)}. Running the exchange again ` +
        "unchanged is refused the same way."
      : wayBackReachesConnection(context)
        ? `Check ${sftpSignIn(credential, context)}, then run the exchange ` +
          "again. Running it again unchanged is refused the same way."
        : `Check ${sftpSignIn(credential, context)}. ` +
          `${toChangeTheConnection(context)} Running the exchange again unchanged ` +
          "is refused the same way.",
    ...opensFilesAgain(context),
  }),
  "sftp-sign-in-unfinished": ({ credential }, context) => ({
    title: SFTP_SIGN_IN_REFUSED_TITLE,
    remedy:
      `Check ${sftpSignIn(credential, context)} before you run the exchange ` +
      "again: a server can refuse a wrong one this way, and repeats can " +
      "lock the account." +
      (takesTheFilesConnection(context)
        ? ` Once they are correct, ${openTheFiles(context)}. If ` +
          "it stops here again, ask the server's administrator why."
        : (wayBackReachesConnection(context)
            ? ""
            : ` To run it again, ${runAgainOrChange(context)}`) +
          " If they are correct and it stops here again, ask the server's " +
          "administrator why."),
    ...opensFilesAgain(context),
  }),
  "sftp-folder-missing": (_cause, context) => ({
    title: SFTP_FOLDER_UNUSABLE_TITLE,
    remedy:
      "Ask your partner or the server's administrator which folder to use. " +
      (takesTheFilesConnection(context)
        ? `Correct it ${IN_THE_FILES_CONNECTION} ` +
          `or have it created, then ${openTheFiles(context)}.`
        : wayBackReachesConnection(context)
          ? "Correct it in the SFTP connection or have it created, then run " +
            "the exchange again."
          : `Have it created if it is missing, then ${runAgainOrChange(context)}`),
    ...opensFilesAgain(context),
  }),
  "sftp-key-exchange-unsupported": () => ({
    title: "The SFTP server's key exchange is not supported here",
    remedy:
      "Ask the server's administrator to enable an ECDH or Diffie-Hellman " +
      "group exchange, then try again.",
  }),
  // Raised only by the browser's SFTP transport.
  "sftp-connect-timed-out": undefined,
  "sftp-lock-file-not-created": () => ({
    title: SFTP_LOCK_FILE_NOT_CREATED_TITLE,
    remedy: SFTP_LOCK_FILE_NOT_CREATED_REMEDY,
  }),
  "exchange-file-not-regular": () => ({
    title: "A file in the shared folder is not a regular file",
    remedy: "Remove it from the shared folder, then try again.",
  }),
  "file-handling-mismatch": (cause, context) => ({
    title: SFTP_FILE_HANDLING_MISMATCH_TITLE,
    ...(cause.setting === "retain-files"
      ? keptFilesMismatchRemedy(cause, context)
      : {
          remedy:
            `Set "${LOCKLESS_RENDEZVOUS_LABEL}" under ` +
            `"${EXCHANGE_FILES_HEADING}" the way your partner's run sets it, ` +
            "then try again.",
        }),
  }),
  // The console's command-line tool writes its result to the working folder,
  // never to stdout.
  "result-not-delivered": undefined,
  // The console states every lost write itself, over the CLI's report
  // (runFailure.ts).
  "result-file-not-written": undefined,
  // A run that stopped on a terms change is told from the event's
  // `termsChange` field, in the console's own words (runFailure.ts).
  "terms-change-not-taken": undefined,
  // The console's command-line tool asks no question, so it takes the
  // partner's declared columns without one.
  "payload-columns-declined": undefined,
  "payload-columns-not-recorded": (_cause, { openedConfiguration }) => ({
    title: "Your partner's columns could not be saved",
    remedy:
      openedConfiguration !== undefined
        ? "Make your working folder's alcove.yaml writable, or list the " +
          "columns you expect under linkage_terms.payload.receive in that " +
          "file yourself, then try again."
        : "Make your working folder's alcove.yaml writable, then try again.",
  }),
  "memory-shortfall": consoleMemoryShortfall,
  "matching-column-blank": consoleMatchingColumnBlank,
  // The command-line tool states it on stderr after a completed run, never
  // on its terminal event.
  "final-message-unconfirmed": undefined,
};

/**
 * The console's account of a run that failed on `cause`: the catalog's sentence
 * stating what happened, followed by the console's remedy; `undefined` for a
 * kind {@link CONSOLE_FAILURE_REMEDIES} binds to none.
 */
export function consoleFailureForCause(
  cause: FailureCause,
  context: ConsoleRunContext = {},
):
  | {
      title: string;
      message: string;
      freshInvitationBesideRetry?: true;
      connectionMayResolve?: true;
      opensFilesAgain?: true;
    }
  | undefined {
  const remedyFor = CONSOLE_FAILURE_REMEDIES[cause.kind] as
    | ((c: FailureCause, ctx: ConsoleRunContext) => ConsoleFailureRemedy)
    | undefined;
  if (remedyFor === undefined) return undefined;
  const { remedy, ...copy } = remedyFor(cause, context);
  return { ...copy, message: `${failureCauseSentence(cause)} ${remedy}` };
}

/**
 * The console's account of a key-exchange handshake timeout on a filedrop or
 * SFTP run that cleared leftover files in delete mode, recognized by the
 * event's catalog cause, `cause`; undefined for any other failure or run. The
 * side that entered first in a both-swept collision gets the line here.
 */
export function consoleSweptHandshakeTimeout(
  cause: FailureCause | undefined,
  {
    channel,
    deleteModeSweep,
  }: {
    readonly channel: string | undefined;
    readonly deleteModeSweep: boolean;
  },
): { title: string; message: string } | undefined {
  if (
    !deleteModeSweep ||
    (channel !== "filedrop" && channel !== "sftp") ||
    cause?.kind !== "key-exchange-timed-out"
  )
    return undefined;
  // The partner had already reached the shared location, so the step names
  // syncing or the connection, not the location.
  const step =
    channel === "filedrop"
      ? "Otherwise, check that the shared folder is in place and syncing, then try again."
      : `Otherwise this is usually ${TEMPORARY_CONNECTION_PROBLEM}, so try again.`;
  return {
    title: HANDSHAKE_TIMEOUT_TITLE,
    message: `Your partner did not answer in time. ${BOTH_SWEPT_LINE} ${step}`,
  };
}
