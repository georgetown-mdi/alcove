import {
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  SAVE_AND_MAKE_TERMS_UPDATE_LABEL,
  SAVE_AND_MAKE_TERMS_UPDATE_STEP,
} from "@psi/termsUpdateLabels";
import { CREATE_INVITATION_LABEL } from "@psi/inviterModel";
import { commonIdColumnNotStated } from "@psi/authoring/advancedInvite";
import { receiptsWithField } from "@psi/receiptsModel";
import { runsInPlace } from "@alcove/console-job-api/intentSchemas";
import { sftpServerIdentity } from "@alcove/console-job-api/jobCreateRefusal";

import {
  HELD_TERMS_SETTINGS,
  authoringStateFromDocument,
  termsSettingsWithNoControl,
} from "./loadedConfig";
import { editedSftpServer, passphraseChosen } from "./sftpConnectionForm";
import { OPENED_SHARED_FOLDER_EXPOSURE } from "./filedropRendezvousChoice";
import { OTHER_SETTINGS_HEADING } from "./otherSettingsModel";

import type {
  ConfigurationCheck,
  ConfigurationProblem,
} from "@psi/jobClient/configurationCheckClient";
import type {
  ConfigurationHandBackAnswer,
  MountedConfigurationAnswer,
} from "@psi/jobClient/mountedConfigClient";
import type {
  DisclosedOwnRelay,
  DisclosedSftpServer,
  InPlaceSigningIdentity,
  OpenedChannel,
  SavedSftpConnection,
} from "@alcove/console-job-api/disclosedConfiguration";
import type {
  ReceiptsDraft,
  ReceiptsPartnerFingerprint,
} from "@psi/receiptsModel";
import type { CheckWarning } from "@alcove/cli-contract";
import type { LoadedAuthoringState } from "./loadedConfig";
import type { RefusedSftpServer } from "@alcove/console-job-api/jobCreateRefusal";
import type { SftpConnectionFormValues } from "./sftpConnectionForm";
import type { SharedSigningKeysAnswer } from "@psi/jobClient/signingIdentityClient";
import type { WebRTCEndpoint } from "@alcove/exchange-file/invitation";

/**
 * The console's offer to open the command-line configuration sitting in its
 * mounted working folder, as a value: what the control shows, what the operator
 * is told beside it, and the authoring state a successful load hands the
 * screen. No React and no I/O -- the fetch runs in the screen and reports its
 * answer here.
 *
 * Every notice names settings only, as the file spells them, but for a common ID
 * field with no column chosen and a matching key the input file cannot supply,
 * each named for the operator to find it. A
 * setting's value can be a credential, which is why the server names rather than
 * sends the two lists ({@link ../jobs/configLoad}), and nothing here reverses
 * that.
 *
 * An opened configuration runs in place: the run saves the steps into its
 * file and runs that file with the key file beside it, as `alcove exchange`
 * does in the working folder, with the connection the file names.
 */

/** What the load control shows. */
export type MountedConfigurationState =
  /** Nothing read yet: the control offers the load. */
  | { status: "unread" }
  /** A read is in flight; `reopened` is the open configuration it reads
   * again. */
  | { status: "reading"; reopened?: OpenedConfiguration }
  /** The mount holds no configuration, so authoring starts from an empty form. */
  | { status: "absent" }
  /** The read did not answer, and the offer stands so the operator can retry. */
  | { status: "unavailable" }
  /** The configuration is open, and these are the notices beside it.
   * `channel` is the channel the file states, the only one the review step
   * offers while it is open. `notApplied` names the settings the operator's own input file could
   * not supply and `notCovered` the settings whose own column set does not
   * reach every column that file has, both settled once the held terms reach
   * it, as is `keysNotSupplied`, the matching keys that file's columns cannot
   * supply ({@link keysNotSuppliedNotice}). `runsInPlace` is a file the console runs in place
   * ({@link OPENED_EXCHANGE_RUNS_IN_PLACE}), `sftpServer` the SFTP server an
   * sftp one names, `signalingServer` the
   * coordination server address a webrtc one names, `relayTurnUrls` the TURN urls
   * its run relays through, `ownRelay` the relays it names of its own, which
   * the review step edits, and `allowedRelays` its
   * `connection.allowed_relays`, which the review step shows and
   * `OtherSettingsCard` edits, `relayCredentialMinted` that the run mints a
   * credential for its own `turn` entries ({@link RELAY_OWNER_ENROLLMENT_NOTICE}), and
   * `inPlaceSigningIdentity` the identity file it signs with, where it names
   * one ({@link inPlaceSigningIdentityShown}). `relayEnrollment` is a file
   * naming `connection.relay_registrar` ({@link RELAY_ENROLLMENT_NOTICE}).
   * `check` is what `alcove check` last found in the file, absent until it
   * first answers ({@link keyFileFault}, `configurationCheck.ts`), and
   * `warningsBeforeWrite` the settings a run does not use as the check before
   * the console's last write named them ({@link withRewrittenFile}).
   * `sharedFolderHoldsWorkingFolder` is a
   * filedrop file one of whose shared folders is or holds the working folder
   * ({@link openedSharedFolderHoldsWorkingFolder}), and
   * `sharedFolderHoldsKeyFolder` one that is or holds the folder of the
   * console's default signing key
   * ({@link openedSharedFolderHoldsKeyFolder}). `partnerFingerprint` is the file's
   * `signing.partner_fingerprint` ({@link openedPartnerFingerprint}).
   * `warnings`, `inlineCredentials` and `consoleOwnedCredentials` are the
   * credential fields {@link credentialWarningNotice},
   * {@link inlineCredentialNotice} and {@link consoleOwnedCredentialNotice}
   * name. `unreadableCredentials` are the credential fields naming a file the
   * run cannot read, and `suppliedCredentials` those the console holds a
   * credential for ({@link credentialsToSupply}). */
  | {
      status: "opened";
      channel: OpenedChannel;
      carriedThrough: Array<string>;
      warnings: Array<string>;
      inlineCredentials?: Array<string>;
      consoleOwnedCredentials?: Array<string>;
      unreadableCredentials?: Array<string>;
      suppliedCredentials?: Array<string>;
      relayEnrollment?: true;
      check?: ConfigurationCheck;
      warningsBeforeWrite?: ReadonlyArray<CheckWarning>;
      sharedFolderHoldsWorkingFolder?: true;
      sharedFolderHoldsKeyFolder?: true;
      runsInPlace?: true;
      sftpServer?: DisclosedSftpServer;
      signalingServer?: string;
      relayTurnUrls?: Array<string>;
      ownRelay?: DisclosedOwnRelay;
      allowedRelays?: Array<string>;
      relayCredentialMinted?: true;
      inPlaceSigningIdentity?: InPlaceSigningIdentity;
      notApplied?: Array<string>;
      notCovered?: Array<string>;
      keysNotSupplied?: Array<string>;
      partnerFingerprint?: string;
    }
  /** The console refused the file, in the words the read answered with. */
  | { status: "refused"; error: string };

/** The open configuration's own state. */
type OpenedConfiguration = Extract<
  MountedConfigurationState,
  { status: "opened" }
>;

/** The state the offer starts in, before any read. */
export const MOUNTED_CONFIGURATION_UNREAD: MountedConfigurationState = {
  status: "unread",
};

/** The control's label, naming the folder rather than a path: the browser is
 * never shown one inside the container. */
export const OPEN_CONFIGURATION_LABEL = "Open configuration in my folder";

/** The label of the control that opens the configuration again: on a stopped
 * run it then leaves the run for the review step, and on that step it stands
 * where the file changed since it was opened, or could not be opened. */
export const REOPEN_CONFIGURATION_LABEL = "Go back to editing";

/** What a save says where it sent nothing because the console may hold another
 * file than the steps show. */
export const SAVE_OVER_OTHER_FILE_MESSAGE =
  "These steps may not show what alcove.yaml holds, so nothing was saved. " +
  `Choose "${REOPEN_CONFIGURATION_LABEL}" to read it again. Changes on the ` +
  "steps that are not saved are lost.";

/** What {@link REOPEN_CONFIGURATION_LABEL} does on a stopped run. */
export const REOPEN_CONFIGURATION_HINT =
  "Reads alcove.yaml again, with any changes you made in it. Changes on the " +
  "steps that are not saved are lost. Your input file stays chosen.";

/** How a stopped run takes an edited `alcove.yaml` on the screen that offers
 * {@link REOPEN_CONFIGURATION_LABEL}, as the start of a clause. */
export const GO_BACK_TO_EDITING = `choose "${REOPEN_CONFIGURATION_LABEL}"`;

/** How a stopped run of an invitation the console created or accepted takes an
 * edited `alcove.yaml`, which its retry is refused over, on a page without
 * {@link GO_BACK_TO_EDITING}. The run holds the console's one exchange until
 * it is discarded, so a start before that returns to it. The discard leaves
 * `alcove.yaml` and `.alcove.key` in place. */
export const DISCARD_AND_OPEN_THE_CONFIGURATION =
  "discard this run on the start page, choose Create an invitation there, " +
  `and choose "${OPEN_CONFIGURATION_LABEL}"`;

