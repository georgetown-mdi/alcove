import {
  sanitizeKeepingLineBreaks,
  sanitizeRawErrorCauseChain,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  COORDINATION_SERVER_CHANGED_REFUSAL,
  MOUNTED_SIGNING_IDENTITY_MISMATCH_REFUSAL,
  OPENED_CONFIGURATION_NOT_RUNNABLE_REFUSAL,
  RENDEZVOUS_RETAIN_REQUIRED_REFUSAL,
  SFTP_CREDENTIAL_CONSOLE_FILE_REFUSAL,
  WORKING_FOLDER_UNWRITABLE_REFUSAL,
} from "@alcove/console-job-api/jobCreateRefusal";
import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";

import { CREATE_INVITATION_LABEL } from "@psi/inviterModel";

import {
  SFTP_CREDENTIAL_CONSOLE_FILE_EDIT_STEP,
  SFTP_CREDENTIAL_CONSOLE_FILE_FAULT,
  SFTP_CREDENTIAL_CONSOLE_FILE_TITLE,
} from "./sftpConnectionForm";
import { OPEN_CONFIGURATION_LABEL } from "./mountedConfiguration";
import { SIGNALING_SERVER_CHANGED_ALERT } from "./signalingServerModel";
import { SPLIT_RENDEZVOUS_RETAIN_ALERT } from "./filedropRendezvousChoice";

import type { ConsoleInvitationRefusal } from "@psi/jobClient/consoleInvitationClient";
import type { WorkingFolderExchangeFileName } from "@alcove/console-job-api/consoleInvitation";

/** The alert the create step shows for a mint that failed past its own
 * checks, and for any answer it cannot read. */
export const INVITATION_CREATION_FAILED_ALERT = {
  title: "Could not create the invitation",
  message:
    "Something went wrong while creating the invitation. Your terms are unchanged - try again.",
};

/** What to do after the CLI refused, on the steps that set what it read. */
const CHECK_SETTINGS_REMEDY =
  "check the terms, the columns, and your input file";

/** The last step of each remedy: the console's one action again. */
const RUN_AGAIN = `then choose ${CREATE_INVITATION_LABEL} again.`;

/** `files` as a sentence names them: "alcove.yaml and .alcove.key". */
function namedFiles(files: ReadonlyArray<WorkingFolderExchangeFileName>): {
  names: string;
  pronoun: "it" | "them";
} {
  return {
    names: files.join(" and "),
    pronoun: files.length === 1 ? "it" : "them",
  };
}

export function upperFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The step that clears the working folder of the exchange files `files`
 * names, both where none are named, so a new invitation can be created: the
 * same words in a refusal over files already there and in every console
 * remedy that leads to a new invitation while an earlier one's files stay.
 */
export function moveOutOfWorkingFolderStep(
  files: ReadonlyArray<WorkingFolderExchangeFileName> = [
    JOB_FILE_NAMES.config,
    JOB_FILE_NAMES.key,
  ],
): string {
  return `move ${namedFiles(files).names} out of your working folder`;
}

/**
 * What the operator is told about the exchange files `files` names, which
 * were in the working folder before the CLI ran and which the console left
 * as they are, and what to do next: the same sentences for a refused mint, a
 * refused acceptance, and a run refused at its start. `whose`, where given,
 * is a sentence saying what the files belong to.
 */
export function keptWorkingFolderFilesSteps(
  files: ReadonlyArray<WorkingFolderExchangeFileName>,
  whose?: string,
): string {
  const { names, pronoun } = namedFiles(files);
  const steps = [
    `Your working folder already has ${names}, and the console left ` +
      `${pronoun} as ${pronoun === "it" ? "it is" : "they are"}.`,
    ...(whose !== undefined ? [whose] : []),
    ...(files.includes(JOB_FILE_NAMES.config)
      ? [
          "To run the exchange set up there, choose " +
            `${OPEN_CONFIGURATION_LABEL} on the first step of a new exchange.`,
        ]
      : []),
    `To start a new exchange instead, ${moveOutOfWorkingFolderStep(files)}, ` +
      "then try again.",
    ...(files.includes(JOB_FILE_NAMES.key)
      ? [
          `Keep the ${JOB_FILE_NAMES.key} you move: the exchange it belongs ` +
            "to cannot run without it.",
        ]
      : []),
  ];
  return steps.join(" ");
}

