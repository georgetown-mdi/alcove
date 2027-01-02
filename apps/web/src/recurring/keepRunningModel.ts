import {
  CHANGE_SAVED_SERVER_REMEDY,
  START_BEFORE_WINDOW_STEP,
  STAY_AWAKE_STEP,
} from "@psi/managed/managedFailureCopy";
import { MANAGED_INPUT_FILE_NAME } from "@psi/managed/managedInputHandle";

/**
 * The pure model behind the keep-running section of a scheduled exchange's
 * page: how the page offers installing, the checklist of what an unattended run
 * needs (docs/notes/managed-exchange-design.md, "The automation goal and its
 * platform envelope", and docs/MANAGED_EXCHANGE.md, "Installing the app"), and
 * the copy for the readiness check's result. No React, no I/O.
 */

/** How the page offers installing: `installedRuntime` where this page already
 * is the installed app, `installedFromThisPage` where it was installed while
 * this page was open, `button` where the browser offered to install, and
 * `instructions` everywhere else. */
export type InstallOffer =
  "installedRuntime" | "installedFromThisPage" | "button" | "instructions";

/** Choose how the page offers installing. */
export function installOffer(options: {
  installedRuntime: boolean;
  installedFromThisPage: boolean;
  promptAvailable: boolean;
}): InstallOffer {
  if (options.installedRuntime) return "installedRuntime";
  if (options.installedFromThisPage) return "installedFromThisPage";
  return options.promptAvailable ? "button" : "instructions";
}

/** The browser a page is open in, as far as installing differs: desktop Chrome,
 * desktop Edge, Safari on a Mac, and every other browser, phones and tablets
 * included, where no scheduled run happens. */
export type InstallBrowser = "chrome" | "edge" | "safari" | "other";

/** Tell the browser from what it reports of itself. An iPad reports itself as a
 * Mac, and only its touch screen tells the two apart. */
