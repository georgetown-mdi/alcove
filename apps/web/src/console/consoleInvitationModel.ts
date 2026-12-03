import {
  PARTNER_LABELLED_VALUE_BUDGET,
  clipToRenderedCostKeepingEnd,
  sanitizeForDisplay,
} from "@alcove/core";

import {
  COORDINATION_SERVER_CHANGED_REFUSAL,
  RENDEZVOUS_RETAIN_REQUIRED_REFUSAL,
  SFTP_CREDENTIAL_CONSOLE_FILE_REFUSAL,
  WORKING_FOLDER_CONFIGURATION_PRESENT_REFUSAL,
  WORKING_FOLDER_CONSOLE_EXCHANGE_REFUSAL,
  WORKING_FOLDER_UNWRITABLE_REFUSAL,
} from "@jobContract/jobCreateRefusal";

import {
  SFTP_CREDENTIAL_CONSOLE_FILE_EDIT_STEP,
  SFTP_CREDENTIAL_CONSOLE_FILE_FAULT,
  SFTP_CREDENTIAL_CONSOLE_FILE_TITLE,
} from "./sftpConnectionForm";
import { SIGNALING_SERVER_CHANGED_ALERT } from "./signalingServerModel";
import { SPLIT_RENDEZVOUS_RETAIN_ALERT } from "./filedropRendezvousChoice";

import type { ConsoleInvitationRefusal } from "@psi/jobClient/consoleInvitationClient";
import type { WorkingFolderExchangeFileName } from "@jobContract/consoleInvitation";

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

function upperFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The CLI's message, escaped, as a sentence of its own. The server fits the
 * message to {@link PARTNER_LABELLED_VALUE_BUDGET} keeping its end, and the
 * alert shows that much: a longer message loses its beginning and keeps its
 * end.
 */
function cliMessageSentence(cliMessage: string | null): string {
  if (cliMessage === null) return "It gave no reason.";
  const shown = upperFirst(
    sanitizeForDisplay(
      clipToRenderedCostKeepingEnd(cliMessage, PARTNER_LABELLED_VALUE_BUDGET),
      { maxLength: PARTNER_LABELLED_VALUE_BUDGET },
    ).trim(),
  );
  return /[.!?]$/.test(shown) ? shown : `${shown}.`;
}

/**
 * The alert for a console invitation the server did not mint. The CLI's own
 * message is escaped here, its one sink. Where the console could not remove
 * the files the mint wrote, the alert names them and says to remove them.
 */
export function consoleInvitationMintAlert(refusal: ConsoleInvitationRefusal): {
  title: string;
  message: string;
} {
  switch (refusal.kind) {
    case "cli-refused": {
      const cli = cliMessageSentence(refusal.cliMessage);
      if (refusal.filesLeft.length === 0)
        return {
          title: "The invitation was not created",
          message:
            "The CLI refused to create the invitation, and nothing was left " +
            `in your working folder. ${cli} ${upperFirst(CHECK_SETTINGS_REMEDY)}, ` +
            "then create the invitation again.",
        };
      const { names, pronoun } = namedFiles(refusal.filesLeft);
      return {
        title: "The invitation was not created",
        message:
          `The CLI refused to create the invitation. ${cli} The console ` +
          `could not remove ${names} from your working folder. Remove ` +
          `${pronoun}, ${CHECK_SETTINGS_REMEDY}, then create the invitation ` +
          "again.",
      };
    }
    case "busy":
      return {
        title: "The console is busy",
        message:
          "The console is running an exchange or creating another " +
          "invitation, so no invitation was created. Let it finish, or " +
          "discard the exchange from the recovery panel, then create the " +
          "invitation again.",
      };
    case "console-state":
      switch (refusal.reason) {
        case WORKING_FOLDER_CONFIGURATION_PRESENT_REFUSAL:
          return {
            title: "Your working folder already holds an exchange",
            message:
              "Your working folder already holds an alcove.yaml or " +
              ".alcove.key, so no invitation was created. Move them out of " +
              "the folder, then create the invitation again.",
          };
        case WORKING_FOLDER_CONSOLE_EXCHANGE_REFUSAL:
          return {
            title: "Your working folder already holds an exchange",
            message:
              "Your working folder holds the alcove.yaml and .alcove.key of " +
              "an exchange this console ran, so no invitation was created. " +
              "Move them out of the folder, then create the invitation again.",
          };
        case WORKING_FOLDER_UNWRITABLE_REFUSAL:
          return {
            title: "The console could not write to your working folder",
            message:
              "The console could not write alcove.yaml into the working " +
              "folder. Check that the folder is mounted writable, then " +
              "create the invitation again.",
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
          `Remove ${pronoun}, then create the invitation again.`,
      };
    }
  }
}

const ACCEPTANCE_NOT_ACCEPTED_TITLE = "The invitation was not accepted";

/**
 * What to do after `alcove accept` refused. Its exit code does not tell an
 * invitation it refuses for itself (expired, damaged, from a newer Alcove)
 * from an input or choice of this party's: both exit 64. So both steps are
 * offered, and the CLI's message says which applies.
 */
const ACCEPTANCE_REFUSED_REMEDY =
  "If the reason is your columns or input file, choose Back to your " +
  "columns. If it is the invitation, ask your partner for a new invitation, " +
  "then choose Start over with a fresh invitation to accept it.";

/**
 * The alert for a console WebRTC acceptance `alcove accept` refused. The
 * CLI's own message is escaped here, its one sink. Where the console could
 * not remove the files the CLI wrote, the alert names them and says to
 * remove them.
 */
export function consoleAcceptanceRefusedAlert(
  cliMessage: string | null,
  filesLeft: ReadonlyArray<WorkingFolderExchangeFileName>,
): { title: string; message: string } {
  const cli = cliMessageSentence(cliMessage);
  if (filesLeft.length === 0)
    return {
      title: ACCEPTANCE_NOT_ACCEPTED_TITLE,
      message:
        "The CLI refused to accept the invitation, and nothing was left in " +
        `your working folder. ${cli} ${ACCEPTANCE_REFUSED_REMEDY}`,
    };
  const { names, pronoun } = namedFiles(filesLeft);
  return {
    title: ACCEPTANCE_NOT_ACCEPTED_TITLE,
    message:
      `The CLI refused to accept the invitation. ${cli} The console could ` +
      `not remove ${names} from your working folder; remove ${pronoun} ` +
      `first. ${ACCEPTANCE_REFUSED_REMEDY}`,
  };
}

/**
 * The alert for a console WebRTC acceptance that failed past `alcove
 * accept`'s own refusals, or whose exchange did not start after it, and after
 * which the console could not remove the files the CLI wrote: it names them
 * and says to remove them.
 */
export function consoleAcceptanceFilesLeftAlert(
  filesLeft: ReadonlyArray<WorkingFolderExchangeFileName>,
): { title: string; message: string } {
  const { names, pronoun } = namedFiles(filesLeft);
  return {
    title: "The exchange did not start",
    message:
      `The console could not remove ${names} from your working folder. ` +
      `Remove ${pronoun}, then choose Back to your columns and start the ` +
      "exchange again.",
  };
}
