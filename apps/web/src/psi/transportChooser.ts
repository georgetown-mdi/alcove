/**
 * The transport an exchange runs over and the copy the Review & create chooser
 * shows for it: which transports this build offers, how each would run, and the
 * label, description and capability note beside each choice. No React.
 */

import { CONSOLE_MOUNT_POINTS } from "@alcove/printed-run-commands/containerMountPoints";

import {
  WINDOWS_SHARED_FOLDER_SETTING,
  consoleSharedFolder,
  consoleSharedFolderPair,
} from "./sharedFolderWords";
import { selectExchangeDriver } from "./exchangeDriverSelection";

import type { DeploymentProfile } from "@utils/clientConfig";
import type { OpenedChannel } from "@alcove/console-job-api/disclosedConfiguration";

import type { ExchangeDriverSelection } from "./exchangeDriverSelection";

/**
 * The transport an exchange runs over, chosen at Review & create. `browser`
 * runs the live WebRTC exchange in this tab; `sftp` and `filedrop` are the two
 * file-sync transports, which the command-line tool runs from a saved exchange
 * file, the console runs itself, and, for `sftp`, a hosted build runs in this
 * tab; `webrtc` is the console's WebRTC
 * exchange, which the command-line tool runs on the console. The value is
 * editor state so it survives a trip into a Customize tab and reflects into
 * the ledger's How-it-runs row and the review answers.
 */
export type Transport = "browser" | "sftp" | "filedrop" | "webrtc";

/** The ledger's How-it-runs row phrasing for each {@link Transport};
 * {@link transportLedgerLabel} names an SFTP exchange run in this browser. */
export const TRANSPORT_LEDGER_LABELS: Record<Transport, string> = {
  browser: "Browser",
  sftp: "SFTP (command-line tool)",
  filedrop: "Shared folder (command-line tool)",
  webrtc: "WebRTC (command-line tool)",
};

/** The review answers-table phrasing for each {@link Transport};
 * {@link transportAnswerLabel} names an SFTP exchange run in this browser. */
export const TRANSPORT_ANSWER_LABELS: Record<Transport, string> = {
  browser: "Live, in this browser",
  sftp: "SFTP (command-line tool)",
  filedrop: "Shared folder (command-line tool)",
  webrtc: "WebRTC (command-line tool)",
};

/** The How-it-runs phrasing of an SFTP exchange run in this browser. */
const SFTP_IN_BROWSER_LABEL = "SFTP, in this browser";

/** The ledger's How-it-runs row for `transport` run as `runMode`. */
export function transportLedgerLabel(
  transport: Transport,
  runMode: TransportRunMode,
): string {
  return transport === "sftp" && runMode === "browser"
    ? SFTP_IN_BROWSER_LABEL
    : TRANSPORT_LEDGER_LABELS[transport];
}

/** The review answers-table How-it-runs row for `transport` run as
 * `runMode`. */
export function transportAnswerLabel(
  transport: Transport,
  runMode: TransportRunMode,
): string {
  return transport === "sftp" && runMode === "browser"
    ? SFTP_IN_BROWSER_LABEL
    : TRANSPORT_ANSWER_LABELS[transport];
}

/** The top bar's short transport note for each {@link Transport}, shown once
 * the exchange is set up and on the save surface. */
export const TRANSPORT_RAIL_NOTES: Record<Transport, string> = {
  browser: "Browser",
  sftp: "SFTP",
  filedrop: "Shared folder",
  webrtc: "WebRTC",
};

/** Whether a transport is one the command-line tool can run from a saved
 * exchange file: where the build saves a file for it, Create mints nothing and
 * routes to the save surface. A type guard so a narrowed transport reaches the
 * save surface's file-sync model. `webrtc` is not one: the console runs it. */
export function isCliTransport(
  transport: Transport,
): transport is "sftp" | "filedrop" {
  return transport === "sftp" || transport === "filedrop";
}

/** How a chosen transport would run on this build: the
 * {@link ExchangeDriverSelection} kind as the inviter chooser's UI policy. A console
 * filedrop runs as a server job against the mounted shared folder when
 * `JOB_RENDEZVOUS_DIR` is set, and is disabled otherwise. */
export type TransportRunMode = ExchangeDriverSelection["kind"];

/** One transport card's placement in the chooser: whether it renders disabled,
 * how a pick would run, and -- for SFTP on a console -- whether a connection
 * still needs authoring before it can run here. */
interface TransportOption {
  transport: Transport;
  disabled: boolean;
  runMode: TransportRunMode;
  /** The console SFTP third state: offered to run here, but no connection is
   * authored yet, so the card reveals the authoring form. False for every other
   * transport and once a connection is configured. */
  authoringRequired: boolean;
}