/** What step 1 says of the exchange files in the working folder. */
interface LeftoverFilesNotice {
  title: string;
  /** Whether Create invitation is refused while the files are there. */
  refusesInvitation: boolean;
  /** What the files do to a new invitation, then the ways on. */
  lines: ReadonlyArray<string>;
}

/**
 * The notice the first step of an invitation shows over the exchange files
 * `files` names, already in the working folder: what they do to an invitation
 * made here, then the ways on. Undefined where there are none. A key file
 * there refuses the invitation, as does an `alcove.yaml` the console could not
 * read (`configUnreadable`); a readable one sets its terms and settings.
 */
export function leftoverFilesNotice(
  files: ReadonlyArray<WorkingFolderExchangeFileName>,
  configUnreadable = false,
): LeftoverFilesNotice | undefined {
  if (files.length === 0) return undefined;
  const { names, pronoun } = namedFiles(files);
  const title = `Your working folder already has ${names}`;
  const keyThere = files.includes(JOB_FILE_NAMES.key);
  const configThere = files.includes(JOB_FILE_NAMES.config);
  const unreadable = configThere && configUnreadable;
  const unread = `The console could not read ${JOB_FILE_NAMES.config}`;
  if (unreadable && !keyThere)
    return {
      title,
      refusesInvitation: true,
      lines: [
        `${unread}, so no invitation can be created while it is in your ` +
          "working folder.",
        `Fix ${JOB_FILE_NAMES.config}, or move it out of your working folder.`,
      ],
    };
  return {
    title,
    refusesInvitation: keyThere,
    lines: [
      keyThere
        ? `A new invitation cannot be created while ${JOB_FILE_NAMES.key} is ` +
          "there: it holds the secret of an exchange already set up."
        : "An invitation created here uses that file's terms, connection, " +
          "and settings, not the ones on these steps.",
      ...(configThere
        ? [
            (unreadable
              ? `${unread}. To run the exchange already set up, fix that ` +
                "file, then "
              : "To run the exchange already set up, ") +
              `choose ${OPEN_CONFIGURATION_LABEL} below.`,
          ]
        : []),
      `To set up a new exchange, ${moveOutOfWorkingFolderStep(files)}` +
        (keyThere
          ? ` and keep ${pronoun}: the exchange already set up cannot run ` +
            `without its ${JOB_FILE_NAMES.key}.`
          : "."),
    ],
  };
}

/**
 * The line a minted invitation shows where `alcove invite` ran over exchange
 * files already in the working folder, `files`, or undefined where there
 * were none. Only an `alcove.yaml` there changes what was minted.
 */
export function keptFilesMintNotice(
  files: ReadonlyArray<WorkingFolderExchangeFileName>,
): string | undefined {
  if (!files.includes(JOB_FILE_NAMES.config)) return undefined;
  return (
    `This invitation was created from the ${JOB_FILE_NAMES.config} already ` +
    "in your working folder, so it uses that file's terms and settings, " +
    "not the ones on these steps."
  );
}

/**
 * The line an acceptance shows where `alcove accept` took the partner's
 * invitation into exchange files already in the working folder, `files`, or
 * undefined where there were none.
 */
export function keptFilesAcceptanceNotice(
  files: ReadonlyArray<WorkingFolderExchangeFileName>,
): string | undefined {
  if (files.length === 0) return undefined;
  const { names } = namedFiles(files);
  return (
    `Your partner's invitation was accepted into the ${names} already in ` +
    "your working folder" +
    (files.includes(JOB_FILE_NAMES.config)
      ? `, so this exchange uses that ${JOB_FILE_NAMES.config}'s connection ` +
        "and settings, not the ones on these steps."
      : ".")
  );
}

/** `message` escaped with its line breaks kept, and ended with a full stop, its
 * case as the CLI wrote it. The console server bounds its length. */
function escapedCliMessage(message: string): string {
  return endedWithStop(sanitizeKeepingLineBreaks(message, Infinity));
}

function endedWithStop(escaped: string): string {
  const shown = escaped.trim();
  return /[.!?]$/.test(shown) ? shown : `${shown}.`;
}

/** Why the console could not read or edit `alcove.yaml`, escaped and ended with
 * a full stop. A line break in the file's own text is escaped, and the one
 * before a cause is kept, so the element showing it takes
 * `white-space: pre-line`. */
