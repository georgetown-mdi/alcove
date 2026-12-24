import {
  clipToRenderedCostKeepingEnd,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { PARTNER_LABELLED_VALUE_BUDGET } from "@alcove/untrusted-text/partnerOriginText";

import {
  COORDINATION_SERVER_CHANGED_REFUSAL,
  RENDEZVOUS_RETAIN_REQUIRED_REFUSAL,
  SFTP_CREDENTIAL_CONSOLE_FILE_REFUSAL,
  WORKING_FOLDER_UNWRITABLE_REFUSAL,
} from "@alcove/console-job-api/jobCreateRefusal";
import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";

import {
  CONSOLE_RUN_LABEL,
  OPEN_CONFIGURATION_LABEL,
} from "./mountedConfiguration";
import {
  SFTP_CREDENTIAL_CONSOLE_FILE_EDIT_STEP,
  SFTP_CREDENTIAL_CONSOLE_FILE_FAULT,
  SFTP_CREDENTIAL_CONSOLE_FILE_TITLE,
} from "./sftpConnectionForm";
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
const RUN_AGAIN = `then choose ${CONSOLE_RUN_LABEL} again.`;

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

/**
 * The CLI's message, escaped, as a sentence of its own. The server fits the
 * message to {@link PARTNER_LABELLED_VALUE_BUDGET} keeping its end, and the
 * alert shows that much: a longer message loses its beginning and keeps its
 * end.
 */
export function cliMessageSentence(cliMessage: string | null): string {
  if (cliMessage === null) return "It gave no reason.";
  const shown = upperFirst(
    sanitizeForDisplay(
      clipToRenderedCostKeepingEnd(cliMessage, PARTNER_LABELLED_VALUE_BUDGET),
      { maxLength: PARTNER_LABELLED_VALUE_BUDGET },
    ).trim(),
  );
  return /[.!?]$/.test(shown) ? shown : `${shown}.`;
}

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
              "folder. Check that the folder is mounted writable, " +
              RUN_AGAIN,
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

const ACCEPTANCE_NOT_ACCEPTED_TITLE = "The invitation was not accepted";

/**
 * The alert for a console acceptance `alcove accept` refused, or whose
 * written file did not take this party's choices. The message is escaped
 * here, its one sink. Where the console could not remove the files the CLI
 * wrote, the alert names them and says to remove them. Both an invitation the
 * CLI refuses for itself and an input of this party's exit 64, so the CLI's
 * message says which applies and the seat offers a button for each. Where
 * files were already in the working folder, it says what to do with them
 * ({@link keptWorkingFolderFilesSteps}).
 */
export function consoleAcceptanceRefusedAlert(
  cliMessage: string | null,
  filesLeft: ReadonlyArray<WorkingFolderExchangeFileName>,
  filesKept: ReadonlyArray<WorkingFolderExchangeFileName> = [],
): { title: string; message: string } {
  const cli = cliMessageSentence(cliMessage);
  if (filesKept.length > 0)
    return {
      title: ACCEPTANCE_NOT_ACCEPTED_TITLE,
      message:
        `Alcove refused to accept the invitation. ${cli} ` +
        couldNotRemoveSentence(filesLeft) +
        keptWorkingFolderFilesSteps(filesKept),
    };
  if (filesLeft.length === 0)
    return {
      title: ACCEPTANCE_NOT_ACCEPTED_TITLE,
      message:
        "Alcove refused to accept the invitation, and nothing was left in " +
        `your working folder. ${cli}`,
    };
  const { names, pronoun } = namedFiles(filesLeft);
  return {
    title: ACCEPTANCE_NOT_ACCEPTED_TITLE,
    message:
      `Alcove refused to accept the invitation. ${cli} The console could ` +
      `not remove ${names} from your working folder. Remove ${pronoun} ` +
      "before you continue.",
  };
}

/**
 * The alert for a console acceptance that failed past `alcove accept`'s own
 * refusals, or whose exchange did not start after it, and after which the
 * console could not remove the files the CLI wrote: it names them and says to
 * remove them. Where the failure has an alert of its own, `cause`, the alert
 * keeps its title and follows the files with its message, which states the
 * cause and its next step.
 */
export function consoleAcceptanceFilesLeftAlert(
  filesLeft: ReadonlyArray<WorkingFolderExchangeFileName>,
  cause?: { title: string; message: string },
): { title: string; message: string } {
  const { names, pronoun } = namedFiles(filesLeft);
  if (cause !== undefined)
    return {
      title: cause.title,
      message:
        `The console could not remove ${names} from your working folder. ` +
        `Remove ${pronoun} first. ${cause.message}`,
    };
  return {
    title: "The exchange did not start",
    message:
      `The console could not remove ${names} from your working folder. ` +
      `Remove ${pronoun}, then choose Back to your columns and start the ` +
      "exchange again.",
  };
}