/** The chooser's single source of truth for which transport cards are offered,
 * which render disabled, and which is the default. The capability note and the
 * card copy are regenerated from these facts so copy cannot drift from behavior. */
interface AvailableTransports {
  options: ReadonlyArray<TransportOption>;
  defaultTransport: Transport;
}

const HOSTED_TRANSPORT_ORDER: ReadonlyArray<Transport> = [
  "browser",
  "sftp",
  "filedrop",
];

const CONSOLE_TRANSPORT_ORDER: ReadonlyArray<Transport> = [
  ...HOSTED_TRANSPORT_ORDER,
  "webrtc",
];

/**
 * The transport matrix for a build ({@link AvailableTransports}). Hosted offers
 * browser, SFTP and filedrop, defaulting to browser. The console disables
 * Browser, runs filedrop here as a server job when `JOB_RENDEZVOUS_DIR` is set,
 * adds `webrtc` as a server job, and defaults to SFTP, else filedrop when
 * mounted, else SFTP for its own authoring.
 *
 * `sftpConfigured` means authored-and-complete; an unconfigured SFTP card still
 * offers to run here with `authoringRequired` set. On a hosted build
 * `sftpSaveFilePreferred` runs SFTP through the operator's own command-line
 * tool instead; a console runs every exchange it offers itself.
 * `openedChannel` is the channel of a configuration open from the working
 * folder: job create refuses a run of it over any other channel, so every
 * other card is disabled and the default is that channel's card. An opened
 * sftp configuration runs over the server its file names, so its card needs
 * no connection authored here.
 * An opened filedrop configuration runs over the folders its file names, so
 * its card needs no shared folder mounted here.
 */
export function availableTransports(
  consoleBuild: boolean,
  sftpConfigured: boolean,
  rendezvousConfigured: boolean,
  sftpSaveFilePreferred = false,
  openedChannel?: OpenedChannel,
): AvailableTransports {
  const profile: DeploymentProfile = consoleBuild ? "console" : "hosted";
  const order = consoleBuild ? CONSOLE_TRANSPORT_ORDER : HOSTED_TRANSPORT_ORDER;
  const options = order.map((transport): TransportOption => {
    const disabled =
      consoleBuild &&
      (transport === "browser" ||
        (transport === "filedrop" &&
          !rendezvousConfigured &&
          openedChannel !== "filedrop") ||
        (openedChannel !== undefined && transport !== openedChannel));
    const runMode: TransportRunMode = selectExchangeDriver(
      transport,
      profile,
      sftpSaveFilePreferred,
    ).kind;
    const authoringRequired =
      transport === "sftp" &&
      consoleBuild &&
      !sftpConfigured &&
      openedChannel !== "sftp";
    return { transport, disabled, runMode, authoringRequired };
  });
  const defaultTransport: Transport = !consoleBuild
    ? "browser"
    : openedChannel !== undefined
      ? openedChannel
      : sftpConfigured
        ? "sftp"
        : rendezvousConfigured
          ? "filedrop"
          : "sftp";
  return { options, defaultTransport };
}

/** The run mode of a chosen transport in an {@link AvailableTransports} matrix;
 * `browser` when the matrix does not model the transport, which keeps callers
 * total. That each build models every transport it offers -- so this answer
 * is the matrix's own and never the fallback -- is checked in
 * inviterModel.test.ts. */
export function transportRunMode(
  available: AvailableTransports,
  transport: Transport,
): TransportRunMode {
  return (
    available.options.find((option) => option.transport === transport)
      ?.runMode ?? "browser"
  );
}

/** Whether a transport's card can be chosen in an {@link AvailableTransports}
 * matrix: offered by this build and not rendered disabled. False for a
 * transport the matrix does not model, so a caller asking about one this build
 * never offers gets the same answer as for a disabled card. */
export function transportOffered(
  available: AvailableTransports,
  transport: Transport,
): boolean {
  return available.options.some(
    (option) => option.transport === transport && !option.disabled,
  );
}

const TRANSPORT_RUN_NOUN: Record<Transport, string> = {
  browser: "live",
  sftp: "SFTP",
  filedrop: "shared-folder",
  webrtc: "WebRTC",
};

function joinNouns(nouns: ReadonlyArray<string>): string {
  if (nouns.length <= 1) return nouns.join("");
  if (nouns.length === 2) return `${nouns[0]} and ${nouns[1]}`;
  return `${nouns.slice(0, -1).join(", ")}, and ${nouns[nouns.length - 1]}`;
}

/** What a hosted build's browser runs, by transport: an SFTP exchange only as
 * its inviter, since no page accepts an SFTP invitation in the browser. */
const HOSTED_BROWSER_RUNS: Record<Transport, string> = {
  browser: "live exchanges",
  sftp: "SFTP exchanges you invite your partner to",
  filedrop: "shared-folder exchanges",
  webrtc: "WebRTC exchanges",
};