function escapedFileRefusal(detail: string): string {
  return endedWithStop(sanitizeRawErrorCauseChain(detail));
}

/** Why the console could not read `alcove.yaml`, escaped, as a sentence of its
 * own. */
export function fileRefusalSentence(detail: string | null): string {
  if (detail === null) return "It gave no reason.";
  return upperFirst(escapedFileRefusal(detail));
}

/** The CLI's message, escaped, as a sentence of its own. Its line breaks are
 * kept, so the element showing it takes `white-space: pre-line`. */
export function cliMessageSentence(cliMessage: string | null): string {
  if (cliMessage === null) return "It gave no reason.";
  return upperFirst(escapedCliMessage(cliMessage));
}

/**
 * What to do about an invitation the console no longer holds. The CLI refuses
 * to accept one again while the files of its first acceptance are in the
 * working folder, so those are opened instead.
 */
export const INVITATION_NOT_HELD_REMEDY =
  "Go back to the start page. If this invitation's alcove.yaml is in your " +
  `working folder, choose ${OPEN_CONFIGURATION_LABEL} on the first step of a ` +
  "new exchange. Otherwise, open the invitation again.";

/** The sentence naming the files a refusal left that the console could not
 * remove, with a space after it, or nothing where it left none. */
function couldNotRemoveSentence(
  filesLeft: ReadonlyArray<WorkingFolderExchangeFileName>,
): string {
  if (filesLeft.length === 0) return "";
  const { names, pronoun } = namedFiles(filesLeft);
  return (
    `The console could not remove ${names}, which it wrote, from your ` +
    `working folder. Remove ${pronoun} first. `
  );
}

/**
 * The alert for a console invitation the server did not mint. The CLI's own
 * message is escaped here, its one sink. Where the console could not remove
 * the files the mint wrote, the alert names them and says to remove them;
 * where files were already in the working folder, it says what to do with
 * them ({@link keptWorkingFolderFilesSteps}).
 */