export function installBrowser({
  userAgent,
  maxTouchPoints,
}: Pick<Navigator, "userAgent" | "maxTouchPoints">): InstallBrowser {
  if (/Android|iPhone|iPad|iPod|Mobile|OPR\/|Firefox\//.test(userAgent))
    return "other";
  if (userAgent.includes("Edg/")) return "edge";
  if (userAgent.includes("Chrome/")) return "chrome";
  return /Macintosh.*Safari\//.test(userAgent) && maxTouchPoints <= 1
    ? "safari"
    : "other";
}

const INSTALL_INSTRUCTIONS: Record<InstallBrowser, string> = {
  chrome:
    "To install Alcove, click the install icon at the end of the address bar. Then open this exchange in the app.",
  edge: "To install Alcove, click the install icon at the end of the address bar, or in Edge's menu choose More tools > Apps > Install Alcove. Then open this exchange in the app.",
  safari:
    "To install Alcove, choose File > Add to Dock. Scheduled runs need desktop Chrome or Edge.",
  other:
    "Scheduled runs need Alcove installed from Chrome or Edge on a desktop computer.",
};

/** The sentence an install offer shows, in this browser's own steps, or
 * `undefined` in the installed app, which has no step left. */
export function installOfferText(
  offer: InstallOffer,
  browser: InstallBrowser,
): string | undefined {
  switch (offer) {
    case "installedRuntime":
      return undefined;
    case "installedFromThisPage":
      return "Alcove is installed. Open it from your device's apps and open this exchange there.";
    case "button":
      return "Install Alcove as an app on this device and open this exchange in it. The installed app runs this exchange at each window while it is open.";
    case "instructions":
      return INSTALL_INSTRUCTIONS[browser];
  }
}

const SIGN_IN_ASKED_AGAIN =
  "An SFTP exchange there asks for your private key file or password again.";

/**
 * The sentence under the instructions where the app to install starts without
 * this exchange: the one Safari adds keeps its own storage, and the one
 * another browser installs has that browser's. `undefined` in Chrome and Edge,
 * whose app shares the browser profile's storage, and beside any other offer.
 */
export function separateStorageNote(
  offer: InstallOffer,
  browser: InstallBrowser,
): string | undefined {
  if (offer !== "instructions") return undefined;
  if (browser === "safari")
    return `An app added from Safari does not have the exchanges saved in Safari. Choose Download a backup here, then Import a file on the app's Recurring exchanges page. ${SIGN_IN_ASKED_AGAIN}`;
  if (browser === "other")
    return `To move this exchange there, choose Download a backup here, then Import a file on the Recurring exchanges page there. ${SIGN_IN_ASKED_AGAIN}`;
  return undefined;
}

/** One line of the keep-running checklist. `done` is present only for an item
 * this page can see; the others are the operator's to keep. */
export interface KeepRunningItem {
  id:
    "startAtSignIn" | "stayAwake" | "browserProfile" | "sftpSignIn" | "folder";
  instruction: string;
  done?: boolean;
}

/**
 * The keep-running checklist for this browser; installing is the offer above
 * it. `folderGrantSupported` is
 * whether this browser can hold a folder at all; `hasWorkingFolder` is whether
 * it holds one for this exchange. `sftpSignInSaved` is whether it holds what
 * the exchange signs in to its SFTP server with, absent for one that does not
 * run over SFTP.
 */
export function keepRunningChecklist(options: {
  folderGrantSupported: boolean;
  hasWorkingFolder: boolean;
  sftpSignInSaved?: boolean;
}): Array<KeepRunningItem> {
  return [
    {
      id: "startAtSignIn",
      instruction: START_BEFORE_WINDOW_STEP,
    },
    {
      id: "stayAwake",
      instruction: STAY_AWAKE_STEP,
    },
    {
      id: "browserProfile",
      instruction:
        "Use this same browser profile in an ordinary window, not an Incognito or Guest window.",
    },
    ...(options.sftpSignInSaved === undefined
      ? []
      : [
          {
            id: "sftpSignIn" as const,
            instruction: "Save your SFTP key or password under SFTP sign-in.",
            done: options.sftpSignInSaved,
          },
        ]),
    options.folderGrantSupported
      ? {
          id: "folder",
          instruction: `Choose this exchange's folder under Local settings and put each period's file in it as ${MANAGED_INPUT_FILE_NAME}.`,
          done: options.hasWorkingFolder,
        }
      : {
          id: "folder",
          instruction:
            "This browser cannot give a site a folder, so each run needs you to choose the file. Use desktop Chrome or Edge to have runs happen with nobody present.",
          done: false,
        },
  ];
}

/** Where a browser tab's reader turns on notifications, which only the
 * installed app shows. */
export const NOTIFICATIONS_IN_INSTALLED_APP =
  "To be notified when a scheduled run finishes, needs you, or does not " +
  "happen, open this exchange in the installed app and choose Notify me " +
  "between visits there.";

/** What the readiness check found about the exchange's folder. */
export type FolderReadiness =
  | "unsupported"
  | "none"
  | "notGranted"
  | "inputMissing"
  | "unreadable"
  | "ready";

/** What the readiness check found about the signaling server the exchange's
 * runs reach: `offline` where the browser reports no network at all, so no
 * answer was sought, or where a request to this page's own server failed with
 * a network error (for a webrtc exchange, after the server did not answer),
 * and `inviterAddressRefused` or `acceptorAddressRefused`, by the record's
 * side, where the address the exchange saved is one a run refuses, so it was
 * not contacted. */
export type SignalingReadiness =
  | "answered"
  | "noAnswer"
  | "offline"
  | "inviterAddressRefused"
  | "acceptorAddressRefused";

/** Everything the readiness check found. `signaling` is absent for an
 * exchange that runs over SFTP, whose runs reach no coordination server. */
export interface ReadinessReport {
  installedRuntime: boolean;
  folder: FolderReadiness;
  signaling?: SignalingReadiness;
}

/** One line of the readiness result. */
export interface ReadinessLine {
  id: "installedRuntime" | "folder" | "signaling";
  ok: boolean;
  message: string;
}

const FOLDER_LINES: Record<FolderReadiness, Omit<ReadinessLine, "id">> = {
  ready: {
    ok: true,
    message: `The folder can be read and holds ${MANAGED_INPUT_FILE_NAME}.`,
  },
  none: {
    ok: false,
    message:
      "No folder is chosen for this exchange. Choose one under Local settings below.",
  },
  notGranted: {
    ok: false,
    message:
      "This browser no longer has permission to read the folder. Choose the folder again under Local settings below.",
  },
  inputMissing: {
    ok: false,
    message: `The folder has no file named ${MANAGED_INPUT_FILE_NAME}. Put this period's file there under that name.`,
  },
  unreadable: {
    ok: false,
    message:
      "The folder could not be read. Choose the folder again under Local settings below.",
  },
  unsupported: {
    ok: false,
    message:
      "This browser cannot give a site a folder, so a run cannot read your file with nobody present.",
  },
};

const SIGNALING_LINES: Record<SignalingReadiness, Omit<ReadinessLine, "id">> = {
  answered: {
    ok: true,
    message: "This browser connected to the coordination server.",
  },
  noAnswer: {
    ok: false,
    message:
      "This browser could not connect to the coordination server. Check your network and try again, or ask your IT team whether this network blocks it.",
  },
  offline: {
    ok: false,
    message:
      "This device is offline. Connect it to a network before the window opens.",
  },
  inviterAddressRefused: {
    ok: false,
    message:
      "The coordination server address this exchange saved cannot be used, so the next run will stop before connecting. " +
      CHANGE_SAVED_SERVER_REMEDY,
  },
  acceptorAddressRefused: {
    ok: false,
    message:
      "The coordination server address this exchange saved cannot be used, so the next run will stop before connecting. Ask your partner for a new invitation and accept it.",
  },
};

/** The result lines, in checklist order. */
export function readinessLines(report: ReadinessReport): Array<ReadinessLine> {
  return [
    report.installedRuntime
      ? {
          id: "installedRuntime",
          ok: true,
          message: "This page is the installed app.",
        }
      : {
          id: "installedRuntime",
          ok: false,
          message:
            "This page is a browser tab, which does not run this exchange on its own. Open this exchange in the installed app.",
        },
    { id: "folder", ...FOLDER_LINES[report.folder] },
    ...(report.signaling !== undefined
      ? [{ id: "signaling" as const, ...SIGNALING_LINES[report.signaling] }]
      : []),
  ];
}

/** Whether every check passed. */
export function readinessReady(report: ReadinessReport): boolean {
  return readinessLines(report).every((line) => line.ok);
}

/** The title over the result. */
export function readinessTitle(report: ReadinessReport): string {
  return readinessReady(report)
    ? "Ready for the next window"
    : "Not ready for the next window";
}

/** What the check does not cover, shown under every result. */
export const READINESS_LIMIT_NOTE =
  "This check does not contact your partner or test the relay server, and sends no data.";