function transportsByRunMode(
  available: AvailableTransports,
  runMode: TransportRunMode,
): Array<Transport> {
  return available.options
    .filter((option) => option.runMode === runMode && !option.disabled)
    .map((option) => option.transport);
}

function transportNounsByRunMode(
  available: AvailableTransports,
  runMode: TransportRunMode,
): Array<string> {
  return transportsByRunMode(available, runMode).map(
    (transport) => TRANSPORT_RUN_NOUN[transport],
  );
}

/** The capability note, regenerated from {@link availableTransports} facts so the
 * copy cannot drift from which transports run here, save a file for the CLI, or are
 * a disabled roadmap capability. A hosted build's note states what this browser
 * can run, from `hostedCapability`, the matrix without the operator's choice to
 * save a file for SFTP, which the SFTP card states. */
function capabilityNoteFor(
  consoleBuild: boolean,
  available: AvailableTransports,
  hostedCapability: AvailableTransports,
): string {
  if (!consoleBuild) {
    const inBrowser = `This browser runs ${joinNouns(transportsByRunMode(hostedCapability, "browser").map((transport) => HOSTED_BROWSER_RUNS[transport]))}`;
    const cli = transportNounsByRunMode(hostedCapability, "save-file");
    return cli.length === 0
      ? `${inBrowser}.`
      : `${inBrowser}; ${joinNouns(cli)} exchanges run in the Alcove command-line tool.`;
  }
  const here = transportNounsByRunMode(available, "server-job");
  const cli = transportNounsByRunMode(available, "save-file");
  const parts: Array<string> = [];
  if (here.length > 0)
    parts.push(`This console runs ${joinNouns(here)} exchanges here`);
  if (cli.length > 0)
    parts.push(
      here.length > 0
        ? `${joinNouns(cli)} exchanges save a file for the command-line tool`
        : `This console saves a file for the command-line tool to run ${joinNouns(cli)} exchanges`,
    );
  parts.push(
    parts.length > 0
      ? "no exchange runs in this browser tab"
      : "No exchange runs in this browser tab",
  );
  return `${parts.join("; ")}.`;
}

const OPENED_CHANNEL_NOUN: Record<OpenedChannel, string> = {
  sftp: "SFTP",
  filedrop: "a shared folder",
  webrtc: "WebRTC",
};

/** Why a card is disabled while a configuration on another channel is open. */
function openedChannelOnlyReason(openedChannel: OpenedChannel): string {
  return (
    "Unavailable while a configuration from your folder is open: your " +
    `alcove.yaml runs over ${OPENED_CHANNEL_NOUN[openedChannel]}. To use ` +
    "this channel, choose Close this configuration on the first step and " +
    "set up a new exchange."
  );
}

/** The Review & create transport-chooser copy for the deployment. Hosted runs
 * SFTP in this tab unless `sftpSaveFilePreferred`, and saves a shared-folder
 * exchange for the CLI.
 * On the console (`consoleBuild`) Browser is disabled as out of scope; filedrop
 * runs here when `rendezvousConfigured` or a filedrop configuration from the
 * folder is open; SFTP runs here reading the file on the
 * console when `sftpConfigured`, else inviting the operator to author a
 * connection; WebRTC runs here. While a
 * configuration from the folder is open, every card but its channel's states
 * why it is disabled. Both the SFTP copy and the capability note derive from
 * {@link availableTransports}. */
interface TransportChooserCopy {
  browserLabel: string;
  browserDescription: string;
  filedropLabel: string;
  filedropDescription: string;
  sftpLabel: string;
  sftpDescription: string;
  webrtcLabel: string;
  webrtcDescription: string;
  capabilityNote: string;
}

/**
 * What the console's rendezvous mounts add to the filedrop card's copy: whether
 * they are a split inbound/outbound pair, why a configured pair still cannot
 * run, and whether the console runs on Windows, where no folder is mounted. All
 * are absent off a console build.
 *
 * Kept separate from `rendezvousConfigured`: none changes which cards are
 * OFFERED (an incoherent pair reports itself unconfigured, disabling the card
 * by that alone) -- they change only what the card SAYS.
 */
interface RendezvousShape {
  split?: boolean;
  problem?: string;
  onWindows?: boolean;
}