export function consoleInvitationMintAlert(refusal: ConsoleInvitationRefusal): {
  title: string;
  message: string;
} {
  switch (refusal.kind) {
    case "cli-refused": {
      const cli = cliMessageSentence(refusal.cliMessage);
      if (
        refusal.filesKept.length > 0 &&
        !refusal.filesKept.includes(JOB_FILE_NAMES.key)
      )
        return {
          title: "The invitation was not created",
          message:
            `The CLI refused to create the invitation. ${cli} ` +
            couldNotRemoveSentence(refusal.filesLeft) +
            `The CLI used the ${JOB_FILE_NAMES.config} in your working ` +
            "folder, and the console left that file as it is. " +
            (refusal.cliMessage === null
              ? "Check that file and your input file, "
              : "Follow the CLI's message, ") +
            RUN_AGAIN,
        };
      if (refusal.filesKept.length > 0)
        return {
          title: "The invitation was not created",
          message:
            `The CLI refused to create the invitation. ${cli} ` +
            couldNotRemoveSentence(refusal.filesLeft) +
            keptWorkingFolderFilesSteps(refusal.filesKept),
        };
      if (refusal.filesLeft.length === 0)
        return {
          title: "The invitation was not created",
          message:
            "The CLI refused to create the invitation, and nothing was left " +
            `in your working folder. ${cli} ${upperFirst(CHECK_SETTINGS_REMEDY)}, ` +
            RUN_AGAIN,
        };
      const { names, pronoun } = namedFiles(refusal.filesLeft);
      return {
        title: "The invitation was not created",
        message:
          `The CLI refused to create the invitation. ${cli} The console ` +
          `could not remove ${names} from your working folder. Remove ` +
          `${pronoun}, ${CHECK_SETTINGS_REMEDY}, ${RUN_AGAIN}`,
      };
    }
    case "kept-file-refused":
      return {
        title: "The invitation was not created",
        message:
          `The console could not read the ${JOB_FILE_NAMES.config} in your ` +
          `working folder. ${fileRefusalSentence(refusal.detail)} Fix ` +
          `${JOB_FILE_NAMES.config}, ${RUN_AGAIN}`,
      };
    case "settings-refused":
      return {
        title: "The invitation was not created",
        message:
          `Your settings could not be written into ${JOB_FILE_NAMES.config}: ` +
          `${escapedFileRefusal(refusal.detail)} Change them, ${RUN_AGAIN}`,
      };
    case "busy":
      return {
        title: "The console is busy",
        message:
          "The console is running an exchange, creating another " +
          "invitation, or changing the alcove.yaml in your working folder, " +
          "so no invitation was created. Let it finish, or " +
          `discard the exchange from the recovery panel, ${RUN_AGAIN}`,
      };
    case "console-state":
      switch (refusal.reason) {
        case WORKING_FOLDER_UNWRITABLE_REFUSAL:
          return {
            title: "The console could not write to your working folder",
            message:
              "The console could not write alcove.yaml into the working " +
              "folder. Check that the folder is there, that the console has " +
              "permission to write to it and to set permissions on the files " +
              "in it, and that it is not on a drive formatted as FAT or " +
              "exFAT, " +
              RUN_AGAIN,
          };
        case OPENED_CONFIGURATION_NOT_RUNNABLE_REFUSAL:
          return {
            title: `${JOB_FILE_NAMES.config} is no longer in your working folder`,
            message:
              "No invitation was created. This page was using the terms in " +
              `that file. Put ${JOB_FILE_NAMES.config} back, ${RUN_AGAIN} ` +
              "Or start a new exchange.",
          };
        case MOUNTED_SIGNING_IDENTITY_MISMATCH_REFUSAL:
          return {
            title: "The invitation was not created",
            message:
              `The ${JOB_FILE_NAMES.config} in your working folder no longer ` +
              "names the signing key file this page read from it. Open " +
              `${JOB_FILE_NAMES.config} again on the first step, ${RUN_AGAIN}`,
          };
        case COORDINATION_SERVER_CHANGED_REFUSAL:
          return SIGNALING_SERVER_CHANGED_ALERT;
        case SFTP_CREDENTIAL_CONSOLE_FILE_REFUSAL:
          return {
            title: SFTP_CREDENTIAL_CONSOLE_FILE_TITLE,
            message: `No invitation was created. ${SFTP_CREDENTIAL_CONSOLE_FILE_FAULT} Choose ${SFTP_CREDENTIAL_CONSOLE_FILE_EDIT_STEP}`,
          };
        case RENDEZVOUS_RETAIN_REQUIRED_REFUSAL:
          return {
            ...SPLIT_RENDEZVOUS_RETAIN_ALERT,
            message: `No invitation was created. ${SPLIT_RENDEZVOUS_RETAIN_ALERT.message}`,
          };
        default:
          return INVITATION_CREATION_FAILED_ALERT;
      }
    case "failed": {
      if (refusal.filesLeft.length === 0)
        return INVITATION_CREATION_FAILED_ALERT;
      const { names, pronoun } = namedFiles(refusal.filesLeft);
      return {
        title: INVITATION_CREATION_FAILED_ALERT.title,
        message:
          "Something went wrong while creating the invitation, and the " +
          `console could not remove ${names} from your working folder. ` +
          `Remove ${pronoun}, ${RUN_AGAIN}`,
      };
    }
  }
}

/**
 * The alert for a console acceptance `alcove accept` refused. The message is
 * escaped here, its one sink. Both an invitation the CLI refuses for itself
 * and an input of this party's exit 64, so the CLI's message says which
 * applies and the seat offers a button for each. Where files were already in
 * the working folder, it says what to do with them
 * ({@link keptWorkingFolderFilesSteps}).
 */
export function consoleAcceptanceRefusedAlert(
  cliMessage: string | null,
  filesKept: ReadonlyArray<WorkingFolderExchangeFileName> = [],
): { title: string; message: string } {
  return {
    title: "The invitation was not accepted",
    message: [
      "Alcove refused to accept the invitation.",
      cliMessageSentence(cliMessage),
      ...(filesKept.length > 0 ? [keptWorkingFolderFilesSteps(filesKept)] : []),
    ].join(" "),
  };
}

/**
 * The alert for a console acceptance whose invitation was accepted and whose
 * choices the `alcove.yaml` written for it did not take. `detail` is why, and
 * is escaped here, its one sink.
 */
export function consoleAcceptanceChoicesRefusedAlert(detail: string): {
  title: string;
  message: string;
} {
  return {
    title: "Your choices were not saved",
    message:
      "The invitation was accepted, and its files are in your working " +
      "folder. Your choices could not be saved into alcove.yaml: " +
      `${escapedFileRefusal(detail)} Change your choices, then start the ` +
      "exchange again.",
  };
}