/** The way back to the exchange set up in the working folder from a page or a
 * run the console no longer holds, as the start of a clause. */
export const OPEN_THE_CONFIGURATION_FROM_THE_START_PAGE =
  "choose Create an invitation on the start page, then " +
  `"${OPEN_CONFIGURATION_LABEL}"`;

/** What the control says while nothing has been read. */
export const OPEN_CONFIGURATION_INVITATION =
  "If you already run this exchange with Alcove on the command line, open " +
  "its alcove.yaml from your working folder and every step below starts " +
  "from it.";

/** What the control says for a mount holding no configuration. Not a fault: a
 * console whose operator has authored nothing yet is the ordinary first run. */
export const NO_CONFIGURATION_IN_FOLDER =
  "There is no alcove.yaml in your working folder, so this exchange is " +
  "authored here from the start.";

/** What the control says for a read that did not answer. */
export const CONFIGURATION_READ_UNAVAILABLE =
  "The console could not read your working folder. Nothing below has " +
  "changed; try opening the configuration again.";

/** What the control says once an invitation is minted from terms the console
 * already holds: the load fills the steps below it, and those are sealed, so
 * the offer is withheld rather than shown as a read that would change nothing. */
export const CONFIGURATION_LOAD_SEALED =
  "This exchange's invitation is already created. Start a new exchange to " +
  "open a configuration.";

/** What the review and run steps say for a run of the opened configuration:
 * it uses the key file beside that configuration, so no invitation is sent. */
export const OPENED_EXCHANGE_CONTINUES =
  "This run continues the exchange your alcove.yaml set up, under the " +
  ".alcove.key beside it. No new invitation is made: your partner runs " +
  "their side of this exchange too.";

/** What the review step says for a run of an opened configuration it runs in
 * place. */
export const OPENED_EXCHANGE_RUNS_IN_PLACE =
  "Starting the exchange first saves any change on these steps to " +
  "alcove.yaml in your working folder, keeping the file's comments. The run " +
  "then uses alcove.yaml and the .alcove.key beside it, as alcove exchange " +
  "does in that folder. No new invitation is made: your partner runs their " +
  "side of this exchange too.";

/** What the review step says under the coordination server and relay of an
 * opened configuration it runs in place. */
export const OPENED_SIGNALING_SERVER_NOTE =
  "From your alcove.yaml: the run connects through the coordination server " +
  "and any relay the file names. To change the server or the allowed relays, " +
  `open ${OTHER_SETTINGS_HEADING} below. To change a relay an accepted ` +
  "invitation named, edit connection.invitation_relay in alcove.yaml, then " +
  "open the configuration again.";

/** What the review step says under the SFTP server of an opened sftp
 * configuration it runs in place. */
export const OPENED_SFTP_SERVER_NOTE =
  "From your alcove.yaml: the run connects to this SFTP server and signs in " +
  "with the credential the file names.";

/** What the review step says under that server while the operator's edit of it
 * is not yet saved. */
export const OPENED_SFTP_SERVER_EDITED_NOTE =
  "Your changes to this connection are not in alcove.yaml yet. Starting the " +
  "exchange saves them, or choose Save changes to alcove.yaml.";

/** What the review step says under the relays of an opened webrtc
 * configuration while the operator's edit of them is not yet saved. */
export const OPENED_RELAY_EDITED_NOTE =
  "Your relay changes are not in alcove.yaml yet. Starting the exchange " +
  "saves them, or choose Save changes to alcove.yaml.";

/** What the review step says of an opened configuration run in place whose
 * `connection.allowed_relays` lists no relay. */
export const OPENED_NO_ALLOWED_RELAYS =
  "Allowed relays: none, so the run uses no relay server.";

/** What the review step says after an opened configuration's allowed relays
 * where it lists some. */
export const OPENED_ALLOWED_RELAYS_ONLY =
  "The run uses only relay servers on this list.";

/** The channel the opened configuration states, or undefined for any other
 * state. */
export function openedChannel(
  state: MountedConfigurationState,
): OpenedChannel | undefined {
  return state.status === "opened" ? state.channel : undefined;
}

/** Whether the opened configuration runs in place. */
export function opensInPlace(state: MountedConfigurationState): boolean {
  return state.status === "opened" && state.runsInPlace === true;
}

/** The coordination server address an opened configuration run in place
 * names, or undefined for any other state. */
export function openedSignalingServer(
  state: MountedConfigurationState,
): string | undefined {
  return state.status === "opened" && state.runsInPlace === true
    ? state.signalingServer
    : undefined;
}

/** Whether a shared folder an opened filedrop configuration run in place
 * names is or holds the working folder, as the console judged it on the
 * open; false for any other state. */
export function openedSharedFolderHoldsWorkingFolder(
  state: MountedConfigurationState,
): boolean {
  return (
    state.status === "opened" &&
    state.runsInPlace === true &&
    state.sharedFolderHoldsWorkingFolder === true
  );
}

/** {@link openedSharedFolderHoldsWorkingFolder} for the folder of the
 * console's default signing key, which can be the signing folder. */
export function openedSharedFolderHoldsKeyFolder(
  state: MountedConfigurationState,
): boolean {
  return (
    state.status === "opened" &&
    state.runsInPlace === true &&
    state.sharedFolderHoldsKeyFolder === true
  );
}

/** The SFTP server an opened sftp configuration run in place names, or
 * undefined for any other state. */
export function openedSftpServer(
  state: MountedConfigurationState,
): DisclosedSftpServer | undefined {
  return state.status === "opened" && state.runsInPlace === true
    ? state.sftpServer
    : undefined;
}

/** The TURN urls a run in place of the opened configuration relays through,
 * empty where it names none or for any other state. */
export function openedRelayTurnUrls(
  state: MountedConfigurationState,
): Array<string> {
  return state.status === "opened" && state.runsInPlace === true
    ? (state.relayTurnUrls ?? [])
    : [];
}

/** The relays the opened configuration run in place names of its own, or
 * undefined where it names none or for any other state. */
export function openedOwnRelay(
  state: MountedConfigurationState,
): DisclosedOwnRelay | undefined {
  return state.status === "opened" && state.runsInPlace === true
    ? state.ownRelay
    : undefined;
}

/** The `connection.allowed_relays` of the opened configuration run in place,
 * or undefined where it states none or for any other state. */
export function openedAllowedRelays(
  state: MountedConfigurationState,
): Array<string> | undefined {
  return state.status === "opened" && state.runsInPlace === true
    ? state.allowedRelays
    : undefined;
}

/**
 * The endpoint a run in place dials: the coordination server address the
 * opened configuration names, read as a URL. Undefined where there is none,
 * or it is not a `ws://` or `wss://` address with a host, and the review step
 * then starts no run.
 */