export function transportChooserCopy(
  consoleBuild: boolean,
  sftpConfigured: boolean,
  rendezvousConfigured: boolean,
  sftpSaveFilePreferred = false,
  rendezvousShape: RendezvousShape = {},
  openedChannel?: OpenedChannel,
): TransportChooserCopy {
  const available = availableTransports(
    consoleBuild,
    sftpConfigured,
    rendezvousConfigured,
    sftpSaveFilePreferred,
    openedChannel,
  );
  const sftpOption = available.options.find(
    (option) => option.transport === "sftp",
  );
  const sftpRunsHere = sftpOption?.runMode === "server-job";
  const sftpRunsInBrowser = sftpOption?.runMode === "browser";
  const sftpAuthoringRequired = sftpOption?.authoringRequired === true;
  const onWindows = rendezvousShape.onWindows === true;
  const openedFiledropRunsHere = consoleBuild && openedChannel === "filedrop";
  const filedropRunsHere =
    consoleBuild && (rendezvousConfigured || openedFiledropRunsHere);
  const otherChannelReason =
    consoleBuild && openedChannel !== undefined
      ? openedChannelOnlyReason(openedChannel)
      : undefined;
  const openedChannelDisables = (
    transport: OpenedChannel,
  ): string | undefined =>
    transport === openedChannel ? undefined : otherChannelReason;
  return {
    browserLabel: "Live, in this browser",
    browserDescription: consoleBuild
      ? "This console runs each exchange itself rather than in this browser. For a partner who uses the Alcove web app, choose WebRTC below."
      : "Your browsers connect directly. You get an invitation to share, as a link or as text; keep this tab open while your partner accepts.",
    filedropLabel: filedropRunsHere
      ? "Over a shared folder, run here"
      : "Over a shared folder, run by the command-line tool",
    filedropDescription: openedFiledropRunsHere
      ? "The exchange uses the shared folders named in the alcove.yaml you opened, as written. Your input file is read on this console, not uploaded from your browser."
      : (openedChannelDisables("filedrop") ??
        (filedropRunsHere
          ? rendezvousShape.split === true
            ? `Runs the exchange here against ${consoleSharedFolderPair(onWindows)}: it reads your partner's files out of one and writes yours into the other. That needs "Keep every exchange file" turned on in the settings below. Your file is read on this console, not uploaded from your browser. Your partner accepts with the same invitation and runs their half against the same two folders.`
            : `Runs the exchange here against ${consoleSharedFolder(onWindows)}. Your file is read on this console, not uploaded from your browser. Your partner accepts with the same invitation and runs their half against the same shared folder.`
          : consoleBuild
            ? // The console's own reason wins where it has one: an incoherent pair
              // reports itself unconfigured, and the generic mount-a-directory
              // message would otherwise tell an operator who already mounted two
              // to add a third.
              (rendezvousShape.problem ??
              (onWindows
                ? `Unavailable: this console has no shared folder. To run a shared-folder exchange here, start the console again with ${WINDOWS_SHARED_FOLDER_SETTING}.`
                : `Unavailable: mount a shared folder at ${CONSOLE_MOUNT_POINTS.sharedFolder} and start the console again to run a shared-folder exchange here.`))
            : "Saves an exchange file the command-line tool runs against a folder both parties can reach.")),
    sftpLabel: sftpRunsHere
      ? "Over SFTP, run here"
      : sftpRunsInBrowser
        ? "Over SFTP, in this browser"
        : "Over SFTP, run by the Alcove command-line tool",
    sftpDescription:
      consoleBuild && openedChannel === "sftp" && sftpRunsHere
        ? "Runs the alcove.yaml you opened here, connecting to the SFTP server it names, shown below. Your file is read on this console, not uploaded from your browser."
        : (openedChannelDisables("sftp") ??
          (sftpRunsInBrowser
            ? "Runs the exchange in this tab, through your organization's SFTP relay to your SFTP server, signing in with your account's password. Your partner accepts with the command-line tool. Keep this tab open until the exchange finishes."
            : sftpRunsHere
              ? sftpAuthoringRequired
                ? "Runs the exchange here over an SFTP connection you set up below. Your file is read on this console, not uploaded from your browser. Your partner accepts with the same invitation."
                : "Runs the exchange here through the SFTP connection set up on this machine. Your file is read on this console, not uploaded from your browser. Your partner accepts with the same invitation."
              : "Saves an exchange file that runs the command-line tool over your SFTP server. Your partner accepts with the same invitation.")),
    webrtcLabel: "Over WebRTC, run here",
    webrtcDescription:
      openedChannel === "webrtc"
        ? "Runs the alcove.yaml you opened here, connecting to your partner through the coordination server and any relay it names, shown below. Your file is read on this console, not uploaded from your browser."
        : (openedChannelDisables("webrtc") ??
          "Runs the exchange here, connecting to your partner through the coordination server you set below, and through the relay you set there when a direct connection fails. Your partner accepts in the Alcove web app or with the command-line tool. Your file is read on this console, not uploaded from your browser."),
    capabilityNote: capabilityNoteFor(
      consoleBuild,
      available,
      availableTransports(consoleBuild, sftpConfigured, rendezvousConfigured),
    ),
  };
}