export function openedWebrtcEndpoint(
  address: string | undefined,
): WebRTCEndpoint | undefined {
  if (address === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (
    (url.protocol !== "wss:" && url.protocol !== "ws:") ||
    url.hostname === ""
  )
    return undefined;
  const host = url.hostname.startsWith("[")
    ? url.hostname.slice(1, -1)
    : url.hostname;
  return {
    channel: "webrtc",
    host,
    ...(url.port !== "" ? { port: Number(url.port) } : {}),
    path: url.pathname,
  };
}

/** What the review step says when the coordination server address an opened
 * configuration names cannot be read. */
export const OPENED_SIGNALING_SERVER_UNREADABLE = {
  title: "The console did not run your alcove.yaml",
  message:
    "The console cannot read the coordination server address in your " +
    "alcove.yaml (connection.server). Correct it in the file, then open the " +
    "configuration again.",
};

/** What Start says when a run of an opened sftp or filedrop file finds no
 * settings it can save into the file first, which the run waits for. */
export const OPENED_SETTINGS_UNREADY = {
  title: "The console did not run your alcove.yaml",
  message:
    "The console could not save these steps' settings into your " +
    "alcove.yaml, which it does before each run. Open the configuration " +
    "again, then start the run.",
};

/** The setting `alcove check` reports a problem of the key file at. */
export const KEY_FILE_SETTING = "key_store";

/** Why the `.alcove.key` beside an opened configuration refuses its run: none
 * is there, the file is not a key file Alcove can read, or a newer Alcove
 * wrote it. */
export type KeyFileFault = "absent" | "invalid" | "newer";

/** The key-file causes of `alcove check` that withhold the run. */
const KEY_FILE_FAULTS: Partial<
  Record<NonNullable<ConfigurationProblem["found"]>["cause"], KeyFileFault>
> = {
  fileMissing: "absent",
  notAFile: "invalid",
  fileUnreadable: "invalid",
  keyMalformed: "invalid",
  keyFormatNewer: "newer",
};

function keyFileFaultOf({
  setting,
  found,
}: ConfigurationProblem): KeyFileFault | undefined {
  return setting === KEY_FILE_SETTING && found !== undefined
    ? KEY_FILE_FAULTS[found.cause]
    : undefined;
}

/** Whether `problem` is one the run is withheld for, which
 * {@link keyFileNotice} states. */
export function withholdsTheRun(problem: ConfigurationProblem): boolean {
  return keyFileFaultOf(problem) !== undefined;
}

/** Why the key file beside the opened configuration refuses its run, as
 * `alcove check` found it, or undefined where it does not, or no check has
 * said so. */
export function keyFileFault(
  state: MountedConfigurationState,
): KeyFileFault | undefined {
  if (state.status !== "opened" || state.check?.status !== "checked")
    return undefined;
  return state.check.problems
    .map(keyFileFaultOf)
    .find((fault) => fault !== undefined);
}

/** The opened state with what `alcove check` found. Any other state is
 * returned unchanged. */
export function withConfigurationCheck(
  state: MountedConfigurationState,
  check: ConfigurationCheck,
): MountedConfigurationState {
  return state.status === "opened"
    ? { ...state, check, warningsBeforeWrite: undefined }
    : state;
}

/** The opened state once the console may have rewritten its file: a check that
 * found no problem says nothing of the rewritten file, so none has answered.
 * The problems and the unused settings one found stay until the next check
 * answers. Any other state is returned unchanged. */
export function withRewrittenFile(
  state: MountedConfigurationState,
): MountedConfigurationState {
  return state.status === "opened" &&
    state.check?.status === "checked" &&
    state.check.problems.length === 0
    ? {
        ...state,
        check: undefined,
        warningsBeforeWrite: state.check.warnings,
      }
    : state;
}

/** The open configuration `state` as `answer`, the console's reopening of it
 * after a save, states it, keeping what was settled of the operator's input
 * file and what `alcove check` last found. */
export function withReopenedFile(
  state: MountedConfigurationState,
  answer: Extract<MountedConfigurationAnswer, { kind: "opened" }>,
): MountedConfigurationState {
  const { state: reopened } = mountedConfigurationRead(answer);
  if (state.status !== "opened" || reopened.status !== "opened") return state;
  const {
    check,
    warningsBeforeWrite,
    notApplied,
    notCovered,
    keysNotSupplied,
  } = state;
  return {
    ...reopened,
    check,
    warningsBeforeWrite,
    notApplied,
    notCovered,
    keysNotSupplied,
  };
}

/** The title of the notice of a `.alcove.key` a newer Alcove wrote. */
export const NEWER_KEY_FILE_TITLE =
  "The .alcove.key in your folder was written by a newer version of Alcove";

/** What to do about a `.alcove.key` a newer Alcove wrote. */
export const NEWER_KEY_FILE_REMEDY =
  "Update Alcove, then open the configuration again.";

// The step for a key file that is not there, as a clause, and the step for one
// that cannot be read. The partner refuses the secret of an older copy.
const PUT_KEY_FILE_BACK =
  "Put that key file, not an older copy, back beside alcove.yaml";
const REPAIR_KEY_FILE =
  "Check that it is a regular file with read permission, and repair it if " +
  "its contents are damaged. Do not put an older copy in its place.";

/** The label of the control that closes an open configuration. */
export const CLOSE_CONFIGURATION_LABEL = "Close this configuration";

/** The step for an opened configuration whose key file is lost: a new
 * invitation made from the same `alcove.yaml`. `startingOver` is a run's
 * remedy, read away from the steps. */
export function newInvitationFromConfigurationStep(
  startingOver: boolean,
): string {
  const close = `choose "${CLOSE_CONFIGURATION_LABEL}"`;
  return (
    "make a new invitation for your partner to accept: " +
    (startingOver ? `start over, ${close} on the first step` : close) +
    `, then "${CREATE_INVITATION_LABEL}" on the Review & create step. It ` +
    "uses the settings in your alcove.yaml."
  );
}

/**
 * What the operator is told on opening a configuration whose `.alcove.key`
 * would refuse its run, or undefined where the key file is usable. Offers the
 * ways on: put back or repair the key file, run the configuration where it is,
 * or make a new invitation. A file a newer Alcove wrote is told only to update
 * Alcove.
 */
export function keyFileNotice(
  state: MountedConfigurationState,
): { title: string; message: string } | undefined {
  const fault = keyFileFault(state);
  if (fault === undefined) return undefined;
  if (fault === "newer")
    return { title: NEWER_KEY_FILE_TITLE, message: NEWER_KEY_FILE_REMEDY };
  const choice =
    "or, if the key file is somewhere else, run the configuration with " +
    "Alcove on the command line there.";
  if (fault === "absent")
    return {
      title: "Your folder has no .alcove.key for this configuration",
      message:
        "A run of this configuration continues the exchange it set up, " +
        "under the .alcove.key beside alcove.yaml, and there is none in your " +
        `folder. ${PUT_KEY_FILE_BACK} and open the configuration again, ` +
        `${choice} If the key file is lost, ` +
        newInvitationFromConfigurationStep(false),
    };
  return {
    title: "The .alcove.key in your folder cannot be read",
    message:
      "A run of this configuration continues the exchange it set up, under " +
      "the .alcove.key beside alcove.yaml, and that file is not a key file " +
      `Alcove can read. ${REPAIR_KEY_FILE} Then open the configuration ` +
      `again, ${choice} If you cannot repair it, move .alcove.key out of your ` +
      `folder and ${newInvitationFromConfigurationStep(false)}`,
  };
}

/** Whether a run of this exchange continues the exchange the opened
 * configuration set up, under the key file beside it. */
export function runsOpenedConfiguration(
  state: MountedConfigurationState,
): boolean {
  return state.status === "opened";
}

/** The partner fingerprint a run of this exchange holds from the opened
 * configuration: the file's `signing.partner_fingerprint`. */
export function openedPartnerFingerprint(
  state: MountedConfigurationState,
): ReceiptsPartnerFingerprint | undefined {
  if (state.status !== "opened" || state.partnerFingerprint === undefined)
    return undefined;
  return { fingerprint: state.partnerFingerprint, source: "configuration" };
}

/** The review step's start action for a run of the opened configuration. */
export const START_OPENED_EXCHANGE_LABEL = "Start exchange";

/** The review step's save of the opened configuration on its own. */
export const SAVE_CONFIGURATION_LABEL = "Save changes to alcove.yaml";

/** What the control says once a configuration is open. */
export const CONFIGURATION_OPENED =
  "Opened the configuration in your folder. Every step below starts from it, " +
  "and you can change anything before you run the exchange.";

/** How `alcove relay enroll` takes the relay-owner token, as each enrollment
 * step the console states says it. */
export const ENROLL_RELAY_TOKEN_STEP =
  "The command asks for the relay-owner token, or reads it from the first " +
  "line of standard input when there is no terminal.";

/** What the operator is told beside the load about a configuration naming
 * `connection.relay_registrar`. */
export const RELAY_ENROLLMENT_NOTICE =
  "If this exchange is not yet enrolled at your relay, enroll it before its " +
  "first run: after alcove invite or alcove accept has written its " +
  ".alcove.key, run alcove relay enroll in the folder holding alcove.yaml " +
  `and that key file. ${ENROLL_RELAY_TOKEN_STEP}`;

/** What the operator is told about a relay whose owner registers the key of
 * the exchange's shared secret: the relay accepts the run's minted credential
 * only once it holds that key, which changes after every run. */
export const RELAY_OWNER_ENROLLMENT_NOTICE =
  "Your relay accepts this exchange's connection only once it holds the key " +
  "derived from the exchange's shared secret. The key changes after every " +
  "run. Have your relay's owner register it before your partner connects.";

/**
 * Why the review step withholds its run control, or undefined where nothing
 * open withholds it: a configuration it runs in place whose key file would
 * refuse the run. The steps can still be saved back.
 */
export function runWithheldReason(
  state: MountedConfigurationState,
): string | undefined {
  if (!opensInPlace(state)) return undefined;
  const fault = keyFileFault(state);
  if (fault === "newer")
    return `${NEWER_KEY_FILE_TITLE}. ${NEWER_KEY_FILE_REMEDY}`;
  if (fault === undefined) return undefined;
  const step =
    fault === "absent"
      ? `${PUT_KEY_FILE_BACK} and open the configuration again`
      : `${REPAIR_KEY_FILE} Then open the configuration again`;
  return (
    "The console cannot run this configuration without a usable " +
    `.alcove.key beside it. ${step}, or save your changes to alcove.yaml.`
  );
}

/** The credential fields a run in place of the opened configuration cannot
 * read and the console holds no credential for, as the file spells them:
 * the ones the review step asks for. Empty for any other state. */
export function credentialsToSupply(
  state: MountedConfigurationState,
): Array<string> {
  if (state.status !== "opened" || state.runsInPlace !== true) return [];
  const supplied = state.suppliedCredentials ?? [];
  return (state.unreadableCredentials ?? []).filter(
    (setting) => !supplied.includes(setting),
  );
}

/** The credential fields of the opened configuration run in place whose file
 * the run cannot read, and those among them the console holds a credential
 * for, or undefined where there are none. */
export function openedUnreadableCredentials(
  state: MountedConfigurationState,
): { settings: Array<string>; supplied: Array<string> } | undefined {
  if (
    state.status !== "opened" ||
    state.runsInPlace !== true ||
    state.unreadableCredentials === undefined
  )
    return undefined;
  return {
    settings: state.unreadableCredentials,
    supplied: state.suppliedCredentials ?? [],
  };
}

/** The opened state with `supplied` as the fields the console holds a
 * credential for. Any other state is returned unchanged. */
export function withSuppliedCredentials(
  state: MountedConfigurationState,
  supplied: ReadonlyArray<string>,
): MountedConfigurationState {
  if (state.status !== "opened") return state;
  const { suppliedCredentials: _held, ...rest } = state;
  return supplied.length === 0
    ? rest
    : { ...rest, suppliedCredentials: [...supplied] };
}

/** The credential fields of `settings` that still stand once `edit` of the
 * SFTP connection is saved: a chosen credential replaces the file's primary one
 * and its passphrase, and a passphrase chosen alone the passphrase. */
function credentialsNotReplaced(
  settings: ReadonlyArray<string> = [],
  edit: Pick<SftpConnectionFormValues, "source" | "passphrase">,
): Array<string> {
  if (edit.source !== undefined) return [];
  return settings.filter(
    (setting) =>
      setting !== "connection.server.private_key_passphrase" ||
      !passphraseChosen(edit.passphrase),
  );
}

/**
 * The opened state with the unreadable credential fields that still stand once
 * `edit`, the pending change of its SFTP connection, is saved
 * ({@link credentialsNotReplaced}). What the review step asks for, and
 * withholds the run over, is read off this. Any other state is returned
 * unchanged.
 */
export function withPendingCredentials(
  state: MountedConfigurationState,
  edit: Pick<SftpConnectionFormValues, "source" | "passphrase"> | undefined,
): MountedConfigurationState {
  if (state.status !== "opened" || edit === undefined) return state;
  const { unreadableCredentials, ...rest } = state;
  const standing = credentialsNotReplaced(unreadableCredentials, edit);
  return standing.length === 0
    ? rest
    : { ...rest, unreadableCredentials: standing };
}

/** The opened state with the SFTP connection a save left in the file. Any
 * other state is returned unchanged. */
export function withSavedConnection(
  state: MountedConfigurationState,
  { server, ...credentials }: SavedSftpConnection,
): MountedConfigurationState {
  if (state.status !== "opened") return state;
  const {
    inlineCredentials: _inline,
    consoleOwnedCredentials: _consoleOwned,
    unreadableCredentials: _unreadable,
    suppliedCredentials: _supplied,
    ...rest
  } = state;
  return { ...rest, ...credentials, sftpServer: server };
}

/** Those of `settings`, credential fields of the file open with `sftpServer`,
 * for which the console keeps a credential it held for the run once a save has
 * written `edit`: none where the file then names another server
 * ({@link sftpServerIdentity}), and none for a field the save replaced. */
function credentialsHeldAfterSave(
  sftpServer: DisclosedSftpServer | undefined,
  edit: SftpConnectionFormValues,
  settings: ReadonlyArray<string> | undefined,
): Array<string> {
  const namesAnotherServer =
    sftpServer !== undefined &&
    sftpServerIdentity(sftpServer) !==
      sftpServerIdentity(editedSftpServer(sftpServer, edit));
  return namesAnotherServer ? [] : credentialsNotReplaced(settings, edit);
}

/** Whether the console drops a credential it can hold for a run of the opened
 * state once a save has written `edit` of its SFTP connection
 * ({@link credentialsHeldAfterSave}). */
export function saveDropsCredentials(
  state: MountedConfigurationState,
  edit: SftpConnectionFormValues,
): boolean {
  if (state.status !== "opened") return false;
  const { sftpServer, unreadableCredentials = [] } = state;
  return (
    credentialsHeldAfterSave(sftpServer, edit, unreadableCredentials).length <
    unreadableCredentials.length
  );
}

/** The opened state once a save wrote `edit` of its SFTP connection into a
 * file the console could not open again, so that no answer states the
 * connection, the credentials to warn of, or those the console still holds
 * ({@link credentialsHeldAfterSave}). Any other state is returned
 * unchanged. */
export function withWrittenSftpEdit(
  state: MountedConfigurationState,
  edit: SftpConnectionFormValues,
): MountedConfigurationState {
  const written = withPendingCredentials(state, edit);
  if (written.status !== "opened") return written;
  const { sftpServer, inlineCredentials, consoleOwnedCredentials } = written;
  return withSuppliedCredentials(
    {
      ...written,
      warnings: credentialsNotReplaced(written.warnings, edit),
      inlineCredentials: credentialsNotReplaced(inlineCredentials, edit),
      consoleOwnedCredentials: credentialsNotReplaced(
        consoleOwnedCredentials,
        edit,
      ),
      ...(sftpServer !== undefined
        ? { sftpServer: editedSftpServer(sftpServer, edit) }
        : {}),
    },
    credentialsHeldAfterSave(sftpServer, edit, written.suppliedCredentials),
  );
}

/** What the review step says beside a credential field whose file the run
 * cannot read. */
export function unreadableCredentialPrompt(setting: string): string {
  return (
    `The console cannot read the file alcove.yaml names for ${setting}, so ` +
    "the run would stop. Choose the credential for this run here. It is " +
    "used for this run only and is not written to alcove.yaml. To stop " +
    "being asked, choose Edit connection and choose a file the console can " +
    "read."
  );
}

/** What the review step says once a credential is held for a field. */
export const CREDENTIAL_SUPPLIED_FOR_RUN =
  "Chosen for this run. It is not used if alcove.yaml names another SFTP " +
  "server, and opening or closing the configuration drops it.";

/** The title of the failure of a run refused because alcove.yaml names
 * another SFTP server than the one a credential was chosen for. */
export const SFTP_SERVER_CHANGED_TITLE =
  "The SFTP server in alcove.yaml has changed";

/** What a run refused over a changed SFTP server says, naming the server
 * alcove.yaml now names where the console was told it. */
export function sftpServerChangedMessage(
  server: RefusedSftpServer | undefined,
): string {
  const named =
    server === undefined
      ? "the new server"
      : `${sanitizeForDisplay(server.host)}${
          server.port === undefined ? "" : `:${server.port}`
        }${
          server.username === undefined
            ? ""
            : ` as ${sanitizeForDisplay(server.username)}`
        }`;
  return (
    `Your credential was not used. Choose "${REOPEN_CONFIGURATION_LABEL}", then ` +
    `choose the credential for ${named}.`
  );
}

/** The label of the control that holds a credential for the run. */
export const USE_CREDENTIAL_FOR_RUN_LABEL = "Use for this run";

/** The title of a start that saved the changes and then stopped: for a
 * credential to be chosen, over what was found of a changed shared folder, or
 * because the saved file did not open again. */
export const OPENED_SAVED_NOT_STARTED_TITLE =
  "Your changes were saved, but the exchange did not start";

const READ_WARNING_THEN_START =
  `Read the warning above ${START_OPENED_EXCHANGE_LABEL}, then choose ` +
  `${START_OPENED_EXCHANGE_LABEL} again if you still want to start.`;

/** What a start says under that title where its save changed a shared folder
 * and a folder the exchange shares holds a signing key. */
export const SHARED_FOLDER_KEY_STOP =
  "Your signing key is in a folder this exchange shares with your partner. " +
  READ_WARNING_THEN_START;

/** What it says there where the console did not answer whether one does. */
export const SHARED_FOLDER_UNCHECKED_STOP =
  "The console could not check the shared folder for your signing key. Make " +
  `sure your key is not in it, then choose ${START_OPENED_EXCHANGE_LABEL} again.`;

/** Why a start whose save changed a shared folder stops once, or undefined
 * where nothing found of the folder stops it. */
export function sharedFolderStop(
  holdsWorkingFolder: boolean,
  keys: SharedSigningKeysAnswer,
): string | undefined {
  const keyStop =
    keys.kind !== "answered"
      ? SHARED_FOLDER_UNCHECKED_STOP
      : keys.sharedKeys.length > 0
        ? SHARED_FOLDER_KEY_STOP
        : undefined;
  return holdsWorkingFolder
    ? `${OPENED_SHARED_FOLDER_EXPOSURE} ${keyStop ?? READ_WARNING_THEN_START}`
    : keyStop;
}

/** Why a run of the opened configuration is withheld while a credential it
 * cannot read is not chosen, or undefined where none is missing. */
export function unsuppliedCredentialWithheldReason(
  state: MountedConfigurationState,
): string | undefined {
  const missing = credentialsToSupply(state);
  if (missing.length === 0) return undefined;
  return (
    `Choose the credential for ${nameList(missing)} under the SFTP server ` +
    "first: the console cannot read the file alcove.yaml names."
  );
}

/** The title of the warning an edit of an opened configuration's terms draws
 * ({@link editedTermsWarning}). */
export const EDITED_TERMS_TITLE = "Your partner holds the terms you opened";

/** The edited-terms warning ({@link editedTermsWarning}): `savesAndMakesUpdate`
 * where it offers to save the steps' terms and make a terms update from
 * them. */
export interface EditedTermsWarning {
  message: string;
  savesAndMakesUpdate: boolean;
}

/**
 * What the review step says when a start would save terms other than the
 * opened file's (`termsEdited`): the partner holds the file's terms and
 * refuses an exchange wherever the two differ, and a terms update made from
 * the saved terms is how both sides change them. The operator can still start
 * the run. The update is offered where the key file is usable, as the review
 * step's own update is. Undoing the change does not restore a file placed in
 * part ({@link termsPlacedInPart}).
 *
 * Undefined where no edit reaches the partner that way: nothing is open, the
 * terms are unchanged, or the run does not continue the opened exchange.
 */
export function editedTermsWarning(
  state: MountedConfigurationState,
  {
    termsEdited,
    continuesOpenedExchange,
  }: { termsEdited: boolean; continuesOpenedExchange: boolean },
): EditedTermsWarning | undefined {
  if (state.status !== "opened" || !termsEdited) return undefined;
  if (!continuesOpenedExchange) return undefined;
  const savesAndMakesUpdate = keyFileFault(state) === undefined;
  const wayBack = termsPlacedInPart(state)
    ? "close the configuration and open it again"
    : "undo the change";
  const lines = [
    "This page would save terms that differ from the ones your partner holds.",
    "Starting the exchange saves these terms to alcove.yaml, and your " +
      "partner refuses the run until they apply them. To keep the terms " +
      `your partner holds, ${wayBack} before you start.`,
  ];
  if (savesAndMakesUpdate)
    lines.push(`To change them, ${SAVE_AND_MAKE_TERMS_UPDATE_STEP}`);
  return { message: lines.join(" "), savesAndMakesUpdate };
}

/**
 * Which identity a signed run of the open configuration in place signs with,
 * as the receipts card shows it: `written` where the file names none, so the
 * save writes the console's identity into it; `console` where it names the
 * identity the card holds, as it does once opened; `file` where the operator
 * has since set the card to another, with the file's own. Undefined where no
 * signed run in place is set up.
 */
export type InPlaceSigningIdentityShown =
  | { kind: "written" }
  | { kind: "console" }
  | ({ kind: "file" } & InPlaceSigningIdentity);

/** What the receipts card says where the file run in place names no identity
 * file. */
export const IN_PLACE_IDENTITY_WRITTEN_NOTICE =
  "Your alcove.yaml names no signing key file. Starting the run writes " +
  "the key in use here into it as signing.identity_file.";

/** What the receipts card says beside the identity file the file run in place
 * names, where that is not the identity the card holds. */
export const IN_PLACE_IDENTITY_FILE_NOTICE =
  "Your alcove.yaml signs with this file, and it is not the signing key the " +
  "console is set to use here, so this run does not start.";

/** The control that sets the console to the signing key file the file run in
 * place names. */
export const USE_FILE_IDENTITY_LABEL = "Use the key alcove.yaml names";

/** {@link InPlaceSigningIdentityShown} for the open configuration and the
 * receipts card's mode and identity location. */
export function inPlaceSigningIdentityShown(
  state: MountedConfigurationState,
  receipts: Pick<ReceiptsDraft, "mode" | "identityLocation">,
): InPlaceSigningIdentityShown | undefined {
  if (
    receipts.mode !== "certificate" ||
    state.status !== "opened" ||
    state.runsInPlace !== true
  )
    return undefined;
  const named = state.inPlaceSigningIdentity;
  if (named === undefined) return { kind: "written" };
  return namesLocation(named.consoleLocation, receipts.identityLocation)
    ? { kind: "console" }
    : { kind: "file", ...named };
}

/**
 * `receipts` with the signing key location the open configuration names, where
 * it names one, so a signed run of it starts with that key. Where it names
 * none, a location an earlier reading of the file gave goes.
 */
export function receiptsNamingOpenedIdentity(
  receipts: ReceiptsDraft,
  state: MountedConfigurationState,
): ReceiptsDraft {
  const location =
    state.status === "opened"
      ? state.inPlaceSigningIdentity?.consoleLocation
      : undefined;
  if (location === undefined)
    return receipts.identityLocation?.mount === "configuration"
      ? receiptsWithField(receipts, "identityLocation", undefined)
      : receipts;
  return namesLocation(location, receipts.identityLocation)
    ? receipts
    : receiptsWithField(
        receipts,
        "identityLocation",
        location.mount === "folder" ? undefined : location,
      );
}

/** `receipts` once the configuration `state` held is closed: a signing key
 * location it named goes with it. */
export function receiptsWithoutOpenedIdentity(
  receipts: ReceiptsDraft,
  state: MountedConfigurationState,
): ReceiptsDraft {
  return state.status === "opened" &&
    state.inPlaceSigningIdentity !== undefined &&
    receipts.identityLocation !== undefined
    ? receiptsWithField(receipts, "identityLocation", undefined)
    : receipts;
}

/** Whether `location`, as the open states it, is the one the receipts card
 * holds, whose absence is the default. */
function namesLocation(
  location: InPlaceSigningIdentity["consoleLocation"],
  held: ReceiptsDraft["identityLocation"],
): boolean {
  if (location.mount === "folder") return held === undefined;
  if (location.mount === "configuration")
    return (
      held?.mount === "configuration" &&
      held.identityFile === location.identityFile
    );
  return (
    held?.mount === "secrets" &&
    held.subPath.length === location.subPath.length &&
    held.subPath.every((segment, i) => segment === location.subPath[i])
  );
}

/**
 * Why a signed run of the open configuration in place is withheld, or
 * undefined where it is not: the operator set the receipts card to an identity
 * file other than the one the file signs with
 * ({@link inPlaceSigningIdentityShown}).
 */
export function inPlaceSigningIdentityWithheldReason(
  state: MountedConfigurationState,
  receipts: Pick<ReceiptsDraft, "mode" | "identityLocation">,
): string | undefined {
  if (inPlaceSigningIdentityShown(state, receipts)?.kind !== "file")
    return undefined;
  return [
    "This configuration names a signing key file other than the one in use " +
      "here.",
    `Choose ${USE_FILE_IDENTITY_LABEL} under Where your signing key is ` +
      "kept to sign with that key here.",
    "Or turn the signed receipt off to run this exchange unsigned.",
    "Starting the run saves that change to alcove.yaml.",
    "Or run the file with Alcove on the command line, which signs with the " +
      "key it names.",
  ].join(" ");
}

/**
 * The sentence standing in for the cards that edit an opened configuration's
 * connection block -- connection tuning and file handling -- where its other
 * settings edit that block instead. Undefined where the cards edit the run's
 * connection.
 */
export function connectionSettingsHeldNotice(
  state: MountedConfigurationState,
): string | undefined {
  if (state.status !== "opened") return undefined;
  if (state.runsInPlace === true && state.channel === "webrtc")
    return (
      "The run uses this configuration's WebRTC connection as your file " +
      `states it. To change it or its timeouts, open ${OTHER_SETTINGS_HEADING} below.`
    );
  return undefined;
}

/** Where saving the opened configuration back to the folder stands. A save
 * that was written holds the hand-back it sent, as JSON, so whether the steps
 * still hold what was saved is derived by comparison
 * ({@link configurationSaveShown}); `unchanged` where the file already held
 * those settings and was left as it is, `sentTerms` where the save sent the
 * terms, and `reopenRefusal` where the console wrote the file but could not
 * open it again. `warnings` holds what a written
 * save warns of. A failed save sets `reopens` where opening the configuration
 * again is the way on, and `detail`, shown after `message`, where the edit was
 * refused. */
export type ConfigurationSaveState =
  | { status: "idle" }
  | { status: "saving" }
  | {
      status: "saved";
      handBack: string;
      unchanged?: true;
      sentTerms?: true;
      warnings?: Array<string>;
      reopenRefusal?: string;
    }
  | ({ status: "failed"; reopens?: true } & RefusedSave);

/** Why a save was not made: `message`, then the refused edit's `detail`. */
interface RefusedSave {
  message: string;
  detail?: string;
}

/** What the review step says once the settings are written to the folder. */
export const CONFIGURATION_SAVED =
  "Saved your changes to alcove.yaml in your working folder. Run it with " +
  "Alcove on the command line.";

/** What the review step says when the file already held the settings, so the
 * save wrote nothing. */
export const CONFIGURATION_ALREADY_SAVED =
  "The alcove.yaml in your working folder already holds these settings, so " +
  "nothing was written. Run it with Alcove on the command line.";

/** What the review step adds after the saved line where a save on its own left
 * terms, column roles or cleaning changed on the steps out of the file, with
 * what writes them: a start, or where the run is withheld over its key file
 * (`runWithheld`), what the step offers once that is fixed. For terms the
 * partner holds too (`termsEdited`) that is the save that makes a terms update.
 * Where the console could not open the file again (`reopenRefused`), opening it
 * drops them. */
export function termsNotSavedLine({
  reopenRefused,
  runWithheld,
  termsEdited,
  placedInPart,
}: {
  reopenRefused: boolean;
  runWithheld: boolean;
  termsEdited: boolean;
  placedInPart: boolean;
}): string {
  const leftOut =
    "Your changes to the terms, column roles or cleaning steps are not in " +
    "alcove.yaml yet.";
  if (reopenRefused)
    return `${leftOut} Make them again after you ${GO_BACK_TO_EDITING}.`;
  const action = termsEdited
    ? SAVE_AND_MAKE_TERMS_UPDATE_LABEL
    : START_OPENED_EXCHANGE_LABEL;
  if (runWithheld)
    return (
      `${leftOut} Fix the .alcove.key problem shown on this step, open ` +
      `alcove.yaml again, make the changes again and choose ${action}, or ` +
      "edit alcove.yaml."
    );
  const does = termsEdited
    ? "saves them and makes the update your partner applies"
    : START_SAVES;
  return `${leftOut} ${chooseOrUndo(action, does, placedInPart)}`;
}

/** What the review step says once an sftp or shared-folder configuration's
 * settings are written. */
export const SETTINGS_SAVED =
  "Saved your changes to alcove.yaml in your working folder. Opening it " +
  "again, or running it with Alcove on the command line, uses them.";

/** What the review step says when an sftp or shared-folder configuration
 * already held the settings, so the save wrote nothing. */
export const SETTINGS_ALREADY_SAVED =
  "The alcove.yaml in your working folder already holds these settings, so " +
  "nothing was written.";

/** What the review step says when a settings save wrote the file but the
 * console could not open it again; the refusal's own reason follows. */
export const SETTINGS_SAVED_REOPEN_REFUSED =
  "Saved your changes to alcove.yaml in your working folder, but the " +
  "console could not open it again.";

/** What titles a written save's warnings. */
export const CONFIGURATION_SAVE_WARNED_TITLE =
  "Your changes were saved to alcove.yaml. Check this before you go on.";

/** What the review step says when a save is already running. */
export const CONFIGURATION_SAVE_BUSY =
  "A save is already running. Wait for it to finish, then save again.";

/** A request that can write the opened configuration's `alcove.yaml`: a save
 * of the steps, a terms update made from the file, a partner's terms update
 * applied to it, a partner's changed terms a run stopped on applied to it, and
 * the fingerprint of a partner certificate a run refused, pinned in it. */
export type ConfigurationWrite =
  | "save"
  | "terms-update"
  | "terms-apply"
  | "terms-proposal"
  | "partner-certificate";

/** What the review step says of a write whose answer did not say whether it
 * was made. The file is opened again only when the operator chooses to, since
 * the console can still be writing it. */
export const UNCONFIRMED_WRITE_ALERTS: Readonly<
  Record<ConfigurationWrite, { title: string; message: string }>
> = {
  save: {
    title: "Your changes may not be saved to alcove.yaml",
    message:
      "The console did not confirm the save, so your changes may not be in " +
      `alcove.yaml. Choose "${REOPEN_CONFIGURATION_LABEL}" to see what it holds. ` +
      "Changes it does not hold are lost, so make them again.",
  },
  "terms-update": {
    title: "The terms update may not have been made",
    message:
      "The console did not confirm the terms update. " +
      `Choose "${REOPEN_CONFIGURATION_LABEL}", check the terms in alcove.yaml, and ` +
      "make the update again if it is still needed.",
  },
  "terms-apply": {
    title: "The terms update may not have been applied",
    message:
      "The console did not confirm that the update was applied. " +
      `Choose "${REOPEN_CONFIGURATION_LABEL}", check the terms in alcove.yaml, and ` +
      "apply the update again if they do not show it.",
  },
  "terms-proposal": {
    title: "Your partner's terms may not have been applied",
    message:
      "The console did not confirm that your partner's terms were written to " +
      `alcove.yaml. Choose "${REOPEN_CONFIGURATION_LABEL}" and check its terms. ` +
      "If they do not show the change, start the exchange, which stops on it again, and " +
      "apply it there.",
  },
  "partner-certificate": {
    title: "Your partner's fingerprint may not have been saved",
    message:
      "The console did not confirm that the fingerprint was written to " +
      `alcove.yaml. Choose "${REOPEN_CONFIGURATION_LABEL}" and check it under ` +
      "Receipts and record keeping. If it is still the earlier one, start the exchange, " +
      "which stops on it again, and trust the new one there.",
  },
};

/** Why a start, another try of a stopped run, and a write to alcove.yaml are
 * held after a write the console did not confirm. */
export const UNCONFIRMED_WRITE_HOLD =
  "The console did not confirm a change to alcove.yaml. On the review step, " +
  `${GO_BACK_TO_EDITING} before you go on.`;

/** Why another try of a stopped run of the opened configuration, which runs its
 * file, is held while the steps hold a change the file does not, and so is what
 * the run's step writes into the file, which is then read again. It names the
 * start alone: once a save on its own changes the file, the console refuses to
 * apply the stopped run's terms to it. */
export const UNSAVED_CHANGES_HOLD =
  "Your changes are not in alcove.yaml yet. Go to the review step and choose " +
  `${START_OPENED_EXCHANGE_LABEL}, which saves them first, or undo them there.`;

/** What a start does with a change the file does not hold. */
const START_SAVES = "saves them first";

/** The ways on from a term, column role or cleaning step the file does not
 * hold: the control labelled `label`, which `does` what is said of it, or
 * undoing the change. One changed and set back stays changed where the steps
 * hold the file's terms only in part (`placedInPart`,
 * {@link termsPlacedInPart}). */
function chooseOrUndo(
  label: string,
  does: string,
  placedInPart: boolean,
): string {
  const undoes = placedInPart
    ? "close the configuration and open it again without them"
    : "undo them";
  return `Choose ${label}, which ${does}, or ${undoes}.`;
}

/** Why the review step does not apply a terms update while the steps hold a
 * change the file does not: the file is read again after it. A save on its own
 * writes no terms, column role or cleaning (`terms`). */
export function applyOverUnsavedChangesHold({
  terms,
  placedInPart,
}: {
  terms: boolean;
  placedInPart: boolean;
}): string {
  return (
    "Your changes are not in alcove.yaml yet, and applying this update would " +
    "drop them. " +
    (terms
      ? chooseOrUndo(START_OPENED_EXCHANGE_LABEL, START_SAVES, placedInPart)
      : `Choose ${SAVE_CONFIGURATION_LABEL} first, or undo them.`)
  );
}

/** Why the review step does not open the configuration again over a run the
 * page still watches, or one that finished, except one re-attached to that
 * finished without its results. */
export const RUN_GOING_OR_FINISHED_HOLD =
  "An exchange started from this console is still running or has finished. " +
  "Go back to editing after it stops, or open alcove.yaml in a new exchange. " +
  "The start page shows where it stands.";

/** What the confirm of {@link REOPEN_CONFIGURATION_LABEL} adds: the run is
 * deleted only once the file opened. */
export const REOPEN_READS_FIRST =
  "The console opens alcove.yaml first. If it does not open, nothing is " +
  "deleted.";

/** Why the start is held while the console opens, closes, saves, or updates
 * the configuration, and every action on it while it is read for a stopped
 * run. */
export const CONFIGURATION_BUSY_HOLD =
  "Wait until the console has finished with alcove.yaml.";

/** What the operator does where the working folder holds no `alcove.yaml` to
 * open again, with the control `label`. Without its full stop. */
const putConfigurationBack = (label: string): string =>
  "There is no alcove.yaml in your working folder. Put it back, then choose " +
  `"${label}" again`;

/** What the review step says where opening the configuration again reached
 * `state`; undefined where the file opened, or no read has answered. The
 * hold it is shown under can also be ended by closing the configuration. */
export function configurationNotReopenedReason(
  state: MountedConfigurationState,
): string | undefined {
  switch (state.status) {
    case "refused":
      return sanitizeForDisplay(state.error, {
        maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
      });
    case "absent":
      return `${putConfigurationBack(REOPEN_CONFIGURATION_LABEL)}, or close the configuration on the file step.`;
    case "unavailable":
      return (
        "The console could not read your working folder. " +
        `Choose "${REOPEN_CONFIGURATION_LABEL}" to try again.`
      );
    default:
      return undefined;
  }
}

/** The review step's alert where opening the configuration again reached
 * `state` with no hold standing; undefined where the file opened. Closing is
 * not offered then, so the alert does not name it. */
export function configurationNotReopenedAlert(
  state: MountedConfigurationState,
): { title: string; message: string; reopensConfiguration: true } | undefined {
  const reason =
    state.status === "absent"
      ? `${putConfigurationBack(REOPEN_CONFIGURATION_LABEL)}.`
      : configurationNotReopenedReason(state);
  return reason === undefined
    ? undefined
    : {
        title: "The console could not open alcove.yaml again",
        message: reason,
        reopensConfiguration: true,
      };
}

/** What a start says under {@link OPENED_SAVED_NOT_STARTED_TITLE} where the
 * read after its save did not open the file, and a stopped run's screen where
 * the read for its control `label` did not. */
export function fileNotOpenedLine(
  answer: Exclude<MountedConfigurationAnswer, { kind: "opened" }>,
  label: string = REOPEN_CONFIGURATION_LABEL,
): string {
  const notOpened = "The console could not open alcove.yaml again";
  switch (answer.kind) {
    case "refused":
      return `${notOpened}. ${sanitizeForDisplay(answer.error, { maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH })}`;
    case "absent":
      return `${notOpened}. ${putConfigurationBack(label)}.`;
    case "unavailable":
      return `${notOpened}, because it could not read your working folder. Choose "${label}" to try again.`;
  }
}

/** Whether a save's `answer` says the console wrote `alcove.yaml`, which it
 * then opens again, so what the page held from the earlier file no longer
 * holds. */
export function configurationRewritten(
  answer: ConfigurationHandBackAnswer,
): boolean {
  return answer.kind === "written" && answer.unchanged !== true;
}

/** The save state one answer from the console leaves for `sent`, what of the
 * steps the save covered, `sentTerms` where it sent the terms. A save it did
 * not confirm has its own alert ({@link UNCONFIRMED_WRITE_ALERTS}). */
export function configurationSaveState(
  answer: Exclude<ConfigurationHandBackAnswer, { kind: "unavailable" }>,
  sent: object,
  sentTerms = false,
): ConfigurationSaveState {
  switch (answer.kind) {
    case "written":
      return {
        status: "saved",
        handBack: JSON.stringify(sent),
        ...(answer.unchanged === true ? { unchanged: true as const } : {}),
        ...(sentTerms ? { sentTerms: true as const } : {}),
        ...(answer.warnings !== undefined ? { warnings: answer.warnings } : {}),
        ...(answer.reopenRefusal !== undefined
          ? { reopenRefusal: answer.reopenRefusal }
          : {}),
      };
    case "refused":
      return {
        status: "failed",
        message: answer.error,
        ...(answer.changedSinceOpened === true
          ? { reopens: true as const }
          : {}),
        ...(answer.detail !== undefined ? { detail: answer.detail } : {}),
      };
    case "busy":
      return { status: "failed", message: CONFIGURATION_SAVE_BUSY };
  }
}

/**
 * The save state the review step shows: a written save is shown as saved only
 * while `current`, what the steps hold now, is what it sent, and as idle once
 * the steps hold anything else.
 */
export function configurationSaveShown(
  save: ConfigurationSaveState,
  current: object | undefined,
): ConfigurationSaveState {
  if (
    save.status === "saved" &&
    (current === undefined || JSON.stringify(current) !== save.handBack)
  )
    return { status: "idle" };
  return save;
}

/** What a page says of a save that was not made, the console's and the edit's
 * own reasons escaped here. */
export function configurationNotSavedLine({
  message,
  detail,
}: RefusedSave): string {
  return (
    sanitizeForDisplay(message) +
    (detail === undefined
      ? ""
      : ` ${savedFileSentence(detail, COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH)}`)
  );
}

/** What a page says of each of a written save's `warnings`, escaped here. */
export function configurationSaveWarnings(
  warnings: ReadonlyArray<string> | undefined,
): Array<string> {
  return (warnings ?? []).map((warning) =>
    savedFileSentence(warning, WARNING_MESSAGE_MAX_DISPLAY_LENGTH),
  );
}

/** `text`, one the edit of `alcove.yaml` gave, escaped as a sentence. */
function savedFileSentence(text: string, maxLength: number): string {
  const escaped = sanitizeForDisplay(text, { maxLength }).trim();
  const shown = `${escaped.charAt(0).toUpperCase()}${escaped.slice(1)}`;
  return /[.!?]$/.test(shown) ? shown : `${shown}.`;
}

/** What the review step says of a written save: `savesOwnSettings` where it
 * wrote an sftp or filedrop configuration's own settings. */
export function configurationSavedLine(
  save: Extract<ConfigurationSaveState, { status: "saved" }>,
  savesOwnSettings: boolean,
): string {
  if (!savesOwnSettings)
    return save.reopenRefusal !== undefined
      ? `${SETTINGS_SAVED_REOPEN_REFUSED} ${sanitizeForDisplay(save.reopenRefusal, { maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH })}`
      : save.unchanged === true
        ? CONFIGURATION_ALREADY_SAVED
        : CONFIGURATION_SAVED;
  return save.reopenRefusal !== undefined
    ? `${SETTINGS_SAVED_REOPEN_REFUSED} ${sanitizeForDisplay(save.reopenRefusal, { maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH })}`
    : save.unchanged === true
      ? SETTINGS_ALREADY_SAVED
      : SETTINGS_SAVED;
}

/** A list of setting names as a sentence fragment, in the file's own spelling. */
function nameList(fields: ReadonlyArray<string>): string {
  return fields.join(", ");
}

/**
 * The held settings the notice names: the load's own list, less each terms
 * setting the draft no longer states once the loaded terms reached the input
 * file ({@link RunDisclosure.termsSettingsStated}).
 */
function carriedThroughStated(
  fields: ReadonlyArray<string>,
  run: RunDisclosure | undefined,
): ReadonlyArray<string> {
  const stated = run?.termsSettingsStated;
  if (stated === undefined) return fields;
  const termsSettings: ReadonlyArray<string> =
    Object.values(HELD_TERMS_SETTINGS);
  return fields.filter(
    (field) => !termsSettings.includes(field) || stated.includes(field),
  );
}

/**
 * What the operator is told about the settings the file states that no control
 * here changes, or undefined when there are none.
 */
export function carriedThroughNotice(
  fields: ReadonlyArray<string>,
): string | undefined {
  if (fields.length === 0) return undefined;
  return `Kept unchanged, with no control here: ${nameList(fields)}.`;
}

/** How the operator makes a credential's own folder the console's secrets
 * folder, as one step of a sentence. */
function secretsFolderStep(onWindows: boolean): string {
  return onWindows
    ? "start the console again with JOB_SECRETS_DIR set to that folder"
    : "mount that folder read-only as the console's secrets folder";
}

/**
 * What the operator is told about the credential fields whose file sits in
 * the working folder, or undefined when there are none. The run still uses
 * them; the folder also holds each run's files, so the notice guides the
 * operator toward a folder of their own.
 */
export function credentialWarningNotice(
  fields: ReadonlyArray<string>,
  onWindows = false,
): string | undefined {
  if (fields.length === 0) return undefined;
  return (
    (fields.length === 1
      ? `The credential file this configuration names in ${nameList(fields)} ` +
        "is in your working folder"
      : `The credential files this configuration names in ${nameList(fields)} ` +
        "are in your working folder") +
    ", which also holds each exchange's files. The run still uses " +
    (fields.length === 1 ? "it" : "them") +
    ". To keep a credential apart from them, move it to a folder of its own, " +
    `${secretsFolderStep(onWindows)}, and choose the file there with Edit ` +
    "connection on the review step."
  );
}

/**
 * What the operator is told about the credentials an opened alcove.yaml
 * states inline, or undefined when there are none: the file is in the working
 * folder, as {@link credentialWarningNotice} says of a credential file there.
 */
export function inlineCredentialNotice(
  fields: ReadonlyArray<string>,
  onWindows = false,
): string | undefined {
  if (fields.length === 0) return undefined;
  return (
    `This configuration writes ${fields.length === 1 ? "a credential" : "credentials"} ` +
    `in ${nameList(fields)}, and alcove.yaml is in your working folder, ` +
    "which also holds each exchange's files. The run still uses " +
    (fields.length === 1 ? "it" : "them") +
    ". To keep a credential apart from them, put it in a file in a folder of " +
    `its own, ${secretsFolderStep(onWindows)}, and choose the file there ` +
    "with Edit connection on the review step."
  );
}

/** The step that fixes an opened alcove.yaml whose SFTP credential names one
 * of the console's own files, which ends the load's warning. */
export const OPENED_SFTP_CREDENTIAL_CONSOLE_FILE_STEP =
  "Choose Edit connection on the review step, or edit that line in " +
  "alcove.yaml, to name the file holding your own SFTP credential.";

/**
 * What the operator is told about the credential fields of an opened
 * alcove.yaml naming a file the console wrote, or undefined when there
 * are none. The run still uses the file, as
 * {@link credentialWarningNotice} says of a credential file in the working
 * folder, so the notice warns and names the step that fixes the file.
 */
export function consoleOwnedCredentialNotice(
  fields: ReadonlyArray<string>,
): string | undefined {
  if (fields.length === 0) return undefined;
  return (
    `In ${nameList(fields)}, this configuration names a file the console ` +
    "wrote, such as your signing key or the exchange's key file. The " +
    "run sends that file's contents to the SFTP server as your credential. " +
    OPENED_SFTP_CREDENTIAL_CONSOLE_FILE_STEP
  );
}

/**
 * What the operator is told about the settings a loaded document states that
 * their own input file cannot supply, or undefined where there are none. The
 * settings are named as the file spells them and the columns they describe are
 * not, the rule every notice here holds to. The steps below the control hold
 * what the input's columns support, while an unedited start runs the
 * configuration as written.
 */
export function termsNotAppliedNotice(
  fields: ReadonlyArray<string>,
): string | undefined {
  if (fields.length === 0) return undefined;
  return (
    "Your input file cannot supply what this configuration states under " +
    `${nameList(fields)}. The run uses alcove.yaml as it is unless you ` +
    "change a setting on the steps below."
  );
}

/**
 * What the operator is told about the matching keys of an opened configuration
 * their own input file cannot supply, or undefined where it supplies them all.
 * A run needs every key, so `alcove exchange` refuses the file as it stands;
 * the start is not held. A key's name can be the partner's, so each is escaped
 * here.
 */
export function keysNotSuppliedNotice(
  names: ReadonlyArray<string>,
): string | undefined {
  if (names.length === 0) return undefined;
  return (
    (names.length === 1
      ? "This matching key in alcove.yaml needs columns "
      : "These matching keys in alcove.yaml need columns ") +
    "your input file does not supply: " +
    `${nameList(names.map((name) => sanitizeForDisplay(name)))}. Running ` +
    "alcove.yaml as it is stops before it connects to your partner. Choose " +
    "an input file whose columns supply every key, or agree on new terms " +
    "with your partner."
  );
}

/**
 * What the operator is told about the columns their input file has that a
 * loaded document's own column set does not state: the console holds each one
 * back, as the command line running that configuration would, and the columns
 * step is where the operator decides otherwise. The setting is named as the
 * file spells it and the columns are not, the rule every notice here holds to.
 */
export function columnsNotCoveredNotice(
  fields: ReadonlyArray<string>,
): string | undefined {
  if (fields.length === 0) return undefined;
  return (
    "Your input file has columns this configuration does not state under " +
    `${nameList(fields)}, so the steps below keep those columns back ` +
    "instead of sending them to your partner. To send one, change how it " +
    "is used on the next step."
  );
}

/** What the run the console holds states, read by the notices beside an opened
 * configuration. Absent until an input file is read. */
export interface RunDisclosure {
  /** The terms settings with no control that this draft states
   * (`termsSettingsStatedBy`), once the open configuration's terms have
   * reached the input file. Absent before then, where the load's own list is
   * named, since the draft holds each setting once they reach it. */
  termsSettingsStated?: ReadonlyArray<string>;
  /** The common ID fields this draft has no column chosen for
   * (`commonIdsToBind`), by name, over the same span. */
  commonIdsWithoutColumn?: ReadonlyArray<string>;
}

/**
 * Whether the control offers a read. A configuration is an input to every step
 * below it, so the offer stands only while nothing is open (a read that did not
 * answer, or refused the file, opened nothing) and the draft those steps hold
 * is still editable: once an invitation is minted the terms are sealed, and a
 * load that filled the cards around them would report a configuration the run's
 * terms do not state.
 */
export function mountedConfigurationOfferable(
  state: MountedConfigurationState,
  sealed: boolean,
): boolean {
  if (sealed) return false;
  return (
    state.status === "unread" ||
    state.status === "unavailable" ||
    state.status === "refused"
  );
}

/** What an opened configuration puts beside the control, in two groups. */
export interface MountedConfigurationNotices {
  /** What the operator acts on: a credential naming a file the console
   * wrote, one kept in the working folder or written in alcove.yaml, a relay
   * url the open left out, the relay enrollment step, a common ID whose
   * column is still to choose, and the matching keys the input cannot supply. */
  warnings: Array<string>;
  /** What the steps below keep or hold back from the file: settings with no
   * control, settings the input cannot supply, and columns the file omits. */
  information: Array<string>;
}

/** The notices an opened configuration puts beside the control, each group in
 * the order it renders. `run` narrows the carry-through notice and names each
 * Common ID with no column chosen, absent until a file is read. `onWindows` is
 * a console running on Windows. */
export function mountedConfigurationNotices(
  state: MountedConfigurationState,
  run?: RunDisclosure,
  onWindows = false,
): MountedConfigurationNotices {
  if (state.status !== "opened") return { warnings: [], information: [] };
  const present = (notices: Array<string | undefined>): Array<string> =>
    notices.filter((notice): notice is string => notice !== undefined);
  return {
    warnings: present([
      consoleOwnedCredentialNotice(state.consoleOwnedCredentials ?? []),
      credentialWarningNotice(state.warnings, onWindows),
      inlineCredentialNotice(state.inlineCredentials ?? [], onWindows),
      state.relayEnrollment === true
        ? RELAY_ENROLLMENT_NOTICE
        : state.relayCredentialMinted === true
          ? RELAY_OWNER_ENROLLMENT_NOTICE
          : undefined,
      ...(run?.commonIdsWithoutColumn ?? []).map(commonIdColumnNotStated),
      keysNotSuppliedNotice(state.keysNotSupplied ?? []),
    ]),
    information: present([
      carriedThroughNotice(carriedThroughStated(state.carriedThrough, run)),
      termsNotAppliedNotice(state.notApplied ?? []),
      columnsNotCoveredNotice(state.notCovered ?? []),
    ]),
  };
}

/** Whether a configuration is open whose terms, column roles or cleaning the
 * steps could not hold whole, its notice naming which. */
export function termsPlacedInPart(state: MountedConfigurationState): boolean {
  return state.status === "opened" && (state.notApplied?.length ?? 0) > 0;
}

/** The opened state with the settings the operator's input file could not
 * supply, those whose columns do not reach every column it has, and the
 * matching keys it cannot supply, named on it
 * as the file spells them beside the same control. All are read off the file
 * the terms reached last, so a state that names none clears what an earlier one
 * named; a state that is not an opened configuration is left as it is. */
export function withTermsNotApplied(
  state: MountedConfigurationState,
  names: ReadonlyArray<string>,
  notCovered: ReadonlyArray<string> = [],
  keysNotSupplied: ReadonlyArray<string> = [],
): MountedConfigurationState {
  if (state.status !== "opened") return state;
  return {
    ...state,
    notApplied: names.length === 0 ? undefined : [...names],
    notCovered: notCovered.length === 0 ? undefined : [...notCovered],
    keysNotSupplied:
      keysNotSupplied.length === 0 ? undefined : [...keysNotSupplied],
  };
}

/**
 * The state and, for a load that proceeds, the authoring state it hands the
 * screen. A refusal yields no authoring state at all, so no step is partly
 * filled from a document the console would not run.
 */
export function mountedConfigurationRead(answer: MountedConfigurationAnswer): {
  state: MountedConfigurationState;
  loaded?: LoadedAuthoringState;
} {
  switch (answer.kind) {
    case "absent":
      return { state: { status: "absent" } };
    case "unavailable":
      return { state: { status: "unavailable" } };
    case "refused":
      return { state: { status: "refused", error: answer.error } };
    case "opened": {
      const loaded = authoringStateFromDocument(answer.document);
      const inPlace = runsInPlace(loaded.channel);
      const relayTurnUrls = answer.document.relayTurnUrls ?? [];
      return {
        state: {
          status: "opened",
          channel: loaded.channel,
          carriedThrough: [
            ...new Set([
              ...answer.carriedThrough,
              ...termsSettingsWithNoControl(loaded),
            ]),
          ].sort(),
          warnings: answer.warnings,
          ...(answer.inlineCredentials !== undefined &&
          answer.inlineCredentials.length > 0
            ? { inlineCredentials: answer.inlineCredentials }
            : {}),
          ...(answer.consoleOwnedCredentials !== undefined &&
          answer.consoleOwnedCredentials.length > 0
            ? { consoleOwnedCredentials: answer.consoleOwnedCredentials }
            : {}),
          ...(inPlace &&
          answer.unreadableCredentials !== undefined &&
          answer.unreadableCredentials.length > 0
            ? { unreadableCredentials: answer.unreadableCredentials }
            : {}),
          ...(inPlace &&
          answer.suppliedCredentials !== undefined &&
          answer.suppliedCredentials.length > 0
            ? { suppliedCredentials: answer.suppliedCredentials }
            : {}),
          ...(answer.relayRegistrarNamed === true
            ? { relayEnrollment: true as const }
            : {}),
          ...(inPlace ? { runsInPlace: true as const } : {}),
          ...(inPlace && answer.sharedFolderHoldsWorkingFolder === true
            ? { sharedFolderHoldsWorkingFolder: true as const }
            : {}),
          ...(inPlace && answer.sharedFolderHoldsKeyFolder === true
            ? { sharedFolderHoldsKeyFolder: true as const }
            : {}),
          ...(inPlace && answer.document.server !== undefined
            ? { sftpServer: answer.document.server }
            : {}),
          ...(inPlace && answer.document.signalingServer !== undefined
            ? { signalingServer: answer.document.signalingServer }
            : {}),
          ...(inPlace && relayTurnUrls.length > 0 ? { relayTurnUrls } : {}),
          ...(inPlace && answer.document.ownRelay !== undefined
            ? { ownRelay: answer.document.ownRelay }
            : {}),
          ...(inPlace && answer.document.allowedRelays !== undefined
            ? { allowedRelays: answer.document.allowedRelays }
            : {}),
          ...(inPlace && answer.document.relayCredentialMinted === true
            ? { relayCredentialMinted: true as const }
            : {}),
          ...(inPlace && answer.inPlaceSigningIdentity !== undefined
            ? { inPlaceSigningIdentity: answer.inPlaceSigningIdentity }
            : {}),
          ...(answer.document.signing?.partnerFingerprint !== undefined
            ? { partnerFingerprint: answer.document.signing.partnerFingerprint }
            : {}),
        },
        loaded,
      };
    }
  }
}
